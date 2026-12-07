/**
 * Longest common subsequence of anchors, computed with bit-parallel rows
 * (production-hardening plan Step 4.3).
 *
 * The alignment used to fill an (n+1)×(m+1) table of numbers and call the
 * anchor predicate once per cell: 512 million cells, held as arrays of
 * numbers, for two 16,000-paragraph bodies, and out of memory at 32,000.
 * Anchors only ever join elements with equal keys, so the predicate now
 * runs only on equal-key pairs, and each row of the table is kept as a bit
 * vector of its differences (Allison and Dix 1986; Hyyrö 2004): one bit per
 * cell, one 32-bit word operation per 32 cells.
 *
 * The result is the pair list the table produced, not merely one of the same
 * length: the traceback reads the same values the table held and breaks ties
 * the same way (take an anchor when the current pair is one; otherwise
 * advance the original side unless that loses a pair).
 */

import { countOperation } from '@usejunior/docx-core';
import { recordDegradation } from '../degradations.js';
import { currentTimeBudget } from '../timeBudget.js';

/**
 * Bit-vector words (256 MB, about 2 billion cells) past which the alignment
 * is not computed exactly: it pairs only elements whose key occurs once on
 * each side, keeping the longest increasing chain of those pairs, and
 * reports `alignmentCellCapExceeded`.
 */
export const MAX_ALIGNMENT_WORDS = 1 << 26;

/** Interns keys so equal keys compare as equal integers. */
export function internKeys(
  original: readonly string[],
  revised: readonly string[],
): { original: Int32Array; revised: Int32Array } {
  const ids = new Map<string, number>();
  const intern = (keys: readonly string[]): Int32Array => {
    const result = new Int32Array(keys.length);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]!;
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      result[index] = id;
    }
    return result;
  };
  return { original: intern(original), revised: intern(revised) };
}

/**
 * Whether every equal-key pair across the sides is preferred, or none is,
 * where a pair is preferred when both preference values are defined and
 * equal. Then a preference adds the same bonus to every match, and a
 * preference-weighted alignment equals the plain one.
 */
export function preferenceIsUniform(
  originalKeys: Int32Array,
  revisedKeys: Int32Array,
  preference: { original: ReadonlyArray<string | undefined>; revised: ReadonlyArray<string | undefined> },
): boolean {
  const left = new Map<number, Set<string | undefined>>();
  const right = new Map<number, Set<string | undefined>>();
  const collect = (keys: Int32Array, values: ReadonlyArray<string | undefined>, into: Map<number, Set<string | undefined>>) => {
    for (let index = 0; index < keys.length; index++) {
      let set = into.get(keys[index]!);
      if (!set) into.set(keys[index]!, set = new Set());
      set.add(values[index]);
    }
  };
  collect(originalKeys, preference.original, left);
  collect(revisedKeys, preference.revised, right);
  let always = true;
  let never = true;
  for (const [key, leftValues] of left) {
    const rightValues = right.get(key);
    if (!rightValues) continue;
    const [only] = leftValues;
    if (!(leftValues.size === 1 && rightValues.size === 1 && only !== undefined && rightValues.has(only))) always = false;
    for (const value of leftValues) if (value !== undefined && rightValues.has(value)) never = false;
    if (!always && !never) return false;
  }
  return true;
}

