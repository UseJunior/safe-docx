import { appendAll } from '@usejunior/docx-core';
import { recordDegradation } from './degradations.js';
import { MAX_WEIGHTED_CELLS, weightedLcsPairs } from './weightedAlignment.js';
import { anchorLcsPairs, internKeys, preferenceIsUniform } from './tagged/anchorAlignment.js';

export interface SequenceMatch {
  originalIndex: number;
  revisedIndex: number;
}

export interface SequenceAlignment {
  matches: SequenceMatch[];
  deletedIndices: number[];
  insertedIndices: number[];
}

const LEADING_EDGE_PUNCTUATION = new Set(["'", '"', '(', '[', '{', '<']);
const TRAILING_EDGE_PUNCTUATION = new Set([',', '.', ':', ';', '!', '?', "'", '"', ')', ']', '}', '>']);

function splitTokenAtPunctuationEdges(token: string): string[] {
  let coreStart = 0;
  while (coreStart < token.length && LEADING_EDGE_PUNCTUATION.has(token[coreStart]!)) coreStart++;
  let coreEnd = token.length;
  while (coreEnd > coreStart && TRAILING_EDGE_PUNCTUATION.has(token[coreEnd - 1]!)) coreEnd--;
  const parts: string[] = [];
  if (coreStart > 0) parts.push(token.slice(0, coreStart));
  if (coreEnd > coreStart) parts.push(token.slice(coreStart, coreEnd));
  if (coreEnd < token.length) parts.push(token.slice(coreEnd));
  return parts.length > 0 ? parts : [token];
}

/** Canonical comparison tokenization, independent of Word run boundaries. */
export function tokenizeComparisonText(text: string): string[] {
  const parts: string[] = [];
  for (const token of text.split(/(\s+)/u).filter(Boolean)) {
    if (/^\s+$/u.test(token)) {
      parts.push(token);
      continue;
    }
    appendAll(parts, splitTokenAtPunctuationEdges(token));
  }
  return parts;
}

/**
 * Hardened forward LCS shared by atom and tagged-tree comparison.
 *
 * `prefer` breaks ties between equally long alignments: among alignments with
 * the most matches, one with the most preferred matches wins. Without it, the
 * first equal pair in document order is taken.
 */
export function alignComparisonSequences<T>(
  original: readonly T[],
  revised: readonly T[],
  equal: (original: T, revised: T) => boolean,
  prefer?: (original: T, revised: T) => boolean,
): SequenceAlignment {
  const pair = prefer
    ? (i: number, j: number): number => equal(original[i]!, revised[j]!) ? (prefer(original[i]!, revised[j]!) ? 2 : 1) : 0
    : (i: number, j: number): number => equal(original[i]!, revised[j]!) ? 1 : 0;
  // The public aligner keeps its unbounded table.
  return weightedAlignment(original.length, revised.length, pair, prefer ? 'dp.alignWithPreference' : 'dp.alignComparisonSequences', Number.POSITIVE_INFINITY)!;
}

/**
 * {@link alignComparisonSequences} over keys: elements are equal when their
 * keys are, and preferred when their preference keys are also equal and
 * defined. Returns exactly what `alignComparisonSequences` returns for
 * those predicates, and when the preference is the same for every equal
 * pair (for instance, text with one formatting throughout) computes it with
 * bit-parallel rows instead of a table (production-hardening plan Step 4.3).
 * @internal
 */
export function alignKeyedSequences(
  original: readonly string[],
  revised: readonly string[],
  preference?: { original: ReadonlyArray<string | undefined>; revised: ReadonlyArray<string | undefined> },
): SequenceAlignment {
  const keys = internKeys(original, revised);
  if (!preference || preferenceIsUniform(keys.original, keys.revised, preference)) {
    // A preference that holds for every equal pair, or for none, adds the same
    // bonus to every match: the weighted table is a multiple of the plain one
    // and its traceback takes the same steps.
    return toSequenceAlignment(anchorLcsPairs(keys.original, keys.revised), original.length, revised.length);
  }
  const preferred = internPreference(preference);
  const pair = (i: number, j: number): number => keys.original[i] !== keys.revised[j]
    ? 0
    : preferred.original[i]! >= 0 && preferred.original[i] === preferred.revised[j] ? 2 : 1;
  const weighted = weightedAlignment(original.length, revised.length, pair, 'dp.alignWithPreference', MAX_WEIGHTED_CELLS);
  if (weighted) return weighted;
  recordDegradation('alignmentPreferenceCapped');
  return toSequenceAlignment(anchorLcsPairs(keys.original, keys.revised), original.length, revised.length);
}

function internPreference(
  preference: { original: ReadonlyArray<string | undefined>; revised: ReadonlyArray<string | undefined> },
): { original: Int32Array; revised: Int32Array } {
  const ids = new Map<string, number>();
  const intern = (values: ReadonlyArray<string | undefined>): Int32Array => Int32Array.from(values, (value) => {
    if (value === undefined) return -1;
    let id = ids.get(value);
    if (id === undefined) ids.set(value, id = ids.size);
    return id;
  });
  return { original: intern(preference.original), revised: intern(preference.revised) };
}

/**
 * The longest alignment under `pair` (0: not equal; 1: equal; 2: equal and
 * preferred) that keeps the most preferred matches, first equal pair in
 * document order on ties.
 */
function weightedAlignment(
  originalLength: number,
  revisedLength: number,
  pair: (i: number, j: number) => number,
  counter: string,
  maxCells: number,
): SequenceAlignment | undefined {
  // One match outweighs every possible preference bonus, so the alignment
  // stays a longest common subsequence and preference only orders ties.
  const matchWeight = Math.min(originalLength, revisedLength) + 1;
  const weight = (i: number, j: number): number => {
    const kind = pair(i, j);
    return kind === 0 ? 0 : matchWeight + kind - 1;
  };
  const pairs = weightedLcsPairs(originalLength, revisedLength, weight, counter, maxCells);
  return pairs && toSequenceAlignment(pairs, originalLength, revisedLength);
}

function toSequenceAlignment(
  pairs: ReadonlyArray<readonly [number, number]>,
  originalLength: number,
  revisedLength: number,
): SequenceAlignment {
  const matchedOriginal = new Uint8Array(originalLength);
  const matchedRevised = new Uint8Array(revisedLength);
  const matches: SequenceMatch[] = [];
  for (const [originalIndex, revisedIndex] of pairs) {
    matches.push({ originalIndex, revisedIndex });
    matchedOriginal[originalIndex] = 1;
    matchedRevised[revisedIndex] = 1;
  }
  const deletedIndices: number[] = [];
  const insertedIndices: number[] = [];
  for (let index = 0; index < originalLength; index++) if (!matchedOriginal[index]) deletedIndices.push(index);
  for (let index = 0; index < revisedLength; index++) if (!matchedRevised[index]) insertedIndices.push(index);
  return { matches, deletedIndices, insertedIndices };
}
