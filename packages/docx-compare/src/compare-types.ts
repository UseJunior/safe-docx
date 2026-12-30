/** Input admission limits; see DEFAULT_COMPARISON_LIMITS for the defaults. */
export interface ComparisonLimits {
  /** Largest input file, in bytes. */
  maxInputBytes: number;
  /** Most entries in one archive. */
  maxEntries: number;
  /** Largest inflated entry, in bytes. */
  maxEntryBytes: number;
  /** Largest total inflated size of one archive, in bytes. */
  maxTotalBytes: number;
  /** Highest inflated-to-compressed ratio for an entry larger than 1 MiB. */
  maxCompressionRatio: number;
  /**
   * Deepest element nesting in any XML part (the root element is depth 1).
   * Deeper input is refused as `XML_DEPTH_EXCEEDED` instead of exhausting
   * the call stack.
   */
  maxXmlDepth: number;
  /**
   * Most paragraphs (`w:p` elements, table cells and text boxes included) in
   * either input's main document part. Comparison memory grows with
   * document size, so a larger input is refused as `DOCUMENT_TOO_LARGE`
   * (a {@link DocumentTooLargeError}) before any comparison work. A
   * heuristic calibrated on long contracts, not a memory bound: dense
   * paragraphs or large uncounted stories can still exhaust a small heap.
   * Raise it together with Node's heap limit (`--max-old-space-size`) to
   * compare larger documents.
   */
  maxParagraphs: number;
}

export interface CompareOptions {
  /** Refuse a redline whose Accept All or Reject All differs from its document in a way `unrepresentedChanges` does not name in full. Default false. */
  revisionFidelity?: boolean;
  /**
   * Input admission limits. Each input is checked once before parsing;
   * the defaults (DEFAULT_COMPARISON_LIMITS) sit far above real documents.
   */
  limits?: Partial<ComparisonLimits>;
  /**
   * `'redacted'`: an error this call raises carries no document text (its
   * class, code, family, hint and structural fields only). Default
   * `'redacted'`; `'full'` keeps the message, details and cause.
   */
  errorDetail?: 'redacted' | 'full';
  /**
   * Milliseconds the comparison may take, admission included. Checked at
   * every stage and once per row of each alignment; past it the comparison
   * raises a ComparisonTimeoutError (`COMPARISON_TIME_BUDGET_EXCEEDED`).
   * Bounds time, not memory, and is enforced only where an async context
   * exists (Node). No budget by default.
   */
  timeBudgetMs?: number;
  /** Author name for revision tracking. Default: "Comparison" */
  author?: string;
  /**
   * Revision timestamp used for generated track changes (`w:date`).
   * Default (`undefined`): current time. `null` omits `w:date` from every
   * revision this comparison creates where the attribute is optional in
   * ECMA-376; move-range start markers (`w:moveFromRangeStart` /
   * `w:moveToRangeStart`), where the schema requires it, get the fixed date
   * `1970-01-01T00:00:00Z`. Revisions already present in an input keep their
   * own dates.
   */
  date?: Date | null;
  /** Ignore formatting differences. Default: false */
  ignoreFormatting?: boolean;
  /** Mark unchanged content that moved within the document as a move. Default: true */
  detectMoves?: boolean;
  /**
   * How generated run revisions are grouped. `'readable-semantic'` (the
   * default, {@link DEFAULT_COMPARE_REVISION_GROUPING}) regroups each change
   * cluster as one deletion followed by one insertion, absorbing short
   * unchanged stretches between changes. `'token-minimal'` emits the smallest
   * deletion/insertion set, which alternates word by word in a heavily
   * rewritten paragraph. Accept All and Reject All projections are the same
   * under both.
   */
  revisionGrouping?: CompareRevisionGrouping;
}

/** Public revision-grouping presentation policies accepted by `compareDocuments`. */
export type CompareRevisionGrouping = 'token-minimal' | 'readable-semantic';

/** The public revision-grouping values, in documentation order. */
export const COMPARE_REVISION_GROUPINGS: readonly CompareRevisionGrouping[] = [
  'token-minimal',
  'readable-semantic',
];

/**
 * The one revision-grouping default shared by the library, both compare CLIs
 * and the MCP `compare_documents` tool, so the same pair yields the same
 * redline on every surface (#1494). Pass `revisionGrouping: 'token-minimal'`
 * for the previous library behaviour.
 */
export const DEFAULT_COMPARE_REVISION_GROUPING: CompareRevisionGrouping = 'readable-semantic';

/**
 * Validates a revision-grouping value supplied as text (a CLI flag value),
 * throwing a message that names the accepted values.
 */
export function parseCompareRevisionGrouping(value: string, flagName = '--grouping'): CompareRevisionGrouping {
  const match = COMPARE_REVISION_GROUPINGS.find((grouping) => grouping === value);
  if (match === undefined) {
    throw new Error(
      `Invalid value for ${flagName}: ${JSON.stringify(value)}. ` +
      `Expected one of: ${COMPARE_REVISION_GROUPINGS.join(', ')} (default: ${DEFAULT_COMPARE_REVISION_GROUPING}).`,
    );
  }
  return match;
}

/** @internal A source-side range whose generated revision must remain attributable. */
export interface RevisionAttributionRange {
  operationId: string;
  side: 'original' | 'revised';
  startParagraphId: string;
  start: number;
  endParagraphId: string;
  end: number;
}

