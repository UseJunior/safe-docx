/**
 * Unchanged-run elision (#1740): long runs of unchanged, self-contained
 * paragraphs are set aside before comparing and put back after, so memory
 * and time follow the size of the changes. These tests hold the redline to
 * the full comparison's, apart from revision-identifier numbering, and pin
 * what may never be set aside.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1740
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import {
  acceptChanges,
  buildDocxWithAncillaryParts,
  rejectChanges,
  startOperationCounting,
  stopOperationCounting,
} from '@usejunior/docx-core/testing';
import { compareDocuments, DocumentTooLargeError } from '../index.js';
import { ComparisonTimeoutError } from '../errors.js';
import { withTimeBudget } from '../timeBudget.js';
import { renderFuzzDocx } from '../testing/structuralFuzz.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import {
  alignsAsPlanned,
  documentWideKeys,
  isSelfContainedBlock,
  longestAlignments,
  patienceAnchors,
  planAlignmentKeys,
  planUnchangedRunElision,
  restoredParagraphIndexes,
} from './unchangedRunElision.js';
import { siblingAlignmentKeys } from './taggedTreeConstruction.js';
import { computeNumberingIdentities } from './numberingIntegration.js';
import { XMLSerializer } from '@xmldom/xmldom';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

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

/** The document with its main part rewritten, for markup the fixture builder escapes or does not offer. */
async function withDocumentXml(document: Buffer, edit: (xml: string) => string, files: Record<string, string> = {}): Promise<Buffer> {
  const archive = await DocxArchive.load(document);
  archive.setDocumentXml(edit(await archive.getDocumentXml()));
  for (const [path, xml] of Object.entries(files)) archive.setFile(path, xml);
  return archive.save();
}

/** The instruction text of each complex field, its runs joined. */
function fieldInstructions(doc: Document): string[] {
  const fields: string[] = [];
  let current: string | undefined;
  for (const element of Array.from(doc.getElementsByTagNameNS(W, '*'))) {
    if (element.localName === 'fldChar') {
      const type = element.getAttributeNS(W, 'fldCharType');
      if (type === 'begin') current = '';
      else if (current !== undefined) { fields.push(current); current = undefined; }
    } else if ((element.localName === 'instrText' || element.localName === 'delInstrText') && current !== undefined) {
      current += element.textContent ?? '';
    }
  }
  return fields;
}

async function compareBothWays(original: Buffer, revised: Buffer) {
  startOperationCounting();
  const elided = await compareDocumentsAtomizer(original, revised, { date: DATE });
  const operations = stopOperationCounting();
  const full = await compareDocumentsAtomizer(original, revised, { date: DATE, elideUnchangedRuns: false });
  return { elided, full, operations };
}

