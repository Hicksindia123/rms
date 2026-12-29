"""DEC-108: Refund / Free Replacement from the reports, only when they prove it."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

import pytest

from app.modules.marketplace import matching as m
from app.modules.marketplace import report_answer as ra

P = uuid.UUID(int=1)
GATE = date(2026, 12, 15)


def row(event: str, item: str, ordered: date, on: date, **over: Any) -> dict[str, Any]:
    return {
        "id": uuid.uuid4(),
        "marketplace": "FLIPKART",
        "event_type": event,
        "item_ref": item,
        "listing_id": "L",
        "sku": "S",
        "qty": 1,
        "pieces": 1,
        "used": 0,
        "product_id": P,
        "order_date": ordered,
        "event_date": on,
        **over,
    }


def d(day: int) -> date:
    return date(2026, 12, day)


SOLD = row("SALE", "100", d(1), d(2))
BACK = row("REFUND", "100", d(1), d(8))
SENT = row("SALE", "101", d(8), d(9))  # new item, ordered on the day of the return


def ask(
    rows: list[dict[str, Any]], until: date = date(2026, 12, 31), qty: int = 1, **over: Any
) -> ra.Answer:
    base: dict[str, Any] = {
        "platform_has_report": True,
        "product_id": P,
        "qty": qty,
        "entry_date": GATE,
        "rows": rows,
        "covered": ra.coverage([(d(1), until)]),
        "wait_days": 10,
    }
    return ra.answer(**{**base, **over})


def test_refund_only_after_the_waiting_days() -> None:
    early = ask([SOLD, BACK], d(17))
    assert (early.status, early.likely, early.proven) == (ra.WAIT_FOR_REPORT, "REFUND", False)
    assert "18 Dec 2026" in early.text
    assert ask([SOLD, BACK], d(18)).status == ra.REFUND


def test_replacement_needs_the_reports_up_to_the_gate_entry() -> None:
    early = ask([SOLD, BACK, SENT], d(14))
    assert (early.status, early.likely) == (ra.WAIT_FOR_REPORT, "FREE_REPLACEMENT")
    assert ask([SOLD, BACK, SENT], d(15)).status == ra.FREE_REPLACEMENT


@pytest.mark.parametrize(
    ("rows", "status"),
    [
        ([], ra.ORDER_NOT_FOUND),
        ([SOLD], ra.NO_REFUND_YET),
        ([SOLD, BACK, row("REFUND_CANCELLED", "100", d(1), d(9))], ra.NO_REFUND_YET),
        ([SOLD, BACK, SENT, row("REFUND", "101", d(8), d(14))], ra.UNCLEAR),
        # sent again, but not on the day of the return
        ([SOLD, BACK, row("SALE", "101", d(10), d(11))], ra.UNCLEAR),
        # the replacement was cancelled, so it is no replacement: a person looks
        ([SOLD, BACK, SENT, row("CANCELLATION", "101", d(8), d(9))], ra.UNCLEAR),
        # another product of the order is no replacement
        ([SOLD, BACK, {**SENT, "sku": "X", "product_id": uuid.UUID(int=2)}], ra.REFUND),
        ([{**SOLD, "product_id": None}, {**BACK, "product_id": None}], ra.ITEM_NOT_MATCHED),
    ],
)
def test_unclear_cases_stay_open(rows: list[dict[str, Any]], status: str) -> None:
    assert ask(rows).status == status


def test_quantity_platform_and_unknown_product() -> None:
    assert ask([SOLD, BACK], qty=2).status == ra.QTY_DIFFERS
    assert ask([SOLD, BACK], platform_has_report=False).status == ra.NO_REPORT
    assert ask([SOLD, BACK], product_id=None).status == ra.ITEM_NOT_MATCHED


def test_amazon_states_the_answer_itself() -> None:
    def az(event: str) -> dict[str, Any]:
        return row(event, "9", d(1), d(8), marketplace="AMAZON")

    assert ask([az("SALE"), az("REFUND")], d(8)).status == ra.REFUND
    assert ask([az("FREE_REPLACEMENT")], d(8)).status == ra.FREE_REPLACEMENT
    assert ask([az("SALE")]).status == ra.NO_REFUND_YET
    assert ask([az("REFUND"), az("FREE_REPLACEMENT")]).status == ra.UNCLEAR


def test_a_gap_between_two_reports_is_not_covered() -> None:
    gap = ra.coverage([(d(1), d(10)), (d(12), d(31))])
    assert not gap(d(8), d(18))
    joined = ra.coverage([(d(11), d(31)), (d(1), d(10))])
    assert joined(d(8), d(18)) and not joined(d(8), date(2027, 1, 1))


def test_a_replaced_return_gives_no_credit_note() -> None:
    def match(rows: list[dict[str, Any]]) -> str:
        money = dict.fromkeys(m.AMOUNTS, 0) | {"gst_pct": 0}
        return m.match_item(
            platform_has_report=True,
            product_id=P,
            qty=1,
            rows=[r | money for r in rows],
            choice=None,
        ).status

    assert match([SOLD, BACK]) == m.MATCHED
    assert match([SOLD, BACK, SENT]) == m.REPLACEMENT_SENT
    # the replacement came back too and was refunded: exactly that refund counts
    assert match([SOLD, BACK, SENT, row("REFUND", "101", d(8), d(14))]) == m.MATCHED
