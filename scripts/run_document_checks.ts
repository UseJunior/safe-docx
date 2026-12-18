#!/usr/bin/env -S npx tsx
/**
 * Runs the document checks (round trip, accept all, reject all) over the
 * in-repo document set and, when SAFE_DOCX_TEST_DOCUMENTS_DIR is set, the
 * external set, outside vitest.
 *
 *   tsx scripts/run_document_checks.ts --output results.json
 *     [--concurrency N] [--limit N] [--only <sha-prefix>]
 *     [--timeout-ms N] [--timings timings.json] [--details details.json]
 *     [--no-in-repo] [--check-baseline | --write-baseline [--in-repo-only]]
 *
 * --check-baseline compares the results with
 * packages/docx-core/src/testing/document-checks/baseline.json and prints one
 * line per difference. --write-baseline rewrites that file from a complete
 * run (no --limit, --only or --no-in-repo; external set present; no harness
 * failure or timeout). --write-baseline --in-repo-only runs the in-repo
 * documents only and rewrites just their part of the baseline (inRepo and
 * their exceptions), for adding or removing a fixture without the external set.
 *
 * Exit codes:
 *   0  run complete; with --check-baseline no difference (when the external
 *      set is absent only the in-repo documents were compared, and the
 *      summary line says so); with --write-baseline the file was written
 *   1  harness failure, document without a record or watchdog timeout; or,
 *      with --check-baseline, at least one difference from the baseline
 *   2  bad arguments, unreadable baseline or external manifest, or
 *      --write-baseline refused (the reason is printed)
 *
 * Each document runs in a child process. A child that crashes, runs out of
 * memory or exceeds the per-document watchdog is killed, the document is
 * recorded (`error` / `timeout`) and a fresh child takes the rest.
 *
 * A watchdog hit depends on host load, so it is not a result: the run still
 * completes and records `timeout`, but exits non-zero and lists those
 * documents as incomplete. A results file from such a run must not become a
 * baseline. Harness failures (bad worker replies, IPC send errors, startup
 * failures, harness read errors) also exit non-zero.
 *
 * The results file is deterministic: documents sorted by SHA-256, stable
 * outcome fields only, no timings or paths. Timings go to stderr and, with
 * --timings, to a separate file; human detail goes to --details.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHECK_NAMES,
  CHECK_STATUSES,
  type CheckOutcome,
  type DocumentCheckRecord,
  stableOutcome,
} from '../packages/docx-core/src/testing/document-checks/types.js';
import {
  type DocumentEntry,
  EXTERNAL_SET_ENV,
  listDocumentSet,
  listExternalDocuments,
  listInRepoDocuments,
  sha256Hex,
} from '../packages/docx-core/src/testing/document-checks/document-set.js';
import {
  type Baseline,
  type ResultsFile,
  baselineJson,
  buildBaseline,
  buildInRepoBaseline,
  compareWithBaseline,
  writeRefusals,
  formatDifference,
} from '../packages/docx-core/src/testing/document-checks/baseline.js';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_TIMEOUT_MS = 120_000;
const CHILD_HEAP_MB = 4096;
const STARTUP_TIMEOUT_MS = 60_000;
const CHECKS_DIR = resolve(SCRIPT_PATH, '../../packages/docx-core/src/testing/document-checks');
export const BASELINE_PATH = resolve(CHECKS_DIR, 'baseline.json');
const PIN_PATH = resolve(CHECKS_DIR, 'test-documents.pin.json');

interface Options {
  output: string | null;
  concurrency: number;
  limit: number | null;
  only: string | null;
  timeoutMs: number;
  timings: string | null;
  details: string | null;
  inRepo: boolean;
  baseline: 'none' | 'check' | 'write';
  inRepoOnly: boolean;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = {
    output: null, concurrency: 2, limit: null, only: null, timeoutMs: DEFAULT_TIMEOUT_MS,
    timings: null, details: null, inRepo: true, baseline: 'none', inRepoOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = (): string => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    const positive = (raw: string): number => {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`${arg} needs a positive integer`);
      return n;
    };
    switch (arg) {
      case '--output': opts.output = value(); break;
      case '--concurrency': opts.concurrency = positive(value()); break;
      case '--limit': opts.limit = positive(value()); break;
      case '--only': opts.only = value().toLowerCase(); break;
      case '--timeout-ms': opts.timeoutMs = positive(value()); break;
      case '--timings': opts.timings = value(); break;
      case '--details': opts.details = value(); break;
      case '--no-in-repo': opts.inRepo = false; break;
      case '--in-repo-only': opts.inRepoOnly = true; break;
      case '--check-baseline':
      case '--write-baseline': {
        const mode = arg === '--check-baseline' ? 'check' : 'write';
        if (opts.baseline !== 'none' && opts.baseline !== mode) throw new Error('--check-baseline and --write-baseline exclude each other');
        opts.baseline = mode;
        break;
      }
      default: throw new Error(`unknown argument ${arg}`);
    }
  }
  if (!opts.output) throw new Error('--output <file> is required');
  if (opts.baseline === 'write') {
    const partial = [opts.limit !== null && '--limit', opts.only !== null && '--only', !opts.inRepo && '--no-in-repo'].filter(Boolean);
    if (partial.length > 0) throw new Error(`--write-baseline needs a complete run; remove ${partial.join(', ')}`);
  }
  if (opts.inRepoOnly && opts.baseline !== 'write') throw new Error('--in-repo-only goes with --write-baseline');
  return opts;
}

// ── child side ──────────────────────────────────────────────────────────────

async function childMain(): Promise<void> {
  const { hashMismatchRecord, runDocumentChecks } = await import('../packages/docx-core/src/testing/document-checks/run-document-checks.js');
  process.on('message', async (msg: { sha256: string; path: string; format: string }) => {
    let record: DocumentCheckRecord;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(msg.path); // the one read; its SHA-256 is verified below
    } catch (error) {
      const outcome: CheckOutcome = { status: 'error', errorName: 'HarnessRead:ReadFailed', message: (error as Error).message };
      process.send!(allChecks(outcome, msg.sha256));
      return;
    }
    try {
      record = hashMismatchRecord(msg.sha256, bytes) ?? await runDocumentChecks(msg.sha256, bytes, msg.format);
    } catch (error) {
      const outcome: CheckOutcome = { status: 'error', errorName: error instanceof Error ? error.constructor.name : 'unknown' };
      record = { sha256: msg.sha256, checks: { roundTrip: outcome, acceptAll: outcome, rejectAll: outcome } };
    }
    process.send!(record);
  });
  process.send!({ ready: true });
}

// ── parent side ─────────────────────────────────────────────────────────────

function allChecks(outcome: CheckOutcome, sha256: string): DocumentCheckRecord {
  return { sha256, checks: { roundTrip: outcome, acceptAll: outcome, rejectAll: outcome } };
}

interface Timed { record: DocumentCheckRecord; ms: number }

/** Error names that mean the harness itself failed, not the product. */
export const HARNESS_FAILURE_ERROR_NAMES = ['ChildStartFailed', 'HarnessReplyMismatch', 'HarnessSendFailed'];

