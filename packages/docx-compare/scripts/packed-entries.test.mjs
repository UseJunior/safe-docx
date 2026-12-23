import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  INSTALL_ARGS, buildLeftovers, entrySpecifiers, importEveryEntrySource, importUnpublishedEntrySource, isNetworkFailure, retry, testSupportFiles,
} from './packed-entries.mjs';

test('every exports key is an entry, wildcard keys apart', () => {
  assert.deepEqual(
    entrySpecifiers({ name: '@x/a', exports: { '.': './i.js', './node': { default: './n.js' }, './dist/*': './dist/*', './package.json': './package.json' } }),
    { entries: ['@x/a', '@x/a/node', '@x/a/package.json'], wildcards: ['@x/a/dist/*'], unpublished: [] },
  );
  assert.deepEqual(entrySpecifiers({ name: '@x/a', exports: { import: './i.js' } }), { entries: ['@x/a'], wildcards: [], unpublished: [] });
});

test('a package without an exports map has its root as the only entry', () => {
  assert.deepEqual(entrySpecifiers({ name: '@x/a', main: 'dist/index.js' }), { entries: ['@x/a'], wildcards: [], unpublished: [] });
});

test('only the listed entry of the listed package is unpublished', () => {
  const exportsMap = { '.': './i.js', './node': './n.js', './testing': './t.js' };
  assert.deepEqual(entrySpecifiers({ name: '@usejunior/docx-core', exports: exportsMap }), {
    entries: ['@usejunior/docx-core', '@usejunior/docx-core/node'], wildcards: [], unpublished: ['@usejunior/docx-core/testing'],
  });
  assert.deepEqual(entrySpecifiers({ name: '@usejunior/docx-markdoc', exports: exportsMap }).unpublished, []);
});

test('test files and files under a test-support directory are test support', () => {
  const support = [
    'dist/testing/entry.js', 'dist/integration/oracle.d.ts', 'dist/a/testing/b.js.map', 'integration/x.js',
    'dist/fixtures/pr-probe.js', 'dist/benchmark/runner.js', 'benchmarks/run.mjs', 'dist/a.test.js', 'dist/a.test.d.ts.map', 'dist/b.spec.js',
    'dist/__tests__/e2e/helper.js',
  ];
  assert.deepEqual(testSupportFiles(['dist/index.js', 'dist/integration.js', 'dist/a/testing-notes.js', 'dist/latest.js', 'dist/test.js', ...support]), support);
});

test('build caches, source maps and files that name a map are build leftovers', () => {
  const texts = {
    'dist/.tsbuildinfo': '{}', 'tsconfig.build.tsbuildinfo': '{}', 'dist/a.js.map': '{}', 'dist/a.d.ts.map': '{}',
    'dist/a.js': 'export {};\n//# sourceMappingURL=a.js.map', 'dist/a.d.ts': 'export {};\n//# sourceMappingURL=a.d.ts.map\n',
    'dist/c.js': 'export {}; //# sourceMappingURL=c.js.map', 'dist/d.css': 'a {}\n/*# sourceMappingURL=d.css.map */\n',
  };
  const clean = { 'dist/map.js': 'export {};\n', 'dist/b.js': "const text = '//# sourceMappingURL=b.js.map';\n",
    'dist/e.js': 'const text = `\n//# sourceMappingURL=e.js.map\n`;\n' };
  assert.deepEqual(buildLeftovers(Object.keys({ ...clean, ...texts }), (file) => ({ ...clean, ...texts })[file]), Object.keys(texts));
});

