/** Accounts entry & Dispatch Slip (change plan Phase 8; AMD-18, AMD-19; DEC-22, DEC-26; G-22).
 * Mirrors backend/app/modules/ac_entry/schemas.py. */

export interface AcEntryQueueItem {
  gs_id: string;
  gs_no: string;
  gs_status: string;
  party_name: string | null;
  ac_action_slip_id: string;
  slip_no: string;
  version_no: number;
  /** DEC-57: 1 = first decision; 2+ = re-action of Pending pieces. */
  round_no?: number;
  finalised_at: string;
  lines_total: number;
  lines_needing_data: number;
  lines_complete: number;
  is_completed: boolean;
  completed_at: string | null;
  dispatch_slip_no: string | null;
  dispatch_status: string | null;
  /** DEC-71 (P11): store-flow goods slip = one Challan / CN for the whole goods slip. */
  per_gs?: boolean;
  requires_challan?: boolean;
  requires_cn?: boolean;
}

/** DEC-71 (Q21): a goods slip on hold, every decision Not Allowed (no Accounts entry). */
export interface AcHoldItem {
  gs_id: string;
  gs_no: string;
  gs_status: string;
  party_name: string | null;
  since: string;
  total_qty: number;
}

/** DEC-71: the one Challan (goods ship) and one Credit Note (Issue CN) of a goods slip. */
export interface AcGsEntry {
  requires_challan: boolean;
  requires_cn: boolean;
  challan_no: string | null;
  challan_date: string | null;
  cn_no: string | null;
  cn_date: string | null;
  /** Decimal as a string (Pydantic Decimal). DEC-85: computed by the DB (qty x amount). */
  cn_value: string | null;
  /** DEC-85: computed Challan value. */
  challan_value?: string | null;
  is_complete: boolean;
  entered_by_name: string | null;
  entered_at: string | null;
}

/** DEC-85: an item of the Replacement Slip needing a CN or a Challan, with its value. */
export interface AcItemValue {
  gs_item_id: string;
  line_no: number;
  product_code?: string | null;
  product_name?: string | null;
  cn_qty: number;
  challan_qty: number;
  /** Amount per piece (Decimal string). */
  amount: string | null;
  invoice_date: string | null;
  cn_total: string | null;
  challan_total: string | null;
}

export interface SaveGsEntryIn {
  ac_action_slip_id: string;
  challan_no?: string | null;
  challan_date?: string | null;
  cn_no?: string | null;
  cn_date?: string | null;
  /** DEC-85: item-wise Amount + Invoice Date (the values are computed from them). */
  items?: { gs_item_id: string; amount: string; invoice_date: string }[];
}

export interface ReplacementSlipPrintOut {
  ac_action_slip_id: string;
  slip_no: string;
  version_no: number;
  url: string;
  expires_in: number;
  print_count: number;
}

export interface AcEntryLine {
  id: string;
  gs_item_id: string;
  line_no: number;
  product_code: string | null;
  product_name: string;
  action_code: string;
  action_label: string;
  /** DEC-57: condition of the pieces (null for items without a condition split). */
  condition_label?: string | null;
  qty: number;
  /** AMD-18: which fields the line takes comes from the action flags (snapshot, G-18). */
  requires_cn: boolean;
  requires_challan: boolean;
  cn_no: string | null;
  cn_date: string | null;
  /** Decimal as a string (Pydantic Decimal). */
  cn_value: string | null;
  challan_no: string | null;
  challan_date: string | null;
  is_complete: boolean;
  entered_by_name: string | null;
  entered_at: string | null;
}

export interface DispatchSlipSummary {
  id: string;
  slip_no: string;
  status: 'READY' | 'DISPATCHED';
  generated_at: string;
  dispatch_date: string | null;
  transporter: string | null;
  docket_no: string | null;
  vehicle_no: string | null;
  dispatched_at: string | null;
  total_qty: number;
  print_count: number;
}

export interface AcEntryState {
  gs_id: string;
  gs_no: string;
  gs_status: string;
  party_name: string | null;
  party_code: string | null;
  ac_action_slip_id: string | null;
  slip_no: string | null;
  version_no: number | null;
  /** DEC-57: the round of the slip shown (latest round with a current slip). */
  round_no?: number;
  lines: AcEntryLine[];
  lines_needing_data: number;
  lines_complete: number;
  shipping_lines: number;
  is_completed: boolean;
  completed_by_name: string | null;
  completed_at: string | null;
  can_edit: boolean;
  can_complete: boolean;
  complete_blockers: string[];
  dispatch_slip: DispatchSlipSummary | null;
  /** DEC-71 (P11): one entry for the whole goods slip (the lines are read-only). */
  per_gs?: boolean;
  gs_entry?: AcGsEntry | null;
  /** Slip name from the print template (configuration), e.g. "Replacement Slip". */
  slip_title?: string | null;
  /** DEC-70: Management e-approval stamp text (valid approval only). */
  management_stamp?: string | null;
  /** DEC-85: item-wise values and the computed grand totals. */
  item_values?: AcItemValue[];
  cn_value_total?: string | null;
  challan_value_total?: string | null;
}

export interface AcEntryLineIn {
  line_id: string;
  cn_no: string | null;
  cn_date: string | null;
  cn_value: string | null;
  challan_no: string | null;
  challan_date: string | null;
}

export interface SaveAcEntryIn {
  ac_action_slip_id: string;
  lines: AcEntryLineIn[];
}

export interface DispatchSlipLine {
  id: string;
  gs_item_id: string;
  line_no: number;
  product_code: string | null;
  product_name: string;
  action_code: string;
  action_label: string;
  condition_label?: string | null;
  qty: number;
  challan_no: string;
  challan_date: string;
}

export interface DispatchSlipOut extends DispatchSlipSummary {
  gs_id: string;
  gs_no: string;
  gs_status: string;
  party_name: string | null;
  ac_slip_no: string;
  ac_version_no: number;
  ac_round_no?: number;
  dispatch_remarks: string | null;
  generated_by_name: string | null;
  dispatched_by_name: string | null;
  lines: DispatchSlipLine[];
}

export interface DispatchIn {
  dispatch_date: string;
  transporter: string;
  docket_no: string | null;
  vehicle_no: string | null;
  remarks: string | null;
}

export interface DispatchSlipPrintOut {
  dispatch_slip_id: string;
  slip_no: string;
  url: string;
  expires_in: number;
  print_count: number;
}

/** Editable values of one line (form strings; '' = empty). */
export interface LineDraft {
  cn_no: string;
  cn_date: string;
  cn_value: string;
  challan_no: string;
  challan_date: string;
}

export type Drafts = Record<string, LineDraft>;
