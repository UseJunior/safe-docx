/**
 * Weighted longest-common-subsequence alignment that keeps two rows of
 * scores and two bits of decision per cell (production-hardening plan Step
 * 4.3).
 *
 * The comparison's weighted alignments all fill the same table,
 *
 *   score(i, j) = max(score(i+1, j+1) + w(i, j)  when w(i, j) > 0,
 *                     score(i+1, j), score(i, j+1)),
 *
 * and walk it from (0, 0): take the pair when w(i, j) > 0 and it achieves
 * score(i, j); otherwise advance the original side when score(i+1, j) >=
 * score(i, j+1), else the revised side. Each step reads only cells of rows i
 * and i+1, so the step is decided while those rows are filled and stored as
 * two bits; the walk then needs no scores. A table of 64-bit numbers for two
 * 10,000-token paragraphs took 3.2 GB; the decisions take 25 MB.
 *
 * Weights must be non-negative integers whose largest possible total stays
 * below 2^53, so every score is exact.
 */

import { countOperation } from '@usejunior/docx-core';
import { currentTimeBudget } from './timeBudget.js';

/**
 * Cells past which a weighted table is not filled: about 10 s of work and
 * 250 MB of decisions. Callers fall back to an unweighted alignment and
 * report a degradation.
 */
export const MAX_WEIGHTED_CELLS = 1_000_000_000;

const RIGHT = 0;
const DOWN = 1;
const DIAGONAL = 2;

/**
 * Pairs (i, j) taken by the walk described above, or undefined when the
 * table would exceed `maxCells`. `weight` returns 0 for a pair that cannot
 * be matched.
 */
export function weightedLcsPairs(
  originalLength: number,
  revisedLength: number,
  weight: (i: number, j: number) => number,
  stage: string,
  maxCells: number = MAX_WEIGHTED_CELLS,
): Array<[number, number]> | undefined {
  const n = originalLength;
  const m = revisedLength;
  if (n * m > maxCells) {
    countOperation(`cap.${stage}`);
    return undefined;
  }
  countOperation(`${stage}.cells`, (n + 1) * (m + 1));
  if (n === 0 || m === 0) return [];
  const budget = currentTimeBudget();
  // Decision of cell (i, j) at bit offset 2 * (i * m + j); the byte index is
  // computed without `>>>`, which would wrap past 2^32 cells.
  const decisions = new Uint8Array(Math.ceil((n * m) / 4));
  let below = new Float64Array(m + 1);
  let current = new Float64Array(m + 1);
  for (let i = n - 1; i >= 0; i--) {
    budget.check(stage);
    current[m] = 0;
    const rowOffset = i * m;
    for (let j = m - 1; j >= 0; j--) {
      const down = below[j]!;
      const right = current[j + 1]!;
      const w = weight(i, j);
      let best = down > right ? down : right;
      let decision = down >= right ? DOWN : RIGHT;
      if (w > 0) {
        const diagonal = below[j + 1]! + w;
        if (diagonal >= best) {
          best = diagonal;
          decision = DIAGONAL;
        }
      }
      current[j] = best;
      const cell = rowOffset + j;
      decisions[(cell - (cell & 3)) / 4]! |= decision << ((cell & 3) << 1);
    }
    const swap = below;
    below = current;
    current = swap;
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const cell = i * m + j;
    const decision = (decisions[(cell - (cell & 3)) / 4]! >>> ((cell & 3) << 1)) & 3;
    if (decision === DIAGONAL) pairs.push([i++, j++]);
    else if (decision === DOWN) i++;
    else j++;
  }
  return pairs;
}