test('the unpublished-entry program passes only when the entry file itself is absent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-unpublished-'));
  const pkg = path.join(dir, 'node_modules', '@x', 'a');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@x/a', type: 'module', exports: { './testing': './dist/t.js' } }));
  fs.writeFileSync(path.join(dir, 'main.mjs'), importUnpublishedEntrySource('@x/a/testing', './dist/t.js'));
  const load = () => spawnSync(process.execPath, ['main.mjs'], { cwd: dir, encoding: 'utf8' });
  try {
    const absent = load();
    assert.equal(absent.status, 0, absent.stderr);
    assert.match(absent.stdout, /^ERR_MODULE_NOT_FOUND: Cannot find module/);
    fs.writeFileSync(path.join(pkg, 'dist', 't.js'), 'export const a = 1;\n');
    assert.match(load().stderr, /can be imported from the published package/);
    // Shipped, but broken by a missing helper: still shipped.
    fs.writeFileSync(path.join(pkg, 'dist', 't.js'), "import './helper.js';\n");
    assert.equal(load().status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the program passes on good entries and names every bad one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-entries-'));
  const manifest = {
    name: '@x/a',
    type: 'module',
    exports: { '.': './index.js', './missing': './dist/missing.js', './throws': './throws.js', './empty': './empty.js', './package.json': './package.json' },
  };
  const pkg = path.join(dir, 'node_modules', '@x', 'a');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(pkg, 'index.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(pkg, 'throws.js'), "import 'not-installed';\nexport const b = 1;\n");
  fs.writeFileSync(path.join(pkg, 'empty.js'), 'export {};\n');
  const importAll = (specifiers) => {
    fs.writeFileSync(path.join(dir, 'main.mjs'), importEveryEntrySource(specifiers));
    return spawnSync(process.execPath, ['main.mjs'], { cwd: dir, encoding: 'utf8' });
  };
  try {
    assert.equal(importAll(['@x/a', '@x/a/package.json']).status, 0);
    const all = importAll(entrySpecifiers(manifest).entries);
    assert.equal(all.status, 1);
    assert.match(all.stderr, /@x\/a\/missing: .*Cannot find module/);
    assert.match(all.stderr, /@x\/a\/throws: .*not-installed/);
    assert.match(all.stderr, /@x\/a\/empty: Error: exports nothing/);
    assert.doesNotMatch(all.stderr, /@x\/a\/package\.json: /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retry waits between attempts, throws the last error, and shares its delays between calls', () => {
  const waited = [];
  const delays = [20, 40];
  let calls = 0;
  const failing = (times) => () => {
    calls += 1;
    if (calls <= times) throw new Error(`attempt ${calls}`);
    return 'installed';
  };
  assert.equal(retry(failing(1), delays, () => true, (s) => waited.push(s)), 'installed');
  assert.deepEqual([calls, waited], [2, [20]]);
  calls = 0;
  assert.throws(() => retry(failing(9), delays, () => true, (s) => waited.push(s)), /attempt 2/);
  assert.deepEqual([calls, waited], [2, [20, 40]]);
});

test('retry throws an error it is told not to retry at once, and keeps the delays', () => {
  const delays = [20, 40];
  let calls = 0;
  const action = () => { calls += 1; throw new Error('no such version'); };
  assert.throws(() => retry(action, delays, () => false, () => assert.fail('waited')), /no such version/);
  assert.deepEqual([calls, delays], [1, [20, 40]]);
});

test('only npm network and registry failures count as network failures', () => {
  // The first lines npm prints, as captured from failing installs.
  const failure = (code, detail = '') => ({ stderr: `npm error code ${code}\nnpm error ${detail}\n` });
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'FETCH_ERROR', 'E429', 'E500', 'E503']) {
    assert.equal(isNetworkFailure(failure(code)), true, code);
  }
  for (const code of ['ENOENT', 'ETARGET', 'E404', 'ERESOLVE', 'EINTEGRITY', 'EBADENGINE']) {
    assert.equal(isNetworkFailure(failure(code, 'see the network log, ECONNRESET')), false, code);
  }
  assert.equal(isNetworkFailure({ stderr: 'npm ERR! code ETIMEDOUT\n' }), true, 'npm 9 and older');
  assert.equal(isNetworkFailure(new Error('spawn npm ENOENT')), false);
});

test('a real npm install is classified by what went wrong, even where npm is set to colour its output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-install-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"t","private":true}');
  // Port 1 refuses connections; no request leaves the machine.
  const install = (spec) => spawnSync('npm', [...INSTALL_ARGS, '--fetch-retries=0',
    '--registry=http://127.0.0.1:1/', `--cache=${path.join(dir, 'cache')}`, spec],
  { cwd: dir, encoding: 'utf8', env: { ...process.env, npm_config_color: 'always' } });
  try {
    for (const [spec, expected] of [['some-package', true], ['./missing.tgz', false]]) {
      const result = install(spec);
      assert.notEqual(result.status, 0);
      assert.equal(isNetworkFailure(result), expected, result.stderr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
