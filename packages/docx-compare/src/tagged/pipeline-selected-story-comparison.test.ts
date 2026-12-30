import { describe, expect, test } from 'vitest';
import { readFile } from 'node:fs/promises';
import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer as compareDocumentsAtomizerRedacted, TaggedPublicationSafetyError } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocumentsAtomizer: typeof compareDocumentsAtomizerRedacted = (original, revised, options = {}) =>
  compareDocumentsAtomizerRedacted(original, revised, { errorDetail: 'full', ...options });


const HEADER_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const FOOTER_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function runningStory(kind: 'header' | 'footer', content: string): string {
  const root = kind === 'header' ? 'hdr' : 'ftr';
  return `<?xml version="1.0"?><w:${root} xmlns:w="${OOXML.W_NS}" xmlns:r="${R_NS}"`
    + ' xmlns:v="urn:schemas-microsoft-com:vml"'
    + ' xmlns:o="urn:schemas-microsoft-com:office:office"'
    + ' xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"'
    + `>${content}</w:${root}>`;
}

function textBoxParagraph(text: string): string {
  return '<w:p><w:r><w:pict><v:shape id="shape1" o:spid="_x0000_s1026">'
    + '<v:textbox><w:txbxContent><w:p w14:paraId="20000001" w14:textId="20000001">'
    + `<w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></v:textbox>`
    + '</v:shape></w:pict></w:r></w:p>';
}

