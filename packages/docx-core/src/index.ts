/**
 * `@usejunior/docx-core`: the package root.
 *
 * The root keeps a name only if one of these holds (#1912):
 *   1. another workspace package's production code imports it;
 *   2. a README, the documentation, `examples/` or `site/` shows it in an import;
 *   3. an outside caller imports it;
 *   4. it appears in the declared type of a name kept under 1 to 3, or it is an
 *      error class that a kept function throws.
 *
 * Every name is listed, and nothing is re-exported with `export *`, so a new
 * export of an inner module does not become public by accident. Tracked-change
 * building blocks are exported from `./revisions`. Tests, scripts and benchmarks in
 * other packages take anything else they need from `./testing`, which is not published.
 * After a change here, regenerate API_REPORT.md
 * (`npm run generate:api-report -w @usejunior/docx-core`).
 */

// Packages, namespaces, fields and structural checks
export { WML } from './generated/ecma-376-vocabulary.js';
export { countOperation } from './shared/diagnostics/operationCounters.js';
export { DOCX_PATHS, DocxArchive } from './shared/docx/DocxArchive.js';
export { assertSafeZipEntryNames } from './shared/docx/zipEntryNames.js';
export {
  classifyFieldInstruction,
  type FieldEvaluationClass,
  type FieldInstructionClassification,
  type WordFieldKind,
} from './shared/field-semantics.js';
export {
  collectStrictFieldStructureIssues,
  FieldTraversal,
  validateFieldStructure,
  type FieldStory,
  type FieldStructureIssue,
} from './shared/field-structure.js';
export { A_NS, R_NS, W_NS, WP_NS } from './shared/ooxml/namespaces.js';
export {
  validateBookmarkIntegrity,
  validateNoteIntegrity,
  validateNumberingIntegrity,
  type BookmarkDiagnostics,
  type NoteDiagnostics,
  type NumberingDiagnostics,
} from './shared/validators/structural.js';

// Types shared with comparison
export {
  CorrelationStatus,
  DEFAULT_FORMAT_DETECTION_SETTINGS,
  DEFAULT_MOVE_DETECTION_SETTINGS,
  RUN_PROPERTY_FRIENDLY_NAMES,
  type FormatDetectionSettings,
  type MoveDetectionSettings,
  type WmlElement,
} from './core-types.js';

// Effective run-formatting resolution (#684): the resolver, the parsers that build its
// inputs and the types its signature references. Callers resolve formatting through this
// one implementation instead of reading declared w:rPr themselves.
export {
  extractAnnotationRunFormatting,
  extractEffectiveRunFormatting,
  extractStyleRunFormatting,
  parseStylesXml,
  parseThemeXml,
  type ParagraphAlignment,
  type RunFormatting,
  type StyleDef,
  type StyleRunFormatting,
  type StylesModel,
  type ThemeModel,
} from './primitives/styles.js';

