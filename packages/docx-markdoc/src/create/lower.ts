import { markdownFootnotes } from './markdown-footnotes.js';
import { signatureBlockDocument } from './signature-boundaries.js';
import { expandSignatureBlocks } from './signature-block.js';
import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import { bookmarkNameForSlug, type BlockSpec, type DocumentSpec, type HeaderFooterSpec, type InlineSpec, type NumberingLevelSpec, type NumberingSpec, type ParagraphSpec, type SectionSpec } from '@usejunior/docx-core';
import { createMarkdocxRenderer, type InlineTagPlugin, type RenderApi } from '../markdocx/engine.js';
import { curlSourceQuotes, smartQuotesOn } from './smart-quotes.js';
import {
  CREATION_STYLE,
  FIRST_SIGNER_BEFORE_PT,
  HEADING_FORMAT_LEVELS,
  HOUSE_PARAGRAPH_STYLE_IDS,
  PAGE_HEIGHT_TWIPS,
  PAGE_WIDTH_TWIPS,
  TOC_STYLES,
  creationDefaults,
  creationStyles,
  emphasisFormatsOf,
  FOOTNOTE_SEPARATOR_TEXT,
  footnoteTextStyle,
  paragraphStyleId,
  resolveCreationProfile,
  styleAlignment,
  textWidthTwips,
  twipsFromIn,
  twipsFromPt,
  type CreationProfile,
} from './profile.js';
import { keepsPreviousWithNext, type KeepNextBlockKind } from './keep-next-rules.js';
import { HEADING_CLAUSE_ILVL, RUN_IN_NUM_ID_PREFIX, legalHeadingNumber, roman } from './list-numbering.js';
import { CreationTheme, creationPlugins } from './theme.js';
import { readLiteralHeadingNumbers } from './heading-literals.js';
import { type IgnorableTagRemoval, removeIgnorableTags } from './ignorable-tags.js';
import { findBareReferenceText, resolveBareReferences, type BareCrossReference } from './bare-references.js';
import {
  applyAutoCrossReferenceEdits,
  droppedEditWarning,
  findAutoReferenceText,
  planAutoCrossReferences,
  type AutoCrossReferenceEdit,
  type AutoCrossReferencePlan,
  type AutoCrossReferenceWarning,
  type AutoTarget,
} from './auto-cross-references.js';
import { CreationValidationError, DocxMarkdocError } from '../errors.js';
import { applyCreationNotes, noteRendering, sourceHasNotes, stripCreationNotes, type AppliedNotes, type CreationNotesOptions, type CreationNotesSettings } from './notes.js';
import { CreationErrorCollector, makeCreationError } from './creation-errors.js';
import { headingFormatLevel, runInHeadingJoins, type RunInHeadingWarning } from './run-in-headings.js';
import {
  FIRST_PAGE_NONE,
  PARSE_ERRORS_NOT_RUN,
  checkCreationSourceCharacters,
  canonicalizeCreationAttributes,
  frontmatterFirstLine,
  collectCreationAstErrors,
  collectParseErrors,
  parseCreationFrontmatter,
  type CreationAstValidationOptions,
  creationError,
  creationTimestamp,
  crossReferenceTrail,
  lineOf,
  readCreationFrontmatter,
  soleInlineTag,
  type CreationFrontmatter,
  type FooterLayout,
  type PageNumberFormat,
  type RunningTextAlignment,
} from './validate.js';

export { parseCreationFrontmatter, type CreationFrontmatter } from './validate.js';

/** Fixed core-property date when the source declares none: builds never read the clock. */
export const CREATION_EPOCH_ISO = '2006-01-01T00:00:00Z';
/** Read-back token for a PAGE field. */
export const PAGE_FIELD_TOKEN = '<PAGE>';
/** Read-back token for a NUMPAGES field (the total page count). */
export const NUMPAGES_FIELD_TOKEN = '<NUMPAGES>';

/**
 * Footer (or header) per section: its paragraph texts when the section
 * declares its own, or null when it has no reference (the first section then
 * has none; later sections inherit the previous one, as in Word).
 */
export type FooterProjection = string[] | null;

/**
 * Per section: null when the section shows its header and footer on its
 * first page too. With `header-first` or `footer-first` in effect, the
 * section has `w:titlePg`, and this holds its first-page header and footer
 * texts (null for a slot without a reference).
 */
export type FirstPageProjection = { header: FooterProjection; footer: FooterProjection } | null;

/** Where a footnote reference sits: its body paragraph (index into `paragraphs`) and character offset. */
export type FootnoteReferencePosition = { paragraph: number; offset: number };

/**
 * Plain-text projection of the lowered document, compared against read-back
 * from the DOCX bytes. A footnote reference adds no text to its paragraph;
 * `footnoteReferences` records where each one sits, in document order, and
 * `footnotes` holds the matching notes' paragraph texts, the first starting
 * with the space between the note number and its text.
 */
export type CreationProjection = {
  paragraphs: string[];
  /**
   * Parallel to `paragraphs`: each body paragraph's profile style, direct
   * alignment and indents as written in its `w:pPr` (see
   * {@link paragraphLayoutToken}), or null when it has none. Only a
   * `{% paragraph-layout %}` paragraph has one. It names its tab stops and
   * counts its tab runs.
   */
  layouts: Array<string | null>;
  footers: FooterProjection[];
  headers: FooterProjection[];
  firstPage: FirstPageProjection[];
  footnoteReferences: FootnoteReferencePosition[];
  footnotes: string[][];
};

/** `w:jc` values of each ParagraphSpec alignment. */
const JC_VALUES: Readonly<Record<NonNullable<ParagraphSpec['alignment']>, string>> = { left: 'left', center: 'center', right: 'right', justify: 'both' };

/**
 * A paragraph's direct alignment, indents and tab stops as one token, in the
 * form the read-back writes from `w:pPr`: `pStyle=<id>` when the paragraph is
 * in a profile style (not one of {@link HOUSE_PARAGRAPH_STYLE_IDS}), then
 * `jc=<val>`, `ind.<attribute>=<twips>` for each indent,
 * `tab.<align>=<twips>` for each tab stop (`/<leader>` after it when it has
 * one), then `keepNext` and `keepLines` when set, such as `pStyle=Definition
 * jc=left ind.left=720 ind.hanging=720 keepNext`; null when the paragraph sets
 * none. A paragraph that sets any of them and has tab runs ends with
 * `tabRuns=<count>`: a TAB character inside `w:t` reads back as the same text
 * as a `w:tab` run, so the count is what tells them apart.
 */
