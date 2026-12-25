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

/** The tracked deletion or move with which Accept All removes the element: around it, or on its table row. */
function removalOf(element: Element): Element | undefined {
  const around = closest(element, W, 'del', 'moveFrom');
  if (around) return around;
  for (let row = closest(element, W, 'tr'); row; row = closest(row, W, 'tr')) {
    const properties = Array.from(row.childNodes).find((node) => (node as Element).localName === 'trPr');
    const deletion = properties && Array.from(properties.childNodes).find((node) => (node as Element).localName === 'del');
    if (deletion) return deletion as Element;
  }
  return undefined;
}

/** The comment that starts the thread of `id`. */
function rootOf(parents: ReadonlyMap<string, string>, id: string): string {
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    seen.add(parent);
    id = parent;
  }
  return id;
}

const textOf = (comment: Element): string => wordElements(comment, 'p')
  .map((paragraph) => wordElements(paragraph, 't').map((text) => text.textContent ?? '').join('')).join('\n');
const authorOf = (comment: Element): string => attribute(comment, 'author')?.value ?? '';
/** What a comment says, whatever its number: the comparison gives some comments new ids. */
const contentOf = (comment: Element): string =>
  JSON.stringify([authorOf(comment), attribute(comment, 'date')?.value ?? '', textOf(comment)]);

/** Remove a comment's mark, and the run or revision that it leaves empty. */
function removeMark(mark: Element): void {
  let node: Element = mark;
  for (;;) {
    const parent = node.parentNode as Element;
    parent.removeChild(node);
    const isEmpty = Array.from(parent.childNodes).every((child) => child.nodeType !== 1 || (child as Element).localName === 'rPr');
    if (parent.namespaceURI !== W || !['r', 'del', 'moveFrom'].includes(parent.localName!) || !isEmpty) return;
    node = parent;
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
 * A deletion that the original already tracks stays as it is. Runs on the
 * finished document, where every reference has a comment of its own.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2109
 */
export async function keepThreadsOfDeletedReplies(
  original: Buffer,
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
  const candidates = all.filter(({ reference, id }) => !staying.has(id) && comments.has(id) && parents.has(id) &&
    staying.has(rootOf(parents, id)) && isOwn(removalOf(reference)!));
  if (candidates.length === 0) return unchanged;

  // An earlier revision can have the author and the date of this comparison.
  const before = await readComments(original);
  const pending = new Set(before?.stories.flatMap(({ references }) => references.filter(removalOf))
    .flatMap((reference) => before.comments.get(idOf(reference)) ?? []).map(contentOf));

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
    if (kept.has(id) || !candidates.some((candidate) => candidate.reference === reference)) continue;
    const comment = comments.get(id)!;
    const content = contentOf(comment);
    if (pending.has(content)) continue;
    kept.add(id);
    const isThere = [...staying.keys()].some((other) => rootOf(parents, other) === thread && parents.has(other) &&
      contentOf(comments.get(other)!) === content);
    changes.push({
      scope: 'comment', kind: isThere ? 'changed' : 'removed', sectionIndex: path === STORY_PARTS[0] ? sectionIndexOf(reference) : 0,
      comment: { partPath: path, id, author: authorOf(comment), text: textOf(comment) },
    });
    ends.set(thread, (ends.get(thread) ?? staying.get(thread)!).map((end) => {
      const run = closest(end, W, 'r')!;
      const added = run.cloneNode(false) as Element;
      const properties = Array.from(run.childNodes).find((node) => (node as Element).localName === 'rPr');
      if (properties) added.appendChild(properties.cloneNode(true));
      const mark = added.appendChild(end.cloneNode(true)) as Element;
      mark.setAttributeNS(W, 'w:id', id);
      // Reject All removes an insertion, and the reply has to stay then too.
      const insertion = closest(end, W, 'ins', 'moveTo');
      const place = insertion && closest(insertion, W, 'p') === closest(end, W, 'p') ? insertion : run;
      place.parentNode!.insertBefore(added, place.nextSibling);
      return mark;
    }));
  }
  if (kept.size === 0) return unchanged;
  const old = new Set(all.filter(({ id }) => kept.has(id)).map(({ reference }) => reference));
  const serializer = new XMLSerializer();
  for (const { path, xml } of stories) {
    for (const localName of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) {
      for (const mark of wordElements(xml, localName)) {
        if (kept.has(idOf(mark)) && (localName !== 'commentReference' || old.has(mark))) removeMark(mark);
      }
    }
    archive.setFile(path, serializer.serializeToString(xml));
  }
  return { document: await archive.save(), changes };
}
