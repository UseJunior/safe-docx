/**
 * Declarative document specification for from-scratch DOCX generation.
 *
 * The entire surface is plain data: discriminated unions on `kind`, no Map /
 * Date / class instances, explicit unit suffixes (`...Twips`, `...Pt`) instead
 * of bare numbers. `JSON.parse(JSON.stringify(spec))` is identity over any
 * valid spec, which is what lets a stored recipe (or, later, an MCP payload)
 * compile without translation.
 *
 * The type surface intentionally covers the full feature set of the
 * add-docx-generation change even though emitters land in phases; the
 * compiler rejects any spec feature whose emitter has not shipped yet
 * (see validate-spec.ts) rather than silently ignoring it.
 */

export type DocumentSpec = {
  meta?: DocumentMetaSpec;
  /** Optional partial override for the emitted package theme. */
  theme?: DocumentThemeSpec;
  /**
   * Document-wide run and paragraph defaults (`w:docDefaults`). Every
   * paragraph and run inherits them unless a style or direct formatting
   * overrides them, so a house font, size, and spacing are declared once.
   */
  defaults?: DocumentDefaultsSpec;
  /** Emitted to word/styles.xml. Document defaults + Normal are always emitted. */
  styles?: StyleSpec[];
  /** Emitted to word/numbering.xml when non-empty. */
  numbering?: NumberingSpec[];
  /** At least one section. The final section's properties bind at body level. */
  sections: SectionSpec[];
  options?: {
    /** Default true. When false, drafting notes compile to nothing. */
    includeDraftingNotes?: boolean;
  };
  /**
   * Opt-in compatibility settings written into `w:compat` in
   * word/settings.xml, before the baseline `compatibilityMode` setting.
   * Omitted settings are not written, so a spec without this key compiles to
   * the same bytes as before.
   */
  compatibility?: DocumentCompatibilitySpec;
};

export type DocumentCompatibilitySpec = {
  /**
   * `w:doNotExpandShiftReturn`: a line of a fully justified paragraph that
   * ends in a manual line break (`BreakSpec` of type `line`) is not stretched
   * to the text width, as the last line of the paragraph is not.
   */
  doNotExpandShiftReturn?: boolean;
};

export type DocumentDefaultsSpec = {
  /** Merged over the built-in Calibri 11pt baseline in `w:rPrDefault`. */
  run?: RunProps;
  /** Emitted as `w:pPrDefault`; empty when omitted. */
  paragraph?: StyleSpec['paragraph'];
};

export type DocumentMetaSpec = {
  title?: string;
  /** Written as `dc:creator`. */
  author?: string;
  subject?: string;
  description?: string;
  keywords?: string;
  category?: string;
  /**
   * W3CDTF (ISO 8601) timestamp written as `dcterms:created`, and as
   * `dcterms:modified` unless `modifiedIso` is set. Generation never reads the clock.
   */
  createdIso?: string;
  /** W3CDTF (ISO 8601) timestamp written as `dcterms:modified` in place of `createdIso`. */
  modifiedIso?: string;
  /** Written as `cp:lastModifiedBy`; absent, the element is not written. */
  lastModifiedBy?: string;
  /**
   * `Application` in docProps/app.xml. Absent, it is `safe-docx` (the bytes
   * of earlier releases); null leaves the element out.
   */
  application?: string | null;
};

export const THEME_COLOR_SLOTS = [
  'text1',
  'background1',
  'text2',
  'background2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hyperlink',
  'followedHyperlink',
] as const;

export type ThemeColorSlot = (typeof THEME_COLOR_SLOTS)[number];

export type DocumentThemeSpec = {
  /** Partial slot overrides; values are six-digit hex without '#'. */
  colors?: Partial<Record<ThemeColorSlot, string>>;
  /** Optional major (headings) and minor (body) latin typefaces. */
  fonts?: { major?: string; minor?: string };
};

