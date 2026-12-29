/** Revised-base tagged comparison package pipeline. */

import { XMLSerializer } from '@xmldom/xmldom';
import { createHash } from '@usejunior/docx-core';
import { posix } from '@usejunior/docx-core';
import {
  assertTransitionalWordprocessingML,
  auditSectPr,
  findUnparseableXmlPart,
  isUnattributedXmlParseError,
  normalizeOpcRelationshipTarget,
  parseXml,
  OOXML,
} from '@usejunior/docx-core';
import { DocxArchive, XmlPartParseError, countOperation } from '@usejunior/docx-core';
import type {
  CompareResult,
  CompareStats,
  AncillaryFieldEvidence,
  ParagraphTopologyMismatchDetails,
  ReconstructionBookmarkMismatchDetails,
  ReconstructionBookmarkMismatchSummary,
  ReconstructionIdDelta,
  ReconstructionIdDeltaSummary,
  ReconstructionSafetyFailureSummary,
  ReconstructionSafetyFailureDetails,
  ReconstructionTextMismatchSummary,
  ReconstructionTextMismatchDetails,
  TaggedPublicationSafetyCheckName,
  TaggedPublicationSafetyChecks,
  RevisionAttribution,
  UnrepresentedChange,
} from '../compare-types.js';
import type {
  MoveDetectionSettings,
  FormatDetectionSettings,
} from '@usejunior/docx-core';
import {
  DEFAULT_MOVE_DETECTION_SETTINGS,
  DEFAULT_FORMAT_DETECTION_SETTINGS,
} from '@usejunior/docx-core';
import {
  parseDocumentXml,
  findBody,
  serializeToXml,
} from './xmlToWmlElement.js';
import { childElements, findAllByTagName } from '@usejunior/docx-core';
import {
  acceptAllChanges,
  rejectAllChanges,
  compareTexts,
  normalizeLayoutPreservingText,
} from './trackChangesAcceptorAst.js';
import {
  detectUnrepresentedChanges,
  refuseUnreportedBlockContainer,
  respelledStorySlots,
  subtractRepresentedPackageChanges,
} from './unrepresentedChanges.js';
import { normalizeExplicitStorySlots, reportSlotChangesAgainstInputs } from './storySlotNormalization.js';
import { withConventionalPartPaths } from './conventionalPartPaths.js';
import { describeUntrackedStoryWording, type KeptLinkAddress } from './untrackedStoryWording.js';
import { alignEvenAndOddHeaders } from './evenAndOddHeadersAlignment.js';
import { storedEntry } from './storedPartPath.js';
import { auditPicturePayloads, payloadSwappedRelationshipIds } from './picturePayload.js';
import {
  type NumberingIntegrationOptions,
  DEFAULT_NUMBERING_OPTIONS,
} from './numberingIntegration.js';
import { styleDefinitionPass } from './styleDefinitionRevisions.js';
import { checkTimeBudget } from '../timeBudget.js';
import { listNumberingDefinitionChanges } from './numberingDefinitionRevisions.js';
export {
  validateFieldStructure,
  type FieldStory,
} from '@usejunior/docx-core';
import {
  validateFieldStructure,
  type FieldStory,
} from '@usejunior/docx-core';
import {
  AUXILIARY_PARTS,
  parseEntries,
  renumberCollidingAuxiliaryIds,
  restampCollidingCommentParaIds,
  type AuxiliaryPartDescriptor,
} from './auxiliaryIdCollision.js';
import {
  importReferencedRelationships,
  planStoryRelationshipImport,
  renumberCollidingRelationshipIds,
} from './relationshipIdCollision.js';
import {
  AncillaryStorySafetyError,
  canonicalNoteId,
  evaluateAncillaryFieldSafety,
} from './ancillaryFieldSafety.js';
import {
  extractRoundTripComparisonText,
  extractRoundTripParagraphTopology,
  extractRoundTripParagraphProperties,
} from '../fieldComparisonSemantics.js';
import { markWholeTrackedContainers } from './emptiedBlockContainers.js';
import {
  compareParagraphProperties,
  finalMarkParagraphStays,
  finalParagraphMarkResolvesAway,
  projectWithSurvivingMarkProperties,
  stampSurvivingMarkProperties,
} from './paragraphPropertyParity.js';

export { finalParagraphMarkResolvesAway };

/** `project(xml)` after {@link stampSurvivingMarkProperties}; `projected` when nothing needed stamping. */
function survivingMarkProjection(
  xml: string,
  projection: 'accept' | 'reject',
  project: (xml: string) => string,
  projected: string,
): string {
  const root = parseDocumentXml(xml);
  return stampSurvivingMarkProperties(root, projection) ? project(serializeToXml(root)) : projected;
}
import { suppressVolatileTocPagerefCacheRevisions } from './tocPagerefCache.js';
import {
  buildTaggedTreePublication,
  consumeTaggedPublicationStatistics,
} from './taggedTreeShadow.js';
import {
  bodyTableFootprint,
  findTableFootprintMismatch,
  UnsupportedTableTopologyComparisonError,
} from './tableTopologyGuard.js';
import {
  compareSourceProjectedFormattingFidelity,
  formattingLocations,
  type FormattingDivergence,
  type ProjectedFormattingFidelity,
} from './formattingFidelity.js';
import { resolveTaggedRevisionAttributions } from './taggedTreeSerializer.js';
import { enforceConsumerCompatibility } from './consumerCompatibility.js';
import { coalesceProjectionEquivalentBookmarkSplits } from './bookmarkSplitCoalescing.js';
import { leadsToPackagePart } from './relationshipTarget.js';
import { keepThreadsOfDeletedReplies } from './keptReplies.js';
import { separateRepeatedComments } from './repeatedComments.js';
import { canonicalizeNoteArchiveIds, copiedParagraphNoteIds } from './noteReferenceIdentity.js';
import { alignRenumberedNoteIds, moveNotesOffReservedIds } from './noteRenumberAlignment.js';
import { alignedInlineNoteAnchorPair } from './inlineFootnoteAnchorPair.js';
import { markLifecycleNoteBodies, separateNoteReferencesInLifecycleOrder } from './noteLifecycleMarking.js';
import {
  collectBookmarkReferenceNamesInXml,
  collectWordPartBookmarkNames,
  createOriginalBookmarkRenameMap,
  disambiguateOriginalBookmarkIds,
  renameOriginalBookmarkTargetsAcrossWordParts,
  writeBookmarkLinksAsAnchors,
} from './bookmarkProjectionCompatibility.js';
import {
  allocateRevisionId,
  createRevisionIdState,
  formatDate,
  reserveRevisionId,
  reserveRevisionIds,
} from '@usejunior/docx-core/revisions';
import {
  holdsAnnotationIds,
  renumberDuplicateRevisionIds,
  renumberDuplicateRevisionIdsAcrossParts,
} from './revisionMarkup.js';
import { removeDuplicateParagraphIds } from './paragraphIdUniqueness.js';
import {
  assembleTextBoxStoryComparison,
  assertAncillaryTextBoxStoryProjection,
  acceptedStoryBindingsMatch,
  assertListedStoryPartsCompared,
  assertAssembledBodyRoundTrip,
  type BlankSlotParts,
  deletedAncillaryStoryOutputPaths,
  displacedLifecycleStoryXml,
  markDeletedAncillaryStoryParagraphs,
  markInsertedAncillaryStoryParagraphs,
  markTrackedTextBoxLifecycles,
  prepareTextBoxStoryComparison,
  type TextBoxStoryComparisonPlan,
  type TextBoxStoryInput,
  rejectedSelectedAncillaryStoryPaths,
  revisionWrapsTableStructure,
  sectionAlignedOrdinaryStoryInputs,
  storyComparisonReproducesBothSides,
  UnsupportedTextBoxRevisionError,
} from './textBoxRevisionSafety.js';
import {
  compareNoteDefinitions,
  copyDefinition,
  findCorrespondingNotePairs,
} from './ancillaryNoteComparison.js';
import {
  ComparisonError,
  ComparisonInputError,
  ComparisonTimeoutError,
  comparisonErrorInfo,
} from '../errors.js';
import { atComparisonBoundary } from '../boundary.js';
import { admitComparisonInputs, enforceParagraphLimit, type AdmittedComparisonInputs } from '../admission.js';
import {
  documentWideKeyPartPaths,
  documentWideKeys,
  alignsAsPlanned,
  planUnchangedRunElision,
  restoreElidedRuns,
  restoredParagraphIndexes,
  setAsideUntouchedByRenames,
} from './unchangedRunElision.js';
import { relocateNumberingChanges } from './numberingDefinitionRevisions.js';
import type { ComparisonLimits } from '../compare-types.js';
import { inDegradationStory, recordDegradation, recordDegradations } from '../degradations.js';
import { buildingBlockChanges } from './buildingBlockChanges.js';
import { noteSeparatorChanges } from './noteSeparatorChanges.js';
import { isReservedNoteEntry } from './reservedNoteEntry.js';

const OFFICE_RELATIONSHIP_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIP_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function debugTaggedComparison(message: string, data?: unknown): void {
  const setting = typeof process === 'undefined' ? undefined : process.env.DOCX_COMPARISON_DEBUG;
  if (!setting) return;
  const enabled = ['1', 'true', '*'].includes(setting) || setting
    .split(',')
    .map((entry) => entry.trim())
    .some((entry) => ['tagged', 'pipeline', 'atomizer'].includes(entry));
  if (!enabled) return;
  const formatted = `[${new Date().toISOString()}] [DEBUG] [tagged] ${message}`;
  if (data === undefined) console.error(formatted);
  else console.error(formatted, data);
}

export interface StandaloneTaggedPackageOptions {
  author: string;
  /** The revision date; `null` writes revisions without `w:date`. */
  date: Date | null;
  moveDetection: Pick<MoveDetectionSettings, 'detectMoves'>;
  formatDetection: FormatDetectionSettings;
  numbering: NumberingIntegrationOptions;
  revisionAttributionRanges?: readonly import('../compare-types.js').RevisionAttributionRange[];
  /** @internal Tracked-revision presentation policy; omitted, the serializer applies the public default. */
  revisionGrouping?: import('../compare-types.js').RevisionGroupingPolicy;
  /** @internal Test seam for the final structural publication gate. */
  publicationSafetyEvaluator?: typeof evaluateSafetyChecks;
  /** @internal Test seam for the final source-formatting publication gate. */
  formattingFidelityEvaluator?: typeof compareSourceProjectedFormattingFidelity;
  /** @internal Comparison-wide generated bookmark-name reservations. */
  bookmarkNameReservations?: Set<string>;
  /** @internal Report the exact aliases generated by the original-side rewrite. */
  onOriginalBookmarkRenames?: (renames: ReadonlyMap<string, string>) => void;
  /** @internal The keys the body's children are aligned by (#1740). */
  onBodyAlignmentKeys?: (original: readonly string[], revised: readonly string[]) => void;
  /** @internal See `TaggedTreeConstructionOptions.preferSectionBreaks`. */
  preferSectionBreaks?: boolean;
  /** @internal Original header/footer parts whose `mc:Ignorable` list was aligned with the revised part's (#1984). */
  respelledStoryParts?: ReadonlySet<string>;
  /** @internal First package-wide ID available to generated comparison revisions. */
  minimumRevisionId?: number;
  /**
   * @internal Hold the story to the main-body table-topology guard. A nested
   * story is compared with it first and without it only after the guard
   * refuses its tables (#1393).
   */
  guardTableTopology?: boolean;
  /**
   * @internal Redline a picture whose payload was replaced under unchanged
   * markup. Only the main-story comparison sets it: a nested story is spliced
   * back through its owner's relationship table, which cannot hold the
   * imported original payload (#1430).
   */
  representPicturePayloadSwaps?: boolean;
}

export interface StandaloneTaggedPackageResult {
  document: Buffer;
  documentXml: string;
  stats: CompareStats;
  ancillaryFieldEvidence: AncillaryFieldEvidence;
  formattingFidelity: ProjectedFormattingFidelity;
  revisionAttributions?: RevisionAttribution[];
  unrepresentedChanges?: UnrepresentedChange[];
  /** See `TaggedCompareResult.respelledSlots`. */
  respelledSlots?: UnrepresentedChange[];
  /** See `TaggedCompareResult.relationshipOnlySlots`. */
  relationshipOnlySlots?: UnrepresentedChange[];
}

/**
 * A revised-base tagged package failed a final projection, field, bookmark, or
 * formatting gate. Structured evidence remains available to callers without
 * parsing the error message.
 */
export class TaggedPublicationSafetyError extends ComparisonError {
  readonly checks: TaggedPublicationSafetyChecks;
  readonly failedChecks: TaggedPublicationSafetyCheckName[];
  readonly failureDetails?: ReconstructionSafetyFailureDetails;
  readonly firstDiffSummary?: ReconstructionSafetyFailureSummary;
  readonly formattingFidelity: ProjectedFormattingFidelity;

  constructor(options: {
    checks: TaggedPublicationSafetyChecks;
    failedChecks: TaggedPublicationSafetyCheckName[];
    failureDetails?: ReconstructionSafetyFailureDetails;
    firstDiffSummary?: ReconstructionSafetyFailureSummary;
    formattingFidelity: ProjectedFormattingFidelity;
  }) {
    super(`Tagged publication failed safety checks: ${options.failedChecks.join(', ')}`, {
      code: 'PUBLICATION_PROOF_FAILED',
      family: 'ComparisonProofFailure',
    });
    this.name = 'TaggedPublicationSafetyError';
    this.checks = options.checks;
    this.failedChecks = options.failedChecks;
    this.failureDetails = options.failureDetails;
    this.firstDiffSummary = options.firstDiffSummary;
    this.formattingFidelity = options.formattingFidelity;
  }
}

/**
 * Reconcile each aligned deleted/inserted footnote or endnote reference pair
 * with its independently tagged definition while retaining the reference
 * identifier semantics. Pairs are matched by ordinal within one paragraph, so
 * a paragraph with several anchors keeps one stable anchor per position and
 * fine-grained definition history for each changed body. Each kind is
 * reconciled against its own definitions part; the same bounded eligibility
 * rules apply to both, and every ineligible pair keeps the collision-safe
 * separate-definition fallback.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/852
 * @see https://github.com/UseJunior/safe-docx/issues/979
 * @see https://github.com/UseJunior/safe-docx/issues/996
 */
