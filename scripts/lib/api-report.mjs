/**
 * Shared generator for the per-package public API reports
 * (packages/<name>/API_REPORT.md).
 *
 * The report lists every export of each package entry with its kind and its
 * full signature (functions), member list (interfaces, classes) or type
 * (aliases, values). It is read from TypeScript source with the compiler API,
 * so it needs no build of the package itself; a package whose source imports
 * another workspace package resolves that import through the other package's
 * built declarations. The file is checked in, so any change to the public
 * surface appears as a reviewable diff, and `--check` (run by each package's
 * `npm run lint`) fails when the report is stale.
 *
 * Each package keeps a small scripts/generate-api-report.mjs that names its
 * entries and calls runApiReportCli.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const FAIL_PREFIX = 'api-report';

function fail(message, code = 1) {
  process.stderr.write(`${FAIL_PREFIX}: ${message}\n`);
  process.exit(code);
}

/** Configuration errors (an entry that cannot be mapped, a bad option) exit 2. */
export function failConfig(message) {
  fail(message, 2);
}

/**
 * Load the TypeScript compiler the way the calling package would resolve it,
 * so the report is produced by the same compiler version as its typecheck.
 */
function loadTypeScript(packageRoot) {
  return createRequire(resolve(packageRoot, 'package.json'))('typescript');
}

/**
 * `detailed` (opt-in; docx-core uses it) adds what the original format left
 * out: public static class members, interface call/construct/index
 * signatures, and overloads kept in declaration order within a member. It is
 * off by default so existing reports keep their exact bytes.
 */
function makeDescriber(ts, detailed = false) {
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
    if (!detailed) return groups.flatMap((group) => group.lines).sort();
    // Sort members by name; keep each member's overloads in declaration order.
    return groups.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).flatMap((group) => group.lines);
  }

  /** Call, construct and index signatures of an interface (detailed mode only). */
  function signatureLines(checker, type) {
    if (!detailed) return [];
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
          ...(detailed ? memberLines(checker, constructorType, declaration, 'static ') : []),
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

/**
 * Render the report text.
 *
 * @param {object} options
 * @param {string} options.packageRoot absolute path of the package
 * @param {string} options.packageName e.g. `@usejunior/docx-compare`
 * @param {Array<{exportPath: string, source: string, additionsOver?: string}>} options.entryPoints
 *   `source` is relative to packageRoot. With `additionsOver`, the entry is
 *   rendered as the exports it adds to that other entry (which it must fully
 *   re-export); a root export it drops is listed as missing.
 * @param {string[]} [options.extraHeaderLines] lines added after the preamble
 */
export function renderApiReport({ packageRoot, packageName, entryPoints, extraHeaderLines = [], detailed = false }) {
  const ts = loadTypeScript(packageRoot);
  const describe = makeDescriber(ts, detailed);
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
    `# \`${packageName}\` public API report`,
    '',
    '<!-- Generated by scripts/generate-api-report.mjs. Do not edit by hand. -->',
    '',
    'Every export of the package root and of each subpath, with its full',
    'signature or members. A change to this file is a change to the public',
    'surface: review it as one.',
    '',
    ...extraHeaderLines,
  ];
  const namesByPath = new Map();
  const bindingsByPath = new Map();
  /** Resolved declaration identity plus value/type meaning of an export. */
  const binding = (exported) => {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    // `export type { X }` / `export { type X }` make X type-only for this
    // entry even though it resolves to the same symbol as a value export.
    const typeOnly = (exported.declarations ?? []).some((declaration) =>
      (ts.isExportSpecifier(declaration) && (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly))
      || (ts.isImportSpecifier?.(declaration) && declaration.isTypeOnly));
    const meaning = [
      !typeOnly && symbol.flags & ts.SymbolFlags.Value ? 'value' : '',
      symbol.flags & ts.SymbolFlags.Type ? 'type' : '',
    ].filter(Boolean).join('+');
    return { symbol, meaning };
  };
  entryPoints.forEach(({ exportPath, additionsOver }, index) => {
    const sourcePath = sources[index];
    const source = program.getSourceFile(sourcePath);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    if (!moduleSymbol) fail(`cannot resolve module exports for ${sourcePath}`);
    const exportedSymbols = checker.getExportsOfModule(moduleSymbol);
    namesByPath.set(exportPath, new Set(exportedSymbols.map((exported) => exported.name)));
    bindingsByPath.set(exportPath, new Map(exportedSymbols.map((exported) => [exported.name, binding(exported)])));
    let shown = exportedSymbols;
    const heading = exportPath === '.' ? '' : `# Subpath \`${exportPath}\`\n\n`;
    if (heading) out.push(heading.trimEnd(), '');
    if (additionsOver !== undefined) {
      const base = namesByPath.get(additionsOver);
      if (!base) fail(`entry ${exportPath} names additionsOver ${additionsOver}, which must be listed before it`);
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
      const ownBindings = bindingsByPath.get(exportPath);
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
      out.push(`## \`${entry.name}\` (${entry.kind})`, '', '```ts', ...entry.lines, '```', '');
    }
  });
  // A type the package does not export prints as import("<absolute path>");
  // write package-relative paths so the report is the same on every machine.
  return `${out.join('\n').trimEnd()}\n`.split(packageRoot).join('.');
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

/** Parse --write / --check from argv and write or verify API_REPORT.md. */
export async function runApiReportCli(options, argv = process.argv.slice(2)) {
  const mode = argv[0] ?? '--check';
  const reportPath = resolve(options.packageRoot, 'API_REPORT.md');
  const regenerate = `npm run generate:api-report -w ${options.packageName}`;
  if (mode !== '--write' && mode !== '--check') fail(`unknown mode ${mode}; use --write or --check`);
  const report = renderApiReport(options);
  if (mode === '--write') {
    await writeFile(reportPath, report);
    process.stdout.write(`api-report: wrote ${reportPath}\n`);
    return;
  }
  let current = '';
  try {
    // A checkout with CRLF line endings must not read as a stale report.
    current = (await readFile(reportPath, 'utf8')).replace(/\r\n/g, '\n');
  } catch {
    fail(`API_REPORT.md is missing; run \`${regenerate}\``);
  }
  if (current !== report) {
    fail(`API_REPORT.md is stale: the public surface changed. Review the change, then run \`${regenerate}\`\n${firstDifference(current, report)}`);
  }
  process.stdout.write('api-report: API_REPORT.md is current\n');
}
