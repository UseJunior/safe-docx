import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { DocxDocument, getParagraphRuns, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compileMarkdoc, validateMarkdocAgainstSource } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

/** Each case imports and compiles a document; coverage instrumentation slows that several times over. */
const TIMEOUT_MS = 60_000;
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STORE = '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}';

function run(text: string, rPr = ''): string {
  const space = text.startsWith(' ') || text.endsWith(' ') ? ' xml:space="preserve"' : '';
  return `<w:r>${rPr}<w:t${space}>${text}</w:t></w:r>`;
}

/** A plain-text control bound to a custom XML part, with an alias, tag, placeholder and bold content. */
function inlineControl(text: string, id: string, alias = 'Company Name', tag = 'company_name'): string {
  return '<w:sdt><w:sdtPr><w:rPr><w:b/></w:rPr>'
    + `<w:alias w:val="${alias}"/><w:tag w:val="${tag}"/><w:id w:val="${id}"/>`
    + '<w:placeholder><w:docPart w:val="DefaultPlaceholder_-1854013440"/></w:placeholder>'
    + `<w:dataBinding w:prefixMappings="xmlns:ns0='urn:example:deal'" w:xpath="/ns0:deal[1]/ns0:company[1]" w:storeItemID="${STORE}"/>`
    + '<w:text/></w:sdtPr><w:sdtEndPr/><w:sdtContent>'
    + `${run(text, '<w:rPr><w:b/></w:rPr>')}`
    + '</w:sdtContent></w:sdt>';
}

const BODY_SENTENCE = 'This Agreement is entered into by Acme Holdings, Inc. (the "Company") and the Investor named below.';

/** Fixture (a): an inline bound control in the middle of a body paragraph. */
const INLINE_BODY = '<w:p>' + run('Recitals.') + '</w:p>'
  + '<w:p>' + run('This Agreement is entered into by ') + inlineControl('Acme Holdings, Inc.', '1234567')
  + run(' (the "Company") and the Investor named below.') + '</w:p>'
  + '<w:p>' + run('The parties agree as follows.') + '</w:p>';

/** Fixture (b): a block-level control around a whole paragraph. */
const BLOCK_BODY = '<w:p>' + run('Recitals.') + '</w:p>'
  + '<w:sdt><w:sdtPr><w:alias w:val="Governing Law Clause"/><w:tag w:val="gov_law"/><w:id w:val="7654321"/></w:sdtPr><w:sdtContent>'
  + '<w:p>' + run('This Agreement is governed by the laws of the State of Delaware.') + '</w:p>'
  + '</w:sdtContent></w:sdt>'
  + '<w:p>' + run('The parties agree as follows.') + '</w:p>';

/** Fixture (c): an inline control in a table cell beside a cell holding a block control. */
const TABLE_BODY = '<w:p>' + run('Recitals.') + '</w:p>'
  + '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr>'
  + '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="4000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>'
  + '<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p>' + run('Party') + '</w:p></w:tc>'
  + '<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr><w:p>' + run('Name: ') + inlineControl('Acme Holdings, Inc.', '2345678')
  + run(', a Delaware corporation') + '</w:p></w:tc>'
  + '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>'
  + '<w:sdt><w:sdtPr><w:alias w:val="Notice Address"/><w:tag w:val="notice_addr"/><w:id w:val="3456789"/></w:sdtPr><w:sdtContent>'
  + '<w:p>' + run('100 Main Street, Wilmington, Delaware') + '</w:p>'
  + '</w:sdtContent></w:sdt></w:tc>'
  + '</w:tr></w:tbl>'
  + '<w:p>' + run('The parties agree as follows.') + '</w:p>';

/** A signature line whose control is its longest run and ends the paragraph. */
const SIGNATURE_BODY = '<w:p>' + run('By: ') + inlineControl('Acme Holdings Incorporated of Delaware', '4567890', 'Signatory', 'signatory') + '</w:p>'
  + '<w:p>' + run('Witness.') + '</w:p>';

function paragraphBlock(markdoc: string, before: string): { id: string; block: string } {
  const source = requireMarkdoc(markdoc).scaffold.find((paragraph) => paragraph.originalText === before);
  if (!source) throw new Error(`no paragraph ${before}`);
  const start = markdoc.indexOf(`{% para id="${source.id}"`);
  const end = markdoc.indexOf('{% /para %}', start) + '{% /para %}'.length;
  return { id: source.id, block: markdoc.slice(start, end) };
}