export function isHarnessFailure(outcome: CheckOutcome): boolean {
  return outcome.status === 'error'
    && (outcome.errorName.startsWith('HarnessRead:') || HARNESS_FAILURE_ERROR_NAMES.includes(outcome.errorName));
}

function isOutcome(value: unknown): value is CheckOutcome {
  if (!value || typeof value !== 'object') return false;
  const status = (value as { status?: unknown }).status;
  return typeof status === 'string' && (CHECK_STATUSES as readonly string[]).includes(status);
}

/**
 * A worker reply is recorded only when it is a record for the document sent:
 * `sha256` equal to the expected string and an outcome with a known status
 * for every check. Returns null otherwise.
 */
export function validateReply(reply: unknown, sha256: string): DocumentCheckRecord | null {
  if (!reply || typeof reply !== 'object') return null;
  const record = reply as { sha256?: unknown; checks?: unknown };
  if (typeof record.sha256 !== 'string' || record.sha256 !== sha256) return null;
  if (!record.checks || typeof record.checks !== 'object') return null;
  const checks = record.checks as Record<string, unknown>;
  if (!CHECK_NAMES.every((name) => isOutcome(checks[name]))) return null;
  return reply as DocumentCheckRecord;
}

/** True when any check of the record hit the watchdog. */
export function isIncomplete(record: DocumentCheckRecord): boolean {
  return CHECK_NAMES.some((name) => record.checks[name].status === 'timeout');
}

