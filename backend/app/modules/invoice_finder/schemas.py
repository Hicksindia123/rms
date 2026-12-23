"""DEC-93 Party Invoice Finder: API shapes. Money / quantities travel as decimal strings
(exact, never floats); the browser multiplies them with integer arithmetic."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class RejectedRowOut(BaseModel):
    row: int
    reason: str


class DatasetOut(BaseModel):
    """The ACTIVE invoice dataset (null when nothing has been imported yet)."""

    import_id: str
    source: str
    source_ref: str
    imported_at: datetime
    imported_by_name: str | None
    rows_read: int
    lines_imported: int
    rows_rejected: int
    party_count: int
    invoice_count: int
    issue_counts: dict[str, int]
    rejected_sample: list[RejectedRowOut]


class StatusOut(BaseModel):
    dataset: DatasetOut | None
    sheet_configured: bool
    sheet_name: str | None


class PartyOut(BaseModel):
    party_key: str
    party_name: str
    name_variants: list[str]
    invoice_count: int
    line_count: int
    first_bill_date: date
    last_bill_date: date


class PartySearchOut(BaseModel):
    parties: list[PartyOut]


class LineOut(BaseModel):
    line_key: str
    source_row: int
    product_name: str
    quantity: str
    rate: str | None
    discount_pct: str | None
    line_value: str | None
    flags: list[str]
    # DEC-93 GST: the % for this product + GST period (None = not known) and where it comes from:
    # BILL = this invoice's Bill Amount confirms it, LEARNED = other bills of the product + period,
    # MANUAL = entered by Accounts.
    gst_pct: str | None = None
    gst_basis: Literal["BILL", "LEARNED", "MANUAL"] | None = None


class InvoiceOut(BaseModel):
    bill_no: str
    bill_date: date
    bill_amount: str | None
    lines_value_total: str | None
    flags: list[str]
    other_parties: list[str]
    lines: list[LineOut]


class PartyInvoicesOut(BaseModel):
    party: PartyOut
    invoices: list[InvoiceOut]
    line_count: int
    truncated: bool
    dataset_imported_at: datetime


class CsvImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=200)
    csv_text: str = Field(min_length=1, max_length=40_000_000)


class ImportResultOut(BaseModel):
    dataset: DatasetOut
    unchanged: bool


class GstPeriodOut(BaseModel):
    """A GST period: from `start` (None = the beginning) to the day before `next_start`."""

    start: date | None
    next_start: date | None


class GstRateRowOut(BaseModel):
    product_key: str
    product_name: str
    period_start: date | None
    line_count: int
    learned_pct: str | None
    manual_pct: str | None
    manual_updated_at: datetime | None
    manual_updated_by_name: str | None


class GstRatesOut(BaseModel):
    periods: list[GstPeriodOut]
    rates: list[GstRateRowOut]


class GstRateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_key: str = Field(min_length=1, max_length=300)
    period_start: date | None
    # "" / null = remove the manual rate (the learned one, if any, applies again)
    gst_pct: str | None = Field(default=None, max_length=10)


class GstRatesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rates: list[GstRateIn] = Field(min_length=1, max_length=1000)


# ------------------------------------------------------------------ DEC-97 calculation sheets


class CalcSheetLineIn(BaseModel):
    """One ticked invoice line with its credit-note qty (whole pieces, DEC-93 (c))."""

    model_config = ConfigDict(extra="forbid")

    line_key: str = Field(pattern=r"^[0-9a-f]{24}-[0-9]+$")
    cn_qty: int = Field(ge=1, le=999_999_999)


class CalcSheetCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    party_key: str = Field(min_length=1, max_length=300)
    lines: list[CalcSheetLineIn] = Field(min_length=1, max_length=500)
    remarks: str | None = Field(default=None, max_length=500)


class CalcSheetLineOut(BaseModel):
    line_no: int
    line_key: str
    bill_no: str
    bill_date: date
    product_name: str
    invoice_qty: str
    cn_qty: int
    rate: str
    discount_pct: str | None = None
    net_rate: str
    taxable_amount: str
    gst_pct: str | None = None
    gst_basis: Literal["BILL", "LEARNED", "MANUAL"] | None = None
    gst_amount: str | None = None
    total_amount: str
    qty_above_invoice: bool


class CreditNoteOut(BaseModel):
    id: str
    sheet_id: str
    sheet_no: str
    party_name: str
    cn_no: str
    cn_date: date
    sheet_value: str
    cn_value: str
    is_value_modified: bool
    value_difference: str
    override_reason: str | None = None
    created_at: datetime
    created_by_name: str | None = None


class CalcSheetOut(BaseModel):
    id: str
    sheet_no: str
    party_key: str
    party_name: str
    line_count: int
    total_qty: int
    taxable_amount: str
    gst_amount: str
    total_amount: str
    gst_missing_lines: int
    remarks: str | None = None
    created_at: datetime
    created_by_name: str | None = None
    dataset_imported_at: datetime
    lines: list[CalcSheetLineOut] = Field(default_factory=list)
    credit_note: CreditNoteOut | None = None


class CalcSheetListOut(BaseModel):
    sheets: list[CalcSheetOut]


class CreditNoteCreate(BaseModel):
    """CN No., CN Date and value (pre-filled with the sheet's taxable total; another value needs a
    reason, user answer 2026-12-23)."""

    model_config = ConfigDict(extra="forbid")

    cn_no: str = Field(min_length=1, max_length=60)
    cn_date: date
    cn_value: str = Field(min_length=1, max_length=20)
    reason: str | None = Field(default=None, max_length=500)


class CreditNoteListOut(BaseModel):
    credit_notes: list[CreditNoteOut]
    modified_count: int
