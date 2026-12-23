/**
 * Regenerating a contents table renames every entry's `_Toc` bookmark, so the
 * paragraph that opens the `TOC` field differs between the documents while the
 * one that closes it can be unchanged. With an entry added or removed too, the
 * entries do not pair by position. Tracked apart, the redline held a
 * deleted and an inserted `begin` for one unrevised `end`. Each projection
 * nested, so every check passed, but Word pairs field characters across the
 * whole redline and its Reject All left the contents table as text with the
 * field code showing (seriesseedfi-sha-no-investors-2020-to-2021, #1666).
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, completeField, fldChar, instrText } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const VML = { namespaces: { v: 'urn:schemas-microsoft-com:vml' } };
const TOC = 'TOC \\o "1-1" \\h';
const p = (content: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${content}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const entry = (title: string, bookmark: string, page: string) =>
  `<w:hyperlink w:anchor="${bookmark}">${text(title)}<w:r><w:tab/></w:r>${completeField(`PAGEREF ${bookmark} \\h`, page)}</w:hyperlink>`;

/** The assembled redline is held to its sources a second time when a text box changed. */
const textBox = (value: string) =>
  p(`<w:r><w:pict><v:shape style="width:200pt;height:60pt"><v:textbox><w:txbxContent>${p(text(value))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`);

/** A contents table whose field opens in its first entry and closes in the heading after it. */
function contents(options: {
  prefix: string; titles?: readonly string[]; code?: string; style?: string; closing?: string;
  /** Paragraph properties of the first entry after its style, which opens the field. */
  opening?: string;
}): string {
  const { prefix, titles = ['Parties', 'Definitions', 'Notices'], code = TOC, style = 'TOC1', closing = 'Schedules', opening = '' } = options;
  const open = fldChar('begin') + instrText(` ${code} `) + fldChar('separate');
  return p(text('Contents')) +
    titles.map((title, index) => p((index === 0 ? open : '') + entry(title, `_Toc${prefix}${index}`, String(index + 3)), style)
      .replace('</w:pPr>', `${index === 0 ? opening : ''}</w:pPr>`)).join('') +
    p(fldChar('end') + text(closing)) + p(text('The parties agree as follows.'));
}

const documentXml = async (document: Buffer) => (await DocxArchive.load(document)).getDocumentXml();

/** Each field as Word pairs its characters across the whole redline: how its begin and its end are tracked. */
function fields(xml: string): string[] {
  const open: string[] = [];
  const found: string[] = [];
  for (const character of Array.from(parseXml(xml).getElementsByTagName('w:fldChar'))) {
    let tracked = 'kept';
    for (let node = character.parentNode as Element | null; node && node.tagName !== 'w:p'; node = node.parentNode as Element | null) {
      if (node.tagName === 'w:ins' || node.tagName === 'w:del') tracked = node.tagName.slice(2);
    }
    const type = character.getAttribute('w:fldCharType');
    if (type === 'begin') open.push(tracked);
    if (type === 'end') found.push(`${open.pop() ?? 'none'}-${tracked}`);
  }
  return [...found, ...open.map((tracked) => `${tracked}-none`)];
}

/** Field characters, field codes and text in document order, by paragraph, however the text is split into runs. */
function reading(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagName('w:p')).map((paragraph) =>
    Array.from(paragraph.getElementsByTagName('*'))
      .filter((node) => ['w:fldChar', 'w:instrText', 'w:t', 'w:tab'].includes(node.tagName))
      .map((node) => node.tagName === 'w:t' ? node.textContent : `<${node.getAttribute('w:fldCharType') ?? node.textContent}>`)
      .join(''));
}

const FEWER = ['Parties', 'Notices'];
const MATCHED = new Set(['kept-kept', 'ins-ins', 'del-del']);

async function compare(before: string, after: string, options: { ignoreFormatting?: boolean } = {}): Promise<string> {
  const [original, revised] = [await buildDocxFromBodyXml(before, [], VML), await buildDocxFromBodyXml(after, [], VML)];
  const { document, unrepresentedChanges } = await compareDocuments(original, revised, { author: 'Comparator', ...options });
  expect(await finalPackageProofFailures(original, revised, document, { schema: false, unrepresentedChanges })).toEqual([]);
  return documentXml(document);
}

