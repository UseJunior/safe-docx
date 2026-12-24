/**
 * A field can begin in one paragraph and end in a later one. When Word removes
 * such a field, it removes every line and paragraph mark inside it, marked or
 * not. Our own Accept All and Reject All do not, so they cannot show the
 * problem. These tests check the redline itself: everything between the first
 * and last character of a tracked field carries the field's own mark. Word for
 * Mac resolved every pair below, in both directions, to the source documents.
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, fldChar, instrText } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const p = (content: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${content}</w:p>`;
const open = (code = 'HYPERLINK "mailto:help@example.com"') => fldChar('begin') + instrText(` ${code} `) + fldChar('separate');
const END = fldChar('end');
const MAIL = text('help@example.com');
const CONTACT = text('Contact: ');
const NEXT = text('Next line.');
const cell = (content: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;

const PLAIN = p(CONTACT + MAIL) + p(NEXT);
const FIELD = p(CONTACT + open() + MAIL) + p(END + NEXT);
const ENTRIES = p(text('Parties 1')) + p(text('Notices 2'));
const bookmarked = (id: number, content: string) => `<w:bookmarkStart w:id="${id}" w:name="mark${id}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;
const MIDDLE = p(text('Middle.'));
const CONTENTS = p(open('TOC \\o "1-1"') + text('Parties 1')) + p(text('Notices 2')) + p(END);

type Mark = 'ins' | 'del' | '';
interface Item { kind: 'begin' | 'end' | 'text' | 'break'; mark: Mark; value: string }

/** Text, paragraph breaks and field characters in order, each with its own tracked change. */
function items(xml: string): Item[] {
  const found: Item[] = [];
  const visit = (element: Element, mark: Mark): void => {
    if (element.tagName === 'w:ins' || element.tagName === 'w:del') mark = element.localName as Mark;
    const type = element.getAttribute('w:fldCharType');
    if (type === 'begin' || type === 'end') found.push({ kind: type, mark, value: type });
    if (element.tagName === 'w:t' || element.tagName === 'w:delText') found.push({ kind: 'text', mark, value: element.textContent ?? '' });
    const children = Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
    for (const child of children) if (child.tagName !== 'w:pPr') visit(child, element.tagName === 'w:p' ? '' : mark);
    if (element.tagName !== 'w:p') return;
    const properties = children.find((child) => child.tagName === 'w:pPr');
    const own = (name: string) => (properties?.getElementsByTagName(name).length ?? 0) > 0;
    found.push({ kind: 'break', mark: own('w:ins') ? 'ins' : own('w:del') ? 'del' : '', value: '¶' });
  };
  visit(parseXml(xml).documentElement!, '');
  return found;
}

/** What Word would remove with a tracked field although it does not carry the field's mark. */
function lostWithField(xml: string): string[] {
  const all = items(xml);
  return (['ins', 'del'] as const).flatMap((side) => {
    const starts: number[] = [];
    return all.flatMap((item, index) => {
      if (item.mark !== '' && item.mark !== side) return [];
      if (item.kind === 'begin') starts.push(index);
      if (item.kind !== 'end') return [];
      const start = starts.pop()!;
      if (all[start]!.mark !== side && item.mark !== side) return [];
      return all.slice(start, index + 1).filter((inside) => inside.mark !== side).map((inside) => inside.value);
    });
  });
}

const lines = (xml: string) => items(xml).map((item) => item.kind === 'text' ? item.value : item.kind === 'break' ? '\n' : '').join('').split('\n');

