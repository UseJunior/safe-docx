import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, mayImportUnpublishedEntry, resolveSubpath, resolveTarget, normaliseExports, markdownFences } from './check_package_subpath_imports.mjs';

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

test('only test code may import an entry that is left out of the tarball', () => {
  const manifest = JSON.stringify({
    name: '@usejunior/docx-core',
    private: true,
    exports: { '.': './dist/index.js', './testing': './dist/testing/entry.js' },
  });
  const load = "import { x } from '@usejunior/docx-core/testing';\n";
  const tree = (files) => check(fixture({ 'packages/docx-core/package.json': manifest, ...files }));
  const allowed = tree({
    'packages/loose/src/a.test.ts': load,
    'packages/loose/src/testing/fixture.ts': load,
    'packages/loose/src/integration/fixture.ts': load,
    'packages/loose/benchmarks/run.mjs': load,
    'packages/loose/scripts/check.mjs': load,
    'scripts/oracle.mjs': "await import('@usejunior/docx-core/testing');\n",
  });
  assert.equal(allowed.code, 0, allowed.err);
  assert.match(allowed.out, /6 exact/);
  const refused = {
    'packages/loose/src/a.ts': load,
    'packages/loose/src/b.ts': "export type T = import('@usejunior/docx-core/testing').T;\n",
    'packages/docx-core/src/index.ts': "export * from '@usejunior/docx-core/testing';\n",
    'site/src/page.ts': load,
    'examples/run.mts': load,
    'examples/run.test.ts': load,
    'packages/loose/README.md': `\`\`\`ts\n${load}\`\`\`\n`,
    'docs/guide.md': `\`\`\`ts\n${load}\`\`\`\n`,
  };
  const r = tree(refused);
  assert.equal(r.code, 1);
  for (const file of Object.keys(refused)) {
    assert.match(r.err, new RegExp(`${file.replaceAll('.', '\\.')}:\\d+: @usejunior/docx-core/testing: this entry is left out`));
  }
  assert.match(r.out, /8 failing/);
});

test('the test-code rule reads the path from the repository root, and a shipped file is never test code', () => {
  for (const rel of [
    'packages/a/src/x.spec.ts', 'packages/a/test-primitives/x.ts', 'packages/a/vitest.config.ts',
    'packages/a/src/benchmark/runner.ts', 'packages/a/src/integration/deep/x.ts', 'scripts/lib/x.mjs',
  ]) assert.equal(mayImportUnpublishedEntry(rel), true, rel);
  for (const rel of [
    'packages/a/index.js', 'packages/a/bin/benchmark/x.js', 'packages/a/src/tools/integration/x.ts',
    'packages/a/src/integration.ts', 'packages/a/README.md', 'site/tests/x.test.ts', 'skills/a/scripts/x.mjs', 'docs/fixtures/x.ts',
  ]) assert.equal(mayImportUnpublishedEntry(rel), false, rel);
  const shipped = new Set(['packages/a/scripts/cli.mjs', 'packages/a/src/benchmark/cli.js']);
  for (const rel of shipped) assert.equal(mayImportUnpublishedEntry(rel, shipped), false, rel);
});
