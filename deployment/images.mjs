import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const deploymentDirectory = path.dirname(fileURLToPath(import.meta.url));
const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const bundleFiles = ['compose.yaml', 'nginx.conf', '.env.example', 'install.mjs', 'images.mjs'];

function parseOptions(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (!['--signing-key', '--public-key', '--version'].includes(name) || !args[index + 1]) {
      throw new Error(`Unexpected or incomplete option: ${name}`);
    }
    options[name.slice(2)] = args[index + 1];
    index += 1;
  }
  return options;
}

function runDocker(args) {
  const result = spawnSync('docker', args, {
    cwd: deploymentDirectory,
    encoding: 'utf8',
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} failed with exit code ${result.status ?? 'unknown'}.`);
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function assertEd25519Key(key, expectedType) {
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`The release ${expectedType} must be Ed25519.`);
  return key;
}

async function readDefaultVersion() {
  const env = await readFile(path.join(deploymentDirectory, '.env'), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return env.match(/^APP_VERSION=(.+)$/m)?.[1]?.trim() || '1.0.0';
}

async function exportBundle(destinationInput, options) {
  if (!destinationInput || !options['signing-key']) {
    throw new Error('Usage: node images.mjs export <new-bundle-directory> --signing-key <offline-private-key.pem> [--version <semver>]');
  }
  const version = options.version || await readDefaultVersion();
  if (!semverPattern.test(version)) throw new Error('Release version must be semantic versioning (for example 1.0.1).');

  const destination = path.resolve(destinationInput);
  await mkdir(destination, { recursive: false });
  try {
    const images = [`gym-studio-api:${version}`, `gym-studio-ui:${version}`];
    runDocker(['save', '--output', path.join(destination, 'images.tar'), ...images]);

    for (const name of bundleFiles) {
      const source = path.join(deploymentDirectory, name);
      if (!(await lstat(source)).isFile()) throw new Error(`Required air-gapped deployment file is missing: ${name}`);
      if (name === '.env.example') {
        const example = await readFile(source, 'utf8');
        const versionedExample = /^APP_VERSION=.*$/m.test(example)
          ? example.replace(/^APP_VERSION=.*$/m, `APP_VERSION=${version}`)
          : `${example.trimEnd()}\nAPP_VERSION=${version}\n`;
        await writeFile(path.join(destination, name), versionedExample, { flag: 'wx' });
      } else {
        await cp(source, path.join(destination, name), { errorOnExist: true, force: false });
      }
    }

    const files = [];
    for (const name of ['images.tar', ...bundleFiles].sort()) {
      files.push({ name, sha256: await sha256(path.join(destination, name)) });
    }
    const manifestBytes = Buffer.from(`${JSON.stringify({
      schemaVersion: 1,
      applicationVersion: version,
      createdAt: new Date().toISOString(),
      images,
      files
    }, null, 2)}\n`);
    const privateKey = assertEd25519Key(createPrivateKey(await readFile(path.resolve(options['signing-key']))), 'signing key');
    await writeFile(path.join(destination, 'release-manifest.json'), manifestBytes, { flag: 'wx' });
    await writeFile(path.join(destination, 'release-manifest.sig'), sign(null, manifestBytes, privateKey).toString('base64'), { flag: 'wx' });
    console.log(`Signed air-gapped release bundle created: ${destination}`);
    console.log('Keep the signing private key offline. Customers must verify the bundle against the vendor public key.');
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

async function importBundle(bundleInput, options) {
  if (!bundleInput || !options['public-key']) {
    throw new Error('Usage: node images.mjs import <bundle-directory> --public-key <trusted-vendor-public-key.pem>');
  }
  const bundle = path.resolve(bundleInput);
  const manifestPath = path.join(bundle, 'release-manifest.json');
  const signaturePath = path.join(bundle, 'release-manifest.sig');
  const manifestBytes = await readFile(manifestPath);
  const signature = Buffer.from((await readFile(signaturePath, 'utf8')).trim(), 'base64');
  const publicKey = assertEd25519Key(createPublicKey(await readFile(path.resolve(options['public-key']))), 'verification key');
  if (!verify(null, manifestBytes, publicKey, signature)) {
    throw new Error('Release signature is invalid; no images were loaded.');
  }

  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.schemaVersion !== 1 || !semverPattern.test(manifest.applicationVersion) ||
      !Array.isArray(manifest.files) || !Array.isArray(manifest.images)) {
    throw new Error('Release manifest is invalid or unsupported.');
  }
  const expectedFiles = [...bundleFiles, 'images.tar'].sort();
  const manifestNames = manifest.files.map((file) => file.name).sort();
  if (new Set(manifestNames).size !== manifestNames.length ||
      JSON.stringify(manifestNames) !== JSON.stringify(expectedFiles)) {
    throw new Error('Release manifest contains unexpected, missing, or duplicate files.');
  }
  const expectedImages = [`gym-studio-api:${manifest.applicationVersion}`, `gym-studio-ui:${manifest.applicationVersion}`].sort();
  if (JSON.stringify([...manifest.images].sort()) !== JSON.stringify(expectedImages)) {
    throw new Error('Release manifest image tags do not match its application version.');
  }

  for (const file of manifest.files) {
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error(`Invalid SHA-256 entry for ${file.name}.`);
    const filePath = path.join(bundle, file.name);
    if (!(await lstat(filePath)).isFile() || await sha256(filePath) !== file.sha256) {
      throw new Error(`Release bundle checksum mismatch: ${file.name}`);
    }
  }

  runDocker(['load', '--input', path.join(bundle, 'images.tar')]);
  console.log(`Verified release ${manifest.applicationVersion} and loaded its Docker images.`);
  console.log(`Install from the bundle directory with: node .\\install.mjs --airgap`);
}

async function main() {
  const [, , operation, location, ...args] = process.argv;
  const options = parseOptions(args);
  if (operation === 'export') return exportBundle(location, options);
  if (operation === 'import') return importBundle(location, options);
  throw new Error('Usage: node images.mjs export <directory> --signing-key <private.pem> [--version <semver>] | import <directory> --public-key <public.pem>');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Air-gapped image operation failed.');
  process.exitCode = 1;
});