async function reconcileTaggedNotes(options: {
  kind: 'footnote' | 'endnote';
  originalArchive: DocxArchive;
  revisedArchive: DocxArchive;
  resultArchive: DocxArchive;
  documentXml: string;
  author: string;
  date: Date | null;
  formatDetection: FormatDetectionSettings;
  revisionGrouping?: import('../compare-types.js').RevisionGroupingPolicy;
  baseSide?: 'original' | 'revised';
  baseNotesArchive?: DocxArchive;
  stabilizedNoteKinds: Set<'footnote' | 'endnote'>;
  /** Receives each reconciled definition: kept (target) id to discarded id. */
  reconciledNotePairs?: Map<string, string>;
  /**
   * Receives each reconciled definition's content-control property changes,
   * which no revision markup can carry (#1507).
   */
  unrepresentedChanges?: UnrepresentedChange[];
}): Promise<string> {
  const { kind } = options;
  const part = `word/${kind}s.xml`;
  const referenceName = `${kind}Reference`;
  const pairs = findCorrespondingNotePairs(options.documentXml, kind);
  if (pairs.length === 0) return options.documentXml;

  const [originalXml, revisedXml, resultXml, originalDocumentXml, revisedDocumentXml] =
    await Promise.all([
      options.originalArchive.getFile(part),
      options.revisedArchive.getFile(part),
      (options.baseNotesArchive ?? options.resultArchive).getFile(part),
      options.originalArchive.getDocumentXml(),
      options.revisedArchive.getDocumentXml(),
    ]);
  if (!originalXml || !revisedXml || !resultXml) return options.documentXml;
  const original = parseEntries(originalXml, `w:${kind}`);
  const revised = parseEntries(revisedXml, `w:${kind}`);
  const result = parseEntries(resultXml, `w:${kind}`);
  const document = parseXml(options.documentXml);
  const originalDocument = parseXml(originalDocumentXml);
  const revisedDocument = parseXml(revisedDocumentXml);
  const repairingCopiedNotes = copiedParagraphNoteIds(document, kind).size > 0;
  let changed = false;
  for (const pair of pairs) {
    const originalEntry = original.entries.get(pair.originalId);
    const revisedEntry = revised.entries.get(pair.revisedId);
    const targetId = options.baseSide === 'original' ? pair.originalId : pair.revisedId;
    const discardedId = targetId === pair.originalId ? pair.revisedId : pair.originalId;
    const resultEntry = result.entries.get(targetId);
    if (!originalEntry || !revisedEntry || !resultEntry) continue;
    // Copied paragraph references retain their established collision-safe
    // definitions. Aligned inline edits instead keep one stable anchor and
    // track the definition: deleting an old duplicate anchor can make readers
    // discard the shared revised note body on Accept.
    const references = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, referenceName));
    if (repairingCopiedNotes && references.some(ref => canonicalNoteId(ref.getAttributeNS(OOXML.W_NS, 'id') ?? '') === pair.originalId) &&
        references.some(ref => canonicalNoteId(ref.getAttributeNS(OOXML.W_NS, 'id') ?? '') === pair.revisedId)) continue;
    // Pair by ordinal only when the emitted paragraph's Reject and Accept
    // anchor sequences are exactly the source paragraphs' sequences.
    if (
      noteDefinitionPairRequiresCollisionSafeFallback(originalEntry, revisedEntry) ||
      !sameSequence(sourceParagraphNoteSequence(originalDocument, kind, pair.originalId), pair.originalSequence) ||
      !sameSequence(sourceParagraphNoteSequence(revisedDocument, kind, pair.revisedId), pair.revisedSequence)
    ) continue;
    const stablePair = alignedInlineNoteAnchorPair(document, kind, pair.originalId, pair.revisedId, options.author);
    // Declining retains separate side definitions and coarse anchor history.
    // Superseded bodies remain until complete-package orphan-note pruning;
    // flattening changed anchor properties would lose their Reject semantics.
    if (!stablePair) continue;
    // The definition that does not come from the result's own package names
    // its hyperlinks by its own part's relationship ids. Re-express them
    // against the result's note relationships first, so an unchanged
    // hyperlink compares equal and a deleted one still resolves (#1389).
    const importedSide = targetId === pair.revisedId ? 'original' : 'revised';
    // A copy that keeps its part's declarations, so its markup-compatibility
    // prefixes read as they did there (#1980).
    const importedEntry = copyDefinition(importedSide === 'original' ? originalEntry : revisedEntry);
    const relationshipImport = await planStoryRelationshipImport(
      [importedEntry],
      importedSide === 'original' ? options.originalArchive : options.revisedArchive,
      part,
      options.resultArchive,
      part,
    );
    let comparedChildren: Element[];
    const definitionChanges: UnrepresentedChange[] = [];
    try {
      comparedChildren = inDegradationStory(part, () => compareNoteDefinitions(
        importedSide === 'original' ? importedEntry : originalEntry,
        importedSide === 'revised' ? importedEntry : revisedEntry,
        {
          author: options.author,
          date: options.date,
          formatDetection: options.formatDetection,
          revisionGrouping: options.revisionGrouping,
          unrepresentedChanges: definitionChanges,
        },
      ));
    } catch (error) {
      // A definition whose in-place comparison fails its own Accept/Reject
      // projection check, or meets content it does not support, keeps the
      // separate-definition redline, which still tracks every change; the
      // result package is left untouched. Any other error is a defect and
      // propagates rather than silently degrading the redline.
      const family = comparisonErrorInfo(error)?.family;
      if (family !== 'ComparisonProofFailure' && family !== 'UnsupportedContent') throw error;
      recordDegradation('noteDefinitionFallback', part);
      debugTaggedComparison('note definition comparison declined', {
        kind,
        originalId: pair.originalId,
        revisedId: pair.revisedId,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    await relationshipImport.commit();
    options.reconciledNotePairs?.set(targetId, discardedId);
    while (resultEntry.firstChild) resultEntry.removeChild(resultEntry.firstChild);
    for (const child of comparedChildren) {
      resultEntry.appendChild(result.doc.importNode(child, true));
    }
    const [oldWrapper, newWrapper, newRun, newReference] = stablePair;
    newReference.setAttributeNS(OOXML.W_NS, 'w:id', targetId);
    oldWrapper.parentNode!.removeChild(oldWrapper);
    newWrapper.parentNode!.insertBefore(newRun, newWrapper);
    newWrapper.parentNode!.removeChild(newWrapper);
    const discarded = result.entries.get(discardedId);
    if (discarded) discarded.parentNode!.removeChild(discarded);
    if (definitionChanges.length > 0) {
      const sectionIndex = sectionIndexOf(document, newReference);
      for (const change of definitionChanges) {
        options.unrepresentedChanges?.push({
          ...change,
          sectionIndex,
          contentControl: { ...change.contentControl!, story: kind, partPath: part, noteId: targetId },
        });
      }
    }
    changed = true;
  }
  if (changed) {
    options.stabilizedNoteKinds.add(kind);
    options.resultArchive.setFile(part, serializer.serializeToString(result.doc));
    return serializer.serializeToString(document);
  }
  return options.documentXml;
}

/**
 * Zero-based section ordinal of `element` in the main story: the paragraph
 * `w:sectPr` elements that close a section before it.
 */
function sectionIndexOf(document: Document, element: Element): number {
  // A paragraph's own w:sectPr closes the section the paragraph belongs to,
  // so counting stops at the paragraph holding the element.
  let anchor: Element = element;
  for (let node = element.parentNode; node?.nodeType === 1; node = node.parentNode) {
    if ((node as Element).localName === 'p') { anchor = node as Element; break; }
  }
  let sectionIndex = 0;
  for (const candidate of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    if (candidate === anchor) break;
    const parent = candidate.parentNode as Element | null;
    if (candidate.localName === 'sectPr' && parent?.localName === 'pPr') sectionIndex++;
  }
  return sectionIndex;
}

function relationshipPartPath(ownerPart: string, target: string): string {
  return normalizeOpcRelationshipTarget({ ownerPart, target }).target;
}

function relationshipPartRelsPath(partPath: string): string {
  const directory = posix.dirname(partPath);
  return `${directory === '.' ? '' : `${directory}/`}_rels/${posix.basename(partPath)}.rels`;
}

/**
 * Whether a revision carries this comparison's author and date (or, for a
 * dateless comparison, no date), so its identifier stays put when another
 * revision shares it. A preserved revision with the same author and date is
 * taken for the comparison's own; that only decides which of two revisions
 * sharing an identifier keeps it, and either way every identifier ends up
 * unique, so the published document reads the same.
 */
function comparisonRevisionPredicate(author: string, date: Date | null): (element: Element) => boolean {
  const stamp = date === null ? null : formatDate(date);
  return (element) => element.getAttribute('w:author') === author && (
    stamp === null ? !element.hasAttribute('w:date') : element.getAttribute('w:date') === stamp
  );
}

/**
 * The revision date a comparison writes: `options.date`, `null` for none, or
 * the current time when it is not set.
 */
function revisionDate(options: AtomizerOptions): Date | null {
  return options.date === undefined ? new Date() : options.date;
}

/**
 * Apply consumer-facing repairs to the complete tagged main story before its
 * bytes enter the publication gates. Bookmark identifiers and revision
 * identifiers are distinct OOXML spaces, but every surviving numeric `w:id`
 * is conservatively reserved so a split wrapper cannot collide with either.
 * A pending revision repeated on the fragments of a split run, or carried
 * from both documents, then gets its own identifier (#1466).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */
function finalizeTaggedDocumentXml(
  documentXml: string,
  minimumRevisionId = 1,
  isComparisonRevision?: (element: Element) => boolean,
): string {
  const document = parseXml(documentXml);
  const root = document.documentElement;
  // A nested story's identifiers start above every identifier the package
  // already holds, so a repair here cannot reuse one from another part.
  const revisionIds = createRevisionIdState(minimumRevisionId);
  reserveRevisionIds(revisionIds, root);
  enforceConsumerCompatibility(
    root,
    () => allocateRevisionId(revisionIds),
    { repairBookmarkInventory: false },
  );
  renumberDuplicateRevisionIds(root, () => allocateRevisionId(revisionIds), { keep: isComparisonRevision });
  const serialized = coalesceProjectionEquivalentBookmarkSplits(
    new XMLSerializer().serializeToString(document),
  );
  return suppressVolatileTocPagerefCacheRevisions(
    serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized,
  );
}

/**
 * Assemble a revised-base tagged result without a second result buffer,
 * flattened atom list, or reconstruction-mode decision. Source archives are
 * reopened so relationship and auxiliary-part collision planning starts from
 * the caller's immutable inputs.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 */
export async function buildStandaloneTaggedPackage(
  original: Buffer,
  revised: Buffer,
  options: StandaloneTaggedPackageOptions,
): Promise<StandaloneTaggedPackageResult> {
  return buildTaggedPackage(original, revised, options);
}

type DeferStoryCheck = (failure: TaggedPublicationSafetyError) => void;

async function buildTaggedPackage(
  original: Buffer,
  revised: Buffer,
  options: StandaloneTaggedPackageOptions,
  deferStoryCheck?: DeferStoryCheck,
): Promise<StandaloneTaggedPackageResult> {
  const originalArchive = await DocxArchive.load(original);
  const revisedArchive = await DocxArchive.load(revised);
  await canonicalizeNoteArchiveIds(originalArchive);
  await canonicalizeNoteArchiveIds(revisedArchive);
  await moveNotesOffReservedIds(originalArchive, revisedArchive);
  // An unchanged note renumbered by an earlier insertion or deletion keeps
  // one live reference (#1387).
  await alignRenumberedNoteIds(originalArchive, revisedArchive);
  const detectedPackageChanges = await detectUnrepresentedChanges(
    originalArchive,
    revisedArchive,
  );
  const respelledSlots = await respelledStorySlots(
    originalArchive,
    revisedArchive,
    options.respelledStoryParts ?? new Set(),
    detectedPackageChanges,
  );
  const packageUnrepresentedChanges = [...detectedPackageChanges, ...respelledSlots.changed];
  // Colliding revised-side note IDs are renumbered in place; reconciliation
  // later pairs aligned anchors from the emitted markup, not from this list.
  await renumberCollidingAuxiliaryIds(
    originalArchive,
    revisedArchive,
  );
  await restampCollidingCommentParaIds(originalArchive, revisedArchive);
  await renumberCollidingRelationshipIds(originalArchive, revisedArchive, {
    payloadSwappedIds: options.representPicturePayloadSwaps
      ? await payloadSwappedRelationshipIds(originalArchive, revisedArchive)
      : undefined,
  });

  let [originalXml, revisedXml, originalNumberingXml, revisedNumberingXml, originalStylesXml, revisedStylesXml] =
    await Promise.all([
      originalArchive.getDocumentXml(),
      revisedArchive.getDocumentXml(),
      originalArchive.getNumberingXml(),
      revisedArchive.getNumberingXml(),
      originalArchive.getStylesXml(),
      revisedArchive.getStylesXml(),
    ]);
  const disambiguatedBookmarks = disambiguateOriginalBookmarkIds(originalXml, revisedXml);
  if (disambiguatedBookmarks.remappedRanges > 0) {
    originalXml = disambiguatedBookmarks.xml;
    originalArchive.setDocumentXml(originalXml);
  }
  if (
    !findBody(parseDocumentXml(originalXml)) ||
    !findBody(parseDocumentXml(revisedXml))
  ) {
    throw new ComparisonInputError('DOCUMENT_BODY_MISSING', 'Could not find w:body in one or both documents');
  }
  const publish = async (): Promise<{
    taggedOriginalXml: string;
    taggedRevisedXml: string;
    finalizedPublication: ReturnType<typeof consumeTaggedPublicationStatistics>;
    operationProvenanceAttribute: string;
    unrepresentedChanges: UnrepresentedChange[];
  }> => {
    // Canonicalization needs one relationship table containing both sides, but
    // that temporary clone is discarded so unused original parts never leak
    // into the published revised-base package.
    const canonicalArchive = await revisedArchive.clone();
    await importReferencedRelationships(originalArchive, canonicalArchive, originalXml);
    const [taggedOriginalXml, taggedRevisedXml] = await Promise.all([
      canonicalizeRelationshipReferences(originalXml, originalArchive, canonicalArchive),
      canonicalizeRelationshipReferences(revisedXml, revisedArchive, canonicalArchive),
    ]);
    const taggedPublication = buildTaggedTreePublication({
      originalXml: taggedOriginalXml,
      revisedXml: taggedRevisedXml,
      author: options.author,
      date: options.date,
      detectFormatChanges: options.formatDetection.detectFormatChanges,
      detectMoves: options.moveDetection.detectMoves,
      numberingEnabled: options.numbering.enabled,
      originalNumberingXml: originalNumberingXml ?? undefined,
      revisedNumberingXml: revisedNumberingXml ?? undefined,
      originalStylesXml: originalStylesXml ?? undefined,
      revisedStylesXml: revisedStylesXml ?? undefined,
      revisionAttributionRanges: options.revisionAttributionRanges,
      revisionGrouping: options.revisionGrouping,
      retainStatisticsMarkers: true,
      minimumRevisionId: options.minimumRevisionId,
      guardTableTopology: options.guardTableTopology ?? true,
      onBodyAlignmentKeys: options.onBodyAlignmentKeys,
      preferSectionBreaks: options.preferSectionBreaks,
    });
    return {
      taggedOriginalXml,
      taggedRevisedXml,
      finalizedPublication: consumeTaggedPublicationStatistics(
        finalizeTaggedDocumentXml(
          taggedPublication.xml,
          options.minimumRevisionId,
          comparisonRevisionPredicate(options.author, options.date),
        ),
        taggedPublication.treeStats,
        taggedPublication.comparisonRevisionAttribute,
        taggedPublication.formatFragmentAttribute,
      ),
      operationProvenanceAttribute: taggedPublication.operationProvenanceAttribute,
      unrepresentedChanges: taggedPublication.unrepresentedChanges,
    };
  };

  let publication = await publish();
  const revisedBookmarks = collectBookmarkDiagnostics(revisedXml);
  // The new names can change which paragraphs are paired, and so give another
  // bookmark two copies. Each round renames names that both documents still
  // share, so the rounds end.
  for (;;) {
    const originalBookmarks = collectBookmarkDiagnostics(originalXml);
    const generatedDuplicateNames = collectBookmarkDiagnostics(
      publication.finalizedPublication.xml,
    ).duplicateStartNames.filter((name) =>
      originalBookmarks.startNames.includes(name) &&
      revisedBookmarks.startNames.includes(name) &&
      !originalBookmarks.duplicateStartNames.includes(name) &&
      !revisedBookmarks.duplicateStartNames.includes(name),
    );
    if (generatedDuplicateNames.length === 0) break;
    const existingNames = await collectWordPartBookmarkNames([
      originalArchive,
      revisedArchive,
    ]);
    const reservedNames = options.bookmarkNameReservations ?? new Set<string>();
    for (const name of existingNames) reservedNames.add(name);
    const renames = createOriginalBookmarkRenameMap(generatedDuplicateNames, reservedNames);
    for (const name of renames.values()) reservedNames.add(name);
    await renameOriginalBookmarkTargetsAcrossWordParts(originalArchive, renames);
    // A link stored as a relationship now leads elsewhere than the revised one (#2079).
    await renumberCollidingRelationshipIds(originalArchive, revisedArchive);
    // So does a cross-reference in a note, which makes the notes differ (#2086).
    // A comment with one stays a single comment: two copies would look changed.
    if ((await renumberCollidingAuxiliaryIds(originalArchive, revisedArchive, { notesOnly: true })).length > 0) {
      revisedXml = await revisedArchive.getDocumentXml();
    }
    options.onOriginalBookmarkRenames?.(renames);
    originalXml = await originalArchive.getDocumentXml();
    originalNumberingXml = await originalArchive.getNumberingXml();
    publication = await publish();
  }
  const { taggedOriginalXml, taggedRevisedXml, finalizedPublication } = publication;
  // Package-level differences (sections, stories) come from the archives; a
  // content-control property difference is only visible in the tagged tree.
  const unrepresentedChanges: UnrepresentedChange[] = [
    ...packageUnrepresentedChanges,
    ...publication.unrepresentedChanges,
  ];
  let taggedXml = finalizedPublication.xml;
  let revisionAttributions: RevisionAttribution[] | undefined;
  if ((options.revisionAttributionRanges?.length ?? 0) > 0) {
    const resolved = resolveTaggedRevisionAttributions(
      taggedXml,
      options.revisionAttributionRanges!.map((range) => range.operationId),
      publication.operationProvenanceAttribute,
    );
    taggedXml = resolved.xml;
    revisionAttributions = resolved.attributions;
  }

  const resultArchive = await revisedArchive.clone();
  const stabilizedNoteKinds = new Set<'footnote' | 'endnote'>();
  const reconciledNotePairs = new Map<'footnote' | 'endnote', Map<string, string>>();
  for (const kind of ['footnote', 'endnote'] as const) {
    const reconciled = new Map<string, string>();
    reconciledNotePairs.set(kind, reconciled);
    taggedXml = await reconcileTaggedNotes({
      kind,
      originalArchive,
      revisedArchive,
      resultArchive,
      documentXml: taggedXml,
      author: options.author,
      date: options.date,
      formatDetection: options.formatDetection,
      revisionGrouping: options.revisionGrouping,
      stabilizedNoteKinds,
      reconciledNotePairs: reconciled,
      unrepresentedChanges,
    });
  }
  resultArchive.setDocumentXml(taggedXml);
  // A part copied aside to dodge a name collision is held to the original
  // part it came from, not to a same-named part neither input has (#1797).
  const importedPartSources = new Map<string, string>();
  for (const imported of await importReferencedRelationships(originalArchive, resultArchive, taggedXml)) {
    if (imported.partPath !== undefined && imported.sourcePartPath !== undefined &&
      imported.partPath !== imported.sourcePartPath) {
      importedPartSources.set(imported.partPath, imported.sourcePartPath);
    }
  }
  const noteMergeResults = new Map<'footnote' | 'endnote', AuxiliaryMergeResult>();
  for (const descriptor of AUXILIARY_PARTS) {
    let mergeResult: AuxiliaryMergeResult;
    try {
      mergeResult = await mergeAuxiliaryPartDefinitions(
        originalArchive,
        resultArchive,
        taggedXml,
        descriptor,
      );
      await mergeAuxiliaryPartDefinitions(revisedArchive, resultArchive, taggedXml, descriptor);
    } catch (error) {
      if (descriptor.label !== 'footnote' && descriptor.label !== 'endnote') throw error;
      // Only a note part that does not parse is a safety refusal. A refused
      // input stays an input error, and any other error is a defect.
      if (!(error instanceof XmlPartParseError) && !isUnattributedXmlParseError(error)) throw error;
      throw new AncillaryStorySafetyError([{
        category: 'strict_field_structure',
        code: 'NOTE_PART_XML_INVALID',
        detail: error instanceof Error ? error.message : String(error),
        locator: {
          locatorType: 'package_part',
          normalizedPartPath: descriptor.partPath,
        },
      }]);
    }
    if (descriptor.label === 'footnote' || descriptor.label === 'endnote') {
      noteMergeResults.set(descriptor.label, mergeResult);
    }
  }
  const noteReferenceSourceIds = new Map<'footnote' | 'endnote', Map<string, string>>();
  taggedXml = await separateNoteReferencesInLifecycleOrder(resultArchive, taggedXml, noteReferenceSourceIds, stabilizedNoteKinds);
  resultArchive.setDocumentXml(taggedXml);
  const noteLifecycleMarks = await markLifecycleNoteBodies({
    archive: resultArchive,
    documentXml: taggedXml,
    revisedDocumentXml: await revisedArchive.getDocumentXml(),
    originalDocumentXml: await originalArchive.getDocumentXml(),
    noteReferenceSourceIds,
    author: options.author,
    date: options.date,
    minimumRevisionId: options.minimumRevisionId,
  });
  const rootCommentIds = await collectStoryReferenceIds(
    resultArchive,
    taggedXml,
    'w:commentReference',
    null,
  );
  if (rootCommentIds.size > 0) {
    await mergeCommentAncillaryParts(originalArchive, resultArchive, rootCommentIds);
    await mergeCommentAncillaryParts(revisedArchive, resultArchive, rootCommentIds);
  }
  const ancillaryFieldEvidence = await evaluateAncillaryFieldSafety({
    resultArchive,
    baseArchive: revisedArchive,
    mergeSourceArchive: originalArchive,
    baseSide: 'revised',
    mergeSourceSide: 'original',
    noteMergeResults,
    noteReferenceSourceIds,
    noteLifecycleMarks,
    reconciledNotePairs,
    importedPartSources,
  });
  const finalAuxiliarySidecars = {
    footnotesXmls: [await resultArchive.getFile('word/footnotes.xml')],
    endnotesXmls: [await resultArchive.getFile('word/endnotes.xml')],
    selectedStoryXmls: await (async (): Promise<Array<{ path: string; xml: string }>> => {
      const relationshipsXml = await resultArchive.getFile('word/_rels/document.xml.rels');
      const audit = auditSectPr(taggedXml, relationshipsXml);
      const stories: Array<{ path: string; xml: string }> = [];
      for (const path of [...new Set(audit.bindings.map((binding) => binding.targetPath))].sort()) {
        const xml = await resultArchive.getFile(path);
        if (xml !== null) stories.push({ path, xml });
      }
      return stories;
    })(),
  };
  // Project pre-existing revisions exactly as the candidate gate does. A raw
  // revised source can still contain a deletion that accept-all intentionally
  // removes, while a raw original can contain an insertion that reject-all
  // intentionally removes. Comparing the candidate projections to those raw
  // trees would reject a faithful publication.
  const originalProjectionXml = rejectAllChanges(originalXml);
  const revisedProjectionXml = acceptAllChanges(revisedXml);
  {
    // Even the nested-story retry must reproduce the input grids on both sides.
    // A table with no rows that only one document holds is left out of the
    // redline and listed (#1400).
    const footprint = { omitRowlessTables: unrepresentedChanges.some((change) => change.scope === 'table') };
    for (const [projection, expectedXml, actualXml] of [
      ['reject', originalProjectionXml, rejectAllChanges(taggedXml)],
      ['accept', revisedProjectionXml, acceptAllChanges(taggedXml)],
    ] as const) {
      const mismatch = findTableFootprintMismatch(
        bodyTableFootprint(expectedXml, footprint), bodyTableFootprint(actualXml, footprint));
      if (mismatch) {
        throw new UnsupportedTableTopologyComparisonError('projection', mismatch.tableIndex,
          mismatch.rowIndex, mismatch.cellIndex, mismatch.columnIndex, { projection, mismatch });
      }
    }
  }
  // Measured under the same surviving-mark reading as the candidate, so a
  // source that already holds pending mark revisions is not judged by a
  // different convention than the redline (#1493).
  const originalReadingXml = survivingMarkProjection(originalXml, 'reject', rejectAllChanges, originalProjectionXml);
  const revisedReadingXml = survivingMarkProjection(revisedXml, 'accept', acceptAllChanges, revisedProjectionXml);
  const publicationSafety = (options.publicationSafetyEvaluator ?? evaluateSafetyChecks)(
    extractRoundTripComparisonText(originalReadingXml, { layoutCharacters: true }),
    extractRoundTripComparisonText(revisedReadingXml, { layoutCharacters: true }),
    collectBookmarkDiagnostics(originalXml),
    collectBookmarkDiagnostics(revisedXml),
    taggedXml,
    finalAuxiliarySidecars,
    {
      original: extractRoundTripParagraphTopology(originalProjectionXml),
      revised: extractRoundTripParagraphTopology(revisedProjectionXml),
    },
    {
      // As for formatting fidelity: with format detection off, Reject All may
      // intentionally keep revised properties, so only Accept is held to them.
      original: options.formatDetection.detectFormatChanges
        ? extractRoundTripParagraphProperties(originalReadingXml).properties
        : undefined,
      revised: extractRoundTripParagraphProperties(revisedReadingXml).properties,
    },
    { original: originalProjectionXml, revised: revisedProjectionXml },
  );
  // The sources are read the way the candidate is (#1664): a source that
  // already holds pending paragraph-mark revisions merges under the surviving
  // mark's properties too.
  const rejectedOriginalXml = projectWithSurvivingMarkProperties(taggedOriginalXml, 'reject');
  const acceptedRevisedXml = projectWithSurvivingMarkProperties(taggedRevisedXml, 'accept');
  const formattingFidelity = (
    options.formattingFidelityEvaluator ?? compareSourceProjectedFormattingFidelity
  )(
    rejectedOriginalXml,
    acceptedRevisedXml,
    taggedXml,
  );
  // A section entry the redline already carries (a tracked break mark, a
  // Word-safe w:sectPrChange) is dropped before the gate reads the list, so a
  // genuinely unrepresented section divergence is not admitted on the strength
  // of an index-shifted entry (#1181). Header/footer entries wait for the
  // stories to be spliced (`compareDocumentsTagged`).
  const reportedChanges = await subtractRepresentedPackageChanges({
    original: { archive: originalArchive, documentXml: originalXml },
    revised: { archive: revisedArchive, documentXml: revisedXml },
    compared: { archive: resultArchive, documentXml: taggedXml },
    changes: unrepresentedChanges,
    scopes: SECTION_SCOPE,
  });
  // What the gate may read as known to differ, though not all of it is reported.
  const admittedChanges = [...reportedChanges, ...respelledSlots.alike];
  // A deleted story can still be bound until its tracked deletion is
  // assembled. Only the outer package can defer this vote to a final proof.
  const reportedStoryBindingsOnly = deferStoryCheck && formattingFidelity.accept.score !== 1 && [formattingFidelity.accept, formattingFidelity.reject].every((report) =>
    report.runFormatting.score === 1 && report.paragraphFormatting.score === 1 &&
    report.tableFormatting.score === 1 && !report.unalignedExpectedParagraphs &&
    !report.unalignedActualParagraphs && (report.score === 1 || report.divergences.length > 0) &&
    report.divergences.every((entry) =>
      (report === formattingFidelity.reject || STORY_SCOPE_BY_REFERENCE_PROPERTY[entry.property] !== undefined) &&
      sectionDivergenceIsReported(entry, admittedChanges, report === formattingFidelity.reject ? {
        projectedSectionCount: countSections(rejectedOriginalXml),
        revisedSectionCount: countSections(acceptedRevisedXml),
      } : undefined)),
  ) && (formattingFidelity.accept.divergences.length > 0 || formattingFidelity.reject.divergences.length > 0);
  const drift = locatedRejectFormatting(
    formattingFidelity, publicationSafety.rejectPropertyIndexes ?? [],
    rejectedOriginalXml, acceptedRevisedXml, admittedChanges,
  );
  const locatedProperties = drift !== undefined && (publicationSafety.rejectPropertyIndexes?.length ?? 0) > 0 &&
    publicationSafety.failedChecks.every((name) => name === 'rejectParagraphProperties');
  const formattingFidelityIsSafe = options.formatDetection.detectFormatChanges
    ? formattingFidelity.accept.score === 1 && (formattingFidelity.score === 1 || drift !== undefined)
    : formattingFidelity.accept.score === 1;
  const checks: TaggedPublicationSafetyChecks = {
    ...publicationSafety.checks,
    rejectParagraphProperties: publicationSafety.checks.rejectParagraphProperties || locatedProperties,
    formattingFidelity: formattingFidelityIsSafe,
  };
  const failedChecks: TaggedPublicationSafetyCheckName[] = [
    ...publicationSafety.failedChecks.filter((name) => name !== 'rejectParagraphProperties' || !locatedProperties),
    ...(checks.formattingFidelity ? [] : ['formattingFidelity' as const]),
  ];
  if (failedChecks.length > 0) {
    const failure = new TaggedPublicationSafetyError({
      checks,
      failedChecks,
      failureDetails: publicationSafety.failureDetails,
      firstDiffSummary: publicationSafety.failureSummary,
      formattingFidelity,
    });
    if (!reportedStoryBindingsOnly || failedChecks.length !== 1 || failedChecks[0] !== 'formattingFidelity') throw failure;
    deferStoryCheck(failure);
  }
  const changes = [...reportedChanges, ...(options.formatDetection.detectFormatChanges ? drift ?? [] : [])];
  return {
    document: await resultArchive.save(),
    documentXml: taggedXml,
    stats: finalizedPublication.stats,
    ancillaryFieldEvidence,
    formattingFidelity,
    revisionAttributions,
    unrepresentedChanges:
      changes.length > 0 ? changes : undefined,
    respelledSlots: respelledSlots.alike,
    relationshipOnlySlots: respelledSlots.changed,
  };
}

/** A failed vote without a complete, located explanation still blocks publication. */
function locatedRejectFormatting(
  fidelity: ProjectedFormattingFidelity,
  propertyIndexes: readonly number[],
  originalXml: string,
  revisedXml: string,
  reported: readonly UnrepresentedChange[],
): UnrepresentedChange[] | undefined {
  const { reject } = fidelity;
  if (fidelity.accept.score !== 1 || reject.unalignedExpectedParagraphs || reject.unalignedActualParagraphs) return;
  if (fidelity.score !== 1 && !reject.divergences.length) return;
  if (!propertyIndexes.length && !reject.divergences.length) return [];
  const locations = formattingLocations(originalXml);
  const grouped = new Map<number, UnrepresentedChange>();
  const paragraphFindings = new Set<number>();
  function add(location: { paragraphIndex: number; sectionIndex: number } | undefined, property: string) {
    if (!location || !property) return false;
    const { paragraphIndex, sectionIndex } = location;
    const existing = grouped.get(paragraphIndex)?.formatting;
    if (existing) {
      if (!existing.properties.includes(property)) existing.properties.push(property);
    } else {
      grouped.set(paragraphIndex, {
        scope: 'formatting', kind: 'changed', sectionIndex,
        formatting: { projection: 'reject', partPath: 'word/document.xml', paragraphIndex, properties: [property] },
      });
    }
    return true;
  }
  const besideDrift = propertyIndexes.length > 0 || reject.divergences.some((entry) => entry.scope !== 'section');
  for (const divergence of reject.divergences) {
    if (divergence.scope === 'section') {
      // Story bindings and section topology need independent package evidence.
      if (!sectionDivergenceIsReported(divergence, reported, {
        projectedSectionCount: countSections(originalXml),
        revisedSectionCount: countSections(revisedXml),
      }, besideDrift)) return;
      continue;
    }
    const location = locations.measured[divergence.paragraphIndex];
    if ((divergence.scope === 'table' &&
      ['tableNesting', 'w:gridSpan', 'w:vMerge', 'w:hMerge', 'w:gridBefore', 'w:gridAfter'].includes(divergence.property)) ||
      !location || !add(location, divergence.property)) return;
    if (divergence.scope === 'paragraph' && divergence.property !== 'w:rPr') {
      paragraphFindings.add(location.paragraphIndex);
    }
  }
  for (const index of propertyIndexes) {
    const location = locations.topology[index];
    if (!location) return;
    if (!paragraphFindings.has(location.paragraphIndex)) add(location, 'w:pPr');
  }
  return [...grouped.values()];
}

const SECTION_SCOPE: ReadonlySet<'section'> = new Set(['section']);
const PACKAGE_SCOPES: ReadonlySet<'section' | 'header' | 'footer'> = new Set(['section', 'header', 'footer']);

const STORY_SCOPE_BY_REFERENCE_PROPERTY: Readonly<Record<string, 'header' | 'footer'>> = {
  'w:headerReference': 'header',
  'w:footerReference': 'footer',
};

/**
 * A section-scope projection divergence is admissible only when the caller is
 * told about it. `w:sectPrChange` records a `CT_SectPrBase` snapshot, which
 * cannot carry header/footer references, so reject keeps the live references;
 * a reference divergence must therefore be matched by an unrepresented
 * header/footer change on the same section (#944). Any other section property
 * divergence still needs an unrepresented section change, on the same section
 * when `sameSection` is set.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @see https://github.com/UseJunior/safe-docx/issues/944
 */
export function sectionDivergenceIsReported(
  divergence: Pick<FormattingDivergence, 'scope' | 'property' | 'sectionIndex'>,
  unrepresentedChanges: readonly UnrepresentedChange[],
  rejectProjection?: { projectedSectionCount: number; revisedSectionCount: number },
  sameSection = false,
): boolean {
  if (divergence.scope !== 'section') return false;
  const storyScope = STORY_SCOPE_BY_REFERENCE_PROPERTY[divergence.property];
  if (!storyScope && !sameSection) return unrepresentedChanges.some((change) => change.scope === 'section');
  // Unrepresented changes are indexed by the revised document's sections. A
  // Reject All divergence is indexed by the projection's sections, and when
  // the redline adds a section break the two differ: the projection's final
  // section is the body-level w:sectPr, which is the revised final section and
  // still carries its references (#1420). Only an added break shifts the
  // index this way; a removed break keeps its own rules (#1203).
  const reportedIndexes = new Set([divergence.sectionIndex]);
  if (
    rejectProjection &&
    rejectProjection.projectedSectionCount < rejectProjection.revisedSectionCount &&
    divergence.sectionIndex === rejectProjection.projectedSectionCount - 1
  ) {
    reportedIndexes.add(rejectProjection.revisedSectionCount - 1);
  }
  return unrepresentedChanges.some((change) =>
    change.scope === (storyScope ?? 'section') &&
    change.sectionIndex !== undefined &&
    reportedIndexes.has(change.sectionIndex));
}

/** Count of `w:sectPr` sections in a document, leaving out `w:sectPrChange` snapshots. */
function countSections(documentXml: string): number {
  return Array.from(parseXml(documentXml).getElementsByTagName('w:sectPr'))
    .filter((sectPr) => (sectPr.parentNode as Element | null)?.nodeName !== 'w:sectPrChange')
    .length;
}

async function relationshipClosureDigest(
  archive: DocxArchive,
  targetPath: string,
  ancestors: ReadonlySet<string> = new Set(),
  cache: Map<string, Promise<string>> = new Map(),
): Promise<string> {
  const partPath = storedEntry(archive, targetPath) ?? targetPath;
  if (ancestors.has(partPath)) return `cycle:${partPath}`;
  const cached = cache.get(partPath);
  if (cached) return cached;
  const computation = (async (): Promise<string> => {
    const bytes = await archive.getFileBuffer(partPath);
    if (!bytes) return `missing:${partPath}`;
    const nextAncestors = new Set(ancestors).add(partPath);
    const relsPath = relationshipPartRelsPath(partPath);
    const relsXml = await archive.getFile(storedEntry(archive, relsPath) ?? relsPath);
    const children: string[] = [];
    const childSemanticsById = new Map<string, string>();
    if (relsXml) {
      const rels = parseXml(relsXml);
      for (const relationship of Array.from(
        rels.getElementsByTagNameNS(PACKAGE_RELATIONSHIP_NS, 'Relationship'),
      )) {
        const id = relationship.getAttribute('Id') ?? '';
        const type = relationship.getAttribute('Type') ?? '';
        const target = relationship.getAttribute('Target') ?? '';
        const mode = relationship.getAttribute('TargetMode') ?? '';
        const identity = leadsToPackagePart(target, mode)
          ? await relationshipClosureDigest(
            archive, relationshipPartPath(partPath, target), nextAncestors, cache,
          )
          : target;
        const semantics = JSON.stringify([type, mode, identity]);
        children.push(semantics);
        if (id) childSemanticsById.set(id, semantics);
      }
      children.sort();
    }
    let semanticBytes = bytes;
    if (/\.(?:xml|rels)$/iu.test(partPath)) {
      try {
        const document = parseXml(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
        for (const element of Array.from(document.getElementsByTagName('*'))) {
          for (const attribute of Array.from(element.attributes)) {
            if (attribute.namespaceURI !== OFFICE_RELATIONSHIP_NS) continue;
            const semantics = childSemanticsById.get(attribute.value);
            if (semantics) attribute.value = semantics;
          }
        }
        semanticBytes = new TextEncoder().encode(serializer.serializeToString(document));
      } catch {
        // An unused malformed auxiliary part is rejected only if publication
        // provenance selects it. Relationship identity must remain readable
        // enough for the main comparison to take that established path.
      }
    }
    return createHash('sha256')
      .update(semanticBytes)
      .update('\0')
      .update([...new Set(children)].join('\0'))
      .digest('hex');
  })();
  cache.set(partPath, computation);
  return computation;
}

async function relationshipSemanticsById(archive: DocxArchive): Promise<Map<string, string>> {
  const xml = await archive.getFile('word/_rels/document.xml.rels');
  if (!xml) return new Map();
  const document = parseXml(xml);
  const entries = await Promise.all(Array.from(
    document.getElementsByTagNameNS(PACKAGE_RELATIONSHIP_NS, 'Relationship'),
  ).map(async (relationship) => {
    const id = relationship.getAttribute('Id') ?? '';
    const type = relationship.getAttribute('Type') ?? '';
    const target = relationship.getAttribute('Target') ?? '';
    const mode = relationship.getAttribute('TargetMode') ?? '';
    const identity = leadsToPackagePart(target, mode)
      ? await relationshipClosureDigest(
        archive,
        relationshipPartPath('word/document.xml', target),
        new Set(),
        // Keep memoization local to one top-level closure. Sharing in-flight
        // promises between roots can deadlock when A and B reference each
        // other from separate concurrent traversals.
        new Map(),
      )
      : target;
    return [id, JSON.stringify([type, mode, identity])] as const;
  }));
  return new Map(entries.filter(([id]) => id.length > 0));
}

async function canonicalizeRelationshipReferences(
  xml: string,
  sourceArchive: DocxArchive,
  assembledArchive: DocxArchive,
): Promise<string> {
  const [sourceById, assembledById] = await Promise.all([
    relationshipSemanticsById(sourceArchive),
    relationshipSemanticsById(assembledArchive),
  ]);
  // The first id wins: the assembled table lists the revised package's own
  // relationships before those imported from the original.
  const assembledBySemantics = new Map<string, string>();
  for (const [id, semantics] of assembledById) {
    if (!assembledBySemantics.has(semantics)) assembledBySemantics.set(semantics, id);
  }
  const sourceSemanticsCount = new Map<string, number>();
  for (const semantics of sourceById.values()) {
    sourceSemanticsCount.set(semantics, (sourceSemanticsCount.get(semantics) ?? 0) + 1);
  }
  const document = parseXml(xml);
  for (const element of Array.from(document.getElementsByTagName('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.namespaceURI !== OFFICE_RELATIONSHIP_NS) continue;
      const semantics = sourceById.get(attribute.value);
      // Two relationships of one source with the same semantics (identical
      // header/footer parts, as a copied slot story is, #1394) stay two
      // bindings: each keeps its id where the assembled package holds it.
      const canonicalId = !semantics
        ? undefined
        : (sourceSemanticsCount.get(semantics) ?? 0) > 1 && assembledById.get(attribute.value) === semantics
          ? attribute.value
          : assembledBySemantics.get(semantics);
      if (canonicalId) element.setAttributeNS(OFFICE_RELATIONSHIP_NS, attribute.name, canonicalId);
    }
  }
  return new XMLSerializer().serializeToString(document);
}

/**
 * Options for the atomizer pipeline.
 */
export interface AtomizerOptions {
  /** Input admission limits, checked once per input before parsing. */
  limits?: Partial<ComparisonLimits>;
  /**
   * Set aside long runs of unchanged paragraphs before comparing and put them
   * back after (#1740). Default true; false compares the full documents.
   * @internal
   */
  elideUnchangedRuns?: boolean;
  /** `'redacted'` strips document text from any error this call raises. Default `'redacted'`. */
  errorDetail?: 'redacted' | 'full';
  /** Milliseconds the comparison may take; past it a ComparisonTimeoutError. No budget by default. */
  timeBudgetMs?: number;
  /** Author name for track changes. Default: "Comparison" */
  author?: string;
  /** Timestamp for track changes; `null` writes revisions without `w:date`. Default: current time */
  date?: Date | null;
  /** Move detection settings */
  moveDetection?: Partial<Pick<MoveDetectionSettings, 'detectMoves'>>;
  /** Format detection settings */
  formatDetection?: Partial<FormatDetectionSettings>;
  /** Numbering integration settings. */
  numbering?: Partial<NumberingIntegrationOptions>;
  /** @internal Exact source ranges to carry through tagged serialization. */
  revisionAttributionRanges?: import('../compare-types.js').RevisionAttributionRange[];
  /** @internal Tracked-revision presentation policy; omitted, the serializer applies the public default. */
  revisionGrouping?: import('../compare-types.js').RevisionGroupingPolicy;
  /** @internal Report original-side bookmark aliases for fidelity validation. */
  onOriginalBookmarkRenames?: StandaloneTaggedPackageOptions['onOriginalBookmarkRenames'];
  /** @internal The keys the body's children are aligned by (#1740). */
  onBodyAlignmentKeys?: StandaloneTaggedPackageOptions['onBodyAlignmentKeys'];
  /** @internal Set for the second attempt; see `compareAdmittedDocuments`. */
  preferSectionBreaks?: boolean;
  /** @internal Original header/footer parts whose `mc:Ignorable` list was aligned with the revised part's (#1984). */
  respelledStoryParts?: StandaloneTaggedPackageOptions['respelledStoryParts'];
  /** @internal Test seam for exercising fail-safe publication without malformed fixtures. */
  taggedTreePublicationSafetyEvaluator?: typeof evaluateSafetyChecks;
  /** @internal Test seam for exercising the final formatting-fidelity gate. */
  taggedTreeFormattingFidelityEvaluator?: typeof compareSourceProjectedFormattingFidelity;
}

/** Internal tagged result metadata used by attribution-aware callers. */
export interface TaggedCompareResult extends CompareResult {
  /** Header/footer slots that read alike in both inputs, still to be checked in the finished redline (`respelledStorySlots`). @internal */
  respelledSlots?: UnrepresentedChange[];
  /** Listed header/footer slots with the same markup in both inputs, whose relationships differ or cannot be resolved (`respelledStorySlots`). @internal */
  relationshipOnlySlots?: UnrepresentedChange[];
  /** Exact tagged revision ranges requested through private attribution input. @internal */
  revisionAttributions?: RevisionAttribution[];
  /** Header/footer links Reject All leaves at the revised address, each listed in `unrepresentedChanges` (#2124). @internal */
  keptLinkAddresses?: KeptLinkAddress[];
}

interface BookmarkDiagnostics {
  startIds: string[];
  endIds: string[];
  startNames: string[];
  duplicateStartNames: string[];
  referencedBookmarkNames: string[];
  unresolvedReferenceNames: string[];
  duplicateStartIds: string[];
  duplicateEndIds: string[];
  unmatchedStartIds: string[];
  unmatchedEndIds: string[];
}

function collectBookmarkDiagnostics(documentXml: string): BookmarkDiagnostics {
  const root = parseDocumentXml(documentXml);

  const startSet = new Set<string>();
  const endSet = new Set<string>();
  const startNameSet = new Set<string>();
  const duplicateStartSet = new Set<string>();
  const duplicateEndSet = new Set<string>();
  const duplicateStartNameSet = new Set<string>();

  for (const node of findAllByTagName(root, 'w:bookmarkStart')) {
    const id = node.getAttribute('w:id');
    if (!id) continue;
    if (startSet.has(id)) duplicateStartSet.add(id);
    else startSet.add(id);

    const name = node.getAttribute('w:name');
    if (name) {
      if (startNameSet.has(name)) duplicateStartNameSet.add(name);
      else startNameSet.add(name);
    }
  }

  for (const node of findAllByTagName(root, 'w:bookmarkEnd')) {
    const id = node.getAttribute('w:id');
    if (!id) continue;
    if (endSet.has(id)) duplicateEndSet.add(id);
    else endSet.add(id);
  }

  const startIds = Array.from(startSet).sort();
  const endIds = Array.from(endSet).sort();
  const startNames = Array.from(startNameSet).sort();
  const referencedBookmarkNames = collectBookmarkReferenceNamesInXml(documentXml);
  const unresolvedReferenceNames = referencedBookmarkNames
    .filter((name) => !startNameSet.has(name))
    .sort();
  const unmatchedStartIds = startIds.filter((id) => !endSet.has(id));
  const unmatchedEndIds = endIds.filter((id) => !startSet.has(id));

  return {
    startIds,
    endIds,
    startNames,
    duplicateStartNames: Array.from(duplicateStartNameSet).sort(),
    referencedBookmarkNames,
    unresolvedReferenceNames,
    duplicateStartIds: Array.from(duplicateStartSet).sort(),
    duplicateEndIds: Array.from(duplicateEndSet).sort(),
    unmatchedStartIds,
    unmatchedEndIds,
  };
}

/**
 * Bookmark publication can normalize IDs and which source marker carries a
 * name, but it must not introduce structural or reference anomalies absent
 * from the corresponding source inventory.
 */
function containsNoNewValues(actual: string[], allowed: ReadonlySet<string>): boolean {
  return actual.every((value) => allowed.has(value));
}

function bookmarkDiagnosticsIntroduceNoStructuralAnomalies(
  actual: BookmarkDiagnostics,
  allowed: BookmarkDiagnostics,
): boolean {
  return containsNoNewValues(
    actual.duplicateStartNames,
    new Set(allowed.duplicateStartNames),
  ) && containsNoNewValues(
    actual.unresolvedReferenceNames,
    new Set(allowed.unresolvedReferenceNames),
  ) && containsNoNewValues(
    actual.duplicateStartIds,
    new Set(allowed.duplicateStartIds),
  ) && containsNoNewValues(
    actual.duplicateEndIds,
    new Set(allowed.duplicateEndIds),
  );
}

function combinedBookmarkAllowance(
  original: BookmarkDiagnostics,
  revised: BookmarkDiagnostics,
): BookmarkDiagnostics {
  const union = (left: string[], right: string[]): string[] => [...new Set([...left, ...right])];
  return {
    startIds: union(original.startIds, revised.startIds),
    endIds: union(original.endIds, revised.endIds),
    startNames: union(original.startNames, revised.startNames),
    duplicateStartNames: union(original.duplicateStartNames, revised.duplicateStartNames),
    referencedBookmarkNames: union(
      original.referencedBookmarkNames,
      revised.referencedBookmarkNames,
    ),
    unresolvedReferenceNames: union(
      original.unresolvedReferenceNames,
      revised.unresolvedReferenceNames,
    ),
    duplicateStartIds: union(original.duplicateStartIds, revised.duplicateStartIds),
    duplicateEndIds: union(original.duplicateEndIds, revised.duplicateEndIds),
    unmatchedStartIds: union(original.unmatchedStartIds, revised.unmatchedStartIds),
    unmatchedEndIds: union(original.unmatchedEndIds, revised.unmatchedEndIds),
  };
}

function diffIds(expected: string[], actual: string[]): { missing: string[]; unexpected: string[] } {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = expected.filter((id) => !actualSet.has(id));
  const unexpected = actual.filter((id) => !expectedSet.has(id));
  return { missing, unexpected };
}

function buildTextMismatchDetails(expectedText: string, actualText: string): ReconstructionTextMismatchDetails {
  const comparison = compareTexts(expectedText, actualText, normalizeLayoutPreservingText);
  const expectedParas = expectedText.split('\n');
  const actualParas = actualText.split('\n');
  const maxLen = Math.max(expectedParas.length, actualParas.length);

  let firstDifferingParagraphIndex = -1;
  for (let i = 0; i < maxLen; i++) {
    if ((expectedParas[i] ?? '') !== (actualParas[i] ?? '')) {
      firstDifferingParagraphIndex = i;
      break;
    }
  }

  return {
    expectedLength: comparison.expectedLength,
    actualLength: comparison.actualLength,
    firstDifferingParagraphIndex,
    expectedParagraph:
      firstDifferingParagraphIndex >= 0 ? (expectedParas[firstDifferingParagraphIndex] ?? '') : '',
    actualParagraph:
      firstDifferingParagraphIndex >= 0 ? (actualParas[firstDifferingParagraphIndex] ?? '') : '',
    differenceSample: comparison.differences.slice(0, 3),
  };
}

/** Spaces alone do not make a paragraph non-empty; any other character does. */
function isEmptyTopologyParagraph(text: string): boolean {
  return text.replace(/ +/gu, '') === '';
}

/**
 * A story with no paragraph and a story whose only paragraph is empty are the
 * same story: every story ends in a paragraph mark, so accept and reject
 * materialize the one a paragraph-less source leaves implicit.
 */
function canonicalTopology(topology: readonly string[]): readonly string[] {
  return topology.length === 0 ? [''] : topology;
}

/**
 * True when `actual` is `expected` plus one final empty paragraph and the
 * caller has established that the final paragraph mark resolves away.
 */
function isTerminalParagraphMarkResidue(
  expectedEmpty: readonly boolean[],
  actualEmpty: readonly boolean[],
  finalMarkResolvesAway: boolean,
): boolean {
  return finalMarkResolvesAway &&
    actualEmpty.length === expectedEmpty.length + 1 &&
    expectedEmpty.every((empty, index) => actualEmpty[index] === empty) &&
    actualEmpty[actualEmpty.length - 1] === true;
}

/**
 * Compare paragraph topology: the same number of paragraphs, and the same
 * paragraphs empty. When `finalMarkResolvesAway` is set (see
 * {@link finalMarkParagraphStays}), one extra empty paragraph at the very end
 * is accepted as terminal paragraph-mark residue. Returns
 * `undefined` when the topologies agree.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1027
 */
export function compareParagraphTopology(
  expectedTopology: readonly string[],
  actualTopology: readonly string[],
  finalMarkResolvesAway = false,
): ParagraphTopologyMismatchDetails | undefined {
  const expected = canonicalTopology(expectedTopology);
  const actual = canonicalTopology(actualTopology);
  const expectedEmpty = expected.map(isEmptyTopologyParagraph);
  const actualEmpty = actual.map(isEmptyTopologyParagraph);
  if (isTerminalParagraphMarkResidue(expectedEmpty, actualEmpty, finalMarkResolvesAway)) return undefined;
  const length = Math.max(expectedEmpty.length, actualEmpty.length);
  let firstDifference = -1;
  for (let index = 0; index < length; index++) {
    if (expectedEmpty[index] !== actualEmpty[index]) {
      firstDifference = index;
      break;
    }
  }
  if (firstDifference < 0) return undefined;
  let preceding = '';
  for (let index = Math.min(firstDifference, expected.length) - 1; index >= 0; index--) {
    if (!expectedEmpty[index]) {
      preceding = expected[index]!;
      break;
    }
  }
  return {
    expectedParagraphCount: expected.length,
    actualParagraphCount: actual.length,
    expectedEmptyParagraphCount: expectedEmpty.filter(Boolean).length,
    actualEmptyParagraphCount: actualEmpty.filter(Boolean).length,
    firstDifferingParagraphIndex: firstDifference,
    expectedParagraphEmpty: expectedEmpty[firstDifference] ?? null,
    actualParagraphEmpty: actualEmpty[firstDifference] ?? null,
    precedingExpectedParagraph: preceding,
  };
}

function summarizeParagraphTopologyMismatch(
  details: ParagraphTopologyMismatchDetails,
): ParagraphTopologyMismatchDetails {
  return {
    ...details,
    precedingExpectedParagraph: truncateForSummary(details.precedingExpectedParagraph),
  };
}

function buildBookmarkMismatchDetails(
  expected: BookmarkDiagnostics,
  actual: BookmarkDiagnostics
): ReconstructionBookmarkMismatchDetails {
  return {
    startNames: diffIds(expected.startNames, actual.startNames),
    referencedBookmarkNames: diffIds(expected.referencedBookmarkNames, actual.referencedBookmarkNames),
    unresolvedReferenceNames: diffIds(expected.unresolvedReferenceNames, actual.unresolvedReferenceNames),
    startIds: diffIds(expected.startIds, actual.startIds),
    endIds: diffIds(expected.endIds, actual.endIds),
    expectedDuplicateStartNames: expected.duplicateStartNames,
    actualDuplicateStartNames: actual.duplicateStartNames,
    expectedDuplicateStartIds: expected.duplicateStartIds,
    actualDuplicateStartIds: actual.duplicateStartIds,
    expectedDuplicateEndIds: expected.duplicateEndIds,
    actualDuplicateEndIds: actual.duplicateEndIds,
    expectedUnmatchedStartIds: expected.unmatchedStartIds,
    actualUnmatchedStartIds: actual.unmatchedStartIds,
    expectedUnmatchedEndIds: expected.unmatchedEndIds,
    actualUnmatchedEndIds: actual.unmatchedEndIds,
  };
}

function summarizeIdDelta(delta: ReconstructionIdDelta): ReconstructionIdDeltaSummary {
  return {
    missingCount: delta.missing.length,
    unexpectedCount: delta.unexpected.length,
    firstMissing: delta.missing[0],
    firstUnexpected: delta.unexpected[0],
  };
}

function truncateForSummary(value: string, maxLength = 160): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength)}...`;
}

function summarizeTextMismatch(
  details: ReconstructionTextMismatchDetails
): ReconstructionTextMismatchSummary {
  return {
    firstDifferingParagraphIndex: details.firstDifferingParagraphIndex,
    expectedParagraph: truncateForSummary(details.expectedParagraph),
    actualParagraph: truncateForSummary(details.actualParagraph),
    firstDifference: details.differenceSample[0] ?? 'No diff sample',
  };
}

function summarizeBookmarkMismatch(
  details: ReconstructionBookmarkMismatchDetails
): ReconstructionBookmarkMismatchSummary {
  return {
    startNames: summarizeIdDelta(details.startNames),
    referencedBookmarkNames: summarizeIdDelta(details.referencedBookmarkNames),
    unresolvedReferenceNames: summarizeIdDelta(details.unresolvedReferenceNames),
    startIds: summarizeIdDelta(details.startIds),
    endIds: summarizeIdDelta(details.endIds),
    unmatchedStartCount: details.actualUnmatchedStartIds.length,
    unmatchedEndCount: details.actualUnmatchedEndIds.length,
    firstUnmatchedStartId: details.actualUnmatchedStartIds[0],
    firstUnmatchedEndId: details.actualUnmatchedEndIds[0],
  };
}

function buildFailureSummary(
  failureDetails: ReconstructionSafetyFailureDetails | undefined
): ReconstructionSafetyFailureSummary | undefined {
  if (!failureDetails) {
    return undefined;
  }

  const summary: ReconstructionSafetyFailureSummary = {};
  if (failureDetails.acceptText) {
    summary.acceptText = summarizeTextMismatch(failureDetails.acceptText);
  }
  if (failureDetails.rejectText) {
    summary.rejectText = summarizeTextMismatch(failureDetails.rejectText);
  }
  if (failureDetails.acceptBookmarks) {
    summary.acceptBookmarks = summarizeBookmarkMismatch(failureDetails.acceptBookmarks);
  }
  if (failureDetails.rejectBookmarks) {
    summary.rejectBookmarks = summarizeBookmarkMismatch(failureDetails.rejectBookmarks);
  }
  if (failureDetails.acceptParagraphTopology) {
    summary.acceptParagraphTopology = summarizeParagraphTopologyMismatch(
      failureDetails.acceptParagraphTopology,
    );
  }
  if (failureDetails.rejectParagraphTopology) {
    summary.rejectParagraphTopology = summarizeParagraphTopologyMismatch(
      failureDetails.rejectParagraphTopology,
    );
  }
  if (failureDetails.acceptParagraphProperties) {
    summary.acceptParagraphProperties = failureDetails.acceptParagraphProperties;
  }
  if (failureDetails.rejectParagraphProperties) {
    summary.rejectParagraphProperties = failureDetails.rejectParagraphProperties;
  }

  return Object.keys(summary).length > 0 ? summary : undefined;
}

// Declared above splitStories so the function body never observes an
// uninitialized binding under circular imports.
const serializer = new XMLSerializer();

/**
 * Split a docx into per-story XML fragments for field-closure validation.
 *
 * Each footnote/endnote entry is treated as an isolated story: a complex
 * field whose `begin` and `end` markers straddle stories breaks Word's
 * field state machine. We therefore validate each `<w:footnote>` and
 * `<w:endnote>` entry independently rather than treating the whole
 * `footnotes.xml`/`endnotes.xml` as one stream.
 *
 * Accepts arrays of sidecar XMLs so callers can validate one or more
 * materialized story parts while keeping each entry's source index in its
 * diagnostic label. Publication passes the final assembled note parts, so the
 * gate screens exactly the definitions that the output can expose.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/212
 */
export function splitStories(
  documentXml: string,
  footnotesXmls: ReadonlyArray<string | null>,
  endnotesXmls: ReadonlyArray<string | null>,
  selectedStoryXmls: ReadonlyArray<{ path: string; xml: string }> = [],
): FieldStory[] {
  const stories: FieldStory[] = [{ label: 'document', xml: documentXml }];

  const collectEntries = (
    sidecars: ReadonlyArray<string | null>,
    entryTag: string,
    labelPrefix: string,
  ): void => {
    for (let s = 0; s < sidecars.length; s++) {
      const sidecarXml = sidecars[s];
      if (!sidecarXml) continue;
      const doc = parseXml(sidecarXml);
      const entries = doc.getElementsByTagName(entryTag);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i] as Element;
        const id = entry.getAttribute('w:id') ?? String(i);
        stories.push({
          label: `${labelPrefix}[${s}]:${id}`,
          xml: serializer.serializeToString(entry),
        });
      }
    }
  };

  collectEntries(footnotesXmls, 'w:footnote', 'footnote');
  collectEntries(endnotesXmls, 'w:endnote', 'endnote');
  for (const story of selectedStoryXmls) {
    stories.push({ label: story.path, xml: story.xml });
  }

  return stories;
}

/** Publication checks decided by {@link evaluateSafetyChecks}. */
export type PublicationSafetyEvaluatorChecks = Omit<TaggedPublicationSafetyChecks, 'formattingFidelity'>;
type PublicationSafetyEvaluatorCheckName = Exclude<TaggedPublicationSafetyCheckName, 'formattingFidelity'>;

/**
 * The structural publication gate: accept/reject text (with layout
 * characters), paragraph topology, bookmarks and field structure.
 *
 * The expected texts must be `extractRoundTripComparisonText(..., {
 * layoutCharacters: true })` projections and the expected topologies
 * `extractRoundTripParagraphTopology` projections of the source sides.
 *
 * @internal Exported for gate fault-injection tests.
 * @see https://github.com/UseJunior/safe-docx/issues/1026
 * @see https://github.com/UseJunior/safe-docx/issues/1027
 */
export function evaluateSafetyChecks(
  originalTextForRoundTrip: string,
  revisedTextForRoundTrip: string,
  originalBookmarkDiagnostics: BookmarkDiagnostics,
  revisedBookmarkDiagnostics: BookmarkDiagnostics,
  candidateXml: string,
  auxiliarySidecars: {
    footnotesXmls: ReadonlyArray<string | null>;
    endnotesXmls: ReadonlyArray<string | null>;
    selectedStoryXmls: ReadonlyArray<{ path: string; xml: string }>;
  },
  expectedParagraphTopology: {
    original: readonly string[];
    revised: readonly string[];
  },
  /**
   * `extractRoundTripParagraphProperties(...).properties` of the source
   * projections. Omitted only by direct gate tests that do not exercise the
   * property check, which then passes.
   */
  expectedParagraphProperties?: {
    /** Omitted when Reject All is not held to the original's properties. */
    original?: readonly string[];
    revised: readonly string[];
  },
  /**
   * The source sides that `expectedParagraphTopology` was read from: the
   * original after Reject All and the revised document after Accept All.
   * Without them, no container counts as emptied in a source already (#1971).
   */
  sourceProjections?: { readonly original: string; readonly revised: string },
): {
  safe: boolean;
  checks: PublicationSafetyEvaluatorChecks;
  failedChecks: PublicationSafetyEvaluatorCheckName[];
  failureDetails?: ReconstructionSafetyFailureDetails;
  failureSummary?: ReconstructionSafetyFailureSummary;
  rejectPropertyIndexes?: number[];
} {
  const acceptedXml = acceptAllChanges(candidateXml);
  const rejectedXml = rejectAllChanges(candidateXml);
  // The text projection reads a contents entry's page number as its live field,
  // and knows the entry by its paragraph style. Where removed paragraphs merge
  // into the entry, the style is the surviving mark's, as in Word.
  const acceptedReading = survivingMarkProjection(candidateXml, 'accept', acceptAllChanges, acceptedXml);
  const rejectedReading = survivingMarkProjection(candidateXml, 'reject', rejectAllChanges, rejectedXml);
  const acceptedText = extractRoundTripComparisonText(acceptedReading, { layoutCharacters: true });
  const rejectedText = extractRoundTripComparisonText(rejectedReading, { layoutCharacters: true });
  // Stamp whole inserted or deleted block containers first, so the shell
  // each leaves in the projection removing its content is recognised.
  const topologyProjection = (
    revision: 'w:ins' | 'w:del',
    project: (xml: string) => string,
    projected: string,
    reading: string,
  ): { texts: string[]; properties: string[] } => {
    const { xml: stamped, marker } = markWholeTrackedContainers(
      candidateXml, revision, revision === 'w:ins' ? sourceProjections?.original : sourceProjections?.revised);
    const resolved = stamped === candidateXml ? projected : project(stamped);
    const texts = extractRoundTripParagraphProperties(resolved, marker).texts;
    if (!expectedParagraphProperties) return { texts, properties: [] };
    // Measure properties on a copy whose removed marks already carry the
    // properties of the mark that survives each merge (#1493).
    const measured = stamped === candidateXml ? reading : survivingMarkProjection(
      stamped, revision === 'w:del' ? 'accept' : 'reject', project, resolved);
    return { texts, properties: extractRoundTripParagraphProperties(measured, marker).properties };
  };
  const acceptParagraphs = topologyProjection('w:del', acceptAllChanges, acceptedXml, acceptedReading);
  const rejectParagraphs = topologyProjection('w:ins', rejectAllChanges, rejectedXml, rejectedReading);
  const topologyMismatch = (projection: 'accept' | 'reject', expected: readonly string[], actual: readonly string[]) => {
    const mismatch = compareParagraphTopology(expected, actual);
    return mismatch && finalMarkParagraphStays(candidateXml, projection)
      ? compareParagraphTopology(expected, actual, true)
      : mismatch;
  };
  const acceptTopologyMismatch = topologyMismatch('accept', expectedParagraphTopology.revised, acceptParagraphs.texts);
  const rejectTopologyMismatch = topologyMismatch('reject', expectedParagraphTopology.original, rejectParagraphs.texts);
  // #1493: which mark survives a merge decides the merged paragraph's
  // properties, and text alone cannot see it.
  const acceptPropertyMismatch = expectedParagraphProperties && compareParagraphProperties(
    expectedParagraphProperties.revised, acceptParagraphs.properties, acceptParagraphs.texts);
  const rejectPropertyMismatch = expectedParagraphProperties?.original && compareParagraphProperties(
    expectedParagraphProperties.original, rejectParagraphs.properties, rejectParagraphs.texts);
  const rejectPropertyIndexes: number[] = [];
  if (rejectPropertyMismatch && expectedParagraphProperties?.original) {
    const expected = expectedParagraphProperties.original;
    for (let index = 0; index < Math.min(expected.length, rejectParagraphs.properties.length); index++) {
      if (expected[index] !== rejectParagraphs.properties[index]) rejectPropertyIndexes.push(index);
    }
  }
  const acceptedBookmarkDiagnostics = collectBookmarkDiagnostics(acceptedXml);
  const rejectedBookmarkDiagnostics = collectBookmarkDiagnostics(rejectedXml);
  const combinedBookmarkDiagnostics = collectBookmarkDiagnostics(candidateXml);
  const acceptTextComparison = compareTexts(
    revisedTextForRoundTrip, acceptedText, normalizeLayoutPreservingText);
  const rejectTextComparison = compareTexts(
    originalTextForRoundTrip, rejectedText, normalizeLayoutPreservingText);

  const combinedBookmarksOk = bookmarkDiagnosticsIntroduceNoStructuralAnomalies(
    combinedBookmarkDiagnostics,
    combinedBookmarkAllowance(originalBookmarkDiagnostics, revisedBookmarkDiagnostics),
  );
  const acceptBookmarksOk = combinedBookmarksOk &&
    bookmarkDiagnosticsIntroduceNoStructuralAnomalies(
      acceptedBookmarkDiagnostics,
      revisedBookmarkDiagnostics,
    );
  const rejectBookmarksOk = combinedBookmarksOk &&
    bookmarkDiagnosticsIntroduceNoStructuralAnomalies(
      rejectedBookmarkDiagnostics,
      originalBookmarkDiagnostics,
    );

  // Validate field structure for the main-story round-trip projection and the
  // final relationship-selected and note stories captured after assembly.
  const acceptedStories = splitStories(
    acceptedXml,
    auxiliarySidecars.footnotesXmls,
    auxiliarySidecars.endnotesXmls,
    auxiliarySidecars.selectedStoryXmls.map(({ path, xml }) => ({
      path,
      xml: acceptAllChanges(xml),
    })),
  );
  const rejectedStories = splitStories(
    rejectedXml,
    auxiliarySidecars.footnotesXmls,
    auxiliarySidecars.endnotesXmls,
    auxiliarySidecars.selectedStoryXmls.map(({ path, xml }) => ({
      path,
      xml: rejectAllChanges(xml),
    })),
  );
  // The full validateFieldStructure check runs on the accept/reject projections
  // (per-story). There is deliberately no additional gate on the combined view:
  // the former #217 no-fldChar-in-del rule was removed after Word 16.112 and
  // Aspose.Words 25.10 were both measured emitting whole deleted fields inside
  // <w:del>, with output that validates against the Transitional WML schema.
  const fieldStructureOk =
    validateFieldStructure(acceptedStories) &&
    validateFieldStructure(rejectedStories);

  const checks: PublicationSafetyEvaluatorChecks = {
    acceptText: acceptTextComparison.normalizedIdentical,
    rejectText: rejectTextComparison.normalizedIdentical,
    // Separate from the text checks, whose normalization collapses repeated
    // paragraph breaks: an empty paragraph dropped or added changes only this.
    acceptParagraphTopology: acceptTopologyMismatch === undefined,
    rejectParagraphTopology: rejectTopologyMismatch === undefined,
    acceptParagraphProperties: acceptPropertyMismatch === undefined,
    rejectParagraphProperties: rejectPropertyMismatch === undefined,
    // Hoisting may intentionally normalize which source marker carries a
    // bookmark name, so source-inventory equality is too strict. Publication
    // still fails closed on new balance, uniqueness, and reference anomalies
    // in the combined document or either projection. An anomaly already
    // present in a source remains diagnostic rather than being silently
    // repaired by the tagged path.
    acceptBookmarks: acceptBookmarksOk,
    rejectBookmarks: rejectBookmarksOk,
    fieldStructure: fieldStructureOk,
  };

  const failedChecks: PublicationSafetyEvaluatorCheckName[] = (Object.entries(checks) as Array<
    [PublicationSafetyEvaluatorCheckName, boolean]
  >)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);

  const failureDetails: ReconstructionSafetyFailureDetails = {};
  if (!checks.acceptText) {
    failureDetails.acceptText = buildTextMismatchDetails(revisedTextForRoundTrip, acceptedText);
  }
  if (!checks.rejectText) {
    failureDetails.rejectText = buildTextMismatchDetails(originalTextForRoundTrip, rejectedText);
  }
  if (acceptTopologyMismatch) failureDetails.acceptParagraphTopology = acceptTopologyMismatch;
  if (rejectTopologyMismatch) failureDetails.rejectParagraphTopology = rejectTopologyMismatch;
  if (acceptPropertyMismatch) failureDetails.acceptParagraphProperties = acceptPropertyMismatch;
  if (rejectPropertyMismatch) failureDetails.rejectParagraphProperties = rejectPropertyMismatch;
  if (!acceptBookmarksOk) {
    failureDetails.acceptBookmarks = buildBookmarkMismatchDetails(
      revisedBookmarkDiagnostics,
      acceptedBookmarkDiagnostics
    );
  }
  if (!rejectBookmarksOk) {
    failureDetails.rejectBookmarks = buildBookmarkMismatchDetails(
      originalBookmarkDiagnostics,
      rejectedBookmarkDiagnostics
    );
  }

  return {
    ...(rejectPropertyIndexes.length ? { rejectPropertyIndexes } : {}),
    safe: failedChecks.length === 0,
    checks,
    failedChecks,
    failureDetails: failedChecks.length > 0 ? failureDetails : undefined,
    failureSummary: failedChecks.length > 0 ? buildFailureSummary(failureDetails) : undefined,
  };
}

/**
 * The first identifier above every `w:id` written with the `w` prefix in the
 * package's `word/*.xml` parts, by docx-core's reservation rule (canonical
 * value; an identifier at or past 2^53 does not count). A text scan rather
 * than a parse, because it runs once per nested story: an identifier it
 * misses (another prefix) is still made unique by
 * {@link renumberDuplicateRevisionIdsAcrossParts} at the end.
 *
 * {@link holdsAnnotationIds} selects the parts.
 */
async function firstAvailablePackageRevisionId(document: Buffer): Promise<number> {
  const archive = await DocxArchive.load(document);
  const state = createRevisionIdState();
  for (const path of archive.listFiles()) {
    if (!holdsAnnotationIds(path)) continue;
    const xml = await archive.getFile(path);
    if (!xml) continue;
    for (const match of xml.matchAll(/\bw:id\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      reserveRevisionId(state, match[1] ?? match[2]!);
    }
  }
  return state.nextId;
}

/** Build the authoritative result through the sole revised-base tagged construction. */
async function compareDocumentsTaggedCore(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
  bookmarkNameReservations?: Set<string>,
  minimumRevisionId?: number,
  guardTableTopology = true,
  representPicturePayloadSwaps = false,
  deferStoryCheck?: DeferStoryCheck,
): Promise<TaggedCompareResult> {
  checkTimeBudget('story');
  const standalone = await buildTaggedPackage(original, revised, {
    author: options.author ?? 'Comparison',
    date: revisionDate(options),
    moveDetection: {
      detectMoves: options.moveDetection?.detectMoves ?? DEFAULT_MOVE_DETECTION_SETTINGS.detectMoves,
    },
    formatDetection: {
      ...DEFAULT_FORMAT_DETECTION_SETTINGS,
      ...options.formatDetection,
    },
    numbering: {
      ...DEFAULT_NUMBERING_OPTIONS,
      ...options.numbering,
    },
    revisionAttributionRanges: options.revisionAttributionRanges,
    revisionGrouping: options.revisionGrouping,
    publicationSafetyEvaluator: options.taggedTreePublicationSafetyEvaluator,
    formattingFidelityEvaluator: options.taggedTreeFormattingFidelityEvaluator,
    bookmarkNameReservations,
    onOriginalBookmarkRenames: options.onOriginalBookmarkRenames,
    onBodyAlignmentKeys: options.onBodyAlignmentKeys,
    preferSectionBreaks: options.preferSectionBreaks,
    respelledStoryParts: options.respelledStoryParts,
    minimumRevisionId,
    guardTableTopology,
    representPicturePayloadSwaps,
  }, deferStoryCheck);
  return {
    document: standalone.document,
    stats: standalone.stats,
    engine: 'tagged-tree',
    unrepresentedChanges: standalone.unrepresentedChanges,
    respelledSlots: standalone.respelledSlots,
    relationshipOnlySlots: standalone.relationshipOnlySlots,
    ancillaryFieldEvidence: standalone.ancillaryFieldEvidence,
    revisionAttributions: standalone.revisionAttributions,
  };
}

/**
 * Refuse a WML Strict input before any Transitional-only stage reads it as an
 * empty document (#1025). The error names the side so a two-file caller knows
 * which input to re-save; `DocxDocument.load` applies the same gate for the
 * session path.
 */
async function assertTransitionalComparisonInputs(original: Buffer, revised: Buffer): Promise<void> {
  const inputs: Array<['original' | 'revised', Buffer]> = [
    ['original', original],
    ['revised', revised],
  ];
  for (const [side, buffer] of inputs) {
    const archive = await DocxArchive.load(buffer);
    assertTransitionalWordprocessingML(parseXml(await archive.getDocumentXml()), { side });
  }
}

/**
 * Compare supported VML text-box content as independent nested stories.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @see https://github.com/UseJunior/safe-docx/issues/713
 */
async function compareDocumentsTagged(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
  blankSlotParts: BlankSlotParts,
  deferStoryCheck: DeferStoryCheck,
  displacedCopyPartPaths: Set<string>,
): Promise<TaggedCompareResult> {
  await assertTransitionalComparisonInputs(original, revised);
  revised = await withTextBoxCommentCollisionsResolved(original, revised);
  const preparedPlan = await prepareTextBoxStoryComparison(original, revised, blankSlotParts);
  const [originalArchive, revisedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
  ]);
  // The outer comparison runs first on the plain path, so a malformed part
  // still fails with its own typed error before the bookmark scan reads it.
  const reserveBookmarkNames = (): Promise<Set<string>> =>
    collectWordPartBookmarkNames([originalArchive, revisedArchive]);
  let bookmarkNameReservations = preparedPlan ? await reserveBookmarkNames() : undefined;
  const renamedInBody = new Map<string, string>();
  const outerOptions: AtomizerOptions = {
    ...options,
    onOriginalBookmarkRenames: (renames) => {
      for (const [name, renamed] of renames) renamedInBody.set(name, renamed);
      options.onOriginalBookmarkRenames?.(renames);
    },
  };
  const outerResult = preparedPlan
    ? await compareDocumentsTaggedCore(
      preparedPlan.outerOriginal,
      preparedPlan.outerRevised,
      outerOptions,
      bookmarkNameReservations,
      undefined,
      true,
      true,
      deferStoryCheck,
    )
    : await compareDocumentsTaggedCore(original, revised, outerOptions, undefined, undefined, true, true, deferStoryCheck);
  let sectionAligned: Awaited<ReturnType<typeof sectionAlignedOrdinaryStoryInputs>> | undefined;
  if (!preparedPlan) {
    // No text-box or topology-matched story to split out. A header/footer
    // text edit across a section-layout change is paired only now, through
    // the section alignment the body comparison emitted (#1390).
    sectionAligned = await sectionAlignedOrdinaryStoryInputs(
      original,
      revised,
      outerResult.document,
      new Set(),
    );
    if (sectionAligned.stories.length === 0) {
      return withRepresentedPackageChangesRemoved(original, revised, outerResult);
    }
  }
  bookmarkNameReservations ??= await reserveBookmarkNames();
  const textBoxPlan: TextBoxStoryComparisonPlan = preparedPlan ?? {
    outerOriginal: original,
    outerRevised: revised,
    originalDocumentXml: await originalArchive.getDocumentXml(),
    revisedDocumentXml: await revisedArchive.getDocumentXml(),
    stories: [],
    validateAncillaryProjection: false,
    hasAncillaryTextBoxStories: false,
    hasUnpairedTextBoxes: false,
    representedAncillaryChanges: [],
  };

  const storyResults: Array<{
    index: number;
    visualIndex: number;
    partPath: string;
    container: 'textBox' | 'ancillaryPart';
    ancillaryMode?: 'ordinary' | 'inserted' | 'deleted';
    result: CompareResult;
    story: TextBoxStoryInput;
  }> = [];
  const rejectedSelectedStoryPaths =
    await rejectedSelectedAncillaryStoryPaths(
      textBoxPlan.outerOriginal,
    );
  // A w:sectPrChange snapshot is CT_SectPrBase, so reject-all keeps a live
  // header/footer reference (#944). A story the compared document still
  // selects after reject-all cannot be a tracked insertion; it stays in
  // unrepresentedChanges. A reference Reject All only carries forward from the
  // removed inserted boundary (#1144) selects the story blank (#1204).
  const rejectedComparedStoryPaths =
    await rejectedSelectedAncillaryStoryPaths(outerResult.document, {
      ignoreCarriedReferences: true,
    });
  // A removed section's story is representable only where the outer
  // comparison left it reachable from revision markup (#754). Stories that
  // fail that check are skipped here and stay in unrepresentedChanges.
  const deletedStoryOutputPaths = await deletedAncillaryStoryOutputPaths(
    outerResult.document,
    textBoxPlan.stories,
  );
  const sectionAlignedStories = new Set<TextBoxStoryInput>();
  const representedPartPaths = new Set<string>();
  const allocatedDrawingIds = new Set<number>();
  const allocatedShapeIds = new Set<number>();
  let nextPackageRevisionId = await firstAvailablePackageRevisionId(outerResult.document);
  // A header or footer part whose story comparison is refused is left out of
  // the redline whole: none of its stories is spliced, so the output carries
  // the revised part, and it is listed. The outer comparison already lists a
  // part whose ordinary content changed; a part holding a text box is listed
  // here too, since the outer comparison never sees its box content (#1469).
  // An inserted or deleted part's lifecycle story stands alone, and its path
  // may name an original-package part; every other story shares its revised
  // part with that part's ordinary and text-box stories.
  const sharesRevisedPart = (story: TextBoxStoryInput): boolean =>
    story.ancillaryMode !== 'inserted' && story.ancillaryMode !== 'deleted';
  const refusedPartPaths = new Set<string>();
  const refusedPartChanges: UnrepresentedChange[] = [];
  const revisedBindings = auditSectPr(
    textBoxPlan.revisedDocumentXml,
    await revisedArchive.getFile('word/_rels/document.xml.rels'),
  ).bindings;
  const refuseStoryPart = (story: TextBoxStoryInput, reason: string): void => {
    if (story.partPath === 'word/document.xml') {
      throw new UnsupportedTextBoxRevisionError([{
        index: story.visualIndex,
        partPath: story.partPath,
        reason,
      }]);
    }
    if (!sharesRevisedPart(story)) return;
    if (!refusedPartPaths.has(story.partPath)) recordDegradation('storyPartLeftUncompared', story.partPath);
    refusedPartPaths.add(story.partPath);
    representedPartPaths.delete(story.partPath);
    for (let index = storyResults.length - 1; index >= 0; index -= 1) {
      const { story: compared } = storyResults[index]!;
      if (sharesRevisedPart(compared) && compared.partPath === story.partPath) storyResults.splice(index, 1);
    }
    if (!textBoxPlan.stories.some((other) => other.container === 'textBox' && other.partPath === story.partPath)) {
      return;
    }
    for (const binding of revisedBindings) {
      if (binding.targetPath !== story.partPath) continue;
      refusedPartChanges.push({
        scope: binding.kind,
        kind: 'changed',
        sectionIndex: binding.sectionOrdinal,
        role: binding.role,
      });
    }
  };
  const compareStory = async (story: TextBoxStoryInput): Promise<void> => {
    if (sharesRevisedPart(story) && refusedPartPaths.has(story.partPath)) return;
    // Word's unlink-from-previous shape beside an added break (#1500): the
    // final section, which Reject All keeps, points at a new part holding an
    // edited copy of the story it showed. The new part stays selected after
    // Reject All, so it cannot be a plain tracked insertion; where it holds a
    // text box (the plain-story section-aligned pairing below declines one),
    // the story it displaces is copied in and tracked the other way, as for
    // a carried reference (#1454).
    let rejectKeptDisplacedStoryXml: string | undefined;
    if (
      story.ancillaryMode === 'inserted' &&
      !story.slotLifecycle &&
      !rejectedSelectedStoryPaths.has(story.partPath) &&
      rejectedComparedStoryPaths.has(story.partPath) &&
      await storyHoldsTextBox(story.revised)
    ) {
      rejectKeptDisplacedStoryXml = await displacedLifecycleStoryXml(
        outerResult.document,
        textBoxPlan.outerOriginal,
        story.partPath,
        'inserted',
      );
    }
    // A section-aligned whole replacement (#1475) brings the story it
    // replaces with it; its part is selected on both projections.
    if (story.replacedStoryXml !== undefined) rejectKeptDisplacedStoryXml = story.replacedStoryXml;
    if (
      story.ancillaryMode === 'inserted' &&
      !story.slotLifecycle &&
      rejectKeptDisplacedStoryXml === undefined &&
      (rejectedSelectedStoryPaths.has(story.partPath) ||
        rejectedComparedStoryPaths.has(story.partPath))
    ) {
      return;
    }
    if (
      story.ancillaryMode === 'deleted' &&
      !story.slotLifecycle &&
      !deletedStoryOutputPaths.has(story)
    ) {
      return;
    }
    // A lifecycle story has content on one side only; its nested comparison
    // runs the empty side against itself and the marker below supplies the
    // revisions.
    const lifecycleEmptySide =
      story.ancillaryMode === 'inserted'
        ? story.original
        : story.ancillaryMode === 'deleted'
          ? story.revised
          : undefined;
    // A nested story's tables get the main-body row machinery: an inserted
    // or deleted row is tracked with w:trPr/w:ins or w:trPr/w:del, and a
    // changed row skeleton is replaced (#1393). When the guard refuses a
    // header or footer part's own story, beside a text box or not, the part
    // is left uncompared and listed (as a part the eligibility gates turned
    // away is) instead of aborting the whole comparison (#1469). A text-box
    // story keeps the unguarded comparison it used before, unless that
    // wraps a table row or cell in a revision wrapper, which the schema
    // forbids: its part is then refused the same way.
    const renamedInStory = new Map<string, string>();
    const compareNestedStory = (guardTableTopology: boolean): Promise<TaggedCompareResult> =>
      inDegradationStory(story.partPath, () => compareDocumentsTaggedCore(
        lifecycleEmptySide ?? story.original,
        lifecycleEmptySide ?? story.revised,
        {
          ...options,
          // The ranges name paragraphs of the body, and this story holds none of
          // them. The body's own comparison has attributed them already (#1966).
          revisionAttributionRanges: undefined,
          onOriginalBookmarkRenames: (renames) => {
            for (const [name, renamed] of renames) renamedInStory.set(renamed, name);
            options.onOriginalBookmarkRenames?.(renames);
          },
        },
        bookmarkNameReservations,
        nextPackageRevisionId,
        guardTableTopology,
      ));
    let result: TaggedCompareResult;
    try {
      result = await compareNestedStory(true);
      // A nested story's unrepresented changes are not published, so a
      // row-less table it would leave out (#1400) is refused like any other.
      const leftOut = result.unrepresentedChanges?.find((change) => change.scope === 'table');
      if (leftOut) throw new UnsupportedTableTopologyComparisonError('emptyTable', leftOut.table?.index ?? 0);
    } catch (error) {
      if (!(error instanceof UnsupportedTableTopologyComparisonError)) throw error;
      if (story.container === 'ancillaryPart') {
        refuseStoryPart(story, 'the table-topology guard refused the story');
        return;
      }
      recordDegradation('tableGuardRetried', story.partPath);
      result = await compareNestedStory(false);
      if (await revisionWrapsTableStructure(result.document)) {
        refuseStoryPart(story, 'the text-box story comparison would wrap a table row or cell in a revision');
        return;
      }
    }
    // A header or footer part whose own comparison does not reproduce both
    // sides (its table rows paired differently from the eligibility
    // scaffold) stays listed too (#1467), beside a text box or not (#1469):
    // the box content is compared as its own story, and the part's ordinary
    // story carries the revised box on both sides.
    if (
      story.container === 'ancillaryPart' &&
      story.ancillaryMode !== 'inserted' &&
      story.ancillaryMode !== 'deleted' &&
      !(await storyComparisonReproducesBothSides(
        story.original, story.revised, result.document, result.unrepresentedChanges, renamedInStory))
    ) {
      refuseStoryPart(story, 'the story comparison did not reproduce both sides');
      return;
    }
    refuseUnreportedBlockContainer(result.unrepresentedChanges, story.partPath);
    if (story.ancillaryMode === 'inserted' || story.ancillaryMode === 'deleted') {
      const inserted = story.ancillaryMode === 'inserted';
      // Where the projection that drops this story carries its part onto a
      // section that showed another story, that story is copied in and
      // tracked the other way (#1454).
      const displacedStoryXml = story.slotLifecycle
        ? undefined
        : rejectKeptDisplacedStoryXml ?? await displacedLifecycleStoryXml(
          outerResult.document,
          inserted ? textBoxPlan.outerOriginal : textBoxPlan.outerRevised,
          deletedStoryOutputPaths.get(story) ?? story.partPath,
          inserted ? 'inserted' : 'deleted',
        );
      const marked = await (inserted ? markInsertedAncillaryStoryParagraphs : markDeletedAncillaryStoryParagraphs)(
        inserted ? story.revised : story.original,
        outerResult.document,
        options.author ?? 'Comparison',
        revisionDate(options),
        nextPackageRevisionId,
        { blankFinalParagraph: story.slotLifecycle, displacedStoryXml, allocatedDrawingIds, allocatedShapeIds },
      );
      const ranges = marked.markedParagraphs;
      const displaced = marked.displacedParagraphs;
      if (displaced > 0) displacedCopyPartPaths.add(deletedStoryOutputPaths.get(story) ?? story.partPath);
      result = {
        ...result,
        document: marked.document,
        stats: inserted
          ? {
            ...result.stats,
            insertions: ranges,
            insertedRanges: ranges,
            insertedAtoms: Math.max(result.stats.insertedAtoms, ranges),
            deletions: result.stats.deletions + displaced,
            deletedRanges: result.stats.deletedRanges + displaced,
            deletedAtoms: result.stats.deletedAtoms + displaced,
            insertedTableRows: result.stats.insertedTableRows + marked.markedRows,
            deletedTableRows: result.stats.deletedTableRows + marked.displacedRows,
          }
          : {
            ...result.stats,
            deletions: ranges,
            deletedRanges: ranges,
            deletedAtoms: Math.max(result.stats.deletedAtoms, ranges),
            insertions: result.stats.insertions + displaced,
            insertedRanges: result.stats.insertedRanges + displaced,
            insertedAtoms: result.stats.insertedAtoms + displaced,
            insertedTableRows: result.stats.insertedTableRows + marked.displacedRows,
            deletedTableRows: result.stats.deletedTableRows + marked.markedRows,
          },
      };
    }
    nextPackageRevisionId = Math.max(
      nextPackageRevisionId,
      await firstAvailablePackageRevisionId(result.document),
    );
    if (story.container === 'ancillaryPart' && !sectionAlignedStories.has(story)) {
      representedPartPaths.add(story.partPath);
    }
    storyResults.push({
      index: story.index,
      visualIndex: story.visualIndex,
      // The splice targets the part where the outer package holds the story.
      partPath: deletedStoryOutputPaths.get(story) ?? story.partPath,
      container: story.container,
      ancillaryMode: story.ancillaryMode,
      result,
      story,
    });
  };
  for (const story of textBoxPlan.stories) {
    // The plan was made before the body comparison renamed bookmarks. A text
    // box in the body takes the new names (#2086). In a header or footer a
    // changed field code would keep the whole part from being tracked, so
    // those keep their names and are listed (`movedReferenceChanges`).
    if (renamedInBody.size > 0 && story.partPath === 'word/document.xml') {
      const archive = await DocxArchive.load(story.original);
      await renameOriginalBookmarkTargetsAcrossWordParts(archive, renamedInBody);
      story.original = await archive.save();
    }
    await compareStory(story);
  }
  // Every part no story above wrote is open to section-aligned pairing (#1390).
  // These stories prove their own pages right in both projections
  // (`pairStoriesThroughSectionAlignment`), so they do not ask for the
  // whole-package projection check, which also judges pages they leave alone.
  sectionAligned ??= await sectionAlignedOrdinaryStoryInputs(
    original,
    revised,
    outerResult.document,
    new Set([...storyResults.map((storyResult) => storyResult.partPath), ...refusedPartPaths]),
  );
  for (const story of sectionAligned.stories) {
    sectionAlignedStories.add(story);
    try {
      await compareStory(story);
    } catch (error) {
      // This story was compared only on the chance that it can be tracked
      // (#2124). What the comparison cannot represent leaves the part listed;
      // it does not stop the rest of the redline.
      const { family } = comparisonErrorInfo(error) ?? {};
      if (!story.mayStayListed || (family !== 'UnsupportedContent' && family !== 'ComparisonProofFailure')) throw error;
      refuseStoryPart(story, 'the story comparison refused the story');
    }
  }

  const assembled = await assembleTextBoxStoryComparison(
    outerResult.document,
    storyResults.map(({ index, visualIndex, partPath, container, result, story }) => ({
      index,
      visualIndex,
      partPath,
      container,
      document: result.document,
      original: story.original,
      revised: story.revised,
      placeholder: story.placeholder,
    })),
  );
  const withStoryComments = await mergeTextBoxStoryComments(
    assembled,
    storyResults
      .filter(({ partPath, container }) => container === 'textBox' && partPath === 'word/document.xml')
      .map(({ result }) => result.document),
  );
  // Unpaired body text boxes stay whole in the outer comparison, which tracks
  // their anchor runs; their stories are marked to match (#1031).
  const lifecycle = await markTrackedTextBoxLifecycles(
    withStoryComments,
    options.author ?? 'Comparison',
    revisionDate(options),
    Math.max(nextPackageRevisionId, await firstAvailablePackageRevisionId(assembled)),
    textBoxPlan.lifecycleAncillaryPartPaths,
  );
  const document = lifecycle.document;
  const comparedArchive = await DocxArchive.load(document);
  const comparedDocumentXml = await comparedArchive.getDocumentXml();
  const assembledBookmarkDiagnostics = collectBookmarkDiagnostics(comparedDocumentXml);
  const sourceDuplicateBookmarkNames = new Set([
    ...collectBookmarkDiagnostics(textBoxPlan.originalDocumentXml).duplicateStartNames,
    ...collectBookmarkDiagnostics(textBoxPlan.revisedDocumentXml).duplicateStartNames,
  ]);
  const introducedDuplicateBookmarkNames =
    assembledBookmarkDiagnostics.duplicateStartNames.filter(
      (name) => !sourceDuplicateBookmarkNames.has(name),
    );
  if (introducedDuplicateBookmarkNames.length > 0) {
    // Bookmark names are scanned in word/document.xml only.
    throw new UnsupportedTextBoxRevisionError([{
      index: textBoxPlan.stories.find((story) => story.partPath === 'word/document.xml')?.visualIndex ?? 0,
      partPath: 'word/document.xml',
      reason: 'assembled nested stories introduced duplicate bookmark names: ' +
        introducedDuplicateBookmarkNames.join(', '),
    }]);
  }
  assertAssembledBodyRoundTrip(
    textBoxPlan.originalDocumentXml,
    textBoxPlan.revisedDocumentXml,
    comparedDocumentXml,
  );
  const results = [outerResult, ...storyResults.map(({ result }) => result)];
  const stats = results.reduce<CompareStats>(
    (combined, result) => ({
      atomMetricVersion: 'tagged-token-v1',
      insertions: combined.insertions + result.stats.insertions,
      deletions: combined.deletions + result.stats.deletions,
      modifications: combined.modifications + result.stats.modifications,
      insertedRanges: combined.insertedRanges + result.stats.insertedRanges,
      deletedRanges: combined.deletedRanges + result.stats.deletedRanges,
      insertedAtoms: combined.insertedAtoms + result.stats.insertedAtoms,
      deletedAtoms: combined.deletedAtoms + result.stats.deletedAtoms,
      modifiedParagraphs:
        combined.modifiedParagraphs + result.stats.modifiedParagraphs,
      formatChanges: combined.formatChanges + result.stats.formatChanges,
      formatChangeAtoms:
        combined.formatChangeAtoms + result.stats.formatChangeAtoms,
      insertedTableRows: combined.insertedTableRows + result.stats.insertedTableRows,
      deletedTableRows: combined.deletedTableRows + result.stats.deletedTableRows,
      moves: combined.moves + result.stats.moves,
      movedParagraphs: combined.movedParagraphs + result.stats.movedParagraphs,
      moveFromRanges: combined.moveFromRanges + result.stats.moveFromRanges,
      moveToRanges: combined.moveToRanges + result.stats.moveToRanges,
      styleDefinitionChanges:
        combined.styleDefinitionChanges + result.stats.styleDefinitionChanges,
      numberingLevelChanges:
        combined.numberingLevelChanges + result.stats.numberingLevelChanges,
    }),
    {
      atomMetricVersion: 'tagged-token-v1',
      insertions: 0,
      deletions: 0,
      modifications: 0,
      insertedRanges: 0,
      deletedRanges: 0,
      insertedAtoms: 0,
      deletedAtoms: 0,
      modifiedParagraphs: 0,
      formatChanges: 0,
      formatChangeAtoms: 0,
      insertedTableRows: 0,
      deletedTableRows: 0,
      moves: 0,
      movedParagraphs: 0,
      moveFromRanges: 0,
      moveToRanges: 0,
      styleDefinitionChanges: 0,
      numberingLevelChanges: 0,
    },
  );
  // Section-aligned header/footer entries are not dropped here by section
  // index and kind: that pairing reads a part with no text as no part, so it
  // would hide a removed empty-but-tall header. `withRepresentedPackageChangesRemoved`
  // judges each entry on the spliced package instead (#1427).
  // A header/footer whose only differences are its text-box stories and the
  // drawings listed with the `drawing` scope is represented by those (#1382).
  const drawingAccountedPartPaths = new Set(textBoxPlan.drawingAccountedPartPaths);
  const unrepresentedChanges = [...(outerResult.unrepresentedChanges ?? []).filter(
    (change) => !textBoxPlan.representedAncillaryChanges.some(
      (represented) =>
        (representedPartPaths.has(represented.partPath) ||
          drawingAccountedPartPaths.has(represented.partPath)) &&
        change.scope === represented.scope &&
        change.kind === represented.kind &&
        change.sectionIndex === represented.sectionIndex &&
        change.role === represented.role,
    ),
  ), ...(textBoxPlan.drawingChanges ?? [])];
  const nestedFormatting = new Map<string, NonNullable<UnrepresentedChange['formatting']>>();
  for (const { result, partPath, container, story } of storyResults) {
    const visualIndex = story.originalVisualIndex ?? story.visualIndex;
    for (const change of result.unrepresentedChanges ?? []) {
      if (change.scope !== 'formatting' || !change.formatting) continue;
      if (visualIndex < 0) throw new UnsupportedTextBoxRevisionError([{
        index: story.index, partPath, container, reason: 'formatting drift has no original text box location',
      }]);
      const originalPartPath = story.originalPartPath ?? partPath;
      const key = JSON.stringify([originalPartPath, container, visualIndex, change.formatting.paragraphIndex]);
      const existing = nestedFormatting.get(key);
      if (existing) {
        existing.properties = [...new Set([...existing.properties, ...change.formatting.properties])];
        continue;
      }
      const formatting = {
        ...change.formatting, partPath: originalPartPath,
        ...(originalPartPath !== partPath ? { outputPartPath: partPath } : {}),
        ...(container === 'textBox' ? { textBoxIndex: visualIndex } : {}),
      };
      nestedFormatting.set(key, formatting);
      unrepresentedChanges.push({ ...change, formatting });
    }
  }
  for (const change of refusedPartChanges) {
    if (!unrepresentedChanges.some((listed) =>
      listed.scope === change.scope &&
      listed.kind === change.kind &&
      listed.sectionIndex === change.sectionIndex &&
      listed.role === change.role)) {
      unrepresentedChanges.push(change);
    }
  }
  if (
    textBoxPlan.hasAncillaryTextBoxStories ||
    representedPartPaths.size > 0
  ) {
    // Reject All shows the revised drawing of a listed header/footer text box
    // (#1382), so the original it is held to carries that drawing too. A
    // listed header/footer no story compared shows the revised part (#1391).
    await assertAncillaryTextBoxStoryProjection(
      textBoxPlan.ancillaryProjectionOriginal ?? original,
      revised,
      document,
      {
        changes: unrepresentedChanges,
        comparedPartPaths: new Set(storyResults.map(({ partPath }) => partPath)),
        displacedCopyPartPaths,
      },
    );
  }
  // Stories paired through the aligned sections alone carry no listing
  // excuse: the redline must reproduce every page of both inputs (#1502).
  if (textBoxPlan.exactAncillaryProjectionRequired) {
    await assertAncillaryTextBoxStoryProjection(
      textBoxPlan.ancillaryProjectionOriginal ?? original,
      revised,
      document,
      { changes: unrepresentedChanges.filter((change) => change.scope === 'formatting'),
        comparedPartPaths: new Set(), displacedCopyPartPaths },
    );
  }

  // A part whose listed drawings describe only their own boxes is judged as
  // the projection check judges it: Reject All shows the revised drawings
  // around the original stories, and the `drawing` entries name that
  // difference. A positional header/footer entry a changed section count
  // leaves behind is then dropped when the part's stories are carried
  // (#1487). A drawing that draws more than its box keeps the part's entry.
  const result = await withRepresentedPackageChangesRemoved(textBoxPlan.drawingAccountedOriginal ?? original, revised, {
    ...outerResult,
    document,
    stats,
    unrepresentedChanges:
      unrepresentedChanges.length > 0
        ? unrepresentedChanges
        : undefined,
  });
  // Nor may such a redline list a header/footer it did not track: the
  // projection check reads displayed pages only (#1502). A slot listed for its
  // relationships alone has no markup to track (#1993), unless a text-box
  // story left uncompared falls on the same slot.
  if (textBoxPlan.exactAncillaryProjectionRequired) {
    const names = (slots: readonly UnrepresentedChange[], change: UnrepresentedChange): boolean =>
      slots.some((slot) => slot.scope === change.scope && slot.kind === change.kind &&
        slot.sectionIndex === change.sectionIndex && slot.role === change.role);
    await assertListedStoryPartsCompared(revised, {
      changes: (result.unrepresentedChanges ?? []).filter((change) =>
        !names(outerResult.relationshipOnlySlots ?? [], change) || names(refusedPartChanges, change)),
      comparedPartPaths: new Set(storyResults.map(({ partPath }) => partPath)),
    });
  }
  return result;
}

/**
 * Drop the section, header and footer entries the finished package
 * represents, judged on the spliced stories through the section alignment
 * (`subtractRepresentedPackageChanges`). Text-box and section-aligned story
 * redlines are in place only now, so this is the first point at which a
 * header/footer entry can be checked against them (#1427, #1030), and at
 * which a slot held back for this check can be listed (`respelledStorySlots`).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1427
 */
async function withRepresentedPackageChangesRemoved(
  original: Buffer,
  revised: Buffer,
  { respelledSlots = [], relationshipOnlySlots: _relationshipOnlySlots, ...result }: TaggedCompareResult,
): Promise<TaggedCompareResult> {
  const changes = result.unrepresentedChanges ?? [];
  if (respelledSlots.length === 0 && !changes.some((change) => (PACKAGE_SCOPES as ReadonlySet<string>).has(change.scope))) {
    return result;
  }
  const [originalArchive, revisedArchive, comparedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
    DocxArchive.load(result.document),
  ]);
  const kept = await subtractRepresentedPackageChanges({
    original: { archive: originalArchive },
    revised: { archive: revisedArchive },
    compared: { archive: comparedArchive },
    changes,
    alike: respelledSlots,
    scopes: PACKAGE_SCOPES,
  });
  return { ...result, unrepresentedChanges: kept.length > 0 ? kept : undefined };
}

