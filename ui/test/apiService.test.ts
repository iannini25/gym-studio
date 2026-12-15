import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { INITIAL_STUDIO_DETAILS } from '../src/data/mockData';
import { apiService } from '../src/services/apiService';
import { storageService } from '../src/services/storageService';
import { fail, makeMember, makeUser, mockFetch, ok, requests } from './helpers';

const member = makeMember();

beforeEach(() => {
  apiService.setCsrfToken(null);
  apiService.isApiOnline = false;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  apiService.setCsrfToken(null);
});

describe('base URL', () => {
  async function loadWith(env: Record<string, string | boolean>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
    return (await import('../src/services/apiService')).apiService.baseUrl;
  }

  it('uses VITE_API_URL when set, else localhost in development, else same-origin /api', async () => {
    expect(await loadWith({ VITE_API_URL: 'https://api.example.com/api' })).toBe('https://api.example.com/api');
    expect(await loadWith({ VITE_API_URL: '', DEV: true })).toBe('http://localhost:5000/api');
    expect(await loadWith({ VITE_API_URL: '', DEV: false })).toBe('/api');
  });
});

describe('requests and the response envelope', () => {
  it('sends cookies, and the CSRF token on mutations only', async () => {
    const fetch = mockFetch({ 'GET /members/MEM-T1': ok(member), 'PUT /members/MEM-T1': ok(member) });
    apiService.setCsrfToken('csrf-1');
    await apiService.getMember('MEM-T1');
    await apiService.updateMember('MEM-T1', { name: 'x' });
    const [getInit, putInit] = fetch.mock.calls.map(([, init]) => init as RequestInit);
    expect(getInit.credentials).toBe('include');
    expect(new Headers(getInit.headers).get('X-CSRF-Token')).toBeNull();
    expect(new Headers(putInit.headers).get('X-CSRF-Token')).toBe('csrf-1');
  });

  it('throws the API error, or a status message when there is none', async () => {
    mockFetch({ 'GET /members/A': fail('Member A not found', 404), 'GET /members/B': { status: 500, body: {} }, 'GET /members/C': { status: 200, body: { success: false } } });
    await expect(apiService.getMember('A')).rejects.toThrow('Member A not found');
    await expect(apiService.getMember('B')).rejects.toThrow('Request failed (500)');
    await expect(apiService.getMember('C')).rejects.toThrow('Request failed (200)');
  });
});

