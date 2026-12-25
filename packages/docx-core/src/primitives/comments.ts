/**
 * comments — OOXML comment insertion, threaded replies, and part bootstrapping.
 *
 * Creates comment XML parts when missing, inserts comment range markers,
 * and supports threaded replies via commentsExtended.xml.
 */

import { buildBodyFieldRuns, groupBodyFieldRuns, type BodyRunField } from './body_fields.js';
import { createHash } from '../runtime/hash.js';
import { OOXML, W } from './namespaces.js';
import { parseXml, serializeXml } from './xml.js';
import { DocxZip } from './zip.js';
import { isMarkRun, isolateReferenceRun, plainRunText } from './reference_run.js';
import { getDirectContentElements, getParagraphRuns, getParagraphText, splitRunAtVisibleOffset, type TextRun } from './text.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { isW } from './dom-helpers.js';
import { buildParagraphIndex, type IndexedParagraphNode, type ParagraphIndex } from './paragraph-index.js';
import { getAttributeSafe } from './xml-helpers.js';
import { getFirstChild } from './xml-helpers.js';
import { extractAnnotationRunFormatting, parseStylesXml, parseThemeXml, type StylesModel, type ThemeModel } from './styles.js';
import { emitFormattingTags, mergeAdjacentTags, type AnnotatedRun } from './formatting_tags.js';
import { ensureExternalHyperlinkRelationships } from './relationships.js';
import { findRelatedPartPathInRelationships, partCreationPath, relationshipTargetFrom, resolveDocxPartPaths, type DocxPartPaths } from './part-paths.js';
import { SafeDocxError } from './errors.js';
import { assertParagraphAcceptsReference, findTextOnlyControlInParagraph } from './text_only_control.js';
import {
  createRevisionContainer,
  createRevisionContext,
  type RevisionContext,
} from '../revisions/emit.js';
import { inferStartingRevisionIdState } from '../revisions/ids.js';
import { enumerateSelectedRevisionStoryPartPaths, getSidePartRevisionSeedDocs } from '../revisions/parts.js';

// ── Relationship types ──────────────────────────────────────────────────

const REL_TYPE_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_TYPE_COMMENTS_EXTENDED = 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';
const REL_TYPE_PEOPLE = 'http://schemas.microsoft.com/office/2011/relationships/people';

// ── Content types ───────────────────────────────────────────────────────

const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
const CT_COMMENTS_EXTENDED = 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml';
const CT_PEOPLE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml';

// XML Namespaces namespace — used when binding/declaring prefixes via setAttributeNS.
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

// ── Minimal XML templates ───────────────────────────────────────────────

const COMMENTS_XML_TEMPLATE =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"` +
  ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"` +
  ` xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>`;

const COMMENTS_EXTENDED_XML_TEMPLATE =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"` +
  ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"/>`;

const PEOPLE_XML_TEMPLATE =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>`;

// ── Helpers ─────────────────────────────────────────────────────────────

function generateParaId(): string {
  return formatParaId(Math.floor(Math.random() * 0x80000000));
}

/**
 * Write a number as a `w14:paraId`. [MS-DOCX] allows only values above 0 and
 * below 0x80000000. Word replaces any other value, and a reply then no longer
 * finds its parent (#2068).
 */
function formatParaId(value: number): string {
  return ((value & 0x7fffffff) || 1).toString(16).toUpperCase().padStart(8, '0');
}

function isoNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ── Part bootstrapping ──────────────────────────────────────────────────

export type BootstrapResult = {
  partsCreated: string[];
};

/**
 * Create missing comment XML parts when a DOCX has no comment infrastructure.
 * Idempotent — skips parts that already exist. Existing parts are found
 * through the main document's relationships, so a package whose comments
 * part has another name keeps it rather than gaining a second one (#1645).
 */
export async function bootstrapCommentParts(zip: DocxZip): Promise<BootstrapResult> {
  const partPaths = await resolveDocxPartPaths(zip);
  const created: CommentPartSpec[] = [];

  // 1. Ensure comment parts exist
  for (const spec of commentPartSpecs(partPaths)) {
    if (zip.hasFile(spec.path)) continue;
    // A relationship that already names the missing part decides its name,
    // so the created part is the one that relationship targets.
    const path = await partCreationPath(zip, partPaths.document, [spec.relationshipType], spec.path);
    if (zip.hasFile(path)) continue;
    zip.writeText(path, spec.template);
    created.push({ ...spec, path });
  }

  if (created.length === 0) return { partsCreated: [] };

  // 2. Update [Content_Types].xml
  await ensureContentTypes(zip, created);

  // 3. Update the main document's relationships
  await ensureRelationships(zip, partPaths, created);

  return { partsCreated: created.map((spec) => spec.path) };
}

type CommentPartSpec = { path: string; template: string; contentType: string; relationshipType: string };

function commentPartSpecs(partPaths: DocxPartPaths): CommentPartSpec[] {
  return [
    { path: partPaths.comments, template: COMMENTS_XML_TEMPLATE, contentType: CT_COMMENTS, relationshipType: REL_TYPE_COMMENTS },
    { path: partPaths.commentsExtended, template: COMMENTS_EXTENDED_XML_TEMPLATE, contentType: CT_COMMENTS_EXTENDED, relationshipType: REL_TYPE_COMMENTS_EXTENDED },
    { path: partPaths.people, template: PEOPLE_XML_TEMPLATE, contentType: CT_PEOPLE, relationshipType: REL_TYPE_PEOPLE },
  ];
}

async function ensureContentTypes(zip: DocxZip, newParts: CommentPartSpec[]): Promise<void> {
  const ctPath = '[Content_Types].xml';
  let ctXml: string;
  try {
    ctXml = await zip.readText(ctPath);
  } catch {
    // Minimal [Content_Types].xml if missing
    ctXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`;
  }
  const ctDoc = parseXml(ctXml);
  const typesEl = ctDoc.documentElement;
  const ctNs = 'http://schemas.openxmlformats.org/package/2006/content-types';

  // Check existing overrides
  const overrides = Array.from(typesEl.getElementsByTagNameNS(ctNs, 'Override')) as Element[];
  const existingPartNames = new Set(overrides.map((o) => o.getAttribute('PartName')));

  for (const part of newParts) {
    const partName = `/${part.path}`;
    if (existingPartNames.has(partName)) continue;

    const override = ctDoc.createElementNS(ctNs, 'Override');
    override.setAttribute('PartName', partName);
    override.setAttribute('ContentType', part.contentType);
    typesEl.appendChild(override);
  }

  zip.writeText(ctPath, serializeXml(ctDoc));
}

async function ensureRelationships(zip: DocxZip, partPaths: DocxPartPaths, newParts: CommentPartSpec[]): Promise<void> {
  const relsPath = partPaths.documentRels;
  let relsXml: string;
  try {
    relsXml = await zip.readText(relsPath);
  } catch {
    relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;
  }
  const relsDoc = parseXml(relsXml);
  const relsEl = relsDoc.documentElement;
  const relNs = OOXML.REL_NS;

  // Check existing relationships
  const existingRels = Array.from(relsEl.getElementsByTagNameNS(relNs, 'Relationship')) as Element[];

  // Allocate next rId
  let maxId = 0;
  for (const rel of existingRels) {
    const id = rel.getAttribute('Id') ?? '';
    const match = /^rId(\d+)$/.exec(id);
    if (match) maxId = Math.max(maxId, parseInt(match[1]!, 10));
  }

  for (const part of newParts) {
    // Skip only when a relationship of the type already targets this part;
    // one that dangles at another name leaves the new part unconnected.
    if (findRelatedPartPathInRelationships(relsXml, partPaths.document, [part.relationshipType], (path) => path === part.path)) continue;

    maxId++;
    const rel = relsDoc.createElementNS(relNs, 'Relationship');
    rel.setAttribute('Id', `rId${maxId}`);
    rel.setAttribute('Type', part.relationshipType);
    // Target is relative to the main document part's directory
    rel.setAttribute('Target', relationshipTargetFrom(partPaths.document, part.path));
    relsEl.appendChild(rel);
  }

  zip.writeText(relsPath, serializeXml(relsDoc));
}

// ── Comment insertion ───────────────────────────────────────────────────

export type AddCommentParams = {
  paragraphEl: Element;
  start?: number;
  end?: number;
  author: string;
  text: string;
  initials?: string;
  body?: CommentBodyParagraph[];
  /**
   * Creation stamp for the comment definition (`w:date`), independent of any
   * `RevisionContext`. A caller re-emitting a comment that already existed in
   * the source stamps its date here without wrapping the reference run in a
   * tracked insertion. Takes precedence over `ctx.date` when both are given.
   * `null` writes no `w:date` at all, for re-emitting a source comment that
   * never carried one; `undefined` keeps the default (`ctx.date`, else the
   * process clock).
   * @see https://github.com/UseJunior/safe-docx/issues/961
   * @see https://github.com/UseJunior/safe-docx/issues/1103
   */
  date?: string | null;
};

/**
 * A structured comment-body run and its admitted character formatting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.38
 * @see #951
 * @see https://github.com/UseJunior/safe-docx/issues/1622
 */
export type CommentBodyRun = {
  text: string;
  style?: { styleId?: string; fontSizeHalfPoints?: number; bold?: boolean; italic?: boolean; smallCaps?: boolean; underline?: boolean; color?: string; highlight?: string };
  hyperlink?: { destination: string };
  /** The run is (part of) the cached result of a complex field; consecutive runs with the same field form one. */
  field?: BodyRunField;
};
export type CommentBodyParagraph = { runs: CommentBodyRun[] };

export type UpdateCommentBodyParams = {
  commentId: number;
  text: string;
  body?: CommentBodyParagraph[];
};

function commentBodyDestinations(body: CommentBodyParagraph[] | undefined): string[] {
  return body?.flatMap((paragraph) => paragraph.runs.flatMap((run) => run.hyperlink ? [run.hyperlink.destination] : [])) ?? [];
}

export type AddCommentResult = {
  commentId: number;
  /**
   * Set when the comment is not exactly where asked: the range began or ended
   * in the middle of a content control that holds only text. The comment now
   * covers the whole control or, for an empty range, stands right after it.
   */
  widenedToContentControl?: true;
};

export type AddTrackedRangeCommentParams = {
  startRevision: TrackedRevisionLocator;
  endRevision: TrackedRevisionLocator;
  author: string;
  initials: string;
  date: string;
  text: string;
};

export type TrackedRevisionType = 'ins' | 'del' | 'moveFrom' | 'moveTo';

export type TrackedRevisionLocator = {
  type: TrackedRevisionType;
  id: string;
};

function deterministicParaId(params: AddTrackedRangeCommentParams, commentId: number): string {
  const digest = createHash('sha256')
    .update(`${commentId}\0${params.author}\0${params.initials}\0${params.date}\0${params.text}`)
    .digest('hex');
  return formatParaId(Number.parseInt(digest.slice(0, 8), 16));
}

