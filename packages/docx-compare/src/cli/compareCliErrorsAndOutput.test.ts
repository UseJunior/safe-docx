import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect } from 'vitest';
import type { CompareResult } from '../compare-types.js';
import { ComparisonError, ComparisonInputError, ComparisonTimeoutError, comparisonOptionError } from '../errors.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  COMPARE_CLI_EXIT_CODES,
  CompareCliUsageError,
  compareCliErrorReport,
  runCompareCli,
} from './compare-two.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'CLI Errors And Output Safety' });

const CLI_SOURCE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'index.ts');
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function pair(): Promise<{ dir: string; originalPath: string; revisedPath: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'docx-comparison-cli-errors-'));
  tempDirs.push(dir);
  const originalPath = join(dir, 'original.docx');
  const revisedPath = join(dir, 'revised.docx');
  await writeFile(originalPath, 'original-bytes');
  await writeFile(revisedPath, 'revised-bytes');
  return { dir, originalPath, revisedPath };
}

function fakeCompare(bytes: string, seen?: { options?: unknown }) {
  return async (_o: Uint8Array, _r: Uint8Array, options: unknown) => {
    if (seen) seen.options = options;
    return { document: Buffer.from(bytes), stats: {} } as unknown as CompareResult;
  };
}

describe('docx-comparison CLI error report', () => {
  test('maps each comparison error family to its own exit status and JSON', () => {
    const cases: Array<[unknown, number, string, string | undefined]> = [
      [new CompareCliUsageError('bad flag'), 2, 'CLI_USAGE', undefined],
      [comparisonOptionError('Unsupported revisionGrouping: x.'), 2, 'CLI_USAGE', undefined],
      // A TypeError from a defect is not the caller's misuse.
      [new TypeError("Cannot read properties of undefined (reading 'x')"), 1, 'CLI_INTERNAL_ERROR', 'ComparisonInternalError'],
      [new ComparisonInputError('INPUT_TOO_LARGE', 'too big', { hint: 'raise limits' }), 3, 'INPUT_TOO_LARGE', 'ComparisonInputError'],
      [new ComparisonError('strict', { code: 'STRICT_CONFORMANCE', family: 'UnsupportedContent' }), 4, 'STRICT_CONFORMANCE', 'UnsupportedContent'],
      [new ComparisonError('proof', { code: 'TAGGED_PUBLICATION_SAFETY', family: 'ComparisonProofFailure' }), 5, 'TAGGED_PUBLICATION_SAFETY', 'ComparisonProofFailure'],
      [new ComparisonTimeoutError('slow'), 6, 'COMPARISON_TIME_BUDGET_EXCEEDED', 'ComparisonTimeout'],
      [Object.assign(new Error('no such file'), { code: 'ENOENT' }), 3, 'CLI_INPUT_FILE_UNREADABLE', 'ComparisonInputError'],
      [new Error('boom'), 1, 'CLI_INTERNAL_ERROR', 'ComparisonInternalError'],
    ];
    for (const [error, exitCode, code, family] of cases) {
      const report = compareCliErrorReport(error);
      expect(report.exitCode, code).toBe(exitCode);
      expect(report.payload.error.code).toBe(code);
      expect(report.payload.error.family).toBe(family);
    }
    expect(compareCliErrorReport(new ComparisonInputError('X', 'm', { hint: 'raise limits' })).payload.error.hint)
      .toBe('raise limits');
    expect(new Set(Object.values(COMPARE_CLI_EXIT_CODES)).size).toBe(Object.keys(COMPARE_CLI_EXIT_CODES).length);
  });
});

