/**
 * Status code -> visual tone (DEC-79 §4.3): ONE table for every status pill. Purely visual: the
 * label still comes from the API / DB configuration (GS_STATUS, ECOM_RETURN_STATUS …). Codes are
 * grouped by domain because the same code can mean different things (CLOSED, DRAFT …).
 * Phase 10 convention: neutral = not started / cancelled, info = being worked, warning = waiting
 * for a decision or another team, success = held safely / closed, danger = blocked.
 */
export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'pending';
export type StatusDomain = 'gs' | 'ecom' | 'transfer';

const TONES: Record<StatusDomain, Record<string, StatusTone>> = {
  gs: {
    GATE_CREATED: 'neutral',
    CLOSED: 'success',
    CANCELLED: 'neutral',
    CSR_APPROVAL_PENDING: 'warning',
    RM_REVIEW: 'warning',
    CATEGORISATION: 'info',
    PENDING_TRANSFER_SLIP: 'warning', // DEC-64
    TRANSFER_SLIP_GENERATED: 'info', // DEC-65
    STORE_ACKNOWLEDGED: 'success', // DEC-66
    STORE_PROCESSING: 'info', // DEC-67
    ACCOUNTS_PENDING: 'warning', // DEC-71
    NOT_ALLOWED_HOLD: 'danger', // DEC-71 Q21
    DISPATCH_PENDING: 'warning',
    SALES_RETURN_HOLD: 'warning',
    HELD_AT_INTERMEDIATE_STORE: 'success',
    COMMERCIAL_RESOLUTION: 'warning',
    AWAITING_NOTIFICATION: 'warning',
  },
  ecom: {
    DRAFT: 'warning',
    IN_CHECKING: 'info',
    PENDING_TICKET: 'warning',
    TICKET_RAISED: 'info',
    PENDING_UNBOXING: 'warning', // DEC-76
    UNBOXED: 'info', // DEC-76
    CLOSED: 'success',
    VOIDED: 'neutral',
  },
  transfer: {
    INITIATED: 'info',
    ACCEPTED: 'success',
    DISCREPANCY: 'danger',
    RECONCILED: 'success',
    CANCELLED: 'neutral',
  },
};

/** Tone of a status code in a domain; `fallback` for codes the table does not know. */
export function statusTone(
  domain: StatusDomain,
  code: string,
  fallback: StatusTone = 'info',
): StatusTone {
  return TONES[domain][code] ?? fallback;
}
