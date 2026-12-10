import JSZip from 'jszip';
import { OOXML, parseNumberingXml, parseStylesXml, parseXml, resolveParagraphNumbering } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import { PAGE_FIELD_TOKEN, type FirstPageProjection, type FooterProjection, type FootnoteReferencePosition } from './lower.js';
import { CREATION_STYLE, HOUSE_PARAGRAPH_STYLE_IDS } from './profile.js';

const W = OOXML.W_NS;
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** What a created DOCX reads back as, independent of how it was produced. */
export type CreationReadback = {
  /** Body paragraphs in document order, table-cell paragraphs included. */
  paragraphs: string[];
  /** Parallel to `paragraphs`: whether each paragraph sits in a table cell. */
  inTableCell: boolean[];
  /** Parallel to `paragraphs`: each paragraph's profile style, direct `w:jc`, `w:ind` and `w:tabs` (and its count of tab runs) as a token ({@link paragraphLayoutReadback}), or null without any. */
  layouts: Array<string | null>;
  /**
   * Every style of word/styles.xml, house styles included, by style ID, as a
   * token ({@link namedStyleReadback}). The named-style check compares the
   * profile's styles, the styles they are based on, and any style `create`
   * does not declare for itself.
   */
  styles: Record<string, string>;
  /** The document defaults of word/styles.xml as a token ({@link documentDefaultsReadback}), or null without any. */
  documentDefaults: string | null;
  /**
   * Every paragraph style a header, footer, footnote or endnote part
   * applies (`w:pStyle`), sorted and unique: the source applies a profile
   * style only to body paragraphs, so the named-style check rejects one here.
   */
  storyParagraphStyles: string[];
  /** Every style ID styles.xml defines more than once, sorted; the named-style check fails on any, house styles included. */
  duplicateStyleIds: string[];
  /**
   * The heading styles (Heading1, Heading2) styles.xml defines, by style ID:
   * the effective formatting of heading text in the style and of the
   * numbering label a level linked to the style shows
   * ({@link headingFormattingReadback}).
   */
  headingFormatting: Record<string, HeadingFormattingReadback>;
  /** Parallel to `paragraphs`: each body paragraph's own paragraph style (`w:pStyle`), or null without one. */
  paragraphStyleIds: Array<string | null>;
  /**
   * Parallel to `paragraphs`: the `[start, end)` character ranges whose run switches capitals off directly
   * (`w:caps w:val="0"`), as the body text of a run-in heading in a capitalised heading style does (#1782); empty for
   * most paragraphs. Text there shows as written whatever its paragraph style says.
   */
  capsOffRanges?: Array<Array<[number, number]>>;
  /**
   * Parallel to `paragraphs`: for a paragraph whose text starts with a `w:br`, the kind of that break
   * (`textWrapping`, a line break, when `w:type` is absent; else `page` or `column`), so a check can tell the line
   * break after a label on its own line (#1783) from a page or column break or a newline inside `w:t`; null
   * otherwise.
   */
  leadingBreaks?: Array<string | null>;
  /** Per section: the default footer's paragraph texts, or null without a footer reference. */
  footers: FooterProjection[];
  /** Per section: the default header's paragraph texts, or null without a header reference. */
  headers: FooterProjection[];
  /** Per section: null without `w:titlePg`; with it, the first-page header and footer texts (null without a reference). */
  firstPage: FirstPageProjection[];
  /** Every body `w:footnoteReference`, in document order: its paragraph (index into `paragraphs`) and offset. */
  footnoteReferences: FootnoteReferencePosition[];
  /** The note each reference names, in the same order: its paragraph texts (the number mark reads as nothing). */
  footnotes: string[][];
  /**
   * What follows each note's number, in the same order ({@link footnoteNumberSeparator}): `space`, `tab`, `none`, or
   * a description of anything else. Absent without footnotes.
   */
  footnoteSeparators?: string[];
  /** Each note's paragraph styles (`w:pStyle`, null without one), in the same order. Absent without footnotes. */
  footnoteParagraphStyles?: Array<Array<string | null>>;
  /**
   * Each note's paragraphs' direct size and spacing ({@link footnoteDirectFormat}): empty when a paragraph sets
   * neither, as create writes them. Absent without footnotes.
   */
  footnoteDirectFormats?: string[][];
  /**
   * The "footnote text" style (`FootnoteText`) as Word resolves it for a note paragraph
   * ({@link footnoteTextFormatReadback}), or null when styles.xml does not define it.
   */
  footnoteTextFormat?: string | null;
  /** Every body REF field (a cross-reference), in document order: its paragraph, offset, cached result and instruction. Absent when there are none. */
  crossReferences?: CrossReferenceSite[];
  /** Every REF field in the notes, note by note in reference order; `paragraph` counts within its note. Absent when there are none. */
  footnoteCrossReferences?: Array<CrossReferenceSite & { note: number }>;
  /**
   * Parallel to the body REF fields then the note REF fields
   * (`crossReferences`, then `footnoteCrossReferences`): the character
   * style of each field's runs and of the eight characters before it
   * ({@link CrossReferenceRunStyle}).
   */
  crossReferenceRunStyles: CrossReferenceRunStyle[];
  /** For each character style (`w:rStyle`) of a text run in a body or note paragraph, how many characters carry it; a REF field's result counts with the style of its runs (`mixed(...)` when they differ), and no other field's token counts. */
  characterStyleCharacters: Record<string, number>;
  /**
   * For each character style (`w:rStyle`), how many runs of body or note
   * paragraphs carry it outside every REF field without showing read-back
   * text: an empty run, a footnote reference mark, or any run of another
   * field (PAGE, TOC, TC).
   */
  textlessRunStyles: Record<string, number>;
  /** Every character style a header, footer or endnote part applies (`w:rStyle`), sorted and unique. */
  storyRunStyles: string[];
  /** Every body bookmark start, in document order, with the paragraph (index into `paragraphs`) it opens in. Absent when there are none. */
  bookmarks?: BookmarkSite[];
  /** Per section: its `w:pgNumType` format and start, or null without one. */
  pageNumbering: Array<{ format?: string; start?: number } | null>;
  /** The body's table of contents and TC entries, when it has either. */
  tableOfContents?: TableOfContentsReadback;
  /**
   * Every comment of word/comments.xml, in the order of its range start in
   * the body: the text its range covers (paragraph and offsets in the
   * read-back, joined across paragraphs with a newline), and its body's
   * paragraph texts. A range that does not start or end in the body reads as
   * null there. Empty without comments.
   */
  comments: CommentReadback[];
};

/** One comment: where its range starts and ends in the body, the text it covers and its body. */
export type CommentReadback = {
  id: string;
  start: { paragraph: number; offset: number } | null;
  end: { paragraph: number; offset: number } | null;
  /** The read-back text between the range's start and end, or null when either is missing. */
  text: string | null;
  /** Whether the body holds a `w:commentReference` to it. */
  referenced: boolean;
  /** Where its `w:commentReference` sits in the body, or null. */
  reference: { paragraph: number; offset: number } | null;
  body: string[];
  /**
   * Present when its range start, range end or reference sits inside a complex field, between the field's begin and
   * end characters (#1776). Read-back text holds a field's result as one piece at its end, so such a marker reads at
   * the same offset as one outside the field; this tells them apart.
   */
  insideField?: true;
};

/**
 * A table of contents as the DOCX holds it: the TOC field's instruction and
 * the text of each paragraph of its cached result, with each paragraph's
 * style; and every TC entry of the body in document order, its text and
 * level read from its instruction.
 */
export type TableOfContentsReadback = {
  instruction?: string;
  /** Each entry paragraph; with a PAGEREF field in it (a page-numbered table, #1781), its bookmark and cached result. */
  entries: Array<{ text: string; style: string | null; pageReference?: { bookmark: string; result: string } }>;
  /** Each TC entry; `bookmark` is the first hidden `_Toc` bookmark that starts in its paragraph, when there is one. */
  tcEntries: Array<{ text: string; level: number; bookmark?: string }>;
};

/** A PAGEREF instruction as create writes it: `PAGEREF <bookmark> \h`. */
const PAGEREF_INSTRUCTION = /^\s*PAGEREF\s+(\S+)\s+\\h\s*$/u;

/** A TC instruction as create writes it: `TC "text" \l level`. */
const TC_INSTRUCTION = /^\s*TC\s+"([^"]*)"\s+\\l\s+([1-9])\s*$/u;

