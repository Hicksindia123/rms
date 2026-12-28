/**
 * Types for Department Routing, Receiving, and G-20 Reconciliation.
 * (Change plan 2026-11-12 Phase 6; AMD-10, AMD-14, AMD-15; DEC-42, DEC-43; Guard G-20).
 */

export interface DepartmentOutcomeHead {
  id: string;
  code: string;
  label: string;
  is_wastage: boolean;
  returns_to_routing: boolean;
  sort_order: number;
  is_active: boolean;
  /** DEC-78: pieces received with this head are Not Allowed in the analysis (locked). */
  forces_not_allowed?: boolean;
  /** DEC-81: pieces received with this head are booked with their weight in grams. */
  requires_weight?: boolean;
  /** DEC-56 Q8 / Q17: where the received pieces go (wastage -> scrap, default -> store). */
  destination_location_code?: string | null;
  destination_location_name?: string | null;
}

/** DEC-56 Q7: one condition of the product categorisation list. */
export interface ConditionOption {
  field_id: string;
  code: string;
  label: string;
}

/** DEC-56: one condition of an item's current split (original = counting split). */
export interface ItemCondition {
  field_id: string;
  field_code: string;
  field_label: string;
  original_qty: number;
  current_qty: number;
  /** Planned, at a department, or back with a final outcome. */
  committed_qty: number;
  free_qty: number;
  /** Free to plan now (never more than the item's unplanned pieces). */
  plannable_qty: number;
}

/** DEC-55 (gap plan G2): RM routing plan per item + condition; the Store Manager issues. */
export interface RoutingPlanLineIn {
  gs_item_id: string;
  source_bucket_field_id?: string | null | undefined;
  department_field_id: string;
  qty: number;
  notes?: string | null | undefined;
}

export interface CreateRoutingPlanIn {
  gs_id: string;
  lines: RoutingPlanLineIn[];
}

export type RoutingPlanStatus = 'PLANNED' | 'ISSUED' | 'NO_WORK' | 'CANCELLED';

export interface RoutingPlanLine {
  id: string;
  gs_id: string;
  gs_no: string;
  gs_item_id: string;
  line_no: number;
  item_name: string;
  sku_code?: string | null;
  source_bucket_field_id?: string | null;
  source_bucket_label?: string | null;
  department_field_id: string;
  department_code: string;
  department_label: string;
  is_no_work: boolean;
  qty: number;
  status: RoutingPlanStatus;
  notes?: string | null;
  planned_at: string;
  planned_by_name?: string | null;
  routing_id?: string | null;
  routing_no?: string | null;
  issued_at?: string | null;
  issued_by_name?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  /** DEC-67: the Intermediate Store that routed the pieces (null = legacy RM plan). */
  store_id?: string | null;
  store_code?: string | null;
}

export interface RoutingPlanOut {
  gs_id: string;
  lines: RoutingPlanLine[];
}

export interface StoreIssueIn {
  gs_id: string;
  department_field_id: string;
  plan_line_ids: string[];
  remarks?: string | null | undefined;
}

export interface IssueQueueGroup {
  gs_id: string;
  gs_no: string;
  party_name?: string | null;
  department_field_id: string;
  department_code: string;
  department_label: string;
  planned_since: string;
  total_qty: number;
  lines: RoutingPlanLine[];
}

export interface DepartmentRoutingLineOut {
  id: string;
  routing_id: string;
  gs_item_id: string;
  line_no: number;
  item_name: string;
  sku_code?: string | null;
  source_bucket_field_id?: string | null;
  source_bucket_code?: string | null;
  source_bucket_label?: string | null;
  qty_sent: number;
  qty_received: number;
  qty_pending: number;
  notes?: string | null;
  /** DEC-92: why the pieces were issued (Technician: Repair / Inspection; Production: …). */
  sub_reason_code?: string | null;
  sub_reason_label?: string | null;
  /** DEC-56 Q7: conditions the pieces may come back in (empty = routed without a condition). */
  condition_options?: ConditionOption[];
  /** DEC-77: outcome heads the item's category may be received with (absent = all heads). */
  outcome_head_ids?: string[];
}

