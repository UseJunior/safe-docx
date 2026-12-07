import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect } from 'vitest';
import type { CompareResult } from '../compare-types.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import {
  buildDocxWithDefaultFooter,
  buildDocxWithTitlePage,
} from '../testing/footer-story-fixture.js';
import { parseCompareCliArgs, runCompareCli } from './compare-two.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'CLI Compare Two' });

const zeroStats = {
  atomMetricVersion: 'tagged-token-v1' as const,
  insertions: 0,
  deletions: 0,
  modifications: 0,
  insertedRanges: 0,
  deletedRanges: 0,
  insertedAtoms: 0,
  deletedAtoms: 0,
  modifiedParagraphs: 0,
  formatChanges: 0,
  formatChangeAtoms: 0,
  insertedTableRows: 0,
  deletedTableRows: 0,
  moves: 0,
  movedParagraphs: 0,
  moveFromRanges: 0,
  moveToRanges: 0,
  styleDefinitionChanges: 0,
  numberingLevelChanges: 0,
};

const trackedTempDirs: string[] = [];

async function createTempPair(prefix: string): Promise<{
  dir: string;
  originalPath: string;
  revisedPath: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  trackedTempDirs.push(dir);
  const originalPath = join(dir, 'original.docx');
  const revisedPath = join(dir, 'revised.docx');
  await Promise.all([
    writeFile(originalPath, 'original-bytes'),
    writeFile(revisedPath, 'revised-bytes'),
  ]);
  return { dir, originalPath, revisedPath };
}

