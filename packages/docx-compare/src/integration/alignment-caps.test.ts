/**
 * Alignment cell caps (production-hardening plan Step 4.3): past its cap an
 * aligner falls back to a coarser alignment and reports a degradation, and
 * the redline stays correct. The caps are forced here: every weighted
 * table reports itself over its cap, and every bit-parallel alignment gets
 * a cap of zero words.
 */

import { describe, expect, vi } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { defaultSuitePairs, directions } from '../testing/comparisonPairs.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'DOCX Comparison', story: 'Scaling', severity: 'critical' });

vi.mock('../weightedAlignment.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../weightedAlignment.js')>();
  return {
    ...actual,
    weightedLcsPairs: (n: number, m: number, weight: (i: number, j: number) => number, stage: string, maxCells?: number) =>
      maxCells === Number.POSITIVE_INFINITY ? actual.weightedLcsPairs(n, m, weight, stage, maxCells) : undefined,
  };
});

vi.mock('../tagged/anchorAlignment.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tagged/anchorAlignment.js')>();
  return {
    ...actual,
    anchorLcsPairs: (original: Int32Array, revised: Int32Array, accept?: (i: number, j: number) => boolean) =>
      actual.anchorLcsPairs(original, revised, accept, 0),
  };
});

const DATE = new Date('2026-01-02T03:04:05Z');
const PAIRS = new Set(['simple-word-change', 'paragraph-insert', 'multiple-changes', 'complete-rewrite', 'split-run-boundary-change', 'word-authored text box']);

describe('alignment caps', () => {
  const pairs = defaultSuitePairs().filter((pair) => PAIRS.has(pair.name));
  test('the forced pairs exist', () => {
    expect(pairs.length).toBeGreaterThan(1);
  });
  for (const pair of pairs) {
    const [label, original, revised] = directions(pair)[0]!;
    test(`${label}: capped alignments stay correct and are reported`, async () => {
      const compared = await compareDocuments(original, revised, { author: 'Caps', date: DATE });
      const kinds = new Set(compared.diagnostics?.degradations.map((degradation) => degradation.kind));
      expect(kinds.has('alignmentCellCapExceeded') || kinds.has('statisticsAlignmentCapped'), [...kinds].join(',')).toBe(true);
      const { result, bookmarkRenames } = await compareForProof(original, revised, { author: 'Caps', date: DATE });
      expect(await finalPackageProofFailures(original, revised, result.document, {
        bookmarkRenames,
        unrepresentedChanges: result.unrepresentedChanges,
      })).toEqual([]);
    }, 120_000);
  }
});
