import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { enrollmentBody, signInAdmin } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

describe('configured deployment settings', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({
      STUDIO_ID: 'suite-studio',
      APP_VERSION: '9.9.9-suite',
      UI_ORIGINS: 'https://app.suite.test, https://admin.suite.test'
    });
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('assigns new accounts to STUDIO_ID', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/enrollments', enrollmentBody());
    expect(response.status).toBe(201);
    expect(response.body.data.user.studioId).toBe('suite-studio');
  });

  it('reports APP_VERSION in diagnostics and exports', async () => {
    const admin = await signInAdmin(server);
    expect((await admin.get('/api/support/diagnostics')).body.data.applicationVersion).toBe('9.9.9-suite');
    expect((await admin.get('/api/support/export')).body.applicationVersion).toBe('9.9.9-suite');
  });

  it('allows credentialed CORS requests only from UI_ORIGINS', async () => {
    const allowed = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'https://admin.suite.test' } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://admin.suite.test');
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

    const denied = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'https://evil.example' } });
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('default settings', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('allows the local Vite dev origins by default', async () => {
    const response = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'http://localhost:5173' } });
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
  });

  it('allows requests without an Origin header (same-origin and non-browser clients)', async () => {
    const response = await fetch(`${server.baseUrl}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('startup', () => {
  it('refuses to start with an incomplete admin bootstrap configuration', async () => {
    await expect(startServer({ ADMIN_PASSWORD: '' })).rejects.toThrow(/API exited during startup[\s\S]*Set both ADMIN_EMAIL and ADMIN_PASSWORD/);
  });

  it('refuses to start without a database', async () => {
    await expect(startServer({ DATABASE_URL: ' ' })).rejects.toThrow(/API exited during startup[\s\S]*Set DATABASE_URL to the PostgreSQL database/);
  });
});
