import { collectRevisionFidelityParts } from './revision_fidelity.js';
import { createHash } from '../runtime/hash.js';
import { DocxZip, ZIP_EPOCH } from './zip.js';
import {
  readDocumentProperties,
  setDocumentProperties,
  type DocumentProperties,
  type DocumentPropertiesMutation,
  type DocumentPropertiesMutationResult,
} from './document_properties.js';
import { attributeXmlParseError, parseXml, serializeXml } from './xml.js';
import { auditSectPr } from './sectPrAudit.js';
import {
  resolveSectionHeaderFooters,
  readEvenAndOddHeaders,
  setHeaderFooter as setHeaderFooterImpl,
  type SectionHeaderFooters,
  type SetHeaderFooterMutation,
  type SetHeaderFooterResult,
} from './header_footer.js';
import { maybeCaptureEmittedDocumentXml } from './schema-corpus-capture.js';
import { SafeDocxError } from './errors.js';
import { OOXML, W } from './namespaces.js';
import { assertTransitionalWordprocessingML } from './conformance.js';
import { createWmlElement, isW, getDirectChildrenByName } from './dom-helpers.js';
import {
  findParagraphByBookmarkId,
  insertParagraphBookmarks,
  cleanupInternalBookmarks,
  collectBookmarkReservation,
  getParagraphBookmarkId,
  getW14ParaId,
  insertSingleParagraphBookmark,
  isSessionBookmarkName,
  type BookmarkReservation,
} from './bookmarks.js';
import { assertOutsideDataBoundControl } from './bound_content_control.js';
import { assertParagraphAcceptsReference } from './text_only_control.js';
import { deleteWholeParagraphs } from './paragraph_deletion.js';
import { formatParagraphTextRange, getParagraphRuns, getParagraphText, replaceParagraphTextRange, type ReplacementControls, type ReplacementPart, type TextRangeRunFormat } from './text.js';
import {
  createRevisionContainer,
  type RevisionContext,
} from '../revisions/emit.js';
import { buildNodesForDocumentView, collectViewParagraphs, type DocumentStyles, type DocumentViewNode } from './document_view.js';
import { serializeToMarkdown, type SerializeMarkdownOptions } from './serialize_markdown.js';
import { serializeToHtml, type SerializeHtmlOptions } from './serialize_html.js';
import { serializeToPlainText, type SerializePlainTextOptions } from './serialize_plaintext.js';
import type { FormattingMode } from './formatting_tags.js';
import { parseStylesXml, parseThemeXml, type StylesModel } from './styles.js';
import { parseNumberingXml, type NumberingModel } from './numbering.js';
import { resolveParagraphNumbering } from './paragraph_list_numbering.js';
import { removeEmptyParagraphMarkProperties } from './paragraph_merge_formatting.js';
import {
  getDirectParagraphNumbering,
  setDirectParagraphNumbering,
  type DirectParagraphNumbering,
  type ParagraphNumberingMutation,
  type ParagraphNumberingMutationResult,
} from './paragraph_numbering.js';
import {
  getDocumentSections,
  insertSectionBreak,
  setSectionPageNumberStart,
  updateSectionProperties,
  type DocumentSection,
  type InsertSectionBreakMutation,
  type InsertSectionBreakResult,
  type SectionPageNumberMutation,
  type SectionPageNumberMutationResult,
  type SectionPropertiesMutation,
  type SectionPropertiesMutationResult,
} from './sections.js';
import { findUniqueSubstringMatch } from './matching.js';
import { parseDocumentRels, relationshipPartPath, type RelsMap } from './relationships.js';
import { CONVENTIONAL_DOCX_PART_PATHS, resolveDocxPartPaths, type DocxPartPaths } from './part-paths.js';
import {
  setParagraphSpacing,
  setParagraphProperties,
  setTableCellPadding,
  setTableRowHeight,
  type ParagraphSpacingMutation,
  type ParagraphSpacingMutationResult,
  type ParagraphPropertiesMutation,
  type ParagraphPropertiesMutationResult,
  type TableCellPaddingMutation,
  type TableCellPaddingMutationResult,
  type TableRowHeightMutation,
  type TableRowHeightMutationResult,
} from './layout.js';
import {
  extractTables,
  type ExtractTablesOptions,
  type ExtractTablesResult,
} from './tables.js';
import { mergeRuns, type MergeRunsOptions, type MergeRunsResult } from './merge_runs.js';
import { restoreUntouchedBlocks } from './minimal_save.js';
import { simplifyRedlines } from './simplify_redlines.js';
import { preventDoubleElevation } from './prevent_double_elevation.js';
import { validateDocument, type ValidateDocumentResult } from './validate_document.js';
import {
  validateAiRevisions as validateAiRevisionsImpl,
  type AiRevisionValidationTouchedContext,
  type ValidateAiRevisionsResult,
} from './validate_ai_revisions.js';
import {
  enumerateSelectedHeaderFooterPartPaths,
  revisionStoryPartPathsFor,
  getSidePartRevisionSeedDocs,
} from '../revisions/parts.js';
import { acceptChanges as acceptChangesImpl, type AcceptChangesResult } from './accept_changes.js';
import { rejectChanges as rejectChangesImpl, type RejectChangesResult } from './reject_changes.js';
import { acceptStylePropertyChanges, rejectStylePropertyChanges } from './style_revisions.js';
import { acceptNumberingPropertyChanges, rejectNumberingPropertyChanges } from './numbering_revisions.js';
import {
  collectRevisionElements,
  resolveSelectedIds,
  matchedSelectedIds,
  detectAmbiguousOverlaps,
  selectedIdFilter,
  AmbiguousRevisionOverlapError,
  type AiEditSelector,
  type AiRevisionOverlap,
} from './accept_ai_edits.js';
import { revisionElementId } from './accept_changes.js';
import { TRACKED_CHANGE_ELEMENT_NAME_SET } from '../revisions/vocabulary.js';
import {
  insertTableRow as insertTableRowImpl,
  deleteTableRow as deleteTableRowImpl,
  type InsertTableRowParams,
  type InsertTableRowResult,
  type DeleteTableRowParams,
  type DeleteTableRowResult,
} from './table_rows.js';
import {
  insertTableColumn as insertTableColumnImpl,
  deleteTableColumn as deleteTableColumnImpl,
  type InsertTableColumnParams,
  type InsertTableColumnResult,
  type DeleteTableColumnParams,
  type DeleteTableColumnResult,
} from './table_columns.js';
import {
  splitTableCell as splitTableCellImpl,
  absorbTableCell as absorbTableCellImpl,
  type SplitTableCellParams,
  type SplitTableCellResult,
  type AbsorbTableCellParams,
  type AbsorbTableCellResult,
} from './table_cells.js';
import {
  bootstrapCommentParts,
  addComment as addCommentImpl,
  addCommentReply as addCommentReplyImpl,
  getComments as getCommentsImpl,
  getComment as getCommentImpl,
  deleteComment as deleteCommentImpl,
  deleteCommentDefinitions,
  collectCommentReferenceIds,
  removeCommentMarkers,
  removeSideStoryCommentMarkers,
  readCommentIds,
  type CommentReferenceIds,
  updateCommentBody as updateCommentBodyImpl,
  type AddCommentResult,
  type AddCommentReplyResult,
  type Comment,
} from './comments.js';
import {
  bootstrapFootnoteParts,
  getFootnotes as getFootnotesImpl,
  getFootnote as getFootnoteImpl,
  addFootnote as addFootnoteImpl,
  updateFootnoteText as updateFootnoteTextImpl,
  deleteFootnote as deleteFootnoteImpl,
  findFootnoteById,
  isReservedFootnote,
  type Footnote,
  type AddFootnoteResult,
  type FootnoteNotePresentation,
} from './footnotes.js';

export type ConvertCommentsToFootnotesOptions = {
  commentIds?: number[];
  flattenThreads?: boolean;
  presentation?: FootnoteNotePresentation;
};

export type ConvertedCommentFootnote = {
  commentId: number;
  footnoteId: number;
  paragraphId: string;
  flattenedReplies: number;
};

export type ConvertCommentsToFootnotesReport = {
  selected: number;
  converted: ConvertedCommentFootnote[];
  before: { comments: number; footnotes: number };
  after: { comments: number; footnotes: number };
  lossy: boolean;
};

export type NormalizationResult = {
  runsMerged: number;
  proofErrRemoved: number;
  wrappersConsolidated: number;
  doubleElevationsFixed: number;
};

function emptyAcceptChangesResult(): AcceptChangesResult {
  return {
    insertionsAccepted: 0,
    deletionsAccepted: 0,
    movesResolved: 0,
    propertyChangesResolved: 0,
    unresolvedRowRevisions: 0,
  };
}

function hasAcceptedChanges(result: AcceptChangesResult): boolean {
  return (
    result.insertionsAccepted > 0 ||
    result.deletionsAccepted > 0 ||
    result.movesResolved > 0 ||
    result.propertyChangesResolved > 0
  );
}

function addAcceptChangesResult(total: AcceptChangesResult, result: AcceptChangesResult): void {
  total.insertionsAccepted += result.insertionsAccepted;
  total.deletionsAccepted += result.deletionsAccepted;
  total.movesResolved += result.movesResolved;
  total.propertyChangesResolved += result.propertyChangesResolved;
  total.unresolvedRowRevisions += result.unresolvedRowRevisions;
}

function emptyRejectChangesResult(): RejectChangesResult {
  return {
    insertionsRemoved: 0,
    deletionsRestored: 0,
    movesReverted: 0,
    propertyChangesReverted: 0,
    unresolvedRowRevisions: 0,
  };
}

function hasRejectedChanges(result: RejectChangesResult): boolean {
  return (
    result.insertionsRemoved > 0 ||
    result.deletionsRestored > 0 ||
    result.movesReverted > 0 ||
    result.propertyChangesReverted > 0
  );
}

function addRejectChangesResult(total: RejectChangesResult, result: RejectChangesResult): void {
  total.insertionsRemoved += result.insertionsRemoved;
  total.deletionsRestored += result.deletionsRestored;
  total.movesReverted += result.movesReverted;
  total.propertyChangesReverted += result.propertyChangesReverted;
  total.unresolvedRowRevisions += result.unresolvedRowRevisions;
}

function parseWId(el: Element): number | null {
  const idStr = el.getAttributeNS(OOXML.W_NS, 'id') ?? el.getAttribute('w:id');
  if (!idStr) return null;
  const n = parseInt(idStr, 10);
  return Number.isNaN(n) ? null : n;
}

type NoteKind = 'footnote' | 'endnote';

