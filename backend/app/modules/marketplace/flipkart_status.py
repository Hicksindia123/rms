"""DEC-113: read Flipkart's Orders Report and Returns Report (pure functions, no database).

* Orders Report (sheet "Orders"): one line per order item, or several when the item was split
  (part cancelled, part returned); merged here to one record per item.
* Returns Report (sheet "Returns"): one line per return. It has no order id; the item id leads to
  the order in the Orders Report or the Sales Report.

These rows are the state on the day of the download, not documents: a later file updates them. A row
that cannot be used is a FailedRow with its reason, never dropped silently.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any

from app.modules.marketplace.adapters import (
    MAX_ROWS,
    Cells,
    FailedRow,
    ReportError,
    RowError,
    _clean,
    _day,
    _order_id,
    _qty,
)

ORDERS_SHEET = "Orders"
RETURNS_SHEET = "Returns"
ORDERS = "FLIPKART_ORDERS"
RETURNS = "FLIPKART_RETURNS"

COURIER = "COURIER"  # never delivered (RTO)
CUSTOMER = "CUSTOMER"  # returned after delivery (RVP)
REFUND, REPLACE, EXCHANGE, RESHIP = "REFUND", "REPLACE", "EXCHANGE", "RESHIP"
OPEN, COMPLETED, CANCELLED = "OPEN", "COMPLETED", "CANCELLED"

_TYPES = {"courier_return": COURIER, "customer_return": CUSTOMER}
_RESULTS = {
    "refund": REFUND,
    "replace": REPLACE,
    "exchange": EXCHANGE,
    "new-tech-addition": RESHIP,  # expectation "wait_reship": sent again after a failed delivery
}
_STATUSES = {"init": OPEN, "completed": COMPLETED, "cancelled": CANCELLED}
_ORDER_COLUMNS = (
    "order_item_id",
    "order_id",
    "order_date",
    "order_item_status",
    "sku",
    "fsn",
    "product_title",
    "quantity",
    "dispatched_date",
    "order_delivery_date",
    "return_id",
)
_RETURN_COLUMNS = (
    "return_id",
    "order_item_id",
    "return_approval_date",
    "return_status",
    "return_reason",
    "return_type",
    "return_result",
    "sku",
    "product_title",
    "return_completion_date",
)
# How far an item is; a later file never moves an item back (an old file uploaded again).
ORDER_RANK = {
    "APPROVED": 0,
    "READY_TO_SHIP": 1,
    "DELIVERED": 2,
    "RETURN_REQUESTED": 2,
    "REJECTED": 3,
    "CANCELLED": 3,
    "RETURNED": 3,
}


@dataclass(slots=True)
class StatusReport:
    kind: str
    records: list[dict[str, Any]] = field(default_factory=list)
    failed: list[FailedRow] = field(default_factory=list)
    repeated: int = 0  # further lines of an item, and lines repeated in the file
    days: list[date] = field(default_factory=list)

    @property
    def total(self) -> int:
        return len(self.records) + len(self.failed) + self.repeated


def _ref(cells: Cells, col: str, prefix: str) -> str:
    """Ids carry a prefix so that Excel keeps them as text: OI:..., RI:... / R:..."""
    value = re.sub(rf"^{prefix}:", "", _clean(cells.get(col)))
    if value and not re.fullmatch(r"[0-9]{6,40}", value):
        raise RowError(f"'{col}' is not a valid id")
    return value


def _sku(cells: Cells) -> str:
    return re.sub(r"^SKU:\s*", "", _clean(cells.get("sku")), flags=re.IGNORECASE)


def _known(cells: Cells, col: str, values: dict[str, str]) -> str:
    raw = _clean(cells.get(col))
    out = values.get(raw.lower())
    if out is None:
        raise RowError(f"Unknown {col} '{raw[:40]}'")
    return out


def _completed_on(cells: Cells, approved_on: date) -> date | None:
    raw = _clean(cells.get("return_completion_date"))
    if not raw:
        return None
    try:
        day = datetime.strptime(raw, "%d/%m/%Y").date()
    except ValueError:
        parsed = _day(cells, "return_completion_date")
        if parsed is None:
            return None
        day = parsed
    # Flipkart printed 28/12/2027 for parcels handed over on 28 Dec 2026 (97 rows, 2026-12-30).
    if (day - approved_on).days > 300:
        try:
            earlier = day.replace(year=day.year - 1)
        except ValueError:
            return day
        if earlier >= approved_on:
            return earlier
    return day


def _order_line(cells: Cells) -> dict[str, Any]:
    item = _ref(cells, "order_item_id", "OI")
    ordered = _day(cells, "order_date")
    status = _clean(cells.get("order_item_status")).upper()
    if not item or ordered is None or not status:
        raise RowError("The order item id, the order date or the status is missing")
    qty = _qty(cells, "quantity")
    if qty < 1:
        raise RowError("The quantity is missing")
    back = _ref(cells, "return_id", "RI?")
    return {
        "item_ref": item,
        "order_id": _order_id(cells, "order_id"),
        "listing_id": _clean(cells.get("fsn")),
        "sku": _sku(cells),
        "product_title": _clean(cells.get("product_title"))[:300],
        "order_date": ordered,
        "qty": 0 if status == "CANCELLED" else qty,
        "item_status": status,
        "dispatched_on": _day(cells, "dispatched_date"),
        "delivered_on": _day(cells, "order_delivery_date"),
        "return_qty": {back: qty} if back else {},
    }


def _return_line(cells: Cells) -> dict[str, Any]:
    ref = _ref(cells, "return_id", "RI?")
    item = _ref(cells, "order_item_id", "OI")
    approved = _day(cells, "return_approval_date")
    if not ref or not item or approved is None:
        raise RowError("The return id, the order item id or the approval date is missing")
    return {
        "return_ref": ref,
        "item_ref": item,
        "return_type": _known(cells, "return_type", _TYPES),
        "return_result": _known(cells, "return_result", _RESULTS),
        "return_status": _known(cells, "return_status", _STATUSES),
        "reason": _clean(cells.get("return_reason"))[:200],
        "sku": _sku(cells),
        "product_title": _clean(cells.get("product_title"))[:300],
        "approved_on": approved,
        "completed_on": _completed_on(cells, approved),
    }


def _merge(old: dict[str, Any], line: dict[str, Any]) -> None:
    """Two lines of one order item: the pieces add up, the status of what is still sold wins."""
    if not old["qty"] and line["qty"]:
        old["item_status"] = line["item_status"]
    old["qty"] += line["qty"]
    old["return_qty"] |= line["return_qty"]
    for col in ("dispatched_on", "delivered_on"):
        old[col] = old[col] or line[col]


def parse_status_sheet(sheet: Any, kind: str) -> StatusReport:
    sheet.reset_dimensions()  # Flipkart declares a wrong size: without this no row is read
    lines: Iterator[tuple[int, Any]] = enumerate(sheet.iter_rows(values_only=True), start=1)
    first = next(lines, None)
    header = [_clean(v) for v in first[1]] if first else []
    columns = _ORDER_COLUMNS if kind == ORDERS else _RETURN_COLUMNS
    missing = [c for c in columns if c not in header]
    if missing:
        raise ReportError(
            "This is not the expected report; missing column(s): " + ", ".join(missing[:8])
        )
    at = {c: header.index(c) for c in columns}
    report = StatusReport(kind)
    seen: dict[str, dict[str, Any]] = {}
    for number, values in lines:
        cells = {c: _clean(values[i]) if i < len(values) else "" for c, i in at.items()}
        if not any(cells.values()):
            continue
        if report.total >= MAX_ROWS:
            raise ReportError(f"The file has more than {MAX_ROWS} rows")
        try:
            row = _order_line(cells) if kind == ORDERS else _return_line(cells)
        except RowError as exc:
            order = cells.get("order_id") or None
            report.failed.append(FailedRow(number, order and order[:60], str(exc)))
            continue
        key = row["item_ref"] if kind == ORDERS else row["return_ref"]
        old = seen.get(key)
        if old is None:
            seen[key] = row
            report.records.append(row)
            report.days.append(row["order_date"] if kind == ORDERS else row["approved_on"])
            continue
        report.repeated += 1
        if kind == ORDERS:
            _merge(old, row)
    if report.total == 0:
        raise ReportError("The report has no data rows")
    return report


def is_newer(kind: str, old: dict[str, Any], new: dict[str, Any]) -> bool:
    """May `new` replace the stored state? Never back to an earlier state."""
    if kind == RETURNS:
        return not (old["return_status"] != OPEN and new["return_status"] == OPEN)
    return ORDER_RANK.get(new["item_status"], 0) >= ORDER_RANK.get(old["item_status"], 0)
