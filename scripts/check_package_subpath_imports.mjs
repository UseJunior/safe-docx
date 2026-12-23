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
 * `require`, `vi.mock` and friends). It scans every source file inside each
 * package directory (wider than the direction check: benchmarks/, examples/
 * and the like too), top-level scripts/, the source files under site/,
 * skills/, examples/ and docs/, and ts/js code fences in Markdown under
 * those folders, packages/ and the repository root. A fence whose info
 * string contains `subpath-check-ignore` (` ```ts subpath-check-ignore `)
 * is skipped, for examples that show an old or made-up import on purpose.
 *
 * Resolution follows Node's PACKAGE_EXPORTS_RESOLVE closely enough for this
 * repository:
 *   - an exact key (without `*`, never for a subpath ending in `/`) wins;
 *     otherwise the key with exactly one `*` whose prefix and suffix surround a NON-EMPTY
 *     capture, preferring the longest prefix, then the longest key;
 *   - the target is resolved in manifest key order under the conditions of
 *     the form the import is written in: `node`, `import`, `default` for
 *     ESM (static, `export from`, dynamic `import()`, `vi.mock`), and
 *     `node`, `require`, `default` for `require`, `require.resolve` and
 *     `import x = require()`; `null` blocks; an array falls through to its
 *     first valid entry; after `*` substitution a target must start with
 *     `./` and contain no `.`, `..` or `node_modules` segment, and the `*`
 *     match itself may not hold one; an array entry with no matching
 *     condition falls through, and only an explicit `null` blocks.
 * Results:
 *   - exact key: passes;
 *   - wildcard-only (matched only through a `*` key such as `./dist/*`): fails;
 *   - package without `exports`: there is no exports-map restriction (the
 *     file must still exist, which this check does not test), so these are
 *     counted as informational, not failures;
 *   - no matching key, a blocked target or an invalid target: fails.
 *
 * It also checks each manifest (#1912). These are gaps:
 *   - `wildcard-export`: a package's `exports` has a `*` key, which makes
 *     files public that nobody chose to publish. Its entry records the key and
 *     its target, so a key pointed at more files is a new gap;
 *   - `no-exports-map`: a published package (one in PUBLISH_DIRS of
 *     check-release-isolation.mjs) has no `exports`, so every file in its
 *     tarball can be imported;
 *   - `unpublished-not-private`: a package is not in PUBLISH_DIRS and not
 *     marked `"private": true`, so nothing says which of the two it is.
 * A gap fails unless scripts/package-surface-gaps.json lists it. A listed gap
 * that no longer exists fails too, so whoever closes one deletes its entry. A
 * duplicate entry is a configuration error.
 *
 * It also fails a named import or re-export, in docx-compare, docx-mcp or
 * docx-markdoc, of a name that `@usejunior/docx-core/revisions` exports, when
 * it comes from the docx-core root or `./node` (#1911; see
 * revisionEntryNames).
 *
 * It also fails an import of an entry that is left out of the tarball
 * (UNPUBLISHED_ENTRIES in lib/unpublished-entries.mjs) in a file that is
 * shipped or shown to readers (#1912; see unpublishedEntryRule). In such a
 * file any string literal or template without substitutions whose value is the
 * entry's specifier fails too, escapes included, so
 * `const entry = '…/testing'; import(entry)` does not pass. A specifier
 * assembled from parts outside an import call is out of scope.
 *
 * Not handled, on purpose: a locally declared function named `require` is
 * read as the CommonJS loader; `import.meta.resolve(...)` and computed
 * specifiers are not read; the `types` condition TypeScript uses for type
 * imports is not modelled.
 *
 * Exit codes: 0 clean, 1 failures, 2 usage or configuration error.
 *
 *   node scripts/check_package_subpath_imports.mjs [--root DIR] [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_DIRS } from './check-release-isolation.mjs';
import { classifyScope, collectEntryFiles, extractImports, loadTypeScript, toPosix, walk } from './check_dependency_direction.mjs';
import { UNPUBLISHED_ENTRIES } from './lib/unpublished-entries.mjs';

const SCOPE = '@usejunior/';
const EXTRA_DIRS = ['site', 'skills', 'examples', 'docs'];
const IGNORE_FENCE = 'subpath-check-ignore';
const CONDITIONS = {
  import: ['node', 'import', 'default'],
  require: ['node', 'require', 'default'],
};
// Node's deprecatedInvalidSegmentRegEx: '.', '..' and 'node_modules' segments, percent-encoded
// too. Empty segments (a trailing or doubled /) only draw a deprecation warning in Node.
const INVALID_SEGMENT = /(^|\\|\/)((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))(\\|\/|$)/i;
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const FENCE_LANGS = new Map([
  ['ts', 'x.ts'], ['typescript', 'x.ts'], ['tsx', 'x.tsx'], ['mts', 'x.mts'], ['cts', 'x.cts'],
  ['js', 'x.js'], ['javascript', 'x.js'], ['jsx', 'x.jsx'], ['mjs', 'x.mjs'], ['cjs', 'x.cjs'],
]);
const USAGE = 'usage: check_package_subpath_imports.mjs [--root DIR] [--verbose]';
const GAPS_REL = 'scripts/package-surface-gaps.json';

class ConfigError extends Error {}

/** Workspace packages by name: directory, `private` flag, parsed `exports` (undefined when absent) and the files the manifest names. */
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
    const entryFiles = new Set();
    collectEntryFiles(pkg, `packages/${dir}`, entryFiles);
    if (pkg.name) byName.set(pkg.name, { dir, private: pkg.private === true, exports: normaliseExports(pkg.exports, pkg.name), entryFiles });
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

/**
 * Node's PACKAGE_TARGET_RESOLVE, reduced to what this check needs.
 * Returns a string (resolved), null (blocked), undefined (no condition
 * matched) or { invalid: reason }.
 */
export function resolveTarget(target, capture, conditions) {
  if (typeof target === 'string') {
    // Node validates the capture itself, even when the target has no `*`.
    if (capture !== undefined && INVALID_SEGMENT.test(capture)) return { invalid: `match "${capture}" has an invalid segment` };
    const resolved = capture === undefined ? target : target.replaceAll('*', capture);
    if (!resolved.startsWith('./')) return { invalid: `target "${resolved}" does not start with "./"` };
    if (INVALID_SEGMENT.test(resolved.slice(2))) return { invalid: `target "${resolved}" has an invalid segment` };
    return resolved;
  }
  if (Array.isArray(target)) {
    let last = undefined;
    for (const item of target) {
      const result = resolveTarget(item, capture, conditions);
      if (typeof result === 'string') return result;
      if (result === null || (result && result.invalid)) last = result;
    }
    // All entries unmatched (undefined): no match, so an enclosing
    // conditions object goes on to its next condition. Only null blocks.
    return last;
  }
  if (target && typeof target === 'object') {
    for (const [key, value] of Object.entries(target)) {
      if (key !== 'default' && !conditions.includes(key)) continue;
      const result = resolveTarget(value, capture, conditions);
      if (result !== undefined) return result;
    }
    return undefined;
  }
  return null;
}

/**
 * Resolve `./<subpath>` against a normalised exports object for one import
 * form (`import` or `require`).
 * Returns { status: 'exact' | 'wildcard' | 'blocked' | 'invalid' | 'missing', key?, reason? }.
 */
export function resolveSubpath(exportsMap, subpath, form = 'import') {
  let key = null;
  let capture;
  // Node: an exact key never matches a subpath ending in `/`.
  if (Object.hasOwn(exportsMap, subpath) && !subpath.includes('*') && !subpath.endsWith('/')) {
    key = subpath;
  } else {
    let bestPrefix = '';
    for (const candidate of Object.keys(exportsMap)) {
      const star = candidate.indexOf('*');
      if (star === -1 || candidate.indexOf('*', star + 1) !== -1) continue;
      const prefix = candidate.slice(0, star);
      const suffix = candidate.slice(star + 1);
      // Node requires subpath.length >= key.length: the capture is non-empty.
      if (subpath.length < candidate.length || !subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
      // Node's PATTERN_KEY_COMPARE: the longer prefix wins, then the longer key.
      if (!key || prefix.length > bestPrefix.length || (prefix.length === bestPrefix.length && candidate.length > key.length)) {
        key = candidate;
        bestPrefix = prefix;
        capture = subpath.slice(prefix.length, subpath.length - suffix.length);
      }
    }
  }
  if (!key) return { status: 'missing' };
  const result = resolveTarget(exportsMap[key], capture, CONDITIONS[form] ?? CONDITIONS.import);
  if (typeof result === 'string') return { status: capture === undefined ? 'exact' : 'wildcard', key };
  if (result && result.invalid) return { status: 'invalid', key, reason: result.invalid };
  return { status: 'blocked', key };
}

/** The gaps in the workspace's manifests (see the header), as { package, gap, key?, target? }. */
export function manifestGaps(packages, publishDirs) {
  const gaps = [];
  for (const { dir, private: isPrivate, exports: map } of packages.values()) {
    const published = publishDirs.includes(`packages/${dir}`);
    for (const [key, target] of Object.entries(map ?? {})) {
      if (key.includes('*')) gaps.push({ package: dir, gap: 'wildcard-export', key, target });
    }
    if (published && map === undefined) gaps.push({ package: dir, gap: 'no-exports-map' });
    if (!published && !isPrivate) gaps.push({ package: dir, gap: 'unpublished-not-private' });
  }
  return gaps;
}

/** Failure lines for gaps that are not listed and for listed gaps that no longer exist. */
function gapFailures(root, packages, publishDirs) {
  const file = path.join(root, GAPS_REL);
  const listed = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).entries : [];
  const describe = (g) => `packages/${g.package}/package.json: ${g.gap}${g.key ? ` "${g.key}": ${JSON.stringify(g.target)}` : ''}`;
  const found = manifestGaps(packages, publishDirs).map(describe);
  const known = listed.map(describe);
  const duplicate = known.find((g, i) => known.indexOf(g) !== i);
  if (duplicate) throw new ConfigError(`${GAPS_REL}: duplicate entry: ${duplicate}`);
  return [
    ...found.filter((g) => !known.includes(g)).map((g) => `${g}: not a known gap in ${GAPS_REL}`),
    ...known.filter((g) => !found.includes(g)).map((g) => `${g}: no longer exists; delete its entry from ${GAPS_REL}`),
  ];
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
    const m = /^\s*(`{3,}|~{3,})\s*(.*)$/.exec(lines[i]);
    if (!open) {
      if (m) {
        const info = m[2].trim().split(/\s+/);
        open = { fence: m[1], lang: info[0].toLowerCase(), ignore: info.includes(IGNORE_FENCE), start: i + 1, body: [] };
      }
    } else if (m && m[1][0] === open.fence[0] && m[1].length >= open.fence.length && !m[2].trim()) {
      const file = open.ignore ? undefined : FENCE_LANGS.get(open.lang);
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

/**
 * Revision names (#1911): docx-compare, docx-mcp and docx-markdoc (the
 * packages in REVISION_ENTRY_CONSUMERS) import every name that
 * `@usejunior/docx-core/revisions` exports from that entry, not from the
 * package root or `./node`, although the root exports many of the same
 * bindings. The names are read from the entry's source, so the rule follows
 * the entry as it grows.
 *
 * Checked: named imports and named re-exports (`import { a }`, `import type
 * { a }`, `export { a } from`), with or without an alias. Not checked:
 * namespace imports and `export *` or `export * as ns` of the root, a default
 * import followed by member access, dynamic `import()`, the type form
 * `import('…').Name`, `require` and `import x = require()`, deep `dist/`
 * paths, relative paths into docx-core's sources, and the factory of a
 * `vi.mock` on the root.
 *
 * The rule must not go quiet when it cannot read the entry. If docx-core's
 * manifest declares `./revisions` and the entry file is missing, or the entry
 * exports something other than `export { … }` lists (the only form read
 * here), does not parse (for example, it holds merge conflict markers), or
 * yields no names, that is a configuration error (exit 2).
 */
export const REVISION_ENTRY = 'packages/docx-core/src/revisions/entry.ts';
export const REVISION_ENTRY_CONSUMERS = ['docx-compare', 'docx-mcp', 'docx-markdoc'];
const REVISION_ROOT_SPECIFIERS = new Set(['@usejunior/docx-core', '@usejunior/docx-core/node']);

const REVISION_ENTRY_MANIFEST = 'packages/docx-core/package.json';

/**
 * Names exported by the revisions entry. Null when the tree has no such entry
 * (no entry file, and docx-core's manifest does not declare `./revisions`).
 * Throws a ConfigError when the entry is declared but cannot be read in full.
 */
export function revisionEntryNames(ts, root) {
  const file = path.join(root, REVISION_ENTRY);
  if (!fs.existsSync(file)) {
    const manifest = path.join(root, REVISION_ENTRY_MANIFEST);
    const exp = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).exports : null;
    if (exp && typeof exp === 'object' && !Array.isArray(exp) && './revisions' in exp) {
      throw new ConfigError(`${REVISION_ENTRY_MANIFEST} declares "./revisions" but ${REVISION_ENTRY} does not exist: point REVISION_ENTRY in this script at the entry's source`);
    }
    return null;
  }
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  // A file that does not parse yields a partial statement list, so a partial name list.
  const syntaxError = sf.parseDiagnostics?.[0];
  if (syntaxError) {
    const line = sf.getLineAndCharacterOfPosition(syntaxError.start ?? 0).line + 1;
    throw new ConfigError(`${REVISION_ENTRY}:${line}: syntax error (${ts.flattenDiagnosticMessageText(syntaxError.messageText, ' ')}); the entry's names cannot be read`);
  }
  const unreadable = (s, what) => new ConfigError(
    `${REVISION_ENTRY}:${sf.getLineAndCharacterOfPosition(s.getStart(sf)).line + 1}: ${what}; this check reads only "export { … }" lists, so it cannot tell which names the entry exports`,
  );
  const names = new Set();
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s)) {
      if (!s.exportClause || !ts.isNamedExports(s.exportClause)) throw unreadable(s, 'an "export *" statement');
      for (const e of s.exportClause.elements) names.add(e.name.text);
    } else if (ts.isExportAssignment(s)) {
      throw unreadable(s, 'a default export');
    } else if (ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      throw unreadable(s, 'an exported declaration');
    }
  }
  if (names.size === 0) throw new ConfigError(`${REVISION_ENTRY} exports no names`);
  return names;
}

