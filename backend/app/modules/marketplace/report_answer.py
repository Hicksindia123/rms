"""What the imported marketplace reports say about a returned order (DEC-108, DEC-113; pure).

There is an answer only when the reports prove it; every other case names what is missing and stays
with the E-Commerce Executive, because a recorded answer can never be changed.

Flipkart: the Returns Report states it.
* courier return   = never delivered             -> GENERAL_RETURN (also when Flipkart ships again)
* customer return  = returned after the delivery -> REFUND, or FREE_REPLACEMENT when a replacement
                     item of the order is on its way. An exchange for another product is a
                     FREE_REPLACEMENT too (user decision, DEC-114).
The Sales Report alone proves nothing: it books a second shipment after a failed delivery and a
replacement in the same way. It does decide the quantity (DEC-120): what was invoiced was sold.

Amazon states Refund and FreeReplacement itself; it does not tell an undelivered parcel. A
replacement has its own order id there; the original order is not linked to it, so an order with
only a shipment is never decided.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

from app.modules.marketplace import flipkart_status as fs
from app.modules.marketplace.matching import drop_cancelled_refunds

REFUND = "REFUND"
FREE_REPLACEMENT = "FREE_REPLACEMENT"
GENERAL_RETURN = "GENERAL_RETURN"

# why there is no answer
NO_REPORT = "NO_REPORT"
ORDER_NOT_FOUND = "ORDER_NOT_FOUND"
ITEM_NOT_MATCHED = "ITEM_NOT_MATCHED"
NO_REFUND_YET = "NO_REFUND_YET"
WAIT_FOR_REPORT = "WAIT_FOR_REPORT"
QTY_DIFFERS = "QTY_DIFFERS"
UNCLEAR = "UNCLEAR"

Rows = list[dict[str, Any]]
Covered = Callable[[date, date], bool]  # do the imported reports cover every day of the period?


@dataclass(frozen=True, slots=True)
class Answer:
    status: str  # REFUND / FREE_REPLACEMENT / GENERAL_RETURN = proven; anything else = not decided
    text: str
    likely: str | None = None  # what it looks like while something is still missing

    @property
    def proven(self) -> bool:
        return self.status in (REFUND, FREE_REPLACEMENT, GENERAL_RETURN)


def _day(d: date) -> str:
    return f"{d.day} {d:%b %Y}"


def answer(
    *,
    platform: str,
    platform_has_report: bool,
    product_id: UUID | None,
    qty: int,
    rows: Rows,
    orders: Rows,
    returns: Rows,
    others: int = 0,
    others_open: int = 0,
) -> Answer:
    """`rows`: every tax report row of the order (repository.order_rows); `orders`, `returns`: its
    items in the Orders Report and the Returns Report (repository.status_rows).
    DEC-119, pieces of the same item in other packets of the order: `others` = all of them,
    `others_open` = those that a refund of the report can still belong to."""
    if not platform_has_report:
        return Answer(NO_REPORT, "No report exists for this platform")
    known = [*rows, *orders]
    if not known:
        return Answer(ORDER_NOT_FOUND, "The order is not in the imported reports")

    def mine(source: Rows) -> Rows:
        return [r for r in source if product_id is not None and r["product_id"] == product_id]

    if not mine(known):
        return Answer(ITEM_NOT_MATCHED, "The order is there, but not with this product")
    if platform == "AMAZON":
        return _amazon(mine(rows), qty, others, others_open)
    return _flipkart(mine(rows), mine(orders), mine(returns), qty, others)


def free_item(main: Answer, qty: int, pieces: int) -> Answer:
    """DEC-117: the free piece of a set came with the main product and has the same answer."""
    if qty > pieces:
        return Answer(
            QTY_DIFFERS, f"The set holds {pieces} free, {qty} recorded at the gate", main.likely
        )
    return main


def _amazon(mine: Rows, qty: int, others: int, others_open: int) -> Answer:
    refunds = [
        r
        for r in drop_cancelled_refunds(mine)
        if r["event_type"] == "REFUND" and r["pieces"] > r["used"]
    ]
    free = [r for r in mine if r["event_type"] == "FREE_REPLACEMENT"]
    if free and refunds:
        return Answer(UNCLEAR, "The report shows a refund and a free replacement")
    if free:
        if sum(r["pieces"] for r in free) != qty + others:
            return Answer(QTY_DIFFERS, "The report shows another quantity", FREE_REPLACEMENT)
        return Answer(FREE_REPLACEMENT, "Amazon report: this order is a free replacement")
    if not refunds:
        return Answer(NO_REFUND_YET, "Sold, but the report shows no refund")
    if sum(r["pieces"] - r["used"] for r in refunds) != qty + others_open:
        return Answer(QTY_DIFFERS, "The report shows another quantity", REFUND)
    last = max(r["event_date"] for r in refunds)
    return Answer(REFUND, f"Amazon report: refund on {_day(last)}")


def _category(r: dict[str, Any]) -> str | None:
    if r["return_type"] == fs.COURIER:
        return GENERAL_RETURN
    if r["return_result"] == fs.REFUND:
        return REFUND
    if r["return_result"] in (fs.REPLACE, fs.EXCHANGE) and r["replacement_sent"]:
        return FREE_REPLACEMENT
    return None


def _returned(r: dict[str, Any], sold: Rows, orders: Rows) -> tuple[int, int]:
    """DEC-120: pieces of a return, and how many the Orders Report claims. That report sometimes
    says more than Flipkart invoiced; the invoice counts. Only when the return is the whole order
    item: of a part return nobody can say which pieces were not invoiced."""
    claimed = int(r["pieces"])
    ordered = sum(o["pieces"] for o in orders if o["item_ref"] == r["item_ref"])
    invoiced = sum(
        s["pieces"] for s in sold if s["event_type"] == "SALE" and s["item_ref"] == r["item_ref"]
    )
    if 0 < invoiced < claimed == ordered:
        return invoiced, claimed
    return claimed, claimed


def _flipkart(sold: Rows, orders: Rows, returns: Rows, qty: int, others: int) -> Answer:
    found = [r for r in returns if r["return_status"] != fs.CANCELLED]
    if not found:
        back = [r for r in drop_cancelled_refunds(sold) if r["event_type"] == "REFUND"]
        if back:
            on = _day(max(r["event_date"] for r in back))
            return Answer(WAIT_FOR_REPORT, f"Returned on {on}. Import the Flipkart Returns Report")
        return Answer(NO_REFUND_YET, "Sold, but no return is reported yet")
    kinds = {_category(r) for r in found}
    if None in kinds:
        return Answer(UNCLEAR, "A replacement was agreed, but none was sent; check the portal")
    if len(kinds) > 1:
        return Answer(UNCLEAR, "Flipkart shows several returns of this product; check the portal")
    kind = kinds.pop()
    done = [r for r in found if r["return_status"] == fs.COMPLETED]
    if not done:
        return Answer(WAIT_FOR_REPORT, "Flipkart has not marked it as returned to us yet", kind)
    if any(r["pieces"] is None for r in done):
        return Answer(WAIT_FOR_REPORT, "Import the Flipkart Orders Report for the quantity", kind)
    counts = [_returned(r, sold, orders) for r in done]
    pieces = [n for n, _ in counts]
    # Two shipments that came back on different days are two parcels; each may be this one.
    apart = len({r["completed_on"] for r in done}) == len(done)
    total = qty + others
    if total != sum(pieces) and not (apart and qty in pieces and total < sum(pieces)):
        text = f"Flipkart: {sum(pieces)} returned, {total} recorded at the gate"
        if total < sum(pieces):
            text += "; another packet may still come"
        return Answer(QTY_DIFFERS, text, kind)
    last = max(r["completed_on"] or r["approved_on"] for r in done)
    what = {
        GENERAL_RETURN: "not delivered, came back",
        REFUND: "returned by the customer, refund,",
        FREE_REPLACEMENT: "returned by the customer, replacement sent,",
    }[str(kind)]
    text = f"Flipkart report: {what} on {_day(last)}"
    if (claimed := sum(n for _, n in counts)) != sum(pieces):
        text += f" ({sum(pieces)} invoiced; the Orders Report says {claimed})"
    return Answer(str(kind), text)


def coverage(periods: list[tuple[date, date]]) -> Covered:
    """`periods`: first and last day of each imported report."""

    def covered(start: date, end: date) -> bool:
        day = start
        for first, last in sorted(periods):
            if first <= day <= last:
                day = last + timedelta(days=1)
            if day > end:
                return True
        return day > end

    return covered
