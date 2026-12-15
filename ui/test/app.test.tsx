import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { apiService } from '../src/services/apiService';
import type { AuthenticatedUser, EnrollmentResult, Member } from '../src/types';
import { makeMember, makeStudio, makeUser } from './helpers';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));

const studio = makeStudio();
const anna = makeMember({ id: 'M-ANNA', name: 'Anna Admin-View' });
const ben = makeMember({ id: 'M-BEN', name: 'Ben Pending', duplicateReview: { status: 'review_required', candidateMemberIds: [] } }, { status: 'pending', paymentStatus: 'pending' });

function session(user: AuthenticatedUser | null) {
  vi.spyOn(apiService, 'getCurrentUser').mockResolvedValue(user ? { user, csrfToken: 'c' } : null);
}

beforeEach(() => {
  vi.spyOn(apiService, 'checkHealth').mockResolvedValue(true);
  vi.spyOn(apiService, 'getStudioDetails').mockResolvedValue(studio);
  vi.spyOn(apiService, 'getMembers').mockResolvedValue([anna, ben]);
  vi.spyOn(apiService, 'getMember').mockResolvedValue(anna);
  vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [] });
  vi.spyOn(apiService, 'getLicense').mockResolvedValue({ status: 'active' } as never);
  vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
  vi.spyOn(apiService, 'getAccessPass').mockResolvedValue({ token: 't', expiresAt: '2027-01-01T00:00:00.000Z' });
  vi.spyOn(apiService, 'getClassBookings').mockResolvedValue([]);
  vi.spyOn(apiService, 'getMyWaitlistedClasses').mockResolvedValue([]);
  vi.spyOn(apiService, 'getEnrollmentPlans').mockResolvedValue([{ id: 'Gold', name: 'Gold', monthlyPrice: 89, description: 'd', perks: [] }]);
  vi.spyOn(apiService, 'getEnrollmentWaiver').mockResolvedValue({ version: 'v1', text: 'w', legalReviewRequired: false });
});

const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

describe('restoring the session', () => {
  it('shows a loading state, then sign-in for visitors, with the API status', async () => {
    session(null);
    vi.spyOn(apiService, 'checkHealth').mockResolvedValue(false);
    render(<App />);
    expect(screen.getByText('Connecting to Gym Studio Database...')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText('API Offline')).toBeInTheDocument();
  });

  it('restores an admin session into the dashboard', async () => {
    session(makeUser('admin'));
    render(<App />);
    expect(await screen.findByText('Membership Management')).toBeInTheDocument();
    expect(screen.getByText('Anna Admin-View')).toBeInTheDocument();
    expect(screen.getByText('Live DB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /manage team access/i })).toBeInTheDocument();
  });

  it('gives a franchise owner a read-only directory', async () => {
    session(makeUser('franchise-owner'));
    render(<App />);
    expect(await screen.findByText('Membership Management')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /enroll new member/i })).not.toBeInTheDocument();
    expect(within(row('Anna Admin-View')).queryByTitle(/edit/i)).not.toBeInTheDocument();
  });

  it('restores a member session into the portal with only their record', async () => {
    session(makeUser('member', { memberId: 'M-ANNA' }));
    render(<App />);
    expect(await screen.findByText('Workout Streak')).toBeInTheDocument();
    expect(apiService.getMember).toHaveBeenCalledWith('M-ANNA');
    expect(apiService.getMembers).not.toHaveBeenCalled();
  });

  it('explains when a member account has no member record', async () => {
    session(makeUser('member', { memberId: 'M-GONE' }));
    vi.spyOn(apiService, 'getMember').mockResolvedValue(undefined);
    render(<App />);
    expect(await screen.findByText('Membership not found')).toBeInTheDocument();
  });

  it('falls back to sign-in when restoring fails, including a member login without a membership', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    session(makeUser('member', { memberId: null }));
    vi.spyOn(apiService, 'getMembers').mockRejectedValue(new Error('You are not authorized to perform this action'));
    render(<App />);
    await waitFor(() => expect(error).toHaveBeenCalledWith('Failed to restore the authenticated session', expect.any(Error)));
    expect(apiService.getMembers).toHaveBeenCalled();
  });
});

