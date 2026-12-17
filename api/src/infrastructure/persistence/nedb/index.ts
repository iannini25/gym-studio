// NeDB adapter: implements the persistence ports with one NeDB file per collection in a data directory.
// It is the only module that imports the NeDB driver. Milestone 6.2 replaces it with PostgreSQL.
//
// This adapter holds a single tenant (DEFAULT_TENANT_ID) and refuses a context for any other tenant.
// NeDB has no transactions: its unit of work serializes units of work but cannot roll them back.
import fs from 'node:fs';
import path from 'node:path';
import Nedb from '@seald-io/nedb';
import { DEFAULT_TENANT_ID, type TenantContext } from '../../../application/tenancy.js';
import {
  reservationKey,
  type AccessPassRepository,
  type ClassBookingRepository,
  type ClassRepository,
  type ClassWaitlistRepository,
  type EnrollmentRepository,
  type FacilityAssetRepository,
  type LicenseRepository,
  type MaintenanceTicketRepository,
  type MemberRepository,
  type OrientationRequestRepository,
  type Persistence,
  type Repositories,
  type SessionRepository,
  type StudioRepository,
  type TenantSettingsRepository,
  type UnitOfWork,
  type UserRepository
} from '../../../application/persistence.js';
import type { ClassWaitlistEntry, StudioDetails } from '../../../types.js';

const Datastore: any = Nedb;

const FILES = {
  members: 'members.db',
  studio: 'studio.db',
  classes: 'classes.db',
  classBookings: 'class-bookings.db',
  classWaitlist: 'class-waitlist.db',
  enrollments: 'enrollments.db',
  users: 'users.db',
  sessions: 'sessions.db',
  config: 'config.db',
  accessPasses: 'access-passes.db',
  facilityAssets: 'facility-assets.db',
  maintenanceTickets: 'maintenance-tickets.db',
  orientationRequests: 'orientation-requests.db'
} as const;

/** The raw NeDB datastores. Only this adapter and tests that build states no API can create use them. */
export type NedbStores = Record<keyof typeof FILES, any>;

export interface NedbPersistence extends Persistence {
  readonly stores: NedbStores;
}

type Doc = Record<string, any>;

// NeDB adds an `_id` to every document. It is the driver's, not the domain's, so it never leaves the
// adapter, and an `_id` a caller passes in is never written.
function fromStore<T>(doc: Doc | null): T | null {
  if (!doc) return null;
  const { _id, ...record } = doc;
  return record as T;
}

function allFromStore<T>(docs: Doc[]): T[] {
  return docs.map((doc) => fromStore<T>(doc) as T);
}

function toStore(record: object): Doc {
  const { _id, ...doc } = record as Doc;
  return doc;
}

function assertHeldTenant(ctx: TenantContext): void {
  if (ctx.tenantId !== DEFAULT_TENANT_ID) {
    throw new Error(`The NeDB adapter holds only the default tenant; tenant ${ctx.tenantId} is not available`);
  }
}

/** Returns the datastore for a tenant-scoped call, after checking the tenant is the one this store holds. */
function scoped(store: any): (ctx: TenantContext) => any {
  return (ctx) => {
    assertHeldTenant(ctx);
    return store;
  };
}

