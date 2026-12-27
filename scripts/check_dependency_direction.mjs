#!/usr/bin/env node
/**
 * Dependency-direction check between workspace packages (#1910, stage 5 of #1905).
 *
 * The allowed direction lives in scripts/dependency-direction.json: for each
 * directory under packages/, the other packages it may import. This script
 * parses every source file with the `typescript` package (no build needed) and
 * collects module specifiers from these forms only:
 *   - `import … from 'x'`, `import 'x'`, `import type … from 'x'`
 *   - `export … from 'x'`, `export type … from 'x'`
 *   - `import x = require('x')` and type-position `import('x').T`
 *   - dynamic `import(x)`, `require(x)`, `require.resolve(x)`
 *   - `vi.mock(x)`, `vi.doMock`, `vi.unmock`, `vi.doUnmock`, `vi.importActual`,
 *     `vi.importMock` (and the same plus requireActual/requireMock on `jest`)
 * For the call forms, `x` may be a string literal, a template literal whose
 * substitutions are constant strings, or a `+` concatenation of those; the
 * value is folded. Any other specifier expression is not checked; in
 * production code such calls are counted ("N dynamic specifiers not checked",
 * listed with --verbose) but do not fail. Other forms (`vi['mock'](…)`, loaders
 * from `createRequire()`, `new URL(…)`) are not recognised.
 *
 * This is a guard against drift, not a sandbox: specifiers are read as
 * written (a percent-encoded relative specifier is not decoded) and symlinks
 * are not followed.
 *
 * Files scanned (.ts .tsx .mts .cts .js .jsx .mjs .cjs, including .d.ts):
 *   - packages/<pkg>/src, packages/<pkg>/bin, packages/<pkg>/scripts and
 *     packages/<pkg>/test*, recursively;
 *   - source files at the root of packages/<pkg>/ (e.g. safe-docx/index.js);
 *   - the top-level scripts/.
 * Skipped directories: node_modules, dist, build, coverage, .worktrees, .tmp, .git.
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
 *   - test: a file named *.test.* or *.spec.*; a file under a directory named
 *     testing, test-primitives, __tests__, test, tests, fixtures or
 *     __fixtures__; a file whose name contains test-helper, test-utils or
 *     test-support; any file under packages/<pkg>/scripts or packages/<pkg>/test*;
 *     any file under the top-level scripts/; and tool config files at a
 *     package root (vitest/vite/eslint/tsup/esbuild/rollup/webpack/jest/prettier
 *     *.config.*).
 *   - production: everything else. Any file under packages/<pkg>/bin and any
 *     file the manifest names in main, module, types, typings, bin or exports
 *     is production whatever its name (this wins over the test rules), and
 *     other package-root source files are production too.
 * Callees are read through parentheses and `as`/`satisfies`/`!`/`<T>`
 * wrappers, so `(require)('x')` and `(vi.mock)('x')` count like the plain forms.
 *
 * Baseline (scripts/dependency-direction-baseline.json): test violations listed
 * there pass. One entry is per (file, target package, kind, scope): it covers
 * every import of that kind from that file to that target, and a package-name
 * import plus a relative reach-in from one file to one target are two entries. The baseline may only
 * shrink:
 *   - a baseline entry that no longer matches an import fails as stale;
 *   - production entries and duplicate entries are configuration errors;
 *   - --write-baseline only prunes: it keeps the existing entries that still
 *     match an import and never adds one;
 *   - --against-ref REF fails on any entry absent from the baseline at REF
 *     (CI passes the pull request's base branch). If the baseline file does
 *     not exist at REF, that is allowed (first introduction) and printed.
 *   - --init-baseline writes the first baseline and refuses if one exists.
 *
 * Usage: node scripts/check_dependency_direction.mjs [--root DIR]
 *          [--write-baseline | --init-baseline] [--against-ref REF] [--verbose]
 * Exit codes: 0 clean, 1 violations or stale/new entries, 2 usage or configuration error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCOPE_PREFIX = '@usejunior/';
const BASELINE_REL = 'scripts/dependency-direction-baseline.json';
const EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.worktrees', '.tmp', '.git']);
const TEST_SEGMENTS = new Set(['testing', 'test-primitives', '__tests__', 'test', 'tests', 'fixtures', '__fixtures__']);
const ROOT_CONFIG = /^(vitest|vite|eslint|tsup|esbuild|rollup|webpack|jest|prettier)(\.[\w-]+)?\.config\.[cm]?[jt]sx?$/;
const MOCK_METHODS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock', 'requireActual', 'requireMock']);

class ConfigError extends Error {}

export function loadTypeScript(root) {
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

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

const isSource = (name) => EXTENSIONS.has(path.extname(name));

/** Files a manifest names in main, module, types, typings, bin or exports. */
export function collectEntryFiles(pkg, prefix, out) {
  const add = (v) => {
    if (typeof v === 'string') out.add(path.posix.join(prefix, v));
    else if (v && typeof v === 'object') for (const x of Object.values(v)) add(x);
  };
  for (const k of ['main', 'module', 'types', 'typings', 'bin', 'exports']) add(pkg[k]);
}