/**
 * The body's table of contents: every paragraph from the one holding the
 * TOC field's separator to the one holding its end is part of its cached
 * result; and every TC field's text and level, in document order.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.68
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.63
 */
function readTableOfContents(body: Element): TableOfContentsReadback | undefined {
  const out: TableOfContentsReadback = { entries: [], tcEntries: [] };
  const stack: Array<{ instruction: string; toc: boolean; inResult: boolean; result: string }> = [];
  let inToc = false;
  let found = false;
  for (const paragraph of Array.from(body.getElementsByTagNameNS(W, 'p'))) {
    const startedIn = inToc;
    let tocHere = startedIn;
    let tocBookmark: string | undefined;
    let pageReference: { bookmark: string; result: string } | undefined;
    for (const node of Array.from(paragraph.getElementsByTagNameNS(W, '*'))) {
      if (node.localName === 'bookmarkStart' && tocBookmark === undefined) {
        const name = node.getAttributeNS(W, 'name') || node.getAttribute('w:name') || '';
        if (name.startsWith('_Toc')) tocBookmark = name;
      }
      if (node.localName === 'instrText' && stack.length > 0) stack.at(-1)!.instruction += node.textContent ?? '';
      if (node.localName === 't' && stack.length > 0 && stack.at(-1)!.inResult) stack.at(-1)!.result += node.textContent ?? '';
      if (node.localName !== 'fldChar') continue;
      const type = node.getAttributeNS(W, 'fldCharType') || node.getAttribute('w:fldCharType');
      if (type === 'begin') stack.push({ instruction: '', toc: false, inResult: false, result: '' });
      else if (type === 'separate' && stack.length > 0 && fieldName(stack.at(-1)!.instruction) !== 'TOC') stack.at(-1)!.inResult = true;
      else if (type === 'separate' && stack.length > 0 && fieldName(stack.at(-1)!.instruction) === 'TOC') {
        stack.at(-1)!.toc = true;
        out.instruction = stack.at(-1)!.instruction;
        inToc = true;
        tocHere = true;
        found = true;
      } else if (type === 'end' && stack.length > 0) {
        const field = stack.pop()!;
        if (field.toc) inToc = false;
        const tc = fieldName(field.instruction) === 'TC' ? TC_INSTRUCTION.exec(field.instruction) : null;
        if (fieldName(field.instruction) === 'TC') {
          found = true;
          const entry = tc ? { text: tc[1]!, level: Number(tc[2]) } : { text: field.instruction, level: 0 };
          out.tcEntries.push(tocBookmark === undefined ? entry : { ...entry, bookmark: tocBookmark });
        }
        if (fieldName(field.instruction) === 'PAGEREF' && pageReference === undefined) {
          const target = PAGEREF_INSTRUCTION.exec(field.instruction);
          pageReference = { bookmark: target ? target[1]! : field.instruction, result: field.result };
        }
      }
    }
    if (tocHere) {
      const pPr = elementChildren(paragraph).find((child) => isW(child, 'pPr'));
      const style = pPr ? elementChildren(pPr).find((child) => isW(child, 'pStyle')) : undefined;
      out.entries.push({ text: paragraphReadbackText(paragraph), style: style ? style.getAttributeNS(W, 'val') || style.getAttribute('w:val') : null, ...(pageReference ? { pageReference } : {}) });
    }
  }
  return found ? out : undefined;
}

/**
 * A bookmark and the paragraph it opens in. `text` is the read-back text
 * between its start and its end, which is what a text cross-reference to it
 * shows; it is absent when the bookmark does not end in that paragraph.
 */
export type BookmarkSite = { name: string; paragraph: number; text?: string };

/**
 * The character style of a REF field: `field` is the `w:rStyle` every run
 * of the field carries (begin, instruction, separator, result and end), null
 * when none carries one and `mixed(<ids>)` when they differ; `prefix` reads
 * the eight characters before the field the same way (where a
 * `format="section"` reference writes "Section "), null when there are fewer.
 * `lead` is the style of the character just before the field (null for none,
 * or when the field opens its paragraph) and `leadLength` how many characters
 * back to it, up to the field, carry that same style: where a bare number's
 * label and its space sit (#1780), whatever their length. `leadText` is the
 * read-back text of those characters (a line break reads as \n, a tab as \t),
 * so a label can be compared exactly, not only after whitespace is normalized.
 * `trail`, `trailLength` and `trailText` read the characters just after the
 * field's result the same way: where a reference's suffix sits (#1824).
 */
export type CrossReferenceRunStyle = { field: string | null; prefix: string | null; lead: string | null; leadLength: number; leadText: string; trail: string | null; trailLength: number; trailText: string };

/** Where the character styles of body and note paragraphs are collected. */
type RunStyleSink = { sites: CrossReferenceRunStyle[]; characters: Record<string, number>; textless: Record<string, number> };

/**
 * A run's character style: its `w:rPr/w:rStyle`, or null.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 */
function runStyleOf(run: Element | null): string | null {
  const rPr = run ? elementChildren(run).find((child) => isW(child, 'rPr')) : undefined;
  const rStyle = rPr ? elementChildren(rPr).find((child) => isW(child, 'rStyle')) : undefined;
  return rStyle ? rStyle.getAttributeNS(W, 'val') || rStyle.getAttribute('w:val') || '' : null;
}

/** The style of the character before `offset`, how many characters back to it share that style, and their text. */
function leadStyle(characterStyles: ReadonlyArray<string | null | undefined>, offset: number, text: string): { lead: string | null; leadLength: number; leadText: string } {
  if (offset <= 0) return { lead: null, leadLength: 0, leadText: '' };
  const lead = characterStyles[offset - 1] ?? null;
  let start = offset - 1;
  while (start > 0 && (characterStyles[start - 1] ?? null) === lead) start -= 1;
  return { lead, leadLength: offset - start, leadText: text.slice(start, offset) };
}

/** The style of the character at `offset`, how many characters from it share that style, and their text. */
function trailStyle(characterStyles: ReadonlyArray<string | null | undefined>, offset: number, text: string): { trail: string | null; trailLength: number; trailText: string } {
  if (offset >= text.length) return { trail: null, trailLength: 0, trailText: '' };
  const trail = characterStyles[offset] ?? null;
  let end = offset + 1;
  while (end < text.length && (characterStyles[end] ?? null) === trail) end += 1;
  return { trail, trailLength: end - offset, trailText: text.slice(offset, end) };
}

/** One style for a set of read styles: the style all share (null for none), else `mixed(<ids>)`. */
function uniformStyle(styles: ReadonlyArray<string | null>): string | null {
  const distinct = [...new Set(styles)];
  if (distinct.length <= 1) return distinct[0] ?? null;
  return `mixed(${distinct.map((style) => style ?? '-').sort().join(',')})`;
}

/** Where a cross-reference's cached result sits in the read-back text, and the field's instruction. */
export type CrossReferenceSite = { paragraph: number; offset: number; text: string; instruction: string };

/** A field instruction's field name: its first word. */
function fieldName(instruction: string): string {
  return instruction.trim().split(/\s+/)[0] ?? '';
}

function isW(node: Node, localName: string): node is Element {
  return node.nodeType === 1 && (node as Element).namespaceURI === W && (node as Element).localName === localName;
}

function elementChildren(node: Node): Element[] {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
}

/**
 * Paragraph text with `w:tab` as \t and `w:br` as \n. A complex field reads
 * as its instruction token (PAGE → `<PAGE>`), never its cached result, so a
 * footer projection does not depend on the page a reader rendered. A REF
 * field (a cross-reference) reads as its cached result: the number generation
 * computed for its target, which the projection predicts independently.
 * `onRunText` is told the run each piece of text came from, so a caller can
 * read its formatting; a field's piece comes with every run of the field
 * (begin, instruction, result and end), since any of them can carry the
 * formatting its displayed result shows.
 */
