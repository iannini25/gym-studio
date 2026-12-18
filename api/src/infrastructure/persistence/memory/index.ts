// In-memory adapter: implements the persistence ports in process memory. It is the fast adapter for tests,
// and it continuously proves that business logic does not depend on one database: it passes the same
// repository contract suite as every other adapter (api/test/contract/).
//
// - It holds any number of tenants, each in its own set of tables, so it can prove tenant isolation. As
//   with a foreign key, a tenant's tables accept writes only while the tenant exists.
// - Records are copied on the way in and out, as a database would: changing a record a caller holds never
//   changes what is stored.
// - A unit of work is a transaction: when its work fails, every write it made is undone. Units of work for
//   one tenant run one at a time. A write made outside the unit of work to a row the unit of work also
//   wrote can be overwritten by the rollback (PostgreSQL would lock the row instead); nothing relies on it.
// - Data lives only as long as the process.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Branding } from '../../../branding.js';
import type {
  AccessPassRecord,
  AccessPassRepository,
  ClassBooking,
  ClassBookingRepository,
  ClassRepository,
  ClassWaitlistRepository,
  EnrollmentRecord,
  EnrollmentRepository,
  FacilityAssetRepository,
  LicenseRepository,
  MaintenanceTicketRepository,
  MemberRepository,
  OrientationRequestRepository,
  Persistence,
  Repositories,
  SessionRecord,
  SessionRepository,
  StudioRepository,
  TenantRecord,
  TenantRepository,
  TenantSettingsRepository,
  UnitOfWork,
  UserAccount,
  UserRepository
} from '../../../application/persistence.js';
import { reservationKey } from '../../../application/persistence.js';
import type { TenantContext } from '../../../application/tenancy.js';
import type {
  ClassWaitlistEntry,
  FacilityAsset,
  MaintenanceTicket,
  Member,
  OrientationRequest,
  StudioClass,
  StudioDetails
} from '../../../types.js';

// ---------------------------------------------------------------------------------------------------
// Undo journal: how a failed unit of work is rolled back

interface Journal {
  /** Remembers how to undo one write. */
  record(undo: () => void): void;
}

/** Writes outside a unit of work are final. */
const AUTOCOMMIT: Journal = { record() {} };

class UndoLog implements Journal {
  private readonly undos: Array<() => void> = [];

  record(undo: () => void): void {
    this.undos.push(undo);
  }

  /** Undoes every recorded write, newest first. */
  rollback(): void {
    for (const undo of this.undos.reverse()) undo();
    this.undos.length = 0;
  }

  /** Hands the recorded writes to an enclosing journal. */
  moveTo(journal: Journal): void {
    for (const undo of this.undos) journal.record(undo);
    this.undos.length = 0;
  }
}

/** Runs several writes as one: when any of them fails, the earlier ones are undone too. */
function allOrNothing(journal: Journal, write: (journal: Journal) => void): void {
  const local = new UndoLog();
  try {
    write(local);
  } catch (error) {
    local.rollback();
    throw error;
  }
  local.moveTo(journal);
}

// ---------------------------------------------------------------------------------------------------
// Tables

const copy = <T>(record: T): T => structuredClone(record);

type Unique<T> = readonly [field: string, valueOf: (row: T) => unknown];

/** Rows by key, with unique fields. Every row read or written is a copy. */
class Table<T extends object> {
  private readonly rows = new Map<string, T>();

  /** With `refusal`, the table is empty and refuses every write with that reason. */
  constructor(
    private readonly label: string,
    private readonly keyName: string,
    private readonly uniques: ReadonlyArray<Unique<T>> = [],
    private readonly refusal?: string
  ) {}

  all(): T[] {
    return [...this.rows.values()].map(copy);
  }

  find(match: (row: T) => boolean): T[] {
    return [...this.rows.values()].filter(match).map(copy);
  }

  findOne(match: (row: T) => boolean): T | null {
    return this.find(match)[0] ?? null;
  }

  has(key: string): boolean {
    return this.rows.has(key);
  }

  get(key: string): T | null {
    const row = this.rows.get(key);
    return row === undefined ? null : copy(row);
  }

  count(): number {
    return this.rows.size;
  }

  keys(): string[] {
    return [...this.rows.keys()];
  }

  /** Adds a row. Rejects one whose key or unique fields are taken. */
  insert(key: string, row: T, journal: Journal): void {
    if (this.rows.has(key)) throw this.conflict(this.keyName);
    this.put(key, row, journal);
  }

