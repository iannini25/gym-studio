#!/usr/bin/env node
// Runs the whole app locally with one command: API, UI and the PostgreSQL database.
//
//   npm start                     dev seed, local processes (API watch + Vite)
//   npm start -- -demo            demo seed, local processes
//   npm start -- -docker          dev seed, everything in Docker (compose.local.yaml)
//   npm start -- -docker -demo    demo seed, everything in Docker
//   add -reset                    wipe that profile's data first, so it reseeds
//
// Each seed profile keeps its own data. Locally: a schema per profile (dev, demo) in DATABASE_URL, or,
// when that is unset, in a PostgreSQL container this script starts (gym-studio-postgres, data in the
// Docker volume of the same name; stopped again on exit). In Docker: a database volume per profile.
// The API seeds an empty store from database/seeds/<profile>/ (SEED_PROFILE).
// This is a local-development tool, not a deployment.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

// Local-only sign-in, used when neither the shell nor api/.env sets ADMIN_EMAIL/ADMIN_PASSWORD.
const LOCAL_ADMIN = { ADMIN_EMAIL: 'admin@studio.test', ADMIN_PASSWORD: 'local-admin-password' };
const API_PORT = 5000;
const UI_PORT = 5173;
const DOCKER_UI_PORT = 8080;
// The local PostgreSQL container, used when DATABASE_URL is not set.
const LOCAL_DB = { container: 'gym-studio-postgres', volume: 'gym-studio-postgres', port: 55432, user: 'gym', password: 'gym', database: 'gym' };

const USAGE = `Usage: npm start -- [-dev | -demo] [-docker] [-reset]

  -dev      Seed with the small development data set (default)
  -demo     Seed with the full demo data set
  -docker   Build and run the API and UI in Docker instead of local processes
  -reset    Delete this profile's data first, so it is reseeded on start
  -help     Show this help

Local:  UI http://localhost:${UI_PORT}, API http://localhost:${API_PORT}/api, data in schema <profile> of
        DATABASE_URL, or of a local PostgreSQL container (needs Docker) when DATABASE_URL is unset
Docker: UI http://localhost:${DOCKER_UI_PORT} (API behind it at /api), data in a Docker volume per profile`;

// `npm start -demo` (no `--`) keeps the flag for npm itself, which passes it on only as
// npm_config_demo=true (and drops -dev, a legacy npm option; dev is the default anyway).
function flagsFromNpm() {
  return ['demo', 'docker', 'reset']
    .filter((flag) => process.env[`npm_config_${flag}`] === 'true')
    .map((flag) => `-${flag}`);
}

// The child npm processes would warn about these unknown options again.
const baseEnv = { ...process.env };
for (const flag of ['demo', 'docker', 'reset']) delete baseEnv[`npm_config_${flag}`];

function parseArgs(argv) {
  const options = { profile: 'dev', docker: false, reset: false };
  const profiles = new Set();
  for (const raw of [...argv, ...flagsFromNpm()]) {
    const arg = raw.replace(/^-{1,2}/, '').toLowerCase();
    if (arg === 'dev' || arg === 'demo') profiles.add(arg);
    else if (arg === 'docker') options.docker = true;
    else if (arg === 'reset') options.reset = true;
    else if (arg === 'help' || arg === 'h' || arg === '?') {
      console.log(USAGE);
      process.exit(0);
    } else fail(`Unknown option "${raw}".\n\n${USAGE}`);
  }
  if (profiles.size > 1) fail('Choose either -dev or -demo, not both.');
  if (profiles.size === 1) options.profile = [...profiles][0];
  return options;
}

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function log(message) {
  console.log(`\x1b[36m[run]\x1b[0m ${message}`);
}

// KEY=VALUE lines of api/.env, so its settings win over the local defaults (dotenv semantics:
// the shell environment wins over both).
function readApiEnvFile() {
  const file = path.join(root, 'api', '.env');
  if (!fs.existsSync(file)) return {};
  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

function canListen(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, host);
  });
}

