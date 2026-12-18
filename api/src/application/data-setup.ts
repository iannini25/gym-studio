// Data setup through the persistence ports: startup preparation, the first-admin bootstrap, seed data,
// and the demo reset. Seeds load through the repositories, so they work on any adapter.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../auth.js';
import type { Member, StudioDetails } from '../types.js';
import { getPersistence, unitOfWork, type Repositories } from './persistence.js';
import { DEFAULT_TENANT_ID, DEFAULT_TENANT_NAME, DEFAULT_TENANT_SLUG, systemContext, type TenantContext } from './tenancy.js';

const SEEDS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds');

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

/**
 * Creates the default tenant, which holds the single studio's data, unless it exists. Another API process
 * starting at the same time may create it first; then its insert fails and the tenant is there.
 */
async function ensureDefaultTenant({ tenants }: Repositories): Promise<void> {
  if (await tenants.findById(DEFAULT_TENANT_ID)) return;
  try {
    await tenants.insert({
      id: DEFAULT_TENANT_ID,
      slug: DEFAULT_TENANT_SLUG,
      name: DEFAULT_TENANT_NAME,
      status: 'active',
      createdAt: new Date().toISOString()
    });
  } catch (error) {
    if (!await tenants.findById(DEFAULT_TENANT_ID)) throw error;
  }
}

/** Prepares the store, creates the default tenant, bootstraps the first admin, and seeds an empty database. Runs at startup. */
export async function initializeData(): Promise<void> {
  // Fail at startup, not at the first reset, when SEED_PROFILE is wrong.
  getSeedProfile();
  const persistence = getPersistence();
  await persistence.init();
  await ensureDefaultTenant(persistence.repositories);
  const ctx = systemContext('startup');
  const { users, members } = persistence.repositories;

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if ((adminEmail && !adminPassword) || (!adminEmail && adminPassword)) {
    throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the first admin account');
  }
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must contain at least 12 characters');
    const admins = await users.listByRoles(ctx, ['admin']);
    if (!admins.some((admin) => admin.email === adminEmail)) {
      await users.insert(ctx, {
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

  const memberCount = await members.count(ctx);
  if (memberCount === 0) {
    console.log(`📦 Database is empty. Seeding it from database/seeds/${getSeedProfile()}/...`);
    await unitOfWork().run(ctx, (repos) => seedDefaultData(ctx, repos));
  } else {
    console.log(`✅ Loaded existing database: ${memberCount} members found in ${persistence.location}`);
  }
}

export async function seedDefaultData(ctx: TenantContext, repos: Repositories): Promise<void> {
  const membersSeedPath = seedPath('members.json');
  const studioSeedPath = seedPath('studio.json');

  if (fs.existsSync(membersSeedPath)) {
    const membersList: Member[] = JSON.parse(fs.readFileSync(membersSeedPath, 'utf-8'));
    await repos.members.deleteAll(ctx);
    await repos.members.insertMany(ctx, membersList);
    console.log(`🌱 Seeded ${membersList.length} members.`);
  }

  if (fs.existsSync(studioSeedPath)) {
    const studioData: StudioDetails = JSON.parse(fs.readFileSync(studioSeedPath, 'utf-8'));

    await repos.studio.deleteAll(ctx);
    await repos.studio.insert(ctx, studioData);

    await repos.facilityAssets.deleteAll(ctx);
    if (studioData.facilityAssets && studioData.facilityAssets.length > 0) {
      await repos.facilityAssets.insertMany(ctx, studioData.facilityAssets);
      console.log(`🌱 Seeded ${studioData.facilityAssets.length} facility assets.`);
    }

    await repos.maintenanceTickets.deleteAll(ctx);
    if (studioData.maintenanceTickets && studioData.maintenanceTickets.length > 0) {
      await repos.maintenanceTickets.insertMany(ctx, studioData.maintenanceTickets);
      console.log(`🌱 Seeded ${studioData.maintenanceTickets.length} maintenance tickets.`);
    }

    await repos.classes.deleteAll(ctx);
    if (studioData.classes && studioData.classes.length > 0) {
      await repos.classes.insertMany(ctx, studioData.classes);
      console.log(`🌱 Seeded ${studioData.classes.length} classes.`);
    }

    console.log(`🌱 Seeded studio details.`);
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

/** Restores the seed data and removes member accounts and member activity, keeping staff and branding. */
export async function resetDemoData(ctx: TenantContext): Promise<void> {
  await unitOfWork().run(ctx, async (repos) => {
    await seedDefaultData(ctx, repos);
    await repos.enrollments.deleteAll(ctx);
    await repos.classBookings.deleteAll(ctx);
    await repos.classWaitlist.deleteAll(ctx);
    await repos.accessPasses.deleteAll(ctx);
    await repos.orientationRequests.deleteAll(ctx);
    // KNOWN DEFECT (PROGRESS.md): this removes the facility data seedDefaultData() just restored.
    await repos.facilityAssets.deleteAll(ctx);
    await repos.maintenanceTickets.deleteAll(ctx);
    await repos.settings.deleteAccessPassKey(ctx);
    const memberUsers = await repos.users.listByRoles(ctx, ['member']);
    for (const user of memberUsers) {
      await repos.sessions.deleteForUser(ctx, user.id);
      await repos.users.delete(ctx, user.id);
    }
  });
}