/**
 * Split records into those that make the run fail: harness failures and
 * incomplete (timed-out) documents. The run exits 0 only when both are empty
 * and every document has a record.
 */
export function classifyRecords<T extends { record: DocumentCheckRecord }>(results: T[]): { harnessFailures: T[]; incomplete: T[] } {
  return {
    harnessFailures: results.filter((r) => CHECK_NAMES.some((n) => isHarnessFailure(r.record.checks[n]))),
    incomplete: results.filter((r) => isIncomplete(r.record)),
  };
}

interface Pending {
  sha256: string;
  settle: (record: DocumentCheckRecord) => void;
}

/**
 * One child process. Lifetime `message`/`exit`/`error` handlers are installed
 * once per child; every failure path clears the child so the next document
 * gets a fresh one.
 */
class Worker {
  private child: ChildProcess | null = null;
  private pending: Pending | null = null;
  private onReady: (() => void) | null = null;
  private onStartFailed: ((error: Error) => void) | null = null;

  constructor(private readonly startupTimeoutMs: number) {}

  private discard(): void {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }

  private start(): Promise<void> {
    const child = fork(SCRIPT_PATH, ['--child'], {
      execArgv: ['--import', 'tsx', `--max-old-space-size=${CHILD_HEAP_MB}`],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    this.child = child;
    const died = (reason: string) => {
      if (this.child !== child) return; // already replaced
      this.child = null;
      if (this.onStartFailed) { this.onStartFailed(new Error(reason)); return; }
      if (this.pending) {
        const { sha256, settle } = this.pending;
        this.pending = null;
        settle(allChecks({ status: 'error', errorName: reason }, sha256));
      }
    };
    child.on('message', (m: unknown) => {
      if (this.child !== child) return;
      if ((m as { ready?: boolean }).ready) { this.onReady?.(); return; }
      if (!this.pending) return;
      const { sha256, settle } = this.pending;
      this.pending = null;
      const record = validateReply(m, sha256);
      if (!record) {
        this.discard();
        settle(allChecks({ status: 'error', errorName: 'HarnessReplyMismatch' }, sha256));
        return;
      }
      settle(record);
    });
    child.on('exit', (code, signal) => died(signal ? `ChildKilled:${signal}` : `ChildExited:${code}`));
    child.on('error', () => {
      // died() clears this.child, so kill the captured process directly.
      died('ChildProcessError');
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    return new Promise<void>((resolveStart, rejectStart) => {
      const timer = setTimeout(() => { this.onStartFailed?.(new Error('startup timeout')); }, this.startupTimeoutMs);
      this.onReady = () => { clearTimeout(timer); this.onReady = null; this.onStartFailed = null; resolveStart(); };
      this.onStartFailed = (error) => {
        clearTimeout(timer);
        this.onReady = null;
        this.onStartFailed = null;
        this.discard();
        rejectStart(error);
      };
    });
  }

  async run(doc: DocumentEntry, timeoutMs: number): Promise<Timed> {
    if (!this.child) {
      try {
        await this.start();
      } catch (error) {
        return { record: allChecks({ status: 'error', errorName: 'ChildStartFailed', message: (error as Error).message }, doc.sha256), ms: 0 };
      }
    }
    const child = this.child!;
    const started = Date.now();
    return new Promise<Timed>((resolveRun) => {
      const timer = setTimeout(() => {
        if (!this.pending) return;
        this.pending = null;
        this.discard();
        resolveRun({ record: allChecks({ status: 'timeout' }, doc.sha256), ms: Date.now() - started });
      }, timeoutMs);
      this.pending = {
        sha256: doc.sha256,
        settle: (record) => { clearTimeout(timer); resolveRun({ record, ms: Date.now() - started }); },
      };
      const sendFailed = (error: unknown): void => {
        if (!this.pending || this.pending.sha256 !== doc.sha256) return;
        this.pending = null;
        clearTimeout(timer);
        this.discard();
        const message = error instanceof Error ? error.message : String(error);
        resolveRun({ record: allChecks({ status: 'error', errorName: 'HarnessSendFailed', message }, doc.sha256), ms: Date.now() - started });
      };
      try {
        // An asynchronous IPC error arrives in the callback, not as a throw.
        child.send({ sha256: doc.sha256, path: doc.absolutePath, format: doc.format }, (error) => { if (error) sendFailed(error); });
      } catch (error) {
        sendFailed(error);
      }
    });
  }

  stop(): void {
    this.discard();
  }
}

export function formatSummary(records: DocumentCheckRecord[]): string {
  const header = ['check', ...CHECK_STATUSES];
  const rows = CHECK_NAMES.map((name) => [
    name,
    ...CHECK_STATUSES.map((status) => String(records.filter((r) => r.checks[name].status === status).length)),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ');
  return [line(header), ...rows.map(line)].join('\n');
}

export function resultsJson(records: DocumentCheckRecord[]): string {
  const documents = [...records]
    .sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0))
    .map((r) => ({
      sha256: r.sha256,
      checks: Object.fromEntries(CHECK_NAMES.map((name) => [name, stableOutcome(r.checks[name])])),
    }));
  return `${JSON.stringify({ schemaVersion: 1, documents }, null, 2)}\n`;
}

async function parentMain(argv: string[]): Promise<number> {
  let opts: Options;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`run_document_checks: ${(error as Error).message}\n`);
    return 2;
  }
  const externalDir = opts.inRepoOnly ? null : (process.env[EXTERNAL_SET_ENV] || null);
  if (opts.baseline === 'write' && !externalDir && !opts.inRepoOnly) {
    process.stderr.write(`run_document_checks: --write-baseline needs the external set (${EXTERNAL_SET_ENV})\n`);
    return 2;
  }
  let previous: Baseline | null = null;
  if (opts.baseline !== 'none') {
    try {
      previous = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
    } catch (error) {
      if (opts.baseline === 'check' || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        process.stderr.write(`run_document_checks: cannot read ${BASELINE_PATH}: ${(error as Error).message}\n`);
        return 2;
      }
    }
  }
  let docs: DocumentEntry[];
  try {
    docs = listDocumentSet(opts.inRepoOnly ? {} : process.env, { inRepo: opts.inRepo });
  } catch (error) {
    const what = opts.baseline === 'write' ? '--write-baseline refused: ' : '';
    process.stderr.write(`run_document_checks: ${what}cannot read the external set manifest: ${(error as Error).message}\n`);
    return 2;
  }
  if (opts.only) docs = docs.filter((d) => d.sha256.startsWith(opts.only!));
  if (opts.limit !== null) docs = docs.slice(0, opts.limit);
  process.stderr.write(`run_document_checks: ${docs.length} document(s), concurrency ${opts.concurrency}\n`);

  const started = Date.now();
  const results: Array<Timed & { doc: DocumentEntry }> = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(opts.concurrency, docs.length) }, () => new Worker(STARTUP_TIMEOUT_MS));
  await Promise.all(workers.map(async (worker) => {
    while (next < docs.length) {
      const doc = docs[next++]!;
      const timed = await worker.run(doc, opts.timeoutMs);
      results.push({ ...timed, doc });
      if (results.length % 50 === 0) {
        process.stderr.write(`  ${results.length}/${docs.length}\n`);
        // Partial results, so a run killed by an outer time limit still leaves a file.
        writeFileSync(resolve(opts.output!), resultsJson(results.map((r) => r.record)));
      }
    }
    worker.stop();
  }));
  const wallMs = Date.now() - started;

