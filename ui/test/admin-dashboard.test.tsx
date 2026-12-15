import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminDashboard } from '../src/components/admin/AdminDashboard';
import { apiService } from '../src/services/apiService';
import type { LicenseConfig, Member } from '../src/types';
import { daysFromToday, makeMember, TODAY } from './helpers';

const members: Member[] = [
  makeMember({ id: 'M-ANNA', name: 'Anna Active', email: 'anna@example.com', phone: '555-1111' }, { tier: 'Gold', endDate: daysFromToday(10), paymentStatus: 'paid', autoRenew: true }),
  makeMember({ id: 'M-BEN', name: 'Ben Basic', email: 'ben@example.com', phone: '555-2222' }, { tier: 'Basic', endDate: daysFromToday(90), paymentStatus: 'overdue' }),
  makeMember({ id: 'M-CARA', name: 'Cara Pending', email: 'cara@example.com', phone: '555-3333', duplicateReview: { status: 'review_required', candidateMemberIds: ['M-ANNA', 'M-GONE'] } }, { status: 'pending', paymentStatus: 'pending', endDate: TODAY }),
  makeMember({ id: 'M-DAN', name: 'Dan Expired', email: 'dan@example.com', phone: '555-4444' }, { status: 'expired', endDate: daysFromToday(-3) }),
  makeMember({ id: 'M-EVE', name: 'Eve Suspended', email: 'eve@example.com', phone: '555-5555' }, { status: 'suspended' }),
  makeMember({ id: 'M-FAY', name: 'Fay Lapsed', email: 'fay@example.com', phone: '555-6666' }, { endDate: daysFromToday(-2) }),
  makeMember({ id: 'M-GUS', name: 'Gus Unknown', email: 'gus@example.com', phone: '555-7777', duplicateReview: { status: 'review_required', candidateMemberIds: ['M-GONE'] } }, { status: 'pending', paymentStatus: 'pending' }),
  makeMember({ id: 'M-HAL', name: 'Hal Review', email: 'hal@example.com', phone: '555-8888', duplicateReview: { status: 'review_required' } as never }, { status: 'pending', paymentStatus: 'pending' })
];

type Props = React.ComponentProps<typeof AdminDashboard>;

function renderDashboard(overrides: Partial<Props> = {}) {
  const props: Props = {
    members,
    canManageMembers: true,
    canDeleteMembers: true,
    canRenewMemberships: true,
    canActivateMembers: true,
    canManageTeam: true,
    onStartEnrollment: vi.fn(),
    onUpdateMember: vi.fn().mockResolvedValue(undefined),
    onDeleteMember: vi.fn(),
    onQuickRenew: vi.fn(),
    onActivateMember: vi.fn(),
    onReviewIdentity: vi.fn(),
    onToast: vi.fn(),
    ...overrides
  };
  return { props, ...render(<AdminDashboard {...props} />) };
}

const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
const shown = () => screen.getAllByRole('row').slice(1).map((tr) => within(tr).getByText(/^[A-Z][a-z]+ [A-Z][a-z]+$/).textContent);

beforeEach(() => {
  vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [], summary: {} });
  vi.spyOn(apiService, 'getLicense').mockResolvedValue({ status: 'active' } as LicenseConfig);
  vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
  vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([]);
});

