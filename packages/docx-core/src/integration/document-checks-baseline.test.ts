/**
 * Document checks (#1908): the recorded baseline. The comparison of results
 * with the baseline, the committed baseline.json being well formed, and the
 * in-repo documents of the ordinary test run matching it.
 */
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  type Baseline,
  type ResultsFile,
  baselineJson,
  baselineProblems,
  buildBaseline,
  compareWithBaseline,
  formatDifference,
} from '../testing/document-checks/baseline.js';
import { CHECK_NAMES, type StableOutcome, stableOutcome } from '../testing/document-checks/types.js';
import { VITEST_DOCUMENT_MAX_BYTES, dedupeDocuments, listInRepoDocuments } from '../testing/document-checks/document-set.js';
import { runDocumentChecks } from '../testing/document-checks/run-document-checks.js';

const BASELINE_URL = new URL('../testing/document-checks/baseline.json', import.meta.url);
const PIN_URL = new URL('../testing/document-checks/test-documents.pin.json', import.meta.url);
const committed = JSON.parse(readFileSync(BASELINE_URL, 'utf8')) as Baseline;

const sha = (c: string): string => c.repeat(64);
const PASS: StableOutcome = { status: 'pass' };
const all = (o: StableOutcome) => ({ roundTrip: o, acceptAll: o, rejectAll: o });
const markup: StableOutcome = { status: 'fail', reason: 'revision-markup-remains' };

function fixture(): Baseline {
  return {
    schemaVersion: 1,
    documentSet: { pinnedCommitSha: 'c0ffee', manifestSha256: 'feed', externalDocumentCount: 3 },
    inRepo: [sha('a')],
    exceptions: { [sha('b')]: { checks: { roundTrip: PASS, acceptAll: markup, rejectAll: markup }, issue: 1916 } },
    unstable: {
      [sha('c')]: { checks: { roundTrip: [PASS], acceptAll: [PASS, { status: 'error', errorName: 'RangeError' }], rejectAll: [PASS] }, issue: 1914 },
    },
  };
}

function results(overrides: Record<string, Partial<ResultsFile['documents'][number]['checks']>> = {}): ResultsFile {
  const base: ResultsFile['documents'] = [
    { sha256: sha('a'), checks: all(PASS) },
    { sha256: sha('b'), checks: { roundTrip: PASS, acceptAll: markup, rejectAll: markup } },
    { sha256: sha('c'), checks: { roundTrip: PASS, acceptAll: { status: 'error', errorName: 'RangeError' }, rejectAll: PASS } },
    { sha256: sha('d'), checks: all(PASS) },
  ];
  return { schemaVersion: 1, documents: base.map((d) => ({ ...d, checks: { ...d.checks, ...overrides[d.sha256] } })) };
}

const full = { externalShas: [sha('b'), sha('c'), sha('d')], expect: 'all' as const };

describe('document checks — baseline comparison', () => {
  it('finds no difference when the results match, the unstable document within its allowed results', () => {
    expect(compareWithBaseline(results(), fixture(), full)).toEqual([]);
  });

  it('reports a changed result naming the document, the check and both results', () => {
    const diffs = compareWithBaseline(results({ [sha('d')]: { rejectAll: { status: 'error', errorName: 'TypeError' } } }), fixture(), full);
    expect(diffs).toEqual([{ kind: 'changed', sha256: sha('d'), check: 'rejectAll', baseline: PASS, actual: { status: 'error', errorName: 'TypeError' } }]);
    expect(formatDifference(diffs[0]!, () => 'sources/x/y.docx')).toBe('sources/x/y.docx dddddddddddd rejectAll: pass -> error:TypeError');
  });

  it('reports a baselined failure that now passes', () => {
    const diffs = compareWithBaseline(results({ [sha('b')]: { acceptAll: PASS } }), fixture(), full);
    expect(diffs.map((d) => formatDifference(d))).toEqual([`(unknown path) bbbbbbbbbbbb acceptAll: fail:revision-markup-remains -> pass`]);
  });

  it('reports an unstable document outside its allowed results', () => {
    const diffs = compareWithBaseline(results({ [sha('c')]: { rejectAll: { status: 'error', errorName: 'RangeError' } } }), fixture(), full);
    expect(diffs).toEqual([expect.objectContaining({ kind: 'unstable-outside', sha256: sha('c'), check: 'rejectAll' })]);
  });

  it('reports a document the baseline does not cover and a covered document without a result', () => {
    const r = results();
    r.documents = r.documents.filter((d) => d.sha256 !== sha('d'));
    r.documents.push({ sha256: sha('e'), checks: all(PASS) });
    expect(compareWithBaseline(r, fixture(), full).map((d) => d.kind)).toEqual(['not-covered', 'missing']);
  });

  it('reports a pin, manifest or document-count mismatch and an entry for a document outside the set', () => {
    const b = fixture();
    b.exceptions[sha('f')] = { checks: all(markup), issue: 1 };
    const diffs = compareWithBaseline(results(), b, {
      ...full,
      externalShas: [sha('b'), sha('c'), sha('d'), sha('d')],
      pin: { pinnedCommitSha: 'other', manifestSha256: 'feed' },
      manifestSha256: 'beef',
    });
    expect(diffs.map((d) => (d.kind === 'pin-mismatch' ? d.field : d.kind))).toEqual([
      'pinnedCommitSha', 'fetched manifest.json SHA-256', 'stale-entry',
    ]);
  });

  it('without the external set compares in-repo documents only', () => {
    const r: ResultsFile = { schemaVersion: 1, documents: [{ sha256: sha('a'), checks: all(PASS) }] };
    expect(compareWithBaseline(r, fixture(), { externalShas: null, expect: 'all' })).toEqual([]);
    expect(compareWithBaseline({ schemaVersion: 1, documents: [] }, fixture(), { externalShas: null, expect: 'all' }))
      .toEqual([{ kind: 'missing', sha256: sha('a') }]);
  });

  it('a partial run reports no missing documents', () => {
    const r: ResultsFile = { schemaVersion: 1, documents: [{ sha256: sha('d'), checks: all(PASS) }] };
    expect(compareWithBaseline(r, fixture(), { ...full, expect: 'results-only' })).toEqual([]);
  });
});

