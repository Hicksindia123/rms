/**
 * DEC-95 (user answer 2026-12-23): Short Expiry is booked with EITHER the expiry date (MM/YY,
 * sent as expiry_on = first day of that month; the server computes the months left) OR the time
 * left until expiry (YY/MM, sent as expiry_months). The server and the DB check the same limits
 * (not before the current month, at most 120 months ahead).
 */

export type ExpiryMode = 'date' | 'left';

/** date: a = MM, b = YY · left: a = years, b = months. Strings keep "not entered" apart from 0. */
export interface ExpiryValue {
  mode: ExpiryMode;
  a: string;
  b: string;
}

export type ExpiryPayload = { expiry_on: string } | { expiry_months: number };

export const emptyExpiry = (): ExpiryValue => ({ mode: 'date', a: '', b: '' });

/** Seed from a saved bucket: its expiry month when it has one, else its months left. */
export function expiryFromSaved(saved?: {
  expiry_on?: string | null | undefined;
  expiry_months?: number | null | undefined;
}): ExpiryValue {
  if (saved?.expiry_on) {
    const [y, m] = saved.expiry_on.split('-');
    return { mode: 'date', a: String(Number(m)), b: (y ?? '').slice(-2) };
  }
  if (saved?.expiry_months !== undefined && saved.expiry_months !== null) {
    return {
      mode: 'left',
      a: String(Math.floor(saved.expiry_months / 12)),
      b: String(saved.expiry_months % 12),
    };
  }
  return emptyExpiry();
}

/** DEC-87 / DEC-95: the expiry of a saved Short Expiry bucket, e.g. " (expires 08/2027)". */
export function expiryText(b: {
  expiry_on?: string | null | undefined;
  expiry_months?: number | null | undefined;
}): string {
  if (b.expiry_on) {
    const [y, m] = b.expiry_on.split('-');
    return ` (expires ${m ?? ''}/${y ?? ''})`;
  }
  if (b.expiry_months === 0) return ' (expires this month)';
  return b.expiry_months ? ` (expires in ${String(b.expiry_months)} mo)` : '';
}

const whole = (s: string): number | null => (/^\d{1,2}$/.test(s.trim()) ? Number(s.trim()) : null);

/** The request fields, or an error text when the entry is incomplete or out of range. */
export function expiryPayload(
  v: ExpiryValue,
  today: Date = new Date(),
): { payload: ExpiryPayload } | { error: string } {
  if (v.mode === 'date') {
    const mm = whole(v.a);
    const yy = whole(v.b);
    if (mm === null || yy === null || mm < 1 || mm > 12) {
      return { error: 'Enter the expiry month (MM) and year (YY)' };
    }
    const months = (2000 + yy) * 12 + mm - (today.getFullYear() * 12 + today.getMonth() + 1);
    if (months < 0) return { error: 'This date has passed: book the pieces as Expired' };
    if (months > 120) return { error: 'At most 120 months ahead' };
    return { payload: { expiry_on: `${String(2000 + yy)}-${String(mm).padStart(2, '0')}-01` } };
  }
  if (v.a.trim() === '' && v.b.trim() === '') {
    return { error: 'Enter the years and / or months left' };
  }
  const years = v.a.trim() === '' ? 0 : whole(v.a);
  const months = v.b.trim() === '' ? 0 : whole(v.b);
  if (years === null || months === null || months > 11) {
    return { error: 'Years 0-10, months 0-11' };
  }
  const total = years * 12 + months;
  if (total > 120) return { error: 'At most 10 years (120 months)' };
  return { payload: { expiry_months: total } };
}
