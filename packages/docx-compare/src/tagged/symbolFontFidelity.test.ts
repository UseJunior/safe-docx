import { describe, expect, test } from 'vitest';
import { compareFormattingFidelity } from './formattingFidelity.js';

// #799: a w:sym glyph's font is part of its formatting identity, and the two
// legal spellings of one glyph (w:sym, and the codepoint in w:t under the
// symbol font) agree on it.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const document = (glyphRun: string) =>
  `<w:document xmlns:w="${W}"><w:body><w:p>` +
  '<w:r><w:t xml:space="preserve">Alpha </w:t></w:r>' +
  glyphRun +
  '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r>' +
  '</w:p></w:body></w:document>';
const sym = (font: string, extra = '') => document(`<w:r>${extra ? `<w:rPr>${extra}</w:rPr>` : ''}<w:sym w:font="${font}" w:char="F0A8"/></w:r>`);
const literal = (font: string, extra = '') =>
  document(`<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>${extra}</w:rPr><w:t></w:t></w:r>`);

describe('symbol glyph formatting identity', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('a font-only change on a w:sym glyph is a run divergence', () => {
    const result = compareFormattingFidelity(sym('Wingdings'), sym('Symbol'));
    expect(result.score).toBeLessThan(1);
    expect(result.divergences).toEqual([
      expect.objectContaining({ scope: 'run', property: 'symbolFont', kind: 'changed', expectedValue: 'Wingdings', actualValue: 'Symbol' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('the literal spelling of the same font change is a divergence too', () => {
    const result = compareFormattingFidelity(literal('Wingdings'), literal('Symbol'));
    expect(result.score).toBeLessThan(1);
    expect(result.divergences.map((divergence) => divergence.property)).toEqual(['symbolFont']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('w:sym and the literal spelling of one glyph agree, in either direction', () => {
    expect(compareFormattingFidelity(sym('Wingdings'), literal('Wingdings')).divergences).toEqual([]);
    expect(compareFormattingFidelity(literal('Wingdings'), sym('Wingdings')).divergences).toEqual([]);
    expect(compareFormattingFidelity(sym('Wingdings', '<w:b/>'), literal('Wingdings', '<w:b/>')).score).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('the two spellings with different fonts still diverge, and other run properties still count', () => {
    expect(compareFormattingFidelity(sym('Wingdings'), literal('Symbol')).score).toBeLessThan(1);
    const bold = compareFormattingFidelity(sym('Wingdings'), sym('Wingdings', '<w:b/>'));
    expect(bold.divergences.map((divergence) => divergence.property)).toEqual(['bold']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('a change to the rest of a literal glyph run\'s w:rFonts still diverges', () => {
    const themed = (theme: string) =>
      document(`<w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsiTheme="${theme}"/></w:rPr><w:t>\uF0A8</w:t></w:r>`);
    expect(compareFormattingFidelity(themed('majorHAnsi'), themed('minorHAnsi')).score).toBeLessThan(1);
    expect(compareFormattingFidelity(themed('majorHAnsi'), themed('majorHAnsi')).score).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test('ordinary text keeps its w:rFonts identity', () => {
    const plain = (font: string) => document(`<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr><w:t>x</w:t></w:r>`);
    const result = compareFormattingFidelity(plain('Arial'), plain('Calibri'));
    expect(result.divergences.map((divergence) => divergence.property)).toEqual([
      expect.not.stringMatching(/^symbolFont$/u),
    ]);
  });
});
