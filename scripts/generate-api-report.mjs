#!/usr/bin/env node
/**
 * Public API report of a published package (packages/<name>/API_REPORT.md).
 *
 * The report lists every entry of package.json `exports` as written, then
 * every export of each entry with its kind and its full signature
 * (functions), member list (interfaces, classes) or type (aliases, values).
 * A class, function or value that an entry exports only as a type is marked
 * `type-only`: a caller cannot use it at run time. A type that shares its name
 * with a value is marked `value not exported` in the same case. A package without `exports` is reported by its `main`. The file is checked
 * in, so any change to the public surface appears as a reviewable diff, and
 * `--check` (run by each package's `npm run lint`) fails when it is stale.
 *
 * Entries are read from TypeScript source with the compiler API: a target
 * ./dist/<x>.js maps to src/<x>.ts, and a hand-written ./<x>.js to the
 * ./<x>.d.ts beside it. An entry that maps to no file is a configuration
 * error. Imports of another workspace package resolve through that package's
 * built declarations, so run `npm run build` first.
 *
 * A wildcard entry (`./dist/*`) is not itemised; its header line gives the
 * number of modules it exposes, so removing one shows as a diff.
 *
 * An entry that is left out of the tarball (UNPUBLISHED_ENTRIES in
 * lib/unpublished-entries.mjs) is named in the header and not itemised: nobody
 * who installs the package can import it, so a change to its names is not a
 * change to the public surface and must not look like one in the diff.
 *
 * Runs in the package directory (npm scripts do):
 *
 *   node ../../scripts/generate-api-report.mjs --write
 *   node ../../scripts/generate-api-report.mjs --check
 *
 * Exit codes: 0 current or written, 1 stale or missing report, 2 usage or
 * configuration error.
 */

import fs from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTypeScript } from './check_dependency_direction.mjs';
import { normaliseExports } from './check_package_subpath_imports.mjs';
import { isUnpublishedEntry } from './lib/unpublished-entries.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = 'API_REPORT.md';

class ConfigError extends Error {}

function makeDescriber(ts) {
  const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrayAsGenericType;

  function isPublicMember(symbol) {
    return !(symbol.declarations ?? []).some((declaration) => {
      const modifiers = ts.canHaveModifiers(declaration) ? ts.getModifiers(declaration) ?? [] : [];
      return modifiers.some((modifier) =>
        modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword)
        || (declaration.name && ts.isPrivateIdentifier(declaration.name));
    });
  }

  function isReadonly(symbol) {
    return (symbol.declarations ?? []).some((declaration) => {
      const modifiers = ts.canHaveModifiers(declaration) ? ts.getModifiers(declaration) ?? [] : [];
      return modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword);
    });
  }

  function memberLines(checker, type, location, prefix = '') {
    const groups = [];
    for (const property of checker.getPropertiesOfType(type)) {
      if (!isPublicMember(property)) continue;
      // Statics: skip `prototype` and statics inherited from library types
      // (Error.captureStackTrace and the like), which are not this package's surface.
      if (prefix && (property.name === 'prototype' || (property.declarations ?? []).every((declaration) =>
        declaration.getSourceFile().fileName.includes('/node_modules/')))) continue;
      const lines = [];
      groups.push({ name: `${prefix}${property.name}`, lines });
      const declaration = property.valueDeclaration ?? property.declarations?.[0] ?? location;
      const propertyType = checker.getTypeOfSymbolAtLocation(property, declaration);
      const signatures = propertyType.getCallSignatures();
      const isMethod = (property.flags & ts.SymbolFlags.Method) !== 0;
      if (isMethod && signatures.length > 0) {
        for (const signature of signatures) {
          lines.push(`${prefix}${property.name}${checker.signatureToString(signature, undefined, FORMAT)}`);
        }
        continue;
      }
      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 ? '?' : '';
      const readonly = isReadonly(property) ? 'readonly ' : '';
      lines.push(`${prefix}${readonly}${property.name}${optional}: ${checker.typeToString(propertyType, declaration, FORMAT)}`);
    }
    // Sort members by name; keep each member's overloads in declaration order.
    return groups.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).flatMap((group) => group.lines);
  }

  /** Call, construct and index signatures of an interface. */
  function signatureLines(checker, type) {
    return [
      ...checker.getSignaturesOfType(type, ts.SignatureKind.Call)
        .map((signature) => `call ${checker.signatureToString(signature, undefined, FORMAT)}`),
      ...checker.getSignaturesOfType(type, ts.SignatureKind.Construct)
        .map((signature) => `new ${checker.signatureToString(signature, undefined, FORMAT)}`),
      ...checker.getIndexInfosOfType(type).map((info) =>
        `${info.isReadonly ? 'readonly ' : ''}[key: ${checker.typeToString(info.keyType, undefined, FORMAT)}]: ${checker.typeToString(info.type, undefined, FORMAT)}`),
    ];
  }

  return function describe(checker, exported) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const declaration = symbol.declarations?.[0];
    if (symbol.flags & ts.SymbolFlags.Class) {
      const constructorType = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      const instanceType = checker.getDeclaredTypeOfSymbol(symbol);
      const base = instanceType.getBaseTypes?.() ?? [];
      return {
        kind: 'class',
        lines: [
          ...(base.length ? [`extends ${base.map((type) => checker.typeToString(type, declaration, FORMAT)).join(', ')}`] : []),
          ...constructorType.getConstructSignatures().map((signature) =>
            `constructor${checker.signatureToString(signature, undefined, FORMAT)}`),
          ...memberLines(checker, instanceType, declaration),
          ...memberLines(checker, constructorType, declaration, 'static '),
        ],
      };
    }
    if (symbol.flags & ts.SymbolFlags.Interface) {
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      return { kind: 'interface', lines: [...signatureLines(checker, type), ...memberLines(checker, type, declaration)] };
    }
    if (symbol.flags & ts.SymbolFlags.TypeAlias) {
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      return {
        kind: 'type',
        lines: [checker.typeToString(type, declaration, FORMAT | ts.TypeFormatFlags.InTypeAlias)],
      };
    }
    if (symbol.flags & ts.SymbolFlags.Function) {
      const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      return {
        kind: 'function',
        lines: type.getCallSignatures().map((signature) => checker.signatureToString(signature, undefined, FORMAT)),
      };
    }
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    return { kind: 'value', lines: [checker.typeToString(type, declaration, FORMAT)] };
  };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Modules a `./dist/*` export exposes: one emitted .js per compiled source file. */
