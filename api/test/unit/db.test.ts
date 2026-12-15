import fs from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { silenceConsole } from '../helpers/in-process.js';

type Db = typeof import('../../src/db.js');

let db: Db;
let baseDir: string;
let dataDir: string;
const realReadFileSync = fs.readFileSync;

beforeAll(async () => {
  silenceConsole();
  // Inside the run's temporary root, which scripts/vitest.mjs removes after all workers exit.
  baseDir = await mkdtemp(path.join(process.env.GYM_API_TEST_TMP ?? tmpdir(), 'db-'));
  // A directory that does not exist yet: db.ts must create it.
  dataDir = path.join(baseDir, 'nested', 'data');
  for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'STUDIO_ID']) delete process.env[key];
  process.env.DATA_DIR = dataDir;
  db = await import('../../src/db.js');
});

afterEach(() => {
  vi.mocked(fs.existsSync).mockRestore?.();
  vi.mocked(fs.readFileSync).mockRestore?.();
  for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'STUDIO_ID']) delete process.env[key];
});

function withSeedFiles(files: Record<string, unknown>): void {
  vi.spyOn(fs, 'existsSync').mockImplementation((file) => {
    const name = path.basename(String(file));
    return name in files ? files[name] !== undefined : true;
  });
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
    const name = path.basename(String(file));
    if (name in files) return JSON.stringify(files[name]);
    return (realReadFileSync as any)(file, options);
  }) as typeof fs.readFileSync);
}

