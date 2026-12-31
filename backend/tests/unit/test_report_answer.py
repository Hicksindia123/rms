"""DEC-108, DEC-113: the portal answer from the reports, only when they prove it."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

import pytest

from app.modules.marketplace import matching as m
from app.modules.marketplace import report_answer as ra

P = uuid.UUID(int=1)


def d(day: int) -> date:
    return date(2026, 12, day)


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


def back(kind: str = "COURIER", result: str = "REFUND", **over: Any) -> dict[str, Any]:
    return {
        "item_ref": "100",
        "return_type": kind,
        "return_result": result,
        "return_status": "COMPLETED",
        "approved_on": d(7),
        "completed_on": d(9),
        "product_id": P,
        "pieces": 1,
        "replacement_sent": False,
        **over,
    }


SOLD = row("SALE", "100", d(1), d(2))
BACK = row("REFUND", "100", d(1), d(8))
SENT = row("SALE", "101", d(8), d(9))  # new item, ordered on the day of the return


def ask(
    rows: list[dict[str, Any]],
    returns: list[dict[str, Any]] | None = None,
    qty: int = 1,
    **over: Any,
) -> ra.Answer:
    base: dict[str, Any] = {
        "platform": "FLIPKART",
        "platform_has_report": True,
        "product_id": P,
        "qty": qty,
        "rows": rows,
        "orders": [],
        "returns": returns or [],
    }
    return ra.answer(**{**base, **over})


@pytest.mark.parametrize(
    ("record", "status"),
    [
        (back(), ra.GENERAL_RETURN),
        # sent again after the failed delivery: still a parcel that was never delivered
        (back("COURIER", "RESHIP", replacement_sent=True), ra.GENERAL_RETURN),
        (back("CUSTOMER", "REFUND"), ra.REFUND),
        (back("CUSTOMER", "REPLACE", replacement_sent=True), ra.FREE_REPLACEMENT),
        (back("CUSTOMER", "REPLACE"), ra.UNCLEAR),  # agreed, but nothing was sent
        (back("CUSTOMER", "EXCHANGE", replacement_sent=True), ra.FREE_REPLACEMENT),  # DEC-114
        (back("CUSTOMER", "EXCHANGE"), ra.UNCLEAR),
        (back(return_status="OPEN", completed_on=None), ra.WAIT_FOR_REPORT),
        (back(return_status="CANCELLED"), ra.NO_REFUND_YET),
        (back(pieces=None), ra.WAIT_FOR_REPORT),  # the Orders Report tells the quantity
    ],
)
def test_the_returns_report_decides(record: dict[str, Any], status: str) -> None:
    got = ask([SOLD], [record])
    assert got.status == status
    assert got.proven == (status in ("GENERAL_RETURN", "REFUND", "FREE_REPLACEMENT"))


def test_the_sales_report_alone_never_decides() -> None:
    """A second shipment after a failed delivery looks exactly like a replacement there."""
    for rows in ([SOLD, BACK], [SOLD, BACK, SENT]):
        got = ask(rows)
        assert got.status == ra.WAIT_FOR_REPORT and "Returns Report" in got.text
    assert ask([SOLD]).status == ra.NO_REFUND_YET
    assert ask([]).status == ra.ORDER_NOT_FOUND


def test_the_orders_report_alone_makes_the_order_known() -> None:
    assert ask([], [back()], orders=[SOLD]).status == ra.GENERAL_RETURN
    assert ask([], [back()], orders=[{**SOLD, "product_id": None}]).status == ra.ITEM_NOT_MATCHED


def test_several_returns_of_one_product() -> None:
    other = back("CUSTOMER", "REFUND", completed_on=d(20))
    assert ask([SOLD], [back(), other]).status == ra.UNCLEAR
    assert ask([SOLD], [back(), back()], qty=2).status == ra.GENERAL_RETURN
    # two pieces came back on the same day, one is recorded
    assert ask([SOLD], [back(), back()]).status == ra.QTY_DIFFERS
    # shipped twice and never delivered: two parcels on two days
    assert ask([SOLD], [back(), back(completed_on=d(20))]).status == ra.GENERAL_RETURN


def test_quantity_platform_and_unknown_product() -> None:
    assert ask([SOLD], [back()], qty=2).status == ra.QTY_DIFFERS
    assert ask([SOLD], [back()], platform_has_report=False).status == ra.NO_REPORT
    assert ask([SOLD], [back()], product_id=None).status == ra.ITEM_NOT_MATCHED


def test_amazon_states_the_answer_itself() -> None:
    def az(event: str) -> dict[str, Any]:
        return row(event, "9", d(1), d(8), marketplace="AMAZON")

    def said(*events: str, qty: int = 1) -> str:
        return ask([az(e) for e in events], qty=qty, platform="AMAZON").status

    assert said("SALE", "REFUND") == ra.REFUND
    assert said("FREE_REPLACEMENT") == ra.FREE_REPLACEMENT
    assert said("SALE") == ra.NO_REFUND_YET
    assert said("REFUND", "FREE_REPLACEMENT") == ra.UNCLEAR
    assert said("REFUND", qty=2) == ra.QTY_DIFFERS


def test_a_gap_between_two_reports_is_not_covered() -> None:
    gap = ra.coverage([(d(1), d(10)), (d(12), d(31))])
    assert not gap(d(8), d(18))
    joined = ra.coverage([(d(11), d(31)), (d(1), d(10))])
    assert joined(d(8), d(18)) and not joined(d(8), date(2027, 1, 1))


def test_a_replaced_return_gives_no_credit_note() -> None:
    def match(rows: list[dict[str, Any]], **over: Any) -> str:
        money = dict.fromkeys(m.AMOUNTS, 0) | {"gst_pct": 0}
        return m.match_item(
            platform_has_report=True,
            product_id=P,
            qty=1,
            rows=[r | money for r in rows],
            choice=None,
            **over,
        ).status

    assert match([SOLD, BACK]) == m.MATCHED
    assert match([SOLD, BACK, SENT]) == m.REPLACEMENT_SENT
    # the replacement came back too and was refunded: exactly that refund counts
    assert match([SOLD, BACK, SENT, row("REFUND", "101", d(8), d(14))]) == m.MATCHED
    # a General Return: the second shipment is a new sale, the first one is credited
    assert match([SOLD, BACK, SENT], shipped_again=True) == m.MATCHED


def test_the_invoiced_quantity_counts() -> None:
    """DEC-120: the Orders Report says 2, Flipkart invoiced 1 and 1 came back."""
    two = {**SOLD, "qty": 2, "pieces": 2}
    got = ask([SOLD, BACK], [back(pieces=2)], orders=[two])
    assert got.status == ra.GENERAL_RETURN
    assert "1 invoiced; the Orders Report says 2" in got.text
    # more at the gate than invoiced stays open
    assert ask([SOLD], [back(pieces=2)], qty=2, orders=[two]).status == ra.QTY_DIFFERS
    # both invoiced, not in the Sales Report yet, or invoiced under another item: 2 are expected
    for rows in ([two], [], [{**SOLD, "item_ref": "999"}]):
        assert ask(rows, [back(pieces=2)], orders=[two]).status == ra.QTY_DIFFERS
        assert ask(rows, [back(pieces=2)], qty=2, orders=[two]).proven
    # 2 of 3 came back: the reports do not tell which piece was not invoiced
    three = {**SOLD, "qty": 3, "pieces": 3}
    assert ask([SOLD], [back(pieces=2)], orders=[three]).status == ra.QTY_DIFFERS


def test_packets_of_one_item_are_counted_together() -> None:
    """DEC-119: `others` = pieces of the same item in other packets of the order."""
    two = [back("CUSTOMER", "REFUND", pieces=2)]
    waiting = ask([SOLD], two)
    assert waiting.status == ra.QTY_DIFFERS and "another packet may still come" in waiting.text
    assert ask([SOLD], two, others=1).status == ra.REFUND
    # Flipkart confirmed one piece so far: it cannot prove two entries
    one = [back("CUSTOMER", "REFUND")]
    assert ask([SOLD], one, others=1).status == ra.QTY_DIFFERS
    assert ask([SOLD], [*one, *one], others=1).status == ra.REFUND

    def az(event: str, **over: Any) -> dict[str, Any]:
        return row(event, "9", d(1), d(8), marketplace="AMAZON", pieces=2, **over)

    def amazon(rows: list[dict[str, Any]], **over: Any) -> str:
        return ask(rows, platform="AMAZON", **over).status

    assert amazon([az("REFUND")]) == ra.QTY_DIFFERS
    assert amazon([az("REFUND")], others=1, others_open=1) == ra.REFUND
    # the other packet is credited already: its piece is used up
    assert amazon([az("REFUND", used=1)], others=1, others_open=0) == ra.REFUND
    assert amazon([az("FREE_REPLACEMENT")], others=1, others_open=0) == ra.FREE_REPLACEMENT
