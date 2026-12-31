import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { readCommentParents, readCommentRows } from './auxiliaryIdCollision.js';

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
const setId = (element: Element, id: string): void => element.setAttributeNS(W, 'w:id', id);

export function closest(element: Element, namespace: string, ...localNames: string[]): Element | undefined {
  for (let parent = element.parentNode; parent; parent = parent.parentNode) {
    const { namespaceURI, localName } = parent as Element;
    if (namespaceURI === namespace && localNames.includes(localName)) return parent as Element;
  }
  return undefined;
}
const paragraphOf = (element: Element): Element | undefined => closest(element, W, 'p');
/** Whether Accept All removes the element. */
export const isDeleted = (element: Element): boolean => closest(element, W, 'del', 'moveFrom') !== undefined;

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

/** Told when a revision was split: what follows the reference has the id `restId`. */
type RevisionSplitListener = (type: 'ins' | 'del', id: string, restId: string) => void;

/** The first child element with this name. */
const childOf = (element: Element, localName: string): Element | undefined =>
  Array.from(element.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === localName);

/** Move what follows `node` in `parent` to a copy of `parent` that stands after it; undefined when nothing follows. */
function splitAfter(node: Element, parent: Element): Element | undefined {
  if (!node.nextSibling) return undefined;
  const rest = parent.cloneNode(false) as Element;
  const properties = parent.localName === 'r' ? childOf(parent, 'rPr') : undefined;
  if (properties) rest.appendChild(properties.cloneNode(true));
  while (node.nextSibling) rest.appendChild(node.nextSibling);
  parent.parentNode!.insertBefore(rest, parent.nextSibling);
  return rest;
}

/**
 * Take a reference that this comparison deleted and inserted again at one
 * place out of both revisions, so that the comment stays as it is.
 *
 * Between the two stands only text that the comparison deleted or inserted.
 * The order of deleted text against inserted text is free, so the one
 * reference can stand after what precedes it in each document and before what
 * follows it. Another format of its run becomes a tracked format change.
 *
 * @returns whether the two references became one
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/2112
 */
function joinReference(
  marks: CommentMarks,
  isOwn: (revision: Element) => boolean,
  allocateRevisionId: () => string,
  onSplit: RevisionSplitListener,
): boolean {
  if (marks.reference.length !== 2 || marks.start.length > 1 || marks.end.length > 1) return false;
  const deleted = marks.reference.find((reference) => closest(reference, W, 'del'));
  const inserted = marks.reference.find((reference) => reference !== deleted && closest(reference, W, 'ins'));
  if (!deleted || !inserted) return false;
  const [deletedRun, insertedRun] = [deleted.parentNode as Element, inserted.parentNode as Element];
  const [deletion, insertion] = [deletedRun.parentNode as Element, insertedRun.parentNode as Element];
  if (deletion.localName !== 'del' || insertion.localName !== 'ins' || deletion.parentNode !== insertion.parentNode) return false;
  const [oldFormat, newFormat] = [childOf(deletedRun, 'rPr'), childOf(insertedRun, 'rPr')];
  // An earlier format change has a meaning of its own.
  if ([oldFormat, newFormat].some((format) => format && childOf(format, 'rPrChange'))) return false;

  const siblings = Array.from(deletion.parentNode!.childNodes).filter((node): node is Element => node.nodeType === 1);
  const [first, last] = [siblings.indexOf(deletion), siblings.indexOf(insertion)].sort((a, b) => a - b) as [number, number];
  const region = siblings.slice(first, last + 1);
  if (!region.every((node) => node.namespaceURI === W && ['del', 'ins'].includes(node.localName!) && isOwn(node))) return false;
  // Halves of a deleted and an inserted field must not stand between each other.
  if (region.some((node) => wordElements(node, 'fldChar').length > 0)) return false;

  const parent = deletion.parentNode!;
  const after = new Set<Element>();
  const rests = new Map<Element, Element>();
  const sides = [[deleted, deletedRun, deletion], [inserted, insertedRun, insertion]] as const;
  for (const [reference, referenceRun, revision] of sides) {
    for (const node of region.slice(region.indexOf(revision) + 1)) if (node.localName === revision.localName) after.add(node);
    splitAfter(reference, referenceRun);
    const rest = splitAfter(referenceRun, revision);
    if (!rest) continue;
    setId(rest, allocateRevisionId());
    region.splice(region.indexOf(revision) + 1, 0, rest);
    after.add(rest);
    rests.set(revision, rest);
  }
  const place = region[region.length - 1]!.nextSibling;
  const joined = insertedRun.cloneNode(false) as Element;
  if (newFormat) joined.appendChild(newFormat.cloneNode(true));
  const serializer = new XMLSerializer();
  const content = (format: Element | undefined) => Array.from(format?.childNodes ?? []).map((node) => serializer.serializeToString(node)).join('');
  if (content(oldFormat) !== content(newFormat)) {
    const document = deleted.ownerDocument!;
    const format = childOf(joined, 'rPr') ?? joined.appendChild(document.createElementNS(W, 'w:rPr'));
    const change = format.appendChild(document.createElementNS(W, 'w:rPrChange'));
    for (const name of ['author', 'date']) {
      const value = attribute(deletion, name)?.value;
      if (value !== undefined) change.setAttributeNS(W, `w:${name}`, value);
    }
    setId(change, allocateRevisionId());
    change.appendChild(oldFormat?.cloneNode(true) ?? document.createElementNS(W, 'w:rPr'));
  }
  joined.appendChild(inserted.cloneNode(true));
  for (const node of [...region.filter((entry) => !after.has(entry)), joined, ...region.filter((entry) => after.has(entry))]) {
    parent.insertBefore(node, place);
  }
  for (const [reference, referenceRun, revision] of sides) {
    referenceRun.removeChild(reference);
    if (Array.from(referenceRun.childNodes).some((node) => node.nodeType === 1 && (node as Element).localName !== 'rPr')) continue;
    revision.removeChild(referenceRun);
    if (Array.from(revision.childNodes).some((node) => node.nodeType === 1)) continue;
    parent.removeChild(revision);
    // The result can name a revision by its id, so what is left of it keeps that.
    const rest = rests.get(revision);
    if (rest) setId(rest, idOf(revision));
    rests.delete(revision);
  }
  for (const [revision, rest] of rests) onSplit(revision.localName as 'ins' | 'del', idOf(revision), idOf(rest));
  marks.reference = [wordElements(joined, 'commentReference')[0]!];
  return true;
}

