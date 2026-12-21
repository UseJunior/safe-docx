import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { entrySpecifiers, importEveryEntrySource } from './packed-entries.mjs';

test('every exports key is an entry, wildcard keys apart', () => {
  assert.deepEqual(
    entrySpecifiers({ name: '@x/a', exports: { '.': './i.js', './node': { default: './n.js' }, './dist/*': './dist/*', './package.json': './package.json' } }),
    { entries: ['@x/a', '@x/a/node', '@x/a/package.json'], wildcards: ['@x/a/dist/*'] },
  );
  assert.deepEqual(entrySpecifiers({ name: '@x/a', exports: { import: './i.js' } }), { entries: ['@x/a'], wildcards: [] });
});

test('a package without an exports map has its root as the only entry', () => {
  assert.deepEqual(entrySpecifiers({ name: '@x/a', main: 'dist/index.js' }), { entries: ['@x/a'], wildcards: [] });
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
