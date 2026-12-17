// Starts the real API (src/server.ts) inside the current Vitest worker, against the file's throwaway
// PostgreSQL schema (chosen by test/helpers/setup.ts). Unit tests use it to reach code that black-box HTTP
// cannot: they share the live module instances with the server, so they can make a repository fail
// (vi.spyOn on the live repository the routes use: a failing adapter), create records directly, and
// trigger the background lifecycle job.
//
// A worker can import server.ts only once, so call this once per test file (in beforeAll).
import { vi, type MockInstance } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import type { TenantContext } from '../../src/application/tenancy.js';
import { runSql } from './database.js';
import { ADMIN, freePort } from './server.js';

export interface InProcessServer {
  baseUrl: string;
  /** The live repositories the routes use. Spy on their methods to inject failures. */
  repos: Repositories;
  /** The default tenant's context, for reading and writing test data through the repositories. */
  ctx: TenantContext;
  /**
   * Runs SQL in the server's schema, only for states the repositories cannot express (such as setting a
   * class's spotsLeft). Records are in each table's `data` JSONB column.
   */
  sql(text: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  /** Runs the callback that server.ts schedules every 60 s for membership lifecycle reconciliation. */
  runLifecycleTick(): void;
}

let started: Promise<InProcessServer> | null = null;

export function startInProcessServer(): Promise<InProcessServer> {
  started ??= start();
  return started;
}

async function start(): Promise<InProcessServer> {
  const schema = process.env.DATABASE_SCHEMA;
  if (!schema) throw new Error('test/helpers/setup.ts did not set DATABASE_SCHEMA');
  const port = await freePort();
  Object.assign(process.env, { PORT: String(port), ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password });

  // Capture the lifecycle timer callback so tests can run it without waiting 60 s.
  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  await import('../../src/server.js');
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(baseUrl);
  const lifecycleCall = setIntervalSpy.mock.calls.find(([, delay]) => delay === 60_000);
  setIntervalSpy.mockRestore();
  if (!lifecycleCall) throw new Error('server.ts did not schedule the lifecycle job');
  const tick = lifecycleCall[0] as () => void;

  const { getPersistence } = await import('../../src/application/persistence.js');
  const { systemContext } = await import('../../src/application/tenancy.js');
  return {
    baseUrl,
    repos: getPersistence().repositories,
    ctx: systemContext('test'),
    sql: (text, params = []) => runSql(schema, text, params),
    runLifecycleTick: () => tick()
  };
}

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('In-process API did not become healthy');
}

type AsyncMethod = (...args: any[]) => Promise<any>;

/**
 * Makes one repository method reject, but only for calls that match `when` (default: every call).
 * Other calls go through to the real method. Restore with vi.restoreAllMocks().
 */
export function failWhen<T extends object>(
  repository: T,
  method: keyof T & string,
  when: (...args: any[]) => boolean = () => true,
  error: unknown = new Error(`Injected failure in ${method}`)
): MockInstance {
  const original = (repository[method] as AsyncMethod).bind(repository);
  return vi.spyOn(repository as any, method).mockImplementation((...args: any[]) =>
    when(...args) ? Promise.reject(error) : original(...args)
  );
}

/** Makes the nth call (1-based) of a repository method reject; other calls go through. */
export function failNthCall<T extends object>(repository: T, method: keyof T & string, nth: number): MockInstance {
  let calls = 0;
  return failWhen(repository, method, () => {
    calls += 1;
    return calls === nth;
  });
}

/** Silences console output from the API (expected error logs) for the rest of the file. */
export function silenceConsole(): void {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
}