/**
 * Delete and insert the reference of a reply again, at its place, because the
 * comment it answers was deleted and inserted again. The reply can answer only
 * one copy of that comment, so each of the two needs the reply too.
 *
 * @returns the deleted and the inserted reference
 * @see https://github.com/UseJunior/safe-docx/issues/2133
 */
function repeatReference(reference: Element, revision: Element, allocateRevisionId: () => string): [Element, Element] | undefined {
  const run = reference.parentNode as Element;
  if (run.namespaceURI !== W || run.localName !== 'r') return undefined;
  const rest = splitAfter(reference, run);
  for (const change of rest ? wordElements(rest, 'rPrChange') : []) setId(change, allocateRevisionId());
  const parent = run.parentNode!;
  const place = run.nextSibling;
  const properties = childOf(run, 'rPr');
  run.removeChild(reference);
  const wrapped = (['del', 'ins'] as const).map((kind) => {
    const wrapper = reference.ownerDocument!.createElementNS(W, `w:${kind}`);
    setId(wrapper, allocateRevisionId());
    for (const name of ['author', 'date']) {
      const value = attribute(revision, name)?.value;
      if (value !== undefined) wrapper.setAttributeNS(W, `w:${name}`, value);
    }
    const own = wrapper.appendChild(run.cloneNode(false)) as Element;
    if (properties) own.appendChild(properties.cloneNode(true));
    for (const change of wordElements(own, 'rPrChange')) setId(change, allocateRevisionId());
    const mark = own.appendChild(reference.cloneNode(true)) as Element;
    parent.insertBefore(wrapper, place);
    return mark;
  });
  if (!Array.from(run.childNodes).some((node) => node.nodeType === 1 && node !== properties)) parent.removeChild(run);
  return wrapped as [Element, Element];
}

/** The same marks in the older form of the drawing that holds `reference`, which repeats its text. */
function marksInFallback(reference: Element, localName: string): Element[] {
  const alternatives = closest(reference, MC, 'AlternateContent');
  return alternatives ? wordElements(alternatives, localName).filter((mark) => idOf(mark) === idOf(reference) && closest(mark, MC, 'Fallback')) : [];
}

/**
 * Give every reference to a comment a comment of its own.
 *
 * A paragraph that is deleted in one place and inserted in another, or
 * rewritten, holds its comment in both copies. Word reports a document in
 * which two references name one comment as unreadable. The reference that
 * Accept All keeps stays as it is. Each other one gets a copy of the comment,
 * with its replies, its resolved state and new Word ids, so Accept All and
 * Reject All each leave the comment once. A comment whose reference was only
 * rewritten in place is not copied (#2112). Of a comment that is copied, a
 * reply whose reference did not change is deleted and inserted again too, so
 * that each copy has it (#2133).
 *
 * Runs on the finished document: a text box is compared as a document of its
 * own, and numbers handed out there could repeat. Checked in Word for Mac
 * (2026-12-23).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @see https://github.com/UseJunior/safe-docx/issues/2049
 */