// Both addresses: on Windows a wildcard listen succeeds even while Docker holds 127.0.0.1:<port>.
async function portIsFree(port) {
  return (await canListen(port, '127.0.0.1')) && (await canListen(port));
}

async function requireFreePorts(ports, hint = 'Stop whatever is using it (an earlier run?) and try again.') {
  for (const [port, what] of ports) {
    if (!(await portIsFree(port))) fail(`Port ${port} (${what}) is already in use. ${hint}`);
  }
}

async function waitFor(url, timeoutMs, isRunning) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isRunning()) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

function banner(lines) {
  const width = Math.max(...lines.map((line) => line.length));
  const rule = '─'.repeat(width + 2);
  console.log(`\n\x1b[32m┌${rule}┐`);
  for (const line of lines) console.log(`│ ${line.padEnd(width)} │`);
  console.log(`└${rule}┘\x1b[0m\n`);
}

function signInLine(env) {
  return `Sign in:  ${env.ADMIN_EMAIL} / ${env.ADMIN_PASSWORD}`;
}

// ── Local processes ──────────────────────────────────────────────────────────────────────────

function npm(args, cwd, options = {}) {
  // npm is a .cmd shim on Windows, which only starts through a shell, so it gets one command line.
  // The arguments are fixed words without spaces; cwd carries any path with spaces.
  return isWindows
    ? spawn(['npm', ...args].join(' '), { cwd, shell: true, ...options })
    : spawn('npm', args, { cwd, ...options });
}

function ensureDependencies() {
  for (const pkg of ['api', 'ui']) {
    if (fs.existsSync(path.join(root, pkg, 'node_modules'))) continue;
    log(`Installing ${pkg} dependencies (first run)...`);
    const cwd = path.join(root, pkg);
    const result = isWindows
      ? spawnSync('npm ci', { cwd, stdio: 'inherit', shell: true })
      : spawnSync('npm', ['ci'], { cwd, stdio: 'inherit' });
    if (result.status !== 0) fail(`npm ci failed in ${pkg}/.`);
  }
}

function pipeWithPrefix(stream, prefix, target) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) target.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => {
    if (pending) target.write(`${prefix} ${pending}\n`);
  });
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
}

// ── Local PostgreSQL ─────────────────────────────────────────────────────────────────────────

