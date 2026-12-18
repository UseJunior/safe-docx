import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import type { PdfWordBox } from '../pdf/plain-render.js';
import { keepsPreviousWithNext, runInKeepsWithNext } from './keep-next-rules.js';
import { parseCreationFrontmatter } from './validate.js';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { autoCrossReferencedSource } from './lower.js';
import { applyCreationNotes, type CreationNotesOptions } from './notes.js';
import { HEADING_FORMAT_LEVELS, resolveCreationProfile, titleHeadingFormatting } from './profile.js';
import { curlSourceQuotes, markSourceQuotes, smartQuotesOn } from './smart-quotes.js';
import { CROSS_REFERENCE_STAND_IN, RUN_IN_HEADING_END, runInHeadingJoins } from './run-in-headings.js';

/**
 * Independent round-trip oracle for `docx-markdoc create` (#1185).
 *
 * The expected text comes ONLY from the original Markdoc source, read here
 * with its own small walker. It never touches the lowering, the markdocx
 * engine, the creation theme or the DocumentSpec, so a lowering that drops a
 * word, paragraph, table cell or footer cannot also drop it from the
 * expectation. The actual text comes from re-importing the created DOCX
 * through `docx-markdoc import`.
 *
 * The oracle encodes only the documented layout contract of the grammar:
 * - a signer is a 30-underscore signature line, a line break, the name, then
 *   a tab and the date;
 * - a `{% fill %}` renders its text inside brackets;
 * - list numbers are generated and are not part of the paragraph text; an
 *   ordered list numbers `1.`, then `(a)`, then `(i)` by depth (top-level
 *   lists start at their first marker, nested lists at 1), and bullets are
 *   `•`, `◦`, `▪`;
 * - a table's first row is its header and repeats on continuation pages;
 * - a footer page number is a PAGE field, and pages number continuously from 1;
 *   `page-number-format: dashed` shows it as `- 1 -` and `page-of-total` as
 *   `Page 1 of 3`, the total a NUMPAGES field; `footer-layout: one-line`
 *   puts the footer text, a tab and the number in one paragraph;
 * - a header is one paragraph of its text; a section that declares no header
 *   or footer inherits the previous one, first-page variants included; with
 *   `header-first` or `footer-first` in effect, a section's first page shows
 *   the variant (its text, or nothing for `none`; a footer variant keeps the
 *   page number) where there is one, and the section's own header or footer
 *   where there is not;
 * - a `{% fnref /%}` adds no text to its paragraph; its `{% footnote %}` body
 *   becomes a note numbered 1, 2, 3, … in the order of the references, and
 *   the body blocks themselves are not body paragraphs;
 * - a `{% xref to="id" /%}` shows the list number of the item marked
 *   `{% #id %}` as Word shows a REF field with `\w` (full context): the
 *   numbers of the item and its ancestors joined, with the period of `1.`
 *   dropped (`2`, `2(b)`, `2(b)(ii)`); `number="paragraph"` shows the item's
 *   own number (`\n`: `2`, `(b)`, `(ii)`); `format="section"` puts
 *   `Section ` before it; `number="relative"` shows the full number less
 *   the leading levels the target shares with where the xref sits (Word's
 *   `\r`): its position is the last numbered paragraph of the target's own
 *   list at or before the xref's paragraph, the target's own number is
 *   always kept, and in a footnote the number is shown in full (`(b)` from
 *   inside `2(a)`, `(ii)` from `2(b)(i)` or from the target itself, `2(b)`
 *   from `3(a)` or after a restarted list); `number="bare"` shows the full
 *   number of a numbered heading, or of a clause under a Section, without
 *   the word of its label (Word's `\w \t`: `1.01` for `Section 1.01`, `II`
 *   for `ARTICLE II`, `1.02(b)` for `Section 1.02(b)`). LibreOffice ignores
 *   `\t`, so create renders the PDF from a copy whose bare fields hold their
 *   cached text, and both readers show the bare number. An ordered list continues the
 *   ordered list before it as one Word list when its first marker is that
 *   list's next number; under numbered headings the headings and their
 *   clauses are one list;
 * - a `{% xref to="id" show="text" /%}` shows the text of the heading or
 *   list item marked `{% #id %}` (a REF field with no number switch): its
 *   inline text as this walker reads it, a fill in its brackets, without its
 *   number, without its footnote reference marks, and without the
 *   whitespace the `{% #id %}` annotation leaves at its end;
 * - with frontmatter `heading-numbers: legal`, each `##` heading is labelled
 *   `ARTICLE I`, `ARTICLE II`, … and each `###` `Section <article>.<nn>`
 *   (`Section 2.04`), restarting under each Article; an ordered list under
 *   a numbered heading numbers `(a)`, `(i)`, `(A)` by depth, its markers
 *   counted from 1 under each heading; an xref to a numbered heading shows
 *   its label in both forms, and to such a clause its label after the
 *   Section it is in (`Section 2.04(b)(i)`), or after the Article when no
 *   Section of that Article precedes it (`ARTICLE II(a)`);
 * - each paragraph of a `{% paragraph-layout %}` is a body paragraph carrying, in its own
 *   `w:pPr`, the tag's `style` as `w:pStyle` (the style name without its spaces),
 *   the tag's alignment as `w:jc` (`justify` is `both`) and its
 *   indents as `w:ind` in twips (1440 to the inch): `indent-left` as
 *   `w:left`, `indent-first` as `w:firstLine`, `indent-hanging` as `w:hanging`,
 *   and its `tabs` as `w:tabs`, one `w:tab` per stop in the order written, its
 *   position in twips, its alignment as `w:val` and a leader other than `none`
 *   as `w:leader`; each TAB character of its text is a `w:tab` run
 *   (see {@link SourceBodyEntry.layout});
 *   no other body paragraph sets alignment, indents or tab stops directly.
 */

/** The only normalization applied before comparing; anything wider could hide an omission. */
export const ORACLE_NORMALIZATION =
  'Unicode NFC; every run of whitespace (space, tab, line break, no-break space) becomes one space; leading and trailing whitespace is trimmed. Nothing else: no case folding, no punctuation removal, no deduplication. Empty paragraphs are dropped on both sides.';

export function normalizeOracleText(text: string): string {
  return text.normalize('NFC').replace(/[\s ]+/gu, ' ').trim();
}

/** Contract constant, duplicated on purpose: a renderer change to the signature line must show up here. */
const SIGNATURE_LINE = '_'.repeat(30);
/** Marker for a footer PAGE field in the expected projection; any decimal page number satisfies it. */
export const PAGE_NUMBER_FIELD = '\u0000PAGE';
/** Marker for a footer NUMPAGES field (the page count) in the expected projection; any decimal number satisfies it. */
export const PAGE_COUNT_FIELD = '\u0000NUMPAGES';
/** What a field marker matches in a read-back line: a page number in decimal or roman numerals, or a page count. */
const PAGE_NUMBER_PATTERN = '(?:\\d+|[ivxlcdm]+|[IVXLCDM]+)';
/** Every field marker in an expected header or footer line. */
const FIELD_MARKERS = /\u0000(?:PAGE|NUMPAGES)(?![A-Z])/gu;
const hasFieldMarker = (text: string) => /\u0000(?:PAGE|NUMPAGES)(?![A-Z])/u.test(text);

/**
 * The page number a `page-number-format` shows, written with field markers.
 * Contract constants, duplicated on purpose from the lowering.
 */
const PAGE_NUMBER_TEXT: Record<string, string> = {
  plain: PAGE_NUMBER_FIELD,
  dashed: `- ${PAGE_NUMBER_FIELD} -`,
  'page-of-total': `Page ${PAGE_NUMBER_FIELD} of ${PAGE_COUNT_FIELD}`,
  'lower-roman': PAGE_NUMBER_FIELD,
  'upper-roman': PAGE_NUMBER_FIELD,
};

/** The page numerals of each `page-number-format`: roman for the roman formats, decimal otherwise. */
export type PageNumeral = 'decimal' | 'lower-roman' | 'upper-roman';

/** A page number as the PDF prints it in `numeral`. */
export function pageNumeral(n: number, numeral: PageNumeral): string {
  if (numeral === 'decimal') return String(n);
  const lower = roman(n);
  return numeral === 'lower-roman' ? lower : lower.toUpperCase();
}

export type SourceBodyEntry = {
  text: string;
  /** 1-based source line. */
  line?: number;
  cell?: true;
  /** Section index (0-based); a `{% section %}` tag starts the next one. */
  section?: number;
  /** The generated label shown before this paragraph (`1.`, `(a)`, `(i)`, `•`, `ARTICLE II`, `Section 2.04`, …). */
  marker?: string;
  /** Table membership: which table (0-based, in order) and which row (0 = the repeating header row). */
  table?: { id: number; row: number };
  /** Offsets in `text` of the footnote references in this paragraph, in order. */
  footnoteMarks?: number[];
  /** Notes to draft kept as comments (#1708): each `{% ntd %}` anchor in this paragraph, by id, and where its text starts and ends in `text`. */
  noteAnchors?: Array<{ id: string; start: number; end: number }>;
  /** A paragraph of the table of contents' cached result: one generated entry, not source text. */
  tableOfContents?: true;
  /**
   * For a paragraph of a `{% paragraph-layout %}`: its profile style (`w:pStyle`), direct `w:jc`, `w:ind`, `w:keepNext`
   * and `w:keepLines` as one token, `pStyle=<id>` then `jc=<val>` then `ind.left=<twips>`, `ind.firstLine=<twips>` and `ind.hanging=<twips>`, then
   * `tab.<align>=<twips>` (`/<leader>` after it for a leader) for each stop of `tabs`, then
   * `keepNext` and `keepLines` for `keep-with-next` and `keep-lines`, and last `tabRuns=<count>` when its text holds
   * TAB characters (`jc=left ind.left=720 ind.hanging=720 tab.right=9360/dot keepNext tabRuns=1`), in the form the
   * read-back writes. A run-in heading's paragraph (#1782) has {@link RUN_IN_HEADING_LAYOUT}, as it is not kept
   * with the next paragraph as its heading style would keep it. Absent on every other paragraph.
   */
  layout?: string;
  /**
   * Create sets `w:keepNext` on this paragraph by its own rule, not the source's flags: it is the last
   * paragraph before a legend or a first signer, or a run-in article. The round trip admits a
   * read-back `keepNext` the source does not write only here.
   */
  generatedKeepNext?: true;
  /**
   * For a `{% paragraph-layout %}` paragraph whose stops have a leader: the offsets in `text` of the TABs its own text
   * holds (not those a cross-reference copies), and the characters its stops' leaders draw (`.`, `-`, `_`).
   */
  leaderTabs?: { offsets: number[]; leaders: string };
  /** A signature block's paragraph (a following signer is not a first signer). */
  signer?: true;
  /**
   * A `##` or `###` heading whose level the style profile's `headingFormats`
   * shows in capitals (`w:caps`): the text stays as written, and a rendered
   * PDF shows it, and its label, upper-cased (#1758). Likewise a `#` heading
   * whose kind, `title` or `unnumbered`, does (#1796).
   */
  caps?: true;
  /**
   * With `caps`, for a run-in heading's paragraph (#1782): where in `text` the heading ends, its period included.
   * Only the label and the text before it show in capitals; the body text after it is shown as written.
   */
  capsEnd?: number;
  /**
   * For a run-in heading's paragraph (#1782): where in `text` the heading ends, its period included. The body text
   * after it runs on in the same paragraph, so a contents entry's placement is judged by the heading's words alone (#1837).
   */
  runInHeadingEnd?: number;
};

/** The layout token of a run-in heading's paragraph (#1782): `w:keepNext w:val="0"` over its heading style's keep. */
export const RUN_IN_HEADING_LAYOUT = 'keepNext=off';

/** The character each tab leader draws, as LibreOffice exports it to a PDF text layer. */
const LEADER_CHARACTERS: Readonly<Record<string, string>> = { dot: '.', hyphen: '-', underscore: '_' };

/** `w:jc` values of the `{% paragraph-layout align %}` words, duplicated on purpose from the lowering. */
const LAYOUT_JC: Readonly<Record<string, string>> = { left: 'left', center: 'center', right: 'right', justify: 'both' };

/**
 * The OOXML spellings `{% paragraph-layout %}` accepts for its flags (`keepNext=true` is
 * `keep-with-next=true`), duplicated on purpose from the validator's attribute specs, so the
 * round trip does not read the source through the code it checks. Validation has already
 * refused a tag that gives both spellings.
 */
const LAYOUT_FLAG_ALIASES = { 'keep-with-next': 'keepNext', 'keep-lines': 'keepLines' } as const;

/** A `{% paragraph-layout %}` attribute's text: a number (`indent-left=0.5`) reads as its decimal text. */
function layoutWord(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value : undefined;
}

/**
 * The `tab.<align>=<twips>[/<leader>]` parts of a `tabs` value (`"3 center, 6.5 right dot"`): comma-separated stops,
 * each a position in inches, an alignment and an optional leader. Duplicated on purpose from the grammar's parser;
 * validation has already refused a malformed value.
 */
function sourceTabStops(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value.split(',').map((stop) => {
    const [position = '', align = '', leader = 'none'] = stop.trim().split(/\s+/u);
    return `tab.${align}=${Math.round(Number(position) * 1440)}${leader === 'none' ? '' : `/${leader}`}`;
  });
}

/**
 * The TAB characters written in a paragraph's own text, read from its inline nodes (`{% fill %}`, `{% literal %}`
 * and formatting included): each becomes a tab run. A TAB that a text cross-reference copies from its target is
 * not the paragraph's own and is not counted; the lowering writes it inside the reference's result.
 */
function authoredTabCount(node: MarkdocNode): number {
  if (node.type === 'tag' && node.tag === 'xref') return 0;
  const own = node.type === 'text' && typeof node.attributes.content === 'string' ? node.attributes.content.split('\t').length - 1 : 0;
  return own + node.children.reduce((sum, child) => sum + authoredTabCount(child), 0);
}

/**
 * The characters the leaders of a `{% paragraph-layout %}` paragraph's tab stops draw (`.` for `dot`, `-` for
 * `hyphen`, `_` for `underscore`), from its named style's stops and its own: which stop a TAB reaches depends on
 * how far the text before it runs, so any of them may be drawn at any TAB.
 */
function sourceLeaderCharacters(node: MarkdocNode, styleStops: readonly { leader: string }[]): string {
  const leaders = new Set<string>();
  const add = (leader: string | undefined) => {
    if (leader !== undefined && LEADER_CHARACTERS[leader]) leaders.add(LEADER_CHARACTERS[leader]);
  };
  for (const stop of styleStops) add(stop.leader);
  if (typeof node.attributes.tabs === 'string') for (const stop of node.attributes.tabs.split(',')) add(stop.trim().split(/\s+/u)[2]);
  return [...leaders].join('');
}

/** Stands in for a TAB the paragraph's own text holds while its offsets are read (creation refuses U+0008). */
const AUTHORED_TAB = '\u0008';

/**
 * The offsets, in the scanned text of `raw`, of the TABs a paragraph's own text holds: a TAB inside a
 * cross-reference's result is copied from its target, and the lowering writes it there, not as a tab of this
 * paragraph. Undefined if the offsets cannot be read, so no leader is expected and the PDF check fails rather
 * than guesses.
 */
function authoredTabOffsets(raw: string): number[] | undefined {
  let inReference = false;
  let marked = '';
  for (const char of raw) {
    if (char === XREF_OPEN) inReference = true;
    else if (char === XREF_CLOSE) inReference = false;
    marked += char === '\t' && !inReference ? AUTHORED_TAB : char;
  }
  const scanned = scanMarks(marked).text;
  if (scanned.length !== scanMarks(raw).text.length) return undefined;
  const offsets: number[] = [];
  for (let at = scanned.indexOf(AUTHORED_TAB); at !== -1; at = scanned.indexOf(AUTHORED_TAB, at + 1)) offsets.push(at);
  return offsets;
}

/**
 * The layout token a `{% paragraph-layout %}` tag's attributes call for, read straight from the source, for a
 * paragraph of it with `tabs` TAB characters of its own, counted as tab runs.
 */
function sourceParagraphLayout(node: MarkdocNode, tabs: number): string {
  const parts: string[] = [];
  // A named profile style is the paragraph's w:pStyle, its ID the name without spaces (contract, duplicated on
  // purpose from the profile): the tag's other attributes are written directly, over the style.
  if (typeof node.attributes.style === 'string') parts.push(`pStyle=${node.attributes.style.replace(/ /gu, '')}`);
  const align = layoutWord(node.attributes.align);
  if (align !== undefined) parts.push(`jc=${LAYOUT_JC[align] ?? align}`);
  const twips = (key: string) => {
    const inches = layoutWord(node.attributes[key]);
    return inches === undefined ? undefined : Math.round(Number(inches) * 1440);
  };
  const left = twips('indent-left');
  const firstLine = twips('indent-first');
  const hanging = twips('indent-hanging');
  if (left !== undefined) parts.push(`ind.left=${left}`);
  if (firstLine !== undefined) parts.push(`ind.firstLine=${firstLine}`);
  if (hanging !== undefined) parts.push(`ind.hanging=${hanging}`);
  parts.push(...sourceTabStops(node.attributes.tabs));
  const flag = (name: keyof typeof LAYOUT_FLAG_ALIASES) => node.attributes[name] === true || node.attributes[LAYOUT_FLAG_ALIASES[name]] === true;
  if (flag('keep-with-next')) parts.push('keepNext');
  if (flag('keep-lines')) parts.push('keepLines');
  if (tabs > 0) parts.push(`tabRuns=${tabs}`);
  return parts.join(' ');
}

/** A footnote as written in the source: its id and its paragraphs' text. */
export type SourceFootnote = { id: string; paragraphs: string[] };

export type SourceProjection = {
  /** Body paragraphs in reading order, with the source line they came from; table cells are marked. */
  body: SourceBodyEntry[];
  /** Per section: the declared footer paragraphs, or null when the section declares none (it then inherits). */
  footers: Array<string[] | null>;
  /** Per section: the declared header paragraphs, or null when the section declares none (it then inherits). Absent means none anywhere. */
  headers?: Array<string[] | null>;
  /**
   * Per section: null when its first page shows its header and footer; with
   * `header-first` or `footer-first` in effect, its first page's header and
   * footer (null when the section has none). Absent when no section has one.
   */
  firstPage?: Array<{ header: string[] | null; footer: string[] | null } | null>;
  /** Present when the source has a `{% toc /%}`, which declares the table of contents styles (an empty one included). */
  tableOfContents?: true;
  /**
   * Present with `{% toc page-numbers=true /%}` (#1781): for each table-of-contents entry, in entry order, the index
   * in `body` of the paragraph that holds its TC entry (a heading, a run-in paragraph or the paragraph of a
   * `{% tc %}`), whose first word's page is the entry's page.
   */
  tableOfContentsPageNumbers?: { holders: number[] };
  /**
   * The characters the tab leaders of the source draw (`.` for `dot`, `-` for `hyphen`, `_` for `underscore`), from
   * each paragraph with a TAB of its own and a stop with a leader (see {@link SourceBodyEntry.leaderTabs}). Absent
   * when there is none.
   */
  tabLeaders?: string[];
  /** Footnotes in the order of their references in `body`; the note numbered n is entry n - 1. */
  footnotes?: SourceFootnote[];
  /**
   * Per section: the numerals its pages number in (the format of the footer
   * it shows, declared or inherited) and the page number it restarts at
   * (`page-number-start`), as the section's `w:pgNumType` must say. Absent
   * when every page numbers in decimal, continuously.
   */
  pageNumbering?: Array<{ numeral: PageNumeral; start?: number }>;
  /**
   * Every `{% xref /%}` as written and where its number sits: body
   * references in reading order, then those in footnotes, note by note in
   * the order of the notes. Absent when the source has none.
   */
  crossReferences?: SourceCrossReference[];
  /** The text of each list item or heading marked `{% #id %}`, by id: what its bookmark must hold. */
  crossReferenceTargets?: Record<string, string>;
  /**
   * Every `{% xref /%}` tag in the source, found by walking the whole syntax
   * tree rather than the text walker, as `to|full`, `to|paragraph`, `to|relative`, `to|bare` or `to|text`, sorted. A tag the text
   * walker never reaches is missing from `crossReferences` but not from here.
   */
  crossReferenceInventory?: string[];
  /**
   * Every `{% fnref /%}` tag in the source, found by walking the whole syntax tree rather than the text walker,
   * as its id, sorted. A reference the text walker never reaches is missing from `footnotes` but not from here.
   * Absent when the source has none.
   */
  footnoteReferenceInventory?: string[];
}

/** What an `{% xref /%}` tag shows, as one word: its number in full, its paragraph number, its relative number, its full number without words, or its target's text. */
export type CrossReferenceForm = 'full' | 'paragraph' | 'relative' | 'bare' | 'text';

/** The number forms of a number reference. */
type NumberForm = 'full' | 'paragraph' | 'relative' | 'bare';

function xrefForm(node: MarkdocNode): CrossReferenceForm {
  if (node.attributes.show === 'text') return 'text';
  return node.attributes.number === 'paragraph' || node.attributes.number === 'relative' || node.attributes.number === 'bare' ? node.attributes.number : 'full';
}

/** The form of a cross-reference as written in the source. */
export function sourceCrossReferenceForm(xref: Pick<SourceCrossReference, 'show' | 'number'>): CrossReferenceForm {
  return xref.show === 'text' ? 'text' : xref.number;
}

/** Every `{% xref /%}` tag under `node`, as `to|form`. */
function xrefInventory(node: MarkdocNode): string[] {
  const own = node.type === 'tag' && node.tag === 'xref' ? [`${String(node.attributes.to)}|${xrefForm(node)}`] : [];
  return [...own, ...node.children.flatMap(xrefInventory)];
}

/** Every `{% fnref /%}` tag under `node`, as its id. */
function fnrefInventory(node: MarkdocNode): string[] {
  const own = node.type === 'tag' && node.tag === 'fnref' ? [String(node.attributes.id)] : [];
  return [...own, ...node.children.flatMap(fnrefInventory)];
}

/**
 * A cross-reference as written in the source, and where what it shows sits:
 * in `body[entry].text`, or in paragraph `paragraph` of the note numbered
 * `note`, at `offset`, `length` characters long. `show` is what it shows;
 * `number` is the number form, and stays `'full'` for a text reference.
 * `shown` is the text it shows; a relative reference also carries its
 * target's full number (`fullNumber`), which it shows only where it shares
 * no level with its target. `sectionPrefix` marks `format="section"`: the
 * word "Section " written just before `offset`; `label` is a bare number's
 * `label` (#1780), written with one space just before `offset`; `suffix` is
 * its clause parts (#1824), written just after the field; `unstyled`
 * marks `style="none"`, which keeps the profile's cross-reference style off it.
 */
export type SourceCrossReference = { to: string; show: 'number' | 'text'; number: NumberForm; offset: number; length: number; shown: string; fullNumber?: string; sectionPrefix?: true; label?: string; lead?: string; suffix?: string; unstyled?: true } & (
  | { story: 'body'; entry: number }
  | { story: 'footnote'; note: number; paragraph: number }
);

/** Stands in for an `{% xref /%}`'s result inside walker text until it is scanned: target, form, full number and flags, then what it shows. */
const XREF_OPEN = '\u0004';
const XREF_NUMBER = '\u0005';
const XREF_CLOSE = '\u0006';

type ScannedText = {
  text: string;
  footnotes: Array<{ offset: number; id: string }>;
  xrefs: Array<{ to: string; show: 'number' | 'text'; number: NumberForm; offset: number; length: number; shown: string; fullNumber?: string; sectionPrefix?: true; label?: string; lead?: string; suffix?: string; unstyled?: true }>;
  anchors: Array<{ id: string; start: number; end: number }>;
};

/** Remove the footnote and cross-reference stand-ins from walker text, recording where each sat. */
function scanMarks(raw: string): ScannedText {
  const out: ScannedText = { text: '', footnotes: [], xrefs: [], anchors: [] };
  const open = new Map<string, number>();
  for (let at = 0; at < raw.length;) {
    const char = raw[at]!;
    const anchorEnd = char === ANCHOR_OPEN || char === ANCHOR_SHUT ? raw.indexOf(ANCHOR_ID_END, at) : -1;
    if (anchorEnd !== -1) {
      const id = raw.slice(at + 1, anchorEnd);
      if (char === ANCHOR_OPEN) open.set(id, out.text.length);
      else out.anchors.push({ id, start: open.get(id) ?? out.text.length, end: out.text.length });
      at = anchorEnd + 1;
      continue;
    }
    // Creation refuses sources holding these control characters, so a stand-in is always complete; an
    // unterminated one is kept as text rather than scanned, so the cursor always advances.
    const referenceClose = char === REFERENCE_OPEN ? raw.indexOf(REFERENCE_CLOSE, at) : -1;
    const middle = char === XREF_OPEN ? raw.indexOf(XREF_NUMBER, at) : -1;
    const xrefClose = middle === -1 ? -1 : raw.indexOf(XREF_CLOSE, middle);
    if (referenceClose !== -1) {
      const close = referenceClose;
      out.footnotes.push({ offset: out.text.length, id: raw.slice(at + 1, close) });
      at = close + 1;
    } else if (xrefClose !== -1) {
      const close = xrefClose;
      // The label or lead comes last and may hold '|'; ids, forms, numbers, flags and suffixes never do.
      const [to = '', form = 'full', fullNumber = '', flags = '', suffix = '', ...labelParts] = raw.slice(at + 1, middle).split('|');
      const label = labelParts.join('|');
      const shown = raw.slice(middle + 1, close);
      out.xrefs.push({
        to,
        show: form === 'text' ? 'text' : 'number',
        number: form === 'paragraph' || form === 'relative' || form === 'bare' ? form : 'full',
        offset: out.text.length,
        length: shown.length,
        shown,
        ...(form === 'relative' ? { fullNumber } : {}),
        ...(flags.includes('s') ? { sectionPrefix: true as const } : {}),
        ...(flags.includes('n') ? { unstyled: true as const } : {}),
        ...(label === '' ? {} : flags.includes('l') ? { lead: label } : { label }),
        ...(suffix === '' ? {} : { suffix }),
      });
      out.text += shown;
      at = close + 1;
    } else {
      out.text += char;
      at += 1;
    }
  }
  return out;
}

/** Stands in for a `{% fnref /%}` inside walker text until `push` turns it into an offset. */
const REFERENCE_OPEN = '\u0002';
const REFERENCE_CLOSE = '\u0003';
/** Stand in for where a `{% ntd %}` anchor kept for comments opens and closes, each followed by its id and ANCHOR_ID_END. */
const ANCHOR_OPEN = '\u000e';
const ANCHOR_SHUT = '\u0010';
const ANCHOR_ID_END = '\u000f';

const BULLETS = ['•', '◦', '▪'] as const;

function letters(n: number): string {
  // Word's lowerLetter: a…z, then aa…zz, then aaa…
  const letter = String.fromCharCode(97 + ((n - 1) % 26));
  return letter.repeat(Math.floor((n - 1) / 26) + 1);
}

function roman(n: number): string {
  const table: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  for (const [value, symbol] of table) {
    while (n >= value) { out += symbol; n -= value; }
  }
  return out;
}

/** The label the grammar's numbering definition produces for item `n` at `depth`. */
export function listMarker(ordered: boolean, depth: number, n: number): string {
  if (!ordered) return BULLETS[Math.min(depth, 2)]!;
  if (depth === 0) return `${n}.`;
  return depth === 1 ? `(${letters(n)})` : `(${roman(n)})`;
}

/** The label of clause `n` at `depth` of an ordered list under a numbered heading: `(a)`, `(i)`, `(A)`. */
export function clauseMarker(depth: number, n: number): string {
  if (depth === 0) return `(${letters(n)})`;
  return depth === 1 ? `(${roman(n)})` : `(${letters(n).toUpperCase()})`;
}

/**
 * The labels `heading-numbers: legal` gives, read from the source alone:
 * each `##` and `###` heading node's label, and for each ordered list under
 * a numbered heading the heading label its clauses' full numbers start with
 * (the Section, or the Article when no Section of it precedes the list).
 * Empty without heading numbering.
 */
/**
 * Where a numbered heading or a clause list under one sits: its label, the
 * level that label stands for (0 for an Article, 1 for a Section), and the
 * Article and Section numbers (the Section is NaN directly under an Article).
 */
type HeadingPlace = { label: string; level: number; values: number[] };

function headingLabels(ast: MarkdocNode): { headings: Map<MarkdocNode, HeadingPlace>; clauseContext: Map<MarkdocNode, HeadingPlace> } {
  const headings = new Map<MarkdocNode, HeadingPlace>();
  const clauseContext = new Map<MarkdocNode, HeadingPlace>();
  if (parseCreationFrontmatter(ast.attributes.frontmatter as string | undefined).headingNumbers !== 'legal') return { headings, clauseContext };
  let article = 0;
  let section = 0;
  let context: HeadingPlace | null = null;
  for (const node of ast.children) {
    if (node.type === 'heading' && node.attributes.level === 2) {
      article += 1;
      section = 0;
      context = { label: `ARTICLE ${roman(article).toUpperCase()}`, level: 0, values: [article] };
      headings.set(node, context);
    } else if (node.type === 'heading' && node.attributes.level === 3) {
      section += 1;
      context = { label: `Section ${article}.${String(section).padStart(2, '0')}`, level: 1, values: [article, section] };
      headings.set(node, context);
    } else if (node.type === 'list' && node.attributes.ordered === true && context !== null) {
      clauseContext.set(node, context);
    }
  }
  return { headings, clauseContext };
}

