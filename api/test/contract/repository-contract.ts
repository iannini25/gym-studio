// The shared repository contract suite (docs/solution-architecture.md §5.1). It tests the guarantees the
// persistence ports promise (api/src/application/persistence.ts) through the ports alone, so it runs
// unchanged against every adapter. An adapter is done only when it passes. Each adapter has a small test
// file in this folder that calls repositoryContract() with a factory for an empty store.
//
// Records come from the demo seed where one exists, so whole, nested documents must survive the round trip.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  reservationKey,
  type ClassBooking,
  type EnrollmentRecord,
  type Persistence,
  type Repositories,
  type SessionRecord,
  type TenantRecord,
  type UserAccount
} from '../../src/application/persistence.js';
import { systemContext, type TenantContext } from '../../src/application/tenancy.js';
import type {
  ClassWaitlistEntry,
  FacilityAsset,
  MaintenanceTicket,
  Member,
  OrientationRequest,
  StudioClass,
  StudioDetails
} from '../../src/types.js';

export interface ContractAdapter {
  /** A new, empty store. Every adapter holds any number of tenants and rolls back failed units of work. */
  create(): Promise<Persistence>;
}

const SEEDS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo');
const seed = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(SEEDS, file), 'utf-8')) as T;
const seedMembers = seed<Member[]>('members.json');
const seedStudio = seed<StudioDetails>('studio.json');
const seedClasses = seedStudio.classes;
const seedAssets = seedStudio.facilityAssets as FacilityAsset[];
const seedTickets = seedStudio.maintenanceTickets as MaintenanceTicket[];

const ctx = systemContext('contract');
const tenantB: TenantContext = { ...ctx, tenantId: '00000000-0000-4000-8000-0000000000b2' };

const byId = <T extends { id: string }>(records: T[]): T[] => [...records].sort((a, b) => a.id.localeCompare(b.id));
const ids = (records: Array<{ id: string }>): string[] => records.map((record) => record.id).sort();

