import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { bookmarkNameForSlug, type CrossReferenceNumber, type DraftingNoteSpec, type InlineSpec, type NumberingSpec, type ParagraphSpec, type TableBorders, type TableSpec } from '@usejunior/docx-core';
import type { BlockTagPlugin, InlineStyle, InlineTagPlugin, RenderApi, Theme } from '../markdocx/engine.js';
import {
  CREATION_STYLE,
  SIGNATURE_LINE,
  crossReferenceStyleId,
  footnoteFormatting,
  headingLabelLayout,
  headingLabelRunProps,
  headingLevelFormatting,
  paragraphStyleId,
  tabStopSpecs,
  textWidthTwips,
  titleHeadingStyleId,
  twipsFromIn,
  twipsFromPt,
  type CreationProfile,
  type HeadingFormatLevel,
} from './profile.js';
import { runInKeepsWithNext } from './keep-next-rules.js';
import { CreationListNumbering, type HeadingNumberScheme, type RunInLevel } from './list-numbering.js';
import { CROSS_REFERENCE_STAND_IN, RUN_IN_HEADING_END } from './run-in-headings.js';
import { RUN_IN_TOC_LEVEL, crossReferenceLead, paragraphLayoutValue, parseParagraphLayoutTabs, type ParagraphLayoutAlignment, type TableBordersValue } from './validate.js';

type TextRun = Extract<InlineSpec, { kind: 'text' }>;
type TableOfContentsEntryRun = Extract<InlineSpec, { kind: 'tableOfContentsEntry' }>;

/** The generation number form of each `{% xref number="…" %}` value (`XREF_NUMBERS`). */
const XREF_NUMBER_FORMS: Readonly<Record<string, CrossReferenceNumber>> = { full: 'fullContext', paragraph: 'paragraph', relative: 'relative', bare: 'bare' };

/** Merge adjacent text runs with identical formatting. */
function coalesce(runs: InlineSpec[]): InlineSpec[] {
  const out: InlineSpec[] = [];
  for (const run of runs) {
    const previous = out.at(-1);
    if (run.kind === 'text' && previous?.kind === 'text'
      // An explicit bold or italic off (an `emphasisFormats` key set to false, #1801) is kept apart from none: it
      // turns off what a heading style sets.
      && previous.bold === run.bold
      && previous.italic === run.italic
      && previous.underline === run.underline
      && Boolean(previous.smallCaps) === Boolean(run.smallCaps)
      && previous.highlight === run.highlight
      && previous.colorHex === run.colorHex
      && previous.sizePt === run.sizePt
      && previous.characterScalePercent === run.characterScalePercent
      && previous.characterStyleId === run.characterStyleId) {
      previous.text += run.text;
      continue;
    }
    out.push(run.kind === 'text' ? { ...run } : run);
  }
  return out;
}

function textRun(text: string, style: InlineStyle, highlighted: boolean): TextRun {
  return {
    kind: 'text',
    text,
    ...(style.bold !== undefined ? { bold: style.bold } : {}),
    ...(style.italic !== undefined ? { italic: style.italic } : {}),
    ...(style.underline ? { underline: style.underline } : {}),
    ...(style.smallCaps ? { smallCaps: true } : {}),
    ...(highlighted ? { highlight: 'yellow' as const } : {}),
  };
}

/**
 * The house theme for created documents, implementing the engine's Theme seam.
 *
 * Fill-ins: every character from a '[' to its matching ']' is highlighted,
 * nesting allowed and depth carried across bold/italic text nodes within one
 * paragraph. The validator has already proved every paragraph balanced, so
 * the depth simply resets when a paragraph is built. `{% literal %}` and
 * legends switch highlighting off.
 */
export class CreationTheme implements Theme {
  private readonly lists: CreationListNumbering;
  /** Numbering definitions the rendered lists and numbered headings use, for `DocumentSpec.numbering`. */
  get numbering(): readonly NumberingSpec[] {
    return this.lists.definitions;
  }
  /** Numbering instance for the top-level list being rendered, and the level its top items take. */
  private currentList: { numId: string; ilvl: number } | null = null;
  private depth = 0;
  private literalDepth = 0;
  private highlightOff = 0;
  private fillDepth = 0;
  /** The `#` headings rendered so far. */
  private titleHeadings = 0;

