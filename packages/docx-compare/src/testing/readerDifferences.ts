/**
 * What LibreOffice still reads differently in the redlines of the authored
 * corpus pairs, recorded exactly in
 * src/integration/authored-pairs-reader-differences.json.
 *
 * A difference that is new, changed or gone fails the check: the first two so
 * that nothing gets worse unseen, the last so that the record is updated. To
 * record again, run the suite with SAFE_DOCX_UPDATE_READER_DIFFERENCES=1,
 * review the JSON diff, and correct the causes by hand.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { alignKeyedSequences } from '../textAlignment.js';

const RECORD_PATH = fileURLToPath(new URL('../integration/authored-pairs-reader-differences.json', import.meta.url));
export const UPDATE_READER_DIFFERENCES = process.env.SAFE_DOCX_UPDATE_READER_DIFFERENCES === '1';
if (UPDATE_READER_DIFFERENCES && process.env.CI) {
  throw new Error('SAFE_DOCX_UPDATE_READER_DIFFERENCES records instead of checking, so it is refused in CI');
}

/** Whose fault a difference is. `not traced` says that nobody knows yet. */
export const READER_DIFFERENCE_CAUSES = ['LibreOffice', 'SafeDocx', 'not traced'] as const;

export interface ReaderDifferences {
  differences: string[];
  causes: Array<{ cause: (typeof READER_DIFFERENCE_CAUSES)[number]; what: string }>;
}
export interface PairReaderDifferences {
  acceptAll: ReaderDifferences;
  rejectAll: ReaderDifferences;
}

const LONGEST_TEXT = 160;
const CONTEXT = 24;

/**
 * Quoted as JSON, with invisible characters escaped too. A long text is cut
 * short and named by its length and hash outside the quotes, so that no two
 * texts look the same here.
 */
function quote(text: string): string {
  const quoted = (part: string): string => JSON.stringify(part).replace(/[\p{Cf}\u00a0]/gu, (character) =>
    Array.from({ length: character.length }, (_, index) =>
      `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''));
  if (text.length <= LONGEST_TEXT) return quoted(text);
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return `${quoted(text.slice(0, LONGEST_TEXT / 2))}… (${text.length} characters, sha256 ${hash})`;
}

/** One paragraph read as another: where they part, and both texts from there to where they meet again. */
function changedText(expected: string, read: string): string {
  const shorter = Math.min(expected.length, read.length);
  let start = 0;
  while (start < shorter && expected[start] === read[start]) start++;
  let end = 0;
  while (end < shorter - start && expected.at(-1 - end) === read.at(-1 - end)) end++;
  // Keep both halves of a character outside the basic plane together: half of one has no hash of its own.
  if (/[\ud800-\udbff]/u.test(expected[start - 1] ?? '')) start--;
  if (end > 0 && /[\udc00-\udfff]/u.test(expected[expected.length - end]!)) end--;
  const before = expected.slice(Math.max(0, start - CONTEXT), start);
  return `after ${quote(before)} (character ${start}): ${quote(expected.slice(start, expected.length - end))} is read as ${quote(read.slice(start, read.length - end))}`;
}

/**
 * The differences between the paragraphs LibreOffice should read and those it
 * reads. Paragraphs are counted from 1 in the document as it should be read,
 * so a difference keeps its number when an earlier one goes away.
 */
export function readerDifferences(expected: readonly string[], read: readonly string[]): string[] {
  const { matches } = alignKeyedSequences(expected, read);
  const differences: string[] = [];
  let from = 0;
  let readFrom = 0;
  for (const { originalIndex, revisedIndex } of [...matches, { originalIndex: expected.length, revisedIndex: read.length }]) {
    const missing = expected.slice(from, originalIndex);
    const extra = read.slice(readFrom, revisedIndex);
    if (missing.length === extra.length) {
      missing.forEach((text, index) => differences.push(`paragraph ${from + index + 1}, ${changedText(text, extra[index]!)}`));
    } else {
      missing.forEach((text, index) => differences.push(`paragraph ${from + index + 1} missing: ${quote(text)}`));
      for (const text of extra) differences.push(`extra before paragraph ${originalIndex + 1}: ${quote(text)}`);
    }
    from = originalIndex + 1;
    readFrom = revisedIndex + 1;
  }
  return differences;
}

export function recordedReaderDifferences(): Record<string, PairReaderDifferences> {
  return JSON.parse(readFileSync(RECORD_PATH, 'utf8')) as Record<string, PairReaderDifferences>;
}

/** What to say when `found` is not exactly what is recorded; undefined when it is. */
export function readerDifferencesVerdict(recorded: readonly string[], found: readonly string[]): string | undefined {
  const without = (all: readonly string[], known: readonly string[]): string[] => {
    const left = [...known];
    return all.filter((entry) => {
      const index = left.indexOf(entry);
      if (index >= 0) left.splice(index, 1);
      return index < 0;
    });
  };
  const added = without(found, recorded);
  const gone = without(recorded, found);
  if (!added.length && !gone.length) {
    return found.every((entry, index) => entry === recorded[index])
      ? undefined
      : ['LibreOffice reads the recorded differences in another order', ...found.map((entry) => `  now:  ${entry}`)].join('\n');
  }
  const verdict = !added.length
    ? 'LibreOffice now reads the redline better: update the record'
    : gone.length
      ? 'LibreOffice reads the redline differently in new or changed places; if that is an improvement, update the record'
      : 'LibreOffice reads the redline differently in new places';
  return [verdict, ...added.map((entry) => `  new:  ${entry}`), ...gone.map((entry) => `  gone: ${entry}`)].join('\n');
}

/** Record one pair (update mode only). Causes are kept and need a look; pairs stay sorted. */
export function recordReaderDifferences(pair: string, found: { acceptAll: string[]; rejectAll: string[] }): void {
  const record = recordedReaderDifferences();
  const side = (name: 'acceptAll' | 'rejectAll'): ReaderDifferences =>
    ({ causes: found[name].length ? record[pair]?.[name].causes ?? [] : [], differences: found[name] });
  if (found.acceptAll.length || found.rejectAll.length) record[pair] = { acceptAll: side('acceptAll'), rejectAll: side('rejectAll') };
  else delete record[pair];
  const sorted = Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(RECORD_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}