export async function separateRepeatedComments(
  original: Buffer,
  document: Buffer,
  isOwn: (revision: Element) => boolean,
  onSplit: RevisionSplitListener = () => {},
): Promise<Buffer> {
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

  const usedRevisionIds = stories.flatMap(({ xml }) => Array.from(xml.getElementsByTagName('*')).map((element) => Number(idOf(element))));
  let lastRevisionId = usedRevisionIds.reduce((highest, id) => (id > highest ? id : highest), 0);
  for (const story of stories) {
    for (const [id, marks] of story.marks) {
      // The other reference can be in another story.
      if (references.get(id)!.length !== 2 || !joinReference(marks, isOwn, () => String(++lastRevisionId), onSplit)) continue;
      references.set(id, marks.reference);
      story.changed = true;
    }
  }

  const comments = parseXml(commentsXml);
  const definitions = new Map(wordElements(comments, 'comment').map((comment) => [idOf(comment), comment]));
  const parentOf = await readCommentParents(archive, definitions);
  // The deletion that Reject All takes back, by the comment it deletes while an insertion has the comment again.
  const deletionOfRepeated = new Map<string, Element>();
  for (const [id, elements] of references) {
    const deletion = elements.map((element) => closest(element, W, 'del', 'moveFrom')).find((revision) => revision && isOwn(revision));
    const isInserted = elements.some((element) => {
      const revision = closest(element, W, 'ins', 'moveTo');
      return !isDeleted(element) && revision && isOwn(revision);
    });
    if (deletion && isInserted) deletionOfRepeated.set(id, deletion);
  }
  /** In the older form of a drawing, the deleted reference of a reply and the marks of its range, by the deleted reference that Word reads. */
  const inFallback = new Map<Element, Element[]>();
  // A reply can answer another reply, so go on until none is left.
  for (let hasMore = deletionOfRepeated.size > 0; hasMore;) {
    hasMore = false;
    for (const [reply, parent] of parentOf) {
      const deletion = deletionOfRepeated.get(parent);
      if (!deletion || deletionOfRepeated.has(reply) || references.get(reply)?.length !== 1) continue;
      const reference = references.get(reply)![0]!;
      if (closest(reference, W, 'del', 'ins', 'moveFrom', 'moveTo')) continue;
      const older = marksInFallback(reference, 'commentReference');
      const olderRange = ['commentRangeStart', 'commentRangeEnd'].flatMap((localName) => marksInFallback(reference, localName));
      const allocateRevisionId = () => String(++lastRevisionId);
      const pair = repeatReference(reference, deletion, allocateRevisionId);
      if (!pair) continue;
      inFallback.set(pair[0], [
        ...older.flatMap((mark) => repeatReference(mark, deletion, allocateRevisionId)?.[0] ?? []),
        ...olderRange.map((mark) => mark.parentNode!.insertBefore(mark.cloneNode(true), mark.nextSibling) as Element),
      ]);
      const story = stories.find(({ marks }) => marks.get(reply)?.reference[0] === reference)!;
      story.marks.get(reply)!.reference = pair;
      story.changed = true;
      references.set(reply, pair);
      deletionOfRepeated.set(reply, deletion);
      hasMore = true;
    }
  }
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
        for (const mark of inFallback.get(reference) ?? []) setId(mark, copyId);
        story.changed = true;
      });
    }
  }

  // A reply names the comment it answers. Each reply answers the instance of
  // that comment in text that is deleted or kept as its own is, first the one
  // in its own paragraph. A reply without a place in the text goes with every instance.
  const thread = threadXml ? parseXml(threadXml) : undefined;
  const originalArchive = await DocxArchive.load(original);
  const originalComments = await originalArchive.getFile(COMMENTS_PART);
  // The redline names a comment that both documents have by its number in the original.
  const originalDefinitions = new Map(originalComments
    ? wordElements(parseXml(originalComments), 'comment').map((comment) => [idOf(comment), comment]) : []);
  const originalRows = await readCommentRows(originalArchive, originalDefinitions);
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
          // The redline has the state of the revised document, and the deleted copy is the original's comment (#2150).
          // A comment without a row is open.
          if (originalDefinitions.has(comment) && reference && isDeleted(reference)) {
            target.setAttributeNS(OOXML.W15_NS, 'w15:done', originalRows.get(comment)?.isResolved ? '1' : '0');
          }
        }
        if (!parents || !reference || !parentParagraph) return;
        const onSide = parents.filter((parent) => parent.reference && isDeleted(parent.reference) === isDeleted(reference));
        const inParagraph = (parent: CommentInstance) => parent.reference && paragraphOf(parent.reference) === paragraphOf(reference);
        const answers = parents.find((parent) => parent.reference === reference) ?? onSide.find(inParagraph) ?? onSide[0] ?? parents.find(inParagraph);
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