/**
 * The labels run-in paragraphs show, read from the source alone (#1417):
 * an article "2.", a section "2.01" (restarting under each article), a
 * clause "(a)" (restarting under each section) and a subclause "(i)"
 * (restarting under each clause). `values` holds the value of each level
 * through the paragraph's own.
 */
type RunInPlace = { label: string; level: number; values: number[] };
const RUN_IN_LEVEL_INDEX: Readonly<Record<string, number>> = { article: 0, section: 1, clause: 2, subclause: 3 };

function runInPlaces(ast: MarkdocNode): Map<MarkdocNode, RunInPlace> {
  const places = new Map<MarkdocNode, RunInPlace>();
  const counts = [0, 0, 0, 0];
  for (const node of ast.children) {
    const tag = node.type === 'tag' ? node : soleTag(node);
    if (tag?.tag !== 'run-in-paragraph') continue;
    const level = RUN_IN_LEVEL_INDEX[String(tag.attributes.level)] ?? 0;
    counts[level]! += 1;
    for (let lower = level + 1; lower < counts.length; lower += 1) counts[lower] = 0;
    const values = counts.slice(0, level + 1);
    const label = [`${values[0]}.`, `${values[0]}.${String(values[1]).padStart(2, '0')}`, `(${letters(values[2] ?? 0)})`, `(${roman(values[3] ?? 0)})`][level]!;
    places.set(tag, { label, level, values });
  }
  return places;
}

/** The heading of a run-in paragraph as it shows: its text, then a period unless it ends in punctuation. */
function runInHeading(tag: MarkdocNode): string {
  const heading = tag.attributes.heading;
  if (typeof heading !== 'string') return '';
  return RUN_IN_HEADING_END.test(heading.trimEnd()) ? heading : `${heading}.`;
}

function lineOf(node: MarkdocNode): number | undefined {
  const start = node.lines?.[0];
  return start === undefined ? undefined : start + 1;
}

/**
 * A numbered paragraph's place in its Word list: the list (`headings`, or
 * `list <n>` for the n-th chain of continuing ordered lists) and the value
 * of each level from 0 through its own.
 */
type ListPlace = { list: string; values: number[] };

/**
 * What a cross-reference to each `{% #id %}` target shows: its number in
 * each form when it has one, and its text. A numbered target also has its
 * place and the parts of its full number, each with the level it stands for
 * ("Section 2.03" for level 1, "(b)" for 2), so a relative number can drop
 * the leading ones. `bare` is the full number as a bare reference shows it, for a numbered heading or a clause under a Section.
 */
type CrossReferenceText = { full?: string; paragraph?: string; bare?: string; text: string; place?: ListPlace; parts?: Array<{ level: number; text: string }>; plainList?: boolean };

type CrossReferenceTexts = ReadonlyMap<string, CrossReferenceText>;

/** The number part of a heading label, as Word's `\t` leaves it: "Section 2.03" reads "2.03", "ARTICLE II" reads "II". */
function withoutLabelWord(label: string): string {
  return label.replace(/^(?:ARTICLE|Section) /u, '');
}

/**
 * Where the walker is: the place of each Word list's last numbered
 * paragraph so far (the current paragraph included), and whether it is in
 * a footnote, where a relative number shows in full.
 */
type WalkPosition = { lists: Map<string, number[]>; footnote: boolean };

/** Join the parts of a number as `reader` shows it: LibreOffice keeps the period of `1.` before `(`. */
function joinParts(parts: ReadonlyArray<{ level: number; text: string }>, reader: ProjectionReader, plainList: boolean): string {
  return parts.map((part, index) => (reader === 'libreoffice' && plainList && part.level === 0 && index < parts.length - 1 ? `${part.text}.` : part.text)).join('');
}

/**
 * A relative number (Word's `\r`): the target's full number less the
 * leading levels whose values it shares with the last paragraph of its list
 * at the xref, keeping at least its own level; the full number when no
 * paragraph of its list comes before the xref, or in a footnote.
 */
function relativeNumber(target: CrossReferenceText, position: WalkPosition | undefined, reader: ProjectionReader): string | undefined {
  if (!target.place || !target.parts) return target.full;
  const at = position && !position.footnote ? position.lists.get(target.place.list) : undefined;
  if (!at) return target.full;
  const own = target.place.values.length - 1;
  let shared = 0;
  // A level shown at its start value (NaN: the Section level of a clause directly under an Article) is compared at that value, so two such levels match.
  const same = (a: number | undefined, b: number | undefined) => a === b || (Number.isNaN(a) && Number.isNaN(b));
  while (shared < Math.min(at.length, own + 1) && same(at[shared], target.place.values[shared])) shared += 1;
  const keepFrom = Math.min(shared, own);
  return joinParts(target.parts.filter((part) => part.level >= keepFrom), reader, target.plainList === true);
}

/**
 * The text a text reference to a heading or list item shows: the node's own
 * inline content (an item's, without its nested lists) read by this walker,
 * less footnote reference marks and the whitespace an `{% #id %}` annotation
 * leaves at the end. Validation refuses a text target holding an xref, so the
 * walker needs no reference texts here.
 */
function targetText(node: MarkdocNode): string {
  const content = node.type === 'item' ? node.children.filter((child) => child.type !== 'list') : [node];
  return scanMarks(content.map((child) => inlineText(child)).join('').replace(/\s+$/u, '')).text;
}

/**
 * Number every ordered list item and numbered heading that carries an id, by
 * the same contract as the markers: each top-level list counts on its own
 * from its first marker, nested lists from 1, and a list under a numbered
 * heading numbers its clauses after that heading's label. Every heading and
 * list item with an id, numbered or not, also gets its text.
 */
function crossReferenceTexts(ast: MarkdocNode, reader: ProjectionReader): { texts: Map<string, CrossReferenceText>; places: Map<MarkdocNode, ListPlace> } {
  const texts = new Map<string, CrossReferenceText>();
  // The place of every numbered heading and ordered list item, keyed by its node, for the walker's position.
  const places = new Map<MarkdocNode, ListPlace>();
  const { headings, clauseContext } = headingLabels(ast);
  // A run-in paragraph's full number names its section ("2.01(a)(i)"); an article's drops the period of "2.".
  for (const [tag, place] of runInPlaces(ast)) {
    const own = place.level === 0 ? String(place.values[0]) : place.label;
    const parts = place.level < 2
      ? [{ level: place.level, text: own }]
      : [{ level: 1, text: `${place.values[0]}.${String(place.values[1]).padStart(2, '0')}` }, ...place.values.slice(2).map((value, index) => ({ level: index + 2, text: index === 0 ? `(${letters(value)})` : `(${roman(value)})` }))];
    const listPlace = { list: 'run-in', values: place.values };
    places.set(tag, listPlace);
    if (tag.attributes.id !== undefined) {
      texts.set(String(tag.attributes.id), { full: parts.map((part) => part.text).join(''), paragraph: own, text: '', place: listPlace, parts });
    }
  }
  const visit = (list: MarkdocNode, ancestors: readonly number[], context: HeadingPlace | undefined, chain: string) => {
    if (list.attributes.ordered !== true) {
      // Bullets show no number; a text reference may still name one.
      for (const item of list.children) {
        if (item.attributes.id !== undefined) texts.set(String(item.attributes.id), { text: targetText(item) });
        for (const child of item.children) if (child.type === 'list') visit(child, [], undefined, chain);
      }
      return;
    }
    const depth = ancestors.length;
    let n = depth === 0 && Number.isInteger(list.attributes.start) ? Number(list.attributes.start) : 1;
    for (const item of list.children) {
      const values = [...ancestors, n];
      let parts: Array<{ level: number; text: string }>;
      let place: ListPlace;
      if (context !== undefined) {
        // Clauses are levels 2 and deeper of the heading list, under the Section (or Article) they sit in.
        parts = [{ level: context.level, text: context.label }, ...values.map((value, level) => ({ level: level + 2, text: clauseMarker(level, value) }))];
        place = { list: 'headings', values: [context.values[0]!, context.values[1] ?? Number.NaN, ...values] };
      } else {
        parts = values.map((value, level) => ({ level, text: level === 0 ? String(value) : level === 1 ? `(${letters(value)})` : `(${roman(value)})` }));
        place = { list: chain, values };
      }
      places.set(item, place);
      // LibreOffice keeps the period of `1.` before `(`; Word drops it.
      const full = joinParts(parts, reader, context === undefined);
      const paragraph = parts.at(-1)!.text;
      // A clause under a Section has a bare number too: Word's `\t` drops the label word, "Section 2.03(b)" reads "2.03(b)".
      const bare = context !== undefined && context.level === 1 ? withoutLabelWord(full) : undefined;
      if (item.attributes.id !== undefined) texts.set(String(item.attributes.id), { full, paragraph, ...(bare === undefined ? {} : { bare }), text: targetText(item), place, parts, plainList: context === undefined });
      for (const child of item.children) if (child.type === 'list') visit(child, values, context, chain);
      n += 1;
    }
  };
  // Chains of continuing ordered lists outside numbered headings: a list whose first marker is the previous one's next number continues it.
  let chains = 0;
  let next: number | null = null;
  for (const node of ast.children) {
    if (node.type === 'list') {
      const context = clauseContext.get(node);
      let chain = `list ${chains}`;
      if (node.attributes.ordered === true && context === undefined) {
        const start = Number.isInteger(node.attributes.start) ? Number(node.attributes.start) : 1;
        if (next === null || start !== next) chains += 1;
        chain = `list ${chains}`;
        next = start + node.children.length;
      }
      visit(node, [], context, chain);
    }
    const heading = node.type === 'heading' ? headings.get(node) : undefined;
    if (heading) places.set(node, { list: 'headings', values: heading.values });
    if (node.type === 'heading' && node.attributes.id !== undefined) {
      texts.set(String(node.attributes.id), {
        ...(heading === undefined ? {} : { full: heading.label, paragraph: heading.label, bare: withoutLabelWord(heading.label), place: { list: 'headings', values: heading.values }, parts: [{ level: heading.level, text: heading.label }] }),
        text: targetText(node),
      });
    }
  }
  return { texts, places };
}

function inlineText(node: MarkdocNode, references: CrossReferenceTexts = new Map(), position?: WalkPosition, reader: ProjectionReader = 'word'): string {
  const children = () => node.children.map((child) => inlineText(child, references, position, reader)).join('');
  switch (node.type) {
    case 'text': return String(node.attributes.content ?? '');
    case 'softbreak': return ' ';
    case 'hardbreak': return '\n';
    case 'tag':
      if (node.tag === 'fill') return `[${children()}]`;
      if (node.tag === 'fnref') return `${REFERENCE_OPEN}${String(node.attributes.id ?? '')}${REFERENCE_CLOSE}`;
      if (node.tag === 'ntd') return `${ANCHOR_OPEN}${String(node.attributes.id ?? '')}${ANCHOR_ID_END}${children()}${ANCHOR_SHUT}${String(node.attributes.id ?? '')}${ANCHOR_ID_END}`;
      if (node.tag === 'xref') {
        const target = references.get(String(node.attributes.to));
        const form = xrefForm(node);
        const shown = form === 'text' ? target?.text
          : form === 'paragraph' ? target?.paragraph
          : form === 'relative' ? (target ? relativeNumber(target, position, reader) : undefined)
          : form === 'bare' ? target?.bare
          : target?.full;
        // Validation rejects a dangling target before the oracle runs; an empty
        // expectation here would only make the comparison fail, never pass.
        const fullNumber = form === 'relative' ? target?.full ?? '' : '';
        const section = form !== 'text' && node.attributes.format === 'section';
        // A bare number's label (#1780) is written with one space before the field, read here from the source
        // itself rather than from the lowering's helper, so the projection stays independent of it.
        const label = form === 'bare' && typeof node.attributes.label === 'string' ? node.attributes.label : '';
        const typedLead = typeof node.attributes.lead === 'string' ? node.attributes.lead : '';
        const lead = section ? 'Section ' : typedLead || (label === '' ? '' : `${label} `);
        // A number reference's suffix (#1824) is written just after the field, read from the source the same way.
        const suffix = form !== 'text' && typeof node.attributes.suffix === 'string' ? node.attributes.suffix : '';
        // Flags: s for format="section", n for style="none", l for a label with its typed space.
        // The last component is the label or lead, whichever the source supplies.
        const flags = `${section ? 's' : ''}${node.attributes.style === 'none' ? 'n' : ''}${typedLead === '' ? '' : 'l'}`;
        return `${lead}${XREF_OPEN}${String(node.attributes.to)}|${form}|${fullNumber}|${flags}|${suffix}|${typedLead || label}${XREF_NUMBER}${shown ?? ''}${XREF_CLOSE}${suffix}`;
      }
      return children();
    default: return children();
  }
}

/**
 * Tags that stand for a whole block when they are a paragraph's only content.
 * Inline tags (`fill`, `literal`, `u`, `smallcaps`) are never blocks: a
 * paragraph holding only `{% u %}Defined Term{% /u %}` or
 * `{% smallcaps %}Certain Definitions{% /smallcaps %}` is still a body
 * paragraph with that text.
 */
const BLOCK_TAGS: ReadonlySet<string> = new Set(['center', 'legend', 'paragraph-layout', 'signer', 'table', 'section', 'page-break', 'footnote', 'run-in-paragraph', 'toc']);

/** The one block tag a paragraph stands for when that tag is its only content. */
function soleTag(paragraph: MarkdocNode): MarkdocNode | undefined {
  if (paragraph.type !== 'paragraph') return undefined;
  const inline = paragraph.children.length === 1 && paragraph.children[0]!.type === 'inline' ? paragraph.children[0]! : undefined;
  const meaningful = inline?.children.filter((child) => !(child.type === 'text' && !String(child.attributes.content ?? '').trim())) ?? [];
  const only = meaningful.length === 1 ? meaningful[0]! : undefined;
  return only?.type === 'tag' && BLOCK_TAGS.has(only.tag ?? '') ? only : undefined;
}

function paragraphsOfTag(node: MarkdocNode): MarkdocNode[] {
  const paragraphs = node.children.filter((child) => child.type === 'paragraph');
  return paragraphs.length > 0 ? paragraphs : [node];
}

/**
 * Whose rendering of a cross-reference number to expect: Word's cached
 * result (the DOCX and its re-import), or LibreOffice's, which recalculates
 * REF fields on load (the PDF check).
 */
export type ProjectionReader = 'word' | 'libreoffice';

/**
 * The entries a `{% toc /%}` lists, read from the source alone (#1426): in
 * document order, each `##` and `###` heading (after its label with
 * `heading-numbers: legal`: "ARTICLE II Remedies"), each run-in article and
 * section as its label and heading ("2.01 Engagement"), and each
 * `{% tc %}` entry's text. A paragraph's `{% tc %}` entries come before its
 * own heading entry, as the TC fields trail the paragraph in that order.
 * This is the table of contents' cached result and what Word and
 * LibreOffice list when they update it (TC entries, no page numbers).
 */
function tableOfContentsEntries(ast: MarkdocNode, headings: ReadonlyMap<MarkdocNode, HeadingPlace>, runIn: ReadonlyMap<MarkdocNode, RunInPlace>): string[] {
  const plain = (node: MarkdocNode): string => scanMarks(inlineText(node)).text;
  const tcs = (node: MarkdocNode): string[] => (node.type === 'tag' && node.tag === 'tc' ? [plain(node).trim()] : node.children.flatMap(tcs));
  const entries: string[] = [];
  for (const node of ast.children) {
    const tag = node.type === 'tag' ? node : soleTag(node);
    if (tag?.tag === 'footnote') continue;
    entries.push(...tcs(node));
    if (node.type === 'heading' && Number(node.attributes.level) >= 2) {
      const label = headings.get(node)?.label;
      const text = plain(node).trim();
      entries.push(label === undefined ? text : `${label} ${text}`);
    }
    const place = tag?.tag === 'run-in-paragraph' ? runIn.get(tag) : undefined;
    if (place && place.level < 2) entries.push(`${place.label} ${String(tag!.attributes.heading).trim()}`);
  }
  return entries;
}

/**
 * Read the expected plain text straight from the Markdoc source. Notes to
 * draft (#1708) are resolved on the syntax tree first, with the same notes
 * options and style profile as the build: an anchor reads as its text, and in
 * footnote mode each external-facing note is a footnote after it. The notes
 * check of create verifies the notes themselves against the source.
 */
export function projectSourceText(source: string, options: { reader?: ProjectionReader; notes?: CreationNotesOptions; profile?: unknown; tableOfContentsPages?: readonly string[]; quotes?: 'marked' | 'straight' } = {}): SourceProjection {
  // A heading's literal number (#1798) is the live number's, which the projection gives as generated text. With
  // auto-xref (#1799) the references the build links are xrefs here too, so the checks expect their REF fields.
  const ast = Markdoc.parse(resolveLiteralHeadingNumbers(autoCrossReferencedSource(source, options.profile, options.notes ?? {}).source));
  const profile = resolveCreationProfile(options.profile);
  // Smart quotes (#1801) curl the text as the lowering does, before notes to draft move any of it. `quotes: 'marked'`
  // instead marks each quote the rule reads, and `quotes: 'straight'` leaves them as typed, for the smart-quotes check
  // (see smartQuoteMismatch).
  if (options.quotes === 'marked') markSourceQuotes(ast);
  else if (options.quotes !== 'straight' && smartQuotesOn(profile)) curlSourceQuotes(ast);
  applyCreationNotes(ast, options.notes ?? {}, profile);
  const reader = options.reader ?? 'word';
  // The characters of the tab leaders the source's paragraphs use, their own or their profile style's.
  const tabLeaders = new Set<string>();
  const { texts: crossReferences, places } = crossReferenceTexts(ast, reader);
  const position: WalkPosition = { lists: new Map(), footnote: false };
  const textOf = (node: MarkdocNode) => inlineText(node, crossReferences, position, reader);
  // A numbered paragraph becomes its list's position before its own text is read.
  const reach = (node: MarkdocNode) => {
    const place = places.get(node);
    if (place) position.lists.set(place.list, place.values);
  };
  const frontmatter = parseCreationFrontmatter(ast.attributes.frontmatter as string | undefined);
  const footerOf = (text: unknown, pageNumbers: unknown, format?: unknown, layout?: unknown): string[] => {
    const number = PAGE_NUMBER_TEXT[typeof format === 'string' ? format : 'plain'] ?? PAGE_NUMBER_FIELD;
    const hasText = typeof text === 'string' && text !== '';
    if (layout === 'one-line' && hasText && pageNumbers === true) return [`${text}\t${number}`];
    return [...(hasText ? [text] : []), ...(pageNumbers === true ? [number] : [])];
  };
  const body: SourceProjection['body'] = [];
  const footers: SourceProjection['footers'] = [
    frontmatter.footer || frontmatter.pageNumbers || frontmatter.footerFirst ? footerOf(frontmatter.footer, frontmatter.pageNumbers, frontmatter.pageNumberFormat, frontmatter.footerLayout) : null,
  ];
  // First-page text alone declares a header or footer that is empty on the other pages.
  const headers: Array<string[] | null> = [frontmatter.header ? [frontmatter.header] : frontmatter.headerFirst ? [] : null];
  // Each section's first-page variants as declared with its header and footer (undefined: none declared).
  const variant = (value: unknown, lines: (text: string) => string[]) => (typeof value !== 'string' ? undefined : value === 'none' ? [] : lines(value));
  const headerFirsts: Array<string[] | undefined> = [variant(frontmatter.headerFirst, (text) => [text])];
  const footerFirsts: Array<string[] | undefined> = [variant(frontmatter.footerFirst, (text) => footerOf(text, frontmatter.pageNumbers, frontmatter.pageNumberFormat, frontmatter.footerLayout))];
  let section = 0;
  let tables = 0;
  let hasTableOfContents = false;
  let tocPageNumbers = false;
  let tocEntryCount = 0;
  // The body index of the paragraph holding each TC entry, in entry order (all entries of one paragraph share it).
  const tocHolders: number[] = [];
  const countTcs = (node: MarkdocNode): number => (node.type === 'tag' && node.tag === 'tc' ? 1 : node.children.reduce((sum, child) => sum + (child.type === 'list' ? 0 : countTcs(child)), 0));
  const hold = (count: number) => {
    for (let index = 0; index < count; index += 1) tocHolders.push(body.length);
  };
  const references: string[] = [];
  const notes = new Map<string, ScannedText[]>();
  const bodyXrefs: SourceCrossReference[] = [];
  const push = (raw: string, node: MarkdocNode, extra: Partial<SourceBodyEntry> = {}) => {
    const { text, footnotes: marks, xrefs, anchors } = scanMarks(raw);
    references.push(...marks.map((mark) => mark.id));
    bodyXrefs.push(...xrefs.map((xref) => ({ ...xref, story: 'body' as const, entry: body.length })));
    body.push({
      text,
      ...(lineOf(node) === undefined ? {} : { line: lineOf(node)! }),
      section,
      ...extra,
      ...(marks.length ? { footnoteMarks: marks.map((mark) => mark.offset) } : {}),
      ...(anchors.length ? { noteAnchors: anchors } : {}),
    });
  };
  // The paragraph before a legend or a first signer in the same section, when it is not a table cell, is kept with
  // it by create. A table of contents is one block: create gives its keep to its first entry.
  const keepPrevious = () => {
    let index = body.length - 1;
    const previous = body[index];
    if (!previous || previous.cell || (previous.section ?? 0) !== section) return;
    if (previous.tableOfContents) while (index > 0 && body[index - 1]!.tableOfContents && body[index - 1]!.section === previous.section) index -= 1;
    body[index]!.generatedKeepNext = true;
    // A run-in heading's paragraph is kept with a legend or first signer after it like any other, over its own keep-off.
    if (body[index]!.layout === RUN_IN_HEADING_LAYOUT) delete body[index]!.layout;
  };
  const targets: Record<string, string> = {};
  const { headings, clauseContext } = headingLabels(ast);
  const runIn = runInPlaces(ast);
  // Run-in headings (#1782): each heading's paragraph holds the paragraph after it, which adds no paragraph of its own.
  const runInJoins = runInHeadingJoins(ast.children, profile).joins;
  // The document title: the first `#` heading, every one a top-level block (#1796).
  const firstTitleHeading = ast.children.find((node) => node.type === 'heading' && node.attributes.level === 1);
  const runInBodies = new Set(runInJoins.values());
  // Each section's page numerals: the format of the footer it shows, a section that declares none inheriting.
  const numeralOf = (format: unknown): PageNumeral => (format === 'lower-roman' || format === 'upper-roman' ? format : 'decimal');
  const numberings: Array<{ numeral: PageNumeral; start?: number }> = [{ numeral: numeralOf(frontmatter.pageNumbers ? frontmatter.pageNumberFormat : undefined) }];
  const listItems = (list: MarkdocNode, depth: number, clauses: boolean) => {
    const ordered = list.attributes.ordered === true;
    let n = depth === 0 && ordered && Number.isInteger(list.attributes.start) ? Number(list.attributes.start) : 1;
    for (const item of list.children) {
      for (const child of item.children) {
        if (child.type === 'list') listItems(child, depth + 1, clauses);
        else {
          reach(item);
          const itemText = textOf(child);
          if (item.attributes.id !== undefined) targets[String(item.attributes.id)] = scanMarks(itemText).text;
          hold(countTcs(child));
          push(itemText, item, { marker: clauses && ordered ? clauseMarker(depth, n) : listMarker(ordered, depth, n) });
        }
      }
      n += 1;
    }
  };
  const tag = (node: MarkdocNode) => {
    switch (node.tag) {
      case 'center':
      case 'legend':
        if (node.tag === 'legend' && keepsPreviousWithNext('legend', body.at(-1)?.signer ? 'signer' : 'other')) keepPrevious();
        for (const paragraph of paragraphsOfTag(node)) {
          hold(countTcs(paragraph));
          push(paragraph === node ? node.children.map(textOf).join('') : textOf(paragraph), paragraph);
        }
        return;
      case 'paragraph-layout': {
        const style = typeof node.attributes.style === 'string' && Object.hasOwn(profile.paragraphStyles ?? {}, node.attributes.style) ? profile.paragraphStyles![node.attributes.style] : undefined;
        const leaders = sourceLeaderCharacters(node, style?.tabs ?? []);
        for (const paragraph of paragraphsOfTag(node)) {
          const text = paragraph === node ? node.children.map(textOf).join('') : textOf(paragraph);
          const own = paragraph === node ? node.children.reduce((sum, child) => sum + authoredTabCount(child), 0) : authoredTabCount(paragraph);
          const offsets = leaders ? authoredTabOffsets(text) : undefined;
          if (offsets?.length) for (const leader of leaders) tabLeaders.add(leader);
          hold(countTcs(paragraph));
          push(text, paragraph, { layout: sourceParagraphLayout(node, own), ...(offsets?.length ? { leaderTabs: { offsets, leaders } } : {}) });
        }
        return;
      }
      case 'signer': {
        const name = node.attributes.name !== undefined ? String(node.attributes.name) : paragraphsOfTag(node).map((paragraph) => (paragraph === node ? node.children.map(textOf).join('') : textOf(paragraph))).join('');
        const date = node.attributes.date === undefined ? '' : `\t${String(node.attributes.date)}`;
        if (keepsPreviousWithNext('signer', body.at(-1)?.signer ? 'signer' : 'other')) keepPrevious();
        hold(countTcs(node));
        push(`${SIGNATURE_LINE}\n${name}${date}`, node);
        body.at(-1)!.signer = true;
        return;
      }
      case 'table': {
        const grid = node.children.find((child) => child.type === 'table');
        const id = tables++;
        let row = 0;
        for (const group of grid?.children ?? []) {
          for (const tr of group.children) {
            for (const cell of tr.children) {
              hold(countTcs(cell));
              push(textOf(cell), cell, { cell: true, table: { id, row } });
            }
            row += 1;
          }
        }
        return;
      }
      case 'footnote':
        position.footnote = true;
        notes.set(String(node.attributes.id), paragraphsOfTag(node).map((paragraph) => scanMarks(paragraph === node ? node.children.map(textOf).join('') : textOf(paragraph))));
        position.footnote = false;
        return;
      case 'run-in-paragraph': {
        reach(node);
        const body = node.children.length === 0 ? '' : paragraphsOfTag(node).map((paragraph) => (paragraph === node ? node.children.map(textOf).join('') : textOf(paragraph))).join('');
        const heading = runInHeading(node);
        const text = heading && body ? `${heading} ${body}` : heading || body;
        if (node.attributes.id !== undefined) targets[String(node.attributes.id)] = scanMarks(text).text;
        // Its TC entries, then its own entry as a run-in article or section.
        hold(countTcs(node) + (runIn.get(node)!.level < 2 ? 1 : 0));
        push(text, node, {
          marker: runIn.get(node)!.label,
          ...(runInKeepsWithNext(String(node.attributes.level)) ? { generatedKeepNext: true as const } : {}),
          ...(heading && body ? { runInHeadingEnd: scanMarks(heading).text.length } : {}),
        });
        return;
      }
      case 'toc': {
        hasTableOfContents = true;
        // With page-numbers=true (#1781) each entry reads its text, a tab its style leads with dots, and its page
        // number: the one the build caches (empty when none was measured).
        tocPageNumbers = node.attributes['page-numbers'] === true;
        const entries = tableOfContentsEntries(ast, headings, runIn);
        tocEntryCount = entries.length;
        const pages = options.tableOfContentsPages;
        if (tocPageNumbers && pages && pages.length !== entries.length) throw new Error(`the table of contents lists ${entries.length} entries but ${pages.length} page numbers were supplied`);
        entries.forEach((entry, index) => push(tocPageNumbers ? `${entry}\t${pages?.[index] ?? ''}` : entry, node, {
          tableOfContents: true,
          ...(tocPageNumbers ? { leaderTabs: { offsets: [entry.length], leaders: '.' } } : {}),
        }));
        if (tocPageNumbers) tabLeaders.add('.');
        return;
      }
      case 'section': {
        const { footer, header } = node.attributes;
        const pageNumbers = node.attributes['page-numbers'];
        numberings.push(footer !== undefined || pageNumbers !== undefined || node.attributes['footer-first'] !== undefined
          ? { numeral: numeralOf(pageNumbers === true ? node.attributes['page-number-format'] : undefined) }
          : { numeral: numberings.at(-1)!.numeral });
        const start = node.attributes['page-number-start'];
        if (Number.isInteger(start)) numberings.at(-1)!.start = Number(start);
        footers.push(footer !== undefined || pageNumbers !== undefined || node.attributes['footer-first'] !== undefined ? footerOf(footer, pageNumbers, node.attributes['page-number-format'], node.attributes['footer-layout']) : null);
        headers.push(typeof header === 'string' ? [header] : header === false || node.attributes['header-first'] !== undefined ? [] : null);
        headerFirsts.push(variant(node.attributes['header-first'], (text) => [text]));
        footerFirsts.push(variant(node.attributes['footer-first'], (text) => footerOf(text, pageNumbers, node.attributes['page-number-format'], node.attributes['footer-layout'])));
        section += 1;
        return;
      }
      default:
        return; // page-break: layout only
    }
  };
  for (const node of ast.children) {
    if (runInBodies.has(node)) continue;
    const sole = node.type === 'paragraph' ? soleTag(node) : undefined;
    if (sole) tag(sole);
    else if (node.type === 'tag') tag(node);
    else if (node.type === 'list') listItems(node, 0, clauseContext.has(node));
    else if (node.type === 'blockquote') {
      for (const child of node.children) {
        hold(countTcs(child));
        push(textOf(child), child);
      }
    }
    else {
      const label = headings.get(node)?.label;
      reach(node);
      const own = textOf(node);
      // A run-in heading reads its text, a period unless it ends in punctuation, a space and the next paragraph's text.
      const runInBody = runInJoins.get(node);
      // The space a trailing `{% #id %}` leaves is not shown.
      const ownText = runInBody === undefined ? own : own.trimEnd();
      // A cross-reference counts as text without punctuation; footnote marks and note anchors show nothing.
      const written = ownText
        .replace(new RegExp(`${XREF_OPEN}[^${XREF_CLOSE}]*${XREF_CLOSE}`, 'gu'), CROSS_REFERENCE_STAND_IN)
        .replace(new RegExp(`${REFERENCE_OPEN}[^${REFERENCE_CLOSE}]*${REFERENCE_CLOSE}`, 'gu'), '')
        .replace(new RegExp(`[${ANCHOR_OPEN}${ANCHOR_SHUT}][^${ANCHOR_ID_END}]*${ANCHOR_ID_END}`, 'gu'), '');
      const heading = runInBody === undefined || RUN_IN_HEADING_END.test(written.trimEnd()) ? ownText : `${ownText}.`;
      const text = runInBody === undefined ? own : `${heading} ${textOf(runInBody)}`;
      if (node.type === 'heading' && node.attributes.id !== undefined) targets[String(node.attributes.id)] = scanMarks(text).text;
      const level = node.type === 'heading' ? HEADING_FORMAT_LEVELS[Number(node.attributes.level) - 2] : undefined;
      // A `#` heading shows in capitals when its kind does: the first is the title, every later one unnumbered (#1796).
      const titleKind = node.type === 'heading' && node.attributes.level === 1 ? (node === firstTitleHeading ? 'title' : 'unnumbered') : undefined;
      const caps = level !== undefined ? profile.headingFormats?.[level]?.caps === true : titleKind !== undefined && titleHeadingFormatting(profile, titleKind).caps;
      // Its TC entries and its run-in body's, then its own entry as a `##` or `###` heading: one paragraph holds them all.
      hold(countTcs(node) + (runInBody === undefined ? 0 : countTcs(runInBody)) + (node.type === 'heading' && Number(node.attributes.level) >= 2 ? 1 : 0));
      push(text, node, {
        ...(label === undefined ? {} : { marker: label }),
        ...(caps ? { caps: true as const, ...(runInBody === undefined ? {} : { capsEnd: scanMarks(heading).text.length }) } : {}),
        ...(runInBody === undefined ? {} : { layout: RUN_IN_HEADING_LAYOUT, runInHeadingEnd: scanMarks(heading).text.length }),
      });
    }
  }
  if (tocPageNumbers && tocHolders.length !== tocEntryCount) throw new Error(`the source oracle placed ${tocHolders.length} of ${tocEntryCount} table-of-contents entries`);
  const footnotes = references.map((id) => ({ id, paragraphs: (notes.get(id) ?? []).map((paragraph) => paragraph.text) }));
  const noteXrefs = references.flatMap((id, index) => (notes.get(id) ?? []).flatMap((paragraph, paragraphIndex) =>
    paragraph.xrefs.map((xref): SourceCrossReference => ({ ...xref, story: 'footnote', note: index + 1, paragraph: paragraphIndex }))));
  const xrefs = [...bodyXrefs, ...noteXrefs];
  const inventory = xrefInventory(ast).sort();
  const footnoteInventory = fnrefInventory(ast).sort();
  // A section that declares no header or footer inherits the previous one with its first-page variant.
  type Running = { lines: string[]; first?: string[] } | null;
  const inherit = (declared: Array<string[] | null>, firsts: Array<string[] | undefined>): Running[] => {
    const out: Running[] = [];
    declared.forEach((lines, index) => {
      const first = firsts[index];
      out.push(lines === null ? out[index - 1] ?? null : { lines, ...(first === undefined ? {} : { first }) });
    });
    return out;
  };
  const runningHeaders = inherit(headers, headerFirsts);
  const runningFooters = inherit(footers, footerFirsts);
  const firstPage = runningHeaders.map((header, index) => {
    const footer = runningFooters[index] ?? null;
    if (header?.first === undefined && footer?.first === undefined) return null;
    return { header: header ? header.first ?? header.lines : null, footer: footer ? footer.first ?? footer.lines : null };
  });
  return {
    body,
    footers,
    ...(numberings.some((entry) => entry.numeral !== 'decimal' || entry.start !== undefined) ? { pageNumbering: numberings } : {}),
    ...(headers.some((header) => header !== null) ? { headers } : {}),
    ...(firstPage.some((entry) => entry !== null) ? { firstPage } : {}),
    ...(hasTableOfContents ? { tableOfContents: true as const } : {}),
    ...(tocPageNumbers ? { tableOfContentsPageNumbers: { holders: tocHolders } } : {}),
    ...(tabLeaders.size > 0 ? { tabLeaders: [...tabLeaders].sort() } : {}),
    ...(footnotes.length ? { footnotes } : {}),
    ...(footnoteInventory.length ? { footnoteReferenceInventory: footnoteInventory } : {}),
    ...(xrefs.length || inventory.length ? { crossReferences: xrefs, crossReferenceTargets: targets, crossReferenceInventory: inventory } : {}),
  };
}

