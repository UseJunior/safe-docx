import { describe, expect } from 'vitest';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import {
  openSession,
  assertSuccess,
  assertFailure,
  registerCleanup,
} from '../testing/session-test-utils.js';
import { grep } from './grep.js';
import { odfGrep } from './odf/grep.js';
import { gdocsGrep } from './gdocs/grep.js';
import type { GDocsSession, OdfSession, SessionManager } from '../session/manager.js';
import { sanitizeRegExp, SearchTimeoutError, searchParagraphsCore, searchRawXmlCore, UnsafeSearchPatternError } from './grep_core.js';

const FEATURE = 'grep tool';

describe(FEATURE, () => {
  registerCleanup();
  const test = testAllure.epic('Document Reading').withLabels({ feature: FEATURE });

  test('returns MISSING_PATTERN when patterns array is empty', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with a simple document open', async () => {
      opened = await openSession(['Hello world']);
    });

    await when('grep is called with an empty patterns array', async () => {
      result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: [] });
    });

    await then('the result fails with MISSING_PATTERN', () => {
      assertFailure(result, 'MISSING_PATTERN');
    });
  });

  test('returns MISSING_PATTERN when patterns is omitted', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with a simple document open', async () => {
      opened = await openSession(['Hello world']);
    });

    await when('grep is called with patterns omitted entirely', async () => {
      result = await grep(opened.mgr, { file_path: opened.inputPath } as any);
    });

    await then('the result fails with MISSING_PATTERN', () => {
      assertFailure(result, 'MISSING_PATTERN');
    });
  });

  test('returns PATTERN_LIMIT_EXCEEDED when too many patterns are supplied', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with a simple document open', async () => {
      opened = await openSession(['Hello world']);
    });

    await when('grep is called with 65 patterns (one over the 64 cap)', async () => {
      const patterns = Array.from({ length: 65 }, (_, i) => `p${i}`);
      result = await grep(opened.mgr, { file_path: opened.inputPath, patterns });
    });

    await then('the result fails with PATTERN_LIMIT_EXCEEDED before compiling the regex', () => {
      assertFailure(result, 'PATTERN_LIMIT_EXCEEDED');
    });
  });

  test('returns PATTERN_LIMIT_EXCEEDED when the combined pattern length is too large', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with a simple document open', async () => {
      opened = await openSession(['Hello world']);
    });

    await when('grep is called with a single pattern exceeding the 2000-char combined cap', async () => {
      result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: ['a'.repeat(2001)] });
    });

    await then('the result fails with PATTERN_LIMIT_EXCEEDED', () => {
      assertFailure(result, 'PATTERN_LIMIT_EXCEEDED');
    });
  });

  test('accepts singular "pattern" string as alias', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with "The quick brown fox" open', async () => {
      opened = await openSession(['The quick brown fox']);
    });

    await when('grep is called with a singular "pattern" string key', async () => {
      result = await grep(opened.mgr, {
        file_path: opened.inputPath,
        pattern: 'quick',
      } as any);
    });

    await then('one match is returned for the "quick" token', () => {
      assertSuccess(result);
      expect(result.total_matches).toBe(1);
      expect((result.matches as any[])[0].match_text).toBe('quick');
    });
  });

  test('matches with patterns array work normally', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with two paragraphs each containing "Alpha" open', async () => {
      opened = await openSession(['Alpha Beta Gamma', 'Delta Alpha']);
    });

    await when('grep is called with patterns: ["Alpha"]', async () => {
      result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: ['Alpha'] });
    });

    await then('two total matches across two paragraphs are returned', () => {
      assertSuccess(result);
      expect(result.total_matches).toBe(2);
      expect(result.paragraphs_with_matches).toBe(2);
    });
  });

  test('patterns array takes precedence over singular pattern', async ({ given, when, then }: AllureBddContext) => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let result: Awaited<ReturnType<typeof grep>>;

    await given('a session with "Alpha Beta Gamma" open', async () => {
      opened = await openSession(['Alpha Beta Gamma']);
    });

    await when('grep is called with both patterns:["Beta"] and pattern:"Alpha"', async () => {
      result = await grep(opened.mgr, {
        file_path: opened.inputPath,
        patterns: ['Beta'],
        pattern: 'Alpha',
      } as any);
    });

    await then('patterns array wins and only "Beta" is matched', () => {
      assertSuccess(result);
      expect(result.total_matches).toBe(1);
      expect((result.matches as any[])[0].match_text).toBe('Beta');
    });
  });
  // CodeQL js/regex-injection (alert #34): patterns are user regex by design, so they are
  // validated and their execution is bounded rather than escaped.
  describe('pattern safety', () => {
    // The deliberately catastrophic patterns are assembled at runtime so static ReDoS analysis
    // (CodeQL js/redos) does not report this test file's own fixtures.
    const a = String.fromCharCode(97);
    const NESTED = `(${a}+)+$`;
    const AMBIGUOUS = `(${a}|${a})+$`;

    test('refuses a nested-quantifier pattern before it runs, in bounded time', async ({ given, when, then }: AllureBddContext) => {
      let opened: Awaited<ReturnType<typeof openSession>>;
      let result: Awaited<ReturnType<typeof grep>>;
      let elapsedMs = 0;

      await given('a paragraph that makes (a+)+$ backtrack exponentially', async () => {
        opened = await openSession([`${'a'.repeat(40)}!`]);
      });

      await when('grep is called with (a+)+$', async () => {
        const started = performance.now();
        result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: [NESTED] });
        elapsedMs = performance.now() - started;
      });

      await then('it fails with INVALID_PATTERN naming the construct, well inside the time bound', () => {
        assertFailure(result, 'INVALID_PATTERN');
        expect(JSON.stringify(result)).toContain('repeated group that itself repeats with no fixed separator');
        expect(elapsedMs).toBeLessThan(2000);
      });
    });

    test('refuses a backreference', async ({ given, when, then }: AllureBddContext) => {
      let opened: Awaited<ReturnType<typeof openSession>>;
      let result: Awaited<ReturnType<typeof grep>>;

      await given('a simple document', async () => {
        opened = await openSession(['Hello hello']);
      });

      await when('grep is called with (\\w+) \\1', async () => {
        result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: ['(\\w+) \\1'] });
      });

      await then('it fails with INVALID_PATTERN', () => {
        assertFailure(result, 'INVALID_PATTERN');
        expect(JSON.stringify(result)).toContain('backreference');
      });
    });

    test('stops a pattern that passes validation but backtracks, with SEARCH_TIMEOUT', async ({ given, when, then }: AllureBddContext) => {
      let opened: Awaited<ReturnType<typeof openSession>>;
      let result: Awaited<ReturnType<typeof grep>>;
      let elapsedMs = 0;

      await given('a paragraph that makes (a|a)+$ backtrack exponentially', async () => {
        opened = await openSession([`${'a'.repeat(40)}!`]);
      });

      await when('grep is called with (a|a)+$', async () => {
        const started = performance.now();
        result = await grep(opened.mgr, { file_path: opened.inputPath, patterns: [AMBIGUOUS] });
        elapsedMs = performance.now() - started;
      });

      await then('the search is stopped near the time bound and reported as SEARCH_TIMEOUT', () => {
        assertFailure(result, 'SEARCH_TIMEOUT');
        expect(elapsedMs).toBeLessThan(15_000);
      });
    }, 30_000);

    test('keeps ordinary regex searches working', async ({ given, when, then }: AllureBddContext) => {
      let opened: Awaited<ReturnType<typeof openSession>>;
      let result: Awaited<ReturnType<typeof grep>>;

      await given('a document with numbered sections and an amount', async () => {
        opened = await openSession(['Section 2.1 applies.', 'Article IV governs.', 'Pay $500 now.']);
      });

      await when('grep is called with alternation, an optional group and a lookbehind', async () => {
        result = await grep(opened.mgr, {
          file_path: opened.inputPath,
          patterns: ['(?:Section|Article) [\\dIVX]+(\\.\\d+)?', '(?<=\\$)\\d+'],
        });
      });

      await then('every paragraph matches', () => {
        assertSuccess(result);
        expect(result.total_matches).toBe(3);
      });
    });

    // The ODF and Google Docs tools share the compile step and the bounded core; stub sessions
    // hold one paragraph so each provider's own response mapping is what is under test.
    const hostile = `${'a'.repeat(40)}!`;
    const odfSession = { originalPath: 'fixture.odt', doc: { getParagraphs: () => [{ id: 'p1', text: hostile }], toXml: () => hostile } } as unknown as OdfSession;
    const gdocsSession = { docId: 'fixture', doc: { ensureCurrentStructure: async () => {}, getParagraphs: () => [{ anchorId: 'p1', anchorName: null, text: hostile }] } } as unknown as GDocsSession;
    const providers = [
      { name: 'ODF', run: (params: Record<string, unknown>) => odfGrep(null as unknown as SessionManager, odfSession, params, {}) },
      { name: 'Google Docs', run: (params: Record<string, unknown>) => gdocsGrep(null as unknown as SessionManager, gdocsSession, params, {}) },
    ];

    for (const provider of providers) {
      test(`${provider.name} grep refuses, caps and bounds patterns like DOCX grep`, async ({ given, when, then }: AllureBddContext) => {
        let refused: Awaited<ReturnType<typeof grep>>;
        let capped: Awaited<ReturnType<typeof grep>>;
        let timedOut: Awaited<ReturnType<typeof grep>>;
        let found: Awaited<ReturnType<typeof grep>>;

        await given(`a ${provider.name} session whose paragraph makes (a|a)+$ backtrack exponentially`, () => {});

        await when('it is searched with a nested quantifier, too many patterns, (a|a)+$ and a plain pattern', async () => {
          refused = await provider.run({ patterns: [NESTED] });
          capped = await provider.run({ patterns: Array.from({ length: 65 }, (_, i) => `p${i}`) });
          timedOut = await provider.run({ patterns: [AMBIGUOUS] });
          found = await provider.run({ patterns: ['a!'] });
        });

        await then('it reports INVALID_PATTERN, PATTERN_LIMIT_EXCEEDED and SEARCH_TIMEOUT, and still finds plain text', () => {
          assertFailure(refused, 'INVALID_PATTERN');
          assertFailure(capped, 'PATTERN_LIMIT_EXCEEDED');
          assertFailure(timedOut, 'SEARCH_TIMEOUT');
          assertSuccess(found);
          expect(found.total_matches).toBe(1);
        });
      }, 30_000);
    }

    test('sanitizeRegExp refuses exponential constructs and passes the rest unchanged', async ({ given, when, then }: AllureBddContext) => {
      await given('safe and unsafe pattern sources', () => {});
      await when('each is checked', () => {});
      await then('safe sources come back unchanged and unsafe ones throw', () => {
        for (const safe of ['foo', '\\bfoo\\b', '(Section|Article)\\s+\\d+', 'a+b+c*', '(ab)+', '(a|b)*', '(a+)?', '(a+){0,1}', '[(+*)]+', '\\(a+\\)+', '(?<name>x)+', '(?:x){2}', 'a{2,3}', '\\0', 'Section \\d+(\\.\\d+)*', '(\\d+\\.)+\\d+', '\\w+(\\s\\w+)*', '(\\w+,\\s)+and', '(?:\\(\\w+\\)|\\[\\d+\\])+', '(?:Article [IVX]+|Section \\d+)(?:, (?:Article [IVX]+|Section \\d+))*']) {
          expect(sanitizeRegExp(safe), safe).toBe(safe);
        }
        for (const unsafe of ['(a+)+', '(a*)*', '(a+)*$', '(\\w*\\s?)*', '((a+))+', '(?:a+){2,}', '(a{2,})+', '(a+?)+', '(?=a+)+', '(\\w+\\s?)+', '(\\s*\\w+\\s*)+', '(\\b\\w+)+', '(a+|b)+', '(?:\\(\\w+\\)|\\w+)+', '(x)\\1', '(?<n>x)\\k<n>', `(a+){1,${'9'.repeat(40)}}`]) {
          expect(() => sanitizeRegExp(unsafe), unsafe).toThrow(UnsafeSearchPatternError);
        }
      });
    });

    test('raw XML matches carry the line they start on', async ({ given, when, then }: AllureBddContext) => {
      let lines: number[] = [];
      await given('XML with matches on lines 1, 3 and 3 again', () => {});
      await when('the XML core searches it', () => {
        lines = searchRawXmlCore('<a>x</a>\n<b/>\n<c>x</c><d>x</d>\n', /x/g, { maxResults: 10, contextChars: 2 }).matches.map((m) => m.line);
      });
      await then('each match reports its own line, counted forward once', () => {
        expect(lines).toEqual([1, 3, 3]);
      });
    });

    test('the search core stops a catastrophic match at its time bound', async ({ given, when, then }: AllureBddContext) => {
      const text = `${'a'.repeat(40)}!`;
      let paragraphsMs = 0;
      let xmlMs = 0;
      let paragraphsError: unknown;
      let xmlError: unknown;

      await given('a 50 ms bound and a pattern that backtracks exponentially', () => {});

      await when('both search cores run it', () => {
        let started = performance.now();
        try { searchParagraphsCore([{ id: 'p1', text }], new RegExp(AMBIGUOUS, 'g'), { maxResults: 10, contextChars: 5, dedupeByParagraph: true, timeoutMs: 50 }, null); } catch (e) { paragraphsError = e; }
        paragraphsMs = performance.now() - started;
        started = performance.now();
        try { searchRawXmlCore(text, new RegExp(AMBIGUOUS, 'g'), { maxResults: 10, contextChars: 5, timeoutMs: 50 }); } catch (e) { xmlError = e; }
        xmlMs = performance.now() - started;
      });

      await then('each throws SearchTimeoutError shortly after the bound', () => {
        expect(paragraphsError).toBeInstanceOf(SearchTimeoutError);
        expect(xmlError).toBeInstanceOf(SearchTimeoutError);
        expect(paragraphsMs).toBeLessThan(2000);
        expect(xmlMs).toBeLessThan(2000);
      });
    });
  });
});
