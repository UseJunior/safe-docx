import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { isReservedFootnote } from './footnotes.js';
import { parseXml } from './xml.js';

// #1588: ST_FtnEdn defines three special note types besides `normal`; the
// continuationNotice note was listed and numbered as a user footnote.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Reserved footnote types' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.18.33' });

const note = (type?: string) => parseXml(
  `<w:footnotes xmlns:w="${W}"><w:footnote w:id="3"${type ? ` w:type="${type}"` : ''}><w:p/></w:footnote></w:footnotes>`,
).getElementsByTagNameNS(W, 'footnote')[0]!;

describe('isReservedFootnote', () => {
  test('every special ST_FtnEdn type is reserved, normal and untyped notes are not', () => {
    expect(['separator', 'continuationSeparator', 'continuationNotice'].map((type) => isReservedFootnote(note(type))))
      .toEqual([true, true, true]);
    expect(isReservedFootnote(note('normal'))).toBe(false);
    expect(isReservedFootnote(note())).toBe(false);
  });
});
