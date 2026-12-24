/**
 * Word cannot remove the last paragraph break of a table cell, content control
 * or document. When the paragraphs there were deleted, the redline must delete
 * the break before the first of them and leave the last one alone. With the
 * last one deleted, Accept All in Word moved the text before them out of its
 * table, joined it with the next cell or failed. Our own Accept All does not,
 * so these tests check the marks. Word for Mac resolved every pair below to
 * the source documents, in both directions.
 *
 * @see #2052
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const p = (value: string, jc?: string) =>
  `<w:p>${jc ? `<w:pPr><w:jc w:val="${jc}"/></w:pPr>` : ''}${value ? text(value) : ''}</w:p>`;
const table = (cell: string) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid><w:tr>${
  [cell, p('Beta.')].map((content) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>${content}</w:tc>`).join('')
}</w:tr></w:tbl>${p('After.')}`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>${p('After.')}`;
const bookmarkStart = (id: number, name: string) => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
const bookmarkEnd = (id: number) => `<w:bookmarkEnd w:id="${id}"/>`;
const anchored = (id: number, content: string) => bookmarkStart(id, `mark${id}`) + content + bookmarkEnd(id);

const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const end = (id: number) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
const item = (value: string, list = 1) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${list}"/></w:numPr></w:pPr>${text(value)}</w:p>`;
const REVISION = 'w:author="Earlier" w:date="2026-01-01T00:00:00Z"';

const BOLD = '<w:pPr><w:rPr><w:b/></w:rPr></w:pPr>';
const BOLD_MARK = `<w:p>${BOLD}</w:p>`;

/** A document with `bodyXml`, and a comment for each reference in it. */
async function build(bodyXml: string): Promise<Buffer> {
  const ids = Array.from(bodyXml.matchAll(/commentReference w:id="(\d+)"/gu), (match) => match[1]!);
  if (ids.length === 0) return buildDocxFromBodyXml(bodyXml);
  const comments = ids.map((id) => `<w:comment w:id="${id}" ${REVISION}>${p('Note.')}</w:comment>`).join('');
  return buildDocxWithAncillaryParts({
    bodyXml,
    sectPrXml: '<w:sectPr/>',
    relationships: [{
      id: 'rIdComments', target: 'comments.xml',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments',
    }],
    parts: [{
      path: 'word/comments.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
      xml: `<w:comments xmlns:w="${W}">${comments}</w:comments>`,
    }],
  });
}

async function redline(before: string, after: string): Promise<Buffer> {
  return (await compareDocuments(
    await build(before), await build(after), { author: 'Comparator', revisionFidelity: true })).document;
}

