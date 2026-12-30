/**
 * compile writes each operation as tracked edits of its own (#1957), and a
 * deleted paragraph that its container cannot lose is emptied (#2069).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1957
 * @see https://github.com/UseJunior/safe-docx/issues/2069
 */
import { describe, expect, test, vi } from 'vitest';
import { DocxDocument, OOXML, getParagraphText, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, readZipText } from '@usejunior/docx-core/testing';
import * as comparison from '@usejunior/docx-compare/markdoc';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

vi.mock('@usejunior/docx-compare/markdoc', async (load) => {
  const actual = await load<typeof comparison>();
  return { ...actual, compareWithRevisionAttribution: vi.fn(actual.compareWithRevisionAttribution) };
});
const compareWhole = vi.mocked(comparison.compareWithRevisionAttribution);

const p = (text: string, pPr = '') => `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const centred = '<w:pPr><w:jc w:val="center"/></w:pPr>';
const cell = (content: string) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${rows.map((row) => `<w:tr>${cell(row)}</w:tr>`).join('')}</w:tbl>`;
const control = (content: string) => `<w:sdt><w:sdtPr><w:id w:val="77"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

/** Import a body, replace the named paragraphs (null deletes) and compile. */
async function edit(bodyXml: string, changes: Record<string, string | null>, extra: (id: (text: string) => string) => string = () => '') {
  const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(bodyXml));
  const scaffold = requireMarkdoc(imported.markdoc).scaffold;
  let markdoc = imported.markdoc;
  for (const [before, after] of Object.entries(changes)) {
    const paragraph = scaffold.find((item) => item.originalText === before)!;
    const block = new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`, 'u');
    markdoc = markdoc.replace(block, [
      `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="edit-${paragraph.id}" format="inherit-source-paragraph" %}`,
      '{% before %}', before, '{% /before %}', '{% after %}', ...(after === null ? [] : [after]), '{% /after %}', '{% /change %}',
    ].join('\n'));
  }
  markdoc += extra((text) => scaffold.find((item) => item.originalText === text)!.id);
  const result = await compileMarkdoc(imported.anchoredSource, markdoc, { rationaleComments: { author: 'Reviewer', initials: 'R' } });
  return { source: imported.anchoredSource, ...result };
}

/** Every body paragraph's text and alignment, in the given view. */
async function paragraphs(buffer: Buffer, view?: 'acceptChanges' | 'rejectChanges'): Promise<string[]> {
  const document = await DocxDocument.load(buffer);
  if (view) await document[view]();
  const xml = parseXml((await readZipText((await document.toBuffer({ cleanBookmarks: false })).buffer, 'word/document.xml'))!);
  return (Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'p')) as Element[]).map((paragraph) =>
    `${getParagraphText(paragraph)}|${paragraph.getElementsByTagNameNS(OOXML.W_NS, 'jc')[0]?.getAttribute('w:val') ?? ''}`);
}

