// PostgreSQL adapter: implements the persistence ports on PostgreSQL through node-postgres (`pg`). It and
// its migrations are the only code that knows SQL or imports the driver.
//
// - Multi-tenant: every tenant-owned row carries tenant_id, a foreign key to the tenants table, and every
//   query filters by the context's tenant. Milestone 6.3 adds row-level security as a second layer.
// - Each record is stored whole as JSONB; key columns are generated from it (see migrations.ts).
// - Atomic guarantees (spots, cancellation claims, pass consumption) are single guarded UPDATEs, which
//   PostgreSQL re-checks after taking the row lock, so concurrent requests cannot both succeed.
// - A unit of work is a transaction. Units of work for one tenant are serialized by a transaction-level
//   advisory lock, so they never interleave, even across API processes.
// - The repositories find the current transaction through AsyncLocalStorage: a unit of work passes the
//   same repository objects to its work, and any repository call made inside the work joins the
//   transaction instead of waiting for it on another connection.
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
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
  OrientationRequest,
  StudioDetails
} from '../../../types.js';
import { MIGRATIONS } from './migrations.js';

export interface PostgresOptions {
  /** A postgres:// URL. */
  connectionString: string;
  /** The schema that holds the tables (created when missing). `public` unless a deployment or test needs another. */
  schema: string;
  /** Most connections the pool opens. Default 10. */
  maxConnections?: number;
}

