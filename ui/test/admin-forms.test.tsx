import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BrandingPanel } from '../src/components/admin/BrandingPanel';
import { MemberModal } from '../src/components/admin/MemberModal';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { apiService } from '../src/services/apiService';
import type { LicenseConfig } from '../src/types';
import { makeMember, TODAY } from './helpers';

describe('MemberModal', () => {
  const input = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLInputElement;
  const selects = () => screen.getAllByRole('combobox') as HTMLSelectElement[];
  const dateInputs = () => Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];

  it('renders nothing when closed', () => {
    const { container } = render(<MemberModal isOpen={false} memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('prefills an existing member and saves the edited details', async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    const member = makeMember({ emergencyContact: { name: 'Pat', phone: '555-1', relation: 'Partner' } }, { notes: 'Locker 12' });
    render(<MemberModal isOpen memberToEdit={member} onClose={onClose} onSave={onSave} />);
    expect(screen.getByText(`Edit Member: ${member.name}`)).toBeInTheDocument();
    expect(input('e.g. jordan.m@example.com')).toBeDisabled();
    expect(input('e.g. Alex Miller')).toHaveValue('Pat');

    await userEvent.clear(input('e.g. Jordan Miller'));
    await userEvent.type(input('e.g. Jordan Miller'), 'Renamed Member');
    await userEvent.type(input('e.g. +1 (555) 123-4567'), '9');
    await userEvent.selectOptions(selects()[0], 'Platinum');
    expect(screen.getByText('Platinum Plan Highlights:')).toBeInTheDocument();
    await userEvent.selectOptions(selects()[1], 'suspended');
    await userEvent.selectOptions(selects()[2], 'overdue');
    await userEvent.type(input('e.g. Alex Miller'), 'ricia');
    await userEvent.type(input('e.g. +1 (555) 999-8888'), '0');
    await userEvent.clear(input('e.g. Spouse / Sibling / Friend'));
    await userEvent.type(screen.getByPlaceholderText(/special medical/i), ' and towel');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: member.id,
      name: 'Renamed Member',
      phone: '555-01009',
      emergencyContact: { name: 'Patricia', phone: '555-10', relation: 'Family' },
      membership: expect.objectContaining({ id: member.membership.id, tier: 'Platinum', status: 'suspended', paymentStatus: 'overdue', pricePerMonth: 129, notes: 'Locker 12 and towel', autoRenew: false })
    }));
    expect(onClose).toHaveBeenCalled();
  });

  it('allows Active and Paid only for members who are already active and paid', () => {
    const { rerender } = render(<MemberModal isOpen memberToEdit={makeMember()} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'Active' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Paid' })).toBeEnabled();
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { status: 'pending', paymentStatus: 'pending' })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'Active' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Paid' })).toBeDisabled();
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { status: 'active', paymentStatus: 'overdue' })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'Active' })).toBeDisabled();
  });

  it('starts a new registration with defaults, validates, and builds a new membership', async () => {
    const onSave = vi.fn();
    render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByText('Register New Member')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Active' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Paid' })).toBeDisabled();
    expect(dateInputs()[0]).toHaveValue(TODAY);

    fireEvent.change(dateInputs()[0], { target: { value: '' } });
    fireEvent.change(dateInputs()[1], { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /register member/i }));
    expect(screen.getByText('Full name is required')).toBeInTheDocument();
    expect(screen.getByText('Valid email is required')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    // Presets do nothing without a start date, then extend from it.
    await userEvent.click(screen.getByRole('button', { name: '+1 Month' }));
    expect(dateInputs()[1]).toHaveValue('');
    fireEvent.change(dateInputs()[0], { target: { value: '2027-01-15' } });
    for (const [label, expected] of [['+1 Month', '2027-02-15'], ['+3 Months', '2027-04-15'], ['+6 Months', '2027-07-15'], ['+1 Year', '2028-01-15']]) {
      await userEvent.click(screen.getByRole('button', { name: label }));
      expect(dateInputs()[1]).toHaveValue(expected);
    }
    fireEvent.change(dateInputs()[1], { target: { value: '2027-12-31' } });

    await userEvent.type(input('e.g. Jordan Miller'), 'New Person');
    await userEvent.type(input('e.g. jordan.m@example.com'), 'new@example.com');
    await userEvent.click(screen.getByRole('button', { name: /register member/i }));
    const payload = onSave.mock.calls[0][0];
    expect(payload.id).toBeUndefined();
    expect(payload.membership).toMatchObject({ tier: 'Gold', status: 'pending', paymentStatus: 'pending', startDate: '2027-01-15', endDate: '2027-12-31', pricePerMonth: 89 });
    expect(payload.membership.id).toMatch(/^MS-\d{6}$/);
  });

  it('copes with a stored member that has a legacy tier and no emergency contact or IDs', async () => {
    const onSave = vi.fn();
    const legacy = makeMember({ emergencyContact: undefined as never }, { tier: 'Diamond' as never, id: '', notes: undefined as never });
    render(<MemberModal isOpen memberToEdit={legacy} onClose={vi.fn()} onSave={onSave} />);
    expect(input('e.g. Alex Miller')).toHaveValue('');
    expect(screen.getByText('Diamond Plan Highlights:')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onSave.mock.calls[0][0].membership).toMatchObject({ pricePerMonth: 89, notes: '' });
    expect(onSave.mock.calls[0][0].membership.id).toMatch(/^MS-/);
  });

  // KNOWN DEFECT (recorded in PROGRESS.md): the duration presets parse the start date as UTC midnight
  // and add months in local time, so across a daylight-saving change in a US time zone the end date
  // lands a day early. `it.fails` passes while the defect exists; when it is fixed, make it a plain `it`.
  it.fails('KNOWN DEFECT: "+3 Months" from Jan 15 should end on Apr 15 in a US time zone', async () => {
    const savedTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
      fireEvent.change(dateInputs()[0], { target: { value: '2027-01-15' } });
      await userEvent.click(screen.getByRole('button', { name: '+3 Months' }));
      expect(dateInputs()[1]).toHaveValue('2027-04-15');
    } finally {
      process.env.TZ = savedTz;
    }
  });

  it('keeps automatic renewal off, closes from cancel, the icon, and the backdrop', async () => {
    const onClose = vi.fn();
    render(<MemberModal isOpen memberToEdit={makeMember()} onClose={onClose} onSave={vi.fn()} />);
    const autoRenew = screen.getByRole('checkbox');
    expect(autoRenew).toBeDisabled();
    expect(autoRenew).not.toBeChecked();
    await userEvent.click(screen.getByText('1. Member Identity'));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(document.querySelector('.modal-header .btn-icon') as HTMLElement);
    await userEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('BrandingPanel', () => {
  const license: LicenseConfig = { licenseId: 'L-1', sku: 'GROWTH', status: 'grace-period', customerName: 'Suite Co', expiresAt: '2027-06-30T00:00:00.000Z' } as LicenseConfig;
  const user = () => userEvent.setup({ applyAccept: false });
  const logoInput = () => document.querySelector('input[accept^="image/png"]') as HTMLInputElement;
  const licenseInput = () => document.querySelector('input[accept^="application/json"]') as HTMLInputElement;
  const signed = (payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => JSON.stringify({
    payload: { licenseId: 'L-2', customerName: 'Suite Co', sku: 'ENTERPRISE', issuedAt: 'i', expiresAt: 'e', gracePeriodDays: 7, maxStudios: 1, maxMembers: 10, features: ['class-booking'], customDomain: null, emailFrom: null, ...payload },
    signature: 'sig',
    ...extra
  });

  it('shows the license status, or that it is unavailable', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValueOnce(license).mockResolvedValueOnce({ ...license, status: 'active', expiresAt: null }).mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    const first = render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    expect(await screen.findByText('GRACE PERIOD')).toBeInTheDocument();
    expect(screen.getByText(/Expires/)).toBeInTheDocument();
    first.unmount();
    const second = render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    expect(await screen.findByText('ACTIVE')).toBeInTheDocument();
    expect(screen.queryByText(/Expires/)).not.toBeInTheDocument();
    second.unmount();
    const third = render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    expect(screen.getByText('License status unavailable.')).toBeInTheDocument();
    third.unmount();
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('License status could not be loaded.');
  });

  it('edits and previews branding live, then saves it', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    const save = vi.spyOn(apiService, 'updateBranding').mockImplementation(async (branding) => branding);
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    const u = user();
    await u.clear(screen.getByLabelText('Studio name'));
    await u.type(screen.getByLabelText('Studio name'), 'Iron Works');
    await u.clear(screen.getByLabelText('Tagline'));
    await u.type(screen.getByLabelText('Tagline'), 'Lift more');
    await u.selectOptions(screen.getByLabelText(/country/i), 'DE');
    expect(screen.getByText(/a \$49 plan displays as/).textContent).toContain('€');
    fireEvent.change(screen.getByLabelText(/country/i), { target: { value: 'XX' } });
    expect(screen.getByText(/a \$49 plan displays as/).textContent).toContain('€');
    fireEvent.input(screen.getByLabelText('Primary color'), { target: { value: '#112233' } });
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#112233');
    await u.selectOptions(screen.getByLabelText('Color theme'), 'light');
    expect(document.documentElement.dataset.theme).toBe('light');
    await u.selectOptions(screen.getByLabelText('Color theme'), 'dark');
    for (const font of ['system', 'arial', 'georgia', 'modern']) {
      await u.selectOptions(screen.getByLabelText('Font family'), font);
    }
    expect(document.documentElement.style.getPropertyValue('--font-main')).toContain('Plus Jakarta Sans');
    await u.click(screen.getByRole('button', { name: /save branding/i }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Iron Works', tagline: 'Lift more', countryCode: 'DE', currency: 'EUR', primaryColor: '#112233', theme: 'dark', fontFamily: 'modern' }));
    expect(await screen.findByText('Configuration saved.')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Tagline'), '!');
    expect(screen.queryByText('Configuration saved.')).not.toBeInTheDocument();
  });

  it('reports save failures', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    vi.spyOn(apiService, 'updateBranding').mockRejectedValueOnce(new Error('Studio name must be 2-60 characters')).mockRejectedValueOnce('boom');
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    await user().click(screen.getByRole('button', { name: /save branding/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Studio name must be 2-60 characters');
    await user().click(screen.getByRole('button', { name: /save branding/i }));
    await waitFor(() => expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Branding could not be saved.'));
  });

  it('accepts a small image logo, rejects other files, and can return to the default icon', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    const u = user();
    fireEvent.change(logoInput(), { target: { files: [] } });
    expect(screen.queryByAltText('Logo preview')).not.toBeInTheDocument();
    await u.upload(logoInput(), new File(['gif'], 'logo.gif', { type: 'image/gif' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Logo must be a PNG, JPEG, WebP or SVG image.');
    await u.upload(logoInput(), new File([new Uint8Array(130 * 1024 + 1)], 'big.png', { type: 'image/png' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Logo must be 130 KB or smaller.');
    await u.upload(logoInput(), new File(['png'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByAltText('Logo preview')).toHaveAttribute('src', expect.stringMatching(/^data:image\/png;base64,/));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Use default icon' }));
    expect(screen.queryByAltText('Logo preview')).not.toBeInTheDocument();
  });

  it('imports a signed license and validates the file first', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    const imported = { ...license, status: 'active', sku: 'ENTERPRISE' } as LicenseConfig;
    const importLicense = vi.spyOn(apiService, 'importLicense').mockResolvedValue(imported);
    const onLicenseUpdated = vi.fn();
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={onLicenseUpdated} />);
    await screen.findByText('GRACE PERIOD');
    const u = user();
    const upload = async (content: string, size?: number) => {
      const file = new File([content], 'license.json', { type: 'application/json' });
      if (size) Object.defineProperty(file, 'size', { value: size });
      await u.upload(licenseInput(), file);
    };
    const alertText = async () => (await screen.findByRole('alert')).textContent;

    fireEvent.change(licenseInput(), { target: { files: [] } });
    await upload('{}', 64 * 1024 + 1);
    expect(await alertText()).toBe('License file must be 64 KB or smaller.');
    await upload('not json');
    expect(await alertText()).toMatch(/JSON|Unexpected/);

    const notSigned = [
      '[]',
      JSON.stringify({ payload: [], signature: 's' }),
      JSON.stringify({ payload: {}, signature: 1 }),
      signed({ licenseId: 1 }),
      signed({ customerName: 1 }),
      signed({ sku: 'FREE' }),
      signed({ issuedAt: 1 }),
      signed({ expiresAt: 1 }),
      signed({ gracePeriodDays: '7' }),
      signed({ maxStudios: '1' }),
      signed({ maxMembers: '1' }),
      signed({ features: 'all' }),
      signed({ features: [1] }),
      signed({ customDomain: 1 }),
      signed({ emailFrom: 1 })
    ];
    for (const content of notSigned) {
      await upload(content);
      expect(await alertText(), content).toBe('The selected file is not a signed license document.');
    }
    expect(importLicense).not.toHaveBeenCalled();

    for (const [sku, customDomain, emailFrom] of [['STARTER', 'gym.example', 'a@gym.example'], ['GROWTH', null, null], ['ENTERPRISE', null, null]]) {
      await upload(signed({ sku, customDomain, emailFrom }));
    }
    expect(importLicense).toHaveBeenCalledTimes(3);
    expect(onLicenseUpdated).toHaveBeenCalledWith(imported);
    expect(await screen.findByText('ACTIVE')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Configuration saved.')).toBeInTheDocument();
  });

  it('shows progress while verifying a license and reports import failures', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    let reject!: (reason: unknown) => void;
    vi.spyOn(apiService, 'importLicense')
      .mockImplementationOnce(() => new Promise((_resolve, rej) => { reject = rej; }))
      .mockRejectedValueOnce('boom');
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);
    const u = user();
    await u.upload(licenseInput(), new File([signed()], 'license.json', { type: 'application/json' }));
    expect(await screen.findByText('Verifying...')).toBeInTheDocument();
    await act(async () => reject(new Error('License signature verification failed.')));
    expect(await screen.findByRole('alert')).toHaveTextContent('License signature verification failed.');
    await u.upload(licenseInput(), new File([signed()], 'license.json', { type: 'application/json' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Signed license could not be imported.'));
  });

  it('downloads diagnostics and the data export, and reports download failures', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    vi.spyOn(apiService, 'downloadSupportDiagnostics').mockResolvedValueOnce(new Blob(['d'])).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'downloadCustomerExport').mockResolvedValueOnce(new Blob(['e'])).mockRejectedValueOnce(new Error('Forbidden'));
    const createObjectURL = vi.fn(() => 'blob:download');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
    render(<BrandingPanel onBack={vi.fn()} onLicenseUpdated={vi.fn()} />);

    await user().click(screen.getByRole('button', { name: /download support diagnostics/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /export customer data/i })).toBeEnabled());
    await user().click(screen.getByRole('button', { name: /export customer data/i }));
    await waitFor(() => expect(clicked).toEqual(['gym-studio-support-diagnostics.json', 'gym-studio-data-export.json']));
    expect(document.querySelector('a[download]')).toBeNull();
    // The object URL is released a second later.
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledTimes(2), { timeout: 3000 });

    await user().click(screen.getByRole('button', { name: /export customer data/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    await user().click(screen.getByRole('button', { name: /download support diagnostics/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Admin download could not be generated.'));
  });

  it('restores the saved branding when leaving without saving', async () => {
    vi.spyOn(apiService, 'getLicense').mockResolvedValue(license);
    const onBack = vi.fn();
    render(<BrandingPanel onBack={onBack} onLicenseUpdated={vi.fn()} />);
    fireEvent.input(screen.getByLabelText('Primary color'), { target: { value: '#112233' } });
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe(DEFAULT_BRANDING.primaryColor);
    expect(onBack).toHaveBeenCalled();
  });
});
