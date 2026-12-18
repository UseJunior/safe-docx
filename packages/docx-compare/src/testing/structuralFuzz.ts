/**
 * Structural fuzzer model for comparison property tests.
 *
 * A small document model (paragraphs of formatted runs, list paragraphs,
 * complete fields, footnotes, tables with horizontal and vertical merges,
 * Unicode text, and pre-existing tracked revisions by several authors,
 * including the comparison's own author at the comparison's own timestamp),
 * fast-check arbitraries for it, edit operations that derive a revised
 * document (text edits, formatting toggles, inserts, deletes, moves, cell and
 * row edits, list-level and note edits), and a renderer to a complete .docx
 * package. Production-hardening plan item 0.6.
 */

import fc from 'fast-check';
import JSZip from 'jszip';
import { completeField } from './ooxml-fixtures.js';

export const FUZZ_AUTHOR = 'Fuzz';
export const FUZZ_DATE = new Date('2026-01-02T03:04:05Z');
const FUZZ_DATE_ATTR = '2026-01-02T03:04:05Z';
const PRIOR_AUTHORS = ['Alice', 'Bob', FUZZ_AUTHOR] as const;
const PRIOR_DATES = ['2025-06-01T00:00:00Z', FUZZ_DATE_ATTR] as const;

export interface PriorRevision {
  kind: 'ins' | 'del';
  author: (typeof PRIOR_AUTHORS)[number];
  date: (typeof PRIOR_DATES)[number];
}

export interface FuzzRun {
  text: string;
  bold: boolean;
  italic: boolean;
  prior?: PriorRevision;
}

export interface FuzzParagraph {
  kind: 'p';
  runs: FuzzRun[];
  /** List level (numId 1), when the paragraph is a list item. */
  listLevel?: 0 | 1;
  field?: 'PAGE' | 'NUMPAGES';
  /** Footnote text, referenced at the end of the paragraph. */
  note?: string;
}

export interface FuzzCell {
  text: string;
  span: 1 | 2;
}

export interface FuzzTable {
  kind: 'table';
  columns: number;
  rows: FuzzCell[][];
  /** Merge the first column vertically across all rows. */
  verticalMergeFirstColumn: boolean;
}

export type FuzzBlock = FuzzParagraph | FuzzTable;

export interface FuzzDocument {
  blocks: FuzzBlock[];
}

// ---------------------------------------------------------------- arbitraries

const WORDS = [
  'the', 'Buyer', 'shall', 'pay', 'Seller', '$1,000', 'within', '30', 'days', '(a)', 'Section', '2.1;',
  '合同', '条款', '甲方', 'عقد', 'البائع', 'חוזה', '📄', '👍🏽', 'café', 'cafe\u0301', 'naïve', '—', '“quoted”',
] as const;

export const fuzzText = (maxWords = 5): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: maxWords }).map((words) => words.join(' '));

const priorArb: fc.Arbitrary<PriorRevision | undefined> = fc.option(
  fc.record({
    kind: fc.constantFrom('ins' as const, 'del' as const),
    author: fc.constantFrom(...PRIOR_AUTHORS),
    date: fc.constantFrom(...PRIOR_DATES),
  }),
  { freq: 5, nil: undefined },
);

const runArb = (withPrior: boolean): fc.Arbitrary<FuzzRun> =>
  fc.record({
    text: fuzzText(4),
    bold: fc.boolean(),
    italic: fc.boolean(),
    prior: withPrior ? priorArb : fc.constant(undefined),
  });

/** A paragraph keeps at least one run that no prior revision wraps. */
const paragraphArb = (withPrior: boolean): fc.Arbitrary<FuzzParagraph> =>
  fc
    .record({
      kind: fc.constant('p' as const),
      runs: fc.array(runArb(withPrior), { minLength: 1, maxLength: 3 }),
      listLevel: fc.option(fc.constantFrom(0 as const, 1 as const), { freq: 4, nil: undefined }),
      field: fc.option(fc.constantFrom('PAGE' as const, 'NUMPAGES' as const), { freq: 6, nil: undefined }),
      note: fc.option(fuzzText(4), { freq: 6, nil: undefined }),
    })
    .map((paragraph) => ({
      ...paragraph,
      runs: paragraph.runs.some((run) => !run.prior)
        ? paragraph.runs
        : [{ ...paragraph.runs[0]!, prior: undefined }, ...paragraph.runs.slice(1)],
    }))
    .map(stripUndefined);