export function paragraphReadbackText(
  paragraph: Element,
  onFootnoteReference?: (offset: number, id: string) => void,
  onCrossReference?: (offset: number, text: string, instruction: string, runs: readonly Element[]) => void,
  onBookmark?: (name: string, id: string, offset: number) => void,
  onBookmarkEnd?: (id: string, offset: number) => void,
  onRunText?: (start: number, end: number, run: Element | null, fieldRuns?: readonly Element[]) => void,
  onField?: (offset: number, instruction: string, runs: readonly Element[]) => void,
  onComment?: (kind: 'start' | 'end' | 'reference', id: string, offset: number, insideField: boolean) => void,
  onBreak?: (offset: number, type: string) => void,
): string {
  let text = '';
  let field: { instruction: string; inResult: boolean; result: string; runs: Element[] } | null = null;
  let run: Element | null = null;
  /** Append read-back text, telling `onRunText` which run (or field) it came from. */
  const append = (value: string, from: Element | null = run, fieldRuns?: readonly Element[]): void => {
    if (!value) return;
    onRunText?.(text.length, text.length + value.length, from, fieldRuns);
    text += value;
  };
  const visit = (node: Element): void => {
    for (const child of elementChildren(node)) {
      if (child.namespaceURI !== W) continue;
      switch (child.localName) {
        case 'pPr':
        case 'rPr':
          break;
        case 'fldChar': {
          const type = child.getAttributeNS(W, 'fldCharType') || child.getAttribute('w:fldCharType');
          if (type === 'begin') field = { instruction: '', inResult: false, result: '', runs: run ? [run] : [] };
          else if (type === 'separate' && field && fieldName(field.instruction) === 'TOC') {
            // A table of contents spans paragraphs: its cached result is the
            // entries' own paragraphs, which read as their text. Its end, in
            // the last of them, finds no open field and reads as nothing.
            onField?.(text.length, field.instruction, field.runs);
            field = null;
          } else if (type === 'separate' && field) field.inResult = true;
          else if (type === 'end' && field) {
            const name = fieldName(field.instruction);
            onField?.(text.length, field.instruction, field.runs);
            // A TC entry shows nothing: it only feeds a table of contents.
            if (name === 'TC') {
              field = null;
              break;
            }
            if (name === 'REF') onCrossReference?.(text.length, field.result, field.instruction, field.runs);
            const runs = field.runs;
            // A page reference (a page-numbered table of contents, #1781) shows its cached page number.
            append(name === 'PAGE' ? PAGE_FIELD_TOKEN : name === 'REF' || name === 'PAGEREF' ? field.result : `<${name}>`, run, runs);
            field = null;
          }
          break;
        }
        case 'fldSimple': {
          // A simple field (Word writes some this way): its instruction is an
          // attribute and its cached result the runs inside. It reads like
          // the complex form; create never writes one.
          if (field) break;
          const instruction = child.getAttributeNS(W, 'instr') || child.getAttribute('w:instr') || '';
          const name = instruction.trim().split(/\s+/)[0] ?? '';
          const result = Array.from(child.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join('');
          const runs = Array.from(child.getElementsByTagNameNS(W, 'r'));
          onField?.(text.length, instruction, runs);
          if (name === 'REF') onCrossReference?.(text.length, result, instruction, runs);
          append(name === 'PAGE' ? PAGE_FIELD_TOKEN : name === 'REF' || name === 'PAGEREF' ? result : `<${name}>`, runs[0] ?? null, runs);
          break;
        }
        case 'instrText':
          if (field) field.instruction += child.textContent ?? '';
          break;
        case 't':
          if (!field) append(child.textContent ?? '');
          else if (field.inResult) field.result += child.textContent ?? '';
          break;
        case 'tab':
          if (!field) append('\t');
          break;
        case 'br':
          if (!field) {
            onBreak?.(text.length, child.getAttributeNS(W, 'type') || child.getAttribute('w:type') || 'textWrapping');
            append('\n');
          }
          break;
        case 'bookmarkStart':
          onBookmark?.(child.getAttributeNS(W, 'name') || child.getAttribute('w:name') || '', child.getAttributeNS(W, 'id') || child.getAttribute('w:id') || '', text.length);
          break;
        case 'bookmarkEnd':
          onBookmarkEnd?.(child.getAttributeNS(W, 'id') || child.getAttribute('w:id') || '', text.length);
          break;
        case 'footnoteReference':
          onFootnoteReference?.(text.length, child.getAttributeNS(W, 'id') || child.getAttribute('w:id') || '');
          break;
        case 'commentRangeStart':
        case 'commentRangeEnd':
        case 'commentReference':
          onComment?.(child.localName === 'commentRangeStart' ? 'start' : child.localName === 'commentRangeEnd' ? 'end' : 'reference', child.getAttributeNS(W, 'id') || child.getAttribute('w:id') || '', text.length, field !== null);
          break;
        case 'r': {
          const outer = run;
          run = child;
          if (field && !field.runs.includes(child)) field.runs.push(child);
          visit(child);
          run = outer;
          break;
        }
        default:
          visit(child);
      }
    }
  };
  visit(paragraph);
  return text;
}

/** `w:ind` attributes in the order the token lists them; any other attribute follows, sorted. */
const IND_ATTRIBUTE_ORDER = ['left', 'start', 'right', 'end', 'firstLine', 'hanging'];

/**
 * A paragraph's direct alignment, indents and tab stops, read from its own `w:pPr`
 * (style formatting is not included): `pStyle=<id>` when its `w:pStyle` names
 * a style `create` does not declare for itself (a profile style), then
 * `jc=<val>`, then `ind.<attribute>=<value>` for every attribute of `w:ind`,
 * then `tab.<w:val>=<w:pos>` for every tab stop of `w:tabs` in document order
 * (`/<w:leader>` after it when the stop has a leader other than `none`),
 * then `keepNext` and `keepLines` when on (`keepNext=off` and `keepLines=off`
 * when written switched off, which cancels a style's flag), such as
 * `pStyle=Definition jc=left ind.left=720 ind.hanging=720 keepNext`, and last, when the paragraph sets any of
 * these and its runs hold `w:tab` elements, `tabRuns=<count>`: a TAB character inside `w:t` reads back as the same
 * text, so the count tells it from a tab run. Null when the paragraph has none.
 * The same reading applies to a `w:style`, whose `w:pPr` holds no `w:pStyle` and which has no runs.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.38
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.37
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.15
 */
export function paragraphLayoutReadback(paragraph: Element): string | null {
  const pPr = elementChildren(paragraph).find((child) => isW(child, 'pPr'));
  if (!pPr) return null;
  const parts: string[] = [];
  const pStyle = elementChildren(pPr).find((child) => isW(child, 'pStyle'));
  const styleId = pStyle ? pStyle.getAttributeNS(W, 'val') || pStyle.getAttribute('w:val') || '' : undefined;
  if (styleId !== undefined && !HOUSE_PARAGRAPH_STYLE_IDS.has(styleId)) parts.push(`pStyle=${styleId}`);
  const jc = elementChildren(pPr).find((child) => isW(child, 'jc'));
  if (jc) parts.push(`jc=${jc.getAttributeNS(W, 'val') || jc.getAttribute('w:val') || ''}`);
  const ind = elementChildren(pPr).find((child) => isW(child, 'ind'));
  if (ind) {
    const attributes = Array.from(ind.attributes)
      .filter((attribute) => attribute.namespaceURI === W)
      .map((attribute) => [attribute.localName, attribute.value] as const)
      .sort(([a], [b]) => {
        const rank = (name: string) => (IND_ATTRIBUTE_ORDER.includes(name) ? IND_ATTRIBUTE_ORDER.indexOf(name) : IND_ATTRIBUTE_ORDER.length);
        return rank(a) - rank(b) || a.localeCompare(b);
      });
    for (const [name, value] of attributes) parts.push(`ind.${name}=${value}`);
  }
  const tabs = elementChildren(pPr).find((child) => isW(child, 'tabs'));
  for (const stop of tabs ? elementChildren(tabs).filter((child) => isW(child, 'tab')) : []) {
    const value = (name: string) => stop.getAttributeNS(W, name) || stop.getAttribute(`w:${name}`) || '';
    const leader = value('leader');
    parts.push(`tab.${value('val')}=${value('pos')}${leader && leader !== 'none' ? `/${leader}` : ''}`);
  }
  // On/off properties: present and not switched off (ST_OnOff), as Word reads them.
  for (const name of ['keepNext', 'keepLines']) {
    const element = elementChildren(pPr).find((child) => isW(child, name));
    const value = element ? element.getAttributeNS(W, 'val') || element.getAttribute('w:val') || '' : undefined;
    // An explicit off is written as such: it cancels a keep flag the paragraph's style sets.
    if (value !== undefined) parts.push(['false', '0', 'off'].includes(value) ? `${name}=off` : name);
  }
  const tabRuns = Array.from(paragraph.getElementsByTagNameNS(W, 'tab')).filter((tab) => {
    const parent = tab.parentNode as Element | null;
    return parent?.namespaceURI === W && parent.localName === 'r';
  }).length;
  if (parts.length > 0 && tabRuns > 0) parts.push(`tabRuns=${tabRuns}`);
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * The `w:style` children {@link namedStyleReadback} reads by name, and Word's
 * style-list metadata (priority, gallery membership, revision IDs), which it
 * ignores; any other child (`w:aliases`, `w:autoRedefine`, `w:tblPr` and the
 * like) is listed as `style.other=`.
 */
const NAMED_STYLE_CHILDREN = new Set(['name', 'basedOn', 'next', 'link', 'hidden', 'semiHidden', 'locked', 'pPr', 'rPr', 'uiPriority', 'unhideWhenUsed', 'qFormat', 'rsid']);

/** The `w:pPr` children {@link namedStyleReadback} reads by name; any other is listed as `other=`. */
const NAMED_STYLE_PPR = new Set(['jc', 'ind', 'tabs', 'keepNext', 'keepLines', 'spacing']);

/**
 * A style's definition as one token: `type=<type> name="<name>"`, `default`
 * when it is the default style of its type, `basedOn=<id>`, then its paragraph
 * layout as {@link paragraphLayoutReadback} reads it from the style's `w:pPr`,
 * then `spacing.<attribute>=<value>` for each attribute of its `w:spacing`,
 * then `next=<id>`, `link=<id>`, `hidden`, `semiHidden` and `locked` when
 * set (a hidden or semi-hidden style leaves Word's style lists, a locked one
 * cannot be applied), `style.other=<names>` for any other `w:style` child
 * but Word's style-list metadata, `other=<names>` for
 * every other `w:pPr` child and `rPr(...)` with each run property and its
 * attributes when it has run properties, so anything the build did not mean
 * to write shows.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 */
export function namedStyleReadback(style: Element): string {
  const value = (element: Element | undefined) => (element ? element.getAttributeNS(W, 'val') || element.getAttribute('w:val') || '' : undefined);
  const own = (name: string) => elementChildren(style).find((child) => isW(child, name));
  const parts = [`type=${style.getAttributeNS(W, 'type') || style.getAttribute('w:type') || ''}`, `name=${JSON.stringify(value(own('name')) ?? '')}`];
  // w:default (ST_OnOff): the style paragraphs without w:pStyle take.
  if (['1', 'true', 'on'].includes(style.getAttributeNS(W, 'default') || style.getAttribute('w:default') || '')) parts.push('default');
  const basedOn = value(own('basedOn'));
  if (basedOn !== undefined) parts.push(`basedOn=${basedOn}`);
  const layout = paragraphLayoutReadback(style);
  if (layout) parts.push(layout);
  const pPr = own('pPr');
  const spacing = pPr ? elementChildren(pPr).find((child) => isW(child, 'spacing')) : undefined;
  if (spacing) {
    for (const attribute of Array.from(spacing.attributes).filter((candidate) => candidate.namespaceURI === W).sort((a, b) => a.localName.localeCompare(b.localName))) {
      parts.push(`spacing.${attribute.localName}=${attribute.value}`);
    }
  }
  const next = value(own('next'));
  if (next !== undefined) parts.push(`next=${next}`);
  const link = value(own('link'));
  if (link !== undefined) parts.push(`link=${link}`);
  // w:hidden, w:semiHidden and w:locked (ST_OnOff, on when present without w:val).
  for (const flag of ['hidden', 'semiHidden', 'locked']) {
    const set = value(own(flag));
    if (set !== undefined && !['false', '0', 'off'].includes(set)) parts.push(flag);
  }
  const other = pPr ? elementChildren(pPr).filter((child) => !NAMED_STYLE_PPR.has(child.localName)).map((child) => child.localName) : [];
  if (other.length > 0) parts.push(`other=${other.join(',')}`);
  const styleOther = elementChildren(style).filter((child) => !NAMED_STYLE_CHILDREN.has(child.localName)).map((child) => child.localName);
  if (styleOther.length > 0) parts.push(`style.other=${styleOther.join(',')}`);
  // Run properties at property level, every attribute read: `rPr(u(val=single))`.
  const rPr = own('rPr');
  if (rPr) parts.push(`rPr(${elementChildren(rPr).map((child) => `${child.localName}(${wAttributes(child)})`).join(' ')})`);
  return parts.join(' ');
}

/** The run formatting the heading check compares, each as Word resolves it. */
export type HeadingRunReadback = { bold: boolean; italic: boolean; caps: boolean; underline: boolean };

/**
 * One heading style read back: its text's effective run formatting and
 * alignment, and its numbering label's effective run formatting, or null when
 * no numbering level links to the style. `layout` is its indent and its
 * label's, as one token: `ind(<attributes>)` for the nearest `w:ind` of the
 * style chain (`ind(none)` without one), then, when a numbering level links
 * to the style, `label.ind(<attributes>)` for the level's own `w:ind` and
 * `suff=<value>` for its `w:suff` (`tab` when absent, the spec default).
 */
export type HeadingFormattingReadback = {
  text: HeadingRunReadback;
  label: HeadingRunReadback | null;
  align: string;
  layout: string;
  /**
   * For the `#` heading styles (#1796), which the check compares by them:
   * the text's size in half-points (`w:sz`) and its paragraph's space after
   * in twips (`w:spacing/@w:after`), each the nearest declaration of the
   * style chain, then the document defaults (Word's own 20 and 0 without
   * one).
   */
  size?: number;
  spacingAfter?: number;
};

/**
 * The heading styles {@link headingFormattingReadback} reads: the numbered
 * levels' Heading1 and Heading2, and the `#` headings' Title and Unnumbered
 * Heading (#1796).
 */
const HEADING_STYLE_IDS = [CREATION_STYLE.heading1, CREATION_STYLE.heading2, CREATION_STYLE.title, CREATION_STYLE.unnumberedHeading] as const;
const TITLE_HEADING_STYLE_IDS: ReadonlySet<string> = new Set([CREATION_STYLE.title, CREATION_STYLE.unnumberedHeading]);

/** An ST_OnOff toggle property's value: on when present without `w:val` or with a true value. */
function onOff(element: Element): boolean {
  const value = element.getAttributeNS(W, 'val') || element.getAttribute('w:val');
  return value === null || value === '' || !['0', 'false', 'off'].includes(value);
}

/** The toggle properties a heading's run formatting reads (ST_OnOff), by the field they set. */
const HEADING_TOGGLES = { bold: 'b', italic: 'i', caps: 'caps' } as const;

/** A `w:u`'s effect: underlined unless its value is `none`, or undefined when `rPr` has none. */
function underlineOf(rPr: Element | undefined): boolean | undefined {
  const u = rPr ? elementChildren(rPr).find((child) => isW(child, 'u')) : undefined;
  return u ? (u.getAttributeNS(W, 'val') || u.getAttribute('w:val') || 'single') !== 'none' : undefined;
}

/**
 * Lay one `w:rPr` over `format`: each of `w:b`, `w:i` and `w:caps` (ST_OnOff)
 * and `w:u` that it declares replaces the value, so the nearest layer that
 * declares a property decides it.
 */
function layRunProperties(format: HeadingRunReadback, rPr: Element | undefined): HeadingRunReadback {
  if (!rPr) return format;
  const out = { ...format };
  for (const [field, localName] of Object.entries(HEADING_TOGGLES) as Array<[keyof typeof HEADING_TOGGLES, string]>) {
    const element = elementChildren(rPr).find((child) => isW(child, localName));
    if (element) out[field] = onOff(element);
  }
  const underline = underlineOf(rPr);
  if (underline !== undefined) out.underline = underline;
  return out;
}

/**
 * The heading styles' effective formatting, resolved as Word resolves it
 * (#1758). Heading text in the style takes the document defaults, then each
 * style of its `w:basedOn` chain from the root down, the nearest declaration
 * of each property winning: Word inverts no toggle property within one
 * chain (measured with Word 16.111 against the run-formatting oracle in
 * scripts/oracle/word/). Its alignment is the nearest `w:jc` (`both` reads
 * as `justify`, none as `left`). The numbering level a paragraph in the
 * style shows (docx-core's `resolveParagraphNumbering`: the style chain's
 * `w:numPr`, honoured only when the level links back to the style through
 * `w:pStyle`, as Word requires) shows its label with the level's own `w:rPr` over the
 * paragraph's formatting, which is the style's (create writes no direct
 * paragraph-mark formatting on a heading). The two are read independently,
 * so a label that keeps the text's underline, or loses it, shows. The
 * style's indent and the level's indent and suffix are read as written
 * (#1782): create writes the same indent to both, so the heading starts at
 * it whichever a reader lets win. The `#` heading styles, Title and
 * Unnumbered Heading, are read the same way (#1796), with no label, and
 * with their text size (`w:sz`) and space after (`w:spacing/@w:after`,
 * attribute by attribute), each the nearest declaration of the chain, then
 * the document defaults.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.28
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 * @conformance-gap ECMA-376 edition 5, Part 1 § 17.7.3 — follows Word: a toggle property declared on in two styles of one basedOn chain stays on
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.40
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.38
 */
export function headingFormattingReadback(styles: Document, numbering: Document | undefined): Record<string, HeadingFormattingReadback> {
  const byId = new Map<string, Element>();
  for (const style of Array.from(styles.getElementsByTagNameNS(W, 'style'))) {
    const id = style.getAttributeNS(W, 'styleId') || style.getAttribute('w:styleId') || '';
    if (!byId.has(id)) byId.set(id, style);
  }
  const own = (element: Element | undefined, localName: string) => (element ? elementChildren(element).find((child) => isW(child, localName)) : undefined);
  const value = (element: Element | undefined) => (element ? element.getAttributeNS(W, 'val') || element.getAttribute('w:val') || '' : undefined);
  const defaults = styles.getElementsByTagNameNS(W, 'docDefaults').item(0) ?? undefined;
  // The numbering level a paragraph in the style shows, as docx-core resolves it for Word: the style chain's
  // w:numPr, honoured only when that level links back to the style. Its w:lvl is the instance's override, else the
  // abstract definition's.
  const stylesModel = parseStylesXml(styles);
  const numberingModel = parseNumberingXml(numbering ?? null);
  const root = numbering?.documentElement ?? undefined;
  const children = (parent: Element | undefined, localName: string) => (parent ? elementChildren(parent).filter((child) => isW(child, localName)) : []);
  const levelOf = (styleId: string): Element | undefined => {
    const paragraph = styles.createElementNS(W, 'w:p');
    const pPr = paragraph.appendChild(styles.createElementNS(W, 'w:pPr'));
    pPr.appendChild(styles.createElementNS(W, 'w:pStyle')).setAttributeNS(W, 'w:val', styleId);
    const resolved = resolveParagraphNumbering(paragraph, stylesModel, numberingModel);
    if (!resolved) return undefined;
    const num = children(root, 'num').find((candidate) => (candidate.getAttributeNS(W, 'numId') || candidate.getAttribute('w:numId')) === resolved.numId);
    const ilvlOf = (element: Element) => element.getAttributeNS(W, 'ilvl') || element.getAttribute('w:ilvl');
    const override = children(num, 'lvlOverride').find((candidate) => ilvlOf(candidate) === String(resolved.ilvl));
    const overridden = override ? own(override, 'lvl') : undefined;
    if (overridden) return overridden;
    const abstractId = value(own(num, 'abstractNumId'));
    const abstract = children(root, 'abstractNum').find((candidate) => (candidate.getAttributeNS(W, 'abstractNumId') || candidate.getAttribute('w:abstractNumId')) === abstractId);
    return children(abstract, 'lvl').find((candidate) => ilvlOf(candidate) === String(resolved.ilvl));
  };
  const out: Record<string, HeadingFormattingReadback> = Object.create(null) as Record<string, HeadingFormattingReadback>;
  for (const styleId of HEADING_STYLE_IDS) {
    if (!byId.has(styleId)) continue;
    // The basedOn chain, root first.
    const chain: Element[] = [];
    for (let id: string | undefined = styleId; id !== undefined && byId.has(id) && !chain.includes(byId.get(id)!); id = value(own(byId.get(id), 'basedOn'))) chain.unshift(byId.get(id)!);
    let text = layRunProperties({ bold: false, italic: false, caps: false, underline: false }, own(own(defaults, 'rPrDefault'), 'rPr'));
    for (const style of chain) text = layRunProperties(text, own(style, 'rPr'));
    const jc = [...chain].reverse().map((style) => value(own(own(style, 'pPr'), 'jc'))).find((candidate) => candidate !== undefined)
      ?? value(own(own(own(defaults, 'pPrDefault'), 'pPr'), 'jc'));
    const sz = [...chain].reverse().map((style) => value(own(own(style, 'rPr'), 'sz'))).find((candidate) => candidate !== undefined)
      ?? value(own(own(own(defaults, 'rPrDefault'), 'rPr'), 'sz'));
    const spacingOf = (pPr: Element | undefined) => {
      const spacing = own(pPr, 'spacing');
      return spacing ? spacing.getAttributeNS(W, 'after') || spacing.getAttribute('w:after') || undefined : undefined;
    };
    const after = [...chain].reverse().map((style) => spacingOf(own(style, 'pPr'))).find((candidate) => candidate !== undefined)
      ?? spacingOf(own(own(defaults, 'pPrDefault'), 'pPr'));
    const lvl = levelOf(styleId);
    const ind = [...chain].reverse().map((style) => own(own(style, 'pPr'), 'ind')).find((candidate) => candidate !== undefined);
    const labelInd = lvl ? own(own(lvl, 'pPr'), 'ind') : undefined;
    const layout = [
      `ind(${ind ? wAttributes(ind) : 'none'})`,
      ...(lvl ? [`label.ind(${labelInd ? wAttributes(labelInd) : 'none'})`, `suff=${value(own(lvl, 'suff')) ?? 'tab'}`] : []),
    ].join(' ');
    out[styleId] = {
      layout,
      text,
      label: lvl ? layRunProperties(text, own(lvl, 'rPr')) : null,
      align: jc === undefined || jc === '' || jc === 'start' ? 'left' : jc === 'both' ? 'justify' : jc === 'end' ? 'right' : jc,
      ...(TITLE_HEADING_STYLE_IDS.has(styleId) ? { size: sz === undefined || sz === '' ? 20 : Number(sz), spacingAfter: after === undefined ? 0 : Number(after) } : {}),
    };
  }
  return out;
}

/** An element's `w:` attributes, sorted by name, as `name=value` pairs. */
function wAttributes(element: Element): string {
  return Array.from(element.attributes).filter((attribute) => attribute.namespaceURI === W)
    .map((attribute) => `${attribute.localName}=${attribute.value}`).sort().join(' ');
}

/**
 * The document defaults as one token: `rPr(...)` with each child of
 * `w:rPrDefault/w:rPr` as `name(attributes)`, then `pPr(...)` likewise for
 * `w:pPrDefault/w:pPr`, every attribute read, so any default the build did
 * not mean to write shows. Null without `w:docDefaults`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 */
export function documentDefaultsReadback(styles: Document): string | null {
  const defaults = styles.getElementsByTagNameNS(W, 'docDefaults').item(0);
  if (!defaults) return null;
  const listed = (holder: string, properties: string) => {
    const outer = elementChildren(defaults).find((child) => isW(child, holder));
    const inner = outer ? elementChildren(outer).find((child) => isW(child, properties)) : undefined;
    return `${properties}(${inner ? elementChildren(inner).map((child) => `${child.localName}(${wAttributes(child)})`).join(' ') : ''})`;
  };
  return `${listed('rPrDefault', 'rPr')} ${listed('pPrDefault', 'pPr')}`;
}

/** Every style of word/styles.xml, by ID ({@link CreationReadback.styles}). */
/** Each style ID defined more than once in word/styles.xml ({@link CreationReadback.duplicateStyleIds}). */
function duplicateStyleIds(document: Document): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const style of Array.from(document.getElementsByTagNameNS(W, 'style'))) {
    const id = style.getAttributeNS(W, 'styleId') || style.getAttribute('w:styleId') || '';
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates].sort();
}

