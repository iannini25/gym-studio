// Validation and edge branches that are reachable over HTTP, grouped by route.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, enrollMember, enrollmentBody, signInAdmin, STAFF_PASSWORD, todayUtc, uniqueEmail } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

let server: TestServer;
let admin: ApiClient;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
});

afterAll(async () => {
  await server?.stop();
});

describe('staff account management', () => {
  it.each([
    ['a non-string email', { email: 42, password: STAFF_PASSWORD, role: 'staff' }],
    ['an invalid email', { email: 'not-an-email', password: STAFF_PASSWORD, role: 'staff' }],
    ['an over-long email', { email: `${'a'.repeat(250)}@suite.test`, password: STAFF_PASSWORD, role: 'staff' }],
    ['a non-string password', { email: uniqueEmail('staff'), password: 123456789012, role: 'staff' }],
    ['a short password', { email: uniqueEmail('staff'), password: 'short', role: 'staff' }],
    ['an over-long password', { email: uniqueEmail('staff'), password: 'x'.repeat(129), role: 'staff' }]
  ])('rejects creating an account with %s', async (_label, body) => {
    expect((await admin.post('/api/auth/users', body)).status).toBe(400);
  });

  it('validates account updates and changes the role', async () => {
    const staff = await createStaff(server, admin);
    const path = `/api/auth/users/${staff.id}`;
    expect((await admin.patch(path, { active: 'no' })).status).toBe(400);
    expect((await admin.patch(path, { role: 'admin' })).status).toBe(400);
    expect((await admin.patch(path, { password: 'short' })).status).toBe(400);
    expect((await admin.patch(path, { password: 42 })).status).toBe(400);
    expect((await admin.patch(path, { password: 'x'.repeat(129) })).status).toBe(400);
    const promoted = await admin.patch(path, { role: 'franchise-owner' });
    expect(promoted.status).toBe(200);
    expect(promoted.body.data.role).toBe('franchise-owner');
    expect((await staff.client.get('/api/auth/me')).status).toBe(200);
  });

  it('returns 404 for unknown accounts and refuses to edit members or admins through it', async () => {
    expect((await admin.patch('/api/auth/users/USR-NOPE', { active: false })).status).toBe(404);
    const me = (await admin.get('/api/auth/me')).body.data.user;
    expect((await admin.patch(`/api/auth/users/${me.id}`, { active: false })).status).toBe(404);
  });
});

describe('sign-in input', () => {
  it('rejects non-string or over-long credentials with 400', async () => {
    const client = new ApiClient(server.baseUrl);
    expect((await client.post('/api/auth/login', { email: 42, password: 'x' })).status).toBe(400);
    expect((await client.post('/api/auth/login', { email: 'a@b.co', password: 42 })).status).toBe(400);
    expect((await client.post('/api/auth/login', { email: `${'a'.repeat(250)}@b.co`, password: 'x' })).status).toBe(400);
    expect((await client.post('/api/auth/login', { email: 'a@b.co', password: 'x'.repeat(129) })).status).toBe(400);
  });
});