// ---------------------------------------------------------------- diffing

type Op<A, B> = { kind: 'equal' | 'delete' | 'insert'; a?: A; b?: B; ai?: number; bi?: number };

/**
 * Myers O(ND) diff. `delete` = only in `a` (expected), `insert` = only in `b`
 * (actual). Returns null when the sequences need more than `maxEdits` edits; callers
 * then fail rather than guess. Memory is O(D × (N+M)) for D edits, so the
 * budget is bounded.
 */
export function myersDiff<A, B>(a: readonly A[], b: readonly B[], equal: (x: A, y: B) => boolean, maxEdits = 2000): Op<A, B>[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxEdits);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && equal(a[x]!, b[y]!)) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        const ops: Op<A, B>[] = [];
        let cx = n;
        let cy = m;
        for (let dd = d; dd > 0; dd -= 1) {
          const pv = trace[dd]!;
          const kk = cx - cy;
          const prevK = kk === -dd || (kk !== dd && pv[offset + kk - 1]! < pv[offset + kk + 1]!) ? kk + 1 : kk - 1;
          const prevX = pv[offset + prevK]!;
          const prevY = prevX - prevK;
          while (cx > prevX && cy > prevY) { cx -= 1; cy -= 1; ops.push({ kind: 'equal', a: a[cx], b: b[cy], ai: cx, bi: cy }); }
          if (cx === prevX) { cy -= 1; ops.push({ kind: 'insert', b: b[cy], bi: cy }); } else { cx -= 1; ops.push({ kind: 'delete', a: a[cx], ai: cx }); }
        }
        while (cx > 0 && cy > 0) { cx -= 1; cy -= 1; ops.push({ kind: 'equal', a: a[cx], b: b[cy], ai: cx, bi: cy }); }
        return ops.reverse();
      }
    }
  }
  return null;
}

export type WordSpan = { words: string; before: string; after: string };

const CONTEXT_WORDS = 4;

/** Group word indices into consecutive spans, each with a few words of context. */
/** `glued[i]`: word `i` is a piece of the word before it and is shown without a space. */
function groupSpans(indices: readonly number[], words: readonly string[], glued?: readonly boolean[]): WordSpan[] {
  const spans: WordSpan[] = [];
  let run: number[] = [];
  const show = (from: number, to: number) => words.slice(from, to).map((word, offset) => (offset > 0 && !glued?.[from + offset] ? ` ${word}` : word)).join('');
  const flush = () => {
    if (!run.length) return;
    const first = run[0]!;
    const last = run.at(-1)!;
    spans.push({ words: run.map((i, offset) => (offset > 0 && !(glued?.[i] && i === run[offset - 1]! + 1) ? ` ${words[i]}` : words[i])).join(''), before: show(Math.max(0, first - CONTEXT_WORDS), first), after: show(last + 1, last + 1 + CONTEXT_WORDS) });
    run = [];
  };
  for (const index of indices) {
    if (run.length && index !== run.at(-1)! + 1) flush();
    run.push(index);
  }
  flush();
  return spans;
}

/** Word-level spans of `expected` missing from `actual`, and of `actual` not in `expected`. */
export function wordSpans(expected: string, actual: string): { missing: WordSpan[]; extra: WordSpan[] } {
  const a = expected ? expected.split(' ') : [];
  const b = actual ? actual.split(' ') : [];
  const ops = myersDiff(a, b, (x, y) => x === y);
  if (!ops) return { missing: groupSpans(a.map((_, i) => i), a), extra: groupSpans(b.map((_, i) => i), b) };
  return {
    missing: groupSpans(ops.filter((op) => op.kind === 'delete').map((op) => op.ai!), a),
    extra: groupSpans(ops.filter((op) => op.kind === 'insert').map((op) => op.bi!), b),
  };
}

export type ParagraphMismatch = {
  kind: 'missing' | 'extra' | 'changed';
  expected?: string;
  actual?: string;
  expectedIndex?: number;
  actualIndex?: number;
  line?: number;
  missingWords?: WordSpan[];
  extraWords?: WordSpan[];
};

export type SequenceComparison = { passed: boolean; expected: number; actual: number; mismatches: ParagraphMismatch[]; knownGenerated: string[] };

/**
 * Compare paragraph sequences. Exact (normalized) paragraphs align first;
 * unaligned paragraphs left between two aligned ones pair up as `changed`
 * (with word spans), and any leftovers are `missing` or `extra`.
 */
export function compareParagraphs(expected: Array<{ text: string; line?: number }>, actual: string[]): SequenceComparison {
  const knownGenerated: string[] = [];
  const exp = expected.map((entry) => ({ ...entry, text: entry.text === PAGE_NUMBER_FIELD ? entry.text : normalizeOracleText(entry.text) })).filter((entry) => entry.text);
  const act = actual.map(normalizeOracleText).filter(Boolean);
  // A line holding field markers matches its text with each marker read as a decimal number.
  const patterns = new Map<string, RegExp>();
  const patternOf = (text: string) => {
    if (!patterns.has(text)) {
      const parts = text.split(FIELD_MARKERS).map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
      patterns.set(text, new RegExp(`^${parts.join(PAGE_NUMBER_PATTERN)}$`, 'u'));
    }
    return patterns.get(text)!;
  };
  const matches = (e: { text: string }, a: string) => e.text === a || (hasFieldMarker(e.text) && patternOf(e.text).test(a));
  const ops = myersDiff(exp, act, matches) ?? null;
  const mismatches: ParagraphMismatch[] = [];
  if (!ops) {
    mismatches.push({ kind: 'changed', expected: `${exp.length} paragraphs`, actual: `${act.length} paragraphs (too different to align)` });
    return { passed: false, expected: exp.length, actual: act.length, mismatches, knownGenerated };
  }
  let pendingDeletes: Array<{ e: (typeof exp)[number]; i: number }> = [];
  let pendingInserts: Array<{ a: string; i: number }> = [];
  const flush = () => {
    const pairs = Math.min(pendingDeletes.length, pendingInserts.length);
    for (let p = 0; p < pairs; p += 1) {
      const { e, i } = pendingDeletes[p]!;
      const { a, i: j } = pendingInserts[p]!;
      const { missing, extra } = wordSpans(normalizeOracleText(e.text.replace(FIELD_MARKERS, '')), a);
      mismatches.push({ kind: 'changed', expected: e.text, actual: a, expectedIndex: i, actualIndex: j, ...(e.line === undefined ? {} : { line: e.line }), missingWords: missing, extraWords: extra });
    }
    for (const { e, i } of pendingDeletes.slice(pairs)) mismatches.push({ kind: 'missing', expected: e.text, expectedIndex: i, ...(e.line === undefined ? {} : { line: e.line }) });
    for (const { a, i } of pendingInserts.slice(pairs)) mismatches.push({ kind: 'extra', actual: a, actualIndex: i });
    pendingDeletes = [];
    pendingInserts = [];
  };
  for (const op of ops) {
    if (op.kind === 'equal') {
      flush();
      if (hasFieldMarker(op.a!.text)) knownGenerated.push(`page number field rendered as "${op.b}"`);
    } else if (op.kind === 'delete') pendingDeletes.push({ e: op.a!, i: op.ai! });
    else pendingInserts.push({ a: op.b!, i: op.bi! });
  }
  flush();
  return { passed: mismatches.length === 0, expected: exp.length, actual: act.length, mismatches, knownGenerated };
}

// ------------------------------------------------------------ PDF words

export type PdfWordComparison = {
  passed: boolean;
  normalization: string;
  /** `over-budget` when the texts were too different to align; every source word is then reported missing. */
  alignment: 'complete' | 'over-budget';
  /** Source words plus the list labels the grammar generates. */
  expectedWords: number;
  /** PDF words left after removing each page's footer region and repeated table headers. */
  pdfWords: number;
  missing: WordSpan[];
  unexplainedExtra: WordSpan[];
  /**
   * Pages whose footer region (text and page number) is not the one their section declares. When the page
   * could belong to more than one section, `expected` lists every possible region and `reason` says why.
   */
  footerMismatches: Array<{ page: number; section: number | null; expected: string; found: string; reason?: string }>;
  /** Header-shaped text at a page head that is neither a repetition of a continuing table nor that table's own header row. */
  unverifiedTableHeaders: Array<{ page: number; words: string; reason: string }>;
  /**
   * Raw lines whose trailing glyphs (no letter or digit) their own boxes show before the line's last other word, but
   * that cannot be read as the page shows them (touching or overlapping a word, off the row, and so on; see
   * `knownGenerated.movedGlyphs`). The order of their words cannot be checked, so the comparison fails.
   */
  unplacedGlyphs: Array<{ page: number; words: string }>;
  /**
   * Footnotes whose text is not where the page foot areas put it: missing or out of order (`page` is
   * where the search stopped), or a note that starts on a different page from its reference mark.
   */
  footnoteMismatches: Array<{ note: number; page: number; reason: string; words?: string }>;
  knownGenerated: {
    /** Per page: the footnote area removed from the end of the page (number, then text, per note), as found. */
    footnoteAreas: string[];
    /** The footer region removed from the head of each page, as found. */
    footerRegions: string[];
    listMarkers: number;
    repeatedTableHeaders: Array<{ page: number; table: number }>;
    /** Table rows found split across pages (cell fragments page by page) and read back in cell order. */
    splitRows: Array<{ table: number; row: number; pages: number[] }>;
    /** Lines LibreOffice exported without space glyphs (one PDF token), split back into source words on the evidence of the page's layout text. */
    joinedLines: Array<{ page: number; words: string }>;
    /**
     * Source words holding a dash that LibreOffice wrapped right after the dash at a line end ("re-" ending one
     * line, "evaluate" starting the next, for "re-evaluate"), or before an opening parenthesis or bracket, or after
     * a lone opening quotation mark, rejoined in the body or in a page's footnote area; the tokens as read.
     */
    wrappedHyphens: Array<{ page: number; words: string }>;
    /** Source words holding a footnote number that came out broken right after the number ("Closing1 ."); the tokens as read. */
    markSplits: Array<{ page: number; words: string }>;
    /**
     * Raw lines whose symbol-only tokens pdftotext -raw read at the line's end, put back where their boxes stand
     * (#1806): a glyph the font lacks, such as "➔", is drawn in a fallback font as a separate run after the rest of
     * the line. `words` is the line as read, `placed` as compared.
     */
    movedGlyphs: Array<{ page: number; words: string; placed: string }>;
    /**
     * Notes LibreOffice set whole on the page right after the page holding their reference (#1778), accepted as a
     * layout choice: the note's number and every word of its text are in that next page's footnote area, in note
     * order. Pages are 1-based.
     */
    deferredNotes: Array<{ note: number; referencePage: number; notePage: number }>;
  };
  limitations: string;
  /**
   * Only when asked for (`options.locate`, #1781): for each requested body entry, the PDF page (1-based) its first
   * aligned word is printed on, and that page's number as its section numbers it (`page-number-start` and the
   * section's numerals, counted from where the aligned words put each section's pages), or null for both when no
   * word of the entry aligned. Not part of `passed`.
   */
  located?: Array<{ entry: number; page: number | null; printed: string | null; uncertain?: string }>;
};

/** Brackets a footnote number spliced into the expected text; private-use characters, untouched by NFKC. */
const MARK_OPEN = '\uE000';
const MARK_CLOSE = '\uE001';

/** `text` with each footnote number spliced in at its reference offset, bracketed by the mark sentinels. */
function withFootnoteMarks(text: string, offsets: readonly number[] | undefined, first: number): string {
  if (!offsets?.length) return text;
  let out = '';
  let at = 0;
  offsets.forEach((offset, index) => {
    out += `${text.slice(at, offset)}${MARK_OPEN}${first + index}${MARK_CLOSE}`;
    at = offset;
  });
  return out + text.slice(at);
}

/**
 * Remove each page's footnote area from the end of its words. LibreOffice writes the area after the body:
 * first the rest of a note continued from the page before (no number), then each note that starts on the page,
 * its number and then its text. Read in page order, the areas must spell every note in order exactly once, so
 * each page's area is the longest suffix that continues that sequence where the previous page left off.
 * Taking body words as note words loses them from the body alignment, so a wrong split fails, unless the raw text
 * reads the same with the words where the other split puts them (see `PDF_WORD_LIMITATIONS`).
 *
 * A note word can wrap inside the area as a body word can (#1779): "Fully-" ends one raw line and "Diluted" starts
 * the next, for "Fully-Diluted"; "8.01(a)" then "(i)", for "8.01(a)(i)". Where a token differs from the note word
 * it must spell, consecutive tokens of the area are joined into that word when every one but the last ends its raw
 * line (`lineEnds`, per page token, as for the body) and continues the word on the next line by the body's rule
 * (`continuesWord`), and their concatenation is exactly the note word. A token equal to the note word is never
 * joined. The joins are listed in `wrapped` (the tokens as read). A join never crosses a page break, so a note word
 * wrapped from one page's area onto the next still fails.
 *
 * The longest suffix is not always the area: a page's last body words can spell the words its area continues with
 * (exactly, or wrapped). A page's candidate starts are the longest suffix that spells to the page end, then each
 * shorter one that also starts a raw line (`lineStarts`: LibreOffice sets the area below the body, so a real area
 * opens a line), and then, when there is any, an empty area (the page all body). `ambiguous` lists the pages with more than
 * one candidate, and how many; `choice` maps a page to the rank of the candidate to take there (0, the default, is
 * the longest suffix) for a repeated reading (see `comparePdfWords`).
 */
function stripFootnoteAreas(
  pages: string[][],
  notes: readonly SourceFootnote[],
  words: (text: string) => string[],
  lineEnds: ReadonlyArray<readonly boolean[]>,
  choice: ReadonlyMap<number, number> = new Map(),
  lineStarts: ReadonlyArray<readonly boolean[]> = [],
  resume = false,
  resumeChoice: ReadonlyMap<number, number> = new Map(),
): {
  bodies: string[][];
  areas: string[][];
  /** Note words rejoined from tokens wrapped inside a page's area (1-based page, the tokens as read). */
  wrapped: Array<{ page: number; words: string }>;
  /** 0-based pages where more than one start spells the sequence to the page end, and how many starts do. */
  ambiguous: Array<{ page: number; starts: number }>;
  /** 0-based page where each note's number was found, or -1. */
  notePages: number[];
  /** 0-based page where each note's last word was found, or -1 when the note was not found whole. */
  noteEndPages: number[];
  /** How many words of the note sequence were found, out of `sequence.length` (all of it, once resumed to the end). */
  consumed: number;
  /** Per page: whether its footnote area opens with the rest of a note continued from the page before. */
  continues: boolean[];
  sequence: Array<{ word: string; note: number; number: boolean; opens?: true }>;
  /** With `resume`: the note words the areas lack and the area tokens no note holds, per note (1-based page and note). */
  resumed: PdfWordComparison['footnoteMismatches'];
  /** Indexes in `resumed` of the lost runs that hold their note's number: the whole start of the note is lost. */
  lostStarts: number[];
  /** 0-based pages where a resumed area could open at either printing of a note's opening (see `resumeArea`). */
  resumeOptions: number[];
  /** Whether a gap between resumed runs needed more than `MAX_NOTE_GAP_EDITS` edits to explain. */
  gapOverBudget: boolean;
} {
  // `opens`: the first word of a note (its number) or of one of its paragraphs.
  const sequence: Array<{ word: string; note: number; number: boolean; opens?: true }> = notes.flatMap((note, index) => [
    { word: String(index + 1), note: index, number: true, opens: true as const },
    ...note.paragraphs.flatMap((paragraph) => words(paragraph).map((word, at) => ({ word, note: index, number: false, ...(at === 0 ? { opens: true as const } : {}) }))),
  ]);
  const noteStart: number[] = [];
  sequence.forEach((token, at) => {
    if (token.number) noteStart[token.note] = at;
  });
  // 0-based page where each sequence word was found, or -1.
  const foundOn = sequence.map(() => -1);
  let cursor = 0;
  const bodies: string[][] = [];
  const areas: string[][] = [];
  const continues: boolean[] = [];
  const wrapped: Array<{ page: number; words: string }> = [];
  const ambiguous: Array<{ page: number; starts: number }> = [];
  const resumed: PdfWordComparison['footnoteMismatches'] = [];
  const lostStarts: number[] = [];
  const resumeOptions: number[] = [];
  let gapOverBudget = false;
  // With `resume`: area tokens not yet matched to a note word since `cursor` (see `closeGap`).
  let leftovers: Array<{ page: number; word: string }> = [];
  // Close the gap between `cursor` and `upTo`, where the note words resume on 0-based `page`: the note words in
  // between that no area holds, and the leftover area tokens, are diffed; a matched pair counts as found, and every
  // other word is reported, by note, as missing from or extra in the areas.
  const closeGap = (upTo: number, page: number) => {
    if (cursor === upTo && leftovers.length === 0) return;
    const missingWords = sequence.slice(cursor, upTo);
    const ops = myersDiff(missingWords, leftovers, (want, token) => want.word === token.word, MAX_NOTE_GAP_EDITS);
    if (!ops) gapOverBudget = true;
    // Each note word lost (`at`, its sequence position), matched (`at` and the area token) or area token unmatched.
    type Item = { at?: number; token?: (typeof leftovers)[number] };
    const items: Item[] = ops
      ? ops.map((op) => (op.kind === 'insert' ? { token: op.b! } : op.kind === 'delete' ? { at: cursor + op.ai! } : { at: cursor + op.ai!, token: op.b! }))
      : [...missingWords.map((_, index): Item => ({ at: cursor + index })), ...leftovers.map((token): Item => ({ token }))];
    // Note words lost right at the gap's start read the same with the loss slid back over the words before it that
    // repeat its last ones ("A B A" read as "A" lost "B A" or "A B"); it is slid back to open a paragraph, as
    // LibreOffice loses whole ones.
    let lostRun = 0;
    while (lostRun < items.length && items[lostRun]!.token === undefined) lostRun += 1;
    if (lostRun > 0 && !sequence[cursor]!.opens) {
      const lostEnd = cursor + lostRun;
      for (let back = 1; back <= cursor && sequence[cursor - back]!.word === sequence[lostEnd - back]!.word && foundOn[cursor - back] !== -1; back += 1) {
        if (!sequence[cursor - back]!.opens) continue;
        for (let at = 1; at <= back; at += 1) foundOn[lostEnd - at] = foundOn[cursor - at]!;
        foundOn.fill(-1, cursor - back, lostEnd - back);
        for (let index = 0; index < lostRun; index += 1) items[index] = { at: cursor - back + index };
        break;
      }
    }
    // The page where the lost words belong: where the note words before them were found, else where they resume.
    const lostAt = items[0]?.at ?? cursor;
    const lostOn = lostAt > 0 && foundOn[lostAt - 1]! >= 0 ? foundOn[lostAt - 1]! : page;
    // Area tokens before any note word of the gap belong to the note before it.
    let note = (items[0]?.at !== undefined ? sequence[lostAt] : sequence[cursor - 1] ?? sequence[cursor] ?? sequence[upTo - 1])?.note ?? 0;
    let run: { lost: boolean; note: number; page: number; words: string[]; number?: true } | undefined;
    const flush = () => {
      if (!run) return;
      if (run.number) lostStarts.push(resumed.length);
      resumed.push({
        note: run.note + 1,
        page: run.page + 1,
        reason: run.lost ? 'these words of the note are not in the page foot areas' : 'these words in the page foot area are not in the note',
        words: run.words.join(' '),
      });
      run = undefined;
    };
    let reported = false;
    for (const { at, token } of items) {
      if (at !== undefined && token) {
        flush();
        foundOn[at] = token.page;
        note = sequence[at]!.note;
        continue;
      }
      const lost = at !== undefined;
      if (lost) note = sequence[at]!.note;
      const where = lost ? lostOn : token!.page;
      if (!run || run.lost !== lost || run.note !== note || run.page !== where) {
        flush();
        run = { lost, note, page: where, words: [] };
      }
      run.words.push(lost ? sequence[at]!.word : token!.word);
      if (lost && sequence[at]!.number) run.number = true;
      reported = true;
    }
    flush();
    // The words matched, but not in the order the areas are read in: still not a reading of the areas.
    if (!reported) resumed.push({ note: (sequence[cursor]?.note ?? 0) + 1, page: page + 1, reason: 'the note text is in the page foot areas only out of order' });
    leftovers = [];
  };
  pages.forEach((tokens, page) => {
    const ends = lineEnds[page] ?? [];
    const starts = lineStarts[page] ?? [];
    // From token `start` (up to `limit`), spell the sequence from `from` for as long as the tokens match: the token
    // where the match stops, the sequence position reached, and the joins (first token, token count) it took.
    const spellRun = (start: number, from: number, limit = tokens.length): { end: number; at: number; joins: Array<[number, number]> } => {
      const joins: Array<[number, number]> = [];
      let at = from;
      let index = start;
      while (index < limit) {
        const want = sequence[at];
        if (!want) break;
        if (tokens[index] === want.word) {
          index += 1;
          at += 1;
          continue;
        }
        let joined = tokens[index]!;
        let last = index;
        while (joined !== want.word && last + 1 < limit && ends[last] === true && continuesWord(tokens[last]!, tokens[last + 1]!) && want.word.startsWith(joined)) {
          last += 1;
          joined += tokens[last]!;
        }
        if (joined !== want.word || last === index) break;
        joins.push([index, last - index + 1]);
        index = last + 1;
        at += 1;
      }
      return { end: index, at, joins };
    };
    // The page's tokens from `start` to its end spell the sequence from `cursor` on: how many sequence words they
    // spell, and the joins that took, or undefined.
    const spell = (start: number): { count: number; joins: Array<[number, number]> } | undefined => {
      const run = spellRun(start, cursor);
      return run.end === tokens.length ? { count: run.at - cursor, joins: run.joins } : undefined;
    };
    // Every start that spells to the page end, longest suffix first; the chosen one, or none.
    const viable: Array<{ start: number; spelled: NonNullable<ReturnType<typeof spell>> }> = [];
    for (let at = 0; at < tokens.length; at += 1) {
      const spelled = spell(at);
      if (spelled && (viable.length === 0 || starts[at] === true)) viable.push({ start: at, spelled });
    }
    if (viable.length > 0) viable.push({ start: tokens.length, spelled: { count: 0, joins: [] } });
    if (viable.length > 1) ambiguous.push({ page, starts: viable.length });
    const chosen = viable[choice.get(page) ?? 0];
    // A run of the area: tokens [start, end) spell the sequence [from, at).
    type Run = { start: number; end: number; from: number; at: number; joins: Array<[number, number]> };
    let runs: Run[] = [];
    let areaStart = tokens.length;
    if (chosen && (chosen.spelled.count > 0 || !resume || leftovers.length === 0)) {
      areaStart = chosen.start;
      if (chosen.spelled.count > 0) runs = [{ start: chosen.start, end: tokens.length, from: cursor, at: cursor + chosen.spelled.count, joins: chosen.spelled.joins }];
    } else if (resume && cursor < sequence.length) {
      ({ areaStart, runs } = resumeArea(tokens, starts, spellRun, page));
    }
    let tail = areaStart;
    for (const run of runs) {
      if (resume) {
        leftovers.push(...tokens.slice(tail, run.start).map((word) => ({ page, word })));
        closeGap(run.from, page);
      }
      for (let at = run.from; at < run.at; at += 1) foundOn[at] = page;
      for (const [first, count] of run.joins) wrapped.push({ page: page + 1, words: tokens.slice(first, first + count).join(' ') });
      cursor = run.at;
      tail = run.end;
    }
    if (resume) leftovers.push(...tokens.slice(tail).map((word) => ({ page, word })));
    bodies.push(tokens.slice(0, areaStart));
    areas.push(tokens.slice(areaStart));
    continues.push(runs.length > 0 && runs[0]!.start === areaStart && !sequence[runs[0]!.from]!.number);
  });
  if (resume && (cursor < sequence.length || leftovers.length > 0)) {
    // The notes stop matching for good: the rest of the sequence, against what is left over, at the last page that
    // has an area.
    const lastPage = areas.reduce((found, area, page) => (area.length > 0 ? page : found), 0);
    closeGap(sequence.length, lastPage);
    cursor = sequence.length;
  }

  /**
   * On a page whose area does not spell the sequence from `cursor` to the page end, the area read by resuming at a
   * later note (#1837): LibreOffice can leave a paragraph of a long note out of the PDF, and the notes after it must
   * still be read from the foot areas. The area is a chain of runs, each spelling the sequence exactly, at rising
   * sequence positions. An anchor is a note's number that opens a raw line and spells at least `MIN_NOTE_RUN` words of
   * its note after it, or the rest of the page; a run is an anchor extended back over the tokens right before it that
   * spell the note words right before it (the rest of a note whose paragraph was dropped), or, with no anchor after
   * it, a paragraph of the note being read that opens a raw line and spells to the page end. The first run opens a raw
   * line: the longest run of the sequence from `cursor` itself (of at least `MIN_NOTE_RUN` words, or reaching the
   * first anchor), else the first anchor or paragraph so found, cut to open a raw line. Between two runs there may be
   * tokens no run takes, at most as many as the note words the runs skip there (a changed word stands in for a note
   * word, never adds one); where there are none, the skipped words must open a paragraph, as LibreOffice drops whole
   * ones (a page break may also cut one short, between pages). After the last run, as many tokens as the rest of the
   * note it stops in may follow. With no run of the next note words, a note number that spells fewer words of its note
   * may open the area when it links to the first anchor by these rules; a note's opening printed again further down the
   * page, where no run of the chain reads it as later note words, opens the area there. A chain that breaks a rule is read again from after the run before the break, so body words
   * that happen to spell note words, and the body text after them, stay body words.
   */
  function resumeArea(
    tokens: readonly string[],
    starts: readonly boolean[],
    spellRun: (start: number, from: number, limit?: number) => { end: number; at: number; joins: Array<[number, number]> },
    page: number,
  ): { areaStart: number; runs: Array<{ start: number; end: number; from: number; at: number; joins: Array<[number, number]> }> } {
    type Run = { start: number; end: number; from: number; at: number; joins: Array<[number, number]> };
    const pageEnd = tokens.length;
    const noteEnd = (at: number) => noteStart[sequence[at]!.note + 1] ?? sequence.length;
    // The first anchor at or after token `from`, for a note that starts at or after sequence position `low`.
    const anchorAt = (from: number, low: number): Run | undefined => {
      for (let x = from; x < pageEnd; x += 1) {
        if (starts[x] !== true || !/^[1-9]\d*$/u.test(tokens[x]!)) continue;
        const at = noteStart[Number(tokens[x]) - 1];
        if (at === undefined || at < low) continue;
        const run = spellRun(x, at);
        if (run.at - at - 1 >= MIN_NOTE_RUN || run.end === pageEnd) return { start: x, from: at, ...run };
      }
      return undefined;
    };
    // The first paragraph of the note at sequence position `low`, after it, that opens a raw line at or after token
    // `from` and spells to the page end.
    const paragraphAt = (from: number, low: number): Run | undefined => {
      if (low >= sequence.length) return undefined;
      const end = noteEnd(low);
      for (let x = from; x < pageEnd; x += 1) {
        if (starts[x] !== true) continue;
        for (let at = low + 1; at < end; at += 1) {
          if (!sequence[at]!.opens || sequence[at]!.word !== tokens[x]) continue;
          const run = spellRun(x, at);
          if (run.end === pageEnd) return { start: x, from: at, ...run };
        }
      }
      return undefined;
    };
    // `run` extended back over the tokens from `floor` on that spell the sequence from `low` on, right before it.
    const extendBack = (run: Run, floor: number, low: number, opensLine: boolean): Run => {
      let start = run.start;
      let from = run.from;
      while (start > floor && from > low && tokens[start - 1] === sequence[from - 1]!.word) {
        start -= 1;
        from -= 1;
      }
      while (opensLine && start < run.start && starts[start] !== true) {
        start += 1;
        from += 1;
      }
      return { ...run, start, from };
    };
    // Whether the note words `last` skips before `run`, all lost, open a paragraph, once slid back over words that
    // repeat them (as `closeGap` reports them).
    const losesParagraph = (last: Run, run: Run) => {
      for (let back = 0; last.at - back >= last.from; back += 1) {
        if (back > 0 && sequence[last.at - back]!.word !== sequence[run.from - back]!.word) return false;
        if (sequence[last.at - back]!.opens) return true;
      }
      return false;
    };
    const next = (from: number, low: number, opensLine: boolean): Run | undefined => {
      const anchor = anchorAt(from, low);
      return anchor ? extendBack(anchor, from, low, opensLine) : paragraphAt(from, low);
    };
    // The chain read from token `from` on, or where to read it again from when it breaks a rule.
    const chain = (from: number): { runs: Run[] } | { again: number } => {
      const first = next(from, cursor, true);
      const limit = first?.start ?? pageEnd;
      let lead: Run | undefined;
      for (let x = from; x < limit; x += 1) {
        if (starts[x] !== true) continue;
        const run = spellRun(x, cursor, limit);
        const count = run.at - cursor;
        if ((count >= MIN_NOTE_RUN || (first && run.end === limit && count > 0)) && (!lead || count > lead.at - cursor)) lead = { start: x, from: cursor, ...run };
      }
      // With no such run, a note's number that opens a raw line and spells fewer words of its note can open the area
      // when it links to the first anchor by the rules below (a short note with a changed word).
      let short: Run | undefined;
      for (let x = from; !lead && first && x < first.start && !short; x += 1) {
        if (starts[x] !== true || !/^[1-9]\d*$/u.test(tokens[x]!)) continue;
        const at = noteStart[Number(tokens[x]) - 1];
        if (at === undefined || at < cursor || at >= first.from) continue;
        const run = { start: x, from: at, ...spellRun(x, at, first.start) };
        const between = first.start - run.end;
        if (run.at - at - 1 >= MIN_NOTE_RUN - 1 && between <= first.from - run.at && (between > 0 || run.at === first.from || losesParagraph(run, first))) short = run;
      }
      const runs: Run[] = [];
      if (lead) runs.push(lead);
      else if (short) runs.push(short);
      else if (first) runs.push(first);
      else return { runs };
      for (let last = runs[0]!; last.end < pageEnd;) {
        const run = next(last.end, last.at, false);
        const between = (run?.start ?? pageEnd) - last.end;
        const skipped = run ? run.from - last.at : noteEnd(Math.min(last.at, sequence.length - 1)) - last.at;
        if (between > skipped || (run && between === 0 && skipped > 0 && !losesParagraph(last, run))) return { again: last.end };
        if (!run) break;
        runs.push(run);
        last = run;
      }
      // A note's opening printed again further down the page: either printing can open the area. The first is in the
      // body when the later one is the real opening (the area is below the body), and the later one is the note's own
      // words when the note repeats its opening. By default the later printing opens the area when no run of the chain
      // reads it as later note words; `resumeChoice` takes the other reading for the page (`comparePdfWords` keeps the
      // reading that explains more of the words).
      const opener = runs[0]!;
      if (sequence[opener.from]?.number && !resumeOptions.includes(page)) {
        const spelled = Math.min(opener.at - opener.from, MIN_NOTE_RUN + 1);
        for (let x = opener.end; x < pageEnd; x += 1) {
          if (starts[x] !== true || tokens[x] !== tokens[opener.start] || spellRun(x, opener.from).at - opener.from < spelled) continue;
          resumeOptions.push(page);
          const read = runs.some((run) => run.start <= x && x < run.end);
          if (read === (resumeChoice.get(page) === 1)) return { again: opener.end };
          break;
        }
      }
      return { runs };
    };
    for (let from = 0; ;) {
      const read = chain(from);
      if ('runs' in read) return { areaStart: read.runs[0]?.start ?? pageEnd, runs: read.runs };
      from = read.again;
    }
  }

  const notePages = notes.map((_, note) => foundOn[noteStart[note]!]!);
  const noteEndPages = notes.map((_, note) => {
    const end = note + 1 < notes.length ? noteStart[note + 1]! : sequence.length;
    for (let at = noteStart[note]!; at < end; at += 1) if (foundOn[at] === -1) return -1;
    return foundOn[end - 1]!;
  });
  return { bodies, areas, wrapped, ambiguous, notePages, noteEndPages, consumed: cursor, continues, sequence, resumed, lostStarts, resumeOptions, gapOverBudget };
}

