/**
 * Public API report for @usejunior/docx-compare.
 *
 * Writes API_REPORT.md: every export of src/index.ts (the package root) and
 * of each subpath entry in ENTRY_POINTS, with its kind and its
 * full signature (functions), member list (interfaces, classes) or type
 * (aliases, values). The file is checked in, so any change to the public
 * surface appears as a reviewable diff, and `--check` (run by `npm run lint`)
 * fails when the report is stale. Production-hardening plan item 0.7.
 *
 *   node scripts/generate-api-report.mjs --write
 *   node scripts/generate-api-report.mjs --check
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Package export paths and their sources; `./node` re-exports the root. */
const ENTRY_POINTS = [
  { exportPath: '.', source: resolve(packageRoot, 'src/index.ts') },
  { exportPath: './markdoc', source: resolve(packageRoot, 'src/markdoc.ts') },
];
const reportPath = resolve(packageRoot, 'API_REPORT.md');
const mode = process.argv[2] ?? '--check';
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrayAsGenericType;

function fail(message) {
  process.stderr.write(`api-report: ${message}\n`);
  process.exit(1);
}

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

function memberLines(checker, type, location) {
  const lines = [];
  for (const property of checker.getPropertiesOfType(type)) {
    if (!isPublicMember(property)) continue;
    const declaration = property.valueDeclaration ?? property.declarations?.[0] ?? location;
    const propertyType = checker.getTypeOfSymbolAtLocation(property, declaration);
    const signatures = propertyType.getCallSignatures();
    const isMethod = (property.flags & ts.SymbolFlags.Method) !== 0;
    if (isMethod && signatures.length > 0) {
      for (const signature of signatures) {
        lines.push(`${property.name}${checker.signatureToString(signature, undefined, FORMAT)}`);
      }
      continue;
    }
    const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 ? '?' : '';
    const readonly = isReadonly(property) ? 'readonly ' : '';
    lines.push(`${readonly}${property.name}${optional}: ${checker.typeToString(propertyType, declaration, FORMAT)}`);
  }
  return lines.sort();
}

function describe(checker, exported) {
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
      ],
    };
  }
  if (symbol.flags & ts.SymbolFlags.Interface) {
    return { kind: 'interface', lines: memberLines(checker, checker.getDeclaredTypeOfSymbol(symbol), declaration) };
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
}

function render() {
  const program = ts.createProgram(ENTRY_POINTS.map((entry) => entry.source), {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const out = [
    '# `@usejunior/docx-compare` public API report',
    '',
    '<!-- Generated by scripts/generate-api-report.mjs. Do not edit by hand. -->',
    '',
    'Every export of the package root and of each subpath, with its full',
    'signature or members. A change to this file is a change to the public',
    'surface: review it as one.',
    '',
  ];
  for (const { exportPath, source: sourcePath } of ENTRY_POINTS) {
    const source = program.getSourceFile(sourcePath);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    if (!moduleSymbol) fail(`cannot resolve module exports for ${sourcePath}`);
    const entries = checker.getExportsOfModule(moduleSymbol)
      .map((exported) => ({ name: exported.name, ...describe(checker, exported) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const heading = exportPath === '.' ? '' : `# Subpath \`${exportPath}\`\n\n`;
    if (heading) out.push(heading.trimEnd(), '');
    out.push(`Exports: ${entries.length}`, '');
    for (const entry of entries) {
      out.push(`## \`${entry.name}\` (${entry.kind})`, '', '```ts', ...entry.lines, '```', '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}

// A type the package does not export prints as import("<absolute path>");
// write package-relative paths so the report is the same on every machine.
const report = render().split(packageRoot).join('.');
if (mode === '--write') {
  await writeFile(reportPath, report);
  process.stdout.write(`api-report: wrote ${reportPath}\n`);
} else if (mode === '--check') {
  let current = '';
  try {
    current = await readFile(reportPath, 'utf8');
  } catch {
    fail('API_REPORT.md is missing; run `npm run generate:api-report -w @usejunior/docx-compare`');
  }
  if (current !== report) {
    fail('API_REPORT.md is stale: the public surface changed. Review the change, then run `npm run generate:api-report -w @usejunior/docx-compare`');
  }
  process.stdout.write('api-report: API_REPORT.md is current\n');
} else {
  fail(`unknown mode ${mode}; use --write or --check`);
}