function findUniqueRevision(documentXml: Document, locator: TrackedRevisionLocator): Element {
  const matches = Array.from(documentXml.getElementsByTagNameNS(OOXML.W_NS, locator.type))
    .filter((element) => getAttributeSafe(element, OOXML.W_NS, 'id', 'w', { bareFallback: false }) === locator.id);
  if (matches.length !== 1) {
    throw new Error(`Tracked revision ${locator.type}#${locator.id} must occur exactly once; found ${matches.length}.`);
  }
  return matches[0]!;
}

function paragraphOf(node: Node): Element | null {
  let paragraph: Node | null = node;
  while (paragraph && !(paragraph.nodeType === 1 && isW(paragraph as Element, W.p))) paragraph = paragraph.parentNode;
  return paragraph as Element | null;
}

function assertRevisionAcceptsReference(revision: Element): void {
  const paragraph = paragraphOf(revision);
  if (paragraph) assertParagraphAcceptsReference(paragraph);
}

function isInsertedIn(paragraph: Element, node: Node): boolean {
  for (let parent = node.parentNode; parent && parent !== paragraph; parent = parent.parentNode) {
    if (isW(parent as Element, 'ins')) return true;
  }
  return false;
}

/**
 * The tracked insertion of the paragraph's mark, if the paragraph is inserted
 * as a whole. One that holds kept text beside an inserted mark was split.
 */
function wholeParagraphInsertion(paragraph: Element): Element | null {
  const pPr = getFirstChild(paragraph, OOXML.W_NS, W.pPr);
  const rPr = pPr && getFirstChild(pPr, OOXML.W_NS, W.rPr);
  const insertion = rPr && getFirstChild(rPr, OOXML.W_NS, 'ins');
  if (!insertion) return null;
  return Array.from(paragraph.getElementsByTagNameNS('*', 'r')).every((run) => isInsertedIn(paragraph, run)) ? insertion : null;
}

/** Number new revisions apart from those in every part: the parts share one series. */
async function packageRevisionIdState(zip: DocxZip, documentXml: Document): Promise<RevisionContext['idState']> {
  const { styles, numbering } = await resolveDocxPartPaths(zip);
  const definitions: Document[] = [];
  for (const path of [styles, numbering]) {
    const xml = await zip.readTextOrNull(path);
    if (xml) definitions.push(parseXml(xml));
  }
  return inferStartingRevisionIdState(documentXml, ...await getSidePartRevisionSeedDocs(zip), ...definitions);
}

/** The reference to a comment, inserted with its paragraph if that is new. */
async function trackedRangeReference(
  documentXml: Document,
  commentId: number,
  endAnchor: Element,
  idState: () => Promise<RevisionContext['idState']>,
): Promise<Element> {
  const reference = createCommentReference(documentXml, commentId);
  const paragraph = paragraphOf(endAnchor);
  const insertion = paragraph && !isInsertedIn(paragraph, endAnchor) ? wholeParagraphInsertion(paragraph) : null;
  if (!insertion) return reference;
  const attribute = (name: string) => getAttributeSafe(insertion, OOXML.W_NS, name, 'w', { bareFallback: false });
  const wrapper = createRevisionContainer(documentXml, 'ins', createRevisionContext({
    author: attribute('author') ?? '',
    date: attribute('date'),
    idState: await idState(),
  }));
  wrapper.appendChild(reference);
  return wrapper;
}

function createCommentReference(documentXml: Document, commentId: number): Element {
  const refRun = documentXml.createElementNS(OOXML.W_NS, 'w:r');
  const rPr = documentXml.createElementNS(OOXML.W_NS, 'w:rPr');
  const rStyle = documentXml.createElementNS(OOXML.W_NS, 'w:rStyle');
  rStyle.setAttribute('w:val', 'CommentReference');
  rPr.appendChild(rStyle);
  refRun.appendChild(rPr);
  const reference = documentXml.createElementNS(OOXML.W_NS, 'w:commentReference');
  reference.setAttribute('w:id', String(commentId));
  refRun.appendChild(reference);
  return refRun;
}

/**
 * Materialize root comments around an OOXML tracked-revision range. Markers
 * are placed immediately outside the identified revision containers so that
 * the annotation of an edit in a kept paragraph stays balanced, and collapses
 * when that revision's text is removed. A revision inside a content control that
 * holds only text gets its markers around the whole control instead. When such
 * a control wraps the whole end paragraph, the comment is refused. A comment
 * may start in a wrapped paragraph: Word for Mac opens and saves that file.
 *
 * When the range ends in a paragraph that is inserted as a whole, the
 * comment's reference is inserted with it, in the same author's name. Left
 * untracked, it is content that Reject All must keep, and the paragraph with
 * it (#2078). Rejecting then removes the reference. The comment's text stays
 * in the comments part.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @see https://github.com/UseJunior/safe-docx/issues/860
 */
export async function addTrackedRangeComments(
  buffer: Buffer,
  comments: AddTrackedRangeCommentParams[],
): Promise<Buffer> {
  if (comments.length === 0) return buffer;
  const zip = await DocxZip.load(buffer);
  await bootstrapCommentParts(zip);
  const partPaths = await resolveDocxPartPaths(zip);
  const documentXml = parseXml(await zip.readText(partPaths.document));
  const commentsDoc = parseXml(await zip.readText(partPaths.comments));
  const { marked } = await markedCommentIds(documentXml, zip);
  let revisionIds: RevisionContext['idState'] | undefined;
  const idState = async () => (revisionIds ??= await packageRevisionIdState(zip, documentXml));

  for (const params of comments) {
    const startRevision = findUniqueRevision(documentXml, params.startRevision);
    const endRevision = findUniqueRevision(documentXml, params.endRevision);
    const startParent = startRevision.parentNode;
    const endParent = endRevision.parentNode;
    if (!startParent || !endParent) throw new Error('Attributed revision container has no parent.');
    for (const parent of [startParent, endParent]) {
      if (parent.nodeType === 1 && ['trPr', 'rPr'].includes((parent as Element).localName)) {
        throw new Error('Tracked range comments cannot be anchored inside a property container.');
      }
    }

    assertRevisionAcceptsReference(endRevision);

    const commentId = allocateNextCommentId(commentsDoc, marked);
    const rangeStart = documentXml.createElementNS(OOXML.W_NS, 'w:commentRangeStart');
    rangeStart.setAttribute('w:id', String(commentId));
    const rangeEnd = documentXml.createElementNS(OOXML.W_NS, 'w:commentRangeEnd');
    rangeEnd.setAttribute('w:id', String(commentId));
    const startAnchor = findTextOnlyControlInParagraph(startRevision) ?? startRevision;
    const endAnchor = findTextOnlyControlInParagraph(endRevision) ?? endRevision;
    startAnchor.parentNode!.insertBefore(rangeStart, startAnchor);
    endAnchor.parentNode!.insertBefore(rangeEnd, endAnchor.nextSibling);
    const reference = await trackedRangeReference(documentXml, commentId, endAnchor, idState);
    endAnchor.parentNode!.insertBefore(reference, rangeEnd.nextSibling);

    addCommentElement(commentsDoc, {
      id: commentId,
      author: params.author,
      initials: params.initials,
      text: params.text,
      paraId: deterministicParaId(params, commentId),
      date: params.date,
    });
    await ensureAuthorInPeople(zip, params.author);
  }

  zip.writeText(partPaths.document, serializeXml(documentXml));
  zip.writeText(partPaths.comments, serializeXml(commentsDoc));
  return zip.toBuffer();
}

/**
 * Insert a root comment anchored to a text range within a paragraph.
 *
 * - Allocates next comment ID from existing comments.xml
 * - Inserts commentRangeStart/commentRangeEnd markers in document body
 * - Inserts commentReference run after range end
 * - Adds comment entry to comments.xml
 * - Adds author to people.xml if not present
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
export async function addComment(
  documentXml: Document,
  zip: DocxZip,
  params: AddCommentParams,
  ctx?: RevisionContext,
): Promise<AddCommentResult> {
  const partPaths = await resolveDocxPartPaths(zip);
  const { paragraphEl, author, text, initials } = params;
  assertParagraphAcceptsReference(paragraphEl);
  const visibleLen = getParagraphText(paragraphEl).length;
  const start = params.start ?? 0;
  const end = params.end ?? visibleLen;
  if (start > end) {
    throw new Error(`Invalid comment range: start (${start}) must be <= end (${end})`);
  }
  if (start < 0 || end > visibleLen) {
    throw new Error(
      `Invalid comment range: [${start}, ${end}) is outside paragraph visible text [0, ${visibleLen})`,
    );
  }

  // Load comments.xml
  const commentsXml = await zip.readText(partPaths.comments);
  const commentsDoc = parseXml(commentsXml);

  // Allocate next comment ID
  const commentId = allocateNextCommentId(commentsDoc, (await markedCommentIds(documentXml, zip)).marked);

  // Insert range markers and reference in document body
  const widened = insertCommentMarkers(documentXml, paragraphEl, commentId, start, end, ctx);

  // Add comment element to comments.xml
  const paraId = generateParaId();
  const hyperlinkRelationshipIds = await ensureExternalHyperlinkRelationships(
    zip,
    partPaths.comments,
    commentBodyDestinations(params.body),
  );
  addCommentElement(commentsDoc, {
    id: commentId,
    author,
    initials: initials ?? author.charAt(0).toUpperCase(),
    text,
    paraId,
    date: resolveDefinitionDate(params.date, ctx),
    body: params.body,
    hyperlinkRelationshipIds,
  });
  zip.writeText(partPaths.comments, serializeXml(commentsDoc));

  // Add author to people.xml
  await ensureAuthorInPeople(zip, author);

  return { commentId, ...(widened ? { widenedToContentControl: true } : {}) };
}

/**
 * Resolve the `w:date` a new comment definition should carry. An explicit
 * `null` from the caller means "no `w:date`" and wins over `ctx.date`, exactly
 * as an explicit string does; `undefined` defers to the revision context, so
 * a dateless context writes no `w:date` either, and without a context to the
 * process clock inside `addCommentElement` (#961, #1103).
 */
function resolveDefinitionDate(date: string | null | undefined, ctx?: RevisionContext): string | null | undefined {
  if (date !== undefined) return date;
  return ctx ? ctx.date ?? null : undefined;
}

// ── Threaded replies ────────────────────────────────────────────────────

export type AddCommentReplyParams = {
  parentCommentId: number;
  author: string;
  text: string;
  initials?: string;
  body?: CommentBodyParagraph[];
  /** Creation stamp for the reply definition (`w:date`); see `AddCommentParams.date`. */
  date?: string | null;
};

export type AddCommentReplyResult = {
  commentId: number;
  parentCommentId: number;
  /**
   * The part whose text refers to the reply: the main document, or the notes
   * part when the thread belongs to a footnote or endnote. `null` when no part
   * refers to the thread. The reply then has no reference either, and Word
   * does not show it.
   */
  referencePart: string | null;
};