function popcount(word: number): number {
  let value = word - ((word >>> 1) & 0x55555555);
  value = (value & 0x33333333) + ((value >>> 2) & 0x33333333);
  return (((value + (value >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Pairs (i, j), increasing in both, of the longest chain of anchors, where
 * (i, j) is an anchor when `originalKeys[i] === revisedKeys[j]` and
 * `accept(i, j)` (default: always). Equal to the table traceback described
 * above.
 */
export function anchorLcsPairs(
  originalKeys: Int32Array,
  revisedKeys: Int32Array,
  accept?: (i: number, j: number) => boolean,
  maxWords: number = MAX_ALIGNMENT_WORDS,
): Array<[number, number]> {
  const n = originalKeys.length;
  const m = revisedKeys.length;
  if (n === 0 || m === 0) return [];
  if ((n + 1) * ((m + 31) >>> 5) > maxWords) {
    countOperation('cap.alignmentCells');
    recordDegradation('alignmentCellCapExceeded');
    return uniqueKeyPairs(originalKeys, revisedKeys, accept);
  }
  const isAnchor = (i: number, j: number): boolean =>
    originalKeys[i] === revisedKeys[j] && (accept ? accept(i, j) : true);

  // Revised positions by key, so a row's anchors are found without a scan.
  const positions = new Map<number, number[]>();
  for (let j = 0; j < m; j++) {
    const list = positions.get(revisedKeys[j]!);
    if (list) list.push(j);
    else positions.set(revisedKeys[j]!, [j]);
  }

  // The table holds L(i, j), the longest chain in original[i..] × revised[j..].
  // Over the reversed sequences that is a prefix LCS, P(n - i, m - j), whose
  // row k is kept as the bit vector V_k: P(k, t) is the number of zero bits
  // of V_k below position t, where bit q stands for revised[m - 1 - q].
  // V_0 is all ones; V_k = (V + U) | (V - U) with U = V & (row k's anchors).
  // Bits at and above m are padding: carries and borrows only move upwards,
  // so they never reach a counted bit.
  const words = (m + 31) >>> 5;
  countOperation('dp.anchorPairs.words', n * words);
  const rows = new Uint32Array((n + 1) * words);
  rows.fill(0xffffffff, 0, words);
  const matches = new Uint32Array(words);
  const budget = currentTimeBudget();
  let anchorCount = 0;
  for (let k = 1; k <= n; k++) {
    budget.check('dp.anchorPairs');
    const i = n - k;
    matches.fill(0);
    const candidates = positions.get(originalKeys[i]!);
    if (candidates) {
      for (const j of candidates) {
        if (accept && !accept(i, j)) continue;
        const q = m - 1 - j;
        matches[q >>> 5]! |= 1 << (q & 31);
        anchorCount++;
      }
    }
    const previous = (k - 1) * words;
    const current = k * words;
    let carry = 0;
    let borrow = 0;
    for (let w = 0; w < words; w++) {
      const v = rows[previous + w]!;
      const u = (v & matches[w]!) >>> 0;
      const sum = v + u + carry;
      carry = sum > 0xffffffff ? 1 : 0;
      const difference = v - u - borrow;
      borrow = difference < 0 ? 1 : 0;
      rows[current + w] = ((sum >>> 0) | (difference >>> 0)) >>> 0;
    }
  }
  countOperation('dp.anchorPairs.anchors', anchorCount);

  /** L(i, j) for 0 <= i <= n, 0 <= j <= m. */
  const remaining = (i: number, j: number): number => {
    const t = m - j;
    if (i === n || t === 0) return 0;
    const row = (n - i) * words;
    const full = t >>> 5;
    let ones = 0;
    for (let w = 0; w < full; w++) ones += popcount(rows[row + w]!);
    const rest = t & 31;
    if (rest) ones += popcount(rows[row + full]! & ((1 << rest) - 1));
    return t - ones;
  };

  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (isAnchor(i, j)) {
      pairs.push([i++, j++]);
    } else if (remaining(i + 1, j) >= remaining(i, j + 1)) i++;
    else j++;
  }
  return pairs;
}

/**
 * Pairs of elements whose key occurs exactly once on each side (and that
 * `accept` admits), reduced to the longest chain increasing on both sides:
 * patience-style pairing, O(n log n), used past the cell cap.
 */
export function uniqueKeyPairs(
  originalKeys: Int32Array,
  revisedKeys: Int32Array,
  accept?: (i: number, j: number) => boolean,
): Array<[number, number]> {
  const counts = new Map<number, [number, number, number]>();
  for (let i = 0; i < originalKeys.length; i++) {
    const entry = counts.get(originalKeys[i]!) ?? [0, 0, -1];
    entry[0]++;
    counts.set(originalKeys[i]!, entry);
  }
  for (let j = 0; j < revisedKeys.length; j++) {
    const entry = counts.get(revisedKeys[j]!);
    if (!entry) continue;
    entry[1]++;
    entry[2] = j;
  }
  const candidates: Array<[number, number]> = [];
  for (let i = 0; i < originalKeys.length; i++) {
    const [left, right, j] = counts.get(originalKeys[i]!)!;
    if (left === 1 && right === 1 && (!accept || accept(i, j))) candidates.push([i, j]);
  }
  // Longest strictly increasing subsequence of j (i already increases).
  const tails: number[] = [];
  const previous = new Int32Array(candidates.length).fill(-1);
  for (let index = 0; index < candidates.length; index++) {
    const j = candidates[index]![1];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (candidates[tails[middle]!]![1] < j) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1]!;
    tails[low] = index;
  }
  const chain: Array<[number, number]> = [];
  for (let index = tails.length > 0 ? tails[tails.length - 1]! : -1; index >= 0; index = previous[index]!) {
    chain.push(candidates[index]!);
  }
  return chain.reverse();
}
