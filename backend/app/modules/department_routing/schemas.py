"""Schemas for Department Routing, Receiving and Guard G-20 Reconciliation
(Change plan 2026-11-12 Phase 6; AMD-10, AMD-14, AMD-15; DEC-42, DEC-43; Guard G-20).
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Outcome Heads
# ---------------------------------------------------------------------------
class DepartmentOutcomeHeadOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    code: str
    label: str
    is_wastage: bool
    returns_to_routing: bool
    sort_order: int
    is_active: bool
    # DEC-78: pieces received with this head are Not Allowed in the analysis (locked).
    forces_not_allowed: bool = False
    # DEC-81: pieces received with this head are booked with their weight in grams.
    requires_weight: bool = False
    # DEC-56 Q8 / Q17: where the received pieces go (configuration; default wastage -> scrap,
    # otherwise back to the Intermediate Store).
    destination_location_code: str | None = None
    destination_location_name: str | None = None


class ConditionOptionOut(BaseModel):
    """DEC-56 Q7: one condition of the product's categorisation list."""

    model_config = ConfigDict(from_attributes=True)

    field_id: UUID
    code: str
    label: str


class ItemConditionOut(BaseModel):
    """DEC-56: one condition of a GS item's current split (original = counting split)."""

    model_config = ConfigDict(from_attributes=True)

    field_id: UUID
    field_code: str
    field_label: str
    original_qty: int
    current_qty: int


# ---------------------------------------------------------------------------
# DEC-55 (gap plan G2): RM routing plan + Store issue
# ---------------------------------------------------------------------------
class RoutingPlanLineIn(BaseModel):
    gs_item_id: UUID
    # The condition bucket the pieces come from (required when the item has buckets, Q6).
    source_bucket_field_id: UUID | None = None
    department_field_id: UUID
    qty: int = Field(gt=0, description="Pieces of this item + condition routed to the department")
    notes: str | None = Field(default=None, max_length=500)


class CreateRoutingPlanIn(BaseModel):
    gs_id: UUID
    lines: list[RoutingPlanLineIn] = Field(min_length=1)


class CancelPlanLineIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class RoutingPlanLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    gs_id: UUID
    gs_no: str
    gs_item_id: UUID
    line_no: int
    item_name: str
    sku_code: str | None = None
    source_bucket_field_id: UUID | None = None
    source_bucket_label: str | None = None
    department_field_id: UUID
    department_code: str
    department_label: str
    is_no_work: bool
    qty: int
    status: str
    notes: str | None = None
    planned_at: datetime
    planned_by_name: str | None = None
    routing_id: UUID | None = None
    routing_no: str | None = None
    issued_at: datetime | None = None
    issued_by_name: str | None = None
    cancelled_at: datetime | None = None
    cancel_reason: str | None = None
    # DEC-67: the Intermediate Store that routed the pieces (None = legacy RM plan, DEC-55).
    store_id: UUID | None = None
    store_code: str | None = None


class RoutingPlanOut(BaseModel):
    gs_id: UUID
    lines: list[RoutingPlanLineOut]


class StoreIssueIn(BaseModel):
    gs_id: UUID
    department_field_id: UUID
    plan_line_ids: list[UUID] = Field(min_length=1)
    remarks: str | None = Field(default=None, max_length=500)


class IssueQueueGroupOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    gs_id: UUID
    gs_no: str
    party_name: str | None = None
    department_field_id: UUID
    department_code: str
    department_label: str
    planned_since: datetime
    total_qty: int
    lines: list[RoutingPlanLineOut]


class DepartmentRoutingLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_id: UUID
    gs_item_id: UUID
    line_no: int
    item_name: str
    sku_code: str | None = None
    source_bucket_field_id: UUID | None = None
    source_bucket_code: str | None = None
    source_bucket_label: str | None = None
    qty_sent: int
    qty_received: int
    qty_pending: int
    notes: str | None = None
    # DEC-92: why the pieces were issued (Technician: Repair / Inspection; Production: ...).
    sub_reason_code: str | None = None
    sub_reason_label: str | None = None
    # DEC-56 Q7: conditions the pieces may come back in (empty = routed without a condition).
    condition_options: list[ConditionOptionOut] = Field(default_factory=list)
    # DEC-77: outcome heads (received-back heads) the item's category may be received with.
    outcome_head_ids: list[UUID] = Field(default_factory=list)


class DepartmentRoutingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_no: str
    gs_id: UUID
    gs_no: str
    department_field_id: UUID
    department_code: str
    department_label: str
    status: str
    dispatched_at: datetime
    dispatched_by: UUID | None = None
    dispatched_by_name: str | None = None
    remarks: str | None = None
    # DEC-55: where the Store issue moved the stock (legacy routings: Technician Bench).
    location_code: str | None = None
    location_name: str | None = None
    # DEC-67: the Intermediate Store the pieces left (None = legacy Intermediate Store).
    store_code: str | None = None
    store_name: str | None = None
    lines: list[DepartmentRoutingLineOut] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Receiving
# ---------------------------------------------------------------------------
class DepartmentReceiptLineIn(BaseModel):
    routing_line_id: UUID
    outcome_head_id: UUID
    quantity: int = Field(gt=0, description="Quantity received under this outcome head")
    # DEC-56 Q7: condition after work; required when the routing line came from a condition.
    condition_field_id: UUID | None = None
    remarks: str | None = None
    # DEC-81: weight in grams; required exactly when the outcome head requires a weight.
    weight_grams: Decimal | None = Field(default=None, gt=0, max_digits=12, decimal_places=3)


class CreateDepartmentReceiptIn(BaseModel):
    routing_id: UUID
    lines: list[DepartmentReceiptLineIn] = Field(min_length=1)
    remarks: str | None = None


class DepartmentReceiptLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    receipt_id: UUID
    routing_line_id: UUID
    outcome_head_id: UUID
    outcome_code: str
    outcome_label: str
    is_wastage: bool
    returns_to_routing: bool
    quantity: int
    remarks: str | None = None
    weight_grams: Decimal | None = None
    created_at: datetime
    # DEC-56: condition before / after work and where the stock went (NULL before G3).
    source_condition_field_id: UUID | None = None
    condition_field_id: UUID | None = None
    condition_code: str | None = None
    condition_label: str | None = None
    destination_location_code: str | None = None


class DepartmentReceiptOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    receipt_no: str
    routing_id: UUID
    received_by: UUID | None = None
    received_by_name: str | None = None
    received_at: datetime
    remarks: str | None = None
    lines: list[DepartmentReceiptLineOut] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Guard G-20 Reconciliation
# ---------------------------------------------------------------------------
class ItemReconciliationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    gs_item_id: UUID
    line_no: int
    item_name: str
    sku_code: str | None = None
    counted_qty: int
    in_store_qty: int
    at_departments_qty: int
    outcome_heads_qty: int
    actioned_qty: int
    # DEC-55: parts of in_store_qty — planned (waiting for the Store issue) and no-work (STORE).
    planned_qty: int = 0
    no_work_qty: int = 0
    unplanned_qty: int = 0
    is_conserved: bool


class GsReconciliationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    gs_id: UUID
    gs_no: str
    is_fully_reconciled: bool
    total_counted: int
    total_in_store: int
    total_at_departments: int
    total_outcomes: int
    total_actioned: int
    total_planned: int = 0
    total_no_work: int = 0
    total_unplanned: int = 0
    items: list[ItemReconciliationOut]


# ---------------------------------------------------------------------------
# Timeline Leg Out
# ---------------------------------------------------------------------------
class DepartmentLegOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    routing_id: UUID
    routing_no: str
    department_code: str
    department_label: str
    dispatched_at: datetime
    dispatched_by_name: str | None = None
    status: str
    qty_sent: int
    qty_received: int
    qty_pending: int
    lines: list[DepartmentRoutingLineOut] = Field(default_factory=list)
    receipts: list[DepartmentReceiptOut] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Queue items
# ---------------------------------------------------------------------------
class RmRoutingQueueItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    gs_id: UUID
    gs_no: str
    party_name: str | None = None
    item_count: int
    total_counted_qty: int
    in_store_qty: int
    at_departments_qty: int
    planned_qty: int = 0
    no_work_qty: int = 0
    unplanned_qty: int = 0
    active_routings_count: int
    held_since: datetime


class ReceivingQueueItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    routing_id: UUID
    routing_no: str
    gs_id: UUID
    gs_no: str
    department_code: str
    department_label: str
    status: str
    dispatched_at: datetime
    dispatched_by_name: str | None = None
    total_sent: int
    total_received: int
    total_pending: int


