/**
 * Unit checks for the redline quality measurement: the Myers edit distance
 * must equal the textbook LCS-based distance, and only comparison-authored
 * wrappers count as changed.
 */

import fc from 'fast-check';
import { describe, expect } from 'vitest';
import { testAllure } from './allure-test.js';
import { comparisonChangedTokens, significantTokens, tokenEditDistance } from './redlineQuality.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Redline Quality Ratchet' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function naiveDistance(a: readonly string[], b: readonly string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  return a.length + b.length - 2 * dp[0]![0]!;
}

describe('tokenEditDistance', () => {
  test('equals the LCS-based insert/delete distance on random token sequences', () => {
    const tokens = fc.array(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 30 });
    fc.assert(
      fc.property(tokens, tokens, (a, b) => tokenEditDistance(a, b) === naiveDistance(a, b)),
      { numRuns: 500, seed: 20261205 },
    );
  });

  test('is zero for identical sequences and full length for disjoint ones', () => {
    expect(tokenEditDistance(['x', 'y'], ['x', 'y'])).toBe(0);
    expect(tokenEditDistance(['x', 'y'], ['p', 'q', 'r'])).toBe(5);
    expect(tokenEditDistance([], ['p'])).toBe(1);
  });
});

describe('comparisonChangedTokens', () => {
  test('counts only non-whitespace tokens inside wrappers by the comparison author', () => {
    const xml =
      `<w:document xmlns:w="${W}"><w:body><w:p>` +
      '<w:r><w:t>kept text</w:t></w:r>' +
      '<w:ins w:id="1" w:author="Quality"><w:r><w:t xml:space="preserve"> new words, here</w:t></w:r></w:ins>' +
      '<w:del w:id="2" w:author="Quality"><w:r><w:delText>gone</w:delText></w:r></w:del>' +
      '<w:ins w:id="3" w:author="Prior"><w:r><w:t>prior insertion</w:t></w:r></w:ins>' +
      '</w:p></w:body></w:document>';
    // "new", "words", ",", "here" + "gone" = 5; the prior author's run is not ours.
    expect(significantTokens(' new words, here')).toEqual(['new', 'words', ',', 'here']);
    expect(comparisonChangedTokens(xml, 'Quality')).toBe(5);
  });
});
