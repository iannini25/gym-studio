// Runs Vitest from the canonical path of api/. `--coverage` as the first argument runs it under c8,
// which merges the V8 coverage of every process (Vitest workers and the API processes the
// integration tests start) and enforces the thresholds in .c8rc.json.
//
// On Windows, starting Vitest from a working directory whose drive letter has the wrong case (VS Code
// terminals often open in `c:\…` instead of `C:\…`) loads Vitest twice, once per spelling, and every
// test file fails with "Vitest failed to find the runner". fs.realpathSync.native returns the canonical
// casing, so this launcher starts Vitest from there. The same canonical path keeps c8's file paths
// consistent.
//
// PostgreSQL: the PostgreSQL adapter's tests need a server in TEST_DATABASE_URL. When it is unset, the
// launcher starts a throwaway one in Docker (data in memory, a random local port) and removes it when
// the run ends. CI sets TEST_DATABASE_URL to its service container. Without Docker and without the
// variable the other tests still run, and the PostgreSQL tests fail with instructions.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const vitestBin = path.join(apiRoot, 'node_modules', 'vitest', 'vitest.mjs');
const c8Bin = path.join(apiRoot, 'node_modules', 'c8', 'bin', 'c8.js');

const args = process.argv.slice(2);
const coverage = args[0] === '--coverage';
const command = coverage
  ? [c8Bin, process.execPath, vitestBin, ...args.slice(1)]
  : [vitestBin, ...args];

// One temporary root per run. Test workers create their data directories inside it (see
// test/helpers/setup.ts); it is removed only after every worker has exited, because NeDB may still be
// loading files in a worker when that worker's last test finishes.
const testTmp = mkdtempSync(path.join(tmpdir(), 'gym-api-tests-'));
const env = { ...process.env, GYM_API_TEST_TMP: testTmp };

const POSTGRES_IMAGE = 'postgres:17-alpine';
let postgresContainer = null;

function docker(...dockerArgs) {
  const result = spawnSync('docker', dockerArgs, { encoding: 'utf-8' });
  return { ok: !result.error && result.status === 0, output: (result.stdout ?? '').trim(), error: (result.stderr ?? '').trim() };
}

function startPostgres() {
  if (!docker('info', '--format', '{{.ServerVersion}}').ok) {
    console.warn('[tests] Docker is not available and TEST_DATABASE_URL is not set: the PostgreSQL tests will fail.');
    return;
  }
  const run = docker(
    'run', '--detach', '--rm', '--label', 'gym-studio-api-tests',
    '--env', 'POSTGRES_USER=test', '--env', 'POSTGRES_PASSWORD=test', '--env', 'POSTGRES_DB=test',
    '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data',
    POSTGRES_IMAGE, '-c', 'fsync=off', '-c', 'max_connections=300'
  );
  if (!run.ok) {
    console.warn(`[tests] Could not start PostgreSQL in Docker: ${run.error}`);
    return;
  }
  postgresContainer = run.output;
  // The image first runs a temporary server that listens only on a socket; TCP answers once it is final.
  const deadline = Date.now() + 60_000;
  while (!docker('exec', postgresContainer, 'pg_isready', '--host', '127.0.0.1', '--username', 'test').ok) {
    if (Date.now() > deadline) {
      stopPostgres();
      console.warn('[tests] PostgreSQL in Docker did not become ready within 60 seconds.');
      return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  const port = docker('port', postgresContainer, '5432/tcp').output.split('\n')[0].split(':').pop();
  env.TEST_DATABASE_URL = `postgresql://test:test@127.0.0.1:${port}/test`;
}

function stopPostgres() {
  if (postgresContainer) docker('stop', '--time', '1', postgresContainer);
  postgresContainer = null;
}

if (!env.TEST_DATABASE_URL) startPostgres();

const child = spawn(process.execPath, command, { cwd: apiRoot, stdio: 'inherit', env });
// Ctrl+C reaches Vitest too: wait for it to exit, so the container is removed after it.
const waitForVitest = () => {};
process.on('SIGINT', waitForVitest);
child.on('exit', (code, signal) => {
  stopPostgres();
  process.off('SIGINT', waitForVitest);
  rmSync(testTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
