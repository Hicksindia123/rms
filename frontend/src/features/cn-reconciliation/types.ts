/** DEC-104: API shapes of the Credit Note reconciliation (money and rates are strings). */

// --- offline CN Review Sheet -------------------------------------------------------------------
export interface GpStatus {
  imported_at: string | null;
  lines: number;
  last_bill_date: string | null;
  auto_enabled: boolean;
  interval_minutes: number | null;
  checked_at: string | null;
  outcome: string | null;
  message: string | null;
}

export type CnStatus = 'NOT_REQUIRED' | 'PENDING' | 'ISSUED';

export interface ReviewRow {
  gs_id: string;
  gs_no: string;
  gs_status: string;
  gs_date: string;
  party_name: string | null;
  slip_no: string;
  version_no: number;
  approved_at: string;
  cn_qty: number;
  cn_status: CnStatus;
  cn_no: string | null;
  cn_date: string | null;
  cn_value: string | null;
  issued_by_name: string | null;
  issued_at: string | null;
  challan_status: CnStatus;
  challan_no: string | null;
}

export interface ReviewList {
  can_issue: boolean;
  gp: GpStatus;
  rows: ReviewRow[];
}

export interface RateCandidate {
  line_key: string;
  bill_no: string;
  bill_date: string;
  product_name: string;
  quantity: string;
  rate: string;
  discount_pct: string;
  net_rate: string;
  gst_pct: string | null;
}

export interface TaxAmounts {
  taxable_value: string;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  total_value: string;
}

export interface ReviewLine {
  gs_item_id: string;
  line_no: number;
  product_id: string | null;
  product_code: string | null;
  product_name: string;
  qty: number;
  rate_source: string | null;
  rate_reason: string | null;
  bill_no: string | null;
  bill_date: string | null;
  gp_party_name: string | null;
  gp_product_name: string | null;
  rate: string | null;
  discount_pct: string | null;
  net_rate: string | null;
  gst_pct: string | null;
  gst_basis: string | null;
  purchased_qty: string | null;
  taxable_value: string | null;
  cgst_amount: string | null;
  sgst_amount: string | null;
  igst_amount: string | null;
  total_value: string | null;
  problem: string | null;
  warnings: string[];
  candidates: RateCandidate[];
}

export interface ReviewSheet extends ReviewRow {
  slip_id: string;
  party_id: string | null;
  party_code: string | null;
  state_code: string | null;
  is_inter_state: boolean;
  gp_party_names: string[];
  lines: ReviewLine[];
  totals: (TaxAmounts & { qty: number }) | null;
  can_issue: boolean;
  can_map: boolean;
  blockers: string[];
  gp: GpStatus;
}

export type RateChoiceIn =
  | { line_key: string; reason: string }
  | { manual_rate: string; manual_gst_pct: string; reason: string };

export interface GpName {
  key: string;
  name: string;
  last_bill_date: string;
  mapped_to: string | null;
}

export interface GpNames {
  names: GpName[];
  truncated: boolean;
}

// --- marketplace import ------------------------------------------------------------------------
export type Marketplace = 'AMAZON' | 'FLIPKART';

export interface ImportBatch {
  id: string;
  marketplace: Marketplace;
  report_kind: string;
  file_name: string;
  rows_total: number;
  rows_new: number;
  rows_duplicate: number;
  rows_updated: number;
  rows_locked: number;
  rows_failed: number;
  first_event: string | null;
  last_event: string | null;
  uploaded_at: string;
  uploaded_by_name: string | null;
}

export interface ImportHistory {
  can_import: boolean;
  max_file_mb: number;
  batches: ImportBatch[];
}

export interface ImportIssues {
  batch: ImportBatch;
  issues: { source_row: number; kind: string; order_id: string | null; reason: string }[];
  truncated: boolean;
}

export type MatchStatus =
  | 'MATCHED'
  | 'CONFIRMED'
  | 'ORDER_NOT_FOUND'
  | 'ITEM_NOT_MATCHED'
  | 'REFUND_PENDING'
  | 'REPLACEMENT_SENT'
  | 'AMBIGUOUS'
  | 'QTY_DIFFERS'
  | 'NO_REPORT'
  | 'ISSUED';

export interface ReturnMatch {
  return_id: string;
  return_no: string;
  platform_code: string;
  platform_label: string;
  order_id: string;
  entry_date: string;
  products: string;
  refund_qty: number;
  match_status: MatchStatus;
  cn_no: string | null;
}

// --- match products (DEC-106) ------------------------------------------------------------------
export interface ListingRow {
  marketplace: Marketplace;
  listing_id: string;
  sku: string;
  product_title: string;
  units_sold: number;
  product_id: string | null;
  product_text: string | null;
  pieces_per_unit: number | null;
  matched_by_system: boolean;
  match_reason: string | null;
  system_can_match: boolean;
  suggested_id: string | null;
  suggested_text: string | null;
}