describe('initDb', () => {
  it('creates a missing data directory on import', () => {
    expect(fs.existsSync(dataDir)).toBe(true);
  });

  it('seeds an empty database and skips the admin bootstrap when no admin is configured', async () => {
    await db.initDb();
    expect(await db.membersDb.countAsync({})).toBe(7);
    expect(await db.classesDb.countAsync({})).toBe(5);
    expect(await db.usersDb.countAsync({})).toBe(0);
  });

  it.each([
    ['only ADMIN_EMAIL is set', { ADMIN_EMAIL: 'admin@suite.test' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['only ADMIN_PASSWORD is set', { ADMIN_PASSWORD: 'suite-admin-password-1' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['ADMIN_PASSWORD is too short', { ADMIN_EMAIL: 'admin@suite.test', ADMIN_PASSWORD: 'short' }, 'ADMIN_PASSWORD must contain at least 12 characters']
  ])('refuses to start when %s', async (_label, env, error) => {
    Object.assign(process.env, env);
    await expect(db.initDb()).rejects.toThrow(error);
  });

  it('bootstraps the admin once, with STUDIO_ID, and keeps existing data on restart', async () => {
    Object.assign(process.env, { ADMIN_EMAIL: ' Admin@Suite.Test ', ADMIN_PASSWORD: 'suite-admin-password-1', STUDIO_ID: 'suite-studio' });
    await db.initDb();
    const admins = await db.usersDb.findAsync({ role: 'admin' });
    expect(admins).toHaveLength(1);
    expect(admins[0]).toMatchObject({ email: 'admin@suite.test', studioId: 'suite-studio', active: true });

    await db.membersDb.removeAsync({ id: 'MEM-1001' }, {});
    Object.assign(process.env, { ADMIN_EMAIL: 'admin@suite.test', ADMIN_PASSWORD: 'suite-admin-password-1' });
    await db.initDb();
    expect(await db.usersDb.countAsync({ role: 'admin' })).toBe(1);
    expect(await db.membersDb.countAsync({})).toBe(6);
  });
});

describe('seedDefaultData', () => {
  it('does nothing for seed files that are missing', async () => {
    const before = await db.membersDb.countAsync({});
    withSeedFiles({ 'members.json': undefined, 'studio.json': undefined });
    await db.seedDefaultData();
    expect(await db.membersDb.countAsync({})).toBe(before);
  });

  it('seeds a studio without assets, tickets, or classes', async () => {
    withSeedFiles({ 'studio.json': { name: 'Bare Studio' } });
    await db.seedDefaultData();
    expect(await db.studioDb.findOneAsync({})).toMatchObject({ name: 'Bare Studio' });
    expect(await db.facilityAssetsDb.countAsync({})).toBe(0);
    expect(await db.maintenanceTicketsDb.countAsync({})).toBe(0);
    expect(await db.classesDb.countAsync({})).toBe(0);
  });

  it('seeds a studio whose asset, ticket, and class lists are empty', async () => {
    withSeedFiles({ 'studio.json': { name: 'Empty Studio', facilityAssets: [], maintenanceTickets: [], classes: [] } });
    await db.seedDefaultData();
    expect(await db.studioDb.findOneAsync({})).toMatchObject({ name: 'Empty Studio' });
    expect(await db.classesDb.countAsync({})).toBe(0);
  });
});

describe('getDefaultSeedCounts', () => {
  it('counts the default seed members and studio', () => {
    expect(db.getDefaultSeedCounts()).toEqual({ members: 7, studios: 1 });
  });

  it('counts zero when the seed files are missing', () => {
    withSeedFiles({ 'members.json': undefined, 'studio.json': undefined });
    expect(db.getDefaultSeedCounts()).toEqual({ members: 0, studios: 0 });
  });

  it('rejects a member seed that is not an array', () => {
    withSeedFiles({ 'members.json': { not: 'an array' } });
    expect(() => db.getDefaultSeedCounts()).toThrow('The default member seed must be a JSON array.');
  });
});

describe('resetDb', () => {
  it('restores seed data and removes member accounts and member activity, keeping staff and branding', async () => {
    await db.enrollmentsDb.insertAsync({ id: 'E1', memberId: 'M1' });
    await db.classBookingsDb.insertAsync({ id: 'B1', bookingKey: 'M1:CLS-1' });
    await db.classWaitlistDb.insertAsync({ id: 'W1', waitlistKey: 'M1:CLS-2' });
    await db.accessPassesDb.insertAsync({ memberId: 'M1' });
    await db.orientationRequestsDb.insertAsync({ id: 'O1', memberId: 'M1' });
    await db.configDb.insertAsync({ key: 'access-pass-signing-key', value: 'ab' });
    await db.configDb.insertAsync({ key: 'branding', value: { name: 'Kept' } });
    await db.usersDb.insertAsync({ id: 'U-MEMBER', email: 'm1@suite.test', role: 'member', memberId: 'M1' });
    await db.usersDb.insertAsync({ id: 'U-STAFF', email: 's1@suite.test', role: 'staff', memberId: null });
    await db.sessionsDb.insertAsync({ tokenHash: 'h1', userId: 'U-MEMBER' });

    await db.resetDb();

    expect(await db.membersDb.countAsync({})).toBe(7);
    expect(await db.classesDb.countAsync({})).toBe(5);
    for (const store of [db.enrollmentsDb, db.classBookingsDb, db.classWaitlistDb, db.accessPassesDb, db.orientationRequestsDb]) {
      expect(await store.countAsync({})).toBe(0);
    }
    expect(await db.configDb.findOneAsync({ key: 'access-pass-signing-key' })).toBeNull();
    expect(await db.configDb.findOneAsync({ key: 'branding' })).not.toBeNull();
    expect(await db.usersDb.findOneAsync({ id: 'U-MEMBER' })).toBeNull();
    expect(await db.usersDb.findOneAsync({ id: 'U-STAFF' })).not.toBeNull();
    expect(await db.sessionsDb.countAsync({ userId: 'U-MEMBER' })).toBe(0);
  });

  // KNOWN DEFECT (recorded in PROGRESS.md): resetDb() seeds the facility assets and tickets through
  // seedDefaultData() and then deletes them, so a demo reset leaves the facility module empty.
  // `it.fails` passes while the defect exists; when it is fixed, turn this into a plain `it`.
  it.fails('KNOWN DEFECT: a reset should keep the seeded facility assets and tickets', async () => {
    await db.resetDb();
    expect(await db.facilityAssetsDb.countAsync({})).toBe(3);
    expect(await db.maintenanceTicketsDb.countAsync({})).toBe(2);
  });
});

describe('seed profiles', () => {
  afterEach(() => {
    delete process.env.SEED_PROFILE;
  });

  it('uses the demo profile when SEED_PROFILE is unset or blank', () => {
    expect(db.getSeedProfile()).toBe('demo');
    process.env.SEED_PROFILE = '  ';
    expect(db.getSeedProfile()).toBe('demo');
  });

  it('accepts dev and demo, ignoring surrounding spaces', () => {
    process.env.SEED_PROFILE = ' dev ';
    expect(db.getSeedProfile()).toBe('dev');
    process.env.SEED_PROFILE = 'demo';
    expect(db.getSeedProfile()).toBe('demo');
  });

  it.each(['prod', '../demo', 'DEV'])('rejects SEED_PROFILE=%s', (profile) => {
    process.env.SEED_PROFILE = profile;
    expect(() => db.getSeedProfile()).toThrow('SEED_PROFILE must be one of: dev, demo');
  });

  it('refuses to start with an unknown SEED_PROFILE', async () => {
    process.env.SEED_PROFILE = 'prod';
    await expect(db.initDb()).rejects.toThrow('SEED_PROFILE must be one of: dev, demo');
  });

  it('seeds and counts from database/seeds/dev/ with the dev profile', async () => {
    process.env.SEED_PROFILE = 'dev';
    expect(db.getDefaultSeedCounts()).toEqual({ members: 7, studios: 1 });
    await db.seedDefaultData();
    expect(await db.studioDb.findOneAsync({})).toMatchObject({ name: 'DEV LOCAL STUDIO' });
    expect(await db.membersDb.findOneAsync({ id: 'MEM-2001' })).toMatchObject({ email: 'alex@dev.test' });
    expect(await db.classesDb.countAsync({})).toBe(3);

    // A reset reseeds from the profile the API runs with.
    await db.membersDb.removeAsync({}, { multi: true });
    await db.resetDb();
    expect(await db.membersDb.countAsync({})).toBe(7);
    expect(await db.membersDb.findOneAsync({ id: 'MEM-1001' })).toBeNull();
  });
});
