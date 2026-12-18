import JSZip from 'jszip';
import { OOXML, assertSafeZipEntryNames, parseNumberingXml, parseStylesXml, parseXml, resolveParagraphNumbering, type NumberingModel, type StylesModel } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import { HOUSE_PARAGRAPH_STYLE_IDS } from './profile.js';
import { footnoteNumberSeparator, leadingBreakType, paragraphReadbackText } from './readback.js';

const W = OOXML.W_NS;
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * One body, header, footer or footnote paragraph as `pull` reads it: the
 * read-back text `create` verifies (fields as their tokens, a REF field as its
 * cached result), and beside it what the text alone does not show.
 */
export type PullParagraph = {
  text: string;
  inTableCell: boolean;
  /** Per character of `text`: the run formatting it carries, as a signature ('' for none). */
  formats: string[];
  /** The paragraph properties `pull` compares, as a signature. */
  properties: string;
  /** `w:pStyle`, when set. */
  style?: string;
  /** `w:jc`, normalized to left, center, right or both. */
  alignment?: string;
  /** The paragraph's own `w:jc` value as written (`distribute` is not `both`), when set. */
  alignmentValue?: string;
  /** True when the paragraph has its own `w:numPr`. */
  numbered: boolean;
  /**
   * The list label the paragraph shows, computed from `word/numbering.xml`
   * (start values, overrides, formats, level text and restarts), with the
   * level's justification, suffix and indentation; '' when unnumbered.
   * Filled in by `readPullDocx` for body paragraphs.
   */
  label: string;
  /** REF fields (cross-references), in order: offset and cached result. */
  /** Each cross-reference: where it reads, its cached text and its field instruction, with whitespace collapsed. */
  crossReferences: Array<{ offset: number; text: string; instruction: string }>;
  /** Offsets of the footnote references in `text`. */
  footnoteReferences: number[];
  /** Names of the other fields (PAGE, DATE, …), in order. */
  fields: string[];
  /** Each field other than a cross-reference, in order: its instruction with whitespace collapsed (`PAGE \\* roman`). */
  fieldInstructions: string[];
  /** Where each field other than a cross-reference reads, with its instruction (`12:PAGE`). */
  fieldPositions: string[];
  /** Where each bookmark starts (`target@0`), in order; Word's hidden `_…` bookmarks aside. */
  bookmarks: string[];
  /** Each bookmark's range (`target@0-5`; `target@0-` when it ends in a later paragraph), in the order they close. */
  bookmarkRanges: string[];
  /** The run formatting of each footnote mark, in order. */
  footnoteMarks: string[];
  /**
   * True when the paragraph's label has no suffix (`w:suff w:val="nothing"`):
   * `create` writes a line break after such a label (`headingFormats`
   * `labelBreak: "line"`, #1783), and a break read there is the label's, not
   * part of `text` ({@link dropLabelBreak}).
   */
  labelBreak?: true;
  /** The equations (`m:oMath`) in the paragraph; set only when it holds one. `create` writes none. */
  equations?: number;
};

/** A header or footer part's paragraphs, or null for a slot without a reference. */
export type PullStory = PullParagraph[] | null;

export type PullDocx = {
  paragraphs: PullParagraph[];
  /** Per section, the default header and footer. */
  headers: PullStory[];
  footers: PullStory[];
  /** Per section: null without `w:titlePg`, else its first-page header and footer. */
  firstPage: Array<{ header: PullStory; footer: PullStory } | null>;
  /** Per section: its page setup as a signature. */
  pageSetup: string[];
  /** Tracked-change elements in any story: element name and count. */
  trackedChanges: Record<string, number>;
  /** Comment anchors in the body and comments in word/comments.xml. */
  comments: number;
  /** Content `create` never writes and `pull` cannot carry, by element name, across the body and the running text. */
  unsupported: Record<string, number>;
  /** Each equation (`m:oMath`, inline or inside `m:oMathPara`) in the body and the running text, named by its text and its paragraph's. */
  equations: string[];
  /** Each note's separator after its number, then its paragraphs (text, properties and run formatting, as signatures), in reference order. */
  footnotes: string[][];
  /** Each note's paragraphs, read as the body's are, in reference order (empty for a reference to no note). */
  noteParagraphs: PullParagraph[][];
  /** The bookmark names every cross-reference targets, in the body, the notes and the running text, sorted. */
  referenceTargets: string[];
  /** Every style definition, as a signature by style id. */
  styles: Record<string, string>;
  /** The document defaults, as a signature; kept apart from the styles so no style id can stand in for them. */
  documentDefaults: string | null;
  /** Each paragraph style's alignment, through its basedOn chain, when it sets one. */
  styleAlignments: Record<string, string | undefined>;
  /** Each body table's structure (rows, cells, grid, spans and merges), as a signature, in reading order. */
  tables: string[];
  /** Even-page header and footer references across the sections. */
  evenPageStories: number;
  /** `w:evenAndOddHeaders` in word/settings.xml. */
  evenAndOddHeaders: boolean;
  /** The layout settings of word/settings.xml that differ from their defaults, as a signature. */
  settings: string;
  /** The document properties a person sets (title, author, subject, description, keywords, category), as a signature. */
  properties: string;
};

/** Settings that change layout, with the value each has when absent. Word writes the defaults on save. */
const LAYOUT_SETTINGS: ReadonlyArray<[string, string]> = [
  ['defaultTabStop', '720'], ['autoHyphenation', 'false'], ['consecutiveHyphenLimit', '0'], ['hyphenationZone', '360'],
  ['doNotHyphenateCaps', 'false'], ['mirrorMargins', 'false'], ['gutterAtTop', 'false'], ['bookFoldPrinting', 'false'],
  ['bookFoldRevPrinting', 'false'], ['printTwoOnOne', 'false'], ['displayBackgroundShape', 'false'],
];

function settingsSignature(root: Element | undefined): string {
  if (!root) return '';
  const parts: string[] = [];
  for (const [name, absent] of LAYOUT_SETTINGS) {
    const element = child(root, name);
    if (!element) continue;
    const value = attr(element, 'val') ?? 'true';
    const normalized = ['0', 'false', 'off'].includes(value) && absent === 'false' ? 'false' : ['1', 'on'].includes(value) ? 'true' : value;
    if (normalized !== absent) parts.push(`${name}=${normalized}`);
  }
  return parts.join(';');
}

/** dc:title, dc:creator, dc:subject, dc:description, cp:keywords and cp:category; Word's own save stamps (modified, revision) are left out. */
function corePropertiesSignature(xml: string | null): string {
  if (xml === null) return '';
  const root = parseXml(xml).documentElement!;
  return ['title', 'creator', 'subject', 'description', 'keywords', 'category']
    .map((name) => {
      const ns = name === 'keywords' || name === 'category'
        ? 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties'
        : 'http://purl.org/dc/elements/1.1/';
      const element = elementChildren(root).find(child => child.localName === name && child.namespaceURI === ns);
      return `${name}=${JSON.stringify(element ? element.textContent ?? '' : null)}`;
    })
    .join(';');
}

const elementChildren = (node: Node): Element[] => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
const isW = (node: Node, localName: string): node is Element =>
  node.nodeType === 1 && (node as Element).namespaceURI === W && (node as Element).localName === localName;
const attr = (element: Element, name: string): string | null => (element.hasAttributeNS(W, name) ? element.getAttributeNS(W, name) : element.getAttribute(`w:${name}`));
/** The element children of an element that may be absent. */
const childrenOf = (element: Element | undefined): Element[] => (element ? elementChildren(element) : []);
const child = (element: Element | undefined, localName: string): Element | undefined =>
  element ? elementChildren(element).find((node) => isW(node, localName)) : undefined;

/** Elements that record a tracked change. `pull` refuses a document holding any of them. */
export const TRACKED_CHANGE_ELEMENTS = [
  'ins', 'del', 'moveFrom', 'moveTo', 'moveFromRangeStart', 'moveToRangeStart', 'rPrChange', 'pPrChange', 'sectPrChange',
  'tblPrChange', 'tblGridChange', 'trPrChange', 'tcPrChange', 'numberingChange', 'cellIns', 'cellDel', 'cellMerge',
  'customXmlInsRangeStart', 'customXmlDelRangeStart', 'customXmlMoveFromRangeStart', 'customXmlMoveToRangeStart',
] as const;

