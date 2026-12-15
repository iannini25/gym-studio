// Every route's failure handling: a datastore call fails, the route answers with the error envelope
// (500, or 503 when the license cannot be verified), and multi-step writes roll back.
//
// Failures are injected with vi.spyOn on the live NeDB datastores (see helpers/in-process.ts). When
// milestone 6.1 moves data access behind repository ports, inject them through a failing adapter instead.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollmentBody, MEMBER_PASSWORD, signInAdmin, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { failNthCall, failWhen, queryHas, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { ADMIN } from '../helpers/server.js';

type Db = InProcessServer['db'];
type StoreName = { [K in keyof Db]: Db[K] extends { findAsync: unknown } ? K : never }[keyof Db];

let server: InProcessServer;
let db: Db;
let admin: ApiClient;
let staff: ApiClient;
let staffId: string;
let member: EnrolledMember;

const isLicenseQuery = (query: unknown) => (query as { key?: string })?.key === 'license';

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  db = server.db;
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
  return (await db.classesDb.findOneAsync({ id: classId })).spotsLeft;
}

describe('access-pass signing key creation', () => {
  it('fails the pass request when the key cannot be stored and no other request stored one', async () => {
    failWhen(db.configDb, 'insertAsync');
    const response = await member.client.get('/api/access/pass');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error: 'Access pass could not be issued' });
  });

  it('uses the key stored by a concurrent request when its own insert loses the race', async () => {
    const concurrentKey = 'ab'.repeat(32);
    const original = db.configDb.insertAsync.bind(db.configDb);
    vi.spyOn(db.configDb, 'insertAsync').mockImplementationOnce(async () => {
      await original({ key: 'access-pass-signing-key', value: concurrentKey });
      throw new Error('unique constraint violated');
    });
    const response = await member.client.get('/api/access/pass');
    expect(response.status, response.text).toBe(200);
    expect((await db.configDb.findOneAsync({ key: 'access-pass-signing-key' })).value).toBe(concurrentKey);
    expect((await staff.post('/api/access/verify', { token: response.body.data.token })).status).toBe(200);
  });
});

interface FailureCase {
  route: string;
  as: () => ApiClient;
  body?: () => unknown | Promise<unknown>;
  store: StoreName;
  method: string;
  when?: (...args: any[]) => boolean;
  status?: number;
}

const memberPath = () => `/api/members/${member.memberId}`;

