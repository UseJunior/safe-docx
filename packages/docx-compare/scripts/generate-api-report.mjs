/**
 * Public API report for @usejunior/docx-compare.
 *
 * Writes API_REPORT.md: every export of src/index.ts (the package root) and
 * of each subpath entry in ENTRY_POINTS, with its kind and its full signature
 * (functions), member list (interfaces, classes) or type (aliases, values).
 * The generator is shared with the other packages: ../../../scripts/lib/api-report.mjs.
 * `--check` (run by `npm run lint`) fails when the report is stale.
 * Production-hardening plan item 0.7.
 *
 *   node scripts/generate-api-report.mjs --write
 *   node scripts/generate-api-report.mjs --check
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runApiReportCli } from '../../../scripts/lib/api-report.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

await runApiReportCli({
  packageRoot,
  packageName: '@usejunior/docx-compare',
  // Package export paths and their sources; `./node` re-exports the root.
  entryPoints: [
    { exportPath: '.', source: 'src/index.ts' },
    { exportPath: './markdoc', source: 'src/markdoc.ts' },
  ],
});