/**
 * Content `create` never writes, and whose loss a rebuild would not show in
 * the read-back text: drawings and objects, hyperlinks, content controls,
 * symbols and special characters the read-back skips, text boxes and endnotes.
 */
export const UNSUPPORTED_ELEMENTS = [
  'drawing', 'pict', 'object', 'hyperlink', 'sdt', 'sym', 'noBreakHyphen', 'softHyphen', 'ptab', 'cr', 'txbxContent', 'endnoteReference', 'altChunk', 'smartTag', 'customXml',
] as const;

/** An on/off property: present and not turned off with w:val. */
function on(element: Element | undefined): boolean {
  if (!element) return false;
  const value = attr(element, 'val');
  return !['0', 'false', 'off', 'none'].includes(value ?? '');
}

/**
 * The run formatting `pull` compares, read from a run's direct `w:rPr`:
 * character style, bold, italic, underline, strike, caps, hidden text,
 * vertical alignment, highlight, colour, size, ASCII font and shading. The
 * complex-script variants are left out: Word adds them beside their Latin
 * twins, and they do not change Latin text.
 */
export function runFormatSignature(run: Element | null): string {
  const rPr = run ? child(run, 'rPr') : undefined;
  if (!rPr) return '';
  const parts: string[] = [];
  const style = child(rPr, 'rStyle');
  if (style) parts.push(`style=${attr(style, 'val') ?? ''}`);
  // An explicit "off" (`w:b w:val="0"`, `w:u w:val="none"`, a baseline, no highlight, automatic colour) is kept apart
  // from no property: it overrides what a style applies, as a word un-bolded in a bold heading does.
  for (const name of ['b', 'i', 'strike', 'dstrike', 'caps', 'smallCaps', 'vanish', 'emboss', 'imprint', 'outline', 'shadow']) {
    const element = child(rPr, name);
    if (on(element)) parts.push(name);
    else if (element) parts.push(`${name}=off`);
  }
  const underline = child(rPr, 'u');
  if (underline) parts.push((attr(underline, 'val') ?? 'single') === 'none' ? 'u=off' : `u=${attr(underline, 'val') ?? 'single'}`);
  for (const name of ['vertAlign', 'highlight', 'sz']) {
    const value = child(rPr, name);
    if (!value || !attr(value, 'val')) continue;
    parts.push(attr(value, 'val') === 'none' || attr(value, 'val') === 'baseline' ? `${name}=off` : `${name}=${attr(value, 'val')}`);
  }
  const color = child(rPr, 'color');
  if (color && attr(color, 'val')) parts.push(attr(color, 'val') === 'auto' ? 'color=off' : `color=${attr(color, 'val')!.toUpperCase()}`);
  const fonts = child(rPr, 'rFonts');
  if (fonts && attr(fonts, 'ascii')) parts.push(`font=${attr(fonts, 'ascii')}`);
  const shading = child(rPr, 'shd');
  if (shading && attr(shading, 'fill') && attr(shading, 'fill') !== 'auto') parts.push(`shd=${attr(shading, 'fill')}`);
  // The attributes of those properties not read above (an underline's colour, a theme colour, the font of other
  // Latin text), so that no attribute is lost unseen either.
  for (const [name, read] of RUN_ATTRIBUTES_READ) {
    const element = child(rPr, name);
    const rest = element ? attributeSignature(element, read) : '';
    if (rest) parts.push(`@${name}(${rest})`);
  }
  // Everything else a run can carry (character spacing, scaling, position, kerning, borders, effects, …), so that no
  // property is lost unseen: only the complex-script twins, language and proofing marks are left out.
  parts.push(...otherProperties(rPr, RUN_PROPERTIES_READ));
  return parts.join(',');
}

/**
 * For each property read above, the attributes it reads (or that do not
 * change Latin text: the East Asian and complex-script fonts and the font hint).
 */
const RUN_ATTRIBUTES_READ: ReadonlyArray<[string, readonly string[]]> = [
  ['rStyle', ['val']], ['u', ['val']], ['vertAlign', ['val']], ['highlight', ['val']], ['sz', ['val']], ['color', ['val']],
  ['shd', ['fill']], ['rFonts', ['ascii', 'hint', 'eastAsia', 'eastAsiaTheme', 'cs', 'cstheme']],
  ...['b', 'i', 'strike', 'dstrike', 'caps', 'smallCaps', 'vanish', 'emboss', 'imprint', 'outline', 'shadow'].map((name): [string, readonly string[]] => [name, ['val']]),
];

/** The run properties read above or deliberately left out. */
const RUN_PROPERTIES_READ = [
  'rStyle', 'b', 'i', 'strike', 'dstrike', 'caps', 'smallCaps', 'vanish', 'emboss', 'imprint', 'outline', 'shadow', 'u',
  'vertAlign', 'highlight', 'sz', 'color', 'rFonts', 'shd',
  'bCs', 'iCs', 'szCs', 'cs', 'rtl', 'lang', 'noProof', 'webHidden', 'specVanish', 'rPrChange', 'ins', 'del', 'moveFrom', 'moveTo',
] as const;

/** Each child of `properties` not in `read`, as `+name(attributes children)`. */
function otherProperties(properties: Element, read: readonly string[]): string[] {
  return elementChildren(properties)
    .filter((node) => !read.includes(node.localName))
    .map((node) => `+${node.localName}(${[attributeSignature(node), ...elementChildren(node).map((inner) => `${inner.localName}(${attributeSignature(inner)})`)].filter(Boolean).join(' ')})`)
    .sort();
}

/** An element's attributes, sorted, without revision ids (and without those named in `skip`). */
function attributeSignature(element: Element | undefined, skip: readonly string[] = []): string {
  if (!element) return '';
  return Array.from(element.attributes)
    .filter((attribute) => !/^rsid/u.test(attribute.localName) && attribute.prefix !== 'xmlns' && attribute.name !== 'xmlns' && !skip.includes(attribute.localName))
    .map((attribute) => `${attribute.localName}=${attribute.value}`)
    .sort()
    .join(' ');
}

/** `w:jc` as left, center, right or both (Word's start and end are left and right). */
function alignmentOf(pPr: Element | undefined): string | undefined {
  const jc = child(pPr, 'jc');
  const value = jc ? attr(jc, 'val') ?? undefined : undefined;
  if (value === 'start') return 'left';
  if (value === 'end') return 'right';
  if (value === 'justify' || value === 'distribute') return 'both';
  return value;
}

/**
 * The paragraph properties `pull` compares: style, alignment, numbering,
 * indentation, spacing, keep and page-break options, tab stops, outline level
 * and borders or shading, the paragraph mark's own run formatting, and any
 * other property; any `w:sectPr` is left out.
 */
function paragraphPropertySignature(pPr: Element | undefined): string {
  if (!pPr) return '';
  const parts: string[] = [];
  const style = child(pPr, 'pStyle');
  if (style) parts.push(`style=${attr(style, 'val')}`);
  const alignment = alignmentOf(pPr);
  if (alignment) parts.push(`jc=${alignment}`);
  const numPr = child(pPr, 'numPr');
  if (numPr) parts.push(`num=${attr(child(numPr, 'numId')!, 'val') ?? ''}/${child(numPr, 'ilvl') ? attr(child(numPr, 'ilvl')!, 'val') : '0'}`);
  for (const name of ['ind', 'spacing', 'tabs', 'pBdr', 'shd', 'outlineLvl', 'framePr', 'textDirection']) {
    const element = child(pPr, name);
    if (!element) continue;
    const nested = name === 'tabs' || name === 'pBdr'
      ? elementChildren(element).map((tab) => `${tab.localName}(${attributeSignature(tab)})`).join(' ')
      : attributeSignature(element);
    parts.push(`${name}(${nested})`);
  }
  for (const name of ['keepNext', 'keepLines', 'pageBreakBefore', 'widowControl', 'contextualSpacing', 'suppressAutoHyphens', 'bidi']) {
    const element = child(pPr, name);
    if (element) parts.push(`${name}=${on(element)}`);
  }
  // The paragraph mark's own run formatting: a mark set in 72 pt changes the paragraph's last line, and an empty
  // paragraph's height. Read like a run's, so the language and proofing marks Word adds are left out here too.
  const mark = runFormatSignature(pPr);
  if (mark) parts.push(`mark(${mark})`);
  // Any other paragraph property, so that none is lost unseen. The section is not the paragraph's.
  parts.push(...otherProperties(pPr, [
    'pStyle', 'jc', 'numPr', 'ind', 'spacing', 'tabs', 'pBdr', 'shd', 'outlineLvl', 'framePr', 'textDirection',
    'keepNext', 'keepLines', 'pageBreakBefore', 'widowControl', 'contextualSpacing', 'suppressAutoHyphens', 'bidi',
    'rPr', 'sectPr', 'pPrChange',
  ]));
  return parts.join(';');
}

