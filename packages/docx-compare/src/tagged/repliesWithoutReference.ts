import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, isUnattributedXmlParseError, parseXml, XmlPartParseError } from '@usejunior/docx-core';
import { readPartRelationships, sameComment } from './auxiliaryIdCollision.js';
import {
  attribute, closest, COMMENTS_PART, idOf, setId, STORY_PARTS, THREAD_PART, W, wordElements,
} from './repeatedComments.js';

const serializer = new XMLSerializer();

/** The comments of one document and where its text refers to them. */
interface CommentedDocument {
  archive: DocxArchive;
  comments: Map<string, Element>;
  relationships: Map<string, string>;
  /** The comment that each reply answers. */
  parents: Map<string, string>;
  stories: Array<{ path: string; xml: Document; references: Element[] }>;
  referenced: Set<string>;
  /** The stories that got a new reference. */
  changed: Set<string>;
}

async function readComments(document: Buffer): Promise<CommentedDocument> {
  const archive = await DocxArchive.load(document);
  const [commentsXml, threadXml] = await Promise.all([archive.getFile(COMMENTS_PART), archive.getFile(THREAD_PART)]);
  const comments = new Map(commentsXml ? wordElements(parseXml(commentsXml), 'comment').map((comment) => [idOf(comment), comment]) : []);
  const stories: CommentedDocument['stories'] = [];
  for (const path of STORY_PARTS) {
    const source = await archive.getFile(path);
    if (!source?.includes('commentReference')) continue;
    const xml = parseXml(source);
    stories.push({ path, xml, references: wordElements(xml, 'commentReference') });
  }

  const byParagraphId = new Map<string, string>();
  for (const [id, comment] of comments) {
    for (const paragraph of wordElements(comment, 'p')) {
      const paragraphId = attribute(paragraph, 'paraId');
      if (paragraphId) byParagraphId.set(paragraphId.value.toUpperCase(), id);
    }
  }
  const parents = new Map<string, string>();
  for (const row of threadXml ? Array.from(parseXml(threadXml).getElementsByTagName('*')) : []) {
    const [reply, parent] = ['paraId', 'paraIdParent'].map((name) =>
      byParagraphId.get(attribute(row, name)?.value.toUpperCase() ?? ''));
    if (reply !== undefined && parent !== undefined && reply !== parent) parents.set(reply, parent);
  }
  return {
    archive,
    comments,
    relationships: await readPartRelationships(archive, COMMENTS_PART),
    parents,
    stories,
    referenced: new Set(stories.flatMap(({ references }) => references.map(idOf))),
    changed: new Set(),
  };
}

function rootOf(document: CommentedDocument, id: string): string {
  const seen = new Set([id]);
  for (let parent = document.parents.get(id); parent !== undefined && !seen.has(parent); parent = document.parents.get(parent)) {
    seen.add(parent);
    id = parent;
  }
  return id;
}

/** Refer to `id` after the last reference of its thread. */
function addReference(document: CommentedDocument, id: string): void {
  const root = rootOf(document, id);
  for (const story of document.stories) {
    const last = story.references.filter((reference) =>
      rootOf(document, idOf(reference)) === root && closest(reference, W, 'r') !== undefined).at(-1);
    if (!last) continue;
    // The older form of a drawing repeats the text of the newer one, and both keep the same marks.
    const copies = story.references.filter((reference) => idOf(reference) === idOf(last) && closest(reference, W, 'r') !== undefined);
    for (const reference of copies) {
      let run = closest(reference, W, 'r')!;
      const added = story.xml.createElementNS(W, 'w:r');
      const mark = story.xml.createElementNS(W, 'w:commentReference');
      setId(mark, id);
      added.appendChild(mark);
      // The reply is no part of a tracked change that the document already has around the mark.
      for (let node = run.parentNode as Element; node && !(node.namespaceURI === W && node.localName === 'p'); node = node.parentNode as Element) {
        if (node.namespaceURI === W && ['ins', 'del', 'moveFrom', 'moveTo'].includes(node.localName!)) run = node;
      }
      run.parentNode!.insertBefore(added, run.nextSibling);
      story.references.splice(story.references.indexOf(reference) + 1, 0, mark);
    }
    document.referenced.add(id);
    document.changed.add(story.path);
    return;
  }
}

async function saved(document: CommentedDocument, buffer: Buffer): Promise<Buffer> {
  if (document.changed.size === 0) return buffer;
  for (const { path, xml } of document.stories) {
    if (document.changed.has(path)) document.archive.setFile(path, serializer.serializeToString(xml));
  }
  return document.archive.save();
}

/**
 * Give a reply that differs between the documents a reference of its own.
 *
 * A comment is tracked through its reference: a deleted comment has a deleted
 * reference, an added one an inserted reference. SafeDocx wrote replies
 * without one until 0.30. Nothing then marked such a reply as deleted or
 * added, and it stayed after Accept All and after Reject All. Word does not
 * show a reply without a reference either.
 *
 * A reply that both documents have in the same form, both without a
 * reference, stays as it is. If only one refers to it, the other does too
 * afterwards, or Reject All would remove the reply with its reference. When
 * the whole thread was deleted, added or replaced, the reply goes with it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2106
 */
export async function withReferencesForChangedReplies(original: Buffer, revised: Buffer): Promise<[Buffer, Buffer]> {
  // A package names its parts in plain bytes, so most documents need no unpacking.
  if (![original, revised].some((buffer) => new TextDecoder('latin1').decode(buffer).includes(THREAD_PART))) return [original, revised];
  let documents: [CommentedDocument, CommentedDocument];
  try {
    documents = [await readComments(original), await readComments(revised)];
  } catch (error) {
    // The comparison itself reports a part that does not parse, if it needs the part.
    if (error instanceof XmlPartParseError || isUnattributedXmlParseError(error)) return [original, revised];
    throw error;
  }
  const [left, right] = documents;
  const same = (id: string): boolean => {
    const comments = [left.comments.get(id), right.comments.get(id)] as const;
    return comments[0] !== undefined && comments[1] !== undefined &&
      sameComment(comments[0], left.relationships, comments[1], right.relationships);
  };
  const missing = (document: CommentedDocument, other: CommentedDocument): string[] => [...document.parents.keys()]
    .filter((id) => {
      if (document.referenced.has(id)) return false;
      const root = rootOf(document, id);
      if (!same(root) || !document.referenced.has(root) || !other.referenced.has(root)) return false;
      return !same(id) || other.referenced.has(id);
    });
  // Both lists are made before either document changes.
  const [inOriginal, inRevised] = [missing(left, right), missing(right, left)];
  for (const id of inOriginal) addReference(left, id);
  for (const id of inRevised) addReference(right, id);
  return [await saved(left, original), await saved(right, revised)];
}
