import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, enrollMember, MEMBER_PASSWORD, signInAdmin, todayUtc } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

// Seeded members used here have no login or enrollment record. MEM-1002's term ended on 2026-10-18,
// so it reads as expired from that date on.
const SEEDED_EXPIRED = 'MEM-1002';

let server: TestServer;
let admin: ApiClient;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
});

afterAll(async () => {
  await server?.stop();
});

describe('member directory', () => {
  it('reconciles lifecycle state when listing and reading members', async () => {
    const list = await admin.get('/api/members');
    expect(list.status).toBe(200);
    const expired = list.body.data.find((member: { id: string }) => member.id === SEEDED_EXPIRED);
    expect(expired.membership.status).toBe('expired');
    expect((await admin.get(`/api/members/${SEEDED_EXPIRED}`)).body.data.membership.status).toBe('expired');
  });

  it('filters by tier, status, and payment, and treats ALL as no filter', async () => {
    const all = (await admin.get('/api/members')).body.count;
    expect((await admin.get('/api/members?tier=ALL&status=ALL&payment=ALL')).body.count).toBe(all);
    const gold = (await admin.get('/api/members?tier=Gold')).body.data;
    expect(gold.every((member: any) => member.membership.tier === 'Gold')).toBe(true);
    const expired = (await admin.get('/api/members?status=expired')).body.data;
    expect(expired.map((member: any) => member.id)).toContain(SEEDED_EXPIRED);
    const pending = await enrollMember(server);
    const unpaid = (await admin.get('/api/members?payment=pending')).body.data;
    expect(unpaid.map((member: any) => member.id)).toContain(pending.memberId);
  });

  it('searches by name, email, phone, and ID, ignoring blank searches', async () => {
    const member = await activeMember(server, admin, { name: 'Searchable Person', signerName: 'Searchable Person', phone: '5559876543' });
    const all = (await admin.get('/api/members')).body.count;
    for (const query of ['searchable', member.email.toUpperCase(), '5559876543', member.memberId.toLowerCase()]) {
      const found = await admin.get(`/api/members?search=${encodeURIComponent(query)}`);
      expect(found.body.data.map((item: any) => item.id), query).toEqual([member.memberId]);
    }
    expect((await admin.get('/api/members?search=%20%20')).body.count).toBe(all);
  });

  it('lets franchise owners read the directory', async () => {
    const owner = await createStaff(server, admin, 'franchise-owner');
    expect((await owner.client.get('/api/members')).status).toBe(200);
  });

  it('returns 404 for unknown members across the member routes', async () => {
    const unknown = '/api/members/MEM-NOPE';
    expect((await admin.get(unknown)).status).toBe(404);
    expect((await admin.put(unknown, { name: 'x' })).status).toBe(404);
    expect((await admin.delete(unknown)).status).toBe(404);
    expect((await admin.post(`${unknown}/activate`, { offlinePaymentConfirmed: true })).status).toBe(404);
    expect((await admin.post(`${unknown}/renew`, { offlinePaymentConfirmed: true, months: 1 })).status).toBe(404);
    expect((await admin.post(`${unknown}/check-in`, {})).status).toBe(404);
    expect((await admin.patch(`${unknown}/duplicate-review`, { status: 'reviewed' })).status).toBe(404);
    for (const action of ['freeze', 'resume', 'downgrade', 'cancel-plan-change', 'cancel']) {
      expect((await admin.post(`${unknown}/${action}`, { tier: 'Basic' })).status, action).toBe(404);
    }
  });
});