  /**
   * @param fillIns 'markup' (default): only {% fill %} content is highlighted
   * and bare brackets are literal. 'brackets': the v0.24 behaviour, where every
   * […] is highlighted.
   * @param headingNumbers frontmatter `heading-numbers`: how `##` and `###`
   * headings are numbered, or undefined for unnumbered headings.
   */
  constructor(readonly profile: CreationProfile, readonly fillIns: 'markup' | 'brackets' = 'markup', headingNumbers?: HeadingNumberScheme) {
    const label1 = headingLabelRunProps(profile, '1');
    const label2 = headingLabelRunProps(profile, '2');
    const layout1 = headingLabelLayout(profile, '1');
    const layout2 = headingLabelLayout(profile, '2');
    this.lists = new CreationListNumbering(
      headingNumbers,
      { ...(label1 ? { 1: label1 } : {}), ...(label2 ? { 2: label2 } : {}) },
      { ...(layout1 ? { 1: layout1 } : {}), ...(layout2 ? { 2: layout2 } : {}) },
    );
  }

  /**
   * Whether the document has a table of contents: headings and run-in
   * articles and sections then carry a TC entry each. Set before rendering.
   */
  tableOfContents = false;
  /**
   * TC entries whose text the lowering prefixes with their paragraph's
   * number once every paragraph is placed ("Section 2.04 Remedies", "2.01
   * Engagement"): the entries of numbered headings and run-in paragraphs.
   */
  readonly numberedEntries = new Set<TableOfContentsEntryRun>();

  private paragraph(styleId: string, runs: InlineSpec[], overrides: Partial<Omit<ParagraphSpec, 'kind' | 'runs'>> = {}): ParagraphSpec {
    this.depth = 0;
    // TC entries trail every other run of their paragraph (docx-core writes them after its bookmark).
    const merged = coalesce(runs);
    const ordered = [...merged.filter((run) => run.kind !== 'tableOfContentsEntry'), ...merged.filter((run) => run.kind === 'tableOfContentsEntry')];
    return { kind: 'paragraph', styleId, runs: ordered, ...overrides };
  }

  /** A TC entry for a heading's text at `level`, when the document has a table of contents; `numbered` entries get their paragraph's number. */
  private headingEntry(runs: InlineSpec[], level: number, numbered: boolean): InlineSpec[] {
    if (!this.tableOfContents) return [];
    const text = runs.map((run) => (run.kind === 'text' ? run.text : '')).join('').trim();
    const entry: TableOfContentsEntryRun = { kind: 'tableOfContentsEntry', text, level };
    if (numbered) this.numberedEntries.add(entry);
    return [entry];
  }

  /**
   * A `{% run-in-paragraph %}`: a body paragraph numbered at its level of
   * the run-in definition, its heading run in after the number (bold for an
   * article, underlined below it) and ended with a period unless it ends in
   * punctuation, then a space and the body text. An article keeps with the
   * next paragraph. Run-in articles and sections list in a table of
   * contents as their number and heading ("2.01 Engagement").
   */
  runInParagraph(level: RunInLevel, headingRuns: InlineSpec[], bodyRuns: InlineSpec[]): ParagraphSpec {
    const list = this.lists.placeRunIn(level);
    const headingText = headingRuns.map((run) => (run.kind === 'text' ? run.text : '')).join('');
    const style = level === 'article' ? { bold: true as const } : { underline: 'single' as const };
    const styled = headingRuns.map((run) => (run.kind === 'text' ? { ...run, ...style } : run));
    const close = headingRuns.length > 0 && !RUN_IN_HEADING_END.test(headingText.trimEnd()) ? [textRun('.', {}, false)] : [];
    const tocLevel = RUN_IN_TOC_LEVEL[level];
    const entry = tocLevel === undefined ? [] : this.headingEntry(headingRuns, tocLevel, true);
    const space = headingRuns.length > 0 && bodyRuns.length > 0 ? [textRun(' ', {}, false)] : [];
    return this.paragraph(CREATION_STYLE.body, [...styled, ...close, ...space, ...bodyRuns, ...entry], { list, ...(runInKeepsWithNext(level) ? { keepNext: true } : {}) });
  }

