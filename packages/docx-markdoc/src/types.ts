export const IR_VERSION = 1 as const;

export type SourceDescriptor = {
  sha256: string;
  paragraphs: number;
};

export type Rationale = {
  operationId: string;
  text: string;
  visibility: 'internal' | 'external-facing';
};

export type AnnotationAudience = 'internal' | 'external-facing' | 'unspecified';
export type AnnotationSemanticRole = 'drafting-note' | 'substantive-footnote' | 'unspecified';
export type AnnotationSourcePresentation = 'comment' | 'footnote' | 'authored';
export type AnnotationPresentation = 'preserve' | 'comment' | 'footnote' | 'omit';

export type AnnotationPosition = { paragraphId: string; offset: number };
export type AnnotationPointAnchor = { kind: 'point'; point: AnnotationPosition };
export type AnnotationRangeAnchor = { kind: 'range'; start: AnnotationPosition; end: AnnotationPosition };
export type AnnotationAnchor = AnnotationPointAnchor | AnnotationRangeAnchor;

/**
 * Canonical formatting retained while projecting annotation body runs.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.38
 * @see #951
 * @see https://github.com/UseJunior/safe-docx/issues/1622
 */
export type AnnotationRunStyle = {
  /** Named Word character style retained through comment/footnote projection. */
  styleId?: string;
  /** Direct Word run size in half-points. */
  fontSizeHalfPoints?: number;
  bold?: boolean;
  italic?: boolean;
  /** Small capitals (`w:smallCaps`). */
  smallCaps?: boolean;
  underline?: boolean;
  color?: string;
  highlight?: 'black' | 'blue' | 'cyan' | 'green' | 'magenta' | 'red' | 'yellow' | 'white' | 'darkBlue' | 'darkCyan' | 'darkGreen' | 'darkMagenta' | 'darkRed' | 'darkYellow' | 'darkGray' | 'lightGray' | 'none';
};

/**
 * A resolved external hyperlink destination retained independently of visual
 * run styling and source-part relationship identifiers.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see #956
 */
export type AnnotationHyperlink = { destination: string };

/** `{% xref number="…" %}` values in the anchored dialect: the REF number switch (`\w`, `\n`, `\r`). */
export type CrossReferenceNumber = 'full' | 'paragraph' | 'relative';

/**
 * A Word REF field to a bookmarked paragraph, as the anchored dialect's
 * `{% xref %}` tag carries it. `bookmark` is the bookmark name the field
 * names (the tag spells it `to="<id>"` when it maps back to a creation id).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
export type AnchoredCrossReference = {
  bookmark: string;
  show: 'number' | 'text';
  /** Present for `show: 'number'` only. */
  number?: CrossReferenceNumber;
  /** The field carries `\h`. */
  hyperlink: boolean;
};

/** An `{% xref %}` in a paragraph's text: the half-open range its cached result occupies. */
export type CrossReferenceSpan = { start: number; end: number; text: string; reference: AnchoredCrossReference };

export type AnnotationRun = {
  text: string;
  style?: AnnotationRunStyle;
  hyperlink?: AnnotationHyperlink;
  /**
   * The run is (part of) the cached result of a REF field. Consecutive runs
   * with the same `field` ordinal form one field.
   */
  crossReference?: AnchoredCrossReference & { field: number };
};
export type AnnotationParagraph = { runs: AnnotationRun[] };
export type CanonicalAnnotation = {
  id: string;
  body: AnnotationParagraph[];
  operationId?: string;
  author?: string;
  initials?: string;
  date?: string;
  replyParentId?: string;
  audience: AnnotationAudience;
  semanticRole: AnnotationSemanticRole;
  readonly sourcePresentation: AnnotationSourcePresentation;
  readonly sourceAnchor: AnnotationAnchor;
  anchor: AnnotationAnchor;
  presentation?: AnnotationPresentation;
};

export type AnnotationPresentationRule = {
  as: AnnotationPresentation;
  prefix?: AnnotationRun[];
  separator?: AnnotationRun[];
  bodyStyle?: AnnotationRunStyle;
};

