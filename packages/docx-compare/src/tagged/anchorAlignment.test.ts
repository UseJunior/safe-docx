/**
 * The bit-parallel anchor alignment returns exactly the pairs the table
 * traceback it replaced returned (production-hardening plan Step 4.3, Gate 4
 * "exact selected-pair tests"). The reference below is the previous
 * implementation, unchanged apart from the cell counter and budget.
 */

import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { anchorLcsPairs, internKeys } from './anchorAlignment.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'docx-comparison' });

function referenceAnchorPairs(
  originalLength: number,
  revisedLength: number,
  anchors: (i: number, j: number) => boolean,
): Array<[number, number]> {
  const dp = Array.from({ length: originalLength + 1 }, () => Array<number>(revisedLength + 1).fill(0));
  for (let i = originalLength - 1; i >= 0; i--) {
    for (let j = revisedLength - 1; j >= 0; j--) {
      dp[i]![j] = anchors(i, j) ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < originalLength && j < revisedLength) {
    if (anchors(i, j)) pairs.push([i++, j++]);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** A small deterministic generator (mulberry32). */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function check(original: string[], revised: string[], accept?: (i: number, j: number) => boolean): void {
  const keys = internKeys(original, revised);
  const expected = referenceAnchorPairs(original.length, revised.length,
    (i, j) => original[i] === revised[j] && (accept ? accept(i, j) : true));
  expect(anchorLcsPairs(keys.original, keys.revised, accept)).toEqual(expected);
}

describe('anchorLcsPairs', () => {
  test('equals the table traceback on random sequences, including across word boundaries', () => {
    const random = generator(20261205);
    for (let round = 0; round < 1500; round++) {
      const alphabet = 1 + Math.floor(random() * 6);
      const length = () => Math.floor(random() * (round % 10 === 0 ? 140 : 40));
      const sequence = () => Array.from({ length: length() }, () => `k${Math.floor(random() * alphabet)}`);
      const original = sequence();
      const revised = sequence();
      if (round % 3 === 0) {
        const salt = Math.floor(random() * 1e9);
        check(original, revised, (i, j) => ((i * 31 + j * 17 + salt) % 5) !== 0);
      } else {
        check(original, revised);
      }
    }
  });

  test('repeated blocks, numbered duplicates and ambiguous suffixes', () => {
    check(['A', 'A'], ['A']);
    check(['A'], ['A', 'A']);
    check(['x', 'u', 'y', 'y'], ['y', 'y', 'u', 'x']);
    check(['h', 'r', 'r', 'r', 't'], ['h', 'r', 't', 'r', 'r', 't']);
    check(Array(70).fill('same'), Array(65).fill('same'));
    check([], ['a']);
    check(['a'], []);
    check(Array.from({ length: 100 }, (_, i) => `p${i}`), Array.from({ length: 100 }, (_, i) => `q${i}`));
  });
});
