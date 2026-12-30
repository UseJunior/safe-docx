import { defineConfig } from 'vitest/config';

// Test discovery stays on vitest defaults; this file only sets the test time limit.
export default defineConfig({
  test: {
    // Vitest's 5-second default measures a busy machine, not the test: slow runs of
    // passing tests have failed CI and a release. A test's own limit still wins.
    testTimeout: 60_000,
  },
});
