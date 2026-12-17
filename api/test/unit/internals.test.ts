// States and inputs no public API call can produce: accounts without a membership, profiles deleted
// behind live logins, forged-but-signed access passes, waitlist entries for deleted members, requests
// with no body at all (what Express 5 sends), races, and clock-dependent behavior. The in-process
// server shares its repositories with the test, so the test can create these states directly.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { createMemberAccount, hashPassword, requireRoles, verifyPassword } from '../../src/auth.js';
import accessRouter from '../../src/routes/access.js';
import authRouter from '../../src/routes/auth.js';
import enrollmentsRouter from '../../src/routes/enrollments.js';
import facilityRouter from '../../src/routes/facility.js';
import membersRouter from '../../src/routes/members.js';
import orientationsRouter from '../../src/routes/orientations.js';
import { ApiClient, signIn } from '../helpers/client.js';
import { activeMember, createStaff, setLicense, signInAdmin, todayUtc, addDays, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import type { Member } from '../../src/types.js';

const PASSWORD = 'suite-internal-password-1';

let server: InProcessServer;
let repos: Repositories;
let ctx: InProcessServer['ctx'];
let admin: ApiClient;
let staff: ApiClient;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  ({ repos, ctx } = server);
  admin = await signInAdmin(server);
  staff = (await createStaff(server, admin)).client;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  silenceConsole();
});

/** Inserts a member-role login directly, optionally without a linked membership. */
async function memberLogin(memberId: string | null): Promise<ApiClient> {
  const email = uniqueEmail('internal');
  await repos.users.insert(ctx, {
    id: `USR-${randomBytes(8).toString('hex')}`,
    email,
    passwordHash: await hashPassword(PASSWORD),
    role: 'member',
    memberId,
    studioId: 'apex-main',
    createdAt: new Date().toISOString(),
    active: true
  });
  return signIn(server.baseUrl, email, PASSWORD);
}

describe('password hashing', () => {
  it('rejects passwords outside 12-128 characters', async () => {
    await expect(hashPassword('short')).rejects.toThrow('Password must be between 12 and 128 characters');
    await expect(hashPassword('x'.repeat(129))).rejects.toThrow('Password must be between 12 and 128 characters');
  });

  it('treats malformed stored hashes as a failed match', async () => {
    expect(await verifyPassword(PASSWORD, 'no-separator')).toBe(false);
    expect(await verifyPassword(PASSWORD, `zz:${'0'.repeat(128)}`)).toBe(false);
    expect(await verifyPassword(PASSWORD, `${'0'.repeat(32)}:abc`)).toBe(false);
    expect(await verifyPassword(PASSWORD, await hashPassword(PASSWORD))).toBe(true);
  });

  it('surfaces a key-derivation failure', async () => {
    vi.spyOn(crypto, 'scrypt').mockImplementation(((...args: unknown[]) => {
      (args[args.length - 1] as (error: Error) => void)(new Error('scrypt failed'));
    }) as typeof crypto.scrypt);
    syncBuiltinESMExports();
    try {
      await expect(hashPassword(PASSWORD)).rejects.toThrow('scrypt failed');
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    }
  });

  it('refuses to create a second member account for the same email', async () => {
    const email = uniqueEmail('dup');
    await createMemberAccount(ctx, repos.users, email, PASSWORD, 'MEM-A');
    await expect(createMemberAccount(ctx, repos.users, email.toUpperCase(), PASSWORD, 'MEM-B')).rejects.toThrow('An account already exists for this email address');
  });
});