/**
 * Add a threaded reply to an existing comment.
 *
 * Thread linkage is stored in commentsExtended.xml via paraIdParent. The
 * reply's own `w:commentReference` goes after the last one of its thread,
 * because Word drops a comment that the document does not refer to (#2068).
 * With a revision context that reference is a tracked insertion, as it is for
 * a root comment. Range markers are not needed: Word gives a reply without
 * them the range of its thread. The thread is looked for in the main document
 * and then in `storyPaths`, by default every note, header and footer. If no
 * part refers to it, the reply gets no reference; the result then says so.
 *
 * `params.date` (or, failing that, `ctx.date`) stamps `w:date` as it does for
 * root comments. Author and initials always come from `params`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
export async function addCommentReply(
  documentXml: Document,
  zip: DocxZip,
  params: AddCommentReplyParams,
  ctx?: RevisionContext,
  storyPaths?: readonly string[],
): Promise<AddCommentReplyResult> {
  const partPaths = await resolveDocxPartPaths(zip);
  const { parentCommentId, author, text, initials } = params;

  // Load comments.xml
  const commentsXml = await zip.readText(partPaths.comments);
  const commentsDoc = parseXml(commentsXml);

  if (!findCommentParaId(commentsDoc, parentCommentId)) {
    throw new Error(`Parent comment ID ${parentCommentId} not found in comments.xml`);
  }

  const extText = await zip.readTextOrNull(partPaths.commentsExtended);
  const extDoc = extText ? parseXml(extText) : null;
  const thread = resolveCommentThread(commentsDoc, extDoc, parentCommentId);
  const repaired = repairThreadParaIds(commentsDoc, extDoc, thread);
  const parentParaId = findCommentParaId(commentsDoc, parentCommentId)!;

  // Allocate ID and add reply comment
  const { marked, referenced } = await markedCommentIds(documentXml, zip);
  const commentId = allocateNextCommentId(commentsDoc, marked);
  const replyParaId = generateParaId();
  const hyperlinkRelationshipIds = await ensureExternalHyperlinkRelationships(
    zip,
    partPaths.comments,
    commentBodyDestinations(params.body),
  );
  addCommentElement(commentsDoc, {
    id: commentId,
    author,
    initials: initials ?? author.charAt(0).toUpperCase(),
    text,
    paraId: replyParaId,
    date: resolveDefinitionDate(params.date, ctx),
    body: params.body,
    hyperlinkRelationshipIds,
  });
  zip.writeText(partPaths.comments, serializeXml(commentsDoc));

  if (repaired && extDoc) zip.writeText(partPaths.commentsExtended, serializeXml(extDoc));
  const referencePart = insertReplyReference(documentXml, thread, referenced, commentId, ctx)
    ? partPaths.document
    : await insertSideStoryReplyReference(
      zip, storyPaths ?? await enumerateSelectedRevisionStoryPartPaths(zip), thread, referenced, commentId, ctx,
    );

  // Link reply in commentsExtended.xml
  await linkReplyInCommentsExtended(zip, replyParaId, parentParaId);

  // Ensure parent also has an entry in commentsExtended.xml
  await ensureCommentExEntry(zip, parentParaId);

  // Add author to people.xml
  await ensureAuthorInPeople(zip, author);

  return { commentId, parentCommentId, referencePart };
}

type CommentThread = {
  /** The ids of every comment in the thread. */
  ids: ReadonlySet<number>;
  /** The comment itself and the comments it replies to, root first. */
  lineage: readonly number[];
};

/** The thread that `commentId` belongs to, as `getComments` shows it. */
function resolveCommentThread(commentsDoc: Document, extDoc: Document | null, commentId: number): CommentThread {
  const identities = indexCommentThreadIdentities(commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment));
  const { parentByChildParaId } = resolveCommentThreadLinks(identities.orderedParaIds, extDoc);
  const pathToRoot = (paraId: string): string[] => {
    const path = [paraId];
    for (let parent = parentByChildParaId.get(paraId); parent !== undefined; parent = parentByChildParaId.get(parent)) {
      path.push(parent);
    }
    return path;
  };
  const own = identities.elements.find(({ id }) => id === commentId)?.paraId;
  if (!own) return { ids: new Set([commentId]), lineage: [commentId] };
  const [, ...ancestors] = pathToRoot(own);
  const root = ancestors.at(-1) ?? own;
  const ids = new Set([commentId]);
  for (const { id, paraId } of identities.elements) {
    if (paraId && pathToRoot(paraId).at(-1) === root) ids.add(id);
  }
  return { ids, lineage: [...ancestors.reverse().map((paraId) => identities.ownerByParaId.get(paraId)!), commentId] };
}

/**
 * Replace the paragraph ids of a thread that are outside the allowed range.
 * SafeDocx wrote such ids until 0.30, for about half of all comments. Word
 * replaces them too, but then loses the link between a reply and its parent.
 */
function repairThreadParaIds(commentsDoc: Document, extDoc: Document | null, thread: CommentThread): boolean {
  const paragraphs = Array.from(commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.p));
  const paraIdOf = (el: Element) => getAttributeSafe(el, OOXML.W14_NS, 'paraId', 'w14', { bareFallback: false });
  const { elements } = indexCommentThreadIdentities(commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment));
  let repaired = false;
  for (const { id, paraId } of elements) {
    if (!paraId || !thread.ids.has(id)) continue;
    const value = Number.parseInt(paraId, 16);
    if (value > 0 && value < 0x80000000) continue;
    const carriers = paragraphs.filter((paragraph) => paraIdOf(paragraph) === paraId);
    if (carriers.length !== 1) continue; // A repeated id: which comment its thread row means is not known.
    const replacement = generateParaId();
    carriers[0]!.setAttributeNS(OOXML.W14_NS, 'w14:paraId', replacement);
    for (const row of Array.from(extDoc?.getElementsByTagNameNS(OOXML.W15_NS, 'commentEx') ?? [])) {
      for (const name of ['paraId', 'paraIdParent']) {
        if (getAttributeSafe(row, OOXML.W15_NS, name, 'w15', { bareFallback: false }) === paraId) {
          row.setAttributeNS(OOXML.W15_NS, `w15:${name}`, replacement);
        }
      }
    }
    repaired = true;
  }
  return repaired;
}

/**
 * The run after which a new reference of the thread goes: the last one in the
 * story that refers to it. Word reads the `mc:Choice` copy of a text
 * box, so references in the `mc:Fallback` copy do not count.
 */
function lastThreadReferenceRun(references: readonly Element[], threadIds: ReadonlySet<number>): Element | undefined {
  return references
    .filter((reference) => threadIds.has(getCommentMarkerId(reference) ?? -1) && isW(reference.parentNode as Element, W.r))
    .map((reference) => reference.parentNode as Element)
    .filter((run) => {
      for (let node = run.parentNode; node; node = node.parentNode) {
        if ((node as Element).localName === 'Fallback') return false;
      }
      return true;
    })
    .at(-1);
}

/**
 * Refer to a reply right after the last reference of its thread. Comments it
 * replies to that no part refers to, as SafeDocx wrote them until 0.30, get
 * a reference as well, or Word drops them and the reply loses its parent. Other
 * comments of the thread are left alone: one without a reference can be a
 * reply that somebody deleted.
 *
 * A reference stands outside any other tracked change of its paragraph, so
 * that each author's change can be accepted by itself and a reply does not go
 * away with another author's rejected comment.
 *
 * Returns whether the story refers to the reply.
 */
function insertReplyReference(
  story: Document,
  thread: CommentThread,
  referenced: ReadonlySet<number>,
  commentId: number,
  ctx?: RevisionContext,
): boolean {
  const references = Array.from(story.getElementsByTagNameNS(OOXML.W_NS, W.commentReference));
  let anchor = lastThreadReferenceRun(references, thread.ids);
  if (!anchor) return false;
  for (let node = anchor.parentNode as Element; node && !isW(node, W.p); node = node.parentNode as Element) {
    if (['ins', 'del', 'moveFrom', 'moveTo'].some((name) => isW(node, name))) anchor = node;
  }

  for (const id of [...thread.lineage.filter((ancestor) => !referenced.has(ancestor)), commentId]) {
    let reference = createCommentReference(story, id);
    if (ctx) {
      const insertion = createRevisionContainer(story, 'ins', ctx);
      insertion.appendChild(reference);
      reference = insertion;
    }
    anchor.parentNode!.insertBefore(reference, anchor.nextSibling);
    anchor = reference;
  }
  return true;
}

/**
 * Refer to a reply in the side story that refers to its thread, such as the
 * footnotes. Returns the part, or `null` if there is none. The glossary
 * document has comments and ids of its own, so it is left alone.
 */
async function insertSideStoryReplyReference(
  zip: DocxZip,
  storyPaths: readonly string[],
  thread: CommentThread,
  referenced: ReadonlySet<number>,
  commentId: number,
  ctx?: RevisionContext,
): Promise<string | null> {
  const { glossary } = await resolveDocxPartPaths(zip);
  for (const partPath of storyPaths) {
    if (partPath === glossary) continue;
    const xml = await zip.readTextOrNull(partPath);
    if (!xml?.includes(W.commentReference)) continue;
    const story = parseXml(xml);
    if (!insertReplyReference(story, thread, referenced, commentId, ctx)) continue;
    zip.writeText(partPath, serializeXml(story));
    return partPath;
  }
  return null;
}

/**
 * Replace only the editable body payload of an existing comment definition.
 * Comment identity, authorship metadata, threading metadata, and every anchor
 * in document.xml remain untouched. The admitted topology intentionally
 * matches the comment-body subset exposed by getComments(); unfamiliar direct
 * children fail closed before comments.xml is mutated.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @see https://github.com/UseJunior/safe-docx/issues/960
 */