/** Runs a query: on the current transaction's connection, or on the pool (each query commits on its own). */
interface Queryable {
  query<R extends pg.QueryResultRow = any>(sql: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

/** The unit of work in progress in the current async context. */
interface Transaction {
  client: pg.PoolClient;
  tenantId: string;
}

// Keys of the transaction-level advisory locks (first half of the two-key form; the second is a hash).
const MIGRATION_LOCK = 61_001;
const UNIT_OF_WORK_LOCK = 61_002;

const json = (value: unknown): string => JSON.stringify(value);

async function records<T>(db: Queryable, sql: string, params: unknown[]): Promise<T[]> {
  const result = await db.query<{ data: T }>(sql, params);
  return result.rows.map((row) => row.data);
}

async function record<T>(db: Queryable, sql: string, params: unknown[]): Promise<T | null> {
  const [first] = await records<T>(db, sql, params);
  return first ?? null;
}

async function count(db: Queryable, table: string, tenantId: string): Promise<number> {
  const result = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table} WHERE tenant_id = $1`, [tenantId]);
  return result.rows[0].count;
}

/** True when the statement changed at least one row. */
async function changed(db: Queryable, sql: string, params: unknown[]): Promise<boolean> {
  const result = await db.query(sql, params);
  return Number(result.rowCount) > 0;
}

/** The statements every table keyed by (tenant_id, id) shares. */
function statements(table: string) {
  return {
    list: `SELECT data FROM ${table} WHERE tenant_id = $1`,
    byId: `SELECT data FROM ${table} WHERE tenant_id = $1 AND id = $2`,
    insert: `INSERT INTO ${table} (tenant_id, data) VALUES ($1, $2::jsonb)`,
    // One statement, so a batch is stored whole or not at all.
    insertMany: `INSERT INTO ${table} (tenant_id, data) SELECT $1::uuid, value FROM jsonb_array_elements($2::jsonb)`,
    replace: `UPDATE ${table} SET data = $3::jsonb WHERE tenant_id = $1 AND id = $2`,
    merge: `UPDATE ${table} SET data = data || $3::jsonb WHERE tenant_id = $1 AND id = $2`,
    delete: `DELETE FROM ${table} WHERE tenant_id = $1 AND id = $2`,
    deleteAll: `DELETE FROM ${table} WHERE tenant_id = $1`
  };
}

type TenantOf = (ctx: TenantContext) => string;

function tenantRepository(db: Queryable): TenantRepository {
  return {
    list: () => records<TenantRecord>(db, 'SELECT data FROM tenants', []),
    findById: (id) => record<TenantRecord>(db, 'SELECT data FROM tenants WHERE id = $1', [id]),
    async insert(tenant) { await db.query('INSERT INTO tenants (data) VALUES ($1::jsonb)', [json(tenant)]); }
  };
}

function memberRepository(db: Queryable, tenant: TenantOf): MemberRepository {
  const sql = statements('members');
  return {
    list: (ctx) => records(db, sql.list, [tenant(ctx)]),
    findById: (ctx, id) => record(db, sql.byId, [tenant(ctx), id]),
    findByIds: (ctx, ids) => records(db, 'SELECT data FROM members WHERE tenant_id = $1 AND id = ANY($2::text[])', [tenant(ctx), [...ids]]),
    count: (ctx) => count(db, 'members', tenant(ctx)),
    async insert(ctx, member) { await db.query(sql.insert, [tenant(ctx), json(member)]); },
    async insertMany(ctx, members) { await db.query(sql.insertMany, [tenant(ctx), json(members)]); },
    async save(ctx, member) { await db.query(sql.replace, [tenant(ctx), member.id, json(member)]); },
    delete: (ctx, id) => changed(db, sql.delete, [tenant(ctx), id]),
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function studioRepository(db: Queryable, tenant: TenantOf): StudioRepository {
  return {
    get: (ctx) => record(db, 'SELECT data FROM studios WHERE tenant_id = $1 ORDER BY row_id LIMIT 1', [tenant(ctx)]),
    list: (ctx) => records(db, 'SELECT data FROM studios WHERE tenant_id = $1 ORDER BY row_id', [tenant(ctx)]),
    count: (ctx) => count(db, 'studios', tenant(ctx)),
    async insert(ctx, studio) {
      return (await record<StudioDetails>(db, 'INSERT INTO studios (tenant_id, data) VALUES ($1, $2::jsonb) RETURNING data', [tenant(ctx), json(studio)]))!;
    },
    async save(ctx, studio) {
      await db.query(
        `UPDATE studios SET data = $2::jsonb
         WHERE row_id = (SELECT row_id FROM studios WHERE tenant_id = $1 ORDER BY row_id LIMIT 1)`,
        [tenant(ctx), json(studio)]
      );
    },
    async deleteAll(ctx) { await db.query('DELETE FROM studios WHERE tenant_id = $1', [tenant(ctx)]); }
  };
}

function classRepository(db: Queryable, tenant: TenantOf): ClassRepository {
  const sql = statements('classes');
  return {
    list(ctx, filter) {
      const category = filter?.category;
      return category
        ? records(db, `${sql.list} AND data->>'category' = $2`, [tenant(ctx), category])
        : records(db, sql.list, [tenant(ctx)]);
    },
    findById: (ctx, id) => record(db, sql.byId, [tenant(ctx), id]),
    reserveSpot: (ctx, id) => changed(db,
      `UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb((data->>'spotsLeft')::numeric - 1))
       WHERE tenant_id = $1 AND id = $2 AND (data->>'spotsLeft')::numeric > 0`,
      [tenant(ctx), id]),
    releaseSpot: (ctx, id) => changed(db,
      `UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb((data->>'spotsLeft')::numeric + 1))
       WHERE tenant_id = $1 AND id = $2 AND (data->>'spotsLeft')::numeric < (data->>'capacity')::numeric`,
      [tenant(ctx), id]),
    count: (ctx) => count(db, 'classes', tenant(ctx)),
    async insertMany(ctx, classes) { await db.query(sql.insertMany, [tenant(ctx), json(classes)]); },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function classBookingRepository(db: Queryable, tenant: TenantOf): ClassBookingRepository {
  const sql = statements('class_bookings');
  return {
    list: (ctx) => records(db, sql.list, [tenant(ctx)]),
    listForMember: (ctx, memberId) => records(db, `${sql.list} AND member_id = $2`, [tenant(ctx), memberId]),
    findForMember: (ctx, memberId, classId) =>
      record<ClassBooking>(db, `${sql.list} AND booking_key = $2`, [tenant(ctx), reservationKey(memberId, classId)]),
    count: (ctx) => count(db, 'class_bookings', tenant(ctx)),
    async insert(ctx, booking) { await db.query(sql.insert, [tenant(ctx), json(booking)]); },
    async delete(ctx, id) { await db.query(sql.delete, [tenant(ctx), id]); },
    claimCancellation: (ctx, id) => changed(db,
      `UPDATE class_bookings SET data = jsonb_set(data, '{cancellationStarted}', 'true')
       WHERE tenant_id = $1 AND id = $2 AND data @> '{"cancellationStarted": false}'`,
      [tenant(ctx), id]),
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function classWaitlistRepository(db: Queryable, tenant: TenantOf): ClassWaitlistRepository {
  const sql = statements('class_waitlist');
  const waiting = `${sql.list} AND data->>'status' = 'waiting'`;
  return {
    list: (ctx) => records(db, sql.list, [tenant(ctx)]),
    listWaiting: (ctx, classId) =>
      records(db, `${waiting} AND class_id = $2 ORDER BY (data->>'createdAt')::timestamptz`, [tenant(ctx), classId]),
    listWaitingForMember: (ctx, memberId) => records(db, `${waiting} AND member_id = $2`, [tenant(ctx), memberId]),
    findForMember: (ctx, memberId, classId) =>
      record<ClassWaitlistEntry>(db, `${sql.list} AND waitlist_key = $2`, [tenant(ctx), reservationKey(memberId, classId)]),
    count: (ctx) => count(db, 'class_waitlist', tenant(ctx)),
    async insert(ctx, entry) { await db.query(sql.insert, [tenant(ctx), json(entry)]); },
    async markCancelled(ctx, id, cancelledAt) {
      await db.query(sql.merge, [tenant(ctx), id, json({ status: 'cancelled', cancelledAt })]);
    },
    async markPromoted(ctx, id, promotedAt) {
      await db.query(sql.merge, [tenant(ctx), id, json({ status: 'promoted', position: 0, promotedAt })]);
    },
    async setPosition(ctx, id, position) { await db.query(sql.merge, [tenant(ctx), id, json({ position })]); },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function enrollmentRepository(db: Queryable, tenant: TenantOf): EnrollmentRepository {
  const sql = statements('enrollments');
  return {
    list: (ctx) => records(db, sql.list, [tenant(ctx)]),
    findByMember: (ctx, memberId) => record<EnrollmentRecord>(db, `${sql.list} AND member_id = $2`, [tenant(ctx), memberId]),
    count: (ctx) => count(db, 'enrollments', tenant(ctx)),
    async insert(ctx, enrollment) { await db.query(sql.insert, [tenant(ctx), json(enrollment)]); },
    async save(ctx, enrollment) { await db.query(sql.replace, [tenant(ctx), enrollment.id, json(enrollment)]); },
    async delete(ctx, id) { await db.query(sql.delete, [tenant(ctx), id]); },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function userRepository(db: Queryable, tenant: TenantOf): UserRepository {
  const sql = statements('tenant_users');
  const active = `AND data @> '{"active": true}'`;
  return {
    list: (ctx) => records(db, sql.list, [tenant(ctx)]),
    listByRoles: (ctx, roles) => records(db, `${sql.list} AND data->>'role' = ANY($2::text[])`, [tenant(ctx), [...roles]]),
    findById: (ctx, id) => record(db, sql.byId, [tenant(ctx), id]),
    findActiveById: (ctx, id) => record(db, `${sql.byId} ${active}`, [tenant(ctx), id]),
    findByEmail: (ctx, email) => record<UserAccount>(db, `${sql.list} AND email = $2`, [tenant(ctx), email]),
    findActiveByEmail: (ctx, email) => record<UserAccount>(db, `${sql.list} AND email = $2 ${active}`, [tenant(ctx), email]),
    findByMemberId: (ctx, memberId) => record<UserAccount>(db, `${sql.list} AND member_id = $2 LIMIT 1`, [tenant(ctx), memberId]),
    count: (ctx) => count(db, 'tenant_users', tenant(ctx)),
    async insert(ctx, user) { await db.query(sql.insert, [tenant(ctx), json(user)]); },
    async save(ctx, user) { await db.query(sql.replace, [tenant(ctx), user.id, json(user)]); },
    async delete(ctx, id) { await db.query(sql.delete, [tenant(ctx), id]); }
  };
}

function sessionRepository(db: Queryable, tenant: TenantOf): SessionRepository {
  return {
    async insert(ctx, session) {
      await db.query('INSERT INTO tenant_sessions (tenant_id, data) VALUES ($1, $2::jsonb)', [tenant(ctx), json(session)]);
    },
    findByTokenHash: (ctx, tokenHash) =>
      record<SessionRecord>(db, 'SELECT data FROM tenant_sessions WHERE tenant_id = $1 AND token_hash = $2', [tenant(ctx), tokenHash]),
    async deleteByTokenHash(ctx, tokenHash) {
      await db.query('DELETE FROM tenant_sessions WHERE tenant_id = $1 AND token_hash = $2', [tenant(ctx), tokenHash]);
    },
    async deleteForUser(ctx, userId) {
      await db.query('DELETE FROM tenant_sessions WHERE tenant_id = $1 AND user_id = $2', [tenant(ctx), userId]);
    },
    async deleteExpiredForUser(ctx, userId, now) {
      await db.query(
        `DELETE FROM tenant_sessions
         WHERE tenant_id = $1 AND user_id = $2 AND (data->>'expiresAt')::timestamptz < $3::timestamptz`,
        [tenant(ctx), userId, now]
      );
    }
  };
}

const BRANDING_KEY = 'branding';
const ACCESS_PASS_KEY = 'access-pass-signing-key';
const LICENSE_KEY = 'license';
const SIGNED_LICENSE_KEY = 'signed-license';

async function value(db: Queryable, sql: string, params: unknown[]): Promise<any> {
  const result = await db.query<{ value: unknown }>(sql, params);
  return result.rows[0]?.value ?? null;
}

function settingsRepository(db: Queryable, tenant: TenantOf): TenantSettingsRepository {
  const get = 'SELECT value FROM tenant_settings WHERE tenant_id = $1 AND key = $2';
  return {
    getBranding: (ctx) => value(db, get, [tenant(ctx), BRANDING_KEY]),
    async saveBranding(ctx, branding) {
      await db.query(
        `INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [tenant(ctx), BRANDING_KEY, json(branding)]
      );
    },
    getAccessPassKey: (ctx) => value(db, get, [tenant(ctx), ACCESS_PASS_KEY]),
    async insertAccessPassKey(ctx, key) {
      await db.query('INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, $2, $3::jsonb)', [tenant(ctx), ACCESS_PASS_KEY, json(key)]);
    },
    async deleteAccessPassKey(ctx) {
      await db.query('DELETE FROM tenant_settings WHERE tenant_id = $1 AND key = $2', [tenant(ctx), ACCESS_PASS_KEY]);
    }
  };
}