function readStyleDefinitions(document: Document): Record<string, string> {
  // Keyed by XML style IDs, so no inherited key (`__proto__`) may swallow one.
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const style of Array.from(document.getElementsByTagNameNS(W, 'style'))) {
    const id = style.getAttributeNS(W, 'styleId') || style.getAttribute('w:styleId') || '';
    // A second definition with the same ID stays in the token, so it reads as a mismatch rather than replacing the first.
    out[id] = Object.hasOwn(out, id) ? `${out[id]} | ${namedStyleReadback(style)}` : namedStyleReadback(style);
  }
  return out;
}

type FootnoteReferenceSite = FootnoteReferencePosition & { id: string };

/**
 * The kind of the `w:br` that starts a paragraph's read-back text and is its first run content: its `w:type`,
 * `textWrapping` (a line break) when absent; null when the text does not start with a break (a newline written inside
 * `w:t` is not one) or other run content precedes it (such as a `w:cr`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
 */
export function leadingBreakType(paragraph: Element): string | null {
  let type: string | null = null;
  paragraphReadbackText(paragraph, undefined, undefined, undefined, undefined, undefined, undefined, undefined, (offset, kind) => {
    if (offset === 0 && type === null) type = kind;
  });
  // Run content the read-back shows as nothing (a w:cr, a w:sym, a drawing) before the break means it does not start the paragraph.
  const firstContent = Array.from(paragraph.getElementsByTagNameNS(W, 'r'))
    .flatMap((run) => elementChildren(run).filter((child) => !['rPr', 'lastRenderedPageBreak', 'fldChar', 'instrText'].includes(child.localName)))[0];
  return firstContent?.localName === 'br' ? type : null;
}