describe('document checks — baseline writing', () => {
  const set = fixture().documentSet;

  it('keeps annotations of unchanged entries and writes issue: null for new or changed ones', () => {
    const prev = fixture();
    prev.exceptions[sha('d')] = { checks: all({ status: 'refused', code: 'X' }), intended: 'strict format' };
    const r = results({ [sha('a')]: { roundTrip: { status: 'fail', reason: 'xml-part-changed' } }, [sha('d')]: { roundTrip: { status: 'refused', code: 'X' }, acceptAll: { status: 'refused', code: 'X' }, rejectAll: { status: 'refused', code: 'X' } } });
    const next = buildBaseline(r, prev, set, [sha('a')]);
    expect(next.exceptions[sha('a')]!.issue).toBeNull();
    expect(next.exceptions[sha('b')]!.issue).toBe(1916);
    expect(next.exceptions[sha('d')]!.intended).toBe('strict format');
    expect(next.unstable[sha('c')]!.issue).toBe(1914);
    expect(baselineProblems(next)).toEqual([`${sha('a')}: needs exactly one of an issue number or an intended reason`]);
  });

  it('drops an exception that now passes and keeps the unstable entry', () => {
    const next = buildBaseline(results({ [sha('b')]: { acceptAll: PASS, rejectAll: PASS } }), fixture(), set, [sha('a')]);
    expect(Object.keys(next.exceptions)).toEqual([]);
    expect(Object.keys(next.unstable)).toEqual([sha('c')]);
  });

  it('serializes deterministically and round-trips through JSON', () => {
    const b = buildBaseline(results(), fixture(), set, [sha('a')]);
    expect(JSON.parse(baselineJson(b))).toEqual(b);
    expect(baselineJson(b)).toBe(baselineJson(JSON.parse(baselineJson(b)) as Baseline));
  });
});

describe('document checks — committed baseline', () => {
  it('is well formed: sorted, every exception explained, none all-pass, unstable disjoint from exceptions', () => {
    expect(baselineProblems(committed)).toEqual([]);
  });

  it('pins the same external set as test-documents.pin.json', () => {
    const pin = JSON.parse(readFileSync(PIN_URL, 'utf8')) as { pinnedCommitSha: string; manifestSha256: string };
    expect(committed.documentSet.pinnedCommitSha).toBe(pin.pinnedCommitSha);
    expect(committed.documentSet.manifestSha256).toBe(pin.manifestSha256);
    expect(committed.documentSet.externalDocumentCount).toBeGreaterThan(0);
  });

  it('is byte-identical to its own canonical serialization', () => {
    expect(readFileSync(BASELINE_URL, 'utf8')).toBe(baselineJson(committed));
  });

  it('lists exactly the in-repo documents', () => {
    const inRepo = [...new Set(listInRepoDocuments().map((d) => d.sha256))].sort();
    expect(committed.inRepo).toEqual(inRepo);
  });
});

describe('document checks — in-repo documents match the baseline', () => {
  const documents = dedupeDocuments(listInRepoDocuments()).filter((d) => statSync(d.absolutePath).size <= VITEST_DOCUMENT_MAX_BYTES);

  it('every in-repo document under the size cap gives its recorded result for every check', async () => {
    const r: ResultsFile = { schemaVersion: 1, documents: [] };
    for (const entry of documents) {
      const record = await runDocumentChecks(entry.sha256, readFileSync(entry.absolutePath), entry.format);
      r.documents.push({ sha256: entry.sha256, checks: Object.fromEntries(CHECK_NAMES.map((n) => [n, stableOutcome(record.checks[n])])) as ResultsFile['documents'][number]['checks'] });
    }
    const labels = new Map(documents.map((d) => [d.sha256, d.label]));
    const diffs = compareWithBaseline(r, committed, { externalShas: null, expect: 'results-only' });
    expect(diffs.map((d) => formatDifference(d, (s) => labels.get(s) ?? ''))).toEqual([]);
  }, 120_000);
});