/** The fewest words of its note a resumed anchor must spell after the note's number, unless it reaches the page end (see `stripFootnoteAreas`). */
const MIN_NOTE_RUN = 3;
/** The edit budget for diffing a gap between resumed runs against its note words; past it, every word is reported. */
const MAX_NOTE_GAP_EDITS = 2000;

/**
 * Where each note starts against where its reference is printed (0-based pages; `undefined` for a reference that did
 * not align, which is reported as missing, and -1 for a note not found). A note belongs on its reference's page.
 * LibreOffice can instead set a whole note on the next page when its reference sits in the last lines of a page
 * (#1778); Word keeps at least the note's first line on the reference's page. Such a note is accepted, and listed
 * as deferred, only when it starts on the very next page and ends there too: its number and all of its text are in
 * that page's footnote area. The areas were already read as one sequence spelling every note in order, so the note
 * sits after the rest of any note continued onto that page and before the notes referenced there. A note on an
 * earlier page, two or more pages later, or running on past the next page is a mismatch. A note that starts on the
 * next page but is not found whole is left to the text mismatch the sequence read already reports.
 */
function footnotePlacement(
  referencePages: ReadonlyArray<number | undefined>,
  notePages: readonly number[],
  noteEndPages: readonly number[],
): { mismatches: PdfWordComparison['footnoteMismatches']; deferred: PdfWordComparison['knownGenerated']['deferredNotes'] } {
  const mismatches: PdfWordComparison['footnoteMismatches'] = [];
  const deferred: PdfWordComparison['knownGenerated']['deferredNotes'] = [];
  referencePages.forEach((referencePage, note) => {
    const page = notePages[note]!;
    if (referencePage === undefined || page === -1 || page === referencePage) return;
    if (page === referencePage + 1 && noteEndPages[note] === page) {
      deferred.push({ note: note + 1, referencePage: referencePage + 1, notePage: page + 1 });
      return;
    }
    // A note that starts on the next page but whose text stops matching is reported once, as a text mismatch.
    if (page === referencePage + 1 && noteEndPages[note] === -1) return;
    const runsOn = page === referencePage + 1 && noteEndPages[note] !== -1 ? ` and runs on to page ${noteEndPages[note]! + 1}` : '';
    mismatches.push({ note: note + 1, page: page + 1, reason: `the note starts on page ${page + 1}${runsOn} but its reference is on page ${referencePage + 1}` });
  });
  return { mismatches, deferred };
}

export const PDF_WORD_NORMALIZATION = 'Unicode NFKC (folds ligatures such as "fi"), then whitespace runs split words. Nothing else.';
export const PDF_WORD_LIMITATIONS =
  'The text layer is read with pdftotext -raw (content-stream order; LibreOffice writes each page\'s footer first, then the body in document order, except that a table row split across pages comes out as each cell\'s fragment on each page; such a row is read back in cell order only when its words partition exactly into those fragments, every cell starting on the first page, and the pages after the first stay pinned to that row and its section). ' +
  'List labels are expected words, and so is each footnote number, joined to the text around its reference (LibreOffice sets it as a superscript with no space). pdftotext can break such a word right after the number when text follows it on the baseline ("Closing1 ." for "Closing1."); such a word, and any word spelled like it or like a run of its pieces, is compared on both sides as pieces broken after its numbers, and then each must come out as pdftotext can print it: a word holding the numbers whole or broken only there, into consecutive tokens on one page; any other such word whole. A word holding a footnote number in a table row split across pages must come out whole, or the row is not read back. Footnote text is read from the foot of each page, after the body: the rest of a note continued from the page before, then each note that starts there (its number, then its text); read in page order these areas must spell every note exactly once and in order (a note word wrapped inside one page\'s area is rejoined as a body word is, see below, but one wrapped from a page\'s area onto the next page\'s fails), and each note must start on the page holding its reference (for a table row split across pages, the page where the mark is printed), or be set whole on the page right after it, its number and all of its text in that page\'s area (LibreOffice can move a note whose reference sits in a page\'s last lines; Word keeps the first line on the reference\'s page); such a note is listed as deferred, and a note on an earlier page, two or more pages later, or running on past the next page fails. A page holding nothing but footnote text (the rest of a continued note, or a note set whole after the page holding its reference) belongs to the content before it and must show that section\'s footer and continue its page numbering. A repeated table header is expected without its footnote numbers, as LibreOffice draws it. ' +
  'Every page break is explained from the source: the checker searches for where each page can start between the source words around it (including inside wordless content such as empty table rows), and a start fixes what the page must show first, namely its section\'s footer and page number, the table header LibreOffice repeats when a table continues across the break, and the source words at the top of the page. Sections start on new pages. ' +
  'A glyph the font lacks (such as "➔" in Times New Roman) is drawn in a fallback font as a run of its own after the rest of its line, so the raw text reads it at the line\'s end. pdftotext -raw -bbox gives each raw word\'s box; a raw line that holds a word with a letter or digit and ends in one or more tokens with none is read with each of those tokens among the line\'s other words by the centre of its box, when the page\'s boxes spell its raw words in order (a word glued to its footnote number taking both boxes), the other words run left to right without overlapping, and each such token has a box of its own, stands on their row (its vertical middle, like each of theirs, within the height all of them span) and overlaps none of them nor another such token (by more than 0.5 pt or half the narrower box, or at the same left edge), and leaves a gap of at least an eighth of the taller box beside it on each side where it lands (the other words keep their order); the line keeps any space at either end, and the rewritten lines are listed in knownGenerated.movedGlyphs. A line whose trailing glyphs\' boxes, on the row of its last other word, show another order than the raw text (a box before that word or before a box of an earlier trailing token, or against the token before it without a space\'s gap, or a glyph whose vertical middle lies outside the height all the line\'s words span, or whose box covers a word of another line, stands nearer the row of another line reaching it, lands in a gap holding another line\'s word, or stands against another line\'s word without a space\'s gap) but that cannot be read so (touching or overlapping, and so on) is listed in unplacedGlyphs and fails. Every other line is read as is, so a glyph whose box stands elsewhere than the source puts it fails; rows stay in their raw order; without boxes for every page, every line is read as is. A glyph drawn within a table cell that is not the row\'s last (the raw line then ends in the next cell\'s words) is not recovered, and such a correct page can fail. ' +
  'A justified line that LibreOffice exported without space glyphs reads back as one token. Such a token is split back into words only when it spells, character for character, a run of two or more consecutive source words and that is its one reading which the pdftotext -layout text of the same page (word boundaries by glyph position) shows more often than the raw text does, each split needing an occurrence of its own; without layout text, or with a different page count, nothing is split. The evidence is counted per page rather than tied to the line\'s position, so a changed run-together line passes only if the page\'s layout text shows the source reading in a place the raw text does not, which another run-together line that alignment placed as a single source word could supply. ' +
  'A source word holding a dash (Unicode Pd, as in "re-evaluate") can wrap right after the dash, so that one raw line ends with "re-" and the next starts with "evaluate". Such tokens are rejoined only when they are consecutive in the body (not in a table row read back across pages, and not compared as pieces), on one page or across a page break: the last word of one page\'s body, then the first word of the next page\'s body, past that page\'s footer region and with no repeated table header there, and only for a source word that holds no footnote number and whose neighbouring source words are in its own section, which the repeated comparison must then match the joined word to (the joined word counts on the page where it starts, and the next page then starts with the word after it), every one but the last ends in a dash and is the last word of its raw line, and, within one maximal run of alignment operations that are not matches (including a run at the start or end of the text), none of them was placed and a missing source word is exactly their concatenation; each missing word is used once, and the whole comparison is then repeated on the rejoined words. The same holds for a word that wraps right before an opening parenthesis ("1.02(b)" ending one line, "(i)." starting the next, for the cross-reference "1.02(b)(i).") or bracket ("[Alpha]" ending one line or page, "[the" starting the next, for the adjacent alternatives "[Alpha][the Beta Company]"), and for a word that opens with a quotation mark and wraps right after it (a lone straight or curly opening quotation mark ending one line or page and Lookback starting the next, for the source word \"Lookback in a defined term). A piece other than the last that is followed by a space before its line ends is not a wrap, and on one page neither is one whose next piece follows a blank line or a space at the start of its line. A straight quotation mark looks the same opening or closing, so it is taken by its spelling and position alone, like the other wraps. A dash followed by a space on one line, and a dash at a line end whose joined form is not the missing source word, are not rejoined and fail; so do a word holding a footnote number, or starting or ending a section or the text, that wraps across a page break, and a page holding nothing but the last piece of a word wrapped onto it. So does a wrap whose fragment the first alignment matched to a neighbouring source word spelled the same ("re-" then "evaluate" for the source words "re-evaluate evaluate"), because only unplaced tokens are rejoined. The raw text cannot tell such a wrap from a line break after the dash, just as no line break between words is checked; pdftotext -raw shows no gap between paragraphs either, so a word split across two paragraphs right after a dash also reads as a wrap, in the body or in a note (the paragraphs themselves are checked against the source in the DOCX, from which the PDF is rendered). The raw text does not show where a page\'s body ends and its footnote area begins either, so a word that ends the body and also opens a continued note reads the same whether it is printed once in each or twice in the body with the note missing it, whole or wrapped. In a footnote area, where the note words are matched in order rather than aligned, a token that differs from the note word it must spell is joined with the tokens after it in that area when each piece but the last ends its raw line and continues the word by the same rule (a dash, an opening parenthesis or bracket next, or a lone opening quotation mark) and the pieces spell exactly that note word; a token equal to its note word is never joined. A join never crosses a page break, so a note word wrapped from one page\'s area onto the next fails. Each page\'s area is read first as the longest such suffix; a page\'s last body words can spell the words its area continues with (exactly or wrapped), and that suffix then takes them, so when the comparison fails it is repeated, breadth first and up to 16 readings in all: with no join in any footnote area, then with one page\'s area at another start that also spells to the page end and opens a raw line (LibreOffice sets the area below the body), or empty, then with such starts on two pages, and so on, trying first the pages nearest at or before the first page with unexplained extra words in the first reading and then the pages after it in page order (all pages in page order when there are none); a repeat counts only if it passes, so a PDF that needs more readings still fails. When no reading passes and the footnote areas stopped spelling the notes partway (LibreOffice can leave one paragraph of a long note out of the PDF), the result is one more reading that resumes at a later note. A page\'s area is then a chain of runs that each spell the note words exactly, at rising positions: a note number that opens a raw line and spells at least three words of its note after it, or the rest of the page, with the tokens right before it that spell the note words right before it; a paragraph of the note being read that opens a raw line and spells to the page end; and, opening the area, the longest run of the next note words that opens a raw line, else a note number that opens a raw line and spells two words of its note and links to the next run by these rules. Where a note number and opening words are printed again further down the page, the area opens at either printing: the reading that explains more of the words is kept, the later printing by default unless a run reads it as later note words, and a reading whose body or note gaps are too different to align, or that reports more words in all than the body alignment\'s edit budget, counts as explaining none (the body one reported first). Between two runs there may be tokens no run takes, at most as many as the note words skipped there (a changed word stands in for a note word, never adds one); where there are none, the skipped words must open a paragraph, once slid back over words that repeat them; after the last run, at most as many as the rest of the note it stops in (the next note, when it stops at a note\'s end), reported against the note before them. A chain that breaks these rules is read again from after the run before the break, so the tokens before an area\'s first run stay body words. The note words no area holds and the area tokens no note holds are listed by note (a note that lost its start, on the page of its reference), and the reading never passes once it has resumed. The raw text does not show where the body ends, so body lines that spell the rest of a note right before its foot area read as that rest, with the words before it lost. ' +
  'Two observed LibreOffice behaviours are assumed: a header row is never left alone at a page bottom (it stays with the first body row), and a table\'s last row can spill its empty remainder onto the next page, repeating the header there. ' +
  'The page-break check passes only when every start that fits explains the same source words; if none fits, or starts that fit disagree (for example, a table with empty trailing rows followed by a table with the same header, or two such tables back to back at a page start), it fails. The text alone cannot always show layout, so such cases fail even when the PDF is right (a false failure); an ambiguity is never settled by a guess.';

/** Added to the normalization when the source has a tab leader. */
export const PDF_LEADER_NORMALIZATION =
  'With a tab leader in the source, LibreOffice draws the leader as a run of its character (. for dot, - for hyphen, _ for underscore) joined to the words around the TAB or on its own, and pdftotext may break the line beside it. After the words are aligned, a stretch of missing source words and extra PDF words is accepted when the missing words spell the extra text with such a run allowed only at the TABs their paragraph writes itself, from that paragraph\'s leaders. Every other word is compared as it is.';

/** Added to the limitations when the source has a header or a first-page variant. */
export const PDF_HEADER_LIMITATIONS =
  'With a header, LibreOffice writes each page\'s header before its footer, and both before the body; the region at the head of each page is the header\'s words, then the footer\'s, with the page number and the page count as the PDF numbers them. With w:titlePg, the first page of each section must show its first-page header and footer, and its other pages the others. A page whose region matches no section\'s header and footer fails.';

/**
 * A source word as the PDF shows it, or a piece of one: a word holding a footnote number that text follows, and
 * any word spelled like it or like a run of its pieces, is compared as pieces broken right after its numbers.
 * `piece` locates the piece in its word (`word` counts source words); `mark` when the word holds the numbers.
 */
type ExpectedToken = { word: string; entry: number; piece?: { word: number; at: number; of: number; mark: boolean } };
/** A PDF token as read, or a piece of one (see `ExpectedToken`); `token` is its index among the tokens as read. */
type PdfPiece = PdfToken & { token: number; piece?: { at: number; of: number } };

/**
 * Word-level alignment of the source text against the PDF text layer, with
 * every piece of generated text modelled from the source: list labels, each
 * page's footer region, and repeated table header rows.
 */
/**
 * Text as a heading in capitals (`w:caps`) shows it: each character in its
 * capital form when that is one character, else as written. A letter with
 * no one-letter capital (`ß`, whose capital is "SS") is kept, since a
 * renderer draws a glyph of its own for it (LibreOffice 26.2 draws `ẞ`, which
 * pdftotext extracts out of order), so the PDF checks cannot verify it and
 * fail closed. The PDF word check and the PDF's required text both use this.
 */
export function capitalsAsShown(text: string): string {
  return Array.from(text, (char) => {
    const capital = char.toUpperCase();
    return Array.from(capital).length === 1 ? capital : char;
  }).join('');
}

export function comparePdfWords(
  source: SourceProjection,
  pageTexts: readonly string[],
  layoutTexts?: readonly string[],
  options: { locate?: readonly number[]; wordBoxes?: ReadonlyArray<readonly PdfWordBox[]> } = {},
): PdfWordComparison {
  // A page's footnote area is read first as the longest suffix that continues the note words
  // (`stripFootnoteAreas`), fixed before the body is aligned. A page's last body words can spell the words its area
  // continues with, exactly or wrapped ("Fully-" ending a line, then "Diluted", when the note goes on with
  // "Fully-Diluted"), and that suffix then takes them. When the comparison fails, it is repeated, breadth first, up
  // to `MAX_PDF_WORD_READINGS` readings in all: first with no join in any footnote area (the areas as read before
  // joins existed), then with one page's area at another candidate start (another start that also spells to the page
  // end, or an empty area), the pages after it read as before, then with such a start on a later page as well, and so
  // on. An area that took body words leaves the note words it should have held to a later page, where they count as
  // extra body words, so the pages are tried nearest first at or before the first page holding unexplained extra
  // words in the first reading, then the pages after it (in page order when there are none). A repeat counts only if
  // it passes; otherwise the first reading's result stands. Every reading accounts for every token exactly once, as a
  // body word the alignment places or as a note word in order, and runs every check.
  //
  // When no reading passes and the first one stopped matching the note words partway (LibreOffice can leave a
  // paragraph of a long note out of the PDF, #1837), the result is one more reading that resumes at a later note
  // (see `stripFootnoteAreas`): it reports the note words the areas lack, and the area tokens no note holds, and still
  // reads every later page's foot area, so the body words after the gap align and the report lists only the gap. It
  // never passes once it has resumed, since a resumed gap is always reported.
  type Found = { ambiguous?: Array<{ page: number; starts: number }>; stuck?: boolean; resumeOptions?: number[] };
  const restored = restoreMovedGlyphs(pageTexts, options.wordBoxes, source);
  const inner = { ...options, movedGlyphs: restored.moved, unplacedGlyphs: restored.unplaced };
  const read = (choice: ReadonlyMap<number, number>, joins: boolean, found: Found, resume = false, resumeChoice: ReadonlyMap<number, number> = new Map()) =>
    comparePdfWordsOnce(source, restored.pageTexts, layoutTexts, inner, choice, joins, found, resume, resumeChoice);
  const first: Found = {};
  const result = read(new Map(), true, first);
  if (result.passed) return result;
  const plain = read(new Map(), false, {});
  if (plain.passed) return plain;
  const extra = extraPagesOf.get(result) ?? [];
  const hint = extra.length > 0 ? Math.min(...extra) : -1;
  const order = (page: number) => (hint < 0 ? page : page <= hint ? hint - page : pageTexts.length + page);
  const queue: Array<ReadonlyMap<number, number>> = [];
  const extend = (choice: ReadonlyMap<number, number>, ambiguous: Found['ambiguous']) => {
    const fixed = Math.max(-1, ...choice.keys());
    const later = (ambiguous ?? []).filter(({ page }) => page > fixed).sort((a, b) => order(a.page) - order(b.page));
    for (const { page, starts } of later) {
      for (let rank = 1; rank < starts; rank += 1) queue.push(new Map([...choice, [page, rank]]));
    }
  };
  extend(new Map(), first.ambiguous);
  for (let readings = 2; readings < MAX_PDF_WORD_READINGS && queue.length > 0; readings += 1) {
    const choice = queue.shift()!;
    const found: Found = {};
    const repeated = read(choice, true, found);
    if (repeated.passed) return repeated;
    extend(choice, found.ambiguous);
  }
  if (!first.stuck) return result;
  // The resumed reading; where a page's area could open at either printing of a note's opening, the other reading is
  // tried page by page (up to `MAX_RESUME_CHOICES`) and kept when it explains more of the words (see `resumeScore`).
  const resumedFound: Found = {};
  let best = read(new Map(), true, resumedFound, true);
  let resumeChoice = new Map<number, number>();
  for (const page of (resumedFound.resumeOptions ?? []).slice(0, MAX_RESUME_CHOICES)) {
    const tried = new Map([...resumeChoice, [page, 1]]);
    const other = read(new Map(), true, {}, true, tried);
    if (resumeScore(other) < resumeScore(best)) {
      best = other;
      resumeChoice = tried;
    }
  }
  return best;
}

/** The most pages whose other resumed reading `comparePdfWords` tries. */
const MAX_RESUME_CHOICES = 8;
/** Resumed readings whose foot-area gaps needed more than `MAX_NOTE_GAP_EDITS` edits to explain. */
const gapOverBudgetResults = new WeakSet<PdfWordComparison>();

/**
 * How badly a resumed reading explains the PDF words: the words it reports missing, extra or mismatched in notes.
 * A reading whose body or foot-area gaps were too different to align explains nothing, and so does one that reports
 * more words in all than the body alignment's edit budget (words moved from the body into a foot area are still
 * counted, so spreading a body's errors across pages and areas cannot bring it under that budget); between such a
 * reading and one whose body alignment is over budget, the latter scores lower, so the body is still reported so.
 */
function resumeScore(result: PdfWordComparison): number {
  if (result.alignment === 'over-budget') return Number.MAX_SAFE_INTEGER - 1;
  if (gapOverBudgetResults.has(result)) return Number.MAX_SAFE_INTEGER;
  const count = (spans: ReadonlyArray<{ words?: string }>) => spans.reduce((sum, span) => sum + (span.words ? span.words.split(' ').length : 1), 0);
  const reported = count(result.missing) + count(result.unexplainedExtra) + count(result.footnoteMismatches);
  return reported > PDF_WORD_EDIT_BUDGET ? Number.MAX_SAFE_INTEGER : reported;
}

