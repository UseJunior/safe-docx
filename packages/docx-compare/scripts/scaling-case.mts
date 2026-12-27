/**
 * One scaling case, run by scripts/scaling-harness.mjs in its own child
 * process (a synchronous DP loop cannot be interrupted from its own thread).
 *
 *   tsx scripts/scaling-case.mts <tier> <size> <profile> [timeBudgetMs]
 *
 * Builds a deterministic original/revised pair for the tier, size and edit
 * profile, runs one comparison inside an operation-counting window, and
 * prints one JSON line: wall time, peak RSS, counters, outcome.
 * Production-hardening plan item 0.1.
 */

import { startOperationCounting, stopOperationCounting } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../src/index.js';
import { buildCase, PROFILES, TIERS, type Profile, type Tier } from '../src/testing/scalingCases.js';

async function main(): Promise<void> {
  const [tier, sizeText, profile, budgetText] = process.argv.slice(2) as [Tier, string, Profile, string?];
  const timeBudgetMs = budgetText === undefined ? undefined : Number(budgetText);
  if (!TIERS.includes(tier) || !PROFILES.includes(profile) || !Number.isFinite(Number(sizeText))) {
    throw new Error(`usage: scaling-case.mts <${TIERS.join('|')}> <size> <${PROFILES.join('|')}>`);
  }
  const [original, revised] = await buildCase(tier, Number(sizeText), profile);
  startOperationCounting();
  const started = performance.now();
  let outcome = 'success';
  try {
    await compareDocuments(original, revised, {
      author: 'Scaling',
      date: new Date('2026-01-02T03:04:05Z'),
      ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
    });
  } catch (error) {
    outcome = `error:${error instanceof Error ? `${error.name}: ${error.message.slice(0, 120)}` : String(error)}`;
  }
  const wallMs = Math.round(performance.now() - started);
  const counters = stopOperationCounting();
  process.stdout.write(`${JSON.stringify({
    tier, size: Number(sizeText), profile, outcome, wallMs,
    ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
    peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    inputBytes: original.byteLength + revised.byteLength,
    counters,
  })}\n`);
}

await main();