const cellArb: fc.Arbitrary<FuzzCell> = fc.record({ text: fuzzText(3), span: fc.constant(1 as const) });

const tableArb: fc.Arbitrary<FuzzTable> = fc
  .record({
    columns: fc.integer({ min: 1, max: 3 }),
    rowCount: fc.integer({ min: 1, max: 3 }),
    merge: fc.constantFrom('none' as const, 'horizontal' as const, 'vertical' as const),
    texts: fc.array(cellArb, { minLength: 9, maxLength: 9 }),
  })
  .map(({ columns, rowCount, merge, texts }) => {
    const rows: FuzzCell[][] = [];
    let next = 0;
    for (let r = 0; r < rowCount; r += 1) {
      const row: FuzzCell[] = [];
      let used = 0;
      if (merge === 'horizontal' && columns >= 2 && r === 0) {
        row.push({ text: texts[next++ % texts.length]!.text, span: 2 });
        used = 2;
      }
      while (used < columns) {
        row.push({ text: texts[next++ % texts.length]!.text, span: 1 });
        used += 1;
      }
      rows.push(row);
    }
    return { kind: 'table' as const, columns, rows, verticalMergeFirstColumn: merge === 'vertical' && rowCount >= 2 };
  });

export const fuzzDocument = (options: { maxBlocks?: number; withPrior?: boolean } = {}): fc.Arbitrary<FuzzDocument> =>
  fc
    .array(
      fc.oneof({ weight: 4, arbitrary: paragraphArb(options.withPrior ?? true) }, { weight: 1, arbitrary: tableArb }),
      { minLength: 1, maxLength: options.maxBlocks ?? 6 },
    )
    .map((blocks) => ({ blocks }));

// ------------------------------------------------------------------- edits

export type FuzzEdit =
  | { op: 'editText'; block: number; run: number; text: string }
  | { op: 'toggleBold'; block: number; run: number }
  | { op: 'insert'; at: number; block: FuzzBlock }
  | { op: 'delete'; block: number }
  | { op: 'move'; block: number; to: number }
  | { op: 'editCell'; block: number; cell: number; text: string }
  | { op: 'addRow'; block: number }
  | { op: 'deleteRow'; block: number }
  | { op: 'listLevel'; block: number }
  | { op: 'editNote'; block: number; text: string };

export const fuzzEdits = (maxEdits = 4): fc.Arbitrary<FuzzEdit[]> =>
  fc.array(
    fc.oneof(
      fc.record({ op: fc.constant('editText' as const), block: fc.nat(), run: fc.nat(), text: fuzzText(4) }),
      fc.record({ op: fc.constant('toggleBold' as const), block: fc.nat(), run: fc.nat() }),
      fc.record({
        op: fc.constant('insert' as const),
        at: fc.nat(),
        block: fc.oneof({ weight: 4, arbitrary: paragraphArb(false) }, { weight: 1, arbitrary: tableArb }),
      }),
      fc.record({ op: fc.constant('delete' as const), block: fc.nat() }),
      fc.record({ op: fc.constant('move' as const), block: fc.nat(), to: fc.nat() }),
      fc.record({ op: fc.constant('editCell' as const), block: fc.nat(), cell: fc.nat(), text: fuzzText(3) }),
      fc.record({ op: fc.constant('addRow' as const), block: fc.nat() }),
      fc.record({ op: fc.constant('deleteRow' as const), block: fc.nat() }),
      fc.record({ op: fc.constant('listLevel' as const), block: fc.nat() }),
      fc.record({ op: fc.constant('editNote' as const), block: fc.nat(), text: fuzzText(4) }),
    ),
    { minLength: 1, maxLength: maxEdits },
  );

