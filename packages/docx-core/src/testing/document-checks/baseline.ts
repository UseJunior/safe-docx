/**
 * The recorded results of the document checks (baseline.json) and the
 * comparison of a run's results with them (#1908). See README.md.
 *
 * Every document the baseline covers passes all three checks unless it is
 * listed under `exceptions` (one recorded result per check) or `unstable`
 * (a list of allowed results per check). The covered documents are the
 * in-repo documents listed under `inRepo` plus every document of the
 * external set that `documentSet` pins.
 */
import { CHECK_NAMES, type CheckName, type StableOutcome } from './types.js';

export const BASELINE_SCHEMA_VERSION = 1;

/** One run's results file, as `scripts/run_document_checks.ts` writes it. */
export interface ResultsFile {
  schemaVersion: number;
  documents: Array<{ sha256: string; checks: Record<CheckName, StableOutcome> }>;
}

export interface BaselineException {
  checks: Record<CheckName, StableOutcome>;
  /** GitHub issue that tracks the failure; null only in a freshly written, not yet annotated file. */
  issue?: number | null;
  /** Why the result is intended (no issue). */
  intended?: string;
}

export interface BaselineUnstable {
  checks: Record<CheckName, StableOutcome[]>;
  issue: number | null;
}

export interface Baseline {
  schemaVersion: number;
  documentSet: {
    pinnedCommitSha: string;
    manifestSha256: string;
    /** Distinct SHA-256 values in the external set's manifest. */
    externalDocumentCount: number;
  };
  inRepo: string[];
  exceptions: Record<string, BaselineException>;
  unstable: Record<string, BaselineUnstable>;
}

export type BaselineDifference =
  | { kind: 'pin-mismatch'; field: string; baseline: string; actual: string }
  | { kind: 'changed'; sha256: string; check: CheckName; baseline: StableOutcome; actual: StableOutcome }
  | { kind: 'unstable-outside'; sha256: string; check: CheckName; allowed: StableOutcome[]; actual: StableOutcome }
  | { kind: 'not-covered'; sha256: string }
  | { kind: 'missing'; sha256: string }
  | { kind: 'stale-entry'; sha256: string };

export interface CompareOptions {
  /**
   * SHA-256 values of the external set as fetched (from its manifest), or
   * null when the external set was not available: then only in-repo
   * documents are expected and compared.
   */
  externalShas: readonly string[] | null;
  /** The SHA-256 of the fetched manifest.json, compared with the baseline when given. */
  manifestSha256?: string | null;
  /** The repository's pin (test-documents.pin.json), compared with the baseline when given. */
  pin?: { pinnedCommitSha: string; manifestSha256: string } | null;
  /**
   * 'all': every covered document must be in the results.
   * 'results-only': compare the documents in the results only (a partial
   * run, such as the vitest subset); no `missing` or `stale-entry`.
   */
  expect: 'all' | 'results-only';
}

const PASS: StableOutcome = { status: 'pass' };

export function outcomeKey(outcome: StableOutcome): string {
  switch (outcome.status) {
    case 'pass': return 'pass';
    case 'timeout': return 'timeout';
    case 'fail': return `fail:${outcome.reason}`;
    case 'refused': return `refused:${outcome.code}`;
    case 'error': return `error:${outcome.errorName}`;
    case 'not-applicable': return `not-applicable:${outcome.reason}`;
  }
}

/** The recorded outcome of one check of one covered, stable document. */
export function expectedOutcome(baseline: Baseline, sha256: string, check: CheckName): StableOutcome {
  return baseline.exceptions[sha256]?.checks[check] ?? PASS;
}