function collectNoteRefIds(doc: Document | Element, kind: NoteKind): Set<number> {
  const ids = new Set<number>();
  const refs = doc.getElementsByTagNameNS(OOXML.W_NS, `${kind}Reference`);
  for (let i = 0; i < refs.length; i++) {
    const id = parseWId(refs.item(i) as Element);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/**
 * True iff a footnote or endnote contains a tracked-change element whose id is not in
 * `selectedIds` — a foreign revision that a selective sweep must not delete.
 */
function noteHasForeignRevision(note: Element, selectedIds: Set<string>): boolean {
  const els = note.getElementsByTagNameNS(OOXML.W_NS, '*');
  for (let i = 0; i < els.length; i++) {
    const el = els.item(i) as Element;
    if (!TRACKED_CHANGE_ELEMENT_NAME_SET.has(el.localName)) continue;
    const id = revisionElementId(el);
    if (id == null || !selectedIds.has(id)) return true;
  }
  return false;
}

/**
 * Removes the footnotes or endnotes whose last body reference an accept/reject
 * sweep took out: `refIdsBefore` were referenced before the sweep,
 * `documentXml` is the body after it. A note that already had no reference
 * stays (#2002).
 *
 * Special notes (separator, continuation separator, continuation notice) are
 * referenced from settings `w:footnotePr` and `w:endnotePr`, so they are never
 * orphans.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.9
 * @see #1489
 */
function pruneOrphanedNotes(
  notesDoc: Document,
  kind: NoteKind,
  refIdsBefore: Set<number>,
  documentXml: Document,
  protectForeign?: Set<string>,
): number {
  const refIdsAfter = collectNoteRefIds(documentXml, kind);
  let pruned = 0;
  for (const note of Array.from(notesDoc.getElementsByTagNameNS(OOXML.W_NS, kind))) {
    const typ = note.getAttributeNS(OOXML.W_NS, 'type') ?? note.getAttribute('w:type');
    if (typ && typ !== 'normal') continue;
    const id = parseWId(note);
    if (id === null || !refIdsBefore.has(id) || refIdsAfter.has(id)) continue;
    // Selective mode: never delete a note that still carries a foreign revision
    // (the mixed-author byte-identical invariant, #123/#125). Leaving an
    // unreferenced note is package hygiene at worst, not data loss.
    if (protectForeign && noteHasForeignRevision(note, protectForeign)) continue;
    note.parentNode?.removeChild(note);
    pruned++;
  }
  return pruned;
}

export type ParagraphRef = {
  id: string; // _bk_###
  text: string;
};

export type StoryParagraphTableContext = {
  inTableCell: boolean;
  verticalMergeContinuation: boolean;
  directCellParagraphs: number;
  isTrailingDirectCellParagraph: boolean;
};

function prevElementSibling(node: Node | null): Element | null {
  let cur: Node | null = node?.previousSibling ?? null;
  while (cur) {
    if (cur.nodeType === 1) return cur as Element;
    cur = cur.previousSibling;
  }
  return null;
}

function nextElementSibling(node: Node | null): Element | null {
  let cur: Node | null = node?.nextSibling ?? null;
  while (cur) {
    if (cur.nodeType === 1) return cur as Element;
    cur = cur.nextSibling;
  }
  return null;
}

function nearestWordAncestor(element: Element, localName: string): Element | null {
  for (let current = element.parentElement; current; current = current.parentElement) {
    if (isW(current, localName)) return current;
  }
  return null;
}

/**
 * Classify the physical table-cell constraints around a story paragraph.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.66
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.84
 * @see https://github.com/UseJunior/safe-docx/issues/998
 */
function storyParagraphTableContext(paragraph: Element): StoryParagraphTableContext {
  const cell = nearestWordAncestor(paragraph, W.tc);
  if (!cell) {
    return {
      inTableCell: false,
      verticalMergeContinuation: false,
      directCellParagraphs: 0,
      isTrailingDirectCellParagraph: false,
    };
  }
  const directParagraphs = getDirectChildrenByName(cell, W.p);
  const cellProperties = getDirectChildrenByName(cell, W.tcPr)[0];
  const verticalMerge = cellProperties
    ? getDirectChildrenByName(cellProperties, 'vMerge')[0]
    : undefined;
  const mergeValue = verticalMerge?.getAttributeNS(OOXML.W_NS, 'val')
    ?? verticalMerge?.getAttribute('w:val')
    ?? verticalMerge?.getAttribute('val');
  return {
    inTableCell: true,
    verticalMergeContinuation: Boolean(verticalMerge && (!mergeValue || mergeValue === 'continue')),
    directCellParagraphs: directParagraphs.length,
    isTrailingDirectCellParagraph: directParagraphs.at(-1) === paragraph,
  };
}

function collectNamedBookmarkIds(doc: Document): Set<string> {
  const ids = new Set<string>();
  const starts = doc.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkStart);
  for (let i = 0; i < starts.length; i++) {
    const start = starts.item(i);
    const name = start?.getAttributeNS(OOXML.W_NS, 'name') ?? start?.getAttribute('w:name');
    const id = start?.getAttributeNS(OOXML.W_NS, 'id') ?? start?.getAttribute('w:id');
    if (name && id) ids.add(id);
  }
  return ids;
}

/** The document body, which an edit addresses when it names no part. */
export type BodyPart = { kind: 'body' };
/** One header or footer, by package path, or one footnote, by its id. */
export type StoredPart = { kind: 'headerFooter'; partPath: string } | { kind: 'footnote'; noteId: number };
/** The part of the document that an edit addresses (#1960). */
export type DocumentPart = BodyPart | StoredPart;

/** The parsed XML of an addressed part. `note` limits the edit to one footnote. */
type PartScope = { doc: Document; name: string | null; note: Element | null };

export type ReplaceTextParams = ReplacementControls & { targetParagraphId: string; findText: string; replaceText: string | ReplacementPart[] };
export type ReplaceTextAtRangeParams = ReplacementControls & { targetParagraphId: string; start: number; end: number; replaceText: string | ReplacementPart[] };
export type FormatTextAtRangeParams = { targetParagraphId: string; start: number; end: number; format: TextRangeRunFormat };
export type InsertParagraphParams = {
  positionalAnchorNodeId: string;
  relativePosition: 'BEFORE' | 'AFTER';
  newText: string;
  newParagraphId?: string;
  styleSourceId?: string;
  /** Unique visible text in the formatting source whose run properties are cloned. */
  runStyleSourceText?: string;
};
export type InsertParagraphResult = { newParagraphId: string; newParagraphIds: string[]; styleSourceFallback?: boolean };

function findInScope(scope: PartScope, paragraphId: string): Element | null {
  const paragraph = findParagraphByBookmarkId(scope.doc, paragraphId);
  if (!scope.note) return paragraph;
  let node: Node | null = paragraph;
  while (node && node !== scope.note) node = node.parentNode;
  return node ? paragraph : null;
}

function requireInScope(scope: PartScope, paragraphId: string, what = 'Paragraph'): Element {
  const paragraph = findInScope(scope, paragraphId);
  if (!paragraph) throw new Error(`${what} not found${scope.name ? ` in ${scope.name}` : ''}: ${paragraphId}`);
  if (scope.name) assertCellIsShown(paragraph);
  return paragraph;
}

/** The footnote numbers in an element that Accept All keeps. */
const noteMarks = (element: Element): number => Array.from(element.getElementsByTagNameNS(OOXML.W_NS, 'footnoteRef'))
  .filter((mark) => !nearestWordAncestor(mark, 'del') && !nearestWordAncestor(mark, 'moveFrom')).length;
/** Whether an element holds a footnote number, also one that a tracked deletion holds and Reject All restores. */
const holdsNoteMark = (element: Element): boolean => element.getElementsByTagNameNS(OOXML.W_NS, 'footnoteRef').length > 0;

/** Word shows nothing of a cell that continues a vertical merge, so an edit there would go unseen. */
function assertCellIsShown(paragraph: Element): void {
  for (let node: Element | null = paragraph; node; node = nearestWordAncestor(node, W.tc)) {
    if (storyParagraphTableContext(node).verticalMergeContinuation) {
      throw new SafeDocxError('UNSUPPORTED_EDIT', 'The paragraph is in a table cell that continues a vertical merge, which Word does not show.',
        'Edit the first cell of the merge instead.');
    }
  }
}

/** Remove the id that SafeDocx gave a paragraph, once the paragraph is gone. */
function removeSessionBookmark(doc: Document, name: string): void {
  if (!isSessionBookmarkName(name)) return;
  const attribute = (element: Element, local: string) =>
    element.getAttributeNS(OOXML.W_NS, local) ?? element.getAttribute(`w:${local}`);
  const start = Array.from(doc.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkStart)).find((item) => attribute(item, 'name') === name);
  if (!start) return;
  const end = Array.from(doc.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkEnd)).find((item) => attribute(item, 'id') === attribute(start, 'id'));
  start.parentNode?.removeChild(start);
  end?.parentNode?.removeChild(end);
}

export class DocxDocument {
  /**
   * Notify the document after mutating an exposed DOM element. Built-in edits
   * notify automatically. Versions cover body, selected stories, and package
   * parts; they are local to this instance, not a count of tool calls.
   */
  markMutated(): void {
    this.mutationVersion += 1;
    this.documentViewCache = null;
  }

  /** Read the mutation history without changing cache validity or the version. */
  getMutationVersion(): number {
    return this.mutationVersion;
  }

  private zip: DocxZip;
  /**
   * Package part names resolved through relationships at load (#1645): the
   * main document, styles, numbering, notes, comments and other parts are
   * read and written here, never at assumed fixed paths.
   */
  private partPaths: DocxPartPaths;
  private documentXml: Document;
  private stylesXml: Document | null;
  private themeXml: Document | null;
  private numberingXml: Document | null;
  private footnotesXml: Document | null;
  private relsMap: RelsMap;
  private mutationVersion = 0;
  private documentViewCache: { version: number; includeSemanticTags: boolean; showFormatting: boolean; formattingMode: FormattingMode; nodes: DocumentViewNode[]; styles: DocumentStyles } | null;
  private paragraphBookmarkReservation: BookmarkReservation | undefined;
  /**
   * Raw document.xml text as loaded, before normalize()/edits mutate the DOM.
   * Reference for minimal re-serialization in toBuffer(); null for instances
   * not created via load().
   */
  private originalDocumentXmlText: string | null;
  /**
   * Header/footer part text before safe-docx first wrote paragraph bookmarks
   * into it. A clean export removes those bookmarks and restores the original
   * bytes of a part no edit changed.
   */
  private storyOriginalTexts = new Map<string, string>();
  private lastPartEdit: Promise<unknown> = Promise.resolve();
  /** Header/footer relationships setHeaderFooter created in this session. */
  private createdHeaderFooterRelationshipIds = new Set<string>();

  private constructor(zip: DocxZip, documentXml: Document, stylesXml: Document | null, themeXml: Document | null, numberingXml: Document | null, footnotesXml: Document | null, relsMap: RelsMap, originalDocumentXmlText: string | null = null, partPaths: DocxPartPaths = CONVENTIONAL_DOCX_PART_PATHS) {
    this.zip = zip;
    this.partPaths = partPaths;
    this.documentXml = documentXml;
    this.stylesXml = stylesXml;
    this.themeXml = themeXml;
    this.numberingXml = numberingXml;
    this.footnotesXml = footnotesXml;
    this.relsMap = relsMap;
    this.documentViewCache = null;
    this.paragraphBookmarkReservation = undefined;
    this.originalDocumentXmlText = originalDocumentXmlText;
  }

  static async load(buffer: Uint8Array): Promise<DocxDocument> {
    try {
      return await DocxDocument.loadUnattributed(buffer as Buffer);
    } catch (error) {
      // Name the offending part when a parse failure surfaced from a helper
      // that only held the part's text (#1024).
      throw await attributeXmlParseError(error, buffer as Buffer);
    }
  }

  /**
   * Fork an editing candidate without reopening the package. In particular the
   * original source text remains the minimal-reserialization baseline, and
   * bookmark reservations survive even when their blocks have been removed.
   */
  fork(): DocxDocument {
    const clone = (doc: Document | null): Document | null => doc ? doc.cloneNode(true) as Document : null;
    const fork = new DocxDocument(
      this.zip.fork(), clone(this.documentXml)!, clone(this.stylesXml), clone(this.themeXml),
      clone(this.numberingXml), clone(this.footnotesXml), new Map(this.relsMap), this.originalDocumentXmlText, this.partPaths,
    );
    fork.mutationVersion = this.mutationVersion;
    fork.storyOriginalTexts = new Map(this.storyOriginalTexts);
    fork.createdHeaderFooterRelationshipIds = new Set(this.createdHeaderFooterRelationshipIds);
    if (this.paragraphBookmarkReservation) {
      fork.paragraphBookmarkReservation = {
        usedNames: new Set(this.paragraphBookmarkReservation.usedNames),
        nextNumericId: this.paragraphBookmarkReservation.nextNumericId,
      };
    }
    return fork;
  }

  /**
   * Deterministic internal editing state for mutation comparison. Candidates
   * may contain malformed input being validated/refused; they are not emitted
   * artifacts. Actual exports continue through toBuffer and its schema capture.
   */
  async getMutationSnapshot(): Promise<Buffer> {
    return this.zip.toBuffer({
      fileDate: ZIP_EPOCH,
      textOverrides: { [this.partPaths.document]: serializeXml(this.documentXml) },
    });
  }

  /** Current XML views for non-publishing revision-fidelity validation. */
  async getRevisionFidelityParts(): Promise<Readonly<Record<string, string>>> {
    const liveParts: Record<string, string> = { [this.partPaths.document]: serializeXml(this.documentXml),
      ...(this.footnotesXml ? { [this.partPaths.footnotes]: serializeXml(this.footnotesXml) } : {}) };
    const parts = await collectRevisionFidelityParts({
      listFiles: () => [...new Set([...this.zip.listFiles(), ...Object.keys(liveParts)])],
      getFile: path => Promise.resolve(liveParts[path] ?? this.zip.readTextOrNull(path)),
      getFileBuffer: path => this.zip.readBytes(path),
    });
    return parts;
  }

  private static async loadUnattributed(buffer: Buffer): Promise<DocxDocument> {
    const zip = await DocxZip.load(buffer);
    // Every part is located through the package and main-document
    // relationships, falling back to the conventional names (#1645).
    const partPaths = await resolveDocxPartPaths(zip);
    const xml = await zip.readText(partPaths.document);
    const doc = parseXml(xml, { partName: partPaths.document });
    // Refuse WML Strict packages here, before any Transitional-only lookup
    // could read them as empty (#1025).
    assertTransitionalWordprocessingML(doc);

    // Optional parts used for fidelity: list labels + style fingerprints.
    const stylesText = await zip.readTextOrNull(partPaths.styles);
    const themeText = await zip.readTextOrNull(partPaths.theme);
    const numberingText = await zip.readTextOrNull(partPaths.numbering);
    const stylesXml = stylesText ? parseXml(stylesText, { partName: partPaths.styles }) : null;
    const themeXml = themeText ? parseXml(themeText, { partName: partPaths.theme }) : null;
    const numberingXml = numberingText ? parseXml(numberingText, { partName: partPaths.numbering }) : null;

    // Load footnotes for [^N] marker rendering in document view.
    const footnotesText = await zip.keepText(partPaths.footnotes);
    await zip.keepText(partPaths.endnotes);
    const footnotesXml = footnotesText ? parseXml(footnotesText, { partName: partPaths.footnotes }) : null;

    // Load document relationships for hyperlink resolution.
    const relsText = await zip.readTextOrNull(partPaths.documentRels);
    const relsMap = relsText
      ? parseDocumentRels(parseXml(relsText, { partName: partPaths.documentRels }))
      : new Map<string, string>();

    const document = new DocxDocument(zip, doc, stylesXml, themeXml, numberingXml, footnotesXml, relsMap, xml, partPaths);
    const storyDocuments: Document[] = [];
    for (const partPath of await enumerateSelectedHeaderFooterPartPaths(zip)) {
      const storyXml = await zip.readTextOrNull(partPath);
      if (storyXml) storyDocuments.push(parseXml(storyXml, { partName: partPath }));
    }
    document.paragraphBookmarkReservation = collectBookmarkReservation([doc, ...storyDocuments]);
    return document;
  }

  getParagraphs(): Element[] {
    const body = this.documentXml.getElementsByTagNameNS(OOXML.W_NS, W.body).item(0);
    if (!body) return [];
    return Array.from(body.getElementsByTagNameNS(OOXML.W_NS, W.p));
  }

  getParagraphElementById(bookmarkId: string): Element | null {
    return findParagraphByBookmarkId(this.documentXml, bookmarkId);
  }