export interface DepartmentRoutingOut {
  id: string;
  routing_no: string;
  gs_id: string;
  gs_no: string;
  department_field_id: string;
  department_code: string;
  department_label: string;
  status: 'DISPATCHED' | 'PARTIALLY_RECEIVED' | 'COMPLETED' | 'CANCELLED';
  dispatched_at: string;
  dispatched_by?: string | null;
  dispatched_by_name?: string | null;
  remarks?: string | null;
  /** DEC-55: where the Store issue moved the stock (older routings: Technician Bench). */
  location_code?: string | null;
  location_name?: string | null;
  /** DEC-67: the Intermediate Store the pieces left (null = legacy Intermediate Store). */
  store_code?: string | null;
  store_name?: string | null;
  lines: DepartmentRoutingLineOut[];
}

export interface DepartmentReceiptLineIn {
  routing_line_id: string;
  outcome_head_id: string;
  quantity: number;
  /** DEC-56 Q7: required when the routing line came from a condition. */
  condition_field_id?: string | null | undefined;
  remarks?: string | null | undefined;
  /** DEC-81: weight in grams; required exactly when the outcome head requires a weight. */
  weight_grams?: number | null | undefined;
}

export interface CreateDepartmentReceiptIn {
  routing_id: string;
  lines: DepartmentReceiptLineIn[];
  remarks?: string | null | undefined;
}

export interface DepartmentReceiptLineOut {
  id: string;
  receipt_id: string;
  routing_line_id: string;
  outcome_head_id: string;
  outcome_code: string;
  outcome_label: string;
  is_wastage: boolean;
  returns_to_routing: boolean;
  quantity: number;
  remarks?: string | null;
  /** DEC-81: weight in grams (decimal string from the API). */
  weight_grams?: string | number | null;
  created_at: string;
  /** DEC-56: condition before / after work and where the stock went (null before G3). */
  source_condition_field_id?: string | null;
  condition_field_id?: string | null;
  condition_code?: string | null;
  condition_label?: string | null;
  destination_location_code?: string | null;
}

export interface DepartmentReceiptOut {
  id: string;
  receipt_no: string;
  routing_id: string;
  received_by?: string | null;
  received_by_name?: string | null;
  received_at: string;
  remarks?: string | null;
  lines: DepartmentReceiptLineOut[];
}

export interface ItemReconciliationOut {
  gs_item_id: string;
  line_no: number;
  item_name: string;
  sku_code?: string | null;
  counted_qty: number;
  in_store_qty: number;
  at_departments_qty: number;
  outcome_heads_qty: number;
  actioned_qty: number;
  /** DEC-55: parts of in_store_qty. */
  planned_qty?: number;
  no_work_qty?: number;
  unplanned_qty?: number;
  is_conserved: boolean;
}

export interface GsReconciliationOut {
  gs_id: string;
  gs_no: string;
  is_fully_reconciled: boolean;
  total_counted: number;
  total_in_store: number;
  total_at_departments: number;
  total_outcomes: number;
  total_actioned: number;
  total_planned?: number;
  total_no_work?: number;
  total_unplanned?: number;
  items: ItemReconciliationOut[];
}

export interface DepartmentLegOut {
  routing_id: string;
  routing_no: string;
  department_code: string;
  department_label: string;
  dispatched_at: string;
  dispatched_by_name?: string | null;
  status: string;
  qty_sent: number;
  qty_received: number;
  qty_pending: number;
  lines: DepartmentRoutingLineOut[];
  receipts: DepartmentReceiptOut[];
}