/** Whether the break of each paragraph in the first `container` of the redline is deleted. */
async function breaks(before: string, after: string, container: string): Promise<string[]> {
  const document = await redline(before, after);
  const root = parseXml(await (await DocxArchive.load(document)).getDocumentXml()).getElementsByTagName(container)[0]!;
  const children = (element: Element, name: string) =>
    Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).tagName === name);
  return children(root, 'w:p').map((paragraph) => {
    const mark = children(paragraph, 'w:pPr').flatMap((properties) => children(properties, 'w:rPr'));
    return mark.some((properties) => children(properties, 'w:del').length > 0) ? 'deleted' : 'kept';
  });
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15 */
describe('deleted paragraphs at the end of their story', () => {
  const kept = p('Alpha.');
  const cases: Array<[string, string, string, string[]]> = [
    ['one', kept + p('Gone.'), kept, ['deleted', 'kept']],
    ['two', kept + p('Gone.') + p('Gone too.'), kept, ['deleted', 'deleted', 'kept']],
    ['three', kept + p('Gone.') + p('Gone too.') + p('Third.'), kept, ['deleted', 'deleted', 'deleted', 'kept']],
    ['two after two that stay', p('First.') + kept + p('Gone.') + p('Gone too.'), p('First.') + kept, ['kept', 'deleted', 'deleted', 'kept']],
    ['a blank one', kept + p(''), kept, ['deleted', 'kept']],
    ['two that end in a blank one', kept + p('Gone.') + p(''), kept, ['deleted', 'deleted', 'kept']],
    ['two after a blank one that stays', kept + p('') + p('Gone.') + p('Gone too.'), kept + p(''), ['kept', 'deleted', 'deleted', 'kept']],
    ['two after changed text', p('Alpha old text.') + p('Gone.') + p('Gone too.'), p('Alpha new text.'), ['deleted', 'deleted', 'kept']],
    ['two with other formatting', p('Alpha.', 'both') + p('Gone.', 'center') + p('Gone too.', 'right'), p('Alpha.', 'both'), ['deleted', 'deleted', 'kept']],
    ['one with a bookmark', kept + `<w:p>${bookmarkStart(7, 'q')}${text('Gone.')}${bookmarkEnd(7)}</w:p>`, kept, ['deleted', 'kept']],
    ['a blank one with the bookmark Word writes', kept + `<w:p>${bookmarkStart(7, '_GoBack')}${bookmarkEnd(7)}</w:p>`, kept, ['deleted', 'kept']],
    ['two inside one bookmark',
      kept + `<w:p>${bookmarkStart(7, 'q')}${text('Gone.')}</w:p><w:p>${text('Gone too.')}${bookmarkEnd(7)}</w:p>`, kept, ['deleted', 'deleted', 'kept']],
    ['one list item', kept + item('One.'), kept, ['deleted', 'kept']],
    ['two list items', kept + item('One.') + item('Two.'), kept, ['deleted', 'deleted', 'kept']],
    ['two items of another list', item('Alpha.') + item('One.', 2) + item('Two.', 2), item('Alpha.'), ['deleted', 'deleted', 'kept']],
    ['two after a list item that stays', item('Alpha.') + p('Gone.') + p('Gone too.'), item('Alpha.'), ['deleted', 'deleted', 'kept']],
    ['three, one of them a tracked insertion',
      kept + `<w:p><w:pPr><w:rPr><w:ins w:id="70" ${REVISION}/></w:rPr></w:pPr><w:ins w:id="71" ${REVISION}>${text('Added.')}</w:ins></w:p>` +
        p('Gone.') + p('Gone too.'), kept, ['deleted', 'deleted', 'deleted', 'kept']],
    ['two with a bookmark around each', anchored(1, kept) + anchored(2, p('Gone.')) + anchored(3, p('Gone too.')), anchored(1, kept), ['deleted', 'deleted', 'kept']],
  ];
  test.each(cases)('keep the last break of a table cell: %s', async (_name, before, after, expected) => {
    expect(await breaks(table(before), table(after), 'w:tc')).toEqual(expected);
  });
  test.each(cases)('keep the last break of a content control: %s', async (_name, before, after, expected) => {
    expect(await breaks(control(before), control(after), 'w:sdtContent')).toEqual(expected);
  });
  test.each(cases)('keep the last break of the document: %s', async (_name, before, after, expected) => {
    expect(await breaks(before, after, 'w:body')).toEqual(expected);
  });

  test.each([
    ['text before two', kept, p('Gone.') + BOLD_MARK],
    ['a blank line before a line with a bold mark', kept + p(''), `<w:p>${BOLD}${text('Gone.')}</w:p>`],
    ['a blank line with a bold mark before a plain line', kept + BOLD_MARK, p('Gone.')],
  ])('are compared when only the formatting of the last mark differs: %s', async (_name, stays, gone) => {
    // Word tracks nothing on the last mark, so this difference cannot be shown.
    for (const container of [table, control, (content: string) => content]) {
      await expect(redline(container(stays + gone), container(stays))).resolves.toBeDefined();
    }
  });

  const ranges: Array<[string, string, string]> = [
    ['a comment on two of them', kept + `<w:p>${start(1)}${text('Gone.')}</w:p><w:p>${text('Gone too.')}${end(1)}</w:p>`, kept],
    ['a comment on the last one', kept + p('Gone.') + `<w:p>${start(1)}${text('Gone too.')}${end(1)}</w:p>`, kept],
    ['a deleted comment that begins in the text that stays',
      `<w:p>${start(1)}${text('Alpha.')}</w:p><w:p>${text('Gone.')}${end(1)}</w:p>${p('Gone too.')}`, kept],
    ['a bookmark on two of them',
      kept + `<w:p>${bookmarkStart(7, 'q')}${text('Gone.')}</w:p><w:p>${text('Gone too.')}${bookmarkEnd(7)}</w:p>`, kept],
    ['a bookmark that begins in the text that stays',
      `<w:p>${bookmarkStart(7, 'q')}${text('Alpha.')}</w:p><w:p>${text('Gone.')}${bookmarkEnd(7)}</w:p>`,
      `<w:p>${bookmarkStart(7, 'q')}${text('Alpha.')}${bookmarkEnd(7)}</w:p>`],
  ];
  test.each(ranges)('leave no half of a pair behind: %s', async (_name, before, after) => {
    for (const container of [table, (content: string) => content]) {
      const xml = await (await DocxArchive.load(await redline(container(before), container(after)))).getDocumentXml();
      const ids = (projected: string, name: string) =>
        Array.from(parseXml(projected).getElementsByTagName(name)).map((mark) => mark.getAttribute('w:id')).sort();
      for (const kind of ['w:bookmark', 'w:commentRange']) {
        const accepted = acceptAllChanges(xml);
        expect(ids(accepted, `${kind}Start`)).toEqual(ids(accepted, `${kind}End`));
        expect(ids(accepted, `${kind}Start`)).toHaveLength(ids(container(after).replace(/^/u, `<w:body xmlns:w="${W}">`) + '</w:body>', `${kind}Start`).length);
        const rejected = rejectAllChanges(xml);
        expect(ids(rejected, `${kind}Start`)).toEqual(ids(rejected, `${kind}End`));
      }
    }
  });

  /**
   * The paragraph before the deleted ones carries another author's tracked
   * change on its break, or the last one another author's move. The two
   * cannot be combined on one break, so these stay as they were (#2055).
   */
  test('are written as before beside the tracked breaks and moves of another author', async () => {
    const joined = (value: string) =>
      `<w:p><w:pPr><w:rPr><w:del w:id="90" ${REVISION}/></w:rPr></w:pPr>${value ? text(value) : ''}</w:p>`;
    for (const value of ['Joined.', '']) {
      for (const gone of [p('Gone.'), p('Gone.') + p('Gone too.')]) {
        const marks = await breaks(table(kept + joined(value) + gone), table(kept + joined(value)), 'w:tc');
        expect(marks.slice(0, 2)).toEqual(['kept', 'deleted']);
      }
    }
    const range = (kind: string, id: number, content: string) =>
      `<w:${kind}RangeStart w:id="${id}" w:name="moved" ${REVISION}/><w:${kind} w:id="${id + 1}" ${REVISION}>${content}</w:${kind}><w:${kind}RangeEnd w:id="${id}"/>`;
    const target = `<w:p>${range('moveTo', 60, text('Moved text here.'))}</w:p>`;
    const source = `<w:p>${range('moveFrom', 62, text('Moved text here.'))}${text(' tail')}</w:p>`;
    expect(await breaks(p('First.') + target + kept + p('Gone.') + source,
      p('First.') + p('Moved text here.') + kept, 'w:body')).toEqual(['kept', 'kept', 'kept', 'deleted', 'deleted']);
  });

  test('are written as before when a paragraph follows them', async () => {
    expect(await breaks(kept + p('Gone.') + p('Gone too.') + p('After.'), kept + p('After.'), 'w:body'))
      .toEqual(['deleted', 'kept', 'deleted', 'kept']);
  });
});