  /**
   * Snapshot canonical bookmark targets for one read-only pass. Discard it
   * before editing or switching documents. Foreign names need range validation
   * through getParagraphElementById.
   */
  buildParagraphBookmarkIndex(): ReadonlyMap<string, Element> {
    const index = new Map<string, Element>();
    // Match the resolver's document-wide search and first match for duplicate names.
    const paragraphs = this.documentXml.getElementsByTagNameNS(OOXML.W_NS, W.p);
    for (let i = 0; i < paragraphs.length; i++) {
      const paragraph = paragraphs.item(i);
      if (!paragraph) continue;
      const id = getParagraphBookmarkId(paragraph);
      if (id && !index.has(id)) index.set(id, paragraph);
    }
    return index;
  }

  getParagraphTextById(bookmarkId: string): string | null {
    const p = this.getParagraphElementById(bookmarkId);
    if (!p) return null;
    return getParagraphText(p);
  }

  /**
   * The package part names this document reads and writes, resolved through
   * the package and main-document relationships at load. After a call that
   * creates the comments or footnotes parts (addComment, addFootnote and
   * their kin) the names follow the created parts, so callers that report
   * which parts an edit touched should read this after the edit.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1704
   */
  getPartPaths(): DocxPartPaths {
    return this.partPaths;
  }

  /**
   * Header/footer parts selected by the live section references. Unlike the
   * archive's document.xml, the live DOM reflects references attached in this
   * session.
   */
  async getSelectedHeaderFooterPartPaths(): Promise<string[]> {
    const relationshipsXml = await this.zip.readTextOrNull(this.partPaths.documentRels);
    const audit = auditSectPr(serializeXml(this.documentXml), relationshipsXml, undefined, this.partPaths.document);
    const paths = new Set<string>();
    for (const binding of audit.bindings) {
      if (this.zip.hasFile(binding.targetPath)) paths.add(binding.targetPath);
    }
    return [...paths].sort();
  }

  /**
   * Revision-bearing side stories selected by the live DOM, so accept/reject
   * reach header/footer parts attached in this session (#1052).
   */
  private async getSelectedRevisionStoryPartPaths(): Promise<string[]> {
    const paths = new Set<string>(revisionStoryPartPathsFor(this.partPaths));
    for (const partPath of await this.getSelectedHeaderFooterPartPaths()) paths.add(partPath);
    return [...paths].sort();
  }

  /**
   * Add the ids of the comments that a side story, such as the footnotes,
   * refers to. The glossary document has comments and ids of its own.
   */
  private async addSideStoryCommentReferences(ids: CommentReferenceIds, storyPaths: readonly string[]): Promise<void> {
    for (const partPath of storyPaths) {
      if (partPath === this.partPaths.glossary) continue;
      const xml = await this.zip.readTextOrNull(partPath);
      if (!xml?.includes('commentReference')) continue;
      collectCommentReferenceIds(parseXml(xml), ids);
    }
  }

  /**
   * Remove the comments that accepting or rejecting changes has left without
   * a reference, with their replies and range marks. This follows Word, not
   * the standard, which does not say what happens to such a comment.
   * A comment that had no reference before is not touched: SafeDocx wrote
   * replies without one until 0.30.
   *
   * With `keepReferencedReplies`, a reply that still has a reference outlives
   * its thread. Resolving one author's changes must not touch another's.
   *
   * SafeDocx 0.30 could write a tracked deletion around the reference of a
   * comment that was gone (#2085). When rejecting puts such a reference back
   * into the text, it goes too: it refers to nothing, and no tool can remove
   * it (#2087). Accepting and rejecting both also remove the other marks with
   * that id, for the same reason.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/2050
   */
  private async pruneCommentsLeftBehind(
    before: CommentReferenceIds,
    storyPaths: readonly string[],
    { keepReferencedReplies = false } = {},
  ): Promise<void> {
    if (before.all.size === 0) return;
    const after = collectCommentReferenceIds(this.documentXml);
    await this.addSideStoryCommentReferences(after, storyPaths);
    const leftBehind = new Set([...before.all].filter((id) => !after.all.has(id)));
    const restored = [...before.deleted].filter((id) => after.all.has(id) && !after.deleted.has(id));
    const existing = restored.length > 0 ? await readCommentIds(this.zip) : new Set<number>();
    const withoutComment = restored.filter((id) => !existing.has(id));
    if (leftBehind.size === 0 && withoutComment.length === 0) return;

    const removed = await deleteCommentDefinitions(this.zip, leftBehind, keepReferencedReplies ? after.all : undefined);
    const markers = new Set([...leftBehind, ...removed, ...withoutComment]);
    removeCommentMarkers(this.documentXml, markers);
    await this.reloadFootnotesIfIn(await removeSideStoryCommentMarkers(this.zip, storyPaths, markers));
    this.markMutated();
  }

  /** Read the footnotes again when a step that works on the package changed them. */
  private async reloadFootnotesIfIn(changedParts: readonly string[]): Promise<void> {
    if (!changedParts.includes(this.partPaths.footnotes)) return;
    this.footnotesXml = parseXml(await this.zip.readText(this.partPaths.footnotes));
  }

  private async selectedStoryDocument(partPath: string): Promise<Document> {
    const selected = await this.getSelectedHeaderFooterPartPaths();
    if (!selected.includes(partPath)) {
      throw new Error(`Header/footer story is not selected by a section relationship: ${partPath}`);
    }
    const xml = await this.zip.readTextOrNull(partPath);
    if (!xml) throw new Error(`Selected header/footer story part is missing: ${partPath}`);
    return parseXml(xml);
  }

  private async storedPart(part: StoredPart): Promise<PartScope & { partPath: string }> {
    if (part.kind === 'headerFooter') {
      return { doc: await this.selectedStoryDocument(part.partPath), name: part.partPath, note: null, partPath: part.partPath };
    }
    if (part.kind !== 'footnote') throw new SafeDocxError('INVALID_ARGUMENT', `Unknown document part: ${JSON.stringify(part)}`);
    return this.footnoteScope(part);
  }

  private footnoteScope(part: Extract<StoredPart, { kind: 'footnote' }>): PartScope & { partPath: string } {
    const partPath = this.partPaths.footnotes;
    const xml = this.zip.keptText(partPath);
    const doc = xml ? parseXml(xml) : null;
    const note = doc ? findFootnoteById(doc, part.noteId) : null;
    if (!doc || !note) throw new Error(`Footnote ID ${part.noteId} not found`);
    if (isReservedFootnote(note)) throw new Error(`Cannot edit reserved footnote ID ${part.noteId}`);
    return { doc, name: `footnote ${part.noteId}`, note, partPath };
  }

  /** Each edit reads its part, changes it and writes it, so one waits for the edit before it. */
  private inPartOrder<T>(edit: () => Promise<T>): Promise<T> {
    const result = this.lastPartEdit.then(edit);
    this.lastPartEdit = result.catch(() => undefined);
    return result;
  }

  private writeStoredPart(partPath: string, doc: Document): void {
    this.zip.writeText(partPath, serializeXml(doc));
    if (partPath === this.partPaths.footnotes) this.footnotesXml = doc;
    this.markMutated();
  }

  /**
   * Run one edit on the part that its address names. The body is parsed already,
   * so its edit is done on return. Another part is read first: the edit is done
   * when the promise resolves, and a failed edit leaves the part as it was.
   */
  private editPart<T>(part: DocumentPart | undefined, edit: (scope: PartScope) => T): T | Promise<T> {
    if (part && part.kind !== 'body') {
      return this.inPartOrder(async () => {
        // No wait between reading the notes and writing them: a body edit may remove a note meanwhile.
        const scope = part.kind === 'footnote' ? this.footnoteScope(part) : await this.storedPart(part);
        const marks = scope.note ? noteMarks(scope.note) : 0;
        const result = edit(scope);
        if (scope.note && noteMarks(scope.note) < marks) {
          throw new SafeDocxError('UNSUPPORTED_EDIT', `The edit would remove the number of ${scope.name}, which has to stay.`,
            'Edit the text before the number and the text after it separately.');
        }
        this.writeStoredPart(scope.partPath, scope.doc);
        return result;
      });
    }
    const result = edit({ doc: this.documentXml, name: null, note: null });
    this.markMutated();
    return result;
  }

  async getStoryParagraphTextById(partPath: string, bookmarkId: string): Promise<string | null> {
    const story = await this.selectedStoryDocument(partPath);
    const paragraph = findParagraphByBookmarkId(story, bookmarkId);
    return paragraph ? getParagraphText(paragraph) : null;
  }

  async getStoryParagraphById(partPath: string, bookmarkId: string): Promise<ParagraphRef | null> {
    const text = await this.getStoryParagraphTextById(partPath, bookmarkId);
    return text === null ? null : { id: bookmarkId, text };
  }

  async insertStoryParagraphBookmarks(
    partPath: string,
    attachmentId: string,
  ): Promise<{ paragraphCount: number }> {
    return this.insertParagraphBookmarks(attachmentId, { kind: 'headerFooter', partPath });
  }

  async validateStoryParagraphTableCell(
    partPath: string,
    bookmarkId: string,
  ): Promise<StoryParagraphTableContext> {
    const story = await this.selectedStoryDocument(partPath);
    const paragraph = findParagraphByBookmarkId(story, bookmarkId);
    if (!paragraph) throw new Error(`Paragraph not found in ${partPath}: ${bookmarkId}`);
    return storyParagraphTableContext(paragraph);
  }

  /** {@link replaceTextAtRange} for a header or footer. */
  async replaceStoryTextAtRange({ partPath, ...params }: ReplaceTextAtRangeParams & { partPath: string }, ctx?: RevisionContext): Promise<void> {
    await this.replaceTextAtRange({ ...params, part: { kind: 'headerFooter', partPath } }, ctx);
  }

  /** {@link replaceText} for a header or footer. */
  async replaceStoryText({ partPath, ...params }: ReplaceTextParams & { partPath: string }, ctx?: RevisionContext): Promise<void> {
    await this.replaceText({ ...params, part: { kind: 'headerFooter', partPath } }, ctx);
  }

  /** {@link formatTextAtRange} for a header or footer. */
  async formatStoryTextAtRange({ partPath, ...params }: FormatTextAtRangeParams & { partPath: string }, ctx?: RevisionContext): Promise<void> {
    await this.formatTextAtRange({ ...params, part: { kind: 'headerFooter', partPath } }, ctx);
  }

  /** {@link insertParagraph} for a header or footer. */
  async insertStoryParagraph({ partPath, ...params }: InsertParagraphParams & { partPath: string }, ctx?: RevisionContext): Promise<InsertParagraphResult> {
    return this.insertParagraph({ ...params, part: { kind: 'headerFooter', partPath } }, ctx);
  }

  /** {@link deleteParagraph} for a header or footer. */
  async deleteStoryParagraph(partPath: string, paragraphId: string, ctx?: RevisionContext): Promise<'removed' | 'emptied'> {
    return this.deleteParagraph({ targetParagraphId: paragraphId, part: { kind: 'headerFooter', partPath } }, ctx);
  }

  insertTableRow(params: InsertTableRowParams, ctx?: RevisionContext): InsertTableRowResult {
    const result = insertTableRowImpl(
      this.documentXml,
      params,
      ctx,
      this.paragraphBookmarkReservation,
    );
    this.markMutated();
    return result;
  }

  deleteTableRow(params: DeleteTableRowParams, ctx?: RevisionContext): DeleteTableRowResult {
    const result = this.removingOrphanedNotes([this.documentXml.documentElement], () => deleteTableRowImpl(this.documentXml, params, ctx));
    this.markMutated();
    return result;
  }

  /** Apply a planned clean column edit to the existing DOM, preserving held element references. */
  insertTableColumn(params: InsertTableColumnParams, ctx?: RevisionContext): InsertTableColumnResult {
    const result = insertTableColumnImpl(this.documentXml, params, ctx, this.paragraphBookmarkReservation);
    this.markMutated();
    return result;
  }

  /** Apply a planned clean column deletion to the existing DOM. */
  deleteTableColumn(params: DeleteTableColumnParams, ctx?: RevisionContext): DeleteTableColumnResult {
    const result = this.removingOrphanedNotes([this.documentXml.documentElement], () => deleteTableColumnImpl(this.documentXml, params, ctx));
    this.markMutated();
    return result;
  }

  /** Split one horizontal-spanning physical cell, preserving its authored content on the chosen side. */
  splitTableCell(params: SplitTableCellParams, ctx?: RevisionContext): SplitTableCellResult {
    const result = splitTableCellImpl(this.documentXml, params, ctx, this.paragraphBookmarkReservation);
    this.markMutated();
    return result;
  }

  /** Remove a physical cell and discard its content while an adjacent sibling absorbs its span. */
  absorbTableCell(params: AbsorbTableCellParams, ctx?: RevisionContext): AbsorbTableCellResult {
    const result = this.removingOrphanedNotes([this.documentXml.documentElement], () => absorbTableCellImpl(this.documentXml, params, ctx));
    this.markMutated();
    return result;
  }

  /** Give every paragraph of a part an id. For a footnote, that is every footnote in the document. */
  insertParagraphBookmarks(attachmentId: string, part: StoredPart): Promise<{ paragraphCount: number }>;
  insertParagraphBookmarks(attachmentId: string, part: DocumentPart): { paragraphCount: number } | Promise<{ paragraphCount: number }>;
  insertParagraphBookmarks(attachmentId: string, part?: BodyPart): { paragraphCount: number };
  insertParagraphBookmarks(attachmentId: string, part?: DocumentPart): { paragraphCount: number } | Promise<{ paragraphCount: number }> {
    if (part && part.kind !== 'body') return this.inPartOrder(() => this.insertStoredPartBookmarks(attachmentId, part));
    const res = insertParagraphBookmarks(
      this.documentXml,
      attachmentId,
      this.paragraphBookmarkReservation,
    );
    if (res.indexedParagraphs > 0) this.markMutated();
    return { paragraphCount: res.indexedParagraphs };
  }

