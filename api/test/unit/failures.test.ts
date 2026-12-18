// Every route's failure handling: a repository call fails, the route answers with the error envelope
// (500, or 503 when the license cannot be verified), and multi-step writes roll back.
//
// Failures are injected with vi.spyOn on the live repositories the routes use (see helpers/in-process.ts),
// which turns that method of the adapter into a failing one.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollmentBody, MEMBER_PASSWORD, signInAdmin, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { failNthCall, failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { ADMIN } from '../helpers/server.js';

type RepoName = keyof Repositories;

let server: InProcessServer;
let repos: Repositories;
let ctx: InProcessServer['ctx'];
let admin: ApiClient;
let staff: ApiClient;
let staffId: string;
let member: EnrolledMember;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  ctx = server.ctx;
  admin = await signInAdmin(server);
  const created = await createStaff(server, admin);
  staff = created.client;
  staffId = created.id;
  member = await activeMember(server, admin);
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

async function spotsLeft(classId: string): Promise<number> {
  return (await repos.classes.findById(ctx, classId))!.spotsLeft;
}

async function bookingCount(memberId: string): Promise<number> {
  return (await repos.classBookings.listForMember(ctx, memberId)).length;
}

describe('access-pass signing key creation', () => {
  it('fails the pass request when the key cannot be stored and no other request stored one', async () => {
    failWhen(repos.settings, 'insertAccessPassKey');
    const response = await member.client.get('/api/access/pass');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error: 'Access pass could not be issued' });
  });

  it('uses the key stored by a concurrent request when its own insert loses the race', async () => {
    const concurrentKey = 'ab'.repeat(32);
    const original = repos.settings.insertAccessPassKey.bind(repos.settings);
    vi.spyOn(repos.settings, 'insertAccessPassKey').mockImplementationOnce(async (context) => {
      await original(context, concurrentKey);
      throw new Error('unique constraint violated');
    });
    const response = await member.client.get('/api/access/pass');
    expect(response.status, response.text).toBe(200);
    expect(await repos.settings.getAccessPassKey(ctx)).toBe(concurrentKey);
    expect((await staff.post('/api/access/verify', { token: response.body.data.token })).status).toBe(200);
  });
});

interface FailureCase {
  route: string;
  as: () => ApiClient;
  body?: () => unknown | Promise<unknown>;
  repo: RepoName;
  method: string;
  when?: (...args: any[]) => boolean;
  status?: number;
}