/**
 * Apply edits to a copy of the document. Indices wrap modulo the current
 * sizes; an edit that does not apply to the block it lands on is a no-op.
 * A document keeps at least one block.
 */
export function applyEdits(document: FuzzDocument, edits: readonly FuzzEdit[]): FuzzDocument {
  const blocks: FuzzBlock[] = structuredClone(document.blocks);
  for (const edit of edits) {
    if (edit.op === 'insert') {
      blocks.splice(edit.at % (blocks.length + 1), 0, structuredClone(edit.block));
      continue;
    }
    if (blocks.length === 0) continue;
    const index = edit.block % blocks.length;
    const block = blocks[index]!;
    switch (edit.op) {
      case 'delete':
        if (blocks.length > 1) blocks.splice(index, 1);
        break;
      case 'move': {
        const [moved] = blocks.splice(index, 1);
        blocks.splice(edit.to % (blocks.length + 1), 0, moved!);
        break;
      }
      case 'editText':
      case 'toggleBold': {
        if (block.kind !== 'p') break;
        const run = block.runs[edit.run % block.runs.length]!;
        if (edit.op === 'editText') run.text = edit.text;
        else run.bold = !run.bold;
        break;
      }
      case 'editCell': {
        if (block.kind !== 'table') break;
        const cells = block.rows.flat().filter((_, i) => !isContinuationCell(block, i));
        cells[edit.cell % cells.length]!.text = edit.text;
        break;
      }
      case 'addRow':
        if (block.kind === 'table') {
          block.rows.push(Array.from({ length: block.columns }, (_, i) => ({ text: `row ${block.rows.length} ${i}`, span: 1 as const })));
        }
        break;
      case 'deleteRow':
        if (block.kind === 'table' && block.rows.length > 1) block.rows.pop();
        break;
      case 'listLevel':
        if (block.kind === 'p') block.listLevel = block.listLevel === undefined ? 0 : block.listLevel === 0 ? 1 : undefined;
        if (block.kind === 'p' && block.listLevel === undefined) delete block.listLevel;
        break;
      case 'editNote':
        if (block.kind === 'p' && block.note !== undefined) block.note = edit.text;
        break;
    }
  }
  return { blocks: blocks.length > 0 ? blocks : structuredClone(document.blocks) };
}

function isContinuationCell(table: FuzzTable, flatIndex: number): boolean {
  if (!table.verticalMergeFirstColumn) return false;
  let offset = 0;
  for (let r = 0; r < table.rows.length; r += 1) {
    if (flatIndex === offset) return r > 0;
    offset += table.rows[r]!.length;
  }
  return false;
}

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

// ----------------------------------------------------------------- render

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

class RenderState {
  revisionId = 1;
  notes: string[] = [];
}

function renderRun(run: FuzzRun, state: RenderState): string {
  const props = `${run.bold ? '<w:b/>' : ''}${run.italic ? '<w:i/>' : ''}`;
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : '';
  const deleted = run.prior?.kind === 'del';
  const textElement = deleted ? 'w:delText' : 'w:t';
  const body = `<w:r>${rPr}<${textElement} xml:space="preserve">${escapeText(run.text)}</${textElement}></w:r>`;
  if (!run.prior) return body;
  const tag = run.prior.kind === 'ins' ? 'w:ins' : 'w:del';
  return `<${tag} w:id="${state.revisionId++}" w:author="${run.prior.author}" w:date="${run.prior.date}">${body}</${tag}>`;
}

function renderParagraph(paragraph: FuzzParagraph, state: RenderState): string {
  const pPr = paragraph.listLevel === undefined
    ? ''
    : `<w:pPr><w:numPr><w:ilvl w:val="${paragraph.listLevel}"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
  let content = paragraph.runs.map((run) => renderRun(run, state)).join('');
  if (paragraph.field) content += completeField(` ${paragraph.field} `, paragraph.field === 'PAGE' ? '1' : '3');
  if (paragraph.note !== undefined) {
    state.notes.push(paragraph.note);
    content += `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${state.notes.length}"/></w:r>`;
  }
  return `<w:p>${pPr}${content}</w:p>`;
}