export function loadWorkspace(root) {
  const pkgsDir = path.join(root, 'packages');
  const byName = new Map();
  const dirs = [];
  const entryFiles = new Set();
  for (const dir of fs.readdirSync(pkgsDir).sort()) {
    const manifest = path.join(pkgsDir, dir, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    const pkg = readJson(manifest);
    const { name } = pkg;
    dirs.push(dir);
    collectEntryFiles(pkg, `packages/${dir}`, entryFiles);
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
  return { dirs, byName, allowed, entryFiles };
}

/** Collect files under `dir` that `accept` admits, skipping SKIP_DIRS. */
export function walk(dir, out, accept = isSource) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out, accept);
    } else if (e.isFile() && accept(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
}

export function listFiles(root, dirs) {
  const files = [];
  for (const dir of dirs) {
    const base = path.join(root, 'packages', dir);
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory() && ['src', 'bin', 'scripts'].includes(e.name)) walk(path.join(base, e.name), files);
      else if (e.isDirectory() && e.name.startsWith('test')) walk(path.join(base, e.name), files);
      else if (e.isFile() && isSource(e.name)) files.push(path.join(base, e.name));
    }
  }
  walk(path.join(root, 'scripts'), files);
  return files.sort();
}

export function classifyScope(rel, entryFiles = new Set()) {
  const parts = rel.split('/');
  const base = parts[parts.length - 1];
  if (parts[0] === 'scripts') return 'test';
  if (parts[0] === 'packages') {
    if (parts[2] === 'bin' || entryFiles.has(rel)) return 'production';
    if (parts.length === 3) return ROOT_CONFIG.test(base) ? 'test' : 'production';
    if (parts[2] === 'scripts' || parts[2].startsWith('test')) return 'test';
  }
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) return 'test';
  if (/test-helper|test-utils|test-support/.test(base)) return 'test';
  if (parts.slice(0, -1).some((p) => TEST_SEGMENTS.has(p))) return 'test';
  return 'production';
}

/** Fold a specifier expression to a constant string, or return null. */
export function constString(ts, node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return constString(ts, node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = constString(ts, node.left);
    const r = l == null ? null : constString(ts, node.right);
    return r == null ? null : l + r;
  }
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text;
    for (const span of node.templateSpans) {
      const v = constString(ts, span.expression);
      if (v == null) return null;
      s += v + span.literal.text;
    }
    return s;
  }
  return null;
}

/** Strip parentheses, `as`, `satisfies`, `!` and `<T>` wrappers. */
function unwrap(ts, node) {
  while (
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(node))
  ) node = node.expression;
  return node;
}

/**
 * The module specifiers in one file (see the header for the forms read).
 * `onString(value, line)`, when given, is called for every string literal and
 * plain template with its parsed value and a function that gives its line.
 */
