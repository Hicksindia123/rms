/** DEC-73: E-Commerce Returns (mirrors backend app/modules/ecommerce_returns/schemas.py). */
import type { MatchStatus } from '@/features/cn-reconciliation/types';

import type { UploadTicket } from '@/features/unboxing/api';

export type ReturnStatus =
  | 'DRAFT'
  | 'IN_CHECKING'
  | 'PENDING_TICKET'
  | 'TICKET_RAISED'
  | 'PENDING_UNBOXING' // DEC-76: the E-Commerce Executive finished
  | 'UNBOXED' // DEC-76: on an action sheet
  | 'CLOSED'
  | 'VOIDED';
export type ProductTypeCode = 'COMPANY_PRODUCT' | 'DIFFERENT_PRODUCT';
export type QcRoutingCode = 'TICKET_RAISE' | 'ISSUE_TO_CHECKING';
export type ResponseCode = 'REJECTED' | 'CLAIM_RECEIVED' | 'PENDING';
export type MediaKind = 'PACKAGE_VIDEO' | 'IMAGE';
export type SlaState = 'ON_TIME' | 'OVERDUE' | 'RAISED_ON_TIME' | 'RAISED_LATE';

/** Stable codes the logic keys off (labels always come from the API, rule e). */
export const OFFLINE_RETURN = 'OFFLINE_RETURN';
export const ECOMMERCE_RETURN = 'ECOMMERCE_RETURN';

export interface Option {
  code: string;
  label: string;
}

export interface FormConfig {
  return_types: Option[];
  platforms: Option[];
  product_types: Option[];
  qc_routings: Option[];
  business_today: string;
  min_entry_date: string | null;
  order_id_pattern: string;
  video: { mime_types: string[]; extensions: string[]; max_bytes: number };
  images: {
    mime_types: string[];
    extensions: string[];
    max_bytes_each: number;
    max_total_bytes: number;
  };
  ticket_sla_hours: number;
  /** DEC-91: most products one return request may hold. */
  max_items: number;
}

export interface ProductLookup {
  id: string;
  code: string;
  name: string;
}

export interface OrderMatch {
  id: string;
  return_no: string;
  entry_date: string;
  platform_label: string;
  status: ReturnStatus;
  status_label: string;
  /** DEC-105: items that cannot be recorded again for this order. */
  recorded_items: { product_id: string | null; name: string }[];
}

export interface MediaIn {
  mime_type: string;
  size_bytes: number;
  file_name: string;
}

/** DEC-91: one product of the order. */
export interface ItemIn {
  product_type_code: ProductTypeCode;
  product_id: string | null;
  different_product_desc: string | null;
  qty: number;
}

export interface CreatePayload {
  entry_date: string;
  platform_code: string;
  order_id: string;
  /** DEC-91: every product of the order id, in one return. */
  items: ItemIn[];
  qc_routing_code: QcRoutingCode;
  /** Optional package-opening video (DEC-90, DEC-103). */
  video?: MediaIn | null;
  images: MediaIn[];
}

export interface Media {
  id: string;
  kind: MediaKind;
  mime_type: string;
  size_bytes: number;
  file_name: string | null;
  status: 'PENDING_UPLOAD' | 'CONFIRMED' | 'REJECTED';
  confirmed_at: string | null;
}

export interface MediaUpload {
  media: Media;
  upload: UploadTicket;
}

export interface Ticket {
  id: string;
  sla_due_at: string;
  sla_state: SlaState;
  minutes_to_due: number | null;
  assigned_handler_id: string | null;
  assigned_handler_name: string | null;
  raised_at: string | null;
  response_code: ResponseCode | null;
  response_label: string | null;
  rejection_remark: string | null;
  claim_amount: string | null;
  responded_at: string | null;
  responded_by_name: string | null;
  closed_at: string | null;
  closed_by_name: string | null;
  follow_up_count: number;
  last_follow_up_at: string | null;
  next_follow_up_on: string | null;
}

export interface ReturnEvent {
  event_code: string;
  from_status: string | null;
  to_status: string | null;
  details: Record<string, unknown>;
  actor_name: string | null;
  created_at: string;
}

/** DEC-91: one product of a recorded order with its own portal resolution. */
export interface ReturnItem {
  id: string;
  line_no: number;
  product_type_code: ProductTypeCode;
  product_type_label: string;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  different_product_desc: string | null;
  product_text: string;
  qty: number;
  resolution_code: string | null;
  resolution_label: string | null;
  resolution_qty: number | null;
}

/** DEC-91: a product of the order in a list or queue row. */
export interface ItemBrief {
  item_id: string;
  line_no: number;
  product_text: string;
  qty: number;
}

export interface EcomReturn {
  id: string;
  return_no: string;
  entry_date: string;
  platform_code: string;
  platform_label: string;
  order_id: string;
  items: ReturnItem[];
  /** Total pieces of the order. */
  qty: number;
  qc_routing_code: QcRoutingCode;
  qc_routing_label: string;
  status: ReturnStatus;
  status_label: string;
  created_at: string;
  created_by_name: string | null;
  submitted_at: string | null;
  void_reason: string | null;
  voided_at: string | null;
  closed_at: string | null;
  resolution_note: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  settlement: ReturnSettlement | null;
  media: Media[];
  ticket: Ticket | null;
  events: ReturnEvent[];
}

export interface CreateResult {
  ecommerce_return: EcomReturn;
  uploads: MediaUpload[];
}

export interface ReturnRow {
  id: string;
  return_no: string;
  entry_date: string;
  platform_label: string;
  order_id: string;
  items: ItemBrief[];
  qty: number;
  qc_routing_code: QcRoutingCode;
  qc_routing_label: string;
  status: ReturnStatus;
  status_label: string;
  created_at: string;
  ticket: Ticket | null;
}