async function redline(before: string, after: string, last = p(text('Last.'))) {
  const document = (body: string) => buildDocxFromBodyXml(p(text('First.')) + body + last);
  const [original, revised] = [await document(before), await document(after)];
  const xml = async (docx: Buffer) => (await DocxArchive.load(docx)).getDocumentXml();
  const result = await xml((await compareDocuments(original, revised, { author: 'Comparator' })).document);
  expect(lines(acceptAllChanges(result))).toEqual(lines(await xml(revised)));
  expect(lines(rejectAllChanges(result))).toEqual(lines(await xml(original)));
  return result;
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.18 */
describe('a tracked field that crosses paragraphs', () => {
  const pairs: Array<[string, string, string]> = [
    ['a link', PLAIN, FIELD],
    ['a link around a whole paragraph',
      p(CONTACT + MAIL) + p(text('Middle.')) + p(NEXT), p(CONTACT + open() + MAIL) + p(text('Middle.')) + p(END + NEXT)],
    ['a link that ends in a blank paragraph', p(CONTACT + MAIL) + p(''), p(CONTACT + open() + MAIL) + p(END)],
    ['a link that ends after shared text',
      p(CONTACT + MAIL) + p(text('or call us. Next line.')), p(CONTACT + open() + MAIL) + p(text('or call us. ') + END + NEXT)],
    ['a link after a heading with its own style',
      p(text('Head'), 'Heading1') + p(CONTACT + MAIL) + p(NEXT, 'Heading1'),
      p(text('Head'), 'Heading1') + p(CONTACT + open() + MAIL) + p(END + NEXT, 'Heading1')],
    ['a link in a table cell', cell(PLAIN), cell(FIELD)],
    ['a contents table around the same entries', ENTRIES, CONTENTS],
    ['a link inside a contents table',
      p(open('TOC \\o "1-1"') + text('Parties 1')) + PLAIN + p(END), p(open('TOC \\o "1-1"') + text('Parties 1')) + FIELD + p(END)],
    ['a link together with its paragraphs', p(text('Parties 1')), FIELD + p(text('Parties 1'))],
    ['a link that replaces other text', p(text('Something else entirely.')) + p(text('Parties 1')), FIELD + p(text('Parties 1'))],
    ['two links that share a paragraph', PLAIN + p(text('Mail ') + MAIL) + p(text('Parties 1')),
      FIELD + p(text('Mail ') + open() + MAIL) + p(END + text('Parties 1'))],
    ['a link that ends one paragraph later',
      p(CONTACT + open() + MAIL) + p(END + NEXT) + p(text('Parties 1')), p(CONTACT + open() + MAIL) + p(NEXT) + p(END + text('Parties 1'))],
    ['a link around a bookmark between paragraphs',
      p(CONTACT + MAIL) + bookmarked(5, MIDDLE) + p(NEXT), p(CONTACT + open() + MAIL) + bookmarked(5, MIDDLE) + p(END + NEXT)],
    ['a link among paragraphs that each have a bookmark',
      bookmarked(5, p(CONTACT + MAIL)) + bookmarked(6, MIDDLE) + bookmarked(7, p(NEXT)),
      bookmarked(5, p(CONTACT + open() + MAIL)) + bookmarked(6, MIDDLE) + bookmarked(7, p(END + NEXT))],
    ['a link that used to end in its own paragraph', p(CONTACT + open() + MAIL + END) + p(NEXT), FIELD],
  ];
  test.each(pairs.flatMap(([name, without, withField]) => [
    [`added: ${name}`, without, withField],
    [`removed: ${name}`, withField, without],
  ]))('takes nothing unmarked with it, %s', async (_name, before, after) => {
    expect(lostWithField(await redline(before, after))).toEqual([]);
  });

  test('is found by this check when its paragraph break is unmarked', () => {
    const xml = (body: string) => `<w:body xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:body>`;
    const inserted = (content: string) => `<w:ins w:id="1" w:author="A">${content}</w:ins>`;
    expect(lostWithField(xml(p(inserted(open()) + MAIL) + p(inserted(END) + NEXT)))).toEqual(['help@example.com', '¶']);
  });

  test('keeps the line with its end paired when nothing stands before that end', async () => {
    const changed = items(await redline(PLAIN, FIELD)).filter((item) => item.value === 'Next line.');
    expect(changed).toEqual([{ kind: 'text', mark: '', value: 'Next line.' }]);
  });

  test('leaves the paragraphs of a field that both documents have paired', async () => {
    const renamed = FIELD.replace('mailto:help@example.com', 'mailto:new@example.com');
    const unmarked = items(await redline(FIELD, renamed)).filter((item) => item.kind === 'text' && item.mark === '');
    expect(unmarked.map((item) => item.value)).toEqual(['First.', 'Contact: ', 'help@example.com', 'Next line.', 'Last.']);
  });

  test('is not written as a move of the paragraphs inside it', async () => {
    // Without the rule, the clause inside the deleted field pairs with the one after "Other A.".
    const clause = p(text('The Seller shall deliver the goods to the Buyer within thirty days.'));
    const others = (between: string) => p(text('Other A.')) + between + p(text('Other B.'));
    const xml = await redline(p(CONTACT + open() + MAIL) + clause + p(END + NEXT) + others(clause), p(CONTACT + MAIL) + clause + p(NEXT) + others(''));
    expect(xml).not.toContain('w:moveFrom');
  });

  test('that ends the document is deleted with the break before it', async () => {
    // Word cannot remove a document's last break. With the break before the
    // field left alone, Accept All ended the document in a blank line.
    const breaks = items(await redline(FIELD, '', '')).filter((item) => item.kind === 'break');
    expect(breaks.map((item) => item.mark)).toEqual(['del', 'del', '']);
  });

  test('that ends the document before new text keeps no break of its own', async () => {
    // Word would join "First." with the new line if a break inside the deleted field stayed.
    expect(lostWithField(await redline(FIELD, p(text('Something else entirely.')), ''))).toEqual([]);
  });

  test('is compared when renaming its bookmarks changes which paragraphs are paired', async () => {
    const page = 'web page for details 88';
    const clause = p(text('The Buyer may inspect the site 43'));
    const due = text('Payment is due in thirty days 9');
    const xml = await redline(
      bookmarked(1, p(text('Xx.'))) + bookmarked(2, p('')) + bookmarked(3, p(text('See the ') + open() + text(page))) +
        bookmarked(4, clause) + bookmarked(5, p(END + due)),
      bookmarked(1, p(open() + text('Xx.'))) + bookmarked(2, p(END)) + bookmarked(3, p(text(`See the ${page}`))) +
        bookmarked(4, clause) + bookmarked(5, p(due)));
    const names = [...xml.matchAll(/<w:bookmarkStart [^>]*w:name="([^"]*)"/gu)].map((match) => match[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  test('keeps the operations in its paragraph apart', async () => {
    const document = (body: string) => buildDocxFromBodyXml(p(text('First.')) + body + p(text('Last.')));
    const paragraph = (content: string) =>
      `<w:bookmarkStart w:id="1" w:name="_safe_docx_p_1"/>${p(content)}<w:bookmarkEnd w:id="1"/>`;
    const original = await document(paragraph(text('Use the old office by old email.')) + p(NEXT));
    const revised = await document(paragraph(open() + text('Use the ') + text('new') + text(' office by ') + text('new') + text(' email.')) + p(END + NEXT));
    const range = (operationId: string, start: number) =>
      ({ operationId, side: 'revised' as const, startParagraphId: '_safe_docx_p_1', start, endParagraphId: '_safe_docx_p_1', end: start + 3 });
    const { revisionAttributions } = await compareDocumentsAtomizer(original, revised, {
      author: 'Comparator', revisionAttributionRanges: [range('first', 8), range('second', 22)],
    });
    expect(revisionAttributions?.map(({ operationId }) => operationId)).toEqual(['first', 'second']);
  });

  test('is left as it was around a move that both documents already track', async () => {
    const move = (kind: string, content: string) => `<w:${kind}RangeStart w:id="${kind === 'moveTo' ? 21 : 11}" w:name="move1" w:author="A" w:date="2026-01-01T00:00:00Z"/>` +
      `<w:p><w:pPr><w:rPr><w:${kind} w:id="${kind === 'moveTo' ? 22 : 12}" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>` +
      `<w:${kind} w:id="${kind === 'moveTo' ? 23 : 13}" w:author="A" w:date="2026-01-01T00:00:00Z">${content}</w:${kind}></w:p><w:${kind}RangeEnd w:id="${kind === 'moveTo' ? 21 : 11}"/>`;
    const body = (first: string, end: string) => p(CONTACT + first + MAIL) + move('moveFrom', text('Moved.')) + p(end + NEXT) + move('moveTo', text('Moved.'));
    const archive = async (content: string) => buildDocxFromBodyXml(p(text('First.')) + content + p(text('Last.')));
    const { document } = await compareDocuments(await archive(body('', '')), await archive(body(open(), END)), { author: 'Comparator' });
    const xml = await (await DocxArchive.load(document)).getDocumentXml();
    expect(xml.split('<w:moveFromRangeStart').length - 1).toBe(1);
  });

  test('is replaced although another field cannot be', async () => {
    // The contents field holds a table both documents have. Replacing the link
    // inside it would leave the contents field with one end replaced.
    const contents = (first: string, second: string) =>
      p(open('TOC \\o "1-1"') + text('Parties ') + first) + p(second + text('Notices')) + cell(p(text('Cell.'))) + p(END + text('Body.'));
    const xml = await redline(contents(MAIL, '') + PLAIN, contents(open() + MAIL, END) + FIELD);
    const marks = (value: string) => items(xml).filter((item) => item.value === value).map((item) => item.mark);
    expect(marks('Parties ')).toEqual(['']);
    expect(marks('Contact: ').sort()).toEqual(['del', 'ins']);
  });
});
