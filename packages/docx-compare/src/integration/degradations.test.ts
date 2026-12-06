/**
 * A comparison reports every deliberate fallback it took
 * (openspec change add-docx-compare-v1-contract). Before
 * `diagnostics.degradations` a capped alignment or an unreadable numbering
 * part produced a coarser redline silently, or with a console warning the
 * caller never saw.
 */

import JSZip from 'jszip';
import { afterEach, describe, expect, vi } from 'vitest';
import { compareDocuments } from '../index.js';
import { recordDegradations } from '../degradations.js';
import { alignKeyedSequences } from '../textAlignment.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Comparison Degradations', severity: 'critical' });

const OPTIONS = { author: 'Degradations', date: null } as const;
const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('comparison degradations', () => {
  test.openspec('a full comparison reports no degradation')(
    'a one-word edit reports an empty degradation list',
    async () => {
      const result = await compareDocuments(
        await buildDocxFromBodyXml(paragraph('The quick brown fox.')),
        await buildDocxFromBodyXml(paragraph('The quick red fox.')),
        OPTIONS,
      );
      expect(result.diagnostics).toEqual({ degradations: [] });
    },
    60_000,
  );

  test.openspec('a capped alignment is reported')(
    'a paragraph past the run-anchor cell cap reports runAnchorAlignmentCapped for the body',
    async () => {
      // 1,200 words with every tenth one changed, first and last included, so
      // the prefix and suffix trim leaves about 2,400 tokens a side: past the
      // 4,000,000-cell bound.
      const words = Array.from({ length: 1200 }, (_, index) => `word${index}`);
      const edited = words.map((word, index) => (index % 10 === 0 || index === words.length - 1 ? `${word}x` : word));
      const result = await compareDocuments(
        await buildDocxFromBodyXml(paragraph(words.join(' '))),
        await buildDocxFromBodyXml(paragraph(edited.join(' '))),
        OPTIONS,
      );
      expect(result.diagnostics?.degradations).toContainEqual(
        expect.objectContaining({ kind: 'runAnchorAlignmentCapped', story: 'word/document.xml' }),
      );
    },
    300_000,
  );

  test('an unreadable numbering part is reported instead of written to the console', async () => {
    const list = (text: string) =>
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const breakNumbering = async (docx: Buffer) => {
      const zip = await JSZip.loadAsync(docx);
      zip.file('word/numbering.xml', '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum>');
      const types = await zip.file('[Content_Types].xml')!.async('string');
      if (!types.includes('/word/numbering.xml')) {
        zip.file('[Content_Types].xml', types.replace('</Types>',
          '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
      }
      return zip.generateAsync({ type: 'nodebuffer' });
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await compareDocuments(
      await breakNumbering(await buildDocxFromBodyXml(list('First item'))),
      await breakNumbering(await buildDocxFromBodyXml(list('First changed item'))),
      OPTIONS,
    );

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    // One record per unreadable side.
    expect(result.diagnostics?.degradations).toEqual([
      { kind: 'numberingPartUnreadable', story: 'word/numbering.xml', count: 2 },
    ]);
  }, 60_000);

  test('a paragraph split past the join alignment budget reports paragraphJoinBudgetExhausted', async () => {
    // One 2,000-word paragraph split in two: aligning it against both halves
    // costs 2,000 x 2,000 x 3 cells, past the 10,000,000-cell gap budget.
    const words = Array.from({ length: 2000 }, (_, index) => `term${index}`);
    const result = await compareDocuments(
      await buildDocxFromBodyXml(paragraph(words.join(' '))),
      await buildDocxFromBodyXml(paragraph(words.slice(0, 1000).join(' ')) + paragraph(words.slice(1000).join(' '))),
      OPTIONS,
    );
    expect(result.diagnostics?.degradations).toContainEqual(
      expect.objectContaining({ kind: 'paragraphJoinBudgetExhausted', story: 'word/document.xml' }),
    );
  }, 120_000);

  test('a join search that spends the budget to exactly zero still reports the next candidate it skips', async () => {
    // A 1,250-word paragraph split into 7 parts holding its first 1,000 words
    // costs 1,250 x 1,000 x 8 = 10,000,000 cells: the whole gap budget, with
    // nothing left over. A second split later in the gap is then not searched,
    // and that must be reported.
    const words = Array.from({ length: 1250 }, (_, index) => `term${index}`);
    const kept = words.slice(0, 1000);
    const parts = Array.from({ length: 7 }, (_, part) => kept.slice(Math.round((part * 1000) / 7), Math.round(((part + 1) * 1000) / 7)));
    const tail = Array.from({ length: 40 }, (_, index) => `tail${index}`);
    const result = await compareDocuments(
      await buildDocxFromBodyXml(paragraph(words.join(' ')) + paragraph(tail.join(' '))),
      await buildDocxFromBodyXml(parts.map((part) => paragraph(part.join(' '))).join('')
        + paragraph(tail.slice(0, 20).join(' ')) + paragraph(tail.slice(20).join(' '))),
      OPTIONS,
    );
    expect(result.diagnostics?.degradations).toContainEqual(
      expect.objectContaining({ kind: 'paragraphJoinBudgetExhausted', story: 'word/document.xml' }),
    );
  }, 120_000);

  test('an unmatched gap past the join pair cap reports paragraphJoinGapCapped', async () => {
    // 450 x 450 unmatched paragraphs is 202,500 candidate pairs, past 200,000.
    const original = Array.from({ length: 450 }, (_, index) => paragraph(`original clause ${index} alpha beta`));
    const revised = Array.from({ length: 450 }, (_, index) => paragraph(`revised provision ${index} gamma delta`));
    const result = await compareDocuments(
      await buildDocxFromBodyXml(original.join('')),
      await buildDocxFromBodyXml(revised.join('')),
      OPTIONS,
    );
    expect(result.diagnostics?.degradations).toContainEqual(
      expect.objectContaining({ kind: 'paragraphJoinGapCapped', story: 'word/document.xml' }),
    );
  }, 300_000);

  test('a preference alignment past the weighted cell cap reports alignmentPreferenceCapped', async () => {
    // 32,000 x 31,700 cells is past the 1,000,000,000-cell weighted cap; the
    // cap is checked before the table is allocated, so this stays cheap. The
    // preference holds for some equal pairs and not others, so the weighted
    // path is taken.
    const original = Array.from({ length: 32_000 }, (_, index) => `w${index % 7}`);
    const revised = Array.from({ length: 31_700 }, (_, index) => `w${index % 7}`);
    const preference = {
      original: original.map((_, index) => (index % 2 === 0 ? undefined : 'p')),
      revised: revised.map(() => 'p'),
    };
    const { result, diagnostics } = await recordDegradations('word/document.xml', async () =>
      alignKeyedSequences(original, revised, preference));
    expect(result.matches).toHaveLength(31_700);
    expect(diagnostics?.degradations).toEqual([
      { kind: 'alignmentPreferenceCapped', story: 'word/document.xml', count: 1 },
    ]);
  }, 120_000);

  test('a source bookmark start without its end is carried through, not repaired (orphanBookmarkRepaired is never reported)', async () => {
    // The tagged pipeline keeps both inputs' bookmark inventory exactly
    // (repairBookmarkInventory: false), so the repair that records
    // orphanBookmarkRepaired does not run in a comparison.
    const body = (text: string) => `<w:p><w:bookmarkStart w:id="7" w:name="Orphan"/><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const result = await compareDocuments(
      await buildDocxFromBodyXml(body('The quick brown fox.')),
      await buildDocxFromBodyXml(body('The quick red fox.')),
      OPTIONS,
    );
    expect(result.diagnostics).toEqual({ degradations: [] });
    const documentXml = await (await JSZip.loadAsync(result.document)).file('word/document.xml')!.async('string');
    expect(documentXml.match(/<w:bookmarkStart\b[^>]*w:name="Orphan"/gu)).toHaveLength(1);
    expect(documentXml).not.toContain('<w:bookmarkEnd');
  });

  test('concurrent comparisons record their own degradations', async () => {
    const words = Array.from({ length: 1200 }, (_, index) => `word${index}`);
    const edited = words.map((word, index) => (index % 10 === 0 || index === words.length - 1 ? `${word}x` : word));
    const [capped, plain] = await Promise.all([
      (async () => compareDocuments(
        await buildDocxFromBodyXml(paragraph(words.join(' '))),
        await buildDocxFromBodyXml(paragraph(edited.join(' '))),
        OPTIONS,
      ))(),
      (async () => compareDocuments(
        await buildDocxFromBodyXml(paragraph('Alpha beta.')),
        await buildDocxFromBodyXml(paragraph('Alpha gamma.')),
        OPTIONS,
      ))(),
    ]);
    expect(capped.diagnostics?.degradations.map((entry) => entry.kind)).toContain('runAnchorAlignmentCapped');
    expect(plain.diagnostics).toEqual({ degradations: [] });
  }, 300_000);
});
