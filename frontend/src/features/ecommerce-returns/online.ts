import { apiDownload, apiRequest } from '@/lib/api/client';

import type { Condition, Quality, QualityQty } from './quality';
import type { Option, QualityChoices } from './types';

/** DEC-121: the online returns goods flow. Labels come from the API. */
export type Stage =
  | 'OLD_FLOW'
  | 'QUALITY'
  | 'SLIPS'
  | 'HANDOVER'
  | 'IN_PROGRESS'
  | 'CREDIT_NOTES'
  | 'ACCOUNTS'
  | 'DONE';
export type RiQuality = Exclude<Quality, 'GOOD'>;
export type VendorState = 'NOT_SENT' | 'AWAITING_RETURN' | 'PARTIALLY_RECEIVED' | 'FULLY_RECEIVED';

export const VENDOR_STATE: Record<VendorState, string> = {
  NOT_SENT: 'Not Sent',
  AWAITING_RETURN: 'Sent - Awaiting Return',
  PARTIALLY_RECEIVED: 'Partially Received',
  FULLY_RECEIVED: 'Fully Received Back',
};

/** Tables with many number columns: every column fits a 1280 px screen. */
export const NARROW_TABLE =
  'min-w-0 [&_th]:!whitespace-normal [&_th]:!px-2 [&_td]:!px-2 [&_th]:align-bottom';

export interface Figures {
  received: number;
  good: number;
  damaged: number;
  other_brand: number;
  wrong_product: number;
  unclassified: number;
  cn: number;
  store: number;
  adjusted: number;
}

export interface Day extends Figures {
  entry_date: string;
  batch_no: string | null;
  stage: Stage;
  stage_label: string;
  since: string | null;
  orders: number;
  drafts: number;
  wait_quality: number;
  wait_executive: number;
  wait_packaging: number;
  wait_ri: number;
  wait_store: number;
  not_available: number;
  discrepancy: number;
  unanswered: number;
  cn_open: number;
  posted: boolean;
  can_act: boolean;
}

export interface DayList {
  qualities: Option[];
  stages: Option[];
  days: Day[];
}

export interface GoodsItem {
  item_id: string;
  return_id: string;
  return_no: string;
  platform_label: string;
  order_id: string;
  return_status: string;
  is_ours: boolean;
  product_code: string | null;
  product_name: string;
  qty: number;
  qualities: QualityQty[];
  hint: string | null;
}

export interface SlipGroup {
  key: string;
  product_code: string | null;
  product_name: string;
  quality_code: Quality;
  qty: number;
  returns: number;
}

export interface CartonSlip {
  id: string;
  slip_no: string;
  product_code: string | null;
  product_name: string;
  quality_code: Quality;
  qty: number;
  carton_no: number;
  carton_count: number;
  status: 'OPEN' | 'HANDED_OVER' | 'VOIDED';
  handover_no: string | null;
  handed_at: string | null;
  handed_by: string | null;
  prints: number;
  last_printed_at: string | null;
  return_nos: string[];
}

export type SlipCategory = 'GOOD' | 'DAMAGED' | 'DIFFERENT';

/** DEC-122: one printed slip per category; it shows the pieces as they are recorded now. */
export interface CategorySlip {
  code: SlipCategory;
  label: string;
  slip_no: string | null;
  qty: number;
  returns: number;
  lines: {
    product_code: string | null;
    product_name: string;
    quality_code: Quality;
    qty: number;
    vendor: boolean;
  }[];
  return_nos: string[];
  slip_ids: string[];
  open_ids: string[];
  handed_at: string | null;
  handed_by: string | null;
  prints: number;
  last_printed_at: string | null;
}

export interface PackagingLine {
  id: string;
  source: 'GATE' | 'VENDOR' | 'CORRECTION';
  product_code: string;
  product_name: string;
  handed_qty: number;
  received_qty: number | null;
  receive_note: string | null;
  corrected_out: number;
  packaged_qty: number | null;
  not_available_qty: number | null;
  sent_qty: number;
  stored_qty: number;
  missing_qty: number;
  ready_qty: number;
  received_by: string | null;
  remarks: string | null;
}

export interface TransferLine {
  id: string;
  product_code: string;
  product_name: string;
  qty: number;
  received_qty: number | null;
  note: string | null;
  resolution: 'RETURNED' | 'MISSING' | null;
  resolve_note: string | null;
}

export interface Transfer {
  id: string;
  transfer_no: string;
  created_at: string;
  created_by_name: string | null;
  received_at: string | null;
  received_by_name: string | null;
  lines: TransferLine[];
}

