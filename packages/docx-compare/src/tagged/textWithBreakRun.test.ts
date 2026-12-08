import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

// #1169: a run holding text and a w:br (as Word and python-docx write it)
// was deleted and reinserted whole when one word was added to its text.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Text And Break In One Run' });

const paragraph = (firstRun: string) => `<w:p>${firstRun}<w:r><w:t>Second line.</w:t></w:r></w:p>`;
const cases = {
  'break after the text': (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t><w:br/></w:r>`,
  'break before the text': (text: string) => `<w:r><w:br/><w:t xml:space="preserve">${text}</w:t></w:r>`,
  'text either side of the break': (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t><w:br/><w:t>Tail.</w:t></w:r>`,
};

async function revisions(original: string, revised: string) {
  const originalBytes = await buildDocxFromBodyXml(paragraph(original));
  const revisedBytes = await buildDocxFromBodyXml(paragraph(revised));
  const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
    { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') });
  const proof = await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames });
  const xml = await (await DocxArchive.load(Buffer.from(result.document))).getFile('word/document.xml');
  const dom = parseXml(xml!);
  const text = (name: string) => Array.from(dom.getElementsByTagNameNS(W, name))
    .map((wrapper) => wrapper.textContent ?? '');
  return { inserted: text('ins'), deleted: text('del'), proof };
}

describe('a run that holds text and a line break', () => {
  for (const [name, build] of Object.entries(cases)) {
    test(`inserts only the added words, ${name}`, async () => {
      const { inserted, deleted, proof } = await revisions(
        build('Carry out these resolutions.'),
        build('Carry out and perform these resolutions.'),
      );
      expect(inserted).toEqual(['and perform ']);
      expect(deleted).toEqual([]);
      expect(proof).toEqual([]);
    }, 30000);
  }

  test('a changed break is still a revision of the break', async () => {
    const { proof } = await revisions(
      '<w:r><w:t xml:space="preserve">Carry out these resolutions.</w:t><w:br/></w:r>',
      '<w:r><w:t xml:space="preserve">Carry out and perform these resolutions.</w:t><w:br w:type="page"/></w:r>',
    );
    expect(proof).toEqual([]);
  }, 30000);
});
