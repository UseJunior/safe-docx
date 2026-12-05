import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { emptyRevisionWrapperIds } from '../testing/revisionWrapperShape.js';

// #1533: a bookmark starting at the opening of a deleted paragraph and ending
// in a kept one came back from Reject All under a generated name, breaking
// REF fields to it.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Bookmark At Deleted Paragraph Opening' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.6.2' });

const NAME = '_Ref_Companion_1';
const names = (xml: string) => Array.from(parseXml(xml).getElementsByTagNameNS(W, 'bookmarkStart'))
  .map((start) => start.getAttributeNS(W, 'name')).filter((name) => name !== '_GoBack');
const rangeText = (xml: string): string => {
  const document = parseXml(xml);
  let inside = false;
  let text = '';
  const walk = (node: Node): void => {
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.localName === 'bookmarkStart' && element.getAttributeNS(W, 'name') === NAME) inside = true;
      if (element.localName === 'bookmarkEnd' && inside) { inside = false; return; }
      if (inside && element.localName === 't') text += element.textContent ?? '';
    }
    Array.from(node.childNodes).forEach(walk);
  };
  walk(document.documentElement);
  return text;
};

const refParagraph = `<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF ${NAME} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>above</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
const ORIGINAL =
  '<w:p><w:r><w:t>Kept introduction.</w:t></w:r></w:p>' +
  `<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:bookmarkStart w:id="7" w:name="${NAME}"/><w:r><w:t>This paragraph is deleted.</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Kept clause text.</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>' + refParagraph;
const REVISED =
  '<w:p><w:r><w:t>Kept introduction.</w:t></w:r></w:p>' +
  `<w:p><w:bookmarkStart w:id="3" w:name="${NAME}"/><w:r><w:t>Kept clause text.</w:t></w:r><w:bookmarkEnd w:id="3"/></w:p>` + refParagraph;

describe('a bookmark that starts at the opening of a deleted paragraph', () => {
  test('keeps its source name in Reject All and matches the revised range in Accept All', async () => {
    const originalBytes = await buildDocxFromBodyXml(ORIGINAL);
    const revisedBytes = await buildDocxFromBodyXml(REVISED);
    const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
      { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') });
    const xml = (await (await DocxArchive.load(result.document)).getDocumentXml())!;
    const rejected = rejectAllChanges(xml);
    const accepted = acceptAllChanges(xml);
    expect(names(rejected)).toEqual([NAME]);
    expect(rangeText(rejected)).toBe('This paragraph is deleted.Kept clause text.');
    expect(names(accepted)).toEqual([NAME]);
    expect(rangeText(accepted)).toBe('Kept clause text.');
    // The same no-empty-wrapper check as the real-corpus bookmark inventory.
    expect(emptyRevisionWrapperIds(xml)).toEqual([]);
    expect(await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames })).toEqual([]);
  }, 30000);

  test('a bookmark wholly inside the deleted paragraph is restored by Reject All and gone after Accept All', async () => {
    const inner = '<w:p><w:r><w:t>Kept introduction.</w:t></w:r></w:p>'
      + `<w:p><w:bookmarkStart w:id="7" w:name="${NAME}"/><w:r><w:t>This paragraph is deleted.</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>`
      + '<w:p><w:r><w:t>Kept clause text.</w:t></w:r></w:p>';
    const revised = '<w:p><w:r><w:t>Kept introduction.</w:t></w:r></w:p><w:p><w:r><w:t>Kept clause text.</w:t></w:r></w:p>';
    const originalBytes = await buildDocxFromBodyXml(inner);
    const revisedBytes = await buildDocxFromBodyXml(revised);
    const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
      { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') });
    const xml = (await (await DocxArchive.load(result.document)).getDocumentXml())!;
    expect(names(rejectAllChanges(xml))).toEqual([NAME]);
    expect(rangeText(rejectAllChanges(xml))).toBe('This paragraph is deleted.');
    expect(names(acceptAllChanges(xml))).toEqual([]);
    expect(emptyRevisionWrapperIds(xml)).toEqual([]);
    expect(await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames })).toEqual([]);
  }, 30000);
});
