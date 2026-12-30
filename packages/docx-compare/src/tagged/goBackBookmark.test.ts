/**
 * Word writes the hidden bookmark `_GoBack` where somebody last typed. It says
 * nothing about the document, so it causes no tracked change. A deletion or an
 * insertion of it alone makes LibreOffice drop an empty paragraph on Accept
 * All or Reject All.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */

import { describe, expect, test, vi } from 'vitest';
import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts, completeField } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { elements, p, run, textBox, value } from '../testing/commentedDocuments.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { GO_BACK_BOOKMARK, removeGoBackBookmarks } from './goBackBookmark.js';
import { prepareInputs } from './preparedInputs.js';

const { W_NS, R_NS } = OOXML;
const start = (id: number, name = GO_BACK_BOOKMARK, more = '') => `<w:bookmarkStart w:id="${id}" w:name="${name}"${more}/>`;
const end = (id: number) => `<w:bookmarkEnd w:id="${id}"/>`;
const GO_BACK = start(7) + end(7);
const tracked = (kind: 'ins' | 'del', content: string) =>
  `<w:${kind} w:id="70" w:author="Ed" w:date="2026-01-01T00:00:00Z">${content}</w:${kind}>`;
const table = (...cells: string[]) => '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
  + `<w:tblGrid>${cells.map(() => '<w:gridCol w:w="2000"/>').join('')}</w:tblGrid><w:tr>`
  + `${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${cell}</w:tc>`).join('')}</w:tr></w:tbl>`;
const FIRST = p(run('First clause.'));
const LAST = p(run('Last clause.'));
const EMPTY = p('');

interface Stories { header?: string; footnotes?: string; relationships?: Array<{ id: string; type: string; target: string }> }
const ROOTS = { header: 'hdr', footnotes: 'footnotes' };

function build(bodyXml: string, { relationships = [], ...stories }: Stories = {}): Promise<Buffer> {
  const names = (['header', 'footnotes'] as const).filter((name) => stories[name] !== undefined);
  return buildDocxWithAncillaryParts({
    bodyXml,
    sectPrXml: `<w:sectPr>${stories.header === undefined ? '' : '<w:headerReference w:type="default" r:id="rId_header"/>'}</w:sectPr>`,
    relationships: [...names.map((name) => ({ id: `rId_${name}`, type: `${R_NS}/${name}`, target: `${name}.xml` })), ...relationships],
    parts: names.map((name) => ({
      path: `word/${name}.xml`,
      xml: `<w:${ROOTS[name]} xmlns:w="${W_NS}">${stories[name]}</w:${ROOTS[name]}>`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`,
    })),
  });
}

const STORIES = ['word/document.xml', 'word/header.xml', 'word/footnotes.xml'];
const CHANGES = ['ins', 'del', 'moveFrom', 'moveTo'];

async function storiesOf(document: Buffer): Promise<string[]> {
  const archive = await DocxArchive.load(document);
  return (await Promise.all(STORIES.map((path) => archive.getFile(path)))).filter((xml) => xml !== null);
}

/** Compare, hold both projections of the redline against the inputs, and list its changes and bookmarks. */
async function compare(original: Buffer, revised: Buffer) {
  const { result, bookmarkRenames } = await compareForProof(original, revised, { author: 'Comparison' });
  const { unrepresentedChanges } = result;
  expect(await finalPackageProofFailures(original, revised, result.document, { bookmarkRenames, unrepresentedChanges })).toEqual([]);
  await compareDocuments(original, revised, { revisionFidelity: true });
  const stories = await storiesOf(result.document);
  return {
    stats: result.stats,
    unrepresentedChanges: unrepresentedChanges ?? [],
    xml: stories.join(''),
    changes: stories.flatMap((xml) => elements(xml, ...CHANGES)).map((element) => `${element.localName} ${element.textContent}`),
    bookmarks: stories.flatMap((xml) => elements(xml, 'bookmarkStart')).map((element) => value(element, 'name')),
    ends: stories.flatMap((xml) => elements(xml, 'bookmarkEnd')).length,
  };
}

const footnotes = (content: string) => `<w:footnote w:id="1">${p(run('Note.'))}${content}</w:footnote>`;
const CITED = p(`${run('Cited.')}<w:r><w:footnoteReference w:id="1"/></w:r>`);

