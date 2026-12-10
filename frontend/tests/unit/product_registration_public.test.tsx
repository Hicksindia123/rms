/**
 * DEC-83: the public Product Registration page (`/r/<code>`). Rendered from backend-shaped payloads
 * (backend/app/modules/product_registration/schemas.py Public*); only `fetch` is stubbed.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PublicRegistrationPage } from '@/features/product-registration/public/PublicRegistrationPage';

const TEXTS_EN: Record<string, string> = {
  'lang.name': 'English',
  'page.title': 'Product Registration',
  'lang.label': 'Language',
  'product.heading': 'Your product',
  'product.serial': 'Serial No.',
  'form.full_name': 'Full name',
  'form.full_name_hint': 'Type in English letters (A-Z)',
  'form.mobile': 'Mobile number',
  'form.mobile_hint': '10-digit mobile number.',
  'form.state': 'State',
  'form.district': 'District',
  'form.select': 'Select',
  'form.consent': 'I agree that {company} may store these details.',
  'otp.send': 'Send OTP',
  'otp.sent_to': 'OTP sent to {mobile}',
  'otp.enter': 'Enter the 6-digit OTP',
  'otp.verify': 'Verify and register',
  'otp.resend': 'Resend OTP',
  'otp.resend_in': 'Resend in {seconds} s',
  'otp.change_mobile': 'Change number',
  'otp.test_mode': 'Test mode: SMS is not active yet. Your OTP is {code}',
  'verified.as': 'Verified mobile: {mobile}',
  'submit.register': 'Register product',
  'success.title': 'Product registered',
  'success.ref': 'Registration No.',
  'success.thanks': 'Thank you.',
  'success.another': 'Scan the next product. Verified for {minutes} minutes.',
  'status.already_registered': 'This product is already registered.',
  'status.already_registered_detail': 'Registered on {date} with mobile {mobile}.',
  'status.carton': 'This QR code is on the carton.',
  'status.invalid': 'This QR code is not valid.',
  'status.loading': 'Loading…',
  'error.generic': 'Something went wrong.',
  'error.retry': 'Try again',
  'error.name': 'Enter your name in English letters.',
  'error.mobile': 'Enter a valid 10-digit mobile number.',
  'error.state': 'Select your state.',
  'error.district': 'Select your district.',
  'error.consent': 'Please give your consent.',
  'error.otp_wrong': 'Wrong OTP.',
  'error.otp_expired': 'This OTP has expired.',
  'error.otp_blocked': 'Too many wrong attempts.',
  'error.too_many': 'Too many requests.',
  'error.sms_unavailable': 'The OTP service is not available right now.',
  'privacy.note': 'Used only for product registration.',
};

interface Reply {
  status?: number;
  body: unknown;
}

let routes: Array<{ match: RegExp; method?: string; reply: () => Reply }> = [];
const calls: Array<{ url: string; method: string; body: unknown }> = [];

function json(r: Reply): Response {
  return new Response(JSON.stringify(r.body), {
    status: r.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const UNIT = {
  kind: 'UNIT',
  product_name: 'Digital Thermometer DT-101',
  serial_no: 'C0000007-0042',
  registered: false,
  registered_on: null,
  registered_mobile: null,
};

beforeEach(() => {
  calls.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  routes = [
    {
      match: /\/texts\?lang=\w+/,
      reply: () => ({
        body: {
          lang: 'en',
          languages: [
            { code: 'en', name: 'English' },
            { code: 'ta', name: 'தமிழ்' },
          ],
          company_name: 'Hicks Thermometers (India) Limited',
          texts: TEXTS_EN,
        },
      }),
    },
    {
      match: /\/states$/,
      reply: () => ({
        body: [
          { code: 'TN', name: 'Tamil Nadu' },
          { code: 'KA', name: 'Karnataka' },
        ],
      }),
    },
    {
      match: /\/states\/TN\/districts$/,
      reply: () => ({ body: [{ id: 'd-chennai', name: 'Chennai' }] }),
    },
    { match: /\/qr\/ABCDEFGHJKMN$/, reply: () => ({ body: UNIT }) },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ url: input, method, body });
      const route = routes.find((r) => r.match.test(input) && (!r.method || r.method === method));
      if (!route) {
        return Promise.resolve(
          json({ status: 404, body: { error: { code: 'QR_CODE_NOT_FOUND', message: 'x' } } }),
        );
      }
      return Promise.resolve(json(route.reply()));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function fillForm() {
  await screen.findByText('Digital Thermometer DT-101');
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: ' Ravi  Kumar ' } });
  fireEvent.change(screen.getByLabelText('State'), { target: { value: 'TN' } });
  await screen.findByRole('option', { name: 'Chennai' });
  fireEvent.change(screen.getByLabelText('District'), { target: { value: 'd-chennai' } });
  fireEvent.change(screen.getByLabelText('Mobile number'), { target: { value: '98765 43210' } });
  fireEvent.click(screen.getByRole('checkbox'));
}

describe('PublicRegistrationPage', () => {
  it('shows the product and validates before sending an OTP', async () => {
    render(<PublicRegistrationPage token="ABCDEFGHJKMN" />);
    expect(await screen.findByText('Digital Thermometer DT-101')).toBeTruthy();
    expect(screen.getByText('C0000007-0042')).toBeTruthy();
    expect(screen.getByText(/Hicks Thermometers \(India\) Limited may store/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(screen.getByText('Enter your name in English letters.')).toBeTruthy();
    expect(screen.getByText('Select your state.')).toBeTruthy();
    expect(screen.getByText('Enter a valid 10-digit mobile number.')).toBeTruthy();
    expect(screen.getByText('Please give your consent.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'रवि' } });
    expect(screen.getByText('Enter your name in English letters.')).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith('/otp'))).toBe(false);
  });

  it('sends the OTP, verifies it and registers the unit', async () => {
    routes.push(
      {
        match: /\/otp$/,
        method: 'POST',
        reply: () => ({ body: { otp_id: 'otp-1', expires_in: 300, resend_in: 30 } }),
      },
      {
        match: /\/otp\/verify$/,
        method: 'POST',
        reply: () => ({
          body: { session_token: 's'.repeat(43), mobile: '98*****210', expires_in: 1800 },
        }),
      },
      {
        match: /\/register$/,
        method: 'POST',
        reply: () => ({
          status: 201,
          body: {
            registration_no: 'PR/2026-27/000001',
            product_name: 'Digital Thermometer DT-101',
            unit_serial: 'C0000007-0042',
            registered_at: '2026-12-09T10:00:00Z',
          },
        }),
      },
    );
    render(<PublicRegistrationPage token="ABCDEFGHJKMN" />);
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText('OTP sent to +91 9876543210')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resend in \d+ s/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Enter the 6-digit OTP'), {
      target: { value: '12 34 56' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and register' }));
    expect(await screen.findByTestId('registration-done')).toBeTruthy();
    expect(screen.getByTestId('registration-no').textContent).toBe('PR/2026-27/000001');
    expect(calls.find((c) => c.url.endsWith('/register'))?.body).toEqual({
      qr_token: 'ABCDEFGHJKMN',
      session_token: 's'.repeat(43),
      full_name: 'Ravi Kumar',
      state_code: 'TN',
      district_id: 'd-chennai',
      consent: true,
      language: 'en',
    });
    expect(calls.find((c) => c.url.endsWith('/otp/verify'))?.body).toEqual({
      otp_id: 'otp-1',
      mobile: '9876543210',
      code: '123456',
    });
    expect(sessionStorage.getItem('rms-registration-session')).toContain('98*****210');
  });

  it('OTP test mode (DEC-84): shows the OTP on screen instead of "sent to"', async () => {
    routes.push({
      match: /\/otp$/,
      method: 'POST',
      reply: () => ({
        body: { otp_id: 'otp-1', expires_in: 300, resend_in: 30, test_code: '482913' },
      }),
    });
    render(<PublicRegistrationPage token="ABCDEFGHJKMN" />);
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect((await screen.findByTestId('otp-test-mode')).textContent).toBe(
      'Test mode: SMS is not active yet. Your OTP is 482913',
    );
    expect(screen.queryByText(/OTP sent to/)).toBeNull();
    // The customer still types it in (the code is not filled in for them).
    expect(screen.getByLabelText<HTMLInputElement>('Enter the 6-digit OTP').value).toBe('');
  });

  it('shows a wrong OTP in the page wording', async () => {
    routes.push(
      {
        match: /\/otp$/,
        method: 'POST',
        reply: () => ({ body: { otp_id: 'otp-1', expires_in: 300, resend_in: 30 } }),
      },
      {
        match: /\/otp\/verify$/,
        method: 'POST',
        reply: () => ({
          status: 422,
          body: {
            error: { code: 'OTP_WRONG', message: 'Wrong OTP', details: { attempts_left: 4 } },
          },
        }),
      },
    );
    render(<PublicRegistrationPage token="ABCDEFGHJKMN" />);
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }));
    await screen.findByLabelText('Enter the 6-digit OTP');
    fireEvent.change(screen.getByLabelText('Enter the 6-digit OTP'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and register' }));
    expect((await screen.findByTestId('action-error')).textContent).toContain('Wrong OTP.');
  });

  it('with a verified session registers without a new OTP', async () => {
    sessionStorage.setItem(
      'rms-registration-session',
      JSON.stringify({
        token: 't'.repeat(43),
        masked: '98*****210',
        expiresAt: Date.now() + 20 * 60_000,
        fullName: 'Ravi Kumar',
        stateCode: 'TN',
        districtId: 'd-chennai',
      }),
    );
    routes.push({
      match: /\/register$/,
      method: 'POST',
      reply: () => ({
        status: 201,
        body: {
          registration_no: 'PR/2026-27/000002',
          product_name: 'X',
          unit_serial: 'C0000007-0042',
          registered_at: '2026-12-09T10:00:00Z',
        },
      }),
    });
    render(<PublicRegistrationPage token="ABCDEFGHJKMN" />);
    expect(await screen.findByTestId('verified-mobile')).toBeTruthy();
    await screen.findByRole('option', { name: 'Chennai' });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Register product' }));
    await waitFor(() => {
      expect(screen.getByTestId('registration-no').textContent).toBe('PR/2026-27/000002');
    });
    expect(calls.some((c) => c.url.endsWith('/otp'))).toBe(false);
  });

  it('explains a carton code, an already registered unit and an invalid code', async () => {
    routes.push(
      {
        match: /\/qr\/C0RTN00000$/,
        reply: () => ({ body: { ...UNIT, kind: 'CARTON', serial_no: null } }),
      },
      {
        match: /\/qr\/REGSTRD00000$/,
        reply: () => ({
          body: {
            ...UNIT,
            registered: true,
            registered_on: '2026-12-01',
            registered_mobile: '98*****210',
          },
        }),
      },
    );
    render(<PublicRegistrationPage token="C0RTN00000" />);
    expect(await screen.findByTestId('qr-carton')).toBeTruthy();
    cleanup();
    render(<PublicRegistrationPage token="REGSTRD00000" />);
    expect((await screen.findByTestId('already-registered')).textContent).toContain('98*****210');
    cleanup();
    render(<PublicRegistrationPage token="ZZZZZZZZZZZZ" />);
    expect(await screen.findByTestId('qr-invalid')).toBeTruthy();
  });
});

describe('publicRegistrationCode', () => {
  it('opens the public page for /?r=<code>, /r/<code> and #/r/<code>, the portal otherwise', async () => {
    const { publicRegistrationCode } = await import('@/app/publicRoute');
    // DEC-84: printed QR links (site root + query: never touched by the host's SPA redirect).
    expect(publicRegistrationCode({ pathname: '/', search: '?r=abcdefghjkmn', hash: '' })).toBe(
      'ABCDEFGHJKMN',
    );
    expect(
      publicRegistrationCode({ pathname: '/index.html', search: '?r=ABCDEFGHJK', hash: '' }),
    ).toBe('ABCDEFGHJK');
    expect(publicRegistrationCode({ pathname: '/', search: '?r=short', hash: '' })).toBeNull();
    expect(
      publicRegistrationCode({ pathname: '/', search: '?x=ABCDEFGHJKMN', hash: '' }),
    ).toBeNull();
    expect(
      publicRegistrationCode({ pathname: '/qr-codes', search: '?r=ABCDEFGHJKMN', hash: '' }),
    ).toBeNull();
    expect(publicRegistrationCode({ pathname: '/r/abcdefghjkmn', hash: '' })).toBe('ABCDEFGHJKMN');
    expect(publicRegistrationCode({ pathname: '/r/ABCDEFGHJK/', hash: '' })).toBe('ABCDEFGHJK');
    expect(publicRegistrationCode({ pathname: '/', hash: '#/r/ABCDEFGHJKMN' })).toBe(
      'ABCDEFGHJKMN',
    );
    expect(publicRegistrationCode({ pathname: '/', hash: '#/qr-codes' })).toBeNull();
    expect(publicRegistrationCode({ pathname: '/', hash: '' })).toBeNull();
    expect(publicRegistrationCode({ pathname: '/r/short', hash: '' })).toBeNull();
  });
});
