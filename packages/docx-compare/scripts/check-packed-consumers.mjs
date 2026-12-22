#!/usr/bin/env node
/**
 * Consumer builds against the packed tarballs (production-hardening plan
 * Gate 7, OpenSpec task 4.5). Workspace builds resolve sibling packages from
 * source, so they cannot show what a published package gets wrong: a file
 * missing from `files`, an export-map path that does not exist, declarations
 * that need types the consumer lacks. This packs every published package
 * (PUBLISH_DIRS in scripts/check-release-isolation.mjs) as npm would publish
 * it, installs the tarballs into fresh projects, and checks five consumers.
 * The first four install only docx-core and docx-compare:
 *
 *   1. Node, TypeScript, `@types/node`, `skipLibCheck: false`: imports the
 *      root, `./node` and `./markdoc`, type-checks, then runs a comparison
 *      and a coded refusal.
 *   2. Browser types: no `@types/node`, `skipLibCheck: true` (the declarations
 *      still name `Buffer`, so `skipLibCheck: false` fails until 1.0).
 *   3. Browser runtime: the root entry bundled by esbuild for the browser and
 *      run in a VM context with no `process` and no `Buffer`.
 *   4. docx-markdoc's sources type-checked against the tarballs.
 *   5. Every entry of every published package: a program that imports each
 *      key of each installed package's `exports` (the root for a package
 *      without the map), type-checked and then run on Node. A wildcard key
 *      is named in the result, not imported.
 *
 * Needs the workspace built (`npm run build`) and network access for the
 * tarballs' third-party dependencies.
 *
 *   node packages/docx-compare/scripts/check-packed-consumers.mjs
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_DIRS } from '../../../scripts/check-release-isolation.mjs';
import { entrySpecifiers, importEveryEntrySource, isNetworkFailure, retry } from './packed-entries.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
const esbuild = join(repoRoot, 'node_modules', '.bin', 'esbuild');
const typeRoots = join(repoRoot, 'node_modules', '@types');
const work = mkdtempSync(join(tmpdir(), 'docx-compare-packed-'));
const results = [];
// Seconds to wait before retrying an npm install that failed on the network or
// the registry, for the whole run: a blip is retried, an outage costs one
// minute. No other failure is retried.
const installRetries = [20, 40];

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function check(name, body) {
  try {
    const note = body();
    results.push({ name, ok: true, note });
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
    results.push({ name, ok: false, note: (output || String(error.message)).split('\n').slice(0, 12).join('\n') });
  }
}

function project(name, tarballs, packageJson = {}) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, private: true, type: 'module', ...packageJson }));
  retry(() => run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', '--prefer-offline', ...tarballs], dir), installRetries, isNetworkFailure);
  return dir;
}

function writeTsconfig(dir, compilerOptions, include) {
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include }));
}

try {
  const packDir = join(work, 'pack');
  mkdirSync(packDir);
  // The prepack scripts only rebuild the workspace, which is already built.
  const packed = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packDir, ...PUBLISH_DIRS.map((dir) => `./${dir}`)], repoRoot));
  const tarballOf = new Map(packed.map(({ name, filename }) => [name, join(packDir, filename)]));
  const tarballs = ['@usejunior/docx-core', '@usejunior/docx-compare'].map((name) => tarballOf.get(name));

  check('Node consumer (types, skipLibCheck false, run)', () => {
    const dir = project('node-consumer', tarballs);
    writeFileSync(join(dir, 'main.ts'), [
      "import { buildDocxFromParts } from '@usejunior/docx-core';",
      "import { compareDocuments, comparisonErrorInfo } from '@usejunior/docx-compare';",
      "import { compareDocuments as compareViaNode } from '@usejunior/docx-compare/node';",
      "import { compareWithRevisionAttribution } from '@usejunior/docx-compare/markdoc';",
      "import { createRevisionIdState, formatDate, type RevisionIdState } from '@usejunior/docx-core/revisions';",
      "const idState: RevisionIdState = createRevisionIdState();",
      "if (formatDate(new Date(Date.UTC(2026, 0, 2))) !== '2026-01-02T00:00:00Z' || idState.nextId !== 1) throw new Error('revisions entry');",
      "const original: Buffer = await buildDocxFromParts({ bodyXml: '<w:p><w:r><w:t>The buyer is Alpha.</w:t></w:r></w:p>' });",
      "const revised: Buffer = await buildDocxFromParts({ bodyXml: '<w:p><w:r><w:t>The buyer is Beta.</w:t></w:r></w:p>' });",
      'const first = await compareDocuments(original, revised, { date: null });',
      'const second = await compareViaNode(original, revised, { date: null });',
      'const attributed = await compareWithRevisionAttribution(original, revised, { revisionAttributionRanges: [] });',
      'let code: string | undefined;',
      "try { await compareDocuments(Buffer.from('not a docx'), revised); } catch (error) { code = comparisonErrorInfo(error)?.code; }",
      "if (Buffer.compare(first.document, second.document) !== 0) throw new Error('entry points differ');",
      "if (first.stats.insertions !== 1 || attributed.engine !== 'tagged-tree' || code !== 'INPUT_NOT_ZIP') throw new Error('unexpected result');",
      "console.log('ok');",
    ].join('\n'));
    writeTsconfig(dir, {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      outDir: 'out', typeRoots: [typeRoots], types: ['node'], skipLibCheck: false,
    }, ['main.ts']);
    run(process.execPath, [tsc, '-p', '.'], dir);
    writeFileSync(join(dir, 'out', 'package.json'), '{"type":"module"}');
    return run(process.execPath, [join(dir, 'out', 'main.js')], dir).trim();
  });

  check('Browser types (no @types/node, skipLibCheck true)', () => {
    const dir = project('browser-types', tarballs);
    writeFileSync(join(dir, 'main.ts'), [
      "import { compareDocuments } from '@usejunior/docx-compare';",
      "import { formatDate, type RevisionContext } from '@usejunior/docx-core/revisions';",
      'export const stamp = (context: RevisionContext, when: Date) => `${context.author} ${formatDate(when)}`;',
      'export const compare = (a: Uint8Array, b: Uint8Array) => compareDocuments(a as never, b as never, { date: null });',
    ].join('\n'));
    writeTsconfig(dir, {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM'],
      strict: true, noEmit: true, types: [], skipLibCheck: true,
    }, ['main.ts']);
    run(process.execPath, [tsc, '-p', '.'], dir);
    return 'clean';
  });

  check('Browser runtime (esbuild bundle, no process or Buffer)', () => {
    const dir = project('browser-runtime', tarballs);
    writeFileSync(join(dir, 'entry.mjs'), "export { compareDocuments } from '@usejunior/docx-compare';\n");
    run(esbuild, ['entry.mjs', '--bundle', '--platform=browser', '--format=iife', '--global-name=DocxCompare', '--outfile=bundle.js', '--log-level=error'], dir);
    writeFileSync(join(dir, 'run.mjs'), [
      "import vm from 'node:vm';",
      "import { readFileSync } from 'node:fs';",
      "import { buildDocxFromParts } from '@usejunior/docx-core';",
      "const bytes = async (text) => Array.from(await buildDocxFromParts({ bodyXml: `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` }));",
      "const context = vm.createContext({ TextEncoder, TextDecoder, setTimeout, clearTimeout, queueMicrotask, console,",
      "  originalBytes: await bytes('The buyer is Alpha.'), revisedBytes: await bytes('The buyer is Beta.') });",
      'context.self = context; context.window = context;',
      "new vm.Script(readFileSync('bundle.js', 'utf8') + `;globalThis.done = DocxCompare.compareDocuments(",
      "  new Uint8Array(originalBytes), new Uint8Array(revisedBytes), { date: null }).then((r) => r.document.constructor.name + ' ' + r.stats.insertions);`).runInContext(context);",
      "if ('process' in context || 'Buffer' in context) throw new Error('sandbox leaks Node globals');",
      'console.log(await context.done);',
    ].join('\n'));
    const out = run(process.execPath, ['run.mjs'], dir).trim();
    if (out !== 'Uint8Array 1') throw new Error(`unexpected sandbox result: ${out}`);
    return out;
  });

  check('docx-markdoc sources against the tarballs', () => {
    const source = join(repoRoot, 'packages', 'docx-markdoc');
    const manifest = createRequire(import.meta.url)(join(source, 'package.json'));
    const dependencies = Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => !name.startsWith('@usejunior/')));
    const dir = project('docx-markdoc', tarballs, { dependencies });
    cpSync(join(source, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(source, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    cpSync(join(source, 'tsconfig.build.json'), join(dir, 'tsconfig.build.json'));
    run(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--noEmit', '--typeRoots', typeRoots, '--types', 'node'], dir);
    return 'clean';
  });

  check('Every entry of every published package (types, run)', () => {
    const dir = project('every-entry', [...tarballOf.values()]);
    const packages = [...tarballOf.keys()].map((name) =>
      entrySpecifiers(JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8'))));
    const entries = packages.flatMap((item) => item.entries);
    const wildcards = packages.flatMap((item) => item.wildcards);
    writeFileSync(join(dir, 'main.ts'), importEveryEntrySource(entries));
    writeTsconfig(dir, {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      typeRoots: [typeRoots], types: ['node'], skipLibCheck: false,
    }, ['main.ts']);
    run(process.execPath, [tsc, '-p', '.'], dir);
    run(process.execPath, ['main.js'], dir);
    return `${entries.length} entries of ${packages.length} packages${wildcards.length ? `; not imported: ${wildcards.join(', ')}` : ''}`;
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

for (const { name, ok, note } of results) {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? `: ${note}` : ''}\n`);
}
process.exitCode = results.every((result) => result.ok) ? 0 : 1;