const cases: FailureCase[] = [
  { route: 'GET /api/access/pass', as: () => member.client, store: 'accessPassesDb', method: 'updateAsync' },
  { route: 'POST /api/access/verify', as: () => staff, body: async () => ({ token: (await member.client.get('/api/access/pass')).body.data.token }), store: 'membersDb', method: 'updateAsync' },
  { route: 'GET /api/auth/users', as: () => admin, store: 'usersDb', method: 'findAsync' },
  { route: 'POST /api/auth/users', as: () => admin, body: () => ({ email: uniqueEmail('staff'), password: 'suite-staff-password-1', role: 'staff' }), store: 'usersDb', method: 'insertAsync' },
  { route: 'PATCH /api/auth/users/:staff', as: () => admin, body: () => ({ role: 'staff' }), store: 'usersDb', method: 'updateAsync' },
  { route: 'POST /api/auth/login', as: () => new ApiClient(server.baseUrl), body: () => ({ email: ADMIN.email, password: ADMIN.password }), store: 'usersDb', method: 'findOneAsync', when: queryHas('email', 'active') },
  { route: 'GET /api/branding', as: () => new ApiClient(server.baseUrl), store: 'configDb', method: 'findOneAsync', when: (q) => q?.key === 'branding' },
  { route: 'PUT /api/branding', as: () => admin, body: () => ({ name: 'Suite', primaryColor: '#000000', countryCode: 'US' }), store: 'configDb', method: 'updateAsync' },
  { route: 'GET /api/classes', as: () => new ApiClient(server.baseUrl), store: 'classesDb', method: 'findAsync' },
  { route: 'GET /api/classes/bookings/me', as: () => member.client, store: 'classBookingsDb', method: 'findAsync' },
  { route: 'GET /api/classes/waitlist/me', as: () => member.client, store: 'classWaitlistDb', method: 'findAsync' },
  { route: 'GET /api/classes/CLS-3/waitlist', as: () => staff, store: 'classWaitlistDb', method: 'findAsync' },
  { route: 'POST /api/classes/CLS-3/waitlist', as: () => member.client, store: 'classesDb', method: 'findOneAsync' },
  { route: 'DELETE /api/classes/CLS-3/waitlist', as: () => member.client, store: 'classWaitlistDb', method: 'findOneAsync' },
  { route: 'POST /api/classes/CLS-3/cancel', as: () => member.client, store: 'classesDb', method: 'findOneAsync' },
  { route: 'POST /api/enrollments', as: () => new ApiClient(server.baseUrl), body: () => enrollmentBody(), store: 'membersDb', method: 'findAsync' },
  { route: 'GET /api/facility/assets', as: () => new ApiClient(server.baseUrl), store: 'facilityAssetsDb', method: 'findAsync' },
  { route: 'GET /api/facility/tickets', as: () => new ApiClient(server.baseUrl), store: 'maintenanceTicketsDb', method: 'findAsync' },
  { route: 'GET /api/facility/summary', as: () => new ApiClient(server.baseUrl), store: 'facilityAssetsDb', method: 'findAsync' },
  { route: 'POST /api/facility/tickets', as: () => staff, body: () => ({ assetId: 'AST-1001', issueType: 'x', description: 'y' }), store: 'facilityAssetsDb', method: 'findOneAsync' },
  { route: 'PATCH /api/facility/tickets/T/status', as: () => staff, body: () => ({ status: 'Closed' }), store: 'maintenanceTicketsDb', method: 'findOneAsync' },
  { route: 'POST /api/facility/assets/AST-1001/report', as: () => member.client, body: () => ({ issueType: 'x', description: 'y' }), store: 'facilityAssetsDb', method: 'findOneAsync' },
  { route: 'GET /api/members', as: () => admin, store: 'membersDb', method: 'findAsync' },
  ...['freeze', 'resume', 'upgrade', 'downgrade', 'cancel-plan-change', 'cancel', 'check-in'].map((action): FailureCase => ({
    route: `POST /api/members/:member/${action}`, as: () => admin, store: 'membersDb', method: 'findOneAsync'
  })),
  { route: 'POST /api/members/:member/activate', as: () => admin, body: () => ({ offlinePaymentConfirmed: true }), store: 'membersDb', method: 'findOneAsync' },
  { route: 'POST /api/members/:member/renew', as: () => admin, body: () => ({ offlinePaymentConfirmed: true, months: 1 }), store: 'membersDb', method: 'findOneAsync' },
  { route: 'GET /api/members/:member', as: () => admin, store: 'membersDb', method: 'findOneAsync' },
  { route: 'PATCH /api/members/:member/duplicate-review', as: () => admin, body: () => ({ status: 'reviewed' }), store: 'membersDb', method: 'findOneAsync' },
  { route: 'PUT /api/members/:member', as: () => admin, body: () => ({ name: 'x' }), store: 'membersDb', method: 'findOneAsync' },
  { route: 'DELETE /api/members/:member', as: () => admin, store: 'membersDb', method: 'removeAsync' },
  { route: 'GET /api/orientations/me', as: () => member.client, store: 'orientationRequestsDb', method: 'findAsync' },
  { route: 'POST /api/orientations', as: () => member.client, body: () => ({ preferredDate: '2099-01-01', preferredTime: '10:00' }), store: 'membersDb', method: 'findOneAsync' },
  { route: 'DELETE /api/orientations/O', as: () => member.client, store: 'orientationRequestsDb', method: 'findOneAsync' },
  { route: 'GET /api/orientations', as: () => staff, store: 'orientationRequestsDb', method: 'findAsync' },
  { route: 'PATCH /api/orientations/O/status', as: () => staff, body: () => ({ status: 'confirmed' }), store: 'orientationRequestsDb', method: 'findOneAsync' },
  { route: 'POST /api/seed/reset', as: () => admin, store: 'membersDb', method: 'removeAsync' },
  { route: 'GET /api/studio', as: () => new ApiClient(server.baseUrl), store: 'studioDb', method: 'findOneAsync' },
  { route: 'PUT /api/studio', as: () => admin, body: () => ({ tagline: 'x' }), store: 'studioDb', method: 'findOneAsync' },
  { route: 'GET /api/support/diagnostics', as: () => admin, store: 'membersDb', method: 'countAsync' },
  { route: 'GET /api/support/export', as: () => admin, store: 'membersDb', method: 'findAsync' },
  // License verification failures answer 503.
  { route: 'PUT /api/studio', as: () => admin, body: () => ({ tagline: 'x' }), store: 'configDb', method: 'findOneAsync', when: isLicenseQuery, status: 503 },
  { route: 'POST /api/classes/CLS-3/book', as: () => member.client, store: 'configDb', method: 'findOneAsync', when: isLicenseQuery, status: 503 },
  { route: 'POST /api/enrollments', as: () => new ApiClient(server.baseUrl), body: () => enrollmentBody(), store: 'configDb', method: 'findOneAsync', when: isLicenseQuery, status: 503 }
];

