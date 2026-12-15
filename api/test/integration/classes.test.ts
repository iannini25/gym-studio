import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollMember, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

// Seed data: CLS-2 has capacity 12 with 2 spots left; CLS-3 has 8 spots left.
const SMALL_CLASS = 'CLS-2';
const OPEN_CLASS = 'CLS-3';

let server: TestServer;
let admin: ApiClient;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
});

afterAll(async () => {
  await server?.stop();
});

async function spotsLeft(classId: string): Promise<number> {
  const response = await new ApiClient(server.baseUrl).get('/api/classes');
  return response.body.data.find((cls: { id: string }) => cls.id === classId).spotsLeft;
}

describe('class catalog', () => {
  it('lists the seeded classes publicly and filters by category', async () => {
    const client = new ApiClient(server.baseUrl);
    const all = await client.get('/api/classes');
    expect(all.status).toBe(200);
    expect(all.body.count).toBe(5);
    const category = all.body.data[0].category;
    const filtered = await client.get(`/api/classes?category=${encodeURIComponent(category)}`);
    expect(filtered.body.data.every((cls: { category: string }) => cls.category === category)).toBe(true);
  });
});

describe('booking rules', () => {
  it('requires an active, paid membership', async () => {
    const pending = await enrollMember(server);
    expect((await pending.client.post(`/api/classes/${OPEN_CLASS}/book`)).status).toBe(403);
  });

  it('only members can book', async () => {
    expect((await admin.post(`/api/classes/${OPEN_CLASS}/book`)).status).toBe(403);
    const staff = await createStaff(server, admin);
    expect((await staff.client.post(`/api/classes/${OPEN_CLASS}/book`)).status).toBe(403);
  });

  it('requires physician clearance for high-intensity classes when the health screening was flagged', async () => {
    const flagged = await activeMember(server, admin, {
      parqResponses: { heartCondition: true, chestPain: false, medicalAdvice: false, boneOrJointCondition: false }
    });
    expect((await flagged.client.post(`/api/classes/${SMALL_CLASS}/book`)).status).toBe(403);
    expect((await flagged.client.post(`/api/classes/${OPEN_CLASS}/book`)).status).toBe(200);
  });

  it('returns 404 for an unknown class', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.post('/api/classes/CLS-NOPE/book')).status).toBe(404);
  });
});