/** Field-run children that carry no displayed content of their own: the field's markers and Word's layout hint. */
const FIELD_RUN_MARKUP = new Set(['rPr', 'fldChar', 'instrText', 'lastRenderedPageBreak']);

/**
 * The formatting and shape of a field, read from all its runs. It is one format when the runs agree and hold only
 * text. Otherwise it lists each format in run order with the length of displayed text it covers and any other
 * content (a tab, a break) where it falls, so that formatting moved within a cached result (italics from one word of
 * a cross-reference to the next) or a tab typed into it differs, although read-back keeps only the result's text.
 * Neighbouring runs of one format merge, so Word splitting a run is not an edit.
 */
function fieldFormatSignature(fieldRuns: readonly Element[]): string {
  const segments: Array<{ format: string; parts: Array<number | string> }> = [];
  let content = false;
  for (const run of fieldRuns) {
    const format = runFormatSignature(run);
    let segment = segments.at(-1);
    if (!segment || segment.format !== format) {
      segment = { format, parts: [] };
      segments.push(segment);
    }
    for (const node of Array.from(run.childNodes)) {
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      if (FIELD_RUN_MARKUP.has(element.localName)) continue;
      const last = segment.parts.at(-1);
      if (element.localName === 't') {
        const length = (element.textContent ?? '').length;
        if (typeof last === 'number') segment.parts[segment.parts.length - 1] = last + length;
        else segment.parts.push(length);
      } else {
        content = true;
        segment.parts.push(`<${element.localName}>`);
      }
    }
  }
  if (segments.length === 1 && !content) return segments[0]!.format;
  return segments.map(({ format, parts }) => `${format}#${parts.join('/')}`).join('&');
}

/** A paragraph's fields with where each reads: cross-references (`4:REF target \\h`), then the others. */
export function fieldPlacement(paragraph: Pick<PullParagraph, 'crossReferences' | 'fieldPositions'>): string {
  return [...paragraph.crossReferences.map((reference) => `${reference.offset}:${reference.instruction}`), ...paragraph.fieldPositions].join('+');
}

/** The outermost equations a paragraph holds itself, not those of a paragraph nested in it (a text box's). */
function ownEquations(element: Element): number {
  let count = 0;
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType !== 1) continue;
    const inner = node as Element;
    if (inner.namespaceURI === M && inner.localName === 'oMath') count += 1;
    else if (!(inner.namespaceURI === W && inner.localName === 'p')) count += ownEquations(inner);
  }
  return count;
}

/** Read one paragraph: its read-back text, the formatting of each character and its properties. */
function readParagraph(paragraph: Element, inTableCell: boolean): PullParagraph {
  const formats: string[] = [];
  const crossReferences: PullParagraph['crossReferences'] = [];
  const footnoteReferences: number[] = [];
  const fieldInstructions: string[] = [];
  const fieldPositions: string[] = [];
  const bookmarks: string[] = [];
  const bookmarkRanges: string[] = [];
  const open = new Map<string, { name: string; start: number }>();
  const text = paragraphReadbackText(
    paragraph,
    (offset) => footnoteReferences.push(offset),
    (offset, result, instruction) => crossReferences.push({ offset, text: result, instruction: instruction.trim().replace(/\s+/gu, ' ') }),
    // Hidden bookmarks (`_GoBack`, `_Hlk…`, `_Toc…`, `_Ref…`) are Word's own: create's anchors start with a letter, and a
    // cross-reference pointed at a hidden one changes its instruction, which is compared.
    (name, id, offset) => {
      if (!name || name.startsWith('_')) return;
      bookmarks.push(`${name}@${offset}`);
      open.set(id, { name, start: offset });
    },
    (id, offset) => {
      const started = open.get(id);
      if (!started) return;
      open.delete(id);
      bookmarkRanges.push(`${started.name}@${started.start}-${offset}`);
    },
    (start, end, run, fieldRuns) => {
      const signature = fieldRuns ? fieldFormatSignature(fieldRuns) : runFormatSignature(run);
      for (let index = start; index < end; index += 1) formats[index] = signature;
    },
    (offset, instruction) => {
      const normalized = instruction.trim().replace(/\s+/gu, ' ');
      if (!normalized || normalized.split(' ')[0] === 'REF') return;
      fieldInstructions.push(normalized);
      fieldPositions.push(`${offset}:${normalized}`);
    },
  );
  const fields = fieldInstructions.map((instruction) => instruction.split(' ')[0]!);
  // A bookmark this paragraph does not close reads to its end here.
  for (const started of open.values()) bookmarkRanges.push(`${started.name}@${started.start}-`);
  // The formatting of each footnote mark's run: the mark reads as no text, so the formats above do not hold it.
  const footnoteMarks = Array.from(paragraph.getElementsByTagNameNS(W, 'footnoteReference')).map((reference) => {
    const run = reference.parentNode as Element | null;
    if (!run || run.localName !== 'r') return '';
    // Word drops the mark's direct superscript on save when the FootnoteReference style carries it, as create's does
    // (a changed style is compared on its own).
    const parts = runFormatSignature(run).split(',').filter(Boolean);
    return parts.includes('style=FootnoteReference') ? parts.filter((part) => part !== 'vertAlign=superscript').join(',') : parts.join(',');
  });
  const pPr = child(paragraph, 'pPr');
  const style = child(pPr, 'pStyle');
  const alignment = alignmentOf(pPr);
  const jc = child(pPr, 'jc');
  const alignmentValue = jc ? attr(jc, 'val') ?? undefined : undefined;
  const equations = ownEquations(paragraph);
  return {
    ...(equations > 0 ? { equations } : {}),
    text,
    inTableCell,
    formats: Array.from({ length: text.length }, (_, index) => formats[index] ?? ''),
    properties: paragraphPropertySignature(pPr),
    ...(style && attr(style, 'val') ? { style: attr(style, 'val')! } : {}),
    ...(alignment ? { alignment } : {}),
    ...(alignmentValue ? { alignmentValue } : {}),
    numbered: child(pPr, 'numPr') !== undefined,
    label: '',
    crossReferences,
    footnoteReferences,
    fields,
    fieldInstructions,
    fieldPositions,
    bookmarks,
    bookmarkRanges,
    footnoteMarks,
  };
}

/**
 * Block content in reading order: paragraphs, table cells row by row (as
 * `create`'s read-back takes them), and the paragraphs inside block-level
 * content controls and custom XML, which Word writes around page-number
 * footers and which `create` never writes.
 */
function readBlocks(container: Element, out: PullParagraph[], inTableCell = false, elements: Element[] = [], tables: Element[] = []): PullParagraph[] {
  for (const node of elementChildren(container)) {
    if (isW(node, 'p')) {
      out.push(readParagraph(node, inTableCell));
      elements.push(node);
    }
    else if (isW(node, 'tbl')) {
      if (!inTableCell) tables.push(node);
      for (const row of elementChildren(node)) {
        const wrapped = row.namespaceURI === W && (row.localName === 'sdt' || row.localName === 'customXml');
        const rows: Element[] = isW(row, 'tr') ? [row] : wrapped ? Array.from((row as Element).getElementsByTagNameNS(W, 'tr')) : [];
        for (const tr of rows) {
          for (const cell of elementChildren(tr).filter((candidate) => isW(candidate, 'tc'))) readBlocks(cell, out, true, elements, tables);
        }
      }
    } else if (isW(node, 'sdt')) {
      const content = child(node, 'sdtContent');
      if (content) readBlocks(content, out, inTableCell, elements, tables);
    } else if (isW(node, 'customXml')) {
      readBlocks(node, out, inTableCell, elements, tables);
    }
  }
  return out;
}

