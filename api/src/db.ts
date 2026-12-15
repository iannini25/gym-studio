import Nedb from '@seald-io/nedb';
const Datastore: any = Nedb;
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { randomUUID } from 'node:crypto';
import type { Member, StudioDetails, StudioClass } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Path to persistent document database folder in database/data/
// The real data folder is the local-development default. Tests always set DATA_DIR
// (test/helpers/setup.ts), so they can never open or rewrite it.
/* c8 ignore next */
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.resolve(__dirname, '../../database/data'));
const SEEDS_ROOT = path.resolve(__dirname, '../../database/seeds');

export const SEED_PROFILES = ['dev', 'demo'] as const;
export type SeedProfile = (typeof SEED_PROFILES)[number];

// SEED_PROFILE picks the seed set in database/seeds/<profile>/; unset means demo. It is read on
// every call, so a reset always uses the profile the API runs with.
export function getSeedProfile(): SeedProfile {
  const profile = process.env.SEED_PROFILE?.trim() || 'demo';
  if (!(SEED_PROFILES as readonly string[]).includes(profile)) {
    throw new Error(`SEED_PROFILE must be one of: ${SEED_PROFILES.join(', ')}`);
  }
  return profile as SeedProfile;
}

function seedPath(file: string): string {
  return path.join(SEEDS_ROOT, getSeedProfile(), file);
}

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const membersDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'members.db'),
  autoload: true
});

export const studioDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'studio.db'),
  autoload: true
});

export const classesDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'classes.db'),
  autoload: true
});

export const classBookingsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'class-bookings.db'),
  autoload: true
});

export const classWaitlistDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'class-waitlist.db'),
  autoload: true
});

export const enrollmentsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'enrollments.db'),
  autoload: true
});

export const usersDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'users.db'),
  autoload: true
});

export const sessionsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'sessions.db'),
  autoload: true
});

export const configDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'config.db'),
  autoload: true
});

export const accessPassesDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'access-passes.db'),
  autoload: true
});

export const facilityAssetsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'facility-assets.db'),
  autoload: true
});

export const maintenanceTicketsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'maintenance-tickets.db'),
  autoload: true
});

export const orientationRequestsDb: any = new Datastore({
  filename: path.join(DATA_DIR, 'orientation-requests.db'),
  autoload: true
});

export async function initDb(): Promise<void> {
  // Fail at startup, not at the first reset, when SEED_PROFILE is wrong.
  getSeedProfile();

  // Ensure indexes for fast document queries
  await membersDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await membersDb.ensureIndexAsync({ fieldName: 'email' });
  await classesDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await classBookingsDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await classBookingsDb.ensureIndexAsync({ fieldName: 'bookingKey', unique: true });
  await classWaitlistDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await classWaitlistDb.ensureIndexAsync({ fieldName: 'waitlistKey', unique: true });
  await enrollmentsDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await enrollmentsDb.ensureIndexAsync({ fieldName: 'memberId', unique: true });
  await usersDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await usersDb.ensureIndexAsync({ fieldName: 'email', unique: true });
  await sessionsDb.ensureIndexAsync({ fieldName: 'tokenHash', unique: true });
  await configDb.ensureIndexAsync({ fieldName: 'key', unique: true });
  await accessPassesDb.ensureIndexAsync({ fieldName: 'memberId', unique: true });
  await facilityAssetsDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await facilityAssetsDb.ensureIndexAsync({ fieldName: 'tagCode', unique: true });
  await maintenanceTicketsDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await maintenanceTicketsDb.ensureIndexAsync({ fieldName: 'assetId' });
  await orientationRequestsDb.ensureIndexAsync({ fieldName: 'id', unique: true });
  await orientationRequestsDb.ensureIndexAsync({ fieldName: 'memberId' });

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if ((adminEmail && !adminPassword) || (!adminEmail && adminPassword)) {
    throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the first admin account');
  }
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must contain at least 12 characters');
    const existingAdmin = await usersDb.findOneAsync({ email: adminEmail, role: 'admin' });
    if (!existingAdmin) {
      // tsx's dynamic-import interop adds a branch here that is not in this source.
      /* c8 ignore next */
      const { hashPassword } = await import('./auth.js');
      await usersDb.insertAsync({
        id: `USR-${randomUUID()}`,
        email: adminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: 'admin',
        memberId: null,
        studioId: process.env.STUDIO_ID || 'apex-main',
        createdAt: new Date().toISOString(),
        active: true
      });
      console.log(`🔐 Bootstrapped administrator ${adminEmail}`);
    }
  }

  const memberCount = await membersDb.countAsync({});
  if (memberCount === 0) {
    console.log(`📦 Database is empty. Seeding initial documents from database/seeds/${getSeedProfile()}/...`);
    await seedDefaultData();
  } else {
    console.log(`✅ Loaded existing database: ${memberCount} members found in ${path.join(DATA_DIR, 'members.db')}`);
  }
}