export async function updateCommentBody(
  zip: DocxZip,
  params: UpdateCommentBodyParams,
): Promise<void> {
  const partPaths = await resolveDocxPartPaths(zip);
  const commentsText = await zip.readTextOrNull(partPaths.comments);
  if (!commentsText) throw new Error(`Comment ID ${params.commentId} not found`);
  const commentsDoc = parseXml(commentsText);
  const commentEl = findCommentElementById(commentsDoc, params.commentId);
  if (!commentEl) throw new Error(`Comment ID ${params.commentId} not found`);

  const paragraphs = Array.from(commentEl.childNodes)
    .filter((node) => node.nodeType === 1) as Element[];
  if (paragraphs.length === 0 || paragraphs.some((element) => !isW(element, W.p))) {
    throw new SafeDocxError(
      'UNSUPPORTED_EDIT',
      `Comment ID ${params.commentId} has unsupported body topology`,
      'Only direct w:p comment-body children can be updated in place.',
    );
  }

  const first = paragraphs[0]!;
  const markerRuns = paragraphs.flatMap((paragraph) => Array.from(paragraph.childNodes)
    .filter((node) => node.nodeType === 1 && isW(node as Element, W.r))
    .filter((run) => (run as Element).getElementsByTagNameNS(OOXML.W_NS, W.annotationRef).length > 0) as Element[]);
  const annotationReferenceCount = paragraphs.reduce(
    (count, paragraph) => count + paragraph.getElementsByTagNameNS(OOXML.W_NS, W.annotationRef).length,
    0,
  );
  if (annotationReferenceCount > 1 || (markerRuns.length === 1 && markerRuns[0]?.parentNode !== first)) {
    throw new SafeDocxError(
      'UNSUPPORTED_EDIT',
      `Comment ID ${params.commentId} has unsupported annotation-reference topology`,
      'At most one annotation-reference run is admitted, and it must be in the first comment paragraph.',
    );
  }

  for (const paragraph of paragraphs) {
    const children = Array.from(paragraph.childNodes).filter((node) => node.nodeType === 1) as Element[];
    const unsupported = children.find((child) =>
      !isW(child, W.pPr)
      && !isW(child, W.r)
      && !isW(child, W.hyperlink));
    if (unsupported) {
      throw new SafeDocxError(
        'UNSUPPORTED_EDIT',
        `Comment ID ${params.commentId} contains unsupported ${unsupported.nodeName}`,
        'The existing comment body was left unchanged.',
      );
    }
  }

  // Old text that shares a run with the mark is replaced like the rest (#2080).
  let markerRun = markerRuns[0];
  if (markerRun && !isMarkRun(markerRun, W.annotationRef)) {
    const mark = markerRun.getElementsByTagNameNS(OOXML.W_NS, W.annotationRef).item(0) as Element;
    if (mark.parentNode === markerRun) markerRun = isolateReferenceRun(markerRun, mark);
  }

  const body = params.body ?? [{ runs: [{ text: params.text }] }];
  const paragraphId = getCommentElParaId(commentEl);
  const hyperlinkRelationshipIds = await ensureExternalHyperlinkRelationships(
    zip,
    partPaths.comments,
    commentBodyDestinations(body),
  );
  if (paragraphId) ensureCommentPartNamespaceAliases(commentsDoc);

  for (let index = 0; index < body.length; index++) {
    const paragraph = paragraphs[index] ?? commentsDoc.createElementNS(OOXML.W_NS, 'w:p');
    if (!paragraph.parentNode) commentEl.appendChild(paragraph);
    // Keep the identity used by commentsExtended/commentsIds on the final
    // paragraph as the body grows or shrinks, without rewriting thread links.
    if (paragraphId) {
      if (index === body.length - 1) {
        paragraph.setAttributeNS(OOXML.W14_NS, 'w14:paraId', paragraphId);
      } else if (getAttributeSafe(paragraph, OOXML.W14_NS, 'paraId', 'w14', { bareFallback: false }) === paragraphId) {
        paragraph.removeAttributeNS(OOXML.W14_NS, 'paraId');
      }
    }
    for (const child of Array.from(paragraph.childNodes)) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      if (isW(element, W.pPr) || (index === 0 && element === markerRun)) continue;
      paragraph.removeChild(element);
    }
    appendCommentBodyRuns(paragraph, body[index]!.runs, commentsDoc, hyperlinkRelationshipIds);
  }
  for (const paragraph of paragraphs.slice(body.length)) commentEl.removeChild(paragraph);
  zip.writeText(partPaths.comments, serializeXml(commentsDoc));
}

// ── Internal helpers ────────────────────────────────────────────────────

/**
 * The ids that comment marks in the package use, and those that references
 * use. A mark can outlive its comment (#2087), and a new comment with its id
 * would be tied to that mark. A comment may have one reference in the package:
 * Word cannot read a document with two.
 */
async function markedCommentIds(
  documentXml: Document,
  zip: DocxZip,
): Promise<{ marked: Set<number>; referenced: Set<number> }> {
  const marked = new Set<number>();
  const referenced = new Set<number>();
  const marks: ReadonlySet<string> = new Set([W.commentRangeStart, W.commentRangeEnd, W.commentReference]);
  // One walk: this runs for every new comment, and the document can be large.
  const visit = (element: Element): void => {
    if (marks.has(element.localName ?? '') && element.namespaceURI === OOXML.W_NS) {
      const id = getCommentMarkerId(element);
      if (id !== null) {
        marked.add(id);
        if (element.localName === W.commentReference) referenced.add(id);
      }
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) visit(child as Element);
    }
  };
  if (documentXml.documentElement) visit(documentXml.documentElement);

  const parts = await resolveDocxPartPaths(zip);
  // These hold no story of this document; the glossary document has comments of its own.
  const skipped = new Set([parts.document, parts.comments, parts.commentsExtended, parts.people,
    parts.styles, parts.numbering, parts.theme, parts.settings, parts.glossary]);
  for (const path of zip.listFiles()) {
    if (!path.endsWith('.xml') || skipped.has(path)) continue;
    // Reading the text is enough here: an id too many does no harm.
    const xml = await zip.readTextOrNull(path) ?? '';
    for (const [tag, kind] of xml.matchAll(/<(?:\w+:)?comment(RangeStart|RangeEnd|Reference)\s[^>]*>/gu)) {
      const id = /\s(?:\w+:)?id\s*=\s*["'](\d+)["']/u.exec(tag);
      if (!id) continue;
      marked.add(Number(id[1]));
      if (kind === 'Reference') referenced.add(Number(id[1]));
    }
  }
  return { marked, referenced };
}

function allocateNextCommentId(commentsDoc: Document, marked: ReadonlySet<number>): number {
  const commentEls = commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment);
  let maxId = -1;
  for (let i = 0; i < commentEls.length; i++) {
    const el = commentEls.item(i) as Element;
    const idStr = getAttributeSafe(el, OOXML.W_NS, 'id', 'w', { bareFallback: false });
    if (idStr) {
      const id = parseInt(idStr, 10);
      if (id > maxId) maxId = id;
    }
  }
  let next = maxId + 1;
  while (marked.has(next)) next += 1;
  return next;
}

function findCommentParaId(commentsDoc: Document, commentId: number): string | null {
  const commentEl = findCommentElementById(commentsDoc, commentId);
  return commentEl ? getCommentElParaId(commentEl) : null;
}

/**
 * Ensure a comment-related document root binds the w14 and w15 prefixes before any
 * w14:* / w15:* attribute is written into it. Real-world docx files often ship a
 * pre-existing comments.xml (or commentsExtended.xml / people.xml) that omits one or
 * both declarations; without a real namespace binding, xmldom would reject the
 * round-tripped XML with `NamespaceError: prefix is non-null and namespace is null`.
 *
 * Uses `setAttributeNS(XMLNS_NS, …)` so the prefix is actually bound on the live DOM
 * (not just serialized as a literal attribute) — that means subsequent `createElementNS`
 * / `setAttributeNS` / `lookupNamespaceURI` calls on the same Document resolve correctly
 * without depending on a serialize/reparse round trip. Idempotent — guards on the real
 * binding via `lookupNamespaceURI`, not on a same-named plain attribute.
 */
function ensureCommentPartNamespaceAliases(commentsDoc: Document): void {
  const root = commentsDoc.documentElement;
  if (root.lookupNamespaceURI('w14') !== OOXML.W14_NS) {
    root.setAttributeNS(XMLNS_NS, 'xmlns:w14', OOXML.W14_NS);
  }
  if (root.lookupNamespaceURI('w15') !== OOXML.W15_NS) {
    root.setAttributeNS(XMLNS_NS, 'xmlns:w15', OOXML.W15_NS);
  }
}

/**
 * Append a `w:comment` definition to the comments part.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * The `w:date` creation stamp uses the caller-supplied date when one is
 * provided — an explicit `AddCommentParams.date`, or else the revision
 * context's date — so the comment definition and any body revision markup
 * emitted for the same operation agree on the calendar date Word displays,
 * even across a UTC/local day boundary. Only when the caller supplies no date
 * does the process clock remain the default. An explicit `null` writes no
 * `w:date` attribute at all, which is how a source comment that never carried
 * one is re-emitted without gaining the compile time (#1103); `w:date` is
 * optional on `w:comment`. Author and initials always come
 * from `AddCommentParams` / `AddCommentReplyParams`, never from
 * `RevisionContext`: the comment's attribution is the commenting author, which
 * is allowed to differ from the tracked-change author wrapping the reference
 * run. A date alone never produces revision markup; only a `RevisionContext`
 * does.
 * @see #859
 * @see #961
 * @see #1103
 */
function addCommentElement(
  commentsDoc: Document,
  params: {
    id: number;
    author: string;
    initials: string;
    text: string;
    paraId: string;
    date?: string | null;
    body?: CommentBodyParagraph[];
    hyperlinkRelationshipIds?: ReadonlyMap<string, string>;
  },
): void {
  ensureCommentPartNamespaceAliases(commentsDoc);
  const root = commentsDoc.documentElement;
  if (params.hyperlinkRelationshipIds?.size && root.lookupNamespaceURI('r') !== OOXML.R_NS) {
    root.setAttributeNS(XMLNS_NS, 'xmlns:r', OOXML.R_NS);
  }

  const commentEl = commentsDoc.createElementNS(OOXML.W_NS, 'w:comment');
  commentEl.setAttribute('w:id', String(params.id));
  commentEl.setAttribute('w:author', params.author);
  if (params.date !== null) commentEl.setAttribute('w:date', params.date ?? isoNow());
  commentEl.setAttribute('w:initials', params.initials);

  // Comment body: <w:p w14:paraId="..."><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:annotationRef/></w:r><w:r><w:t>text</w:t></w:r></w:p>
  const p = commentsDoc.createElementNS(OOXML.W_NS, 'w:p');

  // Annotation reference run
  const refRun = commentsDoc.createElementNS(OOXML.W_NS, 'w:r');
  const annotRef = commentsDoc.createElementNS(OOXML.W_NS, 'w:annotationRef');
  refRun.appendChild(annotRef);
  p.appendChild(refRun);

  const body = params.body ?? [{ runs: [{ text: params.text }] }];
  appendCommentBodyRuns(p, body[0]?.runs ?? [], commentsDoc, params.hyperlinkRelationshipIds);

  commentEl.appendChild(p);
  let lastParagraph = p;
  for (const paragraph of body.slice(1)) {
    const bodyParagraph = commentsDoc.createElementNS(OOXML.W_NS, 'w:p');
    appendCommentBodyRuns(bodyParagraph, paragraph.runs, commentsDoc, params.hyperlinkRelationshipIds);
    commentEl.appendChild(bodyParagraph);
    lastParagraph = bodyParagraph;
  }
  // Threading uses the final paragraph; annotationRef stays in the first.
  lastParagraph.setAttributeNS(OOXML.W14_NS, 'w14:paraId', params.paraId);
  root.appendChild(commentEl);
}

/**
 * Emit annotation runs while retaining external hyperlink boundaries.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see #956
 */