/** Counts of each named element under `root`, kept when non-zero. */
/**
 * What the default table style can draw: table edges (`w:tblBorders`) and cell
 * borders (`w:tcBorders`); and the cell margins it sets (`w:tblCellMar`), by
 * edge, the nearest style in its hierarchy winning.
 */
type DefaultTableStyleBorders = { tableEdges: boolean; cellBorders: boolean; cellMargins: Map<string, string> };

/** `w:start` and `w:end` are the transitional schema's other names for `w:left` and `w:right`. */
const canonicalEdge = (name: string): string => (name === 'start' ? 'left' : name === 'end' ? 'right' : name);

/** A cell margin (`CT_TblWidth`) as one comparable value: any zero width reads `0`, a width otherwise keeps its unit. */
const cellMarginValue = (edge: Element): string => {
  const type = attr(edge, 'type') ?? 'dxa';
  const width = attr(edge, 'w') ?? '0';
  return type === 'nil' || Number(width) === 0 ? '0' : `${width}${type}`;
};

/** Whether a border collection draws a line: an edge whose `w:val` is neither `none` nor `nil`. */
const collectionDraws = (collection: Element): boolean =>
  elementChildren(collection).some((edge) => !['none', 'nil'].includes(attr(edge, 'val') ?? ''));

/**
 * What the default table style (`w:default` on a `w:type="table"` style) can
 * draw on a table that names no style of its own, over its whole style
 * hierarchy: the style and each style it is `w:basedOn`, a cycle ending the
 * walk. A border collection anywhere in a style (its conditional formats
 * included) that draws a line counts, so a border that might show is never
 * read as no line. A table that names a style of its own (`w:tblStyle`) is
 * judged by that element instead, as its signature keeps it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.38
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.2
 */
function defaultTableStyleBorders(stylesXml: string | null): DefaultTableStyleBorders {
  const found: DefaultTableStyleBorders = { tableEdges: false, cellBorders: false, cellMargins: new Map() };
  if (stylesXml === null) return found;
  const tableStyles = Array.from(parseXml(stylesXml).getElementsByTagNameNS(W, 'style')).filter((style) => attr(style, 'type') === 'table');
  const byId = new Map(tableStyles.map((style) => [attr(style, 'styleId') ?? '', style]));
  const seen = new Set<Element>();
  let style = tableStyles.find((candidate) => ['1', 'true', 'on'].includes(attr(candidate, 'default') ?? ''));
  while (style && !seen.has(style)) {
    seen.add(style);
    if (Array.from(style.getElementsByTagNameNS(W, 'tblBorders')).some(collectionDraws)) found.tableEdges = true;
    if (Array.from(style.getElementsByTagNameNS(W, 'tcBorders')).some(collectionDraws)) found.cellBorders = true;
    for (const edge of childrenOf(child(child(style, 'tblPr'), 'tblCellMar'))) {
      if (!found.cellMargins.has(canonicalEdge(edge.localName))) found.cellMargins.set(canonicalEdge(edge.localName), cellMarginValue(edge));
    }
    const basedOn = child(style, 'basedOn');
    style = basedOn ? byId.get(attr(basedOn, 'val') ?? '') : undefined;
  }
  return found;
}

/** The `w:tblBorders` edges in schema order, each with the other name the transitional schema gives it. */
const TABLE_EDGES: ReadonlyArray<readonly [string, string | undefined]> = [
  ['top', undefined], ['left', 'start'], ['bottom', undefined], ['right', 'end'], ['insideH', undefined], ['insideV', undefined],
];

/**
 * What each edge of a table's `w:tblBorders` draws, in schema order: its line,
 * `none` for an edge with no line (`w:val` `none` or `nil`), and for an edge
 * left out, what the table style draws there (`style`), or `none` when no
 * table style draws a border. An omitted edge takes the table style's border
 * and an explicit "no border" overrides it, so the two read the same only when
 * no style supplies one: then Word, which drops a created table's all-`none`
 * borders on save, has not changed the table. `w:start` and `w:end` read as
 * `w:left` and `w:right`; an edge written under both names with different
 * lines keeps both, so the conflict reads as a change. Cell borders the
 * default table style draws win over the table's edges at zero cell spacing,
 * so they are kept too (`cells(style)`). A table that names its own style
 * (`w:tblStyle`) keeps its borders as written, under the left and right names.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.38
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.2
 */
function tableBordersSignature(tblPr: Element | undefined, style: DefaultTableStyleBorders): string {
  const borders = child(tblPr, 'tblBorders');
  if (child(tblPr, 'tblStyle')) return borders ? elementChildren(borders).map((edge) => `${canonicalEdge(edge.localName)}(${attributeSignature(edge)})`).join(' ') : '';
  const edges = TABLE_EDGES.map(([name, alias]) => {
    const written = [child(borders, name), alias ? child(borders, alias) : undefined].filter((edge): edge is Element => edge !== undefined);
    if (written.length === 0) return `${name}(${style.tableEdges ? 'style' : 'none'})`;
    const lines = [...new Set(written.map((edge) => (['none', 'nil'].includes(attr(edge, 'val') ?? '') ? 'none' : attributeSignature(edge))))];
    return lines.length === 1 ? `${name}(${lines[0]})` : `${name}(conflict ${lines.join(' | ')})`;
  });
  return [...edges, ...(style.cellBorders ? ['cells(style)'] : [])].join(' ');
}

/**
 * A table's structure and layout: its properties (but the cell margins Word
 * adds on save, and its borders read as what each edge draws), its grid
 * with the column widths, and per row its properties and each cell's
 * properties (span, merge, width, borders, shading,
 * alignment), nested tables included. A row's table-property exceptions
 * (`w:tblPrEx`, borders among them) are kept with the row, as they override
 * the table's properties for it; `w:tblLook`, display metadata, is left out,
 * and of its cell margins only those that differ from the margin the default
 * table style gives (else none): Word for Mac 16 writes a row's top and
 * bottom margins on save of an unedited table, at the Normal Table style's
 * values. A row margin is not matched against the table's own
 * `w:tblCellMar`, which the signature leaves out, so a margin edited on the
 * table and the row together is still read.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.60
 */
