// Shared factories and a routable fetch stub for UI tests.
import { vi } from 'vitest';
import { INITIAL_MEMBERS, INITIAL_STUDIO_DETAILS } from '../src/data/mockData';
import type { AuthenticatedUser, Member, StudioDetails } from '../src/types';

export const TODAY = new Date().toISOString().slice(0, 10);

export function daysFromToday(days: number): string {
  const date = new Date(`${TODAY}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A member with an active, paid membership covering today, unless overridden. */
export function makeMember(overrides: Partial<Member> = {}, membership: Partial<Member['membership']> = {}): Member {
  const base = structuredClone(INITIAL_MEMBERS[0]);
  return {
    ...base,
    id: 'MEM-T1',
    name: 'Test Member',
    email: 'test.member@example.com',
    phone: '555-0100',
    recentVisits: [],
    ...overrides,
    membership: {
      ...base.membership,
      tier: 'Gold',
      status: 'active',
      paymentStatus: 'paid',
      startDate: daysFromToday(-30),
      endDate: daysFromToday(30),
      pricePerMonth: 89,
      autoRenew: false,
      freeze: undefined,
      freezeHistory: [],
      pendingPlanChange: undefined,
      pendingDowngradeTier: null,
      cancellation: undefined,
      retentionHistory: [],
      ...membership
    }
  } as Member;
}

export function makeStudio(overrides: Partial<StudioDetails> = {}): StudioDetails {
  return { ...structuredClone(INITIAL_STUDIO_DETAILS), ...overrides };
}

export function makeUser(role: AuthenticatedUser['role'], overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return { id: `USR-${role}`, email: `${role}@example.com`, role, memberId: role === 'member' ? 'MEM-T1' : null, studioId: 'apex-main', ...overrides };
}

type Handler = (request: { url: string; method: string; body: unknown; headers: Headers }) => unknown;

export interface FetchRoute {
  status?: number;
  body?: unknown;
  /** Reject the fetch (network error) instead of responding. */
  networkError?: boolean;
}

/**
 * Stubs global fetch. `routes` maps "METHOD /path" (path after /api, without the query string) to a
 * response, or to a function returning one. Unmatched requests answer 404 with the error envelope.
 * Returns the mock, whose calls record every request.
 */
export function mockFetch(routes: Record<string, FetchRoute | Handler>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method || 'GET').toUpperCase();
    const path = new URL(url, 'http://localhost').pathname.replace(/^\/api/, '');
    const key = `${method} ${path}`;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    const entry = routes[key];
    const route: FetchRoute = typeof entry === 'function'
      ? (entry({ url, method, body, headers: new Headers(init.headers) }) as FetchRoute)
      : entry ?? { status: 404, body: { success: false, error: `No route for ${key}` } };
    if (route.networkError) throw new TypeError('Failed to fetch');
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { 'Content-Type': 'application/json' }
    });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** The success envelope the API uses. */
export function ok(data: unknown, status = 200): FetchRoute {
  return { status, body: { success: true, data } };
}

/** The error envelope the API uses. */
export function fail(error: string, status = 400): FetchRoute {
  return { status, body: { success: false, error } };
}

/** Requests the fetch mock received, as "METHOD /path". */
export function requests(mock: ReturnType<typeof mockFetch>): string[] {
  return mock.mock.calls.map(([input, init]) => `${((init as RequestInit | undefined)?.method || 'GET').toUpperCase()} ${new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')}`);
}