/** The edit budget of the body alignment (`myersDiff`'s default). */
const PDF_WORD_EDIT_BUDGET = 2000;

/** Per comparison result: the 0-based pages of its unexplained extra PDF words, which order the repeated readings. */
const extraPagesOf = new WeakMap<PdfWordComparison, number[]>();

/**
 * A glyph the font lacks (such as "➔" in Times New Roman) is drawn by LibreOffice in a fallback font, as a run of its
 * own after the rest of the line, so `pdftotext -raw`, which reads in content-stream order, prints it at the end of
 * the line (#1806). `pdftotext -raw -bbox` gives every word of the raw text, in the same order, with its box, so
 * each such glyph is put back where its own box stands: a raw line that holds a word with a letter or digit and ends
 * in one or more tokens with none is read with each of those tokens among the line's other words by the centre of its box,
 * when the page's boxes spell its raw words in order (a raw word may take several consecutive boxes, as a word
 * with its footnote number does), the other words run left to right without overlapping, each of the trailing
 * tokens has a box of its own, stands on their row (its vertical middle, like each of theirs, within the height all
 * of them span, each by its own box and not a footnote number glued to it) and overlaps none of them nor another trailing token
 * (sharing more than the 0.5 pt slack, or more than half the narrower box, or starting at the same point), leaves
 * a gap of at least an eighth of the taller box beside it to the words or glyphs on each side where it lands (a space;
 * a glyph touching a word belongs to it), and that changes the line's order. The other words keep their order; the trailing tokens go in
 * among them by the centres of their boxes. A line whose trailing glyphs' boxes, on the row of its last other word,
 * show another order than the raw text (a box before that word, or before a box of an earlier trailing token, or
 * against the token before it without a space's gap), or one whose vertical middle lies outside the height all
 * the line's words span (another row, raised or lowered), whose box covers a word of another line, or whose middle is nearer another
 * line's row than its own (either of which also stops it being placed),
 * but that cannot be read so, is returned in `unplaced`: its
 * order cannot be checked. The line keeps the space at either end. Every other
 * line is read as is, so a glyph whose box stands elsewhere than the source puts it fails, and rows stay in their
 * raw order. Without boxes for every page, every line is read as is.
 */
function restoreMovedGlyphs(pageTexts: readonly string[], wordBoxes: ReadonlyArray<readonly PdfWordBox[]> | undefined, source: SourceProjection): {
  pageTexts: readonly string[];
  moved: PdfWordComparison['knownGenerated']['movedGlyphs'];
  unplaced: PdfWordComparison['unplacedGlyphs'];
} {
  if (!wordBoxes || wordBoxes.length !== pageTexts.length) return { pageTexts, moved: [], unplaced: [] };
  const words = (text: string) => text.normalize('NFKC').split(/[\s ]+/u).filter(Boolean);
  // A box's edges may touch its neighbour's: a tolerance in points.
  const SLACK = 0.5;
  // A leader can start immediately after its tab's preceding token. The alignment
  // still checks the actual leader at the specific source offset.
  const ruleAfter = new Set<string>();
  for (const entry of source.body) {
    if (!entry.leaderTabs?.leaders.includes('_')) continue;
    for (const offset of entry.leaderTabs.offsets) {
      const previous = words(entry.text.slice(0, offset)).at(-1);
      if (previous) ruleAfter.add(previous);
    }
  }
  const moved: PdfWordComparison['knownGenerated']['movedGlyphs'] = [];
  const unplaced: PdfWordComparison['unplacedGlyphs'] = [];
  const restored = pageTexts.map((text, page) => {
    const lines = text.split('\n');
    const lineTokens = lines.map(words);
    // Each raw word's box: the box of the -bbox word that spells it, or the boxes of consecutive ones that spell it
    // together (-raw glues a footnote number to the word before it, and reads a justified line LibreOffice exported
    // without space glyphs as one token, where -bbox gives each word its own box). Any other difference leaves the
    // page as read.
    const all = lineTokens.flat();
    const boxes: PdfWordBox[] = [];
    // The -bbox words each raw word took (a glyph that took more than one is never moved), and the height of the
    // first, the word itself rather than a footnote number glued to it.
    const parts: PdfWordBox[][] = [];
    const rows: Array<[number, number]> = [];
    let next = 0;
    for (const token of all) {
      let spelled = '';
      const taken: PdfWordBox[] = [];
      while (next < wordBoxes[page]!.length && spelled.length < token.length) {
        const box = wordBoxes[page]![next]!;
        spelled += words(box.word).join('');
        taken.push(box);
        next += 1;
      }
      if (spelled !== token) return text;
      boxes.push({ word: token, xMin: Math.min(...taken.map((box) => box.xMin)), xMax: Math.max(...taken.map((box) => box.xMax)), yMin: Math.min(...taken.map((box) => box.yMin)), yMax: Math.max(...taken.map((box) => box.yMax)) });
      parts.push(taken);
      rows.push([taken[0]!.yMin, taken[0]!.yMax]);
    }
    if (next !== wordBoxes[page]!.length) return text;
    // Each line's row, by line index: the mean vertical middle of its tokens before any trailing ones with no letter
    // or digit (all of them on a line with none), each by its own box. Lines without tokens have none.
    const rowCentres: Array<number | undefined> = [];
    // ...and its span across the page, from its leftmost box to its rightmost.
    const lineSpans: Array<[number, number] | undefined> = [];
    let counted = 0;
    for (const tokens of lineTokens) {
      let end = tokens.length;
      while (end > 0 && !/[\p{L}\p{N}]/u.test(tokens[end - 1]!)) end -= 1;
      const counting = end === 0 ? tokens.length : end;
      const middles = rows.slice(counted, counted + counting).map(([yMin, yMax]) => (yMin + yMax) / 2);
      rowCentres.push(middles.length > 0 ? middles.reduce((sum, middle) => sum + middle, 0) / middles.length : undefined);
      const lineBoxes = boxes.slice(counted, counted + tokens.length);
      lineSpans.push(lineBoxes.length > 0 ? [Math.min(...lineBoxes.map((box) => box.xMin)), Math.max(...lineBoxes.map((box) => box.xMax))] : undefined);
      counted += tokens.length;
    }
    let first = 0;
    return lines.map((line, index) => {
      const tokens = lineTokens[index]!;
      const own = boxes.slice(first, first + tokens.length);
      const ownParts = parts.slice(first, first + tokens.length);
      const ownRows = rows.slice(first, first + tokens.length);
      const ownStart = first;
      first += tokens.length;
      let tail = tokens.length;
      while (tail > 0 && !/[\p{L}\p{N}]/u.test(tokens[tail - 1]!)) tail -= 1;
      if (tail === tokens.length || tail === 0) return line;
      const head = own.slice(0, tail);
      const centre = (box: PdfWordBox) => (box.xMin + box.xMax) / 2;
      // Two boxes overlap when they share more than the slack, or more than half the narrower one (a glyph can be
      // narrower than the slack), or start at the same point.
      const overlaps = (a: PdfWordBox, b: PdfWordBox) => Math.min(a.xMax, b.xMax) - Math.max(a.xMin, b.xMin) > Math.min(SLACK, (Math.min(a.xMax - a.xMin, b.xMax - b.xMin)) / 2)
        || Math.abs(a.xMin - b.xMin) < 1e-6;
      // Whether the page shows the trailing glyphs in another order than the raw text reads them: a box of one, on
      // the row of the line's last other word, standing before that word or before a box of an earlier trailing token.
      // Then the line as read is not what the page shows, and a line that cannot be read as the page shows it cannot
      // be checked.
      // So is a box of one that stands against the token before it, without the gap a space leaves (an eighth of the
      // taller box): the page then prints the two as one word.
      const lastRow = ownRows[tail - 1]!;
      let reached = centre(head[tail - 1]!);
      let before: PdfWordBox = head[tail - 1]!;
      let beforeHeight = lastRow[1] - lastRow[0];
      let shownEarlier = false;
      // A glyph whose vertical middle lies outside the height every one of the line's other words spans is not shown
      // on their row (another row, or raised or lowered), so the raw text's place for it is not what the page shows.
      const lineTop = Math.max(...ownRows.slice(0, tail).map(([yMin]) => yMin));
      const lineBottom = Math.min(...ownRows.slice(0, tail).map(([, yMax]) => yMax));
      // So does one whose box covers a word of another line: more than the slack or half the narrower box across, and
      // more than half the lower box in height.
      const covers = (glyph: PdfWordBox, word: PdfWordBox) => overlaps(glyph, word)
        && Math.min(glyph.yMax, word.yMax) - Math.max(glyph.yMin, word.yMin) > Math.min(glyph.yMax - glyph.yMin, word.yMax - word.yMin) / 2;
      const otherLines = boxes.filter((_, at) => at < ownStart || at >= ownStart + tokens.length);
      let coversOther = false;
      const ownCentre = rowCentres[index]!;
      for (const boxesOfToken of ownParts.slice(tail)) {
        if (boxesOfToken.some((box) => (box.yMin + box.yMax) / 2 < lineTop || (box.yMin + box.yMax) / 2 > lineBottom)) shownEarlier = true;
        // ...or one nearer another line's row than its own.
        // (a line whose span across the page reaches the glyph; a column elsewhere does not compete)
        if (boxesOfToken.some((box) => rowCentres.some((other, line) => line !== index && other !== undefined
          && lineSpans[line]![0] < box.xMax && lineSpans[line]![1] > box.xMin
          && Math.abs((box.yMin + box.yMax) / 2 - other) < Math.abs((box.yMin + box.yMax) / 2 - ownCentre) - 1e-6))) {
          shownEarlier = true;
          coversOther = true;
        }
        if (boxesOfToken.some((box) => otherLines.some((word) => covers(box, word)))) {
          shownEarlier = true;
          coversOther = true;
        }
        const onRow = boxesOfToken.filter((box) => (box.yMin + box.yMax) / 2 >= lastRow[0] && (box.yMin + box.yMax) / 2 <= lastRow[1]);
        if (onRow.some((box) => centre(box) < reached)) shownEarlier = true;
        const leftmost = onRow.reduce<PdfWordBox | undefined>((left, box) => (left && left.xMin <= box.xMin ? left : box), undefined);
        const rule = tokens.length === tail + 1 && /^_{2,}$/u.test(tokens[tail]!) && ruleAfter.has(tokens[tail - 1]!);
        if (leftmost) {
          const gap = rule ? 0 : Math.max(beforeHeight, leftmost.yMax - leftmost.yMin) / 8;
          if (leftmost.xMin - before.xMax < gap) shownEarlier = true;
        }
        reached = Math.max(reached, ...onRow.map(centre));
        const rightmost = onRow.reduce<PdfWordBox | undefined>((right, box) => (right && right.xMax >= box.xMax ? right : box), undefined);
        if (rightmost) {
          before = rightmost;
          beforeHeight = rightmost.yMax - rightmost.yMin;
        }
      }
      const asRead = () => {
        if (shownEarlier) unplaced.push({ page: page + 1, words: tokens.join(' ') });
        return line;
      };
      if (coversOther || ownParts.slice(tail).some((boxesOfToken) => boxesOfToken.length !== 1)) return asRead();
      // The boxes, in left-edge order, overlap none of those before them: each is checked against the one before it
      // and the one reaching furthest right so far.
      const apart = (sorted: readonly PdfWordBox[]) => {
        let reach = sorted[0];
        return sorted.every((box, at) => {
          if (at === 0) return true;
          if (overlaps(box, sorted[at - 1]!) || overlaps(box, reach!)) return false;
          if (box.xMax > reach!.xMax) reach = box;
          return true;
        });
      };
      // The other words run left to right without overlapping, so a glyph clear of its two neighbours at its place
      // is clear of all of them.
      if (head.some((box, at) => at > 0 && (box.xMin < head[at - 1]!.xMin || centre(box) <= centre(head[at - 1]!))) || !apart(head)) return asRead();
      // The line's row: the height every one of the other words spans (each word's own box, not a footnote number
      // glued to it); none means they do not stand on one row.
      const top = Math.max(...ownRows.slice(0, tail).map(([yMin]) => yMin));
      const bottom = Math.min(...ownRows.slice(0, tail).map(([, yMax]) => yMax));
      // One printed row: every word's own vertical middle lies within that common height, as the glyph's must.
      if (top > bottom || ownRows.slice(0, tail).some(([yMin, yMax]) => (yMin + yMax) / 2 < top || (yMin + yMax) / 2 > bottom)) return asRead();
      // Each trailing token's place among the other words: how many of their boxes have their centre left of its
      // centre (the centres rise, so a binary search finds it), and it must overlap neither neighbour there.
      const placeOf = (box: PdfWordBox) => {
        let low = 0;
        let high = head.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (centre(head[middle]!) < centre(box)) low = middle + 1;
          else high = middle;
        }
        return low;
      };
      const trailing = own.slice(tail).map((box, at) => ({ token: tokens[tail + at]!, box, place: placeOf(box) }));
      // The gap a glyph lands in on its row, from the word before it to the word after it (to its own right edge at
      // the line's end), holds no box of another line: otherwise it may stand among that line's words (another
      // column) rather than this line's.
      const slotTaken = (box: PdfWordBox, place: number) => {
        const left = place > 0 ? head[place - 1]!.xMax : box.xMin;
        const right = place < head.length ? head[place]!.xMin : box.xMax;
        return otherLines.some((word) => word.xMin < right - SLACK && word.xMax > left + SLACK
          && Math.min(word.yMax, bottom) - Math.max(word.yMin, top) > Math.min(word.yMax - word.yMin, bottom - top) / 2);
      };
      // Nor may a glyph stand against a word of another line on its row, closer than a space's gap (an eighth of the
      // taller box): the page then prints it as part of that word.
      const attached = (box: PdfWordBox) => otherLines.some((word) => Math.min(word.yMax, box.yMax) - Math.max(word.yMin, box.yMin) > Math.min(word.yMax - word.yMin, box.yMax - box.yMin) / 2
        && Math.max(word.xMin - box.xMax, box.xMin - word.xMax) < Math.max(word.yMax - word.yMin, box.yMax - box.yMin) / 8);
      if (trailing.some(({ box, place }) => slotTaken(box, place) || attached(box))) {
        shownEarlier = true;
        return asRead();
      }
      for (const { box, place } of trailing) {
        const middle = (box.yMin + box.yMax) / 2;
        if (middle < top || middle > bottom) return asRead();
        if ((place > 0 && overlaps(box, head[place - 1]!)) || (place < head.length && overlaps(box, head[place]!))) return asRead();
      }
      if (!apart([...trailing].map((item) => item.box).sort((a, b) => a.xMin - b.xMin))) return asRead();
      // The other words keep their order; each trailing token goes in at its place, those at one place by centre.
      const queue = [...trailing].sort((a, b) => a.place - b.place || centre(a.box) - centre(b.box));
      const out: Array<{ token: string; box: PdfWordBox; glyph: boolean; height: number }> = [];
      let waiting = 0;
      for (let at = 0; at <= tail; at += 1) {
        while (waiting < queue.length && queue[waiting]!.place === at) {
          const item = queue[waiting++]!;
          out.push({ ...item, glyph: true, height: item.box.yMax - item.box.yMin });
        }
        if (at < tail) out.push({ token: tokens[at]!, box: head[at]!, glyph: false, height: ownRows[at]![1] - ownRows[at]![0] });
      }
      // A moved glyph is a word of its own only where the page leaves a gap on each side of it: at least an eighth of
      // the taller of the two boxes beside the gap (a word by its own box), as a space does. A glyph touching a word
      // is part of that word, which the raw text does not show, so the line is read as is.
      const spaced = (left: (typeof out)[number], right: (typeof out)[number]) => right.box.xMin - left.box.xMax >= Math.max(left.height, right.height) / 8;
      if (out.some((item, at) => item.glyph && ((at > 0 && !spaced(out[at - 1]!, item)) || (at < out.length - 1 && !spaced(item, out[at + 1]!))))) return asRead();
      const placed = out.map((item) => item.token).join(' ');
      if (placed === tokens.join(' ')) return line;
      moved.push({ page: page + 1, words: tokens.join(' '), placed });
      // The line keeps the space around it: a space at either end shows that the line breaks between words.
      const lead = /^[\s ]*/u.exec(line)![0];
      return `${lead}${placed}${/[\s ]$/u.test(line) ? ' ' : ''}`;
    }).join('\n');
  });
  return { pageTexts: restored, moved, unplaced };
}


/** The most readings of one PDF's words `comparePdfWords` tries, the first included. */
const MAX_PDF_WORD_READINGS = 16;

/**
 * One reading of the PDF words (see `comparePdfWords`). `choice`: per 0-based page, the rank of the footnote area
 * start to take (see `stripFootnoteAreas`); `noteJoins`: whether a footnote area may join wrapped tokens;
 * `found.ambiguous` receives the pages with more than one candidate start.
 */