  const records = results.map((r) => r.record);
  const resultsText = resultsJson(records);
  writeFileSync(resolve(opts.output!), resultsText);
  if (opts.timings) {
    const timings = [...results].sort((a, b) => b.ms - a.ms).map((r) => ({ sha256: r.doc.sha256, label: r.doc.label, ms: r.ms }));
    writeFileSync(resolve(opts.timings), `${JSON.stringify({ wallMs, documents: timings }, null, 2)}\n`);
  }
  if (opts.details) {
    const details = [...results]
      .sort((a, b) => (a.doc.sha256 < b.doc.sha256 ? -1 : 1))
      .filter((r) => CHECK_NAMES.some((n) => r.record.checks[n].status !== 'pass'))
      .map((r) => ({ sha256: r.doc.sha256, label: r.doc.label, checks: r.record.checks }));
    writeFileSync(resolve(opts.details), `${JSON.stringify(details, null, 2)}\n`);
  }
  process.stderr.write(`wall time ${(wallMs / 1000).toFixed(1)}s\n`);
  for (const slow of [...results].sort((a, b) => b.ms - a.ms).slice(0, 10)) {
    process.stderr.write(`  ${slow.ms}ms ${slow.doc.sha256.slice(0, 12)} ${slow.doc.label}\n`);
  }
  process.stdout.write(`${formatSummary(records)}\n`);

