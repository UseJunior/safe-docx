#!/usr/bin/env -S npx tsx
/**
 * Runs the document checks (round trip, accept all, reject all) over the
 * in-repo document set and, when SAFE_DOCX_TEST_DOCUMENTS_DIR is set, the
 * external set, outside vitest.
 *
 *   tsx scripts/run_document_checks.ts --output results.json
 *     [--concurrency N] [--limit N] [--only <sha-prefix>]
 *     [--timeout-ms N] [--timings timings.json] [--details details.json]
 *     [--no-in-repo]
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
import { type DocumentEntry, listDocumentSet } from '../packages/docx-core/src/testing/document-checks/document-set.js';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_TIMEOUT_MS = 120_000;
const CHILD_HEAP_MB = 4096;
const STARTUP_TIMEOUT_MS = 60_000;

interface Options {
  output: string | null;
  concurrency: number;
  limit: number | null;
  only: string | null;
  timeoutMs: number;
  timings: string | null;
  details: string | null;
  inRepo: boolean;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = {
    output: null, concurrency: 2, limit: null, only: null, timeoutMs: DEFAULT_TIMEOUT_MS,
    timings: null, details: null, inRepo: true,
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
      default: throw new Error(`unknown argument ${arg}`);
    }
  }
  if (!opts.output) throw new Error('--output <file> is required');
  return opts;
}

// ── child side ──────────────────────────────────────────────────────────────

async function childMain(): Promise<void> {
  const { runDocumentChecks } = await import('../packages/docx-core/src/testing/document-checks/run-document-checks.js');
  process.on('message', async (msg: { sha256: string; path: string; format: string }) => {
    let record: DocumentCheckRecord;
    try {
      record = await runDocumentChecks(msg.sha256, readFileSync(msg.path), msg.format);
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
  let docs = listDocumentSet(process.env, { inRepo: opts.inRepo });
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
      if (results.length % 50 === 0) process.stderr.write(`  ${results.length}/${docs.length}\n`);
    }
    worker.stop();
  }));
  const wallMs = Date.now() - started;

  const records = results.map((r) => r.record);
  writeFileSync(resolve(opts.output!), resultsJson(records));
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

  // Exit status: 0 when the run completed, whatever the product outcomes
  // (stage 3 compares them with a baseline). Non-zero when the harness
  // failed or a document hit the watchdog (an incomplete measurement).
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
  return code;
}

if (process.argv.includes('--child')) {
  void childMain();
} else if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  parentMain(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
