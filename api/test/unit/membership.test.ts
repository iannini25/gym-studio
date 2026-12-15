import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  addMembershipMonths,
  getMembershipTierPrice,
  getMembershipTierRank,
  hasStudioAccess,
  isCalendarDate,
  reconcileMemberLifecycle
} from '../../src/membership.js';
import type { Member } from '../../src/types.js';

const TODAY = '2026-06-15';

function member(membership: Record<string, unknown> = {}): Member {
  return {
    id: 'MEM-UNIT',
    name: 'Unit Member',
    email: 'unit@suite.test',
    phone: '5550000000',
    avatar: '',
    joinDate: '2026-01-01',
    emergencyContact: { name: '', phone: '', relation: '' },
    attendanceStreak: 0,
    totalCheckIns: 0,
    recentVisits: [],
    membership: {
      id: 'MS-UNIT',
      tier: 'Gold',
      status: 'active',
      startDate: '2026-06-01',
      endDate: '2026-06-30',
      pricePerMonth: 89,
      paymentStatus: 'paid',
      autoRenew: false,
      perks: [],
      notes: '',
      ...membership
    }
  } as Member;
}

describe('calendar helpers', () => {
  it('validates calendar dates', () => {
    expect(isCalendarDate('2026-02-28')).toBe(true);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-2-3')).toBe(false);
    expect(isCalendarDate(20260228)).toBe(false);
  });

  it('adds days and months, clamping to the end of shorter months', () => {
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMembershipMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMembershipMonths('2026-03-15', 2)).toBe('2026-05-15');
  });

  it('ranks and prices tiers', () => {
    expect(getMembershipTierRank('Basic')).toBe(0);
    expect(getMembershipTierRank('VIP')).toBe(4);
    expect(getMembershipTierPrice('Platinum')).toBe(129);
  });
});

describe('hasStudioAccess', () => {
  it('requires an active, paid membership covering today', () => {
    expect(hasStudioAccess(member(), TODAY)).toBe(true);
    expect(hasStudioAccess(member({ paymentStatus: 'pending' }), TODAY)).toBe(false);
    expect(hasStudioAccess(member({ startDate: '2026-06-16' }), TODAY)).toBe(false);
    expect(hasStudioAccess(member({ endDate: '2026-06-14' }), TODAY)).toBe(false);
    expect(hasStudioAccess(member({ status: 'frozen', freeze: { startDate: '2026-06-10', endDate: '2026-07-10', reason: 'travel' } }), TODAY)).toBe(false);
  });
});