# ---------------------------------------------------------------------------
# DEC-67 (Phase P7): department routing by the Intermediate Store user
# ---------------------------------------------------------------------------
class StoreRoutingLineIn(BaseModel):
    gs_item_id: UUID
    # The current condition the pieces come from (required when the item is split, DEC-56).
    source_bucket_field_id: UUID | None = None
    department_field_id: UUID
    qty: int = Field(gt=0, le=100_000, description="Pieces routed to the department")
    notes: str | None = Field(default=None, max_length=500)
    # DEC-92: the department's sub-reason (required when the department lists sub-reasons).
    sub_reason_code: str | None = Field(
        default=None, min_length=1, max_length=64, pattern=r"^[A-Z][A-Z0-9_]*$"
    )


class StoreRoutingIn(BaseModel):
    """One routing of one store's goods of a GS. Saving is the issue (DIN per department)."""

    store_id: UUID
    lines: list[StoreRoutingLineIn] = Field(min_length=1, max_length=500)
    remarks: str | None = Field(default=None, max_length=500)


class StoreRefOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    code: str
    name: str


class StoreProgressOut(BaseModel):
    """DEC-67: one Intermediate Store's part of a GS."""

    model_config = ConfigDict(from_attributes=True)

    store_id: UUID
    store_code: str
    store_name: str
    total_qty: int
    unrouted_qty: int
    at_dept_qty: int
    no_work_qty: int
    # AWAITING_ACKNOWLEDGEMENT | ROUTING_PENDING | AT_DEPARTMENTS | READY_FOR_ANALYSIS
    status: str
    # The signed-in user acts for this store (may route its lines).
    is_mine: bool = False


class SubReasonOut(BaseModel):
    """DEC-92: a reason goods are issued to a department (configuration)."""

    model_config = ConfigDict(from_attributes=True)

    code: str
    label: str
    # DEC-92 P4: Mercury Extraction books the pieces to the mercury ledger (no dispatch).
    books_mercury_ledger: bool = False


class StoreRoutingDepartmentOut(BaseModel):
    """A department allowed for the product by the GS's pinned profile version (DEC-59, F9)."""

    model_config = ConfigDict(from_attributes=True)

    field_id: UUID
    code: str
    label: str
    is_no_work: bool
    # DEC-92: one of these is required on the line (goods slips on the DEC-92 flow).
    sub_reasons: list[SubReasonOut] = Field(default_factory=list)


class StoreRoutingConditionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    field_id: UUID
    field_code: str
    field_label: str
    original_qty: int
    current_qty: int
    routable_qty: int
    # DEC-78: suggested department (one of the item's allowed departments); the user may override.
    default_department_field_id: UUID | None = None
    # DEC-96: department (+ reason) fixed by a system rule; the store cannot route elsewhere.
    fixed_department_field_id: UUID | None = None
    fixed_sub_reason_code: str | None = None


class StoreRoutingItemOut(BaseModel):
    item_id: UUID
    line_no: int
    item_name: str
    sku_code: str | None = None
    store: StoreRefOut | None = None
    is_mine: bool
    acknowledged: bool
    received_qty: int
    routable_qty: int
    at_departments_qty: int
    conditions: list[StoreRoutingConditionOut]
    allowed_departments: list[StoreRoutingDepartmentOut]
    routed: list[RoutingPlanLineOut]
    # Q32: "Issue to Store" lines the user may undo now (until the piece is analysed, P9).
    undoable_line_ids: list[UUID] = Field(default_factory=list)


class StoreDinOut(BaseModel):
    """A Department Issue Note of the GS (one per department per routing)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_no: str
    department_code: str
    department_label: str
    status: str
    store_id: UUID | None = None
    store_code: str | None = None
    qty_sent: int
    qty_received: int
    dispatched_at: datetime
    dispatched_by_name: str | None = None


class StoreRoutingGsOut(BaseModel):
    gs_id: UUID
    gs_no: str
    status: str
    party_name: str | None = None
    station_name: str | None = None
    stores: list[StoreProgressOut]
    items: list[StoreRoutingItemOut]
    dins: list[StoreDinOut]
    # The user may route at least one line of this GS now.
    can_route: bool


class StoreRoutingQueueRowOut(BaseModel):
    gs_id: UUID
    gs_no: str
    status: str
    party_name: str | None = None
    station_name: str | None = None
    since: datetime | None = None
    stores: list[StoreProgressOut]


class StoreRoutingResultOut(BaseModel):
    gs_id: UUID
    gs_status: str
    store: StoreProgressOut
    dins: list[StoreDinOut]
    no_work_qty: int


# ---------------------------------------------------------------------------
# DEC-68 (Phase P8): receiving back from departments by the Intermediate Store user
# ---------------------------------------------------------------------------
class StoreReceiptIn(BaseModel):
    """One receipt against one DIN of the user's store: per routing line one or more rows of
    qty + outcome + condition after work (DEC-56). Partial receipts are allowed."""

    lines: list[DepartmentReceiptLineIn] = Field(min_length=1)
    remarks: str | None = Field(default=None, max_length=500)


class CountDisputeLineOut(BaseModel):
    routing_line_id: UUID
    line_no: int
    item_name: str
    source_bucket_label: str | None = None
    sent_qty: int
    counted_qty: int


class CountDisputeOut(BaseModel):
    """DEC-100: the Technician's count did not match the note; the store resolves it."""

    id: UUID
    status: str
    reported_at: datetime
    reported_by_name: str | None = None
    resolved_at: datetime | None = None
    resolved_by_name: str | None = None
    resolution_note: str | None = None
    lines: list[CountDisputeLineOut] = Field(default_factory=list)


