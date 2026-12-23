/**
 * DOCX comparison and redline generation.
 *
 * This package owns comparison-time reconstruction. Core OOXML primitives live
 * in `@usejunior/docx-core`; comparison depends on core, never the reverse.
 */

import { atComparisonBoundary } from './boundary.js';
import { comparisonOptionError } from './errors.js';
import { compareAdmittedDocuments } from './tagged/pipeline.js';
import { admitComparisonInputs } from './admission.js';
import { COMPARISON_ERROR_DETAILS } from './redaction.js';
import { alignEvenAndOddHeaders } from './tagged/evenAndOddHeadersAlignment.js';
import { assertComparisonRevisionFidelity } from './tagged/revisionFidelity.js';
import { COMPARE_REVISION_GROUPINGS, DEFAULT_COMPARE_REVISION_GROUPING, type CompareOptions, type CompareResult } from './compare-types.js';
export { UnsupportedTableTopologyComparisonError } from './tagged/tableTopologyGuard.js';

const REMOVED_COMPARISON_OPTIONS = [
  'reconstructionMode',
  'comparisonStrategy',
  'engine',
  'premergeRuns',
  'maxWordRefinementChangeRanges',
] as const;

export {
  COMPARE_REVISION_GROUPINGS,
  DEFAULT_COMPARE_REVISION_GROUPING,
  parseCompareRevisionGrouping,
} from './compare-types.js';

export type {
  ComparisonLimits,
  ComparisonDegradation,
  ComparisonDegradationKind,
  ComparisonDiagnostics,
  CompareOptions,
  CompareRevisionGrouping,
  CompareResult,
  CompareStats,
  AncillaryBindingLocator,
  AncillaryFieldEvidence,
  AncillaryFieldInstructionKind,
  AncillaryFieldLocator,
  AncillaryFieldRangeEvidence,
  AncillaryHeaderFooterStoryLocator,
  AncillaryNoteStoryLocator,
  AncillaryPackageLocator,
  AncillarySelectedBindingSummary,
  AncillaryStoryLocator,
  AncillaryStorySafetyCategory,
  AncillaryStorySafetyIssue,
  AncillaryStorySummary,
  ParagraphTopologyMismatchDetails,
  ParagraphPropertyMismatchDetails,
  UnrepresentedChange,
  UnrepresentedChangeKind,
  UnrepresentedChangeScope,
  UnrepresentedContentControlChange,
  UnrepresentedDrawingChange,
  UnrepresentedPictureChange,
  UnrepresentedTableChange,
  UnrepresentedNumberingChange,
  UnrepresentedStyleChange,
  UnrepresentedSettingChange,
  UnrepresentedNoteSeparatorChange,
  TaggedPublicationSafetyCheckName,
  TaggedPublicationSafetyChecks,
} from './compare-types.js';

/**
 * Compare two DOCX documents and produce a document with track changes.
 *
 * @param original - The original document.
 * @param revised - The revised document.
 * @param options - Comparison options.
 * @returns The comparison result with track changes markup.
 */
export async function compareDocuments(
  original: Uint8Array,
  revised: Uint8Array,
  options: CompareOptions = {},
): Promise<CompareResult> {
  return atComparisonBoundary(() => runCompareDocuments(original, revised, options), options);
}