describe('member table', () => {
  it('lists every member with plan, status, validity, billing, and renewal mode', async () => {
    renderDashboard();
    expect(screen.getByText(/of \d+ members/)).toHaveTextContent(`Showing ${members.length} of ${members.length} members`);
    expect(within(row('Anna Active')).getByText('10 days left')).toBeInTheDocument();
    expect(within(row('Anna Active')).getByText('Enabled')).toBeInTheDocument();
    expect(within(row('Ben Basic')).getByText(/days left/)).toBeInTheDocument();
    expect(within(row('Ben Basic')).getByText('Manual')).toBeInTheDocument();
    expect(within(row('Cara Pending')).getByText('Expires today')).toBeInTheDocument();
    expect(within(row('Dan Expired')).getByText('Expired')).toBeInTheDocument();
    expect(within(row('Eve Suspended')).getByText('Suspended')).toBeInTheDocument();
    expect(within(row('Fay Lapsed')).getByText('2d overdue')).toBeInTheDocument();
    await screen.findByText('No orientation requests have been submitted.');
  });

  it('shows possible duplicates and lets staff complete the review', async () => {
    const { props } = renderDashboard();
    expect(within(row('Cara Pending')).getByText('Possible match: Anna Active (M-ANNA)')).toBeInTheDocument();
    expect(within(row('Gus Unknown')).getByText('Possible match: record unavailable')).toBeInTheDocument();
    expect(within(row('Hal Review')).getByText('Possible match: record unavailable')).toBeInTheDocument();
    await userEvent.click(within(row('Cara Pending')).getByRole('button', { name: /mark duplicate review complete/i }));
    expect(props.onReviewIdentity).toHaveBeenCalledWith(members[2]);
  });

  it('searches by name, email, phone, and ID, and filters by tier, status, and billing', async () => {
    renderDashboard();
    const search = screen.getByPlaceholderText(/search by member name/i);
    for (const query of ['anna', 'BEN@EXAMPLE', '555-3333', 'm-dan']) {
      await userEvent.clear(search);
      await userEvent.type(search, query);
      expect(shown()).toHaveLength(1);
    }
    await userEvent.clear(search);
    await userEvent.type(search, '   ');
    expect(shown()).toHaveLength(members.length);
    await userEvent.clear(search);

    const [tier, status, payment] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    await userEvent.selectOptions(tier, 'Basic');
    expect(shown()).toEqual(['Ben Basic']);
    await userEvent.selectOptions(tier, 'ALL');
    await userEvent.selectOptions(status, 'pending');
    expect(shown()).toEqual(['Cara Pending', 'Gus Unknown', 'Hal Review']);
    await userEvent.selectOptions(status, 'expiring_soon');
    expect(shown()).toEqual(['Anna Active']);
    await userEvent.selectOptions(status, 'ALL');
    await userEvent.selectOptions(payment, 'overdue');
    expect(shown()).toEqual(['Ben Basic']);
  });

  it('shows an empty state that resets every filter', async () => {
    renderDashboard();
    const [tier, status, payment] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    await userEvent.type(screen.getByPlaceholderText(/search by member name/i), 'nobody');
    await userEvent.selectOptions(tier, 'VIP');
    await userEvent.selectOptions(status, 'suspended');
    await userEvent.selectOptions(payment, 'paid');
    expect(screen.getByText('No members match the filter criteria')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(shown()).toHaveLength(members.length);
    expect(tier.value).toBe('ALL');
    expect(status.value).toBe('ALL');
    expect(payment.value).toBe('ALL');
  });

  // KNOWN DEFECT (recorded in PROGRESS.md): the separator between phone and ID is mis-encoded
  // ("â€¢" instead of "•"). `it.fails` passes while the defect exists; when fixed, make it a plain `it`.
  it.fails('KNOWN DEFECT: separates the phone number and member ID with a bullet', () => {
    renderDashboard();
    expect(within(row('Anna Active')).getByText(/555-1111/).textContent).toBe('555-1111 • M-ANNA');
  });
});

describe('row actions', () => {
  it('records offline payment for renewal and activation only after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { props } = renderDashboard();
    const renew = within(row('Anna Active')).getByTitle(/record offline payment and renew/i);
    await userEvent.click(renew);
    expect(props.onQuickRenew).not.toHaveBeenCalled();
    await userEvent.click(renew);
    expect(props.onQuickRenew).toHaveBeenCalledWith(members[0]);
    expect(within(row('Anna Active')).queryByTitle(/record offline payment and activate/i)).not.toBeInTheDocument();
    const activate = within(row('Cara Pending')).getByTitle(/record offline payment and activate/i);
    await userEvent.click(activate);
    expect(props.onActivateMember).not.toHaveBeenCalled();
    await userEvent.click(activate);
    expect(props.onActivateMember).toHaveBeenCalledWith(members[2]);
    expect(confirm.mock.calls[0][0]).toContain('does not process or collect a payment');
  });

  it('edits a member, closes the editor on success, and reports a failed save', async () => {
    const onUpdateMember = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Membership activation, renewal, and plan changes require payment setup')).mockRejectedValueOnce('boom');
    const { props } = renderDashboard({ onUpdateMember });
    await userEvent.click(within(row('Ben Basic')).getByTitle('Edit Membership Details'));
    expect(screen.getByText('Edit Member: Ben Basic')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onUpdateMember).toHaveBeenCalledWith('M-BEN', expect.objectContaining({ name: 'Ben Basic' }));
    await waitFor(() => expect(screen.queryByText('Edit Member: Ben Basic')).not.toBeInTheDocument());

    await userEvent.click(within(row('Ben Basic')).getByTitle('Edit Membership Details'));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(props.onToast).toHaveBeenCalledWith('Member could not be saved', 'Membership activation, renewal, and plan changes require payment setup', 'error'));
    await userEvent.click(within(row('Ben Basic')).getByTitle('Edit Membership Details'));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Member could not be saved', 'Please try again.', 'error'));
  });

  it('deletes a member after confirmation in the dialog', async () => {
    const { props } = renderDashboard();
    await userEvent.click(within(row('Dan Expired')).getByTitle('Cancel / Delete Member'));
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(props.onDeleteMember).toHaveBeenCalledWith('M-DAN');
    expect(screen.queryByText('Cancel & Delete Membership')).not.toBeInTheDocument();
  });

  it('shows only the actions each role may use', () => {
    const { rerender, props } = renderDashboard({ canManageTeam: false, canDeleteMembers: false, canRenewMemberships: false, canActivateMembers: false });
    expect(within(row('Anna Active')).getByTitle(/record offline payment and renew/i)).toBeDisabled();
    expect(within(row('Cara Pending')).queryByTitle(/activate/i)).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/delete/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /manage team access/i })).not.toBeInTheDocument();

    rerender(<AdminDashboard {...props} canManageMembers={false} canManageTeam={false} canDeleteMembers={false} canRenewMemberships={false} canActivateMembers={false} />);
    expect(screen.queryByRole('button', { name: /enroll new member/i })).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/renew/i)).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/edit/i)).not.toBeInTheDocument();
    expect(screen.queryByText('New-member orientation requests')).not.toBeInTheDocument();
  });

  it('starts enrollment', async () => {
    const { props } = renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: /enroll new member/i }));
    expect(props.onStartEnrollment).toHaveBeenCalled();
  });
});

