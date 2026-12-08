/**
 * Final-package proof over the checked-in real-world comparison fixtures
 * (ILPA model LPA versions, EDGAR-derived p-unit agreement versions), in both
 * directions. See final-package-proof.test.ts for what the proof checks.
 * These pairs are slow (ILPA is ~860 paragraphs), so they run with the
 * real-corpus suites rather than the default package run.
 * Production-hardening plan item 0.4.
 */

import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { directions, realWorldPairs } from '../testing/comparisonPairs.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Final Package Proof',
    severity: 'critical',
  });

const DATE = new Date('2026-01-02T03:04:05Z');
const TIMEOUT_MS = 300_000;

describe('final-package proof: real-world fixtures', () => {
  test('the manifest still carries real-world fixtures', () => {
    expect(realWorldPairs().length).toBeGreaterThan(0);
  });

  for (const pair of realWorldPairs()) {
    for (const [label, original, revised] of directions(pair)) {
      test(`${label} passes the proof on the returned bytes`, async () => {
        const { result, bookmarkRenames } = await compareForProof(original, revised, { author: 'Proof', date: DATE });
        const failures = await finalPackageProofFailures(original, revised, result.document, {
          bookmarkRenames,
          unrepresentedChanges: result.unrepresentedChanges,
        });
        expect(failures).toEqual([]);
      }, TIMEOUT_MS);
    }
  }
});
