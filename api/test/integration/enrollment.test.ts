import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import {
  activateMember,
  addDays,
  enrollmentBody,
  enrollMember,
  setLicense,
  signInAdmin,
  todayUtc
} from '../helpers/fixtures.js';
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

async function memberCount(): Promise<number> {
  const response = await admin.get('/api/members');
  expect(response.status).toBe(200);
  return response.body.count;
}

describe('public enrollment catalog', () => {
  it('lists plans and the waiver without signing in', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    const plans = await anonymous.get('/api/enrollments/plans');
    expect(plans.status).toBe(200);
    expect(plans.body.data.map((plan: { id: string }) => plan.id)).toEqual(['Basic', 'Silver', 'Gold', 'Platinum', 'VIP']);

    const waiver = await anonymous.get('/api/enrollments/waiver');
    expect(waiver.status).toBe(200);
    expect(waiver.body.data).toMatchObject({ version: 'demo-v1', legalReviewRequired: true });
  });
});

describe('enrollment validation', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['an invalid email', { email: 'not-an-email' }],
    ['a short password', { password: 'too-short' }],
    ['an unknown plan', { planId: 'Diamond' }],
    ['a start date in the past', { startDate: addDays(todayUtc(), -1) }],
    ['an incomplete health screening', { parqResponses: { heartCondition: false } }],
    ['an unaccepted waiver', { waiverAccepted: false }],
    ['a signature that does not match the name', { signerName: 'Someone Else' }],
    ['an unsupported channel', { channel: 'FAX' }],
    ['a minor without a guardian co-signature', { dateOfBirth: addDays(todayUtc(), -365 * 10) }]
  ];

  it.each(cases)('rejects %s with 400 and stores nothing', async (_label, overrides) => {
    const before = await memberCount();
    const response = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody(overrides));
    expect(response.status, response.text).toBe(400);
    expect(response.body.success).toBe(false);
    expect(await memberCount()).toBe(before);
  });
});

describe('self-service enrollment', () => {
  it('creates a pending member, starts a member session, and records no payment', async () => {
    const client = new ApiClient(server.baseUrl);
    const body = enrollmentBody({ planId: 'Silver' });
    const response = await client.post('/api/enrollments', body);
    expect(response.status, response.text).toBe(201);
    const { data } = response.body;
    expect(data).toMatchObject({
      status: 'PENDING_PAYMENT',
      paymentStatus: 'NOT_CONFIGURED',
      walletPassStatus: 'NOT_PROVISIONED',
      identityReviewRequired: false
    });
    expect(data.member.membership).toMatchObject({ tier: 'Silver', status: 'pending', paymentStatus: 'pending', autoRenew: false });
    expect(data.user).toMatchObject({ email: String(body.email).toLowerCase(), role: 'member', memberId: data.memberId });

    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.memberId).toBe(data.memberId);
  });

  it('rejects a second enrollment with the same email (any case) with 409', async () => {
    const body = enrollmentBody();
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', body)).status).toBe(201);
    const again = await new ApiClient(server.baseUrl).post('/api/enrollments', {
      ...enrollmentBody(),
      email: String(body.email).toUpperCase()
    });
    expect(again.status).toBe(409);
  });

  it('flags a possible duplicate (same phone, similar name) and blocks activation until it is reviewed', async () => {
    const first = enrollmentBody({ name: 'Jordan Duplicate', signerName: 'Jordan Duplicate' });
    await new ApiClient(server.baseUrl).post('/api/enrollments', first);
    const second = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody({
      name: 'Jordan Duplicatee',
      signerName: 'Jordan Duplicatee',
      phone: first.phone
    }));
    expect(second.status).toBe(201);
    expect(second.body.data.identityReviewRequired).toBe(true);
    const memberId = second.body.data.memberId;

    const blocked = await admin.post(`/api/members/${memberId}/activate`, { offlinePaymentConfirmed: true });
    expect(blocked.status).toBe(409);

    const review = await admin.patch(`/api/members/${memberId}/duplicate-review`, { status: 'reviewed' });
    expect(review.status).toBe(200);
    await activateMember(admin, memberId);
  });

  it('keeps a pending member out of the studio until activation', async () => {
    const member = await enrollMember(server);
    expect((await member.client.get('/api/access/pass')).status).toBe(403);
    expect((await admin.post(`/api/members/${member.memberId}/check-in`, {})).status).toBe(403);
    expect((await admin.post(`/api/members/${member.memberId}/renew`, { offlinePaymentConfirmed: true, months: 1 })).status).toBe(409);
  });
});