export type SectionSpec = {
  page?: {
    /** Defaults to US Letter (12240 × 15840). */
    sizeTwips?: { w: number; h: number };
    orientation?: 'portrait' | 'landscape';
    marginsTwips?: {
      top?: number;
      right?: number;
      bottom?: number;
      left?: number;
      header?: number;
      footer?: number;
      gutter?: number;
    };
  };
  /** Section-break type for non-final sections (w:type). */
  breakType?: 'nextPage' | 'continuous' | 'oddPage' | 'evenPage';
  /**
   * Where a non-final section's w:sectPr binds. 'ownParagraph' (default) adds
   * a dedicated empty break paragraph with zero before/after spacing, a tiny
   * exact line, and a 1 pt paragraph mark so body defaults do not add a blank line.
   * 'lastParagraph' puts the w:sectPr on the section's final paragraph, so the
   * break adds no dedicated empty paragraph. Pagination still follows the
   * break type and paragraph settings (an oddPage break may still need a
   * blank page). The section must then end with a paragraph. Ignored on the final section,
   * whose properties always bind at body level.
   */
  breakPlacement?: 'ownParagraph' | 'lastParagraph';
  pageNumbering?: {
    start?: number;
    format?: 'decimal' | 'lowerRoman' | 'upperRoman' | 'lowerLetter' | 'upperLetter';
  };
  /** Auto-implied when headers.first or footers.first is present. */
  titlePg?: boolean;
  headers?: HeaderFooterSet;
  footers?: HeaderFooterSet;
  blocks: BlockSpec[];
};

export type HeaderFooterSet = {
  default?: HeaderFooterSpec;
  first?: HeaderFooterSpec;
  even?: HeaderFooterSpec;
};

export type HeaderFooterSpec = { blocks: BlockSpec[] };

export type BlockSpec = ParagraphSpec | TableSpec;

export type ParagraphSpec = {
  kind: 'paragraph';
  /** Must resolve to a declared style (or the implicit Normal). */
  styleId?: string;
  /** Paragraph-level border edges emitted as w:pBdr. */
  borders?: ParagraphBorders;
  alignment?: 'left' | 'center' | 'right' | 'justify';
  spacing?: {
    beforeTwips?: number;
    afterTwips?: number;
    lineTwips?: number;
    lineRule?: 'auto' | 'exact' | 'atLeast';
  };
  indent?: {
    leftTwips?: number;
    rightTwips?: number;
    firstLineTwips?: number;
    hangingTwips?: number;
  };
  /** Must resolve to a declared numbering definition. */
  list?: { numId: string; ilvl: number };
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  /** Keep every line of this paragraph on one page (w:keepLines). */
  keepLines?: boolean;
  tabs?: TabStopSpec[];
  /**
   * Bookmark name for this paragraph: a `w:bookmarkStart`/`w:bookmarkEnd`
   * pair around its content, which a {@link CrossReferenceSpec} names. Word's
   * Bookmark dialog rules apply: at most 40 characters, a letter first, then
   * only letters, digits and underscores (`bookmarkNameForSlug` maps a
   * kebab-case id to one). Names are unique in the document, compared without
   * regard to case. Body story only, table cells included.
   *
   * The bookmark encloses every run of the paragraph and stops before its
   * paragraph mark: the extent Word gives a heading's own bookmark (Word's
   * Insert > Cross-reference to that heading's text reuses it). What a Word
   * user's edit does to it, measured in Word 16.114 (#1259): text typed at
   * the start of the paragraph, or inside it, stays inside the bookmark, so
   * a text reference follows it. Text typed at the very end of the
   * paragraph lands after the bookmark, and so does a word typed over the
   * paragraph's last word, so a text reference keeps showing the old text
   * (or loses the replaced word). Selecting the whole text and typing over it deletes the
   * bookmark, and every reference to it then shows "Error! Reference source
   * not found." when fields update. Ending the bookmark after the paragraph
   * mark would not help: a text reference would then carry the mark and
   * restyle its own paragraph (§ 17.16.5.51).
   */
  bookmark?: string;
  /**
   * Marks this paragraph as part of a table of contents: a TOC field whose
   * cached result is the paragraphs from the one that `opens` it to the one
   * that `closes` it (the same paragraph for a one-entry table), as Word
   * writes a table of contents. See {@link TableOfContentsFieldSpec}.
   */
  tableOfContents?: { opens?: TableOfContentsFieldSpec; closes?: true };
  /**
   * A hidden bookmark that a page-numbered table of contents' page reference
   * ({@link PageReferenceSpec}) names: `_Toc` followed by one to nine digits,
   * the name Word gives the bookmarks of its own tables of contents. It
   * encloses the same extent as `bookmark` (every run but the TC entries)
   * and sits outside it, so the page it gives is the page where the
   * paragraph starts. Names are unique in the document, compared without
   * regard to case, among both kinds of bookmark. Body story only, table
   * cells included; not on a table-of-contents paragraph.
   */
  tableOfContentsBookmark?: string;
  runs: InlineSpec[];
  /** Drafting-note annotation anchored to this paragraph (separable layer). */
  note?: DraftingNoteSpec;
};