/** Named imports or re-exports of revision-entry names from the docx-core root, as { line, spec, names }. */
export function rootImportsOfRevisionNames(ts, file, text, names) {
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  for (const s of sf.statements) {
    if (!(ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) || !s.moduleSpecifier) continue;
    if (!ts.isStringLiteral(s.moduleSpecifier) || !REVISION_ROOT_SPECIFIERS.has(s.moduleSpecifier.text)) continue;
    const bindings = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : s.exportClause;
    if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) continue;
    const hits = bindings.elements.map((e) => (e.propertyName ?? e.name).text).filter((n) => names.has(n));
    if (hits.length) out.push({ line: sf.getLineAndCharacterOfPosition(s.getStart(sf)).line + 1, spec: s.moduleSpecifier.text, names: hits });
  }
  return out;
}

/** Specifiers of the entries that are left out of the tarballs. */
const UNPUBLISHED_SPECIFIERS = UNPUBLISHED_ENTRIES.map((item) => item.package + item.entry.slice(1));

/**
 * Files that packages/<dir>/tsconfig.build.json compiles, repository-relative;
 * null without that config. `exclude` only trims the starting files: tsc also
 * compiles every file they import, so this asks the compiler for its program.
 * Imports that lead into node_modules are not followed, which keeps it quick
 * and independent of whether the packages are built.
 */
