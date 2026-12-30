/**
 * Where text replaces an anchored drawing, such as a text box, the deleted
 * drawing stands behind the inserted text. LibreOffice drops the drawing on
 * Reject All when inserted text follows it in the paragraph and a break there
 * is inserted too. Both orders say the same: no reader shows both sides at once.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import type { RevisionAttributionRange } from '../compare-types.js';
import { resolveTaggedRevisionAttributions } from './taggedTreeSerializer.js';
import { buildTaggedTreePublication } from './taggedTreeShadow.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const graphic = (content: string) => `<a:graphic xmlns:a="${A}"><a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr/><wps:spPr/>${
  content && `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx>`}<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>`;
const anchored = (content = '') => '<w:r><w:drawing>'
  + `<wp:anchor xmlns:wp="${WP}" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">`
  + '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>'
  + '<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="900000" cy="900000"/><wp:wrapNone/>'
  + `<wp:docPr id="2" name="box"/><wp:cNvGraphicFramePr/>${graphic(content)}</wp:anchor></w:drawing></w:r>`;
const inline = `<w:r><w:drawing><wp:inline xmlns:wp="${WP}" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="900000" cy="900000"/>`
  + `<wp:docPr id="2" name="box"/><wp:cNvGraphicFramePr/>${graphic('')}</wp:inline></w:drawing></w:r>`;
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const p = (...runs: string[]) => `<w:p>${runs.join('')}</w:p>`;
const box = anchored(p(text('Box text.')));

/** The parts of the paragraph with the drawing, in order: `del*` for a deletion that holds a drawing. */
const parts = (xml: string): string[] => {
  const drawing = parseXml(xml).getElementsByTagName('w:drawing')[0]!;
  let paragraph = drawing.parentNode as Element;
  while (paragraph.tagName !== 'w:p') paragraph = paragraph.parentNode as Element;
  return Array.from(paragraph.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).tagName !== 'w:pPr')
    .map((node) => node.localName + (node.getElementsByTagName('w:drawing').length ? '*' : ''));
};
const compared = async (before: string, after: string): Promise<string> => {
  const [original, revised] = await Promise.all([before, after].map((body) => buildDocxFromBodyXml(body)));
  const { document } = await compareDocuments(original!, revised!, { author: 'Comparison', date: new Date('2026-01-02T03:04:05Z') });
  return (await DocxArchive.load(document)).getDocumentXml();
};
const drawings = (xml: string) => parseXml(xml).getElementsByTagName('w:drawing').length;

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
describe('a deleted anchored drawing beside inserted text', () => {
  test.each([
    ['a text box', box],
    ['a shape without text', anchored()],
  ])('stands behind it: %s', async (_name, drawing) => {
    const xml = await compared(p(text('Before.')) + p(drawing) + p(text('After.')),
      p(text('Before.')) + p(text('New words.')) + p(text('After.')));
    expect(parts(xml)).toEqual(['ins', 'del*']);
    expect(drawings(rejectAllChanges(xml))).toBe(1);
    expect(rejectAllChanges(xml)).not.toContain('New words.');
    expect(drawings(acceptAllChanges(xml))).toBe(0);
    expect(acceptAllChanges(xml)).toContain('New words.');
  });

  test('keeps its place before text that stays', async () => {
    const kept = text('These words stay in both documents.');
    const xml = await compared(p(box, kept), p(text('New words. '), kept));
    expect(parts(xml)).toEqual(['ins', 'del*', 'r']);
  });

  test.each([
    ['a drawing in line with the text', p(inline), p(text('New words.'))],
    ['a drawing that another one replaces', p(box), p(anchored(p(text('Quite another content.'))))],
  ])('is not moved: %s', async (_name, before, after) => {
    const xml = await compared(p(text('Before.')) + before, p(text('Before.')) + after);
    const order = parts(xml);
    expect(order[0]).not.toBe('ins');
  });

  // Each operation covers the revisions from its first to its last, and two must not overlap.
  test('does not move past the text of another operation', () => {
    const document = (content: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content}</w:body></w:document>`;
    const named = (id: number, ...runs: string[]) =>
      p(`<w:bookmarkStart w:id="${id}" w:name="_bk_${id}"/>`, ...runs, `<w:bookmarkEnd w:id="${id}"/>`);
    const range = (operationId: string, side: 'original' | 'revised', id: number, start: number, end: number): RevisionAttributionRange =>
      ({ operationId, side, startParagraphId: `_bk_${id}`, start, endParagraphId: `_bk_${id}`, end });
    const kept = text('These words stay in both documents.');
    const { xml, operationProvenanceAttribute } = buildTaggedTreePublication({
      originalXml: document(named(1, anchored(named(2, text('Box text.'))), kept)),
      revisedXml: document(named(1, text('Alpha '), text('Beta '), kept)),
      author: 'Comparison',
      date: new Date('2026-01-02T03:04:05Z'),
      detectMoves: false,
      revisionGrouping: 'token-minimal',
      revisionAttributionRanges: [range('first', 'original', 2, 0, 9), range('first', 'revised', 1, 0, 5), range('second', 'revised', 1, 6, 10)],
    });
    expect(parts(xml).filter((part) => !part.startsWith('bookmark'))).toEqual(['ins', 'del*', 'ins', 'r']);
    const { attributions } = resolveTaggedRevisionAttributions(xml, ['first', 'second'], operationProvenanceAttribute);
    expect(attributions.map(({ operationId }) => operationId)).toEqual(['first', 'second']);
  });
});