  // Exit status: see the table at the top of this file. Harness failures and
  // timeouts exit 1 whatever the baseline says.
  const recorded = new Set(records.map((r) => r.sha256));
  const missing = docs.filter((d) => !recorded.has(d.sha256));
  const { harnessFailures, incomplete } = classifyRecords(results);
  let code = 0;
  if (missing.length > 0 || harnessFailures.length > 0) {
    process.stderr.write(`run_document_checks: harness failure on ${harnessFailures.length} document(s), ${missing.length} without a record\n`);
    for (const r of harnessFailures) {
      const names = CHECK_NAMES.map((n) => r.record.checks[n]).filter(isHarnessFailure).map((o) => (o as { errorName: string }).errorName);
      process.stderr.write(`  ${r.doc.sha256} ${r.doc.label} ${[...new Set(names)].join(',')}\n`);
    }
    for (const d of missing) process.stderr.write(`  ${d.sha256} ${d.label} no record\n`);
    code = 1;
  }
  if (incomplete.length > 0) {
    process.stderr.write(`run_document_checks: incomplete (watchdog timeout after ${opts.timeoutMs}ms) on ${incomplete.length} document(s); do not use this results file as a baseline\n`);
    for (const r of incomplete) process.stderr.write(`  ${r.doc.sha256} ${r.doc.label} timeout\n`);
    code = 1;
  }
  if (opts.baseline === 'none') return code;

  const labels = new Map(docs.map((d) => [d.sha256, d.label]));
  const label = (sha: string) => labels.get(sha) ?? '';
  const pin = JSON.parse(readFileSync(PIN_PATH, 'utf8')) as { pinnedCommitSha: string; manifestSha256: string };
  const externalShas = externalDir ? listExternalDocuments(externalDir).map((d) => d.sha256) : null;
  const manifestSha256 = externalDir ? sha256Hex(readFileSync(resolve(externalDir, 'manifest.json'))) : null;
  const parsed = JSON.parse(resultsText) as ResultsFile;
  const partial = opts.limit !== null || opts.only !== null || !opts.inRepo;

