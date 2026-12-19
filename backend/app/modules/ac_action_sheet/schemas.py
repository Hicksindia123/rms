"""DEC-92 P6 Accounts Action Sheet: Pydantic output."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class SheetColumnOut(_Out):
    """One quantity column: its key (stable) and heading (setting accounts.action_sheet_columns)."""

    key: str
    label: str


class SheetItemOut(_Out):
    gs_item_id: UUID
    line_no: int
    product_code: str | None = None
    product_name: str
    store_name: str | None = None
    received_qty: int
    # Column key -> qty of the item's current decisions counted in that column.
    column_qty: dict[str, int]
    # Received pieces outside every column (Not Allowed, Pending, CN request, not yet decided...).
    other_qty: int


class SheetGsOut(_Out):
    gs_id: UUID
    gs_no: str
    gs_date: date
    category_code: str | None = None
    gs_status: str
    party_name: str | None = None
    replacement_slip_no: str | None = None
    accounts_completed: bool
    items: list[SheetItemOut]
    received_total: int
    column_totals: dict[str, int]
    other_total: int


class ActionSheetOut(_Out):
    received_label: str
    other_label: str
    columns: list[SheetColumnOut]
    date_from: date | None = None
    date_to: date | None = None
    goods_slips: list[SheetGsOut]
