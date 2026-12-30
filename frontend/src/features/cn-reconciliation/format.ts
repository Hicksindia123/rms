import type { BadgeVariant } from '@/components/ui';

import type { CnStatus, MatchStatus } from './types';

/** "1234.5" -> "₹ 1,234.50"; no value -> a dash (never a zero that was not calculated). */
export function rupees(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return `₹ ${Number(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "5.00" -> "5%". */
export function percent(value: string | null | undefined): string {
  return value === null || value === undefined ? '—' : `${String(Number(value))}%`;
}

type Look = [label: string, variant: BadgeVariant];

export const CN_STATUS: Record<CnStatus, Look> = {
  NOT_REQUIRED: ['Not required', 'neutral'],
  PENDING: ['Pending', 'warning'],
  ISSUED: ['Issued', 'success'],
};

export const MATCH_STATUS: Record<MatchStatus, Look> = {
  MATCHED: ['Refund matched', 'success'],
  CONFIRMED: ['Verified by Accounts', 'success'],
  ISSUED: ['CN issued', 'success'],
  REFUND_PENDING: ['Refund not in report yet', 'info'],
  REPLACEMENT_SENT: ['Replacement sent, no refund', 'warning'],
  ORDER_NOT_FOUND: ['Not in Sales Report – upload a newer one', 'danger'],
  ITEM_NOT_MATCHED: ['Product not matched', 'danger'],
  AMBIGUOUS: ['More than one refund', 'warning'],
  QTY_DIFFERS: ['Quantity differs', 'warning'],
  NO_REPORT: ['No report for this platform', 'warning'],
};

export const EVENT_LABEL: Record<string, string> = {
  SALE: 'Sale',
  REFUND: 'Refund',
  CANCELLATION: 'Cancelled',
  REFUND_CANCELLED: 'Refund taken back',
  FREE_REPLACEMENT: 'Free replacement',
};

export const REPORT_LABEL: Record<string, string> = {
  AMAZON_MTR_B2C: 'Amazon MTR · B2C',
  AMAZON_MTR_B2B: 'Amazon MTR · B2B',
  FLIPKART_SALES: 'Flipkart Sales Report',
  FLIPKART_ORDERS: 'Flipkart Orders Report',
  FLIPKART_RETURNS: 'Flipkart Returns Report',
};

export const REVIEW_WARNING: Record<string, string> = {
  QTY_ABOVE_PURCHASE: 'More pieces than the party bought on the GP sheet',
  LATER_INVOICE_EXISTS: 'A later invoice exists after the goods slip date (not used)',
  GP_VALUE_MISMATCH: 'The GP line value does not fit its quantity, rate and discount',
  MANUAL_RATE: 'Rate entered by hand',
};

export const PAYMENT_LABEL: Record<string, string> = {
  PREPAID: 'Prepaid',
  POSTPAID: 'Postpaid',
  PART_PAID: 'Part paid',
};

/** The next numbers of a series: only the last digits count up, zeros are kept (CN/099 -> CN/100). */
export function numbersFrom(first: string, count: number): string[] | null {
  const found = /^(.*?)(\d{1,15})$/.exec(first.trim());
  if (!found) return null;
  const [, head = '', digits = ''] = found;
  return Array.from(
    { length: count },
    (_, n) => head + String(Number(digits) + n).padStart(digits.length, '0'),
  );
}