async function selectedHeaderFixture(options: {
  kind?: 'header' | 'footer';
  target?: string;
  storyContent: string;
  sectPrXml?: string;
  bodyXml?: string;
}): Promise<Buffer> {
  const kind = options.kind ?? 'header';
  const target = options.target ?? `${kind}1.xml`;
  const relationshipId = kind === 'header' ? 'rIdHeader' : 'rIdFooter';
  const relationshipType = kind === 'header' ? HEADER_RELATIONSHIP : FOOTER_RELATIONSHIP;
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(
    options.bodyXml ?? paragraph('Body'),
    [],
    { namespaces: { r: R_NS } },
  ));
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/>',
    options.sectPrXml
      ?? `<w:sectPr><w:${kind}Reference w:type="default" r:id="${relationshipId}"/></w:sectPr>`,
  ));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="${relationshipId}" Type="${relationshipType}" Target="${target}"/></Relationships>`,
  );
  archive.setFile(`word/${target}`, runningStory(kind, options.storyContent));
  return archive.save();
}

async function selectedHeaderXml(document: Buffer, path = 'word/header1.xml'): Promise<string> {
  const xml = await (await DocxArchive.load(document)).getFile(path);
  if (xml === null) throw new Error(`Missing selected story ${path}`);
  return xml;
}

function revisionCounts(xml: string): { insertions: number; deletions: number } {
  const document = parseXml(xml);
  return {
    insertions: document.getElementsByTagNameNS(OOXML.W_NS, 'ins').length,
    deletions: document.getElementsByTagNameNS(OOXML.W_NS, 'del').length,
  };
}

describe('ordinary relationship-selected story comparison', () => {

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'splices native revisions into the selected header and clears represented slots',
    async () => {
      const original = await selectedHeaderFixture({ storyContent: paragraph('Draft 17 September') });
      const revised = await selectedHeaderFixture({ storyContent: paragraph('Draft 18 September') });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);

      expect(revisionCounts(output).insertions).toBeGreaterThan(0);
      expect(revisionCounts(output).deletions).toBeGreaterThan(0);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Draft 18 September');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Draft 17 September');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'represents paragraph insertion beside package-unique internal story anchors',
    async () => {
      const first = '<w:bookmarkStart w:id="1" w:name="_bk_first"/>' + paragraph('First') + '<w:bookmarkEnd w:id="1"/>';
      const inserted = '<w:bookmarkStart w:id="2" w:name="_bk_second"/>' + paragraph('Second') + '<w:bookmarkEnd w:id="2"/>';
      const original = await selectedHeaderFixture({ storyContent: first });
      const revised = await selectedHeaderFixture({ storyContent: first + inserted });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);
      expect(revisionCounts(output).insertions).toBeGreaterThan(0);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Second');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).not.toContain('Second');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'keeps a changed foreign bookmark outside the internal-anchor exemption',
    async () => {
      const original = await selectedHeaderFixture({ storyContent: '<w:bookmarkStart w:id="1" w:name="clientBookmark"/>' + paragraph('First') + '<w:bookmarkEnd w:id="1"/>' });
      const revised = await selectedHeaderFixture({ storyContent: '<w:bookmarkStart w:id="1" w:name="renamedClientBookmark"/>' + paragraph('First') + '<w:bookmarkEnd w:id="1"/>' });
      const result = await compareDocumentsAtomizer(original, revised);
      expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([expect.objectContaining({ scope: 'header', kind: 'changed' })]));
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'reserves revision IDs package-wide across body, ordinary header, and nested text-box edits',
    async () => {
      const original = await selectedHeaderFixture({
        bodyXml: paragraph('Body original'),
        storyContent: paragraph('Header original') + textBoxParagraph('Box original'),
      });
      const revised = await selectedHeaderFixture({
        bodyXml: paragraph('Body revised'),
        storyContent: paragraph('Header revised') + textBoxParagraph('Box revised'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const archive = await DocxArchive.load(result.document);
      const revisionIds: string[] = [];
      for (const path of ['word/document.xml', 'word/header1.xml']) {
        const xml = await archive.getFile(path);
        if (!xml) throw new Error(`Missing compared part ${path}`);
        const document = parseXml(xml);
        for (const localName of ['ins', 'del']) {
          revisionIds.push(...Array.from(
            document.getElementsByTagNameNS(OOXML.W_NS, localName),
          ).map((element) => element.getAttributeNS(OOXML.W_NS, 'id') ?? ''));
        }
      }

      expect(revisionIds).not.toContain('');
      expect(new Set(revisionIds).size).toBe(revisionIds.length);
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'compares ordinary selected footer text through the same running-story pipeline',
    async () => {
      const original = await selectedHeaderFixture({
        kind: 'footer',
        storyContent: paragraph('Confidential — draft'),
      });
      const revised = await selectedHeaderFixture({
        kind: 'footer',
        storyContent: paragraph('Confidential — final'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document, 'word/footer1.xml');

      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Confidential — final');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Confidential — draft');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'round-trips a selected footer edit in the real OpenAgreements Letter of Intent',
    async () => {
      const original = await readFile(new URL(
        '../../../../tests/test_documents/open-agreements/letter-of-intent.docx',
        import.meta.url,
      ));
      const revisedArchive = await DocxArchive.load(original);
      const footerXml = await revisedArchive.getFile('word/footer1.xml');
      if (!footerXml) throw new Error('Real fixture has no word/footer1.xml');
      const footer = parseXml(footerXml);
      const text = Array.from(footer.getElementsByTagNameNS(OOXML.W_NS, 't'))
        .find((element) => element.textContent === 'Letter of Intent');
      if (!text) throw new Error('Real fixture footer text changed unexpectedly');
      text.textContent = 'Letter of Interest';
      revisedArchive.setFile('word/footer1.xml', new XMLSerializer().serializeToString(footer));

      const result = await compareDocumentsAtomizer(original, await revisedArchive.save());
      const comparedFooter = await selectedHeaderXml(result.document, 'word/footer1.xml');

      expect(extractRoundTripComparisonText(acceptAllChanges(comparedFooter)))
        .toContain('Letter of Interest');
      expect(extractRoundTripComparisonText(rejectAllChanges(comparedFooter)))
        .toContain('Letter of Intent');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
    30_000,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'pairs the same binding closure across different physical filenames',
    async () => {
      const original = await selectedHeaderFixture({
        target: 'header1.xml',
        storyContent: paragraph('Original allocation'),
      });
      const revised = await selectedHeaderFixture({
        target: 'header9.xml',
        storyContent: paragraph('Revised allocation'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document, 'word/header9.xml');

      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Revised allocation');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Original allocation');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'represents one physical story once and clears every selector alias',
    async () => {
      const firstSection = '<w:p><w:pPr><w:sectPr>'
        + '<w:headerReference w:type="default" r:id="rIdHeader"/>'
        + '</w:sectPr></w:pPr><w:r><w:t>Section one</w:t></w:r></w:p>';
      const finalSection = '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/></w:sectPr>';
      const original = await selectedHeaderFixture({
        bodyXml: firstSection + paragraph('Section two'),
        sectPrXml: finalSection,
        storyContent: paragraph('Shared original'),
      });
      const revised = await selectedHeaderFixture({
        bodyXml: firstSection + paragraph('Section two'),
        sectPrXml: finalSection,
        storyContent: paragraph('Shared revised'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const archive = await DocxArchive.load(result.document);
      const output = await selectedHeaderXml(result.document);

      expect(archive.listFiles().filter((path) => /^word\/header\d*\.xml$/u.test(path))).toEqual([
        'word/header1.xml',
      ]);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Shared revised');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Shared original');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'compares ordinary text inside an existing physical table cell without changing topology',
    async () => {
      const table = (text: string): string => '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>'
        + `<w:tr><w:tc><w:tcPr/><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const original = await selectedHeaderFixture({ storyContent: table('Cell original') });
      const revised = await selectedHeaderFixture({ storyContent: table('Cell revised') });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);
      const outputDoc = parseXml(output);

      expect(outputDoc.getElementsByTagNameNS(OOXML.W_NS, 'tbl')).toHaveLength(1);
      expect(outputDoc.getElementsByTagNameNS(OOXML.W_NS, 'tr')).toHaveLength(1);
      expect(outputDoc.getElementsByTagNameNS(OOXML.W_NS, 'tc')).toHaveLength(1);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Cell revised');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Cell original');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'ignores pretty-print indentation around an admitted table-cell paragraph',
    async () => {
      const indentedTable = (text: string): string => `
  <w:tbl>
    <w:tr>
      <w:tc>
        <w:tcPr/>
        <w:p><w:r><w:t>${text}</w:t></w:r></w:p>
      </w:tc>
    </w:tr>
  </w:tbl>
`;
      const compactTable = (text: string): string => '<w:tbl><w:tr><w:tc><w:tcPr/>'
        + `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const original = await selectedHeaderFixture({ storyContent: indentedTable('Cell original') });
      const revised = await selectedHeaderFixture({ storyContent: compactTable('Cell revised') });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);

      expect(revisionCounts(output).insertions).toBeGreaterThan(0);
      expect(revisionCounts(output).deletions).toBeGreaterThan(0);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Cell revised');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Cell original');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'keeps whitespace-only DrawingML leaf text semantically significant',
    async () => {
      const drawing = (text: string): string => '<w:p><w:r><w:drawing>'
        + `<a:t xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${text}</a:t>`
        + '</w:drawing></w:r></w:p>';
      const original = await selectedHeaderFixture({
        storyContent: drawing(' ') + paragraph('Tail original'),
      });
      const revised = await selectedHeaderFixture({
        storyContent: drawing('') + paragraph('Tail revised'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);

      const leaves = (xml: string): string[] =>
        Array.from(parseXml(xml).getElementsByTagName('a:t')).map((leaf) => leaf.textContent ?? '');
      expect(leaves(acceptAllChanges(output))).toEqual(['']);
      expect(leaves(rejectAllChanges(output))).toEqual([' ']);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Tail revised');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Tail original');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'tracks insertion and deletion in the admitted root paragraph sequence',
    async () => {
      const original = await selectedHeaderFixture({
        storyContent: paragraph('Keep') + paragraph('Delete me'),
      });
      const revised = await selectedHeaderFixture({
        storyContent: paragraph('Keep') + paragraph('Insert me'),
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);

      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Keep\nInsert me');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Keep\nDelete me');
      expect(revisionCounts(output).insertions).toBeGreaterThan(0);
      expect(revisionCounts(output).deletions).toBeGreaterThan(0);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'keeps a PAGE field intact while revising neighboring ordinary text',
    async () => {
      const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        + '<w:r><w:instrText> PAGE </w:instrText></w:r>'
        + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        + '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
      const original = await selectedHeaderFixture({
        storyContent: `<w:p>${field}<w:r><w:t> — Draft</w:t></w:r></w:p>`,
      });
      const revised = await selectedHeaderFixture({
        storyContent: `<w:p>${field}<w:r><w:t> — Final</w:t></w:r></w:p>`,
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);
      const outputDoc = parseXml(output);

      expect(outputDoc.getElementsByTagNameNS(OOXML.W_NS, 'fldChar')).toHaveLength(3);
      expect(outputDoc.getElementsByTagNameNS(OOXML.W_NS, 'instrText')[0]?.textContent).toBe(' PAGE ');
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Final');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toContain('Draft');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'keeps the pre-publication raw ancillary field audit fail-closed',
    async () => {
      const malformedField = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        + '<w:r><w:instrText> PAGE </w:instrText></w:r></w:p>';
      const original = await selectedHeaderFixture({ storyContent: malformedField });
      const revised = await selectedHeaderFixture({ storyContent: malformedField });

      await expect(compareDocumentsAtomizer(original, revised)).rejects.toThrow(/ancillary story safety/i);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'validates accept and reject projections of relationship-selected stories',
    async () => {
      const projectionUnsafeField = '<w:p>'
        + '<w:del w:id="41" w:author="Prior"><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:del>'
        + '<w:r><w:instrText> PAGE </w:instrText></w:r>'
        + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
      const original = await selectedHeaderFixture({ storyContent: projectionUnsafeField });
      const revised = await selectedHeaderFixture({ storyContent: projectionUnsafeField });

      await expect(compareDocumentsAtomizer(original, revised)).rejects.toSatisfy(
        (error: unknown) => error instanceof TaggedPublicationSafetyError
          && error.checks.fieldStructure === false,
      );
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'keeps an unchanged selected story byte-identical during an ordinary body edit',
    async () => {
      const storyContent = paragraph('Unchanged running header');
      const original = await selectedHeaderFixture({
        bodyXml: paragraph('Original body'),
        storyContent,
      });
      const revised = await selectedHeaderFixture({
        bodyXml: paragraph('Revised body'),
        storyContent,
      });
      const result = await compareDocumentsAtomizer(original, revised);

      expect(await selectedHeaderXml(result.document)).toBe(await selectedHeaderXml(revised));
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'tracks a structural table-row insertion with a whole-row revision',
    async () => {
      const row = (text: string): string => `<w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
      const original = await selectedHeaderFixture({
        storyContent: `<w:tbl>${row('One')}</w:tbl>`,
      });
      const revised = await selectedHeaderFixture({
        storyContent: `<w:tbl>${row('One')}${row('Two')}</w:tbl>`,
      });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);
      const rowMarkers = Array.from(parseXml(output).getElementsByTagNameNS(OOXML.W_NS, 'trPr'))
        .flatMap((trPr) => Array.from(trPr.childNodes))
        .filter((child) => child.nodeType === 1 && (child as Element).namespaceURI === OOXML.W_NS)
        .map((child) => (child as Element).localName);

      expect(rowMarkers).toEqual(['ins']);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toContain('Two');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).not.toContain('Two');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test(
    'tracks a whole table inserted in a header',
    async () => {
      const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>One</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
      const original = await selectedHeaderFixture({ storyContent: paragraph('Header') });
      const revised = await selectedHeaderFixture({ storyContent: table + paragraph('Header') });
      const result = await compareDocumentsAtomizer(original, revised);
      const output = await selectedHeaderXml(result.document);

      const tables = (xml: string): number => parseXml(xml).getElementsByTagName('w:tbl').length;
      expect(tables(acceptAllChanges(output))).toBe(1);
      expect(tables(rejectAllChanges(output))).toBe(0);
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).not.toContain('One');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );
});