function wildcardModuleCount(ts, packageRoot) {
  const configPath = resolve(packageRoot, 'tsconfig.build.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) throw new ConfigError(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, packageRoot, undefined, configPath);
  return parsed.fileNames.filter((file) => !file.endsWith('.d.ts')).length;
}

/**
 * The string a target resolves to with no special condition: the target
 * itself, or its `default` branch (searched recursively). `.` may have a
 * `node` branch that points at node.js; the default branch is the portable entry.
 */
function defaultTarget(target) {
  if (typeof target === 'string') return target;
  if (target && typeof target === 'object' && !Array.isArray(target)) return defaultTarget(target.default);
  return null;
}

/** The file that declares a target's exports, relative to the package; null when there is none. */
function sourceFor(packageRoot, target) {
  const built = /^\.\/dist\/(.+)\.js$/.exec(target ?? '');
  const source = built ? `src/${built[1]}.ts` : target?.replace(/^\.\/(.+)\.js$/, '$1.d.ts');
  return source && source !== target && fs.existsSync(resolve(packageRoot, source)) ? source : null;
}

/** Every key of "exports" with each condition path and its target, in manifest order. */
function exportLines(target, key, conditions = []) {
  if (target === null || typeof target === 'string') {
    const path = conditions.length ? ` [${conditions.join(' > ')}]` : '';
    return [`- \`${key}\`${path} → \`${target === null ? 'null' : target}\``];
  }
  if (Array.isArray(target)) return target.flatMap((item, index) => exportLines(item, key, [...conditions, `#${index}`]));
  return Object.entries(target).flatMap(([condition, value]) => exportLines(value, key, [...conditions, condition]));
}

/** Entries re-exporting another entry are listed by what they add to it; the other one comes first in `exports`. */
const ADDITIONS_OVER = { './node': '.' };

/** The report's header lines and its itemised entries, from a package.json. */
function readEntries(ts, packageRoot, manifest) {
  const exportsMap = normaliseExports(manifest.exports, manifest.name);
  const entryPoints = [];
  for (const [exportPath, target] of Object.entries(exportsMap ?? { '.': `./${manifest.main.replace(/^\.\//, '')}` })) {
    if (exportPath.includes('*') || exportPath === './package.json' || isUnpublishedEntry(manifest.name, exportPath)) continue;
    const source = sourceFor(packageRoot, defaultTarget(target));
    if (!source) throw new ConfigError(`${manifest.name}: export ${exportPath} (${JSON.stringify(target)}) does not map to a source file`);
    entryPoints.push({ exportPath, source });
  }
  const names = entryPoints.map((entry) => `\`${entry.exportPath}\``).join(', ');
  if (!exportsMap) {
    return { entryPoints, header: [`package.json has no "exports", so every file in the tarball can be imported. Entry, from "main" (\`${manifest.main}\`): ${names}.`, ''] };
  }
  const wildcards = Object.keys(exportsMap).filter((key) => key.includes('*'));
  const unpublished = Object.keys(exportsMap).filter((key) => isUnpublishedEntry(manifest.name, key));
  return {
    entryPoints,
    header: [
      'package.json "exports", as written:',
      '',
      ...Object.entries(exportsMap).flatMap(([key, target]) => exportLines(target, key)),
      '',
      `Entries, from package.json "exports": ${names}.`,
      '',
      wildcards.length
        ? `Wildcard exports, not itemised here: ${wildcards
          .map((key) => `\`${key}\` → \`${typeof exportsMap[key] === 'string' ? exportsMap[key] : JSON.stringify(exportsMap[key])}\``).join(', ')} (${wildcardModuleCount(ts, packageRoot)} modules).`
        : 'Wildcard exports: none.',
      '',
      ...(unpublished.length
        ? [`Not published, so not itemised here: ${unpublished.map((key) => `\`${key}\``).join(', ')} (test support for this repository; left out of the tarball).`, '']
        : []),
    ],
  };
}

/** Render the report text of the package at `packageRoot` (an absolute path). */
export function renderApiReport(packageRoot) {
  const ts = loadTypeScript(packageRoot);
  const manifest = JSON.parse(fs.readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  const { entryPoints, header } = readEntries(ts, packageRoot, manifest);
  const describe = makeDescriber(ts);
  const sources = entryPoints.map((entry) => resolve(packageRoot, entry.source));
  const program = ts.createProgram(sources, {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const out = [
    `# \`${manifest.name}\` public API report`,
    '',
    '<!-- Generated by scripts/generate-api-report.mjs. Do not edit by hand. -->',
    '',
    'Every export of the package root and of each subpath, with its full',
    'signature or members. A change to this file is a change to the public',
    'surface: review it as one.',
    '',
    ...header,
  ];
  const namesByPath = new Map();
  const bindingsByPath = new Map();
  /**
   * Resolved declaration identity plus value/type meaning of an export. An
   * export can be type-only for an entry (`export type { X }`, anywhere in the
   * re-export chain) although it resolves to a symbol that has a value, so the
   * value meaning is read from the entry's module namespace.
   */
  const binding = (exported, namespace) => {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const meaning = [
      checker.getPropertyOfType(namespace, exported.name) ? 'value' : '',
      symbol.flags & ts.SymbolFlags.Type ? 'type' : '',
    ].filter(Boolean).join('+') || 'type-only';
    return { symbol, meaning, typeOnly: Boolean(symbol.flags & ts.SymbolFlags.Value) && !meaning.startsWith('value') };
  };
  entryPoints.forEach(({ exportPath }, index) => {
    const additionsOver = ADDITIONS_OVER[exportPath];
    const sourcePath = sources[index];
    const source = program.getSourceFile(sourcePath);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    if (!moduleSymbol) throw new ConfigError(`cannot resolve module exports for ${sourcePath}`);
    const exportedSymbols = checker.getExportsOfModule(moduleSymbol);
    namesByPath.set(exportPath, new Set(exportedSymbols.map((exported) => exported.name)));
    const namespace = checker.getTypeOfSymbolAtLocation(moduleSymbol, source);
    const ownBindings = new Map(exportedSymbols.map((exported) => [exported.name, binding(exported, namespace)]));
    bindingsByPath.set(exportPath, ownBindings);
    let shown = exportedSymbols;
    const heading = exportPath === '.' ? '' : `# Subpath \`${exportPath}\`\n\n`;
    if (heading) out.push(heading.trimEnd(), '');
    if (additionsOver !== undefined) {
      const base = namesByPath.get(additionsOver);
      if (!base) throw new ConfigError(`export ${exportPath} is listed as additions over ${additionsOver}, which package.json must export before it`);
      const own = namesByPath.get(exportPath);
      const missing = [...base].filter((name) => !own.has(name)).sort();
      shown = exportedSymbols.filter((exported) => !base.has(exported.name));
      out.push(
        `Re-exports every export of \`${additionsOver}\` (listed above) except ${missing.length}, and adds ${shown.length}.`,
        '',
      );
      if (missing.length) {
        out.push(`Not re-exported from \`${additionsOver}\`:`, '', ...missing.map((name) => `- \`${name}\``), '');
      }
      // A shared name can still be bound to something else (a local export
      // shadowing a star re-export): compare resolved symbols, not names.
      const baseBindings = bindingsByPath.get(additionsOver);
      const differing = [...base].filter((name) => own.has(name)).sort().filter((name) => {
        const a = baseBindings.get(name);
        const b = ownBindings.get(name);
        return a.symbol !== b.symbol || a.meaning !== b.meaning;
      });
      if (differing.length) {
        out.push(`Bound differently from \`${additionsOver}\`: ${differing.length}`, '');
        for (const name of differing) {
          const entry = describe(checker, exportedSymbols.find((exported) => exported.name === name));
          out.push(`## \`${name}\` (${entry.kind}, rebound; ${ownBindings.get(name).meaning} here, ${baseBindings.get(name).meaning} in \`${additionsOver}\`)`, '', '```ts', ...entry.lines, '```', '');
        }
      }
    }
    const entries = shown
      .map((exported) => ({ name: exported.name, ...describe(checker, exported) }))
      .sort(byName);
    out.push(`Exports: ${entries.length}`, '');
    for (const entry of entries) {
      // A name can hold a type and a value (`const X` beside `type X`). Such a
      // name is listed as its type, so what is missing is the value half.
      const mark = entry.kind === 'type' || entry.kind === 'interface' ? 'value not exported' : 'type-only';
      const kind = `${entry.kind}${ownBindings.get(entry.name).typeOnly ? `, ${mark}` : ''}`;
      out.push(`## \`${entry.name}\` (${kind})`, '', '```ts', ...entry.lines, '```', '');
    }
  });
  // A type an entry does not export prints as import("<absolute path>"); write
  // paths relative to the package or the repository, so the report is the same
  // on every machine.
  return `${out.join('\n').trimEnd()}\n`.replaceAll(packageRoot, '.').replaceAll(`${repoRoot}/`, '');
}

