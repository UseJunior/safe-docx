#!/usr/bin/env node
/**
 * Check that every import of `@usejunior/<package>/<subpath>` in the
 * repository resolves against that package's `exports` map.
 *
 * Node refuses a subpath that a package's `exports` does not list, but only
 * when the import runs, and only against the built package. This check reads
 * source and package.json files, so it needs no build. It reuses the import
 * extraction of check_dependency_direction.mjs, so it sees the same import
 * forms (static, `import type`, `export … from`, dynamic `import()`,
 * `require`, `vi.mock` and friends) in the same files, plus the source files
 * and Markdown code fences under site/, skills/, examples/ and docs/.
 *
 * Resolution follows Node's rules closely enough for this repository: an
 * exact key wins; otherwise the single-`*` pattern key with the longest
 * prefix; a `null` target (or a conditional object whose every branch is
 * `null`) blocks the subpath. Results:
 *
 *   - exact key: passes;
 *   - wildcard-only (matched only through a `*` key such as `./dist/*`):
 *     counted, and fails for a package named with `--forbid-wildcard`;
 *   - package without `exports`: any subpath loads today, so these are
 *     counted as informational, not failures;
 *   - no matching key, or a blocked target: fails.
 *
 * Exit codes: 0 clean, 1 failures, 2 usage or configuration error.
 *
 *   node scripts/check_package_subpath_imports.mjs [--root DIR] [--forbid-wildcard PKG]... [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractImports, listFiles, loadTypeScript, toPosix, walk } from './check_dependency_direction.mjs';

const SCOPE = '@usejunior/';
const EXTRA_DIRS = ['site', 'skills', 'examples', 'docs'];
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const FENCE_LANGS = new Map([
  ['ts', 'x.ts'], ['typescript', 'x.ts'], ['tsx', 'x.tsx'], ['mts', 'x.mts'], ['cts', 'x.cts'],
  ['js', 'x.js'], ['javascript', 'x.js'], ['jsx', 'x.jsx'], ['mjs', 'x.mjs'], ['cjs', 'x.cjs'],
]);
const USAGE = 'usage: check_package_subpath_imports.mjs [--root DIR] [--forbid-wildcard PACKAGE]... [--verbose]';

class ConfigError extends Error {}

/** Workspace packages by name: directory and parsed `exports` (undefined when absent). */
export function loadPackages(root) {
  const pkgsDir = path.join(root, 'packages');
  const byName = new Map();
  for (const dir of fs.readdirSync(pkgsDir).sort()) {
    const manifest = path.join(pkgsDir, dir, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    } catch (err) {
      throw new ConfigError(`cannot read ${manifest}: ${err.message}`);
    }
    if (pkg.name) byName.set(pkg.name, { dir, exports: normaliseExports(pkg.exports, pkg.name) });
  }
  return byName;
}

/** Turn the `exports` sugar forms into a subpath-keyed object. */
export function normaliseExports(exp, name = 'package') {
  if (exp === undefined) return undefined;
  if (exp === null || typeof exp === 'string' || Array.isArray(exp)) return { '.': exp };
  if (typeof exp !== 'object') throw new ConfigError(`${name}: "exports" must be a string, array, object or null`);
  const keys = Object.keys(exp);
  const dotted = keys.filter((k) => k.startsWith('.'));
  if (dotted.length === 0) return { '.': exp }; // a conditions object for the root
  if (dotted.length !== keys.length) {
    throw new ConfigError(`${name}: "exports" mixes subpath keys and condition keys`);
  }
  return exp;
}

/** True when a target can load something: a string, or a branch that is one. */
function hasTarget(target) {
  if (typeof target === 'string') return true;
  if (Array.isArray(target)) return target.some(hasTarget);
  if (target && typeof target === 'object') return Object.values(target).some(hasTarget);
  return false;
}

/**
 * Resolve `./<subpath>` against a normalised exports object.
 * Returns { status: 'exact' | 'wildcard' | 'blocked' | 'missing', key? }.
 */