export type InlineSpec = RunSpec | FieldSpec | TabSpec | BreakSpec | FootnoteSpec | CrossReferenceSpec | TableOfContentsEntrySpec | PageReferenceSpec | CommentRangeSpec;

/**
 * One edge of a span-level drafting note: a comment whose range is the
 * inlines between a `start` and the `end` with the same `key`, in the same
 * body paragraph (table cells included). The start carries the notes: each
 * becomes one comment over that range, its `w:commentRangeStart` written at
 * the start, its `w:commentRangeEnd` and its `w:commentReference` run at the
 * end. Comment ids come from the same sequence as paragraph-level drafting
 * notes and bookmarks. With drafting notes disabled both edges write nothing.
 * Either edge shows no text.
 */
export type CommentRangeSpec = {
  kind: 'commentRange';
  edge: 'start' | 'end';
  /** Pairs a start with its end; unique among the paragraph's ranges. */
  key: string;
  /** On the start edge only: the notes over the range, at least one. */
  notes?: DraftingNoteSpec[];
};

/**
 * A table of contents: a TOC field built from TC entries
 * ({@link TableOfContentsEntrySpec}) of levels `levels.from` to
 * `levels.to`, written as `TOC \f \l "from-to" \n` (no page numbers) or,
 * with `pageNumbers`, as `TOC \f \l "from-to"`. The field's cached result
 * is the text of the paragraphs it spans, which the caller writes as the
 * entries Word lists when it updates the field: one paragraph per TC entry
 * in document order, its text the entry's text, in the `TOC n` style of its
 * level. Without page numbers the result depends on no page layout, so the
 * cached result can equal what Word shows after a field update. With page
 * numbers each entry paragraph ends in a tab and a page reference
 * ({@link PageReferenceSpec}) whose cached result the caller measures from
 * a rendered layout (or leaves empty for the reader to update).
 *
 * The paragraphs of a table of contents are consecutive top-level body
 * paragraphs of one section, carry text runs and tabs only (and page
 * references, with `pageNumbers`), and have no bookmark, list or drafting
 * note.
 */
export type TableOfContentsFieldSpec = { levels: { from: number; to: number }; pageNumbers?: true };

/**
 * The page number of a paragraph's `tableOfContentsBookmark`: a PAGEREF
 * field (`PAGEREF <bookmark> \h`), whose cached result is `cachedResult`.
 * Generation cannot lay out pages, so the caller supplies the number a
 * reader shows (the page number in the numerals of the section the
 * bookmark falls in), or the empty string, which leaves the result empty
 * until the reader updates fields. Allowed only in a table of contents
 * opened with `pageNumbers`. The cached result holds letters and digits
 * only.
 */
export type PageReferenceSpec = { kind: 'pageReference'; bookmark: string; cachedResult: string };

/**
 * A table-of-contents entry: a TC field (`TC "text" \l level`) that shows
 * nothing and that a TOC field built with `\f` lists as `text` at `level`
 * (1 to 9). TC entries follow every other inline of their paragraph, so they
 * sit after the paragraph's bookmark and a text cross-reference to it does
 * not copy them. The text is one line with no double quote or backslash.
 */
export type TableOfContentsEntrySpec = { kind: 'tableOfContentsEntry'; text: string; level: number };

/**
 * The fixed set of text-highlight values (CT_HighlightColor). Single source of
 * truth: the {@link HighlightColor} union is derived from this array, and
 * validation reuses it as a runtime whitelist so JSON/JS callers cannot author
 * an out-of-enum `w:highlight`.
 */