/** Starts (or reuses) the local PostgreSQL container and returns its connection URL. */
async function startLocalDatabase() {
  const docker = findDocker();
  if (spawnSync(docker, ['info'], { stdio: 'ignore' }).status !== 0) {
    fail('DATABASE_URL is not set and the Docker engine is not running. Start Docker Desktop, or set DATABASE_URL (shell or api/.env) to a PostgreSQL database.');
  }
  const state = spawnSync(docker, ['inspect', '--format', '{{.State.Running}}', LOCAL_DB.container], { encoding: 'utf8' });
  if (state.status !== 0) {
    await requireFreePorts([[LOCAL_DB.port, 'PostgreSQL']]);
    log(`Starting PostgreSQL in Docker (container ${LOCAL_DB.container}, data in volume ${LOCAL_DB.volume})...`);
    const created = spawnSync(docker, [
      'run', '--detach', '--name', LOCAL_DB.container,
      '--env', `POSTGRES_USER=${LOCAL_DB.user}`, '--env', `POSTGRES_PASSWORD=${LOCAL_DB.password}`, '--env', `POSTGRES_DB=${LOCAL_DB.database}`,
      '--volume', `${LOCAL_DB.volume}:/var/lib/postgresql/data`,
      '--publish', `127.0.0.1:${LOCAL_DB.port}:5432`,
      'postgres:17-alpine'
    ], { stdio: 'inherit' });
    if (created.status !== 0) fail('Could not start the PostgreSQL container.');
  } else if (state.stdout.trim() !== 'true') {
    log(`Starting PostgreSQL in Docker (container ${LOCAL_DB.container})...`);
    if (spawnSync(docker, ['start', LOCAL_DB.container], { stdio: 'ignore' }).status !== 0) fail('Could not start the PostgreSQL container.');
  }
  // The image first runs a temporary server on a socket only; TCP answers once it is ready for use.
  const deadline = Date.now() + 60_000;
  while (spawnSync(docker, ['exec', LOCAL_DB.container, 'pg_isready', '--host', '127.0.0.1', '--username', LOCAL_DB.user], { stdio: 'ignore' }).status !== 0) {
    if (Date.now() > deadline) fail('PostgreSQL did not become ready within 60 seconds.');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return {
    url: `postgresql://${LOCAL_DB.user}:${LOCAL_DB.password}@127.0.0.1:${LOCAL_DB.port}/${LOCAL_DB.database}`,
    stop: () => spawnSync(docker, ['stop', LOCAL_DB.container], { stdio: 'ignore' })
  };
}

/** Removes a profile's schema, so the API seeds it again. */
async function dropSchema(url, schema) {
  const pg = createRequire(path.join(root, 'api', 'package.json'))('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await client.end();
  }
}

async function runLocal({ profile, reset }) {
  const fileEnv = readApiEnvFile();
  const effective = (key) => process.env[key] ?? fileEnv[key];

  const apiPort = Number(effective('PORT') || API_PORT);
  await requireFreePorts([[apiPort, 'API'], [UI_PORT, 'UI']]);
  ensureDependencies();

  const configuredUrl = effective('DATABASE_URL');
  const database = configuredUrl ? { url: configuredUrl, stop: () => {} } : await startLocalDatabase();
  const schema = effective('DATABASE_SCHEMA') || profile;
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) fail(`DATABASE_SCHEMA must be a plain lower-case name, not "${schema}".`);
  const where = configuredUrl ? `schema ${schema} of DATABASE_URL` : `schema ${schema} in container ${LOCAL_DB.container}`;
  if (reset) {
    log(`Dropping ${where} so the ${profile} seed is loaded again...`);
    await dropSchema(database.url, schema);
  }

  const usingLocalAdmin = !effective('ADMIN_EMAIL') && !effective('ADMIN_PASSWORD');
  const apiEnv = {
    ...baseEnv,
    SEED_PROFILE: profile,
    DATABASE_URL: database.url,
    DATABASE_SCHEMA: schema,
    ...(usingLocalAdmin ? LOCAL_ADMIN : {})
  };
  const color = process.stdout.isTTY ? { FORCE_COLOR: '1' } : {};
  const uiEnv = { ...baseEnv, ...color, VITE_API_URL: `http://localhost:${apiPort}/api` };

  log(`Starting the API and UI with the ${profile} seed (data: ${where})...`);
  const children = [
    { name: 'api', prefix: '\x1b[35m[api]\x1b[0m', child: npm(['run', 'dev'], path.join(root, 'api'), { env: { ...apiEnv, ...color }, detached: !isWindows }) },
    { name: 'ui', prefix: '\x1b[33m[ui] \x1b[0m', child: npm(['run', 'dev', '--', '--port', String(UI_PORT), '--strictPort'], path.join(root, 'ui'), { env: uiEnv, detached: !isWindows }) }
  ];

  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    log('Stopping...');
    for (const { child } of children) killTree(child);
    setTimeout(() => {
      database.stop();
      process.exit(code);
    }, 500);
  };

  for (const { name, prefix, child } of children) {
    pipeWithPrefix(child.stdout, prefix, process.stdout);
    pipeWithPrefix(child.stderr, prefix, process.stderr);
    child.on('exit', (code) => {
      if (stopping) return;
      log(`The ${name} process exited (code ${code ?? 'signal'}); stopping the other one.`);
      stop(code || 1);
    });
  }
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));

  const running = () => !stopping;
  const apiUp = await waitFor(`http://localhost:${apiPort}/api/health`, 90_000, running);
  const uiUp = apiUp && (await waitFor(`http://localhost:${UI_PORT}/`, 60_000, running));
  if (stopping) return;
  if (!apiUp || !uiUp) {
    log(`The ${apiUp ? 'UI' : 'API'} did not come up in time; see the output above.`);
    return stop(1);
  }

  banner([
    `Gym Studio is running locally (${profile} seed)`,
    '',
    `UI:       http://localhost:${UI_PORT}`,
    `API:      http://localhost:${apiPort}/api`,
    `Data:     ${where} (PostgreSQL)`,
    usingLocalAdmin ? signInLine(LOCAL_ADMIN) : 'Sign in:  ADMIN_EMAIL / ADMIN_PASSWORD from your env or api/.env',
    '',
    'Press Ctrl+C to stop.'
  ]);
}