const cases: FailureCase[] = [
  { route: 'GET /api/access/pass', as: () => member.client, repo: 'accessPasses', method: 'issue' },
  { route: 'POST /api/access/verify', as: () => staff, body: async () => ({ token: (await member.client.get('/api/access/pass')).body.data.token }), repo: 'members', method: 'save' },
  { route: 'GET /api/auth/users', as: () => admin, repo: 'users', method: 'listByRoles' },
  { route: 'POST /api/auth/users', as: () => admin, body: () => ({ email: uniqueEmail('staff'), password: 'suite-staff-password-1', role: 'staff' }), repo: 'users', method: 'insert' },
  { route: 'PATCH /api/auth/users/:staff', as: () => admin, body: () => ({ role: 'staff' }), repo: 'users', method: 'save' },
  { route: 'POST /api/auth/login', as: () => new ApiClient(server.baseUrl), body: () => ({ email: ADMIN.email, password: ADMIN.password }), repo: 'users', method: 'findActiveByEmail' },
  { route: 'GET /api/branding', as: () => new ApiClient(server.baseUrl), repo: 'settings', method: 'getBranding' },
  { route: 'PUT /api/branding', as: () => admin, body: () => ({ name: 'Suite', primaryColor: '#000000', countryCode: 'US' }), repo: 'settings', method: 'saveBranding' },
  { route: 'GET /api/classes', as: () => new ApiClient(server.baseUrl), repo: 'classes', method: 'list' },
  { route: 'GET /api/classes/bookings/me', as: () => member.client, repo: 'classBookings', method: 'listForMember' },
  { route: 'GET /api/classes/waitlist/me', as: () => member.client, repo: 'classWaitlist', method: 'listWaitingForMember' },
  { route: 'GET /api/classes/CLS-3/waitlist', as: () => staff, repo: 'classWaitlist', method: 'listWaiting' },
  { route: 'POST /api/classes/CLS-3/waitlist', as: () => member.client, repo: 'classes', method: 'findById' },
  { route: 'DELETE /api/classes/CLS-3/waitlist', as: () => member.client, repo: 'classWaitlist', method: 'findForMember' },
  { route: 'POST /api/classes/CLS-3/cancel', as: () => member.client, repo: 'classes', method: 'findById' },
  { route: 'POST /api/enrollments', as: () => new ApiClient(server.baseUrl), body: () => enrollmentBody(), repo: 'members', method: 'list' },
  { route: 'GET /api/facility/assets', as: () => new ApiClient(server.baseUrl), repo: 'facilityAssets', method: 'list' },
  { route: 'GET /api/facility/tickets', as: () => new ApiClient(server.baseUrl), repo: 'maintenanceTickets', method: 'list' },
  { route: 'GET /api/facility/summary', as: () => new ApiClient(server.baseUrl), repo: 'facilityAssets', method: 'list' },
  { route: 'POST /api/facility/tickets', as: () => staff, body: () => ({ assetId: 'AST-1001', issueType: 'x', description: 'y' }), repo: 'facilityAssets', method: 'findById' },
  { route: 'PATCH /api/facility/tickets/T/status', as: () => staff, body: () => ({ status: 'Closed' }), repo: 'maintenanceTickets', method: 'findById' },
  { route: 'POST /api/facility/assets/AST-1001/report', as: () => member.client, body: () => ({ issueType: 'x', description: 'y' }), repo: 'facilityAssets', method: 'findById' },
  { route: 'GET /api/members', as: () => admin, repo: 'members', method: 'list' },
  ...['freeze', 'resume', 'upgrade', 'downgrade', 'cancel-plan-change', 'cancel', 'check-in'].map((action): FailureCase => ({
    route: `POST /api/members/:member/${action}`, as: () => admin, repo: 'members', method: 'findById'
  })),
  { route: 'POST /api/members/:member/activate', as: () => admin, body: () => ({ offlinePaymentConfirmed: true }), repo: 'members', method: 'findById' },
  { route: 'POST /api/members/:member/renew', as: () => admin, body: () => ({ offlinePaymentConfirmed: true, months: 1 }), repo: 'members', method: 'findById' },
  { route: 'GET /api/members/:member', as: () => admin, repo: 'members', method: 'findById' },
  { route: 'PATCH /api/members/:member/duplicate-review', as: () => admin, body: () => ({ status: 'reviewed' }), repo: 'members', method: 'findById' },
  { route: 'PUT /api/members/:member', as: () => admin, body: () => ({ name: 'x' }), repo: 'members', method: 'findById' },
  { route: 'DELETE /api/members/:member', as: () => admin, repo: 'members', method: 'delete' },
  { route: 'GET /api/orientations/me', as: () => member.client, repo: 'orientationRequests', method: 'listForMember' },
  { route: 'POST /api/orientations', as: () => member.client, body: () => ({ preferredDate: '2099-01-01', preferredTime: '10:00' }), repo: 'members', method: 'findById' },
  { route: 'DELETE /api/orientations/O', as: () => member.client, repo: 'orientationRequests', method: 'findPending' },
  { route: 'GET /api/orientations', as: () => staff, repo: 'orientationRequests', method: 'list' },
  { route: 'PATCH /api/orientations/O/status', as: () => staff, body: () => ({ status: 'confirmed' }), repo: 'orientationRequests', method: 'findPending' },
  { route: 'POST /api/seed/reset', as: () => admin, repo: 'members', method: 'deleteAll' },
  { route: 'GET /api/studio', as: () => new ApiClient(server.baseUrl), repo: 'studio', method: 'get' },
  { route: 'PUT /api/studio', as: () => admin, body: () => ({ tagline: 'x' }), repo: 'studio', method: 'get' },
  { route: 'GET /api/support/diagnostics', as: () => admin, repo: 'members', method: 'count' },
  { route: 'GET /api/support/export', as: () => admin, repo: 'members', method: 'list' },
  // License verification failures answer 503.
  { route: 'PUT /api/studio', as: () => admin, body: () => ({ tagline: 'x' }), repo: 'license', method: 'getLegacyLicense', status: 503 },
  { route: 'POST /api/classes/CLS-3/book', as: () => member.client, repo: 'license', method: 'getLegacyLicense', status: 503 },
  { route: 'POST /api/enrollments', as: () => new ApiClient(server.baseUrl), body: () => enrollmentBody(), repo: 'license', method: 'getLegacyLicense', status: 503 }
];

