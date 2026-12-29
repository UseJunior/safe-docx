#!/usr/bin/env node
/**
 * Consumer builds against the packed tarballs (production-hardening plan
 * Gate 7, OpenSpec task 4.5). Workspace builds resolve sibling packages from
 * source, so they cannot show what a published package gets wrong: a file
 * missing from `files`, an export-map path that does not exist, declarations
 * that need types the consumer lacks. This packs every published package
 * (PUBLISH_DIRS in scripts/check-release-isolation.mjs) as npm would publish
 * it, installs the tarballs into fresh projects, and checks nine things.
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
 *      is named in the result, not imported, and an entry listed in
 *      scripts/lib/unpublished-entries.mjs is left to the next check.
 *   6. Test support is not published: no tarball holds a test file or a file
 *      under a test-support directory (testSupportFiles), and each unpublished
 *      entry is in its package's `exports` but fails to import and to
 *      type-check.
 *   7. `@usejunior/safe-docx/compare` stands on its own: in a project that
 *      installs only safe-docx, with docx-mcp left out, it type-checks,
 *      compares, and throws errors that are instances of docx-compare's own
 *      `ComparisonError`. docx-compare can only come from safe-docx's own
 *      dependency there. check:api-report covers its names.
 *   8. `@usejunior/safe-docx/edit` in the same kind of project: the example in
 *      the safe-docx README type-checks, runs, and its result reads back
 *      through Accept All and Reject All.
 *   9. No tarball holds a TypeScript build cache, a `.map` file, or a file
 *      that ends with a sourceMappingURL comment (buildLeftovers).
 *
 * Needs the workspace built (`npm run build`) and network access for the
 * tarballs' third-party dependencies.
 *
 *   node packages/docx-compare/scripts/check-packed-consumers.mjs
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocxFromParts } from '@usejunior/docx-core/testing';
import { PUBLISH_DIRS } from '../../../scripts/check-release-isolation.mjs';
import { UNPUBLISHED_ENTRIES } from '../../../scripts/lib/unpublished-entries.mjs';
import {
  INSTALL_ARGS, buildLeftovers, entrySpecifiers, importEveryEntrySource, importUnpublishedEntrySource, isNetworkFailure, retry, testSupportFiles,
} from './packed-entries.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
const esbuild = join(repoRoot, 'node_modules', '.bin', 'esbuild');
const typeRoots = join(repoRoot, 'node_modules', '@types');
const work = mkdtempSync(join(tmpdir(), 'docx-compare-packed-'));
const results = [];
const letter = (party) => buildDocxFromParts({ bodyXml: `<w:p><w:r><w:t>The buyer is ${party}.</w:t></w:r></w:p>` });
// Another author's change with the first id that an unseeded edit would take.
const reviewed = await buildDocxFromParts({
  bodyXml: '<w:p><w:r><w:t>Pay in 30 days.</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Kept.</w:t></w:r><w:ins w:id="1" w:author="Other"><w:r><w:t> Theirs.</w:t></w:r></w:ins></w:p>',
});
const inputs = { 'original.docx': await letter('Alpha'), 'revised.docx': await letter('Beta') };
// Seconds to wait before retrying an npm install that failed on the network or
// the registry, for the whole run: a blip is retried, an outage costs one
// minute. No other failure is retried.
const installRetries = [20, 40];

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Write the two input documents, which a consumer of the packages would bring along. */
function writeInputs(dir) {
  for (const [file, bytes] of Object.entries(inputs)) writeFileSync(join(dir, file), bytes);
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
  retry(() => run('npm', [...INSTALL_ARGS, ...tarballs], dir), installRetries, isNetworkFailure);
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
    writeInputs(dir);
    writeFileSync(join(dir, 'main.ts'), [
      "import { readFileSync } from 'node:fs';",
      "import { DocxArchive } from '@usejunior/docx-core';",
      "import { compareDocuments, comparisonErrorInfo } from '@usejunior/docx-compare';",
      "import { compareDocuments as compareViaNode } from '@usejunior/docx-compare/node';",
      "import { compareWithRevisionAttribution } from '@usejunior/docx-compare/markdoc';",
      "import { createRevisionIdState, formatDate, type RevisionIdState } from '@usejunior/docx-core/revisions';",
      "const idState: RevisionIdState = createRevisionIdState();",
      "if (formatDate(new Date(Date.UTC(2026, 0, 2))) !== '2026-01-02T00:00:00Z' || idState.nextId !== 1) throw new Error('revisions entry');",
      "const original: Buffer = readFileSync('original.docx');",
      "const revised: Buffer = readFileSync('revised.docx');",
      "if (!(await (await DocxArchive.load(original)).getDocumentXml()).includes('Alpha')) throw new Error('docx-core root entry');",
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
    writeInputs(dir);
    writeFileSync(join(dir, 'entry.mjs'), "export { compareDocuments } from '@usejunior/docx-compare';\n");
    run(esbuild, ['entry.mjs', '--bundle', '--platform=browser', '--format=iife', '--global-name=DocxCompare', '--outfile=bundle.js', '--log-level=error'], dir);
    writeFileSync(join(dir, 'run.mjs'), [
      "import vm from 'node:vm';",
      "import { readFileSync } from 'node:fs';",
      "const bytes = (file) => Array.from(readFileSync(file));",
      "const context = vm.createContext({ TextEncoder, TextDecoder, setTimeout, clearTimeout, queueMicrotask, console,",
      "  originalBytes: bytes('original.docx'), revisedBytes: bytes('revised.docx') });",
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

  const installedManifest = (dir, name) => JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8'));

  check('Every entry of every published package (types, run)', () => {
    const dir = project('every-entry', [...tarballOf.values()]);
    const copies = run('npm', ['ls', '@usejunior/docx-compare', '--all', '--parseable'], dir).trim().split('\n');
    if (copies.length !== 1) throw new Error(`docx-compare is installed ${copies.length} times:\n${copies.join('\n')}`);
    const packages = [...tarballOf.keys()].map((name) => entrySpecifiers(installedManifest(dir, name)));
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

  /** A project that installs only safe-docx, with docx-mcp left out, type-checks and runs main.ts. */
  const safeDocxAlone = (name, mainSource, files = {}) => {
    const emptyMcp = join(work, 'empty-docx-mcp');
    mkdirSync(emptyMcp, { recursive: true });
    writeFileSync(join(emptyMcp, 'package.json'), JSON.stringify({ name: '@usejunior/docx-mcp', version: '0.0.0' }));
    const dir = project(name, [tarballOf.get('@usejunior/safe-docx')], {
      overrides: {
        '@usejunior/docx-mcp': `file:${emptyMcp}`,
        ...Object.fromEntries(['@usejunior/docx-core', '@usejunior/docx-compare'].map((dependency) => [dependency, `file:${tarballOf.get(dependency)}`])),
      },
    });
    // The empty package only satisfies the install; without it, any import of docx-mcp fails.
    rmSync(join(dir, 'node_modules', '@usejunior', 'docx-mcp'), { recursive: true });
    writeInputs(dir);
    for (const [file, bytes] of Object.entries(files)) writeFileSync(join(dir, file), bytes);
    writeFileSync(join(dir, 'main.ts'), mainSource);
    writeTsconfig(dir, {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      typeRoots: [typeRoots], types: ['node'], skipLibCheck: false,
    }, ['main.ts']);
    run(process.execPath, [tsc, '-p', '.'], dir);
    run(process.execPath, ['main.js'], dir);
    return dir;
  };

  check('@usejunior/safe-docx/compare without docx-mcp (types, run)', () => {
    safeDocxAlone('safe-docx-compare', [
      "import { readFileSync } from 'node:fs';",
      "import { ComparisonError as InnerError } from '@usejunior/docx-compare';",
      "import { ComparisonError, compareDocuments, comparisonErrorInfo, type CompareResult } from '@usejunior/safe-docx/compare';",
      "const revised = readFileSync('revised.docx');",
      "const { stats }: CompareResult = await compareDocuments(readFileSync('original.docx'), revised, { date: null });",
      'let caught: unknown;',
      "try { await compareDocuments(Buffer.from('not a docx'), revised); } catch (error) { caught = error; }",
      "if (stats.insertions !== 1 || comparisonErrorInfo(caught)?.code !== 'INPUT_NOT_ZIP') throw new Error('unexpected result');",
      "if (!(caught instanceof ComparisonError && caught instanceof InnerError)) throw new Error('ComparisonError is not one class');",
    ].join('\n'));
    return 'ok';
  });

  check('@usejunior/safe-docx/edit without docx-mcp (types, run the README example)', () => {
    const readme = readFileSync(join(repoRoot, 'packages', 'safe-docx', 'README.md'), 'utf8');
    const example = /```js\n((?:(?!```)[\s\S])*from '@usejunior\/safe-docx\/edit';[\s\S]*?)```/u.exec(readme)?.[1];
    if (!example) throw new Error('the safe-docx README has no example that imports @usejunior/safe-docx/edit');
    safeDocxAlone('safe-docx-edit', `${example}
import type { CheckedEdit, RevisionContext } from '@usejunior/safe-docx/edit';
const typed: [CheckedEdit<void>['doc'], RevisionContext] = [doc, tracking];
const edited = await DocxDocument.load(await readFile('contract-edited.docx'));
const texts = async (view: 'acceptChanges' | 'rejectChanges') => {
  const copy = edited.fork();
  await copy[view]();
  copy.insertParagraphBookmarks('check');
  return copy.readParagraphs().paragraphs.map(({ text }) => text).join('|');
};
const xml = (await edited.getRevisionStoryClones())[0]!.doc;
const all = (name: string) => Array.from(xml.getElementsByTagName(name));
const ids = [...all('w:ins'), ...all('w:del')].map((change) => change.getAttribute('w:id'));
if (typed.length !== 2 || ids.length !== 3 || new Set(ids).size !== 3) throw new Error('change ids: ' + ids.join());
if (all('w:bookmarkStart').length !== 0) throw new Error('paragraph ids were saved');
const result = [await texts('rejectChanges'), await texts('acceptChanges')].join(' -> ');
if (result !== 'Pay in 30 days.|Kept. -> Pay in 45 days.|Kept. Theirs.') throw new Error('unexpected result: ' + result);
`, { 'contract.docx': reviewed });
    return 'ok';
  });

  check('Test support is not published', () => {
    const shipped = packed.flatMap(({ name, files }) => testSupportFiles(files.map((file) => file.path)).map((file) => `${name}: ${file}`));
    if (shipped.length) throw new Error(`test support in a tarball:\n${shipped.join('\n')}`);
    const dir = project('unpublished-entries', tarballs);
    writeTsconfig(dir, {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, types: [], skipLibCheck: true,
    }, ['main.ts']);
    return UNPUBLISHED_ENTRIES.map(({ package: name, entry }) => {
      const target = installedManifest(dir, name).exports?.[entry]?.default;
      if (!target) throw new Error(`${name} has no "${entry}" entry; delete it from scripts/lib/unpublished-entries.mjs`);
      const specifier = name + entry.slice(1);
      writeFileSync(join(dir, 'main.ts'), `import * as entry from '${specifier}';\nexport default entry;\n`);
      const types = spawnSync(process.execPath, [tsc, '-p', '.'], { cwd: dir, encoding: 'utf8' });
      if (types.status === 0 || !types.stdout.includes(`TS2307: Cannot find module '${specifier}'`)) {
        throw new Error(`${specifier} should not type-check from the published package:\n${types.stdout || 'no error'}`);
      }
      writeFileSync(join(dir, 'run.mjs'), importUnpublishedEntrySource(specifier, target));
      return `${specifier}: ${run(process.execPath, ['run.mjs'], dir).trim()}`;
    }).join('\n');
  });

  check('Build leftovers are not published', () => {
    const dir = join(work, 'unpacked');
    const leftovers = packed.flatMap(({ name, files }) => {
      const unpacked = join(dir, name);
      mkdirSync(unpacked, { recursive: true });
      run('tar', ['-xzf', tarballOf.get(name), '-C', unpacked], work);
      return buildLeftovers(files.map((file) => file.path), (file) => readFileSync(join(unpacked, 'package', file), 'utf8'))
        .map((file) => `${name}: ${file}`);
    });
    if (leftovers.length) throw new Error(`build leftovers in a tarball:\n${leftovers.join('\n')}`);
    return `${packed.length} tarballs`;
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

for (const { name, ok, note } of results) {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? `: ${note}` : ''}\n`);
}
process.exitCode = results.every((result) => result.ok) ? 0 : 1;