/**
 * @internal Presentation policy for generated run revisions. Markdoc selects
 * `readable-whitespace`; `readable-semantic` is the public readable policy.
 */
export type RevisionGroupingPolicy = 'token-minimal' | 'readable-whitespace' | 'readable-semantic';

/** @internal The exact generated revision interval for one attributed operation. */
export interface RevisionAttribution {
  operationId: string;
  startRevision: { type: 'ins' | 'del' | 'moveFrom' | 'moveTo'; id: string };
  endRevision: { type: 'ins' | 'del' | 'moveFrom' | 'moveTo'; id: string };
}

export interface CompareStats {
  /**
   * Versioned unit contract for the atom-named metrics below. `tagged-token-v1`
   * counts comparison-text tokens (including whitespace and edge punctuation)
   * plus supported non-text comparison leaves in the tagged alignment. It does
   * not reproduce the deleted flattened-atom/LCS engine's weighting.
   */
  atomMetricVersion: 'tagged-token-v1';
  /**
   * Human-facing inserted change ranges: the contiguous stretches of content
   * the comparison marks as inserted in the published story, counted before
   * ancillary (note) reconciliation, so a note edit that moves into its
   * definition is not counted twice. Revisions already in the inputs are
   * not counted. This is not a final-package w:ins element inventory: a
   * comment reference that the redline afterwards keeps in place still counts.
   */
  insertions: number;
  /**
   * Human-facing deleted change ranges: the contiguous stretches of content
   * the comparison marks as deleted in the published story, counted before
   * ancillary (note) reconciliation, so a note edit that moves into its
   * definition is not counted twice. Revisions already in the inputs are
   * not counted. This is not a final-package w:del element inventory: a
   * comment reference that the redline afterwards keeps in place still counts.
   */
  deletions: number;
  /**
   * Paragraphs present in both documents whose text the redline changes:
   * the main story's paragraphs holding comparison-inserted or -deleted
   * content alongside unchanged content or the other kind. A whole inserted
   * or deleted paragraph, a move, a paragraph split or merge (its mark and
   * joining whitespace), and runs that were only re-segmented do not count.
   * Counted on the published redline. Format-only changes are reported
   * separately in formatChanges.
   */
  modifications: number;
  /** Same value as insertions, exposed with explicit range-level semantics. */
  insertedRanges: number;
  /** Same value as deletions, exposed with explicit range-level semantics. */
  deletedRanges: number;
  /** Inserted `tagged-token-v1` units for granular/benchmark consumers. */
  insertedAtoms: number;
  /** Deleted `tagged-token-v1` units for granular/benchmark consumers. */
  deletedAtoms: number;
  /** Same value as modifications, exposed without overloading the term. */
  modifiedParagraphs: number;
  /**
   * Contiguous format-only change ranges: text whose direct formatting the
   * redline changes without changing the text. When one run's text and
   * formatting both change, its retained text counts here once per
   * contiguous stretch, however many runs it is split into; its inserted
   * and deleted text counts in insertions and deletions.
   */
  formatChanges: number;
  /** Format-only `tagged-token-v1` units for granular/benchmark consumers. */
  formatChangeAtoms: number;
  /** Comparison-generated native whole-table-row insertion markers, including nested rows. */
  insertedTableRows: number;
  /** Comparison-generated native whole-table-row deletion markers, including nested rows. */
  deletedTableRows: number;
  /**
   * Detected moves. Each counts one balanced source/destination pair
   * (`w:moveFrom`/`w:moveTo`), so moved content is never also counted in
   * insertions, deletions, or the inserted/deleted atom totals. A pure move
   * therefore reports `moves > 0` with every insertion/deletion field at zero.
   */
  moves: number;
  /** Detected moves whose source is a whole paragraph (a subset of `moves`). */
  movedParagraphs: number;
  /**
   * Comparison-generated move-source revision ranges, counted like
   * insertedRanges/deletedRanges: content wrappers plus move-owned paragraph
   * mark revisions. One whole-paragraph move usually yields more than one.
   */
  moveFromRanges: number;
  /** Comparison-generated move-destination revision ranges; see moveFromRanges. */
  moveToRanges: number;
  /**
   * Property-change records (`w:pPrChange` / `w:rPrChange`) the comparison
   * writes into the styles part, one per paragraph- or run-property container
   * of a style definition whose Reject All projection differs between the
   * documents. An original's own record that the comparison carries over
   * (with its author) so that Reject still shows the original counts; a
   * record already in the revised document that the comparison leaves alone
   * does not. These changes sit outside the stories, so a style-only redline
   * reports them here with every story count at zero; formatChanges counts
   * direct formatting in the stories only. Style differences that are not
   * recorded (a style in one document only, a changed `w:basedOn`, `w:next`
   * or table-style property, or changed document defaults) are reported in
   * `unrepresentedChanges` (scope `style`) instead. Zero when format
   * detection is off.
   */
  styleDefinitionChanges: number;
  /**
   * Always 0. The comparison writes no change record into the numbering part:
   * Word's Reject All ignores one in a list level, and LibreOffice crashes on
   * a document that holds one. A list-definition difference, a level's indent
   * and number-text formatting included, is reported in
   * `unrepresentedChanges` (scope `numbering`) instead. The field stays so
   * that code reading it keeps working.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/2035
   */
  numberingLevelChanges: number;
}