describe.each(cases)('$route when $repo.$method fails', ({ route, as, body, repo, method, when, status = 500 }) => {
  it(`answers ${status} with the error envelope`, async () => {
    const [verb, rawPath] = route.split(' ');
    const path = rawPath.replace(':member', member.memberId).replace(':staff', staffId);
    const payload = body ? await body() : verb === 'GET' || verb === 'DELETE' ? undefined : {};
    failWhen(repos[repo] as object, method as never, when);
    const response = await as().request(verb, path, payload);
    expect(response.status, response.text).toBe(status);
    expect(response.body.success).toBe(false);
    expect(typeof response.body.error).toBe('string');
  });
});

describe('error messages that cannot be read', () => {
  // Some routes answer with the thrown error's message, falling back to a fixed text.
  it.each([
    ['GET', '/api/facility/assets', 'facilityAssets', 'list', 'Facility assets could not be loaded'],
    ['GET', '/api/facility/tickets', 'maintenanceTickets', 'list', 'Maintenance tickets could not be loaded'],
    ['GET', '/api/facility/summary', 'facilityAssets', 'list', 'Maintenance summary could not be generated'],
    ['POST', '/api/facility/tickets', 'facilityAssets', 'findById', 'Maintenance ticket could not be created'],
    ['PATCH', '/api/facility/tickets/T/status', 'maintenanceTickets', 'findById', 'Maintenance ticket could not be updated'],
    ['POST', '/api/facility/assets/AST-1001/report', 'facilityAssets', 'findById', 'Issue report could not be created']
  ] as const)('%s %s falls back to a fixed message when the error has none', async (verb, path, repo, method, message) => {
    failWhen(repos[repo] as object, method as never, undefined, new Error(''));
    const body = verb === 'GET' ? undefined : { assetId: 'AST-1001', issueType: 'x', description: 'y', status: 'Closed' };
    const response = await staff.request(verb, path, body);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe(message);
  });

  it.each([
    ['/api/support/diagnostics', 'members', 'count', 'Support diagnostics could not be generated'],
    ['/api/support/export', 'members', 'list', 'Customer data export could not be generated']
  ] as const)('GET %s falls back to a fixed message when something other than an Error is thrown', async (path, repo, method, message) => {
    failWhen(repos[repo] as object, method as never, undefined, 'not an Error object');
    const response = await admin.get(path);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe(message);
  });
});

describe('middleware failures', () => {
  it('passes a session lookup failure to the error handler (500)', async () => {
    failWhen(repos.sessions, 'findByTokenHash');
    expect((await admin.get('/api/auth/me')).status).toBe(500);
  });

  it('fails sign-out with 500 when the session cannot be removed', async () => {
    const client = await signInAdmin(server);
    failWhen(repos.sessions, 'deleteByTokenHash');
    const response = await client.post('/api/auth/logout');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error: 'Sign-out failed' });
  });

  it('answers 503 when the license cannot be verified for a partner-network edit', async () => {
    // The first license read is the admin-write check in requireAuth; the second is the route's own.
    failNthCall(repos.license, 'getLegacyLicense', 2);
    expect((await admin.put('/api/studio', { partnerGyms: [] })).status).toBe(503);
  });

  it('answers 503 when studio capacity cannot be verified before creating the studio', async () => {
    vi.spyOn(repos.studio, 'get').mockResolvedValueOnce(null);
    failNthCall(repos.license, 'getLegacyLicense', 2);
    expect((await admin.put('/api/studio', { name: 'New studio' })).status).toBe(503);
  });

  it('logs a failed background lifecycle run without crashing', async () => {
    failWhen(repos.tenants, 'list');
    server.runLifecycleTick();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Failed to process scheduled membership lifecycle changes', expect.any(Error)));
  });
});

describe('class booking rollback', () => {
  it('fails cleanly when the booking cannot be stored', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failWhen(repos.classBookings, 'insert');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(await spotsLeft('CLS-3')).toBe(before);
  });

  it('removes the booking when the spot cannot be reserved', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failWhen(repos.classes, 'reserveSpot');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(await spotsLeft('CLS-3')).toBe(before);
    expect(await bookingCount(booker.memberId)).toBe(0);
  });

  it('restores the spot and removes the booking when a later step fails', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failNthCall(repos.classes, 'findById', 2);
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    vi.restoreAllMocks();
    expect(await spotsLeft('CLS-3')).toBe(before);
    expect(await bookingCount(booker.memberId)).toBe(0);
  });

  it('is undone by its unit of work alone, without compensating writes', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failNthCall(repos.classes, 'findById', 2);
    const releaseSpot = vi.spyOn(repos.classes, 'releaseSpot');
    const deleteBooking = vi.spyOn(repos.classBookings, 'delete');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(releaseSpot).not.toHaveBeenCalled();
    expect(deleteBooking).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(await spotsLeft('CLS-3')).toBe(before);
    expect(await bookingCount(booker.memberId)).toBe(0);
  });
});

