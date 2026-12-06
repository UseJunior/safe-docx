/**
 * `timeBudgetMs` (openspec change add-docx-compare-v1-contract, "Comparison
 * Honors A Time Budget"; production-hardening plan Step 4.7).
 *
 * The fault-injection case makes the Nth budget check report expiry, for N
 * doubling until a comparison finishes without reaching it: every check the
 * comparison passes through must surface as a ComparisonTimeoutError, so no
 * catch on the way out turns a timeout into a fallback or another error.
 */

import { afterEach, describe, expect, vi } from 'vitest';
import { buildSyntheticDocx } from '@usejunior/docx-core';
import { compareDocuments, comparisonErrorInfo } from '../index.js';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { testAllure } from '../testing/allure-test.js';
import { defaultSuitePairs, directions } from '../testing/comparisonPairs.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Time Budget', severity: 'critical' });

const injection = vi.hoisted(() => ({ tripAt: Number.POSITIVE_INFINITY, checks: 0 }));

vi.mock('../timeBudget.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../timeBudget.js')>();
  return {
    ...actual,
    withTimeBudget: <T>(budgetMs: number | undefined, fn: () => Promise<T>) =>
      actual.withTimeBudget(budgetMs, fn, (elapsedMs) =>
        Number.isFinite(injection.tripAt) ? ++injection.checks >= injection.tripAt : elapsedMs > budgetMs!),
  };
});

afterEach(() => {
  injection.tripAt = Number.POSITIVE_INFINITY;
  injection.checks = 0;
});

const outcome = (run: Promise<unknown>) => run.then(() => 'success', (error: unknown) => error);

describe('time budget', () => {
  test.openspec('an exceeded budget raises a timeout')(
    'a comparison past its budget raises ComparisonTimeout with the stage it stopped at',
    async () => {
      const paragraphs = (word: string) => Array.from({ length: 400 }, (_, index) =>
        `<w:p><w:r><w:t>Clause ${index} ${word} text that differs on every line.</w:t></w:r></w:p>`).join('');
      const [original, revised] = await Promise.all([buildDocxFromBodyXml(paragraphs('original')), buildDocxFromBodyXml(paragraphs('revised'))]);
      const failure = await outcome(compareDocuments(original, revised, { date: null, timeBudgetMs: 1 }));
      expect(comparisonErrorInfo(failure)).toEqual({ code: 'COMPARISON_TIME_BUDGET_EXCEEDED', family: 'ComparisonTimeout' });
      expect((failure as { detail?: { budgetMs?: number; stage?: string } }).detail).toMatchObject({ budgetMs: 1, stage: expect.any(String) });
    },
    120_000,
  );

  test.openspec('an exceeded budget raises a timeout')(
    'expiry at every budget check surfaces as a timeout, on both entry points',
    async () => {
      const textBox = defaultSuitePairs().find((candidate) => candidate.name === 'word-authored text box')!;
      const footnotes = await Promise.all([
        buildSyntheticDocx({ paragraphs: ['Body text here.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The original note.' }),
        buildSyntheticDocx({ paragraphs: ['Body text changed.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The revised note.' }),
      ]);
      const pairs: Array<[string, Buffer, Buffer]> = [
        ['text box', ...directions(textBox)[0]!.slice(1) as [Buffer, Buffer]],
        ['footnotes', ...footnotes],
      ];
      for (const [label, original, revised] of pairs) {
        for (const [entry, run] of [
          ['compareDocuments', () => compareDocuments(original, revised, { date: null, timeBudgetMs: 60_000 })],
          ['compareDocumentsAtomizer', () => compareDocumentsAtomizer(original, revised, { timeBudgetMs: 60_000 })],
        ] as const) {
          let tripped = 0;
          for (let tripAt = 1; ; tripAt *= 2) {
            injection.tripAt = tripAt;
            injection.checks = 0;
            const result = await outcome(run());
            if (injection.checks < tripAt) {
              expect(result, `${label} via ${entry} finishes once the trip point is past its last check`).toBe('success');
              break;
            }
            expect(comparisonErrorInfo(result)?.family, `${label} via ${entry}, expiry at check ${tripAt}`).toBe('ComparisonTimeout');
            tripped += 1;
          }
          expect(tripped, `${label} via ${entry} reaches several checks`).toBeGreaterThan(2);
        }
      }
    },
    240_000,
  );

  test('a budget that is not reached changes nothing', async () => {
    const pair = defaultSuitePairs().find((candidate) => candidate.name === 'simple-word-change')!;
    const [, original, revised] = directions(pair)[0]!;
    const date = new Date('2026-01-02T03:04:05Z');
    const [unbounded, bounded] = [
      await compareDocuments(original, revised, { date }),
      await compareDocuments(original, revised, { date, timeBudgetMs: 600_000 }),
    ];
    expect(Buffer.compare(bounded.document, unbounded.document)).toBe(0);
    expect(bounded.stats).toEqual(unbounded.stats);
  }, 60_000);

  test('a budget that is not a positive finite number is option misuse', async () => {
    const docx = await buildDocxFromBodyXml('<w:p/>');
    for (const timeBudgetMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '5']) {
      await expect(compareDocuments(docx, docx, { timeBudgetMs: timeBudgetMs as number }), String(timeBudgetMs)).rejects.toBeInstanceOf(TypeError);
    }
  });
});
