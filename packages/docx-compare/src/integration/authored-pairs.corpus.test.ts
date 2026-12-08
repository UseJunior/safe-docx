/**
 * Authored before/after pairs: real documents (NVCA, UK Model Services
 * Contract, Common Paper, Bonterms, YC SAFE) compared against the next version
 * their publisher released. Each pair is pinned to an exact outcome (see
 * src/testing/authoredPairs.ts): a pair that succeeded and now refuses fails
 * the suite, and a pinned refusal or gap that starts succeeding fails too, so
 * it is un-pinned on purpose. Files are SHA-pinned and fetched by
 * scripts/prepare_real_comparison_corpus.mjs, never vendored.
 * Production-hardening plan item 0.3.
 */

import { readFileSync } from 'node:fs';
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { sha256, REAL_CORPUS_ENV } from './real-corpus-fixtures.js';
import { authoredPairOutcome, authoredPairPaths, authoredPairs, missingAuthoredPairs } from '../testing/authoredPairs.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Authored Corpus Pairs',
    severity: 'critical',
  });

const CORPUS_ROOT = process.env[REAL_CORPUS_ENV] ?? '';
/** The largest pairs (UK MSC, ~800 REF fields) compare and prove within this. */
// The GOV.UK MSC schedules pair (~12,600 paragraphs) takes 300 s alone and
// about 490 s on a loaded host; match the reader and redaction suites.
const TIMEOUT_MS = 1_200_000;

describe('authored corpus pairs', () => {
  test('every pinned pair is present in the corpus cache', () => {
    expect(CORPUS_ROOT, `${REAL_CORPUS_ENV} must name the prepared corpus cache`).not.toBe('');
    expect(missingAuthoredPairs(CORPUS_ROOT)).toEqual([]);
  });

  for (const pair of authoredPairs()) {
    test(`${pair.id} compares to its pinned outcome (${pair.expected})`, async () => {
      const paths = authoredPairPaths(CORPUS_ROOT, pair);
      const original = readFileSync(paths.original);
      const revised = readFileSync(paths.revised);
      expect(sha256(original)).toBe(pair.original.sha256);
      expect(sha256(revised)).toBe(pair.revised.sha256);
      expect(await authoredPairOutcome(original, revised)).toBe(pair.expected);
    }, TIMEOUT_MS);
  }
});