export interface RmRoutingQueueItemOut {
  gs_id: string;
  gs_no: string;
  party_name?: string | null;
  item_count: number;
  total_counted_qty: number;
  in_store_qty: number;
  at_departments_qty: number;
  planned_qty?: number;
  no_work_qty?: number;
  unplanned_qty?: number;
  active_routings_count: number;
  held_since: string;
}

export interface ReceivingQueueItemOut {
  routing_id: string;
  routing_no: string;
  gs_id: string;
  gs_no: string;
  department_code: string;
  department_label: string;
  status: string;
  dispatched_at: string;
  dispatched_by_name?: string | null;
  total_sent: number;
  total_received: number;
  total_pending: number;
}

export interface GsRoutingItemState {
  item_id: string;
  line_no: number;
  item_name: string;
  sku_code?: string | null;
  product_id: string;
  counted_qty: number;
  in_store_qty: number;
  at_departments_qty: number;
  outcome_heads_qty: number;
  actioned_qty: number;
  planned_qty: number;
  no_work_qty: number;
  unplanned_qty: number;
  allowed_departments: Array<{
    field_id: string;
    code: string;
    label: string;
    sort_order: number;
    /** DEC-55: "no work" department (e.g. STORE): pieces stay in the store, no issue. */
    is_no_work: boolean;
  }>;
  buckets: Array<{
    id: string;
    field_id: string;
    field_code: string;
    field_label: string;
    qty: number;
    /** DEC-55: pieces of this condition already routed / still free to plan. */
    routed_qty: number;
    plannable_qty: number;
  }>;
  /** DEC-56: the CURRENT condition split (after department work); planning works from it. */
  conditions: ItemCondition[];
}

export interface GsRoutingState {
  id: string;
  gs_no: string;
  status: string;
  party_name?: string | null;
  created_at: string;
  updated_at: string;
  items: GsRoutingItemState[];
  plan_lines: RoutingPlanLine[];
}

// ---------------------------------------------------------------------------------------------
// DEC-67 (Phase P7): department routing by the Intermediate Store user. Shapes mirror
// backend/app/modules/department_routing/schemas.py (Store* models).
// ---------------------------------------------------------------------------------------------
export type StoreRoutingStatus =
  'AWAITING_ACKNOWLEDGEMENT' | 'ROUTING_PENDING' | 'AT_DEPARTMENTS' | 'READY_FOR_ANALYSIS';

export interface StoreProgress {
  store_id: string;
  store_code: string;
  store_name: string;
  total_qty: number;
  unrouted_qty: number;
  at_dept_qty: number;
  no_work_qty: number;
  status: StoreRoutingStatus;
  /** The signed-in user acts for this store. */
  is_mine: boolean;
}

export interface StoreRoutingDepartment {
  field_id: string;
  code: string;
  label: string;
  /** "Issue to Store": no stock move, ready for analysis. */
  is_no_work: boolean;
  /** DEC-92: one of these is required on a line to this department (configuration). */
  sub_reasons?: Array<{ code: string; label: string; books_mercury_ledger?: boolean }>;
}

export interface StoreRoutingCondition {
  field_id: string;
  field_code: string;
  field_label: string;
  original_qty: number;
  current_qty: number;
  routable_qty: number;
  /** DEC-78: suggested department (one of the allowed departments); the user may override. */
  default_department_field_id?: string | null;
  /** DEC-96: department (+ reason) fixed by a system rule; the store cannot route elsewhere. */
  fixed_department_field_id?: string | null;
  fixed_sub_reason_code?: string | null;
}

export interface StoreRoutingItem {
  item_id: string;
  line_no: number;
  item_name: string;
  sku_code?: string | null;
  store?: { id: string; code: string; name: string } | null;
  is_mine: boolean;
  acknowledged: boolean;
  received_qty: number;
  routable_qty: number;
  at_departments_qty: number;
  conditions: StoreRoutingCondition[];
  allowed_departments: StoreRoutingDepartment[];
  routed: RoutingPlanLine[];
  /** Q32: "Issue to Store" lines the user may undo now (until the piece is analysed). */
  undoable_line_ids: string[];
}

