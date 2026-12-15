import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, signIn } from '../helpers/client.js';
import { activeMember, createStaff, signInAdmin, STAFF_PASSWORD } from '../helpers/fixtures.js';
import { ADMIN, startServer, type TestServer } from '../helpers/server.js';

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server?.stop();
});

describe('health and envelope', () => {
  it('reports the API as online', async () => {
    const response = await new ApiClient(server.baseUrl).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('online');
  });

  it('returns the error envelope for unknown endpoints', async () => {
    const response = await new ApiClient(server.baseUrl).get('/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, error: 'Endpoint not found' });
  });
});

describe('sign-in', () => {
  it('rejects a missing password with 400', async () => {
    const response = await new ApiClient(server.baseUrl).login(ADMIN.email, '');
    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('rejects a wrong password with 401 and sets no session', async () => {
    const client = new ApiClient(server.baseUrl);
    const response = await client.login(ADMIN.email, 'not-the-right-password');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ success: false, error: 'Invalid email or password' });
    expect(client.sessionCookie).toBeNull();
  });

  it('signs in the bootstrapped admin with an HttpOnly, SameSite=Strict session cookie and a CSRF token', async () => {
    const client = new ApiClient(server.baseUrl);
    const response = await client.login(ADMIN.email.toUpperCase(), ADMIN.password);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.user).toMatchObject({ email: ADMIN.email, role: 'admin', memberId: null });
    expect(typeof response.body.data.csrfToken).toBe('string');
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith('gym_session='));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(JSON.stringify(response.body)).not.toMatch(/passwordHash/);
  });
});

describe('sessions and CSRF', () => {
  let admin: ApiClient;

  beforeAll(async () => {
    admin = await signInAdmin(server);
  });

  it('requires a session for /api/auth/me', async () => {
    const response = await new ApiClient(server.baseUrl).get('/api/auth/me');
    expect(response.status).toBe(401);
  });

  it('returns the current user and the session CSRF token from /api/auth/me', async () => {
    const issued = admin.csrfToken;
    const response = await admin.get('/api/auth/me');
    expect(response.status).toBe(200);
    expect(response.body.data.user.role).toBe('admin');
    expect(response.body.data.csrfToken).toBe(issued);
  });

  it('rejects an authenticated mutation without a CSRF token', async () => {
    const response = await admin.post('/api/auth/users', { email: 'no-csrf@suite.test', password: STAFF_PASSWORD, role: 'staff' }, { csrf: false });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('CSRF validation failed');
  });

  it('rejects an authenticated mutation with the wrong CSRF token', async () => {
    const wrong = 'x'.repeat(admin.csrfToken!.length);
    const response = await admin.post('/api/auth/users', { email: 'bad-csrf@suite.test', password: STAFF_PASSWORD, role: 'staff' }, { csrf: wrong });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('CSRF validation failed');
  });

  it('does not create the account when CSRF validation fails', async () => {
    const response = await admin.get('/api/auth/users');
    expect(response.status).toBe(200);
    const emails = response.body.data.map((user: { email: string }) => user.email);
    expect(emails).not.toContain('no-csrf@suite.test');
    expect(emails).not.toContain('bad-csrf@suite.test');
  });

  it('does not accept a CSRF token from another session', async () => {
    const otherAdmin = await signInAdmin(server);
    expect(otherAdmin.csrfToken).not.toBe(admin.csrfToken);
    const response = await admin.post('/api/auth/users', { email: 'cross-csrf@suite.test', password: STAFF_PASSWORD, role: 'staff' }, { csrf: otherAdmin.csrfToken! });
    expect(response.status).toBe(403);
  });

  it('revokes the session on logout, so the old cookie stops working', async () => {
    const client = await signInAdmin(server);
    const oldCookie = client.sessionCookie;
    const logout = await client.post('/api/auth/logout');
    expect(logout.status).toBe(200);
    expect(client.sessionCookie).toBeNull();

    const replay = new ApiClient(server.baseUrl);
    replay.sessionCookie = oldCookie;
    expect((await replay.get('/api/auth/me')).status).toBe(401);
  });
});

describe('roles', () => {
  let admin: ApiClient;

  beforeAll(async () => {
    admin = await signInAdmin(server);
  });

  it('lets an admin create staff accounts, and rejects invalid roles', async () => {
    const invalid = await admin.post('/api/auth/users', { email: 'owner@suite.test', password: STAFF_PASSWORD, role: 'admin' });
    expect(invalid.status).toBe(400);

    const staff = await createStaff(server, admin);
    const duplicate = await admin.post('/api/auth/users', { email: staff.email, password: STAFF_PASSWORD, role: 'staff' });
    expect(duplicate.status).toBe(409);
  });

  it('forbids staff from managing staff accounts', async () => {
    const staff = await createStaff(server, admin);
    expect((await staff.client.get('/api/auth/users')).status).toBe(403);
  });

  it('limits a member to their own member record and away from the directory', async () => {
    const member = await activeMember(server, admin);
    const other = await activeMember(server, admin);

    expect((await member.client.get(`/api/members/${member.memberId}`)).status).toBe(200);
    expect((await member.client.get(`/api/members/${other.memberId}`)).status).toBe(403);
    expect((await member.client.get('/api/members')).status).toBe(403);
    expect((await member.client.get('/api/auth/users')).status).toBe(403);
  });

  it('ends the sessions of a deactivated staff account and blocks its sign-in', async () => {
    const staff = await createStaff(server, admin);
    expect((await staff.client.get('/api/members')).status).toBe(200);

    const deactivate = await admin.patch(`/api/auth/users/${staff.id}`, { active: false });
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.data.active).toBe(false);

    expect((await staff.client.get('/api/members')).status).toBe(401);
    expect((await new ApiClient(server.baseUrl).login(staff.email, STAFF_PASSWORD)).status).toBe(401);
  });

  it('keeps a password change from leaving old sessions alive', async () => {
    const staff = await createStaff(server, admin);
    const newPassword = 'suite-staff-password-2';
    expect((await admin.patch(`/api/auth/users/${staff.id}`, { password: newPassword })).status).toBe(200);
    expect((await staff.client.get('/api/auth/me')).status).toBe(401);
    await expect(signIn(server.baseUrl, staff.email, newPassword)).resolves.toBeInstanceOf(ApiClient);
  });
});
