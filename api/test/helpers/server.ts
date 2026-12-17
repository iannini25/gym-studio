// Starts the real API as a child process against a throwaway schema in the tests' PostgreSQL.
//
// The suite is deliberately black-box (HTTP only, no imports from src/): it is the
// parity baseline for milestones 6.1–6.3, so it must keep passing while the
// persistence layer behind the routes is replaced.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dropSchemas, newTestSchema, testDatabaseUrl } from './database.js';

const API_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STARTUP_TIMEOUT_MS = 45_000;
const EXIT_HOOK = pathToFileURL(path.join(API_ROOT, 'test', 'helpers', 'exit-on-disconnect.mjs')).href;

export const ADMIN = {
  email: 'admin@suite.test',
  password: 'suite-admin-password-1'
};

// Settings the API reads. They are stripped from the inherited environment so a
// developer's shell or api/.env can never leak into a test run.
const API_ENV_KEYS = [
  'PORT',
  'DATA_DIR',
  'DATABASE_URL',
  'DATABASE_SCHEMA',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'UI_ORIGINS',
  'STUDIO_ID',
  'NODE_ENV',
  'LICENSE_PUBLIC_KEY',
  'APP_VERSION',
  'MONGODB_URI',
  'SEED_PROFILE'
];

export interface TestServer {
  baseUrl: string;
  /** The PostgreSQL schema that holds this API's data. */
  schema: string;
  output(): string;
  stop(): Promise<void>;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export async function startServer(extraEnv: Record<string, string> = {}): Promise<TestServer> {
  const schema = newTestSchema();
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of API_ENV_KEYS) delete env[key];
  Object.assign(env, {
    NODE_ENV: 'test',
    PORT: String(port),
    // Without a test database the API refuses to start, which fails the test with its output.
    ...(testDatabaseUrl ? { DATABASE_URL: testDatabaseUrl } : {}),
    DATABASE_SCHEMA: schema,
    ADMIN_EMAIL: ADMIN.email,
    ADMIN_PASSWORD: ADMIN.password,
    // Point dotenv at a file that does not exist so api/.env is never loaded.
    DOTENV_CONFIG_PATH: path.join(tmpdir(), `gym-api-tests-no-such-${randomUUID()}.env`)
  }, extraEnv);

  // `node --import tsx` keeps the API in a single process. The IPC channel lets stop() ask it to exit
  // normally (see exit-on-disconnect.mjs). That matters for `npm run test:coverage`: c8 sets
  // NODE_V8_COVERAGE, this process inherits it, and V8 writes coverage only on a normal exit.
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', EXIT_HOOK, 'src/server.ts'], {
    cwd: API_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  let output = '';
  child.stdout!.on('data', (chunk) => { output += chunk; });
  child.stderr!.on('data', (chunk) => { output += chunk; });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let hasExited = false;
  void exited.then(() => { hasExited = true; });

  const baseUrl = `http://127.0.0.1:${port}`;
  const stop = async (): Promise<void> => {
    if (!hasExited) {
      if (child.connected) child.disconnect();
      const forced = setTimeout(() => child.kill(), 10_000);
      await exited;
      clearTimeout(forced);
    }
    await dropSchemas([schema]);
  };

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (hasExited) {
      await stop();
      throw new Error(`API exited during startup:\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return { baseUrl, schema, output: () => output, stop };
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  throw new Error(`API did not become healthy within ${STARTUP_TIMEOUT_MS} ms:\n${output}`);
}