// ── Docker ───────────────────────────────────────────────────────────────────────────────────

function findDocker() {
  const probe = spawnSync('docker', ['--version'], { stdio: 'ignore', shell: false });
  if (probe.status === 0) return 'docker';
  // Docker Desktop on Windows installs here; a terminal opened before the install lacks it on PATH.
  // Its helpers (docker-credential-desktop, the compose plugin) must be on PATH too.
  const desktopBin = 'C:\\Program Files\\Docker\\Docker\\resources\\bin';
  if (isWindows && fs.existsSync(path.join(desktopBin, 'docker.exe'))) {
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
    const withDocker = `${desktopBin}${path.delimiter}${process.env[pathKey] ?? ''}`;
    process.env[pathKey] = withDocker;
    baseEnv[pathKey] = withDocker;
    return path.join(desktopBin, 'docker.exe');
  }
  return fail('Docker was not found. Install Docker Desktop (or Docker Engine with Compose) and start it.');
}

async function runDocker({ profile, reset }) {
  const docker = findDocker();
  const project = `gym-studio-${profile}`;
  const compose = ['compose', '-f', path.join(root, 'compose.local.yaml'), '-p', project];
  const run = (args, options = {}) => spawnSync(docker, [...compose, ...args], { cwd: root, stdio: 'inherit', ...options });

  if (spawnSync(docker, ['info'], { stdio: 'ignore' }).status !== 0) {
    fail('The Docker engine is not running. Start Docker Desktop and try again.');
  }

  const env = {
    ...baseEnv,
    SEED_PROFILE: profile,
    UI_PORT: String(DOCKER_UI_PORT),
    ADMIN_EMAIL: process.env.ADMIN_EMAIL ?? LOCAL_ADMIN.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? LOCAL_ADMIN.ADMIN_PASSWORD
  };

  if (reset) {
    log(`Removing the ${project} containers and database volume so the ${profile} seed is loaded again...`);
    run(['down', '--volumes', '--remove-orphans'], { env });
  } else {
    // Restarting the same profile is fine; anything else on the port is a conflict.
    run(['down', '--remove-orphans'], { env, stdio: 'ignore' });
  }
  const other = profile === 'dev' ? 'demo' : 'dev';
  await requireFreePorts(
    [[DOCKER_UI_PORT, 'UI in Docker']],
    `If the ${other} stack is running, stop it first: docker compose -p gym-studio-${other} down`
  );

  log(`Building and starting the containers with the ${profile} seed (first build takes a few minutes)...`);
  const child = spawn(docker, [...compose, 'up', '--build', '--remove-orphans'], { cwd: root, stdio: 'inherit', env });

  let exited = false;
  child.on('exit', (code) => {
    exited = true;
    process.exit(code ?? 0);
  });
  // Compose stops the containers itself on Ctrl+C; keep this process alive until it has.
  process.on('SIGINT', () => {});

  const up = await waitFor(`http://localhost:${DOCKER_UI_PORT}/api/health`, 600_000, () => !exited);
  if (!up || exited) return;
  banner([
    `Gym Studio is running in Docker (${profile} seed)`,
    '',
    `UI:       http://localhost:${DOCKER_UI_PORT}`,
    `API:      http://localhost:${DOCKER_UI_PORT}/api (through the UI's nginx)`,
    `Data:     Docker volume ${project}_pgdata (PostgreSQL)`,
    signInLine(env),
    '',
    `Press Ctrl+C to stop. Remove everything: docker compose -p ${project} down --volumes`
  ]);
}

const options = parseArgs(process.argv.slice(2));
await (options.docker ? runDocker(options) : runLocal(options));
