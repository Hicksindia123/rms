"""Schemas for the E-Commerce goods handover (DEC-109): one whole date at a time."""

from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

DayStatus = Literal[
    "AT_GATE",
    "ISSUED",
    "AT_TECHNICIAN",
    "CATEGORISED",
    "ISSUED_TO_STORE",
    "STORE_RECEIVED",
    "ADJUSTED",
]


class HandoverDocument(StrEnum):
    GOODS_LIST = "GOODS_LIST"
    TECHNICIAN_SLIP = "TECHNICIAN_SLIP"
    STORE_SLIP = "STORE_SLIP"
    ADJUSTMENT_SLIP = "ADJUSTMENT_SLIP"


def _note(v: str | None) -> str | None:
    return (v or "").strip() or None


class StageOut(BaseModel):
    code: DayStatus
    label: str


class DayOut(BaseModel):
    """Where the goods of one date stand."""

    entry_date: date
    handover_no: str | None
    status: DayStatus
    status_label: str
    since: datetime | None
    orders: int  # with at least one product of ours
    qty: int  # our pieces
    held_qty: int  # different products, kept by the Executive (DEC-111)
    platform_qty: dict[str, int]
    drafts: int  # gate entries of the date not finished yet
    unanswered: int  # returns without their portal answer
    cn_open: int  # returns that need a Credit Note and have none
    can_act: bool  # the signed-in user does the next step


class DayListOut(BaseModel):
    stages: list[StageOut]
    days: list[DayOut]


class LineOut(BaseModel):
    id: UUID | None  # None until the date is issued
    line_no: int
    product_id: UUID | None  # None = not our product
    product_code: str | None
    product_name: str
    platform_qty: dict[str, int]
    qty: int
    tech_received_qty: int | None = None
    tech_note: str | None = None
    good_qty: int | None = None
    damaged_qty: int | None = None
    vendor_qty: int | None = None
    store_received_qty: int | None = None
    store_note: str | None = None
    refund_qty: int
    replacement_qty: int
    general_qty: int  # DEC-113: never delivered, came back
    open_qty: int  # not answered yet
    cn_qty: int  # stored once adjusted, else the Credit Notes issued so far
    adjust_qty: int | None = None  # > 0 add at 0 value, < 0 remove


class HeldOut(BaseModel):
    """A different product: never issued, the Executive raises the ticket (DEC-111)."""

    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    product_name: str
    qty: int
    status_label: str


class StepOut(BaseModel):
    status: DayStatus
    label: str
    at: datetime
    by_name: str | None


class DayDetailOut(DayOut):
    lines: list[LineOut]
    held: list[HeldOut]
    steps: list[StepOut]
    adjust_note: str | None
    result_labels: dict[str, str]  # GOOD / DAMAGED / VENDOR (option set ECOM_GOODS_RESULT)
    documents: list[HandoverDocument]


class CountIn(BaseModel):
    line_id: UUID
    qty: int = Field(ge=0)
    note: str | None = Field(default=None, max_length=300)

    _strip = field_validator("note")(_note)


class CountsIn(BaseModel):
    """What was counted, for every item of the date."""

    lines: list[CountIn] = Field(min_length=1, max_length=2000)


class SplitIn(BaseModel):
    line_id: UUID
    good_qty: int = Field(ge=0)
    damaged_qty: int = Field(ge=0)
    vendor_qty: int = Field(ge=0)


class SplitsIn(BaseModel):
    lines: list[SplitIn] = Field(min_length=1, max_length=2000)


class AdjustIn(BaseModel):
    note: str | None = Field(default=None, max_length=300)

    _strip = field_validator("note")(_note)
