import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

// #937: a run whose text and direct formatting both change is refined into
// deleted, inserted and retained fragments; the retained text carries this
// comparison's w:rPrChange and is a format change in the statistics.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Refined Format Change Statistics' });

async function compare(original: string, revised: string) {
  const originalBytes = await buildDocxFromBodyXml(original);
  const revisedBytes = await buildDocxFromBodyXml(revised);
  const { result, bookmarkRenames } = await compareForProof(originalBytes, revisedBytes,
    { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') });
  const xml = (await (await DocxArchive.load(result.document)).getDocumentXml())!;
  return {
    stats: result.stats,
    dom: parseXml(xml),
    proof: await finalPackageProofFailures(originalBytes, revisedBytes, result.document, { bookmarkRenames }),
  };
}

const run = (props: string, text: string) => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('format changes on text kept by word refinement', () => {
  test('text and formatting both changed: one format change, counted once', async () => {
    const { stats, dom, proof } = await compare(
      `<w:p>${run('<w:i/>', 'alpha beta')}</w:p>`,
      `<w:p>${run('<w:b/>', 'alpha gamma')}</w:p>`,
    );
    expect(dom.getElementsByTagNameNS(W, 'rPrChange').length).toBeGreaterThan(0);
    expect(stats).toMatchObject({ insertions: 1, deletions: 1, formatChanges: 1, formatChangeAtoms: 2 });
    expect(proof).toEqual([]);
  }, 30000);

  test('two separated reformatted stretches in one paragraph are two format changes', async () => {
    const { stats, proof } = await compare(
      `<w:p>${run('<w:i/>', 'alpha beta')}${run('', ' middle ')}${run('<w:i/>', 'delta epsilon')}</w:p>`,
      `<w:p>${run('<w:b/>', 'alpha gamma')}${run('', ' middle ')}${run('<w:b/>', 'delta zeta')}</w:p>`,
    );
    expect(stats).toMatchObject({ insertions: 2, deletions: 2, formatChanges: 2 });
    expect(proof).toEqual([]);
  }, 30000);

  test('a format-only change still counts once, from the tagged tree', async () => {
    const { stats } = await compare(
      `<w:p>${run('<w:i/>', 'alpha beta')}</w:p>`,
      `<w:p>${run('<w:b/>', 'alpha beta')}</w:p>`,
    );
    expect(stats).toMatchObject({ insertions: 0, deletions: 0, formatChanges: 1 });
  }, 30000);

  for (const [name, pPr] of [['unstyled', ''], ['styled', '<w:pPr><w:jc w:val="center"/></w:pPr>']] as const) {
    test(`a whole ${name} paragraph deletion emits no restorative paragraph property change`, async () => {
      const { stats, dom, proof } = await compare(
        `<w:p><w:r><w:t>Kept paragraph.</w:t></w:r></w:p><w:p>${pPr}<w:r><w:t>Deleted paragraph.</w:t></w:r></w:p><w:p><w:r><w:t>Closing paragraph.</w:t></w:r></w:p>`,
        '<w:p><w:r><w:t>Kept paragraph.</w:t></w:r></w:p><w:p><w:r><w:t>Closing paragraph.</w:t></w:r></w:p>',
      );
      expect(dom.getElementsByTagNameNS(W, 'pPrChange')).toHaveLength(0);
      expect(stats.formatChanges).toBe(0);
      expect(proof).toEqual([]);
    }, 30000);
  }
});