export function paragraphLayoutToken(paragraph: Pick<ParagraphSpec, 'styleId' | 'alignment' | 'indent' | 'tabs' | 'keepNext' | 'keepLines'> & { runs?: readonly InlineSpec[] }): string | null {
  const parts: string[] = [];
  if (paragraph.styleId !== undefined && !HOUSE_PARAGRAPH_STYLE_IDS.has(paragraph.styleId)) parts.push(`pStyle=${paragraph.styleId}`);
  if (paragraph.alignment) parts.push(`jc=${JC_VALUES[paragraph.alignment]}`);
  const indent = paragraph.indent ?? {};
  if (indent.leftTwips !== undefined) parts.push(`ind.left=${indent.leftTwips}`);
  if (indent.rightTwips !== undefined) parts.push(`ind.right=${indent.rightTwips}`);
  if (indent.firstLineTwips !== undefined) parts.push(`ind.firstLine=${indent.firstLineTwips}`);
  if (indent.hangingTwips !== undefined) parts.push(`ind.hanging=${indent.hangingTwips}`);
  for (const stop of paragraph.tabs ?? []) parts.push(`tab.${stop.align}=${stop.posTwips}${stop.leader && stop.leader !== 'none' ? `/${stop.leader}` : ''}`);
  // An explicit false is written as w:val="0", which cancels a keep flag the paragraph's style sets.
  if (paragraph.keepNext !== undefined) parts.push(paragraph.keepNext ? 'keepNext' : 'keepNext=off');
  if (paragraph.keepLines !== undefined) parts.push(paragraph.keepLines ? 'keepLines' : 'keepLines=off');
  const tabRuns = (paragraph.runs ?? []).filter((run) => run.kind === 'tab').length;
  if (parts.length > 0 && tabRuns > 0) parts.push(`tabRuns=${tabRuns}`);
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The space docx-core writes between a note's number and its text unless the note asks for a tab or nothing. */
export const FOOTNOTE_MARK_SPACE = ' ';

export type CreationBlockKind =
  | 'title' | 'heading' | 'body' | 'quote' | 'centered' | 'legend' | 'signer' | 'list' | 'table';

export type CreationLowering = {
  spec: DocumentSpec;
  projection: CreationProjection;
  frontmatter: CreationFrontmatter;
  profile: CreationProfile;
  blocks: Array<{ kind: CreationBlockKind; line?: number; section: number }>;
  /**
   * Parallel to `projection.paragraphs`: the index into the parsed source's
   * top-level nodes (`Markdoc.parse(source).children`) of the block each
   * paragraph came from, or -1 for a generated section break or the closing
   * paragraph after a table. `pull` maps read-back
   * paragraphs back to the source through it. Not part of the certificate.
   */
  paragraphEntries: number[];
  /**
   * The notes to draft (#1708): the settings the build used, and for each
   * anchor (document order) its id, its text and each note's visibility and
   * whether it was rendered (as a comment or a footnote) or dropped. No note
   * text is recorded here.
   */
  notes: { settings: CreationNotesSettings; anchors: Array<{ id: string; text: string; notes: Array<{ visibility: 'internal' | 'external-facing'; rendered: 'comment' | 'footnote' | null; metadata: string[] }> }> };
  /**
   * `XREF_BARE_TEXT` warnings (#1711): each section or article reference typed
   * as plain text instead of an `{% xref %}`, with the `{% #id %}` targets whose
   * number it matches. They never change the document; see `bare-references.ts`.
   * Empty unless the lowering ran with `scanBareReferences` (`--warn-on-bare-xref` or `--fail-on-bare-xref`, #1741).
   */
  bareReferences: BareCrossReference[];
  /**
   * `XREF_AUTO_UNRESOLVED` and `XREF_AUTO_UNLINKED` warnings (#1799): with frontmatter `auto-xref: true`, each
   * plain-text reference left as text, and why. Empty without the key; see `auto-cross-references.ts`.
   */
  autoCrossReferences: AutoCrossReferenceWarning[];
  /**
   * `RUN_IN_HEADING_STANDS_ALONE` warnings (#1782): each heading of a level the style profile runs in that stands
   * alone instead, and why. They never change the document; see `run-in-headings.ts`.
   */
  runInHeadings: RunInHeadingWarning[];
  pageBreakWarnings: Array<{
    code: 'DUPLICATE_PAGE_BREAK' | 'PAGE_BREAK_BEFORE_SECTION' | 'DANGLING_PAGE_BREAK';
    message: string;
    line?: number;
  }>;
  /**
   * Present with `{% toc page-numbers=true /%}` (#1781): how many entries the table of contents lists, and the page
   * number cached in each entry's PAGEREF field, in entry order, or null when none was supplied (each result is then
   * empty until the reader updates fields).
   */
  tableOfContentsPages?: { entries: number; cached: string[] | null; line?: number };
};

/**
 * Options of {@link lowerCreationMarkdoc}. Each changes what it reports, never what it renders, except
 * `tableOfContentsPages`, which supplies the page numbers a page-numbered table of contents caches.
 */
export type CreationLoweringOptions = {
  /**
   * With `{% toc page-numbers=true /%}` (#1781): the page number each table-of-contents entry's PAGEREF field
   * caches, in entry order, as a reader shows it (in the numerals of the entry's section). create measures them from
   * its LibreOffice render; without them every cached result is empty. There must be one per entry.
   */
  tableOfContentsPages?: readonly string[];
  /**
   * `--warn-on-bare-xref` and `--fail-on-bare-xref` (#1741): scan the source for section and article references
   * typed as plain text and report them in `bareReferences`. Off by default,
   * so a source that types its references, as most agreements do, is not
   * reported on.
   */
  scanBareReferences?: boolean;
};

/** Internal options of one lowering pass. */
type LoweringPassOptions = CreationLoweringOptions & {
  markerErrors?: IgnorableTagRemoval['markerErrors'];
  originalLines?: ReadonlyMap<number, number> | undefined;
  /** Find the plain-text references `auto-xref` links and plan the source edits (#1799). */
  planAutoCrossReferences?: boolean;
};

type FooterDeclaration = {
  text?: string;
  pageNumbers?: boolean;
  align?: RunningTextAlignment;
  italic?: boolean;
  numberAlign?: RunningTextAlignment;
  numberFormat?: PageNumberFormat;
  layout?: FooterLayout;
  /** The first page's footer text in place of `text`, or `none`; absent, the first page shows this footer. */
  first?: string;
};
/** A declared header: its text, or none for an empty header (`header=false`); `first` as for a footer. */
type HeaderDeclaration = { text?: string; align?: RunningTextAlignment; first?: string };
type Entry = { kind: CreationBlockKind; line?: number; blocks: BlockSpec[]; pageBreakBefore: boolean; node: number };
type SectionState = { entries: Entry[]; footer?: FooterDeclaration; header?: HeaderDeclaration; pageNumberStart?: number };

/**
 * A soft break (an ordinary line wrap in the source) reads as one space. Turn
 * it into a text node before rendering so it flows through the theme like any
 * other text; inside a fill-in that space is highlighted too. The engine's own
 * lenient handling of soft breaks is left untouched for other consumers.
 */
function normalizeSoftBreaks(node: MarkdocNode): void {
  node.children = node.children.map((child) => (child.type === 'softbreak' ? new Markdoc.Ast.Node('text', { content: ' ' }) : child));
  node.children.forEach(normalizeSoftBreaks);
}

function kindOf(node: MarkdocNode): CreationBlockKind {
  if (node.type === 'heading') return node.attributes.level === 1 ? 'title' : 'heading';
  if (node.type === 'blockquote') return 'quote';
  if (node.type === 'list') return 'list';
  const tag = node.type === 'tag' ? node : soleInlineTag(node);
  switch (tag?.tag) {
    case 'center': return 'centered';
    case 'legend': return 'legend';
    case 'signer': return 'signer';
    case 'table': return 'table';
    default: return 'body';
  }
}

function paragraphsOf(blocks: BlockSpec[]): ParagraphSpec[] {
  return blocks.filter((block): block is ParagraphSpec => block.kind === 'paragraph');
}

/**
 * What a cross-reference to a bookmark shows: its number in each form (for a
 * numbered target) and its text (for every target). A numbered target also
 * has its list (`numId`), the value of each of its levels, and the parts of
 * its full number with the level each stands for, so a relative number can
 * drop the leading parts it shares with where the reference sits. `bare`,
 * for a target numbered by the heading definition, is the full number
 * without the word of its heading label ("1.01" for "Section 1.01").
 */
type ReferenceText = {
  full?: string;
  paragraph?: string;
  bare?: string;
  text: string;
  numId?: string;
  values?: number[];
  parts?: Array<{ level: number; text: string }>;
};
/**
 * Every bookmark's reference texts, and for each paragraph holding a
 * relative reference the values of each list's (`numId`'s) last numbered
 * paragraph at or before it.
 */
type ReferenceTexts = {
  texts: ReadonlyMap<string, ReferenceText>;
  positions: ReadonlyMap<ParagraphSpec, ReadonlyMap<string, readonly number[]>>;
  /** Every numbered paragraph's label as Word shows it before the paragraph's text ("ARTICLE II", "2.01", "(a)"). */
  labels?: ReadonlyMap<ParagraphSpec, string>;
};
const NO_REFERENCES: ReferenceTexts = { texts: new Map(), positions: new Map() };

/** A level value in a numbering format, as Word writes it in a label. */
function formatLevelValue(value: number, numFmt: NumberingLevelSpec['numFmt']): string {
  switch (numFmt) {
    case 'decimalZero': return String(value).padStart(2, '0');
    case 'lowerLetter': return letters(value);
    case 'upperLetter': return letters(value).toUpperCase();
    case 'lowerRoman': return roman(value);
    case 'upperRoman': return roman(value).toUpperCase();
    default: return String(value);
  }
}

/**
 * The label Word shows for a paragraph at `ilvl` with level values
 * `values`: the level text with each `%n` replaced by level n's value in its
 * format; a legal (`w:isLgl`) level shows the levels it names in Arabic
 * numerals.
 */
function levelLabel(levels: readonly NumberingLevelSpec[], values: readonly number[], ilvl: number): string {
  const level = levels[ilvl]!;
  return level.lvlText.replace(/%([1-9])/gu, (_, n: string) => {
    const index = Number(n) - 1;
    const numFmt = levels[index]?.numFmt ?? 'decimal';
    // A legal level shows every level in Arabic numerals; a zero-padded level keeps its zero ("Section 2.04").
    return formatLevelValue(values[index] ?? 0, level.isLgl && numFmt !== 'decimalZero' ? 'decimal' : numFmt);
  });
}

/**
 * What a cross-reference to a run-in paragraph shows (#1417): an article
 * "2" (Word drops the period of "2."), a section "2.01", a clause
 * "2.01(a)" and a subclause "2.01(a)(i)" in full; the paragraph form is
 * the level's own number ("2", "2.01", "(a)", "(i)"). Validation requires a
 * section before any clause and an article before any section, so every
 * level a full number names has been numbered.
 */
function runInReferenceText(values: readonly number[], ilvl: number): { full: string; paragraph: string } {
  const own = [String(values[0]), `${values[0]}.${String(values[1]).padStart(2, '0')}`, `(${letters(values[2]!)})`, `(${roman(values[3]!)})`];
  const full = ilvl < 2 ? own[ilvl]! : [own[1]!, ...own.slice(2, ilvl + 1)].join('');
  return { full, paragraph: own[ilvl]! };
}

/**
 * A relative number as Word shows it (`\r`): the full number less the
 * leading levels the target shares with its list's last paragraph at or
 * before the reference, always keeping the target's own level; the full
 * number when its list has no paragraph there yet, and in a footnote.
 */
function relativeText(target: ReferenceText, position: ReadonlyMap<string, readonly number[]> | undefined): string | undefined {
  const at = target.numId === undefined ? undefined : position?.get(target.numId);
  if (!at || !target.values || !target.parts) return target.full;
  const own = target.values.length - 1;
  let shared = 0;
  while (shared < Math.min(at.length, own + 1) && at[shared] === target.values[shared]) shared += 1;
  return target.parts.filter((part) => part.level >= Math.min(shared, own)).map((part) => part.text).join('');
}

/** `position` is the list positions at the paragraph holding `runs`: absent in a footnote. */
function runText(runs: InlineSpec[], references: ReferenceTexts = NO_REFERENCES, position?: ReadonlyMap<string, readonly number[]>): string {
  return runs.map((run) => {
    if (run.kind === 'text') return run.text;
    if (run.kind === 'tab') return '\t';
    if (run.kind === 'break') return '\n';
    if (run.kind === 'footnote' || run.kind === 'tableOfContentsEntry' || run.kind === 'commentRange') return '';
    if (run.kind === 'pageReference') return run.cachedResult;
    if (run.kind === 'crossReference') {
      const target = references.texts.get(run.bookmark);
      const shown = run.show === 'text' ? target?.text
        : run.number === 'paragraph' ? target?.paragraph
        : run.number === 'relative' ? (target ? relativeText(target, position) : undefined)
        : run.number === 'bare' ? target?.bare
        : target?.full;
      if (shown === undefined) throw new Error(`cross-reference to '${run.bookmark}' has no ${run.show === 'text' ? 'target' : 'numbered target'} in the lowering`);
      return shown;
    }
    return run.field === 'NUMPAGES' ? NUMPAGES_FIELD_TOKEN : PAGE_FIELD_TOKEN;
  }).join('');
}

function letters(n: number): string {
  return String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
}

/**
 * What a cross-reference to a paragraph of the heading definition shows:
 * "ARTICLE II", "Section 2.06", and a clause in full as "Section 2.06(b)(ii)",
 * or as "ARTICLE II(b)" when no Section has been numbered under the Article
 * since it began (Word passes over a level shown at its start value). The
 * paragraph form of a heading is its whole label; of a clause, its own "(b)".
 * The bare form (`\w \t`) is the full number without the words "ARTICLE "
 * and "Section ": "II", "2.06", "2.06(b)(ii)".
 */
function headingReferenceText(values: readonly number[], ilvl: number, sectionNumbered: boolean): { full: string; paragraph: string; bare: string; parts: Array<{ level: number; text: string }> } {
  const numbers = [
    legalHeadingNumber(values, 0),
    legalHeadingNumber(values, 1),
    `(${letters(values[2]!)})`,
    `(${roman(values[3]!)})`,
    `(${letters(values[4]!).toUpperCase()})`,
  ];
  const own = [`ARTICLE ${numbers[0]!}`, `Section ${numbers[1]!}`, ...numbers.slice(HEADING_CLAUSE_ILVL)];
  if (ilvl < HEADING_CLAUSE_ILVL) return { full: own[ilvl]!, paragraph: own[ilvl]!, bare: numbers[ilvl]!, parts: [{ level: ilvl, text: own[ilvl]! }] };
  const context = sectionNumbered ? 1 : 0;
  const parts = [{ level: context, text: own[context]! }, ...own.slice(HEADING_CLAUSE_ILVL, ilvl + 1).map((text, index) => ({ level: HEADING_CLAUSE_ILVL + index, text }))];
  return { full: parts.map((part) => part.text).join(''), paragraph: own[ilvl]!, bare: [numbers[context]!, ...numbers.slice(HEADING_CLAUSE_ILVL, ilvl + 1)].join(''), parts };
}

/**
 * What each bookmarked paragraph's cross-references show: its text runs, and for a numbered paragraph its number, counted
 * from the lowering's own lists and numbered headings. Each ordered list
 * numbers `1.`, `(a)`, `(i)` and restarts deeper levels under a new item.
 * Word shows the full number as "2", "2(b)", "2(b)(ii)" (the period before
 * "(" dropped) and the paragraph number as "2", "(b)", "(ii)". Numbered
 * headings and the clauses under them follow {@link headingReferenceText}.
 * docx-core computes the cached result from the OOXML; read-back compares
 * the two.
 *
 * Counting follows Word's list model, as the numbering decisions in
 * `list-numbering.ts` rely on: every instance of one definition shares a
 * running count, and an instance's `startOverride` restarts it at that
 * instance's first paragraph on the level. A heading is numbered through its
 * paragraph style's link to a level (`w:pStyle`), so it counts on that level
 * although it carries no `list` of its own.
 */
function referenceTexts(sections: SectionSpec[], numbering: readonly NumberingSpec[]): ReferenceTexts {
  const instances = new Map<string, { definition: NumberingSpec; overrides: ReadonlyMap<number, number> }>();
  const styleLinks = new Map<string, { numId: string; ilvl: number }>();
  for (const definition of numbering) {
    instances.set(definition.numId, { definition, overrides: new Map() });
    for (const instance of definition.instances ?? []) {
      instances.set(instance.numId, { definition, overrides: new Map(instance.levelOverrides.map((override) => [override.ilvl, override.startOverride])) });
    }
    for (const level of definition.levels) if (level.pStyle) styleLinks.set(level.pStyle, { numId: definition.numId, ilvl: level.ilvl });
  }
  const counters = new Map<string, number[]>();
  const usedLevels = new Map<string, Set<number>>();
  // Per heading definition: whether a Section has been numbered since the current Article began.
  const sectionSinceArticle = new Map<string, boolean>();
  const texts = new Map<string, ReferenceText>();
  const labels = new Map<ParagraphSpec, string>();
  // Each list's (numId's) last numbered paragraph so far, and the copy each paragraph holding a relative reference sees.
  const lists = new Map<string, number[]>();
  const positions = new Map<ParagraphSpec, ReadonlyMap<string, readonly number[]>>();
  const visit = (blocks: BlockSpec[]) => {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) visit(cell.blocks);
        continue;
      }
      const relative = block.runs.some((run) => run.kind === 'crossReference' && run.number === 'relative');
      // A text reference shows the paragraph's text runs; the list label and
      // any footnote reference mark are not part of it.
      if (block.bookmark !== undefined) texts.set(block.bookmark, { text: runText(block.runs.filter((run) => run.kind === 'text')) });
      const list = block.list ?? (block.styleId === undefined ? undefined : styleLinks.get(block.styleId));
      if (!list) {
        if (relative) positions.set(block, new Map(lists));
        continue;
      }
      const { numId, ilvl } = list;
      const { definition, overrides } = instances.get(numId)!;
      const { levels } = definition;
      const values = counters.get(definition.numId) ?? [];
      const used = usedLevels.get(numId) ?? new Set<number>();
      const override = overrides.get(ilvl);
      if (override !== undefined && !used.has(ilvl)) values[ilvl] = override - 1;
      used.add(ilvl);
      usedLevels.set(numId, used);
      values[ilvl] = (values[ilvl] ?? (levels[ilvl]!.start ?? 1) - 1) + 1;
      values.length = ilvl + 1;
      counters.set(definition.numId, values);
      lists.set(numId, [...values]);
      if (relative) positions.set(block, new Map(lists));
      if (ilvl < HEADING_CLAUSE_ILVL) sectionSinceArticle.set(definition.numId, ilvl === 1);
      if (levels[ilvl]!.numFmt !== 'bullet') labels.set(block, levelLabel(levels, values, ilvl));
      if (block.bookmark === undefined) continue;
      const place = { numId, values: [...values] };
      if (definition.numId.startsWith(RUN_IN_NUM_ID_PREFIX)) {
        texts.set(block.bookmark, { ...texts.get(block.bookmark)!, ...place, ...runInReferenceText(values, ilvl) });
        continue;
      }
      if (levels[0]!.pStyle !== undefined) {
        texts.set(block.bookmark, { ...texts.get(block.bookmark)!, ...place, ...headingReferenceText(values, ilvl, sectionSinceArticle.get(definition.numId) === true) });
        continue;
      }
      if (levels[0]!.numFmt !== 'decimal') continue;
      const own = [String(values[0]), `(${letters(values[1]!)})`, `(${roman(values[2]!)})`];
      const parts = own.slice(0, ilvl + 1).map((text, level) => ({ level, text }));
      texts.set(block.bookmark, { ...texts.get(block.bookmark)!, ...place, parts, full: own.slice(0, ilvl + 1).join(''), paragraph: own[ilvl]! });
    }
  };
  for (const section of sections) visit(section.blocks);
  return { texts, positions, labels };
}

