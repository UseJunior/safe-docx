/**
 * The comparison-scoped projection cache (production-hardening plan Step
 * 4.1) changes no output: every comparison here returns the same bytes and
 * statistics with the cache on and off. The cache is keyed by the exact
 * text projected, so story state that a comparison rewrites (note
 * definitions, header parts, relationship bindings) reaches it only as new
 * text.
 */

import { buildSyntheticDocx, startOperationCounting, stopOperationCounting } from '@usejunior/docx-core';
import { describe, expect, vi } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { defaultSuitePairs, directions } from '../testing/comparisonPairs.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'docx-comparison', story: 'Deterministic Output', severity: 'critical' });

const toggle = vi.hoisted(() => ({ enabled: true }));

vi.mock('../projectionCache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../projectionCache.js')>();
  return {
    ...actual,
    withProjectionCache: <T>(fn: () => Promise<T>) => (toggle.enabled ? actual.withProjectionCache(fn) : fn()),
  };
});

const DATE = new Date('2026-01-02T03:04:05Z');

async function run(original: Buffer, revised: Buffer, enabled: boolean) {
  toggle.enabled = enabled;
  startOperationCounting();
  try {
    const result = await compareDocuments(original, revised, { author: 'Cache', date: DATE, detectMoves: true });
    return { result, counters: stopOperationCounting() };
  } catch (error) {
    stopOperationCounting();
    return { error: String(error), counters: {} as Record<string, number> };
  }
}

describe('projection cache', () => {
  test('cached and uncached comparisons return identical bytes and statistics', async () => {
    const footnotes = await Promise.all([
      buildSyntheticDocx({ paragraphs: ['Body text here.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The original note.' }),
      buildSyntheticDocx({ paragraphs: ['Body text changed.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The revised note.' }),
    ]);
    const cases: Array<[string, Buffer, Buffer]> = [
      ['footnotes', ...footnotes],
      ...defaultSuitePairs().flatMap((pair) => directions(pair)),
    ];
    let hits = 0;
    for (const [label, original, revised] of cases) {
      const cached = await run(original, revised, true);
      const uncached = await run(original, revised, false);
      if ('error' in cached || 'error' in uncached) {
        expect(cached, label).toEqual(uncached);
        continue;
      }
      expect(Buffer.compare(cached.result.document, uncached.result.document), label).toBe(0);
      expect(cached.result.stats, label).toEqual(uncached.result.stats);
      expect(uncached.counters['projection.accept.cached'] ?? 0, label).toBe(0);
      hits += (cached.counters['projection.accept.cached'] ?? 0) + (cached.counters['projection.reject.cached'] ?? 0);
    }
    expect(hits).toBeGreaterThan(cases.length);
  }, 300_000);
});
