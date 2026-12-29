/**
 * The wording of a header or footer is tracked although something else in it
 * differs, and what cannot be tracked is listed with its words (#2124).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2124
 */
import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocuments } from '../index.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (contents: string): string => `<w:p>${contents}</w:p>`;
const link = (id: string, text: string): string => `<w:hyperlink r:id="${id}">${run(text)}</w:hyperlink>`;
const fieldChar = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const stamp = (separator: boolean): string => paragraph(
  fieldChar('begin') + '<w:r><w:instrText xml:space="preserve"> DOCVARIABLE stamp </w:instrText></w:r>' +
  (separator ? fieldChar('separate') : '') + fieldChar('end'));
/** An anchored line, as Word stores it: `docPr` ids change on an ordinary save. */
const line = (docPrId: number): string =>
  '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  `<wp:extent cx="914400" cy="9144"/><wp:docPr id="${docPrId}" name="Line"/>` +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:cNvCnPr/>' +
  '<wps:spPr><a:prstGeom prst="line"><a:avLst/></a:prstGeom></wps:spPr><wps:bodyPr/></wps:wsp>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** A one-section document whose footer holds `story`; `links` are its external relationships. */
async function withFooter(story: string, links: Record<string, string> = {}): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(paragraph(run('Body.')), [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>',
    '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'));
  archive.setFile('word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}"><Relationship Id="rIdFooter" Type="${R_NS}/footer" Target="footer1.xml"/></Relationships>`);
  archive.setFile('word/footer1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${story}</w:ftr>`);
  if (Object.keys(links).length > 0) {
    archive.setFile('word/_rels/footer1.xml.rels', `<Relationships xmlns="${PKG_NS}">${Object.entries(links).map(([id, target]) =>
      `<Relationship Id="${id}" Type="${R_NS}/hyperlink" Target="${target}" TargetMode="External"/>`).join('')}</Relationships>`);
  }
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
    '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'));
  return archive.save();
}

async function footerText(document: Uint8Array, project: (xml: string) => string): Promise<string> {
  const archive = await DocxArchive.load(Buffer.from(document));
  const paths = Array.from(parseXml((await archive.getFile('word/_rels/document.xml.rels'))!).getElementsByTagName('Relationship'))
    .filter((relationship) => relationship.getAttribute('Type')!.endsWith('/footer'))
    .map((relationship) => `word/${relationship.getAttribute('Target')}`);
  expect(paths).toHaveLength(1);
  return extractRoundTripComparisonText(project((await archive.getFile(paths[0]!))!)).trim();
}

const footerEntries = (result: Awaited<ReturnType<typeof compareDocuments>>) =>
  (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'footer');