function tableSignature(table: Element, defaultStyle: DefaultTableStyleBorders): string {
  const grid = child(table, 'tblGrid');
  const columns = grid ? elementChildren(grid).filter((node) => isW(node, 'gridCol')).map((column) => attr(column, 'w') ?? '').join(',') : '';
  const properties = (element: Element | undefined, skip: readonly string[] = []): string => (element
    ? elementChildren(element).filter((node) => !skip.includes(node.localName) && !node.localName.endsWith('Change'))
      .map((node) => `${node.localName}(${[attributeSignature(node), ...elementChildren(node).map((inner) => `${inner.localName}(${attributeSignature(inner)})`)].filter(Boolean).join(' ')})`).join(';')
    : '');
  // Word for Mac 16 writes w:tblCellMar on save of an unedited create table, and w:tblLook is display metadata: neither is an edit.
  const tblPr = child(table, 'tblPr');
  const tableProperties = `${properties(tblPr, ['tblLook', 'tblCellMar', 'tblBorders'])};borders(${tableBordersSignature(tblPr, defaultStyle)})`;
  // The margin the default table style gives a cell on an edge, else none. The table's own w:tblCellMar is left out of
  // the signature (Word writes it on save), so a row margin that only matched it could hide an edit made at both levels.
  const styleMargin = (edge: string): string => defaultStyle.cellMargins.get(edge) ?? '0';
  const rows: string[] = [];
  const rowsOf = (container: Element): Element[] => elementChildren(container).flatMap((node: Element): Element[] => {
    if (node.namespaceURI !== W) return [];
    if (node.localName === 'tr') return [node];
    return node.localName === 'sdt' || node.localName === 'customXml' ? Array.from(node.getElementsByTagNameNS(W, 'tr')) : [];
  });
  for (const row of rowsOf(table)) {
    const cells = elementChildren(row).filter((node) => isW(node, 'tc')).map((cell) => {
      const tcPr = child(cell, 'tcPr');
      const span = child(tcPr, 'gridSpan');
      const vMerge = child(tcPr, 'vMerge');
      const hMerge = child(tcPr, 'hMerge');
      const nested = elementChildren(cell).filter((node) => isW(node, 'tbl')).map((node) => tableSignature(node, defaultStyle));
      const rest = properties(tcPr, ['gridSpan', 'vMerge', 'hMerge']);
      return `${span ? attr(span, 'val') : '1'}${vMerge ? `v${attr(vMerge, 'val') ?? 'continue'}` : ''}${hMerge ? `h${attr(hMerge, 'val') ?? 'continue'}` : ''}${rest ? `{${rest}}` : ''}${nested.length ? `[${nested.join(',')}]` : ''}`;
    });
    // A row's table-property exceptions (w:tblPrEx) override the table's own for that row, borders and cell margins included.
    const tblPrEx = child(row, 'tblPrEx');
    const rowMargins = childrenOf(child(tblPrEx, 'tblCellMar'))
      .filter((edge) => cellMarginValue(edge) !== styleMargin(canonicalEdge(edge.localName)))
      .map((edge) => `${canonicalEdge(edge.localName)}(${cellMarginValue(edge)})`);
    const exceptions = [properties(tblPrEx, ['tblLook', 'tblCellMar']), ...(rowMargins.length ? [`tblCellMar(${rowMargins.join(' ')})`] : [])].filter(Boolean).join(';');
    rows.push(`${exceptions ? `ex{${exceptions}}` : ''}${properties(child(row, 'trPr'))}<${cells.join(' ')}>`);
  }
  return `${tableProperties}|${columns}|${rows.join('/')}`;
}

type NumberingLevel = { start: number; format: string; text: string; restart?: number; legal: boolean; suffix: string; shape: string };

/** The levels of each `w:num`, with its overrides applied, and the abstract definition it counts with. */
function readNumbering(xml: string | null): Map<string, { abstract: string; levels: Map<number, NumberingLevel>; starts: Map<number, number> }> {
  const out = new Map<string, { abstract: string; levels: Map<number, NumberingLevel>; starts: Map<number, number> }>();
  if (xml === null) return out;
  const root = parseXml(xml).documentElement!;
  const level = (lvl: Element): NumberingLevel => {
    const value = (name: string) => { const element = child(lvl, name); return element ? attr(element, 'val') : null; };
    const restart = value('lvlRestart');
    const pPr = child(lvl, 'pPr');
    const ind = child(pPr, 'ind');
    return {
      start: Number(value('start') ?? '0'),
      format: value('numFmt') ?? 'decimal',
      text: value('lvlText') ?? '',
      ...(restart !== null ? { restart: Number(restart) } : {}),
      legal: on(child(lvl, 'isLgl')),
      suffix: value('suff') ?? 'tab',
      // The label's look: justification, suffix, the level's paragraph properties and its run formatting.
      shape: `${value('lvlJc') ?? ''}|${value('suff') ?? 'tab'}|${ind ? attributeSignature(ind) : ''}|${paragraphPropertySignature(pPr)}|${child(lvl, 'rPr') ? runFormatSignature(wrapRunProperties(child(lvl, 'rPr')!)) : ''}`,
    };
  };
  const abstracts = new Map<string, Map<number, NumberingLevel>>();
  for (const abstract of elementChildren(root).filter((node) => isW(node, 'abstractNum'))) {
    const levels = new Map<number, NumberingLevel>();
    for (const lvl of elementChildren(abstract).filter((node) => isW(node, 'lvl'))) levels.set(Number(attr(lvl, 'ilvl') ?? '0'), level(lvl));
    abstracts.set(attr(abstract, 'abstractNumId') ?? '', levels);
  }
  for (const num of elementChildren(root).filter((node) => isW(node, 'num'))) {
    const abstractRef = child(num, 'abstractNumId');
    const abstract = abstractRef ? attr(abstractRef, 'val') ?? '' : '';
    const levels = new Map(abstracts.get(abstract) ?? []);
    const starts = new Map<number, number>();
    for (const override of elementChildren(num).filter((node) => isW(node, 'lvlOverride'))) {
      const ilvl = Number(attr(override, 'ilvl') ?? '0');
      const replaced = child(override, 'lvl');
      if (replaced) levels.set(ilvl, level(replaced));
      const startOverride = child(override, 'startOverride');
      if (startOverride) starts.set(ilvl, Number(attr(startOverride, 'val') ?? '0'));
    }
    out.set(attr(num, 'numId') ?? '', { abstract, levels, starts });
  }
  return out;
}

/**
 * The format a level placeholder shows in: under legal numbering (`w:isLgl`)
 * Arabic numerals, which keep a zero-padded level's padding, as Word shows
 * "Section 1.01" under an upper-Roman Article.
 */
function legalFormat(legal: boolean, format: string): string {
  return legal && format !== 'decimalZero' ? 'decimal' : format;
}

function formatNumber(value: number, format: string): string {
  const letters = (n: number) => { let out = ''; for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(97 + ((k - 1) % 26)) + out; return out; };
  const roman = (n: number) => {
    const table: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
    let out = '';
    let rest = n;
    for (const [size, glyph] of table) while (rest >= size) { out += glyph; rest -= size; }
    return out;
  };
  switch (format) {
    case 'decimal': return String(value);
    case 'decimalZero': return value < 10 ? `0${value}` : String(value);
    case 'lowerLetter': return letters(value);
    case 'upperLetter': return letters(value).toUpperCase();
    case 'lowerRoman': return roman(value);
    case 'upperRoman': return roman(value).toUpperCase();
    case 'bullet': case 'none': return '';
    default: return `${format}:${value}`;
  }
}

/**
 * Each numbered paragraph's label, counting as Word does: one counter set per
 * abstract definition, a `w:startOverride` restarting it where its `w:num` is
 * first used, and a level restarting after a higher one. A model, not Word
 * itself, but it reads every input that shapes a label, so two documents
 * with the same labels have the same numbering inputs where they show. Which
 * level a paragraph shows is docx-core's resolution (its own `w:numPr`, else
 * its paragraph style chain's, linked back to the style as Word requires),
 * so a heading numbered by its style, as a `heading-numbers: legal` heading
 * is, is labelled too and a change to its label (its text or formatting)
 * shows (#1758). A paragraph's own `w:numPr` that resolves to nothing keeps
 * an empty label (`w:numId` 0) or an unresolved one.
 */
