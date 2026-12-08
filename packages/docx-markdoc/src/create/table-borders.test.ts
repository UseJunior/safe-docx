import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { defaultPdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-table-borders';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1197 borders on created tables',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.4.38' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EDGES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const;

/** A two-party notice table with a header row, and the same table with `borders` set. */
function noticeTable(borders?: string): string {
  return [
    '# Notice Addresses',
    '',
    `{% table widths="40,60"${borders === undefined ? '' : ` borders="${borders}"`} %}`,
    '* Party',
    '* Address',
    '---',
    '* Acme Manufacturing, Inc.',
    '* Attention: Jane Doe',
    '---',
    '* Northeast Logistics LLC',
    '* Attention: John Smith',
    '{% /table %}',
    '',
    'Notices are effective on receipt.',
  ].join('\n');
}

/** Two signature blocks side by side, one cell per party, with a party name long enough to wrap in its column. */
const SIGNATURE_TABLE = [
  '# Stock Purchase Agreement',
  '',
  'IN WITNESS WHEREOF, the parties have executed this Agreement as of the date first written above.',
  '',
  '{% table borders="none" %}',
  '---',
  '* BUYER:\\',
  '  ACME MANUFACTURING, INC.\\',
  '  \\',
  '  By: ______________________________\\',
  '  Name: Jane Doe\\',
  '  Title: Chief Executive Officer',
  '* SELLER:\\',
  '  NORTHEAST LOGISTICS LLC, a Delaware limited liability company\\',
  '  \\',
  '  By: ______________________________\\',
  '  Name: John Smith\\',
  '  Title: Manager',
  '{% /table %}',
  '',
].join('\n');

async function documentXml(docx: Buffer): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
}

/** Each `w:tblBorders` edge of the first table as `val/sz/color`, in document order. */
async function tableEdges(docx: Buffer): Promise<Record<string, string>> {
  const document = await documentXml(docx);
  const borders = document.getElementsByTagNameNS(W, 'tblBorders').item(0)!;
  expect(borders).toBeTruthy();
  const edges = Array.from(borders.childNodes).filter((node): node is Element => node.nodeType === 1);
  // The edges follow the CT_TblBorders sequence.
  expect(edges.map((edge) => edge.localName)).toEqual([...EDGES]);
  return Object.fromEntries(edges.map((edge) => [edge.localName, `${edge.getAttributeNS(W, 'val')}/${edge.getAttributeNS(W, 'sz')}/${edge.getAttributeNS(W, 'color')}`]));
}

async function expectCode(source: string, code: string, text?: RegExp): Promise<void> {
  const error = await createDocumentFromMarkdoc(source).then(() => null, (caught: unknown) => caught as { code?: string; message?: string });
  expect(error?.code, source).toBe(code);
  if (text) expect(error?.message, source).toMatch(text);
}