function appendCommentBodyRuns(
  paragraph: Element,
  runs: CommentBodyRun[],
  doc: Document,
  relationshipIds: ReadonlyMap<string, string> | undefined,
): void {
  let activeDestination: string | undefined;
  let activeHyperlink: Element | undefined;
  for (const group of groupBodyFieldRuns(runs)) {
    if (group.field) {
      activeDestination = undefined;
      activeHyperlink = undefined;
      const results = group.runs.map((run) => buildCommentBodyRun(doc, run));
      for (const run of buildBodyFieldRuns(doc, group.field.instruction, results)) paragraph.appendChild(run);
      continue;
    }
    const bodyRun = group.runs[0]!;
    const destination = bodyRun.hyperlink?.destination;
    if (!destination) {
      activeDestination = undefined;
      activeHyperlink = undefined;
      paragraph.appendChild(buildCommentBodyRun(doc, bodyRun));
      continue;
    }
    const relationshipId = relationshipIds?.get(destination);
    if (!relationshipId) throw new Error(`Missing comment hyperlink relationship for ${destination}`);
    if (activeDestination !== destination || !activeHyperlink) {
      activeDestination = destination;
      activeHyperlink = doc.createElementNS(OOXML.W_NS, 'w:hyperlink');
      activeHyperlink.setAttributeNS(OOXML.R_NS, 'r:id', relationshipId);
      paragraph.appendChild(activeHyperlink);
    }
    activeHyperlink.appendChild(buildCommentBodyRun(doc, bodyRun));
  }
}

function buildCommentBodyRun(doc: Document, bodyRun: CommentBodyRun): Element {
  const run = doc.createElementNS(OOXML.W_NS, 'w:r');
  const style = bodyRun.style;
  if (style && (Object.values(style).some((value) => value !== undefined && value !== false) || style.smallCaps === false)) {
    const rPr = doc.createElementNS(OOXML.W_NS, 'w:rPr');
    if (style.styleId) {
      const rStyle = doc.createElementNS(OOXML.W_NS, 'w:rStyle');
      rStyle.setAttributeNS(OOXML.W_NS, 'w:val', style.styleId);
      rPr.appendChild(rStyle);
    }
    if (style.fontSizeHalfPoints !== undefined) {
      const size = doc.createElementNS(OOXML.W_NS, 'w:sz');
      size.setAttributeNS(OOXML.W_NS, 'w:val', String(style.fontSizeHalfPoints));
      rPr.appendChild(size);
    }
    if (style.bold) rPr.appendChild(doc.createElementNS(OOXML.W_NS, 'w:b'));
    if (style.italic) rPr.appendChild(doc.createElementNS(OOXML.W_NS, 'w:i'));
    if (style.smallCaps !== undefined) {
      // `false` is an explicit off over a character style that turns small caps on.
      const smallCaps = doc.createElementNS(OOXML.W_NS, 'w:smallCaps');
      if (!style.smallCaps) smallCaps.setAttributeNS(OOXML.W_NS, 'w:val', '0');
      rPr.appendChild(smallCaps);
    }
    if (style.underline) {
      const underline = doc.createElementNS(OOXML.W_NS, 'w:u');
      underline.setAttributeNS(OOXML.W_NS, 'w:val', 'single');
      rPr.appendChild(underline);
    }
    if (style.color) {
      const color = doc.createElementNS(OOXML.W_NS, 'w:color');
      color.setAttributeNS(OOXML.W_NS, 'w:val', style.color);
      rPr.appendChild(color);
    }
    if (style.highlight && style.highlight !== 'none') {
      const highlight = doc.createElementNS(OOXML.W_NS, 'w:highlight');
      highlight.setAttributeNS(OOXML.W_NS, 'w:val', style.highlight);
      rPr.appendChild(highlight);
    }
    run.appendChild(rPr);
  }
  const text = doc.createElementNS(OOXML.W_NS, 'w:t');
  if (bodyRun.text.startsWith(' ') || bodyRun.text.endsWith(' ')) text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  text.appendChild(doc.createTextNode(bodyRun.text));
  run.appendChild(text);
  return run;
}

/**
 * Insert the range markers and the reference run. Returns whether the range had
 * to grow, or an empty range to move, to an edge of a text-only content control.
 */
function insertCommentMarkers(
  documentXml: Document,
  paragraphEl: Element,
  commentId: number,
  start: number,
  end: number,
  ctx?: RevisionContext,
): boolean {
  const runs = getParagraphRuns(paragraphEl);

  const rangeStart = documentXml.createElementNS(OOXML.W_NS, 'w:commentRangeStart');
  rangeStart.setAttribute('w:id', String(commentId));

  const rangeEnd = documentXml.createElementNS(OOXML.W_NS, 'w:commentRangeEnd');
  rangeEnd.setAttribute('w:id', String(commentId));

  const refRun = createCommentReference(documentXml, commentId);
  const refAnchor = ctx ? createRevisionContainer(documentXml, 'ins', ctx) : refRun;
  if (ctx) {
    refAnchor.appendChild(refRun);
  }

  if (runs.length === 0) {
    paragraphEl.appendChild(rangeStart);
    paragraphEl.appendChild(rangeEnd);
    paragraphEl.appendChild(refAnchor);
    return false;
  }

  const mapping = mapOffsetsToRuns(runs, start, end);
  const { endRunIdx, endOffset } = mapping;
  let { startRunIdx, startOffset } = mapping;

  // A range that starts at the end of a run covers only later runs. Beside a
  // text-only control that decides on which side of its edge the marker goes.
  if (start < end && startOffset === runs[startRunIdx]!.text.length
    && [startRunIdx, startRunIdx + 1].some((idx) => findTextOnlyControlInParagraph(runs[idx]!.r))) {
    startRunIdx += 1;
    startOffset = 0;
  }
  const startEdge = textOnlyControlEdge(runs, startRunIdx, startOffset);
  const endEdge = textOnlyControlEdge(runs, endRunIdx, endOffset);

  // Collapsed range (start === end): insert both markers at the same boundary.
  // Splitting again here would create an empty <w:r> inside the marker pair —
  // replaceParagraphTextRange() avoids this by deleting the temporary run, which
  // we can't do for comments. Handle the boundary directly.
  if (startRunIdx === endRunIdx && startOffset === endOffset) {
    if (endEdge) {
      const reference = endEdge.textBefore ? endEdge.control.nextSibling : endEdge.control;
      for (const marker of [rangeStart, rangeEnd, refAnchor]) endEdge.control.parentNode!.insertBefore(marker, reference);
      return endEdge.textBefore && endEdge.textAfter;
    }
    insertCollapsedRangeMarkers(
      runs[startRunIdx]!,
      startOffset,
      rangeStart,
      rangeEnd,
      refAnchor,
    );
    return false;
  }

  // Split boundary runs at the exact visible-text offsets so the markers can sit
  // on true sub-paragraph boundaries instead of being snapped to whole-run edges.
  // Choreography mirrors replaceParagraphTextRange() in text.ts:404.
  let startRunEl: Element = runs[startRunIdx]!.r;
  let endRunEl: Element = runs[endRunIdx]!.r;

  // A text-only control stays whole: its edges, not its runs, take the markers.
  if (startEdge || endEdge) {
    if (startEdge) startRunEl = startEdge.control;
    else if (startOffset > 0) startRunEl = splitRunAtVisibleOffset(startRunEl, startOffset).right;
    if (endEdge) endRunEl = endEdge.control;
    else if (endOffset < runs[endRunIdx]!.text.length) endRunEl = splitRunAtVisibleOffset(endRunEl, endOffset).left;
  } else if (startRunIdx === endRunIdx) {
    const runLen = runs[startRunIdx]!.text.length;
    if (endOffset < runLen) {
      const { left } = splitRunAtVisibleOffset(startRunEl, endOffset);
      startRunEl = left;
      endRunEl = left;
    }
    if (startOffset > 0) {
      const { right } = splitRunAtVisibleOffset(startRunEl, startOffset);
      startRunEl = right;
      endRunEl = right;
    }
  } else {
    if (startOffset > 0) {
      const { right } = splitRunAtVisibleOffset(startRunEl, startOffset);
      startRunEl = right;
    }
    const endLen = runs[endRunIdx]!.text.length;
    if (endOffset < endLen) {
      const { left } = splitRunAtVisibleOffset(endRunEl, endOffset);
      endRunEl = left;
    }
  }

  // Insert relative to each run's parent so anchors inside w:hyperlink, w:ins,
  // w:del, w:sdtContent, etc. keep the markers inside the wrapper.
  const startParent = startRunEl.parentNode;
  const endParent = endRunEl.parentNode;
  if (!startParent || !endParent) {
    throw new Error('Split run has no parent');
  }

  startParent.insertBefore(rangeStart, startRunEl);
  endParent.insertBefore(rangeEnd, endRunEl.nextSibling);
  endParent.insertBefore(refAnchor, rangeEnd.nextSibling);
  return Boolean(startEdge?.textBefore || endEdge?.textAfter);
}

/**
 * The text-only control that holds a range edge, and whether the control has
 * visible text on either side of that edge.
 */
function textOnlyControlEdge(
  runs: TextRun[],
  runIdx: number,
  offset: number,
): { control: Element; textBefore: boolean; textAfter: boolean } | null {
  const control = findTextOnlyControlInParagraph(runs[runIdx]!.r);
  if (!control) return null;
  const isInControl = (run: TextRun | undefined) => run !== undefined && findTextOnlyControlInParagraph(run.r) === control;
  return {
    control,
    textBefore: offset > 0 || isInControl(runs[runIdx - 1]),
    textAfter: offset < runs[runIdx]!.text.length || isInControl(runs[runIdx + 1]),
  };
}

function mapOffsetsToRuns(
  runs: TextRun[],
  start: number,
  end: number,
): { startRunIdx: number; startOffset: number; endRunIdx: number; endOffset: number } {
  // Map visible-text offsets to (runIndex, offsetInRun). Caller validates that
  // 0 <= start <= end <= sum(runs[i].text.length).
  let pos = 0;
  let startRunIdx = -1;
  let endRunIdx = -1;
  let startOffset = 0;
  let endOffset = 0;
  for (let i = 0; i < runs.length; i++) {
    const len = runs[i]!.text.length;
    if (startRunIdx === -1 && start >= pos && start <= pos + len) {
      startRunIdx = i;
      startOffset = start - pos;
    }
    if (endRunIdx === -1 && end >= pos && end <= pos + len) {
      endRunIdx = i;
      endOffset = end - pos;
      break;
    }
    pos += len;
  }
  if (startRunIdx === -1 || endRunIdx === -1) {
    throw new Error(`Could not map offsets [${start}, ${end}) to runs`);
  }
  return { startRunIdx, startOffset, endRunIdx, endOffset };
}

