/**
 * A moved paragraph that carries its own section break (`w:pPr/w:sectPr`).
 * #1021 measured the section being consumed with the moved paragraph's mark
 * ([10000, 12240] -> [12240]) and asked whether that is the right policy for
 * moves. At this revision each projection keeps it: the move source's mark
 * carries the section for Reject All and the destination's for Accept All,
 * so both projections have the inputs' section list. This pins that
 * behaviour; a policy change must flip it deliberately.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1021
 */

import { describe, expect } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const TEST_FEATURE = 'Moved Paragraph Section Break';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph = (text: string, properties = ''): string =>
  `<w:p>${properties}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const sectionBreak = '<w:pPr><w:sectPr><w:pgSz w:w="10000" w:h="15840"/></w:sectPr></w:pPr>';
const MOVED = 'the complete movable clause paragraph changes position here';
const FIRST = 'first stable anchor paragraph of ordinary prose';
const SECOND = 'second stable anchor paragraph of ordinary prose';

/** Page width of each section, in order; `final` for the body's own sectPr. */
function sectionWidths(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagNameNS(W, 'sectPr'))
    .filter((section) => (section.parentNode as Element).localName !== 'sectPrChange')
    .map((section) => section.getElementsByTagNameNS(W, 'pgSz')[0]?.getAttributeNS(W, 'w') || 'final');
}

describe('moved paragraph with its own section break (#1021)', () => {
  test('each projection keeps the section the moved paragraph carries', async () => {
    const original = await buildDocxFromBodyXml(paragraph(MOVED, sectionBreak) + paragraph(FIRST) + paragraph(SECOND));
    const revised = await buildDocxFromBodyXml(paragraph(FIRST) + paragraph(SECOND) + paragraph(MOVED, sectionBreak));
    const result = await compareDocuments(original, revised, { detectMoves: true, date: null });
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();

    expect(result.stats.moves).toBe(1);
    expect(sectionWidths(rejectAllChanges(xml))).toEqual(['10000', 'final']);
    expect(sectionWidths(acceptAllChanges(xml))).toEqual(['10000', 'final']);
    // The source and the destination mark each carry the section.
    const body = parseXml(xml).getElementsByTagNameNS(W, 'body')[0]!;
    const carriers = Array.from(body.getElementsByTagNameNS(W, 'sectPr'))
      .filter((section) => (section.parentNode as Element).localName === 'pPr')
      .map((section) => {
        const markProperties = (section.parentNode as Element).getElementsByTagNameNS(W, 'rPr')[0];
        return ['moveFrom', 'moveTo'].find((name) => markProperties?.getElementsByTagNameNS(W, name).length);
      })
      .filter(Boolean);
    expect(carriers).toEqual(['moveFrom', 'moveTo']);
  });
});
