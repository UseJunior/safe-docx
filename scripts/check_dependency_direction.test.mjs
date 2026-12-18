import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, classifyScope } from './check_dependency_direction.mjs';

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
  const w = check(fixture(files), '--write-baseline');
  assert.equal(w.code, 1);
  assert.match(w.err, /refusing to write the baseline/);
  const entry = { file: 'packages/core/src/a.ts', target: 'upper', kind: 'direction', scope: 'production' };
  const r = check(fixture(files, [entry]));
  assert.equal(r.code, 2);
  assert.match(r.err, /production entries are not allowed/);
});

test('--write-baseline writes sorted test entries that then pass', () => {
  const root = fixture({
    'packages/core/src/z.test.ts': "import '@usejunior/upper';\nimport '@usejunior/upper';\n",
    'packages/core/src/testing/a.ts': "import '@usejunior/upper';\n",
  });
  assert.equal(check(root, '--write-baseline').code, 0);
  const { entries } = JSON.parse(fs.readFileSync(path.join(root, 'scripts/dependency-direction-baseline.json'), 'utf8'));
  assert.deepEqual(entries.map((e) => e.file), ['packages/core/src/testing/a.ts', 'packages/core/src/z.test.ts']);
  assert.equal(check(root).code, 0);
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
  assert.equal(classifyScope('packages/a/src/integration/x.ts'), 'test');
  assert.equal(classifyScope('packages/a/src/foo/test-helpers.ts'), 'test');
  assert.equal(classifyScope('packages/a/scripts/x.mjs'), 'test');
  assert.equal(classifyScope('packages/a/test-primitives/x.ts'), 'test');
  assert.equal(classifyScope('scripts/x.mjs'), 'test');
});
