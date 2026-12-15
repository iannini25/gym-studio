import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

// Orientation times are compared with the server's local clock, not UTC.
function localDate(daysFromNow: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

let server: TestServer;
let admin: ApiClient;
let staff: ApiClient;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
  staff = (await createStaff(server, admin)).client;
});

afterAll(async () => {
  await server?.stop();
});

describe('member orientation requests', () => {
  let member: EnrolledMember;
  let requestId: string;

  beforeAll(async () => {
    member = await activeMember(server, admin);
  });

  it.each([
    ['an invalid date', { preferredDate: '2026-02-30', preferredTime: '10:00' }],
    ['a missing time', { preferredDate: localDate(3) }],
    ['a badly formatted time', { preferredDate: localDate(3), preferredTime: '25:00' }],
    ['a past date', { preferredDate: localDate(-1), preferredTime: '10:00' }],
    ['an earlier time today', { preferredDate: localDate(0), preferredTime: '00:00' }],
    ['notes longer than 300 characters', { preferredDate: localDate(3), preferredTime: '10:00', notes: 'x'.repeat(301) }],
    ['notes that are not text', { preferredDate: localDate(3), preferredTime: '10:00', notes: 42 }]
  ])('rejects %s with 400', async (_label, body) => {
    const response = await member.client.post('/api/orientations', body);
    expect(response.status, response.text).toBe(400);
  });

  it('creates a pending request with trimmed notes', async () => {
    const response = await member.client.post('/api/orientations', { preferredDate: localDate(3), preferredTime: '10:30', notes: '  Knee injury  ' });
    expect(response.status, response.text).toBe(201);
    expect(response.body.data).toMatchObject({ memberId: member.memberId, preferredTime: '10:30', notes: 'Knee injury', status: 'pending' });
    requestId = response.body.data.id;
  });

  it('allows only one pending request at a time', async () => {
    expect((await member.client.post('/api/orientations', { preferredDate: localDate(4), preferredTime: '09:00' })).status).toBe(409);
  });

  it('does not let another member cancel the request', async () => {
    const other = await activeMember(server, admin);
    expect((await other.client.delete(`/api/orientations/${requestId}`)).status).toBe(404);
  });

  it('lets the member cancel a pending request, once', async () => {
    const response = await member.client.delete(`/api/orientations/${requestId}`);
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('cancelled');
    expect((await member.client.delete(`/api/orientations/${requestId}`)).status).toBe(404);
  });

  it('lists the member’s own requests, newest first, and accepts a request later today', async () => {
    const now = new Date();
    // A time later today, unless it is too close to midnight to have one.
    const lateToday = now.getHours() < 23 || now.getMinutes() < 58
      ? { preferredDate: localDate(0), preferredTime: '23:59' }
      : { preferredDate: localDate(1), preferredTime: '09:00' };
    const created = await member.client.post('/api/orientations', { ...lateToday });
    expect(created.status, created.text).toBe(201);
    expect(created.body.data.notes).toBe('');

    const mine = await member.client.get('/api/orientations/me');
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((request: { id: string }) => request.id)).toEqual([created.body.data.id, requestId]);
  });

  it('accepts only one of several simultaneous requests', async () => {
    const racer = await activeMember(server, admin);
    const results = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      racer.client.post('/api/orientations', { preferredDate: localDate(5), preferredTime: `1${index}:00` })
    ));
    expect(results.map((result) => result.status).sort()).toEqual([201, 409, 409, 409]);
  });
});

describe('staff review of orientation requests', () => {
  it('lists pending requests first, then confirms or declines them', async () => {
    const first = await activeMember(server, admin);
    const second = await activeMember(server, admin);
    const a = (await first.client.post('/api/orientations', { preferredDate: localDate(6), preferredTime: '08:00' })).body.data;
    const b = (await second.client.post('/api/orientations', { preferredDate: localDate(6), preferredTime: '09:00' })).body.data;

    expect((await staff.patch(`/api/orientations/${a.id}/status`, { status: 'maybe' })).status).toBe(400);

    const confirmed = await staff.patch(`/api/orientations/${a.id}/status`, { status: 'confirmed' });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toMatchObject({ status: 'confirmed' });
    expect(confirmed.body.data.confirmedAt).toBeTruthy();
    expect(confirmed.body.data.confirmedBy).toBeTruthy();
    expect((await staff.patch(`/api/orientations/${a.id}/status`, { status: 'declined' })).status).toBe(404);

    const declined = await admin.patch(`/api/orientations/${b.id}/status`, { status: 'declined' });
    expect(declined.status).toBe(200);
    expect(declined.body.data.confirmedAt).toBeUndefined();

    const third = await activeMember(server, admin);
    const pending = (await third.client.post('/api/orientations', { preferredDate: localDate(7), preferredTime: '08:00' })).body.data;
    const list = await staff.get('/api/orientations');
    expect(list.status).toBe(200);
    expect(list.body.data[0].id).toBe(pending.id);
    expect(list.body.data.some((request: { status: string }) => request.status !== 'pending')).toBe(true);

    expect((await third.client.get(`/api/orientations/${pending.id}`)).status).toBe(404);
  });

  it('keeps members and staff on their own endpoints', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.get('/api/orientations')).status).toBe(403);
    expect((await member.client.patch('/api/orientations/x/status', { status: 'confirmed' })).status).toBe(403);
    expect((await staff.get('/api/orientations/me')).status).toBe(403);
    expect((await staff.post('/api/orientations', { preferredDate: localDate(3), preferredTime: '10:00' })).status).toBe(403);
  });
});