/** @deprecated Comparison no longer has reconstruction modes. */
export type ReconstructionMode = 'rebuild' | 'inplace';
/** @deprecated Comparison no longer accepts or reports strategy selection. */
export type ComparisonStrategy = 'tagged-tree' | 'legacy';

/** @deprecated Tagged publication throws instead of falling back to a legacy strategy. */
export type ComparisonStrategyFallbackReason =
  | 'tagged_tree_publication_safety_check_failed';

export type UnrepresentedChangeScope =
  | 'formatting'
  | 'section'
  | 'header'
  | 'footer'
  | 'contentControl'
  | 'picture'
  | 'drawing'
  | 'table'
  | 'numbering'
  | 'style'
  | 'settings'
  | 'noteSeparator'
  | 'buildingBlock'
  | 'comment';
export type UnrepresentedChangeKind = 'added' | 'removed' | 'changed';

/**
 * Identity of the content control whose properties differ, or of a whole block
 * container inserted or deleted (`contentControl` scope).
 */
export interface UnrepresentedContentControlChange {
  /**
   * Zero-based document-order ordinal among the revised document's content
   * controls. For a whole container (`element` `sdt` or `customXml`), its
   * ordinal among the comparison output's elements of that name. For a
   * custom XML element's properties (`customXmlPr`), the ordinal of the
   * enclosing `w:customXml` among the comparison output's `w:customXml`
   * elements.
   */
  index: number;
  /**
   * The property element that differs, or, for a whole block container present
   * in one document only, the container (`sdt` or `customXml`). The redline
   * tracks that container's paragraphs, runs and table rows, but no revision
   * can wrap the container itself, so Reject All of an added one (Accept All
   * of a removed one) leaves it empty, holding one empty paragraph.
   */
  element: 'sdtPr' | 'sdtEndPr' | 'customXmlPr' | 'sdt' | 'customXml';
  /** The properties that differ, by qualified name such as `w:rPr` or `w:alias`, when a control's `w:sdtPr` changed (#2160). */
  properties?: string[];
  /** `w:id`, `w:tag` and `w:alias` from the control's `w:sdtPr` (revised side first), when present. */
  id?: string;
  tag?: string;
  alias?: string;
  /**
   * For a whole `w:customXml` container or its `w:customXmlPr`, the
   * container's `w:element` and `w:uri` (revised side for properties), which
   * name it: a container renamed between the documents is reported as the
   * original element removed and the revised element added.
   */
  customXmlElement?: string;
  customXmlUri?: string;
  /**
   * For a control inside a footnote or endnote definition, the note story,
   * its part and the note's `w:id` in the output; `index` then counts the
   * controls of that definition only, and the entry's `sectionIndex` names
   * the section holding the note reference. Absent for the main story.
   */
  story?: 'footnote' | 'endnote';
  partPath?: string;
  noteId?: string;
}

/**
 * A picture or embedded object whose payload (image bytes, OLE binary, chart
 * part, or relationship target) changed in a way the redline does not show
 * (`picture` scope). The picture is named as the redline holds it: Reject All
 * (or Accept All) of the output resolves it to a different payload than the
 * original (or revised) document does.
 */
export interface UnrepresentedPictureChange {
  /** The story holding the picture. */
  story: 'body' | 'header' | 'footer' | 'footnote' | 'endnote';
  /** The output package part holding the picture, e.g. `word/footer1.xml`. */
  partPath: string;
  /** The projection in which the payload differs from its source document. */
  projection: 'accept' | 'reject';
  /**
   * Zero-based reading-order ordinal, in that projection, of the outermost
   * picture, object or text box holding the picture among those of its story.
   */
  index: number;
  /** The picture's own WordprocessingML container: `w:drawing`, `w:pict` or `w:object`. */
  element: 'drawing' | 'pict' | 'object';
  /** The relationship id the picture names its payload by. */
  relationshipId: string;
  /** The relationship target in the output part, when it resolves. */
  target?: string;
  /** `wp:docPr/@name`, the OLE ProgID or the VML shape id, when present. */
  name?: string;
}

/**
 * A text box whose drawing shape (size, position, wrap or other geometry of
 * its `w:drawing`, `w:pict` or `w:object` container) changed while the text
 * inside it also changed, or, in a header or footer, a shape change alone
 * (`drawing` scope). WordprocessingML has no revision markup for drawing
 * geometry, so the redline tracks the text inside the box and carries the
 * revised shape: Accept All shows the revised shape, and Reject All shows the
 * original text in the revised shape.
 */
export interface UnrepresentedDrawingChange {
  /** The story holding the drawing. */
  story: 'body' | 'header' | 'footer';
  /** The output package part holding the drawing, e.g. `word/document.xml`. */
  partPath: string;
  /**
   * Zero-based ordinal of the text box among the text boxes a reader sees in
   * that part, counting one `mc:AlternateContent` twin as one box.
   */
  index: number;
  /** The drawing's WordprocessingML container in the revised document. */
  element: 'drawing' | 'pict' | 'object';
  /** `wp:docPr/@name` or the VML shape id, when present. */
  name?: string;
}

/**
 * A table with no rows (a `w:tbl` holding no `w:tr`) present in one document
 * only (`table` scope). A table is inserted or deleted only through the
 * revision markers of its rows (ECMA-376 Part 1 §17.13.5.17, §17.13.5.12), so
 * a table with no rows has nothing to carry one, and the comparison leaves it
 * out of the redline: Accept All of an added one, or Reject All of a removed
 * one, lacks it. Only a table holding nothing but its properties and grid
 * is left out; one that holds a bookmark, comment or move range boundary is
 * refused (`emptyTable`) rather than have that range unbalanced.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @see https://github.com/UseJunior/safe-docx/issues/1400
 */
