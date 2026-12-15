import { defineConfig } from 'vitest/config';

// Run Vitest through the npm scripts (scripts/vitest.mjs): on Windows, a direct `npx vitest` from a
// working directory with a lowercase drive letter fails with "Vitest failed to find the runner".
export default defineConfig({
  test: {
    server: {
      deps: {
        // Load the API's own modules natively through tsx instead of Vite's transform. Unit tests then
        // run src/ exactly as the server does, the same module instances are shared with the code under
        // test (so vi.spyOn on an exported datastore reaches the routes), and c8 can merge their V8
        // coverage with that of the API processes the integration tests start.
        external: [/[\\/]api[\\/]src[\\/]/]
      }
    },
    include: ['test/**/*.test.ts'],
    execArgv: ['--import', 'tsx'],
    setupFiles: ['test/helpers/setup.ts'],
    // Each test file runs in its own worker. Integration files start their own API process and data
    // directory; unit files that need a server start one in-process (test/helpers/in-process.ts).
    // Tests inside a file run in order and share that state.
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
});
