#!/usr/bin/env node
/**
 * Scaling harness for docx-compare (production-hardening plan item 0.1).
 *
 * Runs each case of scripts/scaling-case.mts in its own child process with a
 * wall-clock deadline and a V8 heap ceiling (a synchronous DP loop cannot be
 * interrupted from inside its own thread), doubling the size per tier and
 * stopping a tier/profile once it hits a bound. A bounded failure (timeout
 * or out-of-memory) is a valid baseline result and is recorded as one.
 *
 *   node scripts/scaling-harness.mjs [--tiers a,b] [--profiles x,y]
 *        [--deadline-ms 120000] [--heap-mb 4096] [--max-size N] [--out file.json]
 *        [--time-budget-ms N]
 *
 * --time-budget-ms also passes the library's own timeBudgetMs, so a case
 * that stops itself records `error:ComparisonTimeoutError ...` with its
 * wall time: the measure of how far past the budget the library runs.
 * The harness deadline stays the outer bound.
 *
 * The case runs in node with tsx loaded in-process (`--import tsx`). The
 * tsx CLI would run it in a grandchild: SIGKILL would stop only the
 * wrapper, the grandchild would hold stdout open until it finished, and
 * --max-old-space-size would not reach it (measured: a 256 MB cap gave
 * the grandchild a 4192 MB heap).
 *
 * Results: one JSON line per case on stdout, and the whole run as JSON in
 * --out (default .tmp/scaling/<timestamp>.json at the repo root). Operation
 * counters are deterministic, so they are the regression signal; wall time
 * and RSS are host-dependent trend data.
 *
 * Heavy: run only when the host has headroom (see the host gate in the
 * production-hardening log), one harness at a time.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..');
const CASE_SCRIPT = join(PACKAGE_ROOT, 'scripts/scaling-case.mts');

/** Size ladders per tier, doubling (plan 0.1). */
export const LADDERS = {
  paragraphs: [1000, 2000, 4000, 8000, 16000, 32000],
  tableRows: [125, 250, 500, 1000, 2000],
  nestedTables: [25, 50, 100, 200],
  footnotes: [125, 250, 500, 1000],
  headerStories: [15, 30, 60],
  images: [50, 100, 200],
  singleParagraph: [2500, 5000, 10000, 20000],
};
export const PROFILES = ['sparse', 'dense', 'rewrite', 'reorder', 'resegment', 'numbering'];
/** Profiles that only make sense for paragraph-structured tiers. */
const PROFILE_TIERS = { resegment: ['paragraphs'], numbering: ['paragraphs'], reorder: ['paragraphs', 'tableRows', 'nestedTables', 'singleParagraph'] };

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

/** Run one case in a child process; resolves with its result record. */
export function runCase({ tier, size, profile, deadlineMs, heapMb, timeBudgetMs }) {
  return new Promise((resolveCase) => {
    const started = Date.now();
    const child = spawn(process.execPath, [
      `--max-old-space-size=${heapMb}`, '--import', 'tsx', CASE_SCRIPT, tier, String(size), profile,
      ...(timeBudgetMs === undefined ? [] : [String(timeBudgetMs)]),
    ], {
      cwd: PACKAGE_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, deadlineMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const base = { tier, size, profile, elapsedMs: Date.now() - started };
      const line = stdout.trim().split('\n').reverse().find((candidate) => candidate.startsWith('{'));
      if (timedOut) return resolveCase({ ...base, outcome: 'bound:timeout', deadlineMs });
      if (/heap out of memory|Allocation failed/u.test(stderr)) return resolveCase({ ...base, outcome: 'bound:out-of-memory', heapMb });
      if (code === 0 && line) return resolveCase({ ...base, ...JSON.parse(line) });
      return resolveCase({ ...base, outcome: `harness-error:exit ${code ?? signal}`, stderr: stderr.split('\n').filter(Boolean).slice(-5) });
    });
  });
}

async function main() {
  const tiers = option('tiers', Object.keys(LADDERS).join(',')).split(',');
  const profiles = option('profiles', PROFILES.join(',')).split(',');
  const deadlineMs = Number(option('deadline-ms', '120000'));
  const budgetOption = option('time-budget-ms', undefined);
  const timeBudgetMs = budgetOption === undefined ? undefined : Number(budgetOption);
  const heapMb = Number(option('heap-mb', '4096'));
  const maxSize = Number(option('max-size', 'Infinity'));
  const out = option('out', join(REPO_ROOT, '.tmp/scaling', `${new Date().toISOString().replace(/[:.]/gu, '-')}.json`));
  const results = [];
  for (const tier of tiers) {
    const ladder = LADDERS[tier];
    if (!ladder) throw new Error(`unknown tier ${tier}; known: ${Object.keys(LADDERS).join(', ')}`);
    for (const profile of profiles) {
      if (PROFILE_TIERS[profile] && !PROFILE_TIERS[profile].includes(tier)) continue;
      for (const size of ladder.filter((candidate) => candidate <= maxSize)) {
        const result = await runCase({ tier, size, profile, deadlineMs, heapMb, timeBudgetMs });
        results.push(result);
        process.stdout.write(`${JSON.stringify(result)}\n`);
        // A bound ends the ladder for this tier/profile: larger sizes only cost time.
        if (String(result.outcome).startsWith('bound:')) break;
      }
    }
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ deadlineMs, heapMb, node: process.version, results }, null, 2)}\n`);
  process.stderr.write(`scaling-harness: ${results.length} cases written to ${out}\n`);
}

await main();