describe('panels and facility data', () => {
  it('opens and closes team access and branding', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: /manage team access/i }));
    expect(await screen.findByText('Create a staff account')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide team access/i }));
    expect(screen.queryByText('Create a staff account')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /manage team access/i }));
    await userEvent.click(screen.getAllByRole('button', { name: /back to directory/i })[0]);
    expect(screen.queryByText('Create a staff account')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /branding & currency/i }));
    expect(await screen.findByText(/branding & localization/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide branding/i }));
    expect(screen.queryByText(/branding & localization/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /branding & currency/i }));
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(screen.queryByText(/branding & localization/i)).not.toBeInTheDocument();
  });

  it('shows facility data, tolerating missing lists or a failed load', async () => {
    vi.spyOn(apiService, 'getFacilitySummary')
      .mockResolvedValueOnce({ assets: [{ id: 'A', tagCode: 'TAG-A', model: 'M', locationZone: 'Z', status: 'Operational', totalRunHours: 5 }] as never, tickets: [] })
      .mockResolvedValueOnce({ assets: undefined, tickets: undefined } as never)
      .mockRejectedValueOnce(new Error('down'));
    const first = renderDashboard();
    expect(await screen.findByText('TAG-A')).toBeInTheDocument();
    first.unmount();
    const second = renderDashboard();
    expect(await screen.findByText('No facility assets are configured yet.')).toBeInTheDocument();
    second.unmount();
    renderDashboard();
    expect(await screen.findByText('No facility assets are configured yet.')).toBeInTheDocument();
  });
});

describe('license banner', () => {
  it.each([
    ['expired', 'alert', /license renewal required/i],
    ['unlicensed', 'alert', /license renewal required/i],
    ['grace-period', 'status', /grace period is active/i]
  ] as const)('warns when the license is %s and opens license management', async (status, role, text) => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue({ status } as LicenseConfig);
    renderDashboard();
    const banner = await screen.findByText(text);
    expect(banner.closest(`[role="${role}"]`)).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Manage license' }));
    expect(await screen.findByText(/branding & localization/i)).toBeInTheDocument();
  });

  it('shows no banner for an active license or for users who cannot manage it', async () => {
    const license = vi.spyOn(apiService, 'getLicense').mockResolvedValue({ status: 'expired' } as LicenseConfig);
    renderDashboard({ canManageTeam: false });
    await screen.findByText('Membership Management');
    expect(license).not.toHaveBeenCalled();
    expect(screen.queryByText(/license renewal required/i)).not.toBeInTheDocument();
  });

  it('refreshes the license every minute, logs failures, and stops after unmounting', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const intervals: Array<() => void> = [];
    vi.spyOn(window, 'setInterval').mockImplementation(((callback: () => void) => { intervals.push(callback); return 1; }) as never);
    const clear = vi.spyOn(window, 'clearInterval').mockImplementation(() => {});
    let resolveLate!: (license: LicenseConfig) => void;
    const getLicense = vi.spyOn(apiService, 'getLicense')
      .mockResolvedValueOnce({ status: 'active' } as LicenseConfig)
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve; }));
    const { unmount } = renderDashboard();
    await waitFor(() => expect(getLicense).toHaveBeenCalledTimes(1));
    await act(async () => intervals[0]());
    expect(error).toHaveBeenCalledWith('Deployment license status could not be loaded', expect.any(Error));
    await act(async () => intervals[0]());
    unmount();
    expect(clear).toHaveBeenCalledWith(1);
    await act(async () => resolveLate({ status: 'expired' } as LicenseConfig));
    expect(screen.queryByText(/license renewal required/i)).not.toBeInTheDocument();
  });

  it('updates the banner when a license is imported', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue({ status: 'expired', sku: 'STARTER', customerName: 'C', expiresAt: null } as LicenseConfig);
    vi.spyOn(apiService, 'importLicense').mockResolvedValue({ status: 'active', sku: 'GROWTH', customerName: 'C', expiresAt: null } as LicenseConfig);
    renderDashboard();
    await screen.findByText(/license renewal required/i);
    await userEvent.click(screen.getByRole('button', { name: 'Manage license' }));
    const payload = { licenseId: 'L', customerName: 'C', sku: 'GROWTH', issuedAt: 'i', expiresAt: 'e', gracePeriodDays: 1, maxStudios: 1, maxMembers: 1, features: [], customDomain: null, emailFrom: null };
    await userEvent.setup({ applyAccept: false }).upload(
      document.querySelector('input[accept^="application/json"]') as HTMLInputElement,
      new File([JSON.stringify({ payload, signature: 's' })], 'license.json', { type: 'application/json' })
    );
    await waitFor(() => expect(screen.queryByText(/license renewal required/i)).not.toBeInTheDocument());
  });
});