describe('enrollment validation', () => {
  it.each([
    ['a non-string name', { name: 42 }],
    ['a one-letter name', { name: 'A', signerName: 'A' }],
    ['an over-long name', { name: 'x'.repeat(101) }],
    ['a non-string phone', { phone: 5551234567 }],
    ['a short phone', { phone: '123' }],
    ['an over-long phone', { phone: '1'.repeat(31) }],
    ['a non-string email', { email: 42 }],
    ['an over-long email', { email: `${'a'.repeat(250)}@suite.test` }],
    ['an over-long password', { password: 'x'.repeat(129) }],
    ['a non-string password', { password: 123456789012 }],
    ['a non-string start date', { startDate: 20260101 }],
    ['a badly formatted start date', { startDate: '2026/12/31' }],
    ['an impossible start date', { startDate: '2026-02-30' }],
    ['a non-string date of birth', { dateOfBirth: 19900101 }],
    ['a future date of birth', { dateOfBirth: addDays(todayUtc(), 1) }],
    ['a date of birth over 120 years ago', { dateOfBirth: '1890-01-01' }],
    ['health answers given as a list', { parqResponses: [false, false, false, false] }],
    ['no health answers', { parqResponses: null }],
    ['an unaccepted contract', { contractAccepted: false }],
    ['a non-string signer name', { signerName: 42 }],
    ['a non-string channel', { channel: 42 }],
    ['a minor whose guardian did not sign', { dateOfBirth: addDays(todayUtc(), -365 * 12), guardianName: 'Pat Guardian' }],
    ['a minor whose guardian signature does not match', { dateOfBirth: addDays(todayUtc(), -365 * 12), guardianName: 'Pat Guardian', guardianSignature: 'Someone' }],
    ['a minor with a one-letter guardian name', { dateOfBirth: addDays(todayUtc(), -365 * 12), guardianName: 'P', guardianSignature: 'P' }]
  ])('rejects %s', async (_label, overrides) => {
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody(overrides))).status).toBe(400);
  });

  it('enrolls a minor with a guardian co-signature and records the guardian', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({
      dateOfBirth: addDays(todayUtc(), -365 * 12),
      guardianName: ' Pat Guardian ',
      guardianSignature: 'pat guardian'
    }));
    expect(response.status, response.text).toBe(201);
    const enrollments = (await admin.get('/api/support/export')).body.data.enrollments;
    const enrollment = enrollments.find((item: any) => item.memberId === response.body.data.memberId);
    expect(enrollment.contract.guardian).toMatchObject({ signer: 'Pat Guardian' });
    expect(enrollment.contract.snapshot.guardianSigner).toBe('Pat Guardian');
  });

  it('defaults the channel to WEB', async () => {
    const body = enrollmentBody();
    delete body.channel;
    const response = await new ApiClient(server.baseUrl).post('/api/enrollments', body);
    expect(response.status).toBe(201);
    const enrollment = (await admin.get('/api/support/export')).body.data.enrollments.find((item: any) => item.memberId === response.body.data.memberId);
    expect(enrollment.channel).toBe('WEB');
  });

  it('refuses an email that already belongs to a staff login', async () => {
    const staff = await createStaff(server, admin);
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({ email: staff.email }))).status).toBe(409);
  });

  it('flags an exact name and phone match, but not short names or names without letters', async () => {
    const original = enrollmentBody({ name: 'Morgan Exact', signerName: 'Morgan Exact' });
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', original)).status).toBe(201);
    const exact = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({ name: 'morgan exact', signerName: 'morgan exact', phone: original.phone }));
    expect(exact.body.data.identityReviewRequired).toBe(true);

    const shortOriginal = enrollmentBody({ name: 'Ann', signerName: 'Ann' });
    await new ApiClient(server.baseUrl).post('/api/enrollments', shortOriginal);
    const short = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({ name: 'Anna', signerName: 'Anna', phone: shortOriginal.phone }));
    expect(short.body.data.identityReviewRequired).toBe(false);

    const symbols = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({ name: '-- --', signerName: '-- --', phone: original.phone }));
    expect(symbols.status, symbols.text).toBe(201);
    expect(symbols.body.data.identityReviewRequired).toBe(false);
  });
});