export function resolveSubpath(exportsMap, subpath) {
  if (Object.hasOwn(exportsMap, subpath)) {
    return hasTarget(exportsMap[subpath]) ? { status: 'exact', key: subpath } : { status: 'blocked', key: subpath };
  }
  let best = null;
  for (const key of Object.keys(exportsMap)) {
    const star = key.indexOf('*');
    if (star === -1 || key.indexOf('*', star + 1) !== -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (subpath.length < key.length - 1 || !subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    // Node's PATTERN_KEY_COMPARE: the longer prefix wins, then the longer key.
    if (!best || prefix.length > best.prefix.length || (prefix.length === best.prefix.length && key.length > best.key.length)) {
      best = { key, prefix };
    }
  }
  if (!best) return { status: 'missing' };
  return hasTarget(exportsMap[best.key]) ? { status: 'wildcard', key: best.key } : { status: 'blocked', key: best.key };
}

/** Split `@usejunior/name/sub/path` into the package name and `./sub/path`; null for a bare name. */
export function splitSpecifier(spec) {
  if (!spec.startsWith(SCOPE)) return null;
  const parts = spec.split('/');
  if (parts.length < 3 || !parts[1]) return null;
  return { name: `${parts[0]}/${parts[1]}`, subpath: `./${parts.slice(2).join('/')}` };
}

/** Code fences in a Markdown file as { file, text, lineOffset } for extractImports. */
export function markdownFences(text) {
  const out = [];
  const lines = text.split('\n');
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(lines[i]);
    if (!open) {
      if (m) open = { fence: m[1], lang: m[2].toLowerCase(), start: i + 1, body: [] };
    } else if (m && m[1][0] === open.fence[0] && m[1].length >= open.fence.length && !m[2]) {
      const file = FENCE_LANGS.get(open.lang);
      if (file) out.push({ file, text: open.body.join('\n'), lineOffset: open.start });
      open = null;
    } else {
      open.body.push(lines[i]);
    }
  }
  return out;
}

function listMarkdown(root) {
  const md = [];
  const accept = (name) => name.endsWith('.md');
  for (const dir of [...EXTRA_DIRS, 'packages']) walk(path.join(root, dir), md, accept);
  for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isFile() && accept(e.name)) md.push(path.join(root, e.name));
  return md.filter((f) => !f.split(path.sep).includes('_site')).sort();
}

export function analyze(root) {
  const ts = loadTypeScript(root);
  const packages = loadPackages(root);
  const sources = listFiles(root, [...packages.values()].map((p) => p.dir));
  for (const dir of EXTRA_DIRS) walk(path.join(root, dir), sources, (name) => SOURCE_EXT.test(name));
  const units = [...new Set(sources)]
    .filter((f) => !f.split(path.sep).includes('_site'))
    .sort()
    .map((abs) => ({ abs, file: abs, text: fs.readFileSync(abs, 'utf8'), lineOffset: 0 }));
  for (const abs of listMarkdown(root)) {
    for (const fence of markdownFences(fs.readFileSync(abs, 'utf8'))) units.push({ abs, ...fence });
  }
  const results = [];
  for (const unit of units) {
    const rel = toPosix(path.relative(root, unit.abs));
    for (const imp of extractImports(ts, unit.file, unit.text).found) {
      const parsed = splitSpecifier(imp.spec);
      if (!parsed) continue;
      const pkg = packages.get(parsed.name);
      if (!pkg) continue;
      const base = { file: rel, line: imp.line + unit.lineOffset, spec: imp.spec, name: parsed.name };
      if (pkg.exports === undefined) {
        results.push({ ...base, status: 'no-exports' });
        continue;
      }
      results.push({ ...base, ...resolveSubpath(pkg.exports, parsed.subpath), keys: Object.keys(pkg.exports) });
    }
  }
  return { packages, fileCount: new Set(units.map((u) => u.abs)).size, results };
}

export function run(argv, { log = console.log, error = console.error } = {}) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const forbid = [];
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (a === '--forbid-wildcard' && argv[i + 1]) forbid.push(argv[++i]);
    else if (a === '--verbose') verbose = true;
    else {
      error(USAGE);
      return 2;
    }
  }
  let analysis;
  try {
    analysis = analyze(root);
  } catch (err) {
    if (err instanceof ConfigError || err.code === 'ENOENT') {
      error(`package-subpath-imports: ${err.message}`);
      return 2;
    }
    throw err;
  }
  const { packages, fileCount, results } = analysis;
  const forbidden = new Set();
  for (const f of forbid) {
    const name = packages.has(f) ? f : packages.has(SCOPE + f) ? SCOPE + f : null;
    if (!name) {
      error(`package-subpath-imports: --forbid-wildcard ${f}: not a workspace package`);
      return 2;
    }
    forbidden.add(name);
  }
  const where = (r) => `${r.file}:${r.line}: ${r.spec}`;
  const keysOf = (r) => `available keys of ${r.name}: ${r.keys.join(', ')}`;
  const failures = [];
  for (const r of results) {
    if (r.status === 'missing') failures.push(`${where(r)}: no "exports" key matches; ${keysOf(r)}`);
    else if (r.status === 'blocked') failures.push(`${where(r)}: blocked by a null target at key "${r.key}"; ${keysOf(r)}`);
    else if (r.status === 'wildcard' && forbidden.has(r.name)) {
      failures.push(`${where(r)}: matches only the wildcard key "${r.key}", forbidden by --forbid-wildcard; ${keysOf(r)}`);
    }
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  if (verbose) {
    for (const r of results) {
      if (r.status === 'wildcard') log(`wildcard-only: ${where(r)} (key "${r.key}")`);
      else if (r.status === 'no-exports') log(`no exports field (informational): ${where(r)}`);
    }
  }
  for (const f of failures) error(f);
  log(
    `package-subpath-imports: ${fileCount} files, ${results.length} subpath imports of workspace packages: ` +
      `${count('exact')} exact, ${count('wildcard')} wildcard-only, ` +
      `${count('no-exports')} into packages without "exports" (informational), ${failures.length} failing`,
  );
  return failures.length ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
