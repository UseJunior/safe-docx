#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const TEST_PATH_RE = /^packages\/[^/]+\/(src|test)\/.+\.test\.ts$/;
// Packages that use plain Vitest.
const ALLURE_EXEMPT_PACKAGES = new Set(['docx-markdoc', 'docx-release-verifier', 'docx-render-verifier', 'google-docs-core', 'odf-core', 'safe-docx-mcpb']);

const helperImportRe = /from\s+['"][^'"]*allure-test\.(?:js|ts)['"]/;
// The allure-test-factory package is the source of the shared helpers; its
// self-tests construct the wrappers in-process via createAllureTestHelpers,
// so they satisfy the "use the shared wrappers" rule without an import.
const factoryConstructorRe = /\bcreateAllureTestHelpers\s*\(/;
const wrapperReferenceRe = /\b(itAllure|testAllure)\b/;
const epicWrapperAssignmentRe =
  /(?:const|let|var)\s+\w+\s*=\s*(?:itAllure|testAllure)\.(?:epic\(\s*['"`][^'"`]+['"`]\s*\)|withLabels\(\s*\{[\s\S]*?\bepic\s*:)/m;
const inlineEpicUsageRe =
  /\b(?:itAllure|testAllure)\.epic\(\s*['"`][^'"`]+['"`]\s*\)\s*\(/;
const inlineWithLabelsEpicUsageRe =
  /\b(?:itAllure|testAllure)\.withLabels\(\s*\{[\s\S]*?\bepic\s*:/m;
const directEpicUsageRe = /\ballure\.epic\(/;
const featureAssignmentRe =
  /\.withLabels\(\s*\{[\s\S]*?\bfeature\s*:/m;
const directFeatureUsageRe = /\ballure\.feature\(/;
const openSpecFeatureConstRe = /const\s+TEST_FEATURE\s*=\s*['"`][^'"`]+['"`]/;
const legacyReadableTagRe = /['"`]lawyer-readable['"`]/;
const slugFeatureValueRe = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i;
const withLabelsFeatureLiteralRe = /\.withLabels\(\s*\{[\s\S]*?\bfeature\s*:\s*(['"`])([^'"`]+)\1[\s\S]*?\}\s*\)/g;
const directFeatureLiteralRe = /\ballure\.feature\(\s*(['"`])([^'"`]+)\1\s*\)/g;
const FEATURE_LABEL_ACRONYMS = new Set(['AI', 'API', 'AST', 'CLI', 'DOCX', 'ID', 'JSON', 'MCP', 'MCPB', 'OOXML', 'SDK', 'UI', 'WML', 'XML']);

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'coverage') {
        continue;
      }
      walk(absolute, out);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.test.ts')) continue;
    const relative = absolute.slice(`${ROOT}/`.length);
    if (!TEST_PATH_RE.test(relative)) continue;
    // Skip packages exempt from allure migration.
    const pkgName = relative.split('/')[1];
    if (ALLURE_EXEMPT_PACKAGES.has(pkgName)) continue;
    out.push(relative);
  }
}

function discoverTestFiles() {
  const files = [];
  walk(join(ROOT, 'packages'), files);
  return [...new Set(files)].sort();
}

function normalizeInputFiles(rawFiles) {
  const normalized = rawFiles
    .map((file) => file.trim())
    .filter((file) => file.length > 0)
    .map((file) => file.replace(/^\.\//, ''))
    .filter((file) => TEST_PATH_RE.test(file));
  return [...new Set(normalized)].sort();
}

function parseVitestImports(body) {
  const imports = [];
  const vitestImportRe = /import\s*\{([^}]*)\}\s*from\s*['"]vitest['"]/g;
  let match = vitestImportRe.exec(body);
  while (match) {
    imports.push(
      ...match[1]
        .split(',')
        .map((specifier) => specifier.trim())
        .filter(Boolean)
        .map((specifier) => specifier.split(/\s+as\s+/)[0]?.trim())
        .filter(Boolean),
    );
    match = vitestImportRe.exec(body);
  }
  return imports;
}

function toReadableFeatureLabel(value) {
  const raw = value.trim();
  if (!slugFeatureValueRe.test(raw)) {
    return raw;
  }
  return raw
    .split(/[-_]+/)
    .filter(Boolean)
    .map((segment) => {
      const upper = segment.toUpperCase();
      if (FEATURE_LABEL_ACRONYMS.has(upper)) {
        return upper;
      }
      if (/^\d+$/.test(segment)) {
        return segment;
      }
      return segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase();
    })
    .join(' ');
}

function findSlugFeatureLiteralValues(body) {
  const values = new Set();

  for (const re of [withLabelsFeatureLiteralRe, directFeatureLiteralRe]) {
    re.lastIndex = 0;
    let match = re.exec(body);
    while (match) {
      const featureValue = match[2]?.trim() ?? '';
      if (slugFeatureValueRe.test(featureValue)) {
        values.add(featureValue);
      }
      match = re.exec(body);
    }
  }

  return [...values].sort();
}
// Strip string-literal contents (backticks, single, double) so that
// regex-based checks below don't false-positive on fixture source code
// embedded as strings — e.g., AST-extractor tests that pass synthetic
// `.openspec(...)` snippets as template-literal inputs.
function stripStringLiterals(body) {
  return body
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

function validateFile(relativePath) {
  const absolutePath = join(ROOT, relativePath);
  const body = readFileSync(absolutePath, 'utf-8');
  const codeOnlyBody = stripStringLiterals(body);
  const errors = [];
  const isAllureFile = relativePath.endsWith('.allure.test.ts');
  const isOpenSpecTraceabilityFile = /\.openspec\(/.test(codeOnlyBody);

  if (!helperImportRe.test(body) && !factoryConstructorRe.test(body)) {
    errors.push('must import the shared Allure helper (`allure-test`).');
  }

  if (!wrapperReferenceRe.test(body)) {
    errors.push('must reference `itAllure` or `testAllure`.');
  }

  if (isAllureFile) {
    const hasEpicAssignment =
      epicWrapperAssignmentRe.test(body)
      || inlineEpicUsageRe.test(body)
      || inlineWithLabelsEpicUsageRe.test(body)
      || directEpicUsageRe.test(body);
    if (!hasEpicAssignment) {
      errors.push('`*.allure.test.ts` must assign an explicit epic using `.epic(...)` or `.withLabels({ epic: ... })`.');
    }

    if (!(featureAssignmentRe.test(body) || directFeatureUsageRe.test(body))) {
      errors.push('`*.allure.test.ts` must assign a feature label using `.withLabels({ feature: ... })`.');
    }
  }

  const vitestImports = parseVitestImports(body);
  if (vitestImports.includes('it') || vitestImports.includes('test')) {
    errors.push('must not import plain `it`/`test` from `vitest`; use Allure wrappers.');
  }

  if (isOpenSpecTraceabilityFile && !openSpecFeatureConstRe.test(body)) {
    errors.push('OpenSpec traceability tests must declare `const TEST_FEATURE = ...` for deterministic mapping.');
  }

  if (legacyReadableTagRe.test(body)) {
    errors.push('must use `human-readable` tag; `lawyer-readable` is deprecated.');
  }

  const slugFeatureLiteralValues = findSlugFeatureLiteralValues(body);
  if (slugFeatureLiteralValues.length > 0) {
    const suggestions = slugFeatureLiteralValues
      .map((value) => `"${value}" -> "${toReadableFeatureLabel(value)}"`)
      .join(', ');
    errors.push(`feature labels must be reader-friendly (Title Case) instead of slug literals: ${suggestions}.`);
  }

  return errors;
}

const cliFiles = normalizeInputFiles(process.argv.slice(2));
const filesToCheck = cliFiles.length > 0 ? cliFiles : discoverTestFiles();

if (filesToCheck.length === 0) {
  process.exit(0);
}

const failures = [];
for (const file of filesToCheck) {
  const errors = validateFile(file);
  if (errors.length > 0) {
    failures.push({ file, errors });
  }
}

if (failures.length > 0) {
  console.error('Allure label coverage check failed.\n');
  for (const failure of failures) {
    console.error(`- ${failure.file}`);
    for (const error of failure.errors) {
      console.error(`  - ${error}`);
    }
  }
  console.error('\nExpected outcome: tests emit Epic/Feature/Story via shared wrappers for Allure v3.');
  process.exit(1);
}