export interface RiEntry {
  id: string;
  entry_date: string;
  return_id: string;
  return_no: string;
  order_id: string;
  item_id: string;
  quality_code: RiQuality;
  product_code: string | null;
  product_name: string;
  found_desc: string | null;
  /** DEC-124: the product we sent, when this one was received instead. */
  instead_of: string | null;
  handed_qty: number;
  received_qty: number | null;
  receive_note: string | null;
  received_at: string | null;
  vendor_eligible: boolean;
  available: number;
  vendor_pending: number;
  vendor_sent: number;
  vendor_back: number;
  at_vendor: number;
  to_check: number;
  /** Pieces a correction moved to another quality; the entry stays as history. */
  corrected_out: number;
  vendor_state: VendorState | null;
}

export interface DayDetail extends Day {
  qualities: Option[];
  quality_choices: QualityChoices;
  can: {
    quality: boolean;
    executive: boolean;
    packaging: boolean;
    ri: boolean;
    store: boolean;
    accounts: boolean;
    correct: boolean;
  };
  items: GoodsItem[];
  slip_groups: SlipGroup[];
  slips: CartonSlip[];
  category_slips: CategorySlip[];
  packaging: PackagingLine[];
  transfers: Transfer[];
  ri_entries: RiEntry[];
}

export interface Ledger {
  qualities: Option[];
  can_act: boolean;
  can_correct: boolean;
  can_edit_rules: boolean;
  totals: {
    quality_code: RiQuality;
    received: number;
    available: number;
    vendor_pending: number;
    at_vendor: number;
    to_check: number;
  }[];
  rows: RiEntry[];
  truncated: boolean;
}

export interface LedgerEntry {
  entry: RiEntry;
  moves: {
    kind: string;
    qty: number;
    at: string;
    by_name: string | null;
    dispatch_no: string | null;
    vendor_name: string | null;
    challan_no: string | null;
    reference: string | null;
    on_date: string | null;
    remarks: string | null;
  }[];
}

export interface Dispatch {
  id: string;
  dispatch_no: string;
  vendor_name: string;
  challan_no: string;
  sent_on: string;
  remarks: string | null;
  created_by_name: string | null;
  sent: number;
  received: number;
  pending: number;
  state: VendorState;
  lines: {
    entry_id: string;
    return_no: string;
    product_code: string | null;
    product_name: string;
    sent: number;
    received: number;
    pending: number;
  }[];
}

export interface Dispatches {
  can_act: boolean;
  vendors: string[];
  rows: Dispatch[];
}

export interface VendorRule {
  subcategory_id: string | null;
  product_id: string | null;
  code: string;
  name: string;
  eligible: boolean | null;
}

export interface VendorRules {
  subcategories: VendorRule[];
  products: VendorRule[];
}

export interface ReconDay extends Figures {
  entry_date: string;
  stage: Stage;
  stage_label: string;
}

export interface Recon {
  rows: ReconDay[];
  total: Figures;
}

export interface Proposal {
  product_code: string | null;
  product_name: string;
  cn: number;
  store: number;
  head_code: string | null;
  head_label: string | null;
  qty: number;
}

export interface Adjustment {
  id: string;
  adjustment_no: string;
  kind: 'POST' | 'REVERSAL';
  reverses_no: string | null;
  reversed: boolean;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
  lines: (Proposal & { value: string })[];
}

export interface ReconReturn {
  return_id: string;
  return_no: string;
  platform_label: string;
  order_id: string;
  product_code: string | null;
  product_name: string;
  qty: number;
  good: number;
  damaged: number;
  other_brand: number;
  wrong_product: number;
  found_desc: string | null;
  resolution_label: string | null;
  cn_no: string | null;
  cn: number;
}

export interface ReconDetail extends ReconDay {
  batch_no: string | null;
  can_post: boolean;
  can_reverse: boolean;
  waiting: Record<string, number> | null;
  /** `found` (DEC-124): pieces received instead of another product of ours. */
  products: (Figures & { product_code: string | null; product_name: string; found: number })[];
  proposal: Proposal[];
  adjustments: Adjustment[];
  returns: ReconReturn[];
}

export interface FoundPiece {
  product_id: string;
  quality_code: Condition;
}
export interface Correction {
  item_id: string;
  from_quality: Quality;
  to_quality: Quality;
  qty: number;
  /** DEC-124: the received product of Wrong Product pieces, before and after. */
  from_found: FoundPiece | null;
  to_found: FoundPiece | null;
  found_desc: string | null;
  /** DEC-122: the "different product" is this product of ours. */
  product_id: string | null;
  reason: string;
}