function blockParagraphs(
  container: Element,
  out: string[],
  cells: boolean[] = [],
  inCell = false,
  references: FootnoteReferenceSite[] = [],
  crossReferences: CrossReferenceSite[] = [],
  bookmarks: BookmarkSite[] = [],
  layouts: Array<string | null> = [],
  comments: CommentSite[] = [],
  runStyles?: RunStyleSink,
  styleIds: Array<string | null> = [],
  capsOff: Array<Array<[number, number]>> = [],
  leadingBreaks: Array<string | null> = [],
): void {
  for (const child of elementChildren(container)) {
    if (isW(child, 'p')) {
      const paragraph = out.length;
      const opened = new Map<string, { site: BookmarkSite; start: number }>();
      const closed: Array<{ site: BookmarkSite; start: number; end: number }> = [];
      // The character style of each read-back character, and where each REF field's result sits.
      const characterStyles: Array<string | null> = [];
      const fields: Array<{ offset: number; end: number; runs: readonly Element[] }> = [];
      // The runs of every REF field, the runs of every other field (and each such field's
      // run list), and the runs outside any field that showed read-back text. A run can
      // hold the end of one field and the begin of the next, so the sets may overlap.
      const referenceRuns = new Set<Element>();
      const otherFieldRuns = new Set<Element>();
      const otherFields = new Set<readonly Element[]>();
      const shown = new Set<Element>();
      const uncapped: Array<[number, number]> = [];
      const text = paragraphReadbackText(
        child,
        (offset, id) => references.push({ paragraph, offset, id }),
        (offset, result, instruction, runs) => {
          crossReferences.push({ paragraph, offset, text: result, instruction });
          fields.push({ offset, end: offset + result.length, runs });
          for (const run of runs) referenceRuns.add(run);
        },
        (name, id, offset) => {
          const site: BookmarkSite = { name, paragraph };
          bookmarks.push(site);
          opened.set(id, { site, start: offset });
        },
        (id, offset) => {
          const start = opened.get(id);
          if (start) closed.push({ ...start, end: offset });
          opened.delete(id);
        },
        (start, end, run, fieldRuns) => {
          // A REF result reads as one piece in the style of all the field's runs. Any
          // other field's token (`<PAGE>`) is no text of the document: its runs count below.
          if (fieldRuns && otherFields.has(fieldRuns)) return;
          if (!fieldRuns && run) shown.add(run);
          const style = fieldRuns ? uniformStyle(fieldRuns.map(runStyleOf)) : runStyleOf(run);
          for (let at = start; at < end; at += 1) characterStyles[at] = style;
          // A field's result shows with the formatting of its result run, the last of its runs that carries text.
          if (end > start && capsSwitchedOff(run ?? fieldRuns?.at(-1))) {
            const last = uncapped.at(-1);
            if (last && last[1] === start) last[1] = end;
            else uncapped.push([start, end]);
          }
        },
        (_offset, instruction, runs) => {
          if (fieldName(instruction) === 'REF') return;
          otherFields.add(runs);
          for (const run of runs) otherFieldRuns.add(run);
        },
        (kind, id, offset, insideField) => comments.push({ kind, id, paragraph, offset, ...(insideField ? { insideField: true as const } : {}) }),
      );
      for (const { site, start, end } of closed) site.text = text.slice(start, end);
      if (runStyles) {
        for (const { offset, end, runs } of fields) {
          runStyles.sites.push({
            // Read from the field's runs themselves, so a field with an empty result still has a style.
            field: uniformStyle(runs.map(runStyleOf)),
            prefix: offset < 8 ? null : uniformStyle(characterStyles.slice(offset - 8, offset).map((style) => style ?? null)),
            ...leadStyle(characterStyles, offset, text),
            ...trailStyle(characterStyles, end, text),
          });
        }
        for (const style of characterStyles) {
          if (style !== null && style !== undefined) runStyles.characters[style] = (runStyles.characters[style] ?? 0) + 1;
        }
        // A styled run outside every REF field that shows no text (an empty run, a footnote
        // mark, a run of another field) has no character to count, so it is counted as a run.
        for (const run of Array.from(child.getElementsByTagNameNS(W, 'r'))) {
          const style = otherFieldRuns.has(run) || !(shown.has(run) || referenceRuns.has(run)) ? runStyleOf(run) : null;
          if (style !== null) runStyles.textless[style] = (runStyles.textless[style] ?? 0) + 1;
        }
      }
      out.push(text);
      cells.push(inCell);
      capsOff.push(uncapped);
      layouts.push(paragraphLayoutReadback(child));
      const pPr = elementChildren(child).find((node) => isW(node, 'pPr'));
      const pStyle = pPr ? elementChildren(pPr).find((node) => isW(node, 'pStyle')) : undefined;
      styleIds.push(pStyle ? pStyle.getAttributeNS(W, 'val') || pStyle.getAttribute('w:val') || null : null);
      leadingBreaks.push(text.startsWith('\n') ? leadingBreakType(child) : null);
    } else if (isW(child, 'tbl')) {
      for (const row of elementChildren(child).filter((node) => isW(node, 'tr'))) {
        for (const cell of elementChildren(row).filter((node) => isW(node, 'tc'))) blockParagraphs(cell, out, cells, true, references, crossReferences, bookmarks, layouts, comments, runStyles, styleIds, capsOff, leadingBreaks);
      }
    }
  }
}

