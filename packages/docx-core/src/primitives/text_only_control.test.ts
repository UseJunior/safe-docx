import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { addTrackedRangeComments } from './comments.js';
import { DocxDocument } from './document.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { createRevisionContext } from '../revisions/emit.js';

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const BINDING = '<w:dataBinding w:xpath="/ns0:root[1]/ns0:party[1]" w:storeItemID="{11111111-1111-4111-8111-111111111111}"/>';
const TEXT = '<w:alias w:val="Party"/><w:text/>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (properties: string, content: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const inline = (properties: string) => `<w:p>${run('Party: ')}${control(properties, run('ACME ') + run('Ltd'))}${run(' end')}</w:p>`;
const comment = { author: 'Ed', text: 'Check' };

async function load(bodyXml: string) {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml(bodyXml, [], { namespaces: { w15: W15 }, ignorablePrefixes: ['w15'] }));
  doc.insertParagraphBookmarks('test');
  const p = doc.getParagraphs()[0]!;
  return { doc, p, paragraphId: getParagraphBookmarkId(p)! };
}

/** The paragraph's text with `[ ]` for controls, `{ }` for a comment's range, `*` and `^` for the references. */
function layout(node: Node): string {
  const inner = Array.from(node.childNodes).map(layout).join('');
  switch ((node as Element).localName) {
    case 'sdt': return `[${inner}]`;
    case 'commentRangeStart': return '{';
    case 'commentRangeEnd': return '}';
    case 'commentReference': return '*';
    case 'footnoteReference': return '^';
    case 't': return node.textContent ?? '';
    default: return inner;
  }
}

const contexts = [['untracked', undefined], ['tracked', createRevisionContext({ author: 'Editor' })]] as const;
const refusal = expect.objectContaining({ code: 'UNSUPPORTED_EDIT', message: expect.stringContaining('alias "Party"') });

