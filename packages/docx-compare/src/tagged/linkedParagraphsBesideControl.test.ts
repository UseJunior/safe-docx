/**
 * Accept All merges a deleted paragraph into the paragraph after it. A
 * paragraph whose text was in a hyperlink keeps the emptied link and so stays
 * as a blank line when the block after it is a table or a content control.
 * Contents entries are such paragraphs, and moving a contents table into a
 * content control was refused (ukgov-msc-core-terms-v2.1-to-v2.2A, #1666).
 * Removing a content control that held links was refused too: the property
 * check read the merge with the control still in the way.
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { projectWithSurvivingMarkProperties } from './paragraphPropertyParity.js';

const INDENTED = '<w:pPr><w:ind w:left="720"/></w:pPr>';
const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const plain = (value: string, properties = '') => `<w:p>${properties}${run(value)}</w:p>`;
const linked = (value: string, properties = '') =>
  `<w:p>${properties}<w:hyperlink w:anchor="target">${run(value)}</w:hyperlink></w:p>`;
const control = (content: string, id = 7) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const table = (content: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${content}</w:tc></w:tr></w:tbl>`;

/** Each paragraph's container, properties and text, in document order. */
function paragraphs(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagName('w:p')).map((paragraph) => {
    const container = (paragraph.parentNode as Element).tagName;
    const indent = paragraph.getElementsByTagName('w:ind')[0]?.getAttribute('w:left') ?? '0';
    return `${container} ${indent} ${paragraph.textContent}`;
  });
}

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 */
describe('deleted paragraphs with links beside a content control or table', () => {
  const around = (content: string) => plain('Contents') + content + plain('The parties agree as follows.');
  const links = linked('Parties', INDENTED) + linked('Definitions', INDENTED);
  test.each([
    ['links are replaced by a content control', links, control(linked('Parties and terms') + linked('Notices'))],
    ['links and text are replaced by a content control', linked('Parties') + plain('Definitions'), control(plain('Notices'))],
    ['links are replaced by a table', linked('Parties') + plain('Definitions'), table(plain('Notices'))],
    ['a content control of links is replaced by links', control(links), linked('Notices') + linked('Schedules')],
    ['a content control of links is removed', control(links), ''],
    ['a content control of links is added', '', control(links)],
  ])('are accepted and rejected without a blank line when %s', async (_name, before, after) => {
    const [original, revised] = [await buildDocxFromBodyXml(around(before)), await buildDocxFromBodyXml(around(after))];
    const documentXml = async (document: Buffer) => (await DocxArchive.load(document)).getDocumentXml();
    const xml = await documentXml((await compareDocuments(original, revised, { author: 'Comparator' })).document);
    // Read as Word and the publication check do: a merge keeps the properties of the mark that stays.
    expect(paragraphs(projectWithSurvivingMarkProperties(xml, 'accept'))).toEqual(paragraphs(await documentXml(revised)));
    expect(paragraphs(projectWithSurvivingMarkProperties(xml, 'reject'))).toEqual(paragraphs(await documentXml(original)));
  });

  // Published before the check unwrapped controls: the deleted paragraphs end
  // at the deleted table, so the control's last style is not what survives.
  test('publish when the control around them and the table after it are removed', async () => {
    const CONTENTS_STYLE = '<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>';
    const inner = control(linked('Fees', CONTENTS_STYLE) + linked('Term') + linked('Notices'), 8);
    const last = plain('Definitions', CONTENTS_STYLE);
    const { document } = await compareDocuments(
      await buildDocxFromBodyXml(around(control(plain('Interpretation') + inner + last) + table(plain('Fees')))),
      await buildDocxFromBodyXml(around(plain('Interpretation') + inner + last)), { author: 'Comparator' });
    expect(document.length).toBeGreaterThan(0);
  });
});
