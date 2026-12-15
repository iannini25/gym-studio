import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordCheckIn } from '../../src/attendance.js';
import { DEFAULT_BRANDING, formatMoney, validateBranding } from '../../src/branding.js';
import type { Member } from '../../src/types.js';

function member(overrides: Partial<Member> = {}): Member {
  return { id: 'MEM-UNIT', name: 'Unit Member', ...overrides } as Member;
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

describe('recordCheckIn', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts a streak for a member with no visit history or counters', () => {
    const result = recordCheckIn(member(), 'Floor');
    expect(result.attendanceStreak).toBe(1);
    expect(result.totalCheckIns).toBe(1);
    expect(result.recentVisits).toHaveLength(1);
    expect(result.recentVisits[0]).toMatchObject({ date: daysAgo(0), activity: 'Floor' });
  });

  it('keeps the streak for a second visit on the same day', () => {
    const result = recordCheckIn(member({ attendanceStreak: 4, totalCheckIns: 9, recentVisits: [{ id: 'v1', date: daysAgo(0), time: '08:00', activity: 'x' }] }), 'Floor');
    expect(result.attendanceStreak).toBe(4);
    expect(result.totalCheckIns).toBe(10);
    expect(result.recentVisits).toHaveLength(2);
  });

  it('treats a missing streak as zero on a same-day visit', () => {
    const result = recordCheckIn(member({ recentVisits: [{ id: 'v1', date: daysAgo(0), time: '08:00', activity: 'x' }] }), 'Floor');
    expect(result.attendanceStreak).toBe(0);
  });

  it('extends the streak after a visit yesterday, using the latest visit date', () => {
    const visits = [
      { id: 'v1', date: daysAgo(5), time: '08:00', activity: 'x' },
      { id: 'v2', date: daysAgo(1), time: '08:00', activity: 'x' },
      { id: 'v3', date: daysAgo(3), time: '08:00', activity: 'x' }
    ];
    expect(recordCheckIn(member({ attendanceStreak: 2, recentVisits: visits }), 'Floor').attendanceStreak).toBe(3);
    expect(recordCheckIn(member({ recentVisits: visits }), 'Floor').attendanceStreak).toBe(1);
  });

  it('restarts the streak after a gap', () => {
    const result = recordCheckIn(member({ attendanceStreak: 7, recentVisits: [{ id: 'v1', date: daysAgo(3), time: '08:00', activity: 'x' }] }), 'Floor');
    expect(result.attendanceStreak).toBe(1);
  });
});

describe('formatMoney', () => {
  it('formats with the branding locale and currency', () => {
    expect(formatMoney(49, { ...DEFAULT_BRANDING, locale: 'en-US', currency: 'USD' })).toBe('$49.00');
  });

  it('falls back to a plain amount when the currency is not recognised', () => {
    expect(formatMoney(49, { ...DEFAULT_BRANDING, currency: 'NOT-A-CURRENCY' })).toBe('NOT-A-CURRENCY 49');
  });
});

describe('validateBranding', () => {
  const valid = { name: 'Suite Studio', tagline: 'Strong', primaryColor: '#ABCDEF', theme: 'light', fontFamily: 'georgia', countryCode: 'GB' };
  const logo = 'data:image/png;base64,iVBORw0KGgo=';

  it('accepts valid settings and derives currency and locale from the country', () => {
    expect(validateBranding({ ...valid, logo })).toEqual({
      value: { name: 'Suite Studio', tagline: 'Strong', logo, primaryColor: '#abcdef', theme: 'light', fontFamily: 'georgia', countryCode: 'GB', currency: 'GBP', locale: 'en-GB' }
    });
  });

  it('defaults theme and font, trims text, and allows no tagline or logo', () => {
    const { value } = validateBranding({ name: '  Suite  ', primaryColor: '#10b981', countryCode: 'US', logo: '' });
    expect(value).toMatchObject({ name: 'Suite', tagline: '', logo: null, theme: 'dark', fontFamily: 'modern' });
    expect(validateBranding({ ...valid, logo: null }).value?.logo).toBeNull();
    expect(validateBranding({ ...valid, logo: undefined }).value?.logo).toBeNull();
  });

  it.each([
    ['missing settings', null, 'Branding settings are required'],
    ['a non-object', 'text', 'Branding settings are required'],
    ['an array', [], 'Branding settings are required'],
    ['a missing name', { ...valid, name: undefined }, 'Studio name must be 2-60 characters'],
    ['a long name', { ...valid, name: 'x'.repeat(61) }, 'Studio name must be 2-60 characters'],
    ['a long tagline', { ...valid, tagline: 'x'.repeat(81) }, 'Tagline must be 80 characters or fewer'],
    ['a non-hex color', { ...valid, primaryColor: 'green' }, 'Primary color must be a hex value like #10b981'],
    ['a missing color', { ...valid, primaryColor: undefined }, 'Primary color must be a hex value like #10b981'],
    ['an unknown theme', { ...valid, theme: 'blue' }, 'Theme must be dark or light'],
    ['an unknown font', { ...valid, fontFamily: 'comic' }, 'Choose a supported font family'],
    ['an unknown country', { ...valid, countryCode: 'XX' }, 'Unsupported country code'],
    ['a non-string logo', { ...valid, logo: 42 }, 'Logo must be an image'],
    ['an oversized logo', { ...valid, logo: `data:image/png;base64,${'A'.repeat(180_001)}` }, 'Logo is too large (max about 130 KB)'],
    ['a non-image logo', { ...valid, logo: 'https://example.com/logo.png' }, 'Logo must be a PNG, JPEG, WebP or SVG image']
  ])('rejects %s', (_label, input, error) => {
    expect(validateBranding(input)).toEqual({ error });
  });
});