describe('editing members', () => {
  it('lets staff edit profile fields and merges the emergency contact', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    const first = await admin.put(path, { name: 'Renamed Member', emergencyContact: { name: 'Pat', phone: '5551', relation: 'Partner' } });
    expect(first.status).toBe(200);
    expect(first.body.data.name).toBe('Renamed Member');
    const second = await admin.put(path, { emergencyContact: { phone: '5552' }, email: member.email });
    expect(second.status).toBe(200);
    expect(second.body.data.emergencyContact).toEqual({ name: 'Pat', phone: '5552', relation: 'Partner' });
  });

  it('refuses an email change from the profile editor', async () => {
    const member = await activeMember(server, admin);
    expect((await admin.put(`/api/members/${member.memberId}`, { email: 'changed@suite.test' })).status).toBe(409);
  });

  it('refuses membership changes that would need payment, but allows other membership fields', async () => {
    const member = await activeMember(server, admin);
    const pending = await enrollMember(server);
    const path = `/api/members/${member.memberId}`;
    const current = (await admin.get(path)).body.data.membership;
    const blocked = [
      { tier: 'VIP' },
      { pricePerMonth: 1 },
      { endDate: addDays(current.endDate, 30) }
    ];
    for (const membership of blocked) {
      expect((await admin.put(path, { membership })).status, JSON.stringify(membership)).toBe(409);
    }
    expect((await admin.put(`/api/members/${pending.memberId}`, { membership: { paymentStatus: 'paid' } })).status).toBe(409);
    expect((await admin.put(`/api/members/${pending.memberId}`, { membership: { status: 'active' } })).status).toBe(409);

    const allowed = await admin.put(path, { membership: { notes: 'Front desk note', tier: current.tier, pricePerMonth: current.pricePerMonth, endDate: current.endDate, status: 'active', paymentStatus: 'paid' } });
    expect(allowed.status, allowed.text).toBe(200);
    expect(allowed.body.data.membership).toMatchObject({ notes: 'Front desk note', autoRenew: false });
  });

  it('lets a member update only their phone and emergency contact', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    const ok = await member.client.put(path, { phone: '  5554443333 ', emergencyContact: { name: 'Sam' } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.phone).toBe('5554443333');
    expect(ok.body.data.emergencyContact.name).toBe('Sam');

    const keep = await member.client.put(path, { phone: 12345 });
    expect(keep.body.data.phone).toBe('5554443333');

    expect((await member.client.put(path, { name: 'Self Rename' })).status).toBe(403);
    const other = await activeMember(server, admin);
    expect((await other.client.put(path, { phone: '5550000000' })).status).toBe(403);
  });
});

describe('duplicate review', () => {
  it('validates the status and updates members with or without an enrollment record', async () => {
    const member = await activeMember(server, admin);
    expect((await admin.patch(`/api/members/${member.memberId}/duplicate-review`, { status: 'maybe' })).status).toBe(400);
    const flagged = await admin.patch(`/api/members/${member.memberId}/duplicate-review`, { status: 'review_required' });
    expect(flagged.status).toBe(200);
    expect(flagged.body.data.duplicateReview).toMatchObject({ status: 'review_required', candidateMemberIds: [] });

    const seeded = await admin.patch('/api/members/MEM-1003/duplicate-review', { status: 'reviewed' });
    expect(seeded.status).toBe(200);
    expect(seeded.body.data.duplicateReview).toMatchObject({ status: 'reviewed', candidateMemberIds: [] });
  });
});