describe('reconcileMemberLifecycle', () => {
  it('returns the same object when nothing changes', () => {
    const current = member();
    expect(reconcileMemberLifecycle(current, TODAY)).toBe(current);
  });

  it('turns a legacy pendingDowngradeTier into a scheduled plan change', () => {
    const result = reconcileMemberLifecycle(member({ pendingDowngradeTier: 'Silver' }), TODAY);
    expect(result.membership.pendingPlanChange).toEqual({ tier: 'Silver', effectiveDate: '2026-07-01', requestedAt: TODAY });
    expect(result.membership.tier).toBe('Gold');
  });

  it('applies a scheduled plan change on its effective date', () => {
    const result = reconcileMemberLifecycle(member({
      pendingPlanChange: { tier: 'Platinum', effectiveDate: TODAY, requestedAt: '2026-06-01' },
      pendingDowngradeTier: null
    }), TODAY);
    expect(result.membership).toMatchObject({ tier: 'Platinum', pricePerMonth: 129, pendingDowngradeTier: null });
    expect(result.membership.pendingPlanChange).toBeUndefined();
  });

  it('completes a requested cancellation after its effective date and clears pending changes', () => {
    const result = reconcileMemberLifecycle(member({
      cancellation: { requestedAt: '2026-05-01', effectiveDate: '2026-06-14', reason: 'price', status: 'requested' },
      freeze: { startDate: '2026-06-20', endDate: '2026-07-20', reason: 'travel' },
      pendingDowngradeTier: 'Basic',
      autoRenew: true
    }), TODAY);
    expect(result.membership).toMatchObject({ status: 'cancelled', autoRenew: false, pendingDowngradeTier: null });
    expect(result.membership.cancellation?.status).toBe('completed');
    expect(result.membership.freeze).toBeUndefined();
    expect(result.membership.pendingPlanChange).toBeUndefined();
  });

  it('completes the cancellation of an already-cancelled membership without changing its status', () => {
    const result = reconcileMemberLifecycle(member({
      status: 'cancelled',
      cancellation: { requestedAt: '2026-05-01', effectiveDate: '2026-06-01', reason: 'price', status: 'requested' }
    }), TODAY);
    expect(result.membership.status).toBe('cancelled');
    expect(result.membership.cancellation?.status).toBe('completed');
  });

  it('leaves a cancelled membership alone', () => {
    const current = member({ status: 'cancelled', endDate: '2026-01-01' });
    expect(reconcileMemberLifecycle(current, TODAY)).toBe(current);
  });

  it('treats a requested cancellation with no effective date like any other membership', () => {
    const current = member({ cancellation: { requestedAt: '2026-05-01', reason: 'price', status: 'requested' } });
    expect(reconcileMemberLifecycle(current, TODAY)).toBe(current);
  });

  it('expires a membership whose term has ended', () => {
    const result = reconcileMemberLifecycle(member({ endDate: '2026-06-14' }), TODAY);
    expect(result.membership.status).toBe('expired');
  });

  it('closes an open pause into history when the term ends, capped at the term end', () => {
    const result = reconcileMemberLifecycle(member({
      endDate: '2026-06-10',
      status: 'frozen',
      freeze: { startDate: '2026-06-01', endDate: '2026-07-01', reason: 'travel' }
    }), TODAY);
    expect(result.membership.status).toBe('expired');
    expect(result.membership.freeze).toBeUndefined();
    expect(result.membership.freezeHistory).toEqual([{ startDate: '2026-06-01', endDate: '2026-06-10', reason: 'travel' }]);
  });

  it('keeps an earlier pause end date and existing history when the term ends', () => {
    const earlier = { startDate: '2026-01-01', endDate: '2026-01-20', reason: 'medical' };
    const result = reconcileMemberLifecycle(member({
      endDate: '2026-06-10',
      freeze: { startDate: '2026-06-01', endDate: '2026-06-05', reason: 'travel' },
      freezeHistory: [earlier]
    }), TODAY);
    expect(result.membership.freezeHistory).toEqual([earlier, { startDate: '2026-06-01', endDate: '2026-06-05', reason: 'travel' }]);
  });

  it('completes a still-requested cancellation when the term has ended first', () => {
    const result = reconcileMemberLifecycle(member({
      endDate: '2026-06-14',
      cancellation: { requestedAt: '2026-05-01', effectiveDate: TODAY, reason: 'price', status: 'requested' }
    }), TODAY);
    expect(result.membership.status).toBe('expired');
    expect(result.membership.cancellation?.status).toBe('completed');
  });

  it('ends a pause on its resume date and records it', () => {
    const pause = { startDate: '2026-06-01', endDate: TODAY, reason: 'travel' };
    const result = reconcileMemberLifecycle(member({ status: 'frozen', freeze: pause }), TODAY);
    expect(result.membership.status).toBe('active');
    expect(result.membership.freeze).toBeUndefined();
    expect(result.membership.freezeHistory).toEqual([pause]);

    const earlier = { startDate: '2026-01-01', endDate: '2026-01-20', reason: 'medical' };
    const again = reconcileMemberLifecycle(member({ status: 'frozen', freeze: pause, freezeHistory: [earlier] }), TODAY);
    expect(again.membership.freezeHistory).toEqual([earlier, pause]);
  });

  it('starts a scheduled pause on its start date', () => {
    const result = reconcileMemberLifecycle(member({ freeze: { startDate: TODAY, endDate: '2026-06-29', reason: 'travel' } }), TODAY);
    expect(result.membership.status).toBe('frozen');
  });

  it('keeps a membership active until a future pause starts', () => {
    const current = member({ freeze: { startDate: '2026-06-20', endDate: '2026-07-05', reason: 'travel' } });
    expect(reconcileMemberLifecycle(current, TODAY)).toBe(current);
    const wronglyFrozen = member({ status: 'frozen', freeze: { startDate: '2026-06-20', endDate: '2026-07-05', reason: 'travel' } });
    expect(reconcileMemberLifecycle(wronglyFrozen, TODAY).membership.status).toBe('active');
  });

  it('reactivates a frozen membership that has no pause record', () => {
    const result = reconcileMemberLifecycle(member({ status: 'frozen' }), TODAY);
    expect(result.membership.status).toBe('active');
  });

  it('uses today (UTC) by default', () => {
    const current = member({ startDate: '2000-01-01', endDate: '2999-12-31' });
    expect(reconcileMemberLifecycle(current)).toBe(current);
    expect(hasStudioAccess(current)).toBe(true);
  });
});