function memberRepository(store: any): MemberRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async findById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id })); },
    async findByIds(ctx, ids) { return allFromStore(await db(ctx).findAsync({ id: { $in: [...ids] } })); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, member) { await db(ctx).insertAsync(toStore(member)); },
    async insertMany(ctx, members) { await db(ctx).insertAsync(members.map(toStore)); },
    async save(ctx, member) { await db(ctx).updateAsync({ id: member.id }, toStore(member), {}); },
    async delete(ctx, id) { return (await db(ctx).removeAsync({ id }, {})) > 0; },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function studioRepository(store: any): StudioRepository {
  const db = scoped(store);
  return {
    async get(ctx) { return fromStore(await db(ctx).findOneAsync({})); },
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, studio) { return fromStore<StudioDetails>(await db(ctx).insertAsync(toStore(studio))) as StudioDetails; },
    async save(ctx, studio) { await db(ctx).updateAsync({}, toStore(studio), {}); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function classRepository(store: any): ClassRepository {
  const db = scoped(store);
  return {
    async list(ctx, filter) {
      return allFromStore(await db(ctx).findAsync(filter?.category ? { category: filter.category } : {}));
    },
    async findById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id })); },
    async reserveSpot(ctx, id) {
      const { numAffected } = await db(ctx).updateAsync({ id, spotsLeft: { $gt: 0 } }, { $inc: { spotsLeft: -1 } }, {});
      return numAffected > 0;
    },
    async releaseSpot(ctx, id) {
      const { numAffected } = await db(ctx).updateAsync(
        { id, $where(this: Doc) { return this.spotsLeft < this.capacity; } },
        { $inc: { spotsLeft: 1 } },
        {}
      );
      return numAffected > 0;
    },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insertMany(ctx, classes) { await db(ctx).insertAsync(classes.map(toStore)); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function classBookingRepository(store: any): ClassBookingRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async listForMember(ctx, memberId) { return allFromStore(await db(ctx).findAsync({ memberId })); },
    async findForMember(ctx, memberId, classId) {
      return fromStore(await db(ctx).findOneAsync({ bookingKey: reservationKey(memberId, classId) }));
    },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, booking) { await db(ctx).insertAsync(toStore(booking)); },
    async delete(ctx, id) { await db(ctx).removeAsync({ id }, {}); },
    async claimCancellation(ctx, id) {
      const { numAffected } = await db(ctx).updateAsync(
        { id, cancellationStarted: false },
        { $set: { cancellationStarted: true } },
        {}
      );
      return numAffected > 0;
    },
    async releaseCancellation(ctx, id) {
      await db(ctx).updateAsync({ id }, { $set: { cancellationStarted: false } }, {});
    },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function classWaitlistRepository(store: any): ClassWaitlistRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async listWaiting(ctx, classId) {
      const entries = allFromStore<ClassWaitlistEntry>(await db(ctx).findAsync({ classId, status: 'waiting' }));
      return entries.sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
    },
    async listWaitingForMember(ctx, memberId) {
      return allFromStore(await db(ctx).findAsync({ memberId, status: 'waiting' }));
    },
    async findForMember(ctx, memberId, classId) {
      return fromStore(await db(ctx).findOneAsync({ waitlistKey: reservationKey(memberId, classId) }));
    },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, entry) { await db(ctx).insertAsync(toStore(entry)); },
    async markCancelled(ctx, id, cancelledAt) {
      await db(ctx).updateAsync({ id }, { $set: { status: 'cancelled', cancelledAt } }, {});
    },
    async markPromoted(ctx, id, promotedAt) {
      await db(ctx).updateAsync({ id }, { $set: { status: 'promoted', position: 0, promotedAt } }, {});
    },
    async setPosition(ctx, id, position) { await db(ctx).updateAsync({ id }, { $set: { position } }, {}); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function enrollmentRepository(store: any): EnrollmentRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async findByMember(ctx, memberId) { return fromStore(await db(ctx).findOneAsync({ memberId })); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, enrollment) { await db(ctx).insertAsync(toStore(enrollment)); },
    async save(ctx, enrollment) { await db(ctx).updateAsync({ id: enrollment.id }, toStore(enrollment), {}); },
    async delete(ctx, id) { await db(ctx).removeAsync({ id }, {}); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function userRepository(store: any): UserRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async listByRoles(ctx, roles) { return allFromStore(await db(ctx).findAsync({ role: { $in: [...roles] } })); },
    async findById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id })); },
    async findActiveById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id, active: true })); },
    async findByEmail(ctx, email) { return fromStore(await db(ctx).findOneAsync({ email })); },
    async findActiveByEmail(ctx, email) { return fromStore(await db(ctx).findOneAsync({ email, active: true })); },
    async findByMemberId(ctx, memberId) { return fromStore(await db(ctx).findOneAsync({ memberId })); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, user) { await db(ctx).insertAsync(toStore(user)); },
    async save(ctx, user) { await db(ctx).updateAsync({ id: user.id }, toStore(user), {}); },
    async delete(ctx, id) { await db(ctx).removeAsync({ id }, {}); }
  };
}

