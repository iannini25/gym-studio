import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, enrollMember, signInAdmin, todayUtc, type EnrolledMember } from '../helpers/fixtures.js';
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

describe('pause and resume', () => {
  let member: EnrolledMember;
  let path: string;

  beforeAll(async () => {
    member = await activeMember(server, admin);
    path = `/api/members/${member.memberId}`;
  });

  it.each([
    ['shorter than 14 days', { startDate: todayUtc(), endDate: addDays(todayUtc(), 10), reason: 'travel' }],
    ['longer than 90 days', { startDate: todayUtc(), endDate: addDays(todayUtc(), 91), reason: 'travel' }],
    ['starting in the past', { startDate: addDays(todayUtc(), -1), endDate: addDays(todayUtc(), 20), reason: 'travel' }],
    ['with an unsupported reason', { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'retention' }],
    ['without a resume date', { startDate: todayUtc(), reason: 'travel' }]
  ])('rejects a pause %s with 400', async (_label, body) => {
    const response = await member.client.post(`${path}/freeze`, body);
    expect(response.status, response.text).toBe(400);
  });

  it('pauses immediately when the pause starts today and blocks studio access', async () => {
    const endDate = addDays(todayUtc(), 30);
    const response = await member.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate, reason: 'travel' });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data.membership.status).toBe('frozen');
    expect(response.body.data.membership.freeze).toEqual({ startDate: todayUtc(), endDate, reason: 'travel' });

    expect((await admin.post(`${path}/check-in`, {})).status).toBe(403);
    expect((await member.client.get('/api/access/pass')).status).toBe(403);
  });

  it('rejects a second pause while one exists', async () => {
    const response = await member.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' });
    expect(response.status).toBe(409);
  });

  it('resumes, records the pause in history, and restores access', async () => {
    const response = await member.client.post(`${path}/resume`);
    expect(response.status).toBe(200);
    expect(response.body.data.membership.status).toBe('active');
    expect(response.body.data.membership.freeze).toBeUndefined();
    expect(response.body.data.membership.freezeHistory).toHaveLength(1);
    expect((await admin.post(`${path}/check-in`, {})).status).toBe(200);
  });

  it('rejects a resume when there is no pause', async () => {
    expect((await member.client.post(`${path}/resume`)).status).toBe(409);
  });

  it('schedules a future pause without changing current status', async () => {
    const startDate = addDays(todayUtc(), 5);
    const response = await admin.post(`${path}/freeze`, { startDate, endDate: addDays(startDate, 14), reason: 'medical' });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data.membership.status).toBe('active');
    expect((await member.client.post(`${path}/resume`)).status).toBe(200);
  });
});