describe('session', () => {
  it('signs in, stores the CSRF token, and signs out', async () => {
    const fetch = mockFetch({
      'POST /auth/login': ok({ user: makeUser('admin'), csrfToken: 'csrf-login' }),
      'POST /auth/logout': ok(undefined),
      'GET /auth/me': ok({ user: makeUser('admin'), csrfToken: 'csrf-me' })
    });
    const session = await apiService.login('a@b.co', 'pw');
    expect(session.user.role).toBe('admin');
    expect(apiService.isApiOnline).toBe(true);
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[1][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-login');
    await apiService.getCurrentUser();
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[3][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-me');
  });

  it('reports no session on 401', async () => {
    mockFetch({ 'GET /auth/me': fail('Authentication required', 401) });
    expect(await apiService.getCurrentUser()).toBeNull();
  });
});

describe('branding', () => {
  it('loads branding, or returns null when it cannot', async () => {
    mockFetch({ 'GET /branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.getBranding()).toEqual(DEFAULT_BRANDING);
    mockFetch({ 'GET /branding': { networkError: true } });
    expect(await apiService.getBranding()).toBeNull();
  });

  it('saves branding', async () => {
    const fetch = mockFetch({ 'PUT /branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.updateBranding(DEFAULT_BRANDING)).toEqual(DEFAULT_BRANDING);
    expect(JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string)).toEqual(DEFAULT_BRANDING);
  });
});

describe('health', () => {
  it('reports online, offline (error status), and offline (network error)', async () => {
    mockFetch({ 'GET /health': { status: 200, body: { status: 'online' } } });
    expect(await apiService.checkHealth()).toBe(true);
    expect(apiService.isApiOnline).toBe(true);
    mockFetch({ 'GET /health': { status: 503, body: {} } });
    expect(await apiService.checkHealth()).toBe(false);
    mockFetch({ 'GET /health': { networkError: true } });
    expect(await apiService.checkHealth()).toBe(false);
    expect(apiService.isApiOnline).toBe(false);
  });
});

describe('members', () => {
  it('lists members with only the filters that narrow the list', async () => {
    const fetch = mockFetch({ 'GET /members': ok([member]) });
    expect(await apiService.getMembers()).toEqual([member]);
    await apiService.getMembers({ search: 'ann', tier: 'Gold', status: 'active', payment: 'paid' });
    await apiService.getMembers({ search: '', tier: 'ALL', status: 'ALL', payment: 'ALL' });
    const urls = fetch.mock.calls.map(([input]) => new URL(String(input)).search);
    expect(urls).toEqual(['', '?search=ann&tier=Gold&status=active&payment=paid', '']);
  });

  it('calls the member endpoints with the expected methods and bodies', async () => {
    const fetch = mockFetch({
      'PUT /members/MEM-T1': ok(member),
      'DELETE /members/MEM-T1': ok(undefined),
      'POST /members/MEM-T1/renew': ok(member),
      'POST /members/MEM-T1/freeze': ok(member),
      'POST /members/MEM-T1/resume': ok(member),
      'POST /members/MEM-T1/upgrade': ok(member),
      'POST /members/MEM-T1/downgrade': ok(member),
      'POST /members/MEM-T1/cancel': ok(member),
      'POST /members/MEM-T1/cancel-plan-change': ok(member),
      'POST /members/MEM-T1/activate': ok(member),
      'POST /members/MEM-T1/check-in': ok(member),
      'PATCH /members/MEM-T1/duplicate-review': ok(member)
    });
    await apiService.updateMember('MEM-T1', { name: 'n' });
    await apiService.deleteMember('MEM-T1');
    await apiService.quickRenew('MEM-T1');
    await apiService.quickRenew('MEM-T1', 3);
    await apiService.freezeMembership('MEM-T1', { endDate: '2027-01-01', reason: 'travel' });
    await apiService.resumeMembership('MEM-T1');
    await apiService.upgradeMembership('MEM-T1', 'VIP');
    await apiService.downgradeMembership('MEM-T1', 'Basic');
    await apiService.cancelMembership('MEM-T1', { reason: 'price', retentionOffer: 'declined' });
    await apiService.cancelMembership('MEM-T1', undefined as never);
    await apiService.cancelScheduledPlanChange('MEM-T1');
    await apiService.activateMember('MEM-T1');
    await apiService.checkIn('MEM-T1', 'Pool');
    await apiService.reviewMemberDuplicate('MEM-T1', 'reviewed');
    const bodies = fetch.mock.calls.map(([, init]) => (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : null);
    expect(bodies).toEqual([
      { name: 'n' }, null, { months: 1, offlinePaymentConfirmed: true }, { months: 3, offlinePaymentConfirmed: true },
      { endDate: '2027-01-01', reason: 'travel' }, null, { tier: 'VIP' }, { tier: 'Basic' },
      { reason: 'price', retentionOffer: 'declined' }, {}, null, { offlinePaymentConfirmed: true }, { activity: 'Pool' }, { status: 'reviewed' }
    ]);
    expect(apiService.isApiOnline).toBe(true);
  });
});

describe('studio and facility', () => {
  it('loads studio details from the API and caches them locally', async () => {
    mockFetch({ 'GET /studio': ok({ ...INITIAL_STUDIO_DETAILS, name: 'Live Studio' }) });
    expect((await apiService.getStudioDetails()).name).toBe('Live Studio');
    expect(storageService.getStudioDetails().name).toBe('Live Studio');
  });

  it('falls back to the local copy when the API fails, errors, or returns no data', async () => {
    mockFetch({ 'GET /studio': { networkError: true } });
    expect((await apiService.getStudioDetails()).name).toBe(INITIAL_STUDIO_DETAILS.name);
    expect(apiService.isApiOnline).toBe(false);
    mockFetch({ 'GET /studio': fail('Studio information not found', 404) });
    expect((await apiService.getStudioDetails()).name).toBe(INITIAL_STUDIO_DETAILS.name);
    mockFetch({ 'GET /studio': { status: 200, body: { success: true } } });
    expect((await apiService.getStudioDetails()).name).toBe(INITIAL_STUDIO_DETAILS.name);
  });

  it('loads facility data, tolerating missing lists and summary', async () => {
    mockFetch({ 'GET /facility/assets': ok([{ id: 'A' }]), 'GET /facility/tickets': ok([{ id: 'T' }]), 'GET /facility/summary': ok({ totalAssets: 1 }) });
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [{ id: 'A' }], tickets: [{ id: 'T' }], summary: { totalAssets: 1 } });
    mockFetch({ 'GET /facility/assets': ok(null), 'GET /facility/tickets': ok('x'), 'GET /facility/summary': { status: 200, body: {} } });
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [], tickets: [], summary: {} });
  });

  it('falls back to the cached studio facility data when a request fails', async () => {
    mockFetch({ 'GET /facility/assets': ok([]), 'GET /facility/tickets': fail('down', 500), 'GET /facility/summary': ok({}) });
    storageService.saveStudioDetails({ ...INITIAL_STUDIO_DETAILS, facilityAssets: [{ id: 'A1' }], maintenanceTickets: [{ id: 'T1' }] } as never);
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [{ id: 'A1' }], tickets: [{ id: 'T1' }], summary: {} });
    storageService.saveStudioDetails({ ...INITIAL_STUDIO_DETAILS, facilityAssets: undefined, maintenanceTickets: undefined } as never);
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [], tickets: [], summary: {} });
  });
});

