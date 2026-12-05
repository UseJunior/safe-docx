/**
 * The move assignment matcher maximizes total score exactly, and breaks ties
 * by document order without ever outweighing a real score difference
 * (production-hardening plan Step 3.6).
 *
 * The former float costs added `rank * 1e-12` to each score, where rank is
 * `row * columns + column`. With 2,000 columns, row 999 carries 2e-6 of
 * "tie-break", enough to lose to a row 0 candidate scoring 1e-6 less.
 */

import fc from 'fast-check';
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { globallyPairCandidates } from './taggedTreeConstruction.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'docx-comparison', story: 'Deterministic Output' });

const SCALE = 1e9;
const MARGIN = 100;

/** Total quantized weight and rank sum of a matching, the matcher's lexicographic objective. */
function objective(scores: ReadonlyArray<ReadonlyArray<number | undefined>>, pairs: ReadonlyArray<[number, number]>) {
  const columns = scores[0]?.length ?? 0;
  let weight = 0;
  let rank = 0;
  for (const [row, column] of pairs) {
    weight += Math.round(scores[row]![column]! * SCALE) + MARGIN;
    rank += row * columns + column;
  }
  return { weight, rank };
}

/** Best objective over every matching of eligible pairs, by brute force. */
function bruteForceBest(scores: ReadonlyArray<ReadonlyArray<number | undefined>>) {
  let best = { weight: 0, rank: 0 };
  const columns = scores[0]?.length ?? 0;
  const walk = (row: number, usedColumns: Set<number>, pairs: Array<[number, number]>): void => {
    if (row === scores.length) {
      const candidate = objective(scores, pairs);
      if (candidate.weight > best.weight || (candidate.weight === best.weight && candidate.rank < best.rank)) best = candidate;
      return;
    }
    walk(row + 1, usedColumns, pairs);
    for (let column = 0; column < columns; column++) {
      if (usedColumns.has(column) || scores[row]![column] === undefined) continue;
      usedColumns.add(column);
      pairs.push([row, column]);
      walk(row + 1, usedColumns, pairs);
      pairs.pop();
      usedColumns.delete(column);
    }
  };
  walk(0, new Set(), []);
  return best;
}

describe('globallyPairCandidates', () => {
  test('a tie-break never outweighs a real score difference, however large the matrix', () => {
    const scores: Array<Array<number | undefined>> = Array.from({ length: 1000 }, () => Array<number | undefined>(2000).fill(undefined));
    scores[0]![0] = 0.5;
    scores[999]![0] = 0.500001;
    expect(globallyPairCandidates(scores)).toEqual([[999, 0]]);
  });

  test('matches the brute-force optimum, ties included, on small matrices', () => {
    const cell = fc.option(fc.constantFrom(0, 0.25, 0.5, 0.75, 1), { nil: undefined, freq: 3 });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }).chain((rows) => fc.integer({ min: 1, max: 5 }).chain((columns) =>
          fc.array(fc.array(cell, { minLength: columns, maxLength: columns }), { minLength: rows, maxLength: rows }))),
        (scores) => {
          const pairs = globallyPairCandidates(scores);
          const rowsUsed = new Set(pairs.map(([row]) => row));
          const columnsUsed = new Set(pairs.map(([, column]) => column));
          expect(rowsUsed.size).toBe(pairs.length);
          expect(columnsUsed.size).toBe(pairs.length);
          for (const [row, column] of pairs) expect(scores[row]![column]).not.toBeUndefined();
          expect(objective(scores, pairs)).toEqual(bruteForceBest(scores));
        },
      ),
      { numRuns: 400, seed: 36 },
    );
  });
});