/** What each document holds, for documents that differ only in the bookmark. */
const cases: Array<[string, [string, Stories?], [string, Stories?]]> = [
  ['in an empty paragraph of the original only', [FIRST + p(GO_BACK) + LAST], [FIRST + EMPTY + LAST]],
  ['in an empty paragraph of the revised document only', [FIRST + EMPTY + LAST], [FIRST + p(GO_BACK) + LAST]],
  ['moved to another paragraph', [FIRST + p(GO_BACK) + LAST], [p(run('First ') + GO_BACK + run('clause.')) + EMPTY + LAST]],
  ['across two paragraphs', [p(start(7) + run('First clause.')) + p(end(7)) + LAST], [FIRST + EMPTY + LAST]],
  ['between blocks', [FIRST + GO_BACK + EMPTY + LAST], [FIRST + EMPTY + start(3) + LAST + end(3)]],
  ['over table cells', [table(p(start(7, GO_BACK_BOOKMARK, ' w:colFirst="0" w:colLast="1"')), EMPTY) + p(end(7))], [table(EMPTY, EMPTY) + EMPTY]],
  ['in a header', [FIRST, { header: p(run('Header.')) + p(GO_BACK) }], [FIRST, { header: p(run('Header.')) + EMPTY }]],
  ['in a footnote', [CITED, { footnotes: footnotes(EMPTY) }], [CITED, { footnotes: footnotes(p(GO_BACK)) }]],
  ['in a text box', [textBox(p(run('Boxed.')) + p(GO_BACK)) + LAST], [textBox(p(run('Boxed.')) + EMPTY) + LAST]],
  ['without its end mark', [FIRST + p(start(7)) + LAST], [FIRST + EMPTY + LAST]],
  ['alone in a tracked insertion of the original', [FIRST + p(tracked('ins', GO_BACK)) + LAST], [FIRST + EMPTY + LAST]],
  ['alone in a tracked deletion of the revised document', [FIRST + EMPTY + LAST], [FIRST + p(tracked('del', GO_BACK)) + LAST]],
  ['in both documents under another id', [FIRST + p(GO_BACK) + LAST], [FIRST + p(start(9) + end(9)) + LAST]],
];