export function extractImports(ts, file, text, onString) {
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const unresolved = [];
  const where = (node) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return { line: line + 1, text: (text.split('\n', line + 1)[line] ?? '').trim() };
  };
  // `form` is 'require' for CommonJS loads and 'import' otherwise; the
  // direction check ignores it, the subpath check picks export conditions by it.
  const add = (spec, node, form = 'import') => {
    if (spec != null) found.push({ spec, form, ...where(node) });
  };
  const addCall = (arg, node, form = 'import') => {
    if (!arg) return;
    const spec = constString(ts, arg);
    if (spec != null) found.push({ spec, form, ...where(node) });
    else unresolved.push(where(node));
  };
  const visit = (node) => {
    if (onString && ts.isStringLiteralLike(node)) onString(node.text, () => where(node).line);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(constString(ts, node.moduleSpecifier), node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(constString(ts, node.moduleReference.expression), node, 'require');
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(constString(ts, node.argument.literal), node);
    } else if (ts.isCallExpression(node)) {
      const callee = unwrap(ts, node.expression);
      const first = node.arguments[0];
      if (callee.kind === ts.SyntaxKind.ImportKeyword) addCall(first, node);
      else if (ts.isIdentifier(callee) && callee.text === 'require') addCall(first, node, 'require');
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrap(ts, callee.expression))) {
        const obj = unwrap(ts, callee.expression).text;
        const m = callee.name.text;
        if (obj === 'require' && m === 'resolve') addCall(first, node, 'require');
        else if ((obj === 'vi' || obj === 'jest') && MOCK_METHODS.has(m)) addCall(first, node, m.startsWith('require') ? 'require' : 'import');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { found, unresolved };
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
  const dynamic = [];
  for (const abs of files) {
    const rel = toPosix(path.relative(root, abs));
    const owner = ownerOf(rel);
    const scope = classifyScope(rel, ws.entryFiles);
    const { found, unresolved } = extractImports(ts, abs, fs.readFileSync(abs, 'utf8'));
    if (scope === 'production') for (const u of unresolved) dynamic.push({ file: rel, ...u });
    for (const imp of found) {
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
  return { ws, files, violations, dynamic };
}

const entryKey = (e) => `${e.file}\u0000${e.target}\u0000${e.kind}\u0000${e.scope}`;
const describeEntry = (e) => `${e.file} -> ${e.target} (${e.kind}, ${e.scope})`;

function sortEntries(entries) {
  return [...entries].sort((a, b) => (entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0));
}

export function toBaseline(violations) {
  const map = new Map();
  for (const v of violations) map.set(entryKey(v), { file: v.file, target: v.target, kind: v.kind, scope: v.scope });
  return sortEntries(map.values());
}

export function parseBaseline(data, label) {
  if (!data || !Array.isArray(data.entries)) throw new ConfigError(`${label}: missing "entries" array`);
  const seen = new Set();
  for (const e of data.entries) {
    if (!e || typeof e.file !== 'string' || typeof e.target !== 'string' || !['direction', 'relative-reach-in'].includes(e.kind) || !['production', 'test'].includes(e.scope)) {
      throw new ConfigError(`${label}: malformed entry ${JSON.stringify(e)}`);
    }
    if (e.scope === 'production') throw new ConfigError(`${label}: production entries are not allowed (${e.file} -> ${e.target}); fix the import instead`);
    const key = entryKey(e);
    if (seen.has(key)) throw new ConfigError(`${label}: duplicate entry ${describeEntry(e)}`);
    seen.add(key);
  }
  return data.entries;
}

function writeBaseline(file, entries) {
  const body = {
    $comment: 'Test-code imports that go against scripts/dependency-direction.json. One entry is per file, target, kind and scope: a package-name import and a relative reach-in from the same file to the same target are two entries. This list may only shrink: after removing violations, prune it with node scripts/check_dependency_direction.mjs --write-baseline (it never adds entries).',
    entries: sortEntries(entries),
  };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

/** Baseline at a git ref, or null if the file does not exist there. */
function baselineAtRef(root, ref) {
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  } catch {
    throw new ConfigError(`--against-ref: "${ref}" is not a commit in ${root}`);
  }
  let text;
  try {
    text = git(['show', `${ref}:${BASELINE_REL}`]);
  } catch {
    return null;
  }
  try {
    return parseBaseline(JSON.parse(text), `${BASELINE_REL} at ${ref}`);
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError(`${BASELINE_REL} at ${ref}: ${err.message}`);
  }
}

function describeAllowed(ws, owner) {
  if (!owner) return 'top-level scripts/ may import any package by name, not by relative path';
  const list = ws.allowed[owner];
  return `${owner} may import ${list.length ? list.join(', ') : 'no other workspace package'} by package name only`;
}

const USAGE = 'usage: check_dependency_direction.mjs [--root DIR] [--write-baseline | --init-baseline] [--against-ref REF] [--verbose]';

export function run(argv, { log = console.log, error = console.error } = {}) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let mode = 'check';
  let againstRef = null;
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--write-baseline' || a === '--init-baseline') {
      if (mode !== 'check') {
        error(`${USAGE} (--write-baseline and --init-baseline are exclusive)`);
        return 2;
      }
      mode = a === '--write-baseline' ? 'prune' : 'init';
    } else if (a === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (a === '--against-ref' && argv[i + 1]) againstRef = argv[++i];
    else if (a === '--verbose') verbose = true;
    else {
      error(`${USAGE} (unknown argument ${a})`);
      return 2;
    }
  }
  const baselineFile = path.join(root, BASELINE_REL);
  try {
    const { ws, files, violations, dynamic } = analyze(root);
    if (mode === 'init') {
      if (fs.existsSync(baselineFile)) throw new ConfigError(`--init-baseline: ${BASELINE_REL} already exists; use --write-baseline to prune it`);
      const production = violations.filter((v) => v.scope === 'production');
      if (production.length) {
        for (const v of production) error(`${v.file}:${v.line}: production ${v.kind} import of ${v.target}: ${v.text}`);
        error(`refusing to write the baseline: ${production.length} production violation(s) must be fixed, not baselined`);
        return 1;
      }
      const entries = toBaseline(violations);
      writeBaseline(baselineFile, entries);
      log(`wrote ${entries.length} baseline entries to ${BASELINE_REL}`);
      return 0;
    }
    if (mode === 'prune' && !fs.existsSync(baselineFile)) throw new ConfigError(`--write-baseline: ${BASELINE_REL} does not exist; it only prunes an existing baseline`);
    let baseline = fs.existsSync(baselineFile) ? parseBaseline(readJson(baselineFile), BASELINE_REL) : [];
    const current = new Set(violations.filter((v) => v.scope === 'test').map(entryKey));
    if (mode === 'prune') {
      const kept = baseline.filter((e) => current.has(entryKey(e)));
      writeBaseline(baselineFile, kept);
      log(`pruned ${baseline.length - kept.length} stale baseline entries; ${kept.length} remain (no entries are ever added)`);
      baseline = kept;
    }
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
        error(`stale entry, remove it: ${describeEntry(e)} no longer matches an import`);
      }
    }
    if (againstRef) {
      const old = baselineAtRef(root, againstRef);
      if (old == null) {
        log(`--against-ref ${againstRef}: ${BASELINE_REL} does not exist there (first introduction); growth not checked`);
      } else {
        const oldKeys = new Set(old.map(entryKey));
        for (const e of baseline) {
          if (!oldKeys.has(entryKey(e))) {
            failures++;
            error(`baseline grew: ${describeEntry(e)} is not in the baseline at ${againstRef}; the baseline may only shrink, fix the import instead`);
          }
        }
      }
    }
    const counts = {};
    for (const e of baseline) counts[`${e.kind}/${e.scope}`] = (counts[`${e.kind}/${e.scope}`] ?? 0) + 1;
    const summary = Object.keys(counts).sort().map((k) => `${k}: ${counts[k]}`).join(', ') || 'none';
    log(`dependency direction: scanned ${files.length} files; baselined violations ${baseline.length} (${summary}); ${dynamic.length} dynamic specifiers not checked`);
    if (verbose) for (const d of dynamic) log(`  dynamic specifier not checked: ${d.file}:${d.line}: ${d.text}`);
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
