"""DEC-108: what the imported marketplace reports say about a returned order (pure functions).

The answer is Refund or Free Replacement only when the reports prove it; every other case names what
is missing and stays with the E-Commerce Executive, because a recorded answer can never be changed.

Flipkart has no "replacement" value. It books the returned item as Return and sends the replacement
under the SAME order id as a new Order Item ID of the same listing whose Order Date is the day of
that return (871 of the 888 such orders in the reports of April 2025 to December 2026). The sale row
of the replacement followed the return by 0 to 10 days, so a return counts as a refund only when the
reports cover `wait_days` after it.

Amazon states Refund and FreeReplacement itself. A replacement has its own order id there; the
original order is not linked to it, so an order with only a shipment is never decided.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

from app.modules.marketplace.matching import drop_cancelled_refunds, replacements

REFUND = "REFUND"
FREE_REPLACEMENT = "FREE_REPLACEMENT"

# why there is no answer
NO_REPORT = "NO_REPORT"
ORDER_NOT_FOUND = "ORDER_NOT_FOUND"
ITEM_NOT_MATCHED = "ITEM_NOT_MATCHED"
NO_REFUND_YET = "NO_REFUND_YET"
WAIT_FOR_REPORT = "WAIT_FOR_REPORT"
QTY_DIFFERS = "QTY_DIFFERS"
UNCLEAR = "UNCLEAR"

Covered = Callable[[date, date], bool]  # do the imported reports cover every day of the period?


@dataclass(frozen=True, slots=True)
class Answer:
    status: str  # REFUND / FREE_REPLACEMENT = proven; anything else = not decided
    text: str
    likely: str | None = None  # what it looks like while a report is still missing

    @property
    def proven(self) -> bool:
        return self.status in (REFUND, FREE_REPLACEMENT)


def _day(d: date) -> str:
    return f"{d.day} {d:%b %Y}"


def answer(
    *,
    platform_has_report: bool,
    product_id: UUID | None,
    qty: int,
    entry_date: date,
    rows: list[dict[str, Any]],
    covered: Covered,
    wait_days: int,
) -> Answer:
    """`rows`: every row of the order (repository.order_rows)."""
    if not platform_has_report:
        return Answer(NO_REPORT, "No report exists for this platform")
    if not rows:
        return Answer(ORDER_NOT_FOUND, "The order is not in the imported reports")
    mine = [r for r in rows if product_id is not None and r["product_id"] == product_id]
    if not mine:
        return Answer(ITEM_NOT_MATCHED, "The order is there, but not with this product")
    refunds = [
        r
        for r in drop_cancelled_refunds(mine)
        if r["event_type"] == "REFUND" and r["pieces"] > r["used"]
    ]
    pieces = sum(r["pieces"] - r["used"] for r in refunds)

    if mine[0]["marketplace"] == "AMAZON":
        free = [r for r in mine if r["event_type"] == "FREE_REPLACEMENT"]
        if free and refunds:
            return Answer(UNCLEAR, "The report shows a refund and a free replacement")
        if free:
            if sum(r["pieces"] for r in free) != qty:
                return Answer(QTY_DIFFERS, "The report shows another quantity", FREE_REPLACEMENT)
            return Answer(FREE_REPLACEMENT, "Amazon report: this order is a free replacement")
        if not refunds:
            return Answer(NO_REFUND_YET, "Sold, but the report shows no refund")
        if pieces != qty:
            return Answer(QTY_DIFFERS, "The report shows another quantity", REFUND)
        return Answer(
            REFUND, f"Amazon report: refund on {_day(max(r['event_date'] for r in refunds))}"
        )

    if not refunds:
        return Answer(NO_REFUND_YET, "Sold, but the report shows no return")
    sent = replacements(mine)
    replaced = [r for r in refunds if r["id"] in sent]
    last = max(r["event_date"] for r in refunds)
    if replaced:
        if len(replaced) != len(refunds):
            return Answer(
                UNCLEAR, "A replacement was sent, and there is another return for the product"
            )
        if pieces != qty:
            return Answer(QTY_DIFFERS, "The report shows another quantity", FREE_REPLACEMENT)
        # The parcel could be the replacement coming back: its return must be visible if it exists.
        if not covered(last, entry_date):
            return Answer(
                WAIT_FOR_REPORT,
                f"A replacement was sent for the return of {_day(last)}. "
                f"Import the reports up to {_day(entry_date)}",
                FREE_REPLACEMENT,
            )
        return Answer(
            FREE_REPLACEMENT, f"Flipkart report: returned on {_day(last)}, replacement sent"
        )
    # The same product was ordered again under this order id, but not on the day of the return.
    if any(
        r["event_type"] == "SALE"
        and r["order_date"] is not None
        and all(f["order_date"] is not None and r["order_date"] > f["order_date"] for f in refunds)
        for r in mine
    ):
        return Answer(UNCLEAR, "The product was sent again under this order; check the portal")
    if pieces != qty:
        return Answer(QTY_DIFFERS, "The report shows another quantity", REFUND)
    until = last + timedelta(days=wait_days)
    if not covered(last, until):
        return Answer(
            WAIT_FOR_REPORT,
            f"Returned on {_day(last)}; a replacement could still follow. "
            f"Import the reports up to {_day(until)}",
            REFUND,
        )
    return Answer(
        REFUND,
        f"Flipkart report: returned on {_day(last)}, no replacement up to {_day(until)}",
    )


def coverage(periods: list[tuple[date, date]]) -> Covered:
    """`periods`: first and last event date of each imported report."""

    def covered(start: date, end: date) -> bool:
        day = start
        for first, last in sorted(periods):
            if first <= day <= last:
                day = last + timedelta(days=1)
            if day > end:
                return True
        return day > end

    return covered
