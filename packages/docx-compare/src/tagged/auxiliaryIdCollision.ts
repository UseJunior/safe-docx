/**
 * Auxiliary Part ID Collision Resolution
 *
 * Auxiliary part IDs (`w:id` on comments, footnotes, endnotes — OOXML
 * ST_DecimalNumber) are document-local: independently authored documents
 * routinely both start at `w:id="1"`. When the original and revised inputs
 * define *different* content under the same ID, the post-reconstruction
 * definition merge used to silently skip the source-side definition ("ID
 * already present"), leaving anchors from one side bound to the other side's
 * content.
 *
 * Strategy decision (issue #107 offered renumber vs. detect-and-flag): we
 * renumber, because detect-and-flag would fail comparisons between any two
 * independently authored commented documents — a core use case — and there is
 * no collision-free fallback mode to flag into. Renumbering happens *before*
 * comparison, on the revised archive, rather than inside the merge step:
 * after reconstruction the merged document.xml no longer records which anchor
 * came from which side, but at load time the revised archive can be rewritten
 * consistently (part definition + every ID-bearing anchor in document.xml,
 * header/footer parts, and the note stories — comments may be anchored on
 * footnote/endnote text). Downstream, colliding anchors then differ by ID, so
 * the LCS emits them as delete/insert pairs and the existing definition merge
 * imports the renumbered definition — each anchor resolves to the content it
 * was authored against, in both reconstruction modes.
 *
 * IDs whose definitions are the same on both sides (`sameNoteReading`,
 * `commentComparer`) are left alone so their anchors still match as unchanged
 * content (no duplicate definitions), which keeps the common derived-document
 * case stable.
 *
 * Comment ancillary parts have a second collision axis: commentsExtended.xml
 * and commentsIds.xml are keyed by the w14:paraId on comment-content
 * paragraphs, not by w:id. We restamp colliding revised-side comment paraIds
 * before comparison for the same reason: merged ancillary rows must never bind
 * to the other document's comment paragraph.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/107
 * @see https://github.com/UseJunior/safe-docx/issues/448
 */

import { XMLSerializer } from '@xmldom/xmldom';
import { OOXML, parseXml } from '@usejunior/docx-core';
import type { DocxArchive, WmlElement } from '@usejunior/docx-core';
import { rethrowIfAborting } from '../errors.js';
import { isRelationshipReference, PayloadFingerprints } from './picturePayload.js';
import { isReservedNoteEntry } from './reservedNoteEntry.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
import { readingSignature } from './runContent.js';
import { scopeIndependentNoteCopy } from './compatibilityAttributes.js';
import { removeWordSaveIds, serializeWithoutWordSaveMarkers } from './wordSaveMarkers.js';

const serializer = new XMLSerializer();

export interface AuxiliaryPartDescriptor {
  label: string;
  partPath: string;
  referenceTag: string;
  entryTag: string;
  rootTag: string;
  contentType: string;
  relationshipType: string;
  /**
   * Every document.xml / header / footer tag that carries this part's `w:id`.
   * Superset of `referenceTag`: comments also anchor via range markers.
   */
  idBearingTags: string[];
}

export const AUXILIARY_PARTS: AuxiliaryPartDescriptor[] = [
  {
    label: 'footnote',
    partPath: 'word/footnotes.xml',
    referenceTag: 'w:footnoteReference',
    entryTag: 'w:footnote',
    rootTag: 'w:footnotes',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
    relationshipType: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes',
    idBearingTags: ['w:footnoteReference'],
  },
  {
    label: 'endnote',
    partPath: 'word/endnotes.xml',
    referenceTag: 'w:endnoteReference',
    entryTag: 'w:endnote',
    rootTag: 'w:endnotes',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml',
    relationshipType: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes',
    idBearingTags: ['w:endnoteReference'],
  },
  {
    label: 'comment',
    partPath: 'word/comments.xml',
    referenceTag: 'w:commentReference',
    entryTag: 'w:comment',
    rootTag: 'w:comments',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
    relationshipType: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments',
    idBearingTags: ['w:commentReference', 'w:commentRangeStart', 'w:commentRangeEnd'],
  },
];