describe('signing in and out', () => {
  it('signs in and loads the dashboard, then signs out', async () => {
    session(null);
    vi.spyOn(apiService, 'login').mockResolvedValue({ user: makeUser('staff'), csrfToken: 'c' });
    const logout = vi.spyOn(apiService, 'logout').mockResolvedValue(undefined);
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email address'), 'staff@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Membership Management')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(logout).toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('reports a failed sign-out', async () => {
    session(makeUser('admin'));
    vi.spyOn(apiService, 'logout').mockRejectedValueOnce(new Error('Sign-out failed upstream')).mockRejectedValueOnce('boom');
    render(<App />);
    await screen.findByText('Membership Management');
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(await screen.findByText('Sign-out failed upstream')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(await screen.findByText('Unable to end the session.')).toBeInTheDocument();
    expect(screen.getByText('Membership Management')).toBeInTheDocument();
  });
});

describe('toasts', () => {
  it('dismisses on click and disappears by itself after 4 seconds', async () => {
    const timers: Array<() => void> = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
      if (delay === 4000) { timers.push(callback); return 0; }
      return realSetTimeout(callback, delay, ...args);
    }) as never);
    session(makeUser('admin'));
    vi.spyOn(apiService, 'logout').mockRejectedValue(new Error('Toast one'));
    render(<App />);
    await screen.findByText('Membership Management');
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(await screen.findAllByText('Toast one')).toHaveLength(2);
    await userEvent.click(screen.getAllByText('Toast one')[0].closest('.toast-item')!.querySelector('button')!);
    expect(screen.getAllByText('Toast one')).toHaveLength(1);
    await act(async () => timers.forEach((run) => run()));
    expect(screen.queryByText('Toast one')).not.toBeInTheDocument();
  });
});

