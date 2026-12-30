import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Vitest's 5-second default measures a busy machine, not the test: slow runs of
    // passing tests have failed CI and a release. A test's own limit still wins.
    testTimeout: 60_000,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
