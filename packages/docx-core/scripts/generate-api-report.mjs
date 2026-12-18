/**
 * Public API report for @usejunior/docx-core.
 *
 * Writes API_REPORT.md for each entry of package.json `exports` (mapped from
 * ./dist/<x>.js to src/<x>.ts; an unmappable entry exits 2): every export of the `.` entry (src/index.ts) with its
 * kind and its full signature (functions), member list (interfaces, classes)
 * or type (aliases, values), and what the `./node` entry (src/node.ts) adds
 * to it. The generator is shared with docx-compare:
 * ../../../scripts/lib/api-report.mjs. It reads source, so it needs no build.
 *
 * The `./dist/*` wildcard export is not itemised. Its header line gives the
 * number of modules it exposes (one per source file tsconfig.build.json
 * compiles), so removing the wildcard (#1912) shows as a diff here.
 *
 *   node scripts/generate-api-report.mjs --write
 *   node scripts/generate-api-report.mjs --check
 */

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failConfig, runApiReportCli } from '../../../scripts/lib/api-report.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));

/** Modules a `./dist/*` export exposes: one emitted .js per compiled source file. */
function wildcardModuleCount() {
  const ts = createRequire(resolve(packageRoot, 'package.json'))('typescript');
  const configPath = resolve(packageRoot, 'tsconfig.build.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, packageRoot, undefined, configPath);
  return parsed.fileNames.filter((file) => !file.endsWith('.d.ts')).length;
}

/**
 * The string a target resolves to with no special condition: the target
 * itself, or its `default` branch (searched recursively). `.` has a `node`
 * branch that points at node.js; the default branch is the portable entry.
 */
function defaultTarget(target) {
  if (typeof target === 'string') return target;
  if (target && typeof target === 'object' && !Array.isArray(target)) return defaultTarget(target.default);
  return null;
}

/** Map a built target (./dist/x.js) back to its source (src/x.ts). */
function sourceFor(target) {
  const match = /^\.\/dist\/(.+)\.js$/.exec(target ?? '');
  return match ? `src/${match[1]}.ts` : null;
}

const exportsMap = packageJson.exports ?? {};
const wildcardKeys = Object.keys(exportsMap).filter((key) => key.includes('*'));
const wildcardLine = wildcardKeys.length
  ? `Wildcard exports, not itemised here: ${wildcardKeys
    .map((key) => `\`${key}\` → \`${typeof exportsMap[key] === "string" ? exportsMap[key] : JSON.stringify(exportsMap[key])}\``).join(', ')} (${wildcardModuleCount()} modules).`
  : 'Wildcard exports: none.';

/** Entries re-exporting another entry are listed by what they add to it. */
const ADDITIONS_OVER = { './node': '.' };
const entryPoints = [];
for (const [exportPath, target] of Object.entries(exportsMap)) {
  if (exportPath.includes('*') || exportPath === './package.json') continue;
  const source = sourceFor(defaultTarget(target));
  if (!source || !existsSync(resolve(packageRoot, source))) {
    failConfig(`export ${exportPath} (${JSON.stringify(target)}) does not map to a source file under src/`);
  }
  entryPoints.push({ exportPath, source, ...(ADDITIONS_OVER[exportPath] ? { additionsOver: ADDITIONS_OVER[exportPath] } : {}) });
}
for (const [exportPath, over] of Object.entries(ADDITIONS_OVER)) {
  if (entryPoints.some((entry) => entry.exportPath === exportPath) && !entryPoints.some((entry) => entry.exportPath === over)) {
    failConfig(`export ${exportPath} is listed as additions over ${over}, which package.json does not export`);
  }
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
const exportsLines = Object.entries(exportsMap).flatMap(([key, target]) => exportLines(target, key));

await runApiReportCli({
  packageRoot,
  packageName: '@usejunior/docx-core',
  entryPoints,
  extraHeaderLines: ['package.json "exports", as written:', '', ...exportsLines, '', `Entries, from package.json "exports": ${entryPoints.map((entry) => `\`${entry.exportPath}\``).join(', ')}.`, '', wildcardLine, ''],
  detailed: true,
});
