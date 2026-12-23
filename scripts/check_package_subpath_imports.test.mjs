import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, resolveSubpath, resolveTarget, normaliseExports, markdownFences } from './check_package_subpath_imports.mjs';

const CORE_EXPORTS = {
  '.': { types: './dist/index.d.ts', default: './dist/index.js' },
  './node': './dist/node.js',
  './dist/*': './dist/*',
  './internal/*': null,
};

// `core` has wildcard keys, so every fixture lists them as known gaps unless it says otherwise.
const wildcardGaps = (map) => Object.entries(map).filter(([key]) => key.includes('*')).map(([key, target]) => ({ package: 'core', gap: 'wildcard-export', key, target }));

function fixture(files, { coreExports = CORE_EXPORTS, gaps = wildcardGaps(coreExports) } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subpath-imports-'));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  write('package.json', '{"name":"root","private":true}');
  write('packages/core/package.json', JSON.stringify({ name: '@usejunior/core', exports: coreExports }));
  write('packages/loose/package.json', JSON.stringify({ name: '@usejunior/loose', private: true, main: 'dist/index.js' }));
  write('packages/loose-dir/package.json', JSON.stringify({ name: '@usejunior/other-name', private: true, exports: { '.': './i.js' } }));
  write('scripts/package-surface-gaps.json', JSON.stringify({ entries: gaps }));
  write('packages/core/src/index.ts', 'export const x = 1;\n');
  for (const [rel, body] of Object.entries(files)) write(rel, body);
  return root;
}

const PUBLISHED = ['packages/core'];

function check(root, { args = [], publishDirs = PUBLISHED } = {}) {
  const out = [];
  const err = [];
  const code = run(['--root', root, ...args], { log: (s) => out.push(s), error: (s) => err.push(s), publishDirs });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('a clean tree passes', () => {
  const r = check(fixture({}));
  assert.equal(r.code, 0);
  assert.match(r.out, /0 subpath imports/);
});

test('a made-up subpath fails with file, line, specifier and the available keys', () => {
  const r = check(fixture({ 'packages/loose/src/a.ts': "// header\nimport { x } from '@usejunior/core/nope';\n" }));
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/loose\/src\/a\.ts:2: @usejunior\/core\/nope: no "exports" key matches; available keys of @usejunior\/core: \., \.\/node, \.\/dist\/\*, \.\/internal\/\*/);
});

test('an exact key passes', () => {
  const r = check(fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/node';\n" }));
  assert.equal(r.code, 0);
  assert.match(r.out, /1 exact, 0 wildcard-only/);
});

test('a wildcard-only import fails, even where the wildcard key is a known gap', () => {
  const r = check(fixture({ 'packages/loose/src/a.ts': "import { x } from '@usejunior/core/dist/foo/bar.js';\n" }));
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/loose\/src\/a\.ts:1: @usejunior\/core\/dist\/foo\/bar\.js: matches only the wildcard key "\.\/dist\/\*"/);
  assert.match(r.out, /0 exact, 1 wildcard-only/);
});

test('a manifest gap fails unless it is listed, and a listed gap that is gone fails too', () => {
  const plain = { '.': './i.js' };
  const wildcard = { package: 'core', gap: 'wildcard-export', key: './dist/*', target: './dist/*', removedBy: 'step 2' };
  const withWildcard = { ...plain, './dist/*': './dist/*' };
  const unlisted = check(fixture({}, { coreExports: withWildcard, gaps: [] }));
  assert.equal(unlisted.code, 1);
  assert.match(unlisted.err, /packages\/core\/package\.json: wildcard-export "\.\/dist\/\*": "\.\/dist\/\*": not a known gap/);
  assert.equal(check(fixture({}, { coreExports: withWildcard, gaps: [wildcard] })).code, 0);
  const stale = check(fixture({}, { coreExports: plain, gaps: [wildcard] }));
  assert.equal(stale.code, 1);
  assert.match(stale.err, /wildcard-export "\.\/dist\/\*": "\.\/dist\/\*": no longer exists; delete its entry/);
  // A second wildcard key is its own gap.
  assert.equal(check(fixture({}, { coreExports: { ...withWildcard, './src/*': './src/*' }, gaps: [wildcard] })).code, 1);
});

