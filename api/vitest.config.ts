import { defineConfig } from 'vitest/config';

// Run Vitest through `npm test` (scripts/vitest.mjs): on Windows, a direct `npx vitest` from a
// working directory with a lowercase drive letter fails with "Vitest failed to find the runner".
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Each test file starts its own API process and data directory, so files can run in parallel.
    // Tests inside a file run in order and share that server's state.
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
});