describe('admin actions', () => {
  beforeEach(() => session(makeUser('admin')));

  it('saves member edits and refreshes the directory', async () => {
    const update = vi.spyOn(apiService, 'updateMember').mockResolvedValue(anna);
    vi.spyOn(apiService, 'getMembers').mockResolvedValueOnce([anna, ben]).mockResolvedValue([{ ...anna, name: 'Anna Renamed' }, ben]);
    render(<App />);
    await screen.findByText('Anna Admin-View');
    await userEvent.click(within(row('Anna Admin-View')).getByTitle('Edit Membership Details'));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(update).toHaveBeenCalledWith('M-ANNA', expect.any(Object));
    expect(await screen.findByText('Anna Renamed')).toBeInTheDocument();
  });

  it('records duplicate reviews, renewals, activations, and deletions, reporting failures', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(apiService, 'reviewMemberDuplicate').mockResolvedValueOnce({ ...ben, duplicateReview: { status: 'reviewed', candidateMemberIds: [] } }).mockRejectedValueOnce(new Error('Review rejected')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'quickRenew').mockResolvedValueOnce({ ...anna, membership: { ...anna.membership, endDate: '2099-01-01' } }).mockRejectedValueOnce(new Error('Renewal rejected')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'activateMember').mockResolvedValueOnce({ ...ben, membership: { ...ben.membership, status: 'active', paymentStatus: 'paid' } }).mockRejectedValueOnce(new Error('Activation rejected')).mockRejectedValueOnce('boom');
    render(<App />);
    await screen.findByText('Ben Pending');

    await userEvent.click(within(row('Ben Pending')).getByRole('button', { name: /mark duplicate review complete/i }));
    expect(await screen.findByText('Ben Pending is marked as reviewed.')).toBeInTheDocument();

    await userEvent.click(within(row('Anna Admin-View')).getByTitle(/renew/i));
    expect(await screen.findByText("Extended Anna Admin-View's membership through 2099-01-01.")).toBeInTheDocument();
    await userEvent.click(within(row('Anna Admin-View')).getByTitle(/renew/i));
    expect(await screen.findByText('Renewal rejected')).toBeInTheDocument();
    await userEvent.click(within(row('Anna Admin-View')).getByTitle(/renew/i));
    expect(await screen.findByText('Failed to renew membership.')).toBeInTheDocument();

    await userEvent.click(within(row('Ben Pending')).getByTitle(/activate/i));
    expect(await screen.findByText('Ben Pending was activated after offline payment confirmation.')).toBeInTheDocument();
  });

  it('reports duplicate-review and activation failures', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(apiService, 'reviewMemberDuplicate').mockRejectedValueOnce(new Error('Review rejected')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'activateMember').mockRejectedValueOnce(new Error('Activation rejected')).mockRejectedValueOnce('boom');
    render(<App />);
    await screen.findByText('Ben Pending');
    const review = () => within(row('Ben Pending')).getByRole('button', { name: /mark duplicate review complete/i });
    await userEvent.click(review());
    expect(await screen.findByText('Review rejected')).toBeInTheDocument();
    await userEvent.click(review());
    expect(await screen.findByText('The review could not be saved.')).toBeInTheDocument();
    await userEvent.click(within(row('Ben Pending')).getByTitle(/activate/i));
    expect(await screen.findByText('Activation rejected')).toBeInTheDocument();
    await userEvent.click(within(row('Ben Pending')).getByTitle(/activate/i));
    expect(await screen.findByText('Membership could not be activated.')).toBeInTheDocument();
  });

  it('deletes members, naming them (or their ID) in the confirmation, and reports failures', async () => {
    const nameless = makeMember({ id: 'M-NONAME', name: '' });
    vi.spyOn(apiService, 'getMembers').mockResolvedValueOnce([anna, nameless]).mockResolvedValueOnce([nameless]).mockResolvedValueOnce([]);
    vi.spyOn(apiService, 'deleteMember').mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('x'));
    render(<App />);
    await screen.findByText('Anna Admin-View');
    await userEvent.click(within(row('Anna Admin-View')).getByTitle(/delete/i));
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(await screen.findByText('Removed record for Anna Admin-View.')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle(/delete/i));
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(await screen.findByText('Removed record for M-NONAME.')).toBeInTheDocument();
  });

  it('reports a failed deletion', async () => {
    vi.spyOn(apiService, 'deleteMember').mockRejectedValue(new Error('x'));
    render(<App />);
    await screen.findByText('Anna Admin-View');
    await userEvent.click(within(row('Anna Admin-View')).getByTitle(/delete/i));
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(await screen.findByText('Failed to delete member.')).toBeInTheDocument();
  });

  it('resets the demo data and reports failures', async () => {
    vi.spyOn(apiService, 'resetData').mockResolvedValueOnce({ members: [ben], studio }).mockRejectedValueOnce(new Error('x'));
    render(<App />);
    await screen.findByText('Anna Admin-View');
    await userEvent.click(screen.getByRole('button', { name: /reset demo data/i }));
    expect(await screen.findByText('Restored initial stub gym members and studio details.')).toBeInTheDocument();
    expect(screen.queryByText('Anna Admin-View')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /reset demo data/i }));
    expect(await screen.findByText('Failed to reset database.')).toBeInTheDocument();
  });
});

describe('member actions', () => {
  it('saves profile edits and lifecycle changes back into the portal', async () => {
    session(makeUser('member', { memberId: 'M-ANNA' }));
    const paused = makeMember({ id: 'M-ANNA', name: 'Anna Admin-View' }, { status: 'frozen', freeze: { startDate: '2000-01-01', endDate: '2999-01-01', reason: 'travel' } });
    vi.spyOn(apiService, 'getMember').mockResolvedValue(paused);
    vi.spyOn(apiService, 'updateMember').mockResolvedValue({ ...paused, phone: '555-7777' });
    vi.spyOn(apiService, 'resumeMembership').mockResolvedValue({ ...paused, membership: { ...paused.membership, status: 'active', freeze: undefined } });
    render(<App />);
    await screen.findByText('Workout Streak');
    await userEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    await userEvent.click(screen.getByRole('button', { name: /update profile/i }));
    expect(await screen.findByText('555-7777')).toBeInTheDocument();
    expect(apiService.getMembers).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Resume early' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resume early' })).not.toBeInTheDocument());
  });
});