function insertCollapsedRangeMarkers(
  run: TextRun,
  offsetInRun: number,
  rangeStart: Element,
  rangeEnd: Element,
  refAnchor: Element,
): void {
  const runEl = run.r;
  const parent = runEl.parentNode;
  if (!parent) throw new Error('Run has no parent');
  const runLen = run.text.length;

  if (offsetInRun === 0) {
    // Insert before the run.
    parent.insertBefore(rangeStart, runEl);
    parent.insertBefore(rangeEnd, runEl);
    parent.insertBefore(refAnchor, runEl);
    return;
  }
  if (offsetInRun === runLen) {
    // Insert after the run. Capture nextSibling once because insertBefore
    // shifts it (rangeStart would otherwise land last instead of first).
    const ref = runEl.nextSibling;
    parent.insertBefore(rangeStart, ref);
    parent.insertBefore(rangeEnd, ref);
    parent.insertBefore(refAnchor, ref);
    return;
  }
  // Mid-run: split once so the markers sit between the two halves.
  const { right } = splitRunAtVisibleOffset(runEl, offsetInRun);
  parent.insertBefore(rangeStart, right);
  parent.insertBefore(rangeEnd, right);
  parent.insertBefore(refAnchor, right);
}

async function linkReplyInCommentsExtended(
  zip: DocxZip,
  replyParaId: string,
  parentParaId: string,
): Promise<void> {
  const partPaths = await resolveDocxPartPaths(zip);
  const extXml = await zip.readText(partPaths.commentsExtended);
  const extDoc = parseXml(extXml);
  ensureCommentPartNamespaceAliases(extDoc);
  const root = extDoc.documentElement;

  const exEl = extDoc.createElementNS(OOXML.W15_NS, 'w15:commentEx');
  exEl.setAttributeNS(OOXML.W15_NS, 'w15:paraId', replyParaId);
  exEl.setAttributeNS(OOXML.W15_NS, 'w15:paraIdParent', parentParaId);
  exEl.setAttributeNS(OOXML.W15_NS, 'w15:done', '0');
  root.appendChild(exEl);

  zip.writeText(partPaths.commentsExtended, serializeXml(extDoc));
}

async function ensureCommentExEntry(
  zip: DocxZip,
  paraId: string,
): Promise<void> {
  const partPaths = await resolveDocxPartPaths(zip);
  const extXml = await zip.readText(partPaths.commentsExtended);
  const extDoc = parseXml(extXml);
  ensureCommentPartNamespaceAliases(extDoc);
  const root = extDoc.documentElement;

  // Check if entry already exists
  const existing = root.getElementsByTagNameNS(OOXML.W15_NS, 'commentEx');
  for (let i = 0; i < existing.length; i++) {
    const el = existing.item(i) as Element;
    const pid = getAttributeSafe(el, OOXML.W15_NS, 'paraId', 'w15', { bareFallback: false });
    if (pid === paraId) return; // Already present
  }

  const exEl = extDoc.createElementNS(OOXML.W15_NS, 'w15:commentEx');
  exEl.setAttributeNS(OOXML.W15_NS, 'w15:paraId', paraId);
  exEl.setAttributeNS(OOXML.W15_NS, 'w15:done', '0');
  root.appendChild(exEl);

  zip.writeText(partPaths.commentsExtended, serializeXml(extDoc));
}

async function ensureAuthorInPeople(zip: DocxZip, author: string): Promise<void> {
  const partPaths = await resolveDocxPartPaths(zip);
  const peopleXml = await zip.readText(partPaths.people);
  const peopleDoc = parseXml(peopleXml);
  ensureCommentPartNamespaceAliases(peopleDoc);
  const root = peopleDoc.documentElement;

  // Check if author already exists
  const persons = root.getElementsByTagNameNS(OOXML.W15_NS, 'person');
  for (let i = 0; i < persons.length; i++) {
    const el = persons.item(i) as Element;
    const name = getAttributeSafe(el, OOXML.W15_NS, 'author', 'w15', { bareFallback: false });
    if (name === author) return; // Already present
  }

  const personEl = peopleDoc.createElementNS(OOXML.W15_NS, 'w15:person');
  personEl.setAttributeNS(OOXML.W15_NS, 'w15:author', author);

  // Add a presenceInfo child (required by Word)
  const presenceInfo = peopleDoc.createElementNS(OOXML.W15_NS, 'w15:presenceInfo');
  presenceInfo.setAttributeNS(OOXML.W15_NS, 'w15:providerId', 'None');
  presenceInfo.setAttributeNS(OOXML.W15_NS, 'w15:userId', author);
  personEl.appendChild(presenceInfo);

  root.appendChild(personEl);
  zip.writeText(partPaths.people, serializeXml(peopleDoc));
}

// ── Comment reading ─────────────────────────────────────────────────────

export type Comment = {
  id: number;
  author: string;
  date: string;
  initials: string;
  text: string;
  paragraphs: CommentParagraph[];
  paragraphId: string | null;
  anchoredParagraphId: string | null;
  endParagraphId?: string | null;
  startRunIndex?: number;
  startCharOffset?: number;
  endRunIndex?: number;
  endCharOffset?: number;
  startTextOffset?: number;
  endTextOffset?: number;
  replies: Comment[];
  /**
   * Present only when commentsExtended.xml names a thread parent
   * (`w15:paraIdParent`) for this comment that could not be honored. The
   * comment is then returned at the top level (with any replies that did
   * attach to it still nested underneath) instead of being dropped.
   */
  unresolvedThreadParent?: UnresolvedCommentThreadParent;
};

/**
 * Why a comment's `w15:paraIdParent` link was not followed:
 * - `missing-parent`: no comment in comments.xml carries that paragraph ID.
 * - `self-parent`: the link names the comment's own paragraph ID.
 * - `cycle`: following parent links returns to this comment; the link of the
 *   cycle member that appears first in comments.xml is dropped to break it.
 */
export type UnresolvedCommentThreadParentReason = 'missing-parent' | 'self-parent' | 'cycle';

export type UnresolvedCommentThreadParent = {
  paraIdParent: string;
  reason: UnresolvedCommentThreadParentReason;
};

export type CommentParagraph = {
  text: string;
  tagged_text: string;
  style: string | null;
};

type CommentRangePoint = {
  paragraphId: string | null;
  runIndex?: number;
  charOffset?: number;
  textOffset?: number;
};

/**
 * Read all comments from a document, building a threaded tree.
 *
 * Root comments are returned at the top level; replies are nested under
 * their parent's `replies` array. Thread linkage is resolved via
 * commentsExtended.xml paraIdParent relationships.
 */
export async function getComments(
  zip: DocxZip,
  documentXml: Document,
  styles: StylesModel = parseStylesXml(null),
  theme: ThemeModel = parseThemeXml(null),
): Promise<Comment[]> {
  const partPaths = await resolveDocxPartPaths(zip);
  const commentsText = await zip.readTextOrNull(partPaths.comments);
  if (!commentsText) return [];

  const commentsDoc = parseXml(commentsText);
  const commentEls = commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment);
  if (commentEls.length === 0) return [];
  const rangeMetadata = resolveCommentRangeMetadata(documentXml);

  // Build a map of commentId → { paraId, Comment }
  const byParaId = new Map<string, Comment>();
  const byId = new Map<number, Comment>();

  for (let i = 0; i < commentEls.length; i++) {
    const el = commentEls.item(i) as Element;
    const idStr = getAttributeSafe(el, OOXML.W_NS, 'id', 'w', { bareFallback: false });
    const id = idStr ? parseInt(idStr, 10) : -1;
    if (id < 0) continue;

    const author = getAttributeSafe(el, OOXML.W_NS, 'author', 'w', { bareFallback: false }) ?? '';
    const date = getAttributeSafe(el, OOXML.W_NS, 'date', 'w', { bareFallback: false }) ?? '';
    const initials = getAttributeSafe(el, OOXML.W_NS, 'initials', 'w', { bareFallback: false }) ?? '';

    // Extract text from <w:t> elements, skipping the annotationRef mark
    const paragraphs = extractCommentParagraphs(el, styles, theme);
    const text = paragraphs.map((paragraph) => paragraph.text).join('\n');

    const paragraphId = getCommentElParaId(el);

    const startPoint = rangeMetadata.startById.get(id);
    const endPoint = rangeMetadata.endById.get(id);

    const comment: Comment = {
      id,
      author,
      date,
      initials,
      text,
      paragraphs,
      paragraphId,
      anchoredParagraphId: startPoint?.paragraphId ?? null,
      endParagraphId: endPoint?.paragraphId ?? startPoint?.paragraphId ?? null,
      startRunIndex: startPoint?.runIndex,
      startCharOffset: startPoint?.charOffset,
      endRunIndex: endPoint?.runIndex,
      endCharOffset: endPoint?.charOffset,
      startTextOffset: startPoint?.textOffset,
      endTextOffset: endPoint?.textOffset,
      replies: [],
    };

    byId.set(id, comment);
    if (paragraphId) byParaId.set(paragraphId, comment);
  }

  // Build the thread tree from commentsExtended.xml. Only links that resolve
  // to another comment without forming a cycle are followed; every other
  // comment surfaces at the top level so none is silently dropped (#1353).
  const extText = await zip.readTextOrNull(partPaths.commentsExtended);
  const links = resolveCommentThreadLinks(
    indexCommentThreadIdentities(commentEls).orderedParaIds,
    extText ? parseXml(extText) : null,
  );
  // Root suppression uses the comments that actually attached, so a comment
  // is never both omitted from the roots and missing from every reply list.
  const attached = new Set<Comment>();
  for (const [childParaId, parentParaId] of links.parentByChildParaId) {
    const child = byParaId.get(childParaId)!;
    byParaId.get(parentParaId)!.replies.push(child);
    attached.add(child);
  }
  for (const [childParaId, unresolved] of links.unresolvedByChildParaId) {
    byParaId.get(childParaId)!.unresolvedThreadParent = unresolved;
  }

  const roots: Comment[] = [];
  for (const comment of byId.values()) {
    if (!attached.has(comment)) roots.push(comment);
  }

  return roots;
}

function resolveCommentRangeMetadata(documentXml: Document): {
  startById: Map<number, CommentRangePoint>;
  endById: Map<number, CommentRangePoint>;
} {
  const startById = new Map<number, CommentRangePoint>();
  const endById = new Map<number, CommentRangePoint>();
  const root = documentXml.documentElement;
  if (!root) return { startById, endById };

  const paragraphList = root.getElementsByTagNameNS(OOXML.W_NS, W.p);
  for (let i = 0; i < paragraphList.length; i++) {
    resolveCommentRangeMetadataInParagraph(paragraphList.item(i) as Element, startById, endById);
  }

  return { startById, endById };
}

