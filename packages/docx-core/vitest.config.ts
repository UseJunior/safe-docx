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
      '@usejunior/docx-core/revisions': resolve(__dirname, 'src/revisions/entry.ts'),
      '@usejunior/docx-core/testing': resolve(__dirname, 'src/testing/entry.ts'),
      '@usejunior/docx-core': resolve(__dirname, 'src/index.ts'),
      '@usejunior/docx-compare/testing': resolve(__dirname, '../docx-compare/src/testing/entry.ts'),
      '@usejunior/docx-compare': resolve(__dirname, '../docx-compare/src/index.ts'),
    },
  },
  test: {
    // Vitest's 5-second default measures a busy machine, not the test: slow runs of
    // passing tests have failed CI and a release. A test's own limit still wins.
    testTimeout: 60_000,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'test-primitives/**/*.test.ts'],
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
        // Local-only LibreOffice accept/reject oracle driver: its core (driving headless
        // LibreOffice via an injected macro) cannot run in CI, which installs no LibreOffice, so it
        // would otherwise sink package coverage. The gated voter exercises it locally; see
        // local-only LibreOffice oracle integration tests.
        'src/integration/libreoffice-oracle.ts',
      ],
    },
    setupFiles: [resolve(__dirname, '../docx-core/src/runtime/node-capture.ts')],
  },
});
