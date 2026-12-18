/**
 * Public API report for @usejunior/docx-core.
 *
 * Writes API_REPORT.md: every export of the `.` entry (src/index.ts) with its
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

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runApiReportCli } from '../../../scripts/lib/api-report.mjs';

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

const wildcardKeys = Object.keys(packageJson.exports ?? {}).filter((key) => key.includes('*'));
const wildcardLine = wildcardKeys.length
  ? `Wildcard exports (${wildcardKeys.map((key) => `\`${key}\``).join(', ')}) expose ${wildcardModuleCount()} modules, not itemised here.`
  : 'Wildcard exports: none.';

await runApiReportCli({
  packageRoot,
  packageName: '@usejunior/docx-core',
  entryPoints: [
    { exportPath: '.', source: 'src/index.ts' },
    // Under the `node` condition `.` resolves to this entry too.
    { exportPath: './node', source: 'src/node.ts', additionsOver: '.' },
  ],
  extraHeaderLines: [wildcardLine, ''],
});