function labelParagraphs(paragraphs: readonly Element[], read: PullParagraph[], numbering: ReturnType<typeof readNumbering>, models: { styles: StylesModel; numbering: NumberingModel }): void {
  const counters = new Map<string, number[]>();
  const started = new Set<string>();
  for (const [index, paragraph] of paragraphs.entries()) {
    const direct = child(child(paragraph, 'pPr'), 'numPr');
    const resolved = resolveParagraphNumbering(paragraph, models.styles, models.numbering);
    if (!resolved) {
      if (direct) {
        const directId = child(direct, 'numId') ? attr(child(direct, 'numId')!, 'val') ?? '' : '';
        read[index]!.label = directId === '0' ? '' : `?num${directId}`;
      }
      continue;
    }
    const { numId, ilvl } = resolved;
    const num = numbering.get(numId);
    if (numId === '0' || !num) {
      read[index]!.label = numId === '0' ? '' : `?num${numId}`;
      continue;
    }
    const levels = num.levels;
    const counter = counters.get(num.abstract) ?? Array.from({ length: 9 }, (_, k) => (levels.get(k)?.start ?? 1) - 1);
    counters.set(num.abstract, counter);
    if (!started.has(numId)) {
      started.add(numId);
      for (const [k, start] of num.starts) counter[k] = start - 1;
    }
    counter[ilvl] = (counter[ilvl] ?? 0) + 1;
    // A deeper level restarts after any higher one by default; w:lvlRestart N restarts it only after levels 1..N, 0 never.
    for (let deeper = ilvl + 1; deeper < counter.length; deeper += 1) {
      const restart = levels.get(deeper)?.restart;
      if (restart === undefined || (restart > 0 && ilvl < restart)) counter[deeper] = (num.starts.get(deeper) ?? levels.get(deeper)?.start ?? 1) - 1;
    }
    const level = levels.get(ilvl);
    if (!level) {
      read[index]!.label = `?lvl${ilvl}`;
      continue;
    }
    const text = level.text.replace(/%([1-9])/gu, (_, n: string) => formatNumber(counter[Number(n) - 1] ?? 0, legalFormat(level.legal, levels.get(Number(n) - 1)?.format ?? 'decimal')));
    read[index]!.label = `${level.format === 'bullet' ? `bullet(${level.text})` : text}|${level.shape}`;
    if (level.suffix === 'nothing') {
      read[index]!.labelBreak = true;
      // Only a line break is the label's; a page or column break there stays text, which pull reports.
      if (read[index]!.text.startsWith('\n') && leadingBreakType(paragraph) === 'textWrapping') dropLabelBreak(read[index]!);
    }
  }
}

/**
 * Read a line break that directly follows a label with no suffix (`w:suff
 * w:val="nothing"`) as part of the label's layout, not the paragraph's text:
 * the break `create` writes after the label of a heading level whose label
 * stands on a line of its own (`headingFormats` `labelBreak: "line"`,
 * #1783). The text, its formats and the offsets read against the text (cross-
 * references, footnote references, fields) lose the break, so an edit to the
 * heading text pulls as it does without the break; the paragraph's properties
 * signature records it, so a break removed in Word is still a change pull
 * reports. Bookmark offsets are compared, never read against the text, so
 * they keep their raw offsets: a bookmark moved across the break still
 * differs from the rebuild's. A paragraph with a footnote reference or field
 * at the very start, before the break, is left as read, since `create` never
 * writes one there; pull then reports its text as changed.
 */
function dropLabelBreak(paragraph: PullParagraph): void {
  const atStart = paragraph.crossReferences.some((reference) => reference.offset === 0)
    || paragraph.footnoteReferences.includes(0)
    || paragraph.fieldPositions.some((position) => position.startsWith('0:'));
  if (atStart) return;
  const shift = (offset: number) => offset - 1;
  paragraph.text = paragraph.text.slice(1);
  paragraph.formats = paragraph.formats.slice(1);
  paragraph.properties = `${paragraph.properties}|labelBreak`;
  paragraph.crossReferences = paragraph.crossReferences.map((reference) => ({ ...reference, offset: shift(reference.offset) }));
  paragraph.footnoteReferences = paragraph.footnoteReferences.map(shift);
  paragraph.fieldPositions = paragraph.fieldPositions.map((position) => position.replace(/^(\d+)/u, (offset) => String(shift(Number(offset)))));
}

/**
 * Each equation in the roots, named by its own text and the text of the
 * paragraph that holds it, or the paragraph before when it holds only the
 * equation. `create` writes no equations, and neither paragraph reader reads
 * one, so `pull` refuses them rather than dropping them.
 */
function findEquations(roots: readonly Element[]): string[] {
  const quote = (text: string) => `"${text.length > 60 ? `${text.slice(0, 57)}...` : text}"`;
  // A paragraph's own text: a paragraph nested in it (a text box's) is named on its own.
  const ownText = (element: Element): string => Array.from(element.childNodes).map((node) => {
    if (node.nodeType !== 1) return '';
    const inner = node as Element;
    if (inner.namespaceURI === W && inner.localName === 'p') return '';
    if (inner.namespaceURI === W && inner.localName === 't') return inner.textContent ?? '';
    return ownText(inner);
  }).join('');
  const textOf = (paragraph: Element) => ownText(paragraph).trim();
  const found: string[] = [];
  for (const root of roots) {
    // In document order, so "after" names the nearest paragraph with text before the equation.
    let previous = '';
    const visit = (element: Element, paragraph: Element | null): void => {
      if (element.namespaceURI === M && element.localName === 'oMath') {
        // Wherever it sits: in a paragraph as Word writes it, or at block level, which the schema also allows.
        // An m:oMath inside it is part of this equation, so the walk stops here.
        const math = Array.from(element.getElementsByTagNameNS(M, 't')).map((t) => t.textContent ?? '').join('');
        const text = paragraph ? textOf(paragraph) : '';
        const after = previous ? `after ${quote(previous)}` : 'at the start';
        found.push(`${quote(math)} ${text ? `in the paragraph ${quote(text)}` : `${paragraph ? 'in a paragraph of its own' : 'outside any paragraph'} ${after}`}`);
        return;
      }
      const isParagraph = element.namespaceURI === W && element.localName === 'p';
      for (const node of Array.from(element.childNodes)) if (node.nodeType === 1) visit(node as Element, isParagraph ? element : paragraph);
      if (isParagraph && textOf(element)) previous = textOf(element);
    };
    visit(root, null);
  }
  return found;
}

function countElements(roots: readonly Element[], names: readonly string[], into: Record<string, number>): void {
  for (const root of roots) {
    for (const name of names) {
      const count = root.getElementsByTagNameNS(W, name).length;
      if (count > 0) into[name] = (into[name] ?? 0) + count;
    }
  }
}

/** Formats as runs: `signature*count` for each stretch of equal formatting. */
function runLengths(formats: readonly string[]): string {
  const out: string[] = [];
  for (let index = 0; index < formats.length;) {
    let end = index;
    while (end < formats.length && formats[end] === formats[index]) end += 1;
    out.push(`${formats[index]}*${end - index}`);
    index = end;
  }
  return out.join('/');
}

/** The page setup of a section: size, orientation, margins, columns, vertical alignment, page numbering and line numbers. */
function pageSetupSignature(sectPr: Element): string {
  const parts: string[] = [];
  const size = child(sectPr, 'pgSz');
  parts.push(`size(${attributeSignature(size).replace(/\s*code=\S+/u, '')})`);
  parts.push(`margins(${attributeSignature(child(sectPr, 'pgMar'))})`);
  const cols = child(sectPr, 'cols');
  // Word writes w:cols w:space="720" (one column, the default spacing) on save.
  const columns = cols ? attributeSignature(cols).split(' ').filter((part) => part && part !== 'space=720' && part !== 'num=1').join(' ') : '';
  parts.push(`columns(${[columns, ...(cols ? elementChildren(cols).map((col) => `col(${attributeSignature(col)})`) : [])].filter(Boolean).join(' ')})`);
  const vAlign = child(sectPr, 'vAlign');
  parts.push(`vAlign=${vAlign ? attr(vAlign, 'val') ?? 'top' : 'top'}`);
  const numbering = child(sectPr, 'pgNumType');
  if (numbering && attributeSignature(numbering)) parts.push(`pageNumbers(${attributeSignature(numbering)})`);
  const type = child(sectPr, 'type');
  parts.push(`break=${type ? attr(type, 'val') ?? 'nextPage' : 'nextPage'}`);
  // Every other section property (borders, line numbering, grid, note properties, …), so none is lost unseen. A
  // w:docGrid with the default line pitch and no type is what Word writes for none.
  const grid = child(sectPr, 'docGrid');
  const gridSignature = grid ? attributeSignature(grid).split(' ').filter((part) => part && part !== 'linePitch=360' && part !== 'type=default').join(' ') : '';
  if (gridSignature) parts.push(`docGrid(${gridSignature})`);
  parts.push(...otherProperties(sectPr, ['headerReference', 'footerReference', 'titlePg', 'sectPrChange', 'pgSz', 'pgMar', 'cols', 'vAlign', 'pgNumType', 'lnNumType', 'type', 'docGrid']));
  if (child(sectPr, 'lnNumType')) parts.push(`lineNumbers(${attributeSignature(child(sectPr, 'lnNumType'))})`);
  return parts.join(';');
}

