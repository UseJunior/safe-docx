/**
 * The keyed and flat-table sequence aligners return exactly what the
 * previous table implementations returned (production-hardening plan Step
 * 4.3, Gate 4 "exact selected-pair tests"). The references below are the
 * previous implementations, unchanged apart from the counter and budget.
 */

import { describe, expect } from 'vitest';
import { testAllure } from './testing/allure-test.js';
import { alignComparisonSequences, alignKeyedSequences, type SequenceAlignment } from './textAlignment.js';
import { weightedLcsPairs } from './weightedAlignment.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'DOCX Comparison' });

function referencePlain<T>(original: readonly T[], revised: readonly T[], equal: (a: T, b: T) => boolean): SequenceAlignment {
  const dp = Array.from({ length: original.length + 1 }, () => Array<number>(revised.length + 1).fill(0));
  for (let i = original.length - 1; i >= 0; i--) {
    for (let j = revised.length - 1; j >= 0; j--) {
      dp[i]![j] = equal(original[i]!, revised[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const matches = [];
  let i = 0;
  let j = 0;
  while (i < original.length && j < revised.length) {
    if (equal(original[i]!, revised[j]!)) matches.push({ originalIndex: i++, revisedIndex: j++ });
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return finish(matches, original.length, revised.length);
}

function referencePreferred<T>(
  original: readonly T[], revised: readonly T[], equal: (a: T, b: T) => boolean, prefer: (a: T, b: T) => boolean,
): SequenceAlignment {
  const matchWeight = Math.min(original.length, revised.length) + 1;
  const weight = (i: number, j: number): number => equal(original[i]!, revised[j]!)
    ? matchWeight + (prefer(original[i]!, revised[j]!) ? 1 : 0) : 0;
  const dp = Array.from({ length: original.length + 1 }, () => Array<number>(revised.length + 1).fill(0));
  for (let i = original.length - 1; i >= 0; i--) {
    for (let j = revised.length - 1; j >= 0; j--) {
      const pair = weight(i, j);
      dp[i]![j] = Math.max(pair > 0 ? dp[i + 1]![j + 1]! + pair : 0, dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const matches = [];
  let i = 0;
  let j = 0;
  while (i < original.length && j < revised.length) {
    const pair = weight(i, j);
    if (pair > 0 && dp[i]![j] === dp[i + 1]![j + 1]! + pair) matches.push({ originalIndex: i++, revisedIndex: j++ });
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return finish(matches, original.length, revised.length);
}

function finish(matches: SequenceAlignment['matches'], originalLength: number, revisedLength: number): SequenceAlignment {
  const left = new Set(matches.map((match) => match.originalIndex));
  const right = new Set(matches.map((match) => match.revisedIndex));
  return {
    matches,
    deletedIndices: Array.from({ length: originalLength }, (_, index) => index).filter((index) => !left.has(index)),
    insertedIndices: Array.from({ length: revisedLength }, (_, index) => index).filter((index) => !right.has(index)),
  };
}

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

interface Token { value: string; formatting: string | undefined }

describe('sequence alignment equivalence', () => {
  test('keyed and flat-table aligners equal the previous tables on random token sequences', () => {
    const random = generator(4242);
    const equal = (a: Token, b: Token) => a.value === b.value;
    const prefer = (a: Token, b: Token) => a.formatting !== undefined && a.formatting === b.formatting;
    for (let round = 0; round < 1500; round++) {
      const alphabet = 1 + Math.floor(random() * 6);
      // Mode 0: one formatting throughout (uniform: always); 1: never
      // preferred (all undefined); 2: per-side formatting that never
      // matches; 3+: mixed.
      const mode = round % 6;
      const formattings = 1 + Math.floor(random() * 3);
      const sequence = (side: string): Token[] => Array.from({ length: Math.floor(random() * (round % 10 === 0 ? 90 : 35)) }, () => ({
        value: `t${Math.floor(random() * alphabet)}`,
        formatting: mode === 0 ? 'plain' : mode === 1 ? undefined : mode === 2 ? side
          : (random() < 0.2 ? undefined : `f${Math.floor(random() * formattings)}`),
      }));
      const original = sequence('left');
      const revised = sequence('right');
      const values = (tokens: Token[]) => tokens.map((token) => token.value);
      const formats = (tokens: Token[]) => tokens.map((token) => token.formatting);
      const expectedPreferred = referencePreferred(original, revised, equal, prefer);
      expect(alignComparisonSequences(original, revised, equal, prefer), `round ${round}`).toEqual(expectedPreferred);
      expect(alignKeyedSequences(values(original), values(revised), { original: formats(original), revised: formats(revised) }), `round ${round}`)
        .toEqual(expectedPreferred);
      const expectedPlain = referencePlain(original, revised, equal);
      expect(alignComparisonSequences(original, revised, equal)).toEqual(expectedPlain);
      expect(alignKeyedSequences(values(original), values(revised))).toEqual(expectedPlain);
    }
  });
  test('the two-row walk equals the full-table walk for arbitrary weights', () => {
    const random = generator(99);
    for (let round = 0; round < 1500; round++) {
      const n = Math.floor(random() * (round % 10 === 0 ? 70 : 25));
      const m = Math.floor(random() * (round % 10 === 0 ? 70 : 25));
      const density = random();
      const table = Array.from({ length: n }, () => Array.from({ length: m }, () =>
        random() < density ? 1 + Math.floor(random() * 4) * (random() < 0.5 ? 1 : 7) : 0));
      const weight = (i: number, j: number) => table[i]![j]!;
      const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          let best = Math.max(score[i + 1]![j]!, score[i]![j + 1]!);
          if (weight(i, j) > 0) best = Math.max(best, score[i + 1]![j + 1]! + weight(i, j));
          score[i]![j] = best;
        }
      }
      const expected: Array<[number, number]> = [];
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (weight(i, j) > 0 && score[i]![j] === score[i + 1]![j + 1]! + weight(i, j)) expected.push([i++, j++]);
        else if (score[i + 1]![j]! >= score[i]![j + 1]!) i++;
        else j++;
      }
      expect(weightedLcsPairs(n, m, weight, 'test'), `round ${round}`).toEqual(expected);
    }
  });
});