  /** Adds the row, or replaces the one with the same key. */
  upsert(key: string, row: T, journal: Journal): void {
    this.put(key, row, journal);
  }

  /** Replaces the row with `change(row)`. False, and nothing changes, when there is no row or `change` returns null. */
  update(key: string, change: (row: T) => T | null, journal: Journal): boolean {
    const row = this.rows.get(key);
    if (row === undefined) return false;
    const next = change(copy(row));
    if (next === null) return false;
    this.put(key, next, journal);
    return true;
  }

  delete(key: string, journal: Journal): boolean {
    const row = this.rows.get(key);
    if (row === undefined) return false;
    this.rows.delete(key);
    journal.record(() => this.rows.set(key, row));
    return true;
  }

  deleteWhere(match: (row: T) => boolean, journal: Journal): void {
    for (const [key, row] of this.rows) {
      if (match(row)) this.delete(key, journal);
    }
  }

  private put(key: string, row: T, journal: Journal): void {
    if (this.refusal !== undefined) throw new Error(`Cannot store the ${this.label}: ${this.refusal}`);
    for (const [field, valueOf] of this.uniques) {
      const value = valueOf(row);
      for (const [otherKey, other] of this.rows) {
        if (otherKey !== key && valueOf(other) === value) throw this.conflict(field);
      }
    }
    const previous = this.rows.get(key);
    this.rows.set(key, copy(row));
    journal.record(() => {
      if (previous === undefined) this.rows.delete(key);
      else this.rows.set(key, previous);
    });
  }

  private conflict(field: string): Error {
    return new Error(`Cannot store the ${this.label}: another ${this.label} has the same ${field} (unique constraint)`);
  }
}

interface Setting {
  value: unknown;
  importedAt?: string;
}

/** A tenant's tables. With `refusal`, they are empty and refuse writes (the tenant does not exist). */
function tenantTables(refusal?: string) {
  return {
    members: new Table<Member>('member', 'id', [], refusal),
    studio: new Table<StudioDetails>('studio', 'key', [], refusal),
    classes: new Table<StudioClass>('class', 'id', [], refusal),
    classBookings: new Table<ClassBooking>('class booking', 'id', [['bookingKey', (row) => row.bookingKey]], refusal),
    classWaitlist: new Table<ClassWaitlistEntry>('waitlist entry', 'id', [['waitlistKey', (row) => row.waitlistKey]], refusal),
    enrollments: new Table<EnrollmentRecord>('enrollment', 'id', [['memberId', (row) => row.memberId]], refusal),
    users: new Table<UserAccount>('user', 'id', [['email', (row) => row.email]], refusal),
    sessions: new Table<SessionRecord>('session', 'tokenHash', [], refusal),
    settings: new Table<Setting>('setting', 'key', [], refusal),
    accessPasses: new Table<AccessPassRecord>('access pass', 'memberId', [], refusal),
    facilityAssets: new Table<FacilityAsset>('facility asset', 'id', [['tagCode', (row) => row.tagCode]], refusal),
    maintenanceTickets: new Table<MaintenanceTicket>('maintenance ticket', 'id', [], refusal),
    orientationRequests: new Table<OrientationRequest>('orientation request', 'id', [], refusal)
  };
}

type TenantTables = ReturnType<typeof tenantTables>;

/** Everything the adapter stores: the tenants, one set of tables per tenant, and the deployment-wide license. */
class MemoryState {
  readonly tenantRecords = new Table<TenantRecord>('tenant', 'id', [['slug', (row) => row.slug]]);
  private readonly tenants = new Map<string, TenantTables>();
  readonly license = new Table<Setting>('license', 'key');
  /** Numbers the studio rows, which have no id of their own. */
  studioSequence = 0;

  /** The tenant's tables; while the tenant does not exist, empty tables that refuse writes. */
  tables(tenantId: string): TenantTables {
    if (!this.tenantRecords.has(tenantId)) return tenantTables(`tenant ${tenantId} does not exist (foreign key)`);
    let tables = this.tenants.get(tenantId);
    if (!tables) {
      tables = tenantTables();
      this.tenants.set(tenantId, tables);
    }
    return tables;
  }
}

// ---------------------------------------------------------------------------------------------------
// Repositories

type TablesFor = (ctx: TenantContext) => TenantTables;