function comparePdfWordsOnce(
  source: SourceProjection,
  pageTexts: readonly string[],
  layoutTexts: readonly string[] | undefined,
  options: { locate?: readonly number[]; movedGlyphs?: PdfWordComparison['knownGenerated']['movedGlyphs']; unplacedGlyphs?: PdfWordComparison['unplacedGlyphs'] },
  choice: ReadonlyMap<number, number>,
  noteJoins: boolean,
  found: { ambiguous?: Array<{ page: number; starts: number }>; stuck?: boolean; resumeOptions?: number[] },
  resume = false,
  resumeChoice: ReadonlyMap<number, number> = new Map(),
): PdfWordComparison {
  const words = (text: string) => text.normalize('NFKC').split(/[\s\u00a0]+/u).filter(Boolean);
  // A tab leader is drawn as a run of its character joined to the words around the TAB ("Definitions.....17"),
  // or on its own, and pdftotext may break the line on either side of it. Both sides are read as plain words; each
  // body entry also records, for each of its words, the leader characters of a TAB of its own that follows the
  // word (`after`), or precedes its first word (`before`). After the alignment, `explainLeaders` accepts a run of
  // missing and extra words only when the missing words, with a leader allowed at exactly those TABs, spell the
  // extra PDF text.
  const entryText = (entry: SourceBodyEntry, first: number): { words: string[]; after: Array<string | undefined>; before?: string } => {
    const { leaderTabs } = entry;
    // A heading in capitals shows its words upper-cased; the footnote mark sentinels and digits are unchanged.
    if (!leaderTabs) {
      // A run-in heading in capitals (#1782) shows only its heading so: its body text is shown as written.
      if (entry.caps && entry.capsEnd !== undefined) {
        const shown = `${capitalsAsShown(entry.text.slice(0, entry.capsEnd))}${entry.text.slice(entry.capsEnd)}`;
        return { words: words(withFootnoteMarks(shown, entry.footnoteMarks, first)), after: [] };
      }
      return { words: words(withFootnoteMarks(entry.text, entry.footnoteMarks, first)).map((word) => (entry.caps ? capitalsAsShown(word) : word)), after: [] };
    }
    let text = '';
    let at = 0;
    const offsets = new Set(leaderTabs.offsets);
    for (const char of entry.text) {
      text += offsets.has(at) ? AUTHORED_TAB : char;
      at += char.length;
    }
    const out: string[] = [];
    const after: Array<string | undefined> = [];
    let before: string | undefined;
    for (const word of words(withFootnoteMarks(text, entry.footnoteMarks, first))) {
      word.split(AUTHORED_TAB).forEach((piece, index) => {
        if (index > 0) {
          if (out.length) after[out.length - 1] = leaderTabs.leaders;
          else before = leaderTabs.leaders;
        }
        if (piece) out.push(piece);
      });
    }
    return { words: out, after, ...(before === undefined ? {} : { before }) };
  };
  const expected: ExpectedToken[] = [];
  let listMarkers = 0;
  // A footnote reference shows its number where it sits, joined to the text around it ("Company1").
  const markTokens = new Map<number, number>();
  // Each entry's words as the PDF shows them, footnote numbers included; split rows use the same words, so a
  // mark in a split cell is expected there too.
  let nextNote = 1;
  const entryLeaders: Array<{ after: Array<string | undefined>; before?: string }> = [];
  const entryWords = source.body.map((entry) => {
    const { words: marked, ...leaders } = entryText(entry, nextNote);
    entryLeaders.push(leaders);
    nextNote += entry.footnoteMarks?.length ?? 0;
    return marked;
  });
  // The leader characters of a source TAB between expected tokens `index` and `index + 1`, by the token before it
  // (its last piece) or after it (its first piece).
  const leaderAfterToken = new Map<number, string>();
  const leaderBeforeToken = new Map<number, string>();
  // pdftotext can break a word holding a footnote number right after the number when text follows it on the
  // baseline ("Closing1 ." for "Closing1."). Such a word, and any word on either side spelled like it or like a
  // run of two or more of its pieces, is compared as pieces broken after its numbers; `piecesFit` then requires
  // each word to come out as pdftotext can print it.
  const spellings = new Map<string, string[]>();
  const markedWords = entryWords.flat().map(markCuts).filter(({ cuts }) => cuts.length > 0);
  for (const { plain, cuts } of markedWords) if (!spellings.has(plain)) spellings.set(plain, cutAt(plain, cuts));
  for (const { plain, cuts } of markedWords) {
    const pieces = cutAt(plain, cuts);
    for (let from = 0; from < pieces.length; from += 1) {
      for (let to = from + 2; to <= pieces.length; to += 1) {
        const spelling = pieces.slice(from, to).join('');
        if (!spellings.has(spelling)) spellings.set(spelling, pieces.slice(from, to));
      }
    }
  }
  const asPieces = (tokens: readonly string[]) => tokens.flatMap((word) => spellings.get(word) ?? [word]);
  let sourceWords = 0;
  // Per run-in heading's paragraph: the expected token where its heading's words, label included, end.
  const headingEnds = new Map<number, number>();
  // One source word, list labels included, as its pieces.
  const pushWord = (pieces: readonly string[], entry: number, mark: boolean) => {
    const id = sourceWords;
    sourceWords += 1;
    pieces.forEach((piece, at) => {
      expected.push({ word: piece, entry, ...(pieces.length > 1 ? { piece: { word: id, at, of: pieces.length, mark } } : {}) });
    });
  };
  source.body.forEach((entry, index) => {
    if (entry.marker) {
      // A heading label is two words ("ARTICLE II", "Section 2.04").
      // A heading in capitals shows its label in capitals too ("SECTION 1.01").
      for (const marker of words(entry.caps ? capitalsAsShown(entry.marker) : entry.marker)) pushWord(spellings.get(marker) ?? [marker], index, false);
      listMarkers += 1;
    }
    const headingWords = entry.runInHeadingEnd === undefined || entry.leaderTabs ? undefined
      : words(withFootnoteMarks(entry.text.slice(0, entry.runInHeadingEnd), entry.footnoteMarks?.filter((offset) => offset < entry.runInHeadingEnd!), 0)).length;
    entryWords[index]!.forEach((word, wordIndex) => {
      if (wordIndex === headingWords) headingEnds.set(index, expected.length);
      const { plain, cuts, numbers } = markCuts(word);
      if (wordIndex === 0 && entryLeaders[index]!.before !== undefined) leaderBeforeToken.set(expected.length, entryLeaders[index]!.before!);
      const pieces = cuts.length ? cutAt(plain, cuts) : spellings.get(plain) ?? [plain];
      const notesHere = [...word.matchAll(/\uE000(\d+)\uE001/gu)].map((match) => Number(match[1]) - 1);
      // Each footnote number belongs to the piece that holds its last digit.
      const ends = pieces.map((_, at) => pieces.slice(0, at + 1).join('').length);
      numbers.forEach((end, k) => markTokens.set(notesHere[k]!, expected.length + ends.findIndex((pieceEnd) => end <= pieceEnd)));
      pushWord(pieces, index, cuts.length > 0);
      const leader = entryLeaders[index]!.after[wordIndex];
      if (leader !== undefined) leaderAfterToken.set(expected.length - 1, leader);
    });
  });
  /**
   * The source TABs with a leader between expected tokens `index` and `index + 1`: `left` for one that follows token
   * `index` in its paragraph, `right` for one that starts the paragraph of token `index + 1`, and whether the two
   * tokens are in different entries (a paragraph break between them).
   */
  const leaderBetween = (index: number): { left?: string; right?: string; cross: boolean } | undefined => {
    const left = leaderAfterToken.get(index);
    const right = leaderBeforeToken.get(index + 1);
    if (left === undefined && right === undefined) return undefined;
    const cross = index < 0 || index + 1 >= expected.length || expected[index]!.entry !== expected[index + 1]!.entry;
    return { ...(left === undefined ? {} : { left }), ...(right === undefined ? {} : { right }), cross };
  };
  const expectedGlued = expected.map((token) => (token.piece?.at ?? 0) > 0);
  const plainWords = entryWords.map((tokens) => tokens.map((word) => word.replace(/[\uE000\uE001]/gu, '')));

  // Effective header and footer per section: a section that declares none inherits the previous one. Their
  // words keep the field markers, which become the page number and the page count when a page is placed.
  const storyWords = (lines: readonly string[] | null | undefined) => (lines ?? []).flatMap((line) => line.split(/(\u0000(?:PAGE|NUMPAGES)(?![A-Z]))/u)).flatMap((part) => (part.startsWith('\u0000') ? [part] : words(part)));
  const effective: Array<{ header: string[]; footer: string[]; first?: { header: string[]; footer: string[] } }> = [];
  source.footers.forEach((declared, section) => {
    const header = source.headers?.[section];
    const first = source.firstPage?.[section];
    effective.push({
      header: header === null || header === undefined ? effective[section - 1]?.header ?? [] : storyWords(header),
      footer: declared === null ? effective[section - 1]?.footer ?? [] : storyWords(declared),
      ...(first ? { first: { header: storyWords(first.header), footer: storyWords(first.footer) } } : {}),
    });
  });
  const pageCount = String(pageTexts.length);
  /**
   * What LibreOffice writes at the head of a page of `section`: the header's words, then the footer's, the
   * PAGE field as the page number and NUMPAGES as the page count. `opens` is true on the section's first page,
   * which shows the first-page header and footer when the section has them (`header-first: none`).
   */
  // With roman numerals or a restart (`source.pageNumbering`), a page's number depends on where its section
  // starts, which only the break model knows: the PAGE field then matches any number in the section's numerals,
  // and the sections' w:pgNumType is checked against the source on the DOCX itself.
  const numbering = source.pageNumbering;
  const fitsNumeral = (numeral: PageNumeral, word: string) => (numeral === 'decimal' ? /^\d+$/u : numeral === 'lower-roman' ? /^[ivxlcdm]+$/u : /^[IVXLCDM]+$/u).test(word);
  const NUMERAL_SLOT = '\u0007';
  const regionWords = (section: number, page: number, opens = false): string[] => {
    const own = effective[Math.min(section, effective.length - 1)] ?? { header: [], footer: [] };
    const story = opens && own.first ? own.first : own;
    const numeral = numbering?.[Math.min(section, numbering.length - 1)]?.numeral;
    return [...story.header, ...story.footer].map((word) => (word === PAGE_NUMBER_FIELD ? (numeral === undefined ? String(page + 1) : `${NUMERAL_SLOT}${numeral}`) : word === PAGE_COUNT_FIELD ? pageCount : word));
  };
  /** A region with each numeral slot filled by the page's own token there, when that token is a number in the slot's numerals. */
  const resolveRegion = (region: readonly string[], tokens: readonly string[], at = 0): string[] => region.map((word, offset) => {
    if (!word.startsWith(NUMERAL_SLOT)) return word;
    const token = tokens[at + offset];
    return token !== undefined && fitsNumeral(word.slice(1) as PageNumeral, token) ? token : `<${word.slice(1)} page number>`;
  });
  /**
   * With roman numerals or restarts, the page numbers the PDF prints must be the ones its sections give, in
   * order: sections start on new pages and each has at least one, so some assignment of consecutive pages to
   * sections 0, 1, … must explain every printed number exactly, a section's first page showing its
   * `page-number-start` (or the previous page's number plus one) and each later page one more, in the
   * section's numerals. No such assignment is a footer mismatch.
   */
  // `continuing`: pages holding nothing but footnote text, which belong to the content before them and so never
  // start a section's numbering.
  const pageNumberSequenceMismatches = (pageSections: ReadonlyArray<number | undefined>, continuing: ReadonlySet<number>): PdfWordComparison['footerMismatches'] => {
    if (!numbering || pageTexts.length === 0) return [];
    const tokens = pageTexts.map((text) => words(text));
    const printed = (section: number, page: number, opens: boolean): string | null | undefined => {
      const slot = regionWords(section, page, opens).findIndex((word) => word.startsWith(NUMERAL_SLOT));
      return slot === -1 ? null : tokens[page]![slot];
    };
    const fits = (section: number, page: number, value: number, opens: boolean) => {
      const own = printed(section, page, opens);
      return own === null || own === pageNumeral(value, numbering[Math.min(section, numbering.length - 1)]!.numeral);
    };
    // Every (section, page number) the current page can have: a page holding source words belongs to their section.
    const allowed = (page: number, section: number) => pageSections[page] === undefined || pageSections[page] === section;
    let reachable = new Set<string>();
    const first = numbering[0]?.start ?? 1;
    if (allowed(0, 0) && fits(0, 0, first, true)) reachable.add(`0:${first}`);
    for (let page = 1; page < pageTexts.length; page += 1) {
      const next = new Set<string>();
      for (const state of reachable) {
        const [section, value] = state.split(':').map(Number) as [number, number];
        if (allowed(page, section) && fits(section, page, value + 1, false)) next.add(`${section}:${value + 1}`);
        const following = section + 1;
        if (following < effective.length && allowed(page, following) && !continuing.has(page)) {
          const start = numbering[Math.min(following, numbering.length - 1)]?.start ?? value + 1;
          if (fits(following, page, start, true)) next.add(`${following}:${start}`);
        }
      }
      reachable = next;
    }
    if ([...reachable].some((state) => state.startsWith(`${effective.length - 1}:`))) return [];
    return [{ page: 0, section: null, expected: 'page numbers in each section\'s numerals, restarting where page-number-start says', found: tokens.map((page, index) => `${index + 1}:${page.slice(0, 3).join(' ')}`).join(' | '), reason: 'no assignment of pages to sections explains the printed page numbers' }];
  };
  const regionFor = (section: number, page: number, opens = false): string[] => resolveRegion(regionWords(section, page, opens), pageTexts[page] === undefined ? [] : words(pageTexts[page]!));
  const headers = new Map<number, string[]>();
  // A repeated header row is a copy LibreOffice draws without footnote numbers (observed: "Holder1" on the
  // first page, "Holder" on the pages after), so its words carry none.
  source.body.forEach((entry) => {
    if (entry.table?.row === 0) headers.set(entry.table.id, [...(headers.get(entry.table.id) ?? []), ...words(entry.text)]);
  });

  // Per page word: whether it is the last word of its line in the raw text (`bare`), and whether the next word also
  // starts the very next line (`next`). pdftotext builds raw lines from glyph baselines, so a line end there is
  // where the PDF breaks the line. A space (anything `words` splits on) after the word before its line ends, or
  // before the next word at the start of the next line, or a blank line between them, is in the text layer, so the
  // line breaks between words, not inside one, and the word is not counted (pdftotext does not otherwise end or
  // start a raw line with a space, or leave a blank line inside a page). The last word of the page counts in `next`
  // when its line ends bare. If a page's lines do not tokenize to its words, no word on it counts as ending a line.
  const pageLineEnds = pageTexts.map((text) => {
    const lines = text.normalize('NFKC').split('\n');
    const lastWordLine = lines.reduce((last, line, index) => (words(line).length > 0 ? index : last), -1);
    const bare: boolean[] = [];
    const next: boolean[] = [];
    const starts: boolean[] = [];
    lines.forEach((line, index) => words(line).forEach((_, at, all) => {
      const end = at === all.length - 1 && !/[\s\u00a0]$/u.test(line);
      starts.push(at === 0);
      bare.push(end);
      next.push(end && (index === lastWordLine || (words(lines[index + 1] ?? '').length > 0 && !/^[\s\u00a0]/u.test(lines[index + 1]!))));
    }));
    const none = words(text).map(() => false);
    return bare.length === none.length ? { bare, next, starts } : { bare: none, next: none, starts: none };
  });
  const notes = source.footnotes ?? [];
  const footnoteAreas = stripFootnoteAreas(pageTexts.map(words), notes, words, pageLineEnds.map((ends) => (noteJoins ? ends.next : ends.next.map(() => false))), choice, pageLineEnds.map((ends) => ends.starts), resume, resumeChoice);
  found.ambiguous = footnoteAreas.ambiguous;
  found.resumeOptions = footnoteAreas.resumeOptions;
  found.stuck = footnoteAreas.consumed < footnoteAreas.sequence.length;
  const pages = footnoteAreas.bodies;
  // Footer region at each page head: the longest candidate region that matches; checked by the break model.
  const candidates = (page: number) => [...new Set(effective.flatMap((_, section) => [regionFor(section, page).join('\u0001'), regionFor(section, page, true).join('\u0001')]))].map((key) => (key ? key.split('\u0001') : []))
    .sort((a, b) => b.length - a.length);
  const startsWith = (tokens: readonly string[], seq: readonly string[], at = 0) => seq.length > 0 && at + seq.length <= tokens.length && seq.every((word, offset) => tokens[at + offset] === word);
  const regions = pages.map((tokens, page) => candidates(page).find((region) => region.length === 0 || startsWith(tokens, region)) ?? []);
  // Head run: every table-header copy at the top of a later page (longest header first). These words are set
  // aside and must be explained by the page-break model, as a repeated header or as source words.
  const headerSeqs = [...new Set([...headers.values()].map((seq) => seq.join('\u0001')))].map((key) => key.split('\u0001')).sort((a, b) => b.length - a.length);
  const headRuns = pages.map((tokens, page) => {
    if (page === 0) return [] as string[];
    let at = regions[page]!.length;
    for (let seq = headerSeqs.find((h) => startsWith(tokens, h, at)); seq; seq = headerSeqs.find((h) => startsWith(tokens, h, at))) at += seq.length;
    return tokens.slice(regions[page]!.length, at);
  });

  const bodies = pages.map((tokens, page) => tokens.slice(regions[page]!.length + headRuns[page]!.length));
  // A page whose only text, besides its footer region, is footnote text: the rest of a note continued from the page
  // before, or a note LibreOffice set whole after the page holding its reference (#1778), as at the end of a
  // document. A note that starts on such a page has no reference there, so the placement check accepts it only
  // as deferred from the page before.
  const noteOnly = new Set(bodies.flatMap((tokens, page) => (page > 0 && tokens.length === 0 && headRuns[page]!.length === 0 && footnoteAreas.areas[page]!.length > 0 ? [page] : [])));
  // The body words in reading order, split rows rejoined. Each word keeps the page it is printed on (a reference's
  // page is where its mark is printed) and, outside rejoined rows, its index in its page's body.
  const readBodies = (pageBodies: readonly string[][]): { read: PdfToken[]; split: ReturnType<typeof joinSplitRows> } => {
    const rejoined = pageBodies.map((tokens) => [...tokens]);
    const physical = rejoined.map((tokens, page) => tokens.map(() => page));
    const origin = rejoined.map((tokens) => tokens.map((_, index) => index));
    const split = joinSplitRows(source, plainWords, rejoined, physical, origin);
    const read: PdfToken[] = [];
    rejoined.forEach((tokens, page) => {
      tokens.forEach((word, index) => read.push({ word, page, physicalPage: physical[page]![index]!, origin: origin[page]![index]! }));
    });
    return { read, split };
  };

  /**
   * Where each requested body entry is printed (#1781): the physical page of its first aligned word, so the contents
   * page, whose entries are body entries of their own, never stands in for a heading. Each page's number follows from
   * the section the aligned words put it in: a page with none continues the page before; the first page and each
   * page that starts a section take that section's `page-number-start`, any other page one more than the page
   * before; and the section's numerals write it.
   *
   * An entry also records `uncertain` when the alignment's placement of it is not plain evidence of where it is
   * printed (#1788): some of its words did not align, its aligned words are not consecutive PDF words (a stray copy
   * of some of them stood in for the heading) or are not all on one page, or every one of its words, in order, is also among the PDF words the
   * alignment left unexplained (another printing of the heading). A passing comparison has neither missing nor
   * unexplained words, so only a failed one, as `create --pdf-words warn` publishes, can be misled; its page-numbered
   * table of contents refuses an uncertain entry rather than cache its page. A passing comparison drops the marks.
   * For a run-in heading's paragraph only its heading's words, label included, are judged so (#1837): the body text
   * after the heading runs on in the same paragraph and can cross a page break or lose a word of its own.
   */
  const locateEntries = (
    entries: readonly number[],
    aligned: ReadonlyArray<Op<ExpectedToken, PdfPiece>>,
    pdf: readonly PdfPiece[],
    pageSections: ReadonlyArray<number | undefined>,
  ): NonNullable<PdfWordComparison['located']> => {
    const printed: string[] = [];
    let section = 0;
    let value = 0;
    pageSections.forEach((own, page) => {
      const next = own ?? section;
      const declared = numbering?.[Math.min(next, numbering.length - 1)];
      if (page === 0) value = numbering?.[0]?.start ?? 1;
      else if (next !== section) value = declared?.start ?? value + 1;
      else value += 1;
      section = next;
      printed.push(pageNumeral(value, declared?.numeral ?? 'decimal'));
    });
    const firstPage = new Map<number, number>();
    const requested = new Set(entries);
    const alignedAt = new Map<number, number[]>();
    const extra = new Set<number>();
    // Whether expected token `index` is one of its entry's heading words: every word, but for a run-in heading's paragraph.
    const judged = (index: number) => index < (headingEnds.get(expected[index]!.entry) ?? expected.length);
    for (const op of aligned) {
      if (op.kind === 'insert') extra.add(op.bi!);
      if (op.kind !== 'equal') continue;
      const entry = expected[op.ai!]!.entry;
      if (!firstPage.has(entry)) firstPage.set(entry, pdf[op.bi!]!.physicalPage);
      if (requested.has(entry) && judged(op.ai!)) alignedAt.set(entry, [...(alignedAt.get(entry) ?? []), op.bi!]);
    }
    const wordsOf = new Map<number, string[]>();
    expected.forEach((token, index) => {
      if (requested.has(token.entry) && judged(index)) wordsOf.set(token.entry, [...(wordsOf.get(token.entry) ?? []), token.word]);
    });
    const uncertainty = (entry: number): string | undefined => {
      const words = wordsOf.get(entry) ?? [];
      const at = alignedAt.get(entry) ?? [];
      if (words.length === 0) return undefined;
      if (at.length !== words.length) return `${words.length - at.length} of its ${words.length} words did not align with the PDF`;
      if (at.some((bi, index) => index > 0 && bi !== at[index - 1]! + 1)) return 'its aligned words are not printed together in the PDF';
      if (at.some((bi) => pdf[bi]!.physicalPage !== pdf[at[0]!]!.physicalPage)) return 'its aligned words run across a page break';
      const copy = [...extra].some((start) => words.every((word, offset) => extra.has(start + offset) && pdf[start + offset]!.word === word));
      return copy ? 'its words are also printed elsewhere, among the PDF words the comparison could not explain' : undefined;
    };
    return entries.map((entry) => {
      const page = firstPage.get(entry);
      if (page === undefined) return { entry, page: null, printed: null };
      const uncertain = uncertainty(entry);
      return { entry, page: page + 1, printed: printed[page] ?? null, ...(uncertain ? { uncertain } : {}) };
    });
  };

  // Align the PDF words with the source, then explain page breaks and footnote placement.
  type Recovered = Pick<PdfWordComparison['knownGenerated'], 'joinedLines' | 'wrappedHyphens'>;
  /**
   * The alignment with each run of missing and extra words that tab leaders explain turned into aligned words. A
   * run lies between two aligned source tokens, and is accepted when it splits, in order, into segments of two
   * kinds. A word segment is one or more missing source words and the extra PDF tokens that spell them, all on one
   * page: words apart by a space, a word's pieces together (broken after a footnote number only where the word
   * holds one), and a run of leader characters allowed only at a TAB of a paragraph's own with a leader, from that
   * paragraph's leaders, beside either word or on its own inside the paragraph, and beside its own paragraph's word
   * at the paragraph's start or end. A leader segment is extra tokens made only of leader characters at such a
   * TAB: those of the paragraph before, on its page, then those of the paragraph after, on its page. A cut between
   * two segments falls between words, or inside a word only after a footnote number. Each missing word is aligned
   * with the PDF token holding its first character, so a footnote number is placed on that token's page. Any run
   * that does not split so, or is too long to try, keeps its missing and extra words.
   */
  const explainLeaders = (ops: Array<Op<ExpectedToken, PdfPiece>>, pdf: readonly PdfPiece[]): Array<Op<ExpectedToken, PdfPiece>> => {
    if (leaderAfterToken.size === 0 && leaderBeforeToken.size === 0) return ops;
    // Work bound: segment regexes tried per run (a run past it keeps its missing and extra words), and the most words
    // or tokens in one segment.
    const MAX_TRIES = 20000;
    const MAX_VISITS = 2_000_000;
    const MAX_SEGMENT = 16;
    // Spaces and every source leader character, which a segment's PDF text may add to its words, and nothing else.
    const allLeaders = new Set([...leaderAfterToken.values(), ...leaderBeforeToken.values()].join(''));
    const bare = (text: string) => [...text].filter((char) => char !== ' ' && !allLeaders.has(char)).join('');
    const out: Array<Op<ExpectedToken, PdfPiece>> = [];
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    // A character class of leader characters, each character special inside a class (backslash, ], ^, -) escaped in one pass.
    const run = (leaders: string) => `[${leaders.replace(/[\\\]^-]/gu, '\\$&')}]+`;
    const only = (leaders: string) => new RegExp(`^${run(leaders)}$`, 'u');
    const partnerOfSource = new Map<number, number>();
    for (const op of ops) if (op.kind === 'equal') partnerOfSource.set(op.ai!, op.bi!);
    const pageOfSource = (index: number) => (partnerOfSource.has(index) ? pdf[partnerOfSource.get(index)!]!.physicalPage : undefined);
    let previous = -1;
    for (let at = 0; at < ops.length;) {
      if (ops[at]!.kind === 'equal') {
        previous = ops[at]!.ai!;
        out.push(ops[at]!);
        at += 1;
        continue;
      }
      let end = at;
      while (end < ops.length && ops[end]!.kind !== 'equal') end += 1;
      const group = ops.slice(at, end);
      const next = end < ops.length ? ops[end]!.ai! : expected.length;
      const missing = group.filter((op) => op.kind === 'delete').map((op) => op.ai!).sort((a, b) => a - b);
      const extra = group.filter((op) => op.kind === 'insert').map((op) => op.bi!).sort((a, b) => a - b);
      at = end;
      const contiguous = missing.every((index, offset) => index === previous + 1 + offset) && previous + 1 + missing.length === next;
      const hasLeader = Array.from({ length: next - previous }, (_, offset) => leaderBetween(previous + offset)).some(Boolean);
      if (!extra.length || !contiguous || !hasLeader) {
        out.push(...group);
        continue;
      }
      const page = (k: number) => pdf[extra[k]!]!.physicalPage;
      // The source token before missing word j (the aligned one before the run for j = 0).
      const before = (j: number) => (j === 0 ? previous : missing[j - 1]!);
      const canCut = (j: number) => j === 0 || j === missing.length || (expected[missing[j]!]!.piece?.at ?? 0) === 0 || expected[missing[j]!]!.piece!.mark;
      // Each missing word and extra token without spaces or leader characters, for a cheap first test of a segment.
      const bareWords = missing.map((index) => bare(expected[index]!.word));
      const bareTokens = extra.map((index) => bare(pdf[index]!.word));
      let tries = 0;
      let visits = 0;
      // The whole run, stripped the same way, must agree before any segment is tried.
      if (bareWords.join('') !== bareTokens.join('')) {
        out.push(...group);
        continue;
      }
      // A word segment: missing words j0..j1 spelled by extra tokens k0..k1, on one page, where `used` holds the sides
      // of the boundary before word j0 whose leader is already read (1 the left paragraph's, 2 the right's). Returns
      // each word's partner and the sides of the boundary after word j1 - 1 its trailing leader reads.
      const wordSegment = (j0: number, j1: number, k0: number, k1: number, used: number): { partners: number[]; reads: number } | undefined => {
        if (bareWords.slice(j0, j1).join('') !== bareTokens.slice(k0, k1).join('')) return undefined;
        if (new Set(Array.from({ length: k1 - k0 }, (_, offset) => page(k0 + offset))).size !== 1) return undefined;
        tries += 1;
        let pattern = '^';
        for (let j = j0; j < j1; j += 1) {
          const index = missing[j]!;
          const boundary = leaderBetween(index - 1);
          const piece = expected[index]!.piece;
          if (j === j0) {
            // Inside a paragraph a boundary's leader is read once, whichever side reads it.
            const free = (side: number) => (boundary?.cross ? (used & side) === 0 : used === 0);
            if (boundary?.left !== undefined && !boundary.cross && free(1)) pattern += `(?:${run(boundary.left)} ?)?`;
            if (boundary?.right !== undefined && free(2)) pattern += `(?:${run(boundary.right)} ?)?`;
          } else if ((piece?.at ?? 0) > 0) {
            pattern += piece!.mark ? ' ?' : '';
          } else if (boundary === undefined) {
            pattern += ' ';
          } else if (boundary.cross) {
            pattern += `${boundary.left === undefined ? '' : `(?: ?${run(boundary.left)})?`} ${boundary.right === undefined ? '' : `(?:${run(boundary.right)} ?)?`}`;
          } else {
            pattern += `(?: ?${run(`${boundary.left ?? ''}${boundary.right ?? ''}`)} ?| )`;
          }
          pattern += `(${escape(expected[index]!.word)})`;
        }
        const last = leaderBetween(missing[j1 - 1]!);
        if (last?.left !== undefined || (last?.right !== undefined && !last.cross)) {
          pattern += `(?<trail> ?${run(last.cross ? last.left! : `${last.left ?? ''}${last.right ?? ''}`)})?`;
        }
        pattern += '$';
        let text = '';
        const starts: number[] = [];
        for (let k = k0; k < k1; k += 1) {
          if (k > k0 && pdf[extra[k]!]!.token !== pdf[extra[k - 1]!]!.token) text += ' ';
          starts.push(text.length);
          text += pdf[extra[k]!]!.word;
        }
        const match = new RegExp(pattern, 'du').exec(text);
        if (!match) return undefined;
        const partners = Array.from({ length: j1 - j0 }, (_, offset) => {
          const from = match.indices![offset + 1]![0];
          let holder = 0;
          while (holder + 1 < starts.length && starts[holder + 1]! <= from) holder += 1;
          return extra[k0 + holder]!;
        });
        return { partners, reads: match.groups?.trail ? (last!.cross ? 1 : 3) : 0 };
      };
      // A leader segment: extra tokens k0..k1 at the boundary before missing word j, each only leader characters,
      // the left paragraph's first and on its page, then the right paragraph's on its page.
      // `used` holds the sides already read: inside a paragraph none may be; across paragraphs the left paragraph's
      // leader comes first, so once the right's is read nothing more is, and once the left's is only the right's is.
      const leaderSegment = (j: number, k0: number, k1: number, used: number): number => {
        const boundary = leaderBetween(before(j));
        if (!boundary || (used & 2) !== 0 || (!boundary.cross && used !== 0)) return 0;
        const leftPage = j === 0 ? pageOfSource(previous) : page(k0 - 1);
        const rightPage = j === missing.length ? pageOfSource(next) : k1 < extra.length ? page(k1) : undefined;
        const word = (k: number) => pdf[extra[k]!]!.word;
        if (!boundary.cross) {
          const leaders = only(`${boundary.left ?? ''}${boundary.right ?? ''}`);
          return Array.from({ length: k1 - k0 }, (_, offset) => k0 + offset).every((k) => leaders.test(word(k)) && (page(k) === leftPage || page(k) === rightPage)) ? 3 : 0;
        }
        const fits = (k: number, leaders: string | undefined, owner: number | undefined) => leaders !== undefined && only(leaders).test(word(k)) && (owner === undefined || page(k) === owner);
        for (let split = k0; split <= ((used & 1) !== 0 ? k0 : k1); split += 1) {
          let ok = true;
          for (let k = k0; k < k1 && ok; k += 1) ok = k < split ? fits(k, boundary.left, leftPage) : fits(k, boundary.right, rightPage);
          if (ok) return (split > k0 ? 1 : 0) | (split < k1 ? 2 : 0);
        }
        return 0;
      };
      // reach.get(`${j},${k},${used}`): how missing words 0..j and extra tokens 0..k were reached, `used` holding the
      // sides of the boundary before word j whose leader is already read. A leader segment needs a boundary none of
      // whose left and right are read in that order, so its two paragraphs' leaders keep their order.
      type Step = { key: string; partners: number[] };
      const reach = new Map<string, Step | null>([['0,0,0', null]]);
      for (let j0 = 0; j0 <= missing.length && tries <= MAX_TRIES && visits <= MAX_VISITS; j0 += 1) {
        for (let k0 = 0; k0 <= extra.length; k0 += 1) {
          for (const used of [0, 1, 2, 3]) {
            const from = `${j0},${k0},${used}`;
            if (!reach.has(from)) continue;
            for (let k1 = k0 + 1; k1 <= Math.min(extra.length, k0 + MAX_SEGMENT); k1 += 1) {
              const reads = leaderSegment(j0, k0, k1, used);
              if (reads && !reach.has(`${j0},${k1},${used | reads}`)) reach.set(`${j0},${k1},${used | reads}`, { key: from, partners: [] });
              for (let j1 = j0 + 1; j1 <= Math.min(missing.length, j0 + MAX_SEGMENT); j1 += 1) {
                visits += 1;
                if (!canCut(j1)) continue;
                const segment = wordSegment(j0, j1, k0, k1, used);
                if (segment && !reach.has(`${j1},${k1},${segment.reads}`)) reach.set(`${j1},${k1},${segment.reads}`, { key: from, partners: segment.partners });
              }
            }
          }
        }
      }
      const done = [0, 1, 2, 3].map((used) => `${missing.length},${extra.length},${used}`).find((key) => reach.has(key));
      if (done === undefined || tries > MAX_TRIES || visits > MAX_VISITS) {
        out.push(...group);
        continue;
      }
      const partners: number[] = [];
      for (let step = reach.get(done); step; step = reach.get(step.key)) partners.unshift(...step.partners);
      missing.forEach((index, offset) => out.push({ kind: 'equal', a: expected[index], b: pdf[partners[offset]!], ai: index, bi: partners[offset]! }));
    }
    return out;
  };
  /**
   * The alignment with its leaders explained (#1781). A word the source repeats can be matched to either copy at no
   * cost: a contents entry whose leader is glued to its words ("Alpha.....2") may leave its words matched to the
   * PDF copy of its heading, or its page number to a heading spelled like it, so the glued token and the words it
   * holds fall in different runs `explainLeaders` reads apart. When the alignment as found leaves words unexplained
   * and the source has a TAB with a leader, the words are aligned again against the PDF tokens split at each run of
   * leader characters ("Alpha", ".....", "2"), so one glued token holds every word it shows; the leader pieces match
   * nothing. Each token with a piece so matched is then read whole again, as one extra token with the source words
   * its pieces matched missing beside it, for `explainLeaders` to read under its own rules, glue included. That
   * alignment is kept only when it leaves fewer operations unexplained; tokens compared as pieces are never split.
   */
  const sourceLeaders = new Set([...leaderAfterToken.values(), ...leaderBeforeToken.values()].join(''));
  const sourceWordSet = new Set(expected.map((token) => token.word));
  // Only a paragraph with a TAB of its own with a leader prints a leader beside its words.
  const leaderEntries = new Set([...leaderAfterToken.keys(), ...leaderBeforeToken.keys()].map((index) => expected[index]!.entry));
  const leaderWordSet = new Set(expected.filter((token) => leaderEntries.has(token.entry)).map((token) => token.word));
  // By iteration: a paragraph can hold more words than a call takes arguments.
  let longestLeaderWord = 0;
  for (const word of leaderWordSet) longestLeaderWord = Math.max(longestLeaderWord, Array.from(word).length);
  /** A word made only of leader characters ("..."), which a leader run can also spell. */
  const allLeader = (word: string) => word !== '' && Array.from(word).every((char) => sourceLeaders.has(char));
  /**
   * A token's pieces, word pieces and runs of leader characters in turn, or undefined when it is a source word or
   * holds no leader beside other text. A source word may hold leader characters itself ("1.1", "Alpha."), so the
   * cuts are chosen to cover the most characters with words of paragraphs that have a TAB with a leader, then with
   * the fewest leader runs
   * ("1.1.....1" as "1.1", ".....", "1"; "Alpha......" as "Alpha.", ".....").
   */
  const leaderPieces = (word: string): Array<{ text: string; leader: boolean }> | undefined => {
    if (sourceWordSet.has(word)) return undefined;
    const chars = Array.from(word);
    const isLeader = (char: string) => sourceLeaders.has(char);
    if (!chars.some(isLeader)) return undefined;
    const leadersBefore = [0];
    for (const char of chars) leadersBefore.push(leadersBefore.at(-1)! + (isLeader(char) ? 1 : 0));
    // Cuts only at the ends of the token and beside a leader character, within the longest such word of either end of
    // a run of them (a word can take no more of a run), so a long leader costs no more than a short one.
    const cutSet = new Set([0, chars.length]);
    for (let start = 0; start < chars.length;) {
      if (!isLeader(chars[start]!)) {
        start += 1;
        continue;
      }
      let end = start;
      while (end < chars.length && isLeader(chars[end]!)) end += 1;
      for (let at = start; at <= end; at += 1) if (at - start <= longestLeaderWord || end - at <= longestLeaderWord) cutSet.add(at);
      start = end;
    }
    const cuts = [...cutSet].sort((a, b) => a - b);
    type Best = { covered: number; runs: number; from: number; kind: 'word' | 'leader' } | undefined;
    // best[k][kind]: the best cut of the first cuts[k] characters whose last piece is of that kind.
    const best: Array<{ word: Best; leader: Best }> = cuts.map(() => ({ word: undefined, leader: undefined }));
    const better = (a: Best, covered: number, runs: number) => a === undefined || covered > a.covered || (covered === a.covered && runs < a.runs);
    for (let j = 1; j < cuts.length; j += 1) {
      for (let i = 0; i < j; i += 1) {
        const from = cuts[i]!;
        const to = cuts[j]!;
        // Only a piece no longer than the longest such word can be one.
        const piece = to - from <= longestLeaderWord ? chars.slice(from, to).join('') : '';
        // A word piece follows a leader run or starts the token.
        const afterLeader = i === 0 ? { covered: 0, runs: 0 } : best[i]!.leader;
        if (afterLeader) {
          const covered = afterLeader.covered + (leaderWordSet.has(piece) ? to - from : 0);
          if (better(best[j]!.word, covered, afterLeader.runs)) best[j]!.word = { covered, runs: afterLeader.runs, from: i, kind: 'word' };
        }
        // A leader run follows a word piece or starts the token.
        const afterWord = i === 0 ? { covered: 0, runs: 0 } : best[i]!.word;
        if (afterWord && leadersBefore[to]! - leadersBefore[from]! === to - from) {
          if (better(best[j]!.leader, afterWord.covered, afterWord.runs + 1)) best[j]!.leader = { covered: afterWord.covered, runs: afterWord.runs + 1, from: i, kind: 'leader' };
        }
      }
    }
    const last = best.length - 1;
    const end = [best[last]!.word, best[last]!.leader].reduce<Best>((a, b) => (b && better(a, b.covered, b.runs) ? b : a), undefined);
    if (!end || end.runs === 0) return undefined;
    const pieces: Array<{ text: string; leader: boolean }> = [];
    let at = last;
    let kind: 'word' | 'leader' = end.kind;
    while (at > 0) {
      const step = best[at]![kind]!;
      pieces.unshift({ text: chars.slice(cuts[step.from]!, cuts[at]!).join(''), leader: kind === 'leader' });
      at = step.from;
      kind = kind === 'word' ? 'leader' : 'word';
    }
    return pieces;
  };
  const unexplainedCount = (ops: ReadonlyArray<Op<ExpectedToken, PdfPiece>>) => ops.filter((op) => op.kind !== 'equal').length;
  const leastUnexplained = (
    found: { ops: Array<Op<ExpectedToken, PdfPiece>>; markSplits: Array<{ page: number; words: string }> },
    pdf: readonly PdfPiece[],
  ): { ops: Array<Op<ExpectedToken, PdfPiece>>; markSplits: Array<{ page: number; words: string }> } => {
    const explained = explainLeaders(found.ops, pdf);
    if (unexplainedCount(explained) === 0 || sourceLeaders.size === 0) return { ops: explained, markSplits: found.markSplits };
    // Each split piece: its word, the token index in `pdf` it comes from, and whether it is a leader run.
    const split: Array<{ word: string; from: number; leader: boolean; cut?: true }> = [];
    const wholeTokens = new Set<number>();
    pdf.forEach((token, index) => {
      const pieces = token.piece ? undefined : leaderPieces(token.word);
      if (!pieces) split.push({ word: token.word, from: index, leader: false });
      else {
        wholeTokens.add(index);
        // A piece is a leader run as the cut reads it: a word piece may be made of leader characters too ("...").
        for (const piece of pieces) split.push({ word: piece.text, from: index, leader: piece.leader, cut: true });
      }
    });
    if (wholeTokens.size === 0) return { ops: explained, markSplits: found.markSplits };
    // A source word made only of leader characters ("...") never pairs with a piece cut from a glued token: a leader
    // run spells it as well, so such a contents page fails closed rather than read a leader as a missing word.
    const aligned = myersDiff(expected, split, (x, y) => !y.leader && x.word === y.word && !(y.cut && allLeader(x.word)));
    if (!aligned) return { ops: explained, markSplits: found.markSplits };
    // Read whole again: an unsplit token keeps its match; a split token is one extra token, at its first piece, and
    // each source word matched to one of its pieces is missing there.
    const whole: Array<Op<ExpectedToken, PdfPiece>> = [];
    const placed = new Set<number>();
    for (const op of aligned) {
      const from = op.bi === undefined ? undefined : split[op.bi]!.from;
      if (from !== undefined && !wholeTokens.has(from)) {
        whole.push(op.kind === 'equal' ? { kind: 'equal', a: op.a, b: pdf[from], ai: op.ai, bi: from } : { kind: 'insert', b: pdf[from], bi: from });
        continue;
      }
      if (from !== undefined && !placed.has(from)) {
        placed.add(from);
        whole.push({ kind: 'insert', b: pdf[from], bi: from });
      }
      if (op.kind !== 'insert') whole.push({ kind: 'delete', a: op.a, ai: op.ai });
    }
    const refit = piecesFit(whole, expected, pdf);
    const reexplained = explainLeaders(refit.ops, pdf);
    return unexplainedCount(reexplained) < unexplainedCount(explained)
      ? { ops: widenUnexplained(refit.ops, reexplained, pdf), markSplits: refit.markSplits }
      : { ops: widenUnexplained(found.ops, explained, pdf), markSplits: found.markSplits };
  };
  /**
   * The last resort for a spelling still read two ways ("Alpha........." as "Alpha" or "Alpha." and a leader): in
   * the alignment before leaders are explained, where every source word and PDF token appears once, each run of
   * operations left unexplained takes in up to WIDEN matched words on each side, read as missing and extra again,
   * and `explainLeaders` reads the whole alignment again; the result is kept only when fewer operations stay
   * unexplained, so every word it matches passes `explainLeaders`' own rules. Bounded by MAX_WIDENINGS readings. A
   * window holding a source word made only of leader characters ("## ...") is never widened: there a leader can be
   * read as that word, and a missing word as a leader not drawn.
   */
  const WIDEN = 6;
  const MAX_WIDENINGS = 200;
  const touchesLeader = (op: Op<ExpectedToken, PdfPiece>) => op.kind !== 'insert' && (leaderAfterToken.has(op.ai!) || leaderBeforeToken.has(op.ai!) || leaderAfterToken.has(op.ai! - 1));
  const widenUnexplained = (raw: Array<Op<ExpectedToken, PdfPiece>>, explainedRaw: Array<Op<ExpectedToken, PdfPiece>>, pdf: readonly PdfPiece[]): Array<Op<ExpectedToken, PdfPiece>> => {
    let current = raw;
    let explained = explainedRaw;
    let cursor = 0;
    for (let attempts = 0; attempts < MAX_WIDENINGS;) {
      // Where, in the alignment before explanation, the next operation left unexplained sits.
      const position = new Map<string, number>();
      current.forEach((op, index) => {
        if (op.kind === 'delete') position.set(`d${op.ai}`, index);
        if (op.kind === 'insert') position.set(`i${op.bi}`, index);
      });
      const pending = explained.flatMap((op) => (op.kind === 'equal' ? [] : [position.get(op.kind === 'delete' ? `d${op.ai}` : `i${op.bi}`)!])).filter((index) => index >= cursor).sort((a, b) => a - b);
      if (pending.length === 0) break;
      const at = pending[0]!;
      let end = at;
      while (end < current.length && current[end]!.kind !== 'equal') end += 1;
      let improved = false;
      for (let width = 1; width <= WIDEN && attempts < MAX_WIDENINGS && !improved; width += 1) {
        let left = at;
        while (left > 0 && current[left - 1]!.kind !== 'equal') left -= 1;
        for (let taken = 0; left > 0 && taken < width; left -= 1) if (current[left - 1]!.kind === 'equal') taken += 1;
        let right = end;
        for (let taken = 0; right < current.length && taken < width; right += 1) if (current[right]!.kind === 'equal') taken += 1;
        const window = current.slice(left, right);
        // A word made only of leader characters reads as a leader as well as a word: such a window is left as it is.
        if (!window.some(touchesLeader) || window.some((op) => op.kind !== 'insert' && allLeader(op.a!.word))) continue;
        attempts += 1;
        const apart = window.flatMap((op): Array<Op<ExpectedToken, PdfPiece>> => (op.kind === 'equal' ? [{ kind: 'delete', a: op.a, ai: op.ai }, { kind: 'insert', b: op.b, bi: op.bi }] : [op]));
        // Missing words before extra tokens within the window, each in order, as the alignment writes a run.
        const candidate = [...current.slice(0, left), ...apart.filter((op) => op.kind === 'delete'), ...apart.filter((op) => op.kind === 'insert'), ...current.slice(right)];
        const reread = explainLeaders(candidate, pdf);
        if (unexplainedCount(reread) < unexplainedCount(explained)) {
          current = candidate;
          explained = reread;
          improved = true;
          cursor = left;
        }
      }
      if (!improved) cursor = end;
    }
    return explained;
  };
  type Evaluation = { result: PdfWordComparison; extraIdx: number[]; pdf: PdfPiece[]; ops: Array<Op<ExpectedToken, PdfPiece>> | null };
  const evaluate = (read: readonly PdfToken[], split: ReturnType<typeof joinSplitRows>, recovered: Recovered): Evaluation => {
    const pdf: PdfPiece[] = read.flatMap((token, index) => {
      const pieces = spellings.get(token.word);
      return pieces ? pieces.map((word, at) => ({ ...token, word, token: index, piece: { at, of: pieces.length } })) : [{ ...token, token: index }];
    });
    const fit = (() => {
      const raw = myersDiff(expected, pdf, (x, y) => x.word === y.word);
      return raw ? piecesFit(raw, expected, pdf) : undefined;
    })();
    const chosen = fit ? leastUnexplained(fit, pdf) : undefined;
    const ops = chosen ? chosen.ops : null;
    const markSplits = chosen?.markSplits ?? [];

    const missing = new Set<number>();
    const extraIdx: number[] = [];
    const footerMismatches: PdfWordComparison['footerMismatches'] = [];
    const unverifiedTableHeaders: PdfWordComparison['unverifiedTableHeaders'] = [];
    const repeatedTableHeaders: PdfWordComparison['knownGenerated']['repeatedTableHeaders'] = [];
    let located: PdfWordComparison['located'];
    // Source words the page-break model found at the top of a page, and that page: a reference mark among them is
    // printed there.
    const headPage = new Map<number, number>();
    if (ops) {
      const firstOnPage: Array<number | undefined> = pages.map(() => undefined);
      const lastOnPage: Array<number | undefined> = pages.map(() => undefined);
      const aligned: Array<{ index: number; page: number }> = [];
      for (const op of ops) {
        if (op.kind === 'delete') missing.add(op.ai!);
        else if (op.kind === 'insert') extraIdx.push(op.bi!);
        else {
          const page = pdf[op.bi!]!.page;
          firstOnPage[page] ??= op.ai!;
          lastOnPage[page] = op.ai!;
          aligned.push({ index: op.ai!, page });
        }
      }
      // Pages that hold the continuation of a split row belong to that row: its section, and its place in the source.
      const pinned = new Map<number, SplitRow>();
      for (const row of split.rows) for (const page of row.pages.slice(1)) pinned.set(page, row);
      if (split.exhausted) unverifiedTableHeaders.push({ page: 0, words: '', reason: 'table rows split across pages have too many possible readings to check' });
      const model = explainPageBreaks({
        source, expected, headers, pages: pages.length, firstOnPage, lastOnPage, aligned, headRuns, pinned,
        noteOnly,
        found: (page) => regions[page]!.join(' '),
        region: (section, page, opens) => regionFor(section, page, opens).join(' '),
        sectionCount: effective.length,
        spell: (word) => spellings.get(word),
      });
      for (const index of model.explained.keys()) missing.delete(index);
      for (const [index, page] of model.explained) headPage.set(index, page);
      footerMismatches.push(...model.footerMismatches);
      // The section each page's aligned source words belong to pins where the page numbering restarts.
      const pageSections: Array<number | undefined> = pages.map(() => undefined);
      // The source words the page-break model found at a page's head come first on that page, so they pin it before
      // its aligned words do; a page whose only source words are there is still pinned to their section.
      for (const [index, page] of model.explained) pageSections[page] ??= source.body[expected[index]!.entry]?.section ?? 0;
      for (const { index, page } of aligned) pageSections[page] ??= source.body[expected[index]!.entry]?.section ?? 0;
      footerMismatches.push(...pageNumberSequenceMismatches(pageSections, noteOnly));
      if (options.locate) located = locateEntries(options.locate, ops, pdf, pageSections);
      unverifiedTableHeaders.push(...model.unverified);
      repeatedTableHeaders.push(...model.repeated);
    } else {
      expected.forEach((_, i) => missing.add(i));
    }
    const footnoteMismatches: PdfWordComparison['footnoteMismatches'] = footnoteAreas.resumed.map((entry) => ({ ...entry }));
    const { consumed, sequence, notePages, areas } = footnoteAreas;
    if (consumed < sequence.length) {
      const stuck = sequence[consumed]!;
      const lastPage = areas.reduce((found, area, page) => (area.length > 0 ? page : found), -1);
      footnoteMismatches.push({
        note: stuck.note + 1,
        page: Math.max(lastPage, 0) + 1,
        reason: consumed === 0 ? 'no page ends with the first footnote' : 'the footnote text stops matching the page foot areas here',
        words: sequence.slice(consumed, consumed + 8).map((token) => token.word).join(' '),
      });
    }
    const deferredNotes: PdfWordComparison['knownGenerated']['deferredNotes'] = [];
    if (ops) {
      const markPage = new Map<number, number>();
      for (const op of ops) if (op.kind === 'equal') markPage.set(op.ai!, pdf[op.bi!]!.physicalPage);
      // A reference mark is printed where it aligned or, found by the page-break model at the top of a page, on that
      // page. One that is neither is already reported as missing.
      const referencePages = notes.map((_, note) => {
        const token = markTokens.get(note);
        return token === undefined ? undefined : markPage.get(token) ?? headPage.get(token);
      });
      // A note whose start is lost belongs on the page of its reference, when that aligned.
      for (const index of footnoteAreas.lostStarts) {
        const page = referencePages[footnoteMismatches[index]!.note - 1];
        if (page !== undefined) footnoteMismatches[index]!.page = page + 1;
      }
      const placement = footnotePlacement(referencePages, notePages, footnoteAreas.noteEndPages);
      footnoteMismatches.push(...placement.mismatches);
      deferredNotes.push(...placement.deferred);
    }
    const missingSpans = groupSpans([...missing].sort((a, b) => a - b), expected.map((token) => token.word), expectedGlued);
    const unexplainedExtra = groupSpans(extraIdx, pdf.map((token) => token.word), pdf.map((token) => (token.piece?.at ?? 0) > 0));
    const result: PdfWordComparison = {
      passed: ops !== null && missingSpans.length === 0 && unexplainedExtra.length === 0 && footerMismatches.length === 0 && unverifiedTableHeaders.length === 0 && footnoteMismatches.length === 0 && (options.unplacedGlyphs ?? []).length === 0,
      normalization: leaderAfterToken.size || leaderBeforeToken.size ? `${PDF_WORD_NORMALIZATION} ${PDF_LEADER_NORMALIZATION}` : PDF_WORD_NORMALIZATION,
      alignment: ops ? 'complete' : 'over-budget',
      expectedWords: sourceWords,
      pdfWords: read.length,
      missing: missingSpans,
      unexplainedExtra,
      footerMismatches,
      unverifiedTableHeaders,
      unplacedGlyphs: options.unplacedGlyphs ?? [],
      footnoteMismatches,
      knownGenerated: {
        footnoteAreas: areas.map((area) => area.join(' ')),
        footerRegions: regions.map((region) => region.join(' ')),
        listMarkers,
        repeatedTableHeaders,
        splitRows: split.rows.map(({ table, row, pages: spanned }) => ({ table, row, pages: spanned.map((page) => page + 1) })),
        joinedLines: recovered.joinedLines,
        wrappedHyphens: [...footnoteAreas.wrapped, ...recovered.wrappedHyphens].sort((a, b) => a.page - b.page),
        markSplits,
        movedGlyphs: options.movedGlyphs ?? [],
        deferredNotes,
      },
      limitations: source.headers || source.firstPage ? `${PDF_WORD_LIMITATIONS} ${PDF_HEADER_LIMITATIONS}` : PDF_WORD_LIMITATIONS,
      ...(options.locate ? { located: located ?? options.locate.map((entry) => ({ entry, page: null, printed: null })) } : {}),
    };
    extraPagesOf.set(result, extraIdx.map((index) => pdf[index]!.physicalPage));
    if (footnoteAreas.gapOverBudget) gapOverBudgetResults.add(result);
    // An uncertain placement matters only to a failed comparison (#1788); a passing one records none.
    if (result.passed && result.located) result.located = result.located.map(({ uncertain: _uncertain, ...placed }) => placed);
    return { result, extraIdx, pdf, ops };
  };

  // Per page body word: whether it is the last word of its raw line (`pageLineEnds`).
  // The last body word of a page can only wrap onto the next page, so its next raw line on this page (the footnote
  // area, set aside) does not count against it, and it needs only a bare line end.
  const bodyLineEnds = pageLineEnds.map((ends, page) => {
    const offset = regions[page]!.length + headRuns[page]!.length;
    const count = bodies[page]!.length;
    return ends.next.slice(offset, offset + count).map((end, index) => (index === count - 1 ? ends.bare[offset + index]! : end));
  });

  // A reading of the page bodies: the words as read (possibly split or rejoined below), where their lines end, and
  // the evaluation rebuilt from them (split rows, alignment, page model, footnotes).
  type Reading = { bodies: string[][]; lineEnds: boolean[][]; recovered: Recovered; evaluation: Evaluation };
  const evaluateBodies = (pageBodies: string[][], lineEnds: boolean[][], recovered: Recovered): Reading => {
    const read = readBodies(pageBodies);
    return { bodies: pageBodies, lineEnds, recovered, evaluation: evaluate(read.read, read.split, recovered) };
  };
  let reading = evaluateBodies(bodies, bodyLineEnds, { joinedLines: [], wrappedHyphens: [] });
  if (reading.evaluation.result.passed) return reading.evaluation.result;
  // Layout text is evidence only page for page; with a different page count it is not used at all.
  const layout = layoutTexts?.length === pageTexts.length ? layoutTexts : undefined;
  if (layout) {
    // A justified line LibreOffice exported without space glyphs reads back as one token. The candidates are the
    // tokens the first alignment could not place or, when it was over budget, every token; never a word of a
    // rejoined row, which matched the source exactly, nor a word compared as pieces. The readings, and the raw and
    // layout text they are counted in, are in pieces too, so a run-together line can end in a word that pdftotext
    // also broke after its footnote number ("TheClosing1" then ".").
    const unsplit = reading.evaluation;
    const joinable = (unsplit.ops ? unsplit.extraIdx.map((index) => unsplit.pdf[index]!) : unsplit.pdf)
      .filter((token) => token.origin >= 0 && !token.piece);
    const splits = splitJoinedTokens(joinable, expected.map((token) => token.word), reading.bodies, pageTexts.map((text) => asPieces(words(text))), layout.map((text) => asPieces(words(text))));
    if (splits.size > 0) {
      // Split the page bodies as read; only the last word of a split token can end its line.
      const resplit = reading.bodies.map((tokens, page) => tokens.flatMap((word, index) => splits.get(`${page}:${index}`) ?? [word]));
      const ends = reading.bodies.map((tokens, page) => tokens.flatMap((_, index) => {
        const end = reading.lineEnds[page]![index]!;
        const split = splits.get(`${page}:${index}`);
        return split ? split.map((__, at) => at === split.length - 1 && end) : [end];
      }));
      const joinedLines = [...splits].map(([key, split]) => ({ page: Number(key.split(':')[0]) + 1, words: split.join(' ') }));
      reading = evaluateBodies(resplit, ends, { ...reading.recovered, joinedLines });
      if (reading.evaluation.result.passed) return reading.evaluation.result;
    }
  }
  // A word holding a dash that LibreOffice wrapped right after the dash reads back as two tokens, one ending its
  // line. Rejoin them only where the alignment left exactly that source word missing (see `wrappedDashJoins`).
  const { ops, pdf } = reading.evaluation;
  // A word can also wrap across a page break (#1777): the next page's footer region, which pdftotext reads at
  // that page's head, comes between the pieces and is set aside before the bodies are read. The rejoin may cross
  // into the next page only when nothing else is set aside there (no repeated table header), and only for a
  // source word that holds no footnote number and whose neighbours in the source are in its own section (see
  // `wrappedDashJoins`).
  const crossable = new Set(headRuns.flatMap((run, page) => (page > 0 && run.length === 0 ? [page] : [])));
  const marked = new Set(markTokens.values());
  const sectionOfToken = (index: number) => source.body[expected[index]!.entry]?.section ?? 0;
  const crossesInto = (index: number) => !marked.has(index)
    && index > 0 && sectionOfToken(index - 1) === sectionOfToken(index)
    && index < expected.length - 1 && sectionOfToken(index + 1) === sectionOfToken(index);
  const joins = ops ? wrappedDashJoins(ops, expected, pdf, reading.lineEnds, reading.bodies, crossable, crossesInto) : new Map<string, number>();
  if (joins.size === 0) return reading.evaluation.result;
  // Rebuild the page bodies with `use` joined and compare again. Also returns where each word joined across a
  // page break sits in the rebuilt bodies (`page:index`).
  const rejoin = (use: ReadonlyMap<string, number>) => {
    const rejoined: string[][] = [];
    const rejoinedEnds: boolean[][] = [];
    const wrappedHyphens: Recovered['wrappedHyphens'] = [];
    const crossed: string[] = [];
    // Per page: how many words at its head a join from the page before has taken. The joined word stays on the
    // page where it starts (where a heading starting with it is located), so the next page starts with the word
    // after it, which is in the joined word's section.
    const taken = new Map<number, number>();
    reading.bodies.forEach((tokens, page) => {
      const out: string[] = [];
      const ends: boolean[] = [];
      for (let index = taken.get(page) ?? 0; index < tokens.length;) {
        const count = use.get(`${page}:${index}`) ?? 1;
        const here = tokens.slice(index, index + count);
        const carried = count - here.length;
        const pieces = carried > 0 ? [...here, ...reading.bodies[page + 1]!.slice(0, carried)] : here;
        if (carried > 0) {
          taken.set(page + 1, carried);
          crossed.push(`${page}:${out.length}`);
        }
        if (count > 1) wrappedHyphens.push({ page: page + 1, words: pieces.join(' ') });
        out.push(pieces.join(''));
        ends.push(carried > 0 ? reading.lineEnds[page + 1]![carried - 1]! : reading.lineEnds[page]![index + count - 1]!);
        index += count;
      }
      rejoined.push(out);
      rejoinedEnds.push(ends);
    });
    return { evaluation: evaluateBodies(rejoined, rejoinedEnds, { ...reading.recovered, wrappedHyphens }).evaluation, crossed };
  };
  const { evaluation, crossed } = rejoin(joins);
  if (crossed.length === 0) return evaluation.result;
  // The joins were chosen against one missing occurrence of each spelling; the comparison of the rebuilt bodies may
  // match a joined word to another occurrence spelled the same. A word joined across a page break must match a
  // source word that may cross one (`crossesInto`), or no join crosses a page break.
  const partnerOf = new Map<string, number>();
  for (const op of evaluation.ops ?? []) {
    if (op.kind !== 'equal') continue;
    const token = evaluation.pdf[op.bi!]!;
    if (!token.piece && token.origin >= 0) partnerOf.set(`${token.page}:${token.origin}`, op.ai!);
  }
  if (crossed.every((key) => partnerOf.has(key) && crossesInto(partnerOf.get(key)!))) return evaluation.result;
  const samePage = new Map([...joins].filter(([key, count]) => {
    const [page, index] = key.split(':').map(Number) as [number, number];
    return index + count <= reading.bodies[page]!.length;
  }));
  return samePage.size === 0 ? reading.evaluation.result : rejoin(samePage).evaluation.result;
}