/** @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2 */
describe("Word's _GoBack bookmark", () => {
  test.each(cases)('is no change: %s', async (_name, original, revised) => {
    const found = await compare(await build(...original), await build(...revised));
    expect(found).toMatchObject({ changes: [], bookmarks: [], ends: 0, unrepresentedChanges: [] });
    expect(found.stats).toMatchObject({ insertions: 0, deletions: 0, modifications: 0 });
  });

  test("leaves the words of an input's tracked change tracked", async () => {
    const original = await build(FIRST + p(run('Kept ') + tracked('ins', start(7) + run('added') + end(7))) + LAST);
    const revised = await build(FIRST + p(run('Kept ') + tracked('ins', run('added'))) + LAST);
    expect(await compare(original, revised)).toMatchObject({ changes: ['ins added'], bookmarks: [], ends: 0 });
  });

  test('does not hide a change of the words around it', async () => {
    const found = await compare(await build(p(run('Pay in ') + GO_BACK + run('ten days.')) + LAST), await build(p(run('Pay in five days.')) + LAST));
    expect(found.changes.sort()).toEqual(['del ten', 'ins five']);
  });

  test.each([
    ['a field', completeField(` REF ${GO_BACK_BOOKMARK} \\h `, 'here'), undefined],
    ['a field code in two runs', completeField(' REF _Go', 'here').replace('<w:fldChar w:fldCharType="separate"/>',
      '<w:instrText>Back \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/>'), undefined],
    ['a simple field in another case', `<w:fldSimple w:instr=" REF _goback ">${run('here')}</w:fldSimple>`, undefined],
    ['a link', `<w:hyperlink w:anchor="${GO_BACK_BOOKMARK}">${run('here')}</w:hyperlink>`, undefined],
    ['a link stored as a relationship', `<w:hyperlink r:id="rId_link" xmlns:r="${R_NS}">${run('here')}</w:hyperlink>`,
      { relationships: [{ id: 'rId_link', type: `${R_NS}/hyperlink`, target: `#${GO_BACK_BOOKMARK}` }] }],
    ['a link written with a character reference', `<w:hyperlink w:anchor="_GoB&#97;ck">${run('here')}</w:hyperlink>`, undefined],
    ['a field code before that of another field', completeField(` REF ${GO_BACK_BOOKMARK}`, 'here') + completeField('PAGE', '1'), undefined],
  ])('stays as it is when %s leads to it', async (_name, reference, stories) => {
    const original = await build(FIRST + p(run('See ') + reference) + p(GO_BACK) + LAST, stories);
    const revised = await build(FIRST + p(run('See ') + reference) + EMPTY + LAST, stories);
    const prepared = await prepareInputs(original, revised);
    expect([prepared.original === original, prepared.revised === revised]).toEqual([true, true]);
    // The other way round, the document without the reference keeps its bookmark too.
    const other = await prepareInputs(await build(p(GO_BACK)), original);
    expect((await storiesOf(other.original)).join('')).toContain(GO_BACK_BOOKMARK);
    const { result: { document } } = await compareForProof(original, revised, { author: 'Comparison' });
    expect((await storiesOf(document)).join('')).toContain('bookmarkStart');
  });

  test('stays as it is when a field code with a tracked change in it leads to it', async () => {
    // Only what is compared: a comparison refuses such a field for a bookmark of any name.
    const field = completeField(' REF _', 'here').replace('<w:r><w:fldChar w:fldCharType="separate"/>',
      `${tracked('del', '<w:r><w:delInstrText>Ref1</w:delInstrText></w:r>')}<w:r><w:instrText>GoBack</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/>`);
    const original = await build(p(field) + p(GO_BACK));
    expect((await prepareInputs(original, await build(p(field) + EMPTY))).original).toBe(original);
  });

  test('is left out beside an attribute that only has the same text', async () => {
    const control = `<w:sdt><w:sdtPr><w:alias w:val="${GO_BACK_BOOKMARK}"/><w:tag w:val="${GO_BACK_BOOKMARK}"/></w:sdtPr><w:sdtContent>${LAST}</w:sdtContent></w:sdt>`;
    expect(await compare(await build(FIRST + p(GO_BACK) + control), await build(FIRST + EMPTY + control)))
      .toMatchObject({ changes: [], bookmarks: [], ends: 0 });
  });

  test.each(['_Ref1', '_Toc1', '_Hlk1', 'q', '_GoBack2'])('is the only one left out: %s is still compared', async (name) => {
    const original = await build(FIRST + p(start(7, name) + end(7) + start(8) + end(8)) + LAST);
    const revised = await build(FIRST + p(GO_BACK) + LAST);
    const [before] = await storiesOf((await prepareInputs(original, revised)).original);
    expect(elements(before!, 'bookmarkStart', 'bookmarkEnd').map((mark) => `${mark.localName} ${value(mark, 'id')}`))
      .toEqual(['bookmarkStart 7', 'bookmarkEnd 7']);
    expect((await compare(original, revised)).bookmarks).toEqual(
      (await compare(await build(FIRST + p(start(7, name) + end(7)) + LAST), await build(FIRST + EMPTY + LAST))).bookmarks);
  });

  test.each([
    ['one after the other', start(7) + end(7) + start(7, 'q') + run('Text') + end(7), ['q']],
    ['one inside the other', start(7, 'q') + start(7) + end(7) + run('Text') + end(7), ['q', GO_BACK_BOOKMARK]],
    ['an end before both', end(7) + start(7) + end(7) + start(7, 'q') + run('Text') + end(7), ['q'], 2],
    ['one of them without an end', start(7) + start(7, 'q') + run('Text') + end(7), [GO_BACK_BOOKMARK, 'q'], 1],
  ])('keeps the marks of another bookmark with the same id: %s', async (_name, content, expected, ends = expected.length) => {
    const { original } = await prepareInputs(await build(p(content)), await build(p(run('Text'))));
    const [xml] = await storiesOf(original);
    expect(elements(xml!, 'bookmarkStart').map((mark) => value(mark, 'name'))).toEqual(expected);
    expect(elements(xml!, 'bookmarkEnd')).toHaveLength(ends);
  });

  test.each([
    ['its end has the same number in other digits', start(7).replace('"7"', '"007"') + end(7)],
    ['its end comes first', end(7) + start(7)],
    ['it has two starts', start(7) + start(7) + end(7)],
  ])('leaves no mark alone when %s', async (_name, marks) => {
    const [xml] = await storiesOf((await prepareInputs(await build(p(marks + run('Text'))), await build(p(run('Text'))))).original);
    expect(elements(xml!, 'bookmarkStart', 'bookmarkEnd')).toEqual([]);
  });

  test('is not searched for in parts that cannot be stories', async () => {
    const archive = await DocxArchive.load(await build(FIRST));
    archive.setFile('customXml/item1.xml', '<data/>');
    const read: string[] = [];
    const getFile = archive.getFile.bind(archive);
    archive.getFile = (path) => { read.push(path); return getFile(path); };
    expect(await removeGoBackBookmarks([archive])).toEqual([false]);
    expect(read.sort()).toEqual(['word/_rels/document.xml.rels', 'word/document.xml']);
  });

  test('is found in a header beside a broken part that nothing uses', async () => {
    const archive = await DocxArchive.load(await build(FIRST, { header: p(GO_BACK) }));
    archive.setFile('word/header99.xml', `<w:hdr xmlns:w="${W_NS}"><w:p>${GO_BACK}`);
    const { original } = await prepareInputs(await archive.save(), await build(FIRST, { header: EMPTY }));
    expect((await storiesOf(original)).join('')).not.toContain(GO_BACK_BOOKMARK);
  });

  test('is left out without a parser message for a part that the document does not have', async () => {
    const message = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await prepareInputs(await build(FIRST + p(GO_BACK)), await build(FIRST + EMPTY));
      expect(message.mock.calls).toEqual([]);
    } finally {
      message.mockRestore();
    }
  });

  test('leaves main relationships that are not XML for the comparison to report', async () => {
    const archive = await DocxArchive.load(await build(FIRST + p(GO_BACK)));
    archive.setFile('word/_rels/document.xml.rels', '<Relationships><Relationship');
    await expect(compareDocuments(await archive.save(), await build(FIRST + EMPTY)))
      .rejects.toMatchObject({ code: 'XML_PART_UNPARSEABLE' });
  });

  test('gives back the same bytes for documents without it, also if the text names it', async () => {
    const original = await build(FIRST + p(start(7, '_Ref1') + run('The bookmark _GoBack is hidden.') + end(7)));
    const revised = await build(LAST);
    const prepared = await prepareInputs(original, revised);
    expect([prepared.original === original, prepared.revised === revised]).toEqual([true, true]);
  });
});