test('a wildcard key pointed at another target is a new gap, and its old entry is stale', () => {
  const entry = { package: 'core', gap: 'wildcard-export', key: './dist/*', target: './dist/*' };
  for (const target of ['./*', { import: './dist/*', default: './*' }]) {
    const r = check(fixture({}, { coreExports: { '.': './i.js', './dist/*': target }, gaps: [entry] }));
    assert.equal(r.code, 1);
    assert.ok(r.err.includes(`wildcard-export "./dist/*": ${JSON.stringify(target)}: not a known gap`), r.err);
    assert.match(r.err, /wildcard-export "\.\/dist\/\*": "\.\/dist\/\*": no longer exists/);
  }
});

test('a duplicate gap entry is a configuration error, whatever its removedBy says', () => {
  const [entry] = wildcardGaps(CORE_EXPORTS);
  const r = check(fixture({}, { gaps: [...wildcardGaps(CORE_EXPORTS), { ...entry, removedBy: 'step 9' }] }));
  assert.equal(r.code, 2);
  assert.match(r.err, /package-surface-gaps\.json: duplicate entry: packages\/core\/package\.json: wildcard-export/);
});

test('a published package needs an exports map; an unpublished one must be private', () => {
  const published = check(fixture({}), { publishDirs: ['packages/core', 'packages/loose'] });
  assert.equal(published.code, 1);
  assert.match(published.err, /packages\/loose\/package\.json: no-exports-map: not a known gap/);

  const neither = check(fixture({}), { publishDirs: [] });
  assert.equal(neither.code, 1);
  assert.match(neither.err, /packages\/core\/package\.json: unpublished-not-private: not a known gap/);
  assert.doesNotMatch(neither.err, /loose/);
});

test('a package without "exports" is informational, not a failure', () => {
  const r = check(fixture({ 'packages/core/src/a.ts': "import '@usejunior/loose/dist/anything.js';\n" }));
  assert.equal(r.code, 0);
  assert.match(r.out, /1 into packages without "exports" \(informational\)/);
});

test('import type, dynamic import, vi.mock and Markdown fences are seen', () => {
  const r = check(fixture({
    'packages/loose/src/a.test.ts': [
      "import type { T } from '@usejunior/core/nope-type';",
      "const m = await import('@usejunior/core/nope-dynamic');",
      "vi.mock('@usejunior/core/nope-mock', () => ({}));",
      '',
    ].join('\n'),
    'docs/guide.md': "# Guide\n\n```ts\nimport { x } from '@usejunior/core/nope-doc';\n```\n",
  }));
  assert.equal(r.code, 1);
  assert.match(r.err, /a\.test\.ts:1: @usejunior\/core\/nope-type:/);
  assert.match(r.err, /a\.test\.ts:2: @usejunior\/core\/nope-dynamic:/);
  assert.match(r.err, /a\.test\.ts:3: @usejunior\/core\/nope-mock:/);
  assert.match(r.err, /docs\/guide\.md:4: @usejunior\/core\/nope-doc:/);
});

