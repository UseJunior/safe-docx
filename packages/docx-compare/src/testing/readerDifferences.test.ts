import { describe, expect, test } from 'vitest';
import { authoredPairs } from './authoredPairs.js';
import {
  READER_DIFFERENCE_CAUSES,
  readerDifferences,
  readerDifferencesVerdict,
  recordedReaderDifferences,
} from './readerDifferences.js';

describe('differences between two readings of a document', () => {
  test('the same paragraphs give none', () => {
    expect(readerDifferences(['One', ''], ['One', ''])).toEqual([]);
  });

  test('a changed paragraph shows only what changed, and where', () => {
    expect(readerDifferences(['One', 'See Clause 10.2 below', 'End'], ['One', 'See Clause 8.2 below', 'End']))
      .toEqual(['paragraph 2, after "See Clause " (character 11): "10" is read as "8"']);
  });

  test('missing and extra paragraphs keep their number when an earlier one goes away', () => {
    const expected = ['One', 'Two', 'Three'];
    expect(readerDifferences(expected, ['One', '', 'Two'])).toEqual(['extra before paragraph 2: ""', 'paragraph 3 missing: "Three"']);
    expect(readerDifferences(expected, ['One', 'Two'])).toEqual(['paragraph 3 missing: "Three"']);
  });

  test('invisible characters are escaped, and differ from the same escape as text', () => {
    expect(readerDifferences([''], ['\u200b'])).toEqual(['paragraph 1, after "" (character 0): "" is read as "\\u200b"']);
    expect(readerDifferences([''], ['\u200b'])).not.toEqual(readerDifferences([''], ['\\u200b']));
  });

  test('characters that share one half of their surrogate pair are told apart', () => {
    const long = 'a'.repeat(200);
    expect(readerDifferences(['x\u{10800}'], [`${long}\u{10000}`])).not.toEqual(readerDifferences(['x\u{10800}'], [`${long}\u{10400}`]));
    expect(readerDifferences(['\u{10000}x'], [`\u{10001}${long}`])).not.toEqual(readerDifferences(['\u{10000}x'], [`\u{10002}${long}`]));
  });

  test('two long texts that differ only near their end are told apart', () => {
    const long = 'word '.repeat(100);
    expect(readerDifferences([], [`${long}a`])).not.toEqual(readerDifferences([], [`${long}b`]));
  });

  test('a short text that spells a shortened long one is told apart from it', () => {
    const [entry] = readerDifferences([], ['x'.repeat(200)]);
    const shown = entry!.replace('extra before paragraph 1: ', '');
    for (const text of [shown, shown.replaceAll('"', '')]) expect(readerDifferences([], [text])).not.toEqual([entry]);
  });
});

describe('verdict on a reading', () => {
  test('exactly the recorded differences pass', () => {
    expect(readerDifferencesVerdict(['a', 'a', 'b'], ['a', 'a', 'b'])).toBeUndefined();
  });

  test('a new, a repeated or a changed difference fails', () => {
    expect(readerDifferencesVerdict(['a'], ['a', 'b'])).toContain('new:  b');
    expect(readerDifferencesVerdict(['a'], ['a', 'a'])).toContain('new:  a');
    expect(readerDifferencesVerdict(['a'], ['c'])).toMatch(/new or changed places; if that is an improvement, update the record\n  new:  c\n  gone: a/u);
  });

  test('the recorded differences in another order fail', () => {
    expect(readerDifferencesVerdict(['a', 'b'], ['b', 'a'])).toContain('another order');
  });

  test('a difference that is gone fails and asks for a new record', () => {
    expect(readerDifferencesVerdict(['a', 'b'], ['b'])).toBe(
      'LibreOffice now reads the redline better: update the record\n  gone: a');
  });
});

describe('the record', () => {
  test('names only pairs that publish, and a cause for every side that differs', () => {
    const published = authoredPairs().filter((pair) => pair.expected === 'success').map((pair) => pair.id);
    for (const [pair, sides] of Object.entries(recordedReaderDifferences())) {
      expect(published).toContain(pair);
      for (const { differences, causes } of [sides.acceptAll, sides.rejectAll]) {
        expect(causes.length > 0, pair).toBe(differences.length > 0);
        for (const { cause, what } of causes) {
          expect(READER_DIFFERENCE_CAUSES).toContain(cause);
          expect(what).not.toBe('');
        }
      }
    }
  });
});