  bodyParagraph(runs: InlineSpec[], overrides: Partial<Omit<ParagraphSpec, 'kind' | 'runs'>> = {}): ParagraphSpec {
    if (overrides.list) {
      // List items: the numbering level carries the indent; keep the house spacing (no direct override).
      const { spacing: _spacing, ...rest } = overrides;
      void _spacing;
      return this.paragraph(CREATION_STYLE.list, runs, rest);
    }
    return this.paragraph(CREATION_STYLE.body, runs, overrides);
  }

  /**
   * A `#` heading: the first of the source is the document title, in Title;
   * each later one is in Unnumbered Heading when the style profile sets
   * `headingFormats.unnumbered` (#1796), and in Title otherwise. Never
   * numbered. The lowering renders the top-level blocks in reading order,
   * and a `#` heading is only ever one of them.
   */
  titleHeadingParagraph(runs: InlineSpec[]): ParagraphSpec {
    return this.paragraph(titleHeadingStyleId(this.profile, this.titleHeadings++), runs);
  }

  /** A `##` heading; with heading numbering, its style numbers it ("ARTICLE I"). */
  sectionHeadingParagraph(runs: InlineSpec[]): ParagraphSpec {
    this.lists.placeHeading();
    const numbered = this.lists.headingNumId !== undefined;
    return this.paragraph(CREATION_STYLE.heading1, [...this.labelBreak('1', numbered), ...runs, ...this.headingEntry(runs, 1, numbered)]);
  }

  /** A `###` heading; with heading numbering, its style numbers it ("Section 1.01"). */
  subHeadingParagraph(runs: InlineSpec[]): ParagraphSpec {
    this.lists.placeHeading();
    const numbered = this.lists.headingNumId !== undefined;
    return this.paragraph(CREATION_STYLE.heading2, [...this.labelBreak('2', numbered), ...runs, ...this.headingEntry(runs, 2, numbered)]);
  }

  /**
   * The line break that starts a numbered heading paragraph at a level whose
   * label stands on its own line (`labelBreak: "line"`, #1783): the
   * numbering level's suffix is nothing, so the break follows the label
   * directly and the heading text starts on the next line. Nothing for an
   * unnumbered heading, which has no label to break after. The TC entry is
   * built from the text runs, so it carries no break.
   *
   * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
   */
  private labelBreak(level: HeadingFormatLevel, numbered: boolean): InlineSpec[] {
    return numbered && headingLevelFormatting(this.profile, level).labelBreak ? [{ kind: 'break', breakType: 'line' }] : [];
  }