/** Drop the space a trailing `{% #id %}` annotation leaves at the end of its heading or list item text. */
function trimAnnotationSpace(node: MarkdocNode): void {
  if (node.attributes.id !== undefined && (node.type === 'heading' || node.type === 'item')) {
    const inline = node.children.find((child) => child.type === 'inline' || child.type === 'paragraph');
    const holder = inline?.type === 'paragraph' ? inline.children.find((child) => child.type === 'inline') : inline;
    const last = holder?.children.at(-1);
    if (last?.type === 'text') last.attributes.content = String(last.attributes.content ?? '').replace(/\s+$/u, '');
  }
  node.children.forEach(trimAnnotationSpace);
}

/** Every list item under `list`, depth first: the order in which its paragraphs are rendered. */
function listItems(list: MarkdocNode): MarkdocNode[] {
  return list.children.flatMap((item) => [item, ...item.children.filter((child) => child.type === 'list').flatMap(listItems)]);
}

/** Put each `{% #id %}` on the paragraph its heading or list item rendered to, as a bookmark. */
function bookmarkTargets(node: MarkdocNode, blocks: BlockSpec[], ids: Map<string, string>): void {
  const mark = (target: MarkdocNode, block: BlockSpec | undefined) => {
    if (target.attributes.id === undefined) return;
    if (block?.kind !== 'paragraph') throw new Error(`id '${String(target.attributes.id)}' did not render to a paragraph`);
    block.bookmark = bookmarkNameForSlug(String(target.attributes.id));
    ids.set(block.bookmark, String(target.attributes.id));
  };
  if (node.type === 'heading') mark(node, blocks[0]);
  const tag = node.type === 'tag' ? node : soleInlineTag(node);
  if (tag?.tag === 'run-in-paragraph') mark(tag, blocks[0]);
  if (node.type === 'list') {
    const items = listItems(node);
    if (items.length !== blocks.length) throw new Error('a list did not render one paragraph per item');
    items.forEach((item, index) => mark(item, blocks[index]));
  }
}

type BlockProjection = Pick<CreationProjection, 'paragraphs' | 'layouts' | 'footnoteReferences' | 'footnotes'>;

/**
 * Body paragraphs in document order, table cells included, as read-back must
 * find them, with each footnote reference's position and its note's text.
 */
function projectBlocks(blocks: BlockSpec[], out: BlockProjection = { paragraphs: [], layouts: [], footnoteReferences: [], footnotes: [] }, references: ReferenceTexts = NO_REFERENCES): BlockProjection {
  for (const block of blocks) {
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row.cells) projectBlocks(cell.blocks, out, references);
      continue;
    }
    const position = references.positions.get(block);
    let offset = 0;
    for (const run of block.runs) {
      if (run.kind === 'footnote') {
        out.footnoteReferences.push({ paragraph: out.paragraphs.length, offset });
        // A footnote has no list position: a relative reference in it shows the full number.
        // The first paragraph opens with what follows the note's number: the space, a tab, or nothing.
        out.footnotes.push(run.blocks.map((paragraph, index) => (index === 0 ? FOOTNOTE_SEPARATOR_TEXT[run.numberSeparator ?? 'space'] : '') + runText(paragraph.runs, references)));
      }
      offset += runText([run], references, position).length;
    }
    out.paragraphs.push(runText(block.runs, references, position));
    out.layouts.push(paragraphLayoutToken(block));
  }
  return out;
}

/** The runs of a page number in `format`: "1", "- 1 -" or "Page 1 of 3". */
function pageNumberRuns(format: PageNumberFormat = 'plain'): InlineSpec[] {
  // A roman section's first page reads "i" or "I" before fields update.
  const page: InlineSpec = { kind: 'field', field: 'PAGE', cachedResult: format === 'lower-roman' ? 'i' : format === 'upper-roman' ? 'I' : '1' };
  if (format === 'dashed') return [{ kind: 'text', text: '- ' }, page, { kind: 'text', text: ' -' }];
  if (format === 'page-of-total') return [{ kind: 'text', text: 'Page ' }, page, { kind: 'text', text: ' of ' }, { kind: 'field', field: 'NUMPAGES', cachedResult: '1' }];
  return [page];
}

/** A page number in `format` as read back: its fields as tokens. */
function pageNumberText(format: PageNumberFormat = 'plain'): string {
  if (format === 'dashed') return `- ${PAGE_FIELD_TOKEN} -`;
  if (format === 'page-of-total') return `Page ${PAGE_FIELD_TOKEN} of ${NUMPAGES_FIELD_TOKEN}`;
  return PAGE_FIELD_TOKEN;
}