export interface UnrepresentedTableChange {
  /** The story holding the table. */
  story: 'body';
  /**
   * Zero-based document-order ordinal of the table among the `w:tbl`
   * elements of the document that holds it, nested tables included: the
   * revised document for an added table, the original for a removed one.
   * The entry's `sectionIndex` names the section of that same document.
   */
  index: number;
}

/**
 * A list definition in the numbering part that changed (`numbering` scope).
 * The comparison writes no revision into the numbering part. A numbering
 * level's paragraph and number-text run properties (`w:lvl/w:pPr`,
 * `w:lvl/w:rPr`) may hold a `w:pPrChange` / `w:rPrChange`, but Word's Reject
 * All ignores it and LibreOffice crashes on a document that holds one
 * (#2035). The rest of a level (`w:start`, `w:numFmt`, `w:lvlRestart`, `w:pStyle`, `w:isLgl`, `w:suff`,
 * `w:lvlText`, `w:lvlPicBulletId`, `w:legacy`, `w:lvlJc`), an abstract
 * definition's `w:styleLink` / `w:numStyleLink`, a numbering instance's
 * binding to its abstract definition (`w:num/w:abstractNumId`) and its level
 * overrides (`w:lvlOverride`, `w:startOverride`) have no revision record in
 * CT_Lvl, CT_AbstractNum or CT_Num. The redline carries the revised
 * definition for them: Accept All shows the revised list, and Reject All
 * shows the revised indents, number format, level text and start values as
 * well.
 *
 * An abstract definition is matched across the two documents by its
 * `w:nsid` (the list identity Word keeps while it renumbers
 * `w:abstractNumId`), or by `w:abstractNumId` when neither side has one; a
 * numbering instance by `w:numId`. A definition that cannot be matched gets
 * no entry of its own, and an instance bound to it is listed as a changed
 * `w:abstractNumId`. Definitions present in one document only, and abstract
 * definitions no instance or numbering style uses, are not listed: a
 * paragraph that starts or stops using a list is tracked through its own
 * numbering properties. `abstractNumId` names the definition as the redline
 * holds it. The entry's `sectionIndex` is the section of the
 * first main-story paragraph in the redline whose own `w:numPr` names an
 * affected instance, or 0 when no paragraph names one directly (a list
 * applied only through a paragraph style, or an unused definition).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 */
export interface UnrepresentedNumberingChange {
  /** The output package part holding the definitions, e.g. `word/numbering.xml`. */
  partPath: string;
  /** Whether the change is in an abstract definition (`w:abstractNum`) or a numbering instance (`w:num`). */
  definition: 'abstractNum' | 'num';
  /** `w:abstractNumId` of the abstract definition, when `definition` is `abstractNum`. */
  abstractNumId?: string;
  /** `w:numId` of the numbering instance, when `definition` is `num`. */
  numId?: string;
  /** `w:ilvl` of the level (or level override) that differs, when the change is level-specific. */
  ilvl?: string;
  /**
   * The qualified names of the differing elements, in schema order, for
   * example `['w:lvlText']`. A level or level override present in one
   * document only is listed as `['w:lvl']` / `['w:lvlOverride']` with kind
   * `added` or `removed`.
   */
  elements: string[];
}

/**
 * A style definition that differs in a way the redline does not record, or
 * differing document defaults (`style` scope). A style's paragraph and run properties take a
 * `w:pPrChange` / `w:rPrChange` and are tracked, but a style defined in one
 * document only (kind `added` or `removed`, `elements` `['w:style']`) and,
 * for a style on both sides, a changed `w:basedOn`, `w:next` or table-style
 * properties (`w:tblPr`, `w:trPr`, `w:tcPr`, `w:tblStylePr`; kind `changed`)
 * have no revision record in CT_Style. Differing document defaults
 * (`w:docDefaults`, kind `changed`) are listed as well: Word's Reject All
 * ignores a record in them, and LibreOffice crashes on a document that holds
 * one (#2035). The redline carries the revised styles: Accept All shows the
 * revised definitions, and Reject All keeps them as well. A `removed` style
 * that deleted text or earlier formatting still uses is defined in the redline
 * too, so Reject All shows it, and Accept All leaves its definition in the
 * document (#2156). A style is matched across the documents by its type and
 * `w:styleId`; the entry's `sectionIndex` is 0.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @see https://github.com/UseJunior/safe-docx/issues/1593
 */
export interface UnrepresentedStyleChange {
  /** The output package part holding the styles, e.g. `word/styles.xml`. */
  partPath: string;
  /** The style's `w:type`, or `documentDefaults` for the document defaults (`w:docDefaults`), which are not a style. */
  type: 'paragraph' | 'character' | 'table' | 'numbering' | 'documentDefaults';
  /** The style's `w:styleId`; empty for `documentDefaults`. */
  styleId: string;
  /**
   * The qualified names of the differing elements, in schema order, for
   * example `['w:basedOn']`; for `documentDefaults`, `w:rPrDefault` and
   * `w:pPrDefault`.
   */
  elements: string[];
}