// Reading and editing a document
export {
  AmbiguousRevisionOverlapError,
  type AiEditSelector,
  type AiRevisionOverlap,
} from './primitives/accept_ai_edits.js';
export {
  acceptedSectionBreakRemovalContainer,
  type AcceptChangesResult,
} from './primitives/accept_changes.js';
export type { BodyRunField } from './primitives/body_fields.js';
export {
  cleanupInternalBookmarks,
  collectBookmarkReservation,
  findParagraphByBookmarkId,
  getParagraphBookmarkId,
  insertParagraphBookmarks,
  insertSingleParagraphBookmark,
} from './primitives/bookmarks.js';
export { appendAll, maxOf } from './primitives/bounded_spread.js';
export { compareCodeUnits } from './primitives/code_unit_order.js';
export {
  addTrackedRangeComments,
  type AddCommentReplyResult,
  type AddCommentResult,
  type AddTrackedRangeCommentParams,
  type Comment,
  type CommentBodyParagraph,
  type CommentBodyRun,
  type CommentParagraph,
  type TrackedRevisionLocator,
  type TrackedRevisionType,
  type UnresolvedCommentThreadParent,
  type UnresolvedCommentThreadParentReason,
} from './primitives/comments.js';
export {
  assertTransitionalWordprocessingML,
  UnsupportedConformanceClassError,
  type ConformanceGateContext,
} from './primitives/conformance.js';
export {
  computeContentFingerprint,
  contentFingerprintMatches,
} from './primitives/content_fingerprint.js';
export {
  resolveCustomXmlRangeRevisions,
  type CustomXmlRangeResolution,
} from './primitives/custom_xml_range_revisions.js';
export {
  DocxDocument,
  type BodyPart,
  type ConvertCommentsToFootnotesOptions,
  type ConvertCommentsToFootnotesReport,
  type ConvertedCommentFootnote,
  type DocumentPart,
  type FormatTextAtRangeParams,
  type InsertParagraphParams,
  type InsertParagraphResult,
  type NormalizationResult,
  type ParagraphRef,
  type ReplaceTextAtRangeParams,
  type ReplaceTextParams,
  type StoredPart,
  type StoryParagraphTableContext,
} from './primitives/document.js';
export {
  DocumentPropertiesError,
  readDocumentProperties,
  validateDocumentPropertyValue,
  type AppDocumentPropertyName,
  type CoreDocumentPropertyName,
  type DocumentProperties,
  type DocumentPropertiesErrorCode,
  type DocumentPropertiesMutation,
  type DocumentPropertiesMutationResult,
  type WritableCoreDocumentPropertyName,
} from './primitives/document_properties.js';
export {
  collectInlineCommentMarkers,
  INLINE_COMMENT_MARKER_RUNTIME,
  tokenizeToonInline,
} from './primitives/document_view-comments.js';
export { isDeterministicHeadingSource } from './primitives/document_view-headings.js';
export {
  collectTableMarkerInfo,
  formatTableMarker,
  formatToonCommentLines,
  formatToonCommentsEndnotesBlock,
  formatToonDataLine,
  formatToonFootnotesEndnotesBlock,
  renderToon,
  renderToonWithCommentEndnotes,
  type ToonFootnoteEndnote,
} from './primitives/document_view-toon.js';
export type {
  DeterministicHeadingSource,
  DocumentStyleInfo,
  DocumentStyles,
  DocumentViewComment,
  DocumentViewCommentRange,
  DocumentViewNode,
  FormattingFingerprint,
  HeaderFormatting,
  HeadingSource,
  HeadingValue,
  HeuristicHeadingSource,
  ListMetadata,
  TableContext,
  ToonCommentMarker,
  ToonCommentMarkerMap,
  ToonInlineToken,
} from './primitives/document_view-types.js';
export { buildNodesForDocumentView } from './primitives/document_view.js';
export {
  childElements,
  findAllByTagName,
  findChildByTagName,
  getDirectChildrenByName,
  getLeafText,
  insertAfterElement,
  insertChildAt,
  isW,
  NODE_TYPE,
  removeAllByTagName,
  renameElement,
  unwrapAllByTagName,
  wrapElement,
} from './primitives/dom-helpers.js';
export {
  isEmptyNumberedParagraph,
  isParagraphMarkTrackedDeleted,
  paragraphHasVisibleContent,
} from './primitives/empty_numbered_paragraph.js';
export { SafeDocxError, type SafeDocxErrorCode } from './primitives/errors.js';
export {
  classifyRevisionStory,
  extractDefinitionRevisions,
  extractRevisions,
  type DefinitionPartInput,
  type DefinitionRevisionTarget,
  type ExtractRevisionsResult,
  type ParagraphRevision,
  type RevisionComment,
  type RevisionEntry,
  type RevisionStory,
  type RevisionType,
} from './primitives/extract_revisions.js';
export type {
  AddFootnoteResult,
  Footnote,
  FootnoteBodyParagraph,
  FootnoteNotePresentation,
  FootnoteParagraph,
  FootnoteReferencePoint,
  FootnoteRunStyle,
  FootnoteStyledRun,
} from './primitives/footnotes.js';
export type { FormattingMode } from './primitives/formatting_tags.js';
export {
  HeaderFooterError,
  type HeaderFooterErrorCode,
  type HeaderFooterKind,
  type HeaderFooterParagraphContent,
  type HeaderFooterRun,
  type HeaderFooterType,
  type PinnedFollowingSection,
  type ResolvedHeaderFooterReference,
  type SectionHeaderFooters,
  type SetHeaderFooterMutation,
  type SetHeaderFooterResult,
  type SetHeaderFooterSource,
} from './primitives/header_footer.js';
export {
  ParagraphPropertiesMutationError,
  type ParagraphJustification,
  type ParagraphPropertiesMutation,
  type ParagraphPropertiesMutationResult,
  type ParagraphSpacingMutation,
  type ParagraphSpacingMutationResult,
  type RowHeightRule,
  type SpacingLineRule,
  type TableCellPaddingMutation,
  type TableCellPaddingMutationResult,
  type TableRowHeightMutation,
  type TableRowHeightMutationResult,
} from './primitives/layout.js';
export { LabelType } from './primitives/list_labels.js';
export {
  resolveLocator,
  type Locator,
  type LocatorAssertionResult,
  type LocatorResolution,
  type LocatorStep,
} from './primitives/locator.js';
export {
  applyDocumentQuoteStyle,
  findUniqueSubstringMatch,
  type MatchMode,
  type UniqueSubstringMatchResult,
} from './primitives/matching.js';
export type {
  MergeRunsOptions,
  MergeRunsResult,
} from './primitives/merge_runs.js';
export { OOXML, W } from './primitives/namespaces.js';
export {
  convertCommentsToFootnotes,
  type ConvertCommentsToFootnotesResult,
} from './primitives/note_conversion.js';
export {
  advanceListLabel,
  getNumberingLevel,
  parseNumberingXml,
  type AbstractNum,
  type ListLabelSnapshot,
  type NumberingCounters,
  type NumberingLevel,
  type NumberingModel,
  type NumInstance,
} from './primitives/numbering.js';
export {
  listNumberingPropertyChanges,
  type NumberingPropertyChange,
  type NumberingRevisionFilter,
} from './primitives/numbering_revisions.js';
export {
  normalizeOpcRelationshipTarget,
  OpcRelationshipTargetError,
  type NormalizedOpcRelationshipTarget,
  type NormalizeOpcRelationshipTargetOptions,
  type OpcRelationshipTargetIssue,
  type OpcRelationshipTargetMode,
} from './primitives/opc-target.js';
export {
  buildParagraphIndex,
  type BuildParagraphIndexOptions,
  type IndexedField,
  type IndexedParagraphNode,
  type ParagraphIndex,
  type ParagraphNodeKind,
} from './primitives/paragraph-index.js';
export {
  computeParagraphListLabels,
  isBlankedParagraphWithDeletedMark,
  resolveParagraphNumbering,
  type ParagraphListLabel,
  type ParagraphNumberingSource,
  type ResolvedParagraphNumbering,
} from './primitives/paragraph_list_numbering.js';
export {
  isEmptyParagraphFormattingRun,
  retainLeadingParagraphFormatting,
} from './primitives/paragraph_merge_formatting.js';
export {
  ParagraphNumberingMutationError,
  type DirectParagraphNumbering,
  type ParagraphNumberingMutation,
  type ParagraphNumberingMutationErrorCode,
  type ParagraphNumberingMutationResult,
} from './primitives/paragraph_numbering.js';
export { canSafelyRemoveEmptyParagraph } from './primitives/paragraph_structure.js';
export {
  findRelatedPartPath,
  resolveDocxPartPaths,
  type DocxPartPaths,
  type MainDocumentRelatedPart,
  type PackagePartSource,
} from './primitives/part-paths.js';
export type { RejectChangesResult } from './primitives/reject_changes.js';
export {
  parseDocumentRels,
  parseRelationshipEntries,
  relationshipPartPath,
  type RelationshipEntry,
  type RelsMap,
} from './primitives/relationships.js';
export { applyCheckedEdit, type CheckedEdit, type DocumentEdit } from './primitives/checked_edit.js';
export {
  assertRevisionFidelity,
  readRevisionFidelityParts,
  RevisionFidelityViolation,
  type RevisionFidelityFailure,
  type RevisionFidelityOptions,
  type RevisionFidelityParts,
  type RevisionFidelitySide,
} from './primitives/revision_fidelity.js';
export {
  runContentVisibleLength,
  runContentVisibleText,
} from './primitives/run_content_visible_text.js';
export {
  auditSectPr,
  type SectPrAuditIssue,
  type SectPrAuditSummary,
  type SectPrBinding,
  type SectPrBindingKind,
  type SectPrBindingRole,
  type SectPrIssueType,
} from './primitives/sectPrAudit.js';
export {
  carryHeaderFooterRefsFromRemovedBoundary,
} from './primitives/section_boundary_references.js';
export {
  SectionMutationError,
  type DocumentSection,
  type InsertSectionBreakMutation,
  type InsertSectionBreakResult,
  type SectionBoundaryLocation,
  type SectionBreakType,
  type SectionMargins,
  type SectionMarginsMutation,
  type SectionMutationErrorCode,
  type SectionPageNumberMutation,
  type SectionPageNumberMutationResult,
  type SectionPageSize,
  type SectionPageSizeMutation,
  type SectionPropertiesMutation,
  type SectionPropertiesMutationResult,
  type SectionReference,
} from './primitives/sections.js';
export {
  hasHighlightTags,
  hasHyperlinkTags,
  stripAllInlineTags,
  stripHyperlinkTags,
} from './primitives/semantic_tags.js';
export {
  iterateSerializerBlocks,
  type SerializerBlock,
  type SerializerBlockOptions,
  type SerializerHeadingBlock,
  type SerializerListBlock,
  type SerializerParagraphBlock,
  type SerializerTableBlock,
} from './primitives/serialize_blocks.js';
export { isSafeHref, type SerializeHtmlOptions } from './primitives/serialize_html.js';
export type { SerializeMarkdownOptions } from './primitives/serialize_markdown.js';
export type { SerializePlainTextOptions } from './primitives/serialize_plaintext.js';
export {
  collectRunInHeadingIds,
  isRecognizedBondedInsertionPair,
  validateStructuralInsertions,
  type ResolvedInsertionContext,
  type StructuralDiagnostic,
  type StructuralDiagnosticEvidence,
  type StructuralDiagnosticSeverity,
  type StructuralValidationOptions,
  type StructuralValidator,
} from './primitives/structural_validation.js';
export {
  listStylePropertyChanges,
  type StylePropertyChange,
  type StylePropertyChangeHost,
  type StyleRevisionFilter,
} from './primitives/style_revisions.js';
export { projectSymbolRun } from './primitives/symbol_run_content.js';
export { resolveTableCellRevisions } from './primitives/table_cell_revisions.js';
export type {
  AbsorbTableCellParams,
  AbsorbTableCellResult,
  SplitTableCellParams,
  SplitTableCellResult,
  TableCellInterval,
} from './primitives/table_cells.js';
export type {
  ColumnInsertRowAction,
  DeleteTableColumnParams,
  DeleteTableColumnResult,
  InsertTableColumnParams,
  InsertTableColumnResult,
} from './primitives/table_columns.js';
export { inventoryTableOccupancy, TableOccupancyError } from './primitives/table_occupancy.js';
export type {
  DeleteTableRowParams,
  DeleteTableRowResult,
  InsertTableRowParams,
  InsertTableRowResult,
} from './primitives/table_rows.js';
export {
  extractTables,
  type ExtractedTable,
  type ExtractedTableCell,
  type ExtractedTableRow,
  type ExtractTablesOptions,
  type ExtractTablesResult,
  type MergedCellDiagnostic,
} from './primitives/tables.js';
export {
  formatTrackedInsertionTextRange,
  getParagraphRuns,
  getParagraphText,
  removeEmptyBookmarkedNumberedParagraph,
  replaceParagraphTextRange,
  type AddRunProps,
  type ReplacementControls,
  type ReplacementPart,
  type ReplaceParagraphTextRangeOptions,
  type RunFormattingSegment,
  type TextRangeRunFormat,
  type TextRun,
} from './primitives/text.js';
export type {
  AiRevisionDiagnostic,
  AiRevisionSeverity,
  AiRevisionValidationTouchedContext,
  ValidateAiRevisionsResult,
} from './primitives/validate_ai_revisions.js';
export type {
  ValidateDocumentResult,
  ValidationWarning,
} from './primitives/validate_document.js';
export {
  getAttributeSafe,
  getFirstChild,
  type AttributeSafeOptions,
} from './primitives/xml-helpers.js';
export {
  findUnparseableXmlPart,
  IGNORE_XML_DIAGNOSTICS,
  isUnattributedXmlParseError,
  isXmlPartPath,
  parseXml,
  serializeXml,
  stripXmlLeadingNoise,
  withXmlDiagnosticSink,
  withXmlParseHardening,
  XML_DECL,
  XmlNamespaceRedeclarationError,
  XmlParseLimitError,
  XmlPartParseError,
  type ParseXmlOptions,
  type XmlDiagnosticLevel,
  type XmlDiagnosticSink,
  type XmlDoc,
  type XmlParseHardening,
} from './primitives/xml.js';
export { DocxZip, inspectZipEntries, ZIP_EPOCH, type ZipEntryInfo } from './primitives/zip.js';