/**
 * A source word holding a dash ("re-evaluate", "1990–2000"), or an opening parenthesis or bracket after its first
 * character ("1.02(b)(i)", a cross-reference number; "[Sample Seller][the Company]", adjacent bracketed alternatives),
 * can wrap right after the dash or right before the parenthesis or bracket, and a word opening with a quotation mark
 * ('"Lookback', a defined term) can wrap right after the mark: LibreOffice ends one
 * line with "re-" and starts the next with "evaluate", and `pdftotext -raw` reads two tokens. The raw text alone
 * cannot tell that wrap from a stray dash, so a rejoin needs both of these: the tokens are consecutive in the body
 * as read (never in a rejoined table row, never compared as pieces), on one page or across one page break (the last
 * word of a page's body, then the first of the next page's body, where that page is in `crossable`: its footer
 * region, read at its head, is set aside, and nothing else is; the missing source word must then pass
 * `crossesInto`, and the caller checks that the repeated comparison matches the joined word to such a source word),
 * every token but the last is the last word of its
 * raw line and ends in a dash (Unicode Pd), is followed by a token starting with "(" or "[", or is only an opening quotation mark; and, within one maximal run of alignment operations
 * that are not matches (a run at the start or end of the text included), the alignment left every one of them
 * unplaced and left a source word missing that is, character for character, their concatenation. Each missing
 * source word is used once. A fragment the alignment matched to a neighbouring source word spelled the same is
 * not rejoined (a false failure, never a guess). Returns, by `page:index` of the first token in the page bodies
 * as read, how many tokens to join (counting on into the next page's body when the join crosses a page break). The caller then rebuilds the whole comparison from the joined bodies, so a
 * join passes only if the joined word then aligns.
 */
function wrappedDashJoins(
  ops: ReadonlyArray<Op<ExpectedToken, PdfPiece>>,
  expected: readonly ExpectedToken[],
  pdf: readonly PdfPiece[],
  lineEnds: readonly (readonly boolean[])[],
  bodies: readonly (readonly string[])[],
  crossable: ReadonlySet<number>,
  crossesInto: (expectedIndex: number) => boolean,
): Map<string, number> {
  const joins = new Map<string, number>();
  // `token` comes right after `before` in the body as read: next on the same page, or first on the next page
  // when `before` ends its page and the break between them can be crossed.
  const follows = (before: PdfPiece, token: PdfPiece) => (token.page === before.page
    ? token.origin === before.origin + 1
    : token.page === before.page + 1 && crossable.has(token.page) && token.origin === 0 && before.origin === bodies[before.page]!.length - 1);
  const plain = (index: number) => {
    const token = pdf[index];
    return token && !token.piece && token.origin >= 0 ? token : undefined;
  };
  // A token that continues onto the next line: it ends its raw line and continues the word there (`continuesWord`).
  const wraps = (token: PdfPiece, next: PdfPiece) => lineEnds[token.page]?.[token.origin] === true && continuesWord(token.word, next.word);
  for (let start = 0; start < ops.length;) {
    if (ops[start]!.kind === 'equal') {
      start += 1;
      continue;
    }
    let end = start;
    while (end < ops.length && ops[end]!.kind !== 'equal') end += 1;
    const stretch = ops.slice(start, end);
    start = end;
    // Each missing source word, by spelling: the indices of its unused occurrences.
    const missing = new Map<string, number[]>();
    for (const op of stretch) {
      if (op.kind !== 'delete' || expected[op.ai!]!.piece) continue;
      const word = expected[op.ai!]!.word;
      missing.set(word, [...(missing.get(word) ?? []), op.ai!]);
    }
    const unplaced = new Set(stretch.flatMap((op) => (op.kind === 'insert' ? [op.bi!] : [])));
    const order = [...unplaced].sort((a, b) => a - b);
    for (let at = 0; at < order.length; at += 1) {
      const first = plain(order[at]!);
      if (!first) continue;
      let joined = first.word;
      for (let next = order[at]! + 1; ; next += 1) {
        const before = pdf[next - 1]!;
        const token = plain(next);
        if (!token || !wraps(before, token) || !unplaced.has(next) || !follows(before, token) || token.page > first.page + 1) break;
        joined += token.word;
        const left = missing.get(joined) ?? [];
        // Across a page break, only a source word that may cross one (`crossesInto`) is used.
        const use = token.page === first.page ? (left.length > 0 ? 0 : -1) : left.findIndex(crossesInto);
        if (use >= 0) {
          left.splice(use, 1);
          joins.set(`${first.page}:${first.origin}`, next - order[at]! + 1);
          at = order.indexOf(next);
          break;
        }
      }
    }
  }
  return joins;
}

/**
 * A token that is only a quotation mark that can open a word: a straight one (which can also close one) or a curly
 * opening one, double or single. A join still needs the concatenation to be exactly a missing source word.
 */
