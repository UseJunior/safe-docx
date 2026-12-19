// Re-export shared utilities
export * from './shared/ooxml/namespaces.js';
export * from './generated/ecma-376-vocabulary.js';
export { inventoryTableOccupancy, TableOccupancyError } from './primitives/table_occupancy.js';
export * from './shared/ooxml/types.js';
export * from './shared/docx/DocxArchive.js';
export { assertSafeZipEntryNames } from './shared/docx/zipEntryNames.js';
export {
  countOperation,
  isCountingOperations,
  startOperationCounting,
  stopOperationCounting,
} from './shared/diagnostics/operationCounters.js';
export * from './shared/field-structure.js';
export * from './shared/field-semantics.js';
export * from './shared/validators/structural.js';

// Re-export core WmlComparer types
export * from './core-types.js';

// Re-export numbering utilities
export * from './numbering.js';

// Re-export footnote utilities
export * from './footnotes.js';

// Re-export primitives (editing, DOM helpers, document operations)
export * from './primitives/index.js';
export * from './primitives/schema-corpus-capture.js';
export * from './primitives/xml-helpers.js';
export {
  allocateRevisionId,
  buildPPrChangeElement,
  buildSectPrBaseSnapshot,
  buildTcPrChangeElement,
  buildTrPrChangeElement,
  buildTrPrBaseSnapshot,
  buildRPrChangeElement,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  inferStartingRevisionIdState,
  escapeXmlAttr,
  formatDate,
  prepareElementForDeletion,
  convertSerializedDeletionContent,
  wrapSerializedContentWithDel,
  wrapSerializedContentWithIns,
  wrapElementWithDel,
  wrapElementWithIns,
} from './primitives/track-changes-emitter.js';
export { RevisionIdAllocator } from './primitives/revision-id-allocator.js';
export { getSidePartRevisionSeedDocs } from './revisions/parts.js';
export type {
  RevisionContext,
  RevisionContextOptions,
  RevisionIdState,
} from './primitives/track-changes-emitter.js';

// Effective run-formatting resolution (issue #684). These names already reach
// the entry point through the star exports above; they are restated explicitly
// because they are a deliberate public surface, not incidental barrel spillage:
// external consumers — scripts/check_docx_formatting_loss.mjs today, the
// formatting-convention detector planned in #687 — resolve formatting through
// this one implementation instead of re-reading declared w:rPr and drifting.
// The set is the minimum coherent surface: the resolver, the parsers that
// build its styles/theme inputs, and the types its signature references.
export {
  parseStylesXml,
  parseThemeXml,
  extractEffectiveRunFormatting,
  type StylesModel,
  type ThemeModel,
  type StyleDef,
  type RunFormatting,
} from './primitives/styles.js';

// Synthetic-DOCX fixture builders re-exported for downstream packages' test suites
// (odf-core's DOCX→ODT conversion tests build their inputs with these). They live under
// `integration/` because `src/testing/**` is excluded from the package build.
export {
  buildSyntheticDocx,
  buildDocxFromParts,
  type SyntheticDocxOptions,
  type DocxPartsOptions,
} from './integration/synthetic-docx-fixture.js';

// From-scratch generation (OpenSpec capability: docx-generation). Public as of
// the final phase of add-docx-generation: compatibility matrix recorded, all
// scenario coverage enforced strictly in CI.
export {
  generateDocx,
  type GenerateDocxOptions,
  GenerationSpecError,
  GenerationInternalError,
  type GenerationSpecErrorCode,
  checkGeneratedPackage,
  type StructuralCheckOptions,
  type StructuralCheckResult,
  type StructuralIssue,
  BOOKMARK_NAME_MAX_LENGTH,
  BookmarkNameError,
  bookmarkNameForSlug,
  bookmarkNamesForSlugs,
  isWordBookmarkName,
  type BookmarkNameErrorCode,
  CROSS_REFERENCE_NUMBERS,
  CROSS_REFERENCE_SHOWS,
  FOOTNOTE_NUMBER_SEPARATORS,
  tableOfContentsEntryInstruction,
  tableOfContentsInstruction,
  pageReferenceInstruction,
} from './generation/index.js';

export {
  REVISION_ANNOTATION_ELEMENT_NAMES,
  REVISION_ID_ELEMENT_NAMES,
  REVISION_ID_ELEMENT_NAME_SET,
  REVISION_WRAPPER_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
} from './revisions/vocabulary.js';
export type {
  BlockSpec,
  BorderSpec,
  BreakSpec,
  CommentRangeSpec,
  CrossReferenceNumber,
  CrossReferenceShow,
  CrossReferenceSpec,
  DocumentCompatibilitySpec,
  DocumentDefaultsSpec,
  DocumentMetaSpec,
  DocumentSpec,
  DraftingNoteSpec,
  FieldSpec,
  FootnoteNumberSeparator,
  FootnoteSpec,
  HeaderFooterSet,
  HeaderFooterSpec,
  InlineSpec,
  NumberingInstanceSpec,
  NumberingLevelFormat,
  NumberingLevelOverrideSpec,
  NumberingLevelSpec,
  NumberingSpec,
  ParagraphSpec,
  RunProps,
  RunSpec,
  SectionSpec,
  StyleSpec,
  TableBorders,
  TableCellSpec,
  PageReferenceSpec,
  TableOfContentsEntrySpec,
  TableOfContentsFieldSpec,
  TableRowSpec,
  TableSpec,
  TabSpec,
  TabStopSpec,
} from './generation/index.js';

export { hash, createHash } from './runtime/hash.js';
export { posix } from './runtime/posix.js';
export { toBase64 } from './runtime/bytes.js';

export * from './primitives/revision_fidelity.js';