function sessionRepository(store: any): SessionRepository {
  const db = scoped(store);
  return {
    async insert(ctx, session) { await db(ctx).insertAsync(toStore(session)); },
    async findByTokenHash(ctx, tokenHash) { return fromStore(await db(ctx).findOneAsync({ tokenHash })); },
    async deleteByTokenHash(ctx, tokenHash) { await db(ctx).removeAsync({ tokenHash }, {}); },
    async deleteForUser(ctx, userId) { await db(ctx).removeAsync({ userId }, { multi: true }); },
    async deleteExpiredForUser(ctx, userId, now) {
      await db(ctx).removeAsync({ userId, expiresAt: { $lt: now } }, { multi: true });
    }
  };
}

// Settings and the retired license share the `config` collection, one document per key.
const BRANDING_KEY = 'branding';
const ACCESS_PASS_KEY = 'access-pass-signing-key';
const LICENSE_KEY = 'license';
const SIGNED_LICENSE_KEY = 'signed-license';

async function configValue(store: any, key: string): Promise<any> {
  const doc = await store.findOneAsync({ key });
  return doc ? doc.value : null;
}

function settingsRepository(store: any): TenantSettingsRepository {
  const db = scoped(store);
  return {
    async getBranding(ctx) { return configValue(db(ctx), BRANDING_KEY); },
    async saveBranding(ctx, value) {
      await db(ctx).updateAsync({ key: BRANDING_KEY }, { key: BRANDING_KEY, value }, { upsert: true });
    },
    async getAccessPassKey(ctx) { return configValue(db(ctx), ACCESS_PASS_KEY); },
    async insertAccessPassKey(ctx, value) { await db(ctx).insertAsync({ key: ACCESS_PASS_KEY, value }); },
    async deleteAccessPassKey(ctx) { await db(ctx).removeAsync({ key: ACCESS_PASS_KEY }, {}); }
  };
}

function licenseRepository(store: any): LicenseRepository {
  return {
    getLegacyLicense() { return configValue(store, LICENSE_KEY); },
    async saveLegacyLicense(value) {
      await store.updateAsync({ key: LICENSE_KEY }, { key: LICENSE_KEY, value }, { upsert: true });
    },
    getSignedLicense() { return configValue(store, SIGNED_LICENSE_KEY); },
    async saveSignedLicense(value, importedAt) {
      await store.updateAsync({ key: SIGNED_LICENSE_KEY }, { key: SIGNED_LICENSE_KEY, value, importedAt }, { upsert: true });
    }
  };
}

function accessPassRepository(store: any): AccessPassRepository {
  const db = scoped(store);
  return {
    async count(ctx) { return db(ctx).countAsync({}); },
    async issue(ctx, { memberId, tokenHash, expiresAt }) {
      await db(ctx).updateAsync(
        { memberId },
        { $set: { memberId, tokenHash, expiresAt, consumed: false } },
        { upsert: true }
      );
    },
    async findUnconsumed(ctx, memberId, tokenHash) {
      return fromStore(await db(ctx).findOneAsync({ memberId, tokenHash, consumed: false }));
    },
    async consume(ctx, memberId, tokenHash) {
      const { numAffected } = await db(ctx).updateAsync(
        { memberId, tokenHash, consumed: false },
        { $set: { consumed: true } },
        {}
      );
      return numAffected > 0;
    },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function facilityAssetRepository(store: any): FacilityAssetRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async findById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id })); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insertMany(ctx, assets) { await db(ctx).insertAsync(assets.map(toStore)); },
    async setStatus(ctx, id, status, updatedAt) {
      await db(ctx).updateAsync({ id }, { $set: { status, updatedAt } }, {});
    },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function maintenanceTicketRepository(store: any): MaintenanceTicketRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async findById(ctx, id) { return fromStore(await db(ctx).findOneAsync({ id })); },
    async count(ctx) { return db(ctx).countAsync({}); },
    async insert(ctx, ticket) { await db(ctx).insertAsync(toStore(ticket)); },
    async insertMany(ctx, tickets) { await db(ctx).insertAsync(tickets.map(toStore)); },
    async update(ctx, id, changes) { await db(ctx).updateAsync({ id }, { $set: toStore(changes) }, {}); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

function orientationRequestRepository(store: any): OrientationRequestRepository {
  const db = scoped(store);
  return {
    async list(ctx) { return allFromStore(await db(ctx).findAsync({})); },
    async listForMember(ctx, memberId) { return allFromStore(await db(ctx).findAsync({ memberId })); },
    async findPendingForMember(ctx, memberId) {
      return fromStore(await db(ctx).findOneAsync({ memberId, status: 'pending' }));
    },
    async findPending(ctx, id, memberId) {
      const query = memberId === undefined ? { id, status: 'pending' } : { id, memberId, status: 'pending' };
      return fromStore(await db(ctx).findOneAsync(query));
    },
    async insert(ctx, request) { await db(ctx).insertAsync(toStore(request)); },
    async save(ctx, request) { await db(ctx).updateAsync({ id: request.id }, toStore(request), {}); },
    async deleteForMember(ctx, memberId) { await db(ctx).removeAsync({ memberId }, { multi: true }); },
    async deleteAll(ctx) { await db(ctx).removeAsync({}, { multi: true }); }
  };
}

/** Runs units of work one at a time, in the order they started. NeDB cannot roll back a failed one. */
function serializedUnitOfWork(repositories: Repositories): UnitOfWork {
  let tail: Promise<void> = Promise.resolve();
  return {
    async run(ctx, work) {
      assertHeldTenant(ctx);
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await work(repositories);
      } finally {
        release();
      }
    }
  };
}