test('a null target blocks the subpath', () => {
  const r = check(fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/internal/x.js';\n" }));
  assert.equal(r.code, 1);
  assert.match(r.err, /a\.ts:1: @usejunior\/core\/internal\/x\.js: key "\.\/internal\/\*" has no target for import/);
});

test('usage and configuration errors exit 2', () => {
  assert.equal(check(fixture({}), { args: ['--bogus'] }).code, 2);
  assert.equal(check(fixture({}, { coreExports: { '.': './a.js', import: './b.js' } })).code, 2);
});

test('resolution follows Node: exact key first, then the longest pattern prefix', () => {
  const map = normaliseExports({ './a/*': './x/*', './a/b/*': './y/*', './a/b/c': null });
  assert.deepEqual(resolveSubpath(map, './a/b/z'), { status: 'wildcard', key: './a/b/*' });
  assert.deepEqual(resolveSubpath(map, './a/q'), { status: 'wildcard', key: './a/*' });
  assert.deepEqual(resolveSubpath(map, './a/b/c'), { status: 'blocked', key: './a/b/c' });
  assert.deepEqual(resolveSubpath(normaliseExports('./i.js'), './x'), { status: 'missing' });
  assert.deepEqual(resolveSubpath(normaliseExports({ node: null, default: null }), '.'), { status: 'blocked', key: '.' });
});

test('a wildcard capture must be non-empty, and keys ending in / are not patterns', () => {
  const map = normaliseExports({ './dist/*': './dist/*', './x/*.js': './x/*.js', './old/': './old/' });
  assert.deepEqual(resolveSubpath(map, './dist/'), { status: 'missing' });
  assert.deepEqual(resolveSubpath(map, './x/.js'), { status: 'missing' });
  assert.deepEqual(resolveSubpath(map, './x/a.js'), { status: 'wildcard', key: './x/*.js' });
  assert.deepEqual(resolveSubpath(map, './old/a.js'), { status: 'missing' });
  assert.deepEqual(resolveSubpath(map, './old/'), { status: 'missing' });
  // A pattern key ending in / is still a pattern.
  assert.deepEqual(resolveSubpath(normaliseExports({ './x/*/': './x/*/' }), './x/a/'), { status: 'wildcard', key: './x/*/' });
  const r = check(fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/dist/';\n" }));
  assert.equal(r.code, 1);
  assert.match(r.err, /a\.ts:1: @usejunior\/core\/dist\/: no "exports" key matches/);
});

test('targets resolve per Node: condition order, import versus require, arrays, invalid targets', () => {
  const esm = ['node', 'import', 'default'];
  const cjs = ['node', 'require', 'default'];
  // Manifest order decides: `default` before `import` wins even for ESM.
  assert.equal(resolveTarget({ default: './d.js', import: null }, undefined, esm), './d.js');
  assert.equal(resolveTarget({ import: './m.js' }, undefined, esm), './m.js');
  assert.equal(resolveTarget({ import: './m.js' }, undefined, cjs), undefined);
  assert.equal(resolveTarget({ browser: './b.js' }, undefined, esm), undefined);
  assert.equal(resolveTarget(['../bad.js', './good.js'], undefined, esm), './good.js');
  assert.deepEqual(resolveTarget('./a/*', '../../x', esm), { invalid: 'match "../../x" has an invalid segment' });
  assert.deepEqual(resolveTarget('./a/*', 'node_modules/x', esm), { invalid: 'match "node_modules/x" has an invalid segment' });
  assert.deepEqual(resolveTarget('./a/../b.js', undefined, esm), { invalid: 'target "./a/../b.js" has an invalid segment' });
  assert.deepEqual(resolveTarget('dist/a.js', undefined, esm), { invalid: 'target "dist/a.js" does not start with "./"' });
  const root = fixture({
    'packages/loose/src/a.ts': "import '@usejunior/core/esm-only';\nconst c = require('@usejunior/core/esm-only');\n",
  }, { coreExports: { '.': './i.js', './esm-only': { import: './m.js' } } });
  const r = check(root);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.err, /a\.ts:1:/);
  assert.match(r.err, /a\.ts:2: @usejunior\/core\/esm-only: key "\.\/esm-only" has no target for require/);
  const bad = check(fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/p/x';\n" }, { coreExports: { '.': './i.js', './p/*': '../*' } }));
  assert.equal(bad.code, 1);
  assert.match(bad.err, /key "\.\/p\/\*": target "\.\.\/x" does not start with "\.\/"/);
});

test('every source file inside a package is scanned, not only src/', () => {
  const r = check(fixture({ 'packages/loose/benchmarks/run.mjs': "import '@usejunior/core/nope';\n" }));
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/loose\/benchmarks\/run\.mjs:1: @usejunior\/core\/nope/);
});

test('a Markdown fence marked subpath-check-ignore is skipped', () => {
  const md = "```ts subpath-check-ignore\nimport '@usejunior/core/old';\n```\n\n```ts\nimport '@usejunior/core/node';\n```\n";
  assert.equal(markdownFences(md).length, 1);
  const r = check(fixture({ 'docs/old.md': md }));
  assert.equal(r.code, 0);
  assert.match(r.out, /1 exact/);
});

test('the wildcard match itself is validated, even when the target has no *', () => {
  const map = normaliseExports({ './p/*': './fixed.js' });
  assert.deepEqual(resolveSubpath(map, './p/a'), { status: 'wildcard', key: './p/*' });
  assert.equal(resolveSubpath(map, './p/../x').status, 'invalid');
  assert.equal(resolveSubpath(map, './p/node_modules/x').status, 'invalid');
  assert.equal(resolveSubpath(map, './p/a/./b').status, 'invalid');
});

test('docx-compare, docx-mcp and docx-markdoc import revision-entry names from the entry, not the root', () => {
  const entry = "export { formatDate, OTHER } from './emit.js';\nexport type { RevisionContext } from './emit.js';\n";
  const files = {
    'packages/docx-core/src/revisions/entry.ts': entry,
    'packages/docx-compare/src/a.ts': "import { DocxArchive, formatDate as fd } from '@usejunior/docx-core';\n",
    'packages/docx-mcp/src/b.ts': "import {\n  parseXml,\n  type RevisionContext,\n} from '@usejunior/docx-core/node';\nexport { OTHER } from '@usejunior/docx-core';\n",
    'packages/docx-mcp/src/ok.ts': "import { formatDate } from '@usejunior/docx-core/revisions';\nimport * as core from '@usejunior/docx-core';\n",
    'packages/docx-markdoc/src/c.ts': "import { formatDate } from '@usejunior/docx-core';\n",
    'packages/odf-core/src/d.ts': "import { formatDate } from '@usejunior/docx-core';\n",
  };
  const r = check(fixture(files));
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/docx-compare\/src\/a\.ts:1: @usejunior\/docx-core: import formatDate from '@usejunior\/docx-core\/revisions' instead/);
  assert.match(r.err, /packages\/docx-mcp\/src\/b\.ts:1: @usejunior\/docx-core\/node: import RevisionContext from/);
  assert.match(r.err, /packages\/docx-mcp\/src\/b\.ts:5: @usejunior\/docx-core: import OTHER from/);
  assert.match(r.err, /packages\/docx-markdoc\/src\/c\.ts:1: @usejunior\/docx-core: import formatDate from/);
  assert.doesNotMatch(r.err, /ok\.ts|odf-core/);
  assert.match(r.out, /4 failing/);
});

test('the revision-name rule fails loudly when it cannot read the entry', () => {
  const violation = { 'packages/docx-compare/src/a.ts': "import { formatDate } from '@usejunior/docx-core';\n" };
  const entryPath = 'packages/docx-core/src/revisions/entry.ts';
  const manifest = { 'packages/docx-core/package.json': JSON.stringify({ name: '@usejunior/docx-core', exports: { '.': './dist/index.js', './revisions': './dist/revisions/entry.js' } }) };

  // Declared in the manifest, but the entry's source is not where the script looks.
  const missing = check(fixture({ ...violation, ...manifest }));
  assert.equal(missing.code, 2);
  assert.match(missing.err, /declares "\.\/revisions" but packages\/docx-core\/src\/revisions\/entry\.ts does not exist/);

  // Export forms the reader cannot turn into names.
  for (const [body, what] of [
    ["export * from './emit.js';\n", /entry\.ts:1: an "export \*" statement/],
    ["export { formatDate } from './emit.js';\nexport * as emit from './emit.js';\n", /entry\.ts:2: an "export \*" statement/],
    ["export { formatDate } from './emit.js';\nexport const LOCAL = 1;\n", /entry\.ts:2: an exported declaration/],
    ["export { formatDate } from './emit.js';\nexport default 1;\n", /entry\.ts:2: a default export/],
    ["import './emit.js';\n", /exports no names/],
    ["<<<<<<< ours\nexport { OTHER } from './emit.js';\n=======\nexport { formatDate } from './emit.js';\n>>>>>>> theirs\n", /entry\.ts:1: syntax error/],
    ["export { formatDate, } from './emit.js';\nexport { OTHER from './emit.js';\n", /entry\.ts:2: syntax error/],
  ]) {
    const r = check(fixture({ ...violation, ...manifest, [entryPath]: body }));
    assert.equal(r.code, 2, body);
    assert.match(r.err, what);
  }

  // A tree with no revisions entry at all is not checked for the rule.
  assert.equal(check(fixture(violation)).code, 0);
});

test('the repository entry yields the names the docx-core entry test pins', async () => {
  const ts = (await import('typescript')).default;
  const { revisionEntryNames } = await import('./check_package_subpath_imports.mjs');
  // fileURLToPath, not URL.pathname: the latter stays percent-encoded, so a
  // checkout path with a space would not be found.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const names = revisionEntryNames(ts, root);
  assert.ok(names, 'no revisions entry found: if it moved, update REVISION_ENTRY in the script');
  assert.ok(names.size >= 36, `read ${names.size} names`);
  for (const name of ['formatDate', 'createRevisionContext', 'createPropertyChangeRecord', 'RevisionContext']) assert.ok(names.has(name), name);
});

test('an array entry with no matching condition falls through; only null blocks', () => {
  const root = fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/x';\n" },
    { coreExports: { '.': './i.js', './x': { node: [{ browser: './b.js' }], default: './index.js' } } });
  assert.equal(check(root).code, 0);
  const blocked = fixture({ 'packages/loose/src/a.ts': "import '@usejunior/core/x';\n" },
    { coreExports: { '.': './i.js', './x': { node: [{ browser: './b.js' }, null], default: './index.js' } } });
  assert.equal(check(blocked).code, 1);
});

const TESTING = '@usejunior/docx-core/testing';
const LOAD = `import { x } from '${TESTING}';\n`;
const BUILD_CONFIG = JSON.stringify({ include: ['src/**/*'], exclude: ['src/**/*.test.ts', 'src/testing/**/*', 'src/integration/**/*', 'src/benchmark/**/*'] });

/** A tree whose docx-core has the unpublished `./testing` entry, and whose packages build what BUILD_CONFIG says. */
function unpublishedEntryCheck(files) {
  return check(fixture({
    'packages/docx-core/package.json': JSON.stringify({
      name: '@usejunior/docx-core',
      private: true,
      exports: { '.': './dist/index.js', './testing': './dist/testing/entry.js' },
    }),
    'packages/docx-core/tsconfig.build.json': BUILD_CONFIG,
    'packages/loose/tsconfig.build.json': BUILD_CONFIG,
    ...files,
  }));
}

/** Every one of `files` is refused, and nothing else is. */
function assertRefused(files) {
  const r = unpublishedEntryCheck(files);
  assert.equal(r.code, 1);
  for (const file of Object.keys(files)) assert.ok(r.err.includes(`${file}:`), `${file} was not refused:\n${r.err}`);
  assert.equal(r.err.match(/this entry is left out of the published package/g).length, Object.keys(files).length, r.err);
}

test('only code that is not shipped may import an entry that is left out of the tarball', () => {
  const allowed = unpublishedEntryCheck({
    'packages/loose/src/a.test.ts': LOAD,
    'packages/loose/src/testing/fixture.ts': LOAD,
    'packages/loose/src/integration/fixture.ts': LOAD,
    'packages/loose/src/benchmark/runner.ts': LOAD,
    'packages/loose/benchmarks/run.mjs': LOAD,
    'packages/loose/scripts/check.mjs': LOAD,
    'packages/loose/test-primitives/x.ts': LOAD,
    'packages/loose/vitest.config.ts': `export default { alias: { '${TESTING}': 'src/testing/entry.ts' } };\n`,
    'scripts/oracle.mjs': `await import('${TESTING}');\n`,
  });
  assert.equal(allowed.code, 0, allowed.err);
  assert.match(allowed.out, /8 exact/);
  assertRefused({
    'packages/loose/src/a.ts': LOAD,
    'packages/loose/src/b.ts': `export type T = import('${TESTING}').T;\n`,
    'packages/docx-core/src/index.ts': `export {\n  x,\n} from '${TESTING}';\n`,
    'packages/loose/bin/benchmark/x.js': LOAD,
    'site/src/page.ts': LOAD,
    'site/tests/x.test.ts': LOAD,
    'examples/run.mts': LOAD,
    'packages/loose/README.md': `\`\`\`ts\n${LOAD}\`\`\`\n`,
    'docs/guide.md': `\`\`\`ts\n${LOAD}\`\`\`\n`,
  });
});

test('a file under src/ that the package builds is refused, whatever its folder or name', () => {
  assertRefused({
    'packages/docx-core/src/fixtures/pr-probe.ts': `export { buildDocxFromParts } from '${TESTING}';\n`,
    'packages/loose/src/__fixtures__/x.ts': LOAD,
    'packages/loose/src/tests/x.ts': LOAD,
    'packages/loose/src/foo-test-helpers.ts': LOAD,
    'packages/loose/src/tools/integration/x.ts': LOAD,
  });
  // The build config decides: without the exclusion, testing/ ships too.
  const r = unpublishedEntryCheck({
    'packages/loose/tsconfig.build.json': JSON.stringify({ include: ['src/**/*'], exclude: ['src/**/*.test.ts'] }),
    'packages/loose/src/testing/fixture.ts': LOAD,
    'packages/loose/src/a.test.ts': LOAD,
  });
  assert.equal(r.code, 1);
  assert.match(r.err, /src\/testing\/fixture\.ts:1/);
  assert.doesNotMatch(r.err, /a\.test\.ts/);
});

test('a file that the build compiles because a built file imports it is refused, even from an excluded folder', () => {
  const probe = 'packages/loose/src/benchmark/pr-probe.ts';
  const helper = 'packages/loose/src/testing/helper.ts';
  const files = {
    [probe]: `export { buildDocxFromParts } from '${TESTING}';\n`,
    [helper]: LOAD,
    'packages/loose/src/benchmark/runner.ts': LOAD,
    'packages/loose/src/a.test.ts': `import './benchmark/runner.js';\n${LOAD}`,
  };
  assert.equal(unpublishedEntryCheck(files).code, 0);
  // Reached directly and through another excluded file; a type import is compiled too.
  const r = unpublishedEntryCheck({
    ...files,
    'packages/loose/src/pr-root.ts': "export * from './benchmark/pr-probe.js';\nexport type T = import('./testing/link.js').T;\n",
    'packages/loose/src/testing/link.ts': "export type { T } from './helper.js';\n",
  });
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`${probe}:1`), r.err);
  assert.ok(r.err.includes(`${helper}:1`), r.err);
  assert.match(r.out, /2 failing/);
});

test('a package without a build config may import the entry from src/ only in test files', () => {
  const files = { 'packages/loose-dir/src/a.test.ts': LOAD, 'packages/loose-dir/src/testing/x.ts': LOAD };
  const r = unpublishedEntryCheck(files);
  assert.equal(r.code, 1);
  assert.match(r.err, /src\/testing\/x\.ts:1/);
  assert.doesNotMatch(r.err, /a\.test\.ts/);
});

test('shipped code may not hold the specifier in a string either, but a comment may name it', () => {
  assertRefused({
    'packages/loose/src/a.ts': `const entry = '${TESTING}';\nawait import(entry);\n`,
    'packages/loose/src/b.ts': `const entry = \`${TESTING}\`;\nawait import(entry);\n`,
    'packages/loose/src/c.ts': "await import('@usejunior/docx-core' + '/testing');\n",
    'packages/loose/src/d.ts': "const entry = '@usejunior/docx-core/\\x74esting';\nawait import(entry);\n",
    'packages/loose/src/e.ts': "const entry = `@usejunior/docx-core/\\u0074esting`;\nawait import(entry);\n",
  });
  const comment = unpublishedEntryCheck({
    'packages/loose/src/a.ts': `// See '${TESTING}'.\n/** import('${TESTING}') */\nexport const x = 'about ${TESTING}';\n`,
  });
  assert.equal(comment.code, 0, comment.err);
});

test('a file that a manifest names is shipped, wherever it is', () => {
  const r = unpublishedEntryCheck({
    'packages/tool/package.json': JSON.stringify({ name: '@usejunior/tool', private: true, bin: './scripts/cli.mjs' }),
    'packages/tool/scripts/cli.mjs': LOAD,
    'packages/tool/scripts/other.mjs': LOAD,
  });
  assert.equal(r.code, 1);
  assert.match(r.err, /scripts\/cli\.mjs:1/);
  assert.doesNotMatch(r.err, /other\.mjs/);
});
