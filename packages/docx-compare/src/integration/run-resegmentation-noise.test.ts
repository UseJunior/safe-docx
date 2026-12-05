/**
 * Re-segmenting identical text into different runs is not a change.
 *
 * #1154: a short unchanged run (a single space) matched as a `both` node at a
 * different text offset on each side split a re-segmented gap, so unchanged
 * punctuation was deleted and re-inserted (`insertedRanges: 1,
 * deletedRanges: 2` with zero atoms). The paragraph text and per-character
 * formatting are identical, so the redline must carry no revision at all.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1154
 * @see https://github.com/UseJunior/safe-docx/issues/1149
 */

import fc from 'fast-check';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Run Re-segmentation Noise', severity: 'normal' });

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const run = (text: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
const BOLD_X = run('X', '<w:rPr><w:b/></w:rPr>');
const paragraph = (segments: readonly string[]) => `<w:p>${BOLD_X}${segments.map((segment) => run(segment)).join('')}</w:p>`;

async function compareSegments(original: readonly string[], revised: readonly string[]) {
  const result = await compareDocuments(
    await buildDocxFromBodyXml(paragraph(original)),
    await buildDocxFromBodyXml(paragraph(revised)),
    { author: 'Resegment', date: null },
  );
  const xml = await (await JSZip.loadAsync(result.document)).file('word/document.xml')!.async('string');
  return { stats: result.stats, hasRevision: /<w:(?:ins|del|rPrChange|moveFrom|moveTo)\b/u.test(xml) };
}

/** Split `text` into non-empty segments at the given cut positions. */
function segmentAt(text: string, cuts: readonly number[]): string[] {
  const positions = [...new Set(cuts.map((cut) => 1 + (cut % Math.max(text.length - 1, 1))))]
    .filter((position) => position < text.length)
    .sort((a, b) => a - b);
  const segments: string[] = [];
  let start = 0;
  for (const position of positions) {
    segments.push(text.slice(start, position));
    start = position;
  }
  segments.push(text.slice(start));
  return segments;
}

describe('run re-segmentation of identical text', () => {
  test('the #1154 repro, [" ", "[", " n"] against [" [", " ", "n"], carries no revision', async () => {
    const { stats, hasRevision } = await compareSegments([' ', '[', ' n'], [' [', ' ', 'n']);
    expect(hasRevision).toBe(false);
    expect(stats).toMatchObject({ insertedRanges: 0, deletedRanges: 0, insertedAtoms: 0, deletedAtoms: 0 });
    // Nothing changed, so no paragraph is modified (#1149: the count is
    // taken from the published redline, not the tagged tree).
    expect(stats.modifications).toBe(0);
    expect(stats.modifiedParagraphs).toBe(0);
  }, 60_000);

  test('random re-segmentations of punctuation, spaces and NBSP carry no revision', async () => {
    const alphabet = [' ', '\u00a0', '[', ']', '(', ')', '.', ',', ';', 'n', 'a', '-'];
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...alphabet), { minLength: 4, maxLength: 12 }).map((chars) => chars.join('')),
        fc.array(fc.nat(), { maxLength: 6 }),
        fc.array(fc.nat(), { maxLength: 6 }),
        async (text, cutsA, cutsB) => {
          const { stats, hasRevision } = await compareSegments(segmentAt(text, cutsA), segmentAt(text, cutsB));
          expect(hasRevision).toBe(false);
          expect(stats.insertedRanges + stats.deletedRanges).toBe(0);
        },
      ),
      { numRuns: 60, seed: 1154 },
    );
  }, 300_000);
});