function footerSpec(footer: FooterDeclaration, profile: CreationProfile): HeaderFooterSpec {
  // A declared footer with neither text nor page numbers is an unlinked, empty footer.
  if (!footer.text && !footer.pageNumbers) return { blocks: [{ kind: 'paragraph', styleId: CREATION_STYLE.footer, runs: [] }] };
  const text: InlineSpec[] = footer.text ? [{ kind: 'text', text: footer.text, ...(footer.italic === false ? {} : { italic: true }) }] : [];
  if (footer.layout === 'one-line') {
    // The text at the left margin, then a right tab stop at the right margin for the number.
    return {
      blocks: [{
        kind: 'paragraph',
        styleId: CREATION_STYLE.footer,
        alignment: 'left',
        tabs: [{ posTwips: textWidthTwips(profile), align: 'right' }],
        runs: [...text, { kind: 'tab' }, ...pageNumberRuns(footer.numberFormat)],
      }],
    };
  }
  const blocks: ParagraphSpec[] = [];
  if (footer.text) blocks.push({ kind: 'paragraph', styleId: CREATION_STYLE.footer, ...(footer.align ? { alignment: footer.align } : {}), runs: text });
  if (footer.pageNumbers) blocks.push({ kind: 'paragraph', styleId: CREATION_STYLE.footer, ...(footer.numberAlign ? { alignment: footer.numberAlign } : {}), runs: pageNumberRuns(footer.numberFormat) });
  return { blocks };
}

/** A footer's paragraphs as read back. */
function footerLines(footer: FooterDeclaration): string[] {
  if (!footer.text && !footer.pageNumbers) return [''];
  if (footer.layout === 'one-line') return [`${footer.text}\t${pageNumberText(footer.numberFormat)}`];
  return [...(footer.text ? [footer.text] : []), ...(footer.pageNumbers ? [pageNumberText(footer.numberFormat)] : [])];
}

/** One header paragraph, aligned as declared (centred by default); an empty header has no text. */
function headerSpec(header: HeaderDeclaration): HeaderFooterSpec {
  return {
    blocks: [{
      kind: 'paragraph',
      styleId: CREATION_STYLE.header,
      ...(header.text ? { alignment: header.align ?? 'center' } : {}),
      runs: header.text ? [{ kind: 'text', text: header.text }] : [],
    }],
  };
}

/**
 * The footer a section's first page shows: its `first` text in place of its
 * own (laid out the same, with the page number when it has one), an empty
 * footer for `none`, or the footer itself.
 */
function firstPageFooter(footer: FooterDeclaration): FooterDeclaration {
  if (footer.first === undefined) return footer;
  if (footer.first === FIRST_PAGE_NONE) return {};
  return { ...footer, text: footer.first };
}

/** The header a section's first page shows: its `first` text, aligned like the header, none, or the header itself. */
function firstPageHeader(header: HeaderDeclaration): HeaderDeclaration {
  if (header.first === undefined) return header;
  if (header.first === FIRST_PAGE_NONE) return {};
  return { ...header, text: header.first };
}

/** The footer declared by the frontmatter, for the first section. */
function frontmatterFooter(frontmatter: CreationFrontmatter): FooterDeclaration | undefined {
  // First-page text alone declares a footer that is empty on the other pages.
  if (!frontmatter.footer && !frontmatter.pageNumbers && !frontmatter.footerFirst) return undefined;
  return {
    ...(frontmatter.footer ? { text: frontmatter.footer } : {}),
    ...(frontmatter.pageNumbers ? { pageNumbers: true } : {}),
    ...(frontmatter.footerAlign ? { align: frontmatter.footerAlign } : {}),
    ...(frontmatter.footerItalic === undefined ? {} : { italic: frontmatter.footerItalic }),
    ...(frontmatter.pageNumberAlign ? { numberAlign: frontmatter.pageNumberAlign } : {}),
    ...(frontmatter.pageNumberFormat ? { numberFormat: frontmatter.pageNumberFormat } : {}),
    ...(frontmatter.footerLayout ? { layout: frontmatter.footerLayout } : {}),
    ...(frontmatter.footerFirst ? { first: frontmatter.footerFirst } : {}),
  };
}

/** The footer a `{% section %}` declares, or undefined when it declares none (it then inherits). */
function sectionFooter(attributes: Record<string, unknown>): FooterDeclaration | undefined {
  const footer = attributes.footer as string | undefined;
  const pageNumbers = attributes['page-numbers'] as boolean | undefined;
  // Any footer attribute, including an explicit page-numbers=false, unlinks the footer; none inherits.
  // The attributes that shape the footer need footer text or page numbers beside them (validation).
  // First-page text alone declares a footer that is empty on the other pages.
  if (footer === undefined && pageNumbers === undefined && attributes['footer-first'] === undefined) return undefined;
  const word = <T>(key: string) => attributes[key] as T | undefined;
  return {
    ...(footer ? { text: footer } : {}),
    ...(pageNumbers ? { pageNumbers: true } : {}),
    ...(word<RunningTextAlignment>('footer-align') ? { align: word<RunningTextAlignment>('footer-align')! } : {}),
    ...(word<boolean>('footer-italic') === undefined ? {} : { italic: word<boolean>('footer-italic')! }),
    ...(word<RunningTextAlignment>('page-number-align') ? { numberAlign: word<RunningTextAlignment>('page-number-align')! } : {}),
    ...(word<PageNumberFormat>('page-number-format') ? { numberFormat: word<PageNumberFormat>('page-number-format')! } : {}),
    ...(word<FooterLayout>('footer-layout') ? { layout: word<FooterLayout>('footer-layout')! } : {}),
    ...(word<string>('footer-first') ? { first: word<string>('footer-first')! } : {}),
  };
}

/** The header a `{% section %}` declares: header="…" or header=false; undefined inherits. */
function sectionHeader(attributes: Record<string, unknown>): HeaderDeclaration | undefined {
  const header = attributes.header as string | false | undefined;
  // First-page text alone declares a header that is empty on the other pages.
  if (header === undefined && attributes['header-first'] === undefined) return undefined;
  const align = attributes['header-align'] as RunningTextAlignment | undefined;
  const first = attributes['header-first'] as string | undefined;
  return { ...(typeof header === 'string' ? { text: header } : {}), ...(align ? { align } : {}), ...(first ? { first } : {}) };
}

/**
 * A section's `w:pgNumType`: the numeral format of the footer it shows
 * (its own or the one it inherits), since Word numbers each section in its
 * own format, and `page-number-start` where the section restarts its pages.
 * Undefined for decimal pages that number on from the previous section.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.12
 */
function sectionPageNumbering(footer: FooterDeclaration | undefined, start: number | undefined): SectionSpec['pageNumbering'] {
  const format = footer?.numberFormat === 'lower-roman' ? 'lowerRoman' as const : footer?.numberFormat === 'upper-roman' ? 'upperRoman' as const : undefined;
  if (format === undefined && start === undefined) return undefined;
  return { ...(format ? { format } : {}), ...(start === undefined ? {} : { start }) };
}

/**
 * Fill in the table of contents (#1426). Each TC entry of a numbered
 * heading or run-in paragraph takes its paragraph's label before its text
 * ("2.01 Engagement"), then the `{% toc /%}` placeholder becomes the TOC
 * field's cached result: one paragraph per TC entry in document order, in
 * the `toc n` style of its level, its text the entry's. This is what Word
 * and LibreOffice list when they update a `TOC \f \l "1-3" \n` field: the
 * TC entries' text, without page numbers.
 *
 * With `page-numbers=true` (#1781) the field is `TOC \f \l "1-3"`, each
 * paragraph holding a TC entry gets a hidden `_Toc` bookmark (numbered in
 * document order), and each entry's text is followed by a tab, which the
 * style's right tab leads with dots to the margin, and a PAGEREF field to
 * its paragraph's bookmark, caching `pages[i]` (empty without pages). The
 * bookmark encloses the paragraph from its start, so the number is the page
 * where the heading starts.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.68
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */
function fillTableOfContents(sections: SectionSpec[], theme: CreationTheme, references: ReferenceTexts, pageNumbers = false, pages?: readonly string[]): { placeholder: ParagraphSpec; paragraphs: ParagraphSpec[] } | undefined {
  if (!theme.tableOfContents) return undefined;
  const entries: Array<{ text: string; level: number; bookmark?: string }> = [];
  const bookmarks = new Map<ParagraphSpec, string>();
  let placeholder: { blocks: BlockSpec[]; index: number } | undefined;
  const visit = (blocks: BlockSpec[]) => {
    blocks.forEach((block, index) => {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) visit(cell.blocks);
        return;
      }
      if (block.tableOfContents) placeholder = { blocks, index };
      for (const run of block.runs) {
        if (run.kind !== 'tableOfContentsEntry') continue;
        const label = theme.numberedEntries.has(run) ? references.labels?.get(block) : undefined;
        if (label !== undefined) run.text = `${label} ${run.text}`;
        if (pageNumbers && !bookmarks.has(block)) {
          const name = `_Toc${String(bookmarks.size + 1).padStart(9, '0')}`;
          bookmarks.set(block, name);
          block.tableOfContentsBookmark = name;
        }
        entries.push({ text: run.text, level: run.level, ...(pageNumbers ? { bookmark: bookmarks.get(block)! } : {}) });
      }
    });
  };
  for (const section of sections) visit(section.blocks);
  if (!placeholder) throw new Error('a {% toc /%} did not render its placeholder');
  if (pages && pages.length !== entries.length) throw new Error(`the table of contents lists ${entries.length} entries but ${pages.length} page numbers were supplied`);
  // Validation requires at least one entry.
  const paragraphs: ParagraphSpec[] = entries.map((entry, index) => ({
    kind: 'paragraph',
    styleId: TOC_STYLES[entry.level - 1]!,
    runs: [
      { kind: 'text', text: entry.text },
      ...(entry.bookmark === undefined ? [] : [{ kind: 'tab' as const }, { kind: 'pageReference' as const, bookmark: entry.bookmark, cachedResult: pages?.[index] ?? '' }]),
    ],
    ...(index === 0 || index === entries.length - 1
      ? { tableOfContents: { ...(index === 0 ? { opens: { levels: { from: 1, to: TOC_STYLES.length }, ...(pageNumbers ? { pageNumbers: true as const } : {}) } } : {}), ...(index === entries.length - 1 ? { closes: true as const } : {}) } }
      : {}),
  }));
  const replaced = placeholder.blocks[placeholder.index] as ParagraphSpec;
  // A page break, spacing or keep-with-next the neighbour rules set on the placeholder belongs to the first entry.
  const { kind: _kind, styleId: _style, runs: _runs, tableOfContents: _toc, ...layout } = replaced;
  void _kind; void _style; void _runs; void _toc;
  Object.assign(paragraphs[0]!, layout);
  placeholder.blocks.splice(placeholder.index, 1, ...paragraphs);
  return { placeholder: replaced, paragraphs };
}