/** The run and paragraph properties of one style or the document defaults, as compared. */
function styleSignature(rPr: Element | undefined, pPr: Element | undefined, basedOn?: string | null, equivalent: readonly string[] = []): string {
  // runFormatSignature reads a run's rPr; wrap the style's rPr the same way.
  const runParts = rPr ? runFormatSignature(wrapRunProperties(rPr)) : '';
  const paragraph = paragraphPropertySignature(pPr).split(';').filter((part) => part && !equivalent.includes(part)).join(';');
  // The property signature reads a distributed w:jc as both; a style create rebuilds would lose the distribution, and
  // every paragraph in or based on the style with it, so a style's distribution is compared on its own.
  const jc = child(pPr, 'jc');
  const distributed = jc !== undefined && attr(jc, 'val') === 'distribute';
  return [`basedOn=${basedOn ?? ''}`, `run(${runParts})`, `paragraph(${paragraph})`, ...(distributed ? ['distribute'] : [])].join(';');
}

/**
 * Paragraph properties a style may gain or lose on a Word save without
 * changing anything: an alignment equal to the one it inherits (`left`
 * where it inherits none), and the outline level a built-in `heading N`
 * style has anyway. A distributed alignment stays apart from `both` (see
 * {@link styleSignature}).
 */
function equivalentStyleParts(style: Element, inheritedAlignment: string | undefined): string[] {
  const parts: string[] = [`jc=${inheritedAlignment ?? 'left'}`];
  const name = child(style, 'name');
  const heading = /^heading ([1-9])$/iu.exec(name ? attr(name, 'val') ?? '' : '');
  if (heading) parts.push(`outlineLvl(val=${Number(heading[1]) - 1})`);
  return parts;
}

/**
 * The `w:style` children {@link profileStyleIdentity} reads (or the
 * signature does), and Word's style-list metadata, which a save may add or
 * change: priority, gallery membership, unhide-when-used, revision IDs and
 * the personal e-mail flags.
 */
const PROFILE_STYLE_READ: ReadonlySet<string> = new Set([
  'name', 'basedOn', 'next', 'link', 'hidden', 'semiHidden', 'locked', 'pPr', 'rPr',
  'uiPriority', 'unhideWhenUsed', 'qFormat', 'rsid', 'personal', 'personalCompose', 'personalReply',
]);

/** The footnote styles docx-core declares; like the house styles, their identity is Word's own. */
const FOOTNOTE_STYLE_IDS: ReadonlySet<string> = new Set(['FootnoteText', 'FootnoteReference']);

/**
 * What a reader can change about a style the style profile names, beyond its
 * properties: its type, its name, its next style (none and itself are the
 * same, since a style without `w:next` continues itself), its linked style,
 * whether it is the default style of its type, and whether it is hidden,
 * semi-hidden or locked. Compared only for
 * styles create does not declare for itself, whose names are the profile's.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 */
function profileStyleIdentity(style: Element, id: string): string {
  const name = child(style, 'name');
  const next = child(style, 'next');
  const nextId = next ? attr(next, 'val') : null;
  const link = child(style, 'link');
  // w:default (ST_OnOff): whether paragraphs with no w:pStyle take this style.
  const isDefault = ['1', 'true', 'on'].includes(attr(style, 'default') ?? '');
  // w:hidden, w:semiHidden and w:locked (ST_OnOff, on when present without w:val): a hidden or semi-hidden style leaves
  // Word's style lists, a locked one cannot be applied, and a rebuild from the profile would clear any of them.
  const flag = (localName: string) => {
    const element = child(style, localName);
    return element !== undefined && !['false', '0', 'off'].includes(attr(element, 'val') ?? '');
  };
  // Any other child but Word's style-list metadata (aliases, autoRedefine and the like) is listed with its attributes.
  const other = elementChildren(style).filter((node) => !PROFILE_STYLE_READ.has(node.localName))
    .map((node) => `${node.localName}(${Array.from(node.attributes).map((attribute) => `${attribute.localName}=${attribute.value}`).sort().join(' ')})`).join(',');
  return `type=${attr(style, 'type') ?? ''};name=${name ? attr(name, 'val') ?? '' : ''};next=${nextId === null || nextId === id ? '' : nextId};link=${link ? attr(link, 'val') ?? '' : ''};default=${isDefault};hidden=${flag('hidden')};semiHidden=${flag('semiHidden')};locked=${flag('locked')};other=${other}`;
}

/** A detached run holding `rPr`, so a style's run properties read like a run's. */
function wrapRunProperties(rPr: Element): Element {
  const run = rPr.ownerDocument!.createElementNS(W, 'w:r');
  run.appendChild(rPr.cloneNode(true));
  return run;
}

/** The creation styles and the document defaults, as signatures, and every paragraph style's alignment. */
function readStyles(xml: string | null): Pick<PullDocx, 'styles' | 'documentDefaults' | 'styleAlignments'> {
  if (!xml) return { styles: {}, documentDefaults: null, styleAlignments: {} };
  const document = parseXml(xml);
  // Keyed by XML style IDs, so no inherited key (`__proto__`) may swallow one.
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  const own = new Map<string, { alignment?: string; basedOn?: string }>();
  for (const style of Array.from(document.getElementsByTagNameNS(W, 'style'))) {
    if (attr(style, 'type') !== 'paragraph') continue;
    const basedOn = child(style, 'basedOn');
    const alignment = alignmentOf(child(style, 'pPr'));
    own.set(attr(style, 'styleId') ?? '', { ...(alignment ? { alignment } : {}), ...(basedOn && attr(basedOn, 'val') ? { basedOn: attr(basedOn, 'val')! } : {}) });
  }
  const styleAlignments: Record<string, string | undefined> = {};
  for (const id of own.keys()) {
    let at: string | undefined = id;
    const visited = new Set<string>();
    while (at !== undefined && !visited.has(at)) {
      visited.add(at);
      const entry = own.get(at);
      if (entry?.alignment) {
        styleAlignments[id] = entry.alignment;
        break;
      }
      at = entry?.basedOn;
    }
  }
  const defaults = document.getElementsByTagNameNS(W, 'docDefaults').item(0) ?? undefined;
  const documentDefaults = defaults
    ? styleSignature(child(child(defaults, 'rPrDefault'), 'rPr'), child(child(defaults, 'pPrDefault'), 'pPr'))
    : null;
  // Every style, of every type: pull compares those the build defines, so a change to any of them (Normal, which the
  // creation styles inherit, a character or table style) is seen. Styles Word adds on save are not in the build.
  for (const style of Array.from(document.getElementsByTagNameNS(W, 'style'))) {
    const id = attr(style, 'styleId') ?? '';
    const basedOn = child(style, 'basedOn');
    const parent = basedOn ? attr(basedOn, 'val') : null;
    const signature = styleSignature(child(style, 'rPr'), child(style, 'pPr'), parent, equivalentStyleParts(style, parent ? styleAlignments[parent] : undefined));
    const read = HOUSE_PARAGRAPH_STYLE_IDS.has(id) || FOOTNOTE_STYLE_IDS.has(id) ? signature : `${signature};${profileStyleIdentity(style, id)}`;
    // A second definition with the same ID (create writes one per ID) is kept in the signature, so it reads as a change.
    out[id] = Object.hasOwn(out, id) ? `${out[id]} | ${read}` : read;
  }
  return { styles: out, documentDefaults, styleAlignments };
}

/**
 * Read a DOCX the way `pull` compares it with the build it came from: body
 * paragraphs with their formatting, each section's headers, footers and
 * first-page slots, page setup, footnotes, styles, and the content `create`
 * cannot express (tracked changes, comments, drawings and the like).
 */