/** Whether a run's own `w:rPr` switches capitals off (`w:caps` with a false ST_OnOff value). */
function capsSwitchedOff(run: Element | undefined): boolean {
  const rPr = run ? elementChildren(run).find((child) => isW(child, 'rPr')) : undefined;
  const caps = rPr ? elementChildren(rPr).find((child) => isW(child, 'caps')) : undefined;
  return caps !== undefined && !onOff(caps);
}

/** A comment range marker or reference met in the body: which, whose, and where. */
type CommentSite = { kind: 'start' | 'end' | 'reference'; id: string; paragraph: number; offset: number; insideField?: true };

/** The comments of word/comments.xml, ordered by where their ranges start in the body, with the text each range covers. */
async function readComments(read: (path: string) => Promise<string>, hasPart: boolean, sites: readonly CommentSite[], paragraphs: readonly string[]): Promise<CommentReadback[]> {
  if (!hasPart) {
    if (sites.length > 0) throw new DocxMarkdocError('CREATION_READBACK_FAILED', 'The document marks comment ranges but has no word/comments.xml.');
    return [];
  }
  const bodies = new Map<string, string[]>();
  for (const comment of Array.from(parseXml(await read('word/comments.xml')).getElementsByTagNameNS(W, 'comment'))) {
    const lines: string[] = [];
    blockParagraphs(comment, lines);
    bodies.set(comment.getAttributeNS(W, 'id') || comment.getAttribute('w:id') || '', lines);
  }
  const place = (kind: CommentSite['kind'], id: string) => {
    const site = sites.find((candidate) => candidate.kind === kind && candidate.id === id);
    return site ? { paragraph: site.paragraph, offset: site.offset } : null;
  };
  const order = (id: string) => {
    const start = place('start', id);
    return start ? start.paragraph * 1e9 + start.offset : Number.MAX_SAFE_INTEGER;
  };
  return [...bodies.keys()].sort((a, b) => order(a) - order(b) || Number(a) - Number(b)).map((id) => {
    const start = place('start', id);
    const end = place('end', id);
    const text = start && end && (end.paragraph > start.paragraph || (end.paragraph === start.paragraph && end.offset >= start.offset))
      ? (start.paragraph === end.paragraph
        ? paragraphs[start.paragraph]!.slice(start.offset, end.offset)
        : [paragraphs[start.paragraph]!.slice(start.offset), ...paragraphs.slice(start.paragraph + 1, end.paragraph), paragraphs[end.paragraph]!.slice(0, end.offset)].join('\n'))
      : null;
    const reference = place('reference', id);
    const insideField = sites.some((site) => site.id === id && site.insideField);
    return { id, start, end, text, referenced: reference !== null, reference, body: bodies.get(id)!, ...(insideField ? { insideField: true as const } : {}) };
  });
}

