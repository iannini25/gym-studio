// Runs Vitest from the canonical path of api/.
//
// On Windows, starting Vitest from a working directory whose drive letter has the wrong case (VS Code
// terminals often open in `c:\…` instead of `C:\…`) loads Vitest twice, once per spelling, and every
// test file fails with "Vitest failed to find the runner". fs.realpathSync.native returns the canonical
// casing, so this launcher starts Vitest from there. On other platforms it is a plain pass-through.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const vitestBin = path.join(apiRoot, 'node_modules', 'vitest', 'vitest.mjs');

const child = spawn(process.execPath, [vitestBin, ...process.argv.slice(2)], { cwd: apiRoot, stdio: 'inherit' });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
