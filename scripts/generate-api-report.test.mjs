import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderApiReport, run } from './generate-api-report.mjs';

const INDEX = 'export const VERSION = 1;\nexport function greet(name: string): string { return name; }\n';

function fixture(t, manifest, files = {}) {
  // realpath: macOS's temporary directory is a symlink, and the compiler reports real paths.
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'api-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  write('package.json', JSON.stringify({ name: '@x/a', ...manifest }));
  for (const [rel, body] of Object.entries({ 'src/index.ts': INDEX, ...files })) write(rel, body);
  return { root, write };
}

function cli(root, ...argv) {
  const out = [];
  const code = run(argv, { packageRoot: root, log: (s) => out.push(s), error: (s) => out.push(s) });
  return { code, out: out.join('\n') };
}

test('--check fails without a report, passes after --write, and fails when an export is added or removed', (t) => {
  const { root, write } = fixture(t, { exports: { '.': './dist/index.js' } });
  assert.match(cli(root, '--check').out, /API_REPORT\.md is missing/);
  assert.equal(cli(root, '--write').code, 0);
  assert.equal(cli(root, '--check').code, 0);

  write('src/index.ts', `${INDEX}export type Extra = 'a';\n`);
  const added = cli(root, '--check');
  assert.equal(added.code, 1);
  assert.match(added.out, /stale: the public surface changed/);
  assert.match(added.out, /committed: Exports: 2\n {2}generated: Exports: 3/);

  write('src/index.ts', 'export const VERSION = 1;\n');
  const removed = cli(root, '--check');
  assert.equal(removed.code, 1);
  assert.match(removed.out, /committed: Exports: 2\n {2}generated: Exports: 1/);

  write('src/index.ts', INDEX.replace('name: string', 'name: number'));
  assert.match(cli(root, '--check').out, /under ## `greet` \(function\)/);
});

test('--check fails when a value export becomes type-only, in every spelling', (t) => {
  const { root, write } = fixture(t, { exports: { '.': './dist/index.js' } }, {
    'src/index.ts': "export { Archive } from './archive.js';\nexport type { Options } from './archive.js';\n",
    'src/archive.ts': 'export class Archive { open(): void {} }\nexport interface Options { a: number }\n',
    'src/types.ts': "export type { Archive } from './archive.js';\n",
  });
  assert.equal(cli(root, '--write').code, 0);
  assert.ok(!renderApiReport(root).includes('type-only'));
  const options = "export type { Options } from './archive.js';\n";
  for (const spelling of [
    `export type { Archive } from './archive.js';\n${options}`,
    `export { type Archive } from './archive.js';\n${options}`,
    `import type { Archive } from './archive.js';\nexport { Archive };\n${options}`,
    `export { Archive } from './types.js';\n${options}`,
    "export type * from './archive.js';\n",
  ]) {
    write('src/index.ts', spelling);
    const r = cli(root, '--check');
    assert.equal(r.code, 1, spelling);
    assert.match(r.out, /committed: ## `Archive` \(class\)\n {2}generated: ## `Archive` \(class, type-only\)/);
  }
});

test('a name that ./node exports only as a type is called type-only where the root has its value', (t) => {
  const report = renderApiReport(fixture(t, { exports: { '.': './dist/index.js', './node': './dist/node.js' } }, {
    'src/node.ts': "export { VERSION } from './index.js';\nexport type { greet } from './index.js';\n",
  }).root);
  assert.match(report, /## `greet` \(function, rebound; type-only here, value in `\.`\)/);
});

test('a type that shares its name with a value says when the value is not exported', (t) => {
  const { root, write } = fixture(t, { exports: { '.': './dist/index.js' } }, {
    'src/index.ts': "export { Mode, Shape } from './mode.js';\n",
    'src/mode.ts': "export const Mode = { A: 'a' } as const;\nexport type Mode = 'a';\nexport const Shape = 1;\nexport interface Shape { a: number }\n",
  });
  assert.match(renderApiReport(root), /## `Mode` \(type\)[^]*## `Shape` \(interface\)/);
  write('src/index.ts', "export type { Mode, Shape } from './mode.js';\n");
  assert.match(renderApiReport(root), /## `Mode` \(type, value not exported\)[^]*## `Shape` \(interface, value not exported\)/);
});

test('every exports key is reported, and ./node by what it adds to the root', (t) => {
  const report = renderApiReport(fixture(t, {
    exports: {
      '.': { node: { default: './dist/node.js' }, default: './dist/index.js' },
      './node': './dist/node.js',
      './sub': './dist/sub/entry.js',
      './package.json': './package.json',
    },
  }, {
    'src/node.ts': "export * from './index.js';\nexport const ONLY_NODE = true;\n",
    'src/sub/entry.ts': 'export const SUB = 1;\n',
  }).root);
  assert.match(report, /- `\.` \[node > default\] → `\.\/dist\/node\.js`/);
  assert.match(report, /Entries, from package\.json "exports": `\.`, `\.\/node`, `\.\/sub`\./);
  assert.match(report, /# Subpath `\.\/node`\n\nRe-exports every export of `\.` \(listed above\) except 0, and adds 1\.\n\nExports: 1\n\n## `ONLY_NODE` \(value\)/);
  assert.match(report, /# Subpath `\.\/sub`\n\nExports: 1/);
});

test('a wildcard key is reported with the number of modules it exposes', (t) => {
  const exportsMap = { '.': './dist/index.js', './dist/*': './dist/*' };
  const report = renderApiReport(fixture(t, { exports: exportsMap }, {
    'src/other.ts': 'export {};\n',
    'tsconfig.build.json': '{"include":["src/**/*"]}',
  }).root);
  assert.match(report, /not itemised here: `\.\/dist\/\*` → `\.\/dist\/\*` \(2 modules\)/);
});

test('an entry that is left out of the tarball is named, not itemised, and only that one', (t) => {
  const exportsMap = { '.': './dist/index.js', './testing': './dist/testing/entry.js' };
  const files = { 'src/testing/entry.ts': 'export const fixture = 1;\n' };
  const core = fixture(t, { name: '@usejunior/docx-core', exports: exportsMap }, files);
  const report = renderApiReport(core.root);
  assert.match(report, /- `\.\/testing` → `\.\/dist\/testing\/entry\.js`/);
  assert.match(report, /Not published, so not itemised here: `\.\/testing`/);
  assert.doesNotMatch(report, /fixture/);
  // A changed helper is not a changed public surface.
  assert.equal(cli(core.root, '--write').code, 0);
  core.write('src/testing/entry.ts', 'export const other = 1;\n');
  assert.equal(cli(core.root, '--check').code, 0);
  // The same key in a package that is not on the list is an ordinary entry.
  const other = renderApiReport(fixture(t, { exports: exportsMap }, files).root);
  assert.match(other, /## `fixture` \(value\)/);
  assert.doesNotMatch(other, /Not published/);
});

test('a package without exports is reported by its main, and says so', (t) => {
  const report = renderApiReport(fixture(t, { main: 'dist/index.js' }).root);
  assert.match(report, /package\.json has no "exports", so every file in the tarball can be imported/);
  assert.match(report, /Exports: 2/);
});

test('a hand-written entry is read from the declarations beside it', (t) => {
  const report = renderApiReport(fixture(t, { exports: { '.': { types: './index.d.ts', default: './index.js' } } }, {
    'index.d.ts': "export { greet } from './src/index.js';\n",
  }).root);
  assert.match(report, /Exports: 1\n\n## `greet` \(function\)/);
});

test('a type that no entry exports is written without a machine path', (t) => {
  const { root } = fixture(t, { exports: { '.': './dist/index.js' } }, {
    'src/index.ts': "export const hidden: import('./hidden.js').Hidden = { a: 1 };\nexport const module: typeof import('./hidden.js') = null!;\n",
    'src/hidden.ts': 'export interface Hidden { a: number }\n',
  });
  const report = renderApiReport(root);
  assert.match(report, /import\("\.\/src\/hidden"\)/);
  assert.ok(!report.includes(root));
});

test('usage errors and entries without a source exit 2', (t) => {
  const { root } = fixture(t, { exports: { '.': './dist/index.js', './gone': './dist/gone.js' } });
  assert.equal(cli(root).code, 2);
  assert.equal(cli(root, '--bogus').code, 2);
  const unmapped = cli(root, '--check');
  assert.equal(unmapped.code, 2);
  assert.match(unmapped.out, /export \.\/gone \("\.\/dist\/gone\.js"\) does not map to a source file/);
});