/**
 * A document setting that differs between the documents and that no revision
 * can carry (`settings` scope): the settings part has no revision markup. The
 * entry's `kind` is `added` when the revised document turns the setting on,
 * `removed` when it turns it off, and `changed` otherwise; its `sectionIndex`
 * is 0, since a setting applies to the whole document.
 *
 * `w:evenAndOddHeaders` (ECMA-376 Part 1 §17.10.1) is reported this way. As
 * Word's comparison does, the redline keeps it on when either document has it
 * on, so one projection keeps even pages on although its source document did
 * not: that projection's even pages show the even header and footer slots,
 * which may be empty, where its source document showed the default ones.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */
export interface UnrepresentedSettingChange {
  /** The settings element that differs, by its qualified name, e.g. `w:evenAndOddHeaders`. */
  name: string;
  /** The output package part holding it, e.g. `word/settings.xml`. */
  partPath: string;
  /**
   * The projection that, through the published value, displays differently
   * from its source document, when one does (for `w:evenAndOddHeaders`: on
   * even pages, `reject` when it was turned on, `accept` when turned off).
   */
  projection?: 'accept' | 'reject';
}

/**
 * A separator or continuation notice of the footnotes or endnotes that Reject
 * All does not restore (`noteSeparator` scope). The redline carries the
 * revised document's entry without a revision. A continuation notice can hold
 * text, such as "Continued on next page". The entry's `sectionIndex` is 0,
 * since these entries apply to the whole document.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.33
 * @see https://github.com/UseJunior/safe-docx/issues/2011
 */
export interface UnrepresentedNoteSeparatorChange {
  /** The output package part holding the entry. */
  partPath: 'word/footnotes.xml' | 'word/endnotes.xml';
  /** The entry's `w:type`. */
  type: 'separator' | 'continuationSeparator' | 'continuationNotice';
}

/**
 * A package-level input difference not expressed by emitted tracked-change
 * markup. Revision counts intentionally remain text-oriented.
 */
export interface UnrepresentedChange {
  scope: UnrepresentedChangeScope;
  /** Original projected story, with zero-based paragraph and optional text box ordinals. */
  formatting?: {
    projection: 'reject';
    partPath: string;
    outputPartPath?: string;
    textBoxIndex?: number;
    paragraphIndex: number;
    properties: string[];
  };
  kind: UnrepresentedChangeKind;
  /** Zero-based document-order section ordinal (the containing section for a content control). */
  sectionIndex: number;
  /** Header/footer role when scope is not `section`. */
  role?: 'default' | 'first' | 'even';
  /**
   * The words the redline does not mark, when scope is `header` or `footer`
   * (#2124): what the original says there and what the revised document says.
   * An empty string means that side shows no text there. Absent when the
   * wording is tracked and only something else is not, such as a picture.
   */
  wording?: { original: string; revised: string };
  /**
   * Links in a `header` or `footer` whose address changed while their text is
   * right (#2124). No revision can mark an address, so the redline carries
   * the revised one, which Reject All keeps.
   */
  linkAddresses?: Array<{ text: string; original: string; revised: string }>;
  /** The affected control when scope is `contentControl` (a changed `w:sdtPr`/`w:sdtEndPr`). */
  contentControl?: UnrepresentedContentControlChange;
  /** The affected picture or object when scope is `picture`. */
  picture?: UnrepresentedPictureChange;
  /** The affected drawing when scope is `drawing`. */
  drawing?: UnrepresentedDrawingChange;
  /** The table left out of the redline when scope is `table`. */
  table?: UnrepresentedTableChange;
  /** The list definition when scope is `numbering`. */
  numbering?: UnrepresentedNumberingChange;
  /** The style definition when scope is `style`. */
  style?: UnrepresentedStyleChange;
  /** The setting the redline cannot track when scope is `settings`. */
  setting?: UnrepresentedSettingChange;
  /** The footnote or endnote separator when scope is `noteSeparator`. */
  noteSeparator?: UnrepresentedNoteSeparatorChange;
  /**
   * The building block when scope is `buildingBlock`: text stored in the
   * document that a user can insert, such as an AutoText entry, or the
   * placeholder text of a content control (gallery `placeholder`) (#2072).
   * The redline carries the revised document's block. The entry's
   * `sectionIndex` is 0. `partPath` is the output part, or the original's when
   * the output has none. A block with a new name and the same text is not
   * listed, nor is one that differs only in formatting, pictures or comments,
   * nor a placeholder that was added, removed or given another name.
   */
  buildingBlock?: { partPath: string; name: string; gallery: string };
  /**
   * The reply when scope is `comment`: a reply to a comment that the revised
   * document no longer has, while it still has the comment that started the
   * thread (#2109). Word would remove the whole thread with a tracked deletion
   * of the reply, so the redline keeps the reply next to that comment, and so
   * does Accept All. When the text of a reply changed, the entry names the old
   * reply, and the new one is tracked as added. The kind is `removed`, or
   * `changed` when the same reply only stands at another place in the text; it
   * is then in the thread twice. `id` is the comment's `w:id` in the redline,
   * and `partPath` the part that referred to it. The result's `stats` count
   * the deletion, although the redline does not track it.
   *
   * With `resolved`, the entry instead names a comment that both documents
   * have and that the revised one resolved (`true`) or opened again (`false`),
   * and its kind is `changed`. Word has no tracked form for that. A
   * thread is resolved as a whole, so it is listed once, by its first comment.
   */
  comment?: { partPath: string; id: string; author: string; text: string; resolved?: boolean };
}