export function compareWithBaseline(results: ResultsFile, baseline: Baseline, opts: CompareOptions): BaselineDifference[] {
  const diffs: BaselineDifference[] = [];
  const set = baseline.documentSet;
  const pinField = (field: string, b: string | number, actual: string | number) => {
    if (String(b) !== String(actual)) diffs.push({ kind: 'pin-mismatch', field, baseline: String(b), actual: String(actual) });
  };
  if (opts.pin) {
    pinField('pinnedCommitSha', set.pinnedCommitSha, opts.pin.pinnedCommitSha);
    pinField('manifestSha256', set.manifestSha256, opts.pin.manifestSha256);
  }
  if (opts.manifestSha256) pinField('fetched manifest.json SHA-256', set.manifestSha256, opts.manifestSha256);
  const external = opts.externalShas ? new Set(opts.externalShas) : null;
  if (external) pinField('externalDocumentCount', set.externalDocumentCount, external.size);

  const covered = new Set<string>([...baseline.inRepo, ...(external ?? [])]);
  const seen = new Set<string>();
  for (const doc of results.documents) {
    seen.add(doc.sha256);
    if (!covered.has(doc.sha256)) { diffs.push({ kind: 'not-covered', sha256: doc.sha256 }); continue; }
    const unstable = baseline.unstable[doc.sha256];
    for (const check of CHECK_NAMES) {
      const actual = doc.checks[check];
      if (unstable) {
        const allowed = unstable.checks[check];
        if (!allowed.some((o) => outcomeKey(o) === outcomeKey(actual))) {
          diffs.push({ kind: 'unstable-outside', sha256: doc.sha256, check, allowed, actual });
        }
        continue;
      }
      const expected = expectedOutcome(baseline, doc.sha256, check);
      if (outcomeKey(expected) !== outcomeKey(actual)) {
        diffs.push({ kind: 'changed', sha256: doc.sha256, check, baseline: expected, actual });
      }
    }
  }
  if (opts.expect === 'all') {
    for (const sha of [...covered].sort()) if (!seen.has(sha)) diffs.push({ kind: 'missing', sha256: sha });
    // With the external set absent, entries for external documents cannot be judged.
    if (external) {
      const entries = new Set([...Object.keys(baseline.exceptions), ...Object.keys(baseline.unstable)]);
      for (const sha of [...entries].sort()) if (!covered.has(sha)) diffs.push({ kind: 'stale-entry', sha256: sha });
    }
  }
  return diffs;
}

/** One line per difference. `label` maps a SHA-256 to the document's path as known at run time. */
export function formatDifference(d: BaselineDifference, label: (sha256: string) => string = () => ''): string {
  const who = (sha: string) => `${label(sha) || '(unknown path)'} ${sha.slice(0, 12)}`;
  switch (d.kind) {
    case 'pin-mismatch': return `document set: ${d.field} ${d.baseline} -> ${d.actual}`;
    case 'changed': return `${who(d.sha256)} ${d.check}: ${outcomeKey(d.baseline)} -> ${outcomeKey(d.actual)}`;
    case 'unstable-outside': return `${who(d.sha256)} ${d.check}: one of [${d.allowed.map(outcomeKey).join(', ')}] -> ${outcomeKey(d.actual)}`;
    case 'not-covered': return `${who(d.sha256)}: not in the baseline -> new document`;
    case 'missing': return `${who(d.sha256)}: in the baseline -> no result`;
    case 'stale-entry': return `${who(d.sha256)}: baseline entry -> document not in the set`;
  }
}

const bySha = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sortedRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(record).sort(bySha).map((k) => [k, record[k]!]));
}

function sameChecks(a: Record<CheckName, StableOutcome>, b: Record<CheckName, StableOutcome>): boolean {
  return CHECK_NAMES.every((c) => outcomeKey(a[c]) === outcomeKey(b[c]));
}

/**
 * Builds a baseline from a complete run. Annotations (`issue`, `intended`)
 * of an existing exception are kept when its results are unchanged; a new or
 * changed exception gets `issue: null`. An existing unstable entry stays; a
 * result outside its allowed list is added to the list (and reported by the
 * caller, which compares before writing).
 */
