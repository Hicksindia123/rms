/**
 * DEC-92 (user spec 2026-12-18): Allowed / Not Allowed by the Intermediate Store RI right after
 * the categorisation lock - a hard gate before the transfer slips. Shapes mirror
 * backend/app/modules/item_verdicts/schemas.py.
 */
import { apiRequest, toApiError } from '@/lib/api/client';

export interface VerdictLabels {
  allowed: string;
  not_allowed: string;
}

export interface VerdictLine {
  gs_item_id: string;
  line_no: number;
  product_id: string;
  product_code: string | null;
  product_name: string;
  store_code: string | null;
  store_name: string | null;
  condition_field_id: string | null;
  condition_code: string | null;
  condition_label: string | null;
  qty: number;
  /** null = not decided yet (or stale after a Management edit of the split). */
  allowed_qty: number | null;
  not_allowed_qty: number | null;
  /** DEC-95: decided by a system verdict rule (locked for RI); null = RI decides this line. */
  rule_verdict?: 'ALLOWED' | 'NOT_ALLOWED' | null;
}

export interface GsVerdict {
  gs_id: string;
  gs_no: string;
  status: string;
  party_name: string | null;
  verdict_required: boolean;
  finalised: boolean;
  finalised_at: string | null;
  finalised_by_name: string | null;
  can_edit: boolean;
  labels: VerdictLabels;
  lines: VerdictLine[];
  total_qty: number;
  allowed_qty: number;
  not_allowed_qty: number;
}

export interface VerdictLineIn {
  gs_item_id: string;
  condition_field_id: string | null;
  not_allowed_qty: number;
}

/** Error text with the request id (retry + support). */
export function verdictErrorMessage(err: unknown): string {
  const e = toApiError(err);
  return e.requestId ? `${e.message} (Request ID: ${e.requestId})` : e.message;
}

export const itemVerdictsApi = {
  get: (gsId: string) => apiRequest<GsVerdict>(`/gs/${encodeURIComponent(gsId)}/verdicts`),

  /** Decide every line and finalise in one transaction (Idempotency-Key, G-16). */
  finalise: (gsId: string, lines: VerdictLineIn[], idempotencyKey: string) =>
    apiRequest<GsVerdict>(`/gs/${encodeURIComponent(gsId)}/verdicts/finalise`, {
      method: 'POST',
      body: { lines },
      idempotencyKey,
    }),
};

/** DEC-95: the Not Allowed pieces a system rule fixes for a line; null = RI decides. */
export function ruleNotAllowed(l: VerdictLine): number | null {
  if (l.rule_verdict === 'NOT_ALLOWED') return l.qty;
  if (l.rule_verdict === 'ALLOWED') return 0;
  return null;
}

/** Key of a verdict line (item + condition split). */
export const lineKey = (l: { gs_item_id: string; condition_field_id: string | null }): string =>
  `${l.gs_item_id}:${l.condition_field_id ?? '-'}`;