function renderTable(table: FuzzTable): string {
  const grid = Array.from({ length: table.columns }, () => '<w:gridCol w:w="2000"/>').join('');
  const rows = table.rows.map((row, r) => {
    const cells = row.map((cell, c) => {
      const span = cell.span === 2 ? '<w:gridSpan w:val="2"/>' : '';
      const vMerge = table.verticalMergeFirstColumn && c === 0
        ? (r === 0 ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>')
        : '';
      const text = table.verticalMergeFirstColumn && c === 0 && r > 0 ? '' : cell.text;
      const runs = text ? `<w:r><w:t xml:space="preserve">${escapeText(text)}</w:t></w:r>` : '';
      return `<w:tc><w:tcPr><w:tcW w:w="${2000 * cell.span}" w:type="dxa"/>${span}${vMerge}</w:tcPr><w:p>${runs}</w:p></w:tc>`;
    });
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows.join('')}</w:tbl>`;
}

const NUMBERING_XML =
  `${XML_HEADER}<w:numbering xmlns:w="${W_NS}">` +
  '<w:abstractNum w:abstractNumId="0">' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/></w:lvl>' +
  '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2)"/><w:lvlJc w:val="left"/></w:lvl>' +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

function footnotesXml(notes: readonly string[]): string {
  const separators =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  const bodies = notes.map((note, i) =>
    `<w:footnote w:id="${i + 1}"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>` +
    `<w:r><w:t xml:space="preserve"> ${escapeText(note)}</w:t></w:r></w:p></w:footnote>`);
  return `${XML_HEADER}<w:footnotes xmlns:w="${W_NS}">${separators}${bodies.join('')}</w:footnotes>`;
}

/** The main story XML of a model, with its footnote texts in reference order. */
export function renderDocumentXml(
  document: FuzzDocument,
  rawBodyXml?: string,
): { documentXml: string; notes: string[] } {
  const state = new RenderState();
  // Word never saves two tables back to back: it keeps an empty paragraph
  // between them (adjacent w:tbl elements display as one table). The renderer
  // does the same; adjacent tables are pinned as their own regression case.
  const body = document.blocks
    .map((block, i) => {
      if (block.kind === 'p') return renderParagraph(block, state);
      const separator = document.blocks[i - 1]?.kind === 'table' ? '<w:p/>' : '';
      return separator + renderTable(block);
    })
    .join('') + (rawBodyXml ?? '');
  // Word also never ends a body with a table: the final paragraph mark cannot
  // be deleted, so a table is always followed by a paragraph.
  const trailing = rawBodyXml === undefined && document.blocks.at(-1)?.kind === 'table' ? '<w:p/>' : '';
  const documentXml =
    `${XML_HEADER}<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${body}${trailing}` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';
  return { documentXml, notes: state.notes };
}

/**
 * A complete .docx package for a model (fixed zip entry dates). `rawBodyXml`
 * is appended to the rendered body as is, for pinned shapes the model
 * deliberately does not generate.
 */
export async function renderFuzzDocx(document: FuzzDocument, rawBodyXml?: string): Promise<Buffer> {
  const { documentXml, notes } = renderDocumentXml(document, rawBodyXml);
  const hasNotes = notes.length > 0;
  const zip = new JSZip();
  const date = new Date('2020-01-01T00:00:00Z');
  const add = (path: string, content: string) => zip.file(path, content, { date });
  add('[Content_Types].xml',
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
    (hasNotes ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : '') +
    '</Types>');
  add('_rels/.rels',
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>');
  add('word/_rels/document.xml.rels',
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
    (hasNotes ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>' : '') +
    '</Relationships>');
  add('word/document.xml', documentXml);
  add('word/numbering.xml', NUMBERING_XML);
  if (hasNotes) add('word/footnotes.xml', footnotesXml(notes));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
