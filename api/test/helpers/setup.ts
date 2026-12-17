// Vitest setup file: runs in every worker before any test file is imported.
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { takeCoverage } from 'node:v8';
import { afterAll } from 'vitest';
import { dropSchemas, newTestSchema, testDatabaseUrl } from './database.js';

// 1. Isolate the file from real data. src/server.ts connects to DATABASE_URL at startup, so a developer's
//    DATABASE_URL (shell or api/.env) must never reach a test: the API's settings are cleared, and the
//    tests' database is used instead, with a throwaway schema for this file (dropped below). Without a
//    test database, DATABASE_URL stays unset and an API started by a test refuses to start.
//    Tests that need different settings set them before importing src/.
const schema = newTestSchema();
for (const key of [
  'PORT', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'UI_ORIGINS', 'STUDIO_ID', 'LICENSE_PUBLIC_KEY', 'APP_VERSION',
  'MONGODB_URI', 'SEED_PROFILE', 'DATABASE_URL', 'DATABASE_SCHEMA', 'DATA_DIR'
]) {
  delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  // A file that does not exist, so api/.env is never loaded.
  DOTENV_CONFIG_PATH: path.join(tmpdir(), `gym-api-tests-no-such-${randomUUID()}.env`)
});
if (testDatabaseUrl) Object.assign(process.env, { DATABASE_URL: testDatabaseUrl, DATABASE_SCHEMA: schema });

afterAll(async () => {
  // 2. Under `npm run test:coverage`, c8 sets NODE_V8_COVERAGE for every process. Vitest may end its
  //    workers without a normal exit, so V8 would never write the coverage of in-process tests.
  if (process.env.NODE_V8_COVERAGE) takeCoverage();
  // 3. Remove this file's schema (created only if the file started the API in-process).
  await dropSchemas([schema]);
});
