// Vitest setup file: runs in every worker before any test file is imported.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { takeCoverage } from 'node:v8';
import { afterAll } from 'vitest';

// 1. Isolate the worker from real data. src/db.ts opens its datastores at import time, in DATA_DIR or,
//    when that is unset, in the real database/data/. Any test that imports src/ (even indirectly, for
//    example through src/branding.ts) would otherwise open and rewrite the real files. Every worker
//    gets its own throwaway directory, and the API's settings are cleared so a developer's shell or
//    api/.env cannot leak in. Tests that need different settings set them before importing src/.
//    The directory lives in the run's temporary root, which scripts/vitest.mjs removes after all
//    workers have exited (deleting it here could race NeDB, which may still be loading files).
const workerDataDir = mkdtempSync(path.join(process.env.GYM_API_TEST_TMP ?? tmpdir(), 'worker-'));
for (const key of ['PORT', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'UI_ORIGINS', 'STUDIO_ID', 'LICENSE_PUBLIC_KEY', 'APP_VERSION', 'MONGODB_URI', 'SEED_PROFILE']) {
  delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATA_DIR: workerDataDir,
  DOTENV_CONFIG_PATH: path.join(workerDataDir, 'no-such.env')
});

afterAll(() => {
  // 2. Under `npm run test:coverage`, c8 sets NODE_V8_COVERAGE for every process. Vitest may end its
  //    workers without a normal exit, so V8 would never write the coverage of in-process tests.
  if (process.env.NODE_V8_COVERAGE) takeCoverage();
});