describe.each(cases)('$route when $store.$method fails', ({ route, as, body, store, method, when, status = 500 }) => {
  it(`answers ${status} with the error envelope`, async () => {
    const [verb, rawPath] = route.split(' ');
    const path = rawPath.replace(':member', member.memberId).replace(':staff', staffId);
    const payload = body ? await body() : verb === 'GET' || verb === 'DELETE' ? undefined : {};
    failWhen(db[store] as object, method as never, when);
    const response = await as().request(verb, path, payload);
    expect(response.status, response.text).toBe(status);
    expect(response.body.success).toBe(false);
    expect(typeof response.body.error).toBe('string');
  });
});

describe('error messages that cannot be read', () => {
  // Some routes answer with the thrown error's message, falling back to a fixed text.
  it.each([
    ['GET', '/api/facility/assets', 'facilityAssetsDb', 'findAsync', 'Facility assets could not be loaded'],
    ['GET', '/api/facility/tickets', 'maintenanceTicketsDb', 'findAsync', 'Maintenance tickets could not be loaded'],
    ['GET', '/api/facility/summary', 'facilityAssetsDb', 'findAsync', 'Maintenance summary could not be generated'],
    ['POST', '/api/facility/tickets', 'facilityAssetsDb', 'findOneAsync', 'Maintenance ticket could not be created'],
    ['PATCH', '/api/facility/tickets/T/status', 'maintenanceTicketsDb', 'findOneAsync', 'Maintenance ticket could not be updated'],
    ['POST', '/api/facility/assets/AST-1001/report', 'facilityAssetsDb', 'findOneAsync', 'Issue report could not be created']
  ] as const)('%s %s falls back to a fixed message when the error has none', async (verb, path, store, method, message) => {
    failWhen(db[store] as object, method as never, undefined, new Error(''));
    const body = verb === 'GET' ? undefined : { assetId: 'AST-1001', issueType: 'x', description: 'y', status: 'Closed' };
    const response = await staff.request(verb, path, body);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe(message);
  });

  it.each([
    ['/api/support/diagnostics', 'membersDb', 'countAsync', 'Support diagnostics could not be generated'],
    ['/api/support/export', 'membersDb', 'findAsync', 'Customer data export could not be generated']
  ] as const)('GET %s falls back to a fixed message when something other than an Error is thrown', async (path, store, method, message) => {
    failWhen(db[store] as object, method as never, undefined, 'not an Error object');
    const response = await admin.get(path);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe(message);
  });
});

describe('middleware failures', () => {
  it('passes a session lookup failure to the error handler (500)', async () => {
    failWhen(db.sessionsDb, 'findOneAsync');
    expect((await admin.get('/api/auth/me')).status).toBe(500);
  });

  it('fails sign-out with 500 when the session cannot be removed', async () => {
    const client = await signInAdmin(server);
    failWhen(db.sessionsDb, 'removeAsync');
    const response = await client.post('/api/auth/logout');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error: 'Sign-out failed' });
  });

  it('answers 503 when the license cannot be verified for a partner-network edit', async () => {
    let licenseReads = 0;
    failWhen(db.configDb, 'findOneAsync', (query) => isLicenseQuery(query) && ++licenseReads === 2);
    expect((await admin.put('/api/studio', { partnerGyms: [] })).status).toBe(503);
  });

  it('answers 503 when studio capacity cannot be verified before creating the studio', async () => {
    vi.spyOn(db.studioDb, 'findOneAsync').mockResolvedValueOnce(null);
    let licenseReads = 0;
    failWhen(db.configDb, 'findOneAsync', (query) => isLicenseQuery(query) && ++licenseReads === 2);
    expect((await admin.put('/api/studio', { name: 'New studio' })).status).toBe(503);
  });

  it('logs a failed background lifecycle run without crashing', async () => {
    failWhen(db.membersDb, 'findAsync');
    server.runLifecycleTick();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Failed to process scheduled membership lifecycle changes', expect.any(Error)));
  });
});