describe('docx-comparison CLI options and output', () => {
  test('--max-paragraphs refuses with exit 3 and a hint naming the flag, and a higher value compares', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docx-comparison-cli-size-'));
    tempDirs.push(dir);
    const originalPath = join(dir, 'original.docx');
    const revisedPath = join(dir, 'revised.docx');
    await writeFile(originalPath, await buildDocxFromBodyXml('<w:p><w:r><w:t>One.</w:t></w:r></w:p><w:p><w:r><w:t>Two.</w:t></w:r></w:p>'));
    await writeFile(revisedPath, await buildDocxFromBodyXml('<w:p><w:r><w:t>One.</w:t></w:r></w:p>'));
    const refusal = await runCompareCli([originalPath, revisedPath, join(dir, 'out.docx'), '--max-paragraphs', '1'])
      .then(() => undefined, (error: unknown) => error);
    const report = compareCliErrorReport(refusal);
    expect(report.exitCode).toBe(3);
    expect(report.payload.error).toMatchObject({
      code: 'DOCUMENT_TOO_LARGE', family: 'ComparisonInputError', paragraphs: { original: 2, revised: 1 }, limit: 1,
    });
    expect(report.payload.error.hint).toContain('--max-paragraphs <n>');
    const result = await runCompareCli([originalPath, revisedPath, join(dir, 'out.docx'), '--max-paragraphs', '2']);
    expect('help' in result && result.help).toBeFalsy();
  }, 60_000);

  test('forwards --ignore-formatting and --revision-fidelity to the comparison', async () => {
    const { dir, originalPath, revisedPath } = await pair();
    const seen: { options?: unknown } = {};
    await runCompareCli(
      [originalPath, revisedPath, join(dir, 'out.docx'), '--ignore-formatting', '--revision-fidelity'],
      { compare: fakeCompare('x', seen) as never },
    );
    expect(seen.options).toMatchObject({ ignoreFormatting: true, revisionFidelity: true });
  });

  test('refuses to overwrite an existing output without --force and replaces it with --force', async () => {
    const { dir, originalPath, revisedPath } = await pair();
    const output = join(dir, 'out.docx');
    await writeFile(output, 'keep me');
    await expect(runCompareCli([originalPath, revisedPath, output], { compare: fakeCompare('new') as never }))
      .rejects.toMatchObject({ code: 'CLI_OUTPUT_EXISTS' });
    expect(await readFile(output, 'utf8')).toBe('keep me');

    await runCompareCli([originalPath, revisedPath, output, '--force'], { compare: fakeCompare('new') as never });
    expect(await readFile(output, 'utf8')).toBe('new');
  });

  test('an output path that cannot be written is CLI_OUTPUT_UNWRITABLE, not an unreadable input', async () => {
    const { dir, originalPath, revisedPath } = await pair();
    // A parent component that is a file: ENOTDIR on the write.
    const blocker = join(dir, 'not-a-directory');
    await writeFile(blocker, 'file');
    const error = await runCompareCli([originalPath, revisedPath, join(blocker, 'out.docx')], { compare: fakeCompare('x') as never })
      .then(() => undefined, (caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'CLI_OUTPUT_UNWRITABLE' });
    expect(compareCliErrorReport(error).exitCode).toBe(COMPARE_CLI_EXIT_CODES.usage);
  });

  test('leaves no temporary file behind after either outcome', async () => {
    const { dir, originalPath, revisedPath } = await pair();
    const output = join(dir, 'out.docx');
    await runCompareCli([originalPath, revisedPath, output], { compare: fakeCompare('a') as never });
    await runCompareCli([originalPath, revisedPath, output], { compare: fakeCompare('b') as never }).catch(() => undefined);
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(dir)).sort()).toEqual(['original.docx', 'out.docx', 'revised.docx']);
  });

  test('the entry prints one JSON error line on stderr and exits with the family status', () => {
    const missing = join(tmpdir(), 'docx-comparison-definitely-missing', 'a.docx');
    const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_SOURCE_PATH, missing, missing], {
      cwd: PACKAGE_DIR,
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(3);
    expect(result.stdout).toBe('');
    const lines = result.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      error: { code: 'CLI_INPUT_FILE_UNREADABLE', family: 'ComparisonInputError' },
    });

    const usage = spawnSync(process.execPath, ['--import', 'tsx', CLI_SOURCE_PATH, '--bogus'], {
      cwd: PACKAGE_DIR,
      encoding: 'utf8',
    });
    expect(usage.status).toBe(2);
    expect(JSON.parse(usage.stderr.trim()).error.code).toBe('CLI_USAGE');
  });
});