afterAll(async () => {
  await Promise.all(trackedTempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('docx-comparison CLI argument parsing', () => {
  test('parses minimal positional arguments with defaults', async ({ given, then }: AllureBddContext) => {
    let parsed: ReturnType<typeof parseCompareCliArgs>;

    await given('only original and revised inputs', () => {
      parsed = parseCompareCliArgs(['original.docx', 'revised.docx']);
    });

    await then('defaults are applied for compare options', () => {
      expect(parsed!).toEqual({
        originalPath: 'original.docx',
        revisedPath: 'revised.docx',
        outputPath: undefined,
        options: {
          author: 'Comparison',
          revisionGrouping: 'readable-semantic',
          detectMoves: true,
          omitDate: false,
          ignoreFormatting: false,
          revisionFidelity: false,
          force: false,
        },
      });
    });
  });

  test('parses explicit output and option overrides', async ({ given, then }: AllureBddContext) => {
    let parsed: ReturnType<typeof parseCompareCliArgs>;

    await given('compare arguments with explicit flags', () => {
      parsed = parseCompareCliArgs([
        'a.docx',
        'b.docx',
        'out.docx',
        '--author',
        'Junior',
        '--grouping',
        'token-minimal',
        '--no-moves',
        '--no-date',
      ]);
    });

    await then('parser returns the requested override values', () => {
      expect(parsed!).toEqual({
        originalPath: 'a.docx',
        revisedPath: 'b.docx',
        outputPath: 'out.docx',
        options: {
          author: 'Junior',
          revisionGrouping: 'token-minimal',
          detectMoves: false,
          omitDate: true,
          ignoreFormatting: false,
          revisionFidelity: false,
          force: false,
        },
      });
    });
  });

  test('returns help payload when help flag is provided', async ({ when, then }: AllureBddContext) => {
    let result: Awaited<ReturnType<typeof runCompareCli>>;

    await when('--help is passed to the compare CLI', async () => {
      result = await runCompareCli(['--help']);
    });

    await then('CLI responds with usage help text', () => {
      expect(result!).toEqual(
        expect.objectContaining({
          help: true,
        }),
      );
      if ('help' in result! && result!.help) {
        expect(result!.text).toContain('Usage: docx-comparison');
      }
    });
  });

  test('rejects an unknown or missing --grouping value', async ({ when }: AllureBddContext) => {
    await when('--grouping is given a bad value or none', () => {
      expect(() => parseCompareCliArgs(['a.docx', 'b.docx', '--grouping', 'readable-whitespace']))
        .toThrow('Invalid value for --grouping: "readable-whitespace". Expected one of: token-minimal, readable-semantic');
      expect(() => parseCompareCliArgs(['a.docx', 'b.docx', '--grouping']))
        .toThrow('Missing value for --grouping.');
    });
  });

  test('--max-paragraphs takes a positive whole number', async ({ when }: AllureBddContext) => {
    await when('--max-paragraphs is given a good value, a bad value or none', () => {
      expect(parseCompareCliArgs(['a.docx', 'b.docx', '--max-paragraphs', '30000']).options.maxParagraphs).toBe(30_000);
      expect(parseCompareCliArgs(['a.docx', 'b.docx']).options.maxParagraphs).toBeUndefined();
      for (const bad of ['0', '-5', '1.5', '1e4', 'many']) {
        expect(() => parseCompareCliArgs(['a.docx', 'b.docx', '--max-paragraphs', bad]), bad)
          .toThrow(`--max-paragraphs expects a positive whole number, got ${bad}.`);
      }
      expect(() => parseCompareCliArgs(['a.docx', 'b.docx', '--max-paragraphs'])).toThrow('Missing value for --max-paragraphs.');
    });
  });

  test('rejects unsupported option names', async ({ when }: AllureBddContext) => {
    await when('an unsupported or retired option is passed', () => {
      for (const option of [
        '--unknown',
        '--engine',
        '--mode',
        '--comparison-strategy',
        '--premerge-runs',
        '--max-word-refinement-change-ranges',
      ]) {
        expect(() => parseCompareCliArgs(['a.docx', 'b.docx', option, 'x']))
          .toThrow(`Unknown option: ${option}`);
      }
    });
  });
});

describe('docx-comparison CLI fixed tagged publication', () => {
  function comparisonResult(overrides: Partial<CompareResult>): CompareResult {
    return {
      document: Buffer.from('redline-bytes'),
      stats: zeroStats,
      engine: 'tagged-tree',
      ...overrides,
    };
  }

  test('forwards author, default grouping and moves and reports revised package provenance', async ({
    when,
    then,
    and,
  }: AllureBddContext) => {
    const { dir, originalPath, revisedPath } = await createTempPair('docx-comparison-fixed-');
    let receivedOptions: unknown;

    const result = await when('the CLI runs with the retained author option', () =>
      runCompareCli([originalPath, revisedPath, '--author', 'Junior'], {
        compare: async (_original, _revised, options) => {
          receivedOptions = options;
          return comparisonResult({});
        },
      }),
    );

    await then('the author and the default grouping and move options reach the public comparison API', () => {
      expect(receivedOptions).toEqual({ author: 'Junior', revisionGrouping: 'readable-semantic', detectMoves: true, errorDetail: 'full' });
    });
    await and('the output names and reports the fixed revised package base', async () => {
      if ('help' in result && result.help) throw new Error('expected a run result');
      expect(result.package_base).toBe('revised');
      expect(result.output).toBe(join(dir, 'revised.REDLINE.docx'));
      expect(await readFile(result.output, 'utf8')).toBe('redline-bytes');
    });
    await and('a fully represented comparison carries no unrepresented-change fields', () => {
      expect(result).not.toHaveProperty('unrepresented_changes');
      expect(result).not.toHaveProperty('warnings');
    });
  });

  test('forwards --max-paragraphs as limits.maxParagraphs', async ({ when, then }: AllureBddContext) => {
    const { originalPath, revisedPath } = await createTempPair('docx-comparison-max-paragraphs-');
    let receivedOptions: unknown;
    await when('the CLI runs with --max-paragraphs', () =>
      runCompareCli([originalPath, revisedPath, '--max-paragraphs', '25000'], {
        compare: async (_original, _revised, options) => {
          receivedOptions = options;
          return comparisonResult({});
        },
      }),
    );
    await then('the limit reaches the public comparison API', () => {
      expect(receivedOptions).toMatchObject({ limits: { maxParagraphs: 25_000 } });
    });
  });
});

describe('docx-comparison CLI unrepresented changes (#1029)', () => {
  test('reports a section property change as unrepresented_changes plus a warning', async ({
    given,
    when,
    then,
    and,
  }: AllureBddContext) => {
    const dir = await mkdtemp(join(tmpdir(), 'docx-comparison-unrepresented-'));
    trackedTempDirs.push(dir);
    const originalPath = join(dir, 'original.docx');
    const revisedPath = join(dir, 'revised.docx');

    await given('an original without a distinct first page and a revision with one', async () => {
      await Promise.all([
        writeFile(originalPath, await buildDocxWithTitlePage('Body text', false)),
        writeFile(revisedPath, await buildDocxWithTitlePage('Body text, revised', true)),
      ]);
    });

    const result = await when('the real comparison runs through the CLI', () =>
      runCompareCli([originalPath, revisedPath]),
    );
    if ('help' in result && result.help) throw new Error('expected a run result');

    await then('the structured unrepresented change reaches the caller', () => {
      expect(result.unrepresented_changes).toEqual([
        { scope: 'section', kind: 'changed', sectionIndex: 0 },
      ]);
    });
    await and('a human-readable warning names the unrepresented change', () => {
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings![0]).toContain('changed section properties in section 1');
      expect(result.warnings![0]).toContain('no tracked-change markup');
    });
    await and('the redline still carries the represented body change', () => {
      const stats = result.stats as { insertions: number; deletions: number };
      expect(stats.insertions + stats.deletions).toBeGreaterThan(0);
    });
  });

  test('reports no unrepresented change for a footer dropped from a surviving section (#1394)', async ({
    given,
    when,
    then,
  }: AllureBddContext) => {
    const dir = await mkdtemp(join(tmpdir(), 'docx-comparison-removed-footer-'));
    trackedTempDirs.push(dir);
    const originalPath = join(dir, 'original.docx');
    const revisedPath = join(dir, 'revised.docx');

    await given('an original with a default footer and a revision that removes it', async () => {
      await Promise.all([
        writeFile(originalPath, await buildDocxWithDefaultFooter('Body text', 'Confidential')),
        writeFile(revisedPath, await buildDocxWithDefaultFooter('Body text, revised', null)),
      ]);
    });

    const result = await when('the real comparison runs through the CLI', () =>
      runCompareCli([originalPath, revisedPath]),
    );
    if ('help' in result && result.help) throw new Error('expected a run result');

    // A w:sectPrChange snapshot (CT_SectPrBase) cannot carry the footer
    // reference (#944), so the section keeps a footer whose content is a
    // tracked deletion: nothing is left to warn about.
    await then('the dropped footer is tracked, so no warning is printed', () => {
      expect(result.unrepresented_changes).toBeUndefined();
      expect(result.warnings ?? []).toHaveLength(0);
      expect((result.stats as { deletions: number }).deletions).toBeGreaterThan(0);
    });
  });
});