export interface Listings {
  rows: ListingRow[];
  products: { id: string; text: string }[];
  matched_now: number | null;
  can_edit: boolean;
}

export interface ListingChoiceIn {
  marketplace: Marketplace;
  listing_id: string;
  sku: string;
  product_id: string;
  pieces_per_unit: number;
}

// --- mapping sheet (DEC-107) -------------------------------------------------------------------
interface SheetListing {
  marketplace: Marketplace;
  listing_id: string;
  sku: string;
  product_title: string;
  sheet_name: string;
}
export interface SheetMatch extends SheetListing {
  product_id: string;
  product_text: string;
  pieces_per_unit: number;
  other_suggestion: string | null;
}
export interface SheetPreview {
  rows_read: number;
  new: SheetMatch[];
  different: (SheetListing & { product_text: string; current_text: string })[];
  problems: (SheetListing & { reason: string })[];
  already_matched: number;
  not_imported: string[];
}
export interface SheetChoiceIn extends ListingChoiceIn {
  sheet_name: string;
}

// --- refund CN preparation ---------------------------------------------------------------------
export interface SourceRow extends TaxAmounts {
  id: string;
  event_type: string;
  event_date: string;
  order_date: string | null;
  listing_id: string;
  sku: string;
  product_title: string;
  qty: number;
  product_id: string | null;
  product_text: string | null;
  pieces: number | null;
  used: number;
  taken_back: boolean;
  invoice_no: string | null;
  invoice_date: string | null;
  marketplace_cn_no: string | null;
  marketplace_cn_date: string | null;
  ship_state: string | null;
  gross_amount: string;
  seller_discount: string;
  platform_discount: string;
  shipping_amount: string;
  gst_pct: string;
  flags: string[];
}

export interface CnLine extends TaxAmounts {
  item_id: string;
  basis: 'REFUND_ROW' | 'SALE_ROW' | 'MANUAL' | 'FREE_ITEM';
  pieces: number;
  gst_pct: string;
  reason: string | null;
  transaction_id: string | null;
  row_pieces: number | null;
}

export interface PrepItem {
  item_id: string;
  line_no: number;
  product_id: string | null;
  product_text: string;
  returned_qty: number;
  refund_qty: number;
  match_status: MatchStatus;
  lines: CnLine[];
}

export interface Preparation {
  return_id: string;
  return_no: string;
  entry_date: string;
  platform_code: string;
  platform_label: string;
  order_id: string;
  status: string;
  status_label: string;
  resolved_at: string;
  resolution_note: string | null;
  items: PrepItem[];
  rows: SourceRow[];
  totals: TaxAmounts | null;
  warnings: string[];
  blockers: string[];
  credit_note: {
    cn_no: string;
    cn_date: string;
    cn_value: string;
    remarks: string | null;
    created_at: string;
    created_by_name: string | null;
  } | null;
  can_edit: boolean;
  can_issue: boolean;
  business_today: string;
}

export type MatchChoiceIn =
  | { transaction_ids: string[]; reason: string }
  | { manual_taxable: string; manual_gst_pct: string; is_inter_state: boolean; reason: string };

// --- overview ----------------------------------------------------------------------------------
export interface OverviewRow {
  channel: 'OFFLINE' | 'ECOMMERCE';
  ref_id: string;
  ref_no: string;
  ref_date: string;
  platform_code: string | null;
  platform_label: string | null;
  party_or_order: string | null;
  cn_status: CnStatus;
  match_status: MatchStatus | null;
  cn_no: string | null;
  cn_date: string | null;
  cn_value: string | null;
  cn_by_name: string | null;
  cn_at: string | null;
  challan_status: CnStatus;
  challan_no: string | null;
  challan_date: string | null;
  challan_by_name: string | null;
  challan_at: string | null;
}

export interface Overview {
  counts: {
    rows: number;
    offline_cn_pending: number;
    offline_cn_issued: number;
    offline_cn_value: string;
    ecom_cn_pending: number;
    ecom_cn_issued: number;
    ecom_cn_value: string;
    challan_pending: number;
    challan_issued: number;
  };
  rows: OverviewRow[];
  truncated: boolean;
}

/** DEC-115: one order of the credit note list of a date. */
export interface CnListRow {
  return_id: string;
  return_no: string;
  platform_label: string;
  order_id: string;
  products: string;
  answers: string[];
  payment_type: string | null;
  marketplace_docs: string[];
  /** null = not ready, see blockers. */
  total: string | null;
  warnings: string[];
  blockers: string[];
}

export interface CnList {
  business_today: string;
  dates: { entry_date: string; orders: number }[];
  entry_date: string | null;
  rows: CnListRow[];
}
