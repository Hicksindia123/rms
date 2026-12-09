/**
 * DEC-83: public Product Registration API (no RMS login). Plain fetch: the page must never send a
 * staff session token, and it does not load the auth provider.
 */
import { API_BASE_URL, ApiError } from '@/lib/api/client';

import type {
  OtpSent,
  OtpVerified,
  PublicDistrict,
  PublicQr,
  PublicState,
  PublicTexts,
  Registered,
} from '../types';

const BASE = `${API_BASE_URL}/api/v1/public/registration`;

async function call<T>(path: string, init?: { method?: 'POST'; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(init?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init?.body === undefined ? null : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error', null, null);
  }
  if (!res.ok) {
    let code = `HTTP_${String(res.status)}`;
    let message = res.statusText || 'Request failed';
    let details: unknown = null;
    let rid = res.headers.get('X-Request-ID');
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string; details?: unknown; request_id?: string };
      };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      details = body.error?.details ?? null;
      rid = body.error?.request_id ?? rid;
    } catch {
      // Not JSON (proxy page): keep the status text.
    }
    throw new ApiError(res.status, code, message, details, rid);
  }
  return (await res.json()) as T;
}

export const publicApi = {
  texts: (lang: string) => call<PublicTexts>(`/texts?lang=${encodeURIComponent(lang)}`),
  states: () => call<PublicState[]>('/states'),
  districts: (stateCode: string) =>
    call<PublicDistrict[]>(`/states/${encodeURIComponent(stateCode)}/districts`),
  qr: (token: string) => call<PublicQr>(`/qr/${encodeURIComponent(token)}`),
  sendOtp: (mobile: string) => call<OtpSent>('/otp', { method: 'POST', body: { mobile } }),
  verifyOtp: (otpId: string, mobile: string, code: string) =>
    call<OtpVerified>('/otp/verify', {
      method: 'POST',
      body: { otp_id: otpId, mobile, code },
    }),
  register: (body: {
    qr_token: string;
    session_token: string;
    full_name: string;
    state_code: string;
    district_id: string;
    consent: true;
    language: string;
  }) => call<Registered>('/register', { method: 'POST', body }),
};
