import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxDocument } from './document.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { createRevisionContext } from '../revisions/emit.js';
import { getParagraphText, replaceParagraphTextRange } from './text.js';

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const BINDING = '<w:dataBinding w:prefixMappings="xmlns:ns0=\'urn:sdtcheck\'" w:xpath="/ns0:root[1]/ns0:party[1]" w:storeItemID="{11111111-1111-4111-8111-111111111111}"/>';
const W15_BINDING = BINDING.replace('<w:dataBinding', '<w15:dataBinding');
const NAMES = '<w:alias w:val="Party"/><w:tag w:val="party"/>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (properties: string, content: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const inline = (properties: string) =>
  `<w:p>${run('Party: ')}${control(properties, run('BOUND VALUE'))}${run('.')}</w:p>`;

async function load(bodyXml: string): Promise<DocxDocument> {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml(bodyXml, [], { namespaces: { w15: W15 }, ignorablePrefixes: ['w15'] }));
  doc.insertParagraphBookmarks('test');
  return doc;
}

const refusal = expect.objectContaining({ code: 'DATA_BOUND_CONTENT_CONTROL' });

// @conformance ECMA-376 edition 5, Part 1 § 17.5.2.6
describe('text edits in data-bound content controls', () => {
  test.each([
    ['plain text', `${NAMES}${BINDING}<w:text/>`],
    ['rich text', `${NAMES}${BINDING}`],
    ['rich text with the Word 2013 binding', `${NAMES}${W15_BINDING}`],
  ])('refuses new text in a bound %s control and changes nothing', async (_name, properties) => {
    const p = (await load(inline(properties))).getParagraphs()[0]!;
    const before = p.toString();
    for (const ctx of [undefined, createRevisionContext({ author: 'Editor' })]) {
      expect(() => replaceParagraphTextRange(p, 7, 12, 'EDITED', ctx)).toThrowError(refusal);
      expect(() => replaceParagraphTextRange(p, 9, 9, 'X', ctx)).toThrowError(refusal);
      expect(() => replaceParagraphTextRange(p, 0, 12, 'EDITED', ctx)).toThrowError(refusal);
    }
    expect(p.toString()).toBe(before);
  });

  test('names the control and its binding', async () => {
    const p = (await load(inline(`${NAMES}${BINDING}<w:text/>`))).getParagraphs()[0]!;
    expect(() => replaceParagraphTextRange(p, 7, 18, 'EDITED'))
      .toThrow('(alias "Party", tag "party"), bound to /ns0:root[1]/ns0:party[1]');
    const unnamed = (await load(inline(`${BINDING}<w:text/>`))).getParagraphs()[0]!;
    expect(() => replaceParagraphTextRange(unnamed, 7, 18, 'EDITED')).toThrow('(no alias or tag)');
  });

  test('an outer binding covers the controls inside it', async () => {
    const p = (await load(`<w:p>${run('A ')}${control(W15_BINDING, control('<w:text/>', run('inner')))}</w:p>`)).getParagraphs()[0]!;
    expect(() => replaceParagraphTextRange(p, 2, 7, 'new')).toThrowError(refusal);
  });

  test('keeps text edits on both sides of the control', async () => {
    const p = (await load(inline(`${NAMES}${BINDING}<w:text/>`))).getParagraphs()[0]!;
    replaceParagraphTextRange(p, 18, 18, ' Ltd');
    replaceParagraphTextRange(p, 7, 7, 'The ');
    replaceParagraphTextRange(p, 0, 5, 'Buyer');
    expect(getParagraphText(p)).toBe('Buyer: The BOUND VALUE Ltd.');
    expect(p.getElementsByTagName('w:sdtContent').item(0)!.textContent).toBe('BOUND VALUE');
  });

  test('refuses text appended to a control that ends its paragraph', async () => {
    const p = (await load(`<w:p>${run('Party: ')}${control(`${BINDING}<w:text/>`, run('BOUND VALUE'))}</w:p>`)).getParagraphs()[0]!;
    expect(() => replaceParagraphTextRange(p, 18, 18, ' Ltd')).toThrowError(refusal);
  });

  test('refuses text put before a control that starts its paragraph', async () => {
    const p = (await load(`<w:p>${control(`${BINDING}<w:text/>`, run('BOUND VALUE'))}${run('.')}</w:p>`)).getParagraphs()[0]!;
    expect(() => replaceParagraphTextRange(p, 0, 0, 'The ')).toThrowError(refusal);
  });

  test('puts text after the control only when a run follows it directly', async () => {
    const text = async (after: string) => {
      const p = (await load(`<w:p>${control(`${BINDING}<w:text/>`, run('BOUND'))}${after}</w:p>`)).getParagraphs()[0]!;
      replaceParagraphTextRange(p, 5, 5, ' Ltd');
      return getParagraphText(p);
    };
    expect(await text(run('.'))).toBe('BOUND Ltd.');
    expect(await text(`<w:bookmarkStart w:id="50" w:name="here"/><w:bookmarkEnd w:id="50"/>${run('.')}`)).toBe('BOUND Ltd.');

    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>'
      + `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('3')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    await expect(text(field)).rejects.toThrowError(refusal);
    await expect(text(`<w:hyperlink w:anchor="here">${run('link')}</w:hyperlink>`)).rejects.toThrowError(refusal);
    await expect(text(`<w:r><w:footnoteReference w:id="1"/></w:r>${run('.')}`)).rejects.toThrowError(refusal);
  });

  test.each([
    ['untracked', undefined],
    ['tracked', createRevisionContext({ author: 'Editor' })],
  ])('allows an %s formatting change that keeps the text', async (_name, ctx) => {
    const p = (await load(inline(`${NAMES}${BINDING}<w:text/>`))).getParagraphs()[0]!;
    replaceParagraphTextRange(p, 7, 12, [{ text: 'BOUND', addRunProps: { bold: true } }], ctx);
    expect(getParagraphText(p)).toBe('Party: BOUND VALUE.');
    expect(p.getElementsByTagName('w:b').length).toBe(1);
  });

  test('allows edits in an unbound control and directly in a repeating section item', async () => {
    const unbound = (await load(inline(`${NAMES}<w:text/>`))).getParagraphs()[0]!;
    replaceParagraphTextRange(unbound, 7, 18, 'EDITED');
    expect(getParagraphText(unbound)).toBe('Party: EDITED.');

    const doc = await load(control(`${W15_BINDING}<w15:repeatingSection/>`, control('<w15:repeatingSectionItem/>', `<w:p>${run('Label')}</w:p>`)));
    replaceParagraphTextRange(doc.getParagraphs()[0]!, 0, 5, 'Name');
    expect(getParagraphText(doc.getParagraphs()[0]!)).toBe('Name');
  });

  test('refuses a paragraph inserted inside a bound block control, but not after an inline one', async () => {
    const doc = await load(control(`${NAMES}${BINDING}`, `<w:p>${run('BOUND VALUE')}</w:p>`) + inline(`${NAMES}${BINDING}<w:text/>`));
    const [inBlock, withInline] = doc.getParagraphs().map((p) => getParagraphBookmarkId(p)!) as [string, string];
    for (const relativePosition of ['BEFORE', 'AFTER'] as const) {
      expect(() => doc.insertParagraph({ positionalAnchorNodeId: inBlock, relativePosition, newText: 'New' })).toThrowError(refusal);
    }
    doc.insertParagraph({ positionalAnchorNodeId: withInline, relativePosition: 'AFTER', newText: 'New' });
    expect(doc.getParagraphs().map(getParagraphText)).toEqual(['BOUND VALUE', 'Party: BOUND VALUE.', 'New']);
  });
});
