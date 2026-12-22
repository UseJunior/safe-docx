/**
 * Document checks (#1908): the recorded baseline. The comparison of results
 * with the baseline, the committed baseline.json being well formed, and the
 * in-repo documents of the ordinary test run matching it.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Baseline,
  type ResultsFile,
  baselineJson,
  baselineProblems,
  buildBaseline,
  buildInRepoBaseline,
  compareWithBaseline,
  formatDifference,
  writeRefusals,
} from '../testing/document-checks/baseline.js';
import { CHECK_NAMES, type CheckName, type StableOutcome, stableOutcome } from '../testing/document-checks/types.js';
import { IN_REPO_DOCUMENT_ROOTS, REPO_ROOT, VITEST_DOCUMENT_MAX_BYTES, dedupeDocuments, listInRepoDocuments, sha256Hex } from '../testing/document-checks/document-set.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { hashMismatchRecord, runDocumentChecks } from '../testing/document-checks/run-document-checks.js';

const BASELINE_URL = new URL('../testing/document-checks/baseline.json', import.meta.url);
const PIN_URL = new URL('../testing/document-checks/test-documents.pin.json', import.meta.url);
const committed = JSON.parse(readFileSync(BASELINE_URL, 'utf8')) as Baseline;

const sha = (c: string): string => c.repeat(64);
const PASS: StableOutcome = { status: 'pass' };
const all = <T>(o: T) => Object.fromEntries(CHECK_NAMES.map((n) => [n, o])) as Record<CheckName, T>;
const markup: StableOutcome = { status: 'fail', reason: 'revision-markup-remains' };

function fixture(): Baseline {
  return {
    schemaVersion: 1,
    documentSet: { pinnedCommitSha: 'c0ffee', manifestSha256: 'feed', externalDocumentCount: 3 },
    inRepo: [sha('a')],
    exceptions: { [sha('b')]: { checks: { ...all(PASS), acceptAll: markup, rejectAll: markup }, issue: 1916 } },
    unstable: {
      [sha('c')]: { checks: { ...all([PASS]), acceptAll: [PASS, { status: 'error', errorName: 'RangeError' }] }, issue: 1914 },
    },
  };
}

function results(overrides: Record<string, Partial<ResultsFile['documents'][number]['checks']>> = {}): ResultsFile {
  const base: ResultsFile['documents'] = [
    { sha256: sha('a'), checks: all(PASS) },
    { sha256: sha('b'), checks: { ...all(PASS), acceptAll: markup, rejectAll: markup } },
    { sha256: sha('c'), checks: { ...all(PASS), acceptAll: { status: 'error', errorName: 'RangeError' } } },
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

  it('needs no entry for a document without text, and reports one whose text the product misses', () => {
    const noText: StableOutcome = { status: 'not-applicable', reason: 'no-text' };
    const missed: StableOutcome = { status: 'not-applicable', reason: 'no-editable-paragraph' };
    const quiet = results({ [sha('d')]: { sessionEdit: noText } });
    expect(compareWithBaseline(quiet, fixture(), full)).toEqual([]);
    expect(buildBaseline(quiet, fixture(), fixture().documentSet, [sha('a')]).exceptions[sha('d')]).toBeUndefined();
    expect(compareWithBaseline(results({ [sha('d')]: { sessionEdit: missed } }), fixture(), full))
      .toEqual([{ kind: 'changed', sha256: sha('d'), check: 'sessionEdit', baseline: PASS, actual: missed }]);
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
      externalShas: [sha('b'), sha('c'), sha('d'), sha('e')],
      pin: { pinnedCommitSha: 'other', manifestSha256: 'feed' },
      manifestSha256: 'beef',
    });
    expect(diffs.map((d) => (d.kind === 'pin-mismatch' ? d.field : d.kind))).toEqual([
      'pinnedCommitSha', 'fetched manifest.json SHA-256', 'externalDocumentCount', 'missing', 'stale-entry',
    ]);
  });

  it('reports duplicate result records for one document', () => {
    const r = results();
    r.documents.push({ sha256: sha('d'), checks: all(PASS) });
    expect(compareWithBaseline(r, fixture(), full)).toEqual([{ kind: 'duplicate', sha256: sha('d'), count: 2 }]);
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
    const r = results({ [sha('a')]: { roundTrip: { status: 'fail', reason: 'xml-part-changed' } }, [sha('d')]: all<StableOutcome>({ status: 'refused', code: 'X' }) });
    const next = buildBaseline(r, prev, set, [sha('a')]);
    expect(next.exceptions[sha('a')]!.issue).toBeNull();
    expect(next.exceptions[sha('b')]!.issue).toBe(1916);
    expect(next.exceptions[sha('d')]!.intended).toBe('strict format');
    expect(next.unstable[sha('c')]!.issue).toBe(1914);
    expect(baselineProblems(next)).toEqual([`${sha('a')}: needs exactly one of an issue number or an intended reason`]);
  });

  it('refuses to write when an unstable document leaves its allowed list, and never widens the list', () => {
    const r = results({ [sha('c')]: { acceptAll: { status: 'error', errorName: 'TypeError' } } });
    expect(writeRefusals(r, fixture())).toEqual([
      `${sha('c')} acceptAll: unstable document gave error:TypeError, outside [pass, error:RangeError]; edit its allowed list by hand`,
    ]);
    expect(buildBaseline(r, fixture(), set, [sha('a')]).unstable).toEqual(fixture().unstable);
  });

  it('refuses to write from duplicate result records', () => {
    const r = results();
    r.documents.push(r.documents[0]!);
    expect(writeRefusals(r, fixture())).toEqual([`${sha('a')}: 2 result records`]);
  });

  it('moves no document into or out of unstable', () => {
    const b = fixture();
    const r = results();
    r.documents = r.documents.filter((d) => d.sha256 !== sha('c'));
    expect(buildBaseline(r, b, set, [sha('a')]).unstable).toEqual(b.unstable);
  });

  it('in-repo-only write rewrites in-repo entries and keeps external entries, pin and unstable', () => {
    const prev = fixture();
    prev.exceptions[sha('a')] = { checks: all(markup), issue: 7 };
    const r: ResultsFile = { schemaVersion: 1, documents: [{ sha256: sha('e'), checks: all({ status: 'error', errorName: 'Error' }) }] };
    const out = buildInRepoBaseline(r, prev, [sha('e')]);
    if (!('baseline' in out)) throw new Error(out.refusals.join('; '));
    expect(out.baseline.inRepo).toEqual([sha('e')]);
    expect(Object.keys(out.baseline.exceptions)).toEqual([sha('b'), sha('e')]);
    expect(out.baseline.exceptions[sha('e')]!.issue).toBeNull();
    expect(out.baseline.documentSet).toEqual(prev.documentSet);
    expect(out.baseline.unstable).toEqual(prev.unstable);
  });

  it('in-repo-only write refuses an unstable in-repo document and a result outside the in-repo set', () => {
    const r: ResultsFile = { schemaVersion: 1, documents: [{ sha256: sha('c'), checks: all(PASS) }] };
    expect(buildInRepoBaseline(r, fixture(), [sha('c')])).toEqual({ refusals: [`${sha('c')}: in-repo document is listed as unstable`] });
    expect(buildInRepoBaseline(r, fixture(), [sha('a')])).toEqual({ refusals: [`${sha('c')}: result for a document that is not in-repo`] });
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
    const docs = listInRepoDocuments();
    const now = new Set(docs.map((d) => d.sha256));
    const recorded = new Set(committed.inRepo);
    const problems = [
      ...docs.filter((d) => !recorded.has(d.sha256)).map((d) => `added: ${d.label} ${d.sha256.slice(0, 12)}`),
      ...committed.inRepo.filter((h) => !now.has(h)).map((h) => `removed: ${h}`),
    ];
    const fix = 'npx tsx scripts/run_document_checks.ts --output results.json --write-baseline --in-repo-only';
    expect(problems.length === 0 ? '' : `${[...new Set(problems)].join('\n')}\nupdate the baseline with: ${fix}`).toBe('');
  });

  it('the workflow path filter covers every in-repo document root', () => {
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/document-checks.yml'), 'utf8');
    const patterns = [...workflow.matchAll(/^\s*-\s*'([^']+)\/\*\*'\s*$/gm)].map((m) => m[1]!);
    const uncovered = IN_REPO_DOCUMENT_ROOTS.filter((root) => !patterns.some((p) => root === p || root.startsWith(`${p}/`)));
    expect(uncovered).toEqual([]);
  });
});

describe('document checks — in-repo documents match the baseline', () => {
  const documents = dedupeDocuments(listInRepoDocuments()).filter((d) => statSync(d.absolutePath).size <= VITEST_DOCUMENT_MAX_BYTES);

  it('every in-repo document under the size cap gives its recorded result for every check', async () => {
    const r: ResultsFile = { schemaVersion: 1, documents: [] };
    for (const entry of documents) {
      const bytes = readFileSync(entry.absolutePath);
      const record = hashMismatchRecord(entry.sha256, bytes) ?? await runDocumentChecks(entry.sha256, bytes, entry.format);
      r.documents.push({ sha256: entry.sha256, checks: Object.fromEntries(CHECK_NAMES.map((n) => [n, stableOutcome(record.checks[n])])) as ResultsFile['documents'][number]['checks'] });
    }
    const labels = new Map(documents.map((d) => [d.sha256, d.label]));
    const diffs = compareWithBaseline(r, committed, { externalShas: null, expect: 'results-only' });
    expect(diffs.map((d) => formatDifference(d, (s) => labels.get(s) ?? ''))).toEqual([]);
  }, 120_000);
});

describe('document checks — runner input checks', () => {
  const script = join(REPO_ROOT, 'scripts/run_document_checks.ts');
  const run = (args: string[], setDir: string) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, SAFE_DOCX_TEST_DOCUMENTS_DIR: setDir }, timeout: 110_000,
  });

  it('marks bytes that do not hash to the record SHA-256 as a harness failure', async () => {
    const bytes = await buildDocxFromBodyXml('<w:p/>');
    expect(hashMismatchRecord(sha256Hex(bytes), bytes)).toBeNull();
    const r = hashMismatchRecord('0'.repeat(64), bytes)!;
    for (const n of CHECK_NAMES) expect(r.checks[n]).toMatchObject({ status: 'error', errorName: 'HarnessRead:HashMismatch' });
  });

  it('a set whose manifest is intact but one file was replaced fails the run with HarnessRead:HashMismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'doc-checks-set-'));
    try {
      const named = await buildDocxFromBodyXml('<w:p><w:r><w:t>a</w:t></w:r></w:p>');
      const replaced = await buildDocxFromBodyXml('<w:p><w:r><w:t>b</w:t></w:r></w:p>');
      writeFileSync(join(dir, 'a.docx'), replaced);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ files: [{ path: 'a.docx', sha256: sha256Hex(named), size: named.length, format: 'docx' }] }));
      const out = join(dir, 'results.json');
      const res = run(['--output', out, '--no-in-repo'], dir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('HarnessRead:HashMismatch');
      const written = JSON.parse(readFileSync(out, 'utf8')) as ResultsFile;
      expect(written.documents[0]!.checks.acceptAll).toEqual({ status: 'error', errorName: 'HarnessRead:HashMismatch' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('refuses --write-baseline with exit 2 when the external manifest is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'doc-checks-set-'));
    try {
      const res = run(['--output', join(dir, 'r.json'), '--write-baseline'], dir);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('--write-baseline refused: cannot read the external set manifest');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