describe('staff-assisted enrollment', () => {
  it('lets an admin enroll someone else without replacing the admin session', async () => {
    const response = await admin.post('/api/enrollments', enrollmentBody({ channel: 'SALES_REP' }));
    expect(response.status, response.text).toBe(201);
    const me = await admin.get('/api/auth/me');
    expect(me.body.data.user.role).toBe('admin');
  });

  it('requires the CSRF token when a session is present', async () => {
    const response = await admin.post('/api/enrollments', enrollmentBody(), { csrf: false });
    expect(response.status).toBe(403);
  });

  it('does not let a member enroll another person', async () => {
    const member = await enrollMember(server);
    const response = await member.client.post('/api/enrollments', enrollmentBody());
    expect(response.status).toBe(403);
  });
});

describe('activation and renewal (offline payment confirmation only)', () => {
  it('requires the offline payment confirmation, activates once, then renews', async () => {
    const member = await enrollMember(server);
    const path = `/api/members/${member.memberId}`;

    expect((await admin.post(`${path}/activate`, {})).status).toBe(400);

    const activated = await admin.post(`${path}/activate`, { offlinePaymentConfirmed: true });
    expect(activated.status).toBe(200);
    expect(activated.body.data.membership).toMatchObject({ status: 'active', paymentStatus: 'paid', autoRenew: false });
    expect(activated.body.data.membership.lastOfflinePaymentConfirmation.confirmedAt).toBeTruthy();

    expect((await admin.post(`${path}/activate`, { offlinePaymentConfirmed: true })).status).toBe(409);

    expect((await admin.post(`${path}/renew`, { offlinePaymentConfirmed: true, months: 13 })).status).toBe(400);
    const endDate = activated.body.data.membership.endDate;
    const renewed = await admin.post(`${path}/renew`, { offlinePaymentConfirmed: true, months: 2 });
    expect(renewed.status).toBe(200);
    expect(renewed.body.data.membership.endDate > endDate).toBe(true);
    expect(renewed.body.data.membership.lastOfflinePaymentConfirmation.renewalMonths).toBe(2);
  });

  it('lets the member get a studio access pass once active', async () => {
    const member = await enrollMember(server);
    await activateMember(admin, member.memberId);
    const pass = await member.client.get('/api/access/pass');
    expect(pass.status).toBe(200);
    expect(typeof pass.body.data.token).toBe('string');
  });
});

describe('member cap', () => {
  it('denies enrollment once the licensed member limit is reached, and allows it again when raised', async () => {
    const count = await memberCount();
    await setLicense(admin, { maxMembers: count });

    const denied = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody());
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/member limit/);
    expect(await memberCount()).toBe(count);

    await setLicense(admin, { maxMembers: count + 1 });
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(201);
    expect((await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody())).status).toBe(403);
    expect(await memberCount()).toBe(count + 1);

    await setLicense(admin);
  });

  it('never exceeds the limit when enrollments race', async () => {
    const count = await memberCount();
    await setLicense(admin, { maxMembers: count + 2 });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody()))
    );
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([201, 201, 403, 403, 403, 403]);
    expect(await memberCount()).toBe(count + 2);

    await setLicense(admin);
  });
});
