/**
 * Every code example in the package README runs (production-hardening plan,
 * Gate 8). The examples are read from README.md itself, so the code run is
 * the code a reader copies:
 *
 * - each `ts` block runs as a module in a directory holding `original.docx`
 *   and `revised.docx`, with `original` and `revised` bound to them unless the
 *   block reads them itself, and the package import pointed at this source;
 * - the worker recipe's two `js` blocks are written out as the files they
 *   name and driven end to end;
 * - the `sh` usage synopsis names only flags the CLI accepts, and the install
 *   line names this package.
 *
 * A new block of an unhandled kind fails the count check until it is run here.
 *
 * The blocks run under tsx, which strips types without checking them: an
 * option name misspelled in an example still passes. Run-time behaviour is
 * checked, the type surface is not.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { runCompareCli } from '../cli/compare-two.js';

const TEST_FEATURE = 'README Examples';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const README = readFileSync(join(PACKAGE_DIR, 'README.md'), 'utf8');
const ENTRY_URL = pathToFileURL(join(PACKAGE_DIR, 'src', 'index.ts')).href;
const PACKAGE_SPECIFIER = "'@usejunior/docx-compare'";

interface Block { language: string; code: string; line: number }

const blocks: Block[] = [...README.matchAll(/```(\w*)\n([\s\S]*?)```/gu)].map((match) => ({
  language: match[1]!,
  code: match[2]!,
  line: README.slice(0, match.index).split('\n').length,
}));
const tsBlocks = blocks.filter((block) => block.language === 'ts');
const workerBlocks = blocks.filter((block) => block.language === 'js');
const shellBlocks = blocks.filter((block) => block.language === 'sh');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function workspace(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'docx-compare-readme-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'original.docx'), await buildDocxFromBodyXml(
    '<w:p><w:r><w:t>The buyer is Alpha Holdings LLC under this agreement.</w:t></w:r></w:p>'));
  writeFileSync(join(dir, 'revised.docx'), await buildDocxFromBodyXml(
    '<w:p><w:r><w:t>The buyer is Beta Fund LP under this agreement.</w:t></w:r></w:p>'));
  return dir;
}

function runModule(dir: string, name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  const tsxLoader = pathToFileURL(join(PACKAGE_DIR, '..', '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
  return spawnSync(process.execPath, ['--import', tsxLoader, path], { cwd: dir, encoding: 'utf8' });
}

const pointAtSource = (code: string): string => code.replaceAll(PACKAGE_SPECIFIER, `'${ENTRY_URL}'`);
// A worker thread does not inherit the tsx loader on Node 20, so the worker
// recipe runs against the built package (CI builds before testing).
const DIST_ENTRY = join(PACKAGE_DIR, 'dist', 'index.js');
const pointAtDist = (code: string): string => code.replaceAll(PACKAGE_SPECIFIER, `'${pathToFileURL(DIST_ENTRY).href}'`);

describe('README examples', () => {
  test('every code block is one this test runs', () => {
    expect(blocks.length).toBe(tsBlocks.length + workerBlocks.length + shellBlocks.length);
    expect(tsBlocks.length).toBeGreaterThan(0);
    expect(workerBlocks).toHaveLength(2);
  });

  for (const block of tsBlocks) {
    test(`the ts example at README line ${block.line} runs`, async () => {
      const dir = await workspace();
      const imports = block.code.includes(PACKAGE_SPECIFIER)
        ? ''
        : `import { compareDocuments } from '${ENTRY_URL}';\n`;
      const bindsInputs = /\bconst original\b/u.test(block.code);
      const result = runModule(dir, 'example.mts', [
        bindsInputs ? '' : "import { readFileSync as readInputFile } from 'node:fs';",
        imports,
        bindsInputs ? '' : `const original = readInputFile(${JSON.stringify(join(dir, 'original.docx'))});`,
        bindsInputs ? '' : `const revised = readInputFile(${JSON.stringify(join(dir, 'revised.docx'))});`,
        pointAtSource(block.code),
        "console.log('example-ok');",
      ].join('\n'));
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('example-ok');
    }, 120_000);
  }

  test('the worker recipe compares in a worker and returns the redline', async () => {
    expect(existsSync(DIST_ENTRY), `${DIST_ENTRY} is missing: run npm run build first`).toBe(true);
    const dir = await workspace();
    for (const block of workerBlocks) {
      const name = /^\/\/ (\S+\.mjs)/u.exec(block.code)?.[1];
      expect(name, `block at README line ${block.line} names its file`).toBeDefined();
      writeFileSync(join(dir, name!), pointAtDist(block.code));
    }
    const result = runModule(dir, 'driver.mjs', [
      "import { readFileSync } from 'node:fs';",
      "import { compareInWorker } from './compare-in-worker.mjs';",
      `const original = readFileSync(${JSON.stringify(join(dir, 'original.docx'))});`,
      `const revised = readFileSync(${JSON.stringify(join(dir, 'revised.docx'))});`,
      "const { document, stats } = await compareInWorker(original, revised, { date: null });",
      "if (!(document instanceof Uint8Array) || document.length === 0) throw new Error('no document');",
      "console.log(JSON.stringify({ deletions: stats.deletions, insertions: stats.insertions }));",
    ].join('\n'));
    expect(result.status, result.stderr).toBe(0);
    const stats = JSON.parse(result.stdout.trim().split('\n').at(-1)!) as { deletions: number; insertions: number };
    expect(stats.deletions).toBeGreaterThan(0);
    expect(stats.insertions).toBeGreaterThan(0);
  }, 120_000);

  test('the command-line synopsis names only flags the CLI accepts', async () => {
    const usage = await runCompareCli(['--help']);
    if (!('help' in usage) || !usage.help) throw new Error('expected help');
    for (const block of shellBlocks) {
      if (block.code.startsWith('npm install')) {
        expect(block.code.trim()).toBe('npm install @usejunior/docx-compare');
        continue;
      }
      const flags = [...block.code.matchAll(/--[a-z][a-z-]*/gu)].map((match) => match[0]);
      expect(flags.length).toBeGreaterThan(0);
      for (const flag of flags) expect(usage.text, flag).toContain(flag);
    }
  });
});