  /**
   * Run a heading in to the paragraph after it (#1782): `heading` (a `##` or
   * `###` paragraph at `level` of `headingFormats`) takes the heading text,
   * a period unless it ends in punctuation, a space and every run of `body`,
   * in that order, and keeps its style, so its live number, bookmark and TC
   * entry stay. The period, the space and the body's runs switch off each
   * run flag the heading style turns on (bold, italic, capitals, underline)
   * that they do not set themselves, so the body reads as body text. The
   * paragraph is not kept with the next one, as the heading style's would be.
   *
   * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.15
   * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.40
   */
  joinRunInHeading(heading: ParagraphSpec, body: ParagraphSpec, level: HeadingFormatLevel): void {
    const { text: styled } = headingLevelFormatting(this.profile, level);
    const off = {
      ...(styled.bold ? { bold: false } : {}),
      ...(styled.italic ? { italic: false } : {}),
      ...(styled.caps ? { caps: false } : {}),
      ...(styled.underline ? { underline: 'none' as const } : {}),
    };
    // The profile's cross-reference style underlines its runs itself; a direct underline off would hide that.
    const referenceStyle = this.profile.crossReference?.underline === 'single' ? crossReferenceStyleId(this.profile) : undefined;
    const plain = (run: InlineSpec): InlineSpec => {
      // A text cross-reference takes no formatting of its own (Word writes its target's), nor do breaks, notes and markers.
      if (!(run.kind === 'text' || run.kind === 'field' || run.kind === 'tab' || (run.kind === 'crossReference' && run.show !== 'text'))) return run;
      const out: Record<string, unknown> = { ...run };
      for (const [flag, value] of Object.entries(off)) {
        if (flag === 'underline' && referenceStyle !== undefined && out.characterStyleId === referenceStyle) continue;
        if (out[flag] === undefined) out[flag] = value;
      }
      return out as InlineSpec;
    };
    const own = (runs: readonly InlineSpec[]) => runs.filter((run) => run.kind !== 'tableOfContentsEntry');
    const entries = (runs: readonly InlineSpec[]) => runs.filter((run) => run.kind === 'tableOfContentsEntry');
    // What the heading shows at its end: a cross-reference counts as text without punctuation (a number never ends in it).
    const headingText = own(heading.runs).map((run) => (run.kind === 'text' ? run.text : run.kind === 'crossReference' ? CROSS_REFERENCE_STAND_IN : '')).join('');
    const close = RUN_IN_HEADING_END.test(headingText.trimEnd()) ? [] : [plain(textRun('.', {}, false))];
    heading.runs = [
      ...own(heading.runs),
      ...close,
      plain(textRun(' ', {}, false)),
      ...own(body.runs).map(plain),
      // TC entries trail every other run of their paragraph.
      ...entries(heading.runs),
      ...entries(body.runs),
    ];
    heading.keepNext = false;
  }

  /**
   * Where a `{% toc /%}` sits: one placeholder paragraph that the lowering
   * replaces with the table of contents once every entry is known.
   */
  tableOfContentsPlaceholder(): ParagraphSpec {
    return this.paragraph(CREATION_STYLE.body, [], { tableOfContents: { opens: { levels: { from: 1, to: 3 } }, closes: true } });
  }

  styledParagraph(styleId: string, runs: InlineSpec[], overrides: Partial<Omit<ParagraphSpec, 'kind' | 'runs'>> = {}): ParagraphSpec {
    return this.paragraph(styleId, runs, overrides);
  }

  horizontalRule(): never {
    // The validator rejects thematic breaks before rendering.
    throw new Error('creation grammar has no horizontal rule');
  }

  renderText(text: string, style: InlineStyle): InlineSpec[] {
    if (!text) return [];
    const countBrackets = this.fillIns === 'brackets' && this.literalDepth === 0 && this.highlightOff === 0;
    if (this.fillDepth > 0) {
      // Raw brackets inside an explicit fill still open and close bracket
      // fill-ins (the validator counts them too), so a bracket fill that
      // crosses the tag boundary ends where its ']' is. The brackets fill()
      // adds are not text and are never counted.
      if (countBrackets) {
        for (const char of text) {
          if (char === '[') this.depth += 1;
          if (char === ']' && this.depth > 0) this.depth -= 1;
        }
      }
      return [textRun(text, style, true)];
    }
    if (!countBrackets) return [textRun(text, style, false)];
    const runs: TextRun[] = [];
    let buffer = '';
    let marked = this.depth > 0;
    for (const char of text) {
      if (char === '[') this.depth += 1;
      const now = this.depth > 0;
      if (now !== marked && buffer) {
        runs.push(textRun(buffer, style, marked));
        buffer = '';
      }
      marked = now;
      buffer += char;
      if (char === ']' && this.depth > 0) this.depth -= 1;
    }
    if (buffer) runs.push(textRun(buffer, style, marked));
    return runs;
  }

  fieldRuns(): never {
    // The validator rejects {% field %}; created documents use bracketed fill-ins.
    throw new Error('creation grammar has no {% field %} tag');
  }

  listLevel(level: number, _ordered: boolean): { numId: string; ilvl: number; continuationIndentTwips: number; itemAfterTwips: number } {
    if (!this.currentList) throw new Error('list rendered outside a top-level list');
    return { numId: this.currentList.numId, ilvl: this.currentList.ilvl + Math.min(level, 2), continuationIndentTwips: 720 * (level + 1), itemAfterTwips: twipsFromPt(this.profile.spacingAfterPt) };
  }

