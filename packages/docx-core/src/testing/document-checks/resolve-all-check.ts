/**
 * Shared body of the accept-all and reject-all checks.
 *
 * Expected: the untouched file read in `accepted` (or `rejected`) mode by the
 * harness reader. Actual: the product resolves every tracked change, saves,
 * and the result is read in `as-is` mode, so leftover deletions show up.
 */
import { DocxDocument } from '../../primitives/document.js';
import { type CheckOutcome, outcomeFromThrow } from './types.js';
import { type PackageContents, W_NS, tryParsePart } from './package-reader.js';
import { HarnessReadError, type StoryText, discoverStoryParts, readStories, readStoryPackage } from './revision-reading.js';

/**
 * Tracked-change elements the product's accept and reject document as
 * resolved (DocxDocument.acceptChanges / rejectChanges, and the scope note of
 * accept_reject_invariant_corpus.test.ts). Hard-coded here, not imported, so
 * the harness states the contract independently. Cell-topology, grid and
 * numbering revisions (`w:cellIns`, `w:cellDel`, `w:cellMerge`,
 * `w:tblGridChange`, `w:numberingChange`) are documented as unresolved and
 * are not listed.
 */
export const RESOLVED_REVISION_ELEMENTS: readonly string[] = [
  'ins', 'del', 'moveFrom', 'moveTo',
  // Both accept_changes.ts and reject_changes.ts remove every move range
  // marker (removeAllByLocalName for all four names).
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange',
];

export type Resolution = 'accept' | 'reject';

export async function resolveAllWithProduct(input: Uint8Array, resolution: Resolution): Promise<Uint8Array> {
  const doc = await DocxDocument.load(input);
  if (resolution === 'accept') await doc.acceptChanges();
  else await doc.rejectChanges();
  // A plain save: load inserts no internal bookmarks, and the clean-save path
  // (bookmark cleanup + minimal reserialization) is the round-trip check's
  // subject. The plain save is an order of magnitude cheaper.
  const { buffer } = await doc.toBuffer();
  return new Uint8Array(buffer);
}

function countRemainingRevisionMarkup(pkg: PackageContents, parts: string[]): { count: number; first?: string } {
  let count = 0;
  let first: string | undefined;
  for (const part of parts) {
    const doc = tryParsePart(pkg, part);
    if (!doc) continue;
    for (const local of RESOLVED_REVISION_ELEMENTS) {
      const n = doc.getElementsByTagNameNS(W_NS, local).length;
      if (n > 0 && first === undefined) first = `${part}: w:${local}`;
      count += n;
    }
  }
  return { count, ...(first ? { first } : {}) };
}

/** Compare expected and actual story texts; null when they agree. */
export function compareStoryTexts(expected: StoryText[], actual: StoryText[]): CheckOutcome | null {
  const actualByPart = new Map(actual.map((s) => [s.part, s]));
  const expectedParts = new Set(expected.map((s) => s.part));
  // Text first, over stories present on both sides.
  for (const story of expected) {
    const other = actualByPart.get(story.part);
    if (!other) continue;
    const a = story.paragraphs.join('');
    const b = other.paragraphs.join('');
    if (a !== b) return { status: 'fail', reason: 'text-differs', detail: `${story.part}: ${firstTextDifference(a, b)}` };
  }
  for (const story of expected) {
    const other = actualByPart.get(story.part);
    if (!other) continue;
    if (story.paragraphs.length !== other.paragraphs.length || story.paragraphs.some((p, i) => p !== other.paragraphs[i])) {
      return {
        status: 'fail',
        reason: 'paragraph-boundaries-differ',
        detail: `${story.part}: ${story.paragraphs.length} expected vs ${other.paragraphs.length} actual paragraphs`,
      };
    }
  }
  const missing = expected.filter((s) => !actualByPart.has(s.part)).map((s) => s.part);
  const extra = actual.filter((s) => !expectedParts.has(s.part)).map((s) => s.part);
  if (missing.length > 0 || extra.length > 0) {
    return { status: 'fail', reason: 'story-set-differs', detail: `missing [${missing.join(', ')}] extra [${extra.join(', ')}]` };
  }
  return null;
}

function firstTextDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const ctx = (s: string): string => JSON.stringify(s.slice(Math.max(0, i - 20), i + 20));
  return `at ${i}: expected ${ctx(a)} actual ${ctx(b)}`;
}

export async function runResolveAllCheck(input: Uint8Array, resolution: Resolution): Promise<CheckOutcome> {
  let output: Uint8Array;
  try {
    output = await resolveAllWithProduct(input, resolution);
  } catch (error) {
    return outcomeFromThrow(error);
  }
  try {
    const before = await readStoryPackage(input);
    const after = await readStoryPackage(output);
    const expected = await readStories(before, resolution === 'accept' ? 'accepted' : 'rejected');
    const actual = await readStories(after, 'as-is');
    const textOutcome = compareStoryTexts(expected, actual);
    if (textOutcome) return textOutcome;
    const remaining = countRemainingRevisionMarkup(after, await discoverStoryParts(after));
    if (remaining.count > 0) {
      return { status: 'fail', reason: 'revision-markup-remains', detail: `${remaining.count} element(s); first ${remaining.first}` };
    }
    return { status: 'pass' };
  } catch (error) {
    if (error instanceof HarnessReadError) return { status: 'error', errorName: `HarnessRead:${error.kind}`, message: error.message };
    return { status: 'error', errorName: `HarnessRead:${error instanceof Error ? error.constructor.name : 'unknown'}` };
  }
}