describe('capacity, waitlist, and promotion', () => {
  let first: EnrolledMember;
  let second: EnrolledMember;
  let third: EnrolledMember;
  let fourth: EnrolledMember;

  beforeAll(async () => {
    [first, second, third, fourth] = await Promise.all([
      activeMember(server, admin),
      activeMember(server, admin),
      activeMember(server, admin),
      activeMember(server, admin)
    ]);
  });

  it('books spots and decrements capacity', async () => {
    expect(await spotsLeft(SMALL_CLASS)).toBe(2);
    const booked = await first.client.post(`/api/classes/${SMALL_CLASS}/book`);
    expect(booked.status).toBe(200);
    expect(booked.body.data.class.spotsLeft).toBe(1);
    expect((await first.client.get('/api/classes/bookings/me')).body.data).toEqual([SMALL_CLASS]);
  });

  it('rejects a double booking without using another spot', async () => {
    expect((await first.client.post(`/api/classes/${SMALL_CLASS}/book`)).status).toBe(409);
    expect(await spotsLeft(SMALL_CLASS)).toBe(1);
  });

  it('does not oversell the last spot when bookings race', async () => {
    const results = await Promise.all([
      second.client.post(`/api/classes/${SMALL_CLASS}/book`),
      third.client.post(`/api/classes/${SMALL_CLASS}/book`)
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await spotsLeft(SMALL_CLASS)).toBe(0);
    // Keep the scenario deterministic: make sure `second` holds the spot and `third` does not.
    if (results[0].status !== 200) {
      [second, third] = [third, second];
    }
  });

  it('refuses the waitlist while a class still has open spots', async () => {
    expect((await fourth.client.post(`/api/classes/${OPEN_CLASS}/waitlist`)).status).toBe(409);
  });

  it('adds members to the waitlist in order once the class is full', async () => {
    const joined = await third.client.post(`/api/classes/${SMALL_CLASS}/waitlist`);
    expect(joined.status).toBe(200);
    expect(joined.body.data.position).toBe(1);
    const next = await fourth.client.post(`/api/classes/${SMALL_CLASS}/waitlist`);
    expect(next.body.data.position).toBe(2);

    expect((await third.client.post(`/api/classes/${SMALL_CLASS}/waitlist`)).status).toBe(409);
    expect((await first.client.post(`/api/classes/${SMALL_CLASS}/waitlist`)).status).toBe(409);
    expect((await third.client.get('/api/classes/waitlist/me')).body.data).toEqual([SMALL_CLASS]);
  });

  it('shows staff the waitlist in order with member names', async () => {
    const staff = await createStaff(server, admin);
    const response = await staff.client.get(`/api/classes/${SMALL_CLASS}/waitlist`);
    expect(response.status).toBe(200);
    expect(response.body.data.map((entry: { memberId: string }) => entry.memberId)).toEqual([third.memberId, fourth.memberId]);
    expect(response.body.data[0].memberName).toMatch(/^Suite Member /);
  });

  it('promotes the first waitlisted member when a booking is cancelled', async () => {
    const cancelled = await first.client.post(`/api/classes/${SMALL_CLASS}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.promotedMemberId).toBe(third.memberId);
    expect(await spotsLeft(SMALL_CLASS)).toBe(0);

    expect((await third.client.get('/api/classes/bookings/me')).body.data).toEqual([SMALL_CLASS]);
    expect((await third.client.get('/api/classes/waitlist/me')).body.data).toEqual([]);
    expect((await first.client.get('/api/classes/bookings/me')).body.data).toEqual([]);

    const waitlist = await admin.get(`/api/classes/${SMALL_CLASS}/waitlist`);
    expect(waitlist.body.data).toEqual([expect.objectContaining({ memberId: fourth.memberId, position: 1 })]);
  });

  it('rejects cancelling a booking that does not exist', async () => {
    expect((await first.client.post(`/api/classes/${SMALL_CLASS}/cancel`)).status).toBe(404);
  });

  it('lets a member leave the waitlist', async () => {
    expect((await fourth.client.delete(`/api/classes/${SMALL_CLASS}/waitlist`)).status).toBe(200);
    expect((await fourth.client.get('/api/classes/waitlist/me')).body.data).toEqual([]);
    expect((await admin.get(`/api/classes/${SMALL_CLASS}/waitlist`)).body.data).toEqual([]);
  });

  // KNOWN DEFECTS (found by this suite, recorded in PROGRESS.md). Waitlist rows keep their unique
  // `waitlistKey` after they are cancelled or promoted, and both routes look the key up regardless of
  // status. `it.fails` passes while the defect exists; when it is fixed, turn these into plain `it`.
  it.fails('KNOWN DEFECT: leaving a waitlist you already left should return 404', async () => {
    expect((await fourth.client.delete(`/api/classes/${SMALL_CLASS}/waitlist`)).status).toBe(404);
  });

  it.fails('KNOWN DEFECT: a member who left a waitlist should be able to rejoin it', async () => {
    const rejoin = await fourth.client.post(`/api/classes/${SMALL_CLASS}/waitlist`);
    expect(rejoin.status, rejoin.text).toBe(200);
    await fourth.client.delete(`/api/classes/${SMALL_CLASS}/waitlist`);
  });

  it('frees the spot without promotion when the waitlist is empty', async () => {
    const cancelled = await second.client.post(`/api/classes/${SMALL_CLASS}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.promotedMemberId).toBeNull();
    expect(await spotsLeft(SMALL_CLASS)).toBe(1);
  });
});