/** The DOCX with its document part (and optionally its styles part) changed through the DOM. */
async function edit(docx: Buffer, change: (document: Document) => void, styles?: (styles: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  change(document);
  zip.file('word/document.xml', serializeXml(document));
  if (styles) {
    const part = parseXml(await zip.file('word/styles.xml')!.async('string'));
    styles(part);
    zip.file('word/styles.xml', serializeXml(part));
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Word's own save of a created borderless table: the all-`none` w:tblBorders is gone and a default Normal Table style is added. */
function wordSave(document: Document): void {
  for (const borders of Array.from(document.getElementsByTagNameNS(W, 'tblBorders'))) borders.parentNode!.removeChild(borders);
}
/** A border collection (`w:tblBorders` or `w:tcBorders`) whose top edge draws a single line, or none. */
function borderCollection(styles: Document, name: 'tblBorders' | 'tcBorders', val: 'single' | 'none'): Element {
  const borders = styles.createElementNS(W, `w:${name}`);
  const top = styles.createElementNS(W, 'w:top');
  top.setAttributeNS(W, 'w:val', val);
  top.setAttributeNS(W, 'w:sz', val === 'none' ? '0' : '4');
  borders.appendChild(top);
  return borders;
}
type TableStyle = { id: string; isDefault?: boolean; basedOn?: string; tblBorders?: 'single' | 'none'; tcBorders?: 'single' | 'none'; margins?: boolean };
/** Table styles appended to the styles part: each with its id, `w:default`, `w:basedOn`, border collections and Word's Normal Table cell margins as given. */
function addTableStyles(...definitions: TableStyle[]): (styles: Document) => void {
  return (styles) => {
    for (const definition of definitions) {
      const style = styles.createElementNS(W, 'w:style');
      style.setAttributeNS(W, 'w:type', 'table');
      if (definition.isDefault) style.setAttributeNS(W, 'w:default', '1');
      style.setAttributeNS(W, 'w:styleId', definition.id);
      const name = styles.createElementNS(W, 'w:name');
      name.setAttributeNS(W, 'w:val', definition.id);
      style.appendChild(name);
      if (definition.basedOn) {
        const basedOn = styles.createElementNS(W, 'w:basedOn');
        basedOn.setAttributeNS(W, 'w:val', definition.basedOn);
        style.appendChild(basedOn);
      }
      const tblPr = styles.createElementNS(W, 'w:tblPr');
      if (definition.tblBorders) tblPr.appendChild(borderCollection(styles, 'tblBorders', definition.tblBorders));
      if (definition.margins) {
        const margins = styles.createElementNS(W, 'w:tblCellMar');
        for (const [edge, width] of [['top', '0'], ['left', '108'], ['bottom', '0'], ['right', '108']]) {
          const margin = styles.createElementNS(W, `w:${edge}`);
          margin.setAttributeNS(W, 'w:w', width);
          margin.setAttributeNS(W, 'w:type', 'dxa');
          margins.appendChild(margin);
        }
        tblPr.appendChild(margins);
      }
      style.appendChild(tblPr);
      if (definition.tcBorders) {
        const tcPr = styles.createElementNS(W, 'w:tcPr');
        tcPr.appendChild(borderCollection(styles, 'tcBorders', definition.tcBorders));
        style.appendChild(tcPr);
      }
      styles.documentElement!.appendChild(style);
    }
  };
}
/** Word's borderless default Normal Table style, or one that draws a top table border. */
function addDefaultTableStyle(withBorders: boolean): (styles: Document) => void {
  return addTableStyles({ id: 'TableNormal', isDefault: true, ...(withBorders ? { tblBorders: 'single' as const } : {}) });
}
/** The first table's `w:tblBorders` edges changed in place: each named edge renamed, given a line, or a second edge added under another name. */
function changeEdges(change: (borders: Element, document: Document) => void): (document: Document) => void {
  return (document) => change(document.getElementsByTagNameNS(W, 'tblBorders').item(0)!, document);
}
function renameEdge(document: Document, borders: Element, from: string, to: string, val?: string): void {
  const edge = borders.getElementsByTagNameNS(W, from).item(0)!;
  const renamed = document.createElementNS(W, `w:${to}`);
  for (const attribute of Array.from(edge.attributes)) renamed.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
  if (val) {
    renamed.setAttributeNS(W, 'w:val', val);
    renamed.setAttributeNS(W, 'w:sz', '4');
  }
  borders.replaceChild(renamed, edge);
}

const tools = defaultPdfRenderTools();
const pdftotext = tools.resolve('pdftotext');
const pdftoppm = pdftotext ? path.join(path.dirname(pdftotext), 'pdftoppm') : null;
const pdfToolsAvailable = Boolean(tools.resolve('soffice') && pdftotext && existsSync(pdftotext) && pdftoppm && existsSync(pdftoppm));

/**
 * The longest run of dark pixels in any row and in any column of a PDF's first
 * page, rendered in grey at 144 dpi (2 pixels a point). A table rule is a long
 * straight run; text gives only short ones, except a typed underscore rule,
 * which is horizontal and no wider than its column.
 */
async function longestDarkRuns(pdf: string, dir: string): Promise<{ horizontal: number; vertical: number }> {
  const stem = path.join(dir, path.basename(pdf, '.pdf'));
  const result = await tools.run(pdftoppm!, ['-gray', '-r', '144', '-f', '1', '-l', '1', '-singlefile', pdf, stem]);
  expect(result.code, result.stderr).toBe(0);
  const bytes = readFileSync(`${stem}.pgm`);
  const header = bytes.subarray(0, 64).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/u)!;
  const [width, height] = [Number(header[1]), Number(header[2])];
  const pixels = bytes.subarray(header[0].length);
  const dark = (x: number, y: number) => pixels[y * width + x]! < 160;
  let horizontal = 0;
  let vertical = 0;
  for (let y = 0; y < height; y++) for (let x = 0, run = 0; x < width; x++) horizontal = Math.max(horizontal, run = dark(x, y) ? run + 1 : 0);
  for (let x = 0; x < width; x++) for (let y = 0, run = 0; y < height; y++) vertical = Math.max(vertical, run = dark(x, y) ? run + 1 : 0);
  return { horizontal, vertical };
}

/** Every word of a PDF with its page (from 0) and box, from pdftotext -bbox. */
async function pdfWords(pdf: string): Promise<Array<{ page: number; xMin: number; yMin: number; text: string }>> {
  const result = await tools.run(pdftotext!, ['-bbox', pdf, '-']);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.split('<page ').slice(1).flatMap((page, index) => [...page.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="[^"]+" yMax="[^"]+">([^<]+)<\/word>/gu)]
    .map(([, xMin, yMin, text]) => ({ page: index, xMin: Number(xMin), yMin: Number(yMin), text: text! })));
}

describe('Traceability: borders on created tables', () => {
  test.openspec('[SDX-MDOC-TABLEBORDERS-01] borders writes every table edge, with or without a line')(
    'Scenario: borders writes every table edge, with or without a line',
    async () => {
      const line = 'single/4/000000';
      const none = 'none/0/auto';
      const omitted = await createDocumentFromMarkdoc(noticeTable());
      const all = await createDocumentFromMarkdoc(noticeTable('all'));
      expect(await tableEdges(omitted.docx)).toEqual(Object.fromEntries(EDGES.map((edge) => [edge, line])));
      // borders="all" is the default: the document part is the same as with no attribute.
      expect(serializeXml(await documentXml(all.docx))).toBe(serializeXml(await documentXml(omitted.docx)));

      const outer = await createDocumentFromMarkdoc(noticeTable('outer'));
      expect(await tableEdges(outer.docx)).toEqual({ top: line, left: line, bottom: line, right: line, insideH: none, insideV: none });

      const borderless = await createDocumentFromMarkdoc(noticeTable('none'));
      expect(await tableEdges(borderless.docx)).toEqual(Object.fromEntries(EDGES.map((edge) => [edge, none])));
      // No cell border and no table style can draw a line either.
      const document = await documentXml(borderless.docx);
      expect(document.getElementsByTagNameNS(W, 'tcBorders')).toHaveLength(0);
      expect(document.getElementsByTagNameNS(W, 'tblStyle')).toHaveLength(0);
      // The rest of the table is unchanged: the header row repeats, and the text reads back the same.
      expect(document.getElementsByTagNameNS(W, 'tblHeader')).toHaveLength(1);
      expect(borderless.readback.paragraphs).toEqual(omitted.readback.paragraphs);

      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('table (widths, borders)');
      expect(help).toContain('borders=all | outer | none (default all)');
    },
  );

  test.openspec('[SDX-MDOC-TABLEBORDERS-02] a borders value outside its list fails closed')(
    'Scenario: a borders value outside its list fails closed',
    async () => {
      await expectCode(noticeTable('nil'), 'INVALID_TABLE_BORDERS', /"all".*"outer".*"none".*got "nil" \(w:val="nil" is borders="none"\)/u);
      await expectCode(noticeTable('inner'), 'INVALID_TABLE_BORDERS', /got "inner"/u);
      await expectCode(noticeTable('None'), 'INVALID_TABLE_BORDERS');
      await expectCode(noticeTable().replace('widths="40,60"', 'borders=false'), 'INVALID_TABLE_BORDERS', /got false/u);
      await expectCode(noticeTable().replace('widths="40,60"', 'border="none"'), 'UNSUPPORTED_CREATION_ATTRIBUTE');
    },
  );

  test.openspec('[SDX-MDOC-TABLEBORDERS-03] pull keeps borders on a borderless table and writes cell edits back')(
    'Scenario: pull keeps borders on a borderless table and writes cell edits back',
    async () => {
      const source = SIGNATURE_TABLE;
      const base = await createDocumentFromMarkdoc(source);
      expect(await pullCreationEdits({ source, base, edited: base.docx })).toMatchObject({ complete: true, changes: [], diagnostics: [] });

      // Word drops the all-none borders on save and adds a Normal Table style that draws none: the same table.
      const saved = await edit(base.docx, wordSave, addDefaultTableStyle(false));
      expect(await pullCreationEdits({ source, base, edited: saved })).toMatchObject({ complete: true, changes: [], diagnostics: [] });

      // Where the default table style draws a border, the dropped edges would show it: reported, not ignored.
      const styled = await edit(base.docx, wordSave, addDefaultTableStyle(true));
      const styledPull = await pullCreationEdits({ source, base, edited: styled });
      expect(styledPull.complete).toBe(false);
      expect(styledPull.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['PULL_TABLE_STRUCTURE']);

      // A reviewer who draws a line is reported too: pull does not write table layout.
      const lined = await edit(base.docx, (document) => {
        const top = document.getElementsByTagNameNS(W, 'tblBorders').item(0)!.getElementsByTagNameNS(W, 'top').item(0)!;
        top.setAttributeNS(W, 'w:val', 'single');
        top.setAttributeNS(W, 'w:sz', '4');
      });
      expect((await pullCreationEdits({ source, base, edited: lined })).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['PULL_TABLE_STRUCTURE']);
      // So is a table style applied in Word, which keeps the edges as written.
      const restyled = await edit(saved, (document) => {
        const tblPr = document.getElementsByTagNameNS(W, 'tblPr').item(0)!;
        const style = document.createElementNS(W, 'w:tblStyle');
        style.setAttributeNS(W, 'w:val', 'TableGrid');
        tblPr.insertBefore(style, tblPr.firstChild);
      });
      expect((await pullCreationEdits({ source, base, edited: restyled })).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['PULL_TABLE_STRUCTURE']);

      // The default table style is read over its basedOn hierarchy, a cycle ending the walk: a border a parent style
      // draws over the dropped edges is reported, and a borderless hierarchy, or one whose borders draw no line, is not.
      const codesOf = async (edited: Buffer) => (await pullCreationEdits({ source, base, edited })).diagnostics.map((diagnostic) => diagnostic.code);
      expect(await codesOf(await edit(base.docx, wordSave, addTableStyles({ id: 'TableNormal', isDefault: true, basedOn: 'Grid' }, { id: 'Grid', tblBorders: 'single' })))).toEqual(['PULL_TABLE_STRUCTURE']);
      expect(await codesOf(await edit(base.docx, wordSave, addTableStyles({ id: 'TableNormal', isDefault: true, basedOn: 'Grid' }, { id: 'Grid', tcBorders: 'single' })))).toEqual(['PULL_TABLE_STRUCTURE']);
      expect(await codesOf(await edit(base.docx, wordSave, addTableStyles({ id: 'TableNormal', isDefault: true, basedOn: 'Plain' }, { id: 'Plain', basedOn: 'TableNormal', tblBorders: 'none', tcBorders: 'none' })))).toEqual([]);
      // Cell borders a default table style draws win over the table's own none edges (at zero cell spacing): reported.
      expect(await codesOf(await edit(base.docx, () => undefined, addTableStyles({ id: 'TableNormal', isDefault: true, tcBorders: 'single' })))).toEqual(['PULL_TABLE_STRUCTURE']);

      // w:start and w:end are w:left and w:right: the same line under the other name is the same table; a line drawn
      // under it, or an edge written under both names with different lines, is reported.
      const ruled = SIGNATURE_TABLE.replace('borders="none"', 'borders="all"');
      const ruledBase = await createDocumentFromMarkdoc(ruled);
      const aliased = await edit(ruledBase.docx, changeEdges((borders, document) => {
        renameEdge(document, borders, 'left', 'start');
        renameEdge(document, borders, 'right', 'end');
      }));
      expect(await pullCreationEdits({ source: ruled, base: ruledBase, edited: aliased })).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      expect(await codesOf(await edit(base.docx, changeEdges((borders, document) => renameEdge(document, borders, 'left', 'start', 'single'))))).toEqual(['PULL_TABLE_STRUCTURE']);
      expect(await codesOf(await edit(base.docx, changeEdges((borders, document) => {
        const start = document.createElementNS(W, 'w:start');
        start.setAttributeNS(W, 'w:val', 'single');
        start.setAttributeNS(W, 'w:sz', '4');
        borders.insertBefore(start, borders.getElementsByTagNameNS(W, 'bottom').item(0));
      })))).toEqual(['PULL_TABLE_STRUCTURE']);

      // A row's table-property exceptions override the table's for that row: a line drawn there, or a cell margin
      // that moves the row's text, is reported.
      const rowException = (collection: 'tblBorders' | 'tblCellMar', edges: Record<string, Record<string, string>>) => (document: Document) => {
        const row = document.getElementsByTagNameNS(W, 'tr').item(0)!;
        const exceptions = document.createElementNS(W, 'w:tblPrEx');
        const container = document.createElementNS(W, `w:${collection}`);
        for (const [edge, attributes] of Object.entries(edges)) {
          const element = document.createElementNS(W, `w:${edge}`);
          for (const [name, value] of Object.entries(attributes)) element.setAttributeNS(W, `w:${name}`, value);
          container.appendChild(element);
        }
        exceptions.appendChild(container);
        row.insertBefore(exceptions, row.firstChild);
      };
      expect(await codesOf(await edit(base.docx, rowException('tblBorders', { top: { val: 'single', sz: '4' } })))).toEqual(['PULL_TABLE_STRUCTURE']);
      expect(await codesOf(await edit(base.docx, rowException('tblCellMar', { top: { w: '480', type: 'dxa' } })))).toEqual(['PULL_TABLE_STRUCTURE']);
      // A margin set on the table and the row together is reported too: the table's own margin is not what a row is read against.
      expect(await codesOf(await edit(base.docx, (document) => {
        rowException('tblCellMar', { top: { w: '480', type: 'dxa' } })(document);
        const tblPr = document.getElementsByTagNameNS(W, 'tblPr').item(0)!;
        let margins = tblPr.getElementsByTagNameNS(W, 'tblCellMar').item(0);
        if (!margins) { margins = document.createElementNS(W, 'w:tblCellMar'); tblPr.appendChild(margins); }
        const top = document.createElementNS(W, 'w:top');
        top.setAttributeNS(W, 'w:w', '480');
        top.setAttributeNS(W, 'w:type', 'dxa');
        margins.insertBefore(top, margins.firstChild);
      }))).toEqual(['PULL_TABLE_STRUCTURE']);
      // Word for Mac 16 writes a row's top and bottom margins on save of an unedited table, at the margins its Normal
      // Table style gives (none): the same table.
      const zeroMargins = { top: { w: '0', type: 'dxa' }, bottom: { w: '0', type: 'dxa' } };
      expect(await codesOf(await edit(base.docx, rowException('tblCellMar', zeroMargins)))).toEqual([]);
      expect(await codesOf(await edit(base.docx, (document) => { wordSave(document); rowException('tblCellMar', zeroMargins)(document); }, addTableStyles({ id: 'TableNormal', isDefault: true, margins: true })))).toEqual([]);

      // A name edited in one party's cell of the Word-saved table is written into that cell's line only.
      const renamed = await edit(saved, (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === 'Name: John Smith')!;
        text.textContent = 'Name: John Q. Smith';
      });
      const pulled = await pullCreationEdits({ source, base, edited: renamed });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [], pulledSource: source.replace('Name: John Smith', 'Name: John Q. Smith') });
      expect(pulled.pulledSource).toContain('{% table borders="none" %}');
    },
  );

  test.openspec('[SDX-MDOC-TABLEBORDERS-04] a rendered page draws the lines borders asks for and no others')(
    'Scenario: a rendered page draws the lines borders asks for and no others',
    async () => {
      if (!pdfToolsAvailable) return;
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-table-borders-'));
      try {
        const build = async (name: string, source: string) => {
          await writeFile(path.join(dir, `${name}.mdoc`), source);
          const result = await runCreateCommand([path.join(dir, `${name}.mdoc`), path.join(dir, `${name}-out`), '--require-pdf']);
          expect(result.pdf).toMatchObject({ status: 'passed' });
          return { runs: await longestDarkRuns(result.outputs.pdf!, dir), words: await pdfWords(result.outputs.pdf!) };
        };
        // At 144 dpi the 6.5-inch table is 936 pixels wide; its two columns are 468 each, and the table is taller than 100.
        const borderless = await build('none', SIGNATURE_TABLE);
        expect(borderless.runs.vertical).toBeLessThan(40);
        expect(borderless.runs.horizontal).toBeLessThan(468);
        // The same table with lines: the edges span the table, so the check sees them.
        for (const borders of ['outer', 'all']) {
          const lined = await build(borders, SIGNATURE_TABLE.replace('borders="none"', `borders="${borders}"`));
          expect(lined.runs.vertical).toBeGreaterThan(100);
          expect(lined.runs.horizontal).toBeGreaterThan(900);
        }

        // Two columns: the seller's block starts at the second column (1-inch margin plus 3.25 inches, 306 pt), and
        // the long name wraps inside it, so its second line starts there too, below the first.
        const at = (text: string) => borderless.words.find((word) => word.text === text)!;
        expect(at('BUYER:').xMin).toBeLessThan(80);
        expect(Math.abs(at('SELLER:').xMin - 306)).toBeLessThan(12);
        expect(Math.abs(at('SELLER:').yMin - at('BUYER:').yMin)).toBeLessThan(1);
        expect(at('company').xMin).toBeGreaterThan(at('SELLER:').xMin - 2);
        expect(at('company').yMin).toBeGreaterThan(at('NORTHEAST').yMin + 5);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