/**
 * List each header and footer that refers to a paragraph that moved. The
 * redline holds that paragraph twice, and the bookmark of the original's copy
 * has another name (`renamed`), so after Reject All the reference does not
 * lead to it (#2086). One that only the original shows is listed as removed,
 * with its section there.
 */
async function movedReferenceChanges(
  revised: DocxArchive,
  redline: DocxArchive,
  renamed: ReadonlyMap<string, string>,
  listed: readonly UnrepresentedChange[],
): Promise<UnrepresentedChange[]> {
  if (renamed.size === 0) return [];
  // A header that was compared but then left as it is has no renamed bookmark.
  const inRedline = await collectWordPartBookmarkNames([redline]);
  const lost = new Set([...renamed].filter(([, name]) => inRedline.has(name)).map(([name]) => name));
  if (lost.size === 0) return [];
  const bindingsOf = async (archive: DocxArchive, resolve = (xml: string) => xml) =>
    auditSectPr(resolve(await archive.getDocumentXml()), await archive.getFile('word/_rels/document.xml.rels')).bindings;
  // The redline keeps the revised parts at their paths.
  const revisedBindings = await bindingsOf(revised);
  const shown = new Set(revisedBindings.map(({ targetPath }) => targetPath));
  const restored = (await bindingsOf(redline, rejectAllChanges)).filter(({ targetPath }) => !shown.has(targetPath));
  const changes: UnrepresentedChange[] = [];
  for (const { kind: scope, sectionOrdinal: sectionIndex, role, targetPath } of [...revisedBindings, ...restored]) {
    const kind = shown.has(targetPath) ? 'changed' : 'removed';
    const xml = await redline.getFile(targetPath);
    if (!xml || listed.some((change) => change.scope === scope && change.kind === kind &&
      change.sectionIndex === sectionIndex && change.role === role)) continue;
    const relationships = await redline.getFile(relationshipPartRelsPath(targetPath)) ?? undefined;
    const references = collectBookmarkReferenceNamesInXml(writeBookmarkLinksAsAnchors(rejectAllChanges(xml), relationships));
    if (references.some((name) => lost.has(name))) changes.push({ scope, kind, sectionIndex, role });
  }
  return changes;
}

