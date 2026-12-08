/**
 * Redline quality ratchet: for each checked-in pair, in both directions, the
 * redline may not mark more tokens relative to the minimal token edit
 * distance than its recorded baseline (src/integration/redline-quality-baseline.json).
 * Measured under token-minimal grouping. Real-world pairs (ILPA, p-unit); slow, so they run with the real-corpus suites.
 * Re-record with SAFE_DOCX_UPDATE_QUALITY_BASELINE=1 and review the JSON diff.
 * Production-hardening plan item 0.5.
 */

import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';
import { directions, realWorldPairs } from '../testing/comparisonPairs.js';
import { measureRedlineQuality } from '../testing/redlineQuality.js';
import { ratchetVerdict, recordQualityBaseline, UPDATE_QUALITY_BASELINE } from '../testing/qualityRatchet.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Redline Quality Ratchet',
    severity: 'normal',
  });

const AUTHOR = 'Quality';
const DATE = new Date('2026-01-02T03:04:05Z');
const TIMEOUT_MS = 300_000;

describe('redline quality ratchet', () => {
  for (const pair of realWorldPairs()) {
    for (const [label, original, revised] of directions(pair)) {
      test(`${label} is no less minimal than its baseline`, async () => {
        const result = await compareDocuments(original, revised, {
          author: AUTHOR,
          date: DATE,
          revisionGrouping: 'token-minimal',
        });
        const quality = await measureRedlineQuality(original, revised, result.document, AUTHOR);
        if (UPDATE_QUALITY_BASELINE) {
          recordQualityBaseline(label, quality);
          return;
        }
        const verdict = ratchetVerdict(label, quality);
        expect(verdict.ok, verdict.message).toBe(true);
      }, TIMEOUT_MS);
    }
  }
});