describe('header and footer wording (#2124)', () => {
  /** A footer in a block content control with another tag: no revision records that, so it stays untracked. */
  const control = (tag: string, contents: string): string =>
    `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent>${paragraph(contents)}</w:sdtContent></w:sdt>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test.each([
    ['a field stored without its separator', stamp(true), stamp(false)],
    ['a picture with another id', paragraph(line(23)), paragraph(line(42))],
    ['a simple field stored as a complex one',
      paragraph(`<w:fldSimple w:instr=" PAGE ">${run('1')}</w:fldSimple>`),
      paragraph(fieldChar('begin') + '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
        fieldChar('separate') + run('1') + fieldChar('end'))],
  ])('tracks a changed year beside %s', async (_name, before, after) => {
    const original = await withFooter(paragraph(run('Last Updated October 2024')) + before);
    const revised = await withFooter(paragraph(run('Last Updated October 2025')) + after);
    // The check the MCP server uses passes as well.
    const result = await compareDocuments(original, revised, { author: 'Test', revisionFidelity: true });
    expect(await footerText(result.document, rejectAllChanges)).toContain('Last Updated October 2024');
    expect(await footerText(result.document, rejectAllChanges)).not.toContain('2025');
    expect(await footerText(result.document, acceptAllChanges)).toContain('Last Updated October 2025');
    expect(await footerText(result.document, acceptAllChanges)).not.toContain('2024');
    for (const entry of footerEntries(result)) expect(entry.wording).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
  test('tracks the words beside a link whose address changed, and the link', async () => {
    const original = await withFooter(paragraph(run('Version 2.0 of ') + link('rId1', 'the standard')), { rId1: 'https://example.com/2.0' });
    const revised = await withFooter(paragraph(run('Version 2.1 of ') + link('rId1', 'the standard')), { rId1: 'https://example.com/2.1' });
    const result = await compareDocuments(original, revised, { author: 'Test', revisionFidelity: true });
    expect(await footerText(result.document, rejectAllChanges)).toBe('Version 2.0 of the standard');
    expect(await footerText(result.document, acceptAllChanges)).toBe('Version 2.1 of the standard');
    expect(footerEntries(result)).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
  test('gives the redline and names both addresses when only the address of a link changed', async () => {
    const story = paragraph(link('rId1', 'the standard'));
    const original = await withFooter(story, { rId1: 'https://example.com/2.0' });
    const revised = await withFooter(story, { rId1: 'https://example.com/2.1' });
    const result = await compareDocuments(original, revised, { author: 'Test', revisionFidelity: true });
    expect(footerEntries(result)).toEqual([{
      scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'default',
      linkAddresses: [{ text: 'the standard', original: 'https://example.com/2.0', revised: 'https://example.com/2.1' }],
    }]);
    expect(formatUnrepresentedChangeWarnings(result.unrepresentedChanges).join('\n'))
      .toContain('The link "the standard" led to https://example.com/2.0 and now leads to https://example.com/2.1.');
  });

  // @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
  test('refuses a changed address that a picture uses as well, because only the text link is listed', async () => {
    const story = paragraph(link('rId1', 'the standard') + line(1).replace('name="Line"/>',
      'name="Line"><a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:id="rId1"/></wp:docPr>'));
    const original = await withFooter(story, { rId1: 'https://example.com/2.0' });
    const revised = await withFooter(story, { rId1: 'https://example.com/2.1' });
    const result = await compareDocuments(original, revised, { author: 'Test' });
    expect(footerEntries(result)).toEqual([expect.objectContaining({
      linkAddresses: [{ text: 'the standard', original: 'https://example.com/2.0', revised: 'https://example.com/2.1' }],
    })]);
    await expect(compareDocuments(original, revised, { author: 'Test', revisionFidelity: true }))
      .rejects.toMatchObject({ code: 'REVISION_FIDELITY_VIOLATION' });
  });

  test('names no link when the words of the links themselves were divided another way', async () => {
    const pair = (first: string, second: string) => paragraph(link('rId1', first) + link('rId2', second));
    const result = await compareDocuments(
      await withFooter(control('a', '') + pair('A', 'BC'), { rId1: 'https://example.com/1', rId2: 'https://example.com/2' }),
      await withFooter(control('b', '') + pair('AB', 'C'), { rId1: 'https://example.com/3', rId2: 'https://example.com/4' }),
      { author: 'Test' });
    expect(footerEntries(result)).toHaveLength(1);
    expect(footerEntries(result)[0]!.linkAddresses).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  test.each([
    ['an equation', (month: string) =>
      `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>${month}</m:t></m:r></m:oMath>`,
    'May', 'June'],
    ['a non-breaking hyphen', (hyphen: string) =>
      `<w:r><w:t>non</w:t>${hyphen ? '<w:noBreakHyphen/>' : ''}<w:t>payment</w:t></w:r>`, '\u2011', ''],
    ['a WordArt watermark', (words: string) =>
      `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="s1" style="width:200pt;height:50pt"><v:textpath on="t" string="${words}"/></v:shape></w:pict></w:r>`,
    'DRAFT', 'FINAL'],
    ['a tab at the end', (tab: string) => `${run('May')}${tab ? '<w:r><w:tab/></w:r>' : ''}`, '\t', ''],
  ])('gives the words of an untracked footer that differ in %s', async (_name, contents, before, after) => {
    const result = await compareDocuments(
      await withFooter(control('a', contents(before))), await withFooter(control('b', contents(after))), { author: 'Test' });
    const entries = footerEntries(result);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.wording?.original).toContain(before);
    expect(entries[0]!.wording?.revised).toContain(after);
    expect(entries[0]!.wording?.revised).not.toContain(before);
  });

  test('lists the old and the new words of a footer it cannot track, and the check still refuses it', async () => {
    const original = await withFooter(control('a', run('Draft of May')));
    const revised = await withFooter(control('b', run('Draft of June')));
    const result = await compareDocuments(original, revised, { author: 'Test' });
    expect(footerEntries(result)).toEqual([expect.objectContaining({
      sectionIndex: 0, role: 'default', wording: { original: 'Draft of May', revised: 'Draft of June' },
    })]);
    expect(formatUnrepresentedChangeWarnings(result.unrepresentedChanges).join('\n'))
      .toContain('Original text: "Draft of May". Revised text: "Draft of June".');
    await expect(compareDocuments(original, revised, { author: 'Test', revisionFidelity: true }))
      .rejects.toMatchObject({ code: 'REVISION_FIDELITY_VIOLATION' });
  });
});
