import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

// #1150: a run holding only w:rPr on one side (a save dropped it) became an
// empty w:del: Word listed an empty revision and a one-word edit reported
// two deletions.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Content Free Run Revisions' });

const EMPTY_RUN = '<w:r><w:rPr><w:szCs w:val="22"/><w:u w:val="single"/></w:rPr></w:r>';
const fieldParagraph = (extra: string) =>
  '<w:p><w:r><w:t xml:space="preserve">See Section </w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> REF _Ref1 \\r \\h </w:instrText></w:r>' +
  extra +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>2.1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const preamble = (word: string) => `<w:p><w:r><w:t xml:space="preserve">The ${word} agrees.</w:t></w:r></w:p>`;

async function compare(original: string, revised: string) {
  const originalBytes = await buildDocxFromBodyXml(original);
  const revisedBytes = await buildDocxFromBodyXml(revised);
  const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
    { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') });
  const xml = (await (await DocxArchive.load(result.document)).getDocumentXml())!;
  const wrappers = (name: string) => Array.from(parseXml(xml).getElementsByTagNameNS(W, name))
    .filter((wrapper) => !['rPr', 'trPr'].includes((wrapper.parentNode as Element).localName));
  return {
    stats: result.stats,
    emptyWrappers: [...wrappers('del'), ...wrappers('ins')].filter((wrapper) => (wrapper.textContent ?? '') === '').length,
    proof: await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames }),
  };
}

describe('a run that holds only formatting on one side', () => {
  test('dropped by the revision: no empty deletion, one deletion for a one-word edit', async () => {
    const { stats, emptyWrappers, proof } = await compare(
      preamble('Company') + fieldParagraph(EMPTY_RUN),
      preamble('Purchaser') + fieldParagraph(''),
    );
    expect(emptyWrappers).toBe(0);
    expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
    expect(proof).toEqual([]);
  }, 30000);

  test('added by the revision: no empty insertion', async () => {
    const { stats, emptyWrappers, proof } = await compare(
      preamble('Company') + fieldParagraph(''),
      preamble('Purchaser') + fieldParagraph(EMPTY_RUN),
    );
    expect(emptyWrappers).toBe(0);
    expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
    expect(proof).toEqual([]);
  }, 30000);
});
