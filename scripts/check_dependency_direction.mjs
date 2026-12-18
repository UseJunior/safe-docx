#!/usr/bin/env node
/**
 * Dependency-direction check between workspace packages (#1910, stage 5 of #1905).
 *
 * The allowed direction lives in scripts/dependency-direction.json: for each
 * directory under packages/, the other packages it may import. This script
 * parses every source file with the `typescript` package (no build needed) and
 * collects module specifiers from:
 *   - `import … from 'x'`, `import 'x'`, `import type … from 'x'`
 *   - `export … from 'x'`, `export type … from 'x'`
 *   - dynamic `import('x')` and type-position `import('x').T`
 *   - `require('x')`, `require.resolve('x')`, `import x = require('x')`
 *   - `vi.mock('x')`, `vi.doMock`, `vi.unmock`, `vi.importActual`, `vi.importMock`
 *     (and the same on `jest`)
 * Only string-literal specifiers are seen; computed specifiers are not.
 *
 * Files scanned: .ts .tsx .mts .cts .js .mjs .cjs under packages/<pkg>/src,
 * packages/<pkg>/scripts, packages/<pkg>/test* and the top-level scripts/,
 * skipping node_modules, dist, build, coverage, .worktrees, .tmp and .d.ts files.
 *
 * Two kinds of violation:
 *   - direction: a package-name import (`@usejunior/<name>` or a subpath) of a
 *     package that the source package may not import.
 *   - relative-reach-in: a relative path that leaves the file's own package
 *     directory and lands inside another package (bypasses its public entry),
 *     whatever the direction. Top-level scripts/ may import any package by
 *     name, but their relative reach-ins into packages/<pkg>/ are reported too.
 *
 * Scope:
 *   - test: a file whose name matches *.test.* or *.spec.*; a file with a path
 *     segment testing, test-primitives, __tests__, integration, test, tests,
 *     fixtures or __fixtures__; a file whose name contains test-helper,
 *     test-utils or test-support; any file under packages/<pkg>/scripts,
 *     packages/<pkg>/test*; and any file under the top-level scripts/.
 *   - production: everything else under packages/<pkg>/src.
 *
 * Production violations can never be baselined. Test violations listed in
 * scripts/dependency-direction-baseline.json pass; a baseline entry that no
 * longer matches an import fails as stale, so the baseline only shrinks.
 *
 * Usage: node scripts/check_dependency_direction.mjs [--root DIR] [--write-baseline]
 * Exit codes: 0 clean, 1 violations or stale entries, 2 usage or configuration error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCOPE_PREFIX = '@usejunior/';
const EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.worktrees', '.tmp', '.git']);
const TEST_SEGMENTS = new Set(['testing', 'test-primitives', '__tests__', 'integration', 'test', 'tests', 'fixtures', '__fixtures__']);
const MOCK_METHODS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock', 'requireActual', 'requireMock']);

class ConfigError extends Error {}

function loadTypeScript(root) {
  const req = createRequire(path.join(root, 'package.json'));
  try {
    return req('typescript');
  } catch {
    return createRequire(import.meta.url)('typescript');
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError(`cannot read ${file}: ${err.message}`);
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function loadWorkspace(root) {
  const pkgsDir = path.join(root, 'packages');
  const byName = new Map();
  const dirs = [];
  for (const dir of fs.readdirSync(pkgsDir).sort()) {
    const manifest = path.join(pkgsDir, dir, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    const { name } = readJson(manifest);
    dirs.push(dir);
    if (name) byName.set(name, dir);
  }
  const config = readJson(path.join(root, 'scripts', 'dependency-direction.json'));
  const allowed = config.packages;
  if (!allowed || typeof allowed !== 'object') throw new ConfigError('dependency-direction.json: missing "packages" object');
  for (const dir of dirs) {
    if (!Array.isArray(allowed[dir])) throw new ConfigError(`dependency-direction.json: no entry for package directory "${dir}"`);
  }
  for (const [dir, list] of Object.entries(allowed)) {
    if (!dirs.includes(dir)) throw new ConfigError(`dependency-direction.json: "${dir}" is not a directory under packages/`);
    for (const t of list) if (!dirs.includes(t)) throw new ConfigError(`dependency-direction.json: "${dir}" allows unknown package "${t}"`);
  }
  return { dirs, byName, allowed };
}

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out);
    } else if (e.isFile() && EXTENSIONS.has(path.extname(e.name)) && !/\.d\.[cm]?ts$/.test(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
}

export function listFiles(root, dirs) {
  const files = [];
  for (const dir of dirs) {
    const base = path.join(root, 'packages', dir);
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory() && (e.name === 'src' || e.name === 'scripts' || e.name.startsWith('test'))) walk(path.join(base, e.name), files);
    }
  }
  walk(path.join(root, 'scripts'), files);
  return files.sort();
}

export function classifyScope(rel) {
  const parts = rel.split('/');
  if (parts[0] === 'scripts') return 'test';
  if (parts[0] === 'packages' && parts[2] !== 'src') return 'test';
  const base = parts[parts.length - 1];
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) return 'test';
  if (/test-helper|test-utils|test-support/.test(base)) return 'test';
  if (parts.slice(0, -1).some((p) => TEST_SEGMENTS.has(p))) return 'test';
  return 'production';
}

function stringArg(ts, node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

export function extractImports(ts, file, text) {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const add = (spec, node) => {
    if (spec == null) return;
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const lineText = text.split('\n', line + 1)[line] ?? '';
    found.push({ spec, line: line + 1, text: lineText.trim() });
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(stringArg(ts, node.moduleSpecifier), node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(stringArg(ts, node.moduleReference.expression), node);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(stringArg(ts, node.argument.literal), node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(stringArg(ts, first), node);
      else if (ts.isIdentifier(callee) && callee.text === 'require') add(stringArg(ts, first), node);
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        const obj = callee.expression.text;
        const m = callee.name.text;
        if (obj === 'require' && m === 'resolve') add(stringArg(ts, first), node);
        else if ((obj === 'vi' || obj === 'jest') && MOCK_METHODS.has(m)) add(stringArg(ts, first), node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function ownerOf(rel) {
  const parts = rel.split('/');
  return parts[0] === 'packages' ? parts[1] : null; // null = top-level scripts/
}

export function analyze(root) {
  const ts = loadTypeScript(root);
  const ws = loadWorkspace(root);
  const files = listFiles(root, ws.dirs);
  const violations = [];
  for (const abs of files) {
    const rel = toPosix(path.relative(root, abs));
    const owner = ownerOf(rel);
    const scope = classifyScope(rel);
    for (const imp of extractImports(ts, abs, fs.readFileSync(abs, 'utf8'))) {
      let target = null;
      let kind = null;
      if (imp.spec.startsWith('.')) {
        const resolved = toPosix(path.relative(root, path.resolve(path.dirname(abs), imp.spec)));
        const parts = resolved.split('/');
        if (parts[0] === 'packages' && ws.dirs.includes(parts[1]) && parts[1] !== owner) {
          target = parts[1];
          kind = 'relative-reach-in';
        }
      } else if (imp.spec.startsWith(SCOPE_PREFIX)) {
        const name = imp.spec.split('/').slice(0, 2).join('/');
        const dir = ws.byName.get(name);
        if (dir && owner && dir !== owner && !ws.allowed[owner].includes(dir)) {
          target = dir;
          kind = 'direction';
        }
      }
      if (kind) violations.push({ file: rel, line: imp.line, text: imp.text, target, kind, scope, owner });
    }
  }
  return { ws, files, violations };
}

const entryKey = (e) => `${e.file}\u0000${e.target}\u0000${e.kind}\u0000${e.scope}`;

export function toBaseline(violations) {
  const map = new Map();
  for (const v of violations) map.set(entryKey(v), { file: v.file, target: v.target, kind: v.kind, scope: v.scope });
  return [...map.values()].sort((a, b) => (entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0));
}

function loadBaseline(file) {
  if (!fs.existsSync(file)) return [];
  const data = readJson(file);
  if (!Array.isArray(data.entries)) throw new ConfigError(`${file}: missing "entries" array`);
  for (const e of data.entries) {
    if (!e || typeof e.file !== 'string' || typeof e.target !== 'string' || !['direction', 'relative-reach-in'].includes(e.kind) || !['production', 'test'].includes(e.scope)) {
      throw new ConfigError(`${file}: malformed entry ${JSON.stringify(e)}`);
    }
    if (e.scope === 'production') throw new ConfigError(`${file}: production entries are not allowed (${e.file} -> ${e.target}); fix the import instead`);
  }
  return data.entries;
}

function describeAllowed(ws, owner) {
  if (!owner) return 'top-level scripts/ may import any package by name, not by relative path';
  const list = ws.allowed[owner];
  return `${owner} may import ${list.length ? list.join(', ') : 'no other workspace package'} by package name only`;
}

export function run(argv, { log = console.log, error = console.error } = {}) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let write = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write-baseline') write = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else {
      error(`usage: check_dependency_direction.mjs [--root DIR] [--write-baseline] (unknown argument ${argv[i]})`);
      return 2;
    }
  }
  const baselineFile = path.join(root, 'scripts', 'dependency-direction-baseline.json');
  try {
    const { ws, files, violations } = analyze(root);
    const production = violations.filter((v) => v.scope === 'production');
    if (write) {
      if (production.length) {
        for (const v of production) error(`${v.file}:${v.line}: production ${v.kind} import of ${v.target}: ${v.text}`);
        error(`refusing to write the baseline: ${production.length} production violation(s) must be fixed, not baselined`);
        return 1;
      }
      const entries = toBaseline(violations);
      const body = {
        $comment: 'Test-code imports that go against scripts/dependency-direction.json. This list may only shrink. Regenerate with npm run check:dependency-direction -- --write-baseline after removing violations.',
        entries,
      };
      fs.writeFileSync(baselineFile, `${JSON.stringify(body, null, 2)}\n`);
      log(`wrote ${entries.length} baseline entries to ${toPosix(path.relative(root, baselineFile))}`);
      return 0;
    }
    const baseline = loadBaseline(baselineFile);
    const baselineKeys = new Set(baseline.map(entryKey));
    const matched = new Set();
    let failures = 0;
    for (const v of violations) {
      const key = entryKey(v);
      if (v.scope === 'test' && baselineKeys.has(key)) {
        matched.add(key);
        continue;
      }
      failures++;
      error(`${v.file}:${v.line}: ${v.scope} ${v.kind} import of ${v.target}: ${v.text}`);
      error(`  allowed: ${describeAllowed(ws, v.owner)}${v.scope === 'production' ? ' (production code cannot be baselined)' : ''}`);
    }
    for (const e of baseline) {
      if (!matched.has(entryKey(e))) {
        failures++;
        error(`stale entry, remove it: ${e.file} -> ${e.target} (${e.kind}, ${e.scope}) no longer matches an import`);
      }
    }
    const counts = {};
    for (const e of baseline) counts[`${e.kind}/${e.scope}`] = (counts[`${e.kind}/${e.scope}`] ?? 0) + 1;
    const summary = Object.keys(counts).sort().map((k) => `${k}: ${counts[k]}`).join(', ') || 'none';
    log(`dependency direction: scanned ${files.length} files; baselined violations ${baseline.length} (${summary})`);
    if (failures) {
      error(`dependency direction: ${failures} failure(s); see CONTRIBUTING.md "Package Dependency Direction"`);
      return 1;
    }
    return 0;
  } catch (err) {
    if (err instanceof ConfigError) {
      error(`configuration error: ${err.message}`);
      return 2;
    }
    throw err;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