export interface ReturnList {
  status_options: Option[];
  rows: ReturnRow[];
}

export interface TicketRow {
  return_id: string;
  return_no: string;
  entry_date: string;
  platform_label: string;
  order_id: string;
  items: ItemBrief[];
  qty: number;
  status: ReturnStatus;
  status_label: string;
  ticket: Ticket;
}

export interface TicketQueue {
  response_options: Option[];
  resolution_options: Option[];
  rows: TicketRow[];
}

export interface TicketResponseIn {
  response_code: ResponseCode;
  rejection_remark?: string | null;
  claim_amount?: string | null;
}

// --- DEC-76: E-Commerce settlement (mirrors backend app/modules/ecommerce_settlement/schemas.py) ---

/** The only portal resolution that needs a credit note (stable code, rule e). */
export const REFUND = 'REFUND';

/** DEC-91: every product of the order gets its own resolution, all in one step. */
export interface ResolutionIn {
  lines: Array<{ item_id: string; resolution_code: string; resolution_qty: number }>;
  resolution_note: string | null;
}

export interface FollowUpIn {
  note: string;
  next_follow_up_on: string | null;
}

export interface PortalCheckRow {
  return_id: string;
  return_no: string;
  entry_date: string;
  platform_label: string;
  order_id: string;
  items: ItemBrief[];
  qty: number;
  submitted_at: string | null;
  /** DEC-108: what the imported Amazon / Flipkart reports say. */
  payment_type: 'PREPAID' | 'POSTPAID' | 'PART_PAID' | null;
  report_proven: boolean;
  report_answers: ReportAnswer[];
}

export interface ReportAnswer {
  status: string;
  resolution_label: string | null;
  proven: boolean;
  text: string;
}

export interface ReportCheckResult {
  checked: number;
  recorded: {
    return_id: string;
    return_no: string;
    order_id: string;
    resolution_labels: string[];
  }[];
}

export interface PortalCheckQueue {
  resolution_options: Option[];
  rows: PortalCheckRow[];
}

export interface Location {
  id: string;
  code: string;
  name: string;
}

// --- DEC-102: RI receipt + E-Commerce ledger, refund credit note per order -------------------

/** One product of a return waiting for the RI receipt; the lines of one order share `return_id`. */
export interface RiReceiptRow {
  item_id: string;
  line_no: number;
  return_id: string;
  return_no: string;
  entry_date: string;
  platform_code: string;
  platform_label: string;
  order_id: string;
  product_text: string;
  is_company_product: boolean;
  qty: number;
  resolution_code: string;
  resolution_label: string;
  resolution_qty: number;
  resolution_note: string | null;
  resolved_at: string;
}

export interface RiReceiptQueue {
  store_name: string | null;
  rows: RiReceiptRow[];
}

export interface RiReceiveResult {
  received: string[];
  pieces: number;
  wastage: number;
}

export type LedgerKind =
  'RECEIVED' | 'TO_REPAIR' | 'REPAIR_OK' | 'REPAIR_SCRAP' | 'ISSUED_TO_STORE' | 'WASTAGE';

export interface LedgerMovement {
  id: string;
  kind: LedgerKind;
  qty: number;
  location_name: string | null;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
}

export interface RepairAt {
  location_id: string;
  location_name: string;
  qty: number;
}

export interface LedgerLine {
  item_id: string;
  return_id: string;
  return_no: string;
  platform_label: string;
  order_id: string;
  product_id: string;
  product_text: string;
  received_qty: number;
  at_ri: number;
  at_repair: number;
  issued: number;
  wastage: number;
  received_at: string;
  repairs: RepairAt[];
}

export interface LedgerProduct {
  product_id: string;
  product_text: string;
  at_ri: number;
  at_repair: number;
  issued: number;
  wastage: number;
}

export interface RiLedger {
  store_name: string | null;
  issue_location_name: string | null;
  wastage_location_name: string | null;
  repair_locations: Location[];
  can_act: boolean;
  products: LedgerProduct[];
  lines: LedgerLine[];
}

export type RiAction = 'TO_REPAIR' | 'ISSUE_TO_STORE' | 'WASTAGE';

export interface RiMoveIn {
  action: RiAction;
  qty: number;
  location_id: string | null;
  note: string | null;
}

export interface RiRepairBackIn {
  location_id: string;
  qty_ok: number;
  qty_scrap: number;
  note: string | null;
}

export interface RefundCn {
  cn_no: string;
  cn_date: string;
  cn_value: string;
  remarks: string | null;
  created_at: string;
  created_by_name: string | null;
}

export interface RefundRow {
  return_id: string;
  return_no: string;
  platform_code: string;
  platform_label: string;
  order_id: string;
  status: string;
  status_label: string;
  entry_date: string;
  products: string;
  refund_qty: number;
  match_status: MatchStatus;
  resolved_at: string;
  credit_note: RefundCn | null;
}

export interface RefundList {
  business_today: string;
  can_issue: boolean;
  rows: RefundRow[];
}

/** DEC-102: the RI receipt / ledger of the order and its refund credit note. */
export interface ReturnSettlement {
  received_at: string | null;
  received_by_name: string | null;
  legacy_sheet_no: string | null;
  refund_qty: number;
  credit_note: RefundCn | null;
  items: ItemSettlement[];
}

export interface ItemSettlement {
  item_id: string;
  line_no: number;
  product_text: string;
  qty: number;
  received_qty: number | null;
  wastage_at_receipt: number | null;
  at_ri: number;
  at_repair: number;
  issued: number;
  wastage: number;
  movements: LedgerMovement[];
}
