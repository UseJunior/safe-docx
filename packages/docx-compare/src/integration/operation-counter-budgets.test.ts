/**
 * Operation-counter budgets (production-hardening plan Gate 4: "CI gates on
 * operation counters, not wall time").
 *
 * Each scaling tier and edit profile runs once at a CI-sized input. Its
 * deterministic counters (alignment cells and words, projections, archive
 * loads, caps) must stay at or below the recorded budget, and a counter
 * with no budget fails: a new quadratic table or a cap that starts firing
 * shows up here before it shows up as a timeout. Lower budgets are welcome;
 * record them with
 *
 *   SAFE_DOCX_UPDATE_COUNTER_BUDGETS=1 npx vitest run src/integration/operation-counter-budgets.test.ts
 *
 * and explain any raised budget in the commit.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startOperationCounting, stopOperationCounting } from '@usejunior/docx-core';
import { afterAll, describe, expect } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { buildCase, type Profile, type Tier } from '../testing/scalingCases.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'DOCX Comparison', story: 'Scaling' });

const BUDGET_FILE = fileURLToPath(new URL('./operation-counter-budgets.json', import.meta.url));
const UPDATE = process.env.SAFE_DOCX_UPDATE_COUNTER_BUDGETS === '1';

const CASES: Array<[Tier, number, Profile[]]> = [
  ['paragraphs', 300, ['sparse', 'dense', 'rewrite', 'reorder', 'resegment', 'numbering']],
  ['singleParagraph', 800, ['sparse', 'dense', 'rewrite', 'reorder']],
  ['tableRows', 60, ['sparse', 'dense', 'rewrite', 'reorder']],
  ['footnotes', 60, ['sparse', 'dense', 'rewrite']],
  ['nestedTables', 20, ['sparse', 'rewrite']],
  ['headerStories', 15, ['dense']],
  ['images', 30, ['dense']],
];

type Budgets = Record<string, Record<string, number>>;
const budgets: Budgets = UPDATE ? {} : JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as Budgets;
const recorded: Budgets = {};

afterAll(() => {
  if (UPDATE) writeFileSync(BUDGET_FILE, `${JSON.stringify(Object.fromEntries(Object.entries(recorded).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2)}\n`);
});

describe('operation-counter budgets', () => {
  for (const [tier, size, profiles] of CASES) {
    for (const profile of profiles) {
      const id = `${tier}/${size}/${profile}`;
      test(`${id} stays within its recorded counters`, async () => {
        const [original, revised] = await buildCase(tier, size, profile);
        startOperationCounting();
        try {
          await compareDocuments(original, revised, { author: 'Scaling', date: new Date('2026-01-02T03:04:05Z') });
        } finally {
          recorded[id] = stopOperationCounting();
        }
        if (UPDATE) return;
        const budget = budgets[id];
        expect(budget, `no budget recorded for ${id}`).toBeDefined();
        const over = Object.entries(recorded[id]!)
          .filter(([counter, value]) => !(counter in budget!) || value > budget![counter]!)
          .map(([counter, value]) => `${counter}: ${value} > ${budget![counter] ?? 'no budget'}`);
        expect(over, `${id} counters over budget`).toEqual([]);
      }, 120_000);
    }
  }
});
