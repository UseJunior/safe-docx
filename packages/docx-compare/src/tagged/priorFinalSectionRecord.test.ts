/**
 * A prior `w:sectPrChange` that both inputs carry on the final body
 * `w:sectPr` is preserved, as it is on a paragraph-level section: the
 * aligned final section used to be published from the revised side with the
 * record stripped, so Reject All kept the new page size while Reject All of
 * the original restored the old one, and the comparison aborted with
 * formattingFidelity.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1632
 */

import { DocxArchive } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'Prior final section record in a comparison input', severity: 'critical' });

const MARGINS = '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const PORTRAIT = '<w:pgSz w:w="12240" w:h="15840"/>';
const TALL = '<w:pgSz w:w="12240" w:h="20160"/>';
const PRIOR = `<w:sectPr>${TALL}${MARGINS}<w:sectPrChange w:id="10" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"><w:sectPr>${PORTRAIT}${MARGINS}</w:sectPr></w:sectPrChange></w:sectPr>`;
const DATE = new Date('2026-02-03T04:05:06Z');
const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

async function withFinalSection(body: string, sectPr: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body));
  archive.setDocumentXml((await archive.getDocumentXml())!.replace('<w:sectPr/>', sectPr));
  return archive.save();
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await (await DocxArchive.load(docx)).getDocumentXml())!;
}

describe('a prior record on the final body section that both inputs carry', () => {
  for (const [label, revisedText] of [['no edit', 'Body text.'], ['a body edit', 'Body text, amended.']] as const) {
    test(`is preserved with its author and date (${label})`, async () => {
      const original = await withFinalSection(paragraph('Body text.'), PRIOR);
      const revised = await withFinalSection(paragraph(revisedText), PRIOR);
      const result = await compareDocuments(original, revised, { author: 'Comparator', date: DATE });
      const xml = await documentXml(result.document);
      expect(xml).toMatch(/<w:sectPrChange [^>]*w:author="Reviewer"[^>]*>/u);
      expect(xml).toContain('w:date="2026-01-01T00:00:00Z"');
      // Reject restores the old page size, as it does for the original; Accept keeps the new one.
      expect(rejectAllChanges(xml)).toContain('w:h="15840"');
      expect(rejectAllChanges(await documentXml(original))).toContain('w:h="15840"');
      expect(acceptAllChanges(xml)).toContain('w:h="20160"');
      const proof = await compareForProof(original, revised, { author: 'Comparator', date: DATE });
      expect(await finalPackageProofFailures(original, revised, proof.result.document, {
        bookmarkRenames: proof.bookmarkRenames,
        unrepresentedChanges: proof.result.unrepresentedChanges,
      })).toEqual([]);
    }, 60_000);
  }

  test('a prior record only the revised input carries is still not preserved', async () => {
    const plain = `<w:sectPr>${TALL}${MARGINS}</w:sectPr>`;
    const result = await compareDocuments(
      await withFinalSection(paragraph('Body text.'), plain),
      await withFinalSection(paragraph('Body text.'), PRIOR),
      { author: 'Comparator', date: DATE },
    );
    expect(await documentXml(result.document)).not.toContain('w:author="Reviewer"');
  }, 60_000);
});