function licenseRepository(db: Queryable): LicenseRepository {
  const get = 'SELECT value FROM deployment_settings WHERE key = $1';
  const save = `INSERT INTO deployment_settings (key, value, imported_at) VALUES ($1, $2::jsonb, $3)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, imported_at = EXCLUDED.imported_at`;
  return {
    getLegacyLicense: () => value(db, get, [LICENSE_KEY]),
    async saveLegacyLicense(license) { await db.query(save, [LICENSE_KEY, json(license), null]); },
    getSignedLicense: () => value(db, get, [SIGNED_LICENSE_KEY]),
    async saveSignedLicense(file, importedAt) { await db.query(save, [SIGNED_LICENSE_KEY, json(file), importedAt]); }
  };
}

function accessPassRepository(db: Queryable, tenant: TenantOf): AccessPassRepository {
  const unconsumed = `tenant_id = $1 AND member_id = $2 AND data->>'tokenHash' = $3 AND data @> '{"consumed": false}'`;
  return {
    count: (ctx) => count(db, 'access_passes', tenant(ctx)),
    async issue(ctx, { memberId, tokenHash, expiresAt }) {
      const pass: AccessPassRecord = { memberId, tokenHash, expiresAt, consumed: false };
      await db.query(
        `INSERT INTO access_passes (tenant_id, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id, member_id) DO UPDATE SET data = EXCLUDED.data`,
        [tenant(ctx), json(pass)]
      );
    },
    findUnconsumed: (ctx, memberId, tokenHash) =>
      record<AccessPassRecord>(db, `SELECT data FROM access_passes WHERE ${unconsumed}`, [tenant(ctx), memberId, tokenHash]),
    consume: (ctx, memberId, tokenHash) =>
      changed(db, `UPDATE access_passes SET data = jsonb_set(data, '{consumed}', 'true') WHERE ${unconsumed}`, [tenant(ctx), memberId, tokenHash]),
    async deleteAll(ctx) { await db.query('DELETE FROM access_passes WHERE tenant_id = $1', [tenant(ctx)]); }
  };
}

