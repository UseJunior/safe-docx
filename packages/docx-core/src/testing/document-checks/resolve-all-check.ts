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
import {
  type BoundNoteText,
  type BoundStoryText,
  HarnessReadError,
  countRowlessTables,
  type StoryText,
  discoverStoryParts,
  readStoryPackage,
  readStoryReading,
} from './revision-reading.js';

/**
 * Tracked-change elements the product's accept and reject document as
 * resolved (DocxDocument.acceptChanges / rejectChanges, and the scope note of
 * accept_reject_invariant_corpus.test.ts). Hard-coded here, not imported, so
 * the harness states the contract independently. `w:numberingChange` is
 * not listed: neither accept_changes.ts nor reject_changes.ts resolves it.
 *
 * @see #1916 (the product leaves custom XML range markers behind when a
 * range marks one tag of a content control)
 */
export const RESOLVED_REVISION_ELEMENTS: readonly string[] = [
  'ins', 'del', 'moveFrom', 'moveTo',
  // Both accept_changes.ts and reject_changes.ts remove every move range
  // marker (removeAllByLocalName for all four names).
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange',
  // PR_CHANGE_LOCALS in accept_changes.ts (line 195-198) and
  // reject_changes.ts (line 221-224) both list tblPrExChange and
  // tblGridChange.
  'tblPrExChange', 'tblGridChange',
  // resolveTableCellRevisions (table_cell_revisions.ts, called from
  // accept_changes.ts and reject_changes.ts with 'accept' / 'reject') removes
  // every live cellIns and cellDel marker in both modes: the kept cell loses
  // its marker, the other cell is removed with it.
  'cellIns', 'cellDel',
  // The same function also removes every live cellMerge marker in both modes
  // (table_cell_revisions.ts line 103-113).
  'cellMerge',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd',
  'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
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

/** Tables without any row, summed over the given story parts. */
export function countRowlessTablesIn(pkg: PackageContents, parts: string[]): number {
  let n = 0;
  for (const part of parts) {
    const doc = tryParsePart(pkg, part);
    if (doc) n += countRowlessTables(doc.documentElement);
  }
  return n;
}

export function countRemainingRevisionMarkup(pkg: PackageContents, parts: string[]): { count: number; first?: string } {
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

/**
 * Compare header and footer bindings: for each surviving section in order,
 * its (header or footer, type, bound text) list. Null when they agree.
 */
export function compareSectionBindings(expected: BoundStoryText[], actual: BoundStoryText[]): CheckOutcome | null {
  const key = (b: BoundStoryText): string => JSON.stringify([b.section, b.kind, b.type, b.paragraphs]);
  const order = (list: BoundStoryText[]): string[] => list.map(key).sort();
  const a = order(expected);
  const b = order(actual);
  const i = a.findIndex((k, n) => k !== b[n]);
  if (a.length === b.length && i < 0) return null;
  const at = i < 0 ? Math.min(a.length, b.length) : i;
  return { status: 'fail', reason: 'section-bindings-differ', detail: `expected ${a[at] ?? '<none>'} actual ${b[at] ?? '<none>'}` };
}

/**
 * Compare surviving note references, story by story in order, by the
 * paragraphs of the note each points to (ids themselves may be renumbered).
 */
export function compareNoteBindings(expected: BoundNoteText[], actual: BoundNoteText[]): CheckOutcome | null {
  const key = (b: BoundNoteText | undefined): string => (b ? JSON.stringify([b.story, b.kind, b.paragraphs]) : '<none>');
  const n = Math.max(expected.length, actual.length);
  for (let i = 0; i < n; i += 1) {
    const a = key(expected[i]);
    const b = key(actual[i]);
    if (a !== b) return { status: 'fail', reason: 'note-bindings-differ', detail: `note reference ${i}: expected ${a.slice(0, 120)} actual ${b.slice(0, 120)}` };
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
  return compareResolution(input, output, resolution);
}

/** Compare a product output with the harness's reading of the input. Never throws. */
export async function compareResolution(input: Uint8Array, output: Uint8Array, resolution: Resolution): Promise<CheckOutcome> {
  try {
    const before = await readStoryPackage(input);
    const after = await readStoryPackage(output);
    const expected = await readStoryReading(before, resolution === 'accept' ? 'accepted' : 'rejected');
    const actual = await readStoryReading(after, 'as-is');
    // Order of failure classes: text, paragraph boundaries, story set,
    // section bindings, note bindings, empty tables, leftover markup. The first that applies wins.
    const textOutcome = compareStoryTexts(expected.stories, actual.stories);
    if (textOutcome) return textOutcome;
    const bindingOutcome = compareSectionBindings(expected.bindings, actual.bindings);
    if (bindingOutcome) return bindingOutcome;
    const noteOutcome = compareNoteBindings(expected.noteBindings, actual.noteBindings);
    if (noteOutcome) return noteOutcome;
    const shells = countRowlessTablesIn(after, await discoverStoryParts(after)) - countRowlessTablesIn(before, await discoverStoryParts(before));
    if (shells > 0) {
      return { status: 'fail', reason: 'empty-table-remains', detail: `${shells} table(s) without rows beyond the input's own` };
    }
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