/**
 * List every picture or object whose payload the redline does not reproduce:
 * after Reject All it must resolve to the original's payload and after
 * Accept All to the revised's, in every story a reader sees. The main story
 * redlines such swaps itself; a header, footer or note story cannot, so a
 * swap there is named in `unrepresentedChanges` rather than carried silently.
 * Then list the headers and footers that refer to a paragraph that moved, and
 * name the words and link addresses each header and footer leaves unmarked.
 *
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see https://github.com/UseJunior/safe-docx/issues/1430
 */
async function withRedlineAudits(
  original: Buffer,
  revised: Buffer,
  result: TaggedCompareResult,
  renamedBookmarks: ReadonlyMap<string, string>,
): Promise<TaggedCompareResult> {
  const [originalArchive, revisedArchive, outputArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
    DocxArchive.load(result.document),
  ]);
  const reported = result.unrepresentedChanges ?? [];
  const added = [
    ...await auditPicturePayloads(originalArchive, revisedArchive, outputArchive, reported),
    ...await movedReferenceChanges(revisedArchive, outputArchive, renamedBookmarks, reported),
  ];
  const { changes, keptLinkAddresses } = await describeUntrackedStoryWording(
    originalArchive, revisedArchive, outputArchive, [...reported, ...added]);
  return {
    ...result,
    unrepresentedChanges: changes.length > 0 ? changes : undefined,
    ...(keptLinkAddresses.length > 0 ? { keptLinkAddresses } : {}),
  };
}