describe('session middleware', () => {
  function sessionClient(token: string): ApiClient {
    const client = new ApiClient(server.baseUrl);
    client.sessionCookie = token;
    return client;
  }

  it('removes an expired session and clears the cookie', async () => {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const me = (await admin.get('/api/auth/me')).body.data.user;
    await repos.sessions.insert(ctx, { tokenHash, csrfToken: 'x', userId: me.id, expiresAt: new Date(Date.now() - 1000).toISOString() });
    const client = sessionClient(token);
    const response = await client.get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Session expired; sign in again');
    expect(client.sessionCookie).toBeNull();
    expect(await repos.sessions.findByTokenHash(ctx, tokenHash)).toBeNull();
  });

  it('rejects a session whose account no longer exists', async () => {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await repos.sessions.insert(ctx, { tokenHash, csrfToken: 'x', userId: 'USR-GONE', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const response = await sessionClient(token).get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Account is unavailable');
    expect(await repos.sessions.findByTokenHash(ctx, tokenHash)).toBeNull();
  });

  it('requireRoles answers 401 when no user was authenticated first', () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    requireRoles('admin')({} as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('member logins without a usable membership', () => {
  it('refuses member-only actions for a login with no linked membership', async () => {
    const client = await memberLogin(null);
    expect((await client.get('/api/access/pass')).status).toBe(403);
    expect((await client.post('/api/classes/CLS-3/book')).status).toBe(403);
    expect((await client.post('/api/classes/CLS-3/cancel')).status).toBe(403);
    expect((await client.post('/api/classes/CLS-3/waitlist')).status).toBe(403);
    expect((await client.delete('/api/classes/CLS-3/waitlist')).status).toBe(403);
    expect((await client.get('/api/orientations/me')).status).toBe(403);
    expect((await client.post('/api/orientations', { preferredDate: '2099-01-01', preferredTime: '10:00' })).status).toBe(403);
    expect((await client.delete('/api/orientations/x')).status).toBe(403);
  });

  it('answers 404 for an orientation request when the member profile is gone', async () => {
    const client = await memberLogin('MEM-DELETED');
    const response = await client.post('/api/orientations', { preferredDate: '2099-01-01', preferredTime: '10:00' });
    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Member profile was not found');
  });
});

describe('access pass verification internals', () => {
  let member: EnrolledMember;
  let secret: Buffer;

  function sign(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${encoded}.${createHmac('sha256', secret).update(encoded).digest('base64url')}`;
  }

  beforeAll(async () => {
    member = await activeMember(server, admin);
    await member.client.get('/api/access/pass');
    secret = Buffer.from((await repos.settings.getAccessPassKey(ctx))!, 'hex');
  });

  it.each([
    ['another studio', { studioId: 'other-studio' }],
    ['an expired pass', { expiresAt: Date.now() - 1000 }],
    ['an expiry too far in the future', { expiresAt: Date.now() + 120_000 }],
    ['a non-string member ID', { memberId: 42 }],
    ['a missing nonce', { nonce: undefined }],
    ['a non-numeric expiry', { expiresAt: 'soon' }]
  ])('rejects a correctly signed pass for %s', async (_label, overrides) => {
    const token = sign({ memberId: member.memberId, studioId: 'apex-main', expiresAt: Date.now() + 20_000, nonce: 'n', ...overrides });
    const response = await staff.post('/api/access/verify', { token });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Access pass is expired or belongs to another studio');
  });

  it('rejects a signed pass for a member who no longer exists', async () => {
    const token = sign({ memberId: 'MEM-GONE', studioId: 'apex-main', expiresAt: Date.now() + 20_000, nonce: 'n' });
    expect((await staff.post('/api/access/verify', { token })).body.error).toBe('Membership is inactive or unpaid');
  });

  it('rejects a signed pass that was never issued', async () => {
    const token = sign({ memberId: member.memberId, studioId: 'apex-main', expiresAt: Date.now() + 20_000, nonce: 'never-issued' });
    expect((await staff.post('/api/access/verify', { token })).status).toBe(409);
  });

  it('rejects an issued pass whose stored record has expired', async () => {
    const { token } = (await member.client.get('/api/access/pass')).body.data;
    // Reissue the same pass with an expiry in the past.
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await repos.accessPasses.issue(ctx, { memberId: member.memberId, tokenHash, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await staff.post('/api/access/verify', { token })).status).toBe(409);
  });

  it('lets only one of two simultaneous verifications of the same pass through', async () => {
    const { token } = (await member.client.get('/api/access/pass')).body.data;
    vi.spyOn(repos.accessPasses, 'consume').mockResolvedValueOnce(false);
    const response = await staff.post('/api/access/verify', { token });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('This access pass has already been used');
  });
});

describe('waitlist promotion edge cases', () => {
  async function setSpots(classId: string, spotsLeft: number): Promise<void> {
    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb($2::int)) WHERE id = $1`, [classId, spotsLeft]);
  }

  async function waitlist(classId: string, memberId: string): Promise<void> {
    await repos.classWaitlist.insert(ctx, {
      id: `W-${randomBytes(6).toString('hex')}`,
      classId,
      memberId,
      waitlistKey: `${memberId}:${classId}`,
      status: 'waiting',
      position: 1,
      createdAt: new Date(Date.now() - 60_000).toISOString()
    });
  }

  it('skips and cancels a waitlist entry whose member was deleted, naming it "Member" meanwhile', async () => {
    const booker = await activeMember(server, admin);
    await setSpots('CLS-1', 1);
    expect((await booker.client.post('/api/classes/CLS-1/book')).status).toBe(200);
    await waitlist('CLS-1', 'MEM-GHOST');

    const list = await admin.get('/api/classes/CLS-1/waitlist');
    expect(list.body.data).toEqual([expect.objectContaining({ memberId: 'MEM-GHOST', memberName: 'Member' })]);

    const cancelled = await booker.client.post('/api/classes/CLS-1/cancel');
    expect(cancelled.body.data.promotedMemberId).toBeNull();
    expect((await repos.classWaitlist.findForMember(ctx, 'MEM-GHOST', 'CLS-1'))!.status).toBe('cancelled');
    expect((await repos.classes.findById(ctx, 'CLS-1'))!.spotsLeft).toBe(1);
  });

  it('skips and cancels a waitlist entry for a member who already holds a booking', async () => {
    const [holder, booker] = await Promise.all([activeMember(server, admin), activeMember(server, admin)]);
    await setSpots('CLS-1', 2);
    await holder.client.post('/api/classes/CLS-1/book');
    await booker.client.post('/api/classes/CLS-1/book');
    await waitlist('CLS-1', holder.memberId);

    const cancelled = await booker.client.post('/api/classes/CLS-1/cancel');
    expect(cancelled.body.data.promotedMemberId).toBeNull();
    expect((await repos.classWaitlist.findForMember(ctx, holder.memberId, 'CLS-1'))!.status).toBe('cancelled');
  });

  it('promotes nobody when the freed spot is already gone again', async () => {
    const [booker, waiting] = await Promise.all([activeMember(server, admin), activeMember(server, admin)]);
    await setSpots('CLS-5', 1);
    await booker.client.post('/api/classes/CLS-5/book');
    await waitlist('CLS-5', waiting.memberId);
    const original = repos.classes.findById.bind(repos.classes);
    let calls = 0;
    vi.spyOn(repos.classes, 'findById').mockImplementation(async (context, id) => {
      const found = await original(context, id);
      calls += 1;
      // The third lookup is the promotion's own capacity check.
      return calls === 3 ? { ...found!, spotsLeft: 0 } : found;
    });
    const cancelled = await booker.client.post('/api/classes/CLS-5/cancel');
    expect(cancelled.body.data.promotedMemberId).toBeNull();
    vi.restoreAllMocks();
    expect((await repos.classWaitlist.findForMember(ctx, waiting.memberId, 'CLS-5'))!.status).toBe('waiting');
  });
});

describe('class cancellation races', () => {
  it('rejects a cancellation that another request already started', async () => {
    const member = await activeMember(server, admin);
    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb($2::int)) WHERE id = $1`, ['CLS-5', 5]);
    await member.client.post('/api/classes/CLS-5/book');
    vi.spyOn(repos.classBookings, 'claimCancellation').mockResolvedValueOnce(false);
    const response = await member.client.post('/api/classes/CLS-5/cancel');
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('This class reservation is already being cancelled');
  });

  it('refuses to raise capacity above the class size, and releases the cancellation claim', async () => {
    const member = await activeMember(server, admin);
    await member.client.post('/api/classes/CLS-5/book');
    const cls = (await repos.classes.findById(ctx, 'CLS-5'))!;
    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb($2::int)) WHERE id = $1`, ['CLS-5', cls.capacity]);
    const response = await member.client.post('/api/classes/CLS-5/cancel');
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Class capacity is already restored; contact studio staff');

    await server.sql(`UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb($2::int)) WHERE id = $1`, ['CLS-5', cls.capacity - 1]);
    expect((await member.client.post('/api/classes/CLS-5/cancel')).status).toBe(200);
  });
});

describe('studio record', () => {
  it('answers 404 when there is no studio record', async () => {
    vi.spyOn(repos.studio, 'get').mockResolvedValueOnce(null);
    expect((await new ApiClient(server.baseUrl).get('/api/studio')).status).toBe(404);
  });

  it('creates the studio record when none exists, within the licensed studio limit', async () => {
    vi.spyOn(repos.studio, 'get').mockResolvedValueOnce(null);
    const blocked = await admin.put('/api/studio', { name: 'Second Studio' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('The deployment has reached its licensed studio limit.');

    await setLicense(admin, { sku: 'GROWTH', maxStudios: 3, features: ['member-directory', 'class-booking', 'facility-ops', 'brand-customization', 'network-roaming'] });
    vi.spyOn(repos.studio, 'get').mockResolvedValueOnce(null);
    const created = await admin.put('/api/studio', { name: 'Second Studio' });
    expect(created.status, created.text).toBe(200);
    expect(created.body.data.name).toBe('Second Studio');
    await server.sql(`DELETE FROM studios WHERE data->>'name' = 'Second Studio'`);
    await setLicense(admin);
  });
});

describe('diagnostics and facility ordering', () => {
  it('reports the runtime as development when NODE_ENV is unset', async () => {
    const saved = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      expect((await admin.get('/api/support/diagnostics')).body.data.runtime).toBe('development');
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  it('orders assets by tag within a zone and ranks unknown severities last', async () => {
    await repos.facilityAssets.insertMany(ctx, [{ id: 'AST-T1', tagCode: 'AAA-01', locationZone: 'Main Entrance', status: 'Operational' } as never]);
    await repos.maintenanceTickets.insert(ctx, { id: 'T-P9', assetId: 'AST-T1', severity: 'P9', status: 'Open', createdAt: new Date(Date.now() - 1000).toISOString() } as never);
    await repos.maintenanceTickets.insert(ctx, { id: 'T-P8', assetId: 'AST-T1', severity: 'P8', status: 'Open', createdAt: new Date().toISOString() } as never);

    const assets = (await new ApiClient(server.baseUrl).get('/api/facility/assets')).body.data.filter((asset: any) => asset.locationZone === 'Main Entrance');
    expect(assets.map((asset: any) => asset.tagCode)).toEqual(['AAA-01', 'GATE-02-ENTRY']);
    const tickets = (await new ApiClient(server.baseUrl).get('/api/facility/tickets')).body.data;
    // Unknown severities rank after P1-P3, newest first among equals.
    expect(tickets.slice(-2).map((ticket: any) => ticket.id)).toEqual(['T-P8', 'T-P9']);

    await server.sql(`UPDATE maintenance_tickets SET data = data || '{"status": "Open", "severity": "P9"}'`);
    expect((await new ApiClient(server.baseUrl).get('/api/facility/summary')).body.data.nextEscalation.severity).toBe('P9');
    await server.sql(`UPDATE maintenance_tickets SET data = data || '{"status": "Closed"}'`);
    expect((await new ApiClient(server.baseUrl).get('/api/facility/summary')).body.data.nextEscalation).toBeNull();
  });
});

describe('lifecycle reconciliation on read and in the background', () => {
  function pausedMember(id: string): Member {
    return {
      id,
      name: 'Paused Member',
      email: `${id.toLowerCase()}@suite.test`,
      phone: '5550000000',
      membership: {
        tier: 'Gold',
        status: 'frozen',
        paymentStatus: 'paid',
        startDate: addDays(todayUtc(), -30),
        endDate: addDays(todayUtc(), 30),
        freeze: { startDate: addDays(todayUtc(), -20), endDate: addDays(todayUtc(), -1), reason: 'travel' }
      }
    } as unknown as Member;
  }

  it('saves the reconciled state when a single member is read', async () => {
    await repos.members.insert(ctx, pausedMember('MEM-PAUSED-1'));
    const response = await admin.get('/api/members/MEM-PAUSED-1');
    expect(response.body.data.membership.status).toBe('active');
    expect((await repos.members.findById(ctx, 'MEM-PAUSED-1'))!.membership.status).toBe('active');
  });

  it('reconciles members on the background timer', async () => {
    await repos.members.insert(ctx, pausedMember('MEM-PAUSED-2'));
    server.runLifecycleTick();
    await vi.waitFor(async () => {
      expect((await repos.members.findById(ctx, 'MEM-PAUSED-2'))!.membership.status).toBe('active');
    });
  });
});

describe('requests without a body', () => {
  // Express 4's JSON parser always sets req.body to {}; Express 5 (the architecture's target) leaves it
  // undefined when there is no body. This app mounts the real routers without a body parser.
  let noBodyServer: Server;
  let base: string;
  let member: EnrolledMember;

  beforeAll(async () => {
    const app = express();
    app.use('/api/members', membersRouter);
    app.use('/api/facility', facilityRouter);
    app.use('/api/orientations', orientationsRouter);
    app.use('/api/auth', authRouter);
    app.use('/api/enrollments', enrollmentsRouter);
    app.use('/api/access', accessRouter);
    await new Promise<void>((resolve) => { noBodyServer = app.listen(0, '127.0.0.1', resolve); });
    const address = noBodyServer.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    member = await activeMember(server, admin);
  });

  afterAll(() => {
    noBodyServer?.close();
  });

  function as(client: ApiClient): ApiClient {
    const copy = new ApiClient(base);
    copy.sessionCookie = client.sessionCookie;
    copy.csrfToken = client.csrfToken;
    return copy;
  }

  it('answers member lifecycle and payment routes with 400', async () => {
    const path = `/api/members/${member.memberId}`;
    for (const action of ['freeze', 'upgrade', 'downgrade', 'cancel']) {
      expect((await as(member.client).post(`${path}/${action}`)).status, action).toBe(400);
    }
    expect((await as(admin).post(`${path}/activate`)).status).toBe(400);
    expect((await as(admin).post(`${path}/renew`)).status).toBe(400);
    expect((await as(admin).patch(`${path}/duplicate-review`)).status).toBe(400);
  });

  it('answers facility, orientation, account, enrollment, and access routes sensibly', async () => {
    expect((await as(staff).post('/api/facility/tickets')).status).toBe(400);
    expect((await as(staff).post('/api/facility/assets/AST-1001/report')).status).toBe(400);
    const ticketId = (await repos.maintenanceTickets.list(ctx))[0].id;
    const reopened = await as(staff).patch(`/api/facility/tickets/${ticketId}/status`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.data.status).toBe('Open');

    expect((await as(member.client).post('/api/orientations')).status).toBe(400);
    expect((await as(staff).patch('/api/orientations/x/status')).status).toBe(400);

    expect((await as(admin).post('/api/auth/users')).status).toBe(400);
    const staffId = (await repos.users.listByRoles(ctx, ['staff']))[0].id;
    expect((await as(admin).patch(`/api/auth/users/${staffId}`)).status).toBe(200);
    expect((await new ApiClient(base).post('/api/auth/login')).status).toBe(400);
    expect((await new ApiClient(base).post('/api/enrollments')).status).toBe(400);
    expect((await as(staff).post('/api/access/verify')).status).toBe(400);
  });
});

describe('sign-in throttling', () => {
  it('locks out an address after 10 failed attempts and lets it retry once the window passes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const email = uniqueEmail('throttle');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await new ApiClient(server.baseUrl).login(email, 'wrong-password-123')).status).toBe(401);
    }
    const locked = await new ApiClient(server.baseUrl).login(email, 'wrong-password-123');
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);

    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    expect((await new ApiClient(server.baseUrl).login(email, 'wrong-password-123')).status).toBe(401);
    vi.useRealTimers();
    await expect(signInAdmin(server)).resolves.toBeInstanceOf(ApiClient);
  });
});
