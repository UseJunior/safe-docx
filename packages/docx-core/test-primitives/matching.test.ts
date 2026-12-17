import { describe, expect, test } from 'vitest';

import { findUniqueSubstringMatch } from '../src/primitives/matching.js';



describe('findUniqueSubstringMatch', () => {
  // ── Exact mode ───────────────────────────────────────────────────────
  describe('exact mode', () => {
    test('finds exact substring match', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('The Purchase Price shall be paid.', 'Purchase Price');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('exact');
        expect(result.matchedText).toBe('Purchase Price');
        expect(result.start).toBe(4);
        expect(result.end).toBe(18);
      })();
    });

    test('returns not_found for absent substring', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('Hello world', 'missing');
      expect(result.status).toBe('not_found');
    });

    test('returns multiple when substring appears more than once', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('the the the', 'the');
      await (() => {
        expect(result.status).toBe('multiple');
        if (result.status !== 'multiple') return;
        expect(result.matchCount).toBe(3);
      })();
      await (() => {
        if (result.status !== 'multiple') return;
        expect(result.mode).toBe('exact');
      })();
    });

    test('returns not_found for empty needle', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('anything', '');
      expect(result.status).toBe('not_found');
    });

    test('matches full haystack as exact', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('exact match', 'exact match');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('exact');
        expect(result.start).toBe(0);
        expect(result.end).toBe(11);
      })();
    });
  });

  // ── Quote normalized mode ────────────────────────────────────────────
  describe('quote_normalized mode', () => {
    test('matches curly double quotes against straight quotes', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch(
        '\u201CCompany\u201D means ABC Corp.',
        '"Company" means ABC Corp.',
      );
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('quote_normalized');
      })();
      await (() => {
        if (result.status !== 'unique') return;
        expect(result.matchedText).toBe('\u201CCompany\u201D means ABC Corp.');
      })();
    });

    test('matches single curly quotes against straight single quotes', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch(
        "the \u2018term\u2019 means",
        "the 'term' means",
      );
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('quote_normalized');
      })();
    });

    test('prefers exact over quote_normalized when both match', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('"hello"', '"hello"');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('exact');
      })();
    });
  });

  // ── Flexible whitespace mode ─────────────────────────────────────────
  describe('flexible_whitespace mode', () => {
    test('matches when haystack has extra spaces', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('the   quick   brown   fox', 'quick brown fox');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('flexible_whitespace');
      })();
      await (() => {
        if (result.status !== 'unique') return;
        expect(result.matchedText).toBe('quick   brown   fox');
      })();
    });

    test('matches when needle has extra spaces', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('the quick brown fox', 'quick  brown  fox');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('flexible_whitespace');
      })();
    });

    test('matches tabs and newlines as whitespace', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch('hello\tworld\nfoo', 'hello world foo');
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('flexible_whitespace');
      })();
    });
  });

  // ── Quote optional mode ──────────────────────────────────────────────
  describe('quote_optional mode', () => {
    test('matches when haystack has quotes but needle does not', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch(
        'the "Company" means an entity',
        'the Company means an entity',
      );
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('quote_optional');
      })();
      await (() => {
        if (result.status !== 'unique') return;
        expect(result.matchedText).toBe('the "Company" means an entity');
      })();
    });

    test('matches when needle has quotes but haystack does not', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch(
        'the Company means an entity',
        'the "Company" means an entity',
      );
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('quote_optional');
      })();
      await (() => {
        if (result.status !== 'unique') return;
        expect(result.matchedText).toBe('the Company means an entity');
      })();
    });

    test('matches curly quotes in haystack against no quotes in needle', async () => {
      let result: ReturnType<typeof findUniqueSubstringMatch>;
      result = findUniqueSubstringMatch(
        'the \u201CCompany\u201D means an entity',
        'the Company means an entity',
      );
      await (() => {
        expect(result.status).toBe('unique');
        if (result.status !== 'unique') return;
        expect(result.mode).toBe('quote_optional');
      })();
    });
  });
});
