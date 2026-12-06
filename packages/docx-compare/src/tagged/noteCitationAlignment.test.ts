/**
 * A footnote citation run that differs between the inputs only in its
 * revision-session stamp (w:rsidRPr) must align as unchanged. It used to be
 * keyed by its exact subtree, so an edit next to it emitted the citation as
 * deleted plus inserted; both copies cited the same note, and Microsoft Word
 * refused the redline as corrupt (nvca-coi-2024-to-2025, found by the Word
 * check; the published 0.26.1 had the same defect).
 */

import { describe, expect } from 'vitest';
import { DocxArchive, buildSyntheticDocx } from '@usejunior/docx-core';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';

const TEST_FEATURE = 'Footnote Citation Alignment';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function citing(before: string, rsid: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['x'], footnoteOnParagraph: 0, footnoteText: 'The note text stays the same',
  }));
  const run = (content: string) => `<w:r w:rsidRPr="${rsid}">${content}</w:r>`;
  archive.setDocumentXml(`<w:document ${NS}><w:body><w:p>`
    + run(`<w:t xml:space="preserve">${before}</w:t>`)
    + run('<w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/>')
    + run('<w:t>, and (ii) pay all declared dividends.</w:t>')
    + '</w:p><w:sectPr/></w:body></w:document>');
  return archive.save();
}

describe('footnote citations beside an edit', () => {
  test('a citation that differs only in w:rsidRPr stays one unchanged citation', async () => {
    const { document } = await compareDocuments(
      await citing('issue the shares of Preferred Stock not converted', '001A53FF'),
      await citing('issue the shares of Common Stock not converted', '00172F23'),
      { author: 'Comparator', date: null },
    );
    const xml = await (await DocxArchive.load(document)).getDocumentXml();
    expect(xml.match(/<w:footnoteReference\b/gu)).toHaveLength(1);
    expect(xml).toMatch(/<w:del\b/u);
  });
});