export const HIGHLIGHT_COLORS = [
  'yellow',
  'green',
  'cyan',
  'magenta',
  'blue',
  'red',
  'darkBlue',
  'darkCyan',
  'darkGreen',
  'darkMagenta',
  'darkRed',
  'darkYellow',
  'darkGray',
  'lightGray',
  'black',
  'white',
  'none',
] as const;

export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/** Run-level formatting shared by text runs, fields, and style definitions. */
export type RunProps = {
  bold?: boolean;
  italic?: boolean;
  underline?: 'single' | 'double' | 'none';
  /** Six-digit hex without '#', e.g. 'FF0000'. */
  colorHex?: string;
  /** Theme color slot emitted as w:color/@w:themeColor. */
  themeColor?: ThemeColorSlot;
  /** Two-digit hex tint emitted as w:color/@w:themeTint. */
  themeTint?: string;
  /** Two-digit hex shade emitted as w:color/@w:themeShade. */
  themeShade?: string;
  /** Fixed text highlight color; arbitrary run fill belongs to run shading. */
  highlight?: HighlightColor;
  /** Applied to ascii + hAnsi + eastAsia + cs so all script ranges agree. */
  font?: string;
  sizePt?: number;
  /** Horizontal character width as an integer percentage. */
  characterScalePercent?: number;
  caps?: boolean;
  smallCaps?: boolean;
};

/**
 * A text run. `characterStyleId` names a declared character style
 * (`StyleSpec.type: 'character'`), written as the run's `w:rStyle`, beneath
 * its direct formatting.
 */
export type RunSpec = { kind: 'text'; text: string; characterStyleId?: string } & RunProps;

export type FieldSpec = {
  kind: 'field';
  field: 'PAGE' | 'NUMPAGES';
  /**
   * Cached field result text, required so readers display a value without
   * recomputation prompts. The no-recovery-dialog guarantee is
   * unrepresentable-by-omission.
   */
  cachedResult: string;
} & RunProps;

/**
 * A cross-reference to a bookmarked paragraph: a REF field that Word
 * recomputes when fields are updated and that Ctrl-click follows to the
 * target. It shows one of two things ({@link CrossReferenceShow}):
 *
 * - `show: 'number'` (the default): the target's list number, as
 *   `REF <bookmark> \w \h` (`\n` for `number: 'paragraph'`, `\r` for
 *   `number: 'relative'`). The cached result is the number Word shows after
 *   updating fields: `fullContext` gives the number with its context
 *   ("Section 2.06(b)", "2(b)"), `paragraph` the target's own level text
 *   ("(b)"), each less a trailing period. `relative` gives the full number
 *   less the leading levels the target shares with where the reference
 *   sits: the last paragraph of the target's list at or before the
 *   reference's paragraph ("(ii)" from inside "Section 2.06(b)(i)",
 *   "(b)(ii)" from "Section 2.06(a)", "Section 2.06(b)(ii)" from "Section
 *   2.07"), and the full number in a footnote. The target must be a numbered
 *   paragraph whose number depends only on levels the list has used;
 *   otherwise generation fails. A level shown at its start value (a clause
 *   directly under an Article) is compared at that value: "(a)" from the
 *   Article's next clause. A relative reference in a footnote is refused
 *   when a footnote paragraph is numbered by its target's list: Word then
 *   counts from the footnotes' own paragraphs of that list, which is not
 *   modelled. `bare` (`\w \t`) gives the full-context number without the
 *   words of its level texts ("1.01" for "Section 1.01", "1.02(b)(iii)" for
 *   "Section 1.02(b)(iii)", "II" for "ARTICLE II"), so a writer can put one
 *   word before several numbers ("Sections 1.01 and 1.02"); a level text with
 *   other literal characters, or a number in a word or ordinal format, is
 *   refused. This cached result follows § 17.16.5.51's definition of `\t`
 *   ("suppress non-delimiter and non-numerical text"); Word's after-update
 *   result is not yet measured. LibreOffice ignores `\t` and shows the
 *   full-context number.
 * - `show: 'text'`: the target's bookmarked text, as `REF <bookmark> \h`
 *   with no number switch, the instruction Word's Insert > Cross-reference
 *   writes for "Bookmark text". The cached result is a copy of the target
 *   paragraph's text runs, each with its own formatting, which is what Word
 *   writes when it updates the field. The list label is not part of it, nor
 *   is a footnote reference mark, so a reference to "Section 1.01 Purchase
 *   Price." shows "Purchase Price.". `number` does not apply, and the
 *   reference carries no run formatting of its own (Word would replace it
 *   with the target's). The target paragraph may hold text runs and
 *   footnote references only, and its text may not be blank.
 *
 * Allowed in the body story (table cells included) and in footnotes; not in
 * headers or footers.
 */