  private async insertStoredPartBookmarks(attachmentId: string, part: StoredPart): Promise<{ paragraphCount: number }> {
    const { doc, partPath } = part.kind === 'footnote' ? this.footnoteScope(part) : await this.storedPart(part);
    const original = this.zip.keptText(partPath) ?? await this.zip.readText(partPath);
    const { indexedParagraphs } = insertParagraphBookmarks(doc, attachmentId, this.paragraphBookmarkReservation);
    if (indexedParagraphs > 0) {
      if (!this.storyOriginalTexts.has(partPath)) this.storyOriginalTexts.set(partPath, original);
      this.writeStoredPart(partPath, doc);
    }
    return { paragraphCount: indexedParagraphs };
  }

  /** Paragraphs of a header, footer or footnote in document order, with their ids once they have them. */
  async getPartParagraphs(part: StoredPart): Promise<Array<{ id: string | null; text: string }>> {
    const { doc, note } = await this.storedPart(part);
    return Array.from((note ?? doc).getElementsByTagNameNS(OOXML.W_NS, W.p)).map((p) => ({
      id: getParagraphBookmarkId(p),
      text: getParagraphText(p),
    }));
  }

  /**
   * Normalize the document by merging format-identical adjacent runs and
   * consolidating adjacent same-author wrappers of the same revision.
   * Should be called BEFORE bookmark allocation.
   */
  normalize(): NormalizationResult {
    const mr = this.mergeRunsOnly();
    const sr = simplifyRedlines(this.documentXml, { preserveRevisionIds: true });

    // Prevent double elevation in footnote/endnote reference styles
    let de = { doubleElevationsFixed: 0 };
    if (this.stylesXml) {
      de = preventDoubleElevation(this.stylesXml);
      if (de.doubleElevationsFixed > 0) {
        this.zip.writeText(this.partPaths.styles, serializeXml(this.stylesXml));
      }
    }

    if (sr.wrappersConsolidated > 0 || de.doubleElevationsFixed > 0) {
      this.markMutated();
    }
    return {
      runsMerged: mr.runsMerged,
      proofErrRemoved: mr.proofErrRemoved,
      wrappersConsolidated: sr.wrappersConsolidated,
      doubleElevationsFixed: de.doubleElevationsFixed,
    };
  }

  /**
   * Validate structural integrity of the document.
   * Non-destructive, read-only check.
   */
  validate(): ValidateDocumentResult {
    return validateDocument(this.documentXml);
  }

  async validateAiRevisions(
    aiAuthor: string,
    touched?: AiRevisionValidationTouchedContext,
  ): Promise<ValidateAiRevisionsResult> {
    const stories = [{ part: this.partPaths.document, doc: this.documentXml }];
    for (const partPath of await this.getSelectedRevisionStoryPartPaths()) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (!xml) continue;
      stories.push({ part: partPath, doc: parseXml(xml) });
    }