describe('class cancellation rollback', () => {
  it('keeps the booking and the spot when the booking cannot be removed', async () => {
    const booker = await activeMember(server, admin);
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(200);
    const booked = await spotsLeft('CLS-3');
    const reserveSpot = vi.spyOn(repos.classes, 'reserveSpot');
    failWhen(repos.classBookings, 'delete');
    expect((await booker.client.post('/api/classes/CLS-3/cancel')).status).toBe(500);
    // The transaction gives the spot back, not a compensating reservation.
    expect(reserveSpot).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(await spotsLeft('CLS-3')).toBe(booked);
    expect((await booker.client.post('/api/classes/CLS-3/cancel')).status).toBe(200);
  });

  it('keeps the booking, the spot, and the waitlist when promoting the next member fails', async () => {
    const [booker, waiting] = await Promise.all([activeMember(server, admin), activeMember(server, admin)]);
    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb(1)) WHERE id = $1`, ['CLS-2']);
    expect((await booker.client.post('/api/classes/CLS-2/book')).status).toBe(200);
    expect((await waiting.client.post('/api/classes/CLS-2/waitlist')).status).toBe(200);

    failWhen(repos.classWaitlist, 'markPromoted');
    expect((await booker.client.post('/api/classes/CLS-2/cancel')).status).toBe(500);
    vi.restoreAllMocks();

    expect(await spotsLeft('CLS-2')).toBe(0);
    expect(await bookingCount(booker.memberId)).toBe(1);
    expect(await bookingCount(waiting.memberId)).toBe(0);
    expect((await repos.classWaitlist.findForMember(ctx, waiting.memberId, 'CLS-2'))!.status).toBe('waiting');

    const cancelled = await booker.client.post('/api/classes/CLS-2/cancel');
    expect(cancelled.body.data.promotedMemberId).toBe(waiting.memberId);
  });
});

describe('class waitlist rollback', () => {
  it('keeps the member on the waitlist when the others cannot be renumbered', async () => {
    const [booker, first, second] = await Promise.all([activeMember(server, admin), activeMember(server, admin), activeMember(server, admin)]);
    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb(1)) WHERE id = $1`, ['CLS-4']);
    expect((await booker.client.post('/api/classes/CLS-4/book')).status).toBe(200);
    expect((await first.client.post('/api/classes/CLS-4/waitlist')).status).toBe(200);
    expect((await second.client.post('/api/classes/CLS-4/waitlist')).body.data.position).toBe(2);

    failWhen(repos.classWaitlist, 'setPosition');
    expect((await first.client.delete('/api/classes/CLS-4/waitlist')).status).toBe(500);
    vi.restoreAllMocks();

    expect((await repos.classWaitlist.findForMember(ctx, first.memberId, 'CLS-4'))!.status).toBe('waiting');
    expect((await repos.classWaitlist.findForMember(ctx, second.memberId, 'CLS-4'))!.position).toBe(2);
  });
});

describe('enrollment rollback', () => {
  async function memberCount(): Promise<number> {
    return repos.members.count(ctx);
  }

  it('removes the new login when the member record cannot be stored', async () => {
    const before = await memberCount();
    const body = enrollmentBody();
    failWhen(repos.members, 'insert');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', body)).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
    expect(await repos.users.findByEmail(ctx, String(body.email))).toBeNull();
    expect((await new ApiClient(server.baseUrl).login(String(body.email), MEMBER_PASSWORD)).status).toBe(401);
  });

  it('stores nothing when the login cannot be created', async () => {
    const before = await memberCount();
    failWhen(repos.users, 'insert');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
  });

  it('removes the member and login when the enrollment record cannot be stored', async () => {
    const before = await memberCount();
    const body = enrollmentBody();
    failWhen(repos.enrollments, 'insert');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', body)).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
    expect(await repos.users.findByEmail(ctx, String(body.email))).toBeNull();
  });

  it('lets the next enrollment through after a failed one (the unit of work is released)', async () => {
    failWhen(repos.enrollments, 'insert');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(500);
    vi.restoreAllMocks();
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(201);
  });
});
