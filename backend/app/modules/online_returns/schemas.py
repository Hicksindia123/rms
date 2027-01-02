"""Schemas of the online returns goods flow (DEC-121)."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Quality = Literal["GOOD", "DAMAGED", "OTHER_BRAND", "WRONG_PRODUCT"]
Condition = Literal["GOOD", "DAMAGED"]
RiQuality = Literal["DAMAGED", "OTHER_BRAND", "WRONG_PRODUCT"]
Stage = Literal[
    "OLD_FLOW",
    "QUALITY",
    "SLIPS",
    "HANDOVER",
    "IN_PROGRESS",
    "CREDIT_NOTES",
    "ACCOUNTS",
    "DONE",
]
SlipCategory = Literal["GOOD", "DAMAGED", "DIFFERENT"]
VendorState = Literal["NOT_SENT", "AWAITING_RETURN", "PARTIALLY_RECEIVED", "FULLY_RECEIVED"]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=300)]
Qty = Annotated[int, Field(ge=0, le=100000)]
QtyPos = Annotated[int, Field(ge=1, le=100000)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _clean(v: str | None) -> str | None:
    return (v or "").strip() or None


# --- input -------------------------------------------------------------------------------------
class FoundIn(Strict):
    """DEC-124: the product of ours that was received instead of the one we sent."""

    product_id: UUID
    quality_code: Condition
    qty: QtyPos


class QualityQtyIn(Strict):
    quality_code: Quality
    qty: QtyPos
    found_desc: str | None = Field(default=None, max_length=300)
    found: list[FoundIn] = Field(default_factory=list, max_length=20)

    _found = field_validator("found_desc")(_clean)


class ItemQualityIn(Strict):
    item_id: UUID
    qualities: list[QualityQtyIn] = Field(min_length=1, max_length=4)


class QualitiesIn(Strict):
    items: list[ItemQualityIn] = Field(min_length=1, max_length=2000)
    reason: str | None = Field(default=None, max_length=300)

    _reason = field_validator("reason")(_clean)


class SlipsIn(Strict):
    """`per_carton`: pieces per carton by slip group key; a group not named goes in one carton."""

    per_carton: dict[str, QtyPos] = Field(default_factory=dict)


class ReasonIn(Strict):
    reason: Reason


class SlipPrintIn(Strict):
    """DEC-122: one thermal slip per category."""

    categories: list[SlipCategory] = Field(min_length=1, max_length=3)


class SlipIdsIn(Strict):
    slip_ids: list[UUID] = Field(min_length=1, max_length=2000)


class CountIn(Strict):
    id: UUID
    qty: Qty
    note: str | None = Field(default=None, max_length=300)

    _note = field_validator("note")(_clean)


class CountsIn(Strict):
    lines: list[CountIn] = Field(min_length=1, max_length=2000)


class OutcomeIn(Strict):
    id: UUID
    packaged_qty: Qty
    not_available_qty: Qty
    remarks: str | None = Field(default=None, max_length=500)

    _remarks = field_validator("remarks")(_clean)


class OutcomesIn(Strict):
    lines: list[OutcomeIn] = Field(min_length=1, max_length=2000)


class PieceIn(Strict):
    id: UUID
    qty: QtyPos


class PiecesIn(Strict):
    lines: list[PieceIn] = Field(min_length=1, max_length=2000)


class ResolveIn(Strict):
    resolution: Literal["RETURNED", "MISSING"]
    note: Reason


class FoundPiece(Strict):
    product_id: UUID
    quality_code: Condition


class CorrectionIn(Strict):
    item_id: UUID
    from_quality: Quality
    to_quality: Quality
    qty: QtyPos
    # DEC-124: the received product of Wrong Product pieces, before and after the correction.
    from_found: FoundPiece | None = None
    to_found: FoundPiece | None = None
    found_desc: str | None = Field(default=None, max_length=300)
    # DEC-122: the "different product" is this product of ours; all pieces of the line.
    product_id: UUID | None = None
    reason: Reason

    _found = field_validator("found_desc")(_clean)


class DispatchIn(Strict):
    vendor_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)
    ]
    challan_no: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]
    sent_on: date
    remarks: str | None = Field(default=None, max_length=500)
    lines: list[PieceIn] = Field(min_length=1, max_length=2000)

    _remarks = field_validator("remarks")(_clean)


class VendorReceiptIn(Strict):
    received_on: date
    reference: str | None = Field(default=None, max_length=100)
    remarks: str | None = Field(default=None, max_length=500)
    lines: list[PieceIn] = Field(min_length=1, max_length=2000)

    _text = field_validator("reference", "remarks")(_clean)


class VendorCheckIn(Strict):
    ok_qty: Qty
    faulty_qty: Qty
    remarks: str | None = Field(default=None, max_length=500)

    _remarks = field_validator("remarks")(_clean)


class PostIn(Strict):
    note: str | None = Field(default=None, max_length=300)

    _note = field_validator("note")(_clean)


class VendorRuleIn(Strict):
    """`eligible` null removes the rule (the product then follows its sub-category)."""

    subcategory_id: UUID | None = None
    product_id: UUID | None = None
    eligible: bool | None


# --- output ------------------------------------------------------------------------------------
class OptionOut(BaseModel):
    code: str
    label: str


class FoundOut(BaseModel):
    product_id: UUID
    product_code: str
    product_name: str
    quality_code: Condition
    qty: int


class QualityQtyOut(BaseModel):
    quality_code: Quality
    qty: int
    found_desc: str | None = None
    found: list[FoundOut] = Field(default_factory=list)  # DEC-124


class DayOut(BaseModel):
    entry_date: date
    batch_no: str | None
    stage: Stage
    stage_label: str
    since: datetime | None
    orders: int
    drafts: int
    received: int
    good: int
    damaged: int
    other_brand: int
    wrong_product: int
    unclassified: int
    cn: int
    store: int
    adjusted: int
    # pieces waiting for the step of each user
    wait_quality: int
    wait_executive: int
    wait_packaging: int
    wait_ri: int
    wait_store: int
    not_available: int
    discrepancy: int
    unanswered: int
    cn_open: int
    posted: bool
    can_act: bool


class DaysOut(BaseModel):
    qualities: list[OptionOut]
    stages: list[OptionOut]
    days: list[DayOut]


class CanOut(BaseModel):
    quality: bool
    executive: bool
    packaging: bool
    ri: bool
    store: bool
    accounts: bool
    correct: bool


class ItemOut(BaseModel):
    """One product of one return (= GS item) with its quality."""

    item_id: UUID
    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    return_status: str
    is_ours: bool
    product_code: str | None
    product_name: str
    qty: int
    qualities: list[QualityQtyOut]
    # Result of the earlier Technician check, when it cannot be assigned to one return.
    hint: str | None


class SlipGroupOut(BaseModel):
    key: str
    product_code: str | None
    product_name: str
    quality_code: Quality
    qty: int
    returns: int


class SlipLineOut(BaseModel):
    product_code: str | None
    product_name: str
    quality_code: Quality
    qty: int
    vendor: bool


class CategorySlipOut(BaseModel):
    """What the printed slip of a category shows now; corrections are included (DEC-122)."""

    code: SlipCategory
    label: str
    slip_no: str | None
    qty: int
    returns: int
    lines: list[SlipLineOut]
    return_nos: list[str]
    slip_ids: list[UUID]
    open_ids: list[UUID]
    handed_at: datetime | None
    handed_by: str | None
    prints: int
    last_printed_at: datetime | None


class SlipOut(BaseModel):
    id: UUID
    slip_no: str
    product_code: str | None
    product_name: str
    quality_code: Quality
    qty: int
    carton_no: int
    carton_count: int
    status: Literal["OPEN", "HANDED_OVER", "VOIDED"]
    handover_no: str | None
    handed_at: datetime | None
    handed_by: str | None
    prints: int
    last_printed_at: datetime | None
    return_nos: list[str]


class PackagingOut(BaseModel):
    id: UUID
    source: Literal["GATE", "VENDOR", "CORRECTION"]
    product_code: str
    product_name: str
    handed_qty: int
    received_qty: int | None
    receive_note: str | None
    corrected_out: int
    packaged_qty: int | None
    not_available_qty: int | None
    sent_qty: int
    stored_qty: int
    missing_qty: int
    ready_qty: int  # packaged, not handed over to the Main Store yet
    received_by: str | None
    remarks: str | None


class TransferLineOut(BaseModel):
    id: UUID
    product_code: str
    product_name: str
    qty: int
    received_qty: int | None
    note: str | None
    resolution: Literal["RETURNED", "MISSING"] | None
    resolve_note: str | None


class TransferOut(BaseModel):
    id: UUID
    transfer_no: str
    created_at: datetime
    created_by_name: str | None
    received_at: datetime | None
    received_by_name: str | None
    lines: list[TransferLineOut]


class RiEntryOut(BaseModel):
    id: UUID
    entry_date: date
    return_id: UUID
    return_no: str
    order_id: str
    item_id: UUID
    quality_code: RiQuality
    product_code: str | None
    product_name: str
    found_desc: str | None
    instead_of: str | None  # DEC-124: the product we sent
    handed_qty: int
    received_qty: int | None
    receive_note: str | None
    received_at: datetime | None
    vendor_eligible: bool
    available: int
    vendor_pending: int
    vendor_sent: int
    vendor_back: int
    at_vendor: int
    to_check: int
    corrected_out: int
    vendor_state: VendorState | None


class QualityChoicesOut(BaseModel):
    """DEC-123: the qualities a form offers, with their labels, by product type."""

    ours: list[OptionOut]
    different: list[OptionOut]


class DayDetailOut(DayOut):
    qualities: list[OptionOut]
    quality_choices: QualityChoicesOut
    can: CanOut
    items: list[ItemOut]
    slip_groups: list[SlipGroupOut]
    slips: list[SlipOut]
    category_slips: list[CategorySlipOut]
    packaging: list[PackagingOut]
    transfers: list[TransferOut]
    ri_entries: list[RiEntryOut]


class LedgerTotalOut(BaseModel):
    quality_code: RiQuality
    received: int
    available: int
    vendor_pending: int
    at_vendor: int
    to_check: int


class LedgerOut(BaseModel):
    qualities: list[OptionOut]
    can_act: bool
    can_correct: bool
    can_edit_rules: bool
    totals: list[LedgerTotalOut]
    rows: list[RiEntryOut]
    truncated: bool


class LedgerMoveOut(BaseModel):
    kind: str
    qty: int
    at: datetime
    by_name: str | None
    dispatch_no: str | None
    vendor_name: str | None
    challan_no: str | None
    reference: str | None
    on_date: date | None
    remarks: str | None


class LedgerEntryOut(BaseModel):
    entry: RiEntryOut
    moves: list[LedgerMoveOut]


class DispatchLineOut(BaseModel):
    entry_id: UUID
    return_no: str
    product_code: str | None
    product_name: str
    sent: int
    received: int
    pending: int


class DispatchOut(BaseModel):
    id: UUID
    dispatch_no: str
    vendor_name: str
    challan_no: str
    sent_on: date
    remarks: str | None
    created_by_name: str | None
    sent: int
    received: int
    pending: int
    state: VendorState
    lines: list[DispatchLineOut]


class DispatchesOut(BaseModel):
    can_act: bool
    vendors: list[str]
    rows: list[DispatchOut]


class VendorRuleOut(BaseModel):
    subcategory_id: UUID | None
    product_id: UUID | None
    code: str
    name: str
    eligible: bool | None


class VendorRulesOut(BaseModel):
    subcategories: list[VendorRuleOut]
    products: list[VendorRuleOut]


class ReconRow(BaseModel):
    received: int
    good: int
    damaged: int
    other_brand: int
    wrong_product: int
    unclassified: int
    cn: int
    store: int
    adjusted: int


class ReconDayOut(ReconRow):
    entry_date: date
    stage: Stage
    stage_label: str


class ReconOut(BaseModel):
    rows: list[ReconDayOut]
    total: ReconRow


class ReconProductOut(ReconRow):
    product_code: str | None
    product_name: str
    found: int  # DEC-124: received instead of another product of ours


class ProposalOut(BaseModel):
    product_code: str | None
    product_name: str
    cn: int
    store: int
    head_code: str | None
    head_label: str | None
    qty: int


class AdjustmentLineOut(ProposalOut):
    value: Decimal


class AdjustmentOut(BaseModel):
    id: UUID
    adjustment_no: str
    kind: Literal["POST", "REVERSAL"]
    reverses_no: str | None
    reversed: bool
    note: str | None
    created_at: datetime
    created_by_name: str | None
    lines: list[AdjustmentLineOut]


class ReconReturnOut(BaseModel):
    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    product_code: str | None
    product_name: str
    qty: int
    good: int
    damaged: int
    other_brand: int
    wrong_product: int
    found_desc: str | None
    resolution_label: str | None
    cn_no: str | None
    cn: int


class WaitingOut(BaseModel):
    """Why the date cannot be posted yet (all 0 = it can)."""

    slips: int
    pack_receive: int
    pack_outcome: int
    packaging_not_available: int
    to_store: int
    in_transit: int
    discrepancy: int
    ri_receive: int
    unanswered: int
    cn_open: int


class ReconDetailOut(ReconDayOut):
    batch_no: str | None
    can_post: bool
    can_reverse: bool
    waiting: WaitingOut | None
    products: list[ReconProductOut]
    proposal: list[ProposalOut]
    adjustments: list[AdjustmentOut]
    returns: list[ReconReturnOut]
