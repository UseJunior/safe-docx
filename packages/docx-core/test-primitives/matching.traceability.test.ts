import { describe, expect, test } from 'vitest';
import { findUniqueSubstringMatch } from '../src/primitives/matching.js';


describe('Traceability: docx-primitives — Unique Substring Matching', () => {
  test('Scenario: exact match found for literal substring', async () => {
    const haystack = 'The Purchase Price shall be paid at Closing.';
    const needle = 'Purchase Price';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;


    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('unique');
      if (result.status !== 'unique') return;
      expect(result.mode).toBe('exact');
      expect(result.matchedText).toBe('Purchase Price');
    })();
  });

  test('Scenario: not_found when needle is absent', async () => {
    const haystack = 'Hello world';
    const needle = 'missing';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    expect(result.status).toBe('not_found');
  });

  test('Scenario: multiple when needle appears more than once', async () => {
    const haystack = 'The Company and the Company agree.';
    const needle = 'Company';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('multiple');
      if (result.status !== 'multiple') return;
      expect(result.matchCount).toBeGreaterThan(1);
    })();
  });

  test('Scenario: not_found for empty needle', async () => {
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch('Some text', '');

    expect(result.status).toBe('not_found');
  });

  test('Scenario: quote_normalized matches curly quotes against straight quotes', async () => {
    const haystack = '\u201CCompany\u201D means ABC Corp.';
    const needle = '"Company" means ABC Corp.';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('unique');
      if (result.status !== 'unique') return;
      expect(result.mode).toBe('quote_normalized');
    })();
  });

  test('Scenario: exact mode preferred over quote_normalized when both match', async () => {
    const haystack = '"Company" means ABC Corp.';
    const needle = '"Company" means ABC Corp.';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('unique');
      if (result.status !== 'unique') return;
      expect(result.mode).toBe('exact');
    })();
  });

  test('Scenario: flexible_whitespace matches across spacing variance', async () => {
    const haystack = 'The   Purchase   Price';
    const needle = 'The Purchase Price';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('unique');
      if (result.status !== 'unique') return;
      expect(result.mode).toBe('flexible_whitespace');
    })();
  });

  test('Scenario: quote_optional matches quoted and unquoted term references', async () => {
    const haystack = 'The defined term is \u201CCompany\u201D.';
    const needle = 'defined term is Company.';
    let result!: ReturnType<typeof findUniqueSubstringMatch>;

    result = findUniqueSubstringMatch(haystack, needle);

    await (() => {
      expect(result.status).toBe('unique');
      if (result.status !== 'unique') return;
      expect(result.mode).toBe('quote_optional');
    })();
  });
});