async function runCompareDocuments(
  original: Uint8Array,
  revised: Uint8Array,
  options: CompareOptions,
): Promise<CompareResult> {
  for (const option of REMOVED_COMPARISON_OPTIONS) {
    if (Object.hasOwn(options, option)) {
      throw comparisonOptionError(
        `Unsupported comparison option: ${option}. ` +
        'Comparison now always publishes the revised-based tagged result.',
      );
    }
  }
  const {
    limits,
    author,
    revisionFidelity,
    date,
    ignoreFormatting,
    detectMoves,
    revisionGrouping = DEFAULT_COMPARE_REVISION_GROUPING,
  } = options;
  if (options.errorDetail !== undefined && !COMPARISON_ERROR_DETAILS.includes(options.errorDetail)) {
    throw comparisonOptionError(
      `Unsupported errorDetail: ${String(options.errorDetail)}. Expected one of: ${COMPARISON_ERROR_DETAILS.join(', ')}.`,
    );
  }
  if (!COMPARE_REVISION_GROUPINGS.includes(revisionGrouping)) {
    throw comparisonOptionError(
      `Unsupported revisionGrouping: ${String(revisionGrouping)}. ` +
      `Expected one of: ${COMPARE_REVISION_GROUPINGS.join(', ')}.`,
    );
  }

  if (date !== undefined && date !== null && !(date instanceof Date && !Number.isNaN(date.getTime()))) {
    throw comparisonOptionError('Unsupported date: expected a valid Date, null (omit w:date) or undefined (now).');
  }
  const admitted = await admitComparisonInputs(original, revised, limits);
  const originalBookmarkNames = revisionFidelity === true ? new Map<string, string>() : undefined;
  const tagged = await compareAdmittedDocuments(original as Buffer, revised as Buffer, {
    author,
    onOriginalBookmarkRenames: originalBookmarkNames && (renames => {
      for (const [source, generated] of renames) originalBookmarkNames.set(generated, source);
    }),
    date: date ?? undefined,
    formatDetection:
      ignoreFormatting === undefined
        ? undefined
        : { detectFormatChanges: !ignoreFormatting },
    moveDetection:
      detectMoves === undefined
        ? undefined
        : { detectMoves },
    revisionGrouping,
  }, date === null, admitted);

  const document = tagged.document;
  if (originalBookmarkNames) {
    // The redline carries `w:evenAndOddHeaders` on when either input has it
    // on (#1665), so fidelity is read with both inputs under that switch.
    const aligned = await alignEvenAndOddHeaders(original as Buffer, revised as Buffer);
    await assertComparisonRevisionFidelity(aligned.original, aligned.revised, document, originalBookmarkNames);
  }
  return {
    document,
    stats: tagged.stats,
    engine: tagged.engine,
    ...(tagged.unrepresentedChanges === undefined
      ? {}
      : { unrepresentedChanges: tagged.unrepresentedChanges }),
    ...(tagged.ancillaryFieldEvidence === undefined
      ? {}
      : { ancillaryFieldEvidence: tagged.ancillaryFieldEvidence }),
    ...(tagged.diagnostics === undefined ? {} : { diagnostics: tagged.diagnostics }),
  };
}

export {
  ComparisonError,
  ComparisonInputError,
  ComparisonInternalError,
  ComparisonTimeoutError,
  DocumentTooLargeError,
  COMPARISON_ERROR_FAMILIES,
  comparisonErrorInfo,
  type ComparisonErrorFamily,
  type ComparisonErrorOptions,
  type ComparisonParagraphCounts,
} from './errors.js';
export { NoteDefinitionComparisonDeclinedError } from './tagged/ancillaryNoteComparison.js';
export { DEFAULT_COMPARISON_LIMITS } from './admission.js';
export { COMPARISON_ERROR_DETAILS, type ComparisonErrorDetail } from './redaction.js';
export * from './move-detection.js';
export {
  areRunPropertiesEqual,
  areNormalizedRunPropertiesEqual,
  categorizePropertyChanges,
  getChangedPropertyNames,
  normalizeRunProperties,
} from './propertyNaming.js';
export { extractRoundTripComparisonText } from './fieldComparisonSemantics.js';
export {
  formatUnrepresentedChangeWarnings,
  summarizeUnrepresentedChanges,
} from './unrepresented-change-warnings.js';
export {
  canonicalizeParagraphPropertiesForIdentity,
  compareFormattingFidelity,
  compareProjectedFormattingFidelity,
  compareSourceProjectedFormattingFidelity,
  type FormattingScope,
  type FormattingDivergenceKind,
  type FormattingDivergence,
  type FormattingDimensionTally,
  type FormattingFidelityReport,
  type ProjectedFormattingFidelity,
} from './tagged/formattingFidelity.js';
export {
  acceptAllChanges,
  rejectAllChanges,
  extractTextWithParagraphs,
  normalizeText,
  compareTexts,
} from './tagged/trackChangesAcceptorAst.js';
export {
  validateFieldStructure,
  TaggedPublicationSafetyError,
} from './tagged/pipeline.js';
export { parseDocumentXml } from './tagged/xmlToWmlElement.js';
export { UnsupportedBlockContainerRevisionError } from './tagged/taggedTreeSerializer.js';
export {
  AncillaryStorySafetyError,
} from './tagged/ancillaryFieldSafety.js';
export {
  UnsupportedTextBoxRevisionError,
  assertTextBoxContentUnchanged,
} from './tagged/textBoxRevisionSafety.js';
export type { TextBoxRevisionChange } from './tagged/textBoxRevisionSafety.js';
export { alignComparisonSequences, tokenizeComparisonText } from './textAlignment.js';
export {
  MC_NAMESPACE,
  groupElementsByTagNameNS,
  selectAlternateContentBranch,
  selectedElementsByTagNameNS,
} from './markupCompatibility.js';
export type {
  MarkupCompatibilityGroup,
  MarkupCompatibilityOptions,
  RequiredNamespace,
} from './markupCompatibility.js';