export type AnnotationPresentationProfile = Partial<Record<AnnotationAudience, AnnotationPresentationRule>>;

export type CompilationProfile = {
  revisionAuthor?: string;
  commentAuthor?: string;
  commentInitials?: string;
  buildDate?: string;
  externalComments: 'include' | 'omit';
  annotationPresentation?: AnnotationPresentationProfile;
};

export type RevisionGroupingReport = {
  policy: 'readable-whitespace';
  source: 'default';
  coalescedSpaceTokens: number;
  groupedChains: number;
};

export type DraftRequirement = {
  id: string;
  description: string;
  satisfiedBy: string[];
  mode: 'all' | 'any';
};

export type RequirementWaiver = {
  requirementId: string;
  authority: string;
  reason: string;
};

export type AtomicChangeSet = {
  id: string;
  operationIds: string[];
};

export type DraftAssertion = {
  id: string;
  kind: 'present' | 'absent';
  text: string;
};

export type SourceParagraph = {
  /** Omitted for the main body; side-story anchors are never resolved globally. */
  story?: string;
  id: string;
  fingerprint: string;
  style: string;
  originalText: string;
  /** Legacy source-only syntax has no authored before state; resolve it against the pinned source. */
  originalTextFromSource?: true;
  revisedText: string;
  /** `{% xref %}` tags in the before state, in order (absent when there are none). */
  originalCrossReferences?: CrossReferenceSpan[];
  /** `{% xref %}` tags in the after state, in order (absent when there are none). */
  revisedCrossReferences?: CrossReferenceSpan[];
};

/**
 * Deliberate direct character formatting for text generated by one operation.
 * This is intentionally a closed semantic vocabulary, not an OOXML property
 * bag. Omitting a property preserves the selected inherited source template.
 */
export type RunFormat = {
  underline?: 'single';
  highlight?: 'yellow';
};

/** Exact half-open revised-text interval carrying an explicit direct-format overlay. */
export type RunFormatSpan = {
  start: number;
  end: number;
  format: RunFormat;
};

/** Deliberate set/remove formatting for text retained from the source. */
export type RetainedFormat = {
  underline?: 'single' | 'none';
  highlight?: 'yellow' | 'none';
};

/** Exact half-open revised-text interval carrying a retained-text mutation. */
export type RetainedFormatSpan = {
  start: number;
  end: number;
  format: RetainedFormat;
};

export type InlineEditOperation = SourceParagraph & {
  kind: 'inline-edit';
  operationId: string;
  runFormat?: RunFormat;
  runFormatSpans?: RunFormatSpan[];
  retainedFormatSpans?: RetainedFormatSpan[];
};

export type ReplaceSourceOperation = SourceParagraph & {
  kind: 'replace-source';
  operationId: string;
  format: 'inherit-source-paragraph';
  /** Optional unique source text whose run formatting new text inherits. */
  formatSource?: string;
  /** Optional direct formatting overlaid only on generated replacement text. */
  runFormat?: RunFormat;
  runFormatSpans?: RunFormatSpan[];
  retainedFormatSpans?: RetainedFormatSpan[];
};

export type DeleteSourceOperation = SourceParagraph & {
  kind: 'delete-source';
  operationId: string;
  format: 'inherit-source-paragraph';
  runFormat?: RunFormat;
  runFormatSpans?: RunFormatSpan[];
  retainedFormatSpans?: RetainedFormatSpan[];
};

export type InsertOperation = {
  kind: 'insert-before' | 'insert-after';
  story?: string;
  operationId: string;
  anchorId: string;
  revisedText: string;
  /** `{% xref %}` tags in the inserted text; compile refuses them (XREF_EDIT_UNSUPPORTED). */
  revisedCrossReferences?: CrossReferenceSpan[];
  styleSourceId?: string;
  /** Optional unique style-source text whose run formatting inserted text inherits. */
  formatSource?: string;
  /** Optional direct formatting overlaid only on the generated insertion text. */
  runFormat?: RunFormat;
  runFormatSpans?: RunFormatSpan[];
  retainedFormatSpans?: RetainedFormatSpan[];
};