    return validateAiRevisionsImpl({
      aiAuthor,
      stories,
      packageZip: this.zip,
      touched,
    });
  }

  /** The ids of the notes that the body, or the given elements of it, refer to. */
  private noteReferences(within: ReadonlyArray<Document | Element> = [this.documentXml]): Record<NoteKind, Set<number>> {
    const ids = (kind: NoteKind) => new Set(within.flatMap((root) => Array.from(collectNoteRefIds(root, kind))));
    return { footnote: ids('footnote'), endnote: ids('endnote') };
  }

  /**
   * Run an edit of the given body elements, then remove the notes whose last
   * reference it took out: without the reference Word does not show a note, but
   * its text would stay in the file. A tracked deletion keeps the reference, so
   * the note stays until the deletion is accepted.
   *
   * The document's own edits do this. Use it for an edit of the exposed DOM
   * elements, which `markMutated` announces. The edit must take references out
   * of `elements` only. An edit of the document inside it removes notes at once.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/2185
   */
  removingOrphanedNotes<T>(elements: readonly Element[], edit: () => T): T {
    const before = this.noteReferences(elements);
    // Parsed before the edit: a damaged part then refuses the edit and does not stop it halfway.
    const parts = (['footnote', 'endnote'] as const).flatMap((kind) => {
      const path = this.partPaths[`${kind}s`];
      const text = before[kind].size > 0 ? this.zip.keptText(path) : null;
      return text === null ? [] : [{ kind, path, notes: parseXml(text, { partName: path }) }];
    });
    const result = edit();
    if (parts.length === 0) return result;
    const kept = this.noteReferences(elements.filter((element) => element.parentNode));
    for (const { kind, path, notes } of parts) {
      if (Array.from(before[kind]).every((id) => kept[kind].has(id))) continue;
      if (pruneOrphanedNotes(notes, kind, before[kind], this.documentXml) > 0) this.writeStoredPart(path, notes);
    }
    return result;
  }

  /** Only the body refers to notes, so an edit of another part removes none. */
  private inScope<T>(scope: PartScope, elements: readonly Element[], edit: () => T): T {
    return scope.doc === this.documentXml ? this.removingOrphanedNotes(elements, edit) : edit();
  }

  /** Call before a sweep changes the body. The result removes, from a notes part, the notes whose last reference the sweep took out. */
  private notePruner(): (partPath: string | null, partDoc: Document, protectForeign?: Set<string>) => number {
    const refIdsBefore = this.noteReferences();
    return (partPath, partDoc, protectForeign) => {
      const kind = partPath === this.partPaths.footnotes ? 'footnote' : partPath === this.partPaths.endnotes ? 'endnote' : null;
      return kind ? pruneOrphanedNotes(partDoc, kind, refIdsBefore[kind], this.documentXml, protectForeign) : 0;
    };
  }

  /**
   * Accept all tracked changes in document.xml plus supported revisionable
   * side-story parts, resolving the supported revision subset. Unsupported
   * advanced records remain classified gaps or preservation-only markup.
   */
  async acceptChanges(): Promise<AcceptChangesResult> {
    const referencedComments = collectCommentReferenceIds(this.documentXml);
    const pruneNotes = this.notePruner();
    const total = emptyAcceptChangesResult();
    const bodyResult = acceptChangesImpl(this.documentXml);
    addAcceptChangesResult(total, bodyResult);
    if (hasAcceptedChanges(bodyResult)) this.markMutated();
    const storyPaths = await this.getSelectedRevisionStoryPartPaths();
    await this.addSideStoryCommentReferences(referencedComments, storyPaths);

    for (const partPath of storyPaths) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (!xml) continue;

      const partDoc = parseXml(xml);
      const partResult = acceptChangesImpl(partDoc);
      addAcceptChangesResult(total, partResult);

      const notesPruned = pruneNotes(partPath, partDoc);

      if (hasAcceptedChanges(partResult) || notesPruned > 0) {
        this.zip.writeText(partPath, serializeXml(partDoc));
        this.markMutated();
        if (partPath === this.partPaths.footnotes) {
          this.footnotesXml = partDoc;
        }
      }
    }

    await this.pruneCommentsLeftBehind(referencedComments, storyPaths);
    total.propertyChangesResolved += this.resolveStyleRevisions('accept');
    total.propertyChangesResolved += this.resolveNumberingRevisions('accept');
    return total;
  }

  /**
   * Reject all tracked changes in document.xml plus supported revisionable
   * side-story parts, restoring their pre-edit state where possible.
   */
  async rejectChanges(): Promise<RejectChangesResult> {
    const referencedComments = collectCommentReferenceIds(this.documentXml);
    const pruneNotes = this.notePruner();
    const total = emptyRejectChangesResult();
    const bodyResult = rejectChangesImpl(this.documentXml);
    addRejectChangesResult(total, bodyResult);
    if (hasRejectedChanges(bodyResult)) this.markMutated();
    const storyPaths = await this.getSelectedRevisionStoryPartPaths();
    await this.addSideStoryCommentReferences(referencedComments, storyPaths);

    for (const partPath of storyPaths) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (!xml) continue;

      const partDoc = parseXml(xml);
      const partResult = rejectChangesImpl(partDoc);
      addRejectChangesResult(total, partResult);

      const notesPruned = pruneNotes(partPath, partDoc);

      if (hasRejectedChanges(partResult) || notesPruned > 0) {
        this.zip.writeText(partPath, serializeXml(partDoc));
        this.markMutated();
        if (partPath === this.partPaths.footnotes) {
          this.footnotesXml = partDoc;
        }
      }
    }

    await this.pruneCommentsLeftBehind(referencedComments, storyPaths);
    total.propertyChangesReverted += this.resolveStyleRevisions('reject');
    total.propertyChangesReverted += this.resolveNumberingRevisions('reject');
    return total;
  }

  /**
   * Resolve the property-change records of the style-definitions part
   * (`w:pPrChange` / `w:rPrChange` / `w:trPrChange` / `w:tcPrChange` under a
   * style, a table-style override or the document defaults). The part holds
   * no story content, so it gets this records-only pass rather than a body
   * sweep, and it stays out of the story lists other revision consumers walk.
   * Revision ids are package-wide, so a selective `filter` applies here too.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1586
   */
  private resolveStyleRevisions(mode: 'accept' | 'reject', filter?: (el: Element) => boolean): number {
    if (!this.stylesXml) return 0;
    const resolved = mode === 'accept'
      ? acceptStylePropertyChanges(this.stylesXml, { filter })
      : rejectStylePropertyChanges(this.stylesXml, { filter });
    if (resolved > 0) {
      this.zip.writeText(this.partPaths.styles, serializeXml(this.stylesXml));
      this.markMutated();
    }
    return resolved;
  }

  /**
   * Resolve the level property-change records of the numbering-definitions
   * part (`w:pPrChange` / `w:rPrChange` under a `w:lvl` of an abstract
   * numbering definition or a level override). Like the styles part, it
   * holds no story content, so it gets a records-only pass and stays out of
   * the story lists. Revision ids are package-wide, so a selective `filter`
   * applies here too.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1644
   */
  private resolveNumberingRevisions(mode: 'accept' | 'reject', filter?: (el: Element) => boolean): number {
    if (!this.numberingXml) return 0;
    const resolved = mode === 'accept'
      ? acceptNumberingPropertyChanges(this.numberingXml, { filter })
      : rejectNumberingPropertyChanges(this.numberingXml, { filter });
    if (resolved > 0) {
      this.zip.writeText(this.partPaths.numbering, serializeXml(this.numberingXml));
      this.markMutated();
    }
    return resolved;
  }

  /**
   * Read all revisionable stories (document.xml + supported side parts) as parsed
   * Documents, resolve the selector's target revision-id set across every story
   * (a revision id is package-wide), and hard-error on any ambiguous overlap
   * unless the selector opts into `normalizeFirst`.
   *
   * Style-definition records are selected in their own scope (`styleSelectedIds`):
   * an author selector picks only that author's style records, and a style
   * record's id never widens the story selection. An imported package may
   * reuse a style record's id in the body, and selecting one author's style
   * change must not resolve another author's body revision (#1586).
   * Numbering-level records get a scope of their own the same way
   * (`numberingSelectedIds`, #1644).
   */
  private async prepareSelectiveStories(
    selector: AiEditSelector,
  ): Promise<{
    stories: Array<{ path: string | null; doc: Document }>;
    selectedIds: Set<string>;
    styleSelectedIds: Set<string>;
    numberingSelectedIds: Set<string>;
    matchedIds: string[];
  }> {
    const stories: Array<{ path: string | null; doc: Document }> = [
      { path: null, doc: this.documentXml },
    ];
    for (const partPath of await this.getSelectedRevisionStoryPartPaths()) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (xml) stories.push({ path: partPath, doc: parseXml(xml) });
    }

    const allRevisionElements = stories.flatMap((s) => collectRevisionElements(s.doc));
    const selectedIds = resolveSelectedIds(allRevisionElements, selector);
    const styleRevisionElements = this.stylesXml ? collectRevisionElements(this.stylesXml) : [];
    const styleSelectedIds = resolveSelectedIds(styleRevisionElements, selector);
    const numberingRevisionElements = this.numberingXml ? collectRevisionElements(this.numberingXml) : [];
    const numberingSelectedIds = resolveSelectedIds(numberingRevisionElements, selector);

    if (!selector.normalizeFirst) {
      const overlaps: AiRevisionOverlap[] = stories.flatMap((s) =>
        detectAmbiguousOverlaps(s.doc, selectedIds),
      );
      if (overlaps.length > 0) throw new AmbiguousRevisionOverlapError(overlaps);
    }
    // Computed before the sweep removes the selected revisions.
    const matched = new Set([
      ...matchedSelectedIds(allRevisionElements, selectedIds),
      ...matchedSelectedIds(styleRevisionElements, styleSelectedIds),
      ...matchedSelectedIds(numberingRevisionElements, numberingSelectedIds),
    ]);
    // Keep the selector's order (revision_ids) or document order (author).
    const ordered = [...new Set([...selectedIds, ...styleSelectedIds, ...numberingSelectedIds])]
      .filter((id) => matched.has(id));
    return { stories, selectedIds, styleSelectedIds, numberingSelectedIds, matchedIds: ordered };
  }

  /**
   * Accept only the revisions named by `selector` (by id or author) across
   * document.xml and supported side-story parts, leaving every other revision
   * byte-untouched (#123). Hard-errors on an ambiguous overlap unless
   * `normalizeFirst` is set.
   */
  async acceptAIEdits(selector: AiEditSelector): Promise<{ result: AcceptChangesResult; selectedIds: string[] }> {
    const { stories, selectedIds, styleSelectedIds, numberingSelectedIds, matchedIds } = await this.prepareSelectiveStories(selector);
    const filter = selectedIdFilter(selectedIds);
    const referencedComments = collectCommentReferenceIds(this.documentXml);
    const pruneNotes = this.notePruner();
    const total = emptyAcceptChangesResult();

    const bodyResult = acceptChangesImpl(this.documentXml, { filter });
    addAcceptChangesResult(total, bodyResult);
    if (hasAcceptedChanges(bodyResult)) this.markMutated();
    const storyPaths = stories.flatMap(({ path }) => path ?? []);
    await this.addSideStoryCommentReferences(referencedComments, storyPaths);

    for (const story of stories) {
      if (story.path == null) continue; // document.xml already swept above
      const partResult = acceptChangesImpl(story.doc, { filter });
      addAcceptChangesResult(total, partResult);

      const notesPruned = pruneNotes(story.path, story.doc, selectedIds);
      if (hasAcceptedChanges(partResult) || notesPruned > 0) {
        this.zip.writeText(story.path, serializeXml(story.doc));
        this.markMutated();
        if (story.path === this.partPaths.footnotes) this.footnotesXml = story.doc;
      }
    }

    await this.pruneCommentsLeftBehind(referencedComments, storyPaths, { keepReferencedReplies: true });
    total.propertyChangesResolved += this.resolveStyleRevisions('accept', selectedIdFilter(styleSelectedIds));
    total.propertyChangesResolved += this.resolveNumberingRevisions('accept', selectedIdFilter(numberingSelectedIds));
    return { result: total, selectedIds: matchedIds };
  }

  /**
   * Reject only the revisions named by `selector` across document.xml and
   * supported side-story parts, leaving every other revision byte-untouched.
   * Symmetric to {@link DocxDocument.acceptAIEdits}.
   */
  async rejectAIEdits(selector: AiEditSelector): Promise<{ result: RejectChangesResult; selectedIds: string[] }> {
    const { stories, selectedIds, styleSelectedIds, numberingSelectedIds, matchedIds } = await this.prepareSelectiveStories(selector);
    const filter = selectedIdFilter(selectedIds);
    const referencedComments = collectCommentReferenceIds(this.documentXml);
    const pruneNotes = this.notePruner();
    const total = emptyRejectChangesResult();

    const bodyResult = rejectChangesImpl(this.documentXml, { filter });
    addRejectChangesResult(total, bodyResult);
    if (hasRejectedChanges(bodyResult)) this.markMutated();
    const storyPaths = stories.flatMap(({ path }) => path ?? []);
    await this.addSideStoryCommentReferences(referencedComments, storyPaths);

    for (const story of stories) {
      if (story.path == null) continue;
      const partResult = rejectChangesImpl(story.doc, { filter });
      addRejectChangesResult(total, partResult);

      const notesPruned = pruneNotes(story.path, story.doc, selectedIds);
      if (hasRejectedChanges(partResult) || notesPruned > 0) {
        this.zip.writeText(story.path, serializeXml(story.doc));
        this.markMutated();
        if (story.path === this.partPaths.footnotes) this.footnotesXml = story.doc;
      }
    }

    await this.pruneCommentsLeftBehind(referencedComments, storyPaths, { keepReferencedReplies: true });
    total.propertyChangesReverted += this.resolveStyleRevisions('reject', selectedIdFilter(styleSelectedIds));
    total.propertyChangesReverted += this.resolveNumberingRevisions('reject', selectedIdFilter(numberingSelectedIds));
    return { result: total, selectedIds: matchedIds };
  }

  removeJuniorBookmarks(): number {
    const removed = cleanupInternalBookmarks(this.documentXml);
    if (removed > 0) this.markMutated();
    return removed;
  }

  readParagraphs(opts?: { nodeIds?: string[]; offset?: number; limit?: number }): {
    paragraphs: ParagraphRef[];
    totalParagraphs: number;
  } {
    const all = this.getParagraphs()
      .map((p) => {
        const id = getParagraphBookmarkId(p);
        if (!id) return null;
        const text = getParagraphText(p).trim();
        if (!text) return null;
        return { id, text } satisfies ParagraphRef;
      })
      .filter((x): x is ParagraphRef => x !== null);

    const total = all.length;
    const { nodeIds, offset, limit } = opts ?? {};

    if (nodeIds && nodeIds.length > 0) {
      const set = new Set(nodeIds);
      return { paragraphs: all.filter((p) => set.has(p.id)), totalParagraphs: total };
    }

    let startIdx = 0;
    if (typeof offset === 'number') {
      // Offset is 1-based in Python server; negative counts from end.
      if (offset > 0) startIdx = Math.max(0, offset - 1);
      if (offset < 0) startIdx = Math.max(0, total + offset);
    }
    const endIdx = typeof limit === 'number' ? Math.min(total, startIdx + limit) : total;
    return { paragraphs: all.slice(startIdx, endIdx), totalParagraphs: total };
  }

  /**
   * Parsed `word/numbering.xml` model (abstract numberings + instances), or null when the
   * document has no numbering part. The document view's `numbering` field only carries
   * `num_id`/`ilvl`; semantic converters (DOCX → ODT) need `numFmt`/`lvlText`/`start` to
   * synthesize target-format list styles, so the full model is exposed here.
   */
  getNumberingModel(): NumberingModel | null {
    return this.numberingXml ? parseNumberingXml(this.numberingXml) : null;
  }

  /**
   * Parsed named-style model of the loaded document (empty when the package has no
   * `word/styles.xml`). Semantic converters (DOCX → ODT) resolve heading/body style chains
   * through it to seed their own style templates from the source's definitions.
   */
  getStylesModel(): StylesModel {
    return parseStylesXml(this.stylesXml);
  }

  buildDocumentView(opts?: { includeSemanticTags?: boolean; showFormatting?: boolean; formattingMode?: FormattingMode }): { nodes: DocumentViewNode[]; styles: DocumentStyles } {
    const includeSemanticTags = opts?.includeSemanticTags ?? true;
    const showFormatting = opts?.showFormatting ?? false;
    const formattingMode: FormattingMode = opts?.formattingMode ?? 'compact';
    const cached = this.documentViewCache;
    if (cached && cached.version === this.mutationVersion && cached.includeSemanticTags === includeSemanticTags && cached.showFormatting === showFormatting && cached.formattingMode === formattingMode) {
      return { nodes: cached.nodes, styles: cached.styles };
    }

    // Shared paragraph-collection core (also used by the free buildDocumentView):
    // attaches each bookmarked paragraph's table context.
    const paragraphs = collectViewParagraphs(this.documentXml);

    const { nodes, styles } = buildNodesForDocumentView({
      paragraphs,
      stylesXml: this.stylesXml,
      themeXml: this.themeXml,
      numberingXml: this.numberingXml,
      include_semantic_tags: includeSemanticTags,
      show_formatting: showFormatting,
      formatting_mode: formattingMode,
      relsMap: this.relsMap,
      documentXml: this.documentXml,
      footnotesXml: this.footnotesXml,
    });

    this.documentViewCache = { version: this.mutationVersion, includeSemanticTags, showFormatting, formattingMode, nodes, styles };
    return { nodes, styles };
  }

  /**
   * Replace text found once in a paragraph; tracked when a revision context is given.
   * `part` names a header, footer or footnote; the edit is then done when the
   * returned promise resolves.
   */
  replaceText(params: ReplaceTextParams & { part: StoredPart }, ctx?: RevisionContext): Promise<void>;
  replaceText(params: ReplaceTextParams & { part: DocumentPart }, ctx?: RevisionContext): void | Promise<void>;
  replaceText(params: ReplaceTextParams & { part?: BodyPart }, ctx?: RevisionContext): void;
  replaceText(params: ReplaceTextParams & { part?: DocumentPart }, ctx?: RevisionContext): void | Promise<void> {
    const { targetParagraphId, findText, replaceText } = params;
    return this.editPart(params.part, (scope) => {
      const p = requireInScope(scope, targetParagraphId);
      const match = findUniqueSubstringMatch(getParagraphText(p), findText);
      if (match.status === 'not_found') {
        throw new Error(`Text not found in paragraph ${targetParagraphId}`);
      }
      if (match.status === 'multiple') {
        throw new Error(
          `Multiple matches (${match.matchCount}) found in paragraph ${targetParagraphId} using ${match.mode} matching`,
        );
      }
      this.inScope(scope, [p], () => this.replaceRange(p, match.start, match.end, replaceText, params, ctx));
    });
  }

  private replaceRange(p: Element, start: number, end: number, replaceText: string | ReplacementPart[], controls: ReplacementControls, ctx?: RevisionContext): void {
    replaceParagraphTextRange(p, start, end, replaceText, ctx, {
      formattingMode: controls.formattingMode,
      preserveReferences: controls.preserveReferences,
      partFormatting: controls.partFormatting,
      paragraphIsNumbered: this.isParagraphNumbered(p),
    });
  }

  /**
   * True when `p` displays a list or outline number, either via its own
   * `w:pPr/w:numPr` or inherited through its paragraph style chain.
   */
  isParagraphNumbered(p: Element): boolean {
    const styles = parseStylesXml(this.stylesXml);
    const numbering = parseNumberingXml(this.numberingXml);
    return resolveParagraphNumbering(p, styles, numbering) !== null;
  }

  /**
   * Replace text at a known character range without re-searching.
   * Used by the range-trimming approach where the caller has already located the match.
   * With a revision context the range is written as `w:del` and `w:ins`.
   * `part` names a header, footer or footnote; the edit is then done when the
   * returned promise resolves.
   */
  replaceTextAtRange(params: ReplaceTextAtRangeParams & { part: StoredPart }, ctx?: RevisionContext): Promise<void>;
  replaceTextAtRange(params: ReplaceTextAtRangeParams & { part: DocumentPart }, ctx?: RevisionContext): void | Promise<void>;
  replaceTextAtRange(params: ReplaceTextAtRangeParams & { part?: BodyPart }, ctx?: RevisionContext): void;
  replaceTextAtRange(params: ReplaceTextAtRangeParams & { part?: DocumentPart }, ctx?: RevisionContext): void | Promise<void> {
    return this.editPart(params.part, (scope) => {
      const p = requireInScope(scope, params.targetParagraphId);
      this.inScope(scope, [p], () => this.replaceRange(p, params.start, params.end, params.replaceText, params, ctx));
    });
  }

  /**
   * Change underline or highlight over a range; tracked when a revision context is given.
   * `part` names a header, footer or footnote; the edit is then done when the
   * returned promise resolves.
   */
  formatTextAtRange(params: FormatTextAtRangeParams & { part: StoredPart }, ctx?: RevisionContext): Promise<void>;
  formatTextAtRange(params: FormatTextAtRangeParams & { part: DocumentPart }, ctx?: RevisionContext): void | Promise<void>;
  formatTextAtRange(params: FormatTextAtRangeParams & { part?: BodyPart }, ctx?: RevisionContext): void;
  formatTextAtRange(params: FormatTextAtRangeParams & { part?: DocumentPart }, ctx?: RevisionContext): void | Promise<void> {
    return this.editPart(params.part, (scope) => {
      formatParagraphTextRange(requireInScope(scope, params.targetParagraphId), params.start, params.end, params.format, ctx);
    });
  }

  /**
   * Delete a paragraph and everything in it; tracked when a revision context is
   * given. A paragraph that has to stay is emptied instead, as the result says.
   * `part` names a header, footer or footnote; the edit is then done when the
   * returned promise resolves.
   */
  deleteParagraph(params: { targetParagraphId: string } & { part: StoredPart }, ctx?: RevisionContext): Promise<'removed' | 'emptied'>;
  deleteParagraph(params: { targetParagraphId: string } & { part: DocumentPart }, ctx?: RevisionContext): 'removed' | 'emptied' | Promise<'removed' | 'emptied'>;
  deleteParagraph(params: { targetParagraphId: string } & { part?: BodyPart }, ctx?: RevisionContext): 'removed' | 'emptied';
  deleteParagraph(params: { targetParagraphId: string } & { part?: DocumentPart }, ctx?: RevisionContext): 'removed' | 'emptied' | Promise<'removed' | 'emptied'> {
    const outcomes = this.deleteParagraphs({ targetParagraphIds: [params.targetParagraphId], part: params.part }, ctx);
    return outcomes instanceof Promise ? outcomes.then(([outcome]) => outcome!) : outcomes[0]!;
  }

  /**
   * {@link deleteParagraph} for several paragraphs of one part, with one result
   * for each. Where a bookmark or another range goes depends on everything that
   * is deleted together, so prefer this to one call for each paragraph.
   * If one paragraph cannot be deleted, none is.
   */
  deleteParagraphs(params: { targetParagraphIds: readonly string[] } & { part: StoredPart }, ctx?: RevisionContext): Promise<Array<'removed' | 'emptied'>>;
  deleteParagraphs(params: { targetParagraphIds: readonly string[] } & { part?: BodyPart }, ctx?: RevisionContext): Array<'removed' | 'emptied'>;
  deleteParagraphs(params: { targetParagraphIds: readonly string[] } & { part?: DocumentPart }, ctx?: RevisionContext): Array<'removed' | 'emptied'> | Promise<Array<'removed' | 'emptied'>>;
  deleteParagraphs(params: { targetParagraphIds: readonly string[] } & { part?: DocumentPart }, ctx?: RevisionContext): Array<'removed' | 'emptied'> | Promise<Array<'removed' | 'emptied'>> {
    return this.editPart(params.part, (scope) => {
      const paragraphs = params.targetParagraphIds.map((id) => requireInScope(scope, id));
      if (scope.note && paragraphs.some(holdsNoteMark)) {
        throw new SafeDocxError('UNSUPPORTED_EDIT', `The paragraph holds the number of ${scope.name}, which has to stay.`,
          'Use deleteFootnote to delete the note, or replaceText to change its text.');
      }
      const outcomes = this.inScope(scope, paragraphs, () => deleteWholeParagraphs(paragraphs, ctx));
      if (!ctx) params.targetParagraphIds.forEach((id, i) => { if (outcomes[i] === 'removed') removeSessionBookmark(scope.doc, id); });
      return outcomes;
    });
  }

  /**
   * Insert one paragraph for each block of `newText` before or after another;
   * tracked when a revision context is given.
   * `part` names a header, footer or footnote; the edit is then done when the
   * returned promise resolves.
   */
  insertParagraph(params: InsertParagraphParams & { part: StoredPart }, ctx?: RevisionContext): Promise<InsertParagraphResult>;
  insertParagraph(params: InsertParagraphParams & { part: DocumentPart }, ctx?: RevisionContext): InsertParagraphResult | Promise<InsertParagraphResult>;
  insertParagraph(params: InsertParagraphParams & { part?: BodyPart }, ctx?: RevisionContext): InsertParagraphResult;
  insertParagraph(params: InsertParagraphParams & { part?: DocumentPart }, ctx?: RevisionContext): InsertParagraphResult | Promise<InsertParagraphResult> {
    return this.editPart(params.part, (scope) => this.insertParagraphInScope(scope, params, ctx));
  }

  private insertParagraphInScope(scope: PartScope, params: InsertParagraphParams, ctx?: RevisionContext): InsertParagraphResult {
    const { positionalAnchorNodeId, relativePosition, newText, styleSourceId, runStyleSourceText } = params;
    const anchorP = requireInScope(scope, positionalAnchorNodeId, 'Anchor paragraph');
    if (scope.note && relativePosition === 'BEFORE' && holdsNoteMark(anchorP)) {
      throw new SafeDocxError('UNSUPPORTED_EDIT', `A paragraph above the number of ${scope.name} would move the number off the note's first line.`,
        'Insert after the paragraph instead.');
    }

    // Resolve style source paragraph (if provided).
    let styleSourceP: Element | null = null;
    let styleSourceFallback = false;
    if (styleSourceId) {
      styleSourceP = findInScope(scope, styleSourceId);
      if (!styleSourceP) {
        styleSourceFallback = true;
        // Fall back to anchor
      }
    }
    const formattingSource = styleSourceP ?? anchorP;

    const doc = scope.doc;
    const parent = anchorP.parentNode;
    if (!parent) throw new Error('Anchor paragraph has no parent');
    assertOutsideDataBoundControl(parent);

    function isWTag(el: Element | null, localName: string): boolean {
      return !!el && el.namespaceURI === OOXML.W_NS && el.localName === localName;
    }

    function setXmlSpacePreserveIfNeeded(t: Element, text: string): void {
      if (!text) return;
      if (text.startsWith(' ') || text.endsWith(' ')) {
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      }
    }

    function cloneRunFormattingOnly(sourceRun: Element): Element {
      const r = doc.createElementNS(OOXML.W_NS, 'w:r');
      for (const child of Array.from(sourceRun.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        if (isWTag(el, W.rPr)) {
          r.appendChild(el.cloneNode(true));
          break;
        }
      }
      return r;
    }

    function appendTextToRun(run: Element, text: string): void {
      let buf = '';
      const flush = () => {
        if (!buf) return;
        const t = doc.createElementNS(OOXML.W_NS, 'w:t');
        setXmlSpacePreserveIfNeeded(t, buf);
        t.appendChild(doc.createTextNode(buf));
        run.appendChild(t);
        buf = '';
      };

      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === '\t') {
          flush();
          run.appendChild(doc.createElementNS(OOXML.W_NS, 'w:tab'));
          continue;
        }
        if (ch === '\n') {
          flush();
          run.appendChild(doc.createElementNS(OOXML.W_NS, 'w:br'));
          continue;
        }
        buf += ch;
      }
      flush();
    }

    const usedW14ParaIds = new Set<string>();
    const existingParagraphs = doc.getElementsByTagNameNS(OOXML.W_NS, W.p);
    for (let i = 0; i < existingParagraphs.length; i++) {
      const p = existingParagraphs.item(i);
      if (!p) continue;
      const existingParaId = getW14ParaId(p);
      if (existingParaId) {
        usedW14ParaIds.add(existingParaId.toUpperCase());
      }
    }
    const shouldAssignW14ParaId =
      usedW14ParaIds.size > 0 ||
      getW14ParaId(formattingSource) !== null ||
      getW14ParaId(anchorP) !== null;

    function allocateFreshW14ParaId(seedText: string, ordinal: number): string {
      let attempt = 0;
      while (attempt < 100_000) {
        const digest = createHash('sha1')
          .update(`w14:paraId:${usedW14ParaIds.size}:${ordinal}:${seedText}:${attempt}`)
          .digest('hex')
          .slice(0, 8);
        // MS-DOCX § 2.6.2.3: ST_LongHexNumber for paraId must be > 0 and < 0x80000000.
        const numeric = (Number.parseInt(digest, 16) & 0x7fffffff) || 1;
        const candidate = numeric.toString(16).toUpperCase().padStart(8, '0');
        if (!usedW14ParaIds.has(candidate) && candidate !== '77777777') {
          usedW14ParaIds.add(candidate);
          return candidate;
        }
        attempt += 1;
      }
      throw new Error('Unable to allocate unique w14:paraId');
    }

    function stripClonedParagraphIdentityAttributes(paragraph: Element): void {
      paragraph.removeAttributeNS(OOXML.W14_NS, 'paraId');
      paragraph.removeAttribute('w14:paraId');
      paragraph.removeAttribute('paraId');
      paragraph.removeAttributeNS(OOXML.W14_NS, 'textId');
      paragraph.removeAttribute('w14:textId');
      paragraph.removeAttribute('textId');
    }

    function cloneParagraphShell(anchorPara: Element, seedText: string, ordinal: number): Element {
      // Clone anchor paragraph to preserve formatting; then wipe its runs and keep pPr only.
      const newP = anchorPara.cloneNode(true) as Element;
      stripClonedParagraphIdentityAttributes(newP);
      if (shouldAssignW14ParaId) {
        if (doc.documentElement && doc.documentElement.lookupNamespaceURI('w14') !== OOXML.W14_NS) {
          doc.documentElement.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:w14', OOXML.W14_NS);
        }
        newP.setAttributeNS(OOXML.W14_NS, 'w14:paraId', allocateFreshW14ParaId(seedText, ordinal));
      }
      const children = Array.from(newP.childNodes);
      for (const child of children) {
        if (child.nodeType === 1 && isWTag(child as Element, W.pPr)) continue;
        newP.removeChild(child);
      }
      // sectPr is the section terminator — must stay on the anchor, not propagate to the new paragraph.
      const clonedPPr = getDirectChildrenByName(newP, W.pPr)[0];
      if (clonedPPr) {
        for (const sectPr of getDirectChildrenByName(clonedPPr, 'sectPr')) {
          clonedPPr.removeChild(sectPr);
        }
      }
      return newP;
    }

    function ensureParagraphProperties(paragraph: Element): Element {
      const existing = getDirectChildrenByName(paragraph, W.pPr)[0];
      if (existing) return existing;

      const pPr = createWmlElement(doc, W.pPr);
      paragraph.insertBefore(pPr, paragraph.firstChild);
      return pPr;
    }

    function ensureParagraphRunProperties(pPr: Element): Element {
      const existing = getDirectChildrenByName(pPr, W.rPr)[0];
      if (existing) return existing;

      const rPr = createWmlElement(doc, W.rPr);
      const sectPr = getDirectChildrenByName(pPr, 'sectPr')[0];
      const pPrChange = getDirectChildrenByName(pPr, 'pPrChange')[0];
      const insertBefore = sectPr ?? pPrChange ?? null;
      if (insertBefore) {
        pPr.insertBefore(rPr, insertBefore);
      } else {
        pPr.appendChild(rPr);
      }
      return rPr;
    }

    function addParagraphInsertionMarker(paragraph: Element, revisionCtx: RevisionContext): void {
      const pPr = ensureParagraphProperties(paragraph);
      const rPr = ensureParagraphRunProperties(pPr);
      rPr.insertBefore(createRevisionContainer(doc, 'ins', revisionCtx), rPr.firstChild);
    }

    function clearRunPropertyRevisionMarkup(run: Element): void {
      const rPr = getDirectChildrenByName(run, W.rPr)[0];
      if (!rPr) return;

      for (const child of Array.from(rPr.childNodes)) {
        if (child.nodeType !== 1) continue;
        const element = child as Element;
        if (isW(element, 'rPrChange')) {
          rPr.removeChild(element);
        }
      }
    }

    function clearParagraphPropertyRevisionMarkup(paragraph: Element): void {
      const pPr = getDirectChildrenByName(paragraph, W.pPr)[0];
      if (!pPr) return;

      for (const pPrChange of getDirectChildrenByName(pPr, 'pPrChange')) {
        pPr.removeChild(pPrChange);
      }
      // CT_NumPr can record tracked numbering too.
      for (const numPr of getDirectChildrenByName(pPr, 'numPr')) {
        for (const name of ['numberingChange', 'ins']) {
          for (const change of getDirectChildrenByName(numPr, name)) numPr.removeChild(change);
        }
      }

      const rPr = getDirectChildrenByName(pPr, W.rPr)[0];
      if (!rPr) return;

      for (const child of Array.from(rPr.childNodes)) {
        if (child.nodeType !== 1) continue;
        const element = child as Element;
        // CT_ParaRPr revision children: w:ins, w:del, w:moveFrom, w:moveTo, w:rPrChange.
        if (
          isW(element, 'ins') ||
          isW(element, 'del') ||
          isW(element, 'moveFrom') ||
          isW(element, 'moveTo') ||
          isW(element, 'rPrChange')
        ) {
          rPr.removeChild(element);
        }
      }
      removeEmptyParagraphMarkProperties(paragraph);
    }

    function getInsertionRefNode(): Node | null {
      if (relativePosition === 'BEFORE') {
        const prev = prevElementSibling(anchorP);
        return isW(prev, W.bookmarkStart) ? prev : anchorP;
      }

      const next = nextElementSibling(anchorP);
      if (next && isW(next, W.bookmarkEnd)) return next.nextSibling;
      return anchorP.nextSibling;
    }

    // Choose a run in the formatting source to use as formatting template. A
    // caller may pin one unique visible source substring; legacy callers retain
    // the predominant-run behavior.
    const sourceVisibleRuns = getParagraphRuns(formattingSource);
    let templateRun: Element | null = null;
    let bestLen = -1;
    if (runStyleSourceText !== undefined) {
      const sourceText = sourceVisibleRuns.map((run) => run.text).join('');
      const start = sourceText.indexOf(runStyleSourceText);
      if (!runStyleSourceText || start < 0 || sourceText.indexOf(runStyleSourceText, start + runStyleSourceText.length) >= 0) {
        throw new Error('runStyleSourceText must identify one non-empty substring in the formatting source paragraph');
      }
      let offset = 0;
      const selectedRuns: Element[] = [];
      for (const tr of sourceVisibleRuns) {
        if (start < offset + tr.text.length && start + runStyleSourceText.length > offset) {
          selectedRuns.push(tr.r);
        }
        offset += tr.text.length;
      }
      const runPropertySignatures = new Set(selectedRuns.map((run) => {
        const rPr = getDirectChildrenByName(run, W.rPr)[0];
        return rPr?.toString() ?? '';
      }));
      if (selectedRuns.length === 0 || runPropertySignatures.size !== 1) {
        throw new Error('runStyleSourceText must occupy one direct run-formatting class');
      }
      templateRun = selectedRuns[0]!;
    } else {
      for (const tr of sourceVisibleRuns) {
        if (tr.text.length > bestLen) {
          bestLen = tr.text.length;
          templateRun = tr.r;
        }
      }
    }
    if (!templateRun) {
      const allRuns = Array.from(formattingSource.getElementsByTagNameNS(OOXML.W_NS, W.r));
      // The run of a footnote's number is raised; text in it would be too.
      templateRun = allRuns.find((run) => !holdsNoteMark(run)) ?? doc.createElementNS(OOXML.W_NS, 'w:r');
    }

    const paragraphsToInsert = newText.replace(/\r\n/g, '\n').split(/\n{2,}/);

    const insertedParagraphs: Element[] = [];
    const cursor: Node | null = getInsertionRefNode();

    for (let i = 0; i < paragraphsToInsert.length; i++) {
      const paraText = paragraphsToInsert[i]!;
      const newP = cloneParagraphShell(formattingSource, paraText, i);
      const newRun = cloneRunFormattingOnly(templateRun);
      appendTextToRun(newRun, paraText);

      // The source's pending changes are its own, whoever made them (#2065).
      clearRunPropertyRevisionMarkup(newRun);
      clearParagraphPropertyRevisionMarkup(newP);
      if (ctx) {
        addParagraphInsertionMarker(newP, ctx);
        const insertion = createRevisionContainer(doc, 'ins', ctx);
        insertion.appendChild(newRun);
        newP.appendChild(insertion);
      } else {
        newP.appendChild(newRun);
      }

      parent.insertBefore(newP, cursor);
      insertedParagraphs.push(newP);
    }

    const insertedIds: string[] = [];
    for (const newP of insertedParagraphs) {
      const id = insertSingleParagraphBookmark(doc, newP, this.paragraphBookmarkReservation);
      insertedIds.push(id);
    }

    const result: InsertParagraphResult = {
      newParagraphId: insertedIds[0]!,
      newParagraphIds: insertedIds,
    };
    if (styleSourceFallback) result.styleSourceFallback = true;
    return result;
  }

  setParagraphProperties(
    mutation: ParagraphPropertiesMutation,
    ctx?: RevisionContext,
  ): ParagraphPropertiesMutationResult {
    const result = setParagraphProperties(this.documentXml, mutation, ctx);
    if (result.affectedParagraphs > 0) {
      this.markMutated();
    }
    return result;
  }

  setParagraphSpacing(
    mutation: ParagraphSpacingMutation,
    ctx?: RevisionContext,
  ): ParagraphSpacingMutationResult {
    const result = setParagraphSpacing(this.documentXml, mutation, ctx);
    if (result.affectedParagraphs > 0) {
      this.markMutated();
    }
    return result;
  }

  getDirectParagraphNumbering(paragraphId: string): DirectParagraphNumbering | null {
    return getDirectParagraphNumbering(this.documentXml, paragraphId);
  }

  setDirectParagraphNumbering(
    mutation: ParagraphNumberingMutation,
    ctx?: RevisionContext,
  ): ParagraphNumberingMutationResult {
    const result = setDirectParagraphNumbering(
      this.documentXml,
      this.numberingXml,
      mutation,
      ctx,
    );
    if (result.changed) {
      this.markMutated();
    }
    return result;
  }

  /** Read the core (`docProps/core.xml`) and extended (`docProps/app.xml`) document properties. */
  async getDocumentProperties(): Promise<DocumentProperties> {
    return readDocumentProperties(this.zip);
  }

  /**
   * Set or remove core and extended document properties. Document properties
   * have no tracked-change form, so the write is a package mutation: callers
   * that account for untracked changes must record it themselves.
   */
  async setDocumentProperties(mutation: DocumentPropertiesMutation): Promise<DocumentPropertiesMutationResult> {
    const result = await setDocumentProperties(this.zip, mutation);
    if (result.changed) this.markMutated();
    return result;
  }

  getSections(): DocumentSection[] {
    return getDocumentSections(this.documentXml);
  }

  /** Every section's header and footer references, with inheritance resolved (#1050). */
  async getHeaderFooterSections(): Promise<{ sections: SectionHeaderFooters[]; evenAndOddHeaders: boolean }> {
    const relsText = await this.zip.readTextOrNull(this.partPaths.documentRels);
    return {
      sections: resolveSectionHeaderFooters(this.documentXml, relsText ? parseXml(relsText) : null, this.partPaths.document),
      evenAndOddHeaders: readEvenAndOddHeaders(await this.zip.readTextOrNull(this.partPaths.settings)),
    };
  }

  /** Paragraphs of a selected header/footer part in document order, with their `_bk_*` ids. */
  async getStoryParagraphs(partPath: string): Promise<Array<{ id: string | null; text: string }>> {
    return this.getPartParagraphs({ kind: 'headerFooter', partPath });
  }

  /** The selected header/footer part holding paragraph `bookmarkId`, or null. */
  async findStoryPartForParagraph(bookmarkId: string): Promise<string | null> {
    for (const partPath of await this.getSelectedHeaderFooterPartPaths()) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (xml && xml.includes(bookmarkId) && findParagraphByBookmarkId(parseXml(xml), bookmarkId)) return partPath;
    }
    return null;
  }

  /** Create or reuse a header/footer part and attach it to one section (#1052, #1200). */
  async setHeaderFooter(mutation: SetHeaderFooterMutation, ctx?: RevisionContext): Promise<SetHeaderFooterResult> {
    const result = await setHeaderFooterImpl(this.zip, this.documentXml, mutation, ctx, this.createdHeaderFooterRelationshipIds);
    for (const id of result.createdRelationshipIds) this.createdHeaderFooterRelationshipIds.add(id);
    if (result.changed) this.markMutated();
    return result;
  }

  insertSectionBreak(
    mutation: InsertSectionBreakMutation,
    ctx?: RevisionContext,
  ): InsertSectionBreakResult {
    const result = insertSectionBreak(
      this.documentXml,
      mutation,
      ctx,
      this.paragraphBookmarkReservation,
    );
    this.markMutated();
    return result;
  }

  setSectionPageNumberStart(
    mutation: SectionPageNumberMutation,
    ctx?: RevisionContext,
  ): SectionPageNumberMutationResult {
    const result = setSectionPageNumberStart(this.documentXml, mutation, ctx);
    if (result.changed) {
      this.markMutated();
    }
    return result;
  }

  updateSectionProperties(
    mutation: SectionPropertiesMutation,
    ctx?: RevisionContext,
  ): SectionPropertiesMutationResult {
    const result = updateSectionProperties(this.documentXml, mutation, ctx);
    if (result.changed) {
      this.markMutated();
    }
    return result;
  }

  setTableRowHeight(
    mutation: TableRowHeightMutation,
    ctx?: RevisionContext,
  ): TableRowHeightMutationResult {
    const result = setTableRowHeight(this.documentXml, mutation, ctx);
    if (result.affectedRows > 0) {
      this.markMutated();
    }
    return result;
  }

  setTableCellPadding(
    mutation: TableCellPaddingMutation,
    ctx?: RevisionContext,
  ): TableCellPaddingMutationResult {
    const result = setTableCellPadding(this.documentXml, mutation, ctx);
    if (result.affectedCells > 0) {
      this.markMutated();
    }
    return result;
  }

  /**
   * Extract tables from the document body.
   * Read-only operation — does not mutate document state.
   */
  extractTables(options?: ExtractTablesOptions): ExtractTablesResult {
    return extractTables(this.documentXml, options);
  }

  /**
   * Merge format-identical adjacent runs only (no redline simplification).
   * Useful as a pre-processing step before text search when runs may be fragmented.
   * Pass `{ preserveRsidIdentity: true }` from edit pipelines that must not
   * disturb rsid attributes on runs the caller did not touch (#286).
   */
  mergeRunsOnly(opts: MergeRunsOptions = {}): MergeRunsResult {
    // Normalization also strips rsid attributes from surviving single runs.
    // Those edits are absent from the public merge/proofing result counts.
    const stripsRsid = !opts.preserveRsidIdentity && this.getParagraphs().some((p) =>
      Array.from(p.getElementsByTagNameNS(OOXML.W_NS, W.r)).some((run) =>
        [run, ...Array.from(run.getElementsByTagName('*'))].some((el) =>
          Array.from(el.attributes).some((attr) => /^rsid/i.test(attr.localName ?? attr.name)),
        ),
      ),
    );
    const result = mergeRuns(this.documentXml, opts);
    if (result.runsMerged > 0 || result.proofErrRemoved > 0 || stripsRsid) {
      this.markMutated();
    }
    return result;
  }

  /**
   * Add a root comment anchored to a text range within a paragraph.
   *
   * Bootstraps comment parts if missing (idempotent).
   * Returns the allocated comment ID.
   */
  async addComment(params: {
    paragraphId: string;
    start?: number;
    end?: number;
    author: string;
    text: string;
    initials?: string;
    body?: import('./comments.js').CommentBodyParagraph[];
    /** Definition `w:date`, settable without a `RevisionContext` (#961); `null` writes none (#1103). */
    date?: string | null;
  }, ctx?: RevisionContext): Promise<AddCommentResult> {
    const p = findParagraphByBookmarkId(this.documentXml, params.paragraphId);
    if (!p) throw new Error(`Paragraph not found: ${params.paragraphId}`);

    assertParagraphAcceptsReference(p);
    await bootstrapCommentParts(this.zip);
    await this.refreshPartPaths();
    const result = await addCommentImpl(this.documentXml, this.zip, {
      paragraphEl: p,
      start: params.start,
      end: params.end,
      author: params.author,
      text: params.text,
      initials: params.initials,
      body: params.body,
      date: params.date,
    }, ctx);

    this.markMutated();
    return result;
  }

  /**
   * Add a threaded reply to an existing comment.
   *
   * Bootstraps comment parts if missing (idempotent).
   * Returns the allocated comment ID and parent ID.
   */
  async addCommentReply(params: {
    parentCommentId: number;
    author: string;
    text: string;
    initials?: string;
    body?: import('./comments.js').CommentBodyParagraph[];
    /** Definition `w:date`, settable without a `RevisionContext` (#961); `null` writes none (#1103). */
    date?: string | null;
  }, ctx?: RevisionContext): Promise<AddCommentReplyResult> {
    await bootstrapCommentParts(this.zip);
    await this.refreshPartPaths();
    const result = await addCommentReplyImpl(this.documentXml, this.zip, {
      parentCommentId: params.parentCommentId,
      author: params.author,
      text: params.text,
      initials: params.initials,
      body: params.body,
      date: params.date,
    }, ctx);

    this.markMutated();
    return result;
  }

  async getComments(): Promise<Comment[]> {
    return getCommentsImpl(this.zip, this.documentXml, this.getStylesModel(), parseThemeXml(this.themeXml));
  }

  async getComment(commentId: number): Promise<Comment | null> {
    return getCommentImpl(this.zip, this.documentXml, commentId);
  }

  /**
   * Delete a comment with its replies and their marks in every part.
   * `partsWithMarks` names the parts whose text had any.
   */
  async deleteComment(params: { commentId: number }, ctx?: RevisionContext): Promise<{ partsWithMarks: string[] }> {
    const partsWithMarks = await deleteCommentImpl(
      this.documentXml, this.zip, params, ctx, await this.getSelectedRevisionStoryPartPaths(),
    );
    await this.reloadFootnotesIfIn(partsWithMarks);
    this.markMutated();
    return { partsWithMarks };
  }

  async updateCommentBody(params: {
    commentId: number;
    text: string;
    body?: import('./comments.js').CommentBodyParagraph[];
  }): Promise<void> {
    await updateCommentBodyImpl(this.zip, params);
    this.markMutated();
  }

  /**
   * Convert selected root Word comments to footnotes in document order.
   * The method preflights the complete selection before mutating the package;
   * callers that need buffer-level atomicity should invoke it on a freshly
   * loaded document and publish only the returned serialization.
   *
   * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
   * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
   */
  async convertCommentsToFootnotes(
    options: ConvertCommentsToFootnotesOptions = {},
  ): Promise<ConvertCommentsToFootnotesReport> {
    const colors = [options.presentation?.prefixStyle?.color, options.presentation?.bodyStyle?.color];
    for (const color of colors) {
      if (color && !/^[0-9A-Fa-f]{6}$/.test(color)) {
        throw new Error(`Invalid Word color '${color}'; expected six hexadecimal digits`);
      }
    }
    const allowedHighlights = new Set([
      'black', 'blue', 'cyan', 'green', 'magenta', 'red', 'yellow', 'white',
      'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed',
      'darkYellow', 'darkGray', 'lightGray', 'none',
    ]);
    const highlights = [options.presentation?.prefixStyle?.highlight, options.presentation?.bodyStyle?.highlight];
    for (const highlight of highlights) {
      if (highlight && !allowedHighlights.has(highlight)) {
        throw new Error(`Invalid Word highlight '${highlight}'`);
      }
    }
    // Materialize stable paragraph bookmarks before comment-range extraction;
    // source DOCX files are not required to carry Safe DOCX anchors already.
    this.insertParagraphBookmarks('note-conversion');
    const roots = await this.getComments();
    const beforeFootnotes = (await this.getFootnotes()).length;
    const requested = options.commentIds ? new Set(options.commentIds) : null;
    const selected = requested ? roots.filter((comment) => requested.has(comment.id)) : roots;
    if (requested) {
      const found = new Set(selected.map((comment) => comment.id));
      const missing = [...requested].filter((id) => !found.has(id));
      if (missing.length) throw new Error(`Root comment IDs not found: ${missing.join(', ')}`);
    }

    const prepared = selected.map((comment) => {
      if (!comment.anchoredParagraphId || !comment.endParagraphId || comment.anchoredParagraphId !== comment.endParagraphId) {
        throw new Error(`Comment ID ${comment.id} does not have one supported paragraph anchor`);
      }
      if (comment.replies.length && !options.flattenThreads) {
        throw new Error(`Comment ID ${comment.id} has replies; pass flattenThreads to perform a lossy conversion`);
      }
      const paragraph = findParagraphByBookmarkId(this.documentXml, comment.anchoredParagraphId);
      if (!paragraph) throw new Error(`Comment ID ${comment.id} anchor was not found`);
      if (comment.endTextOffset !== undefined) {
        const paragraphText = getParagraphText(paragraph);
        if (comment.endTextOffset > paragraphText.length) {
          throw new Error(`Comment ID ${comment.id} has an invalid visible-text range endpoint`);
        }
      }
      const replyText = comment.replies.map((reply) => `\n${reply.author ? `${reply.author}: ` : ''}${reply.text}`).join('');
      return {
        comment,
        paragraph,
        visibleOffset: comment.endTextOffset,
        text: `${comment.text}${replyText}`,
      };
    });

    const converted: ConvertedCommentFootnote[] = [];
    if (prepared.length > 0) {
      await bootstrapFootnoteParts(this.zip);
      await this.refreshPartPaths();
    }
    for (const item of prepared) {
      // Insert first while the preflighted comment markers still identify the
      // source range. deleteComment removes only comment markers/references,
      // not the adjacent footnote run introduced here.
      const result = await addFootnoteImpl(this.documentXml, this.zip, {
        paragraphEl: item.paragraph,
        visibleOffset: item.visibleOffset,
        text: item.text,
        presentation: options.presentation,
      });
      await deleteCommentImpl(this.documentXml, this.zip, { commentId: item.comment.id });
      converted.push({
        commentId: item.comment.id,
        footnoteId: result.noteId,
        paragraphId: item.comment.anchoredParagraphId!,
        flattenedReplies: item.comment.replies.length,
      });
    }
    await this.refreshFootnotesXml();
    if (converted.length > 0) this.markMutated();
    return {
      selected: selected.length,
      converted,
      before: { comments: roots.length, footnotes: beforeFootnotes },
      after: { comments: (await this.getComments()).length, footnotes: (await this.getFootnotes()).length },
      lossy: converted.some((entry) => entry.flattenedReplies > 0),
    };
  }

  /**
   * Re-resolve part names after a bootstrap created a part: a part created
   * at the name a dangling relationship already targeted is only found by
   * resolving again (#1645).
   */
  private async refreshPartPaths(): Promise<void> {
    const fresh = await resolveDocxPartPaths(this.zip);
    // Only the parts bootstrap creates move. The main document and the
    // definition parts whose DOMs this session holds keep their loaded names.
    if (fresh.document !== this.partPaths.document) return;
    this.partPaths = {
      ...this.partPaths,
      comments: fresh.comments,
      commentsExtended: fresh.commentsExtended,
      people: fresh.people,
      footnotes: fresh.footnotes,
    };
    await this.zip.keepText(fresh.footnotes);
  }

  // ── Footnote methods ──────────────────────────────────────────────────

  private async refreshFootnotesXml(): Promise<void> {
    const text = await this.zip.readTextOrNull(this.partPaths.footnotes);
    this.footnotesXml = text ? parseXml(text) : null;
  }

  async getFootnotes(): Promise<Footnote[]> {
    return getFootnotesImpl(this.zip, this.documentXml, this.getStylesModel(), parseThemeXml(this.themeXml));
  }

  /**
   * Serialize the document to GitHub-Flavored Markdown. Convenience wrapper that wires the
   * structured document view (with inline formatting) and footnotes into
   * {@link serializeToMarkdown}. Markdown is intentionally lossy — see that serializer.
   *
   * Async because footnote extraction reads the footnotes part from the zip.
   */
  async toMarkdown(opts?: SerializeMarkdownOptions): Promise<string> {
    const { nodes } = this.buildDocumentView({ showFormatting: true });
    const footnotes = await this.getFootnotes();
    return serializeToMarkdown(nodes, footnotes, opts);
  }

  /**
   * Serialize the document to semantic HTML. Convenience wrapper that wires the structured
   * document view (with inline formatting) and footnotes into {@link serializeToHtml}. The
   * default output is a complete `<!DOCTYPE html>` document; pass `{ fragment: true }` for the
   * body-level elements only. This is the semantic tier — exact layout is not reproduced.
   *
   * Async because footnote extraction reads the footnotes part from the zip.
   */
  async toHtml(opts?: SerializeHtmlOptions): Promise<string> {
    const { nodes } = this.buildDocumentView({ showFormatting: true });
    const footnotes = await this.getFootnotes();
    return serializeToHtml(nodes, footnotes, opts);
  }

  /**
   * Serialize the document to plain text (no markup). Convenience wrapper that wires the
   * structured document view and footnotes into {@link serializeToPlainText}. All formatting
   * is stripped; block structure survives as blank-line-separated paragraphs, `- ` bullets,
   * and tab-separated table rows. Intentionally lossy — see that serializer.
   *
   * Uses the same `showFormatting: true` view as {@link toMarkdown} so the block structure
   * and injected `[^n]` footnote markers match; the inline tags it produces are then stripped.
   *
   * Async because footnote extraction reads the footnotes part from the zip.
   */
  async toPlainText(opts?: SerializePlainTextOptions): Promise<string> {
    const { nodes } = this.buildDocumentView({ showFormatting: true });
    const footnotes = await this.getFootnotes();
    return serializeToPlainText(nodes, footnotes, opts);
  }

  async getFootnote(noteId: number): Promise<Footnote | null> {
    return getFootnoteImpl(this.zip, this.documentXml, noteId, this.getStylesModel(), parseThemeXml(this.themeXml));
  }

  /**
   * Add a footnote anchored to a paragraph, optionally after specific text.
   *
   * Bootstraps footnote parts if missing (idempotent).
   * Returns the allocated footnote ID.
   */
  async addFootnote(params: {
    paragraphId: string;
    afterText?: string;
    visibleOffset?: number;
    text: string;
    presentation?: FootnoteNotePresentation;
  }, ctx?: RevisionContext): Promise<AddFootnoteResult> {
    const p = findParagraphByBookmarkId(this.documentXml, params.paragraphId);
    if (!p) throw new Error(`Paragraph not found: ${params.paragraphId}`);

    assertParagraphAcceptsReference(p);
    await bootstrapFootnoteParts(this.zip);
    await this.refreshPartPaths();
    const result = await addFootnoteImpl(this.documentXml, this.zip, {
      paragraphEl: p,
      afterText: params.afterText,
      visibleOffset: params.visibleOffset,
      text: params.text,
      presentation: params.presentation,
    }, ctx);

    await this.refreshFootnotesXml();
    this.markMutated();
    return result;
  }

  /**
   * Update the text content of an existing footnote.
   */
  async updateFootnoteText(params: { noteId: number; newText: string }, ctx?: RevisionContext): Promise<void> {
    await updateFootnoteTextImpl(this.zip, params, ctx);
    await this.refreshFootnotesXml();
    this.markMutated();
  }

  /**
   * Delete a footnote and its references from the document.
   */
  async deleteFootnote(params: { noteId: number }, ctx?: RevisionContext): Promise<void> {
    await deleteFootnoteImpl(this.documentXml, this.zip, params, ctx);
    await this.refreshFootnotesXml();
    this.markMutated();
  }

  /**
   * Return a deep clone of the internal document.xml DOM.
   * Callers can mutate the clone (e.g. acceptChanges / rejectChanges)
   * without affecting session state.
   */
  getDocumentXmlClone(): Document {
    return this.documentXml.cloneNode(true) as Document;
  }

  /**
   * Clones of the content stories the accept/reject sweeps visit, in their
   * order: document.xml first, then each supported side story present
   * (footnotes, endnotes, comments, glossary, and the header/footer parts a
   * section selects). Read-only revision inspection walks this list so it
   * checks exactly the stories accept/reject resolve.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1643
   */
  async getRevisionStoryClones(): Promise<Array<{ part: string; doc: Document }>> {
    const stories = [{ part: this.partPaths.document, doc: this.getDocumentXmlClone() }];
    for (const partPath of await this.getSelectedRevisionStoryPartPaths()) {
      const xml = await this.zip.readTextOrNull(partPath);
      if (xml) stories.push({ part: partPath, doc: parseXml(xml) });
    }
    return stories;
  }

  /**
   * Clones of the definition parts whose property-change records
   * accept/reject resolve in a records-only pass (see
   * `resolveStyleRevisions` / `resolveNumberingRevisions`), or null for a
   * part the package lacks.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1643
   */
  getRevisionDefinitionPartClones(): {
    styles: { part: string; doc: Document } | null;
    numbering: { part: string; doc: Document } | null;
  } {
    return {
      styles: this.stylesXml ? { part: this.partPaths.styles, doc: this.stylesXml.cloneNode(true) as Document } : null,
      numbering: this.numberingXml
        ? { part: this.partPaths.numbering, doc: this.numberingXml.cloneNode(true) as Document }
        : null,
    };
  }

  /** Snapshot supported current stories for managed revision ID seeding. */
  async getRevisionSeedDocuments(): Promise<Document[]> {
    const main = this.getDocumentXmlClone();
    // Select header/footer bindings from this same current DOM, not the ZIP's
    // last flushed document.xml. Never flush seed-only reads into the live ZIP.
    const stories = this.zip.fork();
    stories.writeText(this.partPaths.document, serializeXml(main));
    // Style-definition records (#1586) share the package-wide id space.
    const styles = this.stylesXml ? [this.stylesXml.cloneNode(true) as Document] : [];
    // So do numbering-level records (#1644).
    const numbering = this.numberingXml ? [this.numberingXml.cloneNode(true) as Document] : [];
    return [main, ...await getSidePartRevisionSeedDocs(stories), ...styles, ...numbering];
  }

  /**
   * Return a deep clone of the comments.xml DOM, or null if the document
   * has no comments part.
   */
  async getCommentsXmlClone(): Promise<Document | null> {
    const commentsText = await this.zip.readTextOrNull(this.partPaths.comments);
    if (!commentsText) return null;
    return parseXml(commentsText);
  }

  /** Return a deep clone of footnotes.xml, or null when the part is absent. */
  async getFootnotesXmlClone(): Promise<Document | null> {
    const footnotesText = await this.zip.readTextOrNull(this.partPaths.footnotes);
    if (!footnotesText) return null;
    return parseXml(footnotesText);
  }

  /** Return a source part's Relationships DOM, or null when it has none. */
  async getPartRelationshipsXmlClone(sourcePartPath: string): Promise<Document | null> {
    const relationshipsText = await this.zip.readTextOrNull(relationshipPartPath(sourcePartPath));
    if (!relationshipsText) return null;
    return parseXml(relationshipsText);
  }

  /**
   * Serialize the document to a .docx buffer.
   *
   * With `minimalReserialization` (requires `cleanBookmarks`), top-level body
   * blocks that no edit touched are restored element-for-element from the
   * original document.xml instead of carrying the open-time normalization
   * (proofErr stripping, run merging) to disk — so output diffs reflect the
   * actual edit blast radius. Edited/inserted blocks are emitted as-is.
   * Falls back to full re-serialization (blocksRestored: 0) when no original
   * text was captured or reconciliation fails.
   *
   * Each call captures an isolated archive snapshot before yielding. Bookmark
   * cleanup and serialization failures leave the live document and ZIP intact.
   *
   * With `fileDate`, every ZIP entry is written with that date instead of the
   * wall clock, so the bytes depend only on the document's content.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/408
   * @see https://github.com/UseJunior/safe-docx/issues/1110
   */
  /**
   * Header/footer parts without safe-docx paragraph bookmarks: a part whose
   * only change is the bookmarks gets its original bytes back, an edited part
   * keeps its edits without the bookmarks (#1051).
   */
  private async cleanStoryBookmarkOverrides(): Promise<Record<string, string>> {
    const overrides: Record<string, string> = {};
    for (const [partPath, original] of this.storyOriginalTexts) {
      const current = await this.zip.readTextOrNull(partPath);
      if (current === null) continue;
      const cleaned = parseXml(current);
      cleanupInternalBookmarks(cleaned, { preserveBookmarkIds: collectNamedBookmarkIds(parseXml(original)) });
      const cleanedXml = serializeXml(cleaned);
      overrides[partPath] = cleanedXml === serializeXml(parseXml(original)) ? original : cleanedXml;
    }
    return overrides;
  }

  async toBuffer(opts?: {
    cleanBookmarks?: boolean;
    minimalReserialization?: boolean;
    preserveOriginalBookmarks?: boolean;
    fileDate?: Date;
    /**
     * Without cleanBookmarks: still remove safe-docx paragraph ids from
     * header/footer parts, whose comparison baseline never carries them.
     */
    cleanStoryBookmarks?: boolean;
  }): Promise<{ buffer: Buffer; bookmarksRemoved: number; blocksRestored: number }> {
    const zipOptions = opts?.fileDate ? { fileDate: opts.fileDate } : undefined;
    // Capture the latest DOM for this export without writing output-only XML
    // into the live archive, including when ZIP generation rejects.
    const xmlWithBookmarks = serializeXml(this.documentXml);
    maybeCaptureEmittedDocumentXml(xmlWithBookmarks);

    if (opts?.cleanBookmarks) {
      const cloned = parseXml(xmlWithBookmarks);
      const preserveBookmarkIds =
        opts.preserveOriginalBookmarks && this.originalDocumentXmlText !== null
          ? collectNamedBookmarkIds(parseXml(this.originalDocumentXmlText))
          : undefined;
      const bookmarksRemoved = cleanupInternalBookmarks(cloned, { preserveBookmarkIds });
      let blocksRestored = 0;
      if (opts.minimalReserialization && this.originalDocumentXmlText !== null) {
        try {
          blocksRestored = restoreUntouchedBlocks(cloned, this.originalDocumentXmlText);
        } catch {
          // Reconciliation is best-effort; the fully re-serialized DOM is
          // always a correct (if non-minimal) save.
          blocksRestored = 0;
        }
      }
      const cleanedXml = serializeXml(cloned);
      const storyOverrides = await this.cleanStoryBookmarkOverrides();

      // Apply output-only XML to an isolated archive snapshot.
      maybeCaptureEmittedDocumentXml(cleanedXml);
      const buffer = await this.zip.toBuffer({ ...zipOptions, textOverrides: { ...storyOverrides, [this.partPaths.document]: cleanedXml } });
      return { buffer, bookmarksRemoved, blocksRestored };
    }

    const storyOverrides = opts?.cleanStoryBookmarks ? await this.cleanStoryBookmarkOverrides() : {};
    const buffer = await this.zip.toBuffer({ ...zipOptions, textOverrides: { ...storyOverrides, [this.partPaths.document]: xmlWithBookmarks } });
    return { buffer, bookmarksRemoved: 0, blocksRestored: 0 };
  }

  /**
   * Produce the CLEAN artifact for a write-time editing session (#126): accept
   * the AI actor's tracked edits on an *isolated copy* of this document — this
   * instance is left unmutated, so a paired tracked artifact can still be
   * serialized from it — then serialize with minimal reserialization against
   * THIS document's original on-disk document.xml.
   *
   * The isolation matters for the #408 guarantee. Loading the isolated copy
   * from a re-serialized buffer would reset its minimal-reserialization
   * baseline to the already-normalized text, so body blocks the AI never
   * touched would come back merely semantically equal (proofErr stripped, runs
   * merged) rather than byte-identical to the source. Carrying THIS document's
   * true baseline forward keeps untouched blocks pristine while accepted blocks
   * emit as their final text.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/408
   */
  async toAcceptedBuffer(
    selector: AiEditSelector,
    opts?: { cleanBookmarks?: boolean },
  ): Promise<{ buffer: Buffer; bookmarksRemoved: number; blocksRestored: number }> {
    const cleanBookmarks = opts?.cleanBookmarks ?? true;
    const isolated = await DocxDocument.load((await this.toBuffer({ cleanBookmarks: false })).buffer);
    isolated.originalDocumentXmlText = this.originalDocumentXmlText;
    isolated.storyOriginalTexts = new Map(this.storyOriginalTexts);
    await isolated.acceptAIEdits(selector);
    return isolated.toBuffer({ cleanBookmarks, minimalReserialization: cleanBookmarks });
  }
}
