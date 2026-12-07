import JSZip from 'jszip';
import { OOXML, parseXml } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import { PAGE_FIELD_TOKEN, type FirstPageProjection, type FooterProjection, type FootnoteReferencePosition } from './lower.js';

const W = OOXML.W_NS;
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** What a created DOCX reads back as, independent of how it was produced. */
export type CreationReadback = {
  /** Body paragraphs in document order, table-cell paragraphs included. */
  paragraphs: string[];
  /** Parallel to `paragraphs`: whether each paragraph sits in a table cell. */
  inTableCell: boolean[];
  /** Parallel to `paragraphs`: each paragraph's direct `w:jc` and `w:ind` as a token ({@link paragraphLayoutReadback}), or null without either. */
  layouts: Array<string | null>;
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
  /** Every body REF field (a cross-reference), in document order: its paragraph, offset, cached result and instruction. Absent when there are none. */
  crossReferences?: CrossReferenceSite[];
  /** Every REF field in the notes, note by note in reference order; `paragraph` counts within its note. Absent when there are none. */
  footnoteCrossReferences?: Array<CrossReferenceSite & { note: number }>;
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
};

/**
 * A table of contents as the DOCX holds it: the TOC field's instruction and
 * the text of each paragraph of its cached result, with each paragraph's
 * style; and every TC entry of the body in document order, its text and
 * level read from its instruction.
 */
export type TableOfContentsReadback = {
  instruction?: string;
  entries: Array<{ text: string; style: string | null }>;
  tcEntries: Array<{ text: string; level: number }>;
};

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
  const stack: Array<{ instruction: string; toc: boolean }> = [];
  let inToc = false;
  let found = false;
  for (const paragraph of Array.from(body.getElementsByTagNameNS(W, 'p'))) {
    const startedIn = inToc;
    let tocHere = startedIn;
    for (const node of Array.from(paragraph.getElementsByTagNameNS(W, '*'))) {
      if (node.localName === 'instrText' && stack.length > 0) stack.at(-1)!.instruction += node.textContent ?? '';
      if (node.localName !== 'fldChar') continue;
      const type = node.getAttributeNS(W, 'fldCharType') || node.getAttribute('w:fldCharType');
      if (type === 'begin') stack.push({ instruction: '', toc: false });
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
          out.tcEntries.push(tc ? { text: tc[1]!, level: Number(tc[2]) } : { text: field.instruction, level: 0 });
        }
      }
    }
    if (tocHere) {
      const pPr = elementChildren(paragraph).find((child) => isW(child, 'pPr'));
      const style = pPr ? elementChildren(pPr).find((child) => isW(child, 'pStyle')) : undefined;
      out.entries.push({ text: paragraphReadbackText(paragraph), style: style ? style.getAttributeNS(W, 'val') || style.getAttribute('w:val') : null });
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
  onCrossReference?: (offset: number, text: string, instruction: string) => void,
  onBookmark?: (name: string, id: string, offset: number) => void,
  onBookmarkEnd?: (id: string, offset: number) => void,
  onRunText?: (start: number, end: number, run: Element | null, fieldRuns?: readonly Element[]) => void,
  onField?: (offset: number, instruction: string) => void,
  onComment?: (kind: 'start' | 'end' | 'reference', id: string, offset: number) => void,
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
            onField?.(text.length, field.instruction);
            field = null;
          } else if (type === 'separate' && field) field.inResult = true;
          else if (type === 'end' && field) {
            const name = fieldName(field.instruction);
            onField?.(text.length, field.instruction);
            // A TC entry shows nothing: it only feeds a table of contents.
            if (name === 'TC') {
              field = null;
              break;
            }
            if (name === 'REF') onCrossReference?.(text.length, field.result, field.instruction);
            const runs = field.runs;
            append(name === 'PAGE' ? PAGE_FIELD_TOKEN : name === 'REF' ? field.result : `<${name}>`, run, runs);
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
          onField?.(text.length, instruction);
          if (name === 'REF') onCrossReference?.(text.length, result, instruction);
          append(name === 'PAGE' ? PAGE_FIELD_TOKEN : name === 'REF' ? result : `<${name}>`, runs[0] ?? null, runs);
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
          if (!field) append('\n');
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
          onComment?.(child.localName === 'commentRangeStart' ? 'start' : child.localName === 'commentRangeEnd' ? 'end' : 'reference', child.getAttributeNS(W, 'id') || child.getAttribute('w:id') || '', text.length);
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
 * A paragraph's direct alignment and indents, read from its own `w:pPr`
 * (style formatting is not included): `jc=<val>`, then `ind.<attribute>=<value>`
 * for every attribute of `w:ind`, then `keepNext` and `keepLines` when on,
 * such as `jc=left ind.left=720 ind.hanging=720 keepNext`. Null when the paragraph has none.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.15
 */
export function paragraphLayoutReadback(paragraph: Element): string | null {
  const pPr = elementChildren(paragraph).find((child) => isW(child, 'pPr'));
  if (!pPr) return null;
  const parts: string[] = [];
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
  // On/off properties: present and not switched off (ST_OnOff), as Word reads them.
  for (const name of ['keepNext', 'keepLines']) {
    const element = elementChildren(pPr).find((child) => isW(child, name));
    const value = element ? element.getAttributeNS(W, 'val') || element.getAttribute('w:val') || '' : undefined;
    if (value !== undefined && !['false', '0', 'off'].includes(value)) parts.push(name);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

type FootnoteReferenceSite = FootnoteReferencePosition & { id: string };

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
): void {
  for (const child of elementChildren(container)) {
    if (isW(child, 'p')) {
      const paragraph = out.length;
      const opened = new Map<string, { site: BookmarkSite; start: number }>();
      const closed: Array<{ site: BookmarkSite; start: number; end: number }> = [];
      const text = paragraphReadbackText(
        child,
        (offset, id) => references.push({ paragraph, offset, id }),
        (offset, result, instruction) => crossReferences.push({ paragraph, offset, text: result, instruction }),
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
        undefined,
        undefined,
        (kind, id, offset) => comments.push({ kind, id, paragraph, offset }),
      );
      for (const { site, start, end } of closed) site.text = text.slice(start, end);
      out.push(text);
      cells.push(inCell);
      layouts.push(paragraphLayoutReadback(child));
    } else if (isW(child, 'tbl')) {
      for (const row of elementChildren(child).filter((node) => isW(node, 'tr'))) {
        for (const cell of elementChildren(row).filter((node) => isW(node, 'tc'))) blockParagraphs(cell, out, cells, true, references, crossReferences, bookmarks, layouts, comments);
      }
    }
  }
}

/** A comment range marker or reference met in the body: which, whose, and where. */
type CommentSite = { kind: 'start' | 'end' | 'reference'; id: string; paragraph: number; offset: number };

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
    return { id, start, end, text, referenced: reference !== null, reference, body: bodies.get(id)! };
  });
}