export async function readPullDocx(buffer: Buffer): Promise<PullDocx> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
    // JSZip drops `..` segments, so a crafted `../word/document.xml` loads
    // under the real body's name; refuse unsafe or duplicate entry names.
    assertSafeZipEntryNames(buffer, Object.keys(zip.files));
  } catch (error) {
    throw new DocxMarkdocError('PULL_UNREADABLE_DOCX', `The DOCX cannot be opened: ${error instanceof Error ? error.message : String(error)}.`);
  }
  const readOptional = async (part: string): Promise<string | null> => (zip.file(part) ? zip.file(part)!.async('string') : null);
  const read = async (part: string): Promise<string> => {
    const xml = await readOptional(part);
    if (xml === null) throw new DocxMarkdocError('PULL_UNREADABLE_DOCX', `The DOCX has no ${part}.`);
    return xml;
  };
  const document = parseXml(await read('word/document.xml'));
  const body = document.getElementsByTagNameNS(W, 'body').item(0);
  if (!body) throw new DocxMarkdocError('PULL_UNREADABLE_DOCX', 'The DOCX has no w:body.');
  const bodyElements: Element[] = [];
  const tableElements: Element[] = [];
  const paragraphs = readBlocks(body, [], false, bodyElements, tableElements);
  const stylesXml = await readOptional('word/styles.xml');
  const defaultStyle = defaultTableStyleBorders(stylesXml);
  const tables = tableElements.map((table) => tableSignature(table, defaultStyle));
  const numberingXml = await readOptional('word/numbering.xml');
  labelParagraphs(bodyElements, paragraphs, readNumbering(numberingXml), {
    styles: parseStylesXml(stylesXml === null ? null : parseXml(stylesXml)),
    numbering: parseNumberingXml(numberingXml === null ? null : parseXml(numberingXml)),
  });

  const relsXml = await readOptional('word/_rels/document.xml.rels');
  const targets = new Map(relsXml === null ? [] : Array.from(parseXml(relsXml).getElementsByTagName('Relationship'))
    .map((rel) => [rel.getAttribute('Id') ?? '', rel.getAttribute('Target') ?? '']));
  const partPath = (target: string) => `word/${target.replace(/^\//u, '').replace(/^word\//u, '')}`;
  const storyRoots: Element[] = [];
  const storyCache = new Map<string, PullParagraph[]>();
  const story = async (sectPr: Element, kind: 'header' | 'footer', type: 'default' | 'first'): Promise<PullStory> => {
    const reference = elementChildren(sectPr).find((node) => isW(node, `${kind}Reference`) && attr(node, 'type') === type);
    if (!reference) return null;
    const target = targets.get(reference.getAttributeNS(R, 'id') || reference.getAttribute('r:id') || '');
    if (!target) throw new DocxMarkdocError('PULL_UNREADABLE_DOCX', `A ${kind} reference does not resolve.`);
    const cached = storyCache.get(target);
    if (cached) return cached;
    const root = parseXml(await read(partPath(target))).documentElement!;
    storyRoots.push(root);
    const lines = readBlocks(root, []);
    storyCache.set(target, lines);
    return lines;
  };
  const headers: PullStory[] = [];
  const footers: PullStory[] = [];
  const firstPage: PullDocx['firstPage'] = [];
  const pageSetup: string[] = [];
  let evenPageStories = 0;
  for (const sectPr of Array.from(document.getElementsByTagNameNS(W, 'sectPr'))) {
    // A sectPr inside w:sectPrChange is a tracked change, refused separately.
    if (sectPr.parentNode && isW(sectPr.parentNode, 'sectPrChange')) continue;
    evenPageStories += elementChildren(sectPr).filter((node) => (isW(node, 'headerReference') || isW(node, 'footerReference')) && attr(node, 'type') === 'even').length;
    headers.push(await story(sectPr, 'header', 'default'));
    footers.push(await story(sectPr, 'footer', 'default'));
    firstPage.push(on(child(sectPr, 'titlePg')) ? { header: await story(sectPr, 'header', 'first'), footer: await story(sectPr, 'footer', 'first') } : null);
    pageSetup.push(pageSetupSignature(sectPr));
  }

  const footnotesXml = await readOptional('word/footnotes.xml');
  const notes = new Map<string, Element>();
  if (footnotesXml) {
    const root = parseXml(footnotesXml).documentElement!;
    storyRoots.push(root);
    for (const note of Array.from(root.getElementsByTagNameNS(W, 'footnote'))) notes.set(attr(note, 'id') ?? '', note);
  }
  const noteParagraphs: PullParagraph[] = [];
  const notesRead: PullParagraph[][] = [];
  const footnotes = Array.from(body.getElementsByTagNameNS(W, 'footnoteReference')).map((reference) => {
    const note = notes.get(attr(reference, 'id') ?? '');
    // A note's paragraphs with their run formatting and properties, so a formatting edit in a note is seen too.
    // Its fields too, each with where it reads: a cross-reference retargeted or moved keeps the note's text.
    const read = note ? readBlocks(note, []) : [];
    noteParagraphs.push(...read);
    notesRead.push(read);
    // What follows its number too, by its markup: a tab typed as text reads the same as a w:tab but is not one.
    return [...(note ? [`separator=${footnoteNumberSeparator(note)}`] : []), ...read.map((paragraph) => `${paragraph.text}|${paragraph.properties}|${runLengths(paragraph.formats)}|${fieldPlacement(paragraph)}`)];
  });
  const storyParagraphs = [...headers, ...footers, ...firstPage.flatMap((slots) => (slots ? [slots.header, slots.footer] : []))].flatMap((story) => story ?? []);
  const referenceTargets = [...new Set([...paragraphs, ...noteParagraphs, ...storyParagraphs]
    .flatMap((paragraph) => paragraph.crossReferences.map((reference) => reference.instruction.split(' ')[1] ?? '')))].filter(Boolean).sort();

  // Tracked changes are refused wherever they are: every header, footer and note part the document relates,
  // read or not (an even-page header is not), and the numbering definitions.
  const scanned = new Set<string>();
  const trackedRoots: Element[] = [body];
  const relatedParts = relsXml === null ? [] : Array.from(parseXml(relsXml).getElementsByTagName('Relationship'))
    .filter((rel) => /\/(header|footer|footnotes|endnotes|comments|numbering)$/u.test(rel.getAttribute('Type') ?? '') && rel.getAttribute('TargetMode') !== 'External')
    .map((rel) => partPath(rel.getAttribute('Target') ?? ''));
  for (const part of relatedParts) {
    if (scanned.has(part)) continue;
    scanned.add(part);
    const xml = await readOptional(part);
    if (xml !== null) trackedRoots.push(parseXml(xml).documentElement!);
  }
  const trackedChanges: Record<string, number> = {};
  countElements(trackedRoots, TRACKED_CHANGE_ELEMENTS, trackedChanges);
  const settingsXml = await readOptional('word/settings.xml');
  const settingsRoot = settingsXml === null ? undefined : parseXml(settingsXml).documentElement!;
  const evenAndOddHeaders = on(child(settingsRoot, 'evenAndOddHeaders'));
  const unsupported: Record<string, number> = {};
  // A content control in a header or footer is how Word wraps an inserted page number: its text is read, and the
  // wrapper carries nothing create expresses, so only the body's count.
  countElements([body], UNSUPPORTED_ELEMENTS, unsupported);
  countElements(storyRoots, UNSUPPORTED_ELEMENTS.filter((name) => name !== 'sdt' && name !== 'customXml'), unsupported);
  // Every related header, footer and note part, as for tracked changes: an inactive first-page header is not read but still saved.
  const equations = findEquations(trackedRoots);
  const commentsXml = await readOptional('word/comments.xml');
  const comments = body.getElementsByTagNameNS(W, 'commentRangeStart').length
    + body.getElementsByTagNameNS(W, 'commentReference').length
    + (commentsXml ? parseXml(commentsXml).getElementsByTagNameNS(W, 'comment').length : 0);

  return {
    paragraphs,
    headers,
    footers,
    firstPage,
    pageSetup,
    trackedChanges,
    comments,
    unsupported,
    equations,
    footnotes,
    noteParagraphs: notesRead,
    referenceTargets,
    ...readStyles(stylesXml),
    tables,
    evenPageStories,
    evenAndOddHeaders,
    settings: settingsSignature(settingsRoot),
    properties: corePropertiesSignature(await readOptional('docProps/core.xml')),
  };
}