export interface StoreDin {
  id: string;
  routing_no: string;
  department_code: string;
  department_label: string;
  status: string;
  store_id?: string | null;
  store_code?: string | null;
  qty_sent: number;
  qty_received: number;
  dispatched_at: string;
  dispatched_by_name?: string | null;
}

export interface StoreRoutingGs {
  gs_id: string;
  gs_no: string;
  status: string;
  party_name?: string | null;
  station_name?: string | null;
  stores: StoreProgress[];
  items: StoreRoutingItem[];
  dins: StoreDin[];
  can_route: boolean;
}

export interface StoreRoutingQueueRow {
  gs_id: string;
  gs_no: string;
  status: string;
  party_name?: string | null;
  station_name?: string | null;
  since?: string | null;
  stores: StoreProgress[];
}

export interface StoreRoutingLineIn {
  gs_item_id: string;
  source_bucket_field_id: string | null;
  department_field_id: string;
  qty: number;
  notes?: string | null;
  /** DEC-92: required when the department lists sub-reasons. */
  sub_reason_code?: string | null;
}

export interface StoreRoutingIn {
  store_id: string;
  lines: StoreRoutingLineIn[];
  remarks?: string | null;
}

export interface StoreRoutingResult {
  gs_id: string;
  gs_status: string;
  store: StoreProgress;
  dins: StoreDin[];
  no_work_qty: number;
}

// --- DEC-68 (Phase P8): receiving back from departments by the Intermediate Store user -------

/** An open DIN of a store (backend StoreReceivingDinOut). */
export interface StoreReceivingDin {
  id: string;
  routing_no: string;
  department_code: string;
  department_label: string;
  status: string;
  store_id: string;
  store_code: string;
  store_name: string;
  dispatched_at: string;
  dispatched_by_name: string | null;
  qty_sent: number;
  qty_received: number;
  qty_pending: number;
  /** The signed-in user acts for the DIN's store (may receive it). */
  is_mine: boolean;
  /** DEC-92: the department role that acknowledges + reports (null = the store receives). */
  handshake_role_code?: string | null;
  dept_acknowledged_at?: string | null;
  dept_acknowledged_by_name?: string | null;
  open_report?: CompletionReport | null;
  /** DEC-100: the department's count difference waiting for the store. */
  open_count_dispute?: CountDispute | null;
}

/** DEC-100: the Technician's count did not match the note (CountDisputeOut). */
export interface CountDispute {
  id: string;
  status: 'OPEN' | 'CORRECTED' | 'COUNTS_STAND';
  reported_at: string;
  reported_by_name: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  resolution_note: string | null;
  lines: Array<{
    routing_line_id: string;
    line_no: number;
    item_name: string;
    source_bucket_label: string | null;
    sent_qty: number;
    counted_qty: number;
  }>;
}

/** DEC-92: what the department reports for a note (return heads + qty). */
export interface CompletionLine {
  routing_line_id: string;
  item_name: string;
  outcome_head_id: string;
  outcome_code: string;
  outcome_label: string;
  quantity: number;
  condition_field_id: string | null;
  condition_label: string | null;
  weight_grams: string | number | null;
  remarks: string | null;
}

export interface CompletionReport {
  id: string;
  status: string;
  remarks: string | null;
  reported_by_name: string | null;
  reported_at: string;
  lines: CompletionLine[];
}