/** A block's kind as the keep-with-next rules see it. */
function keepNextKind(kind: CreationBlockKind): KeepNextBlockKind {
  return kind === 'legend' || kind === 'signer' ? kind : 'other';
}

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.23
 * Apply paragraph pagination and spacing across adjacent blocks.
 */
function applyNeighbourRules(section: SectionState, profile: CreationProfile): void {
  // Profile styles that set their own space before: the space above a paragraph after a table is theirs.
  const spacedStyles = new Set(Object.entries(profile.paragraphStyles ?? {}).filter(([, style]) => style.spacingBeforePt !== undefined).map(([name]) => paragraphStyleId(name)));
  section.entries.forEach((entry, index) => {
    const previous = section.entries[index - 1];
    const previousLast = previous ? paragraphsOf(previous.blocks).at(-1) : undefined;
    const first = entry.blocks[0];
    if (entry.pageBreakBefore) {
      const start = first?.kind === 'table' ? first.rows[0]?.cells[0]?.blocks[0] : first;
      if (start?.kind === 'paragraph') start.pageBreakBefore = true;
    }
    if (entry.kind === 'signer' && previous?.kind !== 'signer' && first?.kind === 'paragraph') {
      first.spacing = { ...first.spacing, beforeTwips: twipsFromPt(FIRST_SIGNER_BEFORE_PT) };
    }
    if (keepsPreviousWithNext(keepNextKind(entry.kind), previous && keepNextKind(previous.kind)) && previousLast && previous?.blocks.at(-1) === previousLast) previousLast.keepNext = true;
    // A table ends without paragraph spacing; the next paragraph takes the house after-spacing above it, unless
    // its named style sets its own space before (zero included).
    if (previous?.blocks.at(-1)?.kind === 'table' && first?.kind === 'paragraph' && first.spacing?.beforeTwips === undefined
      && !(first.styleId !== undefined && spacedStyles.has(first.styleId))) {
      first.spacing = { ...first.spacing, beforeTwips: twipsFromPt(profile.spacingAfterPt) };
    }
  });
}

/** Said when the frontmatter's fill-ins line failed. */
const FILL_INS_NOT_RUN = 'fill-ins could not be read, so bracket fill-ins (fill-ins: brackets) were not checked.';
/** Said when the frontmatter's notes line failed and the source has notes to draft. */
const NOTES_MODE_NOT_RUN = 'notes could not be read, so the notes to draft were not checked; the rest of the source was checked with them set aside.';
/** Said when a plain-text reference scan was asked for and the source has errors. */
const LITERAL_NUMBERS_NOT_RUN = 'Whether each heading\'s literal number is the one heading-numbers gives it is reported only once the rest of the source has no error (a heading id collision does not hold it back), so an error elsewhere is not reported as a number to retype; validate again after fixing the errors above.';
const BARE_REFERENCES_NOT_RUN = 'The plain-text reference scan (--warn-on-bare-xref, --fail-on-bare-xref) did not run: it reads the numbers the document renders, and a source with errors is not rendered.';

/**
 * Where page breaks and sections stand among the top-level blocks, read off
 * the tree before anything renders so these errors are reported with the
 * grammar's (#1746): a page break is followed by a block that is not another
 * page break, a section or a table; a section follows a block and is followed
 * by one; and the document holds a block. A footnote body is no block of the
 * body, so a page break carries over it. Each misplaced tag is reported once.
 */
/**
 * The grammar's verdict on each text cross-reference, for the notes' rule
 * that refuses a comment on a text reference's target (#1746): the grammar
 * is run, for its verdict alone, on a fresh parse with the notes set aside,
 * and a reference the grammar refused where it sits does not count. One it
 * refuses is reported there, once. References are matched across the two
 * parses by their line and attributes, in order; one the notes set aside (in
 * a rationale's text) has no verdict and counts, as before. Undefined (every
 * reference counts) when the source has no text reference or no notes.
 */
function textReferencesTheGrammarAccepts(ast: MarkdocNode, source: string, options: CreationAstValidationOptions): ((xref: MarkdocNode) => boolean) | undefined {
  const key = (xref: MarkdocNode): string => JSON.stringify([xref.lines?.[0] ?? null, xref.attributes]);
  const textReferencesIn = (root: MarkdocNode): MarkdocNode[] => {
    const found: MarkdocNode[] = [];
    const collect = (current: MarkdocNode): void => {
      if (current.type === 'tag' && current.tag === 'xref' && current.attributes.show === 'text') found.push(current);
      current.children.forEach(collect);
    };
    collect(root);
    return found;
  };
  const textReferences = textReferencesIn(ast);
  if (textReferences.length === 0 || !sourceHasNotes(ast)) return undefined;
  const aside = Markdoc.parse(source);
  stripCreationNotes(aside);
  const accepted: MarkdocNode[] = [];
  collectCreationAstErrors(aside.children, { ...options, acceptedCrossReferences: accepted }, new CreationErrorCollector());
  const count = (nodes: readonly MarkdocNode[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const xref of nodes) counts.set(key(xref), (counts.get(key(xref)) ?? 0) + 1);
    return counts;
  };
  const checkedLeft = count(textReferencesIn(aside));
  const acceptedLeft = count(accepted);
  const refused = new Set<MarkdocNode>();
  for (const xref of textReferences) {
    const checked = checkedLeft.get(key(xref)) ?? 0;
    if (checked === 0) continue;
    checkedLeft.set(key(xref), checked - 1);
    const passed = acceptedLeft.get(key(xref)) ?? 0;
    if (passed > 0) acceptedLeft.set(key(xref), passed - 1);
    else refused.add(xref);
  }
  return (xref) => !refused.has(xref);
}

function collectBlockSequenceErrors(children: MarkdocNode[], errors: CreationErrorCollector, refused: ReadonlySet<MarkdocNode>): void {
  let sectionBlocks = 0;
  let blocks = 0;
  let reported = false;
  const report = (run: () => void): void => {
    if (!errors.check(run)) reported = true;
  };
  let footnoteBodies = 0;
  for (const node of children) {
    const tag = node.type === 'tag' ? node : soleInlineTag(node);
    if (tag?.tag === 'footnote') {
      footnoteBodies += 1;
      continue;
    }
    // A block the grammar refused is reported there, once: it counts as a block, and a refused page break or
    // section is not read as one (#1746).
    if (refused.has(node)) {
      sectionBlocks += 1;
      blocks += 1;
      continue;
    }
    if (tag?.tag === 'page-break') continue;
    if (tag?.tag === 'section') {
      if (sectionBlocks === 0) report(() => creationError('EMPTY_CREATION_SECTION', '{% section /%} must follow at least one block.', node));
      sectionBlocks = 0;
      continue;
    }
    sectionBlocks += 1;
    blocks += 1;
  }
  if (blocks === 0) {
    if (!reported) {
      report(() => creationError('EMPTY_CREATION_DOCUMENT', footnoteBodies > 0
        ? 'The source contains no blocks: a {% footnote %} body is not a block of the body; add the text that references it.'
        : 'The source contains no blocks.'));
    }
  } else if (sectionBlocks === 0) report(() => creationError('EMPTY_CREATION_SECTION', 'The last {% section /%} is followed by no blocks.'));
}

/**
 * Lower creation Markdoc to a docx-core DocumentSpec through the generic
 * markdocx engine: the closed grammar is validated first, the creation theme
 * and tag plugins render each top-level block, and this driver adds what the
 * engine leaves to its consumers (sections, page breaks and neighbour rules).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1162
 */
export function lowerCreationMarkdoc(rawSource: string, profileInput?: unknown, notesOptions: CreationNotesOptions = {}, options: CreationLoweringOptions = {}): CreationLowering {
  const { source, lines } = markdownFootnotes(rawSource);
  if (!lines.size) return lowerExpandedSource(source, profileInput, notesOptions, options);
  const authored = <T extends { line?: number }>(item: T): T => {
    const line = item.line === undefined ? undefined : lines.get(item.line);
    return line === undefined ? item : { ...item, line };
  };
  try {
    const result = lowerExpandedSource(source, profileInput, notesOptions, options);
    return {
      ...result,
      bareReferences: result.bareReferences.map(authored),
      autoCrossReferences: result.autoCrossReferences.map(authored),
      pageBreakWarnings: result.pageBreakWarnings.map(authored),
      runInHeadings: result.runInHeadings.map(authored),
      ...(result.tableOfContentsPages ? { tableOfContentsPages: authored(result.tableOfContentsPages) } : {}),
    };
  } catch (error) {
    if (!(error instanceof DocxMarkdocError)) throw error;
    const line = (error.details as { line?: number } | undefined)?.line;
    const message = (text: string) => text.replace(/\(first at line (\d+)\)/gu, (original, n: string) =>
      lines.has(Number(n)) ? '(first at line ' + lines.get(Number(n)) + ')' : original);
    const first = line === undefined ? error : makeCreationError(error.code, message(error.message).replace(/ \(line \d+\)$/u, ''), lines.get(line) ?? line);
    if (!(error instanceof CreationValidationError)) throw first;
    throw new CreationValidationError(first, error.issues.map(issue => ({ ...authored(issue), message: message(issue.message) })), error.notRun);
  }
}