/** @deprecated Tagged publication throws instead of falling back to reconstruction. */
export type ReconstructionFallbackReason =
  | 'round_trip_safety_check_failed'
  | 'ancillary_story_safety_check_failed';

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export type ReconstructionSafetyCheckName =
  | 'acceptText'
  | 'rejectText'
  | 'acceptBookmarks'
  | 'rejectBookmarks'
  | 'fieldStructure';

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionSafetyChecks {
  acceptText: boolean;
  rejectText: boolean;
  acceptBookmarks: boolean;
  rejectBookmarks: boolean;
  fieldStructure: boolean;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionTextMismatchDetails {
  expectedLength: number;
  actualLength: number;
  firstDifferingParagraphIndex: number;
  expectedParagraph: string;
  actualParagraph: string;
  differenceSample: string[];
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionIdDelta {
  missing: string[];
  unexpected: string[];
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionBookmarkMismatchDetails {
  startNames: ReconstructionIdDelta;
  referencedBookmarkNames: ReconstructionIdDelta;
  unresolvedReferenceNames: ReconstructionIdDelta;
  startIds: ReconstructionIdDelta;
  endIds: ReconstructionIdDelta;
  expectedDuplicateStartNames: string[];
  actualDuplicateStartNames: string[];
  expectedDuplicateStartIds: string[];
  actualDuplicateStartIds: string[];
  expectedDuplicateEndIds: string[];
  actualDuplicateEndIds: string[];
  expectedUnmatchedStartIds: string[];
  actualUnmatchedStartIds: string[];
  expectedUnmatchedEndIds: string[];
  actualUnmatchedEndIds: string[];
}

/**
 * Where a projection's paragraph topology departs from the source projection
 * it must reproduce. A paragraph is empty when it projects no character other
 * than spaces (layout characters such as a tab or a page break count).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1027
 */
export interface ParagraphTopologyMismatchDetails {
  expectedParagraphCount: number;
  actualParagraphCount: number;
  expectedEmptyParagraphCount: number;
  actualEmptyParagraphCount: number;
  /** First paragraph index whose presence or emptiness differs. */
  firstDifferingParagraphIndex: number;
  /** Emptiness of the expected paragraph at that index; `null` past its end. */
  expectedParagraphEmpty: boolean | null;
  /** Emptiness of the actual paragraph at that index; `null` past its end. */
  actualParagraphEmpty: boolean | null;
  /** The last non-empty expected paragraph before that index, to locate it. */
  precedingExpectedParagraph: string;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionSafetyFailureDetails {
  acceptText?: ReconstructionTextMismatchDetails;
  rejectText?: ReconstructionTextMismatchDetails;
  acceptBookmarks?: ReconstructionBookmarkMismatchDetails;
  rejectBookmarks?: ReconstructionBookmarkMismatchDetails;
  /** Set by tagged publication when `acceptParagraphTopology` fails. */
  acceptParagraphTopology?: ParagraphTopologyMismatchDetails;
  /** Set by tagged publication when `rejectParagraphTopology` fails. */
  rejectParagraphTopology?: ParagraphTopologyMismatchDetails;
  /** Set by tagged publication when `acceptParagraphProperties` fails. */
  acceptParagraphProperties?: ParagraphPropertyMismatchDetails;
  /** Set by tagged publication when `rejectParagraphProperties` fails. */
  rejectParagraphProperties?: ParagraphPropertyMismatchDetails;
}

/**
 * Where a projection's paragraph properties first depart from the source
 * projection's, as canonical `w:pPr` signatures (see
 * {@link TaggedPublicationSafetyChecks.acceptParagraphProperties}).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1493
 */
export interface ParagraphPropertyMismatchDetails {
  paragraphIndex: number;
  paragraphText: string;
  expectedProperties: string;
  actualProperties: string;
  mismatchedParagraphCount: number;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionIdDeltaSummary {
  missingCount: number;
  unexpectedCount: number;
  firstMissing?: string;
  firstUnexpected?: string;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionTextMismatchSummary {
  firstDifferingParagraphIndex: number;
  expectedParagraph: string;
  actualParagraph: string;
  firstDifference: string;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionBookmarkMismatchSummary {
  startNames: ReconstructionIdDeltaSummary;
  referencedBookmarkNames: ReconstructionIdDeltaSummary;
  unresolvedReferenceNames: ReconstructionIdDeltaSummary;
  startIds: ReconstructionIdDeltaSummary;
  endIds: ReconstructionIdDeltaSummary;
  unmatchedStartCount: number;
  unmatchedEndCount: number;
  firstUnmatchedStartId?: string;
  firstUnmatchedEndId?: string;
}

/** @deprecated Retained for one-release compatibility with historical diagnostic types. */
export interface ReconstructionSafetyFailureSummary {
  acceptText?: ReconstructionTextMismatchSummary;
  rejectText?: ReconstructionTextMismatchSummary;
  acceptBookmarks?: ReconstructionBookmarkMismatchSummary;
  rejectBookmarks?: ReconstructionBookmarkMismatchSummary;
  acceptParagraphTopology?: ParagraphTopologyMismatchDetails;
  rejectParagraphTopology?: ParagraphTopologyMismatchDetails;
  acceptParagraphProperties?: ParagraphPropertyMismatchDetails;
  rejectParagraphProperties?: ParagraphPropertyMismatchDetails;
}

/** @deprecated The tagged publisher does not make reconstruction attempts. */
export interface ReconstructionAttemptDiagnostics {
  pass:
    | 'inplace_word_split'
    | 'inplace_run_level'
    | 'inplace_word_split_cross_run'
    | 'inplace_run_level_cross_run';
  checks: ReconstructionSafetyChecks;
  failedChecks: ReconstructionSafetyCheckName[];
  failureDetails?: ReconstructionSafetyFailureDetails;
  firstDiffSummary?: ReconstructionSafetyFailureSummary;
}

/** @deprecated The tagged publisher throws instead of falling back to reconstruction. */
export interface ReconstructionFallbackDiagnostics {
  attempts: ReconstructionAttemptDiagnostics[];
}

/**
 * Historical tagged-to-legacy fallback evidence.
 * @deprecated The tagged publisher throws instead of falling back and never returns this shape.
 */
export interface TaggedTreeFallbackDiagnostics {
  checks: TaggedPublicationSafetyChecks;
  failedChecks: TaggedPublicationSafetyCheckName[];
  failureDetails?: ReconstructionSafetyFailureDetails;
  firstDiffSummary?: ReconstructionSafetyFailureSummary;
  /** Source-projected formatting evidence when formatting rejected publication. */
  formattingFidelity?: import('./tagged/formattingFidelity.js').ProjectedFormattingFidelity;
}

export type TaggedPublicationSafetyCheckName =
  | ReconstructionSafetyCheckName
  | 'acceptParagraphTopology'
  | 'rejectParagraphTopology'
  | 'acceptParagraphProperties'
  | 'rejectParagraphProperties'
  | 'formattingFidelity';

/**
 * The final gates a tagged publication must pass. Each is `true` when the
 * check passed; the failing names are listed in
 * {@link TaggedPublicationSafetyError.failedChecks}.
 */
export interface TaggedPublicationSafetyChecks extends ReconstructionSafetyChecks {
  /**
   * The Accept All projection reproduces the revised document's text. The
   * projected characters are those of `w:t`, `w:delText` and `w:sym`, plus the
   * run-content layout characters `w:tab`, `w:br` (line, page and column
   * breaks project differently), `w:cr`, `w:noBreakHyphen` and
   * `w:softHyphen`, so dropping or adding any of these fails the check.
   * Whitespace runs collapse and repeated paragraph breaks are not counted
   * (see {@link acceptParagraphTopology}). Drawings, pictures, embedded
   * objects, `w:ptab` and `w:pgNum` are outside the check.
   */
  acceptText: boolean;
  /** As {@link acceptText}, for the Reject All projection against the original. */
  rejectText: boolean;
  /**
   * The Accept All projection has the revised document's paragraph topology:
   * the same number of paragraphs, and the same paragraphs empty. Text box
   * paragraphs are outside the check, and so is one empty final paragraph
   * when the output's final body paragraph carries a mark revision this
   * projection resolves: the residue a resolved final paragraph mark leaves
   * (#891).
   */
  acceptParagraphTopology: boolean;
  /** As {@link acceptParagraphTopology}, for Reject All against the original. */
  rejectParagraphTopology: boolean;
  /**
   * Every paragraph of the Accept All projection has the revised document's
   * paragraph properties at the same index, so a merge kept the properties of
   * the mark that should survive. Properties compare as a canonical `w:pPr`
   * signature without the paragraph mark's `w:rPr` (and its revision
   * markers), `w:pPrChange`, `w:sectPr` and `w:rsid*` attributes, ignoring
   * child order. Paragraphs past the shorter projection are the topology
   * check's concern (#1493).
   */
  acceptParagraphProperties: boolean;
  /**
   * As {@link acceptParagraphProperties}, for Reject All against the original:
   * Reject All restores each `w:pPrChange` snapshot before the comparison.
   */
  rejectParagraphProperties: boolean;
  formattingFidelity: boolean;
}

/**
 * Historical diagnostics for the removed inplace reconstruction pipeline.
 * @deprecated The tagged publisher never returns this shape.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/469
 */
export interface ReconstructionInplaceSuccessDiagnostics {
  /** The inplace pass whose output passed all round-trip safety checks. */
  passUsed: ReconstructionAttemptDiagnostics['pass'];
  /**
   * Passes tried and rejected (in evaluation order) before `passUsed`
   * succeeded. Empty when the first pass already satisfied every safety check.
   */
  precedingFailedAttempts: ReconstructionAttemptDiagnostics[];
}

/**
 * Historical safety evaluation for the removed rebuild pipeline.
 * @deprecated The tagged publisher never returns rebuild output.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/226
 */
export interface ReconstructionRebuildSafetyDiagnostics {
  checks: ReconstructionSafetyChecks;
  failedChecks: ReconstructionSafetyCheckName[];
  failureDetails?: ReconstructionSafetyFailureDetails;
  firstDiffSummary?: ReconstructionSafetyFailureSummary;
}

export type AncillaryStorySafetyCategory =
  | 'binding_resolution'
  | 'strict_field_structure'
  | 'canonical_evidence';

export interface AncillaryBindingLocator {
  locatorType: 'section_binding';
  sectionOrdinal: number;
  kind: 'header' | 'footer';
  role: 'default' | 'first' | 'even';
  normalizedPartPath?: string;
}

export interface AncillaryHeaderFooterStoryLocator {
  locatorType: 'header_footer_story';
  normalizedPartPath: string;
  selectingBindings: AncillaryBindingLocator[];
}

export interface AncillaryNoteStoryLocator {
  locatorType: 'note_entry';
  normalizedPartPath: 'word/footnotes.xml' | 'word/endnotes.xml';
  entryId: string;
  sourceSide?: 'original' | 'revised';
}

export interface AncillaryPackageLocator {
  locatorType: 'package_part';
  normalizedPartPath: string;
}

export interface AncillaryFieldLocator {
  locatorType: 'field_range';
  normalizedPartPath: string;
  entryId?: string;
  paragraphOrdinal: number;
  eligibleFieldOrdinal: number;
  instructionKind: AncillaryFieldInstructionKind;
}

export type AncillaryStoryLocator =
  | AncillaryBindingLocator
  | AncillaryHeaderFooterStoryLocator
  | AncillaryNoteStoryLocator
  | AncillaryPackageLocator
  | AncillaryFieldLocator;

export interface AncillaryStorySafetyIssue {
  category: AncillaryStorySafetyCategory;
  code: string;
  detail: string;
  locator: AncillaryStoryLocator;
}

/**
 * Historical wrapper for ancillary fallback issues.
 * @deprecated Successful results carry `AncillaryFieldEvidence`; failures throw `AncillaryStorySafetyError`.
 */
export interface AncillaryFallbackDiagnostics {
  issues: AncillaryStorySafetyIssue[];
}

export type AncillaryFieldInstructionKind = 'PAGE' | 'NUMPAGES' | 'REF' | 'PAGEREF';

export interface AncillarySelectedBindingSummary {
  sectionOrdinal: number;
  kind: 'header' | 'footer';
  role: 'default' | 'first' | 'even';
  relationshipId: string;
  normalizedPartPath: string;
}

export interface AncillaryStorySummary {
  storyKind: 'header' | 'footer' | 'footnote' | 'endnote';
  normalizedPartPath: string;
  entryId?: string;
  selectingBindings?: AncillaryBindingLocator[];
  sourceSide?: 'original' | 'revised';
  provenance?: 'base' | 'imported';
  strictFieldStructure: 'passed';
}

export interface AncillaryFieldRangeEvidence {
  locator: AncillaryFieldLocator;
  instructionKind: AncillaryFieldInstructionKind;
  sourceSide: 'original' | 'revised';
  provenance: 'base' | 'imported';
  canonicalMatch: true;
}

export interface AncillaryFieldEvidence {
  status: 'passed';
  selectedBindings: AncillarySelectedBindingSummary[];
  stories: AncillaryStorySummary[];
  ranges: AncillaryFieldRangeEvidence[];
}

/**
 * Deliberate fallbacks a comparison took. Each still yields a correct
 * redline (Accept gives the revised document, Reject the original), but a
 * coarser one, or one with a part left uncompared.
 */
export type ComparisonDegradationKind =
  /** A paragraph's run-anchor alignment exceeded its cell cap; its run anchors kept text-only identity. */
  | 'runAnchorAlignmentCapped'
  /** A gap was too large to search for paragraph joins and splits. */
  | 'paragraphJoinGapCapped'
  /** The join and split search spent its alignment budget; later candidates were not examined. */
  | 'paragraphJoinBudgetExhausted'
  /** A note definition kept the separate-definition redline instead of an in-place comparison. */
  | 'noteDefinitionFallback'
  /** A header or footer part was left uncompared (it is also listed in unrepresentedChanges). */
  | 'storyPartLeftUncompared'
  /** A nested story the table-topology guard refused was compared again without the guard. */
  | 'tableGuardRetried'
  /** Note reference separation in lifecycle order was refused and rerun without it. */
  | 'noteLifecycleRerun'
  /** A numbering or styles part did not parse; list paragraphs compared without numbering identity. */
  | 'numberingPartUnreadable'
  /** An alignment passed its cell cap; only elements unique to both sides were paired. */
  | 'alignmentCellCapExceeded'
  /** A preference-weighted alignment passed its cell cap; the longest alignment was kept without the preference. */
  | 'alignmentPreferenceCapped'
  /** The statistics alignment of a paragraph passed its cell cap; its counts come from an unweighted alignment. */
  | 'statisticsAlignmentCapped';

export interface ComparisonDegradation {
  kind: ComparisonDegradationKind;
  /** Package path of the story or part the fallback applied to. */
  story: string;
  /** How many times the fallback was taken there. */
  count: number;
}

export interface ComparisonDiagnostics {
  /** Every deliberate fallback, sorted by story then kind; empty for a full comparison. */
  degradations: ComparisonDegradation[];
}

export interface CompareResult {
  /** The resulting DOCX with track changes */
  document: Buffer;
  /** Statistics about the comparison */
  stats: CompareStats;
  /** The sole comparison implementation that constructed this result. */
  engine: 'tagged-tree';
  /**
   * Input differences that the emitted revision markup does not represent.
   * Absent when no supported package-level difference is detected.
   */
  unrepresentedChanges?: UnrepresentedChange[];
  /**
   * Successful structural and canonical evidence for the final assembled
   * ancillary stories. Absence means unavailable evidence, not a pass.
   */
  ancillaryFieldEvidence?: AncillaryFieldEvidence;
  /**
   * The deliberate fallbacks the comparison took. Absent where they could not
   * be recorded (a runtime without an async context); absence is not "none".
   */
  diagnostics?: ComparisonDiagnostics;
}
