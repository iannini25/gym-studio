// The repository contract suite on the PostgreSQL adapter, plus the adapter's own behavior: migrations,
// configuration checks, and a lost connection.
//
// It needs a PostgreSQL server in TEST_DATABASE_URL. scripts/vitest.mjs starts a throwaway one in Docker
// when the variable is unset; CI provides one as a service container. Every store gets its own schema,
// dropped after the file, so the tests never touch each other's data or the database's own tables.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID, systemContext } from '../../src/application/tenancy.js';
import { MIGRATIONS } from '../../src/infrastructure/persistence/postgres/migrations.js';
import { createPostgresPersistence } from '../../src/infrastructure/persistence/postgres/index.js';
import { dropSchemas } from '../helpers/database.js';
import { repositoryContract } from './repository-contract.js';

const url = process.env.TEST_DATABASE_URL;
const ctx = systemContext('contract');
const schemas: string[] = [];

function newSchema(): string {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  schemas.push(schema);
  return schema;
}

/** Runs SQL outside the adapter, as the database owner. */
async function admin<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

if (!url) {
  describe('PostgreSQL adapter', () => {
    it('needs a PostgreSQL server', () => {
      throw new Error('Set TEST_DATABASE_URL, or run the tests through npm (scripts/vitest.mjs) with Docker available');
    });
  });
} else {
  afterAll(async () => {
    // One schema per statement: one drop of every schema would lock all their objects at once (see dropSchemas).
    await dropSchemas(schemas);
  });

  describe('repository contract: PostgreSQL adapter', () => {
    repositoryContract({
      create: async () => createPostgresPersistence({ connectionString: url, schema: newSchema() })
    });
  });

  describe('the PostgreSQL adapter', () => {
    it('describes itself without the password', async () => {
      const persistence = createPostgresPersistence({
        connectionString: 'postgresql://app:secret-password@db.example.test:5433/studio',
        schema: 'public'
      });
      expect(persistence).toMatchObject({
        name: 'PostgreSQL',
        description: 'PostgreSQL database',
        location: 'postgresql://db.example.test:5433/studio (schema public)'
      });
      await persistence.close();
    });

    it('accepts only plain lower-case schema names', () => {
      for (const schema of ['', 'Public', 'a-b', 'x; DROP TABLE members', '1abc', 'a'.repeat(64)]) {
        expect(() => createPostgresPersistence({ connectionString: url, schema })).toThrow(`Invalid PostgreSQL schema name: ${schema}`);
      }
    });

    it('creates its schema and records each migration once', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema, maxConnections: 2 });
      await persistence.init();
      await persistence.init();
      const applied = await admin<{ version: number; name: string }>(`SELECT version, name FROM ${schema}.schema_migrations ORDER BY version`);
      expect(applied).toEqual(MIGRATIONS.map(({ version, name }) => ({ version, name })));
      await persistence.close();
    });

    it('lets concurrent starts migrate the same schema once', async () => {
      const schema = newSchema();
      const starts = Array.from({ length: 3 }, () => createPostgresPersistence({ connectionString: url, schema }));
      await Promise.all(starts.map((persistence) => persistence.init()));
      expect(await admin(`SELECT version FROM ${schema}.schema_migrations`)).toHaveLength(MIGRATIONS.length);
      await Promise.all(starts.map((persistence) => persistence.close()));
    });

    it('applies none of the pending migrations when one fails', async () => {
      const schema = newSchema();
      // A table in the way makes the first migration fail part-way through.
      await admin(`CREATE SCHEMA ${schema}; CREATE TABLE ${schema}.class_bookings (blocking boolean)`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await expect(persistence.init()).rejects.toThrow(/already exists/);
      const tables = await admin<{ table_name: string }>(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schema]);
      expect(tables).toEqual([{ table_name: 'class_bookings' }]);
      await persistence.close();
    });

    it('gives the rows of a version 1 database a tenant before linking them to it', async () => {
      const schema = newSchema();
      const otherTenant = '00000000-0000-4000-8000-0000000000b2';
      await admin(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}; ${MIGRATIONS[0].sql}
        CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
        INSERT INTO schema_migrations (version, name) VALUES (1, 'initial schema');
        INSERT INTO members (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"id": "MEM-1"}');
        INSERT INTO studios (tenant_id, data) VALUES ('${DEFAULT_TENANT_ID}', '{"name": "Studio"}');
        INSERT INTO tenant_settings (tenant_id, key, value) VALUES ('${otherTenant}', 'branding', '{}');`);
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();

      const tenants = await persistence.repositories.tenants.list();
      expect(tenants.sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
        { id: DEFAULT_TENANT_ID, slug: 'studio', name: 'Default studio', status: 'active', createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) },
        { id: otherTenant, slug: 'tenant-000000000000400080000000000000b2', name: `Tenant ${otherTenant}`, status: 'active', createdAt: expect.any(String) }
      ]);
      expect(await persistence.repositories.members.findById(ctx, 'MEM-1')).toEqual({ id: 'MEM-1' });
      await expect(admin(`INSERT INTO ${schema}.members (tenant_id, data) VALUES ('00000000-0000-4000-8000-0000000000ff', '{"id": "MEM-2"}')`))
        .rejects.toThrow(/foreign key/);
      await persistence.close();
    });

    it('lets repository calls inside a unit of work join its transaction', async () => {
      const persistence = createPostgresPersistence({ connectionString: url, schema: newSchema() });
      await persistence.init();
      const { members, tenants } = persistence.repositories;
      await tenants.insert({ id: ctx.tenantId, slug: 'studio', name: 'Studio', status: 'active', createdAt: '2026-12-01T10:00:00.000Z' });
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        expect(tx).toBe(persistence.repositories);
        await members.insert(ctx, { id: 'MEM-JOINED' } as never);
        // Visible inside the transaction...
        expect(await members.findById(ctx, 'MEM-JOINED')).toEqual({ id: 'MEM-JOINED' });
        throw new Error('work failed');
      })).rejects.toThrow('work failed');
      // ...and rolled back with it.
      expect(await members.count(ctx)).toBe(0);
      await persistence.close();
    });

    it('records when the signed license was imported', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      await persistence.repositories.license.saveSignedLicense({ signature: 'sig' }, '2026-12-15T00:00:00.000Z');
      const [row] = await admin<{ imported_at: Date }>(`SELECT imported_at FROM ${schema}.deployment_settings WHERE key = 'signed-license'`);
      expect(row.imported_at.toISOString()).toBe('2026-12-15T00:00:00.000Z');
      await persistence.close();
    });

    it('rejects a tenant id that is not a UUID instead of reading another tenant', async () => {
      const persistence = createPostgresPersistence({ connectionString: url, schema: newSchema() });
      await persistence.init();
      await expect(persistence.repositories.members.list({ ...ctx, tenantId: 'not-a-uuid' })).rejects.toThrow(/uuid/);
      await persistence.close();
    });

    it('survives losing an idle connection', async () => {
      const schema = newSchema();
      const persistence = createPostgresPersistence({ connectionString: url, schema });
      await persistence.init();
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const terminated = await admin(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1',
        [`gym-studio-api:${schema}`]
      );
      expect(terminated).toHaveLength(1);
      await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('PostgreSQL connection lost:', expect.any(String)));
      errors.mockRestore();
      // The pool replaces the lost connection.
      expect(await persistence.repositories.members.count(ctx)).toBe(0);
      await persistence.close();
    });
  });
}
