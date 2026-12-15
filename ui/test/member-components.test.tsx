import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ClassScheduleView } from '../src/components/member/ClassScheduleView';
import { DigitalPassCard } from '../src/components/member/DigitalPassCard';
import { EditProfileModal } from '../src/components/member/EditProfileModal';
import { OrientationRequestPanel } from '../src/components/member/OrientationRequestPanel';
import { StudioDetailsView } from '../src/components/member/StudioDetailsView';
import { apiService } from '../src/services/apiService';
import type { OrientationRequest, StudioClass } from '../src/types';
import { makeMember, makeStudio } from './helpers';

// The real library draws on a canvas, which jsdom does not provide.
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (token: string) => `data:image/png;base64,${token}`) } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('DigitalPassCard', () => {
  it('shows a rotating QR pass for an active member and refreshes it every 20 seconds', async () => {
    const intervals: Array<() => void> = [];
    vi.spyOn(window, 'setInterval').mockImplementation(((callback: () => void) => { intervals.push(callback); return 7; }) as never);
    const clear = vi.spyOn(window, 'clearInterval').mockImplementation(() => {});
    const pass = vi.spyOn(apiService, 'getAccessPass')
      .mockResolvedValueOnce({ token: 'first', expiresAt: '2027-01-01T10:00:30.000Z' })
      .mockResolvedValueOnce({ token: 'second', expiresAt: '2027-01-01T10:00:50.000Z' });
    const { unmount } = render(<DigitalPassCard member={makeMember()} />);
    expect(screen.getByLabelText('Preparing access QR code')).toBeInTheDocument();
    expect(await screen.findByAltText('Short-lived studio access QR code')).toHaveAttribute('src', 'data:image/png;base64,first');
    expect(screen.getByText(/Refreshes at/)).toBeInTheDocument();
    expect(screen.getByText(/present this rotating QR code/i)).toBeInTheDocument();
    await act(async () => intervals[0]());
    await waitFor(() => expect(screen.getByAltText('Short-lived studio access QR code')).toHaveAttribute('src', 'data:image/png;base64,second'));
    expect(pass).toHaveBeenCalledTimes(2);
    unmount();
    expect(clear).toHaveBeenCalledWith(7);
  });

  it('explains that access is unavailable for an inactive membership, without requesting a pass', () => {
    const pass = vi.spyOn(apiService, 'getAccessPass');
    render(<DigitalPassCard member={makeMember({}, { status: 'pending', paymentStatus: 'pending', tier: 'Diamond' as never })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Access is unavailable until the membership is active and paid.');
    expect(screen.getByText('Access QR')).toBeInTheDocument();
    expect(pass).not.toHaveBeenCalled();
  });

  it('shows why a pass could not be issued, with a generic message for non-Error failures', async () => {
    vi.spyOn(apiService, 'getAccessPass').mockRejectedValueOnce(new Error('An active, paid membership is required')).mockRejectedValueOnce('boom');
    const first = render(<DigitalPassCard member={makeMember()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('An active, paid membership is required');
    expect(screen.queryByLabelText('Preparing access QR code')).not.toBeInTheDocument();
    first.unmount();
    render(<DigitalPassCard member={makeMember()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The access pass could not be issued.');
  });

  it('ignores pass results that arrive after unmounting', async () => {
    const ok = deferred<{ token: string; expiresAt: string }>();
    const failed = deferred<{ token: string; expiresAt: string }>();
    vi.spyOn(apiService, 'getAccessPass').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    render(<DigitalPassCard member={makeMember()} />).unmount();
    render(<DigitalPassCard member={makeMember()} />).unmount();
    await act(async () => { ok.resolve({ token: 'late', expiresAt: 'x' }); failed.reject(new Error('late')); });
    expect(screen.queryByAltText('Short-lived studio access QR code')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('EditProfileModal', () => {
  const member = makeMember({ emergencyContact: { name: 'Pat', phone: '555-1', relation: 'Partner' } });
  const inputs = () => Array.from(document.querySelectorAll('.modal-body input')) as HTMLInputElement[];

  it('renders nothing when closed', () => {
    const { container } = render(<EditProfileModal isOpen={false} member={member} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('edits phone and emergency contact; the email stays read-only', async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(<EditProfileModal isOpen member={member} onClose={onClose} onSave={onSave} />);
    const [email, phone, contactName, contactPhone, relation] = inputs();
    expect(email).toHaveAttribute('readonly');
    await userEvent.clear(phone);
    await userEvent.type(phone, '555-9999');
    await userEvent.type(contactName, 'ricia');
    await userEvent.type(contactPhone, '2');
    await userEvent.clear(relation);
    await userEvent.click(screen.getByRole('button', { name: /update profile/i }));
    expect(onSave).toHaveBeenCalledWith({ email: member.email, phone: '555-9999', emergencyContact: { name: 'Patricia', phone: '555-12', relation: 'Emergency Contact' } });
    expect(onClose).toHaveBeenCalled();
  });

  it('handles a member without an emergency contact, or no member at all', () => {
    const { rerender } = render(<EditProfileModal isOpen member={makeMember({ emergencyContact: undefined as never })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(inputs()[2]).toHaveValue('');
    rerender(<EditProfileModal isOpen member={undefined as never} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByText('Update My Contact Profile')).toBeInTheDocument();
  });

  it('closes from cancel, the icon, and the backdrop, but not from the dialog body', async () => {
    const onClose = vi.fn();
    render(<EditProfileModal isOpen member={member} onClose={onClose} onSave={vi.fn()} />);
    await userEvent.click(screen.getByText(/keep your contact/i));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(document.querySelector('.modal-header .btn-icon') as HTMLElement);
    await userEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('OrientationRequestPanel (member)', () => {
  const request = (id: string, status: OrientationRequest['status'], notes = ''): OrientationRequest => ({
    id, memberId: 'MEM-T1', memberName: 'Test Member', memberEmail: 't@x.co', preferredDate: '2027-03-04', preferredTime: '09:15', notes, status, createdAt: 'c', updatedAt: 'u'
  });
  const dateInput = () => document.querySelector('input[type="date"]') as HTMLInputElement;
  const timeInput = () => document.querySelector('input[type="time"]') as HTMLInputElement;

  it('submits a request once a date and time are chosen, then shows it as awaiting confirmation', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getMyOrientationRequests').mockResolvedValue([request('old', 'declined')]);
    const create = vi.spyOn(apiService, 'createOrientationRequest').mockResolvedValue(request('new', 'pending', 'Bad knee'));
    render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your orientation requests...');
    const submit = await screen.findByRole('button', { name: 'Request orientation' });
    expect(screen.getByText('Previous requests')).toBeInTheDocument();
    expect(submit).toBeDisabled();
    fireEvent.change(dateInput(), { target: { value: '2027-03-04' } });
    expect(submit).toBeDisabled();
    fireEvent.change(timeInput(), { target: { value: '09:15' } });
    await userEvent.type(screen.getByPlaceholderText(/brief note/i), 'Bad knee');
    await userEvent.click(submit);
    expect(create).toHaveBeenCalledWith({ preferredDate: '2027-03-04', preferredTime: '09:15', notes: 'Bad knee' });
    expect(onToast).toHaveBeenCalledWith('Request submitted', expect.any(String), 'success');
    expect(await screen.findByText('Awaiting staff confirmation')).toBeInTheDocument();
    expect(screen.getByText('Bad knee')).toBeInTheDocument();
  });

  it('shows progress while submitting and reports submission failures', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getMyOrientationRequests').mockResolvedValue([]);
    const pending = deferred<OrientationRequest>();
    vi.spyOn(apiService, 'createOrientationRequest').mockReturnValueOnce(pending.promise).mockRejectedValueOnce('boom');
    render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />);
    await screen.findByRole('button', { name: 'Request orientation' });
    expect(screen.queryByText('Previous requests')).not.toBeInTheDocument();
    fireEvent.change(dateInput(), { target: { value: '2027-03-04' } });
    fireEvent.change(timeInput(), { target: { value: '09:15' } });
    await userEvent.click(screen.getByRole('button', { name: 'Request orientation' }));
    expect(screen.getByRole('button', { name: 'Submitting request...' })).toBeDisabled();
    await act(async () => pending.reject(new Error('You already have a pending orientation request')));
    expect(onToast).toHaveBeenCalledWith('Request could not be submitted', 'You already have a pending orientation request', 'error');
    await userEvent.click(screen.getByRole('button', { name: 'Request orientation' }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Request could not be submitted', 'Please try again.', 'error'));
  });

  it('cancels a pending request and reports cancel failures', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getMyOrientationRequests').mockResolvedValue([request('p', 'pending'), request('c', 'confirmed')]);
    const pending = deferred<OrientationRequest>();
    vi.spyOn(apiService, 'cancelOrientationRequest')
      .mockRejectedValueOnce(new Error('Pending orientation request was not found'))
      .mockRejectedValueOnce('boom')
      .mockReturnValueOnce(pending.promise);
    render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />);
    const cancel = await screen.findByRole('button', { name: /cancel/i });
    await userEvent.click(cancel);
    expect(onToast).toHaveBeenCalledWith('Request could not be cancelled', 'Pending orientation request was not found', 'error');
    await userEvent.click(cancel);
    expect(onToast).toHaveBeenLastCalledWith('Request could not be cancelled', 'Please try again.', 'error');
    await userEvent.click(cancel);
    expect(cancel).toBeDisabled();
    await act(async () => pending.resolve(request('p', 'cancelled')));
    expect(onToast).toHaveBeenLastCalledWith('Request cancelled', expect.any(String), 'info');
    expect(await screen.findByRole('button', { name: 'Request orientation' })).toBeInTheDocument();
    expect(within(screen.getByText('Previous requests').parentElement as HTMLElement).getByText('cancelled')).toBeInTheDocument();
  });

  it('reports load failures and ignores results that arrive after unmounting', async () => {
    const onToast = vi.fn();
    vi.spyOn(apiService, 'getMyOrientationRequests').mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    const first = render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith('Orientation requests unavailable', 'Forbidden', 'error');
    first.unmount();
    const second = render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />);
    await screen.findByRole('alert');
    expect(onToast).toHaveBeenLastCalledWith('Orientation requests unavailable', 'Could not load your requests.', 'error');
    second.unmount();

    onToast.mockClear();
    const ok = deferred<OrientationRequest[]>();
    const failed = deferred<OrientationRequest[]>();
    vi.spyOn(apiService, 'getMyOrientationRequests').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />).unmount();
    render(<OrientationRequestPanel memberId="MEM-T1" onToast={onToast} />).unmount();
    await act(async () => { ok.resolve([]); failed.reject(new Error('late')); });
    expect(onToast).not.toHaveBeenCalled();
  });
});

describe('ClassScheduleView', () => {
  const cls = (id: string, overrides: Partial<StudioClass> = {}): StudioClass => ({
    id, name: `Class ${id}`, category: 'HIIT', trainer: 'Coach', time: '6:00 AM', duration: '45 min', days: ['Mon', 'Wed'], room: 'Studio A', capacity: 10, spotsLeft: 5, intensity: 'Medium', ...overrides
  } as StudioClass);
  const card = (name: string) => screen.getByText(name).closest('.class-card') as HTMLElement;

  it('filters by category and shows intensity, capacity, and room', async () => {
    render(<ClassScheduleView classes={[cls('1', { intensity: 'Extreme' }), cls('2', { category: 'Yoga', intensity: 'Low', spotsLeft: 2 }), cls('3', { intensity: 'High' })]} bookedClassIds={[]} />);
    expect(screen.getByText('Extreme Intensity')).toBeInTheDocument();
    expect(screen.getByText('Low Intensity')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Yoga' }));
    expect(screen.queryByText('Class 1')).not.toBeInTheDocument();
    expect(within(card('Class 2')).getByText('2 spots available')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'All Classes' }));
    expect(screen.getByText('Class 1')).toBeInTheDocument();
  });

  it('books, cancels, joins, and leaves waitlists through the matching handler', async () => {
    const handlers = {
      onBookClass: vi.fn().mockResolvedValue(true),
      onCancelClass: vi.fn().mockResolvedValue(true),
      onJoinWaitlist: vi.fn().mockResolvedValue(true),
      onLeaveWaitlist: vi.fn().mockResolvedValue(true)
    };
    render(<ClassScheduleView classes={[cls('open'), cls('booked', { spotsLeft: 3 }), cls('full', { spotsLeft: 0 }), cls('waiting', { spotsLeft: 0 })]} bookedClassIds={['booked']} waitlistedClassIds={['waiting']} {...handlers} />);
    expect(within(card('Class booked')).getByText('2 spots available')).toBeInTheDocument();
    expect(within(card('Class waiting')).getByText('Waitlist active')).toBeInTheDocument();
    await userEvent.click(within(card('Class open')).getByRole('button', { name: 'Book Spot' }));
    await userEvent.click(within(card('Class booked')).getByRole('button', { name: 'Booked' }));
    await userEvent.click(within(card('Class full')).getByRole('button', { name: 'Join Waitlist' }));
    await userEvent.click(within(card('Class waiting')).getByRole('button', { name: 'On Waitlist' }));
    expect(handlers.onBookClass).toHaveBeenCalledWith('open', 'Class open');
    expect(handlers.onCancelClass).toHaveBeenCalledWith('booked', 'Class booked');
    expect(handlers.onJoinWaitlist).toHaveBeenCalledWith('full', 'Class full');
    expect(handlers.onLeaveWaitlist).toHaveBeenCalledWith('waiting', 'Class waiting');
  });

  it('works without handlers (read-only schedule)', async () => {
    render(<ClassScheduleView classes={[cls('open'), cls('booked'), cls('full', { spotsLeft: 0 }), cls('waiting')]} bookedClassIds={['booked']} waitlistedClassIds={['waiting']} />);
    for (const name of ['Book Spot', 'Booked', 'Join Waitlist', 'On Waitlist']) {
      await userEvent.click(screen.getByRole('button', { name }));
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a saving state and reports handler errors', async () => {
    const pending = deferred<boolean>();
    const onBookClass = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Class is completely booked')).mockRejectedValueOnce('boom');
    render(<ClassScheduleView classes={[cls('1')]} bookedClassIds={[]} onBookClass={onBookClass} />);
    await userEvent.click(screen.getByRole('button', { name: 'Book Spot' }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => pending.reject(new Error('Network down')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down');
    await userEvent.click(screen.getByRole('button', { name: 'Book Spot' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Class is completely booked');
    await userEvent.click(screen.getByRole('button', { name: 'Book Spot' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Class booking could not be updated.'));
  });

  it('blocks booking until activation, and high-intensity classes without clearance', () => {
    const { rerender } = render(<ClassScheduleView classes={[cls('1'), cls('2', { intensity: 'High' })]} bookedClassIds={['2']} bookingDisabled onBookClass={vi.fn()} />);
    expect(within(card('Class 1')).getByRole('button', { name: 'Activation Required' })).toBeDisabled();
    expect(within(card('Class 2')).getByRole('button', { name: 'Booked' })).toBeEnabled();
    rerender(<ClassScheduleView classes={[cls('1'), cls('2', { intensity: 'High' }), cls('3', { intensity: 'Extreme' })]} bookedClassIds={[]} highIntensityRestricted onBookClass={vi.fn()} />);
    expect(within(card('Class 1')).getByRole('button', { name: 'Book Spot' })).toBeEnabled();
    const restricted = within(card('Class 2')).getByRole('button', { name: 'Clearance Required' });
    expect(restricted).toBeDisabled();
    expect(restricted).toHaveAttribute('title', expect.stringMatching(/physician clearance/i));
    expect(within(card('Class 3')).getByRole('button', { name: 'Clearance Required' })).toBeDisabled();
  });
});

describe('StudioDetailsView', () => {
  it('shows the full studio profile: announcements, recovery, PT, network, perks, loyalty, amenities, trainers, and rules', () => {
    const studio = makeStudio();
    render(<StudioDetailsView studio={studio} />);
    expect(screen.getByRole('heading', { name: studio.name })).toBeInTheDocument();
    expect(screen.getByText(studio.announcements![0].title)).toBeInTheDocument();
    expect(screen.getByText(studio.recoverySuites![0].name)).toBeInTheDocument();
    expect(screen.getByText(studio.ptPackages![0].name)).toBeInTheDocument();
    expect(screen.getByText(studio.partnerGyms![0].name)).toBeInTheDocument();
    expect(screen.getByText(studio.merchantPerks![0].merchantName)).toBeInTheDocument();
    expect(screen.getByText(studio.loyaltySummary!.referralCode)).toBeInTheDocument();
    for (const amenity of studio.amenities) expect(screen.getByText(amenity.name)).toBeInTheDocument();
    expect(screen.getByText(studio.trainers[0].name)).toBeInTheDocument();
    expect(screen.getByText(studio.rules[0])).toBeInTheDocument();
  });

  it('labels one-person suites and handles an unknown amenity icon', () => {
    const studio = makeStudio({
      recoverySuites: [{ ...makeStudio().recoverySuites![0], name: 'Solo Pod', capacity: 1 }],
      amenities: [{ ...makeStudio().amenities[0], name: 'Mystery Room', icon: 'Unknown', highlight: false }]
    });
    render(<StudioDetailsView studio={studio} />);
    expect(screen.getByText('1 pod')).toBeInTheDocument();
    expect(screen.getByText('Mystery Room')).toBeInTheDocument();
  });

  it('omits optional sections a studio does not have', () => {
    const studio = makeStudio({ announcements: [], recoverySuites: undefined, ptPackages: undefined, partnerGyms: [], merchantPerks: undefined, loyaltySummary: undefined });
    render(<StudioDetailsView studio={studio} />);
    expect(screen.queryByText(makeStudio().announcements![0].title)).not.toBeInTheDocument();
    expect(screen.queryByText(makeStudio().partnerGyms![0].name)).not.toBeInTheDocument();
    expect(screen.queryByText(makeStudio().loyaltySummary!.referralCode)).not.toBeInTheDocument();
  });

  it('shows the network section for loyalty alone, or for partner gyms alone', () => {
    const { rerender } = render(<StudioDetailsView studio={makeStudio({ partnerGyms: undefined, merchantPerks: [] })} />);
    expect(screen.getByText(makeStudio().loyaltySummary!.referralCode)).toBeInTheDocument();
    rerender(<StudioDetailsView studio={makeStudio({ announcements: undefined, merchantPerks: undefined, loyaltySummary: undefined })} />);
    expect(screen.getByText(makeStudio().partnerGyms![0].name)).toBeInTheDocument();
    rerender(<StudioDetailsView studio={makeStudio({ partnerGyms: undefined, loyaltySummary: undefined })} />);
    expect(screen.getByText(makeStudio().merchantPerks![0].merchantName)).toBeInTheDocument();
  });
});