function lowerExpandedSource(rawSource: string, profileInput: unknown, notesOptions: CreationNotesOptions, options: CreationLoweringOptions): CreationLowering {
  // With `auto-xref: true` (#1799) the source is lowered with its plain-text references linked; without it, as given.
  // Either way its ignorable x- tags (#1800) are removed first.
  const { originalLines, markerErrors, diagnosticSource } = removeIgnorableTags(rawSource);
  // A failed parse must reach the collector before signature expansion or link planning.
  if (markerErrors?.length) return lowerSource(diagnosticSource ?? rawSource, profileInput, notesOptions, { ...options, markerErrors, originalLines }).lowering;
  const auto = resolveAutoCrossReferences(rawSource, profileInput, notesOptions, options.scanBareReferences);
  const lowering = lowerSource(auto.source, profileInput, notesOptions, { ...options, originalLines }).lowering;
  const bareReferences = auto.partialLists.length === 0 ? lowering.bareReferences
    : [...lowering.bareReferences, ...auto.partialLists].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  const authored = <T extends { line?: number }>(warning: T): T => {
    const line = warning.line === undefined ? undefined : originalLines?.get(warning.line);
    return line === undefined ? warning : { ...warning, line };
  };
  return { ...lowering, bareReferences: bareReferences.map(authored), autoCrossReferences: auto.warnings.map(authored) };
}

type ResolvedAutoCrossReferences = {
  source: string;
  warnings: AutoCrossReferenceWarning[];
  edits: AutoCrossReferenceEdit[];
  partialLists: BareCrossReference[];
};
/** The last auto-xref result, keyed by its inputs: create, its oracle and the CLI read one source several times. */
let lastAutoCrossReferences: (ResolvedAutoCrossReferences & { key: string }) | undefined;

/**
 * The source as `auto-xref: true` (#1799) makes it: each plain-text reference
 * to a part of this document replaced in place by an `{% xref %}` whose cached
 * result is the typed text, every other reference left as typed, and a warning
 * for each reference left as text that could have been meant as a link. Each
 * edit stays on its own source line, so line numbers are unchanged, and the
 * literal heading numbers (#1798) are already removed from the source returned
 * when any edit is made. Without the key, or when the source does not lower
 * (the build then reports why), the source is returned as given, but for its
 * ignorable `x-` tags (#1800), which are always removed first. Every reader
 * of a created source reads it through here: the lowering, the source oracle
 * (read-back, round trip, cross-reference and PDF word checks) and so `pull`'s
 * base build.
 *
 * The edits are checked by lowering the edited source: a reference whose field
 * validation refuses where it stands is left as text, and if any paragraph or
 * footnote would read differently, no reference is linked. Both are warned.
 */
export function autoCrossReferencedSource(rawSource: string, profileInput?: unknown, notesOptions: CreationNotesOptions = {}): { source: string; warnings: AutoCrossReferenceWarning[] } {
  const { source, warnings } = resolveAutoCrossReferences(markdownFootnotes(rawSource).source, profileInput, notesOptions);
  return { source, warnings };
}

/**
 * The edits {@link autoCrossReferencedSource} applies, as offsets into the source with its ignorable tags
 * (`removeIgnorableTags`) and literal heading numbers (`resolveLiteralHeadingNumbers`) removed, in source order; empty when it changes nothing. `pull` maps each one's
 * typed text to the field the build holds for it, so a pulled source keeps the typed references.
 */
export function autoCrossReferenceEdits(rawSource: string, profileInput?: unknown, notesOptions: CreationNotesOptions = {}): AutoCrossReferenceEdit[] {
  return resolveAutoCrossReferences(rawSource, profileInput, notesOptions).edits;
}

function resolveAutoCrossReferences(givenSource: string, profileInput: unknown, notesOptions: CreationNotesOptions, scanBareReferences = false): ResolvedAutoCrossReferences {
  // Ignorable x- tags (#1800) are removed before anything else reads the source, so a reference with a tag inside
  // it ("Section {% x-a /%}2.01") reads, and links, as the source without the tag does.
  const rawSource = expandSignatureBlocks(removeIgnorableTags(givenSource).source, profileInput).source;
  const unchanged = { source: rawSource, warnings: [], edits: [], partialLists: [] };
  let enabled = false;
  try {
    enabled = parseCreationFrontmatter(Markdoc.parse(rawSource).attributes.frontmatter as string | undefined).autoXref === true;
  } catch {
    return unchanged;
  }
  if (!enabled) return unchanged;
  const key = JSON.stringify([rawSource, profileInput ?? null, notesOptions, scanBareReferences]);
  // Each caller gets its own copy, so changing a returned warning or edit never changes what a later caller reads.
  if (lastAutoCrossReferences?.key === key) return structuredClone({ source: lastAutoCrossReferences.source, warnings: lastAutoCrossReferences.warnings, edits: lastAutoCrossReferences.edits, partialLists: lastAutoCrossReferences.partialLists });
  const remember = (result: ResolvedAutoCrossReferences) => {
    const warnings = [...result.warnings].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    const edits = [...result.edits].sort((a, b) => a.start - b.start);
    lastAutoCrossReferences = structuredClone({ key, ...result, warnings, edits });
    return structuredClone({ ...result, warnings, edits });
  };
  let base: string;
  let planned: { lowering: CreationLowering; plan?: AutoCrossReferencePlan };
  try {
    const literals = readLiteralHeadingNumbers(rawSource);
    if (literals.mismatch) return unchanged;
    base = literals.source;
    planned = lowerSource(base, profileInput, notesOptions, { planAutoCrossReferences: true, scanBareReferences });
  } catch {
    return unchanged;
  }
  const warnings = [...planned.plan!.warnings];
  let edits = planned.plan!.edits;
  // Every paragraph and footnote as read back (an anchor's own text leaves its cross-references out, so it is not compared).
  const textOf = (lowering: CreationLowering) => JSON.stringify([lowering.projection.paragraphs, lowering.projection.footnotes]);
  const expected = textOf(planned.lowering);
  for (let attempt = 0; edits.length > 0; attempt += 1) {
    const edited = applyAutoCrossReferenceEdits(base, edits);
    let refusal: unknown;
    try {
      if (textOf(lowerSource(edited, profileInput, notesOptions).lowering) === expected) {
        const partialLists = edits.flatMap((edit) => planned.plan!.partialLists.get(edit) ?? []);
        return remember({ source: edited, warnings, edits, partialLists });
      }
    } catch (error) {
      refusal = error;
    }
    if (refusal === undefined) {
      warnings.push(...edits.map((edit) => droppedEditWarning(edit, 'linking the references would change the text of the document, so none was linked; please report this source.')));
      break;
    }
    // A field validation refuses where it stands: leave the references of the refused line as text and try again.
    const line = refusal instanceof DocxMarkdocError ? (refusal.details as { line?: number } | undefined)?.line : undefined;
    const atOrAfter = line === undefined ? [] : edits.filter((edit) => edit.line !== undefined && edit.line >= line);
    const firstLine = atOrAfter.length === 0 ? undefined : Math.min(...atOrAfter.map((edit) => edit.line!));
    const dropped = firstLine === undefined || attempt >= 20 ? edits : edits.filter((edit) => edit.line === firstLine);
    const why = refusal instanceof Error ? refusal.message : String(refusal);
    warnings.push(...dropped.map((edit) => droppedEditWarning(edit, `create refuses a field where it stands (${why}).`)));
    edits = edits.filter((edit) => !dropped.includes(edit));
  }
  return remember({ ...unchanged, warnings });
}

/**
 * The xref plugin with each reference's `suffix` (#1824) written just after its field, in the character style of the
 * field it follows, as the label before a bare number takes it (#1780): "Section 2.01(a)" reads as one reference
 * though "(a)" is text that never renumbers. A text reference takes none.
 */
function withCrossReferenceTrail(plugin: InlineTagPlugin, theme: CreationTheme): InlineTagPlugin {
  return {
    ...plugin,
    renderInline: (node, api, style) => {
      const runs = plugin.renderInline(node, api, style);
      const trail = crossReferenceTrail(node.attributes);
      const field = runs.find((run) => run.kind === 'crossReference');
      if (trail === '' || field === undefined) return runs;
      const styled = field.characterStyleId === undefined ? {} : { characterStyleId: field.characterStyleId };
      return [...runs, ...theme.renderText(trail, style).map((run) => (run.kind === 'text' ? { ...run, ...styled } : run))];
    },
  };
}

/**
 * The inputs of the last few lowering passes whose creation checks all passed (#1831). `create` lowers one source
 * several times (lint, then the build and its determinism check, the source oracle); its grammar checks, and for
 * a source with notes and a text cross-reference the grammar's extra pass on the source with the notes set aside,
 * run once and later passes reuse the verdict. Only a pass is remembered, so a failing source always reports
 * from a fresh run; the checks read nothing but these inputs, so a source they passed passes again.
 */
const passedValidations: string[] = [];
const PASSED_VALIDATIONS_KEPT = 16;

/**
 * The inputs the checks read: the source, the resolved profile (not the caller's object, which could serialize
 * as something other than what resolves) and the two notes options.
 */
function validationKey(rawSource: string, profile: CreationProfile, notesOptions: CreationNotesOptions): string {
  return JSON.stringify([rawSource, profile, notesOptions.mode ?? null, notesOptions.dangerouslyIncludeInternalComments === true]);
}

function rememberPassedValidation(key: string): void {
  const at = passedValidations.indexOf(key);
  if (at !== -1) passedValidations.splice(at, 1);
  passedValidations.push(key);
  if (passedValidations.length > PASSED_VALIDATIONS_KEPT) passedValidations.shift();
}

