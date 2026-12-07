/**
 * Unchanged-run elision (#1740): long runs of unchanged, self-contained
 * paragraphs are set aside before comparing and put back after, so memory
 * and time follow the size of the changes. These tests hold the redline to
 * the full comparison's, apart from revision-identifier numbering, and pin
 * what may never be set aside.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1740
 */

import { describe, expect } from 'vitest';
import {
  DocxArchive,
  acceptChanges,
  parseXml,
  rejectChanges,
  startOperationCounting,
  stopOperationCounting,
} from '@usejunior/docx-core';
import { compareDocuments, DocumentTooLargeError } from '../index.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { isSelfContainedBlock, patienceAnchors } from './unchangedRunElision.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';
const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Unchanged Run Elision', severity: 'critical' });

const DATE = new Date('2026-01-01T00:00:00Z');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REVISION_ID = /(<w:(?:ins|del|moveFrom|moveTo|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|pPrChange|rPrChange|tblPrChange|trPrChange|tcPrChange|sectPrChange)\b[^>]*? w:id=")(\d+)(")/gu;

const clause = (index: number, text = `Clause ${index} sets out the obligations of the parties under section ${index} of this agreement.`) =>
  `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const body = (count: number, override: (index: number) => string | undefined = () => undefined) =>
  Array.from({ length: count }, (_, index) => override(index) ?? clause(index)).join('');

async function documentXml(document: Uint8Array): Promise<string> {
  return (await DocxArchive.load(Buffer.from(document))).getDocumentXml();
}

/** Revision identifiers renumbered in order of appearance: the only part of a redline elision may change. */
function withCanonicalRevisionIds(xml: string): string {
  const ids = new Map<string, number>();
  return xml.replace(REVISION_ID, (_match, before: string, id: string, after: string) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return `${before}${ids.get(id)}${after}`;
  });
}

const paragraphTexts = (doc: Document) => Array.from(doc.getElementsByTagNameNS(W, 'p'))
  .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(W, 't')).map((t) => t.textContent).join(''))
  .filter((text) => text.length > 0);

async function compareBothWays(original: Buffer, revised: Buffer) {
  startOperationCounting();
  const elided = await compareDocumentsAtomizer(original, revised, { date: DATE });
  const operations = stopOperationCounting();
  const full = await compareDocumentsAtomizer(original, revised, { date: DATE, elideUnchangedRuns: false });
  return { elided, full, operations };
}

describe('unchanged-run elision', () => {
  test.openspec('a redline with unchanged runs set aside matches the full comparison')(
    'a long document with two edits: same redline and statistics as the full comparison, and both round trips hold',
    async () => {
      const original = await buildDocxFromBodyXml(body(60));
      const revised = await buildDocxFromBodyXml(body(60, (index) =>
        index === 20 ? clause(20, 'Clause 20 now sets out revised obligations of the parties.')
          : index === 45 ? clause(45, 'Clause 45 is replaced in full by this sentence.') : undefined));
      const { elided, full, operations } = await compareBothWays(original, revised);
      expect(operations['elision.elidedBlocks']).toBeGreaterThan(30);
      expect(withCanonicalRevisionIds(await documentXml(elided.document)))
        .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
      expect(elided.stats).toEqual(full.stats);
      expect(elided.stats.modifications).toBe(2);

      const redline = await documentXml(elided.document);
      const accepted = parseXml(redline);
      acceptChanges(accepted);
      expect(paragraphTexts(accepted)).toEqual(paragraphTexts(parseXml(await documentXml(revised))));
      const rejected = parseXml(redline);
      rejectChanges(rejected);
      expect(paragraphTexts(rejected)).toEqual(paragraphTexts(parseXml(await documentXml(original))));
    },
    120_000,
  );

  test.openspec('a move across a set-aside run is still detected')(
    'a paragraph moved past a long unchanged run is the same move as in the full comparison',
    async () => {
      const moved = clause(-1, 'The Supplier shall maintain insurance cover with a reputable insurer for the full term of this agreement and for six years after it ends.');
      const original = await buildDocxFromBodyXml(moved + body(40));
      const revised = await buildDocxFromBodyXml(body(40) + moved);
      const { elided, full, operations } = await compareBothWays(original, revised);
      expect(operations['elision.elidedBlocks']).toBeGreaterThan(20);
      expect(full.stats.moves).toBeGreaterThan(0);
      expect(elided.stats).toEqual(full.stats);
      expect(withCanonicalRevisionIds(await documentXml(elided.document)))
        .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
    },
    120_000,
  );

  test('a move session id an elided paragraph already holds sends the pair to the full comparison', async () => {
    // After a move across the last paragraph the comparison gives every body
    // paragraph without one a new session id that no body paragraph holds;
    // here the set-aside paragraphs hold the id the reduced pair would pick.
    const moved = clause(-1, 'The Supplier shall maintain insurance cover with a reputable insurer for the full term of this agreement and for six years after it ends.');
    // Only paragraphs well inside the run, so the context blocks kept around it do not reveal the id.
    const stamped = (index: number) => index >= 6 && index <= 33
      ? clause(index).replace('<w:p>', '<w:p w:rsidR="97300001" w:rsidRDefault="97300001">')
      : undefined;
    const original = await buildDocxFromBodyXml(moved + body(40, stamped));
    const revised = await buildDocxFromBodyXml(body(40, stamped) + moved);
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(20);
    expect(operations['elision.restoreFallback']).toBe(1);
    expect(await documentXml(elided.document)).toBe(await documentXml(full.document));
  }, 120_000);

  test.openspec('content that depends on the rest of the document is never set aside')(
    'section properties, note and relationship references, drawings and open fields or bookmarks keep a block',
    () => {
      const p = (inner: string) => `<w:p>${inner}<w:r><w:t>Text.</w:t></w:r></w:p>`;
      expect(isSelfContainedBlock(p(''), 'w:p')).toBe(true);
      expect(isSelfContainedBlock(p('<w:bookmarkStart w:id="4" w:name="_Ref1"/><w:bookmarkEnd w:id="4"/>'), 'w:p')).toBe(true);
      expect(isSelfContainedBlock(p('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'), 'w:p')).toBe(true);
      for (const [label, xml] of [
        ['section properties', '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'],
        ['footnote reference', p('<w:r><w:footnoteReference w:id="2"/></w:r>')],
        ['comment reference', p('<w:r><w:commentReference w:id="0"/></w:r>')],
        ['hyperlink relationship', p('<w:hyperlink r:id="rId9"><w:r><w:t>link</w:t></w:r></w:hyperlink>')],
        ['drawing', p('<w:r><w:drawing/></w:r>')],
        ['revision in the input', p('<w:ins w:id="1" w:author="A"><w:r><w:t>x</w:t></w:r></w:ins>')],
        ['field opened here, closed elsewhere', p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>')],
        ['field closed here, opened elsewhere', p('<w:r><w:fldChar w:fldCharType="end"/></w:r>')],
        ['bookmark opened here', p('<w:bookmarkStart w:id="7" w:name="_Toc1"/>')],
        ['bookmark closed here', p('<w:bookmarkEnd w:id="7"/>')],
        ['comment range opened here', p('<w:commentRangeStart w:id="3"/>')],
      ] as const) {
        expect(isSelfContainedBlock(xml, 'w:p'), label).toBe(false);
      }
      expect(isSelfContainedBlock('<w:sdt><w:sdtContent/></w:sdt>', 'w:sdt')).toBe(false);
    },
  );

  test('a section break inside a long unchanged run is compared, not set aside', async () => {
    const sectioned = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>End of part one.</w:t></w:r></w:p>';
    const original = await buildDocxFromBodyXml(body(15) + sectioned + body(15).replaceAll('Clause', 'Term'));
    const revised = await buildDocxFromBodyXml(
      body(15) + sectioned + body(15, (index) => index === 14 ? clause(14, 'Term 14 is changed.') : undefined).replaceAll('Clause', 'Term'));
    const { elided, full } = await compareBothWays(original, revised);
    const redline = await documentXml(elided.document);
    expect(redline).toContain('End of part one.');
    expect(redline.match(/<w:sectPr\b/gu)?.length).toBe((await documentXml(full.document)).match(/<w:sectPr\b/gu)?.length);
    expect(withCanonicalRevisionIds(redline)).toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('identifiers held by set-aside blocks stay reserved: no comparison revision reuses one', async () => {
    const bookmarked = (index: number) =>
      `<w:p><w:bookmarkStart w:id="${index + 1}" w:name="_Ref${index}"/><w:r><w:t xml:space="preserve">Clause ${index} has a bookmark.</w:t></w:r><w:bookmarkEnd w:id="${index + 1}"/></w:p>`;
    const original = await buildDocxFromBodyXml(body(40, (index) => index < 30 ? bookmarked(index) : undefined));
    const revised = await buildDocxFromBodyXml(body(40, (index) =>
      index < 30 ? bookmarked(index) : index === 35 ? clause(35, 'Clause 35 is new text.') : undefined));
    const { elided, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(20);
    const redline = await documentXml(elided.document);
    const bookmarkIds = new Set([...redline.matchAll(/<w:bookmarkStart\b[^>]*? w:id="(\d+)"/gu)].map((match) => match[1]));
    const revisionIds = [...redline.matchAll(REVISION_ID)].map((match) => match[2]);
    expect(revisionIds.length).toBeGreaterThan(0);
    expect(revisionIds.filter((id) => bookmarkIds.has(id))).toEqual([]);
    expect(new Set(revisionIds).size).toBe(revisionIds.length);
  }, 120_000);

  test('an input that already holds the placeholder text is compared in full', async () => {
    const marker = clause(0, 'safe-docx-elided:0');
    const original = await buildDocxFromBodyXml(marker + body(40));
    const revised = await buildDocxFromBodyXml(marker + body(40, (index) => index === 30 ? clause(30, 'Clause 30 changes.') : undefined));
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeUndefined();
    expect(await documentXml(elided.document)).toBe(await documentXml(full.document));
  }, 120_000);

  test('patience anchors pair blocks that occur once on each side, in order, and skip a crossing move', () => {
    expect(patienceAnchors(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd'])).toEqual([[0, 0], [2, 2], [3, 3]]);
    // `m` moves from first to last: the longer in-order chain wins.
    expect(patienceAnchors(['m', 'a', 'b', 'c'], ['a', 'b', 'c', 'm'])).toEqual([[1, 0], [2, 1], [3, 2]]);
    // A repeated key is not an anchor unless the common prefix or suffix reaches it.
    expect(patienceAnchors(['p', 'q', 'p'], ['q', 'p', 'p'])).toEqual([[1, 0], [2, 2]]);
  });
});

describe('the paragraph limit counts what is compared', () => {
  test.openspec('a long document with local edits is admitted past the paragraph limit')(
    'documents over the limit with one local edit are admitted, with the same redline as an unlimited comparison',
    async () => {
      const original = await buildDocxFromBodyXml(body(60));
      const revised = await buildDocxFromBodyXml(body(60, (index) => index === 30 ? clause(30, 'Clause 30 changes.') : undefined));
      const limited = await compareDocuments(original, revised, { date: null, limits: { maxParagraphs: 20 } });
      const unlimited = await compareDocuments(original, revised, { date: null, limits: { maxParagraphs: 1_000 } });
      expect(await documentXml(limited.document)).toBe(await documentXml(unlimited.document));
    },
    120_000,
  );

  test('edits spread through the document still count: the refusal carries compared and document counts', async () => {
    const original = await buildDocxFromBodyXml(body(60));
    const revised = await buildDocxFromBodyXml(body(60, (index) => index % 15 === 7 ? clause(index, `Clause ${index} changes.`) : undefined));
    const failure = await compareDocuments(original, revised, { limits: { maxParagraphs: 20 }, errorDetail: 'full' })
      .then(() => undefined, (error: unknown) => error as DocumentTooLargeError);
    expect(failure).toBeInstanceOf(DocumentTooLargeError);
    expect(failure!.documentParagraphs).toEqual({ original: 60, revised: 60 });
    expect(failure!.paragraphs.original).toBeLessThan(60);
    expect(failure!.paragraphs.original).toBeGreaterThan(20);
    expect(failure!.message).toContain('still need comparing after unchanged runs are set aside');
    // Every paragraph changed: nothing is set aside, and the counts agree.
    const rewritten = await buildDocxFromBodyXml(body(60, (index) => clause(index, `Rewritten clause ${index}.`)));
    const dense = await compareDocuments(original, rewritten, { limits: { maxParagraphs: 20 } })
      .then(() => undefined, (error: unknown) => error as DocumentTooLargeError);
    expect(dense?.paragraphs).toEqual({ original: 60, revised: 60 });
    expect(dense?.documentParagraphs).toEqual({ original: 60, revised: 60 });
  }, 120_000);
});
