/**
 * Document comparison for callers who install only `@usejunior/safe-docx`:
 * `compareDocuments`, its error handling, and the types their signatures need
 * (#1912). Every name is listed, so a new export of `@usejunior/docx-compare`
 * does not become public here by accident. Keep the values in step with compare.js.
 */
export {
  ComparisonError,
  DocumentTooLargeError,
  compareDocuments,
  comparisonErrorInfo,
} from '@usejunior/docx-compare';

export type {
  AncillaryBindingLocator,
  AncillaryFieldEvidence,
  AncillaryFieldInstructionKind,
  AncillaryFieldLocator,
  AncillaryFieldRangeEvidence,
  AncillarySelectedBindingSummary,
  AncillaryStorySummary,
  CompareOptions,
  CompareResult,
  CompareRevisionGrouping,
  CompareStats,
  ComparisonDegradation,
  ComparisonDegradationKind,
  ComparisonDiagnostics,
  ComparisonErrorFamily,
  ComparisonErrorOptions,
  ComparisonLimits,
  ComparisonParagraphCounts,
  UnrepresentedChange,
  UnrepresentedChangeKind,
  UnrepresentedChangeScope,
  UnrepresentedContentControlChange,
  UnrepresentedDrawingChange,
  UnrepresentedNoteSeparatorChange,
  UnrepresentedNumberingChange,
  UnrepresentedPictureChange,
  UnrepresentedSettingChange,
  UnrepresentedStyleChange,
  UnrepresentedTableChange,
} from '@usejunior/docx-compare';