export function buildBaseline(
  results: ResultsFile,
  previous: Baseline | null,
  documentSet: Baseline['documentSet'],
  inRepo: readonly string[],
): Baseline {
  const exceptions: Record<string, BaselineException> = {};
  const unstable: Record<string, BaselineUnstable> = {};
  for (const doc of results.documents) {
    const prevUnstable = previous?.unstable[doc.sha256];
    if (prevUnstable) {
      const checks = Object.fromEntries(CHECK_NAMES.map((c) => {
        const allowed = [...prevUnstable.checks[c]];
        if (!allowed.some((o) => outcomeKey(o) === outcomeKey(doc.checks[c]))) allowed.push(doc.checks[c]);
        allowed.sort((x, y) => bySha(outcomeKey(x), outcomeKey(y)));
        return [c, allowed];
      })) as Record<CheckName, StableOutcome[]>;
      unstable[doc.sha256] = { checks, issue: prevUnstable.issue };
      continue;
    }
    if (CHECK_NAMES.every((c) => doc.checks[c].status === 'pass')) continue;
    const checks = Object.fromEntries(CHECK_NAMES.map((c) => [c, doc.checks[c]])) as Record<CheckName, StableOutcome>;
    const prev = previous?.exceptions[doc.sha256];
    if (prev && sameChecks(prev.checks, checks)) {
      exceptions[doc.sha256] = { checks, ...(prev.intended !== undefined ? { intended: prev.intended } : { issue: prev.issue ?? null }) };
    } else {
      exceptions[doc.sha256] = { checks, issue: null };
    }
  }
  return {
    schemaVersion: BASELINE_SCHEMA_VERSION,
    documentSet: { ...documentSet },
    inRepo: [...new Set(inRepo)].sort(bySha),
    exceptions: sortedRecord(exceptions),
    unstable: sortedRecord(unstable),
  };
}

/**
 * Serializes with one exception or unstable entry per line, so a changed
 * result is a one-line diff.
 */
export function baselineJson(b: Baseline): string {
  const entries = (record: Record<string, unknown>): string => {
    const keys = Object.keys(record);
    if (keys.length === 0) return '{}';
    return `{\n${keys.map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(record[k])}`).join(',\n')}\n  }`;
  };
  const inRepo = b.inRepo.length === 0 ? '[]' : `[\n${b.inRepo.map((s) => `    ${JSON.stringify(s)}`).join(',\n')}\n  ]`;
  return [
    '{',
    `  "schemaVersion": ${b.schemaVersion},`,
    `  "documentSet": ${JSON.stringify(b.documentSet)},`,
    `  "inRepo": ${inRepo},`,
    `  "exceptions": ${entries(b.exceptions)},`,
    `  "unstable": ${entries(b.unstable)}`,
    '}',
    '',
  ].join('\n');
}

/** Problems that make a baseline file unfit to commit. Empty when well formed. */
export function baselineProblems(b: Baseline): string[] {
  const problems: string[] = [];
  const isSorted = (keys: string[]) => keys.every((k, i) => i === 0 || bySha(keys[i - 1]!, k) < 0);
  const hex = /^[0-9a-f]{64}$/;
  if (b.schemaVersion !== BASELINE_SCHEMA_VERSION) problems.push(`schemaVersion is ${b.schemaVersion}`);
  if (!isSorted(b.inRepo)) problems.push('inRepo is not sorted or has duplicates');
  if (!isSorted(Object.keys(b.exceptions))) problems.push('exceptions are not sorted');
  if (!isSorted(Object.keys(b.unstable))) problems.push('unstable is not sorted');
  for (const sha of [...b.inRepo, ...Object.keys(b.exceptions), ...Object.keys(b.unstable)]) {
    if (!hex.test(sha)) problems.push(`${sha}: not a SHA-256`);
  }
  for (const [sha, e] of Object.entries(b.exceptions)) {
    if (CHECK_NAMES.every((c) => e.checks[c]?.status === 'pass')) problems.push(`${sha}: exception passes every check`);
    const hasIssue = typeof e.issue === 'number' && e.issue > 0;
    const hasIntended = typeof e.intended === 'string' && e.intended.trim().length > 0;
    if (hasIssue === hasIntended) problems.push(`${sha}: needs exactly one of an issue number or an intended reason`);
    if (CHECK_NAMES.some((c) => e.checks[c]?.status === 'timeout')) problems.push(`${sha}: a timeout is not a result`);
    if (b.unstable[sha]) problems.push(`${sha}: listed under both exceptions and unstable`);
  }
  for (const [sha, u] of Object.entries(b.unstable)) {
    if (!(typeof u.issue === 'number' && u.issue > 0)) problems.push(`${sha}: unstable entry needs an issue number`);
    if (CHECK_NAMES.some((c) => !Array.isArray(u.checks[c]) || u.checks[c].length === 0)) problems.push(`${sha}: unstable entry needs allowed results for every check`);
  }
  return problems;
}
