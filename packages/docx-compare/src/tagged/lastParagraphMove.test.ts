/**
 * The document's last paragraph moved up past others (#2022).
 *
 * A story's last paragraph has no break to remove, so the redline removes the
 * break before it instead. Accept All then gives the paragraph before it the
 * last paragraph's properties, which is only right when the two are alike.
 */

import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import JSZip from 'jszip';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph = (text: string, alignment = '') =>
  `<w:p>${alignment && `<w:pPr><w:jc w:val="${alignment}"/></w:pPr>`}${text && `<w:r><w:t>${text}</w:t></w:r>`}</w:p>`;

/** Each paragraph's text and alignment, without an empty last paragraph. */
function read(xml: string): string[][] {
  const paragraphs = Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p')).map((node) => [
    node.textContent ?? '',
    node.getElementsByTagNameNS(W_NS, 'jc')[0]?.getAttributeNS(W_NS, 'val') ?? '',
  ]);
  return paragraphs.at(-1)![0] === '' ? paragraphs.slice(0, -1) : paragraphs;
}

const FIRST = paragraph('First clause stays here.');
const clauses = (alignment: string) =>
  paragraph('Second clause stays here.', alignment) + paragraph('Third clause stays here.', alignment);
const LAST = 'The last clause moves up.';

describe('the last paragraph moved up', () => {
  test.each([
    ['past differently formatted paragraphs', 'center', '', LAST, 'moveFrom'],
    ['as a formatted paragraph past plain ones', '', 'center', LAST, 'moveFrom'],
    ['as a blank line past differently formatted paragraphs', 'center', '', '', 'moveFrom'],
    ['past paragraphs formatted alike', 'center', 'center', LAST, 'del'],
  ])('%s', async (_name, others, own, text, mark) => {
    const last = paragraph(text, own);
    const original = await buildDocxFromBodyXml(FIRST + clauses(others) + last);
    const revised = await buildDocxFromBodyXml(FIRST + last + clauses(others));
    const { document, stats } = await compareDocuments(original, revised, { author: 'Test' });
    const xml = await (await JSZip.loadAsync(document)).file('word/document.xml')!.async('string');
    const source = async (input: Buffer) =>
      read(await (await JSZip.loadAsync(input)).file('word/document.xml')!.async('string'));

    expect(stats.moves).toBe(1);
    expect(read(acceptAllChanges(xml))).toEqual(await source(revised));
    expect(read(rejectAllChanges(xml))).toEqual(await source(original));
    const marks = Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'rPr'))
      .filter((node) => (node.parentNode as Element).localName === 'pPr')
      .flatMap((node) => Array.from(node.childNodes).map((child) => (child as Element).localName));
    expect(marks).toContain(mark);
  });
});