const OPENING_QUOTE_TOKEN = /^["'\u201c\u2018]$/u;

/**
 * Whether `word`, the last word of its raw line, can continue as one word with `next`, the first word of the next
 * line, as LibreOffice wraps a word in the body and in a footnote area alike: `word` ends in a dash ("re-" then
 * "evaluate"), or `next` starts with "(" or "[", where LibreOffice also breaks a word ("1.02(b)" then "(i)" for the
 * cross-reference "1.02(b)(i)"; "Seller]" then "[the" for the adjacent alternatives "[Sample Seller][the Company]"),
 * or `word` is nothing but an opening quotation mark, which LibreOffice can leave at the end of a page before the
 * bold defined term after it (#1777: '(the "' then "Lookback" for '(the "Lookback Date")'). This is the shape of the
 * tokens only; a join also needs the line end and the exact source word its caller asks for.
 */
function continuesWord(word: string, next: string): boolean {
  return /\p{Pd}$/u.test(word) || next.startsWith('(') || next.startsWith('[') || OPENING_QUOTE_TOKEN.test(word);
}

/** A body word as read: its page in the reading (after split rows are rejoined), where it is printed, and its index in its page's body (-1 in a rejoined row). */
type PdfToken = { word: string; page: number; physicalPage: number; origin: number };

/**
 * `word` (with mark sentinels) without them; `numbers`, the offset right after each footnote number; `cuts`, those
 * that text follows, where pdftotext can break the word.
 */
function markCuts(word: string): { plain: string; cuts: number[]; numbers: number[] } {
  const numbers: number[] = [];
  let plain = '';
  for (const char of word) {
    if (char === MARK_CLOSE) numbers.push(plain.length);
    else if (char !== MARK_OPEN) plain += char;
  }
  return { plain, numbers, cuts: [...new Set(numbers)].filter((cut) => cut > 0 && cut < plain.length) };
}

function cutAt(word: string, cuts: readonly number[]): string[] {
  const bounds = [0, ...cuts, word.length];
  return bounds.slice(1).map((end, index) => word.slice(bounds[index], end));
}

/**
 * Hold the alignment of pieces to what pdftotext can print. A source word holding a footnote number must align
 * whole, piece for piece in order, with PDF pieces that are consecutive and on one page, every PDF token among
 * them lying wholly inside the word: it was printed as one token or broken right after its numbers. Any other
 * word compared as pieces must align with exactly the pieces of one PDF token: it was printed whole. And the
 * pieces of one PDF token must all align inside one source word. A word that does not fit has its aligned
 * pieces, and their partners, turned into missing and extra words. Returns the alignment and, per source word
 * holding a number that came out as more than one token, its tokens as read.
 */
function piecesFit(ops: ReadonlyArray<Op<ExpectedToken, PdfPiece>>, expected: readonly ExpectedToken[], pdf: readonly PdfPiece[]): {
  ops: Array<Op<ExpectedToken, PdfPiece>>;
  markSplits: Array<{ page: number; words: string }>;
} {
  const partnerOf = new Map<number, number>();
  const sourceOf = new Map<number, number>();
  for (const op of ops) {
    if (op.kind !== 'equal') continue;
    partnerOf.set(op.ai!, op.bi!);
    sourceOf.set(op.bi!, op.ai!);
  }
  const unfit = new Set<number>();
  const reject = (sources: readonly number[]) => {
    for (const index of sources) if (partnerOf.has(index)) unfit.add(index);
  };
  const splits: Array<{ word: number; page: number; words: string }> = [];
  for (let start = 0; start < expected.length; start += 1) {
    const piece = expected[start]!.piece;
    if (!piece || piece.at !== 0) continue;
    const own = Array.from({ length: piece.of }, (_, offset) => start + offset);
    const partners = own.map((index) => partnerOf.get(index));
    if (partners.every((partner) => partner === undefined)) continue;
    const placed = partners.filter((partner): partner is number => partner !== undefined);
    let fits = placed.length === own.length && placed.every((partner, offset) => offset === 0 || partner === placed[offset - 1]! + 1)
      && placed.every((partner) => pdf[partner]!.physicalPage === pdf[placed[0]!]!.physicalPage);
    if (fits) {
      const tokens = [...new Set(placed.map((partner) => pdf[partner]!.token))];
      // Every PDF token involved lies wholly inside this word.
      fits = tokens.every((token) => placed.filter((partner) => pdf[partner]!.token === token).length === (pdf[placed.find((partner) => pdf[partner]!.token === token)!]!.piece?.of ?? 1));
      // A word without a footnote number was printed whole.
      if (fits && !piece.mark) fits = tokens.length === 1;
      if (fits && tokens.length > 1) {
        splits.push({
          word: piece.word,
          page: pdf[placed[0]!]!.physicalPage + 1,
          words: placed.map((partner, offset) => (offset > 0 && (pdf[partner]!.piece?.at ?? 0) === 0 ? ` ${pdf[partner]!.word}` : pdf[partner]!.word)).join(''),
        });
      }
    }
    if (!fits) reject(own);
  }
  // The pieces of one PDF token align inside one source word, or not at all.
  for (let start = 0; start < pdf.length; start += 1) {
    const piece = pdf[start]!.piece;
    if (!piece || piece.at !== 0) continue;
    const sources = Array.from({ length: piece.of }, (_, offset) => sourceOf.get(start + offset));
    if (sources.every((source) => source === undefined)) continue;
    const words = new Set(sources.map((source) => (source === undefined ? undefined : expected[source]!.piece?.word)));
    if (sources.some((source) => source === undefined) || words.size !== 1 || words.has(undefined)) {
      reject(sources.filter((source): source is number => source !== undefined));
    }
  }
  // Rejecting one piece of a source word rejects all of its aligned pieces, and its entry in `markSplits`.
  const rejectedWords = new Set([...unfit].flatMap((index) => (expected[index]!.piece ? [expected[index]!.piece!.word] : [])));
  expected.forEach((token, index) => {
    if (token.piece && rejectedWords.has(token.piece.word) && partnerOf.has(index)) unfit.add(index);
  });
  const markSplits = splits.filter((split) => !rejectedWords.has(split.word)).map(({ page, words }) => ({ page, words }));
  if (unfit.size === 0) return { ops: [...ops], markSplits };
  const out: Array<Op<ExpectedToken, PdfPiece>> = [];
  for (const op of ops) {
    if (op.kind === 'equal' && unfit.has(op.ai!)) {
      out.push({ kind: 'delete', a: op.a, ai: op.ai });
      out.push({ kind: 'insert', b: op.b, bi: op.bi });
    } else out.push(op);
  }
  return { ops: out, markSplits };
}

/**
 * A justified line that LibreOffice exported without space glyphs (observed with an underlined word on the
 * line) reads back from `pdftotext -raw` as one token: "anamountequalto(a)the…". The raw text cannot show where
 * the words of such a token break, so a split needs independent evidence: `pdftotext -layout`, which places words
 * by glyph position, prints the same line with its spaces. A candidate token is split only into a run of two or
 * more consecutive source words that spells it exactly, and only when that is its one reading that the layout
 * text of its page shows, spaced, more often than the raw text does. Every spaced occurrence in the raw text is
 * also in the layout text, so each split must account for an occurrence of its own: the tokens split into a
 * reading on a page may not outnumber the layout text's surplus occurrences of it. When they do, only the tokens
 * whose neighbours (split where a claim within its surplus split them) also stand around the reading in the
 * layout text remain, and if those still outnumber the surplus, none is split. Returns the split words by
 * `page:index` in the page bodies as read.
 */
function splitJoinedTokens(
  candidates: ReadonlyArray<{ word: string; page: number; origin: number }>,
  expected: readonly string[],
  bodies: readonly string[][],
  rawPages: readonly string[][],
  layoutPages: readonly string[][],
): Map<string, string[]> {
  const occurrences = (tokens: readonly string[], sequence: readonly string[]) => {
    let count = 0;
    for (let at = 0; at + sequence.length <= tokens.length; at += 1) if (sequence.every((word, offset) => tokens[at + offset] === word)) count += 1;
    return count;
  };
  const surplusMemo = new Map<string, number>();
  const surplus = (page: number, reading: readonly string[]) => {
    const key = `${page}\u0001${reading.join(' ')}`;
    let value = surplusMemo.get(key);
    if (value === undefined) {
      value = occurrences(layoutPages[page] ?? [], reading) - occurrences(rawPages[page] ?? [], reading);
      surplusMemo.set(key, value);
    }
    return value;
  };
  // Where each source word starts a run, looked up by the token's prefixes. The distinct runs that spell a
  // spelling are found once per spelling; a spelling that recurs in the source still visits each of its runs.
  const starts = new Map<string, number[]>();
  expected.forEach((word, index) => {
    const list = starts.get(word);
    if (list) list.push(index);
    else starts.set(word, [index]);
  });
  const runsMemo = new Map<string, string[][]>();
  const runsSpelling = (token: string): string[][] => {
    let runs = runsMemo.get(token);
    if (runs) return runs;
    const distinct = new Map<string, string[]>();
    for (let length = 1; length < token.length; length += 1) {
      for (const start of starts.get(token.slice(0, length)) ?? []) {
        let at = 0;
        let end = start;
        while (end < expected.length && at < token.length && token.startsWith(expected[end]!, at)) {
          at += expected[end]!.length;
          end += 1;
        }
        if (at === token.length && end - start >= 2) distinct.set(expected.slice(start, end).join(' '), expected.slice(start, end));
      }
    }
    runs = [...distinct.values()];
    runsMemo.set(token, runs);
    return runs;
  };
  const proposals = new Map<string, string[]>();
  for (const { word: token, page, origin } of candidates) {
    const readings = runsSpelling(token).filter((reading) => surplus(page, reading) > 0);
    if (readings.length === 1) proposals.set(`${page}:${origin}`, readings[0]!);
  }
  // Each split needs its own surplus occurrence. Claims on a reading within a page's surplus are accepted first.
  // Where the claims outnumber the surplus, keep only the tokens whose neighbours (as split by the accepted claims)
  // stand around the reading in the layout text; if those still outnumber it, none.
  const claims = new Map<string, string[]>();
  for (const [key, reading] of proposals) {
    const group = `${key.split(':')[0]}\u0001${reading.join(' ')}`;
    const list = claims.get(group);
    if (list) list.push(key);
    else claims.set(group, [key]);
  }
  const accepted = new Map<string, string[]>();
  const oversubscribed: Array<{ page: number; reading: string[]; keys: string[]; available: number }> = [];
  for (const [group, keys] of claims) {
    const page = Number(group.split('\u0001')[0]);
    const reading = proposals.get(keys[0]!)!;
    const available = surplus(page, reading);
    if (keys.length <= available) for (const key of keys) accepted.set(key, reading);
    else oversubscribed.push({ page, reading, keys, available });
  }
  const resolved = new Map<string, string[]>();
  for (const { page, reading, keys, available } of oversubscribed) {
    const body = bodies[page] ?? [];
    const neighbour = (index: number, side: 'before' | 'after'): string[] => {
      if (index < 0 || index >= body.length) return [];
      const split = accepted.get(`${page}:${index}`);
      return split ? [side === 'before' ? split.at(-1)! : split[0]!] : [body[index]!];
    };
    const inContext = keys.filter((key) => {
      const origin = Number(key.split(':')[1]);
      return occurrences(layoutPages[page] ?? [], [...neighbour(origin - 1, 'before'), ...reading, ...neighbour(origin + 1, 'after')]) > 0;
    });
    if (inContext.length <= available) for (const key of inContext) resolved.set(key, reading);
  }
  for (const [key, reading] of resolved) accepted.set(key, reading);
  return accepted;
}

/** A table row found split over `pages` (0-based, first to last). */
type SplitRow = { table: number; row: number; section: number; pages: number[] };

/**
 * A table row that breaks across pages comes out of `pdftotext -raw` page by page: on each page, a fragment
 * of every cell in cell order (left part, right part; then the rest of each on the next page). Find rows
 * whose words fill the end of one page and the start of the next (and any whole pages between) exactly in
 * that shape, and put those words back in cell order on the first page. Words are only reordered, never
 * added or removed, and only when every word of the row is accounted for exactly once; a row with a lost or
 * extra word has no such split and is left for the alignment to report.
 */
function joinSplitRows(source: SourceProjection, entryWords: readonly string[][], bodies: string[][], physical: number[][], origin: number[][]): { rows: SplitRow[]; exhausted: boolean } {
  const rows = new Map<string, { table: number; row: number; section: number; cells: string[][] }>();
  source.body.forEach((entry, index) => {
    if (!entry.table) return;
    const key = `${entry.table.id}:${entry.table.row}`;
    const row = rows.get(key) ?? { table: entry.table.id, row: entry.table.row, section: entry.section ?? 0, cells: [] };
    row.cells.push([...entryWords[index]!]);
    rows.set(key, row);
  });
  const candidates = [...rows.values()].filter((row) => row.cells.filter((cell) => cell.length > 0).length >= 2);
  const counts = (tokens: readonly string[]) => {
    const map = new Map<string, number>();
    for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
    return map;
  };
  const sameWords = (a: Map<string, number>, parts: readonly string[][]) => {
    const b = counts(parts.flat());
    return a.size === b.size && [...a].every(([word, count]) => b.get(word) === count);
  };
  const found: SplitRow[] = [];
  // One work budget for every attempt; running out is reported, so it can only fail, never pass.
  let budget = 2_000_000;
  /**
   * Can `parts` be read as fragments of `cells`, every part listing one fragment per cell in cell order?
   * On success, `lengths[part][cell]` is the fragment length the reading uses.
   */
  const partition = (cells: string[][], parts: string[][], lengths: number[][]): boolean => {
    const offsets = cells.map(() => 0);
    const failed = new Set<string>();
    const visit = (part: number, cell: number, pos: number): boolean => {
      if (budget <= 0) return false;
      budget -= 1;
      if (part === parts.length) return offsets.every((offset, index) => offset === cells[index]!.length);
      if (cell === cells.length) return pos === parts[part]!.length && visit(part + 1, 0, 0);
      const key = `${part}|${cell}|${offsets.join(',')}`;
      if (failed.has(key)) return false;
      const cellWords = cells[cell]!;
      const start = offsets[cell]!;
      // The row starts on the first page in every cell, so on that page each later cell with words keeps at least one.
      const reserve = part === 0 ? cells.slice(cell + 1).filter((later) => later.length > 0).length : 0;
      // On the last page every cell ends, so this cell's fragment is exactly what is left of it.
      const room = parts[part]!.length - pos - reserve;
      let max = 0;
      while (start + max < cellWords.length && max < room && parts[part]![pos + max] === cellWords[start + max]) max += 1;
      const least = part === parts.length - 1 ? cellWords.length - start : part === 0 && cellWords.length > 0 ? 1 : 0;
      for (let length = max; length >= least; length -= 1) {
        offsets[cell] = start + length;
        lengths[part]![cell] = length;
        if (visit(part, cell + 1, pos + length)) return true;
      }
      offsets[cell] = start;
      failed.add(key);
      return false;
    };
    return visit(0, 0, 0);
  };
  for (let page = 0; page + 1 < bodies.length; page += 1) {
    for (const row of candidates) {
      const first = row.cells.find((cell) => cell.length > 0)![0]!;
      const rowCounts = counts(row.cells.flat());
      const total = row.cells.reduce((sum, cell) => sum + cell.length, 0);
      let joined = false;
      // The row may continue over whole pages before it ends on page `last`.
      for (let last = page + 1; last < bodies.length && !joined; last += 1) {
        const middle = bodies.slice(page + 1, last);
        const middleLength = middle.reduce((sum, body) => sum + body.length, 0);
        if (middleLength >= total) break;
        for (let tail = 1; tail < total - middleLength && !joined; tail += 1) {
          const head = total - middleLength - tail;
          if (tail > bodies[page]!.length || head > bodies[last]!.length) continue;
          // The first cell with words starts the row on the first page.
          if (bodies[page]![bodies[page]!.length - tail] !== first) continue;
          const parts = [bodies[page]!.slice(-tail), ...middle, bodies[last]!.slice(0, head)];
          // Cheap necessary condition first: exactly the row's words. Only then search for the fragment layout.
          const lengths = parts.map(() => row.cells.map(() => 0));
          if (!sameWords(rowCounts, parts) || !partition(row.cells, parts, lengths)) continue;
          // Each cell reads its fragments page by page, so each word keeps the page it was printed on.
          const rowPages = row.cells.flatMap((_, cell) => lengths.flatMap((fragment, part) => Array<number>(fragment[cell]!).fill(page + part)));
          bodies[page] = [...bodies[page]!.slice(0, -tail), ...row.cells.flat()];
          physical[page] = [...physical[page]!.slice(0, -tail), ...rowPages];
          origin[page] = [...origin[page]!.slice(0, -tail), ...rowPages.map(() => -1)];
          for (let middlePage = page + 1; middlePage < last; middlePage += 1) {
            bodies[middlePage] = [];
            physical[middlePage] = [];
            origin[middlePage] = [];
          }
          bodies[last] = bodies[last]!.slice(head);
          physical[last] = physical[last]!.slice(head);
          origin[last] = origin[last]!.slice(head);
          found.push({ table: row.table, row: row.row, section: row.section, pages: Array.from({ length: last - page + 1 }, (_, index) => page + index) });
          joined = true;
        }
      }
    }
  }
  return { rows: found, exhausted: budget <= 0 };
}

type BreakModelInput = {
  source: SourceProjection;
  expected: readonly ExpectedToken[];
  headers: ReadonlyMap<number, string[]>;
  pages: number;
  firstOnPage: ReadonlyArray<number | undefined>;
  lastOnPage: ReadonlyArray<number | undefined>;
  aligned: ReadonlyArray<{ index: number; page: number }>;
  headRuns: ReadonlyArray<readonly string[]>;
  /** Pages holding the continuation of a split table row. */
  pinned: ReadonlyMap<number, SplitRow>;
  /** Pages holding nothing but the rest of a note continued from the page before (and their footer region). */
  noteOnly: ReadonlySet<number>;
  found: (page: number) => string;
  /** The header and footer region a page of `section` shows; `opens` on the section's first page. */
  region: (section: number, page: number, opens: boolean) => string;
  sectionCount: number;
  /** The pieces a word is compared as (see `ExpectedToken`), or undefined for a word compared whole. */
  spell: (word: string) => readonly string[] | undefined;
};

type BreakModelResult = {
  /** Source words found at the top of a page (in its head run), by expected-token index: the page each is printed on. */
  explained: Map<number, number>;
  footerMismatches: PdfWordComparison['footerMismatches'];
  unverified: PdfWordComparison['unverifiedTableHeaders'];
  repeated: PdfWordComparison['knownGenerated']['repeatedTableHeaders'];
};

/**
 * Explain every page break from the source alone. Between two consecutive aligned source words, the pages
 * that start there must each start at some point in the source between them (possibly inside wordless
 * content such as empty table rows). A placement fixes everything the page head must show: the footer of
 * the section starting there, the header LibreOffice repeats when a table continues across the break, and
 * the source words at the top of the page (missing from the alignment because the head run was set aside).
 * Sections start on a new page, so every section change must be a break. The check accepts only when every
 * consistent placement explains the same source words; anything else fails, and an ambiguity is never
 * settled by a guess.
 */
function explainPageBreaks(input: BreakModelInput): BreakModelResult {
  const { source, expected, headers, pages, firstOnPage, lastOnPage, aligned, headRuns, pinned, noteOnly, found, region } = input;
  const result: BreakModelResult = { explained: new Map(), footerMismatches: [], unverified: [], repeated: [] };
  const sectionOf = (entry: number) => source.body[entry]?.section ?? 0;
  const tokensOf = new Map<number, number[]>();
  expected.forEach((token, index) => tokensOf.set(token.entry, [...(tokensOf.get(token.entry) ?? []), index]));

  // Text of two sections on one page, between consecutive aligned words with no page break between them.
  for (let k = 1; k < aligned.length; k += 1) {
    const [a, b] = [aligned[k - 1]!, aligned[k]!];
    if (a.page === b.page && sectionOf(expected[a.index]!.entry) !== sectionOf(expected[b.index]!.entry)) {
      result.footerMismatches.push({ page: b.page + 1, section: null, expected: '', found: found(b.page), reason: `page holds text from sections ${sectionOf(expected[a.index]!.entry)} and ${sectionOf(expected[b.index]!.entry)}` });
    }
  }
  // A page continuing a split row belongs to that row's section: any other text aligned on it is another
  // section's, which must have started on a page of its own.
  for (const { index, page } of aligned) {
    const pin = pinned.get(page);
    if (pin && sectionOf(expected[index]!.entry) !== pin.section) {
      result.footerMismatches.push({ page: page + 1, section: pin.section, expected: '', found: found(page), reason: `page continues a table row of section ${pin.section} but also holds text from section ${sectionOf(expected[index]!.entry)}` });
      break;
    }
  }
  const lastEntrySection = source.body.length > 0 ? sectionOf(source.body.length - 1) : 0;
  if (pages === 0) {
    if (input.sectionCount > 0) result.footerMismatches.push({ page: 0, section: null, expected: '', found: '', reason: 'the PDF has no pages' });
    return result;
  }
  if (lastEntrySection < input.sectionCount - 1) {
    result.footerMismatches.push({ page: pages, section: null, expected: '', found: found(pages - 1), reason: `section ${lastEntrySection + 1} has no content to place on a page` });
  }

  // Group the pages by the aligned words around their start: the last aligned word before, the first at or after.
  type Group = { before: number; after: number; pages: number[] };
  const groups: Group[] = [];
  for (let page = 0; page < pages; page += 1) {
    let before = -1;
    for (let p = 0; p < page; p += 1) before = Math.max(before, lastOnPage[p] ?? -1);
    let after = expected.length;
    for (let p = pages - 1; p >= page; p -= 1) after = firstOnPage[p] ?? after;
    const last = groups.at(-1);
    if (last && last.before === before && last.after === after) last.pages.push(page);
    else groups.push({ before, after, pages: [page] });
  }
  // The source after the last aligned word, past the last page start, is on the last page: no section change there.
  const tail = aligned.at(-1);
  if (tail && groups.at(-1)!.after !== expected.length) {
    const fromEntry = expected[tail.index]!.entry;
    if (sectionOf(fromEntry) !== lastEntrySection) {
      result.footerMismatches.push({ page: pages, section: null, expected: '', found: found(pages - 1), reason: `section ${lastEntrySection} has no page of its own` });
    }
  }

  for (const group of groups) explainGroup(group);
  return result;

  function explainGroup(group: Group) {
    const firstEntry = group.before >= 0 ? expected[group.before]!.entry : -1;
    const lastEntry = group.after < expected.length ? expected[group.after]!.entry : source.body.length;
    // Items between the two aligned words: unaligned source words, and wordless entries (empty cells).
    type Item = { entry: number; token?: number };
    const items: Item[] = [];
    for (let entry = Math.max(firstEntry, 0); entry <= Math.min(lastEntry, source.body.length - 1); entry += 1) {
      const tokens = tokensOf.get(entry) ?? [];
      if (tokens.length === 0) {
        if (entry > firstEntry && entry < lastEntry) items.push({ entry });
      } else {
        for (const token of tokens) if (token > group.before && token < group.after) items.push({ entry, token });
      }
    }
    const beforeEntry = (pos: number) => (pos === 0 ? (firstEntry >= 0 ? firstEntry : undefined) : items[pos - 1]!.entry);
    const afterEntry = (pos: number) => (pos === items.length ? (lastEntry < source.body.length ? lastEntry : undefined) : items[pos]!.entry);
    /**
     * Which repeated header a break at `pos` shows. Between rows of one table, its header always repeats.
     * Right after a table's body cell with nothing of that table following, either no header (a clean break
     * after the table) or the header (LibreOffice spills the empty remainder of that last row, as it does
     * when the row ends exactly at the page bottom). `undefined` means no header.
     */
    const headersAt = (pos: number): Array<{ table?: number; spill: boolean }> => {
      const [b, a] = [beforeEntry(pos), afterEntry(pos)];
      const [tb, ta] = [b === undefined ? undefined : source.body[b]!.table, a === undefined ? undefined : source.body[a]!.table];
      // LibreOffice keeps a table's header row with its first body row (observed: a table that starts near the
      // page bottom moves whole), so no page breaks between the header row and the first body row.
      if (tb && ta && tb.id === ta.id && tb.row === 0 && ta.row === 1) return [];
      if (tb && ta && tb.id === ta.id && ta.row > 0) return [{ table: ta.id, spill: false }];
      if (tb && tb.row > 0) return [{ spill: false }, { table: tb.id, spill: true }];
      return [{ spill: false }];
    };
    const sectionAt = (pos: number) => {
      const a = afterEntry(pos) ?? beforeEntry(pos);
      return a === undefined ? 0 : sectionOf(a);
    };
    const changeAt = (pos: number) => {
      const [b, a] = [beforeEntry(pos), afterEntry(pos)];
      return b !== undefined && a !== undefined && sectionOf(b) !== sectionOf(a);
    };
    const changes = Array.from({ length: items.length + 1 }, (_, pos) => pos).filter(changeAt);
    // A page opens its section when it is the first page, or starts where the section changes (a spilled row
    // remainder and a page continuing a split row or a note never start a section).
    const opensSection = (page: number, placement: { pos: number; spill: boolean; pinned?: true }) =>
      page === 0 || (changes.includes(placement.pos) && !placement.spill && placement.pinned !== true);
    const tokenItemsFrom = (pos: number) => items.map((item, index) => ({ item, index })).filter(({ item, index }) => index >= pos && item.token !== undefined);

    /** A spill page holds the rest of the row before `pos`, so it belongs to that row's section and starts no new one. */
    type Placement = { pos: number; explained: number[]; end: number; table?: number; section: number; spill: boolean; pinned?: true };
    // How page `page` can start at `pos` with repeated header `table`: its head run is that header, then source words.
    const place = (page: number, pos: number, table: number | undefined, spill: boolean): Placement | undefined => {
      if (page === 0 && table !== undefined) return undefined;
      const generated = table === undefined ? [] : headers.get(table) ?? [];
      const head = headRuns[page]!;
      if (generated.some((word, offset) => head[offset] !== word) || head.length < generated.length) return undefined;
      // The source words in the head run, compared as pieces like the body (see `piecesFit`): each token's pieces lie
      // inside one source word, and a word other than a reference word is one whole token.
      const rest = head.slice(generated.length).flatMap((word, token) => (input.spell(word) ?? [word]).map((piece, _at, all) => ({ piece, token, of: all.length })));
      const next = tokenItemsFrom(pos).slice(0, rest.length);
      if (next.length < rest.length || next.some(({ item }, offset) => expected[item.token!]!.word !== rest[offset]!.piece)) return undefined;
      const fits = next.every(({ item }, offset) => {
        const own = expected[item.token!]!.piece;
        const { token, of } = rest[offset]!;
        const sameToken = next.filter((_, other) => rest[other]!.token === token);
        if (of > 1 && (!own || sameToken.some(({ item: other }) => expected[other.token!]!.piece?.word !== own.word))) return false;
        if (!own || own.mark) return true;
        // A literal word compared as pieces must be exactly one token's pieces, all in this head run.
        const ofWord = next.filter(({ item: other }) => expected[other.token!]!.piece?.word === own.word);
        return ofWord.length === own.of && of === own.of && sameToken.length === own.of;
      });
      if (!fits) return undefined;
      const end = next.length > 0 ? next.at(-1)!.index + 1 : pos;
      const section = spill ? sectionOf(beforeEntry(pos)!) : sectionAt(pos);
      return { pos, explained: next.map(({ item }) => item.token!), end, ...(table === undefined ? {} : { table }), section, spill };
    };

    const signature = (solution: Placement[]) => solution.flatMap((placement) => placement.explained).sort((a, b) => a - b).join(',');
    let solutions: Placement[][] = [];
    let signatures = new Set<string>();
    // The search stops once two placements disagree (that is already a failure) or after a fixed budget of
    // steps; running out of budget counts as ambiguous, so it can only fail, never pass.
    let budget = 200_000;
    // Every page holds something: source content between its start and the next page's (wordless rows count),
    // a spilled row remainder, or, for the last page, the aligned text after the group. No empty page can be
    // invented to move a section start (and with it a footer) onto a page that belongs to the section before.
    const hasContent = (placement: Placement, next: number | undefined) =>
      placement.spill || placement.pinned === true || (next === undefined ? placement.pos < items.length || group.after < expected.length : placement.pos < next);
    const search = (k: number, from: number, chosen: Placement[], footers: boolean) => {
      if (signatures.size > 1 || budget <= 0) return;
      budget -= 1;
      if (k === group.pages.length) {
        if (chosen.length > 0 && !hasContent(chosen.at(-1)!, undefined)) return;
        // Every section change must be a page start, and none may lie after the last start.
        if (changes.every((pos) => chosen.some((placement) => placement.pos === pos && !placement.spill && !placement.pinned))) {
          solutions.push([...chosen]);
          signatures.add(signature(chosen));
        }
        return;
      }
      const page = group.pages[k]!;
      // A page cannot start past a section change it skips; page 0 starts at the very beginning.
      const firstChange = changes.find((pos) => pos >= from && !chosen.some((placement) => placement.pos === pos && !placement.spill && !placement.pinned));
      const hi = page === 0 && group.before < 0 ? 0 : Math.min(firstChange ?? items.length, items.length);
      const seen = new Set<string>();
      const pin = pinned.get(page);
      const continuedNote = !pin && noteOnly.has(page);
      for (let pos = from; pos <= hi; pos += 1) {
        // A page continuing a split row starts inside that row (its words were read back onto the row's first
        // page), shows the repeated header unless the split row is the header itself, and has the row's section.
        const before = beforeEntry(pos);
        const inRow = pin && before !== undefined && source.body[before]!.table?.id === pin.table && source.body[before]!.table?.row === pin.row;
        if (pin && !inRow) continue;
        const options: Array<{ table?: number; spill: boolean }> = pin ? [{ table: pin.row === 0 ? undefined : pin.table, spill: false }] : continuedNote ? [{ spill: false }] : headersAt(pos);
        for (const { table, spill } of options) {
          const placed = place(page, pos, table, spill);
          // A page holding only footnote text (a continued or deferred note) belongs to the content before it: that section's footer, and
          // it starts no section (like a pinned page, it is never the page where a section change lands).
          const placement = placed && pin
            ? { ...placed, section: pin.section, pinned: true as const }
            : placed && continuedNote
              ? { ...placed, section: sectionOf(beforeEntry(pos) ?? afterEntry(pos) ?? 0), pinned: true as const }
              : placed;
          if (!placement) continue;
          if (footers && region(placement.section, page, opensSection(page, placement)) !== found(page)) continue;
          // Equivalent starts (same repeated header, same explained words, same section) lead to the same outcomes.
          if (chosen.length > 0 && !hasContent(chosen.at(-1)!, pos)) continue;
          const key = `${placement.table}|${placement.spill}|${placement.pinned}|${placement.explained.join(',')}|${placement.section}|${changes.includes(pos)}|${pos === from}`;
          if (seen.has(key)) continue;
          seen.add(key);
          search(k + 1, Math.max(pos, placement.end), [...chosen, placement], footers);
        }
      }
    };
    search(0, 0, [], true);
    if (budget <= 0) {
      for (const page of group.pages) result.unverified.push({ page: page + 1, words: headRuns[page]!.join(' '), reason: 'the page breaks here have too many possible placements to check' });
      return;
    }
    if (solutions.length > 0) {
      if (signatures.size === 1) {
        solutions[0]!.forEach((placement, k) => {
          for (const index of placement.explained) result.explained.set(index, group.pages[k]!);
        });
        solutions[0]!.forEach((placement, k) => {
          if (placement.table !== undefined) result.repeated.push({ page: group.pages[k]! + 1, table: placement.table });
        });
      } else {
        for (const page of group.pages) {
          if (headRuns[page]!.length > 0) result.unverified.push({ page: page + 1, words: headRuns[page]!.join(' '), reason: 'the text fits more than one page break, and they disagree about which source words are present' });
        }
      }
      return;
    }
    // No placement fits. Report a footer problem if one exists without footers, otherwise the head of the pages.
    solutions = [];
    signatures = new Set();
    budget = 200_000;
    search(0, 0, [], false);
    if (budget <= 0) {
      for (const page of group.pages) result.unverified.push({ page: page + 1, words: headRuns[page]!.join(' '), reason: 'the page breaks here have too many possible placements to check' });
      return;
    }
    if (solutions.length > 0) {
      const relaxed = solutions[0]!;
      relaxed.forEach((placement, k) => {
        const page = group.pages[k]!;
        const want = region(placement.section, page, opensSection(page, placement));
        if (want !== found(page)) result.footerMismatches.push({ page: page + 1, section: placement.section, expected: want, found: found(page) });
      });
      if (signatures.size === 1) relaxed.forEach((placement, k) => { for (const index of placement.explained) result.explained.set(index, group.pages[k]!); });
      return;
    }
    const skipped = changes.length - group.pages.length;
    if (skipped > 0) {
      result.footerMismatches.push({ page: group.pages[0]! + 1, section: null, expected: '', found: found(group.pages[0]!), reason: `${skipped} section(s) have no page` });
      return;
    }
    for (const page of group.pages) {
      result.unverified.push({ page: page + 1, words: headRuns[page]!.join(' '), reason: 'no page break fits: a repeated table header or the source words at the top of the page are missing or out of place' });
    }
  }
}