class CountDisputeResolveIn(BaseModel):
    """DEC-100: CORRECT = book the pieces not sent back to the store and issue the extra pieces on
    a new note; COUNTS_STAND = the store sent what is recorded (note required)."""

    resolution: Literal["CORRECT", "COUNTS_STAND"]
    note: str | None = Field(default=None, max_length=500)


class StoreReceivingDinOut(BaseModel):
    """An open DIN of a store: what is still at the department."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_no: str
    department_code: str
    department_label: str
    status: str
    store_id: UUID
    store_code: str
    store_name: str
    dispatched_at: datetime
    dispatched_by_name: str | None = None
    qty_sent: int
    qty_received: int
    qty_pending: int
    # The signed-in user acts for the DIN's store (may receive it).
    is_mine: bool = False
    # DEC-92 handshake: the department role that acknowledges and reports (None = the store
    # receives directly), its acknowledgement and the OPEN completion report the store confirms.
    handshake_role_code: str | None = None
    dept_acknowledged_at: datetime | None = None
    dept_acknowledged_by_name: str | None = None
    open_report: CompletionReportOut | None = None
    # DEC-100: the department's count difference waiting for the store.
    open_count_dispute: CountDisputeOut | None = None


class StoreReceivingGsOut(BaseModel):
    """DEC-68: one goods slip (party-wise) with its open DINs per department."""

    gs_id: UUID
    gs_no: str
    status: str
    party_name: str | None = None
    station_name: str | None = None
    since: datetime | None = None
    stores: list[StoreProgressOut]
    dins: list[StoreReceivingDinOut]


class StoreReceiptResultOut(BaseModel):
    gs_id: UUID
    receipt: DepartmentReceiptOut
    din: StoreReceivingDinOut
    # The store's progress after the receipt (READY_FOR_ANALYSIS once everything is back;
    # ROUTING_PENDING when an outcome returned pieces to routing).
    store: StoreProgressOut


# --- DEC-92: department handshake --------------------------------------------------------------
class CompletionLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    routing_line_id: UUID
    item_name: str
    outcome_head_id: UUID
    outcome_code: str
    outcome_label: str
    quantity: int
    condition_field_id: UUID | None = None
    condition_label: str | None = None
    weight_grams: Decimal | None = None
    remarks: str | None = None


class CompletionReportOut(BaseModel):
    """DEC-92: what the department reports for a Department Issue Note (return heads + qty)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    status: str
    remarks: str | None = None
    reported_by_name: str | None = None
    reported_at: datetime
    lines: list[CompletionLineOut] = Field(default_factory=list)


class CompletionReportIn(BaseModel):
    """DEC-92: per routing line one or more return heads with qty (fewer or more heads than
    sent; the total stays <= the outstanding qty, the rest remains as variance)."""

    # DEC-99: lines with a check sheet are reported from the sheet; their routing lines are not
    # sent here (a note of only such lines sends none).
    lines: list[DepartmentReceiptLineIn] = Field(default_factory=list, max_length=500)
    remarks: str | None = Field(default=None, max_length=500)


class ConfirmReportIn(BaseModel):
    remarks: str | None = Field(default=None, max_length=500)


class AckCountIn(BaseModel):
    """DEC-99: pieces counted on one routing line (= category) before acknowledging."""

    routing_line_id: UUID
    counted_qty: int = Field(ge=0)


class AcknowledgeWorkIn(BaseModel):
    """DEC-99: the counts per line, required when the note needs a counted receipt (Digital
    Thermometers to the Technician); every count must equal the pieces sent."""

    counts: list[AckCountIn] = Field(default_factory=list, max_length=500)


class CheckSheetFixOut(BaseModel):
    fix_code: str
    fix_label: str
    qty: int


class CheckSheetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_line_id: UUID
    qty: int
    functional_qty: int
    non_functional_qty: int
    battery_not_required_qty: int
    battery_changed_qty: int
    not_repaired_qty: int
    sellable_qty: int
    remarks: str | None = None
    created_at: datetime
    created_by_name: str | None = None
    fixes: list[CheckSheetFixOut] = Field(default_factory=list)


class WorkSheetOption(BaseModel):
    code: str
    label: str


class WorkSheetResultOption(WorkSheetOption):
    """DEC-101: an inspection result with its repair steps (in the order they are tried)."""

    is_ok: bool = False
    repair_steps: list[WorkSheetOption] = Field(default_factory=list)


class WorkSheetConfigOut(BaseModel):
    """DEC-101: what the Technician work sheet offers (configuration: option sets
    TECH_INSPECTION_RESULT, TECH_REPAIR_FIX, TECH_CLEANING_METHOD + setting
    technician.work_sheet)."""

    results: list[WorkSheetResultOption]
    cleaning_methods: list[WorkSheetOption]


class WorkSheetCountIn(BaseModel):
    code: str = Field(min_length=1, max_length=60)
    qty: int = Field(gt=0)


class WorkSheetInspectionIn(BaseModel):
    """DEC-101 a) On/Off or Battery Test: pieces per result; they add up to the line's pieces."""

    results: list[WorkSheetCountIn] = Field(min_length=1, max_length=20)
    remarks: str | None = Field(default=None, max_length=500)


class WorkSheetRepairIn(BaseModel):
    result_code: str = Field(min_length=1, max_length=60)
    step_code: str = Field(min_length=1, max_length=60)
    qty: int = Field(gt=0)


class WorkSheetRepairStageIn(BaseModel):
    """DEC-101 b) pieces made working per result + repair step; the rest is Non-Repairable."""

    repairs: list[WorkSheetRepairIn] = Field(default_factory=list, max_length=100)


class WorkSheetPackingIn(BaseModel):
    """DEC-101 c) working pieces per cleaning method, then the pieces packed (= working)."""

    cleaning: list[WorkSheetCountIn] = Field(default_factory=list, max_length=20)
    packed_qty: int = Field(ge=0)


class WorkSheetCountOut(BaseModel):
    code: str
    label: str
    qty: int


class WorkSheetRepairOut(BaseModel):
    result_code: str
    step_code: str
    step_label: str
    qty: int


class WorkSheetOut(BaseModel):
    """DEC-101: the Technician work sheet of one routing line."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    routing_line_id: UUID
    qty: int
    stage: Literal["INSPECTED", "REPAIRED", "PACKED"]
    ok_qty: int
    fault_qty: int
    repaired_qty: int | None = None
    non_repairable_qty: int | None = None
    working_qty: int | None = None
    packed_qty: int | None = None
    remarks: str | None = None
    inspected_at: datetime
    inspected_by_name: str | None = None
    repair_done_at: datetime | None = None
    repair_done_by_name: str | None = None
    packed_at: datetime | None = None
    packed_by_name: str | None = None
    results: list[WorkSheetCountOut] = Field(default_factory=list)
    repairs: list[WorkSheetRepairOut] = Field(default_factory=list)
    cleaning: list[WorkSheetCountOut] = Field(default_factory=list)


class DepartmentWorkItemOut(BaseModel):
    """DEC-92: a Department Issue Note waiting for the user's department."""

    routing: DepartmentRoutingOut
    gs_no: str
    party_name: str | None = None
    store_name: str | None = None
    handshake_role_code: str
    dept_acknowledged_at: datetime | None = None
    dept_acknowledged_by_name: str | None = None
    open_report: CompletionReportOut | None = None
    can_acknowledge: bool = False
    can_report: bool = False
    # DEC-99: the Technician counts every line before acknowledging.
    count_required: bool = False
    # DEC-99 / DEC-101: lines worked with the work sheet; DEC-99 check sheets filled before the
    # work sheet replaced them (legacy, still reported as they are); DEC-101 work sheets.
    check_sheet_line_ids: list[UUID] = Field(default_factory=list)
    check_sheets: list[CheckSheetOut] = Field(default_factory=list)
    work_sheets: list[WorkSheetOut] = Field(default_factory=list)
    can_fill_check_sheet: bool = False
    # DEC-100: the count difference reported to the store (open), or its latest resolution.
    open_count_dispute: CountDisputeOut | None = None
    last_count_dispute: CountDisputeOut | None = None


StoreReceivingDinOut.model_rebuild()