export type InsertTableRowsOperation = {
  kind: 'insert-table-rows';
  operationId: string;
  anchorId: string;
  relativePosition: 'BEFORE' | 'AFTER';
  rows: string[][];
};

export type DeleteTableRowOperation = {
  kind: 'delete-table-row';
  operationId: string;
  anchorId: string;
};

export type TableRowOperation = InsertTableRowsOperation | DeleteTableRowOperation;

export type InsertTableColumnOperation = {
  kind: 'insert-table-column';
  operationId: string;
  anchorId: string;
  /** Omitted means append; otherwise a zero-based logical grid boundary. */
  columnIndex?: number;
  widthTwips: number;
  /** One cell per source row, each with one or more plain paragraphs. */
  cells: string[][];
  landscape?: boolean;
};

export type TableOperation = TableRowOperation | InsertTableColumnOperation;

export type StoryDeclaration = {
  id: string;
  kind: 'header' | 'footer';
  /** Complete sorted set of section-ordinal:selector bindings. */
  bindings: string[];
  fingerprint: string;
  paragraphs: number;
  readOnlyParagraphs?: number;
};

export type ReadOnlyStoryParagraph = {
  story: string;
  ordinal: number;
  fingerprint: string;
  reason: string;
  text: string;
};

export type EditOperation =
  | InlineEditOperation
  | ReplaceSourceOperation
  | DeleteSourceOperation
  | InsertOperation
  | TableOperation;

export type MarkdocEditIR = {
  version: typeof IR_VERSION;
  source: SourceDescriptor;
  scaffold: SourceParagraph[];
  /** Physical selected stories, declared once despite potentially shared bindings. */
  stories?: StoryDeclaration[];
  storyScaffold?: SourceParagraph[];
  storyReadOnly?: ReadOnlyStoryParagraph[];
  operations: EditOperation[];
  rationales: Rationale[];
  annotations: CanonicalAnnotation[];
  compilation?: CompilationProfile;
  /** Additive v1 fields; omitted legacy IR is treated as having no completeness declarations. */
  requirements?: DraftRequirement[];
  waivers?: RequirementWaiver[];
  changeSets?: AtomicChangeSet[];
  assertions?: DraftAssertion[];
};

export type ValidationIssue = {
  code: string;
  message: string;
  line?: number;
};

/** `warnings` are non-fatal diagnostics;
 * they never make a result invalid.
 */
export type ValidationResult =
  | { valid: true; ir: MarkdocEditIR; warnings: ValidationIssue[] }
  | { valid: false; issues: ValidationIssue[]; warnings: ValidationIssue[] };

export type {
  ResolvedInsertionContext,
  StructuralDiagnostic,
  StructuralDiagnosticEvidence,
  StructuralDiagnosticSeverity,
  StructuralValidator,
} from '@usejunior/docx-core';

