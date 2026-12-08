/**
 * Redaction over the authored corpus (OpenSpec add-docx-compare-v1-contract
 * task 2.3). The unit tests check redaction field by field; this checks the
 * outcome on real refusals. Every pinned refusal in the authored pairs is
 * compared again with `errorDetail: 'redacted'`, everything the error carries
 * is serialized, and no 24-character window of it may appear in either
 * document's text. A control plants a slice of a real document's text in an
 * error and requires the scan to find it, so a scanner that can never match
 * fails. (No real refusal serves as the control: measured 2026-12-06, even
 * the `'full'` errors of the fast refusals quote no document text, because
 * their failure details carry empty text samples.)
 */

import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { authoredPairPaths, authoredPairs, CORPUS_COMPARISON_LIMITS, missingAuthoredPairs, type AuthoredPair } from '../testing/authoredPairs.js';
import { REAL_CORPUS_ENV } from './real-corpus-fixtures.js';

const TEST_FEATURE = 'Redaction Corpus Scan';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE, severity: 'critical' });

const CORPUS_ROOT = process.env[REAL_CORPUS_ENV] ?? '';
const TIMEOUT_MS = 1_200_000;
const WINDOW = 24;
/** The pair whose document text the control plants in an error. */
const CONTROL_PAIR = 'nvca-ira-2024-to-2025';

const refusals = authoredPairs().filter((pair) => pair.expected !== 'success');

/** Every text a reader shows or a field holds, from every XML part, joined. */
async function documentText(docx: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const texts: string[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !entry.name.endsWith('.xml')) continue;
    const xml = await entry.async('string');
    for (const match of xml.matchAll(/<w:(?:t|delText|instrText|delInstrText)\b[^>]*>([^<]*)</gu)) texts.push(match[1]!);
  }
  return texts.join('\n');
}

/** Everything an error exposes: name, message, stack, and each own property, cause chain included. */
function serializeError(error: unknown): string {
  const seen = new Set<unknown>();
  const visit = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.map(visit);
    const out: Record<string, unknown> = {};
    if (value instanceof Error) Object.assign(out, { name: value.name, message: value.message, stack: value.stack });
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'string') out[key] = visit((value as Record<string, unknown>)[key]);
    }
    if (value instanceof Error && value.cause !== undefined) out.cause = visit(value.cause);
    return out;
  };
  return JSON.stringify(visit(error));
}

/** Windows of the serialized error, at least half letters, that occur in the document text. */
function leakedWindows(serialized: string, text: string): string[] {
  const leaks = new Set<string>();
  for (let start = 0; start + WINDOW <= serialized.length; start++) {
    const window = serialized.slice(start, start + WINDOW);
    if ((window.match(/\p{L}/gu)?.length ?? 0) < WINDOW / 2) continue;
    if (text.includes(window)) leaks.add(window);
  }
  return [...leaks];
}

async function refusalOf(pair: AuthoredPair, errorDetail: 'redacted' | 'full') {
  const paths = authoredPairPaths(CORPUS_ROOT, pair);
  const original = readFileSync(paths.original);
  const revised = readFileSync(paths.revised);
  const error = await compareDocuments(original, revised, {
    author: 'Corpus',
    date: new Date('2026-01-02T03:04:05Z'),
    limits: CORPUS_COMPARISON_LIMITS,
    errorDetail,
  }).then(() => undefined, (caught: unknown) => caught);
  expect(error, `${pair.id} is pinned to ${pair.expected} and must refuse`).toBeDefined();
  const text = `${await documentText(original)}\n${await documentText(revised)}`;
  return { serialized: serializeError(error), text };
}

describe('redacted errors on real refusals quote no document text', () => {
  test('every pinned pair is present in the corpus cache', () => {
    expect(CORPUS_ROOT, `${REAL_CORPUS_ENV} must name the prepared corpus cache`).not.toBe('');
    expect(missingAuthoredPairs(CORPUS_ROOT)).toEqual([]);
    expect(refusals.map((pair) => pair.id)).toContain(CONTROL_PAIR);
  });

  test(`control: the scan finds ${CONTROL_PAIR} text planted in an error`, async () => {
    const paths = authoredPairPaths(CORPUS_ROOT, refusals.find((pair) => pair.id === CONTROL_PAIR)!);
    const text = await documentText(readFileSync(paths.original));
    const planted = text.split('\n').find((line) => line.length >= 60)!;
    expect(planted, 'the document has a 60-character text run').toBeDefined();
    const error = Object.assign(new Error('Tagged publication failed'), { detail: { firstDifference: planted } });
    expect(leakedWindows(serializeError(error), text).length).toBeGreaterThan(0);
    expect(leakedWindows(serializeError(new Error('Tagged publication failed')), text)).toEqual([]);
  });

  for (const pair of refusals) {
    test(`${pair.id} (${pair.expected}): the redacted error quotes no document text`, async () => {
      const { serialized, text } = await refusalOf(pair, 'redacted');
      expect(leakedWindows(serialized, text)).toEqual([]);
    }, TIMEOUT_MS);
  }
});