export type CrossReferenceSpec = {
  kind: 'crossReference';
  /** The `bookmark` of a body paragraph. */
  bookmark: string;
  /** Defaults to 'number'. */
  show?: CrossReferenceShow;
  /** For `show: 'number'`: defaults to 'fullContext' (`\w`); 'paragraph' is `\n`, 'relative' is `\r`, 'bare' is `\w \t`. */
  number?: CrossReferenceNumber;
  /**
   * For `show: 'number'`: a declared character style, written as `w:rStyle`
   * on every run of the field (begin, instruction, separator, result, end),
   * like its direct formatting. A reader that rebuilds the result on a field
   * update takes its formatting from the field's own runs, so the style stays
   * on the new result (LibreOffice anchors the field at its begin run).
   * A text reference takes none, as it takes no run formatting.
   */
  characterStyleId?: string;
} & RunProps;

/**
 * What a cross-reference shows; see {@link CrossReferenceSpec}. Each value is
 * one REF instruction shape, so a reader can tell them apart: a number switch
 * (`\w`, `\n`, `\r`, `\w \t`) for 'number', none for 'text'.
 */
export const CROSS_REFERENCE_SHOWS = ['number', 'text'] as const;

export type CrossReferenceShow = (typeof CROSS_REFERENCE_SHOWS)[number];

/** The number a number cross-reference shows; see {@link CrossReferenceSpec}. */
export const CROSS_REFERENCE_NUMBERS = ['fullContext', 'paragraph', 'relative', 'bare'] as const;

export type CrossReferenceNumber = (typeof CROSS_REFERENCE_NUMBERS)[number];

/**
 * A tab run (`w:r/w:tab`), with the run formatting and character style of the
 * text it sits in, as Word writes a TAB typed in bold or underlined text: an
 * underline then runs across the tab's gap.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
 */
export type TabSpec = { kind: 'tab'; characterStyleId?: string } & RunProps;

export type BreakSpec = { kind: 'break'; breakType?: 'line' | 'page' };

/**
 * A footnote: a reference mark at this point of the paragraph and a note body
 * at the foot of the page. Word numbers notes 1, 2, 3, … in document order;
 * the compiler assigns the note ids. The reference mark is a run in the
 * FootnoteReference character style, and each body paragraph without a
 * `styleId` takes the FootnoteText paragraph style. Both styles are emitted
 * when the document has a footnote and does not declare them itself.
 *
 * Footnotes are allowed only in the body story (table cells included): not in
 * headers or footers, and not inside another footnote. Body paragraphs may not
 * carry a drafting note, `pageBreakBefore`, or a page break.
 */
export type FootnoteSpec = {
  kind: 'footnote';
  /** The note's paragraphs, at least one. */
  blocks: ParagraphSpec[];
  /**
   * What follows the note's number at the start of its first paragraph
   * ({@link FOOTNOTE_NUMBER_SEPARATORS}): a single-space run (`'space'`, the
   * default, the shape Word and `add_footnote` write), a run holding one
   * `w:tab` (`'tab'`), or nothing (`'none'`).
   */
  numberSeparator?: FootnoteNumberSeparator;
};

/**
 * What a footnote's first paragraph holds between its `w:footnoteRef` mark and
 * its text. Single source of truth: the {@link FootnoteNumberSeparator} union
 * is derived from this array, and validation reuses it as a runtime whitelist.
 */
export const FOOTNOTE_NUMBER_SEPARATORS = ['space', 'tab', 'none'] as const;

