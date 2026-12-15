// The restricted-admin drill. Today this is driven by the (retired-model) license: when it is expired
// or missing, admin writes are denied while member access, check-in, and facility safety keep working.
// Milestone 6.4 replaces the license with tenant suspension; this drill must then keep passing with
// the suspension switch in place of setLicense().
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, enrollMember, setLicense, signInAdmin, todayUtc, type EnrolledMember } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

const RESTRICTED = /license has expired or is not installed/;

describe('restricted admin (expired license)', () => {
  let server: TestServer;
  let admin: ApiClient;
  let member: EnrolledMember;
  let pending: EnrolledMember;

  beforeAll(async () => {
    server = await startServer();
    admin = await signInAdmin(server);
    member = await activeMember(server, admin);
    pending = await enrollMember(server);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('expires the license', async () => {
    const license = await setLicense(admin, {
      status: 'expired',
      expiresAt: `${addDays(todayUtc(), -10)}T00:00:00.000Z`,
      gracePeriodDays: 0
    });
    expect(license.status).toBe('expired');
    expect((await new ApiClient(server.baseUrl).get('/api/license')).body.data.status).toBe('expired');
  });

  // `:pending` and `:member` are replaced with the IDs created in beforeAll.
  const deniedWrites: Array<[label: string, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown]> = [
    ['activate a membership', 'POST', '/api/members/:pending/activate', { offlinePaymentConfirmed: true }],
    ['edit a member', 'PUT', '/api/members/:member', { phone: '5550000000' }],
    ['delete a member', 'DELETE', '/api/members/:member'],
    ['create a staff account', 'POST', '/api/auth/users', { email: 'blocked@suite.test', password: 'suite-staff-password-1', role: 'staff' }],
    ['edit the studio', 'PUT', '/api/studio', { tagline: 'Blocked' }],
    ['change branding', 'PUT', '/api/branding', { studioName: 'Blocked' }],
    ['reset demo data', 'POST', '/api/seed/reset']
  ];

  it.each(deniedWrites)('denies an admin attempt to %s', async (_label, method, path, body) => {
    const resolved = path.replace(':pending', pending.memberId).replace(':member', member.memberId);
    const response = await admin.request(method, resolved, body);
    expect(response.status, response.text).toBe(403);
    expect(response.body.error).toMatch(RESTRICTED);
  });

  it('left the data unchanged', async () => {
    const pendingRecord = await admin.get(`/api/members/${pending.memberId}`);
    expect(pendingRecord.body.data.membership.status).toBe('pending');
    expect((await admin.get(`/api/members/${member.memberId}`)).status).toBe(200);
  });

  it('still lets the admin read', async () => {
    expect((await admin.get('/api/members')).status).toBe(200);
    expect((await admin.get('/api/support/export')).status).toBe(200);
  });

  it('still allows staff check-in', async () => {
    const response = await admin.post(`/api/members/${member.memberId}/check-in`, {});
    expect(response.status, response.text).toBe(200);
  });

  it('still allows QR access: the member gets a pass and the admin verifies it', async () => {
    const pass = await member.client.get('/api/access/pass');
    expect(pass.status).toBe(200);
    const verified = await admin.post('/api/access/verify', { token: pass.body.data.token });
    expect(verified.status, verified.text).toBe(200);
    expect(verified.body.data).toMatchObject({ accessGranted: true, memberId: member.memberId });
    expect((await admin.post('/api/access/verify', { token: pass.body.data.token })).status).toBe(409);
  });

  it('still allows facility safety work', async () => {
    const ticket = await admin.post('/api/facility/tickets', { assetId: 'AST-1001', issueType: 'Belt', description: 'Slipping' });
    expect(ticket.status, ticket.text).toBe(201);
    const update = await admin.patch(`/api/facility/tickets/${ticket.body.data.id}/status`, { status: 'Resolved' });
    expect(update.status).toBe(200);
  });

  it('keeps member self-service working', async () => {
    expect((await member.client.post('/api/classes/CLS-3/book')).status).toBe(200);
    expect((await member.client.put(`/api/members/${member.memberId}`, { phone: '5551112222' })).status).toBe(200);
  });

  it('still allows the admin to sign out', async () => {
    const other = await signInAdmin(server);
    expect((await other.post('/api/auth/logout')).status).toBe(200);
  });

  it('lifts the restriction when the license is renewed', async () => {
    const license = await setLicense(admin);
    expect(license.status).toBe('active');
    const activated = await admin.post(`/api/members/${pending.memberId}/activate`, { offlinePaymentConfirmed: true });
    expect(activated.status, activated.text).toBe(200);
  });
});

describe('restricted admin (no license installed in production)', () => {
  let server: TestServer;
  let admin: ApiClient;

  beforeAll(async () => {
    server = await startServer({ NODE_ENV: 'production' });
    admin = await signInAdmin(server);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('reports the deployment as unlicensed', async () => {
    expect((await new ApiClient(server.baseUrl).get('/api/license')).body.data.status).toBe('unlicensed');
  });

  it('denies admin writes and refuses an unsigned license edit', async () => {
    const studio = await admin.put('/api/studio', { tagline: 'Blocked' });
    expect(studio.status).toBe(403);
    expect(studio.body.error).toMatch(RESTRICTED);
    expect((await admin.put('/api/license', { sku: 'ENTERPRISE' })).status).toBe(405);
  });

  it('marks the session cookie Secure', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/auth/login', {
      email: 'admin@suite.test',
      password: 'suite-admin-password-1'
    });
    expect(response.headers.getSetCookie().find((value) => value.startsWith('gym_session='))).toMatch(/; Secure/);
  });

  it('clears the session cookie with the Secure flag on sign-out', async () => {
    const response = await admin.post('/api/auth/logout');
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().find((value) => value.startsWith('gym_session='))).toMatch(/Max-Age=0; Secure/);
  });
});
