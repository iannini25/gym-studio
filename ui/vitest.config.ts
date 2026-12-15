import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// Run through the npm scripts (scripts/vitest.mjs): on Windows, a direct `npx vitest` from a working
// directory with a lowercase drive letter fails with "Vitest failed to find the runner".
export default mergeConfig(viteConfig, defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    // Same results on every machine. Tests that are about time zones set TZ themselves.
    env: { TZ: 'UTC' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      // Type declarations only; no runtime code.
      exclude: ['src/types/index.ts'],
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 100, statements: 100, functions: 100, branches: 100 }
    }
  }
}));