/** One lowering pass over a source; with `planAutoCrossReferences`, also the `auto-xref` edits it plans. */
function lowerSource(rawSource: string, profileInput: unknown, notesOptions: CreationNotesOptions = {}, options: LoweringPassOptions = {}): { lowering: CreationLowering; plan?: AutoCrossReferencePlan } {
  const profile = resolveCreationProfile(profileInput);
  // Every check records its errors and the next one runs, so one run reports them all (#1746); nothing
  // renders until all have passed. A check that needs what an earlier error broke does not run, and the
  // error says so.
  const errors = new CreationErrorCollector();
  // On a marker parse failure this pass receives unexpanded input. Signature
  // wording is literal. Mask literal lines if expansion fails.
  const expanded = options.markerErrors?.length ? errors.attempt(() => expandSignatureBlocks(rawSource, profileInput)) : undefined;
  const unreadBody = Boolean(options.markerErrors?.length && !expanded);
  if (expanded) rawSource = expanded.source;
  const key = validationKey(rawSource, profile, notesOptions);
  const validated = passedValidations.includes(key);
  if (!validated) errors.check(() => checkCreationSourceCharacters(rawSource));
  // Literal heading numbers (#1798) are removed first, so everything below reads the heading text alone; a number
  // that is not its heading's is reported only when the rest of the source has no error, as before (#1746).
  // When they cannot be read at all, that is reported and the rest is checked on the source as written.
  const literals = unreadBody ? undefined : errors.attempt(() => readLiteralHeadingNumbers(rawSource));
  for (const collision of literals?.collisions ?? []) errors.add(collision.error);
  const source = literals?.source ?? rawSource;
  let ast = unreadBody ? signatureBlockDocument(source.split('\n')) : Markdoc.parse(source);
  const { frontmatter, failedKeys } = readCreationFrontmatter(ast.attributes.frontmatter as string | undefined, errors, frontmatterFirstLine(source, ast.attributes.frontmatter as string | undefined));
  if (failedKeys.has('fill-ins')) errors.notRun(FILL_INS_NOT_RUN);
  const failed = (): never => {
    // The plain-text reference scan reads the numbers the document renders, which a failing source never reaches.
    if (options.scanBareReferences) errors.notRun(BARE_REFERENCES_NOT_RUN);
    errors.throwIfFailed(options.originalLines, options.markerErrors);
    throw new Error('unreachable: a failed creation check recorded no error');
  };
  // A Markdoc parse error leaves a tree nothing else can be checked on (an unclosed tag swallows what follows).
  for (const error of options.markerErrors ?? []) errors.add(error);
  if (collectParseErrors(ast.children, errors) || options.markerErrors?.length) {
    errors.notRun(PARSE_ERRORS_NOT_RUN);
    return failed();
  }
  // Read before notes resolution rewrites the tree: rationale blocks are skipped, anchors read through.
  // Only on request (--warn-on-bare-xref, --fail-on-bare-xref; #1741): by default typed references are the author's choice and are not scanned.
  // Under fill-ins: brackets a […] fill-in cannot hold an xref.
  const scanOptions = { bracketFillIns: frontmatter.fillIns === 'brackets' };
  const bareText = options.scanBareReferences && !options.planAutoCrossReferences ? findBareReferenceText(ast, source, scanOptions) : [];
  // auto-xref (#1799): the references to link, read from the same tree as the bare-reference scan.
  const autoText = options.planAutoCrossReferences ? findAutoReferenceText(ast, source, { ...scanOptions, scanBareReferences: options.scanBareReferences === true }) : undefined;
  // Smart quotes (#1801): after both scans, which find each text node in the source as typed, and before notes to
  // draft move any text, so a note's quotes curl where the note was written. The source reaching here already has
  // auto-xref's links, so a quote reads a linked reference as the word it was ("Section 2.01's").
  if (smartQuotesOn(profile)) curlSourceQuotes(ast);
  // Notes to draft resolve first, so the rest of the grammar sees footnotes, anchors or plain text (#1708).
  const originalIndex = new Map<MarkdocNode, number>();
  const notesModeUnread = failedKeys.has('notes') && notesOptions.mode === undefined && sourceHasNotes(ast);
  const astOptions: CreationAstValidationOptions = {
    source,
    fillIns: frontmatter.fillIns ?? 'markup',
    ...(frontmatter.headingNumbers ? { headingNumbers: frontmatter.headingNumbers } : {}),
    ...(failedKeys.has('heading-numbers') ? { headingNumbersUnread: true } : {}),
    ...(profile.paragraphStyles ? { paragraphStyles: profile.paragraphStyles } : {}),
    textWidthTwips: textWidthTwips(profile),
    labelBreakLevels: HEADING_FORMAT_LEVELS.filter((level) => profile.headingFormats?.[level]?.labelBreak === 'line'),
    ...(literals?.collisions ? { collidedIds: new Set(literals.collisions.map((collision) => collision.id)) } : {}),
  };
  // A source that passed has no refused text reference, so every one counts, as when this is not given.
  const acceptsTextReference = notesModeUnread || validated ? undefined : textReferencesTheGrammarAccepts(ast, source, astOptions);
  const notes: AppliedNotes | undefined = notesModeUnread ? undefined : errors.attempt(() => applyCreationNotes(ast, notesOptions, profile, originalIndex, frontmatter, acceptsTextReference));
  if (notesModeUnread) {
    // The notes mode decides what the notes become, and its line failed: check the rest without them.
    errors.notRun(NOTES_MODE_NOT_RUN);
    stripCreationNotes(ast);
  } else if (notes === undefined) {
    // The notes reported every error they found before rewriting the tree (#1829): check the rest of a fresh
    // parse with the notes set aside.
    ast = Markdoc.parse(source);
    stripCreationNotes(ast);
  }
  if (validated) canonicalizeCreationAttributes(ast.children);
  else {
    const refusedBlocks = collectCreationAstErrors(ast.children, astOptions, errors);
    collectBlockSequenceErrors(ast.children, errors, refusedBlocks);
  }
  // A literal number that is not its heading's is reported once nothing else failed (id collisions from the same
  // reading aside, which leave every number unchanged), as before #1746; otherwise a note says it waits.
  if (literals?.mismatch) {
    if (notes !== undefined && errors.count === (literals.collisions?.length ?? 0)) errors.add(literals.mismatch, (literals.mismatch.details as { line?: number } | undefined)?.line); // Its message names its line, as on main.
    else errors.notRun(LITERAL_NUMBERS_NOT_RUN);
  }
  if (errors.failed || notes === undefined) return failed();
  rememberPassedValidation(key);
  normalizeSoftBreaks(ast);
  trimAnnotationSpace(ast);
  // Run-in headings (#1782): each joins the paragraph after it, which renders into the heading's paragraph.
  const runIn = runInHeadingJoins(ast.children, profile);
  const runInHeadingOf = new Map([...runIn.joins].map(([heading, body]) => [body, heading]));
  const headingEntries = new Map<MarkdocNode, Entry>();

  // Footnote bodies render where their {% fnref /%} sits; the blocks
  // themselves add nothing to the body. Validation paired every id.
  const footnoteBodies = new Map<string, MarkdocNode>();
  for (const node of ast.children) {
    const tag = node.type === 'tag' ? node : soleInlineTag(node);
    if (tag?.tag === 'footnote') footnoteBodies.set(String(tag.attributes.id), tag);
  }

  const theme = new CreationTheme(profile, frontmatter.fillIns ?? 'markup', frontmatter.headingNumbers);
  const tocTag = ast.children.map((node) => (node.type === 'tag' ? node : soleInlineTag(node))).find((tag) => tag?.tag === 'toc');
  theme.tableOfContents = tocTag !== undefined;
  // `{% toc page-numbers=true /%}` (#1781): a page number after each entry, cached from options.tableOfContentsPages.
  const tocPageNumbers = tocTag?.attributes['page-numbers'] === true;
  // Comments mode: each anchor's comments carry the document's author and creation date, never the clock.
  const createdIso = frontmatter.date ? creationTimestamp(frontmatter.date) : CREATION_EPOCH_ISO;
  const anchorNotes = new Map([...notes.comments].map(([id, texts]) => [id, texts.map((text) => ({ text, ...(frontmatter.author ? { author: frontmatter.author } : {}), dateIso: createdIso }))]));
  const plugins = creationPlugins(theme, footnoteBodies, anchorNotes);
  let api!: RenderApi;
  api = createMarkdocxRenderer({
    theme,
    ...plugins,
    inlineTags: plugins.inlineTags.map((plugin) => (plugin.tag === 'xref' ? withCrossReferenceTrail(plugin, theme) : plugin)),
    hardBreaks: 'line',
    // `emphasisFormats` (#1801): how `**…**` and `*…*` format their text.
    emphasisFormats: emphasisFormatsOf(profile),
    transformBlock: (node, state) => {
      if (node.type === 'list') theme.beginList(node);
      if (node.type === 'blockquote') {
        return node.children.map((child) => theme.styledParagraph(CREATION_STYLE.quote, api.renderInlineChildren(child, {})));
      }
      const tag = soleInlineTag(node);
      if (tag) return plugins.blockTags.find((plugin) => plugin.tag === tag.tag)!.renderBlock(tag, api, state);
      return null;
    },
  });

  const firstFooter = frontmatterFooter(frontmatter);
  const firstHeader: HeaderDeclaration | undefined = frontmatter.header || frontmatter.headerFirst
    ? { ...(frontmatter.header ? { text: frontmatter.header } : {}), ...(frontmatter.headerAlign ? { align: frontmatter.headerAlign } : {}), ...(frontmatter.headerFirst ? { first: frontmatter.headerFirst } : {}) }
    : undefined;
  const sections: SectionState[] = [{ entries: [], ...(firstFooter ? { footer: firstFooter } : {}), ...(firstHeader ? { header: firstHeader } : {}) }];
  const pageBreakWarnings: CreationLowering['pageBreakWarnings'] = [];
  const warnBreak = (node: MarkdocNode, code: CreationLowering['pageBreakWarnings'][number]['code'], message: string): void => {
    const line = lineOf(node);
    pageBreakWarnings.push({ code, message, ...(line === undefined ? {} : { line }) });
  };
  let pendingPageBreak: MarkdocNode | null = null;
  let titleBlocks: BlockSpec[] | undefined;
  // Each target's id by its bookmark name.
  const targetIds = new Map<string, string>();
  for (const [position, node] of ast.children.entries()) {
    const nodeIndex = originalIndex.get(node) ?? position;
    const tag = node.type === 'tag' ? node : soleInlineTag(node);
    const current = sections.at(-1)!;
    // A footnote body is not a block of the body: a pending page break
    // carries over it to the next block.
    if (tag?.tag === 'footnote') continue;
    if (tag?.tag === 'page-break') {
      if (pendingPageBreak) {
        warnBreak(node, 'DUPLICATE_PAGE_BREAK', 'Collapsed consecutive page breaks to one.');
        continue;
      }
      pendingPageBreak = node;
      continue;
    }
    if (tag?.tag === 'section') {
      if (pendingPageBreak) {
        warnBreak(pendingPageBreak, 'PAGE_BREAK_BEFORE_SECTION', 'Dropped the redundant page break because the section starts a new page.');
        pendingPageBreak = null;
      }
      const footer = sectionFooter(tag.attributes);
      const header = sectionHeader(tag.attributes);
      const start = tag.attributes['page-number-start'] as number | undefined;
      sections.push({ entries: [], ...(footer ? { footer } : {}), ...(header ? { header } : {}), ...(start === undefined ? {} : { pageNumberStart: start }) });
      continue;
    }
    const blocks = api.renderBlocks([node], { listDepth: 0 });
    bookmarkTargets(node, blocks, targetIds);
    const runInHeading = runInHeadingOf.get(node);
    if (runInHeading) {
      // Only footnote bodies, which make no entry, can sit between a run-in heading and its paragraph.
      const heading = headingEntries.get(runInHeading)!;
      theme.joinRunInHeading(heading.blocks[0] as ParagraphSpec, blocks[0] as ParagraphSpec, headingFormatLevel(runInHeading)!);
      continue;
    }
    const kind = kindOf(node);
    if (kind === 'title' && titleBlocks === undefined) titleBlocks = blocks;
    current.entries.push({ kind, ...(lineOf(node) === undefined ? {} : { line: lineOf(node)! }), blocks, pageBreakBefore: pendingPageBreak !== null, node: nodeIndex });
    if (runIn.joins.has(node)) headingEntries.set(node, current.entries.at(-1)!);
    pendingPageBreak = null;
  }
  if (pendingPageBreak) warnBreak(pendingPageBreak, 'DANGLING_PAGE_BREAK', 'Dropped the final page break because no body block follows it.');
  for (const section of sections) applyNeighbourRules(section, profile);

  const margin = twipsFromIn(profile.marginsIn);
  // A section that declares no header or footer inherits the one before it, as in Word, first-page
  // variants included. With `header-first` or `footer-first` in effect the section has w:titlePg, and Word
  // and LibreOffice then show only the first-page slots on its first page, never falling back to the
  // default ones. So both slots are written for each such section: the variant where there is one, and a
  // copy of the section's header or footer otherwise, so the first page never silently loses either.
  const effective: Array<{ header?: HeaderDeclaration; footer?: FooterDeclaration }> = [];
  for (const [index, section] of sections.entries()) {
    const header = section.header ?? effective[index - 1]?.header;
    const footer = section.footer ?? effective[index - 1]?.footer;
    effective.push({ ...(header ? { header } : {}), ...(footer ? { footer } : {}) });
  }
  const firstPageOff = (index: number) => effective[index]!.header?.first !== undefined || effective[index]!.footer?.first !== undefined;
  const styles = creationStyles(profile, { header: sections.some((section) => section.header !== undefined), tableOfContents: theme.tableOfContents, tableOfContentsPageNumbers: tocPageNumbers });
  const specSections: SectionSpec[] = sections.map((section, index) => {
    const blocks = section.entries.flatMap((entry) => entry.blocks);
    const isFinal = index === sections.length - 1;
    const titlePage = firstPageOff(index);
    const { header: runningHeader, footer: runningFooter } = effective[index]!;
    const headers = {
      ...(section.header ? { default: headerSpec(section.header) } : {}),
      ...(titlePage && runningHeader ? { first: headerSpec(firstPageHeader(runningHeader)) } : {}),
    };
    const footers = {
      ...(section.footer ? { default: footerSpec(section.footer, profile) } : {}),
      ...(titlePage && runningFooter ? { first: footerSpec(firstPageFooter(runningFooter), profile) } : {}),
    };
    const pageNumbering = sectionPageNumbering(runningFooter, section.pageNumberStart);
    return {
      ...(pageNumbering ? { pageNumbering } : {}),
      page: {
        sizeTwips: { w: PAGE_WIDTH_TWIPS, h: PAGE_HEIGHT_TWIPS },
        marginsTwips: { top: margin, right: margin, bottom: margin, left: margin, header: 720, footer: 720, gutter: 0 },
      },
      ...(isFinal ? {} : { breakType: 'nextPage' as const }),
      ...(titlePage ? { titlePg: true } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(Object.keys(footers).length > 0 ? { footers } : {}),
      blocks,
    };
  });
  const references = referenceTexts(specSections, theme.numbering);
  // The numbers xref would show, from the same computation that writes each REF field's cached result.
  const numberedTargets = bareText.length === 0 ? [] : [...references.texts].flatMap(([bookmark, text]) => (text.full === undefined ? [] : [{ id: targetIds.get(bookmark) ?? bookmark, full: text.full }]));
  const bareReferences = resolveBareReferences(bareText, numberedTargets);
  const autoTargets: AutoTarget[] = autoText === undefined ? [] : [...references.texts].flatMap(([bookmark, text]) => (text.full === undefined ? [] : [{
    id: targetIds.get(bookmark) ?? bookmark,
    full: text.full,
    ...(text.bare === undefined ? {} : { bare: text.bare }),
    kind: text.bare !== undefined ? 'heading' as const : text.numId?.startsWith(RUN_IN_NUM_ID_PREFIX) ? 'run-in' as const : 'list' as const,
  }]));
  const plan = autoText === undefined ? undefined : planAutoCrossReferences(autoText, autoTargets, profile.crossReference?.styleAutoLabel);
  const toc = fillTableOfContents(specSections, theme, references, tocPageNumbers, options.tableOfContentsPages);
  if (toc) {
    // The entry that rendered the placeholder holds its paragraphs too, for `paragraphEntries`.
    const entry = sections.flatMap((section) => section.entries).find((candidate) => candidate.blocks.includes(toc.placeholder))!;
    entry.blocks.splice(entry.blocks.indexOf(toc.placeholder), 1, ...toc.paragraphs);
  }
  // Select after TOC expansion, so the actual final paragraph's style decides.
  // A justified content paragraph keeps its ordinary paragraph mark: its own
  // collapsed structural paragraph carries the section mark instead (#1425).
  for (const [index, section] of specSections.entries()) {
    if (index === specSections.length - 1) continue;
    const last = section.blocks.at(-1);
    // Through the style's basedOn chain: a profile style based on Body Text is justified when the body is.
    const alignment = last?.kind === 'paragraph' ? last.alignment ?? styleAlignment(styles, last.styleId) : undefined;
    section.breakPlacement = last?.kind === 'table' || alignment === 'justify' ? 'ownParagraph' : 'lastParagraph';
  }
  const generatedTrailingParagraph = (section: SectionSpec, index: number): boolean =>
    section.blocks.at(-1)?.kind === 'table'
    || (index < specSections.length - 1 && section.breakPlacement === 'ownParagraph');
  const titleText = titleBlocks ? projectBlocks(titleBlocks, undefined, references).paragraphs[0] : undefined;
  const projected: BlockProjection = { paragraphs: [], layouts: [], footnoteReferences: [], footnotes: [] };
  for (const [index, section] of specSections.entries()) {
    projectBlocks(section.blocks, projected, references);
    if (generatedTrailingParagraph(section, index)) {
      projected.paragraphs.push('');
      projected.layouts.push(null);
    }
  }
  // The profile's footnote text style replaces docx-core's built-in one, declared only where a note uses it.
  const footnoteStyle = footnoteTextStyle(profile);
  if (footnoteStyle && projected.footnotes.length > 0) styles.push(footnoteStyle);
  const { paragraphs } = projected;
  const paragraphEntries: number[] = [];
  const countParagraphs = (blocks: readonly BlockSpec[]): number => blocks.reduce((sum, block) => sum
    + (block.kind === 'table' ? block.rows.reduce((cells, row) => cells + row.cells.reduce((total, cell) => total + countParagraphs(cell.blocks), 0), 0) : 1), 0);
  for (const [index, section] of sections.entries()) {
    for (const entry of section.entries) paragraphEntries.push(...Array.from({ length: countParagraphs(entry.blocks) }, () => entry.node));
    if (generatedTrailingParagraph(specSections[index]!, index)) paragraphEntries.push(-1);
  }
  if (paragraphEntries.length !== paragraphs.length) throw new Error('the lowering lost track of which block a paragraph came from');
  const title = frontmatter.title ?? titleText;
  const spec: DocumentSpec = {
    meta: {
      ...(title ? { title } : {}),
      ...(frontmatter.author ? { author: frontmatter.author } : {}),
      ...(frontmatter.subject ? { subject: frontmatter.subject } : {}),
      ...(frontmatter.description ? { description: frontmatter.description } : {}),
      ...(frontmatter.keywords ? { keywords: frontmatter.keywords } : {}),
      ...(frontmatter.category ? { category: frontmatter.category } : {}),
      createdIso: frontmatter.date ? creationTimestamp(frontmatter.date) : CREATION_EPOCH_ISO,
      ...(frontmatter.modified ? { modifiedIso: creationTimestamp(frontmatter.modified) } : {}),
      ...(frontmatter.lastModifiedBy ? { lastModifiedBy: frontmatter.lastModifiedBy } : {}),
      ...(frontmatter.application === undefined ? {} : { application: frontmatter.application }),
    },
    defaults: creationDefaults(profile),
    styles,
    ...(theme.numbering.length > 0 ? { numbering: [...theme.numbering] } : {}),
    // A justified line that ends in a manual line break (`\`) is not stretched
    // to the text width (#1196); Word and LibreOffice both honour it.
    compatibility: { doNotExpandShiftReturn: true },
    sections: specSections,
  };
  const lowering: CreationLowering = {
    spec,
    projection: {
      paragraphs,
      layouts: projected.layouts,
      footnoteReferences: projected.footnoteReferences,
      footnotes: projected.footnotes,
      footers: sections.map((section) => (section.footer ? footerLines(section.footer) : null)),
      headers: sections.map((section) => (section.header ? [section.header.text ?? ''] : null)),
      firstPage: sections.map((_, index) => {
        if (!firstPageOff(index)) return null;
        const { header, footer } = effective[index]!;
        return { header: header ? [firstPageHeader(header).text ?? ''] : null, footer: footer ? footerLines(firstPageFooter(footer)) : null };
      }),
    },
    frontmatter,
    profile,
    blocks: sections.flatMap((section, index) => section.entries.map((entry) => ({ kind: entry.kind, ...(entry.line === undefined ? {} : { line: entry.line }), section: index }))),
    paragraphEntries,
    notes: {
      settings: notes.settings,
      anchors: notes.anchors.map((anchor) => ({
        id: anchor.id,
        text: anchor.text,
        notes: anchor.rationales.map((rationale) => ({ visibility: rationale.visibility, rendered: noteRendering(rationale, notes.settings), metadata: Object.keys(rationale.metadata) })),
      })),
    },
    bareReferences,
    autoCrossReferences: [],
    runInHeadings: runIn.warnings,
    pageBreakWarnings,
    ...(toc && tocPageNumbers ? { tableOfContentsPages: { entries: toc.paragraphs.length, cached: options.tableOfContentsPages ? [...options.tableOfContentsPages] : null, ...(lineOf(tocTag!) === undefined ? {} : { line: lineOf(tocTag!)! }) } } : {}),
  };
  return { lowering, ...(plan ? { plan } : {}) };
}
