import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, parseXml } from '@usejunior/docx-core';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const COMMENTS_PART = 'word/comments.xml';
/** The stories Word lets a comment stand in. */
export const STORY_PARTS = ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml'];
/** Rows about a comment, each naming it by the paragraph id of its last paragraph. */
export const THREAD_PART = 'word/commentsExtended.xml';
const DURABLE_ID_PART = 'word/commentsIds.xml';
/** Rows about a comment, each naming it by its durable id. */
const EXTENSIBLE_PART = 'word/commentsExtensible.xml';

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

/** The marks of one comment in one story, in document order. */
interface CommentMarks {
  start: Element[];
  end: Element[];
  reference: Element[];
}

/** A comment that stood in the finished document, or a copy of it. */
interface CommentInstance {
  /** Where the text refers to it; for a reply without a place, where its parent's reference is. */
  reference: Element | undefined;
  /** The paragraph ids of the comment, each with the one this instance has. */
  paragraphIds: Map<string, string>;
}

export const wordElements = (root: Document | Element, localName: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W, localName));
/** An attribute by its local name: these parts are written with fixed prefixes and unique local names. */
export const attribute = (element: Element, localName: string): Attr | undefined =>
  Array.from(element.attributes).find((attr) => attr.localName === localName);
export const idOf = (element: Element): string => element.getAttributeNS(W, 'id') ?? '';
export const setId = (element: Element, id: string): void => element.setAttributeNS(W, 'w:id', id);

export function closest(element: Element, namespace: string, ...localNames: string[]): Element | undefined {
  for (let parent = element.parentNode; parent; parent = parent.parentNode) {
    const { namespaceURI, localName } = parent as Element;
    if (namespaceURI === namespace && localNames.includes(localName)) return parent as Element;
  }
  return undefined;
}
const paragraphOf = (element: Element): Element | undefined => closest(element, W, 'p');
/** Whether Accept All removes the element. */
const isDeleted = (element: Element): boolean => closest(element, W, 'del', 'moveFrom') !== undefined;

function marksById(story: Document): Map<string, CommentMarks> {
  const marks = new Map<string, CommentMarks>();
  for (const [kind, localName] of [
    ['start', 'commentRangeStart'], ['end', 'commentRangeEnd'], ['reference', 'commentReference'],
  ] as const) {
    for (const element of wordElements(story, localName)) {
      // The older form of a drawing repeats the text of the newer one, and Word reads only the newer.
      if (closest(element, MC, 'Fallback')) continue;
      const id = idOf(element);
      const entry = marks.get(id) ?? { start: [], end: [], reference: [] };
      entry[kind].push(element);
      marks.set(id, entry);
    }
  }
  return marks;
}

/**
 * Give the marks of a comment's `index`th reference the number `id`. A range
 * mark that several references share, because it stands in text both documents
 * hold, is doubled instead.
 */
function renumberMarks(marks: CommentMarks, index: number, id: string, kept: Element): void {
  const paragraph = paragraphOf(marks.reference[index]!);
  const keptParagraph = paragraphOf(kept);
  for (const boundary of [marks.start, marks.end]) {
    if (boundary.length === 0) continue;
    // Only one of the documents may have a range at all.
    const own = boundary.length === marks.reference.length ? boundary[index]
      : paragraph === keptParagraph ? undefined : boundary.find((mark) => paragraphOf(mark) === paragraph);
    if (own) {
      setId(own, id);
      continue;
    }
    const shared = boundary[Math.min(index, boundary.length - 1)]!;
    if (paragraph !== keptParagraph && paragraphOf(shared) === keptParagraph && marks.start.length === marks.end.length) continue;
    const double = shared.cloneNode(true) as Element;
    setId(double, id);
    shared.parentNode!.insertBefore(double, shared.nextSibling);
  }
  setId(marks.reference[index]!, id);
}

/** Hands out eight-digit hexadecimal ids that `sources` do not hold. */
function hexIdAllocator(sources: readonly string[]): () => string {
  const used = new Set(sources.flatMap((xml) =>
    [...xml.matchAll(/="([0-9A-Fa-f]{8})"/gu)].map((match) => match[1]!.toUpperCase())));
  let next = 1;
  return () => {
    let id: string;
    do id = (next++).toString(16).toUpperCase().padStart(8, '0'); while (used.has(id));
    return id;
  };
}