describe('unchanged-run elision', () => {
  test('restores the original paragraph number of a warning after an elided run', async () => {
    // The final blank line of the list/table regression follows 65 stable
    // clauses and one cell. Exercise the production gate with no test hooks.
    const paragraph = (text: string) => ({
      kind: 'p' as const, runs: [{ text, bold: false, italic: false }],
    });
    const prefix = Array.from({ length: 65 }, (_, i) => paragraph(`Clause ${i} covers obligation ${i}.`));
    const table = (rows: string[]) => ({
      kind: 'table' as const, columns: 1, verticalMergeFirstColumn: false,
      rows: rows.map((text) => [{ text, span: 1 as const }]),
    });
    const original = await renderFuzzDocx({ blocks: [...prefix, table(['cell'])] });
    const revised = await renderFuzzDocx({
      blocks: [...prefix, { ...paragraph('intro'), listLevel: 0 }, table(['cell', 'row 1 0'])],
    });
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(20);
    expect(operations['elision.restoreFallback']).toBeUndefined();
    expect(elided.unrepresentedChanges).toEqual(full.unrepresentedChanges);
    expect(elided.unrepresentedChanges).toMatchObject([{
      formatting: { paragraphIndex: 66, properties: ['numbering'] },
    }]);
  });

  test('maps reported original paragraphs past multiple restored runs', async () => {
    const original = await buildDocxFromBodyXml(body(240));
    const revised = await buildDocxFromBodyXml(body(240, (i) => i === 90 || i === 180 ? clause(i, 'Changed ' + i) : undefined));
    const plan = await planUnchangedRunElision(original, revised);
    expect(plan).toBeDefined();
    const texts = paragraphTexts(parseXml(await documentXml(plan!.original)));
    const indexes = restoredParagraphIndexes(plan!, texts);
    for (const index of [90, 180]) {
      const reduced = texts.findIndex((text) => text.startsWith(`Clause ${index} `));
      expect(indexes[reduced]).toBe(index);
    }
  });

  test(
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

  test(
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

  test(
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
        ['relationship attribute with space before =', p('<w:hyperlink r:id ="rId9"><w:r><w:t>link</w:t></w:r></w:hyperlink>')],
        ['relationship attribute after a line break', p('<w:hyperlink\nr:id="rId9"><w:r><w:t>link</w:t></w:r></w:hyperlink>')],
        ['single-quoted field type', p("<w:r><w:fldChar w:fldCharType='begin'/></w:r>")],
        ['field separator of a field opened elsewhere', p('<w:r><w:fldChar w:fldCharType="separate"/></w:r>')],
        ['scoped namespace declaration', p('<q:r xmlns:q="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><q:t>x</q:t></q:r>')],
        ['character reference in an attribute', p('<w:bookmarkStart w:id="&#52;" w:name="a"/><w:bookmarkEnd w:id="4"/>')],
        ['comment inside the block', p('<!-- note -->')],
        ['data-bound content', p('<w:sdt><w:sdtPr><w:dataBinding w:xpath="/a"/></w:sdtPr><w:sdtContent/></w:sdt>')],
        ['> inside an attribute value', p('<w:bookmarkStart w:name="a>b" w:id="7"/>')],
        ['comment range held whole, its reference elsewhere', p('<w:commentRangeStart w:id="1"/><w:r><w:t>x</w:t></w:r><w:commentRangeEnd w:id="1"/>')],
        ['signed bookmark id', p('<w:bookmarkStart w:id="+2" w:name="a"/><w:bookmarkEnd w:id="+2"/>')],
        ['zero-padded bookmark id', p('<w:bookmarkStart w:id="02" w:name="a"/><w:bookmarkEnd w:id="02"/>')],
        ['bookmark id past 2^53', p('<w:bookmarkStart w:id="9007199254740992" w:name="a"/><w:bookmarkEnd w:id="9007199254740992"/>')],
      ] as const) {
        expect(isSelfContainedBlock(xml, 'w:p'), label).toBe(false);
      }
      expect(isSelfContainedBlock('<w:sdt><w:sdtContent/></w:sdt>', 'w:sdt')).toBe(false);
    },
  );

  test('a hyperlink whose relationship id is written with spaces is compared, so its target change survives', async () => {
    const link = (index: number) => index === 30
      ? '<w:p><w:hyperlink r:id = "rId27"><w:r><w:t>Schedule link</w:t></w:r></w:hyperlink></w:p>'
      : undefined;
    const namespaces = { namespaces: { r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships' } };
    const original = await buildDocxFromBodyXml(body(60, link), [{ id: 'rId27', target: 'https://example.org/original' }], namespaces);
    const revised = await buildDocxFromBodyXml(
      body(60, (index) => link(index) ?? (index === 59 ? clause(59, 'Clause 59 is new.') : undefined)),
      [{ id: 'rId27', target: 'https://example.org/revised' }],
      namespaces,
    );
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(0);
    expect(elided.stats).toEqual(full.stats);
    const parts = async (document: Uint8Array) => {
      const archive = await DocxArchive.load(Buffer.from(document));
      return [withCanonicalRevisionIds(await archive.getDocumentXml()), await archive.getFile('word/_rels/document.xml.rels')];
    };
    expect(await parts(elided.document)).toEqual(await parts(full.document));
  }, 120_000);

  test('a relationship prefix spelled with a character reference or a non-ASCII name keeps the documents whole', async () => {
    for (const [prefix, uri] of [
      ['q', 'http://schemas.openxmlformats.org/officeDocument/2006/relation&#x73;hips'],
      ['é', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'],
    ] as const) {
      const link = (index: number) => index === 12
        ? `<w:p><w:hyperlink ${prefix}:id="rId27"><w:r><w:t>Schedule link</w:t></w:r></w:hyperlink></w:p>`
        : undefined;
      const declare = (xml: string) => xml.replace('<w:document ', `<w:document xmlns:${prefix}="${uri}" `);
      const original = await withDocumentXml(
        await buildDocxFromBodyXml(body(24, link), [{ id: 'rId27', target: 'https://example.org/original' }]), declare);
      const revised = await withDocumentXml(await buildDocxFromBodyXml(
        body(24, (index) => link(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined)),
        [{ id: 'rId27', target: 'https://example.org/revised' }],
      ), declare);
      const { elided, full, operations } = await compareBothWays(original, revised);
      expect(operations['elision.elidedBlocks'], prefix).toBeUndefined();
      expect(elided.stats, prefix).toEqual(full.stats);
      expect(await documentXml(elided.document), prefix).toBe(await documentXml(full.document));
    }
  }, 120_000);

  test('an extension prefix bound to different namespaces on the two sides keeps its blocks compared', async () => {
    const extended = (index: number) => index === 10
      ? '<w:p q:hint="kept"><w:r><w:t>An extension on an unchanged paragraph</w:t></w:r></w:p>' : undefined;
    const bind = (uri: string) => (xml: string) =>
      xml.replace('<w:document ', `<w:document xmlns:q="${uri}" `).replace('mc:Ignorable="w14"', 'mc:Ignorable="w14 q"');
    const original = await withDocumentXml(await buildDocxFromBodyXml(body(24, extended)), bind('urn:original-namespace'));
    const revised = await withDocumentXml(await buildDocxFromBodyXml(body(24, (index) =>
      extended(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined))), bind('urn:revised-namespace'));
    expect(await documentXml(original)).toContain('mc:Ignorable="w14 q"');
    const { elided, full } = await compareBothWays(original, revised);
    expect(elided.stats).toEqual(full.stats);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('a paragraph id a comment holds, written with a character reference, keeps the body copy compared', async () => {
    const comments = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<w:comments xmlns:w="${W}" xmlns:q="http://schemas.microsoft.com/office/word/2010/wordml">` +
      '<w:comment w:id="0" w:author="A"><w:p q:paraId="&#x44;EADBEEF"><w:r><w:t>Note</w:t></w:r></w:p></w:comment></w:comments>';
    const stamped = (index: number) => index === 8
      ? clause(8).replace('<w:p>', '<w:p w14:paraId="DEADBEEF" w14:textId="12345678">') : undefined;
    const original = await withDocumentXml(await buildDocxFromBodyXml(body(24, stamped)), (xml) => xml, { 'word/comments.xml': comments });
    const revised = await withDocumentXml(await buildDocxFromBodyXml(body(24, (index) =>
      stamped(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined))), (xml) => xml, { 'word/comments.xml': comments });
    const { elided, full } = await compareBothWays(original, revised);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('a comment before the root, or anywhere in the main part, leaves the documents to the full comparison', async () => {
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const link = (index: number) => index === 12
      ? '<w:p><w:hyperlink q:id="rId27"><w:r><w:t>Schedule link</w:t></w:r></w:hyperlink></w:p>' : undefined;
    const decoy = (xml: string) => xml
      .replace('<w:document ', `<!-- <w:document xmlns:w = "${W}" xmlns:q="urn:decoy"> --><w:document xmlns:q="${R}" `);
    const original = await withDocumentXml(
      await buildDocxFromBodyXml(body(24, link), [{ id: 'rId27', target: 'https://example.org/original' }]), decoy);
    const revised = await withDocumentXml(await buildDocxFromBodyXml(
      body(24, (index) => link(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined)),
      [{ id: 'rId27', target: 'https://example.org/revised' }],
    ), decoy);
    expect(await documentXml(original)).toContain('<!-- <w:document');
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeUndefined();
    expect(elided.stats).toEqual(full.stats);
    expect(await documentXml(elided.document)).toBe(await documentXml(full.document));
  }, 120_000);

  test('paragraph ids are read from start tags in every part, whatever its name, and comment text cannot hide one', async () => {
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const stamped = (index: number) => index === 8
      ? clause(8).replace('<w:p>', '<w:p w14:paraId="DEADBEEF" w14:textId="12345678">') : undefined;
    for (const [path, part] of [
      ['word/comments.xml', `<w:comments xmlns:w="${W}" xmlns:q="${W14}"><w:comment w:id="0" w:author="A"><!-- q:paraId=" --><w:p q:paraId="DEADBEEF"><w:r><w:t>Note</w:t></w:r></w:p></w:comment></w:comments>`],
      ['word/header.story', `<w:hdr xmlns:w="${W}" xmlns:w14="${W14}"><w:p w14:paraId="deadbeef"><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`],
    ] as const) {
      // A story part is found through the main document's relationships, as de-duplication finds it.
      const linked = async (document: Buffer) => {
        const archive = await DocxArchive.load(await withDocumentXml(document, (xml) => xml, { [path]: part }));
        if (path === 'word/header.story') {
          const rels = await archive.getFile('word/_rels/document.xml.rels');
          archive.setFile('word/_rels/document.xml.rels', rels!.replace('</Relationships>',
            '<Relationship Id="rIdStory" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.story"/></Relationships>'));
        }
        return archive.save();
      };
      const original = await linked(await buildDocxFromBodyXml(body(24, stamped)));
      const revised = await linked(await buildDocxFromBodyXml(body(24, (index) =>
        stamped(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined))));
      const plan = await planUnchangedRunElision(original, revised);
      expect(plan, path).toBeDefined();
      expect(plan!.restore.join(''), path).not.toContain('DEADBEEF');
      expect(plan!.restore.join(''), path).toContain('Clause 12 ');
    }
  }, 120_000);

  test('text that reads like a stamp, and attribute values that read like a paragraph id, stay what they are', async () => {
    const literal = (value: string) => (index: number) => index === 9
      ? clause(9, `Literal document text w:rsidR="${value}" stays visible`) : undefined;
    const original = await buildDocxFromBodyXml(body(24, literal('22222222')));
    const revised = await buildDocxFromBodyXml(body(24, (index) =>
      literal('11111111')(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined)));
    const { elided, full } = await compareBothWays(original, revised);
    expect(elided.stats).toEqual(full.stats);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));

    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const stamped = (index: number) => index === 8
      ? clause(8).replace('<w:p>', '<w:p w14:paraId="DEADBEEF" w14:textId="12345678">') : undefined;
    const comments = `<w:comments xmlns:w="${W}" xmlns:q="${W14}" xmlns:x="urn:synthetic-label"><w:comment w:id="0" w:author="A">` +
      `<w:p x:label='decoy:paraId=" ' q:paraId="DEADBEEF"><w:r><w:t>Note</w:t></w:r></w:p></w:comment></w:comments>`;
    const withComments = (document: Buffer) => withDocumentXml(document, (xml) => xml, { 'word/comments.xml': comments });
    const plan = await planUnchangedRunElision(
      await withComments(await buildDocxFromBodyXml(body(24, stamped))),
      await withComments(await buildDocxFromBodyXml(body(24, (index) =>
        stamped(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined)))),
    );
    expect(plan).toBeDefined();
    expect(plan!.restore.join('')).not.toContain('DEADBEEF');
  }, 120_000);

  test('bookmark ids and names are document-wide: a block whose bookmark is held elsewhere is compared, and markers reserve the highest id', async () => {
    const bookmarked = (index: number, id: number, name: string) =>
      `<w:p><w:bookmarkStart w:id="${id}" w:name="${name}"/><w:r><w:t>Clause ${index} with a bookmark.</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p>`;
    // Only the original holds the deleted paragraph, whose bookmark id repeats the one in clause 12.
    const original = await buildDocxFromBodyXml(bookmarked(-1, 7, '_Old') + body(40, (index) =>
      index === 12 ? bookmarked(12, 7, '_Mid') : index === 30 ? bookmarked(30, 9, '_Far') : undefined));
    const revised = await buildDocxFromBodyXml(body(40, (index) =>
      index === 12 ? bookmarked(12, 7, '_Mid') : index === 30 ? bookmarked(30, 9, '_Far')
        : index === 39 ? clause(39, 'Clause 39 is new.') : undefined));
    const plan = await planUnchangedRunElision(original, revised);
    expect(plan).toBeDefined();
    const restored = plan!.restore.join('');
    expect(restored).not.toContain('_Mid');
    expect(restored).toContain('_Far');
    expect(plan!.markers.join('')).toContain('<w:bookmarkStart w:id="9" w:name="_SafeDocxElided');
    // The repeated id is itself refused; both paths must reach the same outcome.
    const outcome = (elide: boolean) => compareDocumentsAtomizer(original, revised, { date: DATE, elideUnchangedRuns: elide })
      .then(() => 'success', (error: { code?: string }) => error.code ?? 'error');
    expect(await outcome(true)).toBe(await outcome(false));

    // Valid input: a set-aside bookmark holds the highest id, so the reduced comparison must still see it.
    const validOriginal = await buildDocxFromBodyXml(bookmarked(-1, 2, '_Old') + body(40, (index) =>
      index === 30 ? bookmarked(30, 9, '_Far') : undefined));
    const validRevised = await buildDocxFromBodyXml(body(40, (index) =>
      index === 30 ? bookmarked(30, 9, '_Far') : index === 39 ? clause(39, 'Clause 39 is new.') : undefined));
    const { elided, full, operations } = await compareBothWays(validOriginal, validRevised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(0);
    expect(operations['elision.restoreFallback']).toBeUndefined();
    expect(elided.stats).toEqual(full.stats);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('identifiers are counted as the comparison reads them: decimal ids by value, names after whitespace normalization', () => {
    expect(documentWideKeys('<w:bookmarkStart w:id="+2" w:name="A\tB"/><w:bookmarkStart w:id="02" w:name="c&#9;d"/>'))
      .toEqual(['b:2', 'n:A B', 'b:2', 'n:C\tD']);
    // xmldom's line-ending set: CR LF, CR NEL, NEL and the Unicode line and paragraph separators.
    expect(documentWideKeys('<w:bookmarkStart w:id="3" w:name="a\r\u0085b\u0085c\u2028d\u2029e"/>'))
      .toEqual(['b:3', 'n:A B C D E']);
  });

  // The comparison renames the original's copy of a bookmark whose range
  // neither side's name can carry in both projections: here StraddlingRange.
  const straddlingPair = async (
    withBlock: (index: number) => string | undefined,
    build: (bodyXml: string) => Promise<Buffer> = buildDocxFromBodyXml,
  ) => [
    await build(
      '<w:p><w:r><w:t xml:space="preserve">doomed paragraph </w:t></w:r>' +
        '<w:bookmarkStart w:id="1" w:name="StraddlingRange"/><w:r><w:t>more doomed</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t xml:space="preserve">surviving </w:t></w:r><w:r><w:t xml:space="preserve">text </w:t></w:r>' +
        '<w:bookmarkEnd w:id="1"/><w:r><w:t>tail</w:t></w:r></w:p>' + body(30, withBlock)),
    await build(
      '<w:p><w:r><w:t xml:space="preserve">surviving </w:t></w:r><w:bookmarkStart w:id="1" w:name="StraddlingRange"/>' +
        '<w:r><w:t xml:space="preserve">text </w:t></w:r><w:bookmarkEnd w:id="1"/><w:r><w:t>tail</w:t></w:r></w:p>' +
        body(30, withBlock)),
  ] as const;

  async function compareWithRenames(original: Buffer, revised: Buffer) {
    const renames: Array<ReadonlyMap<string, string>> = [];
    startOperationCounting();
    const elided = await compareDocumentsAtomizer(original, revised, { date: DATE, onOriginalBookmarkRenames: (map) => { renames.push(map); } });
    const operations = stopOperationCounting();
    const full = await compareDocumentsAtomizer(original, revised, { date: DATE, elideUnchangedRuns: false });
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(0);
    // Only the kept attempt's renames reach the caller.
    expect(renames).toHaveLength(1);
    expect([...renames[0]!.keys()]).toEqual(['StraddlingRange']);
    expect(elided.stats).toEqual(full.stats);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
    return { elided, operations };
  }

  test('a renamed bookmark that a set-aside field or link names, in one instruction run or split across several, sends the pair to the full comparison, which renames that reference too', async () => {
    const field = (instruction: string) => '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' + instruction +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>clause</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    for (const reference of [
      field('<w:r><w:instrText xml:space="preserve"> REF StraddlingRange \\h </w:instrText></w:r>'),
      field('<w:r><w:instrText xml:space="preserve"> REF Stradd</w:instrText></w:r><w:r><w:instrText xml:space="preserve">lingRange \\h </w:instrText></w:r>'),
      '<w:p><w:hyperlink w:anchor="StraddlingRange"><w:r><w:t>clause</w:t></w:r></w:hyperlink></w:p>',
    ]) {
      const [original, revised] = await straddlingPair((index) => (index === 15 ? reference : undefined));
      const { elided, operations } = await compareWithRenames(original, revised);
      expect(operations['elision.renameMismatch']).toBe(1);
      expect(operations['elision.restoreFallback']).toBe(1);
      const rejected = parseXml(await documentXml(elided.document));
      rejectChanges(rejected);
      const references = [...fieldInstructions(rejected),
        ...Array.from(rejected.getElementsByTagName('w:hyperlink')).map((link) => link.getAttribute('w:anchor') ?? '')];
      expect(references.join('|')).toMatch(/_safe_docx_original_\d+/u);
    }
  }, 240_000);

  test('a renamed bookmark that a link names in a relationship comes out as in the full comparison: such a paragraph is never set aside', async () => {
    const link = '<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>clause</w:t></w:r></w:hyperlink></w:p>';
    const [original, revised] = await straddlingPair((index) => (index === 15 ? link : undefined), (bodyXml) => buildDocxWithAncillaryParts({
      bodyXml, sectPrXml: '<w:sectPr/>', parts: [],
      relationships: [{ id: 'rIdLink', type: `${OOXML.R_NS}/hyperlink`, target: '#StraddlingRange' }],
    }));
    const { elided, operations } = await compareWithRenames(original, revised);
    expect(operations['elision.restoreFallback']).toBeUndefined();
    const relationships = parseXml((await (await DocxArchive.load(elided.document)).getFile('word/_rels/document.xml.rels'))!);
    const targets = new Map(Array.from(relationships.getElementsByTagName('Relationship'))
      .map((relationship) => [relationship.getAttribute('Id'), relationship.getAttribute('Target')]));
    for (const [resolve, target] of [[acceptChanges, /^#StraddlingRange$/u], [rejectChanges, /^#_safe_docx_original_\d+$/u]] as const) {
      const side = parseXml(await documentXml(elided.document));
      resolve(side);
      const links = Array.from(side.getElementsByTagName('w:hyperlink')).filter((element) => element.textContent)
        .map((element) => targets.get(element.getAttribute('r:id')));
      expect(links).toHaveLength(1);
      expect(links[0]).toMatch(target);
    }
  }, 120_000);

  test('blocks inside a complex field that opens in an earlier block are not set aside, so a renamed target split across them fails as in the full comparison', async () => {
    // The field characters are read as the parser reads them, however their type is spelled.
    for (const spell of [
      (type: string) => `w:fldCharType="${type}"`,
      (type: string) => `w:fldCharType='${type}'`,
      (type: string) => `w:fldCharType="${type.replace(/^(.)(.)/u, (_, first: string, second: string) => `${first}&#${second.charCodeAt(0)};`)}"`,
    ]) {
      const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
      const fieldChar = (type: string) => `<w:r><w:fldChar ${spell(type)}/></w:r>`;
      const instruction = (text: string) => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
      const filler = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `<w:p>${run(`${prefix} ${index}`)}</w:p>`).join('');
      // The HYPERLINK's local target is \l, a space held by its own paragraph, then the bookmark name.
      const field = `<w:p>${fieldChar('begin')}${instruction(' HYPERLINK \\l')}</w:p>` + filler('before', 12) +
        `<w:p>${instruction(' ')}</w:p>` + filler('after', 12) +
        `<w:p>${instruction('StraddlingRange')}${fieldChar('separate')}${run('Field result')}${fieldChar('end')}</w:p>` +
        filler('ordinary', 48);
      const [original, revised] = await straddlingPair(() => undefined);
      const withField = async (bytes: Buffer) => {
        const archive = await DocxArchive.load(bytes);
        const xml = await archive.getDocumentXml();
        archive.setDocumentXml(xml.replace('<w:sectPr', `${field}<w:sectPr`));
        return archive.save();
      };
      const [left, right] = [await withField(original), await withField(revised)];
      const plan = await planUnchangedRunElision(left, right);
      expect(plan!.elidedBlocks).toBeGreaterThan(0);
      expect(await documentXml(plan!.original)).toContain('> </w:instrText>');
      const outcome = (options: Parameters<typeof compareDocumentsAtomizer>[2]) => compareDocumentsAtomizer(left, right, { date: DATE, ...options })
        .then(async (result) => withCanonicalRevisionIds(await documentXml(result.document)), (error: { code?: string; failedChecks?: unknown }) => [error.code, error.failedChecks]);
      expect(await outcome({})).toEqual(await outcome({ elideUnchangedRuns: false }));
    }
  }, 240_000);

  test('a field character before the body leaves the documents whole, since the field it opens can run into the body', async () => {
    const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
    const fieldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const instruction = (text: string) => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
    const filler = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `<w:p>${run(`${prefix} ${index}`)}</w:p>`).join('');
    const tail = filler('before', 55) + `<w:p>${instruction(' ')}</w:p>` + filler('after', 55) +
      `<w:p>${instruction('StraddlingRange')}${fieldChar('separate')}${run('Field result')}${fieldChar('end')}</w:p>`;
    const [original, revised] = await straddlingPair(() => undefined);
    const withField = async (bytes: Buffer) => {
      const archive = await DocxArchive.load(bytes);
      const xml = await archive.getDocumentXml();
      archive.setDocumentXml(xml
        .replace('<w:body>', `<w:background>${fieldChar('begin')}${instruction(' HYPERLINK \\l')}</w:background><w:body>`)
        .replace('<w:sectPr', `${tail}<w:sectPr`));
      return archive.save();
    };
    const [left, right] = [await withField(original), await withField(revised)];
    expect(await planUnchangedRunElision(left, right)).toBeUndefined();
    const outcome = (options: Parameters<typeof compareDocumentsAtomizer>[2]) => compareDocumentsAtomizer(left, right, { date: DATE, ...options })
      .then(async (result) => withCanonicalRevisionIds(await documentXml(result.document)), (error: { code?: string; failedChecks?: unknown }) => [error.code, error.failedChecks]);
    expect(await outcome({})).toEqual(await outcome({ elideUnchangedRuns: false }));
  }, 240_000);

  test('a renamed bookmark that no set-aside block names keeps the reduced comparison, and its renames reach the caller', async () => {
    const [original, revised] = await straddlingPair(() => undefined);
    const { operations } = await compareWithRenames(original, revised);
    expect(operations['elision.renameMismatch']).toBeUndefined();
    expect(operations['elision.restoreFallback']).toBeUndefined();
  }, 240_000);

  test('a set-aside bookmark already named like a generated one sends a renaming pair to the full comparison, which picks the generated names around it', async () => {
    const [original, revised] = await straddlingPair((index) => (index === 15
      ? '<w:p><w:bookmarkStart w:id="40" w:name="_safe_docx_original_1"/><w:r><w:t>Clause 15 carries a taken name.</w:t></w:r><w:bookmarkEnd w:id="40"/></w:p>'
      : undefined));
    const { elided, operations } = await compareWithRenames(original, revised);
    expect(operations['elision.renameMismatch']).toBe(1);
    expect(operations['elision.restoreFallback']).toBe(1);
    expect(await documentXml(elided.document)).toContain('_safe_docx_original_2');
  }, 240_000);

  test('a numbering change is located at the first paragraph applying the list, even when that paragraph was set aside', async () => {
    const numbering = (lvlText: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
      `<w:numFmt w:val="decimal"/><w:lvlText w:val="${lvlText}"/></w:lvl></w:abstractNum>` +
      `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const withNumbering = async (document: Buffer, lvlText: string) => {
      const archive = await DocxArchive.load(document);
      archive.setFile('word/numbering.xml', numbering(lvlText));
      const rels = await archive.getFile('word/_rels/document.xml.rels');
      archive.setFile('word/_rels/document.xml.rels', rels!.replace('</Relationships>',
        '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'));
      const types = await archive.getFile('[Content_Types].xml');
      archive.setFile('[Content_Types].xml', types!.replace('</Types>',
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
      return archive.save();
    };
    const blocks = (index: number) => index === 4
      ? '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>End of the first section.</w:t></w:r></w:p>'
      : index === 20
        ? '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>A numbered clause.</w:t></w:r></w:p>'
        : undefined;
    const original = await withNumbering(await buildDocxFromBodyXml(body(40, blocks)), '%1.');
    const revised = await withNumbering(await buildDocxFromBodyXml(body(40, (index) =>
      blocks(index) ?? (index === 39 ? clause(39, 'Clause 39 is new.') : undefined))), '(%1)');
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeGreaterThan(0);
    expect(operations['elision.restoreFallback']).toBeUndefined();
    const located = (changes: typeof elided.unrepresentedChanges) =>
      (changes ?? []).filter((change) => change.scope === 'numbering').map((change) => change.sectionIndex);
    expect(located(full.unrepresentedChanges)).toEqual([1]);
    expect(located(elided.unrepresentedChanges)).toEqual(located(full.unrepresentedChanges));
  }, 120_000);

  test('w14 stamps bound to another namespace are content: a changed one is compared, not paired away', async () => {
    const stamp = (value: string) => (index: number) => index === 9
      ? clause(9).replace('<w:p>', `<w:p w14:textId="${value}">`) : undefined;
    const rebind = (xml: string) => xml.replace(/xmlns:w14="[^"]*"/u, 'xmlns:w14="urn:custom-extension"');
    const original = await withDocumentXml(await buildDocxFromBodyXml(body(24, stamp('22222222'))), rebind);
    const revised = await withDocumentXml(await buildDocxFromBodyXml(body(24, (index) =>
      stamp('11111111')(index) ?? (index === 23 ? clause(23, 'Clause 23 is new.') : undefined))), rebind);
    expect(await documentXml(original)).toContain('xmlns:w14="urn:custom-extension"');
    const { elided, full } = await compareBothWays(original, revised);
    expect(elided.stats).toEqual(full.stats);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('paragraph ids repeated inside an unchanged run are compared, so the duplicate is still dropped', async () => {
    const stamped = (index: number) => index === 8 || index === 9
      ? clause(index).replace('<w:p>', '<w:p w14:paraId="DEADBEEF" w14:textId="12345678">')
      : index === 23 ? clause(23, 'Clause 23 is new.') : undefined;
    const original = await buildDocxFromBodyXml(body(24, (index) => (index === 23 ? undefined : stamped(index))));
    const revised = await buildDocxFromBodyXml(body(24, stamped));
    const { elided, full } = await compareBothWays(original, revised);
    const redline = await documentXml(elided.document);
    expect(redline.split('w14:paraId="DEADBEEF"').length - 1).toBe(1);
    expect(withCanonicalRevisionIds(redline)).toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

  test('a namespace declared on the body leaves the documents to the full comparison', async () => {
    const withBodyPrefix = async (document: Buffer) => {
      const archive = await DocxArchive.load(document);
      const xml = await archive.getDocumentXml();
      archive.setDocumentXml(xml
        .replace('<w:body>', `<w:body xmlns:q="${W}">`)
        .replace('<w:p><w:r><w:t xml:space="preserve">Clause 10 ', '<w:p><q:r><w:t xml:space="preserve">Clause 10 ')
        .replace(/(Clause 10 sets out[^<]*<\/w:t>)<\/w:r>/u, '$1</q:r>'));
      return archive.save();
    };
    const original = await withBodyPrefix(await buildDocxFromBodyXml(body(24)));
    const revised = await withBodyPrefix(await buildDocxFromBodyXml(body(24, (index) =>
      (index === 23 ? clause(23, 'Clause 23 is new.') : undefined))));
    expect(await documentXml(original)).toContain('<q:r>');
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.elidedBlocks']).toBeUndefined();
    expect(await documentXml(elided.document)).toBe(await documentXml(full.document));
  }, 120_000);

  test('a comment between unchanged blocks ends a run instead of being set aside with it', async () => {
    const commented = (index: number) => index === 11 ? `<!--keep review note-->${clause(11)}`
      : index === 23 ? clause(23, 'Clause 23 is new.') : undefined;
    const original = await buildDocxFromBodyXml(body(24, (index) => (index === 11 ? commented(11) : undefined)));
    const revised = await buildDocxFromBodyXml(body(24, commented));
    const { elided, full } = await compareBothWays(original, revised);
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
  }, 120_000);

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

  test('patience anchors stay an in-order matching when input built to need one pass per anchor spends the budget', () => {
    // Each window strips one common block and exposes one new unique anchor.
    const groups = 4000;
    const side = (tag: string) => ['guard-' + tag, 'shared',
      ...Array.from({ length: groups }, (_, i) => [`x${i}`, `${tag}${i}`, `x${i}`]).flat(), 'end-' + tag];
    const original = side('o');
    const revised = side('r');
    const started = performance.now();
    const anchors = patienceAnchors(original, revised);
    const elapsed = performance.now() - started;
    expect(anchors.length).toBeGreaterThan(0);
    for (let n = 0; n < anchors.length; n++) {
      const [o, r] = anchors[n]!;
      expect(original[o]).toBe(revised[r]);
      if (n > 0) {
        expect(o).toBeGreaterThan(anchors[n - 1]![0]);
        expect(r).toBeGreaterThan(anchors[n - 1]![1]);
      }
    }
    // Unbounded, this input yields 2 × groups + 1 anchors, one window at a time.
    expect(anchors.length).toBeLessThan(groups / 10);
    expect(elapsed).toBeLessThan(5_000);
  });

  test('patience anchors pair blocks that occur once on each side, in order, and skip a crossing move', () => {
    expect(patienceAnchors(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd'])).toEqual([[0, 0], [2, 2], [3, 3]]);
    // `m` moves from first to last: the longer in-order chain wins.
    expect(patienceAnchors(['m', 'a', 'b', 'c'], ['a', 'b', 'c', 'm'])).toEqual([[1, 0], [2, 1], [3, 2]]);
    // A repeated key is not an anchor unless the common prefix or suffix reaches it.
    expect(patienceAnchors(['p', 'q', 'p'], ['q', 'p', 'p'])).toEqual([[1, 0], [2, 2]]);
  });
});

describe('set-aside blocks are ones every longest alignment pairs', () => {
  const spaced = (before: number) => `<w:pPr><w:spacing w:before="${before}"/></w:pPr>`;
  const said = (text: string, pPr = '', rPr = '') =>
    `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const NUMBERING = `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
    `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2)"/></w:lvl>` +
    `</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const numbered = async (bodyXml: string): Promise<Buffer> => {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml(bodyXml));
    archive.setFile('word/numbering.xml', NUMBERING);
    archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!.replace('</Relationships>',
      '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'));
    archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
    return archive.save();
  };
  const listed = (text: string, level: number, before?: number) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>` +
    `${before === undefined ? '' : `<w:spacing w:before="${before}"/>`}</w:pPr>` +
    `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const distinct = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => said(`${prefix} unchanged clause number ${index} of the agreement.`));

  async function expectSameAsFull(original: Buffer, revised: Buffer) {
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.restoreFallback']).toBeUndefined();
    expect(operations['elision.alignmentKeyMismatch']).toBeUndefined();
    expect(withCanonicalRevisionIds(await documentXml(elided.document)))
      .toBe(withCanonicalRevisionIds(await documentXml(full.document)));
    expect(elided.stats).toEqual(full.stats);
    // The inputs are read as the comparison reads them: parsed, serialized and parsed again.
    const asCompared = async (document: Buffer) => parseXml(new XMLSerializer().serializeToString(parseXml(await documentXml(document))));
    const redline = await documentXml(elided.document);
    const accepted = parseXml(redline);
    acceptChanges(accepted);
    expect(paragraphTexts(accepted)).toEqual(paragraphTexts(await asCompared(revised)));
    const rejected = parseXml(redline);
    rejectChanges(rejected);
    expect(paragraphTexts(rejected)).toEqual(paragraphTexts(await asCompared(original)));
    return { elidedBlocks: operations['elision.elidedBlocks'] ?? 0, full };
  }

  // Blocks the comparison's alignment key cannot tell apart: same text with
  // different paragraph or run formatting, or empty paragraphs holding only
  // paragraph properties. A deletion among them leaves several longest
  // alignments, and the full comparison chooses one by its own tie rules.
  const repeated = Array.from({ length: 30 }, (_, index) => said('Identical visible paragraph', spaced(index)));
  const blank = Array.from({ length: 30 }, (_, index) => `<w:p>${spaced(index)}</w:p>`);
  const boldAndPlain = Array.from({ length: 30 }, (_, index) =>
    said('Identical visible paragraph', '', index % 2 ? '<w:rPr><w:b/></w:rPr>' : ''));
  const closing = said('Closing clause.');
  const ambiguous: Array<[string, string[], string[]]> = [
    ['same text, different spacing, the first deleted', repeated, repeated.slice(1)],
    ['same text, different spacing, one in the middle deleted', repeated, repeated.filter((_, index) => index !== 12)],
    ['empty paragraphs with different spacing, the first deleted', [...blank, closing], [...blank.slice(1), closing]],
    ['empty paragraphs with different spacing, one in the middle deleted', [...blank, closing], [...blank.filter((_, index) => index !== 12), closing]],
    ['same text, bold and plain alternating, the first deleted', boldAndPlain, boldAndPlain.slice(1)],
  ];
  for (const [label, original, revised] of ambiguous) {
    test(
      `${label}: the redline and statistics match the full comparison`,
      async () => {
        const { full } = await expectSameAsFull(
          await buildDocxFromBodyXml(original.join('')), await buildDocxFromBodyXml(revised.join('')));
        expect(full.stats.formatChanges).toBeGreaterThan(1);
      },
      120_000,
    );
  }

  // Line endings the comparison reads as a line feed, after it parses,
  // serializes and parses each document again.
  const nextRun = '</w:t></w:r><w:r><w:t xml:space="preserve">';
  const lineEndings: Array<[string, string, string]> = [
    ['next line', String.fromCharCode(0x85), '\n'],
    ['line separator', String.fromCharCode(0x2028), '\n'],
    ['paragraph separator', String.fromCharCode(0x2029), '\n'],
    ['carriage return reference', '&#13;', '\n'],
    ['carriage return and line feed', '\r\n', '\n'],
    // A tag between a carriage return and a line feed keeps them two line endings.
    ['carriage return reference ending one run and a line feed starting the next', `&#13;${nextRun}\n`, '\n\n'],
    ['carriage return ending one run and a line feed starting the next', `\r${nextRun}\n`, '\n\n'],
  ];
  for (const [label, ending, asRead] of lineEndings) {
    test(`text with a ${label} is keyed as the comparison reads it, so look-alike copies written with a line feed are seen`, async () => {
      const twoLines = (index: number, separator: string, pPr = '') => said(`Distinct clause ${index}${separator}continuation.`, pPr);
      const common = [...distinct('Prefix', 2), ...Array.from({ length: 20 }, (_, index) => twoLines(index, ending)), ...distinct('Suffix', 2)];
      const extra = distinct('Extra', 4);
      const copies = Array.from({ length: 20 }, (_, index) => twoLines(index, asRead, spaced(240)));
      const { full } = await expectSameAsFull(
        await buildDocxFromBodyXml([...common, ...extra].join('')),
        await buildDocxFromBodyXml([...copies, ...extra, ...common].join('')));
      expect(full.stats.formatChanges).toBeGreaterThan(1);
    }, 120_000);
  }

  test('a group of look-alike blocks at the edge of a run keeps the run, less the blocks whose pairing is contested', async () => {
    const group = Array.from({ length: 6 }, (_, index) => said('Not used', spaced(index * 20)));
    const opening = distinct('Opening', 20);
    const closingRun = distinct('Closing', 20);
    const { elidedBlocks } = await expectSameAsFull(
      await buildDocxFromBodyXml([...opening, ...group, ...closingRun].join('')),
      await buildDocxFromBodyXml([...opening, ...group.slice(1), ...closingRun].join('')));
    expect(elidedBlocks).toBeGreaterThan(24);
  }, 120_000);

  test('duplicates whose pairing is forced are still set aside', async () => {
    const original = distinct('Body', 40).flatMap((block, index) => [block, `<w:p>${spaced(index % 3)}</w:p>`]);
    const revised = original.map((block, index) =>
      index === 40 ? said('Body unchanged clause number 20 of the agreement, as amended.') : block);
    const { elidedBlocks } = await expectSameAsFull(
      await buildDocxFromBodyXml(original.join('')), await buildDocxFromBodyXml(revised.join('')));
    expect(elidedBlocks).toBeGreaterThan(60);
  }, 120_000);

  test('a list label that a set-aside run would change is kept compared, so the same duplicate is preferred', async () => {
    // The run holds a level-0 item, which restarts level 1. Set aside, it no
    // longer restarts the count, and the label preference between the two
    // "Reserved" items would pick the other one.
    const run = distinct('Body', 20).map((block, index) => index === 10 ? listed('Heading inside the unchanged run.', 0) : block);
    const tail = distinct('Closing', 3);
    const original = [listed('First preliminary item.', 1), listed('Second preliminary item.', 1), ...run,
      listed('Reserved', 1, 0), listed('Reserved', 1, 240), ...tail];
    const revised = [listed('First preliminary item.', 1), ...run,
      listed('A new item before the reserved one.', 1), listed('Reserved', 1, 240), ...tail];
    await expectSameAsFull(await numbered(original.join('')), await numbered(revised.join('')));
  }, 120_000);

  test('numbered clauses whose labels shift alike on both sides are still set aside', async () => {
    const clauses = Array.from({ length: 40 }, (_, index) => listed(`Numbered clause ${index} of the agreement stays as it was.`, 0));
    const revised = clauses.map((block, index) => index === 30 ? listed('Numbered clause 30 of the agreement is amended here.', 0) : block);
    const { elidedBlocks } = await expectSameAsFull(await numbered(clauses.join('')), await numbered(revised.join('')));
    expect(elidedBlocks).toBeGreaterThan(20);
  }, 120_000);

  test('the keys read from the source text are the comparison\'s own keys for each kind of block', async () => {
    const field = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const table = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell &amp; text</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const blocks = [
      said('Plain text with &lt;escaped&gt; characters &#x263A;.'),
      said('Spaced', spaced(120)),
      `<w:p>${spaced(10)}</w:p>`,
      '<w:p><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:tab/></w:r></w:p>',
      listed('A first-level item.', 0),
      listed('A second-level item.', 1),
      listed('Another first-level item.', 0),
      field,
      table,
      '<w:p w:rsidR="00AB12CD"><w:r w:rsidR="00AB12CD"><w:t>Stamped</w:t></w:r></w:p>',
      ...lineEndings.map(([, ending]) => said(`Two${ending}lines`)),
      // A list style named through a reference to a separator, which the second parse reads as a space.
      `<w:p><w:pPr><w:pStyle w:val="List&#x85;Style"/></w:pPr><w:r><w:t>Styled into the list.</w:t></w:r></w:p>`,
      // A numbered paragraph whose mark is deleted and whose only text is a separator, which trims away after the round trip.
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:rPr><w:del w:id="901" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
        '<w:r><w:t xml:space="preserve">&#x85;</w:t></w:r></w:p>',
      listed('A first-level item after it.', 0),
      said('A reference to a line feed&#10;and a tab&#9;.'),
      field.replace(' PAGE ', ` PAGE${String.fromCharCode(0x85)}\\* MERGEFORMAT `),
    ];
    const listStyle = `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="List Style"><w:name w:val="List Style"/>` +
      `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style></w:styles>`;
    const styled = await DocxArchive.load(await numbered(blocks.join('')));
    styled.setFile('word/styles.xml', listStyle);
    styled.setFile('word/_rels/document.xml.rels', (await styled.getFile('word/_rels/document.xml.rels'))!.replace('</Relationships>',
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'));
    styled.setFile('[Content_Types].xml', (await styled.getFile('[Content_Types].xml'))!.replace('</Types>',
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'));
    const document = await styled.save();
    const planned = await planAlignmentKeys(document, document);
    expect(planned).toBeDefined();
    const archive = await DocxArchive.load(document);
    // The comparison parses, serializes and parses each document again before it aligns.
    const root = parseXml(new XMLSerializer().serializeToString(parseXml(await archive.getDocumentXml()))).documentElement!;
    const bodyElement = Array.from(root.childNodes).find((node) => node.nodeType === 1 && (node as Element).localName === 'body') as Element;
    const identities = computeNumberingIdentities(root, {
      numberingXml: (await archive.getNumberingXml()) ?? undefined,
      stylesXml: (await archive.getStylesXml()) ?? undefined,
    });
    const children = Array.from(bodyElement.childNodes).filter((node) => node.nodeType === 1) as Element[];
    const engineKeys = siblingAlignmentKeys(children, identities);
    // The styled paragraph is in the list, as the comparison reads its style name.
    expect(engineKeys.find((key) => key.includes('Styled into the list.'))).toContain('1:0');
    expect(planned!.original).toEqual(engineKeys);
    expect(planned!.uncertain).toBe(0);
  }, 120_000);

  test('the comparison is checked to align the reduced bodies by the keys the plan read', async () => {
    const original = await buildDocxFromBodyXml(body(40));
    const revised = await buildDocxFromBodyXml(body(40, (index) => index === 39 ? clause(39, 'Clause 39 is new.') : undefined));
    const plan = await planUnchangedRunElision(original, revised);
    expect(plan).toBeDefined();
    const { original: left, revised: right } = plan!.alignment;
    expect(alignsAsPlanned(plan!, left, right)).toBe(true);
    // A different key where the plan read one exactly, or a child more or less, sends the pair to the full comparison.
    expect(alignsAsPlanned(plan!, [`${left[0]}x`, ...left.slice(1)], right)).toBe(false);
    expect(alignsAsPlanned(plan!, left.slice(1), right)).toBe(false);
    // Two blocks the plan keyed apart that the comparison keys alike.
    expect(alignsAsPlanned(plan!, [left[1]!, ...left.slice(1)], right)).toBe(false);
  }, 120_000);

  test('the planner checks the time budget, and running out of it ends the comparison instead of starting the full one', async () => {
    const original = await buildDocxFromBodyXml(body(40));
    const revised = await buildDocxFromBodyXml(body(40, (index) => index === 39 ? clause(39, 'Clause 39 is new.') : undefined));
    startOperationCounting();
    const outcome = await withTimeBudget(60_000, () => compareDocumentsAtomizer(original, revised, { date: DATE }), () => true)
      .then(() => undefined, (error: unknown) => error);
    const operations = stopOperationCounting();
    expect(outcome).toBeInstanceOf(ComparisonTimeoutError);
    expect((outcome as ComparisonTimeoutError).detail).toMatchObject({ stage: 'elision.plan' });
    expect(operations['elision.planFailed']).toBeUndefined();
  }, 120_000);

  test('bookmark ids are predicted renumbered from names as written, before the comparison re-serializes them', async () => {
    // The names read alike only after the round trip; the comparison compares them before it, and renumbers.
    const marked = (name: string) => `<w:p><w:bookmarkStart w:id="2" w:name="${name}"/><w:bookmarkEnd w:id="2"/></w:p>`;
    const original = await buildDocxFromBodyXml(marked('A&#x85;Z') + body(30));
    const revised = await buildDocxFromBodyXml(marked('A Z') + body(30));
    const planned = await planAlignmentKeys(original, revised);
    expect(planned).toBeDefined();
    expect(planned!.uncertain).toBeGreaterThan(0);
  }, 120_000);

  test('the time budget is checked before longest alignments gives up at its anchor cap', async () => {
    const original = new Array<string>(2_001).fill('x');
    const revised = new Array<string>(2_000).fill('x');
    const outcome = await withTimeBudget(60_000, async () => longestAlignments(original, revised), () => true)
      .then(() => undefined, (error: unknown) => error);
    expect(outcome).toBeInstanceOf(ComparisonTimeoutError);
  });

  test('longest alignments: a pair is forced only when every longest alignment holds it', () => {
    // Unique keys: every pair of the one longest alignment is forced.
    const unique = longestAlignments(['a', 'b', 'c'], ['a', 'c']);
    expect(Array.from(unique!.forced)).toEqual([0, -1, 1]);
    expect(unique!.contested).toEqual([]);
    // One of three equal keys deleted: each original copy may pair with either revised copy.
    const equal = longestAlignments(['x', 'x', 'x'], ['x', 'x']);
    expect(Array.from(equal!.forced)).toEqual([-1, -1, -1]);
    expect(equal!.contested.length).toBeGreaterThan(0);
    // Equal keys whose pairing the unique keys around them pin down are forced.
    const pinned = longestAlignments(['x', 'a', 'x', 'b'], ['x', 'a', 'x', 'b']);
    expect(Array.from(pinned!.forced)).toEqual([0, 1, 2, 3]);
  });
});

describe('the paragraph limit counts what is compared', () => {
  test(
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

  test('within the limit, a plan that would keep more than half the paragraphs is not used, so a fallback cannot nearly double the work', async () => {
    const original = await buildDocxFromBodyXml(body(30));
    const revised = await buildDocxFromBodyXml(body(30, (index) => index === 7 || index === 22 ? clause(index, `Clause ${index} changes.`) : undefined));
    const plan = await planUnchangedRunElision(original, revised);
    expect(plan!.elidedBlocks).toBeGreaterThan(0);
    expect(plan!.paragraphs.original).toBeGreaterThan(15);
    const { elided, full, operations } = await compareBothWays(original, revised);
    expect(operations['elision.notWorthwhile']).toBe(1);
    expect(operations['elision.elidedBlocks']).toBeUndefined();
    expect(await documentXml(elided.document)).toBe(await documentXml(full.document));
  }, 120_000);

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
