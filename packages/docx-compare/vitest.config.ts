import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { createRequire } from 'module';
import { existsSync } from 'fs';
import { randomUUID } from 'node:crypto';

// One id per test invocation, inherited by every worker: LibreOffice-backed suites share a
// single launchability probe per run instead of one per worker (issue #1037).
process.env.SAFE_DOCX_SOFFICE_RUN_ID ??= randomUUID();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);

function resolveAllureEntry(kind: 'setup' | 'reporter'): string | null {
  try {
    return require.resolve(`allure-vitest/${kind}`);
  } catch {
    // Fall through to workspace-level fallback paths.
  }

  const fallbackCandidates = [
    resolve(__dirname, '../safe-docx/node_modules/allure-vitest/dist', `${kind}.js`),
    resolve(__dirname, '../docx-primitives/node_modules/allure-vitest/dist', `${kind}.js`),
    resolve(__dirname, '../../frontend/node_modules/allure-vitest/dist', `${kind}.js`),
  ];

  for (const candidate of fallbackCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  return null;
}

const allureSetup = resolveAllureEntry('setup');
const allureReporter = resolveAllureEntry('reporter');
const hasAllure = Boolean(allureSetup && allureReporter);
const allureResultsDir = resolve(__dirname, 'allure-results');

if (!hasAllure) {
  // eslint-disable-next-line no-console
  console.warn('[docx-comparison] allure-vitest not found; running Vitest with default reporter only.');
}

export default defineConfig({
  resolve: {
    alias: {
      '@usejunior/docx-core': resolve(__dirname, '../docx-core/src/index.ts'),
      '@usejunior/docx-compare': resolve(__dirname, 'src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: [
      'src/tagged/**/*.traceability.test.ts',
      'src/integration/real-corpus-paragraph-deletion.test.ts',
      'src/integration/strategy-differential-manifest.corpus.test.ts',
      'src/integration/taggedTreeMinimality.corpus.test.ts',
      'src/integration/real-corpus-bookmark-inventory.corpus.test.ts',
      'src/integration/final-package-proof.corpus.test.ts',
      'src/integration/redline-quality-ratchet.corpus.test.ts',
      'src/integration/authored-pairs.corpus.test.ts',
      'src/integration/authored-pairs-reader.corpus.test.ts',
      'src/integration/redaction.corpus.test.ts',
    ],
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/**/*.ts'],
      reporter: ['text', 'json', 'html', 'json-summary'],
      exclude: [
        'node_modules',
        'dist',
        'src/**/*.test.ts',
        'src/**/*.allure.test.ts',
        'src/testing/**',
        'src/benchmark/**',
      ],
    },
    setupFiles: [resolve(__dirname, '../docx-core/src/runtime/node-capture.ts'), ...(hasAllure ? [allureSetup!] : [])],
    reporters: hasAllure
      ? [
          'default',
          [
            '@usejunior/allure-test-factory/compat-reporter',
            {
              innerReporterPath: allureReporter!,
              resultsDir: allureResultsDir,
              cleanResultsDir: true,
              packageName: 'DOCX Comparison',
              packageNameOverrides: { 'test-primitives': 'DOCX Primitives' },
            },
          ],
        ]
      : ['default'],
  },
});
