import { XMLSerializer } from '@xmldom/xmldom';
import { type DocxArchive, OOXML } from '@usejunior/docx-core';
import {
  collectUsedParaIds, COMMENT_ID_TAGS, commentContentReaders, type CommentRow, commentRowParagraph, createParaIdAllocator,
  type LazyArchiveXml, normalizeParaId, openAuxiliaryStories, parseEntries, readCommentRows, rewriteCommentRowParaIds, trackMaxNumericId,
} from './auxiliaryIdCollision.js';
import { COMMENTS_PART } from './repeatedComments.js';

interface CommentSide {
  document: Document;
  comments: Map<string, Element>;
  /** The content of each comment, without its ids. */
  contents: Map<string, string>;
  /** What commentsExtended.xml says of each comment. */
  rows: Map<string, CommentRow>;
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
    rows: await readCommentRows(archive, comments),
    order: [...new Set([...references.filter((id) => comments.has(id)), ...comments.keys()])],
    stories,
  };
}

/** `ids` in lists by what `keyOf` gives for each. */
function groupBy<Key>(ids: readonly string[], keyOf: (id: string) => Key): Map<Key, string[]> {
  const groups = new Map<Key, string[]>();
  for (const id of ids) {
    const key = keyOf(id);
    const group = groups.get(key);
    if (group) group.push(id);
    else groups.set(key, [id]);
  }
  return groups;
}

export interface CommentPairs {
  original: CommentSide;
  revised: CommentSide;
  /** The original comment that each revised comment is, by `w:id`. */
  partners: Map<string, string>;
}

/**
 * Pair the comments that both documents have. Two comments are the same when
 * their content is (`commentContentReaders`) and they answer the same comment.
 * Of several with one content, those that kept their number are paired first
 * and the others in the order of the text.
 */
export async function pairComments(originalArchive: DocxArchive, revisedArchive: DocxArchive): Promise<CommentPairs | undefined> {
  const [originalXml, revisedXml] = await Promise.all([originalArchive.getFile(COMMENTS_PART), revisedArchive.getFile(COMMENTS_PART)]);
  if (!originalXml || !revisedXml) return undefined;
  const [originalContent, revisedContent] = await commentContentReaders(originalArchive, revisedArchive);
  const original = await readSide(originalArchive, originalXml, originalContent);
  const revised = await readSide(revisedArchive, revisedXml, revisedContent);

  const keptNumber = (id: string) => original.contents.get(id) === revised.contents.get(id);
  // One document may have lost the row of a comment. The number then tells enough.
  const parentIn = ({ rows }: CommentSide) => (id: string) =>
    (keptNumber(id) && original.rows.has(id) !== revised.rows.has(id) ? undefined : rows.get(id)?.answers);
  const originalReplies = groupBy(original.order, parentIn(original));
  const revisedReplies = groupBy(revised.order, parentIn(revised));
  const partners = new Map<string, string>();
  // First the comments that answer none, then the replies to each pair.
  const threads: Array<[string | undefined, string | undefined]> = [[undefined, undefined]];
  for (const [originalParent, revisedParent] of threads) {
    const candidates = revisedReplies.get(revisedParent) ?? [];
    const waiting = new Set(originalReplies.get(originalParent));
    const pair = (originalId: string, revisedId: string) => {
      waiting.delete(originalId);
      partners.set(revisedId, originalId);
      threads.push([originalId, revisedId]);
    };
    for (const id of candidates) if (waiting.has(id) && keptNumber(id)) pair(id, id);
    // Reversed, so that the first in the text is the last of its list.
    const others = groupBy([...waiting].reverse(), (id) => original.contents.get(id));
    for (const id of candidates) {
      const originalId = partners.has(id) ? undefined : others.get(revised.contents.get(id))?.pop();
      if (originalId !== undefined) pair(originalId, id);
    }
  }
  return { original, revised, partners };
}

/**
 * Give each unchanged comment of the revised document the `w:id` that it has
 * in the original, and the paragraph id that its rows name it by, so that it
 * compares as the same comment. Word gives comments other numbers when one is
 * added or removed before them.
 *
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
  const pairs = await pairComments(originalArchive, revisedArchive);
  if (!pairs) return false;
  const { original, revised, partners } = pairs;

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
  /** Last paragraphs of comments without any paragraph id, each with the one it gets. */
  const unnamed: Array<[Element, string]> = [];
  for (const [revisedId, originalId] of partners) {
    const paraId = commentRowParagraph(original.comments.get(originalId)!)?.getAttribute('w14:paraId');
    if (!paraId) continue;
    takenParaIds.add(normalizeParaId(paraId));
    const comment = revised.comments.get(revisedId)!;
    const own = commentRowParagraph(comment)?.getAttribute('w14:paraId');
    if (own) paraIds.set(normalizeParaId(own), paraId);
    else unnamed.push([Array.from(comment.getElementsByTagName('w:p')).at(-1)!, paraId]);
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
    for (const paragraph of Array.from(comment.getElementsByTagName('w:p'))) {
      set(paragraph, OOXML.W14_NS, 'w14:paraId', paraIds.get(normalizeParaId(paragraph.getAttribute('w14:paraId') ?? '')));
    }
  }
  for (const [paragraph, paraId] of unnamed) set(paragraph, OOXML.W14_NS, 'w14:paraId', paraId);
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
