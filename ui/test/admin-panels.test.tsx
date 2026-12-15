import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FacilityOperationsPanel } from '../src/components/admin/FacilityOperationsPanel';
import { MemberDeleteModal } from '../src/components/admin/MemberDeleteModal';
import { OrientationRequestsPanel } from '../src/components/admin/OrientationRequestsPanel';
import { StatsOverview } from '../src/components/admin/StatsOverview';
import { TeamAccessPanel } from '../src/components/admin/TeamAccessPanel';
import { apiService } from '../src/services/apiService';
import type { FacilityAsset, MaintenanceTicket, OrientationRequest, StaffAccount } from '../src/types';
import { daysFromToday, makeMember } from './helpers';

/** A promise the test resolves or rejects later. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const stat = (title: string) => screen.getByText(title).closest('.stat-card') as HTMLElement;

describe('StatsOverview', () => {
  it('shows zeros for an empty directory', () => {
    render(<StatsOverview members={[]} />);
    expect(within(stat('Total Members')).getByText('0')).toBeInTheDocument();
    expect(within(stat('Active Members')).getByText('0%')).toBeInTheDocument();
    expect(within(stat('Pause Utilization')).getByText('0%')).toBeInTheDocument();
    expect(within(stat('Retention Offer Acceptance')).getByText('0%')).toBeInTheDocument();
  });

  it('computes membership, revenue, renewal, payment, pause, retention, and cancellation figures', () => {
    const members = [
      makeMember({ id: 'A' }, { endDate: daysFromToday(10), pricePerMonth: 100, retentionHistory: [{ requestedAt: 'x', reason: 'price', offer: 'pause', accepted: true }] }),
      makeMember({ id: 'B' }, { endDate: daysFromToday(90), pricePerMonth: 0, freezeHistory: [{ startDate: 'a', endDate: 'b', reason: 'travel' }], cancellation: { requestedAt: 'x', effectiveDate: 'y', reason: 'price', status: 'requested' } }),
      makeMember({ id: 'C' }, { status: 'frozen', paymentStatus: 'overdue', freeze: { startDate: 'a', endDate: 'b', reason: 'travel' }, retentionHistory: [{ requestedAt: 'x', reason: 'price', offer: 'declined', accepted: false }] }),
      makeMember({ id: 'D' }, { endDate: daysFromToday(-5), freezeHistory: undefined, retentionHistory: undefined })
    ];
    render(<StatsOverview members={members} />);
    expect(within(stat('Total Members')).getByText('4')).toBeInTheDocument();
    expect(within(stat('Active Members')).getByText('3')).toBeInTheDocument();
    expect(within(stat('Active Members')).getByText('75%')).toBeInTheDocument();
    expect(within(stat('Estimated Monthly Value')).getByText('$189')).toBeInTheDocument();
    expect(within(stat('Expiring < 30 Days')).getByText('1')).toBeInTheDocument();
    expect(within(stat('Overdue Status Records')).getByText('1')).toBeInTheDocument();
    expect(within(stat('Pause Utilization')).getByText('50%')).toBeInTheDocument();
    expect(within(stat('Retention Offer Acceptance')).getByText('50%')).toBeInTheDocument();
    expect(within(stat('Scheduled Cancellations')).getByText('1')).toBeInTheDocument();
  });

  it('treats a missing price as zero', () => {
    render(<StatsOverview members={[makeMember({}, { pricePerMonth: undefined as never })]} />);
    expect(within(stat('Estimated Monthly Value')).getByText('$0')).toBeInTheDocument();
  });
});

describe('MemberDeleteModal', () => {
  const member = makeMember();

  it('renders nothing when closed or without a member', () => {
    const { container, rerender } = render(<MemberDeleteModal member={member} isOpen={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<MemberDeleteModal member={null} isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('confirms deletion of the member and closes', async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    render(<MemberDeleteModal member={member} isOpen onClose={onClose} onConfirm={onConfirm} />);
    expect(screen.getByText(`ID: ${member.id}`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(onConfirm).toHaveBeenCalledWith(member.id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes from the cancel button, the close icon, and the backdrop, but not from the dialog body', async () => {
    const onClose = vi.fn();
    render(<MemberDeleteModal member={member} isOpen onClose={onClose} onConfirm={vi.fn()} />);
    await userEvent.click(screen.getByText(/are you sure/i));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(document.querySelector('.modal-header .btn-icon') as HTMLElement);
    await userEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('FacilityOperationsPanel', () => {
  const asset = (id: string, status: string, hours: number): FacilityAsset => ({ id, tagCode: `TAG-${id}`, model: 'M', locationZone: 'Zone', status, totalRunHours: hours } as FacilityAsset);
  const ticket = (id: string, severity: string, status: string): MaintenanceTicket => ({ id, assetTag: `TAG-${id}`, severity, status, issueType: `Issue ${id}`, description: 'd' } as MaintenanceTicket);

  it('shows empty states', () => {
    render(<FacilityOperationsPanel assets={[]} tickets={[]} />);
    expect(screen.getByText('No facility assets are configured yet.')).toBeInTheDocument();
    expect(screen.getByText('No open maintenance tickets.')).toBeInTheDocument();
    expect(screen.getByText('0h')).toBeInTheDocument();
  });

  it('summarizes assets and open tickets, including unknown statuses and severities', () => {
    const assets = [asset('1', 'Operational', 10), asset('2', 'Degraded', 20), asset('3', 'Under Maintenance', 30), asset('4', 'Retired', 40), ...['5', '6', '7'].map((id) => asset(id, 'Operational', 0))];
    const tickets = [ticket('a', 'P1', 'Open'), ticket('b', 'P9', 'Assigned'), ticket('c', 'P2', 'Resolved'), ticket('d', 'P3', 'Closed'), ...['e', 'f', 'g', 'h'].map((id) => ticket(id, 'P2', 'Open'))];
    render(<FacilityOperationsPanel assets={assets} tickets={tickets} />);
    expect(screen.getByText('7 assets')).toBeInTheDocument();
    expect(screen.getByText('6 active tickets')).toBeInTheDocument();
    expect(screen.getByText('14h')).toBeInTheDocument();
    expect(screen.getByText('Retired')).toBeInTheDocument();
    expect(screen.getByText('P9')).toBeInTheDocument();
    expect(screen.queryByText('TAG-7')).not.toBeInTheDocument();
    expect(screen.queryByText('Issue h')).not.toBeInTheDocument();
  });
});

describe('OrientationRequestsPanel', () => {
  const request = (id: string, status: OrientationRequest['status'], notes = ''): OrientationRequest => ({
    id, memberId: 'M', memberName: `Member ${id}`, memberEmail: `${id}@x.co`, preferredDate: '2027-03-04', preferredTime: '10:30', notes, status, createdAt: 'c', updatedAt: 'u'
  });

  it('shows a loading state, then the requests with notes and status', async () => {
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([request('1', 'pending', 'Knee injury'), request('2', 'confirmed')]);
    render(<OrientationRequestsPanel onToast={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading requests...');
    expect(await screen.findByText('Member 1')).toBeInTheDocument();
    expect(screen.getByText('Knee injury')).toBeInTheDocument();
    expect(screen.getAllByText(/at 10:30 \(studio local time\)/)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /confirm/i })).toHaveLength(1);
  });

  it('shows an empty state', async () => {
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
    render(<OrientationRequestsPanel onToast={vi.fn()} />);
    expect(await screen.findByText('No orientation requests have been submitted.')).toBeInTheDocument();
  });

  it('reports a load failure, with a generic message for non-Error failures', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getOrientationRequests').mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    const { unmount } = render(<OrientationRequestsPanel onToast={onToast} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith('Orientation requests unavailable', 'Forbidden', 'error');
    unmount();
    render(<OrientationRequestsPanel onToast={onToast} />);
    await screen.findByRole('alert');
    expect(onToast).toHaveBeenLastCalledWith('Orientation requests unavailable', 'Could not load requests.', 'error');
  });

  it('ignores results that arrive after unmounting', async () => {
    const onToast = vi.fn();
    const ok = deferred<OrientationRequest[]>();
    const failed = deferred<OrientationRequest[]>();
    vi.spyOn(apiService, 'getOrientationRequests').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    render(<OrientationRequestsPanel onToast={onToast} />).unmount();
    render(<OrientationRequestsPanel onToast={onToast} />).unmount();
    await act(async () => { ok.resolve([request('1', 'pending')]); failed.reject(new Error('late')); });
    expect(onToast).not.toHaveBeenCalled();
  });

  it('confirms and declines requests, and reports update failures', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([request('1', 'pending'), request('2', 'pending'), request('3', 'pending')]);
    const update = vi.spyOn(apiService, 'updateOrientationRequestStatus')
      .mockResolvedValueOnce(request('1', 'confirmed'))
      .mockResolvedValueOnce(request('2', 'declined'))
      .mockRejectedValueOnce(new Error('Pending orientation request was not found'))
      .mockRejectedValueOnce('boom');
    render(<OrientationRequestsPanel onToast={onToast} />);
    await screen.findByText('Member 1');
    const card = (name: string) => screen.getByText(name).closest('article') as HTMLElement;

    await userEvent.click(within(card('Member 1')).getByRole('button', { name: /confirm/i }));
    expect(onToast).toHaveBeenCalledWith('Orientation confirmed', "Member 1's preferred orientation time was confirmed.", 'success');
    expect(within(card('Member 1')).getByText('Status: confirmed')).toBeInTheDocument();

    await userEvent.click(within(card('Member 2')).getByRole('button', { name: /decline/i }));
    expect(onToast).toHaveBeenCalledWith('Orientation declined', "Member 2's preferred orientation time was declined.", 'success');

    await userEvent.click(within(card('Member 3')).getByRole('button', { name: /confirm/i }));
    expect(onToast).toHaveBeenCalledWith('Request could not be updated', 'Pending orientation request was not found', 'error');
    await userEvent.click(within(card('Member 3')).getByRole('button', { name: /decline/i }));
    expect(onToast).toHaveBeenLastCalledWith('Request could not be updated', 'Please try again.', 'error');
    expect(update).toHaveBeenCalledTimes(4);
  });

  it('disables the buttons while an update is in flight', async () => {
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([request('1', 'pending')]);
    const pending = deferred<OrientationRequest>();
    vi.spyOn(apiService, 'updateOrientationRequestStatus').mockReturnValue(pending.promise);
    render(<OrientationRequestsPanel onToast={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /confirm/i }));
    expect(screen.getByRole('button', { name: /confirm/i })).toBeDisabled();
    await act(async () => pending.resolve(request('1', 'confirmed')));
  });
});

describe('TeamAccessPanel', () => {
  const account = (id: string, active = true, role: StaffAccount['role'] = 'staff'): StaffAccount => ({ id, email: `${id}@x.co`, role, studioId: 's', active, createdAt: 'c' });

  it('lists accounts and goes back to the directory', async () => {
    const onBack = vi.fn();
    vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([account('u1'), account('u2', false, 'franchise-owner')]);
    render(<TeamAccessPanel onBack={onBack} />);
    expect(screen.getByText('Loading team accounts…')).toBeInTheDocument();
    expect(await screen.findByText('u1@x.co')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(onBack).toHaveBeenCalled();
  });

  it('shows an empty state and load errors', async () => {
    vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    const first = render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(await screen.findByText('No staff accounts have been created.')).toBeInTheDocument();
    first.unmount();
    const second = render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    second.unmount();
    render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Staff accounts could not be loaded.');
  });

  it('ignores load results that arrive after unmounting', async () => {
    const ok = deferred<StaffAccount[]>();
    const failed = deferred<StaffAccount[]>();
    vi.spyOn(apiService, 'getStaffAccounts').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    render(<TeamAccessPanel onBack={vi.fn()} />).unmount();
    render(<TeamAccessPanel onBack={vi.fn()} />).unmount();
    await act(async () => { ok.resolve([account('late')]); failed.reject(new Error('late')); });
    expect(screen.queryByText('late@x.co')).not.toBeInTheDocument();
  });

  it('creates an account with the chosen role, clears the form, and reloads', async () => {
    const list = vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValueOnce([]).mockResolvedValueOnce([account('new', true, 'franchise-owner')]);
    const create = vi.spyOn(apiService, 'createStaffAccount').mockResolvedValue(account('new'));
    render(<TeamAccessPanel onBack={vi.fn()} />);
    await screen.findByText('No staff accounts have been created.');
    await userEvent.type(screen.getByLabelText('Email'), 'new@x.co');
    await userEvent.type(screen.getByLabelText(/initial password/i), 'long-enough-password');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'franchise-owner');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(create).toHaveBeenCalledWith({ email: 'new@x.co', password: 'long-enough-password', role: 'franchise-owner' });
    expect(await screen.findByText('new@x.co')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reports create failures and reload failures', async () => {
    vi.spyOn(apiService, 'getStaffAccounts')
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Reload failed'))
      .mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'createStaffAccount')
      .mockRejectedValueOnce(new Error('An account already exists for this email address'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValue(account('x'));
    render(<TeamAccessPanel onBack={vi.fn()} />);
    await screen.findByText('No staff accounts have been created.');
    const submit = async () => {
      await userEvent.clear(screen.getByLabelText('Email'));
      await userEvent.type(screen.getByLabelText('Email'), 'dup@x.co');
      await userEvent.clear(screen.getByLabelText(/initial password/i));
      await userEvent.type(screen.getByLabelText(/initial password/i), 'long-enough-password');
      await userEvent.click(screen.getByRole('button', { name: /create account/i }));
    };
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('An account already exists for this email address');
    await submit();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Staff account could not be created.'));
    await submit();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Reload failed'));
    await submit();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Staff accounts could not be loaded.'));
  });

  it('resets passwords (12+ characters) and toggles accounts, reporting failures', async () => {
    vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([account('u1'), account('u2')]);
    const update = vi.spyOn(apiService, 'updateStaffAccount')
      .mockResolvedValueOnce(account('u1'))
      .mockResolvedValueOnce(account('u1', false))
      .mockRejectedValueOnce(new Error('Staff account not found'))
      .mockRejectedValueOnce('boom');
    render(<TeamAccessPanel onBack={vi.fn()} />);
    await screen.findByText('u1@x.co');
    const reset = within(screen.getByText('u1@x.co').closest('tr') as HTMLElement).getByRole('button', { name: /reset/i });
    const input = screen.getByLabelText('New password for u1@x.co');
    expect(reset).toBeDisabled();
    await userEvent.type(input, 'short');
    expect(reset).toBeDisabled();
    await userEvent.type(input, '-but-now-long');
    await userEvent.click(reset);
    expect(update).toHaveBeenNthCalledWith(1, 'u1', { password: 'short-but-now-long' });
    expect(input).toHaveValue('');

    const u1Row = screen.getByText('u1@x.co').closest('tr') as HTMLElement;
    await userEvent.click(within(u1Row).getByRole('button', { name: 'Disable' }));
    expect(update).toHaveBeenNthCalledWith(2, 'u1', { active: false });
    expect(await within(u1Row).findByText('Disabled')).toBeInTheDocument();
    expect(within(screen.getByText('u2@x.co').closest('tr') as HTMLElement).getByText('Active')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Enable' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Staff account not found');
    await userEvent.click(screen.getByRole('button', { name: 'Enable' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Staff account could not be updated.'));
  });
});
