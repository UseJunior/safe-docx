/**
 * A bookmark that starts in a stable paragraph and ends in a moved one.
 * Original [A, M, B], revised [A, B, M], bookmark `Span` from A into M on
 * both sides. Each source has one pair; both projections of the redline
 * have two: `Span` and a generated `_safe_docx_original_1` from A to a
 * body-level end. Reject All also ends `Span` in B (p2), where the original
 * ends it in M (p1). The bookmark gate checks for new anomalies, not names
 * or positions, so it passes.
 *
 * This pins the defect as it stands so that a fix (side-aware bookmark
 * endpoints inside a move) flips it deliberately.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1092
 */

import { describe, expect } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const TEST_FEATURE = 'Bookmark Into Moved Paragraph';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const A = '<w:p><w:bookmarkStart w:id="7" w:name="Span"/><w:r><w:t>first stable anchor paragraph of ordinary prose</w:t></w:r></w:p>';
const M = '<w:p><w:r><w:t>the complete movable clause paragraph changes position here</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>';
const B = '<w:p><w:r><w:t>second stable anchor paragraph of ordinary prose</w:t></w:r></w:p>';

/** `name:start->end` per bookmark, endpoints as `p<index>` or `body`. */
function bookmarkSpans(xml: string): string[] {
  const body = parseXml(xml).getElementsByTagNameNS(W, 'body')[0]!;
  const paragraphs = Array.from(body.getElementsByTagNameNS(W, 'p'));
  const where = (element: Element): string => {
    let node: Node | null = element;
    while (node && node !== body && (node as Element).localName !== 'p') node = node.parentNode;
    return node === body ? 'body' : `p${paragraphs.indexOf(node as Element)}`;
  };
  const ends = new Map(Array.from(body.getElementsByTagNameNS(W, 'bookmarkEnd'))
    .map((end) => [end.getAttributeNS(W, 'id'), where(end)]));
  return Array.from(body.getElementsByTagNameNS(W, 'bookmarkStart'))
    .map((start) => `${start.getAttributeNS(W, 'name')}:${where(start)}->${ends.get(start.getAttributeNS(W, 'id'))}`)
    .sort();
}

describe('bookmark ending in a moved paragraph (#1092)', () => {
  test('pinned #1092: both projections keep a second bookmark pair, and Reject All ends Span in the wrong paragraph', async () => {
    const original = await buildDocxFromBodyXml(A + M + B);
    const revised = await buildDocxFromBodyXml(A + B + M);
    const result = await compareDocuments(original, revised, { detectMoves: true, date: null });
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();

    expect(result.stats.moves).toBe(1);
    // Correct: one pair each, original Span:p0->p1, revised Span:p0->p2.
    expect(bookmarkSpans(await (await DocxArchive.load(original)).getDocumentXml())).toEqual(['Span:p0->p1']);
    expect(bookmarkSpans(await (await DocxArchive.load(revised)).getDocumentXml())).toEqual(['Span:p0->p2']);
    // Current defect.
    expect(bookmarkSpans(acceptAllChanges(xml))).toEqual(['Span:p0->p2', '_safe_docx_original_1:p0->body']);
    expect(bookmarkSpans(rejectAllChanges(xml))).toEqual(['Span:p0->p2', '_safe_docx_original_1:p0->body']);
  });
});