function tenantRepository(table: Table<TenantRecord>, journal: Journal): TenantRepository {
  return {
    async list() { return table.all(); },
    async findById(id) { return table.get(id); },
    async insert(tenant) { table.insert(tenant.id, tenant, journal); }
  };
}

function memberRepository(tables: TablesFor, journal: Journal): MemberRepository {
  const t = (ctx: TenantContext) => tables(ctx).members;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async findByIds(ctx, ids) { return t(ctx).find((member) => ids.includes(member.id)); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, member) { t(ctx).insert(member.id, member, journal); },
    async insertMany(ctx, members) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const member of members) table.insert(member.id, member, local);
      });
    },
    async save(ctx, member) { t(ctx).update(member.id, () => member, journal); },
    async delete(ctx, id) { return t(ctx).delete(id, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function studioRepository(state: MemoryState, tables: TablesFor, journal: Journal): StudioRepository {
  const t = (ctx: TenantContext) => tables(ctx).studio;
  return {
    async get(ctx) { return t(ctx).findOne(() => true); },
    async list(ctx) { return t(ctx).all(); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, studio) {
      t(ctx).insert(`studio-${++state.studioSequence}`, studio, journal);
      return copy(studio);
    },
    async save(ctx, studio) {
      const table = t(ctx);
      const [key] = table.keys();
      if (key !== undefined) table.update(key, () => studio, journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classRepository(tables: TablesFor, journal: Journal): ClassRepository {
  const t = (ctx: TenantContext) => tables(ctx).classes;
  return {
    async list(ctx, filter) {
      const category = filter?.category;
      return category ? t(ctx).find((cls) => cls.category === category) : t(ctx).all();
    },
    async findById(ctx, id) { return t(ctx).get(id); },
    async reserveSpot(ctx, id) {
      return t(ctx).update(id, (cls) => (cls.spotsLeft > 0 ? { ...cls, spotsLeft: cls.spotsLeft - 1 } : null), journal);
    },
    async releaseSpot(ctx, id) {
      return t(ctx).update(id, (cls) => (cls.spotsLeft < cls.capacity ? { ...cls, spotsLeft: cls.spotsLeft + 1 } : null), journal);
    },
    async count(ctx) { return t(ctx).count(); },
    async insertMany(ctx, classes) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const cls of classes) table.insert(cls.id, cls, local);
      });
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classBookingRepository(tables: TablesFor, journal: Journal): ClassBookingRepository {
  const t = (ctx: TenantContext) => tables(ctx).classBookings;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listForMember(ctx, memberId) { return t(ctx).find((booking) => booking.memberId === memberId); },
    async findForMember(ctx, memberId, classId) {
      const key = reservationKey(memberId, classId);
      return t(ctx).findOne((booking) => booking.bookingKey === key);
    },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, booking) { t(ctx).insert(booking.id, booking, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); },
    async claimCancellation(ctx, id) {
      return t(ctx).update(id, (booking) => (booking.cancellationStarted ? null : { ...booking, cancellationStarted: true }), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classWaitlistRepository(tables: TablesFor, journal: Journal): ClassWaitlistRepository {
  const t = (ctx: TenantContext) => tables(ctx).classWaitlist;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listWaiting(ctx, classId) {
      return t(ctx)
        .find((entry) => entry.classId === classId && entry.status === 'waiting')
        .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
    },
    async listWaitingForMember(ctx, memberId) {
      return t(ctx).find((entry) => entry.memberId === memberId && entry.status === 'waiting');
    },
    async findForMember(ctx, memberId, classId) {
      const key = reservationKey(memberId, classId);
      return t(ctx).findOne((entry) => entry.waitlistKey === key);
    },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, entry) { t(ctx).insert(entry.id, entry, journal); },
    async markCancelled(ctx, id, cancelledAt) {
      t(ctx).update(id, (entry) => ({ ...entry, status: 'cancelled', cancelledAt }), journal);
    },
    async markPromoted(ctx, id, promotedAt) {
      t(ctx).update(id, (entry) => ({ ...entry, status: 'promoted', position: 0, promotedAt }), journal);
    },
    async setPosition(ctx, id, position) {
      t(ctx).update(id, (entry) => ({ ...entry, position }), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function enrollmentRepository(tables: TablesFor, journal: Journal): EnrollmentRepository {
  const t = (ctx: TenantContext) => tables(ctx).enrollments;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findByMember(ctx, memberId) { return t(ctx).findOne((enrollment) => enrollment.memberId === memberId); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, enrollment) { t(ctx).insert(enrollment.id, enrollment, journal); },
    async save(ctx, enrollment) { t(ctx).update(enrollment.id, () => enrollment, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function userRepository(tables: TablesFor, journal: Journal): UserRepository {
  const t = (ctx: TenantContext) => tables(ctx).users;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listByRoles(ctx, roles) { return t(ctx).find((user) => roles.includes(user.role)); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async findActiveById(ctx, id) { return t(ctx).findOne((user) => user.id === id && user.active); },
    async findByEmail(ctx, email) { return t(ctx).findOne((user) => user.email === email); },
    async findActiveByEmail(ctx, email) { return t(ctx).findOne((user) => user.email === email && user.active); },
    async findByMemberId(ctx, memberId) { return t(ctx).findOne((user) => user.memberId === memberId); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, user) { t(ctx).insert(user.id, user, journal); },
    async save(ctx, user) { t(ctx).update(user.id, () => user, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); }
  };
}

function sessionRepository(tables: TablesFor, journal: Journal): SessionRepository {
  const t = (ctx: TenantContext) => tables(ctx).sessions;
  return {
    async insert(ctx, session) { t(ctx).insert(session.tokenHash, session, journal); },
    async findByTokenHash(ctx, tokenHash) { return t(ctx).get(tokenHash); },
    async deleteByTokenHash(ctx, tokenHash) { t(ctx).delete(tokenHash, journal); },
    async deleteForUser(ctx, userId) { t(ctx).deleteWhere((session) => session.userId === userId, journal); },
    async deleteExpiredForUser(ctx, userId, now) {
      t(ctx).deleteWhere((session) => session.userId === userId && session.expiresAt < now, journal);
    }
  };
}

const BRANDING_KEY = 'branding';
const ACCESS_PASS_KEY = 'access-pass-signing-key';
const LICENSE_KEY = 'license';
const SIGNED_LICENSE_KEY = 'signed-license';

function settingValue(table: Table<Setting>, key: string): any {
  return table.get(key)?.value ?? null;
}

function settingsRepository(tables: TablesFor, journal: Journal): TenantSettingsRepository {
  const t = (ctx: TenantContext) => tables(ctx).settings;
  return {
    async getBranding(ctx) { return settingValue(t(ctx), BRANDING_KEY) as Partial<Branding> | null; },
    async saveBranding(ctx, value) { t(ctx).upsert(BRANDING_KEY, { value }, journal); },
    async getAccessPassKey(ctx) { return settingValue(t(ctx), ACCESS_PASS_KEY) as string | null; },
    async insertAccessPassKey(ctx, value) { t(ctx).insert(ACCESS_PASS_KEY, { value }, journal); },
    async deleteAccessPassKey(ctx) { t(ctx).delete(ACCESS_PASS_KEY, journal); }
  };
}

function licenseRepository(table: Table<Setting>, journal: Journal): LicenseRepository {
  return {
    async getLegacyLicense() { return settingValue(table, LICENSE_KEY); },
    async saveLegacyLicense(value) { table.upsert(LICENSE_KEY, { value }, journal); },
    async getSignedLicense() { return settingValue(table, SIGNED_LICENSE_KEY); },
    async saveSignedLicense(value, importedAt) { table.upsert(SIGNED_LICENSE_KEY, { value, importedAt }, journal); }
  };
}

function accessPassRepository(tables: TablesFor, journal: Journal): AccessPassRepository {
  const t = (ctx: TenantContext) => tables(ctx).accessPasses;
  const unconsumed = (memberId: string, tokenHash: string) => (pass: AccessPassRecord) =>
    pass.memberId === memberId && pass.tokenHash === tokenHash && !pass.consumed;
  return {
    async count(ctx) { return t(ctx).count(); },
    async issue(ctx, { memberId, tokenHash, expiresAt }) {
      t(ctx).upsert(memberId, { memberId, tokenHash, expiresAt, consumed: false }, journal);
    },
    async findUnconsumed(ctx, memberId, tokenHash) { return t(ctx).findOne(unconsumed(memberId, tokenHash)); },
    async consume(ctx, memberId, tokenHash) {
      const match = unconsumed(memberId, tokenHash);
      return t(ctx).update(memberId, (pass) => (match(pass) ? { ...pass, consumed: true } : null), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function facilityAssetRepository(tables: TablesFor, journal: Journal): FacilityAssetRepository {
  const t = (ctx: TenantContext) => tables(ctx).facilityAssets;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async count(ctx) { return t(ctx).count(); },
    async insertMany(ctx, assets) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const asset of assets) table.insert(asset.id, asset, local);
      });
    },
    async setStatus(ctx, id, status, updatedAt) {
      t(ctx).update(id, (asset) => ({ ...asset, status, updatedAt }), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function maintenanceTicketRepository(tables: TablesFor, journal: Journal): MaintenanceTicketRepository {
  const t = (ctx: TenantContext) => tables(ctx).maintenanceTickets;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, ticket) { t(ctx).insert(ticket.id, ticket, journal); },
    async insertMany(ctx, tickets) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const ticket of tickets) table.insert(ticket.id, ticket, local);
      });
    },
    async update(ctx, id, changes) { t(ctx).update(id, (ticket) => ({ ...ticket, ...changes }), journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function orientationRequestRepository(tables: TablesFor, journal: Journal): OrientationRequestRepository {
  const t = (ctx: TenantContext) => tables(ctx).orientationRequests;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listForMember(ctx, memberId) { return t(ctx).find((request) => request.memberId === memberId); },
    async findPendingForMember(ctx, memberId) {
      return t(ctx).findOne((request) => request.memberId === memberId && request.status === 'pending');
    },
    async findPending(ctx, id, memberId) {
      return t(ctx).findOne((request) =>
        request.id === id && request.status === 'pending' && (memberId === undefined || request.memberId === memberId));
    },
    async insert(ctx, request) { t(ctx).insert(request.id, request, journal); },
    async save(ctx, request) { t(ctx).update(request.id, () => request, journal); },
    async deleteForMember(ctx, memberId) { t(ctx).deleteWhere((request) => request.memberId === memberId, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

/**
 * The repositories over the state. `journal` records their writes for a rollback. With `boundTenant`
 * (inside a unit of work), they serve only that tenant.
 */
function createRepositories(state: MemoryState, journal: Journal, boundTenant?: string): Repositories {
  const tables: TablesFor = (ctx) => {
    if (boundTenant !== undefined && ctx.tenantId !== boundTenant) {
      throw new Error(`This unit of work belongs to tenant ${boundTenant}; tenant ${ctx.tenantId} cannot use it`);
    }
    return state.tables(ctx.tenantId);
  };
  return {
    tenants: tenantRepository(state.tenantRecords, journal),
    members: memberRepository(tables, journal),
    studio: studioRepository(state, tables, journal),
    classes: classRepository(tables, journal),
    classBookings: classBookingRepository(tables, journal),
    classWaitlist: classWaitlistRepository(tables, journal),
    enrollments: enrollmentRepository(tables, journal),
    users: userRepository(tables, journal),
    sessions: sessionRepository(tables, journal),
    settings: settingsRepository(tables, journal),
    license: licenseRepository(state.license, journal),
    accessPasses: accessPassRepository(tables, journal),
    facilityAssets: facilityAssetRepository(tables, journal),
    maintenanceTickets: maintenanceTicketRepository(tables, journal),
    orientationRequests: orientationRequestRepository(tables, journal)
  };
}

/** Runs a tenant's units of work one at a time, and undoes all of a unit of work's writes when it fails. */
function transactionalUnitOfWork(state: MemoryState): UnitOfWork {
  const tails = new Map<string, Promise<void>>();
  const inUnitOfWork = new AsyncLocalStorage<true>();
  return {
    async run(ctx, work) {
      // It would wait for itself forever.
      if (inUnitOfWork.getStore()) throw new Error('A unit of work cannot start inside another one');
      const previous = tails.get(ctx.tenantId) ?? Promise.resolve();
      let release!: () => void;
      tails.set(ctx.tenantId, new Promise<void>((resolve) => {
        release = resolve;
      }));
      await previous;
      const log = new UndoLog();
      try {
        return await inUnitOfWork.run(true, () => work(createRepositories(state, log, ctx.tenantId)));
      } catch (error) {
        log.rollback();
        throw error;
      } finally {
        release();
      }
    }
  };
}

export function createMemoryPersistence(): Persistence {
  const state = new MemoryState();
  return {
    name: 'In-memory',
    description: 'In-memory store (data is lost when the process exits)',
    location: 'process memory',
    repositories: createRepositories(state, AUTOCOMMIT),
    unitOfWork: transactionalUnitOfWork(state),
    async init() {},
    async close() {}
  };
}
