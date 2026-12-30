import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange } from '../compare-types.js';
import { readCommentParents } from './auxiliaryIdCollision.js';
import { sectionIndexOf } from './picturePayload.js';
import { attribute, closest, COMMENTS_PART, idOf, STORY_PARTS, THREAD_PART, W, wordElements } from './repeatedComments.js';

interface CommentedDocument {
  archive: DocxArchive;
  comments: Map<string, Element>;
  /** The comment that each reply answers. */
  parents: Map<string, string>;
  stories: Array<{ path: string; xml: Document; references: Element[] }>;
}

async function readComments(document: Buffer): Promise<CommentedDocument | undefined> {
  // A package names its parts in plain bytes, so most documents need no unpacking.
  if (!new TextDecoder('latin1').decode(document).includes(THREAD_PART)) return undefined;
  const archive = await DocxArchive.load(document);
  const commentsXml = await archive.getFile(COMMENTS_PART);
  if (commentsXml === null) return undefined;
  const comments = new Map(wordElements(parseXml(commentsXml), 'comment').map((comment) => [idOf(comment), comment]));
  const parents = await readCommentParents(archive, comments);
  if (parents.size === 0) return undefined;
  const stories: CommentedDocument['stories'] = [];
  for (const path of STORY_PARTS) {
    const source = await archive.getFile(path);
    if (!source?.includes('commentReference')) continue;
    const xml = parseXml(source);
    stories.push({ path, xml, references: wordElements(xml, 'commentReference') });
  }
  return { archive, comments, parents, stories };
}

/** The tracked change of a kind that covers the element: around it, or on its table row. */
function revisionOver(element: Element, kind: 'ins' | 'del', move: 'moveTo' | 'moveFrom'): Element | undefined {
  const around = closest(element, W, kind, move);
  if (around) return around;
  for (let row = closest(element, W, 'tr'); row; row = closest(row, W, 'tr')) {
    const properties = Array.from(row.childNodes).find((node) => (node as Element).localName === 'trPr');
    const revision = properties && Array.from(properties.childNodes).find((node) => (node as Element).localName === kind);
    if (revision) return revision as Element;
  }
  return undefined;
}
/** The tracked deletion or move with which Accept All removes the element. */
export const removalOf = (element: Element): Element | undefined => revisionOver(element, 'del', 'moveFrom');
/** The tracked insertion or move with which Reject All removes the element. */
export const insertionOf = (element: Element): Element | undefined => revisionOver(element, 'ins', 'moveTo');

/** The comment that starts the thread of `id`. */
function rootOf(parents: ReadonlyMap<string, string>, id: string): string {
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    seen.add(parent);
    id = parent;
  }
  return id;
}

export const textOf = (comment: Element): string => wordElements(comment, 'p')
  .map((paragraph) => wordElements(paragraph, 't').map((text) => text.textContent ?? '').join('')).join('\n');
export const authorOf = (comment: Element): string => attribute(comment, 'author')?.value ?? '';
/** What a comment says, whatever its number: the comparison gives some comments new ids. */
const contentOf = (comment: Element): string => {
  const date = attribute(comment, 'date') ?? attribute(comment, 'dateUtc');
  return JSON.stringify([authorOf(comment), date?.localName, date?.value, textOf(comment)]);
};

/** Remove a comment's mark, and the run or revision that it leaves empty. */
function removeMark(mark: Element): void {
  let node: Element = mark;
  for (;;) {
    const parent = node.parentNode as Element;
    parent.removeChild(node);
    const isEmpty = Array.from(parent.childNodes).every((child) => child.nodeType !== 1 || (child as Element).localName === 'rPr');
    if (parent.namespaceURI !== W || !['r', 'del', 'ins', 'moveFrom'].includes(parent.localName!) || !isEmpty) return;
    node = parent;
  }
}

/** The start and end of each tracked move that takes nothing from its old place. */
function emptyMoves(xml: Document): Map<Element, Element> {
  const moves = new Map<Element, Element>();
  for (const start of wordElements(xml, 'moveFromRangeStart')) {
    let end = start.nextSibling;
    while (end && end.nodeType !== 1) end = end.nextSibling;
    if (end && (end as Element).localName === 'moveFromRangeEnd' && idOf(end as Element) === idOf(start)) moves.set(start, end as Element);
  }
  return moves;
}

/** End the moves that became empty because they held only a reply: the other side becomes an insertion. */
function endEmptyMoves(xml: Document, emptyBefore: ReadonlyMap<Element, Element>): void {
  for (const [start, end] of emptyMoves(xml)) {
    if (emptyBefore.has(start)) continue;
    const name = attribute(start, 'name')?.value;
    const target = wordElements(xml, 'moveToRangeStart').find((other) => attribute(other, 'name')?.value === name);
    const id = target && idOf(target);
    for (let node: Node | null = target?.nextSibling ?? null; node;) {
      const next: Node | null = node.nextSibling;
      const element = node as Element;
      if (element.localName === 'moveToRangeEnd' && idOf(element) === id) {
        element.parentNode!.removeChild(element);
        break;
      }
      if (element.namespaceURI === W && element.localName === 'moveTo') {
        const insertion = xml.createElementNS(W, 'w:ins');
        for (const { name: attributeName, value } of Array.from(element.attributes)) insertion.setAttributeNS(W, attributeName, value);
        while (element.firstChild) insertion.appendChild(element.firstChild);
        element.parentNode!.replaceChild(insertion, element);
      }
      node = next;
    }
    for (const mark of [start, end, target]) mark?.parentNode?.removeChild(mark);
  }
}