describe('activation, renewal, and check-in of existing records', () => {
  it('re-activates an expired record for one month from today', async () => {
    const response = await admin.post(`/api/members/${SEEDED_EXPIRED}/activate`, { offlinePaymentConfirmed: true });
    expect(response.status, response.text).toBe(200);
    const expectedEnd = (await admin.get(`/api/members/${SEEDED_EXPIRED}`)).body.data.membership.endDate;
    expect(expectedEnd > todayUtc()).toBe(true);
  });

  it('renews from today when the term has ended, and needs the payment confirmation', async () => {
    // MEM-1004's seeded term ended on 2026-09-01.
    expect((await admin.post('/api/members/MEM-1004/renew', { months: 1 })).status).toBe(400);
    const renewed = await admin.post('/api/members/MEM-1004/renew', { offlinePaymentConfirmed: true, months: 1 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewed.body.data.membership).toMatchObject({ status: 'active', paymentStatus: 'paid' });
    expect(renewed.body.data.membership.endDate > todayUtc()).toBe(true);
    expect(renewed.body.data.membership.endDate <= addDays(todayUtc(), 31)).toBe(true);
  });

  it('records the activity given at check-in', async () => {
    const member = await activeMember(server, admin);
    const response = await admin.post(`/api/members/${member.memberId}/check-in`, { activity: 'Pool' });
    expect(response.status).toBe(200);
    expect(response.body.data.recentVisits[0].activity).toBe('Pool');
  });
});

describe('deleting members', () => {
  it('removes the member, their orientation requests and bookings, and disables their login', async () => {
    const member = await activeMember(server, admin);
    const before = (await new ApiClient(server.baseUrl).get('/api/classes')).body.data.find((cls: any) => cls.id === 'CLS-3').spotsLeft;
    expect((await member.client.post('/api/classes/CLS-3/book')).status).toBe(200);
    const preferredDate = addDays(todayUtc(), 10);
    expect((await member.client.post('/api/orientations', { preferredDate, preferredTime: '10:00' })).status).toBe(201);

    const removed = await admin.delete(`/api/members/${member.memberId}`);
    expect(removed.status).toBe(200);

    expect((await admin.get(`/api/members/${member.memberId}`)).status).toBe(404);
    expect((await member.client.get('/api/auth/me')).status).toBe(401);
    expect((await new ApiClient(server.baseUrl).login(member.email, MEMBER_PASSWORD)).status).toBe(401);
    const after = (await new ApiClient(server.baseUrl).get('/api/classes')).body.data.find((cls: any) => cls.id === 'CLS-3').spotsLeft;
    expect(after).toBe(before);
    expect((await admin.get('/api/orientations')).body.data.some((request: any) => request.memberId === member.memberId)).toBe(false);
  });

  it('deletes a member who has no login', async () => {
    expect((await admin.delete('/api/members/MEM-1006')).status).toBe(200);
  });

  it('is admin-only', async () => {
    const staff = await createStaff(server, admin);
    expect((await staff.client.delete('/api/members/MEM-1005')).status).toBe(403);
  });
});

describe('lifecycle edge cases', () => {
  it('defaults the pause start to today and validates date formats', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    expect((await member.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: '2026/12/31', reason: 'travel' })).status).toBe(400);
    expect((await member.client.post(`${path}/freeze`, { startDate: '2026-13-01', endDate: addDays(todayUtc(), 20), reason: 'travel' })).status).toBe(400);
    const paused = await member.client.post(`${path}/freeze`, { endDate: addDays(todayUtc(), 20), reason: 'other' });
    expect(paused.status).toBe(200);
    expect(paused.body.data.membership.freeze.startDate).toBe(todayUtc());
  });

  it('enforces the 90-day annual pause allowance, including for the retention pause offer', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    const year = todayUtc().slice(0, 4);
    const history = [{ startDate: `${year}-01-01`, endDate: `${year}-03-22`, reason: 'medical' }];
    expect((await admin.put(path, { membership: { freezeHistory: history } })).status).toBe(200);

    const tooLong = await member.client.post(`${path}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toMatch(/90 days per calendar year/);

    const offer = await member.client.post(`${path}/cancel`, { reason: 'price', retentionOffer: 'pause' });
    expect(offer.status).toBe(409);
    expect(offer.body.error).toMatch(/annual pause allowance/);
  });

  it('offers no retention pause while a pause is scheduled, but lets a paused member cancel', async () => {
    const member = await activeMember(server, admin);
    const path = `/api/members/${member.memberId}`;
    const startDate = addDays(todayUtc(), 3);
    expect((await member.client.post(`${path}/freeze`, { startDate, endDate: addDays(startDate, 15), reason: 'travel' })).status).toBe(200);
    expect((await member.client.post(`${path}/cancel`, { reason: 'price', retentionOffer: 'pause' })).status).toBe(409);

    const frozen = await activeMember(server, admin);
    const frozenPath = `/api/members/${frozen.memberId}`;
    await frozen.client.post(`${frozenPath}/freeze`, { startDate: todayUtc(), endDate: addDays(todayUtc(), 20), reason: 'travel' });
    const cancelled = await frozen.client.post(`${frozenPath}/cancel`, { reason: 'other', retentionOffer: 'declined' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.membership.cancellation.status).toBe('requested');
  });

  it('validates downgrades and protects other members’ plan changes', async () => {
    const member = await activeMember(server, admin, { planId: 'Gold' });
    const other = await activeMember(server, admin);
    const pending = await enrollMember(server, { planId: 'Gold' });
    const path = `/api/members/${member.memberId}`;

    expect((await member.client.post(`${path}/downgrade`, {})).status).toBe(400);
    expect((await pending.client.post(`/api/members/${pending.memberId}/downgrade`, { tier: 'Basic' })).status).toBe(409);
    expect((await other.client.post(`${path}/downgrade`, { tier: 'Basic' })).status).toBe(403);
    expect((await other.client.post(`${path}/cancel-plan-change`)).status).toBe(403);
    expect((await other.client.post(`${path}/resume`)).status).toBe(403);

    expect((await member.client.post(`${path}/downgrade`, { tier: 'Silver' })).status).toBe(200);
    expect((await member.client.post(`${path}/upgrade`, { tier: 'VIP' })).status).toBe(409);

    await member.client.post(`${path}/cancel-plan-change`);
    const startDate = addDays(todayUtc(), 2);
    await member.client.post(`${path}/freeze`, { startDate, endDate: addDays(startDate, 14), reason: 'travel' });
    expect((await member.client.post(`${path}/downgrade`, { tier: 'Basic' })).status).toBe(409);
  });
});
