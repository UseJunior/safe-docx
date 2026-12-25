import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange } from '../compare-types.js';
import { readCommentParents } from './auxiliaryIdCollision.js';
import { sectionIndexOf } from './picturePayload.js';
import { attribute, closest, COMMENTS_PART, idOf, isDeleted, STORY_PARTS, THREAD_PART, W, wordElements } from './repeatedComments.js';

const MARKS = ['commentRangeStart', 'commentRangeEnd', 'commentReference'];

const children = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
const child = (element: Element | undefined, ...path: string[]): Element | undefined => path.reduce<Element | undefined>(
  (parent, localName) => parent && children(parent).find((node) => node.namespaceURI === W && node.localName === localName), element);

/** The comment that starts the thread of `id`. */
function rootOf(parents: ReadonlyMap<string, string>, id: string): string {
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    seen.add(parent);
    id = parent;
  }
  return id;
}

/** The tracked deletion of this comparison around a comment's mark, if the mark can stand without it. */
function ownDeletion(mark: Element, isOwn: (revision: Element) => boolean): Element | undefined {
  const deletion = closest(mark, W, 'del', 'moveFrom');
  if (!deletion || deletion.localName !== 'del' || !isOwn(deletion) || closest(deletion, W, 'del', 'moveFrom')) return undefined;
  // Accept All removes the whole paragraph or row, and a mark left in it would keep it.
  if (child(closest(mark, W, 'p'), 'pPr', 'rPr', 'del') || child(closest(mark, W, 'tr'), 'trPr', 'del')) return undefined;
  return deletion;
}

/** Take a comment's mark out of the tracked deletion around it. */
function withoutDeletion(mark: Element, deletion: Element): void {
  const run = closest(mark, W, 'r');
  let kept = mark;
  if (run && children(run).some((node) => node !== mark && node.localName !== 'rPr')) {
    kept = run.cloneNode(false) as Element;
    const properties = child(run, 'rPr');
    if (properties) kept.appendChild(properties.cloneNode(true));
    kept.appendChild(mark);
  } else if (run) {
    kept = run;
  }
  deletion.parentNode!.insertBefore(kept, mark.localName === 'commentRangeStart' ? deletion : deletion.nextSibling);
  if (children(deletion).length === 0) deletion.parentNode!.removeChild(deletion);
}

/**
 * Leave a deleted reply in the redline without a tracked deletion while its
 * thread stays, and name it.
 *
 * Word has no tracked form for deleting one reply. When Accept All removes
 * the reference of a reply, Word removes the whole thread, with comments that
 * nobody deleted (measured in Word for Mac 16.118). A changed reply is a
 * deleted and an added one, so both are then in the thread.
 *
 * A reply goes with its thread when the first comment is deleted too. Runs on
 * the finished document, where every reference has a comment of its own.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2109
 */
export async function keepThreadsOfDeletedReplies(
  document: Buffer,
  isOwn: (revision: Element) => boolean,
): Promise<{ document: Buffer; changes: UnrepresentedChange[] }> {
  const unchanged = { document, changes: [] };
  // A package names its parts in plain bytes, so most documents need no unpacking.
  if (!new TextDecoder('latin1').decode(document).includes(THREAD_PART)) return unchanged;
  const archive = await DocxArchive.load(document);
  const commentsXml = await archive.getFile(COMMENTS_PART);
  if (commentsXml === null) return unchanged;
  const comments = new Map(wordElements(parseXml(commentsXml), 'comment').map((comment) => [idOf(comment), comment]));
  const parents = await readCommentParents(archive, comments);
  if (parents.size === 0) return unchanged;

  const stories: Array<{ path: string; xml: Document; marks: Element[] }> = [];
  for (const path of STORY_PARTS) {
    const source = await archive.getFile(path);
    if (!source?.includes('commentReference')) continue;
    const xml = parseXml(source);
    stories.push({ path, xml, marks: MARKS.flatMap((localName) => wordElements(xml, localName)) });
  }
  const references = stories.flatMap(({ marks }) => marks.filter((mark) => mark.localName === 'commentReference'));
  const staying = new Set(references.filter((reference) => !isDeleted(reference)).map(idOf));

  const changes: UnrepresentedChange[] = [];
  const serializer = new XMLSerializer();
  for (const { path, xml, marks } of stories) {
    const listed = new Set<string>();
    for (const reference of marks) {
      const id = idOf(reference);
      if (reference.localName !== 'commentReference' || listed.has(id) || staying.has(id)) continue;
      if (!parents.has(id) || !staying.has(rootOf(parents, id)) || !ownDeletion(reference, isOwn)) continue;
      listed.add(id);
      const comment = comments.get(id)!;
      changes.push({
        scope: 'comment', kind: 'removed', sectionIndex: path === STORY_PARTS[0] ? sectionIndexOf(reference) : 0,
        comment: {
          partPath: path, id, author: attribute(comment, 'author')?.value ?? '',
          text: wordElements(comment, 'p').map((paragraph) => wordElements(paragraph, 't').map((text) => text.textContent ?? '').join('')).join('\n'),
        },
      });
    }
    if (listed.size === 0) continue;
    for (const mark of marks) {
      const deletion = listed.has(idOf(mark)) ? ownDeletion(mark, isOwn) : undefined;
      if (deletion) withoutDeletion(mark, deletion);
    }
    archive.setFile(path, serializer.serializeToString(xml));
  }
  return changes.length === 0 ? unchanged : { document: await archive.save(), changes };
}