export type FootnoteNumberSeparator = (typeof FOOTNOTE_NUMBER_SEPARATORS)[number];

export type TableSpec = {
  kind: 'table';
  /** Defaults to 'fixed'. */
  layout?: 'fixed' | 'autofit';
  /** Defines w:tblGrid; the sum drives w:tblW. */
  columnWidthsTwips: number[];
  borders?: TableBorders;
  rows: TableRowSpec[];
};

export type BorderSpec = {
  style: 'single' | 'double' | 'none';
  sizeEighthPt?: number;
  colorHex?: string;
};

export type ParagraphBorders = {
  top?: BorderSpec;
  bottom?: BorderSpec;
  left?: BorderSpec;
  right?: BorderSpec;
  between?: BorderSpec;
};

export type TableBorders = {
  top?: BorderSpec;
  bottom?: BorderSpec;
  left?: BorderSpec;
  right?: BorderSpec;
  insideH?: BorderSpec;
  insideV?: BorderSpec;
};

export type TableRowSpec = {
  heightTwips?: number;
  heightRule?: 'atLeast' | 'exact';
  /** Marks the row as a repeating header row (w:tblHeader). */
  header?: boolean;
  cells: TableCellSpec[];
};

export type TableCellSpec = {
  widthTwips?: number;
  gridSpan?: number;
  vMerge?: 'restart' | 'continue';
  borders?: TableBorders;
  shadingHex?: string;
  themeFill?: ThemeColorSlot;
  themeFillTint?: string;
  themeFillShade?: string;
  vAlign?: 'top' | 'center' | 'bottom';
  marginsTwips?: { top?: number; right?: number; bottom?: number; left?: number };
  blocks: BlockSpec[];
};

export type StyleSpec = {
  styleId: string;
  name: string;
  type: 'paragraph' | 'character';
  basedOn?: string;
  next?: string;
  paragraph?: Omit<ParagraphSpec, 'kind' | 'runs' | 'list' | 'note' | 'styleId' | 'bookmark'>;
  run?: RunProps;
};

/**
 * The level-justification values we author for `w:lvlJc` — the transitional
 * ST_Jc subset (`left`/`center`/`right`) the numbering generator emits, not the
 * full CT_Jc value space. Single source of truth: the
 * {@link NumberingLevelJustification} union is derived from this array, and
 * validation reuses it as a runtime whitelist so JSON/JS callers cannot author
 * an out-of-enum `w:lvlJc`.
 */
export const NUMBERING_LEVEL_JUSTIFICATIONS = ['left', 'center', 'right'] as const;

export type NumberingLevelJustification = (typeof NUMBERING_LEVEL_JUSTIFICATIONS)[number];

/**
 * The level number formats we author for `w:numFmt` — the ST_NumberFormat
 * subset the numbering generator emits. Single source of truth: the
 * {@link NumberingLevelFormat} union is derived from this array, and
 * validation reuses it as a runtime whitelist. `decimalZero` pads one through
 * nine with a leading zero (`01`, `02`, … `10`), the format of the "Section
 * 1.01" level in US legal outlines.
 */
export const NUMBERING_LEVEL_FORMATS = [
  'decimal',
  'decimalZero',
  'lowerLetter',
  'upperLetter',
  'lowerRoman',
  'upperRoman',
  'bullet',
  'none',
] as const;

export type NumberingLevelFormat = (typeof NUMBERING_LEVEL_FORMATS)[number];

/**
 * A tab stop, as authored on a paragraph, a style, or a numbering level:
 * `w:tab` with its position, alignment (a subset of ST_TabJc) and leader (a
 * subset of ST_TabTlc).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.37
 */
export type TabStopSpec = {
  posTwips: number;
  align: 'left' | 'center' | 'right' | 'decimal';
  leader?: 'none' | 'dot' | 'hyphen' | 'underscore';
};