/** First line that differs between two texts, for a readable --check failure. */
function firstDifference(expected, actual) {
  const a = expected.split('\n');
  const b = actual.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) {
      const heading = b.slice(0, i + 1).reverse().find((line) => /^#{1,2} /.test(line));
      return `first difference at line ${i + 1}${heading ? `, under ${heading}` : ''}:\n  committed: ${a[i] ?? '<end of file>'}\n  generated: ${b[i] ?? '<end of file>'}`;
    }
  }
  return '';
}

/** Write or verify API_REPORT.md of the package at `packageRoot`; returns the exit code. */
export function run(argv, { packageRoot = process.cwd(), log = console.log, error = console.error } = {}) {
  const [mode, ...rest] = argv;
  if ((mode !== '--write' && mode !== '--check') || rest.length) {
    error('usage: generate-api-report.mjs --write | --check');
    return 2;
  }
  let report;
  try {
    report = renderApiReport(packageRoot);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    error(`api-report: ${err.message}`);
    return 2;
  }
  const reportPath = resolve(packageRoot, REPORT);
  if (mode === '--write') {
    fs.writeFileSync(reportPath, report);
    log(`api-report: wrote ${reportPath}`);
    return 0;
  }
  // A checkout with CRLF line endings must not read as a stale report.
  const current = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current === report) {
    log(`api-report: ${REPORT} is current`);
    return 0;
  }
  error(`api-report: ${REPORT} is ${current ? 'stale: the public surface changed' : 'missing'}. Review the change, then run \`npm run generate:api-report\` in ${packageRoot}\n${firstDifference(current, report)}`);
  return 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
