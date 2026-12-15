// Runs Vitest from the canonical path of api/. `--coverage` as the first argument runs it under c8,
// which merges the V8 coverage of every process (Vitest workers and the API processes the
// integration tests start) and enforces the thresholds in .c8rc.json.
//
// On Windows, starting Vitest from a working directory whose drive letter has the wrong case (VS Code
// terminals often open in `c:\…` instead of `C:\…`) loads Vitest twice, once per spelling, and every
// test file fails with "Vitest failed to find the runner". fs.realpathSync.native returns the canonical
// casing, so this launcher starts Vitest from there. The same canonical path keeps c8's file paths
// consistent. On other platforms it is a plain pass-through.
import { spawn } from 'node:child_process';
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

const child = spawn(process.execPath, command, { cwd: apiRoot, stdio: 'inherit', env });
child.on('exit', (code, signal) => {
  rmSync(testTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