export interface Count {
  id: string;
  qty: number;
  note: string | null;
}
export interface Piece {
  id: string;
  qty: number;
}

const base = '/online-returns';
const day = (d: string) => `${base}/days/${encodeURIComponent(d)}`;
const recon = `${base}/reconciliation`;
const post = <T>(path: string, body: unknown, idempotencyKey: string) =>
  apiRequest<T>(path, { method: 'POST', body, idempotencyKey });

export const onlineApi = {
  days: (q: { date_from: string; date_to: string; open_only: boolean }) =>
    apiRequest<DayList>(`${base}/days`, {
      query: {
        date_from: q.date_from || undefined,
        date_to: q.date_to || undefined,
        open_only: q.open_only,
      },
    }),
  day: (d: string) => apiRequest<DayDetail>(day(d)),
  /** Every command of a date answers with the date. Idempotency-Key (G-16). */
  step: (d: string, step: string, body: unknown, key: string) =>
    post<DayDetail>(`${day(d)}/${step}`, body, key),
  storeReceive: (transferId: string, lines: Count[], key: string) =>
    post<DayDetail>(`${base}/store-transfers/${transferId}/receive`, { lines }, key),
  resolve: (lineId: string, resolution: 'RETURNED' | 'MISSING', note: string, key: string) =>
    post<DayDetail>(`${base}/store-transfer-lines/${lineId}/resolve`, { resolution, note }, key),
  correct: (body: Correction, key: string) => post<DayDetail>(`${base}/corrections`, body, key),
  /** DEC-125: the A4 sheet of one issue to the Main Store, printed and signed on paper. */
  handoverSheet: (t: Transfer, d: string) =>
    apiDownload(
      `${base}/store-transfers/${t.id}/handover-sheet.pdf`,
      undefined,
      `${t.transfer_no.replace(/\//g, '-')}-returns-of-${d.split('-').reverse().join('-')}.pdf`,
    ),
  /** Records the print; no goods move. */
  printSlips: (d: string, categories: SlipCategory[]) =>
    apiDownload(`${day(d)}/slips/print`, undefined, `online-returns-slips-${d}.pdf`, {
      categories,
    }),

  ledger: (query: Record<string, string | boolean | undefined>) =>
    apiRequest<Ledger>(`${base}/ledger`, { query }),
  ledgerEntry: (id: string) => apiRequest<LedgerEntry>(`${base}/ledger/${id}`),
  vendorCheck: (
    id: string,
    body: { ok_qty: number; faulty_qty: number; remarks: string | null },
    key: string,
  ) => post<LedgerEntry>(`${base}/ledger/${id}/vendor-check`, body, key),
  dispatches: () => apiRequest<Dispatches>(`${base}/vendor-dispatches`),
  send: (
    body: {
      vendor_name: string;
      challan_no: string;
      sent_on: string;
      remarks: string | null;
      lines: Piece[];
    },
    key: string,
  ) => post<Dispatches>(`${base}/vendor-dispatches`, body, key),
  vendorReceive: (
    id: string,
    body: { received_on: string; reference: string | null; remarks: string | null; lines: Piece[] },
    key: string,
  ) => post<Dispatches>(`${base}/vendor-dispatches/${id}/receipts`, body, key),
  rules: () => apiRequest<VendorRules>(`${base}/vendor-rules`),
  setRule: (
    body: { subcategory_id?: string; product_id?: string; eligible: boolean | null },
    idempotencyKey: string,
  ) => apiRequest<VendorRules>(`${base}/vendor-rules`, { method: 'PUT', body, idempotencyKey }),

  recon: (date_from: string, date_to: string) =>
    apiRequest<Recon>(recon, {
      query: { date_from: date_from || undefined, date_to: date_to || undefined },
    }),
  reconDay: (d: string) => apiRequest<ReconDetail>(`${recon}/${encodeURIComponent(d)}`),
  postAdjustment: (d: string, note: string | null, key: string) =>
    post<ReconDetail>(`${recon}/${encodeURIComponent(d)}/adjustments`, { note }, key),
  reverse: (id: string, reason: string, key: string) =>
    post<ReconDetail>(`${base}/adjustments/${id}/reverse`, { reason }, key),
  exportXlsx: (by: 'date' | 'product', date_from: string, date_to: string) =>
    apiDownload(
      `${recon}/export.xlsx`,
      { by, date_from: date_from || undefined, date_to: date_to || undefined },
      `online-returns-by-${by}.xlsx`,
    ),
};