/** How many of the promises fulfilled, and what they fulfilled with. */
async function settle<T>(attempts: Array<Promise<T>>): Promise<{ fulfilled: T[]; rejected: number }> {
  const results = await Promise.allSettled(attempts);
  const fulfilled = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  return { fulfilled, rejected: results.length - fulfilled.length };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function studioClass(id: string, overrides: Partial<StudioClass> = {}): StudioClass {
  return { ...seedClasses[0], id, ...overrides };
}

function booking(memberId: string, classId: string, id = `BKG-${memberId}-${classId}`): ClassBooking {
  return {
    id,
    bookingKey: reservationKey(memberId, classId),
    classId,
    memberId,
    cancellationStarted: false,
    createdAt: '2026-12-01T10:00:00.000Z'
  };
}

function waitlistEntry(memberId: string, classId: string, createdAt: string, overrides: Partial<ClassWaitlistEntry> = {}): ClassWaitlistEntry {
  return {
    id: `WL-${memberId}-${classId}`,
    classId,
    memberId,
    waitlistKey: reservationKey(memberId, classId),
    status: 'waiting',
    position: 1,
    createdAt,
    ...overrides
  };
}

function enrollment(id: string, memberId: string): EnrollmentRecord {
  return {
    id,
    memberId,
    studioId: 'apex-main',
    channel: 'web',
    planId: 'PLAN-CORE',
    status: 'pending_payment',
    identityReview: { status: 'unverified', candidateMemberIds: [] },
    payment: { status: 'pending', amount: 89 },
    createdAt: '2026-12-01T10:00:00.000Z',
    referralCode: 'FRIEND-10'
  };
}

function user(id: string, email: string, overrides: Partial<UserAccount> = {}): UserAccount {
  return {
    id,
    email,
    passwordHash: `scrypt$${id}`,
    role: 'staff',
    memberId: null,
    studioId: 'apex-main',
    createdAt: '2026-12-01T10:00:00.000Z',
    active: true,
    ...overrides
  };
}

function session(tokenHash: string, userId: string, expiresAt: string): SessionRecord {
  return { tokenHash, csrfToken: `csrf-${tokenHash}`, userId, expiresAt };
}

function tenant(id: string, slug: string, overrides: Partial<TenantRecord> = {}): TenantRecord {
  return { id, slug, name: `Tenant ${slug}`, status: 'active', createdAt: '2026-12-01T10:00:00.000Z', ...overrides };
}

const TENANT_C = '00000000-0000-4000-8000-0000000000c3';

function orientation(id: string, memberId: string, status: OrientationRequest['status'] = 'pending'): OrientationRequest {
  return {
    id,
    memberId,
    memberName: `Member ${memberId}`,
    memberEmail: `${memberId.toLowerCase()}@example.test`,
    preferredDate: '2026-12-20',
    preferredTime: '09:00',
    notes: 'First visit',
    status,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z'
  };
}

export function repositoryContract(adapter: ContractAdapter): void {
  let persistence: Persistence;
  let repos: Repositories;

  beforeEach(async () => {
    persistence = await adapter.create();
    await persistence.init();
    repos = persistence.repositories;
    // A tenant's records can be written only once the tenant exists.
    await repos.tenants.insert(tenant(ctx.tenantId, 'tenant-a'));
    await repos.tenants.insert(tenant(tenantB.tenantId, 'tenant-b'));
  });

  afterEach(async () => {
    await persistence.close();
  });

  describe('setup', () => {
    it('can prepare the store again without losing data', async () => {
      await repos.members.insert(ctx, seedMembers[0]);
      await persistence.init();
      expect(await repos.members.list(ctx)).toEqual([seedMembers[0]]);
    });
  });

  describe('tenants', () => {
    it('stores, finds, and lists tenants, as copies', async () => {
      const third = tenant(TENANT_C, 'tenant-c', { status: 'suspended' });
      await repos.tenants.insert(third);
      third.name = 'changed by the caller';
      expect(await repos.tenants.findById(TENANT_C)).toEqual(tenant(TENANT_C, 'tenant-c', { status: 'suspended' }));
      expect(await repos.tenants.findById('00000000-0000-4000-8000-0000000000ff')).toBeNull();
      expect((await repos.tenants.list()).map((row) => row.slug).sort()).toEqual(['tenant-a', 'tenant-b', 'tenant-c']);
    });

    it('rejects a tenant whose id or slug is taken', async () => {
      await expect(repos.tenants.insert(tenant(ctx.tenantId, 'other-slug'))).rejects.toThrow();
      await expect(repos.tenants.insert(tenant(TENANT_C, 'tenant-a'))).rejects.toThrow();
      expect(await repos.tenants.list()).toHaveLength(2);
    });

    it("refuses writes for a tenant that does not exist, and shows it no records", async () => {
      const missing = { ...ctx, tenantId: TENANT_C };
      await expect(repos.members.insert(missing, seedMembers[0])).rejects.toThrow();
      await expect(repos.members.insertMany(missing, [seedMembers[0]])).rejects.toThrow();
      await expect(repos.studio.insert(missing, seedStudio)).rejects.toThrow();
      await expect(repos.classes.insertMany(missing, [studioClass('CLS-A')])).rejects.toThrow();
      await expect(repos.classBookings.insert(missing, booking('MEM-1', 'CLS-A'))).rejects.toThrow();
      await expect(repos.users.insert(missing, user('USR-1', 'one@example.test'))).rejects.toThrow();
      await expect(repos.sessions.insert(missing, session('hash', 'USR-1', '2027-01-01T00:00:00.000Z'))).rejects.toThrow();
      await expect(repos.settings.saveBranding(missing, { studioName: 'Nobody' } as any)).rejects.toThrow();
      await expect(repos.accessPasses.issue(missing, { memberId: 'MEM-1', tokenHash: 'hash', expiresAt: '2027-01-01T00:00:00.000Z' })).rejects.toThrow();
      await expect(repos.orientationRequests.insert(missing, orientation('ORI-1', 'MEM-1'))).rejects.toThrow();
      expect(await repos.members.count(missing)).toBe(0);
      expect(await repos.settings.getBranding(missing)).toBeNull();

      // Once the tenant exists, its records can be written.
      await repos.tenants.insert(tenant(TENANT_C, 'tenant-c'));
      await repos.members.insert(missing, seedMembers[0]);
      expect(await repos.members.count(missing)).toBe(1);
    });

    it('undoes a tenant created in a unit of work that fails, with its records', async () => {
      const created = { ...ctx, tenantId: TENANT_C };
      await expect(persistence.unitOfWork.run(created, async (tx) => {
        await tx.tenants.insert(tenant(TENANT_C, 'tenant-c'));
        await tx.members.insert(created, seedMembers[0]);
        throw new Error('provisioning failed');
      })).rejects.toThrow('provisioning failed');
      expect(await repos.tenants.findById(TENANT_C)).toBeNull();
      expect(await repos.members.count(created)).toBe(0);
      await expect(repos.members.insert(created, seedMembers[0])).rejects.toThrow();
    });
  });

  describe('members', () => {
    it('stores whole member records and finds them by id', async () => {
      await repos.members.insertMany(ctx, seedMembers);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length);
      expect(byId(await repos.members.list(ctx))).toEqual(byId(seedMembers));
      expect(await repos.members.findById(ctx, seedMembers[1].id)).toEqual(seedMembers[1]);
      expect(await repos.members.findById(ctx, 'MEM-MISSING')).toBeNull();
      const [first, second] = seedMembers;
      expect(byId(await repos.members.findByIds(ctx, [second.id, 'MEM-MISSING', first.id]))).toEqual(byId([first, second]));
      expect(await repos.members.findByIds(ctx, [])).toEqual([]);
    });

    it('stores copies: changing a record afterwards does not change what is stored', async () => {
      const member = structuredClone(seedMembers[0]);
      await repos.members.insert(ctx, member);
      member.name = 'Changed by the caller';
      const read = (await repos.members.findById(ctx, member.id))!;
      read.membership.status = 'cancelled';
      (await repos.members.list(ctx))[0].email = 'changed@example.test';
      expect(await repos.members.findById(ctx, member.id)).toEqual(seedMembers[0]);
    });

    it('rejects a member whose id is taken, and stores none of a batch that has one', async () => {
      const [first, second, third] = seedMembers;
      await repos.members.insert(ctx, first);
      await expect(repos.members.insert(ctx, { ...first, name: 'Twin' })).rejects.toThrow();
      await expect(repos.members.insertMany(ctx, [second, { ...first, name: 'Twin' }, third])).rejects.toThrow();
      expect(await repos.members.list(ctx)).toEqual([first]);
    });

    it('replaces a member on save, and ignores a save for a member that does not exist', async () => {
      const member: Member = { ...seedMembers[0], healthScreening: { flagged: true, physicianClearanceRequired: false } };
      await repos.members.insert(ctx, member);
      // A field the saved record no longer has must be gone: save replaces, it does not merge.
      const { healthScreening: _removed, ...rest } = member;
      await repos.members.save(ctx, { ...rest, name: 'Renamed' });
      expect(await repos.members.findById(ctx, rest.id)).toEqual({ ...rest, name: 'Renamed' });

      await repos.members.save(ctx, { ...rest, id: 'MEM-NEW' });
      expect(await repos.members.findById(ctx, 'MEM-NEW')).toBeNull();
      expect(await repos.members.count(ctx)).toBe(1);
    });

    it('deletes one member, reporting whether it existed, or all of them', async () => {
      await repos.members.insertMany(ctx, seedMembers);
      expect(await repos.members.delete(ctx, seedMembers[0].id)).toBe(true);
      expect(await repos.members.delete(ctx, seedMembers[0].id)).toBe(false);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length - 1);
      await repos.members.deleteAll(ctx);
      expect(await repos.members.list(ctx)).toEqual([]);
    });
  });

  describe('studio', () => {
    it('has no studio until one is inserted', async () => {
      expect(await repos.studio.get(ctx)).toBeNull();
      expect(await repos.studio.list(ctx)).toEqual([]);
      expect(await repos.studio.count(ctx)).toBe(0);
      await repos.studio.save(ctx, seedStudio);
      expect(await repos.studio.get(ctx)).toBeNull();
    });

    it('stores the whole studio profile, replaces it on save, and deletes it', async () => {
      expect(await repos.studio.insert(ctx, seedStudio)).toEqual(seedStudio);
      expect(await repos.studio.get(ctx)).toEqual(seedStudio);
      expect(await repos.studio.list(ctx)).toEqual([seedStudio]);
      expect(await repos.studio.count(ctx)).toBe(1);

      const { tagline: _removed, ...rest } = seedStudio;
      await repos.studio.save(ctx, { ...rest, name: 'Renamed Studio' } as StudioDetails);
      expect(await repos.studio.get(ctx)).toEqual({ ...rest, name: 'Renamed Studio' });
      expect(await repos.studio.count(ctx)).toBe(1);

      await repos.studio.deleteAll(ctx);
      expect(await repos.studio.get(ctx)).toBeNull();
    });
  });

  describe('classes', () => {
    it('lists all classes or one category, and finds a class by id', async () => {
      await repos.classes.insertMany(ctx, seedClasses);
      expect(await repos.classes.count(ctx)).toBe(seedClasses.length);
      expect(byId(await repos.classes.list(ctx))).toEqual(byId(seedClasses));
      expect(byId(await repos.classes.list(ctx, {}))).toEqual(byId(seedClasses));
      const category = seedClasses[0].category;
      expect(byId(await repos.classes.list(ctx, { category }))).toEqual(byId(seedClasses.filter((cls) => cls.category === category)));
      expect(await repos.classes.list(ctx, { category: 'Underwater' })).toEqual([]);
      expect(await repos.classes.findById(ctx, seedClasses[2].id)).toEqual(seedClasses[2]);
      expect(await repos.classes.findById(ctx, 'CLS-MISSING')).toBeNull();
    });

    it('rejects a batch with a class id that is taken, storing none of it', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A')]);
      await expect(repos.classes.insertMany(ctx, [studioClass('CLS-B'), studioClass('CLS-A')])).rejects.toThrow();
      expect(ids(await repos.classes.list(ctx))).toEqual(['CLS-A']);
      await repos.classes.deleteAll(ctx);
      expect(await repos.classes.count(ctx)).toBe(0);
    });

    it('reserves spots until the class is full, and releases them up to its capacity', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 3, spotsLeft: 1 })]);
      expect(await repos.classes.reserveSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.reserveSpot(ctx, 'CLS-A')).toBe(false);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(0);

      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(false);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(3);

      expect(await repos.classes.reserveSpot(ctx, 'CLS-MISSING')).toBe(false);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-MISSING')).toBe(false);
    });

    it('never oversells or overfills a class under concurrent requests', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 5, spotsLeft: 3 })]);
      const reserved = await Promise.all(Array.from({ length: 12 }, () => repos.classes.reserveSpot(ctx, 'CLS-A')));
      expect(reserved.filter(Boolean)).toHaveLength(3);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(0);

      const released = await Promise.all(Array.from({ length: 12 }, () => repos.classes.releaseSpot(ctx, 'CLS-A')));
      expect(released.filter(Boolean)).toHaveLength(5);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(5);
    });
  });

  describe('class bookings', () => {
    it('stores bookings and finds them by member and class', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-B'));
      await repos.classBookings.insert(ctx, booking('MEM-2', 'CLS-A'));
      expect(await repos.classBookings.count(ctx)).toBe(3);
      expect(ids(await repos.classBookings.list(ctx))).toEqual(['BKG-MEM-1-CLS-A', 'BKG-MEM-1-CLS-B', 'BKG-MEM-2-CLS-A']);
      expect(ids(await repos.classBookings.listForMember(ctx, 'MEM-1'))).toEqual(['BKG-MEM-1-CLS-A', 'BKG-MEM-1-CLS-B']);
      expect(await repos.classBookings.findForMember(ctx, 'MEM-2', 'CLS-A')).toEqual(booking('MEM-2', 'CLS-A'));
      expect(await repos.classBookings.findForMember(ctx, 'MEM-2', 'CLS-B')).toBeNull();

      await repos.classBookings.delete(ctx, 'BKG-MEM-1-CLS-A');
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toBeNull();
      await repos.classBookings.deleteAll(ctx);
      expect(await repos.classBookings.count(ctx)).toBe(0);
    });

    it('accepts exactly one of several concurrent bookings of the same class by the same member', async () => {
      const attempts = Array.from({ length: 6 }, (_, index) => repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A', `BKG-${index}`)));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });
      expect(await repos.classBookings.count(ctx)).toBe(1);
      await expect(repos.classBookings.insert(ctx, booking('MEM-2', 'CLS-A', (await repos.classBookings.list(ctx))[0].id)))
        .rejects.toThrow();
    });

    it('lets exactly one concurrent request claim a cancellation', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      const claims = await Promise.all(Array.from({ length: 6 }, () => repos.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')));
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toMatchObject({ cancellationStarted: true });
      expect(await repos.classBookings.claimCancellation(ctx, 'BKG-MISSING')).toBe(false);
    });

    it('undoes a cancellation whose unit of work fails: the claim, the freed spot, and the removed booking', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 5, spotsLeft: 2 })]);
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));

      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        expect(await tx.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')).toBe(true);
        expect(await tx.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
        await tx.classBookings.delete(ctx, 'BKG-MEM-1-CLS-A');
        throw new Error('a later step failed');
      })).rejects.toThrow('a later step failed');

      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toEqual(booking('MEM-1', 'CLS-A'));
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(2);
      expect(await repos.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')).toBe(true);
    });
  });

  describe('class waitlist', () => {
    it('lists the entries still waiting for a class, oldest first', async () => {
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-3', 'CLS-A', '2026-12-01T10:03:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:01:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-2', 'CLS-A', '2026-12-01T10:02:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-4', 'CLS-A', '2026-12-01T10:00:00.000Z', { status: 'cancelled' }));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-B', '2026-12-01T09:00:00.000Z'));
      expect((await repos.classWaitlist.listWaiting(ctx, 'CLS-A')).map((entry) => entry.memberId)).toEqual(['MEM-1', 'MEM-2', 'MEM-3']);
      expect(ids(await repos.classWaitlist.listWaitingForMember(ctx, 'MEM-1'))).toEqual(['WL-MEM-1-CLS-A', 'WL-MEM-1-CLS-B']);
      expect(await repos.classWaitlist.listWaitingForMember(ctx, 'MEM-4')).toEqual([]);
      expect(await repos.classWaitlist.count(ctx)).toBe(5);
      expect(await repos.classWaitlist.list(ctx)).toHaveLength(5);
      await repos.classWaitlist.deleteAll(ctx);
      expect(await repos.classWaitlist.count(ctx)).toBe(0);
    });

    it('records cancellation, promotion, and position, and finds an entry whatever its status', async () => {
      const entry = waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z', { position: 2 });
      await repos.classWaitlist.insert(ctx, entry);
      await repos.classWaitlist.setPosition(ctx, entry.id, 1);
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A')).toEqual({ ...entry, position: 1 });

      await repos.classWaitlist.markPromoted(ctx, entry.id, '2026-12-02T00:00:00.000Z');
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A'))
        .toEqual({ ...entry, status: 'promoted', position: 0, promotedAt: '2026-12-02T00:00:00.000Z' });

      await repos.classWaitlist.markCancelled(ctx, entry.id, '2026-12-03T00:00:00.000Z');
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A')).toMatchObject({ status: 'cancelled', cancelledAt: '2026-12-03T00:00:00.000Z' });
      expect(await repos.classWaitlist.listWaiting(ctx, 'CLS-A')).toEqual([]);
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-2', 'CLS-A')).toBeNull();
    });

    it('accepts exactly one of several concurrent waitlist entries for the same member and class', async () => {
      const attempts = Array.from({ length: 6 }, (_, index) =>
        repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z', { id: `WL-${index}` })));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });
      expect(await repos.classWaitlist.count(ctx)).toBe(1);
    });
  });

  describe('enrollments', () => {
    it('stores enrollments with their extra fields, finds them by member, replaces, and deletes them', async () => {
      await repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-1'));
      await repos.enrollments.insert(ctx, enrollment('ENR-2', 'MEM-2'));
      expect(await repos.enrollments.count(ctx)).toBe(2);
      expect(ids(await repos.enrollments.list(ctx))).toEqual(['ENR-1', 'ENR-2']);
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toEqual(enrollment('ENR-1', 'MEM-1'));
      expect(await repos.enrollments.findByMember(ctx, 'MEM-3')).toBeNull();

      const activated = { ...enrollment('ENR-1', 'MEM-1'), status: 'active', payment: { status: 'confirmed', amount: 89 } };
      await repos.enrollments.save(ctx, activated);
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toEqual(activated);

      await repos.enrollments.delete(ctx, 'ENR-1');
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toBeNull();
      await repos.enrollments.deleteAll(ctx);
      expect(await repos.enrollments.count(ctx)).toBe(0);
    });

    it('accepts one enrollment per member and per id', async () => {
      await repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-1'));
      await expect(repos.enrollments.insert(ctx, enrollment('ENR-2', 'MEM-1'))).rejects.toThrow();
      await expect(repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-2'))).rejects.toThrow();
      expect(await repos.enrollments.list(ctx)).toEqual([enrollment('ENR-1', 'MEM-1')]);
    });
  });

  describe('users', () => {
    beforeEach(async () => {
      await repos.users.insert(ctx, user('USR-ADMIN', 'admin@example.test', { role: 'admin' }));
      await repos.users.insert(ctx, user('USR-STAFF', 'staff@example.test'));
      await repos.users.insert(ctx, user('USR-GONE', 'gone@example.test', { active: false }));
      await repos.users.insert(ctx, user('USR-MEMBER', 'member@example.test', { role: 'member', memberId: 'MEM-1' }));
    });

    it('lists accounts, all or by role', async () => {
      expect(await repos.users.count(ctx)).toBe(4);
      expect(ids(await repos.users.list(ctx))).toEqual(['USR-ADMIN', 'USR-GONE', 'USR-MEMBER', 'USR-STAFF']);
      expect(ids(await repos.users.listByRoles(ctx, ['admin', 'member']))).toEqual(['USR-ADMIN', 'USR-MEMBER']);
      expect(await repos.users.listByRoles(ctx, ['franchise-owner'])).toEqual([]);
    });

    it('finds an account by id, email, or member, and only active ones when asked', async () => {
      expect(await repos.users.findById(ctx, 'USR-GONE')).toEqual(user('USR-GONE', 'gone@example.test', { active: false }));
      expect(await repos.users.findById(ctx, 'USR-MISSING')).toBeNull();
      expect(await repos.users.findActiveById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test'));
      expect(await repos.users.findActiveById(ctx, 'USR-GONE')).toBeNull();
      expect(await repos.users.findByEmail(ctx, 'gone@example.test')).toMatchObject({ id: 'USR-GONE' });
      expect(await repos.users.findByEmail(ctx, 'nobody@example.test')).toBeNull();
      expect(await repos.users.findActiveByEmail(ctx, 'admin@example.test')).toMatchObject({ id: 'USR-ADMIN' });
      expect(await repos.users.findActiveByEmail(ctx, 'gone@example.test')).toBeNull();
      expect(await repos.users.findByMemberId(ctx, 'MEM-1')).toMatchObject({ id: 'USR-MEMBER' });
      expect(await repos.users.findByMemberId(ctx, 'MEM-2')).toBeNull();
    });

    it('replaces an account on save and deletes it', async () => {
      await repos.users.save(ctx, user('USR-STAFF', 'staff@example.test', { active: false, passwordHash: 'scrypt$new' }));
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test', { active: false, passwordHash: 'scrypt$new' }));
      await repos.users.save(ctx, user('USR-NEW', 'new@example.test'));
      expect(await repos.users.findById(ctx, 'USR-NEW')).toBeNull();

      await repos.users.delete(ctx, 'USR-STAFF');
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toBeNull();
      expect(await repos.users.count(ctx)).toBe(3);
    });

    it('keeps emails unique: on insert, under concurrency, and on save', async () => {
      await expect(repos.users.insert(ctx, user('USR-TWIN', 'staff@example.test'))).rejects.toThrow();
      await expect(repos.users.insert(ctx, user('USR-STAFF', 'other@example.test'))).rejects.toThrow();
      const attempts = Array.from({ length: 6 }, (_, index) => repos.users.insert(ctx, user(`USR-NEW-${index}`, 'new@example.test')));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });

      await expect(repos.users.save(ctx, user('USR-STAFF', 'admin@example.test'))).rejects.toThrow();
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test'));
      expect(await repos.users.count(ctx)).toBe(5);
    });
  });

  describe('sessions', () => {
    it('stores sessions by token hash and deletes them by token, by user, or once expired', async () => {
      await repos.sessions.insert(ctx, session('hash-1', 'USR-1', '2026-12-01T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-2', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-3', 'USR-2', '2026-12-01T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-4', 'USR-2', '2026-12-31T00:00:00.000Z'));
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).toEqual(session('hash-1', 'USR-1', '2026-12-01T00:00:00.000Z'));
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-missing')).toBeNull();
      await expect(repos.sessions.insert(ctx, session('hash-1', 'USR-3', '2026-12-31T00:00:00.000Z'))).rejects.toThrow();

      await repos.sessions.deleteExpiredForUser(ctx, 'USR-1', '2026-12-15T00:00:00.000Z');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-2')).not.toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-3')).not.toBeNull();

      await repos.sessions.deleteByTokenHash(ctx, 'hash-2');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-2')).toBeNull();
      await repos.sessions.deleteForUser(ctx, 'USR-2');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-3')).toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-4')).toBeNull();
    });
  });

  describe('tenant settings', () => {
    it('stores branding, replacing what was saved before', async () => {
      expect(await repos.settings.getBranding(ctx)).toBeNull();
      await repos.settings.saveBranding(ctx, { studioName: 'First', primaryColor: '#112233' } as any);
      await repos.settings.saveBranding(ctx, { studioName: 'Second', currency: 'EUR' } as any);
      expect(await repos.settings.getBranding(ctx)).toEqual({ studioName: 'Second', currency: 'EUR' });
    });

    it('creates the access-pass key once, even when creators race, until it is deleted', async () => {
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      const attempts = ['key-a', 'key-b', 'key-c'].map((key) => repos.settings.insertAccessPassKey(ctx, key));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 2 });
      expect(['key-a', 'key-b', 'key-c']).toContain(await repos.settings.getAccessPassKey(ctx));

      await repos.settings.deleteAccessPassKey(ctx);
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      await repos.settings.insertAccessPassKey(ctx, 'key-d');
      expect(await repos.settings.getAccessPassKey(ctx)).toBe('key-d');
      expect(await repos.settings.getBranding(ctx)).toBeNull();
    });
  });

  describe('license (retired, deployment-wide)', () => {
    it('stores the legacy and the signed license, replacing earlier ones', async () => {
      expect(await repos.license.getLegacyLicense()).toBeNull();
      expect(await repos.license.getSignedLicense()).toBeNull();
      await repos.license.saveLegacyLicense({ sku: 'STARTER' });
      await repos.license.saveLegacyLicense({ sku: 'GROWTH' });
      await repos.license.saveSignedLicense({ payload: { licenseId: 'L1' }, signature: 'one' }, '2026-12-15T00:00:00.000Z');
      await repos.license.saveSignedLicense({ payload: { licenseId: 'L2' }, signature: 'two' }, '2026-12-16T00:00:00.000Z');
      expect(await repos.license.getLegacyLicense()).toEqual({ sku: 'GROWTH' });
      expect(await repos.license.getSignedLicense()).toEqual({ payload: { licenseId: 'L2' }, signature: 'two' });
    });
  });

  describe('access passes', () => {
    it('consumes an issued pass once, and a newer pass replaces the older one', async () => {
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-2', tokenHash: 'pass-2', expiresAt: '2026-12-31T00:00:00.000Z' });
      expect(await repos.accessPasses.count(ctx)).toBe(2);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-1'))
        .toEqual({ memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z', consumed: false });
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-2')).toBeNull();
      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-2')).toBe(false);

      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')).toBe(true);
      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')).toBe(false);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-1')).toBeNull();

      await repos.accessPasses.issue(ctx, { memberId: 'MEM-2', tokenHash: 'pass-3', expiresAt: '2027-01-31T00:00:00.000Z' });
      expect(await repos.accessPasses.count(ctx)).toBe(2);
      expect(await repos.accessPasses.consume(ctx, 'MEM-2', 'pass-2')).toBe(false);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-2', 'pass-3')).toMatchObject({ expiresAt: '2027-01-31T00:00:00.000Z' });
      expect(await repos.accessPasses.consume(ctx, 'MEM-3', 'pass-3')).toBe(false);

      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-4', expiresAt: '2026-12-31T00:00:00.000Z' });
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-4')).toMatchObject({ consumed: false });
      await repos.accessPasses.deleteAll(ctx);
      expect(await repos.accessPasses.count(ctx)).toBe(0);
    });

    it('lets exactly one of several concurrent check-ins consume a pass', async () => {
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      const consumed = await Promise.all(Array.from({ length: 6 }, () => repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')));
      expect(consumed.filter(Boolean)).toHaveLength(1);
    });
  });

  describe('facility assets', () => {
    it('stores whole assets, finds them, and changes their status', async () => {
      await repos.facilityAssets.insertMany(ctx, seedAssets);
      expect(await repos.facilityAssets.count(ctx)).toBe(seedAssets.length);
      expect(byId(await repos.facilityAssets.list(ctx))).toEqual(byId(seedAssets));
      const [asset] = seedAssets;
      expect(await repos.facilityAssets.findById(ctx, asset.id)).toEqual(asset);
      expect(await repos.facilityAssets.findById(ctx, 'AST-MISSING')).toBeNull();

      await repos.facilityAssets.setStatus(ctx, asset.id, 'Out of Service', '2026-12-16T00:00:00.000Z');
      expect(await repos.facilityAssets.findById(ctx, asset.id)).toEqual({ ...asset, status: 'Out of Service', updatedAt: '2026-12-16T00:00:00.000Z' });
      await repos.facilityAssets.deleteAll(ctx);
      expect(await repos.facilityAssets.count(ctx)).toBe(0);
    });

    it('rejects a batch with a taken asset id or tag code, storing none of it', async () => {
      const [asset, other] = seedAssets;
      await repos.facilityAssets.insertMany(ctx, [asset]);
      await expect(repos.facilityAssets.insertMany(ctx, [other, { ...asset, tagCode: 'NEW-TAG' }])).rejects.toThrow();
      await expect(repos.facilityAssets.insertMany(ctx, [other, { ...other, id: 'AST-NEW', tagCode: asset.tagCode }])).rejects.toThrow();
      expect(await repos.facilityAssets.list(ctx)).toEqual([asset]);
    });
  });

  describe('maintenance tickets', () => {
    it('stores whole tickets, finds them, and updates only the given fields', async () => {
      await repos.maintenanceTickets.insertMany(ctx, seedTickets);
      const ticket: MaintenanceTicket = { ...seedTickets[0], id: 'TKT-NEW', eta: null };
      await repos.maintenanceTickets.insert(ctx, ticket);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(seedTickets.length + 1);
      expect(byId(await repos.maintenanceTickets.list(ctx))).toEqual(byId([...seedTickets, ticket]));
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-NEW')).toEqual(ticket);
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-MISSING')).toBeNull();

      await repos.maintenanceTickets.update(ctx, 'TKT-NEW', { status: 'Resolved', resolvedAt: '2026-12-16T00:00:00.000Z' });
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-NEW')).toEqual({ ...ticket, status: 'Resolved', resolvedAt: '2026-12-16T00:00:00.000Z' });
      await repos.maintenanceTickets.update(ctx, 'TKT-MISSING', { status: 'Closed' });
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-MISSING')).toBeNull();

      await expect(repos.maintenanceTickets.insert(ctx, ticket)).rejects.toThrow();
      await expect(repos.maintenanceTickets.insertMany(ctx, [{ ...ticket, id: 'TKT-OTHER' }, ticket])).rejects.toThrow();
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-OTHER')).toBeNull();
      await repos.maintenanceTickets.deleteAll(ctx);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(0);
    });
  });

  describe('orientation requests', () => {
    beforeEach(async () => {
      await repos.orientationRequests.insert(ctx, orientation('ORI-1', 'MEM-1', 'confirmed'));
      await repos.orientationRequests.insert(ctx, orientation('ORI-2', 'MEM-1'));
      await repos.orientationRequests.insert(ctx, orientation('ORI-3', 'MEM-2'));
    });

    it('lists requests and finds pending ones, for a member or by id', async () => {
      expect(ids(await repos.orientationRequests.list(ctx))).toEqual(['ORI-1', 'ORI-2', 'ORI-3']);
      expect(ids(await repos.orientationRequests.listForMember(ctx, 'MEM-1'))).toEqual(['ORI-1', 'ORI-2']);
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-1')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-3')).toBeNull();

      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2', 'MEM-1')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2', 'MEM-2')).toBeNull();
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-1')).toBeNull();
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-MISSING')).toBeNull();
    });

    it('replaces a request on save, rejects a taken id, and deletes by member or all', async () => {
      const confirmed = { ...orientation('ORI-2', 'MEM-1', 'confirmed'), confirmedAt: '2026-12-16T00:00:00.000Z', confirmedBy: 'USR-STAFF' };
      await repos.orientationRequests.save(ctx, confirmed);
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-1')).toBeNull();
      expect((await repos.orientationRequests.listForMember(ctx, 'MEM-1')).find((request) => request.id === 'ORI-2')).toEqual(confirmed);
      await expect(repos.orientationRequests.insert(ctx, orientation('ORI-3', 'MEM-4'))).rejects.toThrow();

      await repos.orientationRequests.deleteForMember(ctx, 'MEM-1');
      expect(ids(await repos.orientationRequests.list(ctx))).toEqual(['ORI-3']);
      await repos.orientationRequests.deleteAll(ctx);
      expect(await repos.orientationRequests.list(ctx)).toEqual([]);
    });
  });

  describe('unit of work', () => {
    it('returns the result of its work and keeps the writes', async () => {
      const result = await persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, seedMembers[0]);
        await tx.users.insert(ctx, user('USR-1', 'one@example.test'));
        return 'done';
      });
      expect(result).toBe('done');
      expect(await repos.members.findById(ctx, seedMembers[0].id)).toEqual(seedMembers[0]);
      expect(await repos.users.count(ctx)).toBe(1);
    });

    it('runs units of work for one tenant one at a time, in the order they started', async () => {
      const events: string[] = [];
      const firstMayFinish = deferred();
      const first = persistence.unitOfWork.run(ctx, async () => {
        events.push('first started');
        await firstMayFinish.promise;
        events.push('first finished');
        return 1;
      });
      const second = persistence.unitOfWork.run(ctx, async () => {
        events.push('second started');
        return 2;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toEqual(['first started']);
      firstMayFinish.resolve();
      expect(await Promise.all([first, second])).toEqual([1, 2]);
      expect(events).toEqual(['first started', 'first finished', 'second started']);
    });

    it('passes on the failure of its work and then runs the next one', async () => {
      await expect(persistence.unitOfWork.run(ctx, async () => {
        throw new Error('work failed');
      })).rejects.toThrow('work failed');
      expect(await persistence.unitOfWork.run(ctx, async () => 'next')).toBe('next');
    });

    it('refuses to start a unit of work inside another one', async () => {
      await expect(persistence.unitOfWork.run(ctx, () => persistence.unitOfWork.run(ctx, async () => 'inner')))
        .rejects.toThrow('A unit of work cannot start inside another one');
      expect(await persistence.unitOfWork.run(ctx, async () => 'next')).toBe('next');
    });

    it('undoes every write of work that fails', async () => {
      const [kept, changed, removed] = seedMembers;
      await repos.members.insertMany(ctx, [kept, changed, removed]);
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 5, spotsLeft: 2 })]);
      await repos.settings.saveBranding(ctx, { studioName: 'Before' } as any);
      await repos.license.saveLegacyLicense({ sku: 'BEFORE' });

      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, { ...kept, id: 'MEM-ADDED' });
        await tx.members.save(ctx, { ...changed, name: 'Changed' });
        await tx.members.delete(ctx, removed.id);
        await tx.classes.reserveSpot(ctx, 'CLS-A');
        await tx.settings.saveBranding(ctx, { studioName: 'After' } as any);
        await tx.settings.insertAccessPassKey(ctx, 'key-in-failed-work');
        await tx.license.saveLegacyLicense({ sku: 'AFTER' });
        await tx.users.insert(ctx, user('USR-1', 'one@example.test'));
        await tx.users.insert(ctx, user('USR-2', 'one@example.test'));
      })).rejects.toThrow();

      expect(byId(await repos.members.list(ctx))).toEqual(byId([kept, changed, removed]));
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(2);
      expect(await repos.settings.getBranding(ctx)).toEqual({ studioName: 'Before' });
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      expect(await repos.license.getLegacyLicense()).toEqual({ sku: 'BEFORE' });
      expect(await repos.users.count(ctx)).toBe(0);
    });
  });

  describe('tenant isolation', () => {
    /** One record in every tenant-owned repository. */
    async function fill(tenant: TenantContext): Promise<void> {
      await repos.members.insertMany(tenant, seedMembers);
      await repos.studio.insert(tenant, seedStudio);
      await repos.classes.insertMany(tenant, seedClasses);
      await repos.classBookings.insert(tenant, booking('MEM-1', seedClasses[0].id));
      await repos.classWaitlist.insert(tenant, waitlistEntry('MEM-1', seedClasses[1].id, '2026-12-01T10:00:00.000Z'));
      await repos.enrollments.insert(tenant, enrollment('ENR-1', 'MEM-1'));
      await repos.users.insert(tenant, user('USR-1', 'shared@example.test', { role: 'member', memberId: 'MEM-1' }));
      await repos.sessions.insert(tenant, session('hash-1', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.settings.saveBranding(tenant, { studioName: `Studio ${tenant.tenantId}` } as any);
      await repos.settings.insertAccessPassKey(tenant, `key-${tenant.tenantId}`);
      await repos.accessPasses.issue(tenant, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      await repos.facilityAssets.insertMany(tenant, seedAssets);
      await repos.maintenanceTickets.insertMany(tenant, seedTickets);
      await repos.orientationRequests.insert(tenant, orientation('ORI-1', 'MEM-1'));
    }

    async function expectEmpty(tenant: TenantContext): Promise<void> {
      expect(await repos.members.count(tenant)).toBe(0);
      expect(await repos.members.findById(tenant, seedMembers[0].id)).toBeNull();
      expect(await repos.studio.get(tenant)).toBeNull();
      expect(await repos.classes.list(tenant)).toEqual([]);
      expect(await repos.classBookings.list(tenant)).toEqual([]);
      expect(await repos.classWaitlist.list(tenant)).toEqual([]);
      expect(await repos.enrollments.findByMember(tenant, 'MEM-1')).toBeNull();
      expect(await repos.users.findByEmail(tenant, 'shared@example.test')).toBeNull();
      expect(await repos.sessions.findByTokenHash(tenant, 'hash-1')).toBeNull();
      expect(await repos.settings.getBranding(tenant)).toBeNull();
      expect(await repos.settings.getAccessPassKey(tenant)).toBeNull();
      expect(await repos.accessPasses.findUnconsumed(tenant, 'MEM-1', 'pass-1')).toBeNull();
      expect(await repos.facilityAssets.list(tenant)).toEqual([]);
      expect(await repos.maintenanceTickets.list(tenant)).toEqual([]);
      expect(await repos.orientationRequests.list(tenant)).toEqual([]);
    }

    it('shows a tenant none of another tenant\'s records', async () => {
      await fill(ctx);
      await expectEmpty(tenantB);
      expect(await repos.classes.reserveSpot(tenantB, seedClasses[0].id)).toBe(false);
      expect(await repos.accessPasses.consume(tenantB, 'MEM-1', 'pass-1')).toBe(false);
      expect(await repos.members.delete(tenantB, seedMembers[0].id)).toBe(false);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length);
    });

    it('applies unique keys per tenant, so two tenants can hold the same ids, emails, and keys', async () => {
      await fill(ctx);
      await fill(tenantB);
      expect(await repos.settings.getAccessPassKey(ctx)).toBe(`key-${ctx.tenantId}`);
      expect(await repos.settings.getAccessPassKey(tenantB)).toBe(`key-${tenantB.tenantId}`);
    });

    it('changes and deletes only the given tenant\'s records', async () => {
      await fill(ctx);
      await fill(tenantB);
      await repos.members.save(tenantB, { ...seedMembers[0], name: 'Tenant B' });
      await repos.classBookings.claimCancellation(tenantB, booking('MEM-1', seedClasses[0].id).id);
      await repos.members.deleteAll(tenantB);
      await repos.studio.deleteAll(tenantB);
      await repos.classes.deleteAll(tenantB);
      await repos.classBookings.deleteAll(tenantB);
      await repos.classWaitlist.deleteAll(tenantB);
      await repos.enrollments.deleteAll(tenantB);
      await repos.users.delete(tenantB, 'USR-1');
      await repos.sessions.deleteForUser(tenantB, 'USR-1');
      await repos.settings.deleteAccessPassKey(tenantB);
      await repos.accessPasses.deleteAll(tenantB);
      await repos.facilityAssets.deleteAll(tenantB);
      await repos.maintenanceTickets.deleteAll(tenantB);
      await repos.orientationRequests.deleteAll(tenantB);

      expect(byId(await repos.members.list(ctx))).toEqual(byId(seedMembers));
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', seedClasses[0].id)).toMatchObject({ cancellationStarted: false });
      expect(await repos.studio.count(ctx)).toBe(1);
      expect(await repos.classes.count(ctx)).toBe(seedClasses.length);
      expect(await repos.classWaitlist.count(ctx)).toBe(1);
      expect(await repos.enrollments.count(ctx)).toBe(1);
      expect(await repos.users.count(ctx)).toBe(1);
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).not.toBeNull();
      expect(await repos.settings.getAccessPassKey(ctx)).toBe(`key-${ctx.tenantId}`);
      expect(await repos.accessPasses.count(ctx)).toBe(1);
      expect(await repos.facilityAssets.count(ctx)).toBe(seedAssets.length);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(seedTickets.length);
      expect(await repos.orientationRequests.list(ctx)).toHaveLength(1);
    });

    it('does not make one tenant\'s unit of work wait for another tenant\'s', async () => {
      const tenantAMayFinish = deferred();
      const tenantA = persistence.unitOfWork.run(ctx, async () => {
        await tenantAMayFinish.promise;
        return 'A';
      });
      expect(await persistence.unitOfWork.run(tenantB, async () => 'B')).toBe('B');
      tenantAMayFinish.resolve();
      expect(await tenantA).toBe('A');
    });

    it('gives a unit of work repositories that serve only its own tenant', async () => {
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, seedMembers[0]);
        await tx.members.list(tenantB);
      })).rejects.toThrow();
      expect(await repos.members.count(ctx)).toBe(0);
      expect(await repos.members.count(tenantB)).toBe(0);
    });
  });
}
