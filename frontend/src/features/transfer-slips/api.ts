/**
 * Phase P5 (DEC-65): transfer slips + edit requests; Phase P6 (DEC-66): store acknowledgement and
 * discrepancy reports. Shapes mirror backend/app/modules/transfer_slips/schemas.py.
 */
import { apiDownload, apiRequest, toApiError } from '@/lib/api/client';

export interface StoreRef {
  id: string;
  code: string;
  name: string;
}

export interface PendingBucket {
  field_code: string | null;
  label: string;
  qty: number;
}

export interface PendingLine {
  item_id: string;
  line_no: number;
  product_code: string | null;
  product_name: string;
  documented_qty: number;
  received_qty: number;
  store: StoreRef | null;
  buckets: PendingBucket[];
  on_slip_no: string | null;
}

export interface EditRequest {
  id: string;
  gs_id: string;
  gs_no: string;
  party_name: string | null;
  reason: string;
  status: 'OPEN' | 'EDITED' | 'REJECTED';
  requested_by_name: string | null;
  requested_at: string;
  resolved_by_name: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface PendingGs {
  gs_id: string;
  gs_no: string;
  /** DEC-88: RO (Replacement) / CSR (Complete Sales Return: lines without a condition split). */
  category_code?: string | null;
  category_label?: string | null;
  party_id: string | null;
  party_name: string | null;
  station_name: string | null;
  state_name: string | null;
  cartons: number | null;
  received_date: string | null;
  locked_at: string | null;
  stores: StoreRef[];
  physical_qty: number;
  lines: PendingLine[];
  open_edit_request: EditRequest | null;
  partially_on_slips: boolean;
  /** DEC-92: RI's Allowed / Not Allowed must be finalised before the slip (hard gate). */
  verdict_required?: boolean;
  verdict_finalised?: boolean;
}

export type SlipStatus = 'GENERATED' | 'ACKNOWLEDGED' | 'VOIDED';

/** The part of one Intermediate Store on a Transfer Slip (DEC-110: `sheet_no` is the slip). */
export interface SlipSummary {
  id: string;
  sheet_no: string;
  slip_no: string;
  store: StoreRef;
  status: SlipStatus;
  gs_count: number;
  gs_nos: string[];
  relevant_qty: number;
  grand_total_qty: number;
  generated_by_name: string | null;
  generated_at: string;
  voided_at: string | null;
  void_reason: string | null;
  acknowledged_at: string | null;
  discrepancy_count: number;
}

export interface SlipGs {
  gs_id: string;
  gs_no: string;
  party_name: string | null;
  station_name: string | null;
  state_name: string | null;
  cartons: number | null;
  received_date: string | null;
  relevant_qty: number;
  total_qty: number;
}

export interface SlipLine {
  id: string;
  gs_id: string;
  gs_item_id: string;
  line_no: number;
  product_code: string | null;
  product_name: string;
  bucket_label: string | null;
  qty: number;
  is_relevant: boolean;
  belongs_store_name: string;
}

/** DEC-66 (Q13): a discrepancy the store reported (remark only). */
export interface SlipDiscrepancy {
  id: string;
  remark: string;
  reported_by_name: string | null;
  reported_at: string;
}

export interface SlipDetail extends SlipSummary {
  custody_transfer_id: string;
  goods_slips: SlipGs[];
  lines: SlipLine[];
  acknowledged_by_name: string | null;
  acknowledge_remarks: string | null;
  discrepancies: SlipDiscrepancy[];
  /** The signed-in user may acknowledge / report a discrepancy (a user of the slip's store). */
  can_acknowledge: boolean;
}

export interface GenerateResult {
  slips: SlipSummary[];
  goods_slip_ids: string[];
}

export interface SlipPage {
  items: SlipSummary[];
  total: number;
}

export interface GsTransferSlips {
  gs_id: string;
  slips: SlipSummary[];
  edit_requests: EditRequest[];
  open_edit_request: EditRequest | null;
}

/** DEC-110: the parts of one slip together, in the order of the list. */
export function bySheet(slips: SlipSummary[]): { sheetNo: string; parts: SlipSummary[] }[] {
  const sheets = new Map<string, SlipSummary[]>();
  for (const s of slips) sheets.set(s.sheet_no, [...(sheets.get(s.sheet_no) ?? []), s]);
  return [...sheets.entries()].map(([sheetNo, parts]) => ({ sheetNo, parts }));
}

/** CLAUDE.md rule h: an error message always carries the request id when the API returned one. */
export function slipErrorMessage(err: unknown): string {
  const e = toApiError(err);
  return e.requestId ? `${e.message} (Request ID: ${e.requestId})` : e.message;
}

export const transferSlipsApi = {
  pending: () => apiRequest<PendingGs[]>('/transfer-slips/pending'),

  /** One slip for the selected GSs, with a part per Intermediate Store (DEC-110). Stock-moving: Idempotency-Key (G-16). */
  generate: (gsIds: string[], idempotencyKey: string) =>
    apiRequest<GenerateResult>('/transfer-slips', {
      method: 'POST',
      body: { gs_ids: gsIds },
      idempotencyKey,
    }),

  list: (query: { status?: SlipStatus | ''; q?: string; page?: number }) =>
    apiRequest<SlipPage>('/transfer-slips', {
      query: {
        status: query.status || undefined,
        q: query.q?.trim() || undefined,
        page: query.page ?? 1,
        page_size: 25,
      },
    }),

  detail: (slipId: string) =>
    apiRequest<SlipDetail>(`/transfer-slips/${encodeURIComponent(slipId)}`),

  /** The whole slip: every store's items and signature, whichever part it is opened from. */
  downloadPdf: (slip: { id: string; sheet_no: string }) =>
    apiDownload(
      `/transfer-slips/${encodeURIComponent(slip.id)}/pdf`,
      undefined,
      `${slip.sheet_no.replace(/\//g, '-')}.pdf`,
    ),

  /** DEC-66: the store acknowledges the whole slip (stock TRANSIT -> store). Idempotency-Key (G-16). */
  acknowledge: (slipId: string, remarks: string | null, idempotencyKey: string) =>
    apiRequest<SlipDetail>(`/transfer-slips/${encodeURIComponent(slipId)}/acknowledge`, {
      method: 'POST',
      body: { remarks },
      idempotencyKey,
    }),

  /** DEC-66 (Q13): remark only; alerts the RM + Management; the slip stays open. */
  reportDiscrepancy: (slipId: string, remark: string, idempotencyKey: string) =>
    apiRequest<SlipDetail>(`/transfer-slips/${encodeURIComponent(slipId)}/discrepancies`, {
      method: 'POST',
      body: { remark },
      idempotencyKey,
    }),

  forGs: (gsId: string) =>
    apiRequest<GsTransferSlips>(`/gs/${encodeURIComponent(gsId)}/transfer-slips`),

  requestEdit: (gsId: string, reason: string, idempotencyKey: string) =>
    apiRequest<EditRequest>(`/gs/${encodeURIComponent(gsId)}/edit-requests`, {
      method: 'POST',
      body: { reason },
      idempotencyKey,
    }),

  resolveEdit: (
    requestId: string,
    outcome: 'EDITED' | 'REJECTED',
    note: string | null,
    idempotencyKey: string,
  ) =>
    apiRequest<EditRequest>(
      `/transfer-slips/edit-requests/${encodeURIComponent(requestId)}/resolve`,
      { method: 'POST', body: { outcome, note }, idempotencyKey },
    ),
};