/** Whether a nested story package's body holds a text box (`w:txbxContent`). */
async function storyHoldsTextBox(storyPackage: Buffer): Promise<boolean> {
  const documentXml = await (await DocxArchive.load(storyPackage)).getDocumentXml();
  return parseXml(documentXml).getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').length > 0;
}

/**
 * Publish through the sole revised-base tagged assembler.
 * @deprecated Use `compareDocuments`, which runs the same engine. docx-markdoc's
 * attribution comparison moved to `@usejunior/docx-compare/markdoc`
 * (`compareWithRevisionAttribution`). Removed from the package root in 0.27.0.
 */
export async function compareDocumentsAtomizer(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions = {},
): Promise<TaggedCompareResult> {
  return atComparisonBoundary(async () => {
    const admitted = await admitComparisonInputs(original, revised, options.limits);
    return compareAdmittedDocuments(original, revised, options, false, admitted);
  }, options);
}

/**
 * Whether unchanged runs may be set aside for this call. Not when the caller
 * addresses positions in the inputs (revision attribution ranges), or
 * replaces the engine's own evaluators, which then see a reduced document.
 */
function mayElideUnchangedRuns(options: AtomizerOptions): boolean {
  return options.elideUnchangedRuns !== false &&
    (options.revisionAttributionRanges?.length ?? 0) === 0 &&
    !options.taggedTreePublicationSafetyEvaluator &&
    !options.taggedTreeFormattingFidelityEvaluator;
}

