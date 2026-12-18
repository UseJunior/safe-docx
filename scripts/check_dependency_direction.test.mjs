import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, classifyScope } from './check_dependency_direction.mjs';

const BASELINE = 'scripts/dependency-direction-baseline.json';

function fixture(files, baseline) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-direction-'));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  write('package.json', '{"name":"root","private":true}');
  write('packages/core/package.json', '{"name":"@usejunior/core"}');
  write('packages/upper/package.json', '{"name":"@usejunior/upper"}');
  write('scripts/dependency-direction.json', JSON.stringify({ packages: { core: [], upper: ['core'] } }));
  write('packages/core/src/index.ts', 'export const x = 1;\n');
  write('packages/upper/src/index.ts', "import { x } from '@usejunior/core';\nexport const y = x;\n");
  for (const [rel, body] of Object.entries(files)) write(rel, body);
  if (baseline) write('scripts/dependency-direction-baseline.json', JSON.stringify({ entries: baseline }));
  return root;
}

function check(root, ...args) {
  const out = [];
  const err = [];
  const code = run(['--root', root, ...args], { log: (s) => out.push(s), error: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('a clean tree passes', () => {
  assert.equal(check(fixture({})).code, 0);
});

test('a new upward import in production fails with file and line', () => {
  const root = fixture({ 'packages/core/src/a.ts': "// header\nimport { y } from '@usejunior/upper';\n" });
  const r = check(root);
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/core\/src\/a\.ts:2: production direction import of upper: import \{ y \} from '@usejunior\/upper';/);
  assert.match(r.err, /allowed: core may import no other workspace package/);
});

test('a baselined test violation passes and a stale entry fails', () => {
  const files = { 'packages/core/src/a.test.ts': "import '@usejunior/upper/sub';\n" };
  const entry = { file: 'packages/core/src/a.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  assert.equal(check(fixture(files, [entry])).code, 0);
  const stale = check(fixture({}, [entry]));
  assert.equal(stale.code, 1);
  assert.match(stale.err, /stale entry, remove it: packages\/core\/src\/a\.test\.ts -> upper/);
});

test('a relative reach-in into another package is caught even in the allowed direction', () => {
  const root = fixture({ 'packages/upper/src/b.test.ts': "import { x } from '../../core/src/index.js';\n" });
  const r = check(root);
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/upper\/src\/b\.test\.ts:1: test relative-reach-in import of core/);
});

test('top-level scripts may import by name but relative reach-ins are reported', () => {
  const ok = fixture({ 'scripts/tool.mjs': "import '@usejunior/upper';\n" });
  assert.equal(check(ok).code, 0);
  const bad = fixture({ 'scripts/tool.mjs': "await import('../packages/core/dist/index.js');\n" });
  assert.match(check(bad).err, /scripts\/tool\.mjs:1: test relative-reach-in import of core/);
});

test('import type, export from, dynamic import, require and vi.mock are all seen', () => {
  const body = [
    "import type { T } from '@usejunior/upper';",
    "export { y } from '@usejunior/upper';",
    "const m = await import('@usejunior/upper');",
    "const r = require('@usejunior/upper');",
    "vi.mock('@usejunior/upper', () => ({}));",
    "const a = await vi.importActual('@usejunior/upper');",
    "type U = import('@usejunior/upper').U;",
  ].join('\n');
  const r = check(fixture({ 'packages/core/src/c.test.ts': body }));
  for (let line = 1; line <= 7; line++) assert.match(r.err, new RegExp(`c\\.test\\.ts:${line}: test direction`));
});

test('production violations cannot be baselined', () => {
  const files = { 'packages/core/src/a.ts': "import '@usejunior/upper';\n" };
  const w = check(fixture(files), '--init-baseline');
  assert.equal(w.code, 1);
  assert.match(w.err, /refusing to write the baseline/);
  const entry = { file: 'packages/core/src/a.ts', target: 'upper', kind: 'direction', scope: 'production' };
  const r = check(fixture(files, [entry]));
  assert.equal(r.code, 2);
  assert.match(r.err, /production entries are not allowed/);
});

test('--init-baseline writes sorted test entries and refuses when a baseline exists', () => {
  const root = fixture({
    'packages/core/src/z.test.ts': "import '@usejunior/upper';\nimport '@usejunior/upper';\n",
    'packages/core/src/testing/a.ts': "import '@usejunior/upper';\n",
  });
  assert.equal(check(root, '--init-baseline').code, 0);
  const { entries } = JSON.parse(fs.readFileSync(path.join(root, BASELINE), 'utf8'));
  assert.deepEqual(entries.map((e) => e.file), ['packages/core/src/testing/a.ts', 'packages/core/src/z.test.ts']);
  assert.equal(check(root).code, 0);
  const again = check(root, '--init-baseline');
  assert.equal(again.code, 2);
  assert.match(again.err, /already exists/);
});

// R3a
test('--write-baseline only prunes and never adds entries', () => {
  const kept = { file: 'packages/core/src/a.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const gone = { file: 'packages/core/src/gone.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const root = fixture({
    'packages/core/src/a.test.ts': "import '@usejunior/upper';\n",
    'packages/core/src/new.test.ts': "import '@usejunior/upper';\n",
  }, [kept, gone]);
  const w = check(root, '--write-baseline');
  assert.equal(w.code, 1);
  assert.match(w.err, /new\.test\.ts:1: test direction import of upper/);
  const { entries } = JSON.parse(fs.readFileSync(path.join(root, BASELINE), 'utf8'));
  assert.deepEqual(entries, [kept]);
  assert.equal(check(root).code, 1);
  assert.equal(check(fixture({}), '--write-baseline').code, 2);
});

// R3b
test('duplicate baseline entries are a configuration error', () => {
  const entry = { file: 'packages/core/src/a.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const r = check(fixture({ 'packages/core/src/a.test.ts': "import '@usejunior/upper';\n" }, [entry, { ...entry }]));
  assert.equal(r.code, 2);
  assert.match(r.err, /duplicate entry/);
});

// R3c
test('--against-ref fails on entries the ref baseline lacks and allows a missing file', () => {
  const a = { file: 'packages/core/src/a.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const b = { file: 'packages/core/src/b.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const root = fixture({
    'packages/core/src/a.test.ts': "import '@usejunior/upper';\n",
    'packages/core/src/b.test.ts': "import '@usejunior/upper';\n",
  }, [a, b]);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'empty');
  const first = check(root, '--against-ref', 'HEAD');
  assert.equal(first.code, 0);
  assert.match(first.out, /does not exist there \(first introduction\)/);
  fs.writeFileSync(path.join(root, BASELINE), JSON.stringify({ entries: [a] }));
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'baseline');
  fs.writeFileSync(path.join(root, BASELINE), JSON.stringify({ entries: [a, b] }));
  const grew = check(root, '--against-ref', 'HEAD');
  assert.equal(grew.code, 1);
  assert.match(grew.err, /baseline grew: packages\/core\/src\/b\.test\.ts -> upper/);
  assert.equal(check(root, '--against-ref', 'no-such-ref').code, 2);
});

// R1
test('published entry points at the package root and in bin/ are production', () => {
  const r = check(fixture({
    'packages/upper/index.js': "export * from '@usejunior/core';\n",
    'packages/core/index.js': "export * from '@usejunior/upper';\n",
    'packages/core/index.d.ts': "export * from '@usejunior/upper';\n",
    'packages/core/bin/cli.jsx': "import '@usejunior/upper';\n",
    'packages/core/vitest.config.ts': "import '@usejunior/upper';\n",
  }));
  assert.equal(r.code, 1);
  assert.match(r.err, /packages\/core\/index\.js:1: production direction/);
  assert.match(r.err, /packages\/core\/index\.d\.ts:1: production direction/);
  assert.match(r.err, /packages\/core\/bin\/cli\.jsx:1: production direction/);
  assert.match(r.err, /packages\/core\/vitest\.config\.ts:1: test direction/);
  assert.doesNotMatch(r.err, /packages\/upper\/index\.js/);
});

// R2
test('integration/ is production unless the file is otherwise test code', () => {
  const r = check(fixture({
    'packages/core/src/integration/fixture.ts': "import '@usejunior/upper';\n",
    'packages/core/src/integration/x.test.ts': "import '@usejunior/upper';\n",
  }));
  assert.match(r.err, /src\/integration\/fixture\.ts:1: production direction/);
  assert.match(r.err, /src\/integration\/x\.test\.ts:1: test direction/);
});

// R4
test('constant specifier expressions are folded and other dynamic specifiers are counted', () => {
  const body = [
    "await import('@usejunior/' + 'upper');",
    "await import(`@usejunior/${'upper'}`);",
    "require(('@usejunior/' + `up${'per'}`));",
    'const n = process.env.X;',
    'await import(n);',
    "require.resolve('@usejunior/' + n);",
  ].join('\n');
  const r = check(fixture({ 'packages/core/src/dyn.ts': body }), '--verbose');
  assert.equal(r.code, 1);
  for (const line of [1, 2, 3]) assert.match(r.err, new RegExp(`dyn\\.ts:${line}: production direction`));
  assert.match(r.out, /2 dynamic specifiers not checked/);
  assert.match(r.out, /dynamic specifier not checked: packages\/core\/src\/dyn\.ts:5:/);
  assert.match(r.out, /dynamic specifier not checked: packages\/core\/src\/dyn\.ts:6:/);
  const quiet = check(fixture({ 'packages/core/src/dyn.test.ts': 'await import(n);\n' }));
  assert.match(quiet.out, /0 dynamic specifiers not checked/);
});

// R5
test('one baseline entry covers every import of that target from that file', () => {
  const entry = { file: 'packages/core/src/a.test.ts', target: 'upper', kind: 'direction', scope: 'test' };
  const r = check(fixture({ 'packages/core/src/a.test.ts': "import '@usejunior/upper';\nimport '@usejunior/upper/x';\n" }, [entry]));
  assert.equal(r.code, 0);
});

// R6
test('the baseline header names the direct node command', () => {
  const root = fixture({ 'packages/core/src/a.test.ts': "import '@usejunior/upper';\n" });
  check(root, '--init-baseline');
  const { $comment } = JSON.parse(fs.readFileSync(path.join(root, BASELINE), 'utf8'));
  assert.match($comment, /node scripts\/check_dependency_direction\.mjs --write-baseline/);
  assert.doesNotMatch($comment, /npm run/);
});

test('configuration and usage errors exit 2', () => {
  assert.equal(check(fixture({}), '--bogus').code, 2);
  const root = fixture({ 'packages/extra/package.json': '{"name":"@usejunior/extra"}' });
  assert.match(check(root).err, /no entry for package directory "extra"/);
  assert.equal(check(root).code, 2);
});

test('scope classification', () => {
  assert.equal(classifyScope('packages/a/src/x.ts'), 'production');
  assert.equal(classifyScope('packages/a/src/x.spec.ts'), 'test');
  assert.equal(classifyScope('packages/a/src/integration/x.ts'), 'production');
  assert.equal(classifyScope('packages/a/bin/x.js'), 'production');
  assert.equal(classifyScope('packages/a/index.js'), 'production');
  assert.equal(classifyScope('packages/a/vitest.config.ts'), 'test');
  assert.equal(classifyScope('packages/a/src/foo/test-helpers.ts'), 'test');
  assert.equal(classifyScope('packages/a/scripts/x.mjs'), 'test');
  assert.equal(classifyScope('packages/a/test-primitives/x.ts'), 'test');
  assert.equal(classifyScope('scripts/x.mjs'), 'test');
});

// C1
test('parenthesised and wrapped callees are read like the plain forms', () => {
  const body = [
    "const a = (require)('@usejunior/upper');",
    "const b = (require.resolve)('@usejunior/upper');",
    "(vi.mock)('@usejunior/upper');",
    "const c = ((require as any))('@usejunior/upper');",
    "const d = (await import('@usejunior/upper'));",
  ].join('\n');
  const r = check(fixture({ 'packages/core/src/wrapped.cts': body }));
  assert.equal(r.code, 1);
  for (const line of [1, 2, 3, 4, 5]) assert.match(r.err, new RegExp(`wrapped\\.cts:${line}: production direction`));
});

// C2
test('bin/ and manifest entry files are production whatever their name', () => {
  const files = {
    'packages/upper/bin/test-utils.js': "import '@usejunior/core';\n",
    'packages/core/package.json': JSON.stringify({ name: '@usejunior/core', main: './vitest.config.js' }),
    'packages/core/vitest.config.js': "import '@usejunior/upper';\n",
  };
  const plain = check(fixture({ ...files, 'scripts/dependency-direction.json': JSON.stringify({ packages: { core: [], upper: [] } }) }));
  assert.equal(plain.code, 1);
  assert.match(plain.err, /packages\/upper\/bin\/test-utils\.js:1: production direction/);
  assert.match(plain.err, /packages\/core\/vitest\.config\.js:1: production direction/);
  const entry = { file: 'packages/upper/bin/test-utils.js', target: 'core', kind: 'direction', scope: 'test' };
  const baselined = check(fixture({ ...files, 'scripts/dependency-direction.json': JSON.stringify({ packages: { core: [], upper: [] } }) }, [entry]));
  assert.equal(baselined.code, 1);
  assert.match(baselined.err, /bin\/test-utils\.js:1: production direction/);
});
