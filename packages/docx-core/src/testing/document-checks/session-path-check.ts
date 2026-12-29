/**
 * Checks that follow the path of an editing session (#1959).
 *
 * The round-trip check loads a document and saves it. An editing session does
 * more: on open it tidies the document (`normalize()`) and writes an id
 * bookmark into every paragraph; on save it takes the bookmarks out and puts
 * back the original XML of every block nobody edited. These checks take that
 * path, once without an edit and once with one.
 *
 * The session itself lives in docx-mcp, which docx-core must not import, so
 * `openAsSession` repeats its opening steps:
 *   - body: SessionManager.finalizeNewSession (docx-mcp/src/session/manager.ts);
 *   - headers and footers: insertStoryParagraphBookmarks, which docx-mcp calls
 *     when a tool first reads them.
 */
import { XMLSerializer } from '@xmldom/xmldom';
import { DocxDocument } from '../../primitives/document.js';
import { getParagraphBookmarkId } from '../../primitives/bookmarks.js';
import { getParagraphText, replaceParagraphTextRange } from '../../primitives/text.js';
import { createRevisionContext } from '../../revisions/emit.js';
import { inferStartingRevisionIdState } from '../../revisions/ids.js';
import { comparePackages } from './round-trip-check.js';
import { compareNoteBindings, compareSectionBindings, compareStoryTexts } from './resolve-all-check.js';
import { HarnessReadError, type StoryReading, discoverStories, readStoryPackage, readStoryReading } from './revision-reading.js';
import { type PackageContents, W_NS, decodeUtf, parseXmlStrict, readPackage } from './package-reader.js';
import { type CheckOutcome, NO_TEXT, outcomeFromThrow } from './types.js';

const SESSION_ID = 'mcp_documentcheck';
const AUTHOR = 'SafeDocx document check';
const REVISION_DATE = '2026-01-01T00:00:00Z';
const REPLACEMENT = 'SafeDocxCheck';
const WORD = /[\p{L}\p{N}]{2,}/u;
const ENDS_WORD: ReadonlySet<string> = new Set(['p', 'br', 'cr', 'tab', 'sym', 'noBreakHyphen']);

/**
 * What the MCP `save` tool writes (docx-mcp/src/tools/save.ts): `tracked` and
 * `clean` for a session with an AI author, `untracked` for one without.
 */
export const SESSION_OUTPUTS = ['untracked', 'tracked', 'clean'] as const;
export type SessionOutput = (typeof SESSION_OUTPUTS)[number];

export async function openAsSession(input: Uint8Array): Promise<DocxDocument> {
  const doc = await DocxDocument.load(input);
  doc.normalize();
  doc.insertParagraphBookmarks(SESSION_ID);
  for (const part of await doc.getSelectedHeaderFooterPartPaths()) await doc.insertStoryParagraphBookmarks(part, SESSION_ID);
  return doc;
}

export async function saveFromSession(doc: DocxDocument, output: SessionOutput): Promise<Uint8Array> {
  const options = { cleanBookmarks: true, minimalReserialization: true };
  const { buffer } = output === 'clean'
    ? await doc.toAcceptedBuffer({ author: AUTHOR, normalizeFirst: true }, { cleanBookmarks: true })
    : await doc.toBuffer(output === 'tracked' ? { ...options, preserveOriginalBookmarks: true } : options);
  return new Uint8Array(buffer);
}

function withPrefix(outcome: CheckOutcome, prefix: string): CheckOutcome {
  return outcome.status === 'fail' ? { ...outcome, detail: `${prefix}: ${outcome.detail ?? ''}` } : outcome;
}

function readerFailure(error: unknown): CheckOutcome {
  if (error instanceof HarnessReadError) return { status: 'error', errorName: `HarnessRead:${error.kind}`, message: error.message };
  return { status: 'error', errorName: `HarnessRead:${error instanceof Error ? error.constructor.name : 'unknown'}` };
}

/** Open as a session, edit nothing, save: every output must equal the input. */
export async function runSessionRoundTripCheck(input: Uint8Array): Promise<CheckOutcome> {
  let doc: DocxDocument;
  try { doc = await openAsSession(input); } catch (error) { return outcomeFromThrow(error); }
  let before: PackageContents | undefined;
  for (const output of SESSION_OUTPUTS) {
    let saved: Uint8Array;
    try { saved = await saveFromSession(doc, output); } catch (error) { return outcomeFromThrow(error); }
    try {
      before ??= await readPackage(input);
      const difference = comparePackages(before, await readPackage(saved));
      if (difference) return withPrefix(difference, `${output} save`);
    } catch (error) { return readerFailure(error); }
  }
  return { status: 'pass' };
}