function change(markdoc: string, before: string, after: string): string {
  const { block } = paragraphBlock(markdoc, before);
  const attributes = block.slice('{% para '.length, block.indexOf(' %}'));
  return markdoc.replace(block, [
    `{% change ${attributes} edit="control-edit" format="inherit-source-paragraph" %}`,
    '{% before %}', before, '{% /before %}',
    '{% after %}', after, '{% /after %}',
    '{% /change %}',
  ].join('\n'));
}

function insertAfter(markdoc: string, before: string, text: string): string {
  const { id, block } = paragraphBlock(markdoc, before);
  return markdoc.replace(block, `${block}\n\n{% insert-after anchor="${id}" edit="control-insert" %}\n{% after %}\n${text}\n{% /after %}\n{% /insert-after %}`);
}

function deleteParagraph(markdoc: string, before: string): string {
  const { block } = paragraphBlock(markdoc, before);
  const attributes = block.slice('{% para '.length, block.indexOf(' %}'));
  return markdoc.replace(block, `{% delete-source ${attributes} edit="control-delete" format="inherit-source-paragraph" /%}`);
}

async function documentOf(buffer: Buffer): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string'));
}

function elements(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS(W_NS, localName)) as Element[];
}

/** Every inline control (a `w:sdt` child of a paragraph), serialized. */
async function inlineControls(buffer: Buffer): Promise<string[]> {
  return elements(await documentOf(buffer), 'sdt')
    .filter((sdt) => (sdt.parentNode as Element | null)?.localName === 'p')
    .map((sdt) => sdt.toString());
}

/** Every block control (a `w:sdt` outside a paragraph) with its properties, serialized without its content. */
async function blockControlProperties(buffer: Buffer): Promise<string[]> {
  return elements(await documentOf(buffer), 'sdt')
    .filter((sdt) => (sdt.parentNode as Element | null)?.localName !== 'p')
    .map((sdt) => elements(sdt, 'sdtPr')[0]!.toString());
}

async function paragraphTexts(buffer: Buffer, projection: 'clean' | 'accept' | 'reject'): Promise<string[]> {
  const document = await DocxDocument.load(buffer);
  if (projection === 'accept') await document.acceptChanges();
  if (projection === 'reject') await document.rejectChanges();
  return document.getParagraphs().map((paragraph) => getParagraphRuns(paragraph).map((item) => item.text).join(''));
}

/** Each inline control's properties and text after accepting or rejecting every tracked change. */
async function projectedControls(buffer: Buffer, projection: 'accept' | 'reject'): Promise<Array<{ properties: string; text: string }>> {
  const document = await DocxDocument.load(buffer);
  if (projection === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  const projected = await documentOf((await document.toBuffer({ cleanBookmarks: false })).buffer);
  return elements(projected, 'sdt')
    .filter((sdt) => (sdt.parentNode as Element | null)?.localName === 'p')
    .map((sdt) => ({ properties: elements(sdt, 'sdtPr')[0]!.toString(), text: elements(sdt, 't').map((text) => text.textContent).join('') }));
}

/** Compile, then prove the controls survive byte for byte in every output and the projections hold both states. */
async function compileBeside(body: string, before: string, after: string): Promise<{ clean: Buffer; tracked: Buffer }> {
  const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(body));
  const result = await compileMarkdoc(imported.anchoredSource, change(imported.markdoc, before, after));
  expect(result.certificate.passed).toBe(true);
  const controls = await inlineControls(imported.anchoredSource);
  expect(controls.length).toBeGreaterThan(0);
  expect(await inlineControls(result.clean)).toEqual(controls);
  expect(await inlineControls(result.tracked)).toEqual(controls);
  expect(await blockControlProperties(result.tracked)).toEqual(await blockControlProperties(imported.anchoredSource));
  for (const sdt of elements(await documentOf(result.tracked), 'sdt')) {
    if ((sdt.parentNode as Element | null)?.localName !== 'p') continue;
    expect(elements(sdt, 'ins').length + elements(sdt, 'del').length).toBe(0);
  }
  const source = await paragraphTexts(imported.anchoredSource, 'clean');
  const revised = source.map((text) => (text === before ? after : text));
  expect(await paragraphTexts(result.clean, 'clean')).toEqual(revised);
  expect(await paragraphTexts(result.tracked, 'accept')).toEqual(revised);
  expect(await paragraphTexts(result.tracked, 'reject')).toEqual(source);
  return result;
}