  /**
   * Bind a top-level list to its numbering instance: legal 1./(a)/(i),
   * bullets, or the clause levels of the heading definition under a
   * numbered heading. Whether an ordered list continues the previous one or
   * restarts is decided by {@link CreationListNumbering}.
   */
  beginList(list: MarkdocNode): void {
    const ordered = list.attributes.ordered === true;
    const start = ordered && Number.isInteger(list.attributes.start) ? Number(list.attributes.start) : 1;
    const decision = this.lists.placeTopLevelList(ordered, start, list.children.length);
    this.currentList = { numId: decision.numId, ilvl: decision.kind === 'heading-level' ? decision.ilvl : 0 };
  }

  withoutHighlight<T>(render: () => T): T {
    this.highlightOff += 1;
    try {
      return render();
    } finally {
      this.highlightOff -= 1;
    }
  }

  /** Render explicit fill-in markup: the content and the brackets the renderer adds are all highlighted. */
  fill(style: InlineStyle, render: () => InlineSpec[]): InlineSpec[] {
    this.fillDepth += 1;
    try {
      return [textRun('[', style, true), ...render(), textRun(']', style, true)];
    } finally {
      this.fillDepth -= 1;
    }
  }

  /**
   * Render a footnote body as its own story: fill-in, literal and highlight
   * state start fresh inside the note and the surrounding paragraph's state is
   * restored afterwards, so a note never changes how the text around its mark
   * is highlighted.
   */
  footnote<T>(render: () => T): T {
    const saved = { depth: this.depth, literalDepth: this.literalDepth, highlightOff: this.highlightOff, fillDepth: this.fillDepth };
    this.depth = 0;
    this.literalDepth = 0;
    this.highlightOff = 0;
    this.fillDepth = 0;
    try {
      return render();
    } finally {
      ({ depth: this.depth, literalDepth: this.literalDepth, highlightOff: this.highlightOff, fillDepth: this.fillDepth } = saved);
    }
  }

  /** A footnote paragraph: no styleId, so docx-core applies FootnoteText. */
  footnoteParagraph(runs: InlineSpec[]): ParagraphSpec {
    this.depth = 0;
    return { kind: 'paragraph', runs: coalesce(runs) };
  }

  withLiteral<T>(render: () => T): T {
    this.literalDepth += 1;
    try {
      return render();
    } finally {
      this.literalDepth -= 1;
    }
  }
}

/** Inline content of a block tag: its paragraphs (block form) or itself (one-line form). */
function contentParagraphs(node: MarkdocNode): MarkdocNode[] {
  return node.children.some((child) => child.type === 'paragraph') ? node.children.filter((child) => child.type === 'paragraph') : [node];
}

/**
 * The direct paragraph properties of a `{% paragraph-layout %}`: its alignment, its
 * left, first-line and hanging indents in twips, its tab stops (`w:tabs`, added to any its style sets) and its keep-with-next
 * and keep-lines flags. Validation has already held each value to its closed list.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.38
 */
export function paragraphLayoutOf(attributes: Record<string, unknown>): Pick<ParagraphSpec, 'alignment' | 'indent' | 'tabs' | 'keepNext' | 'keepLines'> {
  const align = paragraphLayoutValue(attributes.align) as ParagraphLayoutAlignment | undefined;
  const left = paragraphLayoutValue(attributes['indent-left']);
  const firstLine = paragraphLayoutValue(attributes['indent-first']);
  const hanging = paragraphLayoutValue(attributes['indent-hanging']);
  const indent = {
    ...(left === undefined ? {} : { leftTwips: twipsFromIn(Number(left)) }),
    ...(firstLine === undefined ? {} : { firstLineTwips: twipsFromIn(Number(firstLine)) }),
    ...(hanging === undefined ? {} : { hangingTwips: twipsFromIn(Number(hanging)) }),
  };
  const tabs = typeof attributes.tabs === 'string' ? parseParagraphLayoutTabs(attributes.tabs) : undefined;
  return {
    ...(align ? { alignment: align } : {}),
    ...(Object.keys(indent).length > 0 ? { indent } : {}),
    ...(Array.isArray(tabs) ? { tabs: tabStopSpecs(tabs) } : {}),
    ...(attributes['keep-with-next'] === true ? { keepNext: true } : {}),
    ...(attributes['keep-lines'] === true ? { keepLines: true } : {}),
  };
}

