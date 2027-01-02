"""Pydantic I/O models for E-Commerce Returns (DEC-73). Request models forbid unknown fields."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.attachments.schemas import SignedPutUpload, TusUpload
from app.modules.ecommerce_settlement.schemas import ReturnSettlementOut
from app.modules.online_returns.schemas import QualityChoicesOut, QualityQtyIn, QualityQtyOut

# DEC-76 adds PENDING_UNBOXING (executive finished) and UNBOXED (on an action sheet).
ReturnStatus = Literal[
    "DRAFT",
    "IN_CHECKING",
    "PENDING_TICKET",
    "TICKET_RAISED",
    "PENDING_UNBOXING",
    "UNBOXED",
    "CLOSED",
    "VOIDED",
]
ProductTypeCode = Literal["COMPANY_PRODUCT", "DIFFERENT_PRODUCT"]
QcRoutingCode = Literal["TICKET_RAISE", "ISSUE_TO_CHECKING"]
ResponseCode = Literal["REJECTED", "CLAIM_RECEIVED", "PENDING"]
MediaKind = Literal["PACKAGE_VIDEO", "IMAGE"]
SlaState = Literal["ON_TIME", "OVERDUE", "RAISED_ON_TIME", "RAISED_LATE"]
MAX_ITEMS = 50  # technical request limit, not a business rule (DEC-91)


# --- form configuration ------------------------------------------------------------------------
class OptionOut(BaseModel):
    code: str
    label: str


class ResolutionOptionOut(OptionOut):
    needs_cn: bool  # Accounts issues a credit note for it (DEC-113: setting for a General Return)


class VideoRuleOut(BaseModel):
    mime_types: list[str]
    extensions: list[str]
    max_bytes: int


class ImageRuleOut(BaseModel):
    mime_types: list[str]
    extensions: list[str]
    max_bytes_each: int
    max_total_bytes: int


class FormConfigOut(BaseModel):
    """Everything the E-Commerce gate form needs; labels and limits come from configuration."""

    return_types: list[OptionOut]
    platforms: list[OptionOut]
    product_types: list[OptionOut]
    qc_routings: list[OptionOut]
    item_qualities: list[OptionOut]  # DEC-121
    quality_choices: QualityChoicesOut  # DEC-123
    business_today: date
    min_entry_date: date | None
    order_id_pattern: str
    video: VideoRuleOut
    images: ImageRuleOut
    ticket_sla_hours: int
    max_items: int


class ProductLookupOut(BaseModel):
    id: UUID
    code: str
    name: str


class RecordedItemOut(BaseModel):
    product_id: UUID | None
    name: str


class OrderMatchOut(BaseModel):
    id: UUID
    return_no: str
    entry_date: date
    platform_label: str
    status: ReturnStatus
    status_label: str
    # DEC-105: items that cannot be recorded again for this order (none of a DRAFT / VOIDED return).
    recorded_items: list[RecordedItemOut]


# --- create / media ----------------------------------------------------------------------------
class MediaIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mime_type: str = Field(min_length=3, max_length=100)
    size_bytes: int = Field(gt=0)
    file_name: str | None = Field(default=None, max_length=255)


class ReturnItemIn(BaseModel):
    """DEC-91: one product of the order."""

    model_config = ConfigDict(extra="forbid")

    product_type_code: ProductTypeCode
    product_id: UUID | None = None
    different_product_desc: str | None = Field(default=None, max_length=500)
    qty: int = Field(ge=1, le=100000)
    # DEC-119: the same item of this order was recorded before; this is another packet.
    another_packet: bool = False
    # DEC-121: quality of every piece; the quantities add up to `qty`.
    qualities: list[QualityQtyIn] = Field(default_factory=list, max_length=4)


class ReturnCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_date: date
    platform_code: str = Field(min_length=1, max_length=50)
    order_id: str = Field(min_length=1, max_length=60)
    # DEC-91: one order id can hold several products, all recorded in one return.
    items: list[ReturnItemIn] = Field(min_length=1, max_length=MAX_ITEMS)
    qc_routing_code: QcRoutingCode
    # DEC-90: no video at gate entry; still accepted (optional) from an older client.
    video: MediaIn | None = None
    images: list[MediaIn] = Field(default_factory=list, max_length=30)


class MediaOut(BaseModel):
    id: UUID
    kind: MediaKind
    mime_type: str
    size_bytes: int
    file_name: str | None
    status: Literal["PENDING_UPLOAD", "CONFIRMED", "REJECTED"]
    confirmed_at: datetime | None


class MediaUploadOut(BaseModel):
    media: MediaOut
    upload: SignedPutUpload | TusUpload = Field(discriminator="method")


class ConfirmMediaIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    object_path: str | None = Field(default=None, max_length=300)


class DownloadOut(BaseModel):
    url: str
    expires_in: int
    mime_type: str


# --- return ------------------------------------------------------------------------------------
class TicketOut(BaseModel):
    id: UUID
    sla_due_at: datetime
    sla_state: SlaState
    minutes_to_due: int | None
    assigned_handler_id: UUID | None
    assigned_handler_name: str | None
    raised_at: datetime | None
    response_code: ResponseCode | None
    response_label: str | None
    rejection_remark: str | None
    claim_amount: Decimal | None
    responded_at: datetime | None
    responded_by_name: str | None
    closed_at: datetime | None
    closed_by_name: str | None
    follow_up_count: int = 0
    last_follow_up_at: datetime | None = None
    next_follow_up_on: date | None = None


class EventOut(BaseModel):
    event_code: str
    from_status: str | None
    to_status: str | None
    details: dict[str, Any]
    actor_name: str | None
    created_at: datetime


class ReturnQualityOut(QualityQtyOut):
    quality_label: str


class ReturnItemOut(BaseModel):
    """DEC-91: one product of the order with its own portal resolution."""

    id: UUID
    line_no: int
    product_type_code: ProductTypeCode
    product_type_label: str
    product_id: UUID | None
    product_code: str | None
    product_name: str | None
    different_product_desc: str | None
    product_text: str
    qty: int
    another_packet: bool
    qualities: list[ReturnQualityOut]
    resolution_code: str | None
    resolution_label: str | None
    resolution_qty: int | None


class ItemBriefOut(BaseModel):
    """DEC-91: a product of the order in a list / queue row."""

    item_id: UUID
    line_no: int
    product_text: str
    qty: int


class ReturnHandoverOut(BaseModel):
    entry_date: date
    handover_no: str
    status: str
    status_label: str


class ReturnOut(BaseModel):
    id: UUID
    return_no: str
    entry_date: date
    platform_code: str
    platform_label: str
    order_id: str
    items: list[ReturnItemOut]
    qty: int  # total pieces of the order
    qc_routing_code: QcRoutingCode
    qc_routing_label: str
    status: ReturnStatus
    status_label: str
    created_at: datetime
    created_by_name: str | None
    submitted_at: datetime | None
    void_reason: str | None
    voided_at: datetime | None
    closed_at: datetime | None
    # DEC-76: the E-Commerce Executive's portal resolution (per product: items) and the settlement
    # after unboxing.
    resolution_note: str | None
    resolved_at: datetime | None
    resolved_by_name: str | None
    settlement: ReturnSettlementOut | None
    handover: ReturnHandoverOut | None  # DEC-121: where the goods of its date stand
    media: list[MediaOut]
    ticket: TicketOut | None
    events: list[EventOut]


class CreateOut(BaseModel):
    ecommerce_return: ReturnOut
    uploads: list[MediaUploadOut]


class ReturnRowOut(BaseModel):
    id: UUID
    return_no: str
    entry_date: date
    platform_label: str
    order_id: str
    items: list[ItemBriefOut]
    qty: int
    qc_routing_code: QcRoutingCode
    qc_routing_label: str
    status: ReturnStatus
    status_label: str
    created_at: datetime
    ticket: TicketOut | None


class ReturnListOut(BaseModel):
    status_options: list[OptionOut]
    rows: list[ReturnRowOut]


class EntryCorrectIn(BaseModel):
    """DEC-116: the whole corrected entry, with the reason."""

    model_config = ConfigDict(extra="forbid")

    entry_date: date
    platform_code: str = Field(min_length=1, max_length=50)
    order_id: str = Field(min_length=1, max_length=60)
    items: list[ReturnItemIn] = Field(min_length=1, max_length=MAX_ITEMS)
    reason: str = Field(min_length=3, max_length=500)


class VoidIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=3, max_length=500)


# --- tickets -----------------------------------------------------------------------------------
class TicketResponseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    response_code: ResponseCode
    rejection_remark: str | None = Field(default=None, max_length=1000)
    claim_amount: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)


class TicketRowOut(BaseModel):
    return_id: UUID
    return_no: str
    entry_date: date
    platform_label: str
    order_id: str
    items: list[ItemBriefOut]
    qty: int
    status: ReturnStatus
    status_label: str
    ticket: TicketOut


class TicketQueueOut(BaseModel):
    response_options: list[OptionOut]
    resolution_options: list[ResolutionOptionOut]
    rows: list[TicketRowOut]


# --- DEC-76: the E-Commerce Executive's resolution and follow-ups --------------------------------
class ResolutionLineIn(BaseModel):
    """What the portal shows for one product (ECOM_PORTAL_RESOLUTION code) and its qty."""

    model_config = ConfigDict(extra="forbid")

    item_id: UUID
    resolution_code: str = Field(min_length=1, max_length=50)
    resolution_qty: int = Field(ge=1, le=100000)


class ResolutionIn(BaseModel):
    """DEC-91: the portal resolution of every product of the order, in one step."""

    model_config = ConfigDict(extra="forbid")

    lines: list[ResolutionLineIn] = Field(min_length=1, max_length=MAX_ITEMS)
    resolution_note: str | None = Field(default=None, max_length=200)


class FollowUpIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str = Field(min_length=3, max_length=300)
    next_follow_up_on: date | None = None


class ReportAnswerOut(BaseModel):
    """The answer of the reports for one product (in the order of `items`)."""

    status: str
    resolution_label: str | None  # proven, or what it looks like so far
    proven: bool
    text: str


class PortalCheckRowOut(BaseModel):
    return_id: UUID
    return_no: str
    entry_date: date
    platform_label: str
    order_id: str
    items: list[ItemBriefOut]
    qty: int
    submitted_at: datetime | None
    # DEC-108: what the imported reports say.
    payment_type: str | None  # PREPAID / POSTPAID / PART_PAID, None = not in the reports
    report_proven: bool  # every product has a proven answer: "Record from the reports" takes it
    report_answers: list[ReportAnswerOut]


class PortalCheckQueueOut(BaseModel):
    resolution_options: list[ResolutionOptionOut]
    rows: list[PortalCheckRowOut]


class EntryFindingOut(BaseModel):
    code: str
    problem: bool  # False = could not be checked
    text: str


class EntryCheckRowOut(BaseModel):
    return_id: UUID
    return_no: str
    entry_date: date
    platform_label: str
    order_id: str
    created_by_name: str | None
    items: list[ItemBriefOut]
    findings: list[EntryFindingOut]


class EntryReportOut(BaseModel):
    platform_label: str
    last_day: date | None  # None = no report imported


class EntryCheckOut(BaseModel):
    """DEC-112: the gate entries compared with the imported reports."""

    checked: int
    correct: int
    reports: list[EntryReportOut]
    problems: list[EntryCheckRowOut]
    not_checked: list[EntryCheckRowOut]


class RecordedAnswerOut(BaseModel):
    return_id: UUID
    return_no: str
    order_id: str
    resolution_labels: list[str]


class ReportCheckOut(BaseModel):
    """DEC-108: result of recording the proven answers."""

    checked: int
    recorded: list[RecordedAnswerOut]
