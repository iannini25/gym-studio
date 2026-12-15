import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, signInAdmin } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

// Seed data: three assets (AST-1001 Operational, AST-1002 Degraded, AST-1003 Operational) and two tickets.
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

async function asset(id: string) {
  const response = await new ApiClient(server.baseUrl).get('/api/facility/assets');
  return response.body.data.find((item: { id: string }) => item.id === id);
}

describe('facility reads', () => {
  it('lists assets, tickets (most severe first), and a summary', async () => {
    const client = new ApiClient(server.baseUrl);
    const assets = await client.get('/api/facility/assets');
    expect(assets.status).toBe(200);
    expect(assets.body.data.map((item: { id: string }) => item.id).sort()).toEqual(['AST-1001', 'AST-1002', 'AST-1003']);

    const tickets = await client.get('/api/facility/tickets');
    expect(tickets.status).toBe(200);
    expect(tickets.body.data).toHaveLength(2);

    const summary = await client.get('/api/facility/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.data.totalAssets).toBe(3);
  });
});

describe('staff maintenance tickets', () => {
  let ticketId: string;

  it('validates required fields and the asset', async () => {
    expect((await staff.post('/api/facility/tickets', { assetId: 'AST-1001', issueType: 'Belt' })).status).toBe(400);
    expect((await staff.post('/api/facility/tickets', { assetId: 'AST-NOPE', issueType: 'Belt', description: 'Slipping' })).status).toBe(404);
  });

  it('opens a ticket and marks the asset according to severity', async () => {
    const response = await staff.post('/api/facility/tickets', {
      assetId: 'AST-1001',
      issueType: 'Belt slipping',
      description: 'Treadmill belt slips at higher speeds',
      severity: 'P1'
    });
    expect(response.status, response.text).toBe(201);
    expect(response.body.data).toMatchObject({ assetId: 'AST-1001', assetTag: 'TRD-01-CARDIO', severity: 'P1', status: 'Open', reporterType: 'staff' });
    ticketId = response.body.data.id;
    expect((await asset('AST-1001')).status).toBe('Out of Service');

    const tickets = await new ApiClient(server.baseUrl).get('/api/facility/tickets');
    expect(tickets.body.data[0].severity).toBe('P1');
    const summary = await new ApiClient(server.baseUrl).get('/api/facility/summary');
    expect(summary.body.data.criticalTickets).toBeGreaterThanOrEqual(1);
  });

  it('falls back to P2 for an unknown severity', async () => {
    const response = await admin.post('/api/facility/tickets', {
      assetId: 'AST-1003', issueType: 'Gate', description: 'Gate sticks', severity: 'P9'
    });
    expect(response.status).toBe(201);
    expect(response.body.data.severity).toBe('P2');
    expect((await asset('AST-1003')).status).toBe('Under Maintenance');
  });

  it('moves a ticket through its statuses and stamps the resolution time', async () => {
    const assigned = await staff.patch(`/api/facility/tickets/${ticketId}/status`, { status: 'Assigned', eta: '2026-12-31' });
    expect(assigned.status).toBe(200);
    expect(assigned.body.data).toMatchObject({ status: 'Assigned', eta: '2026-12-31' });
    expect(assigned.body.data.resolvedAt).toBeUndefined();

    const resolved = await staff.patch(`/api/facility/tickets/${ticketId}/status`, { status: 'Resolved' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('Resolved');
    expect(resolved.body.data.resolvedAt).toBeTruthy();

    expect((await staff.patch('/api/facility/tickets/does-not-exist/status', { status: 'Closed' })).status).toBe(404);
  });

  it('lets a franchise owner manage tickets too', async () => {
    const owner = (await createStaff(server, admin, 'franchise-owner')).client;
    const response = await owner.patch(`/api/facility/tickets/${ticketId}/status`, { status: 'Closed' });
    expect(response.status).toBe(200);
  });
});

describe('member issue reports', () => {
  it('lets a signed-in member report an asset issue, but not open or update staff tickets', async () => {
    const member = await activeMember(server, admin);
    const report = await member.client.post('/api/facility/assets/AST-1002/report', {
      issueType: 'Loose pin', description: 'Selector pin does not lock'
    });
    expect(report.status, report.text).toBe(201);
    expect(report.body.data).toMatchObject({ assetId: 'AST-1002', reporterType: 'member', status: 'Open' });
    expect((await asset('AST-1002')).status).toBe('Under Maintenance');

    expect((await member.client.post('/api/facility/tickets', { assetId: 'AST-1002', issueType: 'x', description: 'y' })).status).toBe(403);
    expect((await member.client.patch(`/api/facility/tickets/${report.body.data.id}/status`, { status: 'Closed' })).status).toBe(403);
  });

  it('validates member reports', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.post('/api/facility/assets/AST-1002/report', { issueType: 'x' })).status).toBe(400);
    expect((await member.client.post('/api/facility/assets/AST-NOPE/report', { issueType: 'x', description: 'y' })).status).toBe(404);
  });

  it('requires a session to report or open tickets', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    expect((await anonymous.post('/api/facility/assets/AST-1002/report', { issueType: 'x', description: 'y' })).status).toBe(401);
    expect((await anonymous.post('/api/facility/tickets', { assetId: 'AST-1002', issueType: 'x', description: 'y' })).status).toBe(401);
  });
});