describe('class booking rollback', () => {
  it('fails cleanly when the booking cannot be stored', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failWhen(db.classBookingsDb, 'insertAsync');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(await spotsLeft('CLS-3')).toBe(before);
  });

  it('removes the booking when the spot cannot be reserved', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failWhen(db.classesDb, 'updateAsync');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(await spotsLeft('CLS-3')).toBe(before);
    expect(await db.classBookingsDb.countAsync({ memberId: booker.memberId })).toBe(0);
  });

  it('restores the spot and removes the booking when a later step fails', async () => {
    const booker = await activeMember(server, admin);
    const before = await spotsLeft('CLS-3');
    failNthCall(db.classesDb, 'findOneAsync', 2);
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    vi.restoreAllMocks();
    expect(await spotsLeft('CLS-3')).toBe(before);
    expect(await db.classBookingsDb.countAsync({ memberId: booker.memberId })).toBe(0);
  });

  it('still answers 500 and logs when the rollback itself fails', async () => {
    const booker = await activeMember(server, admin);
    failNthCall(db.classesDb, 'findOneAsync', 2);
    failWhen(db.classesDb, 'updateAsync', (_query, update) => update?.$inc?.spotsLeft === 1);
    failWhen(db.classBookingsDb, 'removeAsync');
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(500);
    expect(console.error).toHaveBeenCalledWith('Failed to restore class capacity after reservation error', expect.any(Error));
    expect(console.error).toHaveBeenCalledWith('Failed to remove incomplete class reservation', expect.any(Error));
    vi.restoreAllMocks();
    // Put the data back the way a successful rollback would have.
    await db.classBookingsDb.removeAsync({ memberId: booker.memberId }, { multi: true });
    await db.classesDb.updateAsync({ id: 'CLS-3' }, { $inc: { spotsLeft: 1 } }, {});
  });
});

describe('class cancellation rollback', () => {
  it('keeps the booking and the spot when the booking cannot be removed', async () => {
    const booker = await activeMember(server, admin);
    expect((await booker.client.post('/api/classes/CLS-3/book')).status).toBe(200);
    const booked = await spotsLeft('CLS-3');
    failWhen(db.classBookingsDb, 'removeAsync');
    expect((await booker.client.post('/api/classes/CLS-3/cancel')).status).toBe(500);
    vi.restoreAllMocks();
    expect(await spotsLeft('CLS-3')).toBe(booked);
    expect((await booker.client.post('/api/classes/CLS-3/cancel')).status).toBe(200);
  });
});

describe('enrollment rollback', () => {
  async function memberCount(): Promise<number> {
    return db.membersDb.countAsync({});
  }

  it('removes the new login when the member record cannot be stored', async () => {
    const before = await memberCount();
    const body = enrollmentBody();
    failWhen(db.membersDb, 'insertAsync');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', body)).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
    expect(await db.usersDb.findOneAsync({ email: String(body.email) })).toBeNull();
    expect((await new ApiClient(server.baseUrl).login(String(body.email), MEMBER_PASSWORD)).status).toBe(401);
  });

  it('stores nothing when the login cannot be created', async () => {
    const before = await memberCount();
    failWhen(db.usersDb, 'insertAsync');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
  });

  it('removes the member and login when the enrollment record cannot be stored', async () => {
    const before = await memberCount();
    const body = enrollmentBody();
    failWhen(db.enrollmentsDb, 'insertAsync');
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', body)).status).toBe(500);
    vi.restoreAllMocks();
    expect(await memberCount()).toBe(before);
    expect(await db.usersDb.findOneAsync({ email: String(body.email) })).toBeNull();
  });
});