export function createNedbPersistence({ dataDir }: { dataDir: string }): NedbPersistence {
  fs.mkdirSync(dataDir, { recursive: true });
  const stores = Object.fromEntries(
    Object.entries(FILES).map(([name, file]) => [name, new Datastore({ filename: path.join(dataDir, file), autoload: true })])
  ) as NedbStores;

  const repositories: Repositories = {
    members: memberRepository(stores.members),
    studio: studioRepository(stores.studio),
    classes: classRepository(stores.classes),
    classBookings: classBookingRepository(stores.classBookings),
    classWaitlist: classWaitlistRepository(stores.classWaitlist),
    enrollments: enrollmentRepository(stores.enrollments),
    users: userRepository(stores.users),
    sessions: sessionRepository(stores.sessions),
    settings: settingsRepository(stores.config),
    license: licenseRepository(stores.config),
    accessPasses: accessPassRepository(stores.accessPasses),
    facilityAssets: facilityAssetRepository(stores.facilityAssets),
    maintenanceTickets: maintenanceTicketRepository(stores.maintenanceTickets),
    orientationRequests: orientationRequestRepository(stores.orientationRequests)
  };

  return {
    name: 'NeDB',
    description: 'NeDB document database',
    location: dataDir,
    stores,
    repositories,
    unitOfWork: serializedUnitOfWork(repositories),
    async init() {
      // Unique indexes carry the uniqueness guarantees the ports promise.
      await stores.members.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.members.ensureIndexAsync({ fieldName: 'email' });
      await stores.classes.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.classBookings.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.classBookings.ensureIndexAsync({ fieldName: 'bookingKey', unique: true });
      await stores.classWaitlist.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.classWaitlist.ensureIndexAsync({ fieldName: 'waitlistKey', unique: true });
      await stores.enrollments.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.enrollments.ensureIndexAsync({ fieldName: 'memberId', unique: true });
      await stores.users.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.users.ensureIndexAsync({ fieldName: 'email', unique: true });
      await stores.sessions.ensureIndexAsync({ fieldName: 'tokenHash', unique: true });
      await stores.config.ensureIndexAsync({ fieldName: 'key', unique: true });
      await stores.accessPasses.ensureIndexAsync({ fieldName: 'memberId', unique: true });
      await stores.facilityAssets.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.facilityAssets.ensureIndexAsync({ fieldName: 'tagCode', unique: true });
      await stores.maintenanceTickets.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.maintenanceTickets.ensureIndexAsync({ fieldName: 'assetId' });
      await stores.orientationRequests.ensureIndexAsync({ fieldName: 'id', unique: true });
      await stores.orientationRequests.ensureIndexAsync({ fieldName: 'memberId' });
    },
    // NeDB writes each change to its file as it happens and holds no connections.
    async close() {}
  };
}