function builtFiles(ts, root, dir) {
  const packageRoot = path.join(root, 'packages', dir);
  const configPath = path.join(packageRoot, 'tsconfig.build.json');
  if (!fs.existsSync(configPath)) return null;
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) throw new ConfigError(`cannot read ${configPath}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, packageRoot, undefined, configPath);
  const options = { ...parsed.options, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, compilerOptions, sourceFile) => literals.map((literal) => {
    const mode = ts.getModeForUsageLocation(sourceFile, literal, compilerOptions);
    const found = ts.resolveModuleName(literal.text, containingFile, compilerOptions, host, undefined, redirected, mode);
    return found.resolvedModule?.isExternalLibraryImport ? { resolvedModule: undefined } : found;
  });
  const program = ts.createProgram(parsed.fileNames, options, host);
  return new Set(program.getSourceFiles().map((file) => toPosix(path.relative(root, file.fileName))));
}

/**
 * A function that says whether the file at `rel` (repository-relative, posix)
 * may import an entry that is left out of the tarball. Such an import works in
 * this repository and fails for whoever installs the package, so only code
 * that is not shipped may hold one:
 *   - under packages/<pkg>/src/, a file that the package's build leaves out.
 *     The compiler decides, not the folder's name (builtFiles): a fixtures/
 *     folder that is built is shipped, and so is a file in an excluded folder
 *     that a built file imports. Without tsconfig.build.json, only *.test.*
 *     and *.spec.* files;
 *   - elsewhere in a package, test code as check_dependency_direction.mjs
 *     defines it (classifyScope: scripts/, directories named test…, tool
 *     config files), and benchmark/ and benchmarks/ directories, but never
 *     bin/;
 *   - top-level scripts/.
 * A file that a manifest names is shipped wherever it is. Everything else is
 * refused, including any file or Markdown code fence under site/, skills/,
 * examples/ and docs/, where a reader copies it.
 */
function unpublishedEntryRule(ts, root, entryFiles) {
  const builtByPackage = new Map();
  return (rel) => {
    if (!SOURCE_EXT.test(rel) || entryFiles.has(rel)) return false;
    const [top, dir, ...inside] = rel.split('/');
    if (top === 'scripts') return true;
    if (top !== 'packages' || inside[0] === 'bin') return false;
    if (inside[0] === 'src') {
      if (!builtByPackage.has(dir)) builtByPackage.set(dir, builtFiles(ts, root, dir));
      const built = builtByPackage.get(dir);
      return built ? !built.has(rel) : /\.(?:test|spec)\.[^.]+$/.test(rel);
    }
    return classifyScope(rel, entryFiles) === 'test' || inside.slice(0, -1).some((name) => /^benchmarks?$/.test(name));
  };
}

export function analyze(root) {
  const ts = loadTypeScript(root);
  const packages = loadPackages(root);
  const entryFiles = new Set([...packages.values()].flatMap((pkg) => [...pkg.entryFiles]));
  const sources = [];
  const isSource = (name) => SOURCE_EXT.test(name);
  for (const dir of fs.readdirSync(path.join(root, 'packages')).sort()) walk(path.join(root, 'packages', dir), sources, isSource);
  for (const dir of ['scripts', ...EXTRA_DIRS]) walk(path.join(root, dir), sources, isSource);
  const units = [...new Set(sources)]
    .filter((f) => !f.split(path.sep).includes('_site'))
    .sort()
    .map((abs) => ({ abs, file: abs, text: fs.readFileSync(abs, 'utf8'), lineOffset: 0 }));
  for (const abs of listMarkdown(root)) {
    for (const fence of markdownFences(fs.readFileSync(abs, 'utf8'))) units.push({ abs, ...fence });
  }
  const results = [];
  const revisionNames = revisionEntryNames(ts, root);
  const revisionRootImports = [];
  const unpublishedImports = [];
  const mayImportUnpublishedEntry = unpublishedEntryRule(ts, root, entryFiles);
  for (const unit of units) {
    const rel = toPosix(path.relative(root, unit.abs));
    const owner = rel.split('/');
    if (revisionNames && owner[0] === 'packages' && REVISION_ENTRY_CONSUMERS.includes(owner[1])) {
      for (const hit of rootImportsOfRevisionNames(ts, unit.file, unit.text, revisionNames)) {
        revisionRootImports.push({ file: rel, ...hit, line: hit.line + unit.lineOffset });
      }
    }
    const unpublishedUses = new Map(); // line -> specifier
    const imports = extractImports(ts, unit.file, unit.text, (value, line) => {
      if (UNPUBLISHED_SPECIFIERS.includes(value)) unpublishedUses.set(line(), value);
    }).found;
    // An import call may fold its specifier from parts, which is no single string.
    // (With a string found, the file is reported already; an import over several lines would be reported twice.)
    if (!unpublishedUses.size) for (const imp of imports) if (UNPUBLISHED_SPECIFIERS.includes(imp.spec)) unpublishedUses.set(imp.line, imp.spec);
    if (unpublishedUses.size && !mayImportUnpublishedEntry(rel)) {
      for (const [line, spec] of unpublishedUses) unpublishedImports.push({ file: rel, line: line + unit.lineOffset, spec });
    }
    for (const imp of imports) {
      const parsed = splitSpecifier(imp.spec);
      if (!parsed) continue;
      const pkg = packages.get(parsed.name);
      if (!pkg) continue;
      const base = { file: rel, line: imp.line + unit.lineOffset, spec: imp.spec, name: parsed.name };
      if (pkg.exports === undefined) {
        results.push({ ...base, status: 'no-exports' });
        continue;
      }
      results.push({ ...base, form: imp.form, ...resolveSubpath(pkg.exports, parsed.subpath, imp.form), keys: Object.keys(pkg.exports) });
    }
  }
  return { packages, fileCount: new Set(units.map((u) => u.abs)).size, results, revisionRootImports, unpublishedImports };
}

export function run(argv, { log = console.log, error = console.error, publishDirs = PUBLISH_DIRS } = {}) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (a === '--verbose') verbose = true;
    else {
      error(USAGE);
      return 2;
    }
  }
  let analysis;
  let failures;
  try {
    analysis = analyze(root);
    failures = gapFailures(root, analysis.packages, publishDirs);
  } catch (err) {
    if (err instanceof ConfigError || err.code === 'ENOENT') {
      error(`package-subpath-imports: ${err.message}`);
      return 2;
    }
    throw err;
  }
  const { fileCount, results, revisionRootImports, unpublishedImports } = analysis;
  const where = (r) => `${r.file}:${r.line}: ${r.spec}`;
  const keysOf = (r) => `available keys of ${r.name}: ${r.keys.join(', ')}`;
  for (const r of results) {
    if (r.status === 'missing') failures.push(`${where(r)}: no "exports" key matches; ${keysOf(r)}`);
    else if (r.status === 'blocked') failures.push(`${where(r)}: key "${r.key}" has no target for ${r.form} (null or no matching condition); ${keysOf(r)}`);
    else if (r.status === 'invalid') failures.push(`${where(r)}: key "${r.key}": ${r.reason}; ${keysOf(r)}`);
    else if (r.status === 'wildcard') failures.push(`${where(r)}: matches only the wildcard key "${r.key}"; ${keysOf(r)}`);
  }
  for (const r of revisionRootImports) {
    failures.push(`${r.file}:${r.line}: ${r.spec}: import ${r.names.join(', ')} from '@usejunior/docx-core/revisions' instead (#1911)`);
  }
  for (const r of unpublishedImports) {
    failures.push(`${where(r)}: this entry is left out of the published package, so only code that is not shipped may use it (#1912)`);
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  if (verbose) {
    for (const r of results) if (r.status === 'no-exports') log(`no exports field (informational): ${where(r)}`);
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
