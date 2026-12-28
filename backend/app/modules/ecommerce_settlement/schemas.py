"""Schemas for the E-Commerce settlement (DEC-102, supersedes the DEC-76 unboxing / action sheet).

* RI receipt   Intermediate Store RI receives returns the E-Commerce Executive finished.
* RI ledger    E-Commerce pieces at RI per product line: to repair / back, issue to store, wastage.
* Refund CN    E-Commerce Accounts issues one credit note per refunded order.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

LedgerKind = Literal[
    "RECEIVED", "TO_REPAIR", "REPAIR_OK", "REPAIR_SCRAP", "ISSUED_TO_STORE", "WASTAGE"
]
RiAction = Literal["TO_REPAIR", "ISSUE_TO_STORE", "WASTAGE"]


class SOptionOut(BaseModel):
    code: str
    label: str


class LocationOut(BaseModel):
    id: UUID
    code: str
    name: str


# --- RI receipt ---------------------------------------------------------------------------------
class RiReceiptRowOut(BaseModel):
    """One product of a return waiting for the RI receipt (DEC-91: an order holds several)."""

    item_id: UUID
    line_no: int
    return_id: UUID
    return_no: str
    entry_date: date
    platform_code: str
    platform_label: str
    order_id: str
    product_text: str
    is_company_product: bool
    qty: int
    resolution_code: str
    resolution_label: str
    resolution_qty: int
    resolution_note: str | None
    resolved_at: datetime


class RiReceiptQueueOut(BaseModel):
    store_name: str | None
    rows: list[RiReceiptRowOut]


class RiReceiveIn(BaseModel):
    """Returns RI receives in one go (every product of each order)."""

    return_ids: list[UUID] = Field(min_length=1, max_length=200)


class RiReceiveOut(BaseModel):
    received: list[str]
    pieces: int
    wastage: int


# --- RI ledger ----------------------------------------------------------------------------------
class LedgerMovementOut(BaseModel):
    id: UUID
    kind: LedgerKind
    qty: int
    location_name: str | None
    note: str | None
    created_at: datetime
    created_by_name: str | None


class RepairAtOut(BaseModel):
    location_id: UUID
    location_name: str
    qty: int


class LedgerLineOut(BaseModel):
    """One product line of a return in the RI ledger, with its balances."""

    item_id: UUID
    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    product_id: UUID
    product_text: str
    received_qty: int
    at_ri: int
    at_repair: int
    issued: int
    wastage: int
    received_at: datetime
    repairs: list[RepairAtOut] = Field(default_factory=list)


class LedgerProductOut(BaseModel):
    """Per item: pieces at RI and at repair (the RI end list)."""

    product_id: UUID
    product_text: str
    at_ri: int
    at_repair: int
    issued: int
    wastage: int


class RiLedgerOut(BaseModel):
    store_name: str | None
    issue_location_name: str | None
    wastage_location_name: str | None
    repair_locations: list[LocationOut]
    can_act: bool
    products: list[LedgerProductOut]
    lines: list[LedgerLineOut]


class RiMoveIn(BaseModel):
    action: RiAction
    qty: int = Field(gt=0)
    location_id: UUID | None = None
    note: str | None = Field(default=None, max_length=300)


class RiRepairBackIn(BaseModel):
    location_id: UUID
    qty_ok: int = Field(ge=0)
    qty_scrap: int = Field(ge=0)
    note: str | None = Field(default=None, max_length=300)


# --- refund credit notes --------------------------------------------------------------------------
class RefundCnOut(BaseModel):
    cn_no: str
    cn_date: date
    cn_value: Decimal
    remarks: str | None
    created_at: datetime
    created_by_name: str | None


class RefundRowOut(BaseModel):
    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    status: str
    status_label: str
    products: str
    refund_qty: int
    resolved_at: datetime
    credit_note: RefundCnOut | None


class RefundListOut(BaseModel):
    business_today: date
    can_issue: bool
    rows: list[RefundRowOut]


class RefundCnIn(BaseModel):
    cn_no: str = Field(min_length=1, max_length=60)
    cn_date: date
    cn_value: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    remarks: str | None = Field(default=None, max_length=500)


# --- read model for the return detail -----------------------------------------------------------
class ItemSettlementOut(BaseModel):
    item_id: UUID
    line_no: int
    product_text: str
    qty: int
    received_qty: int | None
    wastage_at_receipt: int | None
    at_ri: int
    at_repair: int
    issued: int
    wastage: int
    movements: list[LedgerMovementOut]


class ReturnSettlementOut(BaseModel):
    """DEC-102: the RI receipt / ledger of the order and its refund credit note."""

    received_at: datetime | None
    received_by_name: str | None
    legacy_sheet_no: str | None
    refund_qty: int
    credit_note: RefundCnOut | None
    items: list[ItemSettlementOut]