function columnWidths(raw: unknown, columns: number, total: number): number[] {
  const parts = typeof raw === 'string' ? raw.split(',').map((part) => Number(part.trim())) : Array.from({ length: columns }, () => 1);
  const sum = parts.reduce((a, b) => a + b, 0);
  const widths = parts.map((part) => Math.floor((part / sum) * total));
  widths[widths.length - 1]! += total - widths.reduce((a, b) => a + b, 0);
  return widths;
}

/**
 * The `w:tblBorders` of a `{% table borders=… %}`. `all` (the default) draws
 * all six edges as a single half-point black line; `outer` draws the top,
 * left, bottom and right edges and no rule between rows or columns
 * (`insideH`, `insideV`); `none` draws no line. An edge without a line is
 * still written, as `w:val="none"` ("no border"), rather than left out: an
 * omitted `w:tblBorders` or edge takes the borders of the table's style, so
 * only an explicit one keeps a style's table borders from drawing it. Cell
 * borders win over table borders, so a table style's `w:tcBorders` could
 * still draw one; the created table has no style and no cell borders.
 * `w:val="nil"` means the same as `none`, the value docx-core writes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.38
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.2
 */
export function tableBordersOf(value: TableBordersValue | undefined): TableBorders {
  const line = { style: 'single' as const, sizeEighthPt: 4, colorHex: '000000' };
  const none = { style: 'none' as const };
  const edge = value === 'none' ? none : line;
  const inside = value === 'outer' || value === 'none' ? none : line;
  return { top: edge, bottom: edge, left: edge, right: edge, insideH: inside, insideV: inside };
}

/**
 * A `{% paragraph-layout %}` paragraph's runs with each TAB character of its
 * text as a tab run (`w:tab`, which moves to the paragraph's next tab stop)
 * instead of a character inside `w:t`. The tab run and the text either side keep
 * the run's formatting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
 */
export function withTabRuns(runs: readonly InlineSpec[]): InlineSpec[] {
  return runs.flatMap((run): InlineSpec[] => {
    if (run.kind !== 'text' || !run.text.includes('\t')) return [run];
    const { kind: _kind, text: _text, ...formatting } = run;
    return run.text.split('\t').flatMap((text, index): InlineSpec[] => [
      ...(index > 0 ? [{ kind: 'tab', ...formatting } as InlineSpec] : []),
      ...(text === '' ? [] : [{ ...run, text }]),
    ]);
  });
}

/**
 * Block and inline tag plugins for the creation grammar, closed over one theme
 * instance. `footnotes` maps each `{% footnote %}` id to its block, for the
 * `{% fnref /%}` plugin; validation has already paired every id.
 */