function resolveCommentRangeMetadataInParagraph(
  paragraph: Element,
  startById: Map<number, CommentRangePoint>,
  endById: Map<number, CommentRangePoint>,
): void {
  const index = buildParagraphIndex(paragraph);
  const paragraphId = getParagraphBookmarkId(paragraph);
  for (const marker of index.nodes.filter((node) => node.kind === 'comment-range-start')) {
    const id = getCommentMarkerId(marker.element);
    if (id == null || startById.has(id)) continue;
    startById.set(id, {
      paragraphId,
      textOffset: marker.visibleStart,
      ...resolveIndexedMarkerBoundary(index, marker, 'start'),
    });
  }
  for (const marker of index.nodes.filter((node) => node.kind === 'comment-range-end')) {
    const id = getCommentMarkerId(marker.element);
    if (id == null || endById.has(id)) continue;
    endById.set(id, {
      paragraphId,
      textOffset: marker.visibleStart,
      ...resolveIndexedMarkerBoundary(index, marker, 'end'),
    });
  }
}

function getCommentMarkerId(markerEl: Element): number | null {
  const idStr = getAttributeSafe(markerEl, OOXML.W_NS, 'id', 'w', { bareFallback: false });
  if (!idStr) return null;
  const id = parseInt(idStr, 10);
  return Number.isNaN(id) ? null : id;
}

function resolveIndexedMarkerBoundary(
  index: ParagraphIndex,
  marker: IndexedParagraphNode,
  boundary: 'start' | 'end',
): Pick<CommentRangePoint, 'runIndex' | 'charOffset'> {
  if (marker.runIndex !== null) return { runIndex: marker.runIndex, charOffset: marker.runVisibleOffset };
  if (index.runs.length === 0) return {};
  const before = [...index.runs].reverse().find((run) => run.structuralIndex < marker.structuralIndex);
  const after = index.runs.find((run) => run.structuralIndex > marker.structuralIndex);
  if (boundary === 'start' && after) return { runIndex: after.runIndex!, charOffset: 0 };
  if (before) return { runIndex: before.runIndex!, charOffset: before.visibleText.length };
  // At least one run exists, and a marker with no preceding run must sort
  // before the first run, so `after` is necessarily defined here.
  return { runIndex: after!.runIndex!, charOffset: 0 };
}

/**
 * Get a single comment by ID, searching the full tree including replies.
 */
export async function getComment(zip: DocxZip, documentXml: Document, commentId: number): Promise<Comment | null> {
  const all = await getComments(zip, documentXml);
  return findCommentById(all, commentId);
}

function findCommentById(comments: Comment[], id: number): Comment | null {
  for (const c of comments) {
    if (c.id === id) return c;
    const found = findCommentById(c.replies, id);
    if (found) return found;
  }
  return null;
}

// ── Comment deletion ─────────────────────────────────────────────────

/**
 * Delete a comment and all its descendants from the document.
 *
 * - Removes comment elements from comments.xml
 * - Removes commentEx entries from commentsExtended.xml (if present)
 * - Removes their commentRangeStart, commentRangeEnd, and commentReference
 *   from document.xml and from `storyPaths`, by default every note, header
 *   and footer (element-level; run removed only if empty)
 * - Transitive cascade: deleting any node also deletes all descendants
 *
 * The deletion is never tracked, also when a revision context is given. The
 * comment itself cannot be part of a tracked change, and Word cannot open a
 * document that keeps only its reference in a `w:del` (#2085). Rejecting all
 * changes does not bring the comment back.
 *
 * Returns the parts whose text had marks of the deleted comments.
 */
export async function deleteComment(
  documentXml: Document,
  zip: DocxZip,
  params: { commentId: number },
  _ctx?: RevisionContext,
  storyPaths?: readonly string[],
): Promise<string[]> {
  const { commentId } = params;
  const commentsText = await zip.readTextOrNull((await resolveDocxPartPaths(zip)).comments);
  if (!commentsText || !findCommentElementById(parseXml(commentsText), commentId)) {
    throw new Error(`Comment ID ${commentId} not found`);
  }
  const deleted = await deleteCommentDefinitions(zip, new Set([commentId]));
  const changed = await removeSideStoryCommentMarkers(zip, storyPaths ?? await enumerateSelectedRevisionStoryPartPaths(zip), deleted);
  if (removeCommentMarkers(documentXml, deleted) > 0) changed.unshift((await resolveDocxPartPaths(zip)).document);
  return changed;
}

/**
 * Remove the marks of comments from side stories: notes, headers and footers.
 * Returns the parts that had any. The glossary document has comments and ids
 * of its own, so it is left alone.
 */
export async function removeSideStoryCommentMarkers(
  zip: DocxZip,
  storyPaths: readonly string[],
  commentIds: ReadonlySet<number>,
): Promise<string[]> {
  const { glossary } = await resolveDocxPartPaths(zip);
  const changed: string[] = [];
  for (const partPath of storyPaths) {
    if (partPath === glossary) continue;
    const xml = await zip.readTextOrNull(partPath);
    if (!xml || !/commentRange|commentReference/u.test(xml)) continue;
    const story = parseXml(xml);
    if (removeCommentMarkers(story, commentIds) === 0) continue;
    zip.writeText(partPath, serializeXml(story));
    changed.push(partPath);
  }
  return changed;
}

/** The ids of the comments that the package holds. */
export async function readCommentIds(zip: DocxZip): Promise<Set<number>> {
  const xml = await zip.readTextOrNull((await resolveDocxPartPaths(zip)).comments);
  if (!xml) return new Set();
  return new Set(Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, W.comment))
    .map(getCommentMarkerId)
    .filter((id): id is number => id !== null));
}

/**
 * Delete the text and thread data of comments and of all their descendants.
 * A descendant in `keep` stays with its own replies, and becomes a comment of
 * its own when its parent goes. Returns the ids of the deleted comments. The
 * caller removes their marks from the stories.
 */
