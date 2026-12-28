import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { acceptChanges } from './accept_changes.js';
import { rejectChanges } from './reject_changes.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const by = (author: string) => `w:author="${author}" w:date="2026-01-01T00:00:00Z"`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const plain = (value: string) => `<w:p>${text(value)}</w:p>`;
const document = (body: string) => parseXml(`<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`);
/** Each paragraph: its alignment, then its children, with links in brackets. */
const read = (doc: Document) => Array.from(doc.getElementsByTagNameNS(W, 'p')).map((paragraph) => {
  const name = (node: Element): string => node.localName === 'r' ? node.textContent ?? ''
    : node.localName === 'hyperlink' ? `[${elements(node).map(name).join('|')}]` : node.localName ?? '';
  const elements = (node: Element) => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
  const alignment = paragraph.getElementsByTagNameNS(W, 'jc').item(0)?.getAttributeNS(W, 'val') ?? '';
  return `${alignment}:${elements(paragraph).filter((child) => child.localName !== 'pPr').map(name).join('|')}`;
});

/**
 * An emptied `w:hyperlink` counted as content. So the formatting of a deleted
 * link paragraph went to the next paragraph, or an empty paragraph stayed.
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/2094
 */
describe.each([
  { action: 'accepting a deletion', kind: 'del', run: '<w:r><w:delText>Two</w:delText></w:r>', resolve: acceptChanges },
  { action: 'rejecting an insertion', kind: 'ins', run: text('Two'), resolve: rejectChanges },
] as const)('$action of a link', ({ kind, run, resolve }) => {
  const change = (author = 'A') => `<w:${kind} w:id="2" ${by(author)}>${run}</w:${kind}>`;
  const link = (content: string) => `<w:hyperlink w:anchor="a">${content}</w:hyperlink>`;
  const paragraph = (content: string, author = 'A') =>
    `<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:${kind} w:id="1" ${by(author)}/></w:rPr></w:pPr>${content}</w:p>`;
  const after = (body: string, options?: Parameters<typeof resolve>[1]) => {
    const doc = document(body);
    resolve(doc, options);
    return read(doc);
  };

  test('leaves the next paragraph as it was', () => {
    expect(after(plain('One') + paragraph(link(change())) + plain('Three'))).toEqual([':One', ':Three']);
  });

  test('leaves no paragraph at the end', () => {
    expect(after(plain('One') + paragraph(link(change())))).toEqual([':One']);
  });

  test('removes a link that held only that link', () => {
    expect(after(plain('One') + paragraph(link(link(change()))) + plain('Three'))).toEqual([':One', ':Three']);
  });

  test('removes the link when the paragraph stays', () => {
    expect(after(`<w:p>${text('Before ')}${link(change())}${text(' after')}</w:p>`)).toEqual([':Before | after']);
  });

  test('keeps bookmarks that were in the link', () => {
    const marks = ['<w:bookmarkStart w:id="7" w:name="b"/>', '<w:bookmarkEnd w:id="7"/>'];
    expect(after(plain('One') + `<w:p>${text('Two ')}${link(marks[0] + change() + marks[1])}</w:p>`))
      .toEqual([':One', ':Two |bookmarkStart|bookmarkEnd']);
  });

  test('keeps a link that still holds something, and one that was empty before', () => {
    expect(after(`<w:p>${link(text('Kept') + change())}${link('')}</w:p>`)).toEqual([':[Kept]|[]']);
  });

  test('leaves the changes of other authors alone', () => {
    const only = { filter: (revision: Element) => revision.getAttributeNS(W, 'author') === 'A' };
    expect(after(plain('One') + paragraph(link(change('B')), 'B') + plain('Three'), only))
      .toEqual([':One', `right:[${kind}]`, ':Three']);
    expect(after(plain('One') + paragraph(link(change())) + plain('Three'), only)).toEqual([':One', ':Three']);
  });
});