/**
 * What follows a note's number at the start of its first paragraph: the run
 * right after the run holding `w:footnoteRef`, read as `tab` (one `w:tab`
 * and nothing else but run properties, not followed by another such run),
 * `space` (one `w:t` holding exactly one space), or `none` when the note's
 * text starts there at once (a `w:t`, whatever it opens with, or a field),
 * else a description of what is there (`other(<content>)`, such as a break,
 * two tab runs, or anything but the mark in the number's own run), or `no
 * number` when the first paragraph has no `w:footnoteRef`. A tab or space
 * typed at the start of the text is not told apart here: the
 * `footnoteFormat` check compares the paragraph's opening white space with
 * the note's projected text for that.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.13
 */
export function footnoteNumberSeparator(note: Element): string {
  const paragraph = elementChildren(note).find((child) => isW(child, 'p'));
  const runs = paragraph ? Array.from(paragraph.getElementsByTagNameNS(W, 'r')) : [];
  const mark = runs.findIndex((run) => run.getElementsByTagNameNS(W, 'footnoteRef').length > 0);
  if (mark === -1) return 'no number';
  const named = (element: Element, localName: string): boolean => element.namespaceURI === W && element.localName === localName;
  const contentOf = (run: Element | undefined): Element[] => (run ? elementChildren(run).filter((child) => !named(child, 'rPr')) : []);
  // The number's run holds the one mark and nothing else.
  const own = contentOf(runs[mark]);
  if (own.length !== 1) return `other(${own.map((child) => child.localName).join(' ')} in the number's run)`;
  const tabOnly = (run: Element | undefined): boolean => { const content = contentOf(run); return content.length === 1 && named(content[0]!, 'tab'); };
  const next = runs[mark + 1];
  if (!next) return 'none';
  const content = contentOf(next);
  const head: Element | undefined = content[0];
  if (!head) return 'other(an empty run)';
  // A note's own text never makes a run of a lone tab, so a second one after the separator is an extra tab.
  if (tabOnly(next)) return tabOnly(runs[mark + 2]) ? 'other(tab tab)' : 'tab';
  const text = named(head, 't') ? head.textContent ?? '' : undefined;
  if (content.length === 1 && text === ' ') return 'space';
  // The note's text, whatever it opens with, or a field.
  if (text !== undefined || named(head, 'fldChar')) return 'none';
  return `other(${content.map((child) => (named(child, 't') ? JSON.stringify(child.textContent ?? '') : child.localName)).join(' ')})`;
}

/**
 * A note paragraph's direct size and spacing, as one token: `spacing.<attribute>=<value>` for each attribute of
 * its own `w:pPr/w:spacing`, then `sz=<value>` and `szCs=<value>` for each run but the number mark that sets one in
 * its own `w:rPr`. Empty when it sets none, so the note shows the footnote text style's.
 */
function footnoteDirectFormat(paragraph: Element): string {
  const named = (element: Element, localName: string): boolean => element.namespaceURI === W && element.localName === localName;
  const pPr = elementChildren(paragraph).find((child) => named(child, 'pPr'));
  const spacing = pPr ? elementChildren(pPr).find((child) => named(child, 'spacing')) : undefined;
  const parts = spacing ? Array.from(spacing.attributes).filter((attribute) => attribute.namespaceURI === W).map((attribute) => `spacing.${attribute.localName}=${attribute.value}`).sort() : [];
  for (const run of Array.from(paragraph.getElementsByTagNameNS(W, 'r'))) {
    if (run.getElementsByTagNameNS(W, 'footnoteRef').length > 0) continue;
    const rPr = elementChildren(run).find((child) => named(child, 'rPr'));
    for (const size of rPr ? elementChildren(rPr).filter((child) => named(child, 'sz') || named(child, 'szCs')) : []) {
      parts.push(`${size.localName}=${size.getAttributeNS(W, 'val') || size.getAttribute('w:val') || ''}`);
    }
  }
  return parts.join(' ');
}

type FootnotesReadback = { notes: string[][]; separators: string[]; paragraphStyles: Array<Array<string | null>>; directFormats: string[][] };

/** The note each reference names, read from word/footnotes.xml: its paragraph texts, its separator and its paragraph styles. */
async function readFootnotes(
  read: (path: string) => Promise<string>,
  hasPart: boolean,
  references: readonly FootnoteReferenceSite[],
  crossReferences: Array<CrossReferenceSite & { note: number }> = [],
  runStyles?: RunStyleSink,
): Promise<FootnotesReadback> {
  const out: FootnotesReadback = { notes: [], separators: [], paragraphStyles: [], directFormats: [] };
  if (references.length === 0) return out;
  if (!hasPart) throw new DocxMarkdocError('CREATION_READBACK_FAILED', 'The document references footnotes but has no word/footnotes.xml.');
  const notes = new Map<string, Element>();
  for (const note of Array.from(parseXml(await read('word/footnotes.xml')).getElementsByTagNameNS(W, 'footnote'))) {
    notes.set(note.getAttributeNS(W, 'id') || note.getAttribute('w:id') || '', note);
  }
  references.forEach(({ id }, index) => {
    const note = notes.get(id);
    if (!note) throw new DocxMarkdocError('CREATION_READBACK_FAILED', `Footnote reference ${id} does not resolve.`);
    const lines: string[] = [];
    const sites: CrossReferenceSite[] = [];
    const styleIds: Array<string | null> = [];
    blockParagraphs(note, lines, [], false, [], sites, [], [], [], runStyles, styleIds);
    crossReferences.push(...sites.map((site) => ({ ...site, note: index + 1 })));
    out.notes.push(lines);
    out.separators.push(footnoteNumberSeparator(note));
    out.paragraphStyles.push(styleIds);
    out.directFormats.push(elementChildren(note).filter((child) => isW(child, 'p')).map(footnoteDirectFormat));
  });
  return out;
}

/**
 * The "footnote text" style (`FootnoteText`) as Word resolves it for a note
 * paragraph in it, as one token: `sz=<half-points>` and `szCs=<half-points>`,
 * each from the nearest declaration of its `w:basedOn` chain, else the
 * document defaults' (`none` without one), then `spacing.<attribute>=<value>` for `after`, `line` and
 * `lineRule`, each from the nearest `w:spacing` of the chain that sets it,
 * else the document defaults' (`none` without one). Null when styles.xml
 * does not define the style.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.2
 */
export function footnoteTextFormatReadback(styles: Document): string | null {
  const byId = new Map<string, Element>();
  for (const style of Array.from(styles.getElementsByTagNameNS(W, 'style'))) {
    const id = style.getAttributeNS(W, 'styleId') || style.getAttribute('w:styleId') || '';
    if (!byId.has(id)) byId.set(id, style);
  }
  if (!byId.has('FootnoteText')) return null;
  const own = (element: Element | undefined, localName: string) => (element ? elementChildren(element).find((child) => isW(child, localName)) : undefined);
  const attribute = (element: Element | undefined, name: string) => (element ? element.getAttributeNS(W, name) || element.getAttribute(`w:${name}`) || undefined : undefined);
  // The basedOn chain, nearest first, then the document defaults.
  const chain: Element[] = [];
  for (let id: string | undefined = 'FootnoteText'; id !== undefined && byId.has(id) && !chain.includes(byId.get(id)!); id = attribute(own(byId.get(id), 'basedOn'), 'val')) chain.push(byId.get(id)!);
  const defaults = styles.getElementsByTagNameNS(W, 'docDefaults').item(0) ?? undefined;
  const runLayers = [...chain.map((style) => own(style, 'rPr')), own(own(defaults, 'rPrDefault'), 'rPr')];
  const paragraphLayers = [...chain.map((style) => own(style, 'pPr')), own(own(defaults, 'pPrDefault'), 'pPr')];
  // The size of Latin text (w:sz) and of complex-script text (w:szCs), each from its own nearest declaration.
  const sizes = ['sz', 'szCs'].map((name) => `${name}=${runLayers.map((rPr) => attribute(own(rPr, name), 'val')).find((value) => value !== undefined) ?? 'none'}`);
  const spacing = ['after', 'line', 'lineRule'].map((name) => `spacing.${name}=${paragraphLayers.map((pPr) => attribute(own(pPr, 'spacing'), name)).find((value) => value !== undefined) ?? 'none'}`);
  return [...sizes, ...spacing].join(' ');
}

