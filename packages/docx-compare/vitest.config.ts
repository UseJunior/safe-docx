import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { randomUUID } from 'node:crypto';

// One id per test invocation, inherited by every worker: LibreOffice-backed suites share a
// single launchability probe per run instead of one per worker (issue #1037).
process.env.SAFE_DOCX_SOFFICE_RUN_ID ??= randomUUID();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default defineConfig({
  resolve: {
    alias: {
      // Subpath aliases must precede the bare package alias, which would
      // otherwise rewrite '@usejunior/docx-core/revisions' to '<root>/index.ts/revisions'.
      '@usejunior/docx-core/revisions': resolve(__dirname, '../docx-core/src/revisions/entry.ts'),
      '@usejunior/docx-core/testing': resolve(__dirname, '../docx-core/src/testing/entry.ts'),
      '@usejunior/docx-core': resolve(__dirname, '../docx-core/src/index.ts'),
      '@usejunior/docx-compare': resolve(__dirname, 'src/index.ts'),
    },
  },
  test: {
    // Vitest's 5-second default measures a busy machine, not the test: slow runs of
    // passing tests have failed CI and a release. A test's own limit still wins.
    testTimeout: 60_000,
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
        'src/testing/**',
        'src/benchmark/**',
      ],
    },
    setupFiles: [resolve(__dirname, '../docx-core/src/runtime/node-capture.ts')],
  },
});