export type VerificationCertificate = {
  version: 1;
  sourceSha256Matches: boolean;
  scaffoldComplete: boolean;
  paragraphFingerprintsMatch: boolean;
  operationsAppliedExactlyOnce: boolean;
  rejectAllEqualsSource: boolean;
  acceptAllEqualsClean: boolean;
  /** Semantic run/paragraph/table/section formatting equivalence of source ↔ reject-all. */
  rejectAllFormattingEqualsSource: boolean;
  /** Semantic run/paragraph/table/section formatting equivalence of clean ↔ accept-all. */
  acceptAllFormattingEqualsClean: boolean;
  /** Bounded, actionable details for each semantic formatting projection check. */
  formattingProjections: FormattingProjectionReport;
  unchangedPackagePartsPreserved: boolean;
  /** Exact serialized source revision elements remain, in order, in their original story parts. */
  existingRevisionsPreserved: boolean;
  existingRevisionCount: number;
  /** Revision elements in the projected output; exceeds `existingRevisionCount` when projection emits tracked markup of its own. */
  projectedRevisionCount: number;
  unsupportedStructures: string[];
  appliedOperations: string[];
  retainedFormatting: RetainedFormattingReport;
  revisionGrouping: RevisionGroupingReport;
  /** Present only for builds that author table-row topology changes. */
  tableTopology?: TableTopologyReport;
  /** Present for builds with edits in selected physical header/footer stories. */
  storyProjections?: StoryProjectionReport[];
  /** Present when the Markdoc source parsed with non-fatal diagnostics. */
  markdocWarnings?: ValidationIssue[];
  commentRendering: {
    configurationSource: 'markdoc' | 'api' | 'cli' | 'default';
    buildDate: string;
    revisionAuthor: string;
    commentAuthor?: string;
    commentInitials?: string;
    externalRationalesFound: number;
    internalRationalesFound: number;
    externalCommentsIncluded: boolean;
    internalCommentsIncluded: boolean;
    warnings: string[];
  };
  annotationRendering: {
    profile: AnnotationPresentationProfile;
    profileDigest: string;
    dispositions: Array<{ id: string; audience: AnnotationAudience; as: AnnotationPresentation; lossy: boolean; warning?: string }>;
    warnings: string[];
  };
  /** Exact source/reject and clean/accept replay verdict. */
  projectionPassed: boolean;
  draftCompletenessPassed: boolean;
  deliveryReady: boolean;
  completeness: DraftCompletenessReport;
  /** Conservative aggregate verdict: true only when the artifact is delivery-ready. */
  passed: boolean;
};

export type StoryProjectionReport = {
  storyId: string;
  kind: 'header' | 'footer';
  bindings: string[];
  sourceFingerprint: string;
  cleanFingerprint: string;
  rejectAllTextEqualsSource: boolean;
  acceptAllTextEqualsClean: boolean;
  rejectAllFormattingEqualsSource: boolean;
  acceptAllFormattingEqualsClean: boolean;
  scaffoldPreserved: boolean;
  scaffoldProjections: { sourceClean: boolean; sourceReject: boolean; cleanAccept: boolean };
  protectedContentPreserved: { sourceClean: boolean; sourceReject: boolean; cleanAccept: boolean };
  scaffoldDifferences?: Array<{ projection: 'source-reject' | 'clean-accept'; offset: number; expected: string; actual: string }>;
  relationshipsPreserved: boolean;
  bindingClosurePreserved: boolean;
  unresolvedRevisions: { accept: number; reject: number };
  unrepresented: boolean;
  passed: boolean;
};

export type RetainedFormattingReport = {
  declaredSpans: number;
  changedProperties: number;
  emittedPropertyRanges: number;
  textRevisionOverlaps: number;
  diagnostics: Array<{
    operationId: string;
    paragraphId: string;
    revisedStart: number;
    revisedEnd: number;
    sourceStart: number;
    sourceEnd: number;
    properties: Array<'highlight' | 'underline'>;
    emittedPropertyRanges: number;
    textRevisionOverlaps: number;
    propertyCoverageComplete: boolean;
    textMatches: boolean;
    propertyStateMatches: boolean;
  }>;
  passed: boolean;
};

export type TableTopologyReport = {
  sourceRejectAllEqual: boolean;
  cleanAcceptAllEqual: boolean;
  unresolvedRowRevisions: { accept: number; reject: number };
  diagnostics: Array<{
    projection: 'source-reject' | 'clean-accept';
    tableIndex: number;
    rowIndex?: number;
    cellIndex?: number;
    expected?: string;
    actual?: string;
  }>;
  passed: boolean;
};

export type FormattingProjectionDivergence = {
  scope: 'run' | 'paragraph' | 'table' | 'section';
  property: string;
  kind: 'added' | 'removed' | 'changed';
  expectedValue: string | null;
  actualValue: string | null;
  paragraphIndex: number;
  textSample: string;
};

export type FormattingProjectionDiagnostic = {
  score: number;
  unalignedExpectedParagraphs: number;
  unalignedActualParagraphs: number;
  /** Total number of semantic formatting differences before diagnostic truncation. */
  divergenceCount: number;
  /** First divergences only; capped to keep certificates safe for CLI output. */
  divergences: FormattingProjectionDivergence[];
};