/**
 * Parse an auxiliary part and extract entry elements by ID.
 */
export function parseEntries(
  xml: string,
  entryTag: string
): { doc: Document; entries: Map<string, Element> } {
  const doc = parseXml(xml);
  const entries = new Map<string, Element>();
  const elements = doc.getElementsByTagName(entryTag);
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as Element;
    const id = el.getAttribute('w:id');
    if (id) entries.set(id, el);
  }
  return { doc, entries };
}

export interface RenumberedAuxiliaryId {
  label: string;
  fromId: string;
  toId: string;
}


export function trackMaxNumericId(value: string | null, current: number): number {
  if (!value) return current;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) return current;
  return Math.max(current, parsed);
}

const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W16DU_NS = 'http://schemas.microsoft.com/office/word/2023/wordml/word16du';
const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const COMMENT_ID_TAGS = ['w:commentReference', 'w:commentRangeStart', 'w:commentRangeEnd'];

/**
 * Each relationship of a part, keyed by `Id`, as its type, target and target
 * mode. An unreadable or missing `.rels` part resolves nothing.
 */
export async function readPartRelationships(archive: DocxArchive, partPath: string): Promise<Map<string, string>> {
  const slash = partPath.lastIndexOf('/');
  const relsPath = `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
  const relationships = new Map<string, string>();
  const xml = await archive.getFile(relsPath);
  if (!xml) return relationships;
  let doc: Document;
  try {
    doc = parseXml(xml);
  } catch {
    return relationships;
  }
  const elements = doc.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship');
  for (let i = 0; i < elements.length; i++) {
    const rel = elements[i] as Element;
    const id = rel.getAttribute('Id');
    if (id) {
      relationships.set(id, JSON.stringify([
        rel.getAttribute('Type'), rel.getAttribute('Target'), rel.getAttribute('TargetMode') ?? 'Internal',
      ]));
    }
  }
  return relationships;
}

/**
 * What every relationship-id attribute inside a note resolves to, in document
 * order. A note's XML holds only the `r:id`; the target (for example a
 * hyperlink's URL) lives in the note part's relationships, so two
 * byte-identical notes can still point at different targets (#1452).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
export function resolvedRelationshipTargets(entry: Element, relationships: Map<string, string>): string {
  const resolved: string[] = [];
  const elements = entry.getElementsByTagName('*');
  for (let i = 0; i < elements.length; i++) {
    const attributes = (elements[i] as Element).attributes;
    for (let j = 0; j < attributes.length; j++) {
      const attribute = attributes[j]!;
      if (attribute.namespaceURI !== RELATIONSHIPS_NS) continue;
      resolved.push(relationships.get(attribute.value) ?? `<unresolved ${attribute.value}>`);
    }
  }
  return JSON.stringify(resolved);
}

/**
 * Whether two notes under one id are the same definition, so their anchors
 * can match as unchanged content.
 *
 * Two notes are the same when they read the same (`readingSignature`): the
 * same text, formatting, structure and attributes, whatever Word rewrote on
 * save (the `w:rsid*` and `w14:paraId`/`textId` ids, `w:proofErr`,
 * `w:lastRenderedPageBreak`) and wherever runs of one formatting are divided.
 * Anything else that differs, even only as written, makes them different: a
 * note bound to the wrong reference is worse than a needless renumber, which
 * only ships both definitions as a deleted and an inserted reference. What
 * their scope decides is read too (`scopeIndependentNoteCopy`): their
 * markup-compatibility lists by the namespaces they name, as an `mc:Choice`
 * whose prefix is bound elsewhere shows other content. When that copy cannot
 * be read, because a list names a prefix bound to nothing or white space is
 * preserved above a text element, the notes are compared as written, less
 * Word's save markers, as comments are: identical notes stay the same note.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function sameNoteReading(original: Element, revised: Element): boolean {
  const originalCopy = scopeIndependentNoteCopy(original);
  const revisedCopy = scopeIndependentNoteCopy(revised);
  if (originalCopy === null || revisedCopy === null) {
    return serializeWithoutWordSaveMarkers(original) === serializeWithoutWordSaveMarkers(revised);
  }
  return readingSignature(originalCopy as WmlElement) === readingSignature(revisedCopy as WmlElement);
}

/** What each relationship of the comments part leads to, by id. */
async function readCommentPayloads(archive: DocxArchive): Promise<Map<string, string>> {
  const fingerprints = new PayloadFingerprints(archive);
  const payloads = new Map<string, string>();
  try {
    for (const id of (await fingerprints.relationshipsOf('word/comments.xml')).keys()) {
      payloads.set(id, await fingerprints.payloadOf('word/comments.xml', id));
    }
  } catch (error) {
    rethrowIfAborting(error); // Unreadable relationships are compared by id.
  }
  return payloads;
}

/** The style id with which the original names each style that the revised document names with another id. */
async function readRenamedStyles(originalArchive: DocxArchive, revisedArchive: DocxArchive): Promise<Map<string, string>> {
  const [original, revised] = await Promise.all([originalArchive, revisedArchive].map(async (archive) => {
    const names = new Map<string, string>();
    const xml = await archive.getStylesXml();
    let styles: Element[] = [];
    try {
      if (xml) styles = Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'style'));
    } catch (error) {
      rethrowIfAborting(error); // The style comparison reports a malformed part.
    }
    for (const style of styles) {
      const name = style.getElementsByTagNameNS(OOXML.W_NS, 'name')[0]?.getAttributeNS(OOXML.W_NS, 'val');
      if (name) names.set(style.getAttributeNS(OOXML.W_NS, 'styleId') ?? '', name);
    }
    return names;
  }));
  const originalIds = new Map([...original!].map(([id, name]) => [name, id]));
  const renamed = new Map<string, string>();
  for (const [id, name] of revised!) {
    const originalId = originalIds.get(name);
    if (originalId !== undefined && original!.get(id) !== name) renamed.set(id, originalId);
  }
  return renamed;
}

/**
 * Two functions that give the content of a comment of the original and of the
 * revised document: its author, date and initials and what it reads, as for a
 * note (`sameNoteReading`), without its `w:id`. Word can divide the text into
 * other runs on save. The `w14:paraId` of a paragraph is left out too: it keys
 * the rows of the comment ancillary parts, and says nothing about the comment.
 *
 * A link is compared by where it leads and a picture by its file's content.
 * The `r:id` alone says nothing: Word can give an unchanged link or picture
 * another id on save, and the same id can lead to something else in the other
 * document.
 *
 * A style is compared by its name: the ids of the built-in styles depend on
 * the language of the Word that wrote the document.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.11
 * @see https://github.com/UseJunior/safe-docx/issues/2088
 * @see https://github.com/UseJunior/safe-docx/issues/2150
 */
export async function commentContentReaders(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
): Promise<[original: (comment: Element) => string, revised: (comment: Element) => string]> {
  const [originalPayloads, revisedPayloads, renamedStyles] = await Promise.all([
    readCommentPayloads(originalArchive),
    readCommentPayloads(revisedArchive),
    readRenamedStyles(originalArchive, revisedArchive),
  ]);
  const reader = (payloads: ReadonlyMap<string, string>, styles: ReadonlyMap<string, string>) => (comment: Element): string => {
    const readable = scopeIndependentNoteCopy(comment);
    const copy = readable ?? comment.cloneNode(true) as Element;
    copy.removeAttributeNS(OOXML.W_NS, 'id');
    // A newer Word adds it on save, beside `w:date`, for the same moment.
    if (copy.hasAttributeNS(OOXML.W_NS, 'date')) copy.removeAttributeNS(W16DU_NS, 'dateUtc');
    removeWordSaveIds(copy);
    for (const element of Array.from(copy.getElementsByTagName('*'))) {
      for (const attribute of Array.from(element.attributes)) {
        if (isRelationshipReference(attribute)) attribute.value = payloads.get(attribute.value) ?? attribute.value;
      }
      if (element.namespaceURI !== OOXML.W_NS || !['pStyle', 'rStyle', 'tblStyle'].includes(element.localName)) continue;
      const style = styles.get(element.getAttributeNS(OOXML.W_NS, 'val') ?? '');
      if (style !== undefined) element.setAttributeNS(OOXML.W_NS, 'w:val', style);
    }
    return readable ? `reads ${readingSignature(copy as WmlElement)}` : `is written ${serializeWithoutWordSaveMarkers(copy)}`;
  };
  return [reader(originalPayloads, new Map()), reader(revisedPayloads, renamedStyles)];
}

/**
 * Whether two comments are one comment for the redline: the same id and the
 * same content. An unchanged comment with another id was given the original's
 * by `alignRenumberedComments`.
 */
async function commentComparer(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
): Promise<(original: Element, revised: Element) => boolean> {
  const [originalContent, revisedContent] = await commentContentReaders(originalArchive, revisedArchive);
  return (original, revised) => original.getAttribute('w:id') === revised.getAttribute('w:id') &&
    originalContent(original) === revisedContent(revised);
}

/**
 * The paragraph whose `w14:paraId` names a comment in the rows of
 * commentsExtended.xml and commentsIds.xml: its last one, or the last that has
 * an id. It is a convention of Word ([MS-DOCX]), outside the base schema (#470).
 */
export const commentRowParagraph = (comment: Element): Element | undefined =>
  Array.from(comment.getElementsByTagName('w:p')).filter((paragraph) => paragraph.getAttribute('w14:paraId')).at(-1);

/** What a row of commentsExtended.xml says of its comment. */
export interface CommentRow {
  /** The comment that this one answers, by `w:id`. */
  answers: string | undefined;
  isResolved: boolean;
}

/** The row of each comment that has one, by the comment's `w:id`. */
export async function readCommentRows(archive: DocxArchive, comments: ReadonlyMap<string, Element>): Promise<Map<string, CommentRow>> {
  const idByParaId = new Map<string, string>();
  for (const [id, comment] of comments) {
    for (const paragraph of Array.from(comment.getElementsByTagName('w:p'))) {
      const paraId = paragraph.getAttribute('w14:paraId');
      if (paraId) idByParaId.set(normalizeParaId(paraId), id);
    }
  }
  const rows = new Map<string, CommentRow>();
  const xml = await archive.getFile('word/commentsExtended.xml');
  for (const row of xml ? Array.from(parseXml(xml).getElementsByTagName('w15:commentEx')) : []) {
    const [id, answers] = ['w15:paraId', 'w15:paraIdParent'].map((name) =>
      idByParaId.get(normalizeParaId(row.getAttribute(name) ?? '')));
    if (id !== undefined) rows.set(id, { answers, isResolved: ['1', 'true', 'on'].includes(row.getAttribute('w15:done') ?? '') });
  }
  return rows;
}

/** The comment that each reply answers, by `w:id`. */
export async function readCommentParents(archive: DocxArchive, comments: ReadonlyMap<string, Element>): Promise<Map<string, string>> {
  const rows = await readCommentRows(archive, comments);
  return new Map([...rows].flatMap(([id, { answers }]) => (answers === undefined ? [] : [[id, answers] as const])));
}

/** Whether `id` is a reply to one of `comments`, directly or through other replies. */
function answersOneOf(comments: ReadonlySet<string>, id: string, parents: ReadonlyMap<string, string>): boolean {
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    if (comments.has(parent)) return true;
    seen.add(parent);
  }
  return false;
}

/** Whether a note anchors any comment whose definition differs between the sides. */
function bindsAnyComment(entry: Element, commentIds: Set<string>): boolean {
  if (commentIds.size === 0) return false;
  for (const tag of COMMENT_ID_TAGS) {
    const elements = entry.getElementsByTagName(tag);
    for (let i = 0; i < elements.length; i++) {
      const id = (elements[i] as Element).getAttribute('w:id');
      if (id !== null && commentIds.has(id)) return true;
    }
  }
  return false;
}

/**
 * Lazily parsed archive part. Only attribute rewrites can dirty the private DOM;
 * reads return detached values. A successful flush marks it clean, while a
 * serialization or archive-write failure leaves the pending changes retryable.
 *
 * @internal
 * @see https://github.com/UseJunior/safe-docx/issues/1314
 */
export class LazyArchiveXml {
  private parsed: Document | null = null;
  private dirty = false;

  constructor(
    private readonly archive: DocxArchive,
    private readonly path: string,
    private readonly xml: string,
  ) {}

  /** The elements of a name. A part that does not hold the name is not parsed: it can be broken and unused. */
  private elements(tag: string): Element[] {
    if (!this.parsed && !this.xml.includes(tag)) return [];
    this.parsed ??= parseXml(this.xml);
    return Array.from(this.parsed.getElementsByTagName(tag));
  }

  /** Return attribute values without exposing mutable DOM nodes. */
  attributeValues(tags: string[], attrName: string): string[] {
    const values: string[] = [];
    for (const tag of tags) {
      for (const element of this.elements(tag)) {
        const value = element.getAttribute(attrName);
        if (value !== null) values.push(value);
      }
    }
    return values;
  }

  /** Rewrite matching attributes on every `tag` element per `valueMap`. */
  applyAttributeMap(
    tags: string[],
    attrName: string,
    valueMap: Map<string, string>,
    normalizeKey: (value: string) => string = (value) => value,
  ): void {
    if (valueMap.size === 0) return;
    for (const tag of tags) {
      for (const el of this.elements(tag)) {
        const value = el.getAttribute(attrName);
        if (value === null) continue;
        const replacement = valueMap.get(normalizeKey(value));
        if (replacement && replacement !== value) {
          el.setAttribute(attrName, replacement);
          this.dirty = true;
        }
      }
    }
  }

  /** Rewrite `w:id` on every `tag` element per `idMap`. */
  applyIdMap(tags: string[], idMap: Map<string, string>): void {
    this.applyAttributeMap(tags, 'w:id', idMap);
  }

  flush(): void {
    if (!this.dirty || !this.parsed) return;
    // xmldom 0.9 keeps the source's XML declaration as a document child, so
    // plain serialization round-trips it.
    this.archive.setFile(this.path, serializer.serializeToString(this.parsed));
    this.dirty = false;
  }
}

/** Every part that can define or anchor a comment or a note, by path. */
export async function openAuxiliaryStories(archive: DocxArchive): Promise<Map<string, LazyArchiveXml>> {
  const stories = new Map<string, LazyArchiveXml>();
  for (const path of await revisionStoryPartPaths(archive)) {
    const xml = await archive.getFile(path);
    if (xml) stories.set(path, new LazyArchiveXml(archive, path, xml));
  }
  return stories;
}

/**
 * Detect auxiliary `w:id` values defined with different content on both
 * sides and renumber the revised side's definitions and anchors into a fresh
 * ID space, so the comparison never binds an anchor to the other document's
 * content. Mutates `revisedArchive` in place; the originals' IDs are kept so
 * the comparison base (rebuild mode clones the original archive) stays
 * untouched.
 *
 * Anchors are rewritten in every revised-side story that can carry them:
 * document.xml, header/footer parts, and the auxiliary parts themselves —
 * Word allows comments anchored on footnote/endnote text, so a renumbered
 * comment's anchor may live inside footnotes.xml/endnotes.xml.
 *
 * With `notesOnly`, comments keep their ids.
 *
 * Returns the applied renumberings (empty on the no-collision fast path).
 */
export async function renumberCollidingAuxiliaryIds(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
  { notesOnly = false }: { readonly notesOnly?: boolean } = {},
): Promise<RenumberedAuxiliaryId[]> {
  // Phase 1: detect collisions per descriptor (read-only).
  const plans: Array<{ descriptor: AuxiliaryPartDescriptor; collidingIds: string[] }> = [];
  const originalEntryIds = new Map<string, Set<string>>();
  // Comments are detected first: a note whose own XML is byte-identical can
  // still bind a comment whose text changed, and that note must then count as
  // changed too (#1452).
  const collidingCommentIds = new Set<string>();
  const detectionOrder = AUXILIARY_PARTS.filter(({ label }) => !notesOnly || label !== 'comment').sort(
    (a, b) => Number(b.label === 'comment') - Number(a.label === 'comment'),
  );
  for (const descriptor of detectionOrder) {
    const [originalPartXml, revisedPartXml] = await Promise.all([
      originalArchive.getFile(descriptor.partPath),
      revisedArchive.getFile(descriptor.partPath),
    ]);
    // A collision needs a definition on both sides.
    if (!originalPartXml || !revisedPartXml) continue;

    let originalParsed: ReturnType<typeof parseEntries>;
    let revisedParsed: ReturnType<typeof parseEntries>;
    try {
      originalParsed = parseEntries(originalPartXml, descriptor.entryTag);
      revisedParsed = parseEntries(revisedPartXml, descriptor.entryTag);
    } catch (error) {
      // Note XML is validated at the publication boundary after the selected
      // assembly mode is known. Deferring malformed note parts here lets an
      // unused opposite-side part remain irrelevant while a contributing or
      // final malformed part still fails with typed ancillary diagnostics.
      if (descriptor.label === 'footnote' || descriptor.label === 'endnote') continue;
      throw error;
    }
    originalEntryIds.set(descriptor.label, new Set(originalParsed.entries.keys()));
    const isNote = descriptor.label === 'footnote' || descriptor.label === 'endnote';
    const [originalRels, revisedRels] = await Promise.all([
      readPartRelationships(originalArchive, descriptor.partPath),
      readPartRelationships(revisedArchive, descriptor.partPath),
    ]);

    const isSameComment = isNote ? undefined : await commentComparer(originalArchive, revisedArchive);

    const collidingIds: string[] = [];
    for (const [id, revisedEntry] of revisedParsed.entries) {
      const originalEntry = originalParsed.entries.get(id);
      if (!originalEntry) continue;
      // Reserved entries are never cited and settings.xml names them by id;
      // renumbering one leaves that id dangling.
      if (isReservedNoteEntry(originalEntry) || isReservedNoteEntry(revisedEntry)) continue;
      if (
        !isSameComment
          ? sameNoteReading(originalEntry, revisedEntry) &&
            !bindsAnyComment(originalEntry, collidingCommentIds) &&
            resolvedRelationshipTargets(originalEntry, originalRels) ===
              resolvedRelationshipTargets(revisedEntry, revisedRels)
          : isSameComment(originalEntry, revisedEntry)
      ) {
        continue;
      }
      collidingIds.push(id);
    }
    if (descriptor.label === 'comment' && collidingIds.length > 0) {
      // A comment that changed is in the redline twice. So are its replies, as
      // one reply cannot belong to both: Reject All would remove it.
      const changed = new Set(collidingIds);
      const parents = await Promise.all([
        readCommentParents(originalArchive, originalParsed.entries),
        readCommentParents(revisedArchive, revisedParsed.entries),
      ]);
      for (const id of revisedParsed.entries.keys()) {
        if (changed.has(id) || !originalParsed.entries.has(id)) continue;
        if (parents.some((parentOf) => answersOneOf(changed, id, parentOf))) collidingIds.push(id);
      }
      for (const id of collidingIds) collidingCommentIds.add(id);
    }
    if (collidingIds.length > 0) plans.push({ descriptor, collidingIds });
  }
  if (plans.length === 0) return [];

  // Phase 2: rewrite. Load every revised-side story file that can define or
  // anchor auxiliary content; each descriptor's definitions AND anchors are
  // rewritten through this one set of parsed docs so later descriptors can't
  // clobber earlier rewrites of the same file.
  const rewriteFiles = await openAuxiliaryStories(revisedArchive);
  const originalDocumentDoc = parseXml(await originalArchive.getDocumentXml());

  const renumbered: RenumberedAuxiliaryId[] = [];
  for (const { descriptor, collidingIds } of plans) {
    // Fresh IDs must clear every ID either side defines or references —
    // the merged output part will contain the union of both sides.
    let maxUsedId = 0;
    const revisedPart = rewriteFiles.get(descriptor.partPath)!;
    for (const id of revisedPart.attributeValues([descriptor.entryTag], 'w:id')) {
      maxUsedId = trackMaxNumericId(id, maxUsedId);
    }
    for (const id of originalEntryIds.get(descriptor.label) ?? []) {
      maxUsedId = trackMaxNumericId(id, maxUsedId);
    }
    for (const tag of descriptor.idBearingTags) {
      const refs = originalDocumentDoc.getElementsByTagName(tag);
      for (let i = 0; i < refs.length; i++) {
        maxUsedId = trackMaxNumericId((refs[i] as Element).getAttribute('w:id'), maxUsedId);
      }
    }
    for (const file of rewriteFiles.values()) {
      for (const id of file.attributeValues(descriptor.idBearingTags, 'w:id')) {
        maxUsedId = trackMaxNumericId(id, maxUsedId);
      }
    }

    let nextId = maxUsedId + 1;
    const idMap = new Map<string, string>();
    for (const fromId of collidingIds) {
      const toId = String(nextId++);
      idMap.set(fromId, toId);
      renumbered.push({ label: descriptor.label, fromId, toId });
    }

    // Rewrite the revised part's definitions and every revised-side anchor
    // that carries the part's IDs (the definition rewrite is safe as an
    // id-map application: separator entries never enter the map).
    revisedPart.applyIdMap([descriptor.entryTag], idMap);
    for (const file of rewriteFiles.values()) {
      file.applyIdMap(descriptor.idBearingTags, idMap);
    }
  }

  for (const file of rewriteFiles.values()) file.flush();

  return renumbered;
}

export interface RestampedCommentParaId {
  fromParaId: string;
  toParaId: string;
}

export function normalizeParaId(value: string): string {
  return value.toUpperCase();
}

function collectCommentParaIdOwners(xml: string | null): Map<string, Element[]> {
  const owners = new Map<string, Element[]>();
  if (!xml) return owners;

  const doc = parseXml(xml);
  const comments = doc.getElementsByTagName('w:comment');
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i] as Element;
    const seenInComment = new Set<string>();
    const paragraphs = comment.getElementsByTagName('w:p');
    for (let j = 0; j < paragraphs.length; j++) {
      const paraId = (paragraphs[j] as Element).getAttribute('w14:paraId');
      if (!paraId) continue;
      const normalized = normalizeParaId(paraId);
      if (seenInComment.has(normalized)) continue;
      seenInComment.add(normalized);
      const entries = owners.get(normalized);
      if (entries) entries.push(comment);
      else owners.set(normalized, [comment]);
    }
  }
  return owners;
}

function collectAttributeValues(xml: string | null, tag: string, attrNames: string[]): Set<string> {
  const values = new Set<string>();
  if (!xml) return values;

  const doc = parseXml(xml);
  const elements = doc.getElementsByTagName(tag);
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as Element;
    for (const attrName of attrNames) {
      const value = el.getAttribute(attrName);
      if (value) values.add(normalizeParaId(value));
    }
  }
  return values;
}

export function collectUsedParaIds(xml: string | null, used: Set<string>): void {
  if (!xml) return;
  const paraIdAttrPattern =
    /(?:w14:paraId|w15:paraId|w15:paraIdParent|w16cid:paraId)\s*=\s*["']([0-9A-Fa-f]{1,8})["']/g;
  for (const match of xml.matchAll(paraIdAttrPattern)) {
    used.add(normalizeParaId(match[1]!));
  }
}

/** Hands out paragraph ids that no comment part and neither body uses. */
export async function createParaIdAllocator(...archives: DocxArchive[]): Promise<() => string> {
  const usedParaIds = new Set<string>();
  for (const archive of archives) {
    for (const path of ['word/comments.xml', 'word/commentsExtended.xml', 'word/commentsIds.xml', 'word/document.xml']) {
      collectUsedParaIds(await archive.getFile(path), usedParaIds);
    }
  }
  let next = 1;
  return () => {
    let paraId: string;
    do {
      paraId = (next++).toString(16).toUpperCase().padStart(8, '0');
    } while (usedParaIds.has(paraId));
    return paraId;
  };
}

/** Rewrite the paragraph ids that key the rows of commentsExtended.xml and commentsIds.xml. */
export async function rewriteCommentRowParaIds(archive: DocxArchive, paraIds: Map<string, string>): Promise<void> {
  for (const [path, tag, names] of [
    ['word/commentsExtended.xml', 'w15:commentEx', ['w15:paraId', 'w15:paraIdParent']],
    ['word/commentsIds.xml', 'w16cid:commentId', ['w16cid:paraId']],
  ] as const) {
    const xml = await archive.getFile(path);
    if (!xml) continue;
    const rows = new LazyArchiveXml(archive, path, xml);
    for (const name of names) rows.applyAttributeMap([tag], name, paraIds, normalizeParaId);
    rows.flush();
  }
}

/**
 * Restamp revised-side comment paragraph paraIds when they collide with
 * original-side comment paraIds that belong to different comment content.
 *
 * This pass intentionally matches literal Word prefixes (`w14`, `w15`, and
 * `w16cid`) for both DOM lookup and raw allocation scans, consistent with the
 * rest of this module's prefix-literal auxiliary part handling. Mutates
 * `revisedArchive` in place and returns the applied restamps.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/448
 */
export async function restampCollidingCommentParaIds(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
): Promise<RestampedCommentParaId[]> {
  const [
    originalCommentsXml,
    revisedCommentsXml,
    revisedCommentsExtendedXml,
    revisedCommentsIdsXml,
  ] = await Promise.all([
    originalArchive.getFile('word/comments.xml'),
    revisedArchive.getFile('word/comments.xml'),
    revisedArchive.getFile('word/commentsExtended.xml'),
    revisedArchive.getFile('word/commentsIds.xml'),
  ]);

  if (!originalCommentsXml) return [];

  const originalOwners = collectCommentParaIdOwners(originalCommentsXml);
  if (originalOwners.size === 0) return [];
  const isSameComment = await commentComparer(originalArchive, revisedArchive);

  const revisedOwners = collectCommentParaIdOwners(revisedCommentsXml);
  const collidingParaIds = new Set<string>();
  for (const [paraId, revisedOwnerEntries] of revisedOwners) {
    const originalOwnerEntries = originalOwners.get(paraId);
    if (!originalOwnerEntries) continue;

    if (
      originalOwnerEntries.length === 1 &&
      revisedOwnerEntries.length === 1 &&
      isSameComment(originalOwnerEntries[0]!, revisedOwnerEntries[0]!)
    ) {
      continue;
    }

    collidingParaIds.add(paraId);
  }

  const revisedBackedParaIds = new Set(revisedOwners.keys());
  const revisedAncillaryParaIds = new Set<string>();
  for (const value of collectAttributeValues(
    revisedCommentsExtendedXml,
    'w15:commentEx',
    ['w15:paraId', 'w15:paraIdParent'],
  )) {
    revisedAncillaryParaIds.add(value);
  }
  for (const value of collectAttributeValues(
    revisedCommentsIdsXml,
    'w16cid:commentId',
    ['w16cid:paraId'],
  )) {
    revisedAncillaryParaIds.add(value);
  }

  for (const paraId of revisedAncillaryParaIds) {
    if (!revisedBackedParaIds.has(paraId) && originalOwners.has(paraId)) {
      collidingParaIds.add(paraId);
    }
  }

  if (collidingParaIds.size === 0) return [];

  const allocateParaId = await createParaIdAllocator(originalArchive, revisedArchive);
  const valueMap = new Map([...collidingParaIds].sort().map((fromParaId) => [fromParaId, allocateParaId()]));
  if (revisedCommentsXml) {
    const comments = new LazyArchiveXml(revisedArchive, 'word/comments.xml', revisedCommentsXml);
    comments.applyAttributeMap(['w:p'], 'w14:paraId', valueMap, normalizeParaId);
    comments.flush();
  }
  await rewriteCommentRowParaIds(revisedArchive, valueMap);

  return [...valueMap].map(([fromParaId, toParaId]) => ({ fromParaId, toParaId }));
}