describe('enrollment', () => {
  const enrolled = (memberOverrides: Partial<Member> = {}): EnrollmentResult => ({
    enrollmentId: 'ENR-1', memberId: 'M-NEW', status: 'PENDING_PAYMENT', paymentStatus: 'NOT_CONFIGURED', walletPassStatus: 'NOT_PROVISIONED',
    identityReviewRequired: false, csrfToken: 'c', user: makeUser('member', { memberId: 'M-NEW' }),
    member: makeMember({ id: 'M-NEW', name: 'New Joiner', ...memberOverrides }, { status: 'pending', paymentStatus: 'pending' })
  } as EnrollmentResult);

  async function completeWizard() {
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await userEvent.type(screen.getByLabelText(/full name \*/i), 'New Joiner');
    await userEvent.type(screen.getByLabelText(/email address/i), 'new@example.com');
    await userEvent.type(screen.getByLabelText(/phone number/i), '555-0102');
    const dob = screen.getByLabelText(/date of birth/i);
    await userEvent.type(dob, '1990-01-01');
    await userEvent.type(screen.getByLabelText(/create password/i), 'long-enough-password');
    await userEvent.type(screen.getByLabelText(/confirm password/i), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: /continue/i }));
    for (const fieldset of screen.getAllByRole('group')) await userEvent.click(fieldset.querySelectorAll('input')[1]);
    await userEvent.click(screen.getByRole('button', { name: /continue/i }));
    await userEvent.click(screen.getByLabelText(/agree to the sample activity waiver/i));
    await userEvent.click(screen.getByLabelText(/accept this membership summary/i));
    await userEvent.type(screen.getByLabelText(/type your full name as your signature/i), 'New Joiner');
    await userEvent.click(screen.getByRole('button', { name: /save enrollment/i }));
    await userEvent.click(await screen.findByRole('button', { name: 'Return to studio' }));
  }

  it('signs a new visitor into the portal after enrolling', { timeout: 30_000 }, async () => {
    session(null);
    vi.spyOn(apiService, 'submitEnrollment').mockResolvedValue(enrolled());
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    await userEvent.click(screen.getAllByRole('button', { name: /join the studio/i })[0]);
    await completeWizard();
    expect(await screen.findByText('Workout Streak')).toBeInTheDocument();
    expect(screen.getByText('member@example.com · member')).toBeInTheDocument();
  });

  it('shows "membership not found" if studio details could not be loaded before enrolling', { timeout: 30_000 }, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    session(null);
    vi.spyOn(apiService, 'getStudioDetails').mockRejectedValue(new Error('studio down'));
    vi.spyOn(apiService, 'submitEnrollment').mockResolvedValue(enrolled());
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    await userEvent.click(screen.getAllByRole('button', { name: /join the studio/i })[0]);
    await completeWizard();
    expect(await screen.findByText('Membership not found')).toBeInTheDocument();
  });

  it('refreshes the directory after staff enroll someone, and warns if the refresh fails', { timeout: 60_000 }, async () => {
    session(makeUser('staff'));
    vi.spyOn(apiService, 'submitEnrollment').mockResolvedValue(enrolled());
    const getMembers = vi.spyOn(apiService, 'getMembers')
      .mockResolvedValueOnce([anna])
      .mockResolvedValueOnce([anna, enrolled().member])
      .mockRejectedValueOnce(new Error('Directory refresh failed'))
      .mockRejectedValueOnce('boom');
    render(<App />);
    await screen.findByText('Anna Admin-View');
    await userEvent.click(screen.getByRole('button', { name: /enroll new member/i }));
    await completeWizard();
    expect(await screen.findByText('New Joiner')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^enroll member$/i }));
    await completeWizard();
    expect(await screen.findByText('Directory refresh failed')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^enroll member$/i }));
    await completeWizard();
    expect(await screen.findByText('Member directory refresh failed.')).toBeInTheDocument();
    expect(getMembers).toHaveBeenCalledTimes(4);
  });

  it('closes the wizard without enrolling', async () => {
    session(null);
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    // The sign-in card's button (the header has one too).
    await userEvent.click(screen.getAllByRole('button', { name: /join the studio/i })[1]);
    expect(await screen.findByRole('heading', { name: 'Start your membership' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to studio' }));
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
