import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EnrollmentWizard } from '../src/components/member/EnrollmentWizard';
import { apiService } from '../src/services/apiService';
import type { EnrollmentPlan, EnrollmentResult, EnrollmentWaiver } from '../src/types';
import { makeMember, makeUser, TODAY } from './helpers';

const plans: EnrollmentPlan[] = [
  { id: 'Basic', name: 'Basic', monthlyPrice: 49, description: 'Floor access', perks: ['Gym floor', 'Lockers', 'App', 'Towels', 'Fifth perk'] },
  { id: 'Gold', name: 'Gold', monthlyPrice: 89, description: 'Everything', perks: ['Classes'] }
];
const waiver: EnrollmentWaiver = { version: 'v9', text: 'Waiver body text', legalReviewRequired: true };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** A date of birth that gives the requested age today (UTC in tests). */
function dobForAge(age: number, dayOffset = 0): string {
  const date = new Date(`${TODAY}T00:00:00.000Z`);
  date.setUTCFullYear(date.getUTCFullYear() - age);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.toISOString().slice(0, 10);
}

function load(planList = plans, waiverDoc: EnrollmentWaiver | null = waiver) {
  vi.spyOn(apiService, 'getEnrollmentPlans').mockResolvedValue(planList);
  vi.spyOn(apiService, 'getEnrollmentWaiver').mockResolvedValue(waiverDoc as EnrollmentWaiver);
}

const field = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const next = () => screen.getByRole('button', { name: /continue/i });
const currentStep = () => document.querySelector('[aria-current="step"]')?.textContent;

async function fillDetails(overrides: { name?: string; dob?: string } = {}) {
  await userEvent.type(field(/full name \*/i), overrides.name ?? 'Jordan Miller');
  await userEvent.type(field(/email address/i), 'jordan@example.com');
  await userEvent.type(field(/phone number/i), '555-0101');
  fireEvent.change(field(/date of birth/i), { target: { value: overrides.dob ?? dobForAge(30) } });
  await userEvent.type(field(/create password/i), 'long-enough-password');
  await userEvent.type(field(/confirm password/i), 'long-enough-password');
}

async function answerScreening(yesFor: string[] = []) {
  for (const fieldset of screen.getAllByRole('group')) {
    const yes = yesFor.some((text) => fieldset.textContent?.includes(text));
    await userEvent.click(fieldset.querySelectorAll('input[type="radio"]')[yes ? 0 : 1] as HTMLInputElement);
  }
}

async function sign(name = 'Jordan Miller') {
  await userEvent.click(screen.getByLabelText(/agree to the sample activity waiver/i));
  await userEvent.click(screen.getByLabelText(/accept this membership summary/i));
  await userEvent.type(field(/type your full name as your signature/i), name);
}

function result(overrides: Partial<EnrollmentResult> = {}): EnrollmentResult {
  return {
    enrollmentId: 'ENR-1', memberId: 'MEM-T1', status: 'PENDING_PAYMENT', paymentStatus: 'NOT_CONFIGURED', walletPassStatus: 'NOT_PROVISIONED',
    identityReviewRequired: false, csrfToken: 'c', user: makeUser('member'),
    member: makeMember({ healthScreening: { flagged: false, physicianClearanceRequired: false } }, { status: 'pending', paymentStatus: 'pending' }),
    ...overrides
  } as EnrollmentResult;
}

