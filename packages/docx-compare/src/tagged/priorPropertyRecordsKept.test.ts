import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

// #1592: a prior w:sectPrChange / w:tblPrExChange that both inputs carry,
// over unchanged properties, keeps its own author and date instead of being
// re-authored by the comparison. (The final body section is #1632.)
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Prior Property Records Kept' })
  .conformance(
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.32' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.35' },
  );

const EARLIER = 'w:author="Earlier Reviewer" w:date="2025-05-05T00:00:00Z"';

async function records(original: string, revised: string, name: string) {
  const originalBytes = await buildDocxFromBodyXml(original);
  const revisedBytes = await buildDocxFromBodyXml(revised);
  const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
    { author: 'Comparison', date: new Date('2026-01-01T00:00:00Z') });
  const xml = (await (await DocxArchive.load(result.document)).getDocumentXml())!;
  return {
    authors: Array.from(parseXml(xml).getElementsByTagNameNS(W, name))
      .map((record) => `${record.getAttributeNS(W, 'author')}@${record.getAttributeNS(W, 'date')}`),
    proof: await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames }),
  };
}

const sectionParagraph = (text: string) => '<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>'
  + `<w:sectPrChange w:id="60" ${EARLIER}><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:sectPrChange>`
  + `</w:sectPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (text: string, record: string) => '<w:tr><w:tblPrEx><w:jc w:val="center"/>' + record + '</w:tblPrEx>'
  + `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
const table = (rows: string) => '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
  + `<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl><w:p/>`;
const EXCEPTION_RECORD = `<w:tblPrExChange w:id="50" ${EARLIER}><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx></w:tblPrExChange>`;

describe('prior property records both inputs carry', () => {
  for (const [name, edit] of [['with an edit in the section', 'First section revised text'], ['with an edit elsewhere', 'First section text']] as const) {
    test(`a paragraph section record keeps its reviewer and date, ${name}`, async () => {
      const tail = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const { authors, proof } = await records(
        sectionParagraph('First section text') + tail('Second section'),
        sectionParagraph(edit) + tail(edit === 'First section text' ? 'Second section changed' : 'Second section'),
        'sectPrChange',
      );
      expect(authors).toEqual(['Earlier Reviewer@2025-05-05T00:00:00Z']);
      expect(proof).toEqual([]);
    }, 30000);
  }

  for (const [name, edit] of [['with an edit in the row', 'Alpha revised term'], ['without an edit', 'Alpha term']] as const) {
    test(`a row's table property exception record keeps its reviewer and date, ${name}`, async () => {
      const { authors, proof } = await records(
        table(row('Alpha term', EXCEPTION_RECORD) + row('Beta', '')),
        table(row(edit, EXCEPTION_RECORD) + row('Beta', '')),
        'tblPrExChange',
      );
      expect(authors).toEqual(['Earlier Reviewer@2025-05-05T00:00:00Z']);
      expect(proof).toEqual([]);
    }, 30000);
  }
});