export function creationPlugins(
  theme: CreationTheme,
  footnotes: ReadonlyMap<string, MarkdocNode> = new Map(),
  anchorNotes: ReadonlyMap<string, DraftingNoteSpec[]> = new Map(),
): { blockTags: BlockTagPlugin[]; inlineTags: InlineTagPlugin[] } {
  const signerSegment = (api: RenderApi, value: string): InlineSpec[] =>
    api.renderInlineChildren({ type: 'inline', attributes: {}, children: [{ type: 'text', attributes: { content: value }, children: [] }] } as unknown as MarkdocNode, {});
  const blockTags: BlockTagPlugin[] = [
    {
      tag: 'center',
      renderBlock: (node, api) => contentParagraphs(node).map((paragraph) =>
        theme.styledParagraph(CREATION_STYLE.centered, api.renderInlineChildren(paragraph, {}))),
    },
    {
      // A body paragraph with its own alignment and indents (#1424), or in a
      // named profile style: one paragraph per content paragraph, each with
      // the same layout.
      tag: 'paragraph-layout',
      renderBlock: (node, api) => contentParagraphs(node).map((paragraph) => {
        // A TAB the source types moves to the next tab stop, the paragraph's own (`tabs`), its style's or the default ones.
        const runs = withTabRuns(api.renderInlineChildren(paragraph, {}));
        const layout = paragraphLayoutOf(node.attributes);
        // A profile style (#1712) replaces Body Text; the tag's other attributes stay direct, as overrides.
        return typeof node.attributes.style === 'string'
          ? theme.styledParagraph(paragraphStyleId(node.attributes.style), runs, layout)
          : theme.bodyParagraph(runs, layout);
      }),
    },
    {
      tag: 'legend',
      renderBlock: (node, api) => theme.withoutHighlight(() => contentParagraphs(node).map((paragraph) =>
        theme.styledParagraph(CREATION_STYLE.legend, api.renderInlineChildren(paragraph, {})))),
    },
    {
      tag: 'signer',
      renderBlock: (node, api) => {
        const date = node.attributes.date === undefined ? undefined : String(node.attributes.date);
        // The name is name="…" or the tag's inline content (which may hold {% fill %}).
        const nameRuns = node.attributes.name !== undefined
          ? signerSegment(api, String(node.attributes.name))
          : contentParagraphs(node).flatMap((paragraph) => api.renderInlineChildren(paragraph, {}));
        const runs: InlineSpec[] = [
          { kind: 'text', text: SIGNATURE_LINE },
          { kind: 'break', breakType: 'line' },
          ...nameRuns,
          ...(date === undefined ? [] : [{ kind: 'tab' } as InlineSpec, ...signerSegment(api, date)]),
        ];
        return [theme.styledParagraph(CREATION_STYLE.signature, runs)];
      },
    },
    {
      tag: 'table',
      renderBlock: (node, api) => {
        const grid = node.children.find((child) => child.type === 'table')!;
        const rows = grid.children.flatMap((group) => group.children.map((row) => ({ header: group.type === 'thead', cells: row.children })));
        const table: TableSpec = {
          kind: 'table',
          layout: 'fixed',
          columnWidthsTwips: columnWidths(node.attributes.widths, rows[0]!.cells.length, textWidthTwips(theme.profile)),
          borders: tableBordersOf(node.attributes.borders as TableBordersValue | undefined),
          rows: rows.map((row) => ({
            ...(row.header ? { header: true } : {}),
            cells: row.cells.map((cell) => {
              const content = cell.children.some((child) => child.type === 'paragraph') ? cell.children.filter((child) => child.type === 'paragraph') : [cell];
              const runs = content.flatMap((paragraph) => api.renderInlineChildren(paragraph, row.header ? { bold: true } : {}));
              return { blocks: [theme.styledParagraph(CREATION_STYLE.table, runs)] };
            }),
          })),
        };
        return [table];
      },
    },
  ];
  blockTags.push(
    {
      tag: 'run-in-paragraph',
      renderBlock: (node, api) => {
        const heading = node.attributes.heading === undefined ? [] : signerSegment(api, String(node.attributes.heading));
        const body = node.children.length === 0 ? [] : contentParagraphs(node).flatMap((paragraph) => api.renderInlineChildren(paragraph, {}));
        return [theme.runInParagraph(node.attributes.level as RunInLevel, heading, body)];
      },
    },
    { tag: 'toc', renderBlock: () => [theme.tableOfContentsPlaceholder()] },
  );
  const inlineTags: InlineTagPlugin[] = [
    {
      // The content shows where it sits; a TC entry with its text trails the paragraph.
      tag: 'tc',
      renderInline: (node, api, style) => {
        const runs = api.renderInlineChildren(node, style);
        const text = runs.map((run) => (run.kind === 'text' ? run.text : '')).join('').trim();
        return [...runs, { kind: 'tableOfContentsEntry', text, level: Number(node.attributes.level) }];
      },
    },
    {
      tag: 'esign-anchor',
      renderInline: (node) => [{
        kind: 'text', text: String(node.children[0]!.attributes.content),
        // Keep glyphs separately searchable while minimizing the space taken by the marker.
        colorHex: 'FFFFFF', sizePt: 1, characterScalePercent: 20,
      }],
    },
    // `{% b %}` and `{% i %}` (#1801) always set bold and italic, whatever the profile's emphasisFormats make of `**` and `*`.
    { tag: 'b', renderInline: (node, api, style) => api.renderInlineChildren(node, { ...style, bold: true }) },
    { tag: 'i', renderInline: (node, api, style) => api.renderInlineChildren(node, { ...style, italic: true }) },
    { tag: 'literal', renderInline: (node, api, style) => theme.withLiteral(() => api.renderInlineChildren(node, style)) },
    { tag: 'fill', renderInline: (node, api, style) => theme.fill(style, () => api.renderInlineChildren(node, style)) },
    {
      // A note-to-draft anchor in comments mode (#1708): a comment range over
      // exactly the anchor's runs, one comment per note. Notes resolution left
      // only anchors with notes to place in the tree.
      tag: 'ntd',
      renderInline: (node, api, style) => {
        const key = String(node.attributes.id);
        const notes = anchorNotes.get(key);
        if (!notes || notes.length === 0) throw new Error(`ntd id="${key}" reached rendering without notes`);
        return [
          { kind: 'commentRange', edge: 'start', key, notes },
          ...api.renderInlineChildren(node, style),
          { kind: 'commentRange', edge: 'end', key },
        ];
      },
    },
    {
      // The mark carries no run formatting of its own: it takes the
      // FootnoteReference style whatever bold, underline or small caps surrounds it.
      tag: 'fnref',
      renderInline: (node, api) => {
        const body = footnotes.get(String(node.attributes.id));
        if (!body) throw new Error(`footnote id="${String(node.attributes.id)}" reached rendering without a body`);
        const blocks = theme.footnote(() => contentParagraphs(body).map((paragraph) =>
          theme.footnoteParagraph(api.renderInlineChildren(paragraph, {}))));
        // The profile's footnoteFormat.numberSeparator; the house space is docx-core's default, so the spec keeps it unsaid.
        const { numberSeparator } = footnoteFormatting(theme.profile);
        return [{ kind: 'footnote', blocks, ...(numberSeparator === 'space' ? {} : { numberSeparator }) }];
      },
    },
    {
      // A REF field to the target's bookmark; docx-core sets its cached
      // result: the target's number (with number="relative", relative to
      // where the field sits), or with show="text" its text runs.
      // "Section " is plain text before the field, so updating the field
      // never removes it. A text reference carries no formatting of its own:
      // Word writes its result with the target's formatting (validation
      // refuses emphasis around one; a bold table header row does not bold it).
      // A number reference takes the profile's cross-reference character
      // style, unless the tag says style="none": on every run of its field,
      // and on the "Section " before it, so "Section 2(b)" reads as one;
      // a bare number's label and its space likewise ("Sections 1.01", #1780).
      tag: 'xref',
      renderInline: (node, _api, style) => {
        const bookmark = bookmarkNameForSlug(String(node.attributes.to));
        if (node.attributes.show === 'text') return [{ kind: 'crossReference', bookmark, show: 'text' }];
        const characterStyleId = node.attributes.style === 'none' ? undefined : crossReferenceStyleId(theme.profile);
        const styled = characterStyleId === undefined ? {} : { characterStyleId };
        const formatting = {
          ...(style.bold !== undefined ? { bold: style.bold } : {}),
          ...(style.italic !== undefined ? { italic: style.italic } : {}),
          ...(style.underline ? { underline: style.underline } : {}),
          ...(style.smallCaps ? { smallCaps: true } : {}),
          ...styled,
        };
        return [
          ...theme.renderText(crossReferenceLead(node.attributes), style).map((run) => (run.kind === 'text' ? { ...run, ...styled } : run)),
          { kind: 'crossReference', bookmark, number: XREF_NUMBER_FORMS[String(node.attributes.number ?? 'full')] ?? 'fullContext', ...formatting },
        ];
      },
    },
  ];
  return { blockTags, inlineTags };
}