describe('compile writes tracked edits directly', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('text, paragraph and row operations make no whole-document comparison', async () => {
    compareWhole.mockClear();
    const body = p('Alpha term.') + p('Old clause.') + table(p('Row one'), p('Row two')) + p('End.');
    const result = await edit(body, { 'Alpha term.': 'Beta term.', 'Old clause.': null }, (id) => [
      '', `{% insert-after anchor="${id('End.')}" edit="new-end" style-source="${id('End.')}" %}`, '{% after %}', 'New ending.', '{% /after %}', '{% /insert-after %}',
      `{% delete-table-row anchor="${id('Row one')}" edit="row" /%}`, '',
    ].join('\n'));
    expect(compareWhole).not.toHaveBeenCalled();
    expect(result.certificate.passed).toBe(true);
    expect(await paragraphs(result.tracked, 'acceptChanges')).toEqual(await paragraphs(result.clean));
    expect(await paragraphs(result.tracked, 'rejectChanges')).toEqual(await paragraphs(result.source));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  test('a new table column is still tracked by comparison', async () => {
    compareWhole.mockClear();
    const result = await edit(table(p('Cell')) + p('End.'), {}, (id) =>
      `\n{% insert-table-column anchor="${id('Cell')}" width-twips=1200 edit="column" %}\n{% column-cell text="New" /%}\n{% /insert-table-column %}\n`);
    expect(compareWhole).toHaveBeenCalledTimes(1);
    expect(result.certificate.passed).toBe(true);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each<[string, string, string[], string[]]>([
    ['the only paragraph of the body', p('Gone', centred), ['Gone'], ['|center']],
    ['the only paragraph of a content control', p('A') + control(p('Gone', centred)) + p('B'), ['Gone'], ['A|', '|center', 'B|']],
    ['the last paragraph, after a table', p('A') + table(p('Cell')) + p('Gone', centred), ['Gone'], ['A|', 'Cell|', '|center']],
    ['the paragraph between two tables', table(p('One')) + p('Gone', centred) + table(p('Two')) + p('B'), ['Gone'], ['One|', '|center', 'Two|', 'B|']],
    ['every paragraph of the body', p('Gone', centred) + p('Also'), ['Gone', 'Also'], ['|']],
    ['both paragraphs after a table', table(p('Cell')) + p('Gone', centred) + p('Also'), ['Gone', 'Also'], ['Cell|', '|']],
    ['both paragraphs between two tables', table(p('One')) + p('Gone', centred) + p('Also') + table(p('Two')) + p('B'), ['Gone', 'Also'], ['One|', '|', 'Two|', 'B|']],
    ['one of two in a content control', control(p('Gone', centred) + p('Kept')) + p('B'), ['Gone'], ['Kept|', 'B|']],
    ['a paragraph between two others', p('A') + p('Gone', centred) + p('B'), ['Gone'], ['A|', 'B|']],
  ])('deleting %s', async (_name, body, gone, expected) => {
    const result = await edit(body, Object.fromEntries(gone.map((text) => [text, null])));
    expect(result.certificate.passed).toBe(true);
    expect(await paragraphs(result.clean)).toEqual(expected);
    expect(await paragraphs(result.tracked, 'acceptChanges')).toEqual(expected);
    expect(await paragraphs(result.tracked, 'rejectChanges')).toEqual(await paragraphs(result.source));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test.each<[string, string]>([
    ['a picture', '<w:r><w:pict/></w:r>'],
    ['an equation', '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>'],
    ['a note reference', '<w:r><w:endnoteReference w:id="1"/></w:r>'],
  ])('%s between two replaced words is kept, and the words are replaced one by one', async (_name, between) => {
    const body = `<w:p><w:r><w:t>Alpha one</w:t></w:r>${between}<w:r><w:t xml:space="preserve"> two three.</w:t></w:r></w:p>`;
    const result = await edit(body, { 'Alpha one two three.': 'Alpha uno dos three.' });
    const xml = parseXml((await readZipText(result.tracked, 'word/document.xml'))!);
    const deleted = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'del')) as Element[];
    expect(deleted.map((deletion) => deletion.textContent)).toEqual(['one', 'two']);
    const name = /<(?:w|m):(pict|oMath|endnoteReference)/u.exec(between)![1]!;
    const kept = (Array.from(xml.getElementsByTagName('*')) as Element[]).filter((element) => element.localName === name);
    expect(kept).toHaveLength(1);
    expect(deleted.some((deletion) => deletion.contains(kept[0]!))).toBe(false);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test.each<[string, string, string[]]>([
    ['every paragraph it covers', p('B'), ['One', 'Two', 'Three']],
    ['every paragraph it covers, at the end of the document', '', ['One', 'Two', 'Three']],
    ['every paragraph it covers, last one first', p('B'), ['Three', 'Two', 'One']],
    ['its first two paragraphs', p('B'), ['One', 'Two']],
    ['its last paragraph, before a table', table(p('Cell')) + p('B'), ['Three']],
  ])('deleting %s keeps a bookmark that covers three paragraphs', async (_name, tail, gone) => {
    const body = p('A') + '<w:p><w:bookmarkStart w:id="900" w:name="span"/><w:r><w:t>One</w:t></w:r></w:p>' + p('Two')
      + '<w:p><w:r><w:t>Three</w:t></w:r><w:bookmarkEnd w:id="900"/></w:p>' + tail;
    const result = await edit(body, Object.fromEntries(gone.map((text) => [text, null])));
    expect(result.certificate.passed).toBe(true);
    const clean = (await readZipText(result.clean, 'word/document.xml'))!;
    expect(clean.match(/w:name="span"/gu)).toHaveLength(1);
    expect(clean.indexOf('w:name="span"')).toBeLessThan(clean.indexOf('<w:bookmarkEnd w:id="900"/>'));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
  test.each<[string, string, string[], string | null]>([
    ['a bookmarked paragraph that stays between two tables, and the one before it', table(p('Cell')) + p('Gone')
      + '<w:p><w:bookmarkStart w:id="900" w:name="span"/><w:r><w:t>Also</w:t></w:r><w:bookmarkEnd w:id="900"/></w:p>' + table(p('Two')) + p('B'), ['Gone', 'Also'], null],
    ['a commented, bookmarked paragraph', '<w:p><w:bookmarkStart w:id="900" w:name="span"/><w:r><w:t>Gone</w:t></w:r><w:bookmarkEnd w:id="900"/></w:p>' + p('B'), ['Gone'], 'Gone'],
    ['a commented paragraph with a permission', '<w:p><w:permStart w:id="7" w:edGrp="everyone"/><w:r><w:t>Gone</w:t></w:r><w:permEnd w:id="7"/></w:p>' + p('B'), ['Gone'], 'Gone'],
    ['the start of a permission', '<w:p><w:permStart w:id="7" w:edGrp="everyone"/><w:r><w:t>Gone</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r><w:permEnd w:id="7"/></w:p>', ['Gone'], null],
    ['the end of a permission, last in the body', '<w:p><w:permStart w:id="7" w:edGrp="everyone"/><w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>Gone</w:t></w:r><w:permEnd w:id="7"/></w:p>', ['Gone'], null],
  ])('deleting %s leaves the same ranges in the clean copy and after Accept All (#2138)', async (_name, body, gone, commented) => {
    const result = await edit(body, Object.fromEntries(gone.map((text) => [text, null])), (id) => commented === null ? ''
      : `\n{% rationale for="edit-${id(commented)}" visibility="external-facing" %}\nWhy it goes.\n{% /rationale %}\n`);
    expect(result.certificate.passed).toBe(true);
    const accepted = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    const ranges = (xml: string) => Array.from(xml.matchAll(/<w:(p|tbl|bookmarkStart|bookmarkEnd|permStart|permEnd)[ />](?:[^>]*?w:(?:name|id)="([^"]*)")?/gu))
      .map(([, name, id]) => `${name} ${name!.startsWith('p') && name !== 'p' ? id : ''}`).filter((entry) => !entry.startsWith('bookmark'));
    const spans = (xml: string) => xml.match(/w:name="span"/gu)?.length ?? 0;
    const clean = (await readZipText(result.clean, 'word/document.xml'))!;
    const after = (await readZipText((await accepted.toBuffer({ cleanBookmarks: false })).buffer, 'word/document.xml'))!;
    expect(ranges(after)).toEqual(ranges(clean));
    expect(spans(after)).toBe(spans(clean));
    expect(after.match(/<w:permStart/gu)?.length).toBe(after.match(/<w:permEnd/gu)?.length);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a deleted paragraph takes its equation with it', async () => {
    const equation = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>';
    const result = await edit(p('A') + `<w:p><w:r><w:t>Gone</w:t></w:r>${equation}</w:p>` + p('B'), { Gone: null });
    const accepted = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    const xml = (await readZipText((await accepted.toBuffer({ cleanBookmarks: false })).buffer, 'word/document.xml'))!;
    expect(xml).not.toContain('oMath>');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('formatting declared for new text is part of the insertion; on kept text it is a formatting change', async () => {
    const result = await edit(p('Draft term here.'), {
      'Draft term here.': '{% run-format highlight="yellow" %}Final{% /run-format %} {% retain-format underline="single" %}term{% /retain-format %} here.',
    });
    const xml = parseXml((await readZipText(result.tracked, 'word/document.xml'))!);
    const changes = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'rPrChange')) as Element[];
    expect(changes.map((change) => (change.parentNode!.parentNode as Element).textContent)).toEqual(['term']);
    const deleted = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'delText')) as Element[];
    expect(deleted.map((text) => text.textContent)).toEqual(['Draft']);
  });
});
