import { XMLSerializer } from '@xmldom/xmldom';
import { type DocxArchive, OOXML } from '@usejunior/docx-core';
import {
  collectUsedParaIds, COMMENT_ID_TAGS, commentContentReaders, createParaIdAllocator, type LazyArchiveXml, normalizeParaId,
  openAuxiliaryStories, parseEntries, readCommentParents, rewriteCommentRowParaIds, trackMaxNumericId,
} from './auxiliaryIdCollision.js';
import { COMMENTS_PART } from './repeatedComments.js';

interface CommentSide {
  document: Document;
  comments: Map<string, Element>;
  /** The content of each comment, without its ids. */
  contents: Map<string, string>;
  /** The comment that each reply answers. */
  parents: Map<string, string>;
  /** Every comment, in the order of the references; those without one come last. */
  order: string[];
  stories: Map<string, LazyArchiveXml>;
}

async function readSide(archive: DocxArchive, commentsXml: string, contentOf: (comment: Element) => string): Promise<CommentSide> {
  const { doc: document, entries: comments } = parseEntries(commentsXml, 'w:comment');
  const stories = await openAuxiliaryStories(archive);
  const references = [...stories.values()].flatMap((story) => story.attributeValues(['w:commentReference'], 'w:id'));
  return {
    document,
    comments,
    contents: new Map([...comments].map(([id, comment]) => [id, contentOf(comment)])),
    parents: await readCommentParents(archive, comments),
    order: [...new Set([...references.filter((id) => comments.has(id)), ...comments.keys()])],
    stories,
  };
}

/** The original comment that each revised comment is, by `w:id`. */
function pairComments(original: CommentSide, revised: CommentSide): Map<string, string> {
  const isSame = (originalId: string, revisedId: string) =>
    original.contents.has(originalId) && original.contents.get(originalId) === revised.contents.get(revisedId);
  const [originalParents, revisedParents] = [new Map(original.parents), new Map(revised.parents)];
  for (const id of revised.order) {
    // One document may have lost its thread rows. The number then tells enough.
    if (!isSame(id, id) || originalParents.has(id) === revisedParents.has(id)) continue;
    originalParents.delete(id);
    revisedParents.delete(id);
  }
  const partners = new Map<string, string>();
  // First the comments that answer none, then the replies to each pair.
  const threads: Array<[string | undefined, string | undefined]> = [[undefined, undefined]];
  for (const [originalParent, revisedParent] of threads) {
    const waiting = new Set(original.order.filter((id) => originalParents.get(id) === originalParent));
    const candidates = revised.order.filter((id) => revisedParents.get(id) === revisedParent);
    const pair = (originalId: string, revisedId: string) => {
      waiting.delete(originalId);
      partners.set(revisedId, originalId);
      threads.push([originalId, revisedId]);
    };
    for (const id of candidates) if (waiting.has(id) && isSame(id, id)) pair(id, id);
    for (const id of candidates) {
      if (partners.has(id)) continue;
      const originalId = [...waiting].find((other) => isSame(other, id));
      if (originalId !== undefined) pair(originalId, id);
    }
  }
  return partners;
}

const paragraphsOf = (comment: Element | undefined): Element[] => Array.from(comment?.getElementsByTagName('w:p') ?? []);

/**
 * Give each unchanged comment of the revised document the `w:id` and the
 * paragraph ids that it has in the original, so that it compares as the same
 * comment. Word gives comments other numbers when one is added or removed
 * before them.
 *
 * Two comments are the same when their content is (`commentContentReaders`)
 * and they answer the same comment. Of several with one content, those that
 * kept their number are paired first and the others in the order of the text.
 * A revised comment that is not paired gives up an id that is now taken. The
 * collision passes that follow handle the others.
 *
 * Changes the revised archive in place and returns whether it did. The rows of
 * commentsExtensible.xml need nothing: they name a durable id, which stays.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2150
 */
export async function alignRenumberedComments(originalArchive: DocxArchive, revisedArchive: DocxArchive): Promise<boolean> {
  const [originalXml, revisedXml] = await Promise.all([originalArchive.getFile(COMMENTS_PART), revisedArchive.getFile(COMMENTS_PART)]);
  if (!originalXml || !revisedXml) return false;
  const [originalContent, revisedContent] = await commentContentReaders(originalArchive, revisedArchive);
  const original = await readSide(originalArchive, originalXml, originalContent);
  const revised = await readSide(revisedArchive, revisedXml, revisedContent);
  const partners = pairComments(original, revised);

  const ids = new Map(partners);
  const takenIds = new Set(partners.values());
  let highestId = 0;
  for (const { comments, stories } of [original, revised]) {
    const used = [...stories.values()].flatMap((story) => story.attributeValues(COMMENT_ID_TAGS, 'w:id'));
    for (const id of [...comments.keys(), ...used]) highestId = trackMaxNumericId(id, highestId);
  }
  for (const [id, content] of revised.contents) {
    // The same reply to another comment: the collision pass does not look at what it answers.
    const isUnpairedDouble = original.contents.get(id) === content;
    if (!partners.has(id) && (takenIds.has(id) || isUnpairedDouble)) ids.set(id, String(++highestId));
  }

  const paraIds = new Map<string, string>();
  const takenParaIds = new Set<string>();
  const pairedParagraphs = new Map<Element, string>();
  for (const [revisedId, originalId] of partners) {
    const originalParagraphs = paragraphsOf(original.comments.get(originalId));
    paragraphsOf(revised.comments.get(revisedId)).forEach((paragraph, index) => {
      const paraId = originalParagraphs[index]?.getAttribute('w14:paraId');
      if (!paraId) return;
      pairedParagraphs.set(paragraph, paraId);
      takenParaIds.add(normalizeParaId(paraId));
      const own = paragraph.getAttribute('w14:paraId');
      if (own) paraIds.set(normalizeParaId(own), paraId);
    });
  }
  const allocateParaId = await createParaIdAllocator(originalArchive, revisedArchive);
  const usedParaIds = new Set<string>();
  for (const path of [COMMENTS_PART, 'word/commentsExtended.xml', 'word/commentsIds.xml']) {
    collectUsedParaIds(await revisedArchive.getFile(path), usedParaIds);
  }
  for (const paraId of usedParaIds) {
    if (takenParaIds.has(paraId) && !paraIds.has(paraId)) paraIds.set(paraId, allocateParaId());
  }

  let hasChanged = false;
  const set = (element: Element, namespace: string, name: string, value: string | undefined) => {
    if (value === undefined || element.getAttribute(name) === value) return;
    element.setAttributeNS(namespace, name, value);
    hasChanged = true;
  };
  for (const [id, comment] of revised.comments) {
    set(comment, OOXML.W_NS, 'w:id', ids.get(id));
    for (const paragraph of paragraphsOf(comment)) {
      set(paragraph, OOXML.W14_NS, 'w14:paraId',
        pairedParagraphs.get(paragraph) ?? paraIds.get(normalizeParaId(paragraph.getAttribute('w14:paraId') ?? '')));
    }
  }
  if (!hasChanged) return false;
  revisedArchive.setFile(COMMENTS_PART, new XMLSerializer().serializeToString(revised.document));
  await rewriteCommentRowParaIds(revisedArchive, paraIds);
  revised.stories.delete(COMMENTS_PART);
  for (const story of revised.stories.values()) {
    story.applyIdMap(COMMENT_ID_TAGS, ids);
    story.flush();
  }
  return true;
}
