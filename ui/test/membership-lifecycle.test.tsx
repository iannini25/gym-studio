import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MembershipLifecyclePanel } from '../src/components/member/MembershipLifecyclePanel';
import { apiService } from '../src/services/apiService';
import type { Member } from '../src/types';
import { daysFromToday, makeMember, TODAY } from './helpers';

function setup(member: Member) {
  const onMemberChanged = vi.fn();
  const onToast = vi.fn();
  render(<MembershipLifecyclePanel member={member} onMemberChanged={onMemberChanged} onToast={onToast} />);
  return { onMemberChanged, onToast };
}

const dialog = () => screen.getByRole('form');
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('available actions', () => {
  it('offers pause, upgrade, downgrade, and cancel on a current paid membership', () => {
    setup(makeMember());
    for (const name of ['Pause membership', 'Upgrade plan', 'Downgrade plan', 'Cancel']) expect(button(name)).toBeInTheDocument();
  });

  it('offers no upgrade on the top tier and no downgrade on the lowest', () => {
    const { rerender } = render(<MembershipLifecyclePanel member={makeMember({}, { tier: 'VIP' })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Upgrade plan' })).not.toBeInTheDocument();
    rerender(<MembershipLifecyclePanel member={makeMember({}, { tier: 'Basic' })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Downgrade plan' })).not.toBeInTheDocument();
  });

  it('explains when no change is available', () => {
    setup(makeMember({}, { status: 'pending', paymentStatus: 'pending' }));
    expect(screen.getByText('Membership changes are unavailable while this membership is pending or unpaid.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('offers nothing once the term has ended', () => {
    setup(makeMember({}, { endDate: daysFromToday(-1) }));
    expect(screen.queryByRole('button', { name: 'Pause membership' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });
});

describe('pausing', () => {
  it('schedules a pause with the chosen dates and reason', async () => {
    const updated = makeMember({}, { status: 'frozen' });
    const freeze = vi.spyOn(apiService, 'freezeMembership').mockResolvedValue(updated);
    const { onMemberChanged, onToast } = setup(makeMember());
    await userEvent.click(button('Pause membership'));
    expect(dialog()).toHaveAccessibleName('Pause membership');
    const [start, resume] = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
    expect(start).toHaveValue(TODAY);
    expect(resume).toHaveValue(daysFromToday(14));

    // Moving the start later pushes the resume date to at least 14 days after it.
    fireEvent.change(start, { target: { value: daysFromToday(10) } });
    expect(resume).toHaveValue(daysFromToday(24));
    // Moving the start earlier keeps a resume date that is already far enough out.
    fireEvent.change(start, { target: { value: daysFromToday(2) } });
    expect(resume).toHaveValue(daysFromToday(24));
    // Clearing the start leaves the resume date alone and lifts its minimum.
    fireEvent.change(start, { target: { value: '' } });
    expect(resume).not.toHaveAttribute('min');
    fireEvent.change(start, { target: { value: TODAY } });
    fireEvent.change(resume, { target: { value: daysFromToday(30) } });
    await userEvent.selectOptions(screen.getByLabelText('Reason'), 'medical');
    await userEvent.click(button('Schedule pause'));

    expect(freeze).toHaveBeenCalledWith('MEM-T1', { startDate: TODAY, endDate: daysFromToday(30), reason: 'medical' });
    expect(onMemberChanged).toHaveBeenCalledWith(updated);
    expect(onToast).toHaveBeenCalledWith('Pause scheduled', expect.stringContaining('Studio access will pause from'), 'info');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('shows an active pause, a reminder near its end, and resumes early', async () => {
    const resume = vi.spyOn(apiService, 'resumeMembership').mockResolvedValue(makeMember());
    const { onToast } = setup(makeMember({}, { status: 'frozen', freeze: { startDate: daysFromToday(-10), endDate: daysFromToday(1), reason: 'travel' } }));
    expect(screen.getByText(/Access paused:/)).toBeInTheDocument();
    expect(screen.getByText(/your pause ends in 1 day\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause membership' })).not.toBeInTheDocument();
    await userEvent.click(button('Resume early'));
    expect(resume).toHaveBeenCalledWith('MEM-T1');
    expect(onToast).toHaveBeenCalledWith('Pause ended', expect.any(String), 'success');
  });

  it('uses "days" in the reminder and shows none when the end is further away', () => {
    const { rerender } = render(<MembershipLifecyclePanel member={makeMember({}, { status: 'frozen', freeze: { startDate: daysFromToday(-5), endDate: daysFromToday(3), reason: 'travel' } })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.getByText(/your pause ends in 3 days\./)).toBeInTheDocument();
    rerender(<MembershipLifecyclePanel member={makeMember({}, { status: 'frozen', freeze: { startDate: daysFromToday(-5), endDate: daysFromToday(10), reason: 'travel' } })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.queryByText(/your pause ends in/)).not.toBeInTheDocument();
    rerender(<MembershipLifecyclePanel member={makeMember({}, { status: 'frozen', freeze: { startDate: daysFromToday(-5), endDate: TODAY, reason: 'travel' } })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.queryByText(/your pause ends in/)).not.toBeInTheDocument();
  });

  it('lets a member call off a scheduled pause, and reports resume failures', async () => {
    vi.spyOn(apiService, 'resumeMembership').mockRejectedValueOnce(new Error('This membership has no scheduled or active pause')).mockRejectedValueOnce('boom');
    const { onToast } = setup(makeMember({}, { freeze: { startDate: daysFromToday(5), endDate: daysFromToday(20), reason: 'travel' } }));
    expect(screen.getByText(/Pause scheduled:/)).toBeInTheDocument();
    expect(screen.queryByText(/your pause ends in/)).not.toBeInTheDocument();
    await userEvent.click(button('Cancel scheduled pause'));
    expect(onToast).toHaveBeenCalledWith('Resume failed', 'This membership has no scheduled or active pause', 'error');
    await userEvent.click(button('Cancel scheduled pause'));
    expect(onToast).toHaveBeenLastCalledWith('Resume failed', 'The pause could not be ended.', 'error');
  });
});

describe('plan changes', () => {
  it('schedules an upgrade to a higher tier for after the current term', async () => {
    const upgrade = vi.spyOn(apiService, 'upgradeMembership').mockResolvedValue(makeMember());
    const { onToast } = setup(makeMember({}, { tier: 'Silver' }));
    await userEvent.click(button('Upgrade plan'));
    expect(dialog()).toHaveAccessibleName('Schedule an upgrade');
    const options = Array.from((screen.getByLabelText('New plan') as HTMLSelectElement).options).map((option) => option.value);
    expect(options).toEqual(['Gold', 'Platinum', 'VIP']);
    await userEvent.selectOptions(screen.getByLabelText('New plan'), 'VIP');
    await userEvent.click(button('Schedule plan change'));
    expect(upgrade).toHaveBeenCalledWith('MEM-T1', 'VIP');
    expect(onToast).toHaveBeenCalledWith('Plan change scheduled', expect.stringContaining('VIP takes effect after your current term'), 'info');
  });

  it('schedules a downgrade to a lower tier', async () => {
    const downgrade = vi.spyOn(apiService, 'downgradeMembership').mockResolvedValue(makeMember());
    setup(makeMember({}, { tier: 'Gold' }));
    await userEvent.click(button('Downgrade plan'));
    expect(dialog()).toHaveAccessibleName('Schedule a downgrade');
    expect(Array.from((screen.getByLabelText('New plan') as HTMLSelectElement).options).map((option) => option.value)).toEqual(['Basic', 'Silver']);
    await userEvent.click(button('Schedule plan change'));
    expect(downgrade).toHaveBeenCalledWith('MEM-T1', 'Silver');
  });

  it('shows a scheduled change and cancels it, reporting failures', async () => {
    vi.spyOn(apiService, 'cancelScheduledPlanChange').mockResolvedValueOnce(makeMember()).mockRejectedValueOnce(new Error('There is no scheduled plan change to cancel')).mockRejectedValueOnce('boom');
    const { onToast } = setup(makeMember({}, { pendingPlanChange: { tier: 'VIP', effectiveDate: daysFromToday(31), requestedAt: 'r' } }));
    expect(screen.getByText(/VIP plan scheduled for/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause membership' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade plan' })).not.toBeInTheDocument();
    await userEvent.click(button('Cancel scheduled change'));
    expect(onToast).toHaveBeenCalledWith('Plan change cancelled', 'Your current plan will remain in place.', 'info');
    await userEvent.click(button('Cancel scheduled change'));
    expect(onToast).toHaveBeenLastCalledWith('Plan change could not be cancelled', 'There is no scheduled plan change to cancel', 'error');
    await userEvent.click(button('Cancel scheduled change'));
    expect(onToast).toHaveBeenLastCalledWith('Plan change could not be cancelled', 'Please try again.', 'error');
  });
});

describe('cancellation and retention offers', () => {
  it('schedules an end-of-term cancellation when the offer is declined', async () => {
    const cancel = vi.spyOn(apiService, 'cancelMembership').mockResolvedValue(makeMember());
    const { onToast } = setup(makeMember());
    await userEvent.click(button('Cancel'));
    expect(dialog()).toHaveAccessibleName('Cancel membership');
    expect(screen.getByText(/Take a 30-day pause instead/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Why are you leaving?'), 'relocation');
    await userEvent.click(button('Schedule cancellation'));
    expect(cancel).toHaveBeenCalledWith('MEM-T1', { reason: 'relocation', retentionOffer: 'declined' });
    expect(onToast).toHaveBeenCalledWith('Cancellation scheduled', expect.stringContaining('Your access remains available through'), 'warning');
  });

  it('offers a lower plan to members leaving over price, and records acceptance', async () => {
    const cancel = vi.spyOn(apiService, 'cancelMembership').mockResolvedValue(makeMember());
    const { onToast } = setup(makeMember({}, { tier: 'Gold' }));
    await userEvent.click(button('Cancel'));
    await userEvent.selectOptions(screen.getByLabelText('Why are you leaving?'), 'price');
    expect(screen.getByText(/Schedule a switch to Silver for your next term/)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/accept this offer/i));
    await userEvent.click(button('Accept offer'));
    expect(cancel).toHaveBeenCalledWith('MEM-T1', { reason: 'price', retentionOffer: 'downgrade', offerTier: 'Silver' });
    expect(onToast).toHaveBeenCalledWith('Lower plan scheduled', 'Silver is scheduled for your next term. No payment was processed.', 'success');
  });

  it('offers a pause instead when there is no lower plan, and records acceptance', async () => {
    const cancel = vi.spyOn(apiService, 'cancelMembership').mockResolvedValue(makeMember());
    const { onToast } = setup(makeMember({}, { tier: 'Basic' }));
    await userEvent.click(button('Cancel'));
    await userEvent.selectOptions(screen.getByLabelText('Why are you leaving?'), 'price');
    expect(screen.getByText(/Take a 30-day pause instead/)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/accept this offer/i));
    await userEvent.click(screen.getByLabelText(/continue with cancellation/i));
    await userEvent.click(screen.getByLabelText(/accept this offer/i));
    await userEvent.click(button('Accept offer'));
    expect(cancel).toHaveBeenCalledWith('MEM-T1', { reason: 'price', retentionOffer: 'pause' });
    expect(onToast).toHaveBeenCalledWith('Pause offer accepted', expect.any(String), 'success');
  });

  it('lets a paused member cancel and shows a scheduled cancellation', () => {
    const { rerender } = render(<MembershipLifecyclePanel member={makeMember({}, { status: 'frozen', freeze: { startDate: daysFromToday(-1), endDate: daysFromToday(20), reason: 'travel' } })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(button('Cancel')).toBeInTheDocument();
    rerender(<MembershipLifecyclePanel member={makeMember({}, { cancellation: { requestedAt: 'r', effectiveDate: daysFromToday(30), reason: 'price', status: 'requested' } })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.getByText(/Cancellation scheduled for/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    rerender(<MembershipLifecyclePanel member={makeMember({}, { cancellation: { requestedAt: 'r', reason: 'price', status: 'requested' } as never })} onMemberChanged={vi.fn()} onToast={vi.fn()} />);
    expect(screen.queryByText(/Cancellation scheduled for/)).not.toBeInTheDocument();
  });
});

describe('dialog behavior', () => {
  it('reports save failures and keeps the dialog open', async () => {
    vi.spyOn(apiService, 'freezeMembership').mockRejectedValueOnce(new Error('A freeze must be at least 14 days')).mockRejectedValueOnce('boom');
    const { onToast } = setup(makeMember());
    await userEvent.click(button('Pause membership'));
    await userEvent.click(button('Schedule pause'));
    expect(onToast).toHaveBeenCalledWith('Membership update failed', 'A freeze must be at least 14 days', 'error');
    expect(dialog()).toBeInTheDocument();
    await userEvent.click(button('Schedule pause'));
    expect(onToast).toHaveBeenLastCalledWith('Membership update failed', 'The request could not be saved.', 'error');
  });

  it('closes from Close, Keep current plan, and the backdrop, but not while saving or from inside', async () => {
    let finish!: (member: Member) => void;
    vi.spyOn(apiService, 'upgradeMembership').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    setup(makeMember());
    const backdrop = () => document.querySelector('.modal-backdrop') as HTMLElement;

    await userEvent.click(button('Upgrade plan'));
    await userEvent.click(button('Close'));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await userEvent.click(button('Upgrade plan'));
    await userEvent.click(button('Keep current plan'));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await userEvent.click(button('Upgrade plan'));
    fireEvent.mouseDown(dialog());
    expect(dialog()).toBeInTheDocument();
    fireEvent.mouseDown(backdrop());
    expect(screen.queryByRole('form')).not.toBeInTheDocument();

    await userEvent.click(button('Upgrade plan'));
    await userEvent.click(button('Schedule plan change'));
    expect(button('Saving…')).toBeDisabled();
    expect(button('Close')).toBeDisabled();
    fireEvent.mouseDown(backdrop());
    expect(dialog()).toBeInTheDocument();
    await act(async () => finish(makeMember()));
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
  });
});