describe('loading', () => {
  it('shows a loading state, then the plans with the default plan selected', async () => {
    load();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    expect(screen.getByText(/loading plans and enrollment documents/i)).toBeInTheDocument();
    const gold = await screen.findByRole('button', { name: /gold/i, pressed: true });
    expect(gold).toBeInTheDocument();
    expect(screen.getByText('✓ Towels')).toBeInTheDocument();
    expect(screen.queryByText('✓ Fifth perk')).not.toBeInTheDocument();
    expect(currentStep()).toContain('Choose a plan');
  });

  it('selects the first plan when the default plan is not offered, and cannot continue with no plans', async () => {
    load([plans[0]]);
    const first = render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    expect(await screen.findByRole('button', { name: /basic/i, pressed: true })).toBeInTheDocument();
    first.unmount();
    load([]);
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/loading plans/i)).not.toBeInTheDocument());
    expect(next()).toBeDisabled();
  });

  it('reports a load failure, with a generic message for non-Error failures', async () => {
    vi.spyOn(apiService, 'getEnrollmentPlans').mockRejectedValueOnce(new Error('Catalog offline')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'getEnrollmentWaiver').mockResolvedValue(waiver);
    const first = render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Catalog offline');
    first.unmount();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Enrollment details could not be loaded.');
  });

  it('ignores results that arrive after closing', async () => {
    const ok = deferred<EnrollmentPlan[]>();
    const failed = deferred<EnrollmentPlan[]>();
    vi.spyOn(apiService, 'getEnrollmentPlans').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    vi.spyOn(apiService, 'getEnrollmentWaiver').mockResolvedValue(waiver);
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />).unmount();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />).unmount();
    await act(async () => { ok.resolve(plans); failed.reject(new Error('late')); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('closes from "Back to studio"', async () => {
    load();
    const onClose = vi.fn();
    render(<EnrollmentWizard onClose={onClose} onCompleted={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Back to studio' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the four steps', () => {
  it('enrolls an adult end to end and shows the confirmation', async () => {
    load();
    const saved = result();
    const submit = vi.spyOn(apiService, 'submitEnrollment').mockResolvedValue(saved);
    const onCompleted = vi.fn();
    const onClose = vi.fn();
    render(<EnrollmentWizard onClose={onClose} onCompleted={onCompleted} />);

    await userEvent.click(await screen.findByRole('button', { name: /basic/i }));
    await userEvent.click(next());
    expect(currentStep()).toContain('Your details');
    expect(next()).toBeDisabled();
    await fillDetails();
    fireEvent.change(field(/requested membership start date/i), { target: { value: '2027-01-31' } });
    await userEvent.click(next());

    expect(currentStep()).toContain('Health screening');
    expect(next()).toBeDisabled();
    await answerScreening();
    expect(screen.queryByText(/recommends that you obtain physician clearance/i)).not.toBeInTheDocument();
    await userEvent.click(next());

    expect(currentStep()).toContain('Review & sign');
    expect(screen.getByText('Basic · $49/month')).toBeInTheDocument();
    expect(screen.getByText('First membership period ends: 2027-02-28')).toBeInTheDocument();
    expect(screen.getByText('Sample activity waiver · v9')).toBeInTheDocument();
    expect(screen.getByText(/legal review is required/i)).toBeInTheDocument();
    expect(screen.getByText('Must match Jordan Miller.')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: /save enrollment/i });
    expect(save).toBeDisabled();
    await sign('jordan miller');
    await userEvent.click(save);

    expect(submit).toHaveBeenCalledWith({
      name: 'Jordan Miller', email: 'jordan@example.com', phone: '555-0101', planId: 'Basic', startDate: '2027-01-31', dateOfBirth: dobForAge(30),
      password: 'long-enough-password', channel: 'WEB',
      parqResponses: { heartCondition: false, chestPain: false, medicalAdvice: false, boneOrJointCondition: false },
      waiverAccepted: true, contractAccepted: true, signerName: 'jordan miller'
    });
    expect(onCompleted).toHaveBeenCalledWith(saved);
    expect(await screen.findByText(`Thanks, ${saved.member.name}.`)).toBeInTheDocument();
    expect(screen.getByText('ENR-1')).toBeInTheDocument();
    expect(screen.queryByText(/possible duplicate/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/screening indicates/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Return to studio' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('requires a guardian co-signature for a minor and sends it', { timeout: 30_000 }, async () => {
    load();
    const submit = vi.spyOn(apiService, 'submitEnrollment').mockResolvedValue(result({
      identityReviewRequired: true,
      member: makeMember({ healthScreening: { flagged: true, physicianClearanceRequired: true } }, { status: 'pending' })
    }));
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails({ dob: dobForAge(15) });
    expect(screen.getByText('Parent / guardian co-signature required')).toBeInTheDocument();
    expect(next()).toBeEnabled();
    await userEvent.click(next());
    await answerScreening(['heart condition']);
    expect(screen.getByText(/recommends that you obtain physician clearance/i)).toBeInTheDocument();
    await userEvent.click(next());
    await sign();
    const save = screen.getByRole('button', { name: /save enrollment/i });
    expect(save).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.type(field(/parent \/ guardian full name/i), 'P');
    await userEvent.type(field(/type guardian name to co-sign/i), 'P');
    await userEvent.click(next());
    await userEvent.click(next());
    await sign();
    expect(screen.getByRole('button', { name: /save enrollment/i })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.type(field(/parent \/ guardian full name/i), 'at Guardian');
    expect(field(/type guardian name to co-sign/i)).toHaveValue('');
    await userEvent.type(field(/type guardian name to co-sign/i), 'pat guardian');
    await userEvent.click(next());
    await userEvent.click(next());
    await sign();
    await userEvent.click(screen.getByRole('button', { name: /save enrollment/i }));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      guardianName: 'Pat Guardian', guardianSignature: 'pat guardian',
      parqResponses: { heartCondition: true, chestPain: false, medicalAdvice: false, boneOrJointCondition: false }
    }));
    expect(await screen.findByText(/possible duplicate/i)).toBeInTheDocument();
    expect(screen.getByText(/screening indicates/i)).toBeInTheDocument();
  });

  it('validates each detail before continuing', { timeout: 30_000 }, async () => {
    load();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails();
    expect(next()).toBeEnabled();

    const breakAndRestore = async (label: RegExp, broken: string, restored: string) => {
      await userEvent.clear(field(label));
      if (broken) await userEvent.type(field(label), broken);
      expect(next(), String(label)).toBeDisabled();
      await userEvent.clear(field(label));
      await userEvent.type(field(label), restored);
      expect(next()).toBeEnabled();
    };
    await breakAndRestore(/full name \*/i, 'J', 'Jordan Miller');
    await breakAndRestore(/email address/i, 'not-an-email', 'jordan@example.com');
    await breakAndRestore(/phone number/i, '123', '555-0101');
    await breakAndRestore(/create password/i, 'short', 'long-enough-password');
    fireEvent.change(field(/create password/i), { target: { value: 'x'.repeat(129) } });
    expect(next()).toBeDisabled();
    fireEvent.change(field(/create password/i), { target: { value: 'long-enough-password' } });
    expect(next()).toBeEnabled();

    await userEvent.type(field(/confirm password/i), 'x');
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
    expect(next()).toBeDisabled();
    await userEvent.type(field(/confirm password/i), '{Backspace}');
    expect(screen.queryByText('Passwords do not match.')).not.toBeInTheDocument();

    for (const dob of ['', dobForAge(-1), dobForAge(121)]) {
      fireEvent.change(field(/date of birth/i), { target: { value: dob } });
      expect(next(), `dob ${dob}`).toBeDisabled();
    }
    fireEvent.change(field(/date of birth/i), { target: { value: dobForAge(30) } });
    fireEvent.change(field(/requested membership start date/i), { target: { value: '' } });
    expect(next()).toBeDisabled();
  });

  it('counts a birthday later this year, and one earlier this month, correctly', async () => {
    load();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    // Turning 18 tomorrow: still a minor today. Turned 18 yesterday or a month ago: an adult.
    for (const [offset, minor] of [[1, true], [-1, false], [-31, false], [40, true]] as const) {
      fireEvent.change(field(/date of birth/i), { target: { value: dobForAge(18, offset) } });
      expect(screen.queryByText('Parent / guardian co-signature required') !== null, `offset ${offset}`).toBe(minor);
    }
  });

  it('clears the contract signature when the plan, name, birth date, or start date changes', { timeout: 30_000 }, async () => {
    load();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails();
    await userEvent.click(next());
    await answerScreening();
    await userEvent.click(next());
    await sign();

    const back = (times: number) => Array.from({ length: times }).reduce<Promise<void>>((chain) => chain.then(() => userEvent.click(screen.getByRole('button', { name: 'Back' }))), Promise.resolve());
    const forward = (times: number) => Array.from({ length: times }).reduce<Promise<void>>((chain) => chain.then(() => userEvent.click(next())), Promise.resolve());
    const expectSignatureCleared = async (signer = 'Jordan Miller') => {
      expect(field(/type your full name as your signature/i)).toHaveValue('');
      expect(screen.getByLabelText(/accept this membership summary/i)).not.toBeChecked();
      // The waiver acceptance is independent of the contract and stays.
      expect(screen.getByLabelText(/agree to the sample activity waiver/i)).toBeChecked();
      await userEvent.click(screen.getByLabelText(/accept this membership summary/i));
      await userEvent.type(field(/type your full name as your signature/i), signer);
      expect(screen.getByRole('button', { name: /save enrollment/i })).toBeEnabled();
    };

    await back(3);
    await userEvent.click(screen.getByRole('button', { name: /gold/i }));
    await forward(3);
    expect(screen.getByText('Gold · $89/month')).toBeInTheDocument();
    await expectSignatureCleared();

    await back(2);
    await userEvent.type(field(/full name \*/i), 's');
    await forward(2);
    expect(screen.getByText('Must match Jordan Millers.')).toBeInTheDocument();
    await expectSignatureCleared('Jordan Millers');

    await back(2);
    fireEvent.change(field(/date of birth/i), { target: { value: dobForAge(40) } });
    await forward(2);
    await expectSignatureCleared('Jordan Millers');

    await back(2);
    fireEvent.change(field(/requested membership start date/i), { target: { value: '2027-03-01' } });
    await forward(2);
    expect(screen.getByText('Requested start date: 2027-03-01')).toBeInTheDocument();
    await expectSignatureCleared('Jordan Millers');
  });

  it('cannot be signed without a waiver document', async () => {
    load(plans, null);
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails();
    await userEvent.click(next());
    await answerScreening();
    await userEvent.click(next());
    expect(screen.queryByText(/sample activity waiver ·/i)).not.toBeInTheDocument();
    await sign();
    expect(screen.getByRole('button', { name: /save enrollment/i })).toBeDisabled();
  });

  it('omits the legal note when the waiver has been reviewed', async () => {
    load(plans, { ...waiver, legalReviewRequired: false });
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails({ name: 'Ann Lee' });
    await userEvent.click(next());
    await answerScreening();
    await userEvent.click(next());
    expect(screen.queryByText(/legal review is required/i)).not.toBeInTheDocument();
  });
});

describe('saving', () => {
  async function reachReview() {
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await fillDetails();
    await userEvent.click(next());
    await answerScreening();
    await userEvent.click(next());
    await sign();
  }

  it('shows progress while saving and reports failures', { timeout: 30_000 }, async () => {
    load();
    const pending = deferred<EnrollmentResult>();
    vi.spyOn(apiService, 'submitEnrollment').mockReturnValueOnce(pending.promise).mockRejectedValueOnce('boom');
    const onCompleted = vi.fn();
    render(<EnrollmentWizard onClose={vi.fn()} onCompleted={onCompleted} />);
    await reachReview();
    await userEvent.click(screen.getByRole('button', { name: /save enrollment/i }));
    expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled();
    await act(async () => pending.reject(new Error('This email address is already registered')));
    expect(await screen.findByRole('alert')).toHaveTextContent('This email address is already registered');
    await userEvent.click(screen.getByRole('button', { name: /save enrollment/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Enrollment could not be saved. Please try again.'));
    expect(onCompleted).not.toHaveBeenCalled();
    // Going back clears the error.
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