/** DEC-92: a Department Issue Note waiting for the user's department. */
export interface DepartmentWorkItem {
  routing: DepartmentRoutingOut;
  gs_no: string;
  party_name: string | null;
  store_name: string | null;
  handshake_role_code: string;
  dept_acknowledged_at: string | null;
  dept_acknowledged_by_name: string | null;
  open_report: CompletionReport | null;
  can_acknowledge: boolean;
  can_report: boolean;
  /** DEC-99: the Technician counts every line before acknowledging (count = pieces sent). */
  count_required?: boolean;
  /** DEC-99 / DEC-101: lines worked with the work sheet (Visually Ok Digital Thermometers). */
  check_sheet_line_ids?: string[];
  /** DEC-99 check sheets filled before the work sheet replaced them (still reported as they are). */
  check_sheets?: CheckSheet[];
  /** DEC-101: work sheets (Inspection -> Repair -> Cleaning & Packaging). */
  work_sheets?: WorkSheet[];
  can_fill_check_sheet?: boolean;
  /** DEC-100: the count difference with the store (open) and the latest one. */
  open_count_dispute?: CountDispute | null;
  last_count_dispute?: CountDispute | null;
}

/** DEC-99: Technician check sheet of one routing line (CheckSheetOut). */
export interface CheckSheet {
  id: string;
  routing_line_id: string;
  qty: number;
  functional_qty: number;
  non_functional_qty: number;
  battery_not_required_qty: number;
  battery_changed_qty: number;
  not_repaired_qty: number;
  sellable_qty: number;
  remarks: string | null;
  created_at: string;
  created_by_name: string | null;
  fixes: Array<{ fix_code: string; fix_label: string; qty: number }>;
}

/** DEC-101: an option of the work sheet (code + Admin-editable label). */
export interface WorkSheetOption {
  code: string;
  label: string;
}

/** DEC-101: an inspection result with its repair steps, in the order they are tried. */
export interface WorkSheetResultOption extends WorkSheetOption {
  is_ok: boolean;
  repair_steps: WorkSheetOption[];
}

/** DEC-101: WorkSheetConfigOut. */
export interface WorkSheetConfig {
  results: WorkSheetResultOption[];
  cleaning_methods: WorkSheetOption[];
}

export interface WorkSheetCount {
  code: string;
  label: string;
  qty: number;
}

export interface WorkSheetRepair {
  result_code: string;
  step_code: string;
  step_label: string;
  qty: number;
}

/** DEC-101: the Technician work sheet of one routing line (WorkSheetOut). */
export interface WorkSheet {
  id: string;
  routing_line_id: string;
  qty: number;
  stage: 'INSPECTED' | 'REPAIRED' | 'PACKED';
  ok_qty: number;
  fault_qty: number;
  repaired_qty: number | null;
  non_repairable_qty: number | null;
  working_qty: number | null;
  packed_qty: number | null;
  remarks: string | null;
  inspected_at: string;
  inspected_by_name: string | null;
  repair_done_at: string | null;
  repair_done_by_name: string | null;
  packed_at: string | null;
  packed_by_name: string | null;
  results: WorkSheetCount[];
  repairs: WorkSheetRepair[];
  cleaning: WorkSheetCount[];
}

export interface WorkSheetInspectionIn {
  results: Array<{ code: string; qty: number }>;
  remarks?: string | null;
}

export interface WorkSheetRepairIn {
  repairs: Array<{ result_code: string; step_code: string; qty: number }>;
}

export interface WorkSheetPackingIn {
  cleaning: Array<{ code: string; qty: number }>;
  packed_qty: number;
}

/** One goods slip (party-wise) with its open DINs per department (StoreReceivingGsOut). */
export interface StoreReceivingGs {
  gs_id: string;
  gs_no: string;
  status: string;
  party_name: string | null;
  station_name: string | null;
  since: string | null;
  stores: StoreProgress[];
  dins: StoreReceivingDin[];
}

export interface StoreReceiptIn {
  lines: DepartmentReceiptLineIn[];
  remarks?: string | undefined;
}

export interface StoreReceiptResult {
  gs_id: string;
  receipt: DepartmentReceiptOut;
  din: StoreReceivingDin;
  store: StoreProgress;
}