async function refusal(body: string, edit: (markdoc: string) => string): Promise<{ code: string; message: string; details: unknown }> {
  const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(body));
  const markdoc = edit(imported.markdoc);
  const error = await compileMarkdoc(imported.anchoredSource, markdoc).then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeDefined();
  // validate refuses the same edit before compile would mutate anything.
  const validated = await validateMarkdocAgainstSource(imported.anchoredSource, markdoc).then(() => undefined, (caught: unknown) => caught);
  expect((validated as { code?: string } | undefined)?.code).toBe((error as { code: string }).code);
  return error as { code: string; message: string; details: unknown };
}

describe('editing beside inline content controls', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: text before and after an inline control in a body paragraph compiles and the control is kept byte for byte',
    async () => {
      await compileBeside(INLINE_BODY, BODY_SENTENCE, BODY_SENTENCE.replace('Investor', 'Purchaser'));
      await compileBeside(INLINE_BODY, BODY_SENTENCE, BODY_SENTENCE.replace('is entered into by', 'is made by'));
      await compileBeside(INLINE_BODY, BODY_SENTENCE, BODY_SENTENCE.replace('This Agreement is entered into by ', 'Made by '));
      // The control is one unit in the diff: plain text sharing a word with it, or repeating its text, is still editable.
      await compileBeside('<w:p>' + run('pre') + inlineControl('Acme', '1111111') + run(' signs.') + '</w:p>', 'preAcme signs.', 'postAcme signs.');
      await compileBeside('<w:p>' + run('Acme ') + inlineControl('Acme', '2222222') + run(' signs.') + '</w:p>', 'Acme Acme signs.', 'Acme signs.');
      await compileBeside('<w:p>' + inlineControl('Acme', '3333333') + run(' Acme signs.') + '</w:p>', 'Acme Acme signs.', 'Acme signs.');
      // An empty control between two others sits where its neighbours put it.
      const empty = '<w:sdt><w:sdtPr><w:alias w:val="Middle"/><w:tag w:val="middle"/><w:id w:val="3535353"/></w:sdtPr><w:sdtContent/></w:sdt>';
      await compileBeside('<w:p>' + inlineControl('Acme', '3434343') + empty + inlineControl('Holdings', '3636363', 'Suffix', 'suffix') + '</w:p>', 'AcmeHoldings', 'ByAcmeHoldings');
      // The tracked comparison drops an empty w:t inside a control; compile puts the source control back, in the edited
      // paragraph and in one it never touched.
      const emptyText = inlineControl('', '3939393', 'Middle', 'middle');
      await compileBeside('<w:p>' + inlineControl('Acme', '3838383') + emptyText + run(' signs.') + '</w:p>', 'Acme signs.', 'Acme signed.');
      await compileBeside('<w:p>' + run('First paragraph.') + '</w:p><w:p>' + inlineControl('Acme', '4040404') + emptyText + run(' signs.') + '</w:p>', 'First paragraph.', 'Revised paragraph.');
      // A control whose text repeats often in the paragraph does not exhaust the alignment.
      const repeated = `${'a '.repeat(1024)}pre `;
      await compileBeside('<w:p>' + run(repeated) + inlineControl('a', '3737373') + run(' post.') + '</w:p>', `${repeated}a post.`, `${repeated.replace('pre ', 'new ')}a post.`);
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: an insertion at either edge of an inline control is written outside the control',
    async () => {
      const endEdge = await compileBeside(INLINE_BODY, BODY_SENTENCE, BODY_SENTENCE.replace('Inc. (the', 'Inc., a Delaware corporation (the'));
      const startEdge = await compileBeside(INLINE_BODY, BODY_SENTENCE, BODY_SENTENCE.replace('by Acme', 'by and between Acme'));
      // The inserted words take the formatting of the plain text, not the control's bold.
      for (const [result, inserted] of [[endEdge, 'a Delaware corporation'], [startEdge, 'between']] as const) {
        const paragraph = (await DocxDocument.load(result.clean)).getParagraphs()[1]!;
        const runs = getParagraphRuns(paragraph).filter((item) => item.text.includes(inserted));
        expect(runs.length).toBeGreaterThan(0);
        for (const item of runs) expect(elements(item.r, 'b')).toHaveLength(0);
      }
      // A control that ends the paragraph: text appended after it.
      const signature = await compileBeside(SIGNATURE_BODY, 'By: Acme Holdings Incorporated of Delaware', 'By: Acme Holdings Incorporated of Delaware, its sole member');
      const appended = getParagraphRuns((await DocxDocument.load(signature.clean)).getParagraphs()[0]!).find((item) => item.text.includes('sole member'));
      expect(appended).toBeDefined();
      expect((appended!.r.parentNode as Element).localName).toBe('p');
      expect(elements(appended!.r, 'b')).toHaveLength(0);
      // A paragraph whose only text is a control: typed text takes the paragraph mark's formatting.
      const only = await compileBeside('<w:p>' + inlineControl('Acme', '4444444') + '</w:p>', 'Acme', 'By Acme, Inc.');
      const typed = getParagraphRuns((await DocxDocument.load(only.clean)).getParagraphs()[0]!).filter((item) => !item.text.includes('Acme'));
      expect(typed.map((item) => item.text).join('')).toBe('By , Inc.');
      for (const item of typed) expect(elements(item.r, 'b')).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: an edit inside an inline control or across its edge is refused naming the control',
    async () => {
      const inside = await refusal(INLINE_BODY, (markdoc) => change(markdoc, BODY_SENTENCE, BODY_SENTENCE.replace('Acme Holdings, Inc.', 'Beta Capital LLC')));
      expect(inside).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'inside', contentControl: { alias: 'Company Name', tag: 'company_name', text: 'Acme Holdings, Inc.' } } });
      expect(inside.message).toContain('"Company Name" (tag "company_name")');
      const insertion = await refusal(INLINE_BODY, (markdoc) => change(markdoc, BODY_SENTENCE, BODY_SENTENCE.replace('Acme Holdings', 'Acme Global Holdings')));
      expect(insertion).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'inside' } });
      const across = await refusal(INLINE_BODY, (markdoc) => change(markdoc, BODY_SENTENCE, BODY_SENTENCE.replace(' by Acme Holdings, Inc.', '')));
      expect(across).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'crosses-edge' } });
      const reformatted = await refusal('<w:p>' + run('pre') + inlineControl('Acme', '5656565') + run(' terms draft.') + '</w:p>',
        (markdoc) => change(markdoc, 'preAcme terms draft.', 'post{% retain-format underline="single" %}Acme{% /retain-format %} terms final.'));
      expect(reformatted).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'retain-format' } });
      const deleted = await refusal(INLINE_BODY, (markdoc) => deleteParagraph(markdoc, BODY_SENTENCE));
      expect(deleted).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'delete-paragraph' } });
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: an inline control in a table cell is kept while the text beside it changes, and block controls stay editable',
    async () => {
      const cell = 'Name: Acme Holdings, Inc., a Delaware corporation';
      await compileBeside(TABLE_BODY, cell, cell.replace('Delaware', 'Nevada'));
      await compileBeside(TABLE_BODY, cell, cell.replace('Name: ', 'Legal name: '));
      const inside = await refusal(TABLE_BODY, (markdoc) => change(markdoc, cell, cell.replace('Acme', 'Beta')));
      expect(inside).toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'inside' } });
      // Deleting a row removes its control: the clean document drops it, the tracked document shows it deleted, and
      // the kept row's controls stay byte for byte (one holds an empty w:t the tracked comparison would drop).
      const rows = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>'
        + '<w:tr><w:tc><w:p>' + run('Buyer: ') + inlineControl('Acme', '5151515', 'Buyer', 'buyer') + inlineControl('', '5252525', 'Buyer Note', 'buyer_note') + '</w:p></w:tc></w:tr>'
        + '<w:tr><w:tc><w:p>' + run('Seller: ') + inlineControl('Beta', '5353535', 'Seller', 'seller') + '</w:p></w:tc></w:tr></w:tbl>';
      const table = await importDocxToMarkdoc(await buildDocxFromBodyXml('<w:p>' + run('Parties.') + '</w:p>' + rows));
      const sellerRow = paragraphBlock(table.markdoc, 'Seller: Beta').id;
      const removedRow = await compileMarkdoc(table.anchoredSource, `${table.markdoc}\n{% delete-table-row anchor="${sellerRow}" edit="remove-row" /%}\n`);
      expect(removedRow.certificate.passed).toBe(true);
      const [buyer, buyerNote, seller] = await inlineControls(table.anchoredSource);
      expect(await inlineControls(removedRow.clean)).toEqual([buyer, buyerNote]);
      expect(await inlineControls(removedRow.tracked)).toEqual([buyer, buyerNote]);
      const deleted = elements(await documentOf(removedRow.tracked), 'sdt').filter((sdt) => (sdt.parentNode as Element | null)?.localName === 'del');
      expect(deleted).toHaveLength(1);
      expect(elements(deleted[0]!, 'sdtPr')[0]!.toString()).toBe(elements(parseXml(seller!).documentElement as unknown as Element, 'sdtPr')[0]!.toString());
      expect(elements(deleted[0]!, 'delText').map((text) => text.textContent).join('')).toBe('Beta');
      expect(await paragraphTexts(removedRow.tracked, 'reject')).toContain('Seller: Beta');
      expect(await paragraphTexts(removedRow.tracked, 'accept')).not.toContain('Seller: Beta');
      // Two rows holding the same text: the row that was named goes, with its own control.
      const twins = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>'
        + '<w:tr><w:tc><w:p>' + inlineControl('Acme', '5454545', 'Buyer', 'buyer') + '</w:p></w:tc></w:tr>'
        + '<w:tr><w:tc><w:p>' + inlineControl('Acme', '5555555', 'Seller', 'seller') + '</w:p></w:tc></w:tr></w:tbl>';
      const twinTable = await importDocxToMarkdoc(await buildDocxFromBodyXml('<w:p>' + run('Parties.') + '</w:p>' + twins));
      const buyerRow = requireMarkdoc(twinTable.markdoc).scaffold.filter((paragraph) => paragraph.originalText === 'Acme')[0]!.id;
      const twinResult = await compileMarkdoc(twinTable.anchoredSource, `${twinTable.markdoc}\n{% delete-table-row anchor="${buyerRow}" edit="remove-row" /%}\n`);
      const [, sellerControl] = await inlineControls(twinTable.anchoredSource);
      expect(await inlineControls(twinResult.tracked)).toEqual([sellerControl]);
      expect(await inlineControls(twinResult.clean)).toEqual([sellerControl]);
      // A new column makes the comparison replace each row, so each control shows deleted and inserted; both views keep it.
      const columns = await importDocxToMarkdoc(await buildDocxFromBodyXml('<w:p>' + run('Parties.') + '</w:p>'
        + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>'
        + '<w:tr><w:tc><w:p>' + inlineControl('Acme', '5656565', 'Buyer', 'buyer') + '</w:p></w:tc></w:tr>'
        + '<w:tr><w:tc><w:p>' + inlineControl('Beta', '5757575', 'Seller', 'seller') + '</w:p></w:tc></w:tr></w:tbl>'));
      const firstCell = paragraphBlock(columns.markdoc, 'Acme').id;
      const widened = await compileMarkdoc(columns.anchoredSource, `${columns.markdoc}\n{% insert-table-column anchor="${firstCell}" width-twips=1200 edit="add-column" %}\n{% column-cell text="One" /%}\n{% column-cell text="Two" /%}\n{% /insert-table-column %}\n`);
      expect(widened.certificate.passed).toBe(true);
      const columnControls = await inlineControls(columns.anchoredSource);
      expect(await inlineControls(widened.clean)).toEqual(columnControls);
      const sourceViews = await projectedControls(columns.anchoredSource, 'accept');
      expect(sourceViews.map((control) => control.text)).toEqual(['Acme', 'Beta']);
      expect(await projectedControls(widened.tracked, 'accept')).toEqual(sourceViews);
      expect(await projectedControls(widened.tracked, 'reject')).toEqual(sourceViews);
      // Block controls in a cell and in the body were already editable.
      await compileBeside(TABLE_BODY, '100 Main Street, Wilmington, Delaware', '100 Main Street, Dover, Delaware');
      const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(BLOCK_BODY));
      const before = 'This Agreement is governed by the laws of the State of Delaware.';
      const result = await compileMarkdoc(imported.anchoredSource, change(imported.markdoc, before, before.replace('Delaware', 'New York')));
      expect(result.certificate.passed).toBe(true);
      expect(await blockControlProperties(result.tracked)).toEqual(await blockControlProperties(imported.anchoredSource));
      expect(await paragraphTexts(result.tracked, 'accept')).toContain(before.replace('Delaware', 'New York'));
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  test(
    'a new table column leaves the controls of the other paragraphs byte for byte',
    async () => {
      // Only a new column still goes through comparison, which drops the empty w:t; compile puts the source control back.
      const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml('<w:p>' + inlineControl('Acme', '5858585')
        + inlineControl('', '5959595', 'Middle', 'middle') + run(' signs.') + '</w:p>'
        + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p>' + run('Fee') + '</w:p></w:tc></w:tr></w:tbl>'
        + '<w:p>' + run('End.') + '</w:p>'));
      const result = await compileMarkdoc(imported.anchoredSource, `${imported.markdoc}\n{% insert-table-column anchor="${paragraphBlock(imported.markdoc, 'Fee').id}" width-twips=1200 edit="add-column" %}\n{% column-cell text="One" /%}\n{% /insert-table-column %}\n`);
      expect(result.certificate.passed).toBe(true);
      const controls = await inlineControls(imported.anchoredSource);
      expect(controls).toHaveLength(2);
      expect(await inlineControls(result.clean)).toEqual(controls);
      expect(await inlineControls(result.tracked)).toEqual(controls);
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: a paragraph inserted beside a paragraph with an inline control takes formatting from text outside the control',
    async () => {
      // The last source repeats its only outside text, so no substring names an outside run.
      const repeated = '<w:p>' + run('By ') + inlineControl('Acme Holdings Incorporated', '7777777') + run(' By ') + '</w:p>';
      const cases = [
        [INLINE_BODY, BODY_SENTENCE, 'Inserted paragraph.'],
        [SIGNATURE_BODY, 'By: Acme Holdings Incorporated of Delaware', 'Inserted paragraph.\n\nSecond inserted paragraph.'],
        [repeated, 'By Acme Holdings Incorporated By ', 'Inserted paragraph.'],
      ] as const;
      for (const [body, anchor, text] of cases) {
        const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(body));
        const result = await compileMarkdoc(imported.anchoredSource, insertAfter(imported.markdoc, anchor, text));
        expect(result.certificate.passed).toBe(true);
        expect(await inlineControls(result.tracked)).toEqual(await inlineControls(imported.anchoredSource));
        const paragraphs = (await DocxDocument.load(result.clean)).getParagraphs();
        for (const expected of text.split('\n\n')) {
          const inserted = paragraphs.find((paragraph) => getParagraphRuns(paragraph).map((item) => item.text).join('') === expected);
          expect(inserted).toBeDefined();
          expect(elements(inserted!, 'sdt')).toHaveLength(0);
          expect(elements(inserted!, 'b')).toHaveLength(0);
        }
      }
      // A formatting source whose text is all inside a control is refused rather than guessed.
      const only = '<w:p>' + inlineControl('Acme Holdings, Inc.', '5678901') + '</w:p><w:p>' + run('After.') + '</w:p>';
      const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(only));
      const insertion = insertAfter(imported.markdoc, 'Acme Holdings, Inc.', 'Inserted paragraph.');
      await expect(compileMarkdoc(imported.anchoredSource, insertion)).rejects.toMatchObject({ code: 'MIXED_FORMATTING_REQUIRES_DETAIL' });
      await expect(validateMarkdocAgainstSource(imported.anchoredSource, insertion)).rejects.toMatchObject({ code: 'MIXED_FORMATTING_REQUIRES_DETAIL' });
    },
    TIMEOUT_MS,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test(
    'Scenario: import reports each inline control compile protects and each paragraph it cannot edit',
    async () => {
      const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(INLINE_BODY));
      const { id } = paragraphBlock(imported.markdoc, BODY_SENTENCE);
      expect(imported.contentControls).toEqual({
        protected: [{ location: id, start: 34, end: 53, text: 'Acme Holdings, Inc.', alias: 'Company Name', tag: 'company_name' }],
        readOnly: [],
      });
      expect(BODY_SENTENCE.slice(34, 53)).toBe('Acme Holdings, Inc.');
      // A control nested in another inline container cannot be edited beside: import and compile agree.
      const nestedBody = '<w:p>' + run('Name: ') + '<w:smartTag w:uri="urn:example" w:element="company">' + inlineControl('Acme', '6789012') + '</w:smartTag>' + run(' signs.') + '</w:p>';
      const nested = await importDocxToMarkdoc(await buildDocxFromBodyXml(nestedBody));
      expect(nested.contentControls.protected).toEqual([]);
      expect(nested.contentControls.readOnly).toEqual([{ location: paragraphBlock(nested.markdoc, 'Name: Acme signs.').id, reason: 'nested-content-control' }]);
      await expect(compileMarkdoc(nested.anchoredSource, change(nested.markdoc, 'Name: Acme signs.', 'Name: Acme signs below.')))
        .rejects.toMatchObject({ code: 'CONTENT_CONTROL_EDIT_UNSUPPORTED', details: { reason: 'nested-content-control' } });
      // The paragraph left unedited still compiles.
      const unedited = await compileMarkdoc(nested.anchoredSource, nested.markdoc);
      expect(unedited.certificate.passed).toBe(true);
      // A control beside a hyperlink or a cross-reference: the paragraph's existing refusal, reported the same way at import.
      const hyperlinked = await importDocxToMarkdoc(await buildDocxFromBodyXml('<w:p><w:hyperlink w:anchor="target">' + inlineControl('Acme', '8888888') + '</w:hyperlink>' + run(' signs.') + '</w:p>'));
      expect(hyperlinked.contentControls.readOnly).toEqual([{ location: paragraphBlock(hyperlinked.markdoc, 'Acme signs.').id, reason: 'field-or-hyperlink' }]);
      expect(await refusal('<w:p><w:hyperlink w:anchor="target">' + inlineControl('Acme', '8888888') + '</w:hyperlink>' + run(' signs.') + '</w:p>',
        (markdoc) => change(markdoc, 'Acme signs.', 'Acme signed.'))).toMatchObject({ code: 'UNSUPPORTED_EDIT_STRUCTURE' });
      const referenced = '<w:p><w:bookmarkStart w:id="1" w:name="target"/>' + run('Target clause.') + '<w:bookmarkEnd w:id="1"/></w:p>'
        + '<w:p>' + run('See ') + '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF target \\h </w:instrText></w:r>'
        + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run('Target clause') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
        + run(' and ') + inlineControl('Acme', '9999999') + run('.') + '</w:p>';
      const withReference = await importDocxToMarkdoc(await buildDocxFromBodyXml(referenced));
      expect(withReference.crossReferences.restored).toBe(1);
      expect(withReference.contentControls.readOnly.map((paragraph) => paragraph.reason)).toEqual(['beside-cross-reference']);
      const scaffold = requireMarkdoc(withReference.markdoc).scaffold.find((paragraph) => paragraph.originalText.startsWith('See '))!;
      const start = withReference.markdoc.indexOf(`{% para id="${scaffold.id}"`);
      const block = withReference.markdoc.slice(start, withReference.markdoc.indexOf('{% /para %}', start) + '{% /para %}'.length);
      const attributes = block.slice('{% para '.length, block.indexOf(' %}'));
      const text = block.slice(block.indexOf('%}\n') + 3, block.lastIndexOf('\n{% /para %}'));
      expect(text).toContain('&#32;and Acme.');
      const edited = withReference.markdoc.replace(block, [
        `{% change ${attributes} edit="xref-edit" format="inherit-source-paragraph" %}`,
        '{% before %}', text, '{% /before %}',
        '{% after %}', text.replace('&#32;and Acme.', '&#32;or Acme.'), '{% /after %}',
        '{% /change %}',
      ].join('\n'));
      await expect(validateMarkdocAgainstSource(withReference.anchoredSource, edited)).rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT_STRUCTURE' });
      await expect(compileMarkdoc(withReference.anchoredSource, edited)).rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT_STRUCTURE' });
    },
    TIMEOUT_MS,
  );
});