  if (opts.baseline === 'write') {
    if (code !== 0) {
      process.stderr.write('run_document_checks: --write-baseline refused: the run had a harness failure, a missing record or a timeout\n');
      return 2;
    }
    if (!previous && opts.inRepoOnly) {
      process.stderr.write('run_document_checks: --write-baseline refused: --in-repo-only needs an existing baseline\n');
      return 2;
    }
    const refusals = writeRefusals(parsed, previous);
    if (refusals.length > 0) {
      for (const r of refusals) process.stderr.write(`run_document_checks: --write-baseline refused: ${r}\n`);
      return 2;
    }
    if (opts.inRepoOnly) {
      const built = buildInRepoBaseline(parsed, previous!, records.map((r) => r.sha256));
      if ('refusals' in built) {
        for (const r of built.refusals) process.stderr.write(`run_document_checks: --write-baseline refused: ${r}\n`);
        return 2;
      }
      writeFileSync(BASELINE_PATH, baselineJson(built.baseline));
      const unexplained = Object.entries(built.baseline.exceptions).filter(([sha, e]) => e.issue === null && labels.has(sha));
      process.stdout.write(`baseline written (in-repo part only): ${built.baseline.inRepo.length} in-repo document(s)\n`);
      for (const [sha] of unexplained) process.stdout.write(`  needs an issue number or intended reason: ${label(sha)} ${sha.slice(0, 12)}\n`);
      return 0;
    }
    if (manifestSha256 !== pin.manifestSha256) {
      process.stderr.write(`run_document_checks: --write-baseline refused: manifest.json SHA-256 ${manifestSha256} differs from the pin ${pin.manifestSha256}\n`);
      return 2;
    }
    const inRepo = listInRepoDocuments().map((d) => d.sha256);
    const documentSet = { pinnedCommitSha: pin.pinnedCommitSha, manifestSha256: pin.manifestSha256, externalDocumentCount: new Set(externalShas).size };
    if (previous) {
      const moved = compareWithBaseline(parsed, previous, { externalShas, manifestSha256, pin, expect: 'all' });
      for (const d of moved) process.stdout.write(`baseline change: ${formatDifference(d, label)}\n`);
    }
    const next = buildBaseline(parsed, previous, documentSet, inRepo);
    writeFileSync(BASELINE_PATH, baselineJson(next));
    const unexplained = Object.entries(next.exceptions).filter(([, e]) => e.issue === null);
    process.stdout.write(`baseline written: ${Object.keys(next.exceptions).length} exception(s), ${Object.keys(next.unstable).length} unstable, ${next.inRepo.length} in-repo document(s)\n`);
    for (const [sha] of unexplained) process.stdout.write(`  needs an issue number or intended reason: ${label(sha)} ${sha.slice(0, 12)}\n`);
    return 0;
  }

  const diffs = compareWithBaseline(parsed, previous!, {
    externalShas, manifestSha256, pin, expect: partial ? 'results-only' : 'all',
  });
  for (const d of diffs) process.stdout.write(`baseline difference: ${formatDifference(d, label)}\n`);
  const scope = externalDir ? 'in-repo and external documents' : 'in-repo documents only; the external set was not checked';
  if (diffs.length > 0) {
    process.stdout.write(`run_document_checks: ${diffs.length} difference(s) from the baseline (${scope})\n`);
    return 1;
  }
  process.stdout.write(`run_document_checks: ${records.length} document(s) match the baseline (${scope}${partial ? ', partial run' : ''})\n`);
  return code;
}

if (process.argv.includes('--child')) {
  void childMain();
} else if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  parentMain(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