interface SessionEdit {
  /** Position of the edited paragraph among the body's `w:p` elements. */
  paragraphIndex: number;
  /** The word that REPLACEMENT took the place of. */
  word: string;
  tracked: DocxDocument;
  plain: DocxDocument;
}

/**
 * Replaces the first word of the first body paragraph that accepts the edit,
 * tracked on one copy and untracked on another. A paragraph the product
 * declines to edit (a coded error) is passed over; an uncoded error is thrown.
 * A word with a note reference inside it is declined too (`preserveReferences`):
 * replacing it leaves a note nothing refers to, which the reader keeps in the
 * untracked copy and drops in the tracked one.
 *
 * With no edit made, returns the first refusal, or null when no paragraph
 * offered a word.
 */
async function editFirstWord(session: DocxDocument): Promise<SessionEdit | CheckOutcome | null> {
  let refusal: CheckOutcome | null = null;
  const seeds = await session.getRevisionSeedDocuments();
  const paragraphs = session.getParagraphs();
  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
    const paragraph = paragraphs[paragraphIndex]!;
    const id = getParagraphBookmarkId(paragraph);
    const word = WORD.exec(getParagraphText(paragraph));
    if (!id || !word) continue;
    const edit = (tracked: boolean): DocxDocument => {
      const copy = session.fork();
      const target = copy.getParagraphElementById(id);
      if (!target) throw new Error('paragraph id is not on the copy');
      const ctx = tracked
        ? createRevisionContext({ author: AUTHOR, date: REVISION_DATE, idState: inferStartingRevisionIdState(...seeds) })
        : undefined;
      replaceParagraphTextRange(target, word.index, word.index + word[0].length, REPLACEMENT, ctx, {
        paragraphIsNumbered: copy.isParagraphNumbered(target),
        preserveReferences: true,
      });
      // As replace_text does after its edit.
      copy.mergeRunsOnly({ preserveRsidIdentity: true });
      copy.markMutated();
      return copy;
    };
    try {
      return { paragraphIndex, word: word[0], tracked: edit(true), plain: edit(false) };
    } catch (error) {
      const outcome = outcomeFromThrow(error);
      if (outcome.status !== 'refused') throw error;
      refusal ??= outcome;
    }
  }
  return refusal;
}

/** Whether any body paragraph of the source holds a word, by the harness's own reading. */
async function bodyHasWord(input: Uint8Array): Promise<boolean> {
  const pkg = await readPackage(input);
  const { main } = await discoverStories(pkg);
  const body = parseXmlStrict(decodeUtf(pkg.bytes.get(main)!)).getElementsByTagNameNS(W_NS, 'body').item(0);
  // A break, a tab or a new paragraph ends a word; a new run does not.
  const text = Array.from(body?.getElementsByTagNameNS(W_NS, '*') ?? []).map((el) =>
    el.localName === 't' ? el.textContent ?? '' : ENDS_WORD.has(el.localName ?? '') ? ' ' : '').join('');
  return WORD.test(text);
}

/**
 * The package with one body paragraph emptied, or with the whole top-level
 * body block that holds it emptied, so that the rest can be compared.
 */
async function withoutEdit(pkg: PackageContents, index: number, scope: 'paragraph' | 'block'): Promise<PackageContents> {
  const { main } = await discoverStories(pkg);
  const doc = parseXmlStrict(decodeUtf(pkg.bytes.get(main)!));
  const body = doc.getElementsByTagNameNS(W_NS, 'body').item(0);
  const paragraph = body?.getElementsByTagNameNS(W_NS, 'p').item(index);
  if (!paragraph) throw new HarnessReadError('NoMainStory', `no body paragraph ${index}`);
  let emptied: Element = paragraph;
  if (scope === 'block') while (emptied.parentNode !== body) emptied = emptied.parentNode as Element;
  while (emptied.firstChild) emptied.removeChild(emptied.firstChild);
  const bytes = new Map(pkg.bytes);
  bytes.set(main, new TextEncoder().encode(new XMLSerializer().serializeToString(doc as never)));
  return { ...pkg, bytes };
}

