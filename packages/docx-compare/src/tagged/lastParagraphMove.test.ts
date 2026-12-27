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

/** Each paragraph's text and alignment. */
function read(xml: string): string[][] {
  return Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p')).map((node) => [
    node.textContent ?? '',
    node.getElementsByTagNameNS(W_NS, 'jc')[0]?.getAttributeNS(W_NS, 'val') ?? '',
  ]);
}

const FIRST = paragraph('First clause stays here.');
const clauses = (alignment: string) =>
  paragraph('Second clause stays here.', alignment) + paragraph('Third clause stays here.', alignment);
const LAST = 'The last clause moves up.';

async function redline(original: Buffer, revised: Buffer, options: { ignoreFormatting?: boolean } = {}) {
  const { document, stats } = await compareDocuments(original, revised, { author: 'Test', ...options });
  const xml = await documentXml(document);
  const marks = Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'rPr'))
    .filter((node) => (node.parentNode as Element).localName === 'pPr')
    .flatMap((node) => Array.from(node.childNodes).map((child) => (child as Element).localName));
  return { xml, stats, marks };
}

const documentXml = async (docx: Uint8Array): Promise<string> =>
  (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');

describe('the last paragraph moved up', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  test.each([
    ['past differently formatted paragraphs', 'center', '', LAST, 'moveFrom'],
    ['as a formatted paragraph past plain ones', '', 'center', LAST, 'moveFrom'],
    ['as a blank line past differently formatted paragraphs', 'center', '', '', 'moveFrom'],
    ['past paragraphs formatted alike', 'center', 'center', LAST, 'del'],
  ])('%s', async (_name, others, own, text, mark) => {
    const last = paragraph(text, own);
    const original = await buildDocxFromBodyXml(FIRST + clauses(others) + last);
    const revised = await buildDocxFromBodyXml(FIRST + last + clauses(others));
    for (const ignoreFormatting of [false, true]) {
      const { xml, stats, marks } = await redline(original, revised, { ignoreFormatting });
      expect(stats.moves).toBe(1);
      expect(read(acceptAllChanges(xml))).toEqual(read(await documentXml(revised)));
      expect(read(rejectAllChanges(xml))).toEqual(read(await documentXml(original)));
      expect(marks).toContain(mark);
    }
  });

  // Accept All drops a w:pPrChange before the merge, so one the input already
  // holds must not change where the mark goes: LibreOffice leaves an empty
  // last paragraph when the mark stays on it.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('keeps its mark on the paragraph before it when only an earlier format change differs', async () => {
    const reformatted = '<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="1" w:author="Earlier" w:date="2026-01-02T00:00:00Z">' +
      `<w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>${LAST}</w:t></w:r></w:p>`;
    const { marks } = await redline(
      await buildDocxFromBodyXml(FIRST + clauses('center') + reformatted),
      await buildDocxFromBodyXml(FIRST + reformatted + clauses('center')),
    );
    expect(marks).toContain('del');
    expect(marks).not.toContain('moveFrom');
  });
});