export type FormattingProjectionReport = {
  sourceRejectAll: FormattingProjectionDiagnostic;
  cleanAcceptAll: FormattingProjectionDiagnostic;
};

export type RequirementResult = {
  id: string;
  status: 'satisfied' | 'waived' | 'blocked';
  satisfiedBy: string[];
  missingOperations: string[];
  waiver?: RequirementWaiver;
};

export type ChangeSetResult = {
  id: string;
  complete: boolean;
  appliedOperations: string[];
  missingOperations: string[];
};

export type AssertionResult = DraftAssertion & {
  passed: boolean;
};

export type DraftCompletenessReport = {
  requirements: RequirementResult[];
  changeSets: ChangeSetResult[];
  assertions: AssertionResult[];
  passed: boolean;
};

export type CompileResult = {
  clean: Buffer;
  tracked: Buffer;
  ir: MarkdocEditIR;
  certificate: VerificationCertificate;
  structuralDiagnostics: import('@usejunior/docx-core').StructuralDiagnostic[];
};

export type RationaleCommentOptions = {
  author: string;
  initials: string;
};

export type CompileOptions = {
  author?: string;
  date?: Date;
  rationaleComments?: RationaleCommentOptions;
  externalComments?: boolean;
  dangerouslyIncludeInternalComments?: boolean;
  configurationSource?: 'api' | 'cli';
  annotationPresentation?: AnnotationPresentationProfile;
  /**
   * docx-compare's `limits.maxParagraphs`. It applies only when a table column
   * is inserted, the one operation tracked by comparing whole documents:
   * a source or clean document with more paragraphs is refused as
   * `DOCUMENT_TOO_LARGE`. Raise it together with Node's heap
   * (`--max-old-space-size`). Default: the library's limit.
   */
  maxParagraphs?: number;
};

/**
 * What import made of the document's REF fields: how many came back as
 * `{% xref %}` tags, and each one kept as its cached text because the
 * anchored dialect cannot carry it (compile then refuses to rewrite it).
 */
export type ImportedCrossReferences = {
  restored: number;
  keptAsText: Array<{ location: string; instruction: string; reason: string }>;
};

/**
 * What import found of the body's inline content controls (`w:sdt` inside a
 * paragraph). Each `protected` control is projected as plain text and kept as
 * it is by compile, which admits edits to the text around it and refuses
 * edits inside it or across its edge (`CONTENT_CONTROL_EDIT_UNSUPPORTED`).
 * A `readOnly` paragraph holds a control compile cannot edit beside, so
 * compile refuses any edit to that paragraph. Offsets count the paragraph's
 * projected text.
 */
export type ImportedContentControls = {
  protected: Array<{ location: string; start: number; end: number; text: string; alias?: string; tag?: string }>;
  readOnly: Array<{ location: string; reason: 'nested-content-control' | 'beside-cross-reference' | 'field-or-hyperlink' }>;
};

export type ImportResult = {
  anchoredSource: Buffer;
  markdoc: string;
  source: SourceDescriptor;
  annotations: CanonicalAnnotation[];
  crossReferences: ImportedCrossReferences;
  contentControls: ImportedContentControls;
};

export type EditPair = {
  operationId: string;
  kind: EditOperation['kind'];
  story?: string;
  anchorId: string;
  before: string;
  after: string;
  contextBefore: string[];
  contextAfter: string[];
  rationales: Rationale[];
  /** @deprecated Read `rationales`; populated only when exactly one rationale exists. */
  rationale?: string;
  /** @deprecated Read `rationales`; populated only when exactly one rationale exists. */
  visibility?: Rationale['visibility'];
  verified?: boolean;
  provenance?: Record<string, string>;
};

export type AdjacentRevisionPair = {
  anchorId: string;
  before: string;
  after: string;
  contextBefore: string[];
  contextAfter: string[];
  labels?: Record<string, string>;
};