function compareReadings(a: StoryReading, b: StoryReading): CheckOutcome | null {
  return compareStoryTexts(a.stories, b.stories)
    ?? compareSectionBindings(a.bindings, b.bindings)
    ?? compareNoteBindings(a.noteBindings, b.noteBindings);
}

/** How often the replacement is in the main document part, wherever it sits. */
async function countReplacements(pkg: PackageContents): Promise<number> {
  const { main } = await discoverStories(pkg);
  return decodeUtf(pkg.bytes.get(main)!).split(REPLACEMENT).length - 1;
}

/** Compares the source with the untracked edit, its replacement turned back into the original word. */
function compareUntrackedEdit(source: StoryReading, reading: StoryReading, word: string): CheckOutcome | null {
  const restore = <T extends { paragraphs: string[] }>(story: T): T =>
    ({ ...story, paragraphs: story.paragraphs.map((text) => text.replace(REPLACEMENT, () => word)) });
  return compareReadings(source, { ...reading, stories: reading.stories.map(restore) });
}

/**
 * Open as a session, make one small edit with and without tracking, save. On
 * the saved bytes:
 *   - untracked output: its XML holds the replacement once, so an edit that
 *     did nothing fails. With the word put back, Accept All reads as the input
 *     does. Reject All is not compared: a deletion someone else tracked inside
 *     the word would come back beside it, not within it;
 *   - tracked output: Reject All reads as the input, Accept All reads as the
 *     untracked output;
 *   - clean output: reads as the untracked output after Accept All and after
 *     Reject All, so none of the edit's tracked changes is left in it;
 *   - every output: everything but the edited paragraph equals the input. A
 *     difference beside it, in the same top-level block (a table or a content
 *     control), has its own reason, `edited-block-differs`: save restores the
 *     original XML block by block, so that is a different defect from one
 *     that reaches the rest of the document. It is reported only when nothing
 *     else fails in any output.
 */
export async function runSessionEditCheck(input: Uint8Array): Promise<CheckOutcome> {
  let edit: SessionEdit | null;
  const savedBytes: Array<[SessionOutput, Uint8Array]> = [];
  try {
    const made = await editFirstWord(await openAsSession(input));
    if (made && 'status' in made) return made;
    edit = made;
  } catch (error) { return outcomeFromThrow(error); }
  if (!edit) {
    try {
      return { status: 'not-applicable', reason: await bodyHasWord(input) ? 'no-editable-paragraph' : NO_TEXT };
    } catch (error) { return readerFailure(error); }
  }
  try {
    for (const output of SESSION_OUTPUTS) {
      savedBytes.push([output, await saveFromSession(output === 'untracked' ? edit.plain : edit.tracked, output)]);
    }
  } catch (error) { return outcomeFromThrow(error); }
  try {
    const before = await readStoryPackage(input);
    const plain = await readStoryPackage(savedBytes[0]![1]);
    const count = await countReplacements(plain);
    if (count !== 1) return { status: 'fail', reason: 'text-differs', detail: `untracked save: the replacement is there ${count} times` };
    const inputPackage = await readPackage(input);
    let beside: CheckOutcome | null = null;
    for (const [output, bytes] of savedBytes) {
      const saved = await readStoryPackage(bytes);
      for (const mode of output === 'untracked' ? ['accepted'] as const : ['rejected', 'accepted'] as const) {
        const actual = await readStoryReading(saved, mode);
        const difference = output === 'untracked'
          ? compareUntrackedEdit(await readStoryReading(before, mode), actual, edit.word)
          : compareReadings(await readStoryReading(output === 'tracked' && mode === 'rejected' ? before : plain, mode), actual);
        if (difference) return withPrefix(difference, `${output} save, ${mode === 'rejected' ? 'Reject All' : 'Accept All'}`);
      }
      const savedPackage = await readPackage(bytes);
      const compareWithout = async (scope: 'paragraph' | 'block'): Promise<CheckOutcome | null> => comparePackages(
        await withoutEdit(inputPackage, edit.paragraphIndex, scope), await withoutEdit(savedPackage, edit.paragraphIndex, scope),
      );
      const outside = await compareWithout('block');
      if (outside) return withPrefix(outside, `${output} save, outside the edited block`);
      const difference = await compareWithout('paragraph');
      if (difference?.status === 'fail') beside ??= withPrefix({ ...difference, reason: 'edited-block-differs' }, `${output} save, beside the edited paragraph`);
    }
    if (beside) return beside;
    return { status: 'pass' };
  } catch (error) { return readerFailure(error); }
}