function facilityAssetRepository(db: Queryable, tenant: TenantOf): FacilityAssetRepository {
  const sql = statements('facility_assets');
  return {
    list: (ctx) => records<FacilityAsset>(db, sql.list, [tenant(ctx)]),
    findById: (ctx, id) => record<FacilityAsset>(db, sql.byId, [tenant(ctx), id]),
    count: (ctx) => count(db, 'facility_assets', tenant(ctx)),
    async insertMany(ctx, assets) { await db.query(sql.insertMany, [tenant(ctx), json(assets)]); },
    async setStatus(ctx, id, status, updatedAt) { await db.query(sql.merge, [tenant(ctx), id, json({ status, updatedAt })]); },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function maintenanceTicketRepository(db: Queryable, tenant: TenantOf): MaintenanceTicketRepository {
  const sql = statements('maintenance_tickets');
  return {
    list: (ctx) => records<MaintenanceTicket>(db, sql.list, [tenant(ctx)]),
    findById: (ctx, id) => record<MaintenanceTicket>(db, sql.byId, [tenant(ctx), id]),
    count: (ctx) => count(db, 'maintenance_tickets', tenant(ctx)),
    async insert(ctx, ticket) { await db.query(sql.insert, [tenant(ctx), json(ticket)]); },
    async insertMany(ctx, tickets) { await db.query(sql.insertMany, [tenant(ctx), json(tickets)]); },
    async update(ctx, id, changes) { await db.query(sql.merge, [tenant(ctx), id, json(changes)]); },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

function orientationRequestRepository(db: Queryable, tenant: TenantOf): OrientationRequestRepository {
  const sql = statements('orientation_requests');
  const pending = `AND data->>'status' = 'pending'`;
  return {
    list: (ctx) => records<OrientationRequest>(db, sql.list, [tenant(ctx)]),
    listForMember: (ctx, memberId) => records<OrientationRequest>(db, `${sql.list} AND member_id = $2`, [tenant(ctx), memberId]),
    findPendingForMember: (ctx, memberId) =>
      record<OrientationRequest>(db, `${sql.list} AND member_id = $2 ${pending} LIMIT 1`, [tenant(ctx), memberId]),
    findPending: (ctx, id, memberId) =>
      record<OrientationRequest>(db, `${sql.byId} ${pending} AND ($3::text IS NULL OR member_id = $3)`, [tenant(ctx), id, memberId ?? null]),
    async insert(ctx, request) { await db.query(sql.insert, [tenant(ctx), json(request)]); },
    async save(ctx, request) { await db.query(sql.replace, [tenant(ctx), request.id, json(request)]); },
    async deleteForMember(ctx, memberId) {
      await db.query('DELETE FROM orientation_requests WHERE tenant_id = $1 AND member_id = $2', [tenant(ctx), memberId]);
    },
    async deleteAll(ctx) { await db.query(sql.deleteAll, [tenant(ctx)]); }
  };
}

/** The repositories. Inside a unit of work they use its transaction and serve only its tenant. */
function createRepositories(pool: pg.Pool, transactions: AsyncLocalStorage<Transaction>): Repositories {
  const db: Queryable = {
    query: (sql, params) => (transactions.getStore()?.client ?? pool).query(sql, params)
  };
  const tenant: TenantOf = (ctx) => {
    const transaction = transactions.getStore();
    if (transaction && ctx.tenantId !== transaction.tenantId) {
      throw new Error(`This unit of work belongs to tenant ${transaction.tenantId}; tenant ${ctx.tenantId} cannot use it`);
    }
    return ctx.tenantId;
  };
  return {
    tenants: tenantRepository(db),
    members: memberRepository(db, tenant),
    studio: studioRepository(db, tenant),
    classes: classRepository(db, tenant),
    classBookings: classBookingRepository(db, tenant),
    classWaitlist: classWaitlistRepository(db, tenant),
    enrollments: enrollmentRepository(db, tenant),
    users: userRepository(db, tenant),
    sessions: sessionRepository(db, tenant),
    settings: settingsRepository(db, tenant),
    license: licenseRepository(db),
    accessPasses: accessPassRepository(db, tenant),
    facilityAssets: facilityAssetRepository(db, tenant),
    maintenanceTickets: maintenanceTicketRepository(db, tenant),
    orientationRequests: orientationRequestRepository(db, tenant)
  };
}

/** Runs `work` in a transaction on one pooled connection: committed when it succeeds, rolled back when it fails. */
async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function transactionalUnitOfWork(pool: pg.Pool, transactions: AsyncLocalStorage<Transaction>, repositories: Repositories): UnitOfWork {
  return {
    async run(ctx, work) {
      // It would wait for its own lock forever.
      if (transactions.getStore()) throw new Error('A unit of work cannot start inside another one');
      return inTransaction(pool, async (client) => {
        // Held until the transaction ends: the tenant's next unit of work waits here. The schema is part
        // of the key, so deployments (or tests) sharing a database with different schemas do not wait.
        await client.query("SELECT pg_advisory_xact_lock($1, hashtext(current_schema() || ':' || $2))", [UNIT_OF_WORK_LOCK, ctx.tenantId]);
        return transactions.run({ client, tenantId: ctx.tenantId }, () => work(repositories));
      });
    }
  };
}

/** Applies the pending migrations in one transaction, one process at a time. */
async function migrate(pool: pg.Pool, schema: string): Promise<void> {
  await inTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [MIGRATION_LOCK, schema]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
    const done = new Set(applied.rows.map((row) => row.version));
    for (const migration of MIGRATIONS) {
      if (done.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
    }
  });
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function createPostgresPersistence({ connectionString, schema, maxConnections = 10 }: PostgresOptions): Persistence {
  // The schema goes into SQL and the connection options, so only plain lower-case names are accepted.
  if (!SCHEMA_NAME.test(schema)) throw new Error(`Invalid PostgreSQL schema name: ${schema}`);
  const url = new URL(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    options: `-c search_path=${schema}`,
    // Names the connections in pg_stat_activity.
    application_name: `gym-studio-api:${schema}`
  });
  // A pooled connection that fails while idle (for example, the server restarted) is dropped by the pool;
  // without a listener the error event would end the process.
  pool.on('error', (error) => {
    console.error('PostgreSQL connection lost:', error.message);
  });

  const transactions = new AsyncLocalStorage<Transaction>();
  const repositories = createRepositories(pool, transactions);
  return {
    name: 'PostgreSQL',
    description: 'PostgreSQL database',
    // Never the password.
    location: `postgresql://${url.host}${url.pathname} (schema ${schema})`,
    repositories,
    unitOfWork: transactionalUnitOfWork(pool, transactions, repositories),
    init: () => migrate(pool, schema),
    close: () => pool.end()
  };
}