describe('license and admin downloads', () => {
  it('reads and imports the license', async () => {
    mockFetch({ 'GET /license': ok({ status: 'active' }), 'POST /license/import': ok({ status: 'active' }) });
    expect(await apiService.getLicense()).toEqual({ status: 'active' });
    expect(await apiService.importLicense({ payload: {}, signature: 's' } as never)).toEqual({ status: 'active' });
  });

  it('downloads the export and diagnostics, and reports download errors', async () => {
    mockFetch({ 'GET /support/export': { status: 200, body: { schemaVersion: 1 } }, 'GET /support/diagnostics': { status: 200, body: { ok: true } } });
    expect(await (await apiService.downloadCustomerExport()).text()).toContain('schemaVersion');
    expect(await (await apiService.downloadSupportDiagnostics()).text()).toContain('ok');
    mockFetch({ 'GET /support/export': fail('Forbidden', 403) });
    await expect(apiService.downloadCustomerExport()).rejects.toThrow('Forbidden');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 502 })));
    await expect(apiService.downloadSupportDiagnostics()).rejects.toThrow('Request failed (502)');
  });
});

describe('enrollment', () => {
  it('loads plans and waiver from the API', async () => {
    mockFetch({ 'GET /enrollments/plans': ok([{ id: 'Gold' }]), 'GET /enrollments/waiver': ok({ version: 'v2', text: 'Waiver text', legalReviewRequired: true }) });
    expect(await apiService.getEnrollmentPlans()).toEqual([{ id: 'Gold' }]);
    expect((await apiService.getEnrollmentWaiver()).version).toBe('v2');
  });

  it.each([
    ['an error status', { 'GET /enrollments/plans': fail('x', 500), 'GET /enrollments/waiver': fail('x', 500) }],
    ['an invalid payload', { 'GET /enrollments/plans': ok({}), 'GET /enrollments/waiver': ok({ text: 1 }) }],
    ['a waiver without a version', { 'GET /enrollments/plans': ok({}), 'GET /enrollments/waiver': ok({ text: 'only text' }) }],
    ['a missing waiver', { 'GET /enrollments/plans': ok({}), 'GET /enrollments/waiver': { status: 200, body: {} } }]
  ])('falls back to the local plan catalog and sample waiver on %s', async (_label, routes) => {
    mockFetch(routes);
    const plans = await apiService.getEnrollmentPlans();
    expect(plans.map((plan) => plan.id)).toEqual(['Basic', 'Silver', 'Gold', 'Platinum', 'VIP']);
    expect((await apiService.getEnrollmentWaiver()).version).toBe('demo-v1');
  });

  it('submits an enrollment and adopts the new session token', async () => {
    const fetch = mockFetch({ 'POST /enrollments': ok({ csrfToken: 'csrf-enrolled', member, user: makeUser('member') }, 201), 'POST /auth/logout': ok(undefined) });
    const result = await apiService.submitEnrollment({ name: 'x' } as never);
    expect(result.csrfToken).toBe('csrf-enrolled');
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[1][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-enrolled');
  });
});

describe('classes, waitlist, orientations, staff, access, and reset', () => {
  it('calls each endpoint and returns its data', async () => {
    const fetch = mockFetch({
      'POST /classes/CLS-1/book': ok({}),
      'POST /classes/CLS-1/cancel': ok({}),
      'GET /classes/bookings/me': ok(['CLS-1']),
      'POST /classes/CLS-1/waitlist': ok({ classId: 'CLS-1', position: 2 }),
      'DELETE /classes/CLS-1/waitlist': ok({}),
      'GET /classes/waitlist/me': ok(['CLS-1']),
      'GET /orientations/me': ok([{ id: 'O1' }]),
      'POST /orientations': ok({ id: 'O2' }, 201),
      'DELETE /orientations/O2': ok({ id: 'O2', status: 'cancelled' }),
      'GET /orientations': ok([{ id: 'O2' }]),
      'PATCH /orientations/O2/status': ok({ id: 'O2', status: 'confirmed' }),
      'GET /auth/users': ok([{ id: 'U1' }]),
      'POST /auth/users': ok({ id: 'U2' }, 201),
      'PATCH /auth/users/U2': ok({ id: 'U2', active: false }),
      'GET /access/pass': ok({ token: 't', expiresAt: 'e' }),
      'POST /access/verify': ok({ accessGranted: true, memberId: 'M', memberName: 'N' })
    });
    await apiService.bookClass('CLS-1');
    await apiService.cancelClass('CLS-1');
    expect(await apiService.getClassBookings()).toEqual(['CLS-1']);
    expect(await apiService.joinWaitlist('CLS-1')).toEqual({ classId: 'CLS-1', position: 2 });
    await apiService.leaveWaitlist('CLS-1');
    expect(await apiService.getMyWaitlistedClasses()).toEqual(['CLS-1']);
    expect(await apiService.getMyOrientationRequests()).toEqual([{ id: 'O1' }]);
    expect(await apiService.createOrientationRequest({ preferredDate: 'd', preferredTime: 't', notes: '' })).toEqual({ id: 'O2' });
    expect((await apiService.cancelOrientationRequest('O2')).status).toBe('cancelled');
    expect(await apiService.getOrientationRequests()).toEqual([{ id: 'O2' }]);
    expect((await apiService.updateOrientationRequestStatus('O2', 'confirmed')).status).toBe('confirmed');
    expect(await apiService.getStaffAccounts()).toEqual([{ id: 'U1' }]);
    expect(await apiService.createStaffAccount({ email: 'e', password: 'p', role: 'staff' })).toEqual({ id: 'U2' });
    expect((await apiService.updateStaffAccount('U2', { active: false })).active).toBe(false);
    expect(await apiService.getAccessPass()).toEqual({ token: 't', expiresAt: 'e' });
    expect((await apiService.verifyAccessPass('t')).accessGranted).toBe(true);
    expect(requests(fetch)).toHaveLength(16);
  });

  it('resets the demo data and reloads members and studio', async () => {
    mockFetch({ 'POST /seed/reset': ok(undefined), 'GET /members': ok([member]), 'GET /studio': ok(INITIAL_STUDIO_DETAILS) });
    expect(await apiService.resetData()).toEqual({ members: [member], studio: INITIAL_STUDIO_DETAILS });
  });
});