/**
 * Give every reference to a comment a comment of its own.
 *
 * A paragraph that is deleted in one place and inserted in another, or
 * rewritten, holds its comment in both copies. Word reports a document in
 * which two references name one comment as unreadable. The reference that
 * Accept All keeps stays as it is. Each other one gets a copy of the comment,
 * with its replies, its resolved state and new Word ids, so Accept All and
 * Reject All each leave the comment once.
 *
 * Runs on the finished document: a text box is compared as a document of its
 * own, and numbers handed out there could repeat. Checked in Word for Mac
 * (2026-12-23).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @see https://github.com/UseJunior/safe-docx/issues/2049
 */
export async function separateRepeatedComments(document: Buffer): Promise<Buffer> {
  // A package names its parts in plain bytes, so most documents need no unpacking.
  if (!new TextDecoder('latin1').decode(document).includes(COMMENTS_PART)) return document;
  const archive = await DocxArchive.load(document);
  const commentsXml = await archive.getFile(COMMENTS_PART);
  if (commentsXml === null) return document;

  const stories: Array<{ path: string; xml: Document; marks: Map<string, CommentMarks>; changed: boolean }> = [];
  const references = new Map<string, Element[]>();
  for (const path of STORY_PARTS) {
    const source = await archive.getFile(path);
    if (source === null || !source.includes('commentReference')) continue;
    const xml = parseXml(source);
    const marks = marksById(xml);
    stories.push({ path, xml, marks, changed: false });
    for (const [id, { reference }] of marks) references.set(id, [...(references.get(id) ?? []), ...reference]);
  }
  if ([...references.values()].every((elements) => elements.length < 2)) return document;

  const comments = parseXml(commentsXml);
  const definitions = new Map(wordElements(comments, 'comment').map((comment) => [idOf(comment), comment]));
  const [threadXml, durableXml, extensibleXml] = await Promise.all(
    [THREAD_PART, DURABLE_ID_PART, EXTENSIBLE_PART].map((path) => archive.getFile(path)));
  const parts = (await Promise.all(archive.listFiles()
    .filter((path) => /^word\/[^/]+\.xml$/u.test(path)).map((path) => archive.getFile(path)))).map((xml) => xml ?? '');
  const allocateHexId = hexIdAllocator(parts);
  // The marks of every story, and what was read above however it is written.
  const usedIds = new Set([...definitions.keys(), ...references.keys(), ...parts.flatMap((xml) =>
    [...xml.matchAll(/<w:comment(?:RangeStart|RangeEnd|Reference)?\s[^>]*?w:id="(\d+)"/gu)].map((match) => match[1]!))].map(Number));
  let nextId = 0;
  const allocateId = (): string => {
    while (usedIds.has(nextId)) nextId++;
    return String(nextId++);
  };

  const instances = new Map<string, CommentInstance[]>();
  const instancesOf = (id: string): CommentInstance[] => {
    let known = instances.get(id);
    if (!known) instances.set(id, known = [{ reference: references.get(id)?.[0], paragraphIds: new Map() }]);
    return known;
  };
  const copyDefinition = (id: string, reference: Element | undefined): string | undefined => {
    const source = definitions.get(id);
    if (!source) return undefined;
    const copy = source.cloneNode(true) as Element;
    const copyId = allocateId();
    setId(copy, copyId);
    const paragraphIds = new Map<string, string>();
    for (const paragraph of wordElements(copy, 'p')) {
      const paragraphId = attribute(paragraph, 'paraId');
      if (!paragraphId) continue;
      const own = allocateHexId();
      paragraphIds.set(paragraphId.value.toUpperCase(), own);
      paragraphId.value = own;
    }
    // A bookmark name may stand in a document once.
    for (const mark of [...wordElements(copy, 'bookmarkStart'), ...wordElements(copy, 'bookmarkEnd')]) {
      mark.parentNode!.removeChild(mark);
    }
    source.parentNode!.appendChild(copy);
    instancesOf(id).push({ reference, paragraphIds });
    return copyId;
  };

  for (const [id, elements] of references) {
    if (elements.length < 2) continue;
    const kept = elements.find((element) => !isDeleted(element)) ?? elements[0]!;
    instancesOf(id)[0]!.reference = kept;
    for (const story of stories) {
      const marks = story.marks.get(id);
      marks?.reference.forEach((reference, index) => {
        if (reference === kept) return;
        const copyId = copyDefinition(id, reference);
        if (copyId === undefined) return;
        renumberMarks(marks, index, copyId, kept);
        story.changed = true;
      });
    }
  }

  // A reply names the comment it answers. Each reply answers the instance of
  // that comment in its own paragraph, or in text that is deleted or kept as
  // its own is. A reply without a place in the text goes with every instance.
  const thread = threadXml ? parseXml(threadXml) : undefined;
  if (thread) {
    const rows = Array.from(thread.documentElement.childNodes)
      .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'commentEx');
    const paragraphIdOf = (row: Element, name: 'paraId' | 'paraIdParent'): string =>
      attribute(row, name)?.value.toUpperCase() ?? '';
    const commentByParagraph = new Map<string, string>();
    for (const [id, comment] of definitions) {
      for (const paragraph of wordElements(comment, 'p')) {
        const paragraphId = attribute(paragraph, 'paraId');
        if (paragraphId) commentByParagraph.set(paragraphId.value.toUpperCase(), id);
      }
    }
    for (let answered = new Set(instances.keys()); answered.size > 0;) {
      const copied = new Set<string>();
      for (const row of rows) {
        const parent = commentByParagraph.get(paragraphIdOf(row, 'paraIdParent'));
        const reply = commentByParagraph.get(paragraphIdOf(row, 'paraId'));
        if (parent === undefined || reply === undefined || !answered.has(parent) || references.has(reply) || instances.has(reply)) continue;
        const [first, ...others] = instancesOf(parent);
        instancesOf(reply)[0]!.reference = first!.reference;
        for (const { reference } of others) copyDefinition(reply, reference);
        copied.add(reply);
      }
      answered = copied;
    }
    for (const row of rows) {
      const comment = commentByParagraph.get(paragraphIdOf(row, 'paraId'));
      // A row may be left over from a comment that is gone.
      if (comment === undefined) continue;
      const parentParagraph = paragraphIdOf(row, 'paraIdParent');
      const writtenParent = attribute(row, 'paraIdParent')?.value ?? '';
      const parents = instances.get(commentByParagraph.get(parentParagraph) ?? '');
      const own = instancesOf(comment);
      own.forEach(({ reference, paragraphIds }, index) => {
        const target = index === 0 ? row : row.cloneNode(true) as Element;
        if (index > 0) {
          attribute(target, 'paraId')!.value = paragraphIds.get(paragraphIdOf(row, 'paraId'))!;
          thread.documentElement.appendChild(target);
        }
        if (!parents || !reference || !parentParagraph) return;
        const answers = parents.find((parent) => parent.reference === reference) ??
          parents.find((parent) => parent.reference && paragraphOf(parent.reference) === paragraphOf(reference)) ??
          parents.find((parent) => parent.reference && isDeleted(parent.reference) === isDeleted(reference));
        const answered = answers?.paragraphIds.get(parentParagraph);
        attribute(target, 'paraIdParent')!.value = answered ?? writtenParent;
      });
    }
  }

  /** Copy each row whose `key` attribute is a key of `ids`, once for each of its values. */
  const copyRows = (part: Document, key: string, ids: ReadonlyMap<string, readonly string[]>, visit: (copy: Element) => void): void => {
    for (const row of Array.from(part.documentElement.childNodes)) {
      if (row.nodeType !== 1) continue;
      for (const id of ids.get(attribute(row as Element, key)?.value.toUpperCase() ?? '') ?? []) {
        const copy = row.cloneNode(true) as Element;
        attribute(copy, key)!.value = id;
        visit(copy);
        part.documentElement.appendChild(copy);
      }
    }
  };
  const copiedParagraphIds = new Map<string, string[]>();
  for (const { paragraphIds } of [...instances.values()].flat()) {
    for (const [from, to] of paragraphIds) copiedParagraphIds.set(from, [...(copiedParagraphIds.get(from) ?? []), to]);
  }
  const copiedDurableIds = new Map<string, string[]>();
  const durable = durableXml ? parseXml(durableXml) : undefined;
  if (durable) {
    copyRows(durable, 'paraId', copiedParagraphIds, (copy) => {
      const durableId = attribute(copy, 'durableId');
      if (!durableId) return;
      const source = durableId.value.toUpperCase();
      durableId.value = allocateHexId();
      copiedDurableIds.set(source, [...(copiedDurableIds.get(source) ?? []), durableId.value]);
    });
  }
  const extensible = extensibleXml ? parseXml(extensibleXml) : undefined;
  if (extensible) copyRows(extensible, 'durableId', copiedDurableIds, () => {});

  const serializer = new XMLSerializer();
  for (const [path, part] of [
    ...stories.filter(({ changed }) => changed).map(({ path, xml }) => [path, xml] as const),
    [COMMENTS_PART, comments] as const, [THREAD_PART, thread] as const,
    [DURABLE_ID_PART, durable] as const, [EXTENSIBLE_PART, extensible] as const,
  ]) {
    if (part) archive.setFile(path, serializer.serializeToString(part));
  }
  return archive.save();
}