/** The note each reference names, read from word/footnotes.xml. */
async function readFootnotes(
  read: (path: string) => Promise<string>,
  hasPart: boolean,
  references: readonly FootnoteReferenceSite[],
  crossReferences: Array<CrossReferenceSite & { note: number }> = [],
): Promise<string[][]> {
  if (references.length === 0) return [];
  if (!hasPart) throw new DocxMarkdocError('CREATION_READBACK_FAILED', 'The document references footnotes but has no word/footnotes.xml.');
  const notes = new Map<string, Element>();
  for (const note of Array.from(parseXml(await read('word/footnotes.xml')).getElementsByTagNameNS(W, 'footnote'))) {
    notes.set(note.getAttributeNS(W, 'id') || note.getAttribute('w:id') || '', note);
  }
  return references.map(({ id }, index) => {
    const note = notes.get(id);
    if (!note) throw new DocxMarkdocError('CREATION_READBACK_FAILED', `Footnote reference ${id} does not resolve.`);
    const lines: string[] = [];
    const sites: CrossReferenceSite[] = [];
    blockParagraphs(note, lines, [], false, [], sites);
    crossReferences.push(...sites.map((site) => ({ ...site, note: index + 1 })));
    return lines;
  });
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
  const commentSites: CommentSite[] = [];
  blockParagraphs(body, paragraphs, inTableCell, false, references, crossReferences, bookmarks, layouts, commentSites);
  const comments = await readComments(read, zip.file('word/comments.xml') !== null, commentSites, paragraphs);
  const tableOfContents = readTableOfContents(body);
  const footnoteCrossReferences: Array<CrossReferenceSite & { note: number }> = [];
  const footnotes = await readFootnotes(read, zip.file('word/footnotes.xml') !== null, references, footnoteCrossReferences);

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
    ...(crossReferences.length ? { crossReferences } : {}),
    ...(footnoteCrossReferences.length ? { footnoteCrossReferences } : {}),
    ...(bookmarks.length ? { bookmarks } : {}),
    pageNumbering,
    ...(tableOfContents ? { tableOfContents } : {}),
    comments,
  };
}