/** One level (`w:lvl`) of an abstract numbering definition. */
export type NumberingLevelSpec = {
  ilvl: number;
  start?: number;
  numFmt: NumberingLevelFormat;
  /**
   * One-based restart threshold (`w:lvlRestart`): this level restarts only
   * when level `lvlRestart` (one-based, so `1` is `ilvl` 0) or an earlier
   * level is used; `0` never restarts it. Omitted, the level restarts after
   * any earlier level, which is already what "(a) restarts in each Section"
   * needs. Must be `0` or below `ilvl`: the value `ilvl` names the previous
   * level (the default), and Word drops the level's numbering when it is
   * written explicitly. LibreOffice (26.2) ignores `w:lvlRestart` and always
   * applies the default, so a non-default threshold renders differently there.
   */
  lvlRestart?: number;
  /**
   * Paragraph style linked to this level (`w:pStyle`), e.g. `Heading2` for
   * the "Section 1.01" level. Must name a declared paragraph style, and each
   * style links to at most one level. The compiler also emits the reverse
   * link — a `w:numPr` naming this definition's default instance and this
   * level — in the style's `w:pPr`, so a paragraph that only sets
   * `styleId` is numbered at this level.
   */
  pStyle?: string;
  /**
   * Legal numbering (`w:isLgl`): every level placeholder in `lvlText` shows
   * as an Arabic numeral, so `'Section %1.%2'` under an `upperRoman` article
   * level prints "Section 2.01", not "Section II.01".
   */
  isLgl?: boolean;
  /** Level text pattern, e.g. '%1.' or '%1.%2' or a bullet glyph. */
  lvlText: string;
  suff?: 'tab' | 'space' | 'nothing';
  /**
   * Level number justification against the text indent (`w:lvlJc`); defaults
   * to `left`. `right` aligns labels of differing widths on their right edge.
   */
  lvlJc?: NumberingLevelJustification;
  /**
   * Level indentation (`w:pPr/w:ind`). `firstLine` and `hanging` are
   * mutually exclusive: `{ left: 0, firstLine: 720 }` puts the label at
   * 0.5" and wraps lines back to the margin.
   */
  indentTwips?: { left?: number; hanging?: number; firstLine?: number };
  /**
   * Level tab stops (`w:pPr/w:tabs`). With `suff: 'tab'` (the default) the
   * text after the label starts at the first stop past the label, e.g. a
   * left stop at 1440 puts the text at 1".
   */
  tabs?: TabStopSpec[];
  runProps?: RunProps;
};

/**
 * Per-level override inside a numbering instance (`w:lvlOverride`). Only
 * `startOverride` is supported: the level restarts at that value when a
 * paragraph first uses the instance.
 */
export type NumberingLevelOverrideSpec = {
  ilvl: number;
  startOverride: number;
};

/**
 * An additional numbering instance (`w:num`) of a definition's abstract
 * numbering. Paragraphs reference it through `list.numId` exactly like the
 * definition's own handle.
 *
 * Every instance of one definition shares a single running sequence in Word
 * and LibreOffice: an instance's `startOverride` restarts that sequence at
 * the given value the first time a paragraph uses the instance, and later
 * paragraphs on any instance of the definition continue from there. So an
 * instance is the way to restart a list ("1, 2" then "1, 2" again), not to
 * interleave two lists that count separately. Each additional instance needs
 * at least one level override; without one it would simply continue the
 * shared sequence, exactly like the definition's own handle.
 */
export type NumberingInstanceSpec = {
  /** Spec-level handle, unique across every definition and instance handle. */
  numId: string;
  levelOverrides: NumberingLevelOverrideSpec[];
};

export type NumberingSpec = {
  /**
   * Spec-level handle of the definition's default instance; the compiler
   * assigns numeric w:numId / abstractNumId. Default instances take numeric
   * ids 1..N in declaration order; additional `instances` follow from N+1.
   * Numeric ids are compile-local: reference lists by these string handles.
   */
  numId: string;
  levels: NumberingLevelSpec[];
  /**
   * Additional instances of the same abstract definition, each restarting
   * the definition's shared sequence (e.g. a second list that starts again
   * at 1). Emitted after every default instance, in declaration order.
   */
  instances?: NumberingInstanceSpec[];
};

export type DraftingNoteSpec = {
  text: string;
  author?: string;
  /** ISO-8601; comment metadata is deterministic, never wall-clock. */
  dateIso?: string;
};