/**
 * Keep a deleted reply in the redline without a tracked deletion while its
 * thread stays, and name it.
 *
 * Word has no tracked form for deleting one reply. When Accept All removes
 * the reference of a reply, Word removes the whole thread, with comments that
 * nobody deleted (measured in Word for Mac 16.118). The reference therefore
 * moves out of the deleted text, to the references of the thread that stay.
 * The reply needs no range of its own: Word shows it with its thread.
 *
 * A changed reply is a deleted and an added one, so both are then in the
 * thread. A reply goes with its thread when the first comment is deleted too.
 * A deletion that a document already tracks stays as it is. Runs on the
 * finished document, where every reference has a comment of its own.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2109
 */
export async function keepThreadsOfDeletedReplies(
  original: Buffer,
  revised: Buffer,
  document: Buffer,
  isOwn: (revision: Element) => boolean,
): Promise<{ document: Buffer; changes: UnrepresentedChange[] }> {
  const unchanged = { document, changes: [] };
  const redline = await readComments(document);
  if (!redline) return unchanged;
  const { archive, comments, parents, stories } = redline;
  const all = stories.flatMap(({ path, references }) => references.map((reference) => ({ path, reference, id: idOf(reference) })));
  const staying = new Map<string, Element[]>();
  for (const { reference, id } of all) if (!removalOf(reference)) staying.set(id, [...(staying.get(id) ?? []), reference]);
  const candidates = new Set(all.filter(({ reference, id }) => !staying.has(id) && comments.has(id) && parents.has(id) &&
    staying.has(rootOf(parents, id)) && isOwn(removalOf(reference)!)).map(({ reference }) => reference));
  if (candidates.size === 0) return unchanged;

  // An earlier revision can have the author and the date of this comparison.
  const pending = new Set<string>();
  for (const input of [await readComments(original), await readComments(revised)]) {
    for (const reference of input?.stories.flatMap(({ references }) => references) ?? []) {
      const removal = removalOf(reference);
      const comment = input!.comments.get(idOf(reference));
      if (removal && comment && isOwn(removal)) pending.add(contentOf(comment));
    }
  }
  const inThread = (thread: string, content: string) => JSON.stringify([thread, content]);
  const stayingReplies = new Set([...staying.keys()].filter((id) => parents.has(id) && comments.has(id))
    .map((id) => inThread(rootOf(parents, id), contentOf(comments.get(id)!))));

  const changes: UnrepresentedChange[] = [];
  const kept = new Set<string>();
  /** The reference after which the next kept reply of a thread goes: all copies of it, as a drawing can hold its text twice. */
  const ends = new Map<string, Element[]>();
  for (const { path, reference, id } of all) {
    const thread = rootOf(parents, id);
    if (staying.has(id)) {
      if (parents.has(id) && !closest(reference, W, 'ins', 'moveTo')) ends.set(thread, staying.get(id)!);
      continue;
    }
    if (kept.has(id) || !candidates.has(reference)) continue;
    const comment = comments.get(id)!;
    const content = contentOf(comment);
    if (pending.has(content)) continue;
    kept.add(id);
    changes.push({
      scope: 'comment', kind: stayingReplies.has(inThread(thread, content)) ? 'changed' : 'removed', sectionIndex: path === STORY_PARTS[0] ? sectionIndexOf(reference) : 0,
      comment: { partPath: path, id, author: authorOf(comment), text: textOf(comment) },
    });
    ends.set(thread, (ends.get(thread) ?? staying.get(thread)!).map((end) => {
      const run = closest(end, W, 'r')!;
      const added = run.cloneNode(false) as Element;
      const properties = Array.from(run.childNodes).find((node) => (node as Element).localName === 'rPr');
      if (properties) {
        const copy = added.appendChild(properties.cloneNode(true)) as Element;
        // A tracked format change of the first comment's reference is not one of the reply.
        for (const change of wordElements(copy, 'rPrChange')) copy.removeChild(change);
      }
      const mark = added.appendChild(end.cloneNode(true)) as Element;
      mark.setAttributeNS(W, 'w:id', id);
      // Reject All removes what this comparison inserted, and the reply has to stay then too.
      const insertion = closest(end, W, 'ins', 'moveTo');
      const place = insertion && isOwn(insertion) && closest(insertion, W, 'p') === closest(end, W, 'p') ? insertion : run;
      place.parentNode!.insertBefore(added, place.nextSibling);
      return mark;
    }));
  }
  if (kept.size === 0) return unchanged;
  const old = new Set(all.filter(({ id }) => kept.has(id)).map(({ reference }) => reference));
  const serializer = new XMLSerializer();
  for (const { path, xml } of stories) {
    let hasChanged = false;
    const emptyBefore = emptyMoves(xml);
    for (const localName of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) {
      for (const mark of wordElements(xml, localName)) {
        if (!kept.has(idOf(mark))) continue;
        hasChanged = true;
        if (localName !== 'commentReference' || old.has(mark)) removeMark(mark);
      }
    }
    if (!hasChanged) continue;
    endEmptyMoves(xml, emptyBefore);
    archive.setFile(path, serializer.serializeToString(xml));
  }
  return { document: await archive.save(), changes };
}
