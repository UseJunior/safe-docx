import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';

// #1149: modifiedParagraphs is counted on the published redline, so it
// agrees with what a reviewer sees.
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Modified Paragraph Count' });

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (...runs: string[]) => `<w:p>${runs.join('')}</w:p>`;

async function stats(original: string, revised: string) {
  const result = await compareDocuments(
    await buildDocxFromBodyXml(original),
    await buildDocxFromBodyXml(revised),
    { author: 'Reviewer', date: new Date('2026-01-01T00:00:00Z') },
  );
  return result.stats;
}

describe('modified paragraph count', () => {
  test('runs re-segmented with the same text and formatting modify nothing', async () => {
    const result = await stats(
      p(run('See Section 2.1'), run(')'), run(', as amended.')) + p(run('Unchanged.')),
      p(run('See Section 2.1),'), run(' as amended.')) + p(run('Unchanged.')),
    );
    expect(result).toMatchObject({ insertedRanges: 0, deletedRanges: 0, modifiedParagraphs: 0, modifications: 0 });
  }, 30000);

  test('a paragraph that gains words, loses words, or has words replaced is modified once', async () => {
    const result = await stats(
      p(run('Alpha clause stays.')) + p(run('Beta clause stays here.')) + p(run('Gamma old wording.')),
      p(run('Alpha clause stays, as amended.')) + p(run('Beta clause stays.')) + p(run('Gamma new wording.')),
    );
    expect(result.modifiedParagraphs).toBe(3);
    expect(result.modifications).toBe(3);
  }, 30000);

  test('a whole inserted or deleted paragraph is not a modification', async () => {
    const kept = p(run('Kept opening paragraph.')) + p(run('Kept closing paragraph.'));
    const withMiddle = (text: string) => p(run('Kept opening paragraph.')) + p(run(text)) + p(run('Kept closing paragraph.'));
    expect((await stats(kept, withMiddle('Invoices fall due monthly.'))).modifiedParagraphs).toBe(0);
    expect((await stats(withMiddle('Zebra quokka lemur.'), kept)).modifiedParagraphs).toBe(0);
  }, 30000);
});