/** Paragraph ids (`w14:paraId`) in some XML, upper-cased as Word compares them. */
/**
 * Put the set-aside runs back into the reduced redline. The plan only sets
 * aside blocks whose document-wide identifiers (paragraph ids, bookmark ids
 * and names, comment range ids) occur nowhere else in either input, so each
 * should occur exactly once in the restored redline too; if one does not,
 * the full documents are compared, where the collision is seen and resolved.
 * Checked after restoring, so a marker's own reserved bookmark is gone.
 */
async function restoreUnchangedRuns(
  redline: Buffer,
  plan: NonNullable<Awaited<ReturnType<typeof planUnchangedRunElision>>>,
): Promise<Buffer | undefined> {
  const restored = await restoreElidedRuns(redline, plan);
  if (!restored) return undefined;
  const restoredKeys = new Set<string>();
  for (const blocks of plan.restore) {
    const keys = documentWideKeys(blocks);
    if (!keys) return undefined;
    for (const key of keys) restoredKeys.add(key);
  }
  if (restoredKeys.size === 0) return restored;
  const counts = new Map<string, number>();
  const archive = await DocxArchive.load(restored);
  for (const path of await documentWideKeyPartPaths(archive)) {
    const xml = await archive.getFile(path);
    if (xml === null || !/paraId|bookmarkStart|commentRangeStart/u.test(xml)) continue;
    const keys = documentWideKeys(xml);
    if (!keys) return undefined;
    for (const key of keys) if (restoredKeys.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...restoredKeys].every((key) => counts.get(key) === 1) ? restored : undefined;
}

/**
 * The largest share of the documents' paragraphs a reduced pair may keep and
 * still be compared reduced. A reduced comparison that cannot be restored is
 * followed by the full one, so a plan that saves little could nearly double
 * the work; with at most half kept, that case costs at most about one and a
 * half full comparisons (#1740).
 */
const ELISION_MAX_KEPT_SHARE = 0.5;

/**
 * The plan, if setting the runs aside is worth it: the full documents exceed
 * the paragraph limit (the reduced pair then fits it, or is refused with the
 * counts that still need comparing), or the reduced pair keeps at most
 * {@link ELISION_MAX_KEPT_SHARE} of the paragraphs.
 */
function worthEliding(
  plan: Awaited<ReturnType<typeof planElision>>,
  admitted: AdmittedComparisonInputs,
): Awaited<ReturnType<typeof planElision>> {
  if (!plan) return undefined;
  const kept = Math.max(plan.paragraphs.original, plan.paragraphs.revised);
  const whole = Math.max(admitted.paragraphs.original, admitted.paragraphs.revised);
  if (whole > admitted.maxParagraphs || kept <= whole * ELISION_MAX_KEPT_SHARE) return plan;
  countOperation('elision.notWorthwhile');
  return undefined;
}

/** Whether two reports of a body pair's alignment keys are the same. */
function sameAlignmentKeys(
  left: readonly [readonly string[], readonly string[]] | undefined,
  right: readonly [readonly string[], readonly string[]] | undefined,
): boolean {
  if (!left || !right) return false;
  return [0, 1].every((side) => left[side]!.length === right[side]!.length &&
    left[side]!.every((key, index) => key === right[side]![index]));
}

/**
 * The elision plan, or undefined. A plan that cannot be made is not a
 * refusal: the full comparison then admits or refuses the inputs itself.
 */
async function planElision(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
): Promise<Awaited<ReturnType<typeof planUnchangedRunElision>>> {
  if (!mayElideUnchangedRuns(options)) return undefined;
  try {
    return await planUnchangedRunElision(original, revised, {
      numberingEnabled: options.numbering?.enabled ?? DEFAULT_NUMBERING_OPTIONS.enabled,
    });
  } catch (error) {
    // Running out of time is the comparison's outcome, not a reason to start the full comparison.
    if (error instanceof ComparisonTimeoutError) throw error;
    countOperation('elision.planFailed');
    return undefined;
  }
}

/** Whether a paragraph of the body ends a section, as in every document with more than one. */
async function hasSectionBreak(document: Buffer): Promise<boolean> {
  return countSections(await (await DocxArchive.load(document)).getDocumentXml()) > 1;
}

/**
 * {@link compareAlignedDocuments}, with a second attempt for a redline that
 * fails the publication checks. An unchanged section break can be aligned with
 * a blank line that was added before it. It is then tracked as removed and
 * added, and its header references move on Reject All, which the checks
 * refuse. The second attempt aligns breaks with breaks where that is as good.
 *
 * It is not the first attempt because it can also make a redline worse: the
 * edit in a table above the break is then tracked by replacing the table. What
 * the first attempt publishes therefore stays as it is. When the second fails
 * too, the first refusal stands.
 * @internal
 */
export async function compareAdmittedDocuments(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
  dateless: boolean,
  admitted: AdmittedComparisonInputs,
): Promise<TaggedCompareResult> {
  original = await withConventionalPartPaths(original);
  revised = await withConventionalPartPaths(revised);
  const attempt = async (preferSectionBreaks: boolean): Promise<TaggedCompareResult> => {
    // Reported only for the redline that is returned.
    const renames: Array<ReadonlyMap<string, string>> = [];
    const result = await compareAlignedDocuments(original, revised, {
      ...options,
      preferSectionBreaks,
      onOriginalBookmarkRenames: options.onOriginalBookmarkRenames && ((map) => { renames.push(map); }),
    }, dateless, admitted);
    for (const map of renames) options.onOriginalBookmarkRenames?.(map);
    return result;
  };
  try {
    return await attempt(false);
  } catch (refusal) {
    if (!(refusal instanceof TaggedPublicationSafetyError) ||
        !await hasSectionBreak(original) || !await hasSectionBreak(revised)) throw refusal;
    countOperation('alignment.sectionBreakAttempt');
    try {
      return await attempt(true);
    } catch {
      throw refusal;
    }
  }
}

/**
 * The comparison for inputs that have already passed admission, recording
 * degradations. compareDocuments calls it after admitting its inputs itself,
 * so each input is checked once; it passes `dateless` for `date: null`, and
 * every story then builds its revisions without `w:date`.
 *
 * Long runs of unchanged paragraphs are set aside first and put back after,
 * so memory and time follow the size of the changes rather than of the
 * documents (#1740); the paragraph limit then applies to what is compared.
 * When the runs cannot be put back exactly, the full documents are compared.
 * @internal
 */
async function compareAlignedDocuments(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
  dateless: boolean,
  admitted: AdmittedComparisonInputs,
): Promise<TaggedCompareResult> {
  // One clock reading for the whole comparison, written by every story.
  const date = dateless ? null : revisionDate(options);
  const compare = (left: Buffer, right: Buffer, overrides: Partial<AtomizerOptions> = {}) => recordDegradations(
    'word/document.xml',
    () => runTaggedComparison(left, right, { ...options, date, ...overrides }),
  );
  const plan = worthEliding(await planElision(original, revised, options), admitted);
  let compared: Awaited<ReturnType<typeof compare>> | undefined;
  if (plan) {
    countOperation('elision.elidedBlocks', plan.elidedBlocks);
    enforceParagraphLimit(admitted, plan.paragraphs);
    // The plan holds only if the comparison aligns the reduced bodies by the
    // keys the plan read from the source text; the first report is the main
    // story's.
    const bodyKeys: Array<[readonly string[], readonly string[]]> = [];
    // When the output would carry a bookmark name twice, the comparison
    // renames the original's copy, rewrites what names it, and publishes the
    // main story again. The reduced attempt stands only if the set-aside
    // blocks name none of the renamed bookmarks and the second publication
    // aligned the bodies by the same keys.
    const renames: Array<ReadonlyMap<string, string>> = [];
    let renamedAt: number | undefined;
    const reduced = await compare(plan.original, plan.revised, {
      onOriginalBookmarkRenames: (map) => {
        if (map.size === 0) return;
        renamedAt ??= bodyKeys.length;
        renames.push(map);
      },
      onBodyAlignmentKeys: (left, right) => { bodyKeys.push([left, right]); },
    });
    const first = bodyKeys[0];
    const asPlanned = first !== undefined && alignsAsPlanned(plan, first[0], first[1]);
    if (!asPlanned) countOperation('elision.alignmentKeyMismatch');
    const renameHolds = renames.length === 0 || (
      renames.length === 1 &&
      sameAlignmentKeys(bodyKeys[renamedAt!], first) &&
      setAsideUntouchedByRenames(plan, renames[0]!)
    );
    if (!renameHolds) countOperation('elision.renameMismatch');
    const document = !renameHolds || !asPlanned ? undefined : await restoreUnchangedRuns(reduced.result.document, plan);
    if (document) {
      for (const map of renames) options.onOriginalBookmarkRenames?.(map);
      // A numbering finding is located at the first paragraph applying its
      // list, which may have been set aside.
      let changes = reduced.result.unrepresentedChanges;
      const inBody = (change: UnrepresentedChange) => change.formatting?.partPath === 'word/document.xml' &&
        change.formatting.textBoxIndex === undefined;
      if (changes?.some(inBody)) {
        const xml = await (await DocxArchive.load(plan.original)).getDocumentXml();
        const indexes = restoredParagraphIndexes(plan, extractRoundTripParagraphTopology(rejectAllChanges(xml)));
        changes = changes.map((change) => {
          if (!change.formatting || !inBody(change)) return change;
          const paragraphIndex = indexes[change.formatting.paragraphIndex];
          if (paragraphIndex === undefined) throw new Error('Missing original formatting location after restoration');
          return { ...change, formatting: { ...change.formatting, paragraphIndex } };
        });
      }
      const unrepresentedChanges = changes ? await relocateNumberingChanges(document, changes) : changes;
      compared = { ...reduced, result: { ...reduced.result, document, unrepresentedChanges } };
    } else {
      countOperation('elision.restoreFallback');
    }
  }
  if (!compared) {
    enforceParagraphLimit(admitted);
    compared = await compare(original, revised);
  }
  const { diagnostics } = compared;
  const isOwn = comparisonRevisionPredicate(options.author ?? 'Comparison', date);
  let { revisionAttributions } = compared.result;
  const kept = await keepThreadsOfDeletedReplies(
    original,
    revised,
    await separateRepeatedComments(compared.result.document, isOwn, (type, id, restId) => {
      revisionAttributions = revisionAttributions?.map((attribution) =>
        attribution.endRevision.type === type && attribution.endRevision.id === id
          ? { ...attribution, endRevision: { type, id: restId } } : attribution);
    }),
    isOwn,
  );
  const result = {
    ...compared.result,
    document: kept.document,
    ...(revisionAttributions && { revisionAttributions }),
    ...(kept.changes.length > 0 && { unrepresentedChanges: [...(compared.result.unrepresentedChanges ?? []), ...kept.changes] }),
  };
  return diagnostics ? { ...result, diagnostics } : result;
}

async function runTaggedComparison(
  original: Buffer,
  revised: Buffer,
  options: AtomizerOptions,
): Promise<TaggedCompareResult> {
  debugTaggedComparison('starting revised-base comparison', {
    originalBytes: original.length,
    revisedBytes: revised.length,
  });
  try {
    // The settings part takes no revision, so the redline carries
    // `w:evenAndOddHeaders` on when either document has it on, as Word's
    // comparison does; every slot is compared under that switch and the
    // change is reported (#1665).
    const evenAndOdd = await alignEvenAndOddHeaders(original, revised);
    // A header/footer attached to or dropped from a section that both
    // documents keep is compared as the slot's content (#1394).
    const normalized = await normalizeExplicitStorySlots(evenAndOdd.original, evenAndOdd.revised, evenAndOdd.archives);
    const blankSlotParts: BlankSlotParts = {
      original: new Set(normalized.slots
        .filter((slot) => slot.side === 'original' && slot.copiedFrom === undefined)
        .map((slot) => slot.partPath)),
      revised: new Set(normalized.slots
        .filter((slot) => slot.side === 'revised' && slot.copiedFrom === undefined)
        .map((slot) => slot.partPath)),
    };
    const displacedCopyPartPaths = new Set<string>();
    let deferredStoryFailure: TaggedPublicationSafetyError | undefined;
    const renamedBookmarks = new Map<string, string>();
    const audited = await withRedlineAudits(
      normalized.original,
      normalized.revised,
      await compareDocumentsTagged(
        normalized.original,
        normalized.revised,
        {
          ...options,
          respelledStoryParts: normalized.respelledParts,
          onOriginalBookmarkRenames: (renames) => {
            for (const [name, renamed] of renames) renamedBookmarks.set(name, renamed);
            options.onOriginalBookmarkRenames?.(renames);
          },
        },
        blankSlotParts,
        (failure) => {
          deferredStoryFailure = failure;
        },
        displacedCopyPartPaths,
      ),
      renamedBookmarks,
    );
    checkTimeBudget('renumber');
    // Revision identifiers are unique across the document, not per part (#1466).
    const result = {
      ...audited,
      // Paragraph ids too: a replaced note's deleted and inserted copies can
      // share one, and Word refuses the package as corrupt.
      document: await removeDuplicateParagraphIds(await renumberDuplicateRevisionIdsAcrossParts(
        audited.document,
        comparisonRevisionPredicate(options.author ?? 'Comparison', revisionDate(options)),
      )),
    };
    // A style reference both sides share resolves through the revised
    // styles part; record the original definitions so Reject restores them
    // in every story (#1578).
    // Word ignores such a record in a list definition or the document
    // defaults, so what differs there is listed instead (#1644, #2035).
    let numberingChanges: UnrepresentedChange[] = [];
    if (options.formatDetection?.detectFormatChanges !== false) {
      const recordOptions = { author: options.author ?? 'Comparison', date: revisionDate(options) };
      // What no style revision record can carry is listed instead (#1593).
      const styles = await styleDefinitionPass(normalized.original, result.document, recordOptions);
      result.document = styles.document;
      const numbering = await listNumberingDefinitionChanges(normalized.original, result.document);
      result.stats = {
        ...result.stats,
        styleDefinitionChanges: styles.recordCount,
      };
      numberingChanges = [...numbering, ...styles.unrepresentedChanges];
    }
    if (deferredStoryFailure && !await acceptedStoryBindingsMatch(normalized.revised, result.document, displacedCopyPartPaths)) {
      throw deferredStoryFailure;
    }
    const reported = result.unrepresentedChanges && normalized.slots.length > 0
      ? { ...result, unrepresentedChanges: reportSlotChangesAgainstInputs(result.unrepresentedChanges, normalized.slots) }
      : result;
    // No revision is written in these entries, so what differs is listed (#2011).
    const redline = await DocxArchive.load(result.document);
    const untrackedChanges = [
      ...await noteSeparatorChanges(evenAndOdd.archives.original, redline, {
        detectFormatChanges: options.formatDetection?.detectFormatChanges !== false,
      }),
      ...await buildingBlockChanges(evenAndOdd.archives.original, redline), // (#2072)
    ];
    const appended = [
      ...(evenAndOdd.change ? [evenAndOdd.change] : []),
      ...(reported.unrepresentedChanges ?? []),
      ...numberingChanges,
      ...untrackedChanges,
    ];
    return evenAndOdd.change || numberingChanges.length > 0 || untrackedChanges.length > 0
      ? { ...reported, unrepresentedChanges: appended }
      : reported;
  } catch (error) {
    // A raw xmldom ParseError names no part; find and name it (#1024).
    if (!isUnattributedXmlParseError(error)) throw error;
    const attributed = await findUnparseableXmlPart(original, 'original') ??
      await findUnparseableXmlPart(revised, 'revised');
    throw attributed ?? error;
  }
}

// =============================================================================
// Auxiliary Part Merging (footnotes, endnotes, comments)
//
// Tagged construction may retain original-side deleted references and
// revised-side added references whose auxiliary definitions are absent from
// the result archive. Both source archives are merged in sequence; definitions
// are copied only when the result still references them and they are absent.
// =============================================================================

export interface AuxiliaryMergeResult {
  mergedIds: Set<string>;
  createdPart: boolean;
}

/**
 * The anchor IDs of one note kind, in document order, in the source paragraph
 * that holds the only reference to `id`. Undefined when the source story
 * references `id` other than exactly once. References inside a nested story
 * (a text box paragraph) belong to that inner paragraph, not to its host.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/852
 */
function sourceParagraphNoteSequence(
  documentDoc: Document,
  kind: 'footnote' | 'endnote',
  id: string,
): string[] | undefined {
  const references = Array.from(documentDoc.getElementsByTagName(`w:${kind}Reference`));
  const matches = references.filter((reference) => reference.getAttribute('w:id') === id);
  if (matches.length !== 1) return undefined;
  const paragraph = ancestorElement(matches[0]!, 'w:p');
  if (!paragraph) return undefined;
  return references
    .filter((reference) => ancestorElement(reference, 'w:p') === paragraph)
    .map((reference) => reference.getAttribute('w:id') ?? '');
}

function ancestorElement(element: Element, tagName: string): Element | null {
  let current = element.parentNode;
  while (current?.nodeType === 1) {
    if ((current as Element).tagName === tagName) return current as Element;
    current = current.parentNode;
  }
  return null;
}

const sameSequence = (left: readonly string[] | undefined, right: readonly string[]): boolean =>
  left !== undefined && left.length === right.length && left.every((id, index) => id === right[index]);

function noteDefinitionPairRequiresCollisionSafeFallback(
  originalEntry: Element,
  revisedEntry: Element,
): boolean {
  if (
    noteDefinitionRequiresCollisionSafeFallback(originalEntry) ||
    noteDefinitionRequiresCollisionSafeFallback(revisedEntry)
  ) return true;
  const blockKinds = (entry: Element): string[] => childElements(entry)
    .filter((child) => ['p', 'tbl'].includes(child.localName))
    .map((child) => child.localName);
  const originalBlocks = blockKinds(originalEntry);
  const revisedBlocks = blockKinds(revisedEntry);
  const maximum = Math.max(originalBlocks.length, revisedBlocks.length);
  for (let index = 0; index < maximum; index++) {
    const originalKind = originalBlocks[index];
    const revisedKind = revisedBlocks[index];
    if (originalKind !== revisedKind && (originalKind === 'tbl' || revisedKind === 'tbl')) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a footnote or endnote definition must keep the separate-definition
 * fallback instead of an in-place definition comparison.
 *
 * Fields, hyperlinks and comment anchors are ordinary inline content of a note
 * story, so the definition comparison tracks the words that change around or
 * inside them like it does in the main story. A hyperlink's `r:id` is
 * re-expressed against the result's note relationships before the comparison
 * (see {@link planStoryRelationshipImport}). Nested note references and every
 * other relationship-bearing element (pictures, embedded objects) keep the
 * fallback.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 * @see https://github.com/UseJunior/safe-docx/issues/1389
 */
export function noteDefinitionRequiresCollisionSafeFallback(entry: Element): boolean {
  const unsupportedTags = [
    'w:footnoteReference',
    'w:endnoteReference',
  ];
  if (unsupportedTags.some((tag) => entry.getElementsByTagName(tag).length > 0)) return true;
  const elements = [entry, ...Array.from(entry.getElementsByTagName('*'))] as Element[];
  return elements.some((element) => {
    for (let index = 0; index < element.attributes.length; index++) {
      const attribute = element.attributes.item(index)!;
      if (
        attribute.namespaceURI !== OFFICE_RELATIONSHIP_NS &&
        !attribute.name.startsWith('r:')
      ) continue;
      const hyperlinkTarget = element.namespaceURI === OOXML.W_NS &&
        element.localName === 'hyperlink' &&
        attribute.namespaceURI === OFFICE_RELATIONSHIP_NS &&
        attribute.localName === 'id';
      if (!hyperlinkTarget) return true;
    }
    return false;
  });
}

/**
 * Collect reference IDs across every result story that can host anchors: the
 * merged document.xml plus the result archive's footnote/endnote parts (Word
 * allows comments anchored on note text). `excludePartPath` skips the part
 * whose own definitions are being merged — entries can't reference
 * themselves.
 */
async function collectStoryReferenceIds(
  resultArchive: DocxArchive,
  documentXml: string,
  referenceTag: string,
  excludePartPath: string | null,
): Promise<Set<string>> {
  const ids = collectReferenceIds(documentXml, referenceTag);
  for (const storyPath of ['word/footnotes.xml', 'word/endnotes.xml']) {
    if (storyPath === excludePartPath) continue;
    const storyXml = await resultArchive.getFile(storyPath);
    if (!storyXml) continue;
    for (const id of collectReferenceIds(storyXml, referenceTag)) ids.add(id);
  }
  return ids;
}

/**
 * Collect reference IDs from document.xml using DOM parsing.
 */
function collectReferenceIds(documentXml: string, referenceTag: string): Set<string> {
  const ids = new Set<string>();
  const doc = parseXml(documentXml);
  const refs = doc.getElementsByTagName(referenceTag);
  for (let i = 0; i < refs.length; i++) {
    const id = (refs[i] as Element).getAttribute('w:id');
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Merge auxiliary part definitions (footnotes, endnotes, comments) from the
 * source archive into the result archive. The caller invokes this once for
 * original-side deleted references and once for revised-side added references.
 */
async function mergeAuxiliaryPartDefinitions(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  documentXml: string,
  descriptor: AuxiliaryPartDescriptor,
): Promise<AuxiliaryMergeResult> {
  const result: AuxiliaryMergeResult = { mergedIds: new Set(), createdPart: false };

  // Anchors may live in the merged body or on note text in the result's
  // footnote/endnote stories. AUXILIARY_PARTS merges notes before comments,
  // so by the comment pass the note stories already carry any merged-in
  // comment anchors.
  const referencedIds = await collectStoryReferenceIds(
    resultArchive, documentXml, descriptor.referenceTag, descriptor.partPath
  );
  if (referencedIds.size === 0) return result;

  const resultPartXml = await resultArchive.getFile(descriptor.partPath);
  const resultParsed = resultPartXml ? parseEntries(resultPartXml, descriptor.entryTag) : null;
  const missingIds = [...referencedIds].filter((id) => !resultParsed?.entries.has(id));
  if (missingIds.length === 0) return result;

  const sourcePartXml = await sourceArchive.getFile(descriptor.partPath);
  if (!sourcePartXml) return result;
  const sourceParsed = parseEntries(sourcePartXml, descriptor.entryTag);

  // Find missing entries: referenced in document.xml but not in result
  const missingElements: Element[] = [];
  for (const id of missingIds) {
    if (sourceParsed.entries.has(id)) {
      missingElements.push(sourceParsed.entries.get(id)!);
      result.mergedIds.add(id);
    }
  }

  if (missingElements.length === 0) return result;

  // An entry copied from the other package names its hyperlinks by that
  // package's relationship ids. The same id can resolve to a different target
  // in the result's table, or to none, so re-express each copied entry
  // against the result's relationships: an identical relationship is reused
  // and any other gets a fresh id (#1579). A part that is created here has no
  // relationships yet, so it needs this too.
  const copies = await copyEntriesWithRelationships(missingElements, sourceArchive, resultArchive, descriptor.partPath);

  if (resultPartXml && resultParsed) {
    // Insert missing entries into existing result part
    const rootEl = resultParsed.doc.getElementsByTagName(descriptor.rootTag)[0] as Element;
    if (rootEl) {
      for (const el of copies) {
        const imported = resultParsed.doc.importNode(el, true);
        rootEl.appendChild(imported);
      }
      resultArchive.setFile(descriptor.partPath, serializer.serializeToString(resultParsed.doc));
    }
  } else {
    // Create part from scratch: clone root from merge source, drop every
    // non-reserved entry, then append the missing referenced ones.
    // Reserved entries (separator, continuation separator, continuation
    // notice) are identified by w:type — Word expects them to exist and they
    // don't carry user content. Filtering by w:type
    // (not by magic w:id values) keeps this robust across authoring tools.
    const newDoc = parseXml(sourcePartXml);
    const rootEl = newDoc.getElementsByTagName(descriptor.rootTag)[0] as Element;
    if (rootEl) {
      const existingEntries = rootEl.getElementsByTagName(descriptor.entryTag);
      const toRemove: Element[] = [];
      for (let i = 0; i < existingEntries.length; i++) {
        const el = existingEntries[i] as Element;
        if (!isReservedNoteEntry(el)) toRemove.push(el);
      }
      for (const el of toRemove) {
        rootEl.removeChild(el);
      }
      for (const el of copies) {
        const imported = newDoc.importNode(el, true);
        rootEl.appendChild(imported);
      }
      resultArchive.setFile(descriptor.partPath, serializer.serializeToString(newDoc));
      result.createdPart = true;

      await ensureOpcMetadata(resultArchive, descriptor);
    }
  }

  return result;
}

/** Copies of notes or comments from `sourceArchive` whose links and pictures resolve in the result's part `partPath`. */
async function copyEntriesWithRelationships(
  entries: readonly Element[],
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  partPath: string,
): Promise<Element[]> {
  const copies = entries.map((entry) => entry.cloneNode(true) as Element);
  const relationshipImport = await planStoryRelationshipImport(
    copies, sourceArchive, partPath, resultArchive, partPath, { comparePayloads: true },
  );
  await relationshipImport.commit();
  return copies;
}

// =============================================================================
// OPC Metadata Bootstrapping
// =============================================================================

const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

/**
 * Ensure [Content_Types].xml and document.xml.rels have entries for a
 * newly-created auxiliary part.
 */
async function ensureOpcMetadata(
  archive: DocxArchive,
  descriptor: AuxiliaryPartDescriptor,
): Promise<void> {
  // 1. Update [Content_Types].xml
  const ctXml = await archive.getFile('[Content_Types].xml');
  if (ctXml) {
    const ctDoc = parseXml(ctXml);
    const typesEl = ctDoc.documentElement;
    const overrides = typesEl.getElementsByTagNameNS(CT_NS, 'Override');
    const partName = `/${descriptor.partPath}`;

    let found = false;
    for (let i = 0; i < overrides.length; i++) {
      if ((overrides[i] as Element).getAttribute('PartName') === partName) {
        found = true;
        break;
      }
    }

    if (!found) {
      const override = ctDoc.createElementNS(CT_NS, 'Override');
      override.setAttribute('PartName', partName);
      override.setAttribute('ContentType', descriptor.contentType);
      typesEl.appendChild(override);
      archive.setFile('[Content_Types].xml', serializer.serializeToString(ctDoc));
    }
  }

  // 2. Update word/_rels/document.xml.rels
  const relsPath = 'word/_rels/document.xml.rels';
  const relsXml = await archive.getFile(relsPath);
  if (relsXml) {
    const relsDoc = parseXml(relsXml);
    const relsEl = relsDoc.documentElement;
    const existingRels = relsEl.getElementsByTagNameNS(REL_NS, 'Relationship');

    let found = false;
    let maxId = 0;
    for (let i = 0; i < existingRels.length; i++) {
      const rel = existingRels[i] as Element;
      if (rel.getAttribute('Type') === descriptor.relationshipType) {
        found = true;
      }
      const id = rel.getAttribute('Id') ?? '';
      const idMatch = /^rId(\d+)$/.exec(id);
      if (idMatch) maxId = Math.max(maxId, parseInt(idMatch[1]!, 10));
    }

    if (!found) {
      maxId++;
      const rel = relsDoc.createElementNS(REL_NS, 'Relationship');
      rel.setAttribute('Id', `rId${maxId}`);
      rel.setAttribute('Type', descriptor.relationshipType);
      rel.setAttribute('Target', descriptor.partPath.replace('word/', ''));
      relsEl.appendChild(rel);
      archive.setFile(relsPath, serializer.serializeToString(relsDoc));
    }
  }
}

// =============================================================================
// Hyperlink Relationship Merging (issue #376)
//
// Rebuild output is cloned from the ORIGINAL archive, so a hyperlink inserted
// or retargeted by the revision references an r:id that resolves only in the
// REVISED package. These helpers ship the revised destination into the output's
// document.xml.rels — reusing an original relationship that already points at
// the same target, or allocating a fresh collision-free id — mirroring the
// copy-if-missing convention used for auxiliary parts (issue #94).
// =============================================================================

// =============================================================================
// Comment Ancillary Parts Merging
// =============================================================================

/**
 * Resolve comment id and comment paragraph-id collisions once, on the whole
 * revised package, when a body text box holds a comment anchor.
 *
 * Each text-box story is compared in a package of its own, and the
 * collision pass picks fresh ids clear of the ids the main document part
 * uses, which differ between the outer package and a story package. Run
 * separately, the two passes could give one revised comment two different
 * ids, leaving a merged definition or threading row bound to nothing. Run
 * once here, every later pass finds no collision and leaves the ids alone.
 * Packages without a commented text box keep the per-comparison pass.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @see https://github.com/UseJunior/safe-docx/issues/1385
 */
async function withTextBoxCommentCollisionsResolved(
  original: Buffer,
  revised: Buffer,
): Promise<Buffer> {
  const [originalArchive, revisedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
  ]);
  const holdsTextBoxComment = (documentXml: string): boolean =>
    Array.from(parseXml(documentXml).getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')).some((textBox) =>
      ['commentRangeStart', 'commentRangeEnd', 'commentReference'].some((localName) =>
        textBox.getElementsByTagNameNS(OOXML.W_NS, localName).length > 0));
  if (
    !holdsTextBoxComment(await originalArchive.getDocumentXml()) &&
    !holdsTextBoxComment(await revisedArchive.getDocumentXml())
  ) {
    return revised;
  }
  const renumbered = await renumberCollidingAuxiliaryIds(originalArchive, revisedArchive);
  const restamped = await restampCollidingCommentParaIds(originalArchive, revisedArchive);
  return renumbered.length === 0 && restamped.length === 0 ? revised : revisedArchive.save();
}

/**
 * Carry the comments anchored in compared body text-box stories into the
 * assembled package.
 *
 * A text-box story is compared in a package of its own, so the outer
 * comparison's comment merge never sees the anchors the story holds: a
 * comment present only in the original (its range now tracked as deleted)
 * or renumbered away from a colliding revised id would be left without a
 * definition. Each story comparison already merged the definitions its
 * anchors need, under the same collision renumbering as the outer one, so
 * they are copied from there, with their threading rows.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/1385
 */
async function mergeTextBoxStoryComments(
  assembled: Buffer,
  storyDocuments: readonly Buffer[],
): Promise<Buffer> {
  const commentDescriptor = AUXILIARY_PARTS.find((descriptor) => descriptor.label === 'comment')!;
  let resultArchive: DocxArchive | undefined;
  for (const storyDocument of storyDocuments) {
    const storyArchive = await DocxArchive.load(storyDocument);
    const storyIds = collectReferenceIds(await storyArchive.getDocumentXml(), 'w:commentReference');
    if (storyIds.size === 0) continue;
    resultArchive ??= await DocxArchive.load(assembled);
    await mergeAuxiliaryPartDefinitions(
      storyArchive,
      resultArchive,
      await resultArchive.getDocumentXml(),
      commentDescriptor,
    );
    await mergeCommentAncillaryParts(storyArchive, resultArchive, storyIds);
  }
  return resultArchive ? resultArchive.save() : assembled;
}

/**
 * Walk the comment reply graph from each root referenced in the result
 * document, merging reply <w:comment> entries, their commentsExtended.xml
 * threading entries, and people.xml authors. A reply that
 * SafeDocx wrote until 0.30 has no <w:commentReference> in document.xml: only
 * w15:paraIdParent in commentsExtended.xml leads to it. Without this expansion, rebuild
 * mode silently drops reply threads (issue #108).
 */
async function mergeCommentAncillaryParts(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  rootCommentIds: Set<string>,
): Promise<void> {
  const sourceCommentsXml = await sourceArchive.getFile('word/comments.xml');
  if (!sourceCommentsXml) return;

  const sourceDoc = parseXml(sourceCommentsXml);

  // Build full source comment maps. The threading key is the comment's LAST
  // content paragraph's w14:paraId — Word keys its w15:commentEx and
  // w16cid:commentId rows by that paragraph, not the first one, for
  // multi-paragraph comments (Word extension-part behavior, [MS-DOCX]).
  // getCommentAncillaryParaId() falls back to the first <w:p> when the last
  // carries no paraId, so single-paragraph comments (first == last, the common
  // case) are unaffected.
  const commentById = new Map<string, Element>();
  const paraIdByCommentId = new Map<string, string>();
  const commentIdByParaId = new Map<string, string>();
  const authorByCommentId = new Map<string, string>();
  const allCommentEls = sourceDoc.getElementsByTagName('w:comment');
  for (let i = 0; i < allCommentEls.length; i++) {
    const el = allCommentEls[i] as Element;
    const id = el.getAttribute('w:id');
    if (!id) continue;
    commentById.set(id, el);
    const author = el.getAttribute('w:author');
    if (author) authorByCommentId.set(id, author);
    const paraId = getCommentAncillaryParaId(el);
    if (paraId) {
      paraIdByCommentId.set(id, paraId);
      commentIdByParaId.set(paraId, id);
    }
  }

  // Seed inclusion sets from the root IDs that appear in the result document.
  const includedCommentIds = new Set<string>();
  const includedParaIds = new Set<string>();
  const includedAuthors = new Set<string>();
  for (const id of rootCommentIds) {
    if (!commentById.has(id)) continue;
    includedCommentIds.add(id);
    const pid = paraIdByCommentId.get(id);
    if (pid) includedParaIds.add(pid);
    const author = authorByCommentId.get(id);
    if (author) includedAuthors.add(author);
  }

  // BFS over commentsExtended.xml's paraIdParent graph from each included
  // root paraId. Skip entries that don't resolve to a real source comment so
  // we never pull in dangling commentEx/people without a backing definition.
  const sourceExtendedXml = await sourceArchive.getFile('word/commentsExtended.xml');
  if (sourceExtendedXml) {
    const exDoc = parseXml(sourceExtendedXml);
    const exEls = exDoc.getElementsByTagName('w15:commentEx');
    const childrenOf = new Map<string, string[]>();
    for (let i = 0; i < exEls.length; i++) {
      const ex = exEls[i] as Element;
      const childPid = ex.getAttribute('w15:paraId');
      const parentPid = ex.getAttribute('w15:paraIdParent');
      if (!childPid || !parentPid) continue;
      const arr = childrenOf.get(parentPid);
      if (arr) arr.push(childPid);
      else childrenOf.set(parentPid, [childPid]);
    }

    const queue: string[] = [...includedParaIds];
    while (queue.length > 0) {
      const pid = queue.shift()!;
      const children = childrenOf.get(pid);
      if (!children) continue;
      for (const childPid of children) {
        if (includedParaIds.has(childPid)) continue;
        const childCommentId = commentIdByParaId.get(childPid);
        if (!childCommentId) continue;
        includedParaIds.add(childPid);
        includedCommentIds.add(childCommentId);
        const author = authorByCommentId.get(childCommentId);
        if (author) includedAuthors.add(author);
        queue.push(childPid);
      }
    }
  }

  // Append any reply <w:comment> definitions still missing from result.
  // The generic merge already added roots when needed; we add the replies
  // (and any roots not yet present in the result, defensively).
  await mergeMissingCommentDefinitions(sourceArchive, resultArchive, commentById, includedCommentIds);

  // Merge commentsExtended, commentsIds, and people for the expanded set.
  await mergeCommentsExtended(sourceArchive, resultArchive, includedParaIds);
  await mergeCommentsIds(sourceArchive, resultArchive, includedParaIds);
  await mergePeople(sourceArchive, resultArchive, includedAuthors);
}

/**
 * Return the w14:paraId Word uses to key a comment's ancillary threading rows
 * (w15:commentEx in commentsExtended.xml, w16cid:commentId in commentsIds.xml).
 *
 * Word keys those rows by the comment's LAST content paragraph's paraId, not
 * the first — so for a multi-paragraph comment the first-paragraph paraId used
 * elsewhere (e.g. getCommentElParaId() in primitives/comments.ts) would miss
 * the row and drop reply/thread metadata on merge (issue #470). This is a Word
 * extension-part convention ([MS-DOCX] w15/w16cid), outside the base OOXML
 * wordprocessingml schema.
 *
 * Falls back to the first <w:p> paraId when the last paragraph carries none, so
 * single-paragraph comments (first === last, the common case) resolve exactly
 * as before.
 */
function getCommentAncillaryParaId(commentEl: Element): string | null {
  const paras = commentEl.getElementsByTagName('w:p');
  let firstParaId: string | null = null;
  for (let i = 0; i < paras.length; i++) {
    const pid = (paras[i] as Element).getAttribute('w14:paraId');
    if (pid && firstParaId === null) firstParaId = pid;
  }
  // Walk backwards for the last paragraph that carries a paraId.
  for (let i = paras.length - 1; i >= 0; i--) {
    const pid = (paras[i] as Element).getAttribute('w14:paraId');
    if (pid) return pid;
  }
  return firstParaId;
}

/**
 * Append any source <w:comment> definitions in `includedCommentIds` that
 * aren't already in result/word/comments.xml. Mirrors the append-with-importNode
 * pattern used by mergeCommentsExtended below.
 */
async function mergeMissingCommentDefinitions(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  commentById: Map<string, Element>,
  includedCommentIds: Set<string>,
): Promise<void> {
  if (includedCommentIds.size === 0) return;
  const resultXml = await resultArchive.getFile('word/comments.xml');
  if (!resultXml) {
    // If result has no comments.xml at all, the generic merge would have
    // bootstrapped it for any included root. Nothing to do here.
    return;
  }
  const resultDoc = parseXml(resultXml);
  const rootEl = resultDoc.documentElement;

  const existingIds = new Set<string>();
  const existing = rootEl.getElementsByTagName('w:comment');
  for (let i = 0; i < existing.length; i++) {
    const id = (existing[i] as Element).getAttribute('w:id');
    if (id) existingIds.add(id);
  }

  const missing = [...includedCommentIds].filter((id) => !existingIds.has(id))
    .map((id) => commentById.get(id))
    .filter((comment): comment is Element => comment !== undefined);
  if (missing.length === 0) return;
  for (const copy of await copyEntriesWithRelationships(missing, sourceArchive, resultArchive, 'word/comments.xml')) {
    rootEl.appendChild(resultDoc.importNode(copy, true));
  }
  resultArchive.setFile('word/comments.xml', serializer.serializeToString(resultDoc));
}

async function mergeCommentsExtended(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  mergedParaIds: Set<string>,
): Promise<void> {
  if (mergedParaIds.size === 0) return;

  const sourceXml = await sourceArchive.getFile('word/commentsExtended.xml');
  if (!sourceXml) return;

  const sourceDoc = parseXml(sourceXml);
  const sourceEntries = sourceDoc.getElementsByTagName('w15:commentEx');

  // Collect entries whose paraId matches a merged comment's paragraph
  const entriesToMerge: Element[] = [];
  for (let i = 0; i < sourceEntries.length; i++) {
    const el = sourceEntries[i] as Element;
    const paraId = el.getAttribute('w15:paraId');
    if (paraId && mergedParaIds.has(paraId)) {
      entriesToMerge.push(el);
    }
  }

  if (entriesToMerge.length === 0) return;

  const resultXml = await resultArchive.getFile('word/commentsExtended.xml');

  if (resultXml) {
    const resultDoc = parseXml(resultXml);
    const rootEl = resultDoc.documentElement;

    const existingParaIds = new Set<string>();
    const existing = rootEl.getElementsByTagName('w15:commentEx');
    for (let i = 0; i < existing.length; i++) {
      const pid = (existing[i] as Element).getAttribute('w15:paraId');
      if (pid) existingParaIds.add(pid);
    }

    for (const el of entriesToMerge) {
      const pid = el.getAttribute('w15:paraId');
      if (pid && !existingParaIds.has(pid)) {
        rootEl.appendChild(resultDoc.importNode(el, true));
      }
    }

    resultArchive.setFile('word/commentsExtended.xml', serializer.serializeToString(resultDoc));
    return;
  }

  // Bootstrap: result lacks commentsExtended.xml but the merged comments
  // depend on it for reply threading / done state. Clone the source's root
  // (preserves namespaces), drop non-matching entries, then add OPC metadata.
  const newDoc = parseXml(sourceXml);
  const newRoot = newDoc.documentElement;
  const allEntries = newRoot.getElementsByTagName('w15:commentEx');
  const toRemove: Element[] = [];
  for (let i = 0; i < allEntries.length; i++) {
    const el = allEntries[i] as Element;
    const paraId = el.getAttribute('w15:paraId');
    if (!paraId || !mergedParaIds.has(paraId)) toRemove.push(el);
  }
  for (const el of toRemove) newRoot.removeChild(el);
  resultArchive.setFile('word/commentsExtended.xml', serializer.serializeToString(newDoc));
  await ensureOpcMetadata(resultArchive, COMMENTS_EXTENDED_DESCRIPTOR);
}

const COMMENTS_EXTENDED_DESCRIPTOR: AuxiliaryPartDescriptor = {
  label: 'commentsExtended',
  partPath: 'word/commentsExtended.xml',
  referenceTag: '',
  entryTag: 'w15:commentEx',
  rootTag: 'w15:commentsEx',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
  relationshipType: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
  idBearingTags: [], // keyed by w15:paraId, not w:id
};

const COMMENTS_IDS_DESCRIPTOR: AuxiliaryPartDescriptor = {
  label: 'commentsIds',
  partPath: 'word/commentsIds.xml',
  referenceTag: '',
  entryTag: 'w16cid:commentId',
  rootTag: 'w16cid:commentsIds',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml',
  relationshipType: 'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
  idBearingTags: [], // keyed by w16cid:paraId, not w:id
};

/**
 * Merge the merge-source side's commentsIds.xml durable-ID rows for the
 * expanded comment set. commentsIds.xml ([MS-DOCX]) keys each
 * <w16cid:commentId> by the comment paragraph's w16cid:paraId — the same
 * paraIds threaded through commentsExtended.xml — so merged-in comments retain
 * their Word durable IDs instead of forcing Word to regenerate them (issue
 * #471). Mirrors mergeCommentsExtended's append/bootstrap shape.
 */
async function mergeCommentsIds(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  mergedParaIds: Set<string>,
): Promise<void> {
  if (mergedParaIds.size === 0) return;

  const sourceXml = await sourceArchive.getFile('word/commentsIds.xml');
  if (!sourceXml) return;

  const sourceDoc = parseXml(sourceXml);
  const sourceEntries = sourceDoc.getElementsByTagName('w16cid:commentId');

  // Collect rows whose paraId matches a merged comment's paragraph.
  const entriesToMerge: Element[] = [];
  for (let i = 0; i < sourceEntries.length; i++) {
    const el = sourceEntries[i] as Element;
    const paraId = el.getAttribute('w16cid:paraId');
    if (paraId && mergedParaIds.has(paraId)) {
      entriesToMerge.push(el);
    }
  }

  if (entriesToMerge.length === 0) return;

  const resultXml = await resultArchive.getFile('word/commentsIds.xml');

  if (resultXml) {
    const resultDoc = parseXml(resultXml);
    const rootEl = resultDoc.documentElement;

    const existingParaIds = new Set<string>();
    const existing = rootEl.getElementsByTagName('w16cid:commentId');
    for (let i = 0; i < existing.length; i++) {
      const pid = (existing[i] as Element).getAttribute('w16cid:paraId');
      if (pid) existingParaIds.add(pid);
    }

    for (const el of entriesToMerge) {
      const pid = el.getAttribute('w16cid:paraId');
      if (pid && !existingParaIds.has(pid)) {
        rootEl.appendChild(resultDoc.importNode(el, true));
      }
    }

    resultArchive.setFile('word/commentsIds.xml', serializer.serializeToString(resultDoc));
    return;
  }

  // Bootstrap: result lacks commentsIds.xml but the merged comments carry
  // durable IDs. Clone the source's root (preserves namespaces), drop
  // non-matching rows, then add OPC metadata.
  const newDoc = parseXml(sourceXml);
  const newRoot = newDoc.documentElement;
  const allEntries = newRoot.getElementsByTagName('w16cid:commentId');
  const toRemove: Element[] = [];
  for (let i = 0; i < allEntries.length; i++) {
    const el = allEntries[i] as Element;
    const paraId = el.getAttribute('w16cid:paraId');
    if (!paraId || !mergedParaIds.has(paraId)) toRemove.push(el);
  }
  for (const el of toRemove) newRoot.removeChild(el);
  resultArchive.setFile('word/commentsIds.xml', serializer.serializeToString(newDoc));
  await ensureOpcMetadata(resultArchive, COMMENTS_IDS_DESCRIPTOR);
}

const PEOPLE_DESCRIPTOR: AuxiliaryPartDescriptor = {
  label: 'people',
  partPath: 'word/people.xml',
  referenceTag: '',
  entryTag: 'w15:person',
  rootTag: 'w15:people',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml',
  relationshipType: 'http://schemas.microsoft.com/office/2011/relationships/people',
  idBearingTags: [], // keyed by w15:author, not w:id
};

async function mergePeople(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  mergedAuthors: Set<string>,
): Promise<void> {
  if (mergedAuthors.size === 0) return;

  const sourceXml = await sourceArchive.getFile('word/people.xml');
  if (!sourceXml) return;

  const sourceDoc = parseXml(sourceXml);
  const sourcePersons = sourceDoc.getElementsByTagName('w15:person');

  const personsToMerge: Element[] = [];
  for (let i = 0; i < sourcePersons.length; i++) {
    const el = sourcePersons[i] as Element;
    const author = el.getAttribute('w15:author');
    if (author && mergedAuthors.has(author)) {
      personsToMerge.push(el);
    }
  }

  if (personsToMerge.length === 0) return;

  const resultXml = await resultArchive.getFile('word/people.xml');

  if (resultXml) {
    const resultDoc = parseXml(resultXml);
    const rootEl = resultDoc.documentElement;

    const existingAuthors = new Set<string>();
    const existing = rootEl.getElementsByTagName('w15:person');
    for (let i = 0; i < existing.length; i++) {
      const a = (existing[i] as Element).getAttribute('w15:author');
      if (a) existingAuthors.add(a);
    }

    for (const el of personsToMerge) {
      const a = el.getAttribute('w15:author');
      if (a && !existingAuthors.has(a)) {
        rootEl.appendChild(resultDoc.importNode(el, true));
      }
    }

    resultArchive.setFile('word/people.xml', serializer.serializeToString(resultDoc));
    return;
  }

  // Bootstrap: result lacks people.xml. Clone source root (preserves
  // namespaces), remove non-matching authors, then add OPC metadata.
  const newDoc = parseXml(sourceXml);
  const newRoot = newDoc.documentElement;
  const allPersons = newRoot.getElementsByTagName('w15:person');
  const toRemove: Element[] = [];
  for (let i = 0; i < allPersons.length; i++) {
    const el = allPersons[i] as Element;
    const author = el.getAttribute('w15:author');
    if (!author || !mergedAuthors.has(author)) toRemove.push(el);
  }
  for (const el of toRemove) newRoot.removeChild(el);
  resultArchive.setFile('word/people.xml', serializer.serializeToString(newDoc));
  await ensureOpcMetadata(resultArchive, PEOPLE_DESCRIPTOR);
}