describe('access pass verification', () => {
  let staff: ApiClient;

  beforeAll(async () => {
    staff = (await createStaff(server, admin)).client;
  });

  it.each([
    ['a missing token', {}, 400],
    ['a non-string token', { token: 42 }, 400],
    ['an over-long token', { token: 'x'.repeat(2049) }, 400],
    ['a token without a signature', { token: 'payload-only' }, 403],
    ['a token with too many parts', { token: 'a.b.c' }, 403],
    ['a token whose payload is not JSON', { token: `${Buffer.from('not json').toString('base64url')}.c2ln` }, 403],
    ['a token with a short signature', { token: `${Buffer.from('{}').toString('base64url')}.c2ln` }, 403]
  ])('rejects %s', async (_label, body, status) => {
    expect((await staff.post('/api/access/verify', body)).status).toBe(status);
  });

  it('rejects a pass whose signature was tampered with', async () => {
    const member = await activeMember(server, admin);
    const { token } = (await member.client.get('/api/access/pass')).body.data;
    const [payload, signature] = token.split('.');
    const flipped = `${signature.slice(0, -2)}${signature.endsWith('AA') ? 'BB' : 'AA'}`;
    expect((await staff.post('/api/access/verify', { token: `${payload}.${flipped}` })).status).toBe(403);
  });

  it('rejects a valid pass once the membership is no longer active', async () => {
    const member = await activeMember(server, admin);
    const { token } = (await member.client.get('/api/access/pass')).body.data;
    await member.client.post(`/api/members/${member.memberId}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' });
    const response = await staff.post('/api/access/verify', { token });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Membership is inactive or unpaid');
  });

  it('rejects an older pass once a newer one has been issued', async () => {
    const member = await activeMember(server, admin);
    const first = (await member.client.get('/api/access/pass')).body.data.token;
    await member.client.get('/api/access/pass');
    expect((await staff.post('/api/access/verify', { token: first })).status).toBe(409);
  });
});

describe('classes edge cases', () => {
  it('returns 404 for unknown classes on every class route', async () => {
    const member = await activeMember(server, admin);
    expect((await admin.get('/api/classes/CLS-NOPE/waitlist')).status).toBe(404);
    expect((await member.client.post('/api/classes/CLS-NOPE/waitlist')).status).toBe(404);
    expect((await member.client.post('/api/classes/CLS-NOPE/cancel')).status).toBe(404);
  });

  it('requires an active membership to join a waitlist, and 404s when leaving one never joined', async () => {
    const pending = await enrollMember(server);
    expect((await pending.client.post('/api/classes/CLS-3/waitlist')).status).toBe(403);
    expect((await pending.client.delete('/api/classes/CLS-3/waitlist')).status).toBe(404);
  });

  it('renumbers the remaining waitlist when someone ahead leaves', async () => {
    // Fill CLS-4 (4 spots left in the seed), then queue three members.
    const members = await Promise.all(Array.from({ length: 7 }, () => activeMember(server, admin)));
    for (const member of members.slice(0, 4)) expect((await member.client.post('/api/classes/CLS-4/book')).status).toBe(200);
    const [a, b, c] = members.slice(4);
    for (const member of [a, b, c]) await member.client.post('/api/classes/CLS-4/waitlist');

    expect((await a.client.delete('/api/classes/CLS-4/waitlist')).status).toBe(200);
    const waitlist = (await admin.get('/api/classes/CLS-4/waitlist')).body.data;
    expect(waitlist.map((entry: any) => [entry.memberId, entry.position])).toEqual([[b.memberId, 1], [c.memberId, 2]]);

    // A promotion renumbers too.
    expect((await members[0].client.post('/api/classes/CLS-4/cancel')).body.data.promotedMemberId).toBe(b.memberId);
    expect((await admin.get('/api/classes/CLS-4/waitlist')).body.data.map((entry: any) => entry.position)).toEqual([1]);
  });
});

describe('facility edge cases', () => {
  it('applies reporter, photo, and severity options, and maps unknown statuses to Open', async () => {
    const staff = (await createStaff(server, admin)).client;
    const ticket = await staff.post('/api/facility/tickets', {
      assetId: 'AST-1002', issueType: 'Cable', description: 'Frayed', reporterName: 'Night shift', reporterType: 'member', severity: 'P3', photoUrls: ['https://example.com/1.jpg'], eta: '2027-01-01'
    });
    expect(ticket.status).toBe(201);
    expect(ticket.body.data).toMatchObject({ reporterName: 'Night shift', reporterType: 'member', severity: 'P3', photoUrls: ['https://example.com/1.jpg'], eta: '2027-01-01' });
    expect((await new ApiClient(server.baseUrl).get('/api/facility/assets')).body.data.find((asset: any) => asset.id === 'AST-1002').status).toBe('Degraded');

    const reopened = await staff.patch(`/api/facility/tickets/${ticket.body.data.id}/status`, { status: 'Open' });
    expect(reopened.body.data.status).toBe('Open');
    const unknown = await staff.patch(`/api/facility/tickets/${ticket.body.data.id}/status`, { status: 'Lost' });
    expect(unknown.body.data.status).toBe('Open');
    const inProgress = await staff.patch(`/api/facility/tickets/${ticket.body.data.id}/status`, { status: 'In Progress' });
    expect(inProgress.body.data.status).toBe('In Progress');
  });

  it('records asset reports from staff, with severity and photo options', async () => {
    const staff = (await createStaff(server, admin)).client;
    const p1 = await staff.post('/api/facility/assets/AST-1003/report', { issueType: 'Gate', description: 'Stuck open', severity: 'P1', reporterName: 'Desk', photoUrls: ['https://example.com/2.jpg'] });
    expect(p1.status).toBe(201);
    expect(p1.body.data).toMatchObject({ reporterType: 'staff', reporterName: 'Desk', severity: 'P1', photoUrls: ['https://example.com/2.jpg'] });
    expect((await new ApiClient(server.baseUrl).get('/api/facility/assets')).body.data.find((asset: any) => asset.id === 'AST-1003').status).toBe('Out of Service');

    const unknownSeverity = await staff.post('/api/facility/assets/AST-1003/report', { issueType: 'Gate', description: 'Squeaks', severity: 'P7' });
    expect(unknownSeverity.body.data.severity).toBe('P2');
    const p3 = await staff.post('/api/facility/assets/AST-1003/report', { issueType: 'Gate', description: 'Scuffed', severity: 'P3' });
    expect(p3.body.data.severity).toBe('P3');
  });
});

describe('member edits that need payment', () => {
  it('refuses to reactivate a paid membership whose term has ended', async () => {
    // MEM-1002 is paid, but its seeded term ended on 2026-10-18; listing saves it as expired.
    await admin.get('/api/members');
    const response = await admin.put('/api/members/MEM-1002', { membership: { status: 'active' } });
    expect(response.status).toBe(409);
  });
});

describe('orientation input types', () => {
  it('rejects a non-string preferred date', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.post('/api/orientations', { preferredDate: 20270101, preferredTime: '10:00' })).status).toBe(400);
  });
});

describe('export after branding is saved', () => {
  it('includes the saved branding', async () => {
    const branding = { name: 'Export Studio', primaryColor: '#000000', countryCode: 'US' };
    expect((await admin.put('/api/branding', branding)).status).toBe(200);
    expect((await admin.get('/api/support/export')).body.data.branding).toMatchObject({ name: 'Export Studio' });
  });
});
