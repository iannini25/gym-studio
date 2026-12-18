// The tests' PostgreSQL: the server in TEST_DATABASE_URL (started in Docker by scripts/vitest.mjs, or a
// CI service container). Every API the tests start, in-process or as a child process, gets its own
// throwaway schema there, so tests never share data and never touch a real database.
import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** The tests' database, or undefined when none is configured (the API then refuses to start). */
export const testDatabaseUrl: string | undefined = process.env.TEST_DATABASE_URL;

/** A new, unused schema name. The API creates the schema when it starts. */
export function newTestSchema(): string {
  return `test_${randomUUID().replaceAll('-', '')}`;
}

/** Runs one statement in `schema`, outside the API. For states no API or repository can create. */
export async function runSql<T extends pg.QueryResultRow = pg.QueryResultRow>(
  schema: string,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  const client = new pg.Client({ connectionString: testDatabaseUrl, options: `-c search_path=${schema}` });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

/**
 * Drops the schemas and everything in them, one schema per statement. A drop locks every object in the
 * schema until it commits, and test files drop theirs at the same time, so dropping many schemas in one
 * statement can exhaust the server's shared lock table (max_locks_per_transaction, sized by max_connections).
 */
export async function dropSchemas(schemas: readonly string[]): Promise<void> {
  if (!testDatabaseUrl) return;
  for (const schema of schemas) {
    await runSql('public', `DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
}
