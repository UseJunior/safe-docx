import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, resolveSubpath, normaliseExports } from './check_package_subpath_imports.mjs';

const CORE_EXPORTS = {
  '.': { types: './dist/index.d.ts', default: './dist/index.js' },
  './node': './dist/node.js',
  './dist/*': './dist/*',
  './internal/*': null,
};

function fixture(files, { coreExports = CORE_EXPORTS } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subpath-imports-'));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  write('package.json', '{"name":"root","private":true}');
  write('packages/core/package.json', JSON.stringify({ name: '@usejunior/core', exports: coreExports }));
  write('packages/loose/package.json', JSON.stringify({ name: '@usejunior/loose', main: 'dist/index.js' }));
  write('packages/core/src/index.ts', 'export const x = 1;\n');
  for (const [rel, body] of Object.entries(files)) write(rel, body);
  return root;
}

function check(root, ...args) {
  const out = [];
  const err = [];
  const code = run(['--root', root, ...args], { log: (s) => out.push(s), error: (s) => err.push(s) });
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

test('a wildcard-only import is counted, and fails under --forbid-wildcard', () => {
  const root = fixture({ 'packages/loose/src/a.ts': "import { x } from '@usejunior/core/dist/foo/bar.js';\n" });
  const plain = check(root);
  assert.equal(plain.code, 0);
  assert.match(plain.out, /0 exact, 1 wildcard-only/);
  for (const name of ['@usejunior/core', 'core']) {
    const forbidden = check(root, '--forbid-wildcard', name);
    assert.equal(forbidden.code, 1);
    assert.match(forbidden.err, /packages\/loose\/src\/a\.ts:1: @usejunior\/core\/dist\/foo\/bar\.js: matches only the wildcard key "\.\/dist\/\*"/);
  }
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
  assert.match(r.err, /a\.ts:1: @usejunior\/core\/internal\/x\.js: blocked by a null target at key "\.\/internal\/\*"/);
});

test('usage and configuration errors exit 2', () => {
  assert.equal(check(fixture({}), '--bogus').code, 2);
  assert.equal(check(fixture({}), '--forbid-wildcard', 'nobody').code, 2);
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
