/**
 * Determinism probe: the same inputs and options must give the same bytes,
 * whatever the system clock says. Each pair is compared under two clocks
 * thirty years apart, with a fixed `date` and with `date: null` (both promise
 * output independent of the time of the call), and the whole package
 * SHA-256s must match.
 *
 * First probe (production-hardening 0.2): every part, and the stats, already
 * matched; the only differing bytes were zip entry timestamps, which JSZip
 * takes from the clock for every part written. Production-hardening plan
 * items 0.2 and 3.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import JSZip from 'jszip';
import { afterEach, describe, expect, vi } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { defaultSuitePairs, directions } from '../testing/comparisonPairs.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Deterministic Output', severity: 'critical' });

const CLOCKS = ['2001-02-03T04:05:06Z', '2031-07-08T09:10:11Z'];
const PAIRS = ['simple-word-change', 'paragraph-delete', 'run-level-change', 'complete-rewrite', 'word-authored text box'];

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function compareAt(clock: string, original: Buffer, revised: Buffer, fixedDate: boolean) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clock));
  try {
    // Built inside the window, so it is an instance of the (faked) Date.
    const date = fixedDate ? new Date('2026-01-02T03:04:05Z') : null;
    return await compareDocuments(original, revised, { author: 'Determinism', date });
  } finally {
    vi.useRealTimers();
  }
}

async function partDigests(bytes: Uint8Array): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(bytes);
  const digests: Record<string, string> = {};
  for (const name of Object.keys(zip.files).sort()) {
    if (!zip.files[name]!.dir) digests[name] = sha256(await zip.file(name)!.async('uint8array'));
  }
  return digests;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('deterministic output across system clocks', () => {
  for (const pair of defaultSuitePairs().filter((candidate) => PAIRS.includes(candidate.name))) {
    const [label, original, revised] = directions(pair)[0]!;
    for (const fixedDate of [true, false]) {
      test(`${label} with ${fixedDate ? 'a fixed date' : 'date: null'} gives identical bytes under different clocks`, async () => {
        const [first, second] = [
          await compareAt(CLOCKS[0]!, original, revised, fixedDate),
          await compareAt(CLOCKS[1]!, original, revised, fixedDate),
        ];
        expect(await partDigests(second.document)).toEqual(await partDigests(first.document));
        expect(second.stats).toEqual(first.stats);
        expect(sha256(second.document)).toBe(sha256(first.document));
      }, 60_000);
    }
  }
});

describe('one clock reading per comparison', () => {
  /**
   * Without a `date`, every story used to read the clock on its own, so one
   * redline could carry several timestamps. The clock here moves an hour on
   * every reading; the output must still carry exactly one revision date.
   */
  test('default output carries exactly one revision timestamp even when the clock moves', async () => {
    // A text-box story is compared as its own nested story.
    const pair = defaultSuitePairs().find((candidate) => candidate.name === 'word-authored text box')!;
    const [, original, revised] = directions(pair)[0]!;
    const RealDate = Date;
    let readings = 0;
    class MovingDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          readings += 1;
          super(RealDate.UTC(2030, 0, 1) + readings * 3_600_000);
        } else {
          super(...(args as [number]));
        }
      }
    }
    vi.stubGlobal('Date', MovingDate);
    let result: Awaited<ReturnType<typeof compareDocuments>>;
    try {
      result = await compareDocuments(original, revised, { author: 'Determinism' });
    } finally {
      vi.unstubAllGlobals();
    }
    const zip = await JSZip.loadAsync(result.document);
    const dates = new Set<string>();
    for (const name of Object.keys(zip.files).filter((entry) => /^word\/[^/]+\.xml$/u.test(entry))) {
      const xml = await zip.file(name)!.async('string');
      for (const match of xml.matchAll(/\bw:date="([^"]+)"/gu)) dates.add(match[1]!);
    }
    expect(readings).toBeGreaterThan(0);
    expect(dates.size).toBe(1);
  }, 60_000);
});

describe('the same bytes on every Node version', () => {
  /**
   * Each CI job (one per Node version) checks these recorded digests, so a
   * runtime-dependent difference fails in the job whose runtime differs.
   * An intended output change re-records them: run this file with
   * SAFE_DOCX_UPDATE_DETERMINISM_DIGESTS=1 and review the JSON diff.
   */
  const DIGESTS_PATH = new URL('./determinism-digests.json', import.meta.url);
  const recorded = JSON.parse(readFileSync(DIGESTS_PATH, 'utf8')) as Record<string, Record<string, string>>;
  const updating = process.env.SAFE_DOCX_UPDATE_DETERMINISM_DIGESTS === '1';
  const observed: Record<string, Record<string, string>> = {};

  for (const name of ['simple-word-change', 'word-authored text box']) {
    test(`${name} with a fixed date matches its recorded part and package digests`, async () => {
      const [, original, revised] = directions(defaultSuitePairs().find((candidate) => candidate.name === name)!)[0]!;
      const result = await compareDocuments(original, revised, { author: 'Determinism', date: new Date('2026-01-02T03:04:05Z') });
      observed[name] = { ...(await partDigests(result.document)), '<package>': sha256(result.document) };
      if (updating) {
        writeFileSync(DIGESTS_PATH, `${JSON.stringify({ ...recorded, ...observed }, null, 1)}\n`);
        return;
      }
      expect(observed[name]).toEqual(recorded[name]);
    }, 60_000);
  }
});