/** Every field's two ends are tracked alike, and Accept All and Reject All restore the documents. */
async function expectWholeFields(before: string, after: string): Promise<void> {
  const xml = await compare(before, after);
  expect(fields(xml).filter((field) => !MATCHED.has(field))).toEqual([]);
  expect(reading(rejectAllChanges(xml))).toEqual(reading(await documentXml(await buildDocxFromBodyXml(before, [], VML))));
  expect(reading(acceptAllChanges(xml))).toEqual(reading(await documentXml(await buildDocxFromBodyXml(after, [], VML))));
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.18 */
describe('a field that begins or ends in a changed paragraph', () => {
  const table = contents({ prefix: '100' });
  test.each([
    ['the entries are regenerated and one is removed', table, contents({ prefix: '200', titles: FEWER })],
    ['the entries are regenerated and one is added', contents({ prefix: '100', titles: FEWER }), contents({ prefix: '200' })],
    ['the field code changes too', table, contents({ prefix: '200', titles: FEWER, code: 'TOC \\o "1-2" \\h' })],
    ['only the closing paragraph and the entries before it change', table,
      contents({ prefix: '100', titles: ['Parties', 'Interpretation'], closing: 'Annexes' })],
    ['the style is the same one under another language\'s style ID', contents({ prefix: '100', style: 'Sisluet1' }), contents({ prefix: '200', titles: FEWER })],
    ['the style ID differs and a text box changed too',
      contents({ prefix: '100', style: 'Sisluet1' }) + textBox('Draft of July'), contents({ prefix: '200', titles: FEWER }) + textBox('Draft of August')],
    ['the original names the style by a contents ID and the revision does not',
      contents({ prefix: '100', titles: FEWER }), contents({ prefix: '200', style: 'Sisluet1' })],
    ['that change comes with a changed text box', contents({ prefix: '100', titles: FEWER }) + textBox('Draft of July'),
      contents({ prefix: '200', style: 'Sisluet1' }) + textBox('Draft of August')],
  ])('stays one field when %s', async (_name, before, after) => {
    await expectWholeFields(before, after);
  });

  // The opening paragraphs pair only when the paragraphs that close the field
  // do. An end tracked as deleted and inserted needs a begin tracked so too.
  const open = fldChar('begin') + instrText(' IF 1 = 1 ') + fldChar('separate');
  const end = fldChar('end');
  const FIRST_HALF = 'The lender may assign any of its rights under this agreement to an affiliate at any time';
  const SECOND_HALF = ' and the borrower shall execute every document that the lender reasonably requests for that purpose without delay.';
  const control = (value: string) => `<w:sdt><w:sdtPr><w:tag w:val="a"/></w:sdtPr><w:sdtContent>${p(text(value))}</w:sdtContent></w:sdt>`;
  test.each([
    ['its end moves up past an unchanged paragraph',
      [open + text('Parties to the deal'), text('Definitions of terms'), text('Notices to parties'), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals of fact'), text('Definitions of terms'), end, text('Notices to parties'), text('Schedules')]],
    ['its begin moves up past an unchanged paragraph',
      [text('Recitals'), text('Definitions of terms'), open + text('Notices to parties'), text('Governing law'), end + text('Schedules to it')],
      [open + text('Recitals'), text('Definitions of terms'), text('Notices to parties'), text('Governing law'), text('Added clause'), end + text('Schedules to this')]],
    ['a changed content control moves from before its end to after it',
      [open + text('Parties to the deal'), text('Definitions of terms'), control('Boxed one.'), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals added.'), text('Definitions of terms'), end + text('Annexes'), control('Boxed two.'), text('Extra.')]],
    ['a changed content control moves from before its begin to after it',
      [text('Preface'), control('Boxed one.'), open + text('Parties to the deal'), text('Definitions of terms'), end + text('Schedules')],
      [text('Preface'), text('Extra.'), open + text('The Parties to the deal'), control('Boxed two.'), text('Definitions of terms'), text('Recitals added.'), end + text('Annexes')]],
    ['another field nests in it and both its ends change',
      [open + text('Parties to the deal'), open + text('Inner') + end, text('Definitions of terms'), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals added.'), open + text('Inner') + end, text('Definitions of terms'), text('More.'), end + text('Schedules to it')]],
    ['its end moves up past a paragraph that is split',
      [open + text('Parties to the deal'), text('Definitions of terms'), text(FIRST_HALF + SECOND_HALF), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals added.'), text('Definitions of terms'), end + text('Annexes'), text(FIRST_HALF), text(SECOND_HALF)]],
    ['its end moves up past two paragraphs that are merged',
      [open + text('Parties to the deal'), text('Definitions of terms'), text(FIRST_HALF), text(SECOND_HALF), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals added.'), text('Definitions of terms'), end + text('Annexes'), text(FIRST_HALF + SECOND_HALF)]],
    ['its end moves up past an unchanged paragraph and another field nests in it',
      [open + text('Parties to the deal'), open + text('Inner') + end, text('Notices to parties'), end + text('Schedules')],
      [open + text('The Parties to the deal'), text('Recitals of fact'), open + text('Inner') + end, end, text('Notices to parties'), text('Schedules')]],
    ['its closing paragraph is followed by a changed one that opens another field',
      [open + text('Parties to the deal'), text('Definitions of terms'), end + text('Schedules'), open + text('Second old'), text('Kept inside it.'), end + text('Close two')],
      [open + text('The Parties to the deal'), text('Recitals added.'), text('Definitions of terms'), end + text('Annexes'), open + text('Second new words'), text('Kept inside it.'), end + text('Close two')]],
  ])('is tracked whole when %s', async (_name, before, after) => {
    const paragraphs = (contentsOf: readonly string[]) => [...contentsOf, text('The end.')]
      .map((content) => content.startsWith('<w:sdt>') ? content : p(content)).join('');
    await expectWholeFields(paragraphs(before), paragraphs(after));
  });

  // One published paragraph mark cannot be a pending insertion for one side only (#1565).
  const PENDING = '<w:rPr><w:ins w:id="901" w:author="Earlier" w:date="2020-01-01T00:00:00Z"/></w:rPr>';
  test('publishes when only the revised paragraph mark is a pending insertion', async () => {
    await compare(table, contents({ prefix: '200', titles: FEWER, opening: PENDING }));
  });

  test('publishes when only the revised mark of the closing paragraph is a pending insertion', async () => {
    const closing = (xml: string) => xml.replace(`<w:p>${fldChar('end')}`, `<w:p><w:pPr>${PENDING}</w:pPr>${fldChar('end')}`);
    await compare(table, closing(contents({ prefix: '200', titles: FEWER, closing: 'Annexes' })));
  });

  test.each(['original', 'revised'])('publishes when the style of the %s opening paragraph is a pending change', async (side) => {
    const opening = '<w:pPrChange w:id="902" w:author="Earlier" w:date="2020-01-01T00:00:00Z"><w:pPr><w:pStyle w:val="Normal"/></w:pPr></w:pPrChange>';
    await compare(contents({ prefix: '100', ...(side === 'original' ? { opening } : {}) }),
      contents({ prefix: '200', titles: FEWER, ...(side === 'revised' ? { opening } : {}) }));
  });

  test('keeps a pending insertion of the original out of a recorded format change', async () => {
    const xml = await compare(contents({ prefix: '100', opening: PENDING }), contents({ prefix: '200', titles: FEWER }));
    const snapshots = Array.from(parseXml(xml).getElementsByTagName('w:rPrChange'));
    expect(snapshots.filter((snapshot) => snapshot.getElementsByTagName('w:ins').length > 0)).toEqual([]);
  });

  // Reject All keeps the revised style here, so the page number would be read
  // as text on one side and as its field on the other.
  test('publishes without format comparison when only one style is a contents style', async () => {
    await compare(contents({ prefix: '100', style: 'Normal' }), contents({ prefix: '200', titles: FEWER }), { ignoreFormatting: true });
  });
});
