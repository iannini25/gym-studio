import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const deploymentDirectory = path.dirname(fileURLToPath(import.meta.url));
const backupDirectory = path.join(deploymentDirectory, 'backups');
const snapshotPattern = /^snapshot-[0-9TZ-]+-[a-f0-9]{8}$/;
const databasePattern = /^[a-z0-9-]+\.db$/i;

function readDeploymentSetting(name) {
  const value = process.env[name];
  if (value) return value;
  return readFile(path.join(deploymentDirectory, '.env'), 'utf8')
    .then((contents) => {
      const line = contents.split(/\r?\n/).find((entry) => entry.startsWith(`${name}=`));
      if (!line) return '';
      const raw = line.slice(name.length + 1).trim();
      return raw.startsWith('"') && raw.endsWith('"') || raw.startsWith("'") && raw.endsWith("'")
        ? raw.slice(1, -1)
        : raw;
    })
    .catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
}

function runDocker(args, { capture = false } = {}) {
  const result = spawnSync('docker', args, {
    cwd: deploymentDirectory,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit'
  });
  if (capture && result.stdout) process.stdout.write(result.stdout);
  if (capture && result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} failed with exit code ${result.status ?? 'unknown'}.`);
  return result.stdout || '';
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifySnapshot(snapshotPath) {
  const manifestPath = path.join(snapshotPath, 'manifest.json');
  if (!(await lstat(manifestPath)).isFile()) throw new Error('Backup manifest is missing or is not a regular file.');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Backup manifest is invalid or unsupported.');
  }

  for (const file of manifest.files) {
    if (!databasePattern.test(file.name) || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error('Backup manifest contains an invalid database entry.');
    }
    const filePath = path.join(snapshotPath, file.name);
    if (!(await lstat(filePath)).isFile() || await sha256(filePath) !== file.sha256) {
      throw new Error(`Backup checksum mismatch for ${file.name}.`);
    }
  }
}

async function pruneSnapshots(destination, retentionCount) {
  const snapshots = (await readdir(destination, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && snapshotPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();

  for (const expired of snapshots.slice(retentionCount)) {
    await rm(path.join(destination, expired), { recursive: true, force: false });
    console.log(`Removed expired off-host backup: ${expired}`);
  }
}

async function createOffHostBackup() {
  const configuredDestination = await readDeploymentSetting('BACKUP_DESTINATION');
  if (!configuredDestination) {
    throw new Error('Set BACKUP_DESTINATION in deployment/.env to a customer-controlled mounted or network storage path.');
  }
  if (!path.isAbsolute(configuredDestination)) {
    throw new Error('BACKUP_DESTINATION must be an absolute path.');
  }

  const retentionInput = await readDeploymentSetting('BACKUP_RETENTION_COUNT');
  const retentionCount = retentionInput ? Number(retentionInput) : 30;
  if (!Number.isSafeInteger(retentionCount) || retentionCount < 1) {
    throw new Error('BACKUP_RETENTION_COUNT must be a positive integer.');
  }

  await mkdir(configuredDestination, { recursive: true, mode: 0o700 });
  const destination = await realpath(configuredDestination);
  const resolvedDeployment = await realpath(deploymentDirectory);
  const relative = path.relative(resolvedDeployment, destination);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('BACKUP_DESTINATION must resolve outside the deployment directory to avoid treating a local copy as off-host storage.');
  }

  let stopped = false;
  let backupFailure;
  let snapshotId;
  try {
    runDocker(['compose', '-f', 'compose.yaml', 'stop', 'api']);
    stopped = true;
    const output = runDocker([
      'compose', '-f', 'compose.yaml', 'run', '--rm', '--no-deps', 'api',
      'node', '/app/api/scripts/data-maintenance.mjs', 'backup'
    ], { capture: true });
    snapshotId = output.match(/Backup created: (snapshot-[0-9TZ-]+-[a-f0-9]{8})/)?.[1];
    if (!snapshotId) throw new Error('Backup completed without reporting a valid snapshot ID.');
  } catch (error) {
    backupFailure = error;
  } finally {
    if (stopped) {
      try {
        runDocker(['compose', '-f', 'compose.yaml', 'start', 'api']);
      } catch (restartError) {
        backupFailure = backupFailure
          ? new AggregateError([backupFailure, restartError], 'Backup failed and the API could not be restarted.')
          : restartError;
      }
    }
  }
  if (backupFailure) throw backupFailure;

  const source = path.join(backupDirectory, snapshotId);
  const target = path.join(destination, snapshotId);
  const staging = path.join(destination, `.${snapshotId}.copying-${randomUUID()}`);
  if (!(await lstat(source)).isDirectory()) throw new Error(`Backup snapshot was not found: ${snapshotId}`);
  await verifySnapshot(source);
  try {
    await lstat(target);
    throw new Error(`An off-host snapshot already exists: ${snapshotId}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  try {
    await cp(source, staging, { recursive: true, errorOnExist: true, force: false });
    await verifySnapshot(staging);
    await rename(staging, target);
    await pruneSnapshots(destination, retentionCount);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  console.log(`Off-host backup verified: ${target}`);
}

createOffHostBackup().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Off-host backup failed.');
  process.exitCode = 1;
});
