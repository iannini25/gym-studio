// Starts the real API (src/server.ts) inside the current Vitest worker, against the worker's throwaway
// data directory (created by test/helpers/setup.ts). Unit tests use it to reach code that black-box HTTP cannot: they share the live module
// instances with the server, so they can inject failures with vi.spyOn on a datastore method, insert
// records directly, and trigger the background lifecycle job.
//
// A worker can import server.ts only once, so call this once per test file (in beforeAll).
import { vi, type MockInstance } from 'vitest';
import { ADMIN, freePort } from './server.js';

type Db = typeof import('../../src/db.js');

export interface InProcessServer {
  baseUrl: string;
  dataDir: string;
  db: Db;
  /** Runs the callback that server.ts schedules every 60 s for membership lifecycle reconciliation. */
  runLifecycleTick(): void;
}

let started: Promise<InProcessServer> | null = null;

export function startInProcessServer(): Promise<InProcessServer> {
  started ??= start();
  return started;
}

async function start(): Promise<InProcessServer> {
  const dataDir = process.env.DATA_DIR;
  if (!dataDir) throw new Error('test/helpers/setup.ts did not set DATA_DIR');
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

  const db = await import('../../src/db.js');
  return { baseUrl, dataDir, db, runLifecycleTick: () => tick() };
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
 * Makes one datastore method reject, but only for calls that match `when` (default: every call).
 * Other calls go through to the real method. Restore with vi.restoreAllMocks().
 */
export function failWhen<T extends object>(
  datastore: T,
  method: keyof T & string,
  when: (...args: any[]) => boolean = () => true,
  error: unknown = new Error(`Injected failure in ${method}`)
): MockInstance {
  const original = (datastore[method] as AsyncMethod).bind(datastore);
  return vi.spyOn(datastore as any, method).mockImplementation((...args: any[]) =>
    when(...args) ? Promise.reject(error) : original(...args)
  );
}

/** Makes the nth call (1-based) of a datastore method reject; other calls go through. */
export function failNthCall<T extends object>(datastore: T, method: keyof T & string, nth: number): MockInstance {
  let calls = 0;
  return failWhen(datastore, method, () => {
    calls += 1;
    return calls === nth;
  });
}

/** True when a NeDB query object has exactly these keys. */
export function queryHas(...keys: string[]) {
  return (query: unknown): boolean =>
    typeof query === 'object' && query !== null &&
    Object.keys(query).length === keys.length &&
    keys.every((key) => key in (query as Record<string, unknown>));
}

/** Silences console output from the API (expected error logs) for the rest of the file. */
export function silenceConsole(): void {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
}