// Revision ids and context; the other revision names are in ./revisions
export {
  createRevisionContext,
  type RevisionContext,
  type RevisionContextOptions,
} from './revisions/emit.js';
export { inferStartingRevisionIdState, type RevisionIdState } from './revisions/ids.js';

// From-scratch generation (OpenSpec capability: docx-generation)
export {
  BookmarkNameError,
  bookmarkNameForSlug,
  bookmarkNamesForSlugs,
  type BookmarkNameErrorCode,
} from './generation/bookmark-names.js';
export { generateDocx, type GenerateDocxOptions } from './generation/compile.js';
export { tableOfContentsInstruction } from './generation/emit/run.js';
export {
  GenerationInternalError,
  GenerationSpecError,
  type GenerationSpecErrorCode,
} from './generation/errors.js';
export {
  checkGeneratedPackage,
  type StructuralCheckOptions,
  type StructuralCheckResult,
  type StructuralIssue,
} from './generation/structural-checks.js';
export {
  FOOTNOTE_NUMBER_SEPARATORS,
  type BlockSpec,
  type BorderSpec,
  type BreakSpec,
  type CommentRangeSpec,
  type CrossReferenceNumber,
  type CrossReferenceShow,
  type CrossReferenceSpec,
  type DocumentCompatibilitySpec,
  type DocumentDefaultsSpec,
  type DocumentMetaSpec,
  type DocumentSpec,
  type DraftingNoteSpec,
  type FieldSpec,
  type FootnoteNumberSeparator,
  type FootnoteSpec,
  type HeaderFooterSet,
  type HeaderFooterSpec,
  type InlineSpec,
  type NumberingInstanceSpec,
  type NumberingLevelFormat,
  type NumberingLevelOverrideSpec,
  type NumberingLevelSpec,
  type NumberingSpec,
  type PageReferenceSpec,
  type ParagraphSpec,
  type RunProps,
  type RunSpec,
  type SectionSpec,
  type StyleSpec,
  type TableBorders,
  type TableCellSpec,
  type TableOfContentsEntrySpec,
  type TableOfContentsFieldSpec,
  type TableRowSpec,
  type TableSpec,
  type TabSpec,
  type TabStopSpec,
} from './generation/types.js';

// Runtime helpers that work in Node and in browsers
export { createHash } from './runtime/hash.js';
export { posix } from './runtime/posix.js';