// @conformance ECMA-376 edition 5, Part 1 § 17.5.2.44
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
// @conformance ECMA-376 edition 5, Part 1 § 17.11.14
describe.each(contexts)('references beside content controls that hold only text (%s)', (_name, ctx) => {
  test.each([
    ['plain text', TEXT],
    ['date', '<w:date/>'],
    ['combo box', '<w:comboBox/>'],
    ['drop-down list', '<w:dropDownList/>'],
    ['bound plain text', `${BINDING}<w:text/>`],
    ['bound rich text', BINDING],
    ['bound rich text (Word 2013)', BINDING.replace('<w:', '<w15:')],
  ])('puts the comment and the footnote outside a %s control', async (_type, properties) => {
    const commented = await load(inline(properties));
    expect(await commented.doc.addComment({ paragraphId: commented.paragraphId, start: 7, end: 15, ...comment }, ctx)).toEqual({ commentId: 0 });
    expect(layout(commented.p)).toBe('Party: {[ACME Ltd]}* end');
    const noted = await load(inline(properties));
    await noted.doc.addFootnote({ paragraphId: noted.paragraphId, afterText: 'Ltd', text: 'Note' }, ctx);
    expect(layout(noted.p)).toBe('Party: [ACME Ltd]^ end');
  });

  test.each([
    ['part of the text', 7, 11, 'Party: {[ACME Ltd]}* end', true],
    ['the last part of the text', 12, 15, 'Party: {[ACME Ltd]}* end', true],
    ['text before and in the control', 2, 11, 'Pa{rty: [ACME Ltd]}* end', true],
    ['text in and after the control', 12, 17, 'Party: {[ACME Ltd] e}*nd', true],
    ['text before and all of the control', 2, 15, 'Pa{rty: [ACME Ltd]}* end', undefined],
    ['text around the control', 0, 19, '{Party: [ACME Ltd] end}*', undefined],
    ['text right before the control', 0, 7, '{Party: }*[ACME Ltd] end', undefined],
    ['text right after the control', 15, 19, 'Party: [ACME Ltd]{ end}*', undefined],
    ['part of the text right after the control', 15, 17, 'Party: [ACME Ltd]{ e}*nd', undefined],
    ['a point in the middle', 12, 12, 'Party: [ACME Ltd]{}* end', true],
    ['a point at the end', 15, 15, 'Party: [ACME Ltd]{}* end', undefined],
  ])('comments on %s', async (_range, start, end, expected, widened) => {
    const { doc, p, paragraphId } = await load(inline(TEXT));
    const result = await doc.addComment({ paragraphId, start, end, ...comment }, ctx);
    expect(layout(p)).toBe(expected);
    expect(result.widenedToContentControl).toBe(widened);
  });

  test('a point or a footnote at the start of the paragraph goes before the control', async () => {
    const xml = `<w:p>${control(TEXT, run('ACME'))}${run(' end')}</w:p>`;
    const commented = await load(xml);
    await commented.doc.addComment({ paragraphId: commented.paragraphId, start: 0, end: 0, ...comment }, ctx);
    expect(layout(commented.p)).toBe('{}*[ACME] end');
    const noted = await load(xml);
    await noted.doc.addFootnote({ paragraphId: noted.paragraphId, visibleOffset: 0, text: 'Note' }, ctx);
    expect(layout(noted.p)).toBe('^[ACME] end');
  });

  test.each([['within a run', 'AC'], ['between two runs', 'ACME ']])('refuses a footnote in the middle of the text, %s', async (_place, afterText) => {
    const { doc, p, paragraphId } = await load(inline(TEXT));
    const before = p.toString();
    await expect(doc.addFootnote({ paragraphId, afterText, text: 'Note' }, ctx)).rejects.toThrowError(refusal);
    expect(p.toString()).toBe(before);
  });

  test.each([
    ['paragraph', control(TEXT, `<w:p>${run('ACME')}</w:p>`)],
    ['table cell', `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr>${control(TEXT, `<w:tc><w:p>${run('ACME')}</w:p></w:tc>`)}</w:tr></w:tbl><w:p/>`],
  ])('refuses both when the control wraps the whole %s, and adds no parts', async (_wrapped, xml) => {
    const { doc, p, paragraphId } = await load(xml);
    const before = p.toString();
    await expect(doc.addComment({ paragraphId, ...comment }, ctx)).rejects.toThrowError(refusal);
    await expect(doc.addFootnote({ paragraphId, text: 'Note' }, ctx)).rejects.toThrowError(refusal);
    expect(p.toString()).toBe(before);
    expect(await doc.getComments()).toEqual([]);
    expect(await doc.getFootnotes()).toEqual([]);
  });

  test.each([
    ['rich text', '<w:richText/>'],
    ['group', '<w:group/>'],
    ['repeating section', `${BINDING.replace('<w:', '<w15:')}<w15:repeatingSection/>`],
  ])('still places references inside a %s control', async (_type, properties) => {
    const commented = await load(inline(properties));
    await commented.doc.addComment({ paragraphId: commented.paragraphId, start: 9, end: 11, ...comment }, ctx);
    expect(layout(commented.p)).toBe('Party: [AC{ME}* Ltd] end');
    const noted = await load(inline(properties));
    await noted.doc.addFootnote({ paragraphId: noted.paragraphId, afterText: 'AC', text: 'Note' }, ctx);
    expect(layout(noted.p)).toBe('Party: [AC^ME Ltd] end');
  });

  test('leaves the reference inside an outer rich-text control', async () => {
    const { doc, p, paragraphId } = await load(`<w:p>${control('<w:richText/>', run('a ') + control(TEXT, run('ACME')) + run(' b'))}</w:p>`);
    await doc.addComment({ paragraphId, start: 2, end: 6, ...comment }, ctx);
    expect(layout(p)).toBe('[a {[ACME]}* b]');
  });
});

// @conformance ECMA-376 edition 5, Part 1 § 17.5.2.44
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
describe('comments on a tracked revision inside a content control that holds only text', () => {
  const inserted = `<w:ins w:id="7" w:author="Ed" w:date="2026-01-01T00:00:00Z">${run('ACME')}</w:ins>`;
  const revision = { type: 'ins', id: '7' } as const;
  const params = [{ startRevision: revision, endRevision: revision, author: 'Ed', initials: 'E', date: '2026-01-01T00:00:00Z', text: 'Why' }];

  test('go around the control', async () => {
    const source = await buildDocxFromBodyXml(`<w:p>${run('Party: ')}${control(TEXT, inserted + run(' Ltd'))}</w:p>`);
    const doc = await DocxDocument.load(await addTrackedRangeComments(source, params));
    expect(layout(doc.getParagraphs()[0]!)).toBe('Party: {[ACME Ltd]}*');
  });

  test('may start in a paragraph that such a control wraps', async () => {
    const last = `<w:p><w:ins w:id="9" w:author="Ed" w:date="2026-01-01T00:00:00Z">${run('Next')}</w:ins></w:p>`;
    const source = await buildDocxFromBodyXml(control(TEXT, `<w:p>${inserted}</w:p>`) + last);
    const doc = await DocxDocument.load(await addTrackedRangeComments(source, [{ ...params[0]!, endRevision: { type: 'ins', id: '9' } }]));
    expect(doc.getParagraphs().map(layout)).toEqual(['{ACME', 'Next}*']);
  });

  test('are refused when the control wraps the paragraph', async () => {
    const source = await buildDocxFromBodyXml(control(TEXT, `<w:p>${inserted}</w:p>`));
    await expect(addTrackedRangeComments(source, params)).rejects.toThrowError(refusal);
  });
});