/** Read a created DOCX back: body paragraph text and each section's footer. */
export async function readCreatedDocx(buffer: Buffer): Promise<CreationReadback> {
  const zip = await JSZip.loadAsync(buffer);
  const read = async (path: string): Promise<string> => {
    const file = zip.file(path);
    if (!file) throw new DocxMarkdocError('CREATION_READBACK_FAILED', `Created package is missing ${path}.`);
    return file.async('string');
  };
  const document = parseXml(await read('word/document.xml'));
  const body = document.getElementsByTagNameNS(W, 'body').item(0);
  if (!body) throw new DocxMarkdocError('CREATION_READBACK_FAILED', 'Created document has no w:body.');
  const paragraphs: string[] = [];
  const inTableCell: boolean[] = [];
  const references: FootnoteReferenceSite[] = [];
  const crossReferences: CrossReferenceSite[] = [];
  const bookmarks: BookmarkSite[] = [];
  const layouts: Array<string | null> = [];
  // Null-prototype: keyed by style IDs, so no inherited key (`__proto__`) may swallow one.
  const runStyles: RunStyleSink = { sites: [], characters: Object.create(null) as Record<string, number>, textless: Object.create(null) as Record<string, number> };
  const commentSites: CommentSite[] = [];
  const paragraphStyleIds: Array<string | null> = [];
  const capsOffRanges: Array<Array<[number, number]>> = [];
  const leadingBreaks: Array<string | null> = [];
  blockParagraphs(body, paragraphs, inTableCell, false, references, crossReferences, bookmarks, layouts, commentSites, runStyles, paragraphStyleIds, capsOffRanges, leadingBreaks);
  const comments = await readComments(read, zip.file('word/comments.xml') !== null, commentSites, paragraphs);
  const tableOfContents = readTableOfContents(body);
  const stylesPart = zip.file('word/styles.xml') ? parseXml(await read('word/styles.xml')) : undefined;
  const styles = stylesPart ? readStyleDefinitions(stylesPart) : {};
  const documentDefaults = stylesPart ? documentDefaultsReadback(stylesPart) : null;
  const numberingPart = zip.file('word/numbering.xml') ? parseXml(await read('word/numbering.xml')) : undefined;
  const headingFormatting = stylesPart ? headingFormattingReadback(stylesPart, numberingPart) : {};
  const storyParagraphStyles = new Set<string>();
  const storyRunStyles = new Set<string>();
  for (const path of Object.keys(zip.files).filter((name) => /^word\/(?:header\d*|footer\d*|footnotes|endnotes)\.xml$/u.test(name)).sort()) {
    const part = parseXml(await read(path));
    for (const pStyle of Array.from(part.getElementsByTagNameNS(W, 'pStyle'))) {
      storyParagraphStyles.add(pStyle.getAttributeNS(W, 'val') || pStyle.getAttribute('w:val') || '');
    }
    // Note runs are read paragraph by paragraph with the body; headers, footers and endnotes are listed whole.
    if (path === 'word/footnotes.xml') continue;
    for (const rStyle of Array.from(part.getElementsByTagNameNS(W, 'rStyle'))) {
      storyRunStyles.add(rStyle.getAttributeNS(W, 'val') || rStyle.getAttribute('w:val') || '');
    }
  }
  const footnoteCrossReferences: Array<CrossReferenceSite & { note: number }> = [];
  const { notes: footnotes, separators: footnoteSeparators, paragraphStyles: footnoteParagraphStyles, directFormats: footnoteDirectFormats } = await readFootnotes(read, zip.file('word/footnotes.xml') !== null, references, footnoteCrossReferences, runStyles);

  const rels = parseXml(await read('word/_rels/document.xml.rels'));
  const targets = new Map(Array.from(rels.getElementsByTagName('Relationship'))
    .map((rel) => [rel.getAttribute('Id') ?? '', rel.getAttribute('Target') ?? '']));
  const footers: FooterProjection[] = [];
  const headers: FooterProjection[] = [];
  const firstPage: FirstPageProjection[] = [];
  /** The paragraph texts of the part a sectPr's header or footer reference of `type` selects, or null without one. */
  const story = async (sectPr: Element, kind: 'header' | 'footer', type: 'default' | 'first'): Promise<FooterProjection> => {
    const reference = elementChildren(sectPr).find((child) => isW(child, `${kind}Reference`)
      && (child.getAttributeNS(W, 'type') || child.getAttribute('w:type')) === type);
    if (!reference) return null;
    const target = targets.get(reference.getAttributeNS(R, 'id') || reference.getAttribute('r:id') || '');
    if (!target) throw new DocxMarkdocError('CREATION_READBACK_FAILED', `A ${kind} reference does not resolve.`);
    const part = parseXml(await read(`word/${target.replace(/^\//, '').replace(/^word\//, '')}`));
    const lines: string[] = [];
    blockParagraphs(part.documentElement!, lines);
    return lines;
  };
  const pageNumbering: CreationReadback['pageNumbering'] = [];
  for (const sectPr of Array.from(document.getElementsByTagNameNS(W, 'sectPr'))) {
    const pgNumType = elementChildren(sectPr).find((child) => isW(child, 'pgNumType'));
    const format = pgNumType ? pgNumType.getAttributeNS(W, 'fmt') || pgNumType.getAttribute('w:fmt') : null;
    const start = pgNumType ? pgNumType.getAttributeNS(W, 'start') || pgNumType.getAttribute('w:start') : null;
    pageNumbering.push(pgNumType ? { ...(format ? { format } : {}), ...(start ? { start: Number(start) } : {}) } : null);
    footers.push(await story(sectPr, 'footer', 'default'));
    headers.push(await story(sectPr, 'header', 'default'));
    // w:titlePg is an on/off property: present and not turned off with w:val.
    const titlePg = elementChildren(sectPr).find((child) => isW(child, 'titlePg'));
    const value = titlePg ? titlePg.getAttributeNS(W, 'val') || titlePg.getAttribute('w:val') : null;
    const on = titlePg !== undefined && !['0', 'false', 'off'].includes(value ?? '');
    firstPage.push(on ? { header: await story(sectPr, 'header', 'first'), footer: await story(sectPr, 'footer', 'first') } : null);
  }
  return {
    paragraphs,
    inTableCell,
    layouts,
    footers,
    headers,
    firstPage,
    footnoteReferences: references.map(({ paragraph, offset }) => ({ paragraph, offset })),
    footnotes,
    ...(footnotes.length ? { footnoteSeparators, footnoteParagraphStyles, footnoteDirectFormats, footnoteTextFormat: stylesPart ? footnoteTextFormatReadback(stylesPart) : null } : {}),
    ...(crossReferences.length ? { crossReferences } : {}),
    ...(footnoteCrossReferences.length ? { footnoteCrossReferences } : {}),
    ...(bookmarks.length ? { bookmarks } : {}),
    pageNumbering,
    ...(tableOfContents ? { tableOfContents } : {}),
    comments,
    styles,
    documentDefaults,
    storyParagraphStyles: [...storyParagraphStyles].sort(),
    crossReferenceRunStyles: runStyles.sites,
    characterStyleCharacters: runStyles.characters,
    textlessRunStyles: runStyles.textless,
    storyRunStyles: [...storyRunStyles].sort(),
    duplicateStyleIds: stylesPart ? duplicateStyleIds(stylesPart) : [],
    headingFormatting,
    paragraphStyleIds,
    capsOffRanges,
    leadingBreaks,
  };
}