describe('scheduled plan changes', () => {
  let member: EnrolledMember;
  let path: string;
  let endDate: string;

  beforeAll(async () => {
    member = await activeMember(server, admin, { planId: 'Gold' });
    path = `/api/members/${member.memberId}`;
    endDate = (await member.client.get(path)).body.data.membership.endDate;
  });

  it('rejects an upgrade that is not above the current tier', async () => {
    expect((await member.client.post(`${path}/upgrade`, { tier: 'Silver' })).status).toBe(400);
    expect((await member.client.post(`${path}/upgrade`, { tier: 'Gold' })).status).toBe(400);
    expect((await member.client.post(`${path}/upgrade`, { tier: 'Diamond' })).status).toBe(400);
  });

  it('schedules an upgrade for the day after the current term without changing the tier now', async () => {
    const response = await member.client.post(`${path}/upgrade`, { tier: 'Platinum' });
    expect(response.status).toBe(200);
    expect(response.body.data.membership.tier).toBe('Gold');
    expect(response.body.data.membership.pendingPlanChange).toMatchObject({ tier: 'Platinum', effectiveDate: addDays(endDate, 1) });
  });

  it('rejects another change while one is scheduled', async () => {
    expect((await member.client.post(`${path}/downgrade`, { tier: 'Basic' })).status).toBe(409);
    expect((await member.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' })).status).toBe(409);
  });

  it('cancels the scheduled change', async () => {
    const response = await member.client.post(`${path}/cancel-plan-change`);
    expect(response.status).toBe(200);
    expect(response.body.data.membership.pendingPlanChange).toBeUndefined();
    expect((await member.client.post(`${path}/cancel-plan-change`)).status).toBe(409);
  });

  it('schedules a downgrade, which also records the pending lower tier', async () => {
    expect((await member.client.post(`${path}/downgrade`, { tier: 'VIP' })).status).toBe(400);
    const response = await member.client.post(`${path}/downgrade`, { tier: 'Silver' });
    expect(response.status).toBe(200);
    expect(response.body.data.membership.tier).toBe('Gold');
    expect(response.body.data.membership.pendingDowngradeTier).toBe('Silver');
    expect(response.body.data.membership.pendingPlanChange).toMatchObject({ tier: 'Silver', effectiveDate: addDays(endDate, 1) });
    expect((await member.client.post(`${path}/cancel-plan-change`)).status).toBe(200);
  });
});

describe('cancellation and retention offers', () => {
  it('requires a reason and a retention-offer decision', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}/cancel`;
    expect((await member.client.post(path, { retentionOffer: 'declined' })).status).toBe(400);
    expect((await member.client.post(path, { reason: 'price' })).status).toBe(400);
  });

  it('records an end-of-term cancellation when the offer is declined; access continues until then', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    const endDate = (await member.client.get(path)).body.data.membership.endDate;

    const response = await member.client.post(`${path}/cancel`, { reason: 'relocation', retentionOffer: 'declined' });
    expect(response.status).toBe(200);
    const { membership } = response.body.data;
    expect(membership.status).toBe('active');
    expect(membership.autoRenew).toBe(false);
    expect(membership.cancellation).toMatchObject({ status: 'requested', reason: 'relocation', effectiveDate: endDate });
    expect(membership.retentionHistory).toEqual([expect.objectContaining({ reason: 'relocation', offer: 'declined', accepted: false })]);

    expect((await admin.post(`${path}/check-in`, {})).status).toBe(200);
    expect((await member.client.post(`${path}/upgrade`, { tier: 'VIP' })).status).toBe(409);
    expect((await member.client.post(`${path}/cancel`, { reason: 'price', retentionOffer: 'declined' })).status).toBe(409);
  });

  it('accepting the pause offer pauses the membership for 30 days instead of cancelling', async () => {
    const member = await activeMember(server, admin);
    const response = await member.client.post(`/api/members/${member.memberId}/cancel`, { reason: 'injury', retentionOffer: 'pause' });
    expect(response.status).toBe(200);
    const { membership } = response.body.data;
    expect(membership.status).toBe('frozen');
    expect(membership.freeze).toEqual({ startDate: todayUtc(), endDate: addDays(todayUtc(), 30), reason: 'retention' });
    expect(membership.cancellation).toBeUndefined();
  });

  it('accepting the downgrade offer schedules a lower tier instead of cancelling', async () => {
    const member = await activeMember(server, admin, { planId: 'Platinum' });
    const path = `/api/members/${member.memberId}/cancel`;
    expect((await member.client.post(path, { reason: 'price', retentionOffer: 'downgrade', offerTier: 'VIP' })).status).toBe(409);
    const response = await member.client.post(path, { reason: 'price', retentionOffer: 'downgrade', offerTier: 'Basic' });
    expect(response.status).toBe(200);
    expect(response.body.data.membership.pendingDowngradeTier).toBe('Basic');
    expect(response.body.data.membership.cancellation).toBeUndefined();
  });
});

describe('lifecycle authorization and preconditions', () => {
  it('does not let a member change another member’s membership', async () => {
    const owner = await activeMember(server, admin);
    const other = await activeMember(server, admin);
    const path = `/api/members/${owner.memberId}`;
    expect((await other.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' })).status).toBe(403);
    expect((await other.client.post(`${path}/upgrade`, { tier: 'VIP' })).status).toBe(403);
    expect((await other.client.post(`${path}/cancel`, { reason: 'price', retentionOffer: 'declined' })).status).toBe(403);
  });

  it('rejects lifecycle changes on a pending (unpaid) membership', async () => {
    const pending = await enrollMember(server);
    const path = `/api/members/${pending.memberId}`;
    expect((await pending.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' })).status).toBe(409);
    expect((await pending.client.post(`${path}/upgrade`, { tier: 'VIP' })).status).toBe(409);
    expect((await pending.client.post(`${path}/cancel`, { reason: 'price', retentionOffer: 'declined' })).status).toBe(409);
  });

  it('returns 404 for an unknown member', async () => {
    expect((await admin.post('/api/members/MEM-NOPE/upgrade', { tier: 'VIP' })).status).toBe(404);
  });
});
