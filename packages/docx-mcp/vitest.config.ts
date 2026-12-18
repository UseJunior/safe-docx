import { defineConfig } from 'vitest/config';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const pathRootsSetup = resolve(__dirname, 'src/testing/setup-path-roots.ts');

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/**/*.ts'],
      reporter: ['text', 'json', 'html', 'json-summary'],
      exclude: [
        'node_modules',
        'dist',
        'src/**/*.test.ts',
        // Keep runtime coverage focused on MCP/session code paths.
        'src/testing/**',
        'src/conformance/**',
      ],
    },
    setupFiles: [pathRootsSetup],
  },
});