export async function seedDefaultData(): Promise<void> {
  const membersSeedPath = seedPath('members.json');
  const studioSeedPath = seedPath('studio.json');

  if (fs.existsSync(membersSeedPath)) {
    const rawMembers = fs.readFileSync(membersSeedPath, 'utf-8');
    const membersList: Member[] = JSON.parse(rawMembers);
    await membersDb.removeAsync({}, { multi: true });
    await membersDb.insertAsync(membersList);
    console.log(`🌱 Seeded ${membersList.length} members into document store.`);
  }

  if (fs.existsSync(studioSeedPath)) {
    const rawStudio = fs.readFileSync(studioSeedPath, 'utf-8');
    const studioData: StudioDetails = JSON.parse(rawStudio);

    await studioDb.removeAsync({}, { multi: true });
    await studioDb.insertAsync(studioData);

    await facilityAssetsDb.removeAsync({}, { multi: true });
    if (studioData.facilityAssets && studioData.facilityAssets.length > 0) {
      await facilityAssetsDb.insertAsync(studioData.facilityAssets);
      console.log(`🌱 Seeded ${studioData.facilityAssets.length} facility assets into document store.`);
    }

    await maintenanceTicketsDb.removeAsync({}, { multi: true });
    if (studioData.maintenanceTickets && studioData.maintenanceTickets.length > 0) {
      await maintenanceTicketsDb.insertAsync(studioData.maintenanceTickets);
      console.log(`🌱 Seeded ${studioData.maintenanceTickets.length} maintenance tickets into document store.`);
    }

    await classesDb.removeAsync({}, { multi: true });
    if (studioData.classes && studioData.classes.length > 0) {
      await classesDb.insertAsync(studioData.classes);
      console.log(`🌱 Seeded ${studioData.classes.length} classes into document store.`);
    }

    console.log(`🌱 Seeded studio details into document store.`);
  }
}

export function getDefaultSeedCounts(): { members: number; studios: number } {
  const membersSeedPath = seedPath('members.json');
  const studioSeedPath = seedPath('studio.json');
  const members: unknown = fs.existsSync(membersSeedPath)
    ? JSON.parse(fs.readFileSync(membersSeedPath, 'utf-8'))
    : [];
  if (!Array.isArray(members)) {
    throw new Error('The default member seed must be a JSON array.');
  }
  return {
    members: members.length,
    studios: fs.existsSync(studioSeedPath) ? 1 : 0
  };
}

export async function resetDb(): Promise<void> {
  await seedDefaultData();
  await enrollmentsDb.removeAsync({}, { multi: true });
  await classBookingsDb.removeAsync({}, { multi: true });
  await classWaitlistDb.removeAsync({}, { multi: true });
  await accessPassesDb.removeAsync({}, { multi: true });
  await orientationRequestsDb.removeAsync({}, { multi: true });
  await facilityAssetsDb.removeAsync({}, { multi: true });
  await maintenanceTicketsDb.removeAsync({}, { multi: true });
  await configDb.removeAsync({ key: 'access-pass-signing-key' }, {});
  const memberUsers = await usersDb.findAsync({ role: 'member' });
  for (const user of memberUsers) {
    await sessionsDb.removeAsync({ userId: user.id }, { multi: true });
    await usersDb.removeAsync({ id: user.id }, {});
  }
}