export async function deleteCommentDefinitions(
  zip: DocxZip,
  commentIds: ReadonlySet<number>,
  keep: ReadonlySet<number> = new Set(),
): Promise<Set<number>> {
  const partPaths = await resolveDocxPartPaths(zip);
  const commentsText = await zip.readTextOrNull(partPaths.comments);
  if (!commentsText) return new Set();
  const commentsDoc = parseXml(commentsText);

  // Identify comments exactly as getComments does, so the cascade follows the
  // tree get_comments shows even when packages repeat a w:id or a paraId.
  const allCommentEls = commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment);
  const identities = indexCommentThreadIdentities(allCommentEls);

  // Collect all IDs to delete: the targets + all transitive descendants
  const existing = new Set(Array.from(allCommentEls).map(getCommentMarkerId));
  const idsToDelete = new Set([...commentIds].filter((id) => existing.has(id)));
  if (idsToDelete.size === 0) return idsToDelete;
  const extText = await zip.readTextOrNull(partPaths.commentsExtended);
  const extDoc = extText ? parseXml(extText) : null;
  if (extDoc) {
    const { parentByChildParaId } = resolveCommentThreadLinks(identities.orderedParaIds, extDoc);
    const childrenById = new Map<number, number[]>();
    for (const [childPid, parentPid] of parentByChildParaId) {
      const childId = identities.ownerByParaId.get(childPid)!;
      const parentId = identities.ownerByParaId.get(parentPid)!;
      const arr = childrenById.get(parentId);
      if (arr) arr.push(childId);
      else childrenById.set(parentId, [childId]);
    }
    const queue = [...idsToDelete];
    while (queue.length > 0) {
      for (const childId of childrenById.get(queue.shift()!) ?? []) {
        if (!idsToDelete.has(childId) && !keep.has(childId)) {
          idsToDelete.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  // A deleted comment's commentEx row goes with it, unless a surviving comment
  // still carries the same paragraph ID. In that case the row's parent link
  // belonged to the deleted owner (the last element carrying the ID, as in
  // getComments), so it is dropped rather than handed to the survivor.
  const survivingParaIds = new Set<string>();
  const paraIdsToDelete = new Set<string>();
  const paraIdsToUnparent = new Set<string>();
  for (const { id, paraId } of identities.elements) {
    if (paraId && !idsToDelete.has(id)) survivingParaIds.add(paraId);
  }
  for (const { id, paraId } of identities.elements) {
    if (!paraId || !idsToDelete.has(id)) continue;
    if (!survivingParaIds.has(paraId)) paraIdsToDelete.add(paraId);
    else if (idsToDelete.has(identities.ownerByParaId.get(paraId)!)) paraIdsToUnparent.add(paraId);
  }

  // Rows that describe no comment at all but hang (transitively) off a deleted
  // comment are dead thread metadata; drop them with their parent.
  if (extDoc) {
    const exEls = extDoc.getElementsByTagNameNS(OOXML.W15_NS, 'commentEx');
    for (let grew = true; grew;) {
      grew = false;
      for (let i = 0; i < exEls.length; i++) {
        const ex = exEls.item(i) as Element;
        const childPid = getAttributeSafe(ex, OOXML.W15_NS, 'paraId', 'w15', { bareFallback: false });
        const parentPid = getAttributeSafe(ex, OOXML.W15_NS, 'paraIdParent', 'w15', { bareFallback: false });
        if (childPid && parentPid && !identities.ownerByParaId.has(childPid) && !paraIdsToDelete.has(childPid)
          && paraIdsToDelete.has(parentPid)) {
          paraIdsToDelete.add(childPid);
          grew = true;
        }
      }
    }
  }

  // 1. Remove comment elements from comments.xml
  const elsToRemove: Element[] = [];
  for (let i = 0; i < allCommentEls.length; i++) {
    const el = allCommentEls.item(i) as Element;
    const idStr = getAttributeSafe(el, OOXML.W_NS, 'id', 'w', { bareFallback: false });
    const id = idStr ? parseInt(idStr, 10) : -1;
    if (idsToDelete.has(id)) elsToRemove.push(el);
  }
  for (const el of elsToRemove) {
    el.parentNode?.removeChild(el);
  }
  zip.writeText(partPaths.comments, serializeXml(commentsDoc));

  // 2. Remove commentEx entries from commentsExtended.xml (if present)
  if (extDoc) {
    const exEls = extDoc.getElementsByTagNameNS(OOXML.W15_NS, 'commentEx');
    const exToRemove: Element[] = [];
    for (let i = 0; i < exEls.length; i++) {
      const ex = exEls.item(i) as Element;
      const pid = getAttributeSafe(ex, OOXML.W15_NS, 'paraId', 'w15', { bareFallback: false });
      const parentPid = getAttributeSafe(ex, OOXML.W15_NS, 'paraIdParent', 'w15', { bareFallback: false });
      if (pid && paraIdsToDelete.has(pid)) exToRemove.push(ex);
      else if (pid && (paraIdsToUnparent.has(pid) || (keep.size > 0 && parentPid && paraIdsToDelete.has(parentPid)))) {
        ex.removeAttributeNS(OOXML.W15_NS, 'paraIdParent');
      }
    }
    for (const ex of exToRemove) {
      ex.parentNode?.removeChild(ex);
    }
    zip.writeText(partPaths.commentsExtended, serializeXml(extDoc));
  }

  return idsToDelete;
}

function findCommentElementById(commentsDoc: Document, commentId: number): Element | null {
  const commentEls = commentsDoc.getElementsByTagNameNS(OOXML.W_NS, W.comment);
  for (let i = 0; i < commentEls.length; i++) {
    const el = commentEls.item(i) as Element;
    const idStr = getAttributeSafe(el, OOXML.W_NS, 'id', 'w', { bareFallback: false });
    if (idStr && parseInt(idStr, 10) === commentId) return el;
  }
  return null;
}

/**
 * [MS-DOCX] section 2.5.3.1 keys both commentEx.paraId and paraIdParent by
 * the associated comment's last paragraph. Older SafeDocX output placed the
 * ID only on the first paragraph; retain that fallback when the last has none.
 *
 * @see https://learn.microsoft.com/en-us/openspecs/office_standards/ms-docx/9660dacc-2ceb-4352-87d2-42ba1184f522
 * @see https://github.com/UseJunior/safe-docx/issues/1224
 */
function getCommentElParaId(commentEl: Element): string | null {
  const paras = commentEl.getElementsByTagNameNS(OOXML.W_NS, W.p);
  if (paras.length === 0) return null;
  const last = paras.item(paras.length - 1) as Element;
  const first = paras.item(0) as Element;
  return getAttributeSafe(last, OOXML.W14_NS, 'paraId', 'w14', { bareFallback: false })
    || getAttributeSafe(first, OOXML.W14_NS, 'paraId', 'w14', { bareFallback: false });
}

type CommentThreadIdentities = {
  /** Every comment element with a non-negative w:id, in comments.xml order. */
  elements: Array<{ id: number; paraId: string | null }>;
  /**
   * Paragraph IDs of the comments getComments lists: one per distinct w:id,
   * at that ID's first position but taken from its last element.
   */
  orderedParaIds: string[];
  /** Paragraph ID → w:id of the last element carrying it. */
  ownerByParaId: Map<string, number>;
};

/**
 * Mirror getComments' identity rules (byId / byParaId) for code that works on
 * raw comment elements, so malformed packages that repeat a w:id or a paraId
 * resolve to the same tree everywhere.
 */
function indexCommentThreadIdentities(commentEls: HTMLCollectionOf<Element>): CommentThreadIdentities {
  const elements: CommentThreadIdentities['elements'] = [];
  const paraIdById = new Map<number, string | null>();
  const ownerByParaId = new Map<string, number>();
  for (let i = 0; i < commentEls.length; i++) {
    const el = commentEls.item(i) as Element;
    const idStr = getAttributeSafe(el, OOXML.W_NS, 'id', 'w', { bareFallback: false });
    const id = idStr ? parseInt(idStr, 10) : -1;
    if (id < 0) continue;
    const paraId = getCommentElParaId(el);
    elements.push({ id, paraId });
    paraIdById.set(id, paraId);
    if (paraId) ownerByParaId.set(paraId, id);
  }
  const orderedParaIds = Array.from(paraIdById.values()).filter((paraId): paraId is string => paraId !== null);
  return { elements, orderedParaIds, ownerByParaId };
}

type CommentThreadLinks = {
  /** Honored child → parent paragraph-ID links, in commentsExtended.xml row order. */
  parentByChildParaId: Map<string, string>;
  /** Links that were present but not honored, keyed by the child paragraph ID. */
  unresolvedByChildParaId: Map<string, UnresolvedCommentThreadParent>;
};

/**
 * Resolve the reply graph in commentsExtended.xml into a forest over the
 * comments that exist in comments.xml. Shared by reading and cascade deletion
 * so both agree on which comments are replies of which.
 *
 * - The first `w15:commentEx` row that names a comment's paragraph ID together
 *   with a `w15:paraIdParent` decides its parent; later rows for the same ID
 *   are ignored, so each comment has at most one parent.
 * - A link whose parent is not a comment, or which names the comment itself,
 *   is not followed and is reported as unresolved.
 * - A cycle of links is broken by dropping the link of the member that
 *   appears first in `commentParaIds` (comments.xml order).
 *
 * The input is malformed relative to [MS-DOCX] section 2.5.3.1 whenever a link
 * is unresolved; the goal is to keep every comment visible, not to emulate
 * Word's undocumented handling of such packages.
 *
 * @see https://learn.microsoft.com/en-us/openspecs/office_standards/ms-docx/9660dacc-2ceb-4352-87d2-42ba1184f522
 * @see https://github.com/UseJunior/safe-docx/issues/1353
 */
function resolveCommentThreadLinks(commentParaIds: readonly string[], extDoc: Document | null): CommentThreadLinks {
  const parentByChildParaId = new Map<string, string>();
  const unresolvedByChildParaId = new Map<string, UnresolvedCommentThreadParent>();
  if (!extDoc) return { parentByChildParaId, unresolvedByChildParaId };

  const known = new Set(commentParaIds);
  const decided = new Set<string>();
  const exEls = extDoc.getElementsByTagNameNS(OOXML.W15_NS, 'commentEx');
  for (let i = 0; i < exEls.length; i++) {
    const ex = exEls.item(i) as Element;
    const childParaId = getAttributeSafe(ex, OOXML.W15_NS, 'paraId', 'w15', { bareFallback: false });
    const parentParaId = getAttributeSafe(ex, OOXML.W15_NS, 'paraIdParent', 'w15', { bareFallback: false });
    if (!childParaId || !parentParaId || !known.has(childParaId) || decided.has(childParaId)) continue;
    decided.add(childParaId);
    if (parentParaId === childParaId) {
      unresolvedByChildParaId.set(childParaId, { paraIdParent: parentParaId, reason: 'self-parent' });
    } else if (!known.has(parentParaId)) {
      unresolvedByChildParaId.set(childParaId, { paraIdParent: parentParaId, reason: 'missing-parent' });
    } else {
      parentByChildParaId.set(childParaId, parentParaId);
    }
  }

  // Every comment has at most one parent, so each walk up the parent chain
  // either reaches a root, reaches a comment already proven acyclic, or
  // re-enters the current walk (a cycle).
  const order = new Map(commentParaIds.map((paraId, index) => [paraId, index]));
  const settled = new Set<string>();
  for (const start of commentParaIds) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | undefined = start;
    while (current !== undefined && !settled.has(current) && !onPath.has(current)) {
      path.push(current);
      onPath.add(current);
      current = parentByChildParaId.get(current);
    }
    if (current !== undefined && onPath.has(current)) {
      const cycle = path.slice(path.indexOf(current));
      const breakAt = cycle.reduce((best, paraId) => (order.get(paraId)! < order.get(best)! ? paraId : best));
      unresolvedByChildParaId.set(breakAt, { paraIdParent: parentByChildParaId.get(breakAt)!, reason: 'cycle' });
      parentByChildParaId.delete(breakAt);
    }
    for (const paraId of path) settled.add(paraId);
  }

  return { parentByChildParaId, unresolvedByChildParaId };
}

/**
 * Remove the range markers and references of the given comments from a story.
 * Returns how many it found. The removal is never tracked: the comment is
 * gone, and Word cannot open a document with a mark of a missing comment
 * (#2085).
 */
export function removeCommentMarkers(story: Document, commentIds: ReadonlySet<number>): number {
  const marks = (name: string): Element[] => Array.from(story.getElementsByTagNameNS(OOXML.W_NS, name))
    .filter((el) => commentIds.has(getCommentMarkerId(el) ?? -1));
  const rangeMarks = [...marks(W.commentRangeStart), ...marks(W.commentRangeEnd)];
  const references = marks(W.commentReference);
  for (const el of rangeMarks) el.parentNode?.removeChild(el);

  for (const ref of references) {
    const run = ref.parentNode as Element | null;
    if (!run) continue;
    run.removeChild(ref);
    // Remove run only if it has no content after removing the reference
    if (getDirectContentElements(run).length === 0) {
      const runParent = run.parentNode as Element | null;
      runParent?.removeChild(run);
      // If the run lived inside a tracked-change wrapper (e.g., the comment
      // was added with ctx earlier and is now being deleted without ctx),
      // the wrapper is left orphaned with no content. Clean it up.
      if (runParent && isW(runParent, 'ins') && !hasElementChildren(runParent)) {
        runParent.parentNode?.removeChild(runParent);
      } else if (runParent && isW(runParent, 'del') && !hasElementChildren(runParent)) {
        runParent.parentNode?.removeChild(runParent);
      }
    }
  }
  return rangeMarks.length + references.length;
}

function hasElementChildren(element: Element): boolean {
  return Array.from(element.childNodes).some((child) => child.nodeType === 1);
}

function extractCommentParagraphs(commentEl: Element, styles: StylesModel, theme: ThemeModel): CommentParagraph[] {
  const paragraphs = commentEl.getElementsByTagNameNS(OOXML.W_NS, W.p);
  const result: CommentParagraph[] = [];
  for (let pi = 0; pi < paragraphs.length; pi++) {
    const paragraph = paragraphs.item(pi) as Element;
    const pPr = getFirstChild(paragraph, OOXML.W_NS, W.pPr);
    const pStyle = pPr ? getFirstChild(pPr, OOXML.W_NS, W.pStyle) : null;
    const style = pStyle ? getAttributeSafe(pStyle, OOXML.W_NS, 'val', 'w') : null;
    const annotated: AnnotatedRun[] = [];
    const runs = paragraph.getElementsByTagNameNS(OOXML.W_NS, W.r);
    for (let ri = 0; ri < runs.length; ri++) {
      const run = runs.item(ri) as Element;
      if (isMarkRun(run, W.annotationRef)) continue;
      const text = plainRunText(run);
      if (!text) continue;
      const formatting = extractAnnotationRunFormatting({
        run,
        paragraphPPr: pPr,
        paragraphStyleId: style,
        styles,
        theme,
      });
      annotated.push({ text, formatting, hyperlinkUrl: null, charCount: text.length, isHeaderRun: false });
    }
    const tagged_text = mergeAdjacentTags(emitFormattingTags({
      runs: annotated,
      baseline: { bold: false, italic: false, underline: false, suppressed: false },
      fontBaseline: { modalColor: null, colorSuppressed: false, modalFontSizePt: 0, fontSizeSuppressed: true, modalFontName: '', fontNameSuppressed: true },
      formattingMode: 'full',
    }));
    result.push({ text: annotated.map((run) => run.text).join(''), tagged_text, style });
  }
  return result;
}

/** The ids of the comments that stories refer to, and of those with a reference in a tracked deletion. */
export type CommentReferenceIds = { all: Set<number>; deleted: Set<number> };

/** Add the ids of the comments that a story refers to. */
export function collectCommentReferenceIds(
  story: Document,
  ids: CommentReferenceIds = { all: new Set(), deleted: new Set() },
): CommentReferenceIds {
  for (const reference of Array.from(story.getElementsByTagNameNS(OOXML.W_NS, W.commentReference))) {
    const id = getCommentMarkerId(reference);
    if (id === null) continue;
    ids.all.add(id);
    let node = reference.parentNode as Element | null;
    while (node && node.nodeType === 1 && !isW(node, 'del')) node = node.parentNode as Element | null;
    if (node?.nodeType === 1) ids.deleted.add(id);
  }
  return ids;
}
