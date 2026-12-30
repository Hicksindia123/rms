"""DEC-112: rules of the gate entry check (pure functions, invented orders)."""

from __future__ import annotations

from datetime import date
from typing import Any
from uuid import UUID, uuid4

import pytest

from app.modules.marketplace import entry_check as ec

FORMATS = {"FLIPKART": r"^OD[0-9]{18}$", "AMAZON": r"^[0-9]{3}-[0-9]{7}-[0-9]{7}$"}
LABELS = {"FLIPKART": "Flipkart", "AMAZON": "Amazon", "WEBSITE": "Website"}
GOOD = "OD123456789012345678"
P, OTHER = uuid4(), uuid4()


def _row(product: UUID | None = P, **over: Any) -> dict[str, Any]:
    return {
        "product_id": product,
        "product_text": "ITM - Report product",
        "product_title": "Listing title",
        "sku": "S",
        "event_type": "SALE",
        "pieces": 1 if product else None,
        "order_date": date(2026, 12, 1),
        **over,
    }


def _check(order_id: str = GOOD, platform: str = "FLIPKART", **over: Any) -> list[str]:
    args: dict[str, Any] = {
        "entry_date": date(2026, 12, 28),
        "items": [{"product_id": P, "product_text": "Mine", "qty": 1}],
        "found": ec.Lookup(),
        "has_report": True,
    } | over
    found = ec.check(
        platform_code=platform, order_id=order_id, formats=FORMATS, labels=LABELS, **args
    )
    return [f.code for f in found]


@pytest.mark.parametrize(
    "typed",
    [
        "OD1234567890123456788",  # one too many
        "OD12345678901234567",  # one missing
        "OD123456789012345679",  # one wrong
        "OD123456789012345687",  # two swapped
        "od123456789012345678",  # small letters
        "D123456789012345678",  # letter missing is not a digit mistake
    ],
)
def test_one_typing_mistake_reaches_the_real_order(typed: str) -> None:
    assert (GOOD in ec.variants(typed)) is (typed[0] != "D")
    assert typed not in ec.variants(typed)


def test_an_entry_that_fits_the_report_has_no_finding() -> None:
    assert _check(found=ec.Lookup(rows=[_row()])) == []


def test_wrong_order_numbers() -> None:
    amazon = "406-1234567-1234567"
    assert _check(amazon) == [ec.WRONG_PLATFORM]
    assert _check(GOOD, "AMAZON") == [ec.WRONG_PLATFORM]
    assert _check(GOOD, "WEBSITE", has_report=False) == [ec.WRONG_PLATFORM]
    assert _check(found=ec.Lookup(elsewhere="AMAZON")) == [ec.WRONG_PLATFORM]
    assert _check("OD12") == [ec.WRONG_ORDER_ID]
    similar = [{"order_id": GOOD, "product_title": ""}]
    assert _check("OD1234567890123456788", found=ec.Lookup(similar=similar)) == [ec.WRONG_ORDER_ID]
    due = ec.Lookup(ordered_on=date(2026, 12, 4), due=True)
    assert _check(found=due) == [ec.ORDER_MISSING]


def test_what_the_reports_cannot_tell_is_not_a_problem() -> None:
    assert _check(found=ec.Lookup(ordered_on=date(2026, 12, 12))) == [ec.NOT_IN_REPORT]
    assert _check("406-1234567-1234567", "AMAZON", has_report=False) == [ec.NO_REPORT]
    assert _check("WEB-1", "WEBSITE", has_report=False) == [ec.NO_REPORT]
    assert _check(found=ec.Lookup(rows=[_row(None)])) == [ec.LISTING_NOT_MATCHED]
    for code in (ec.NOT_IN_REPORT, ec.NO_REPORT, ec.LISTING_NOT_MATCHED):
        assert not ec.Finding(code, "").problem
    assert ec.Finding(ec.WRONG_PRODUCT, "").problem


def test_product_quantity_and_date() -> None:
    assert _check(found=ec.Lookup(rows=[_row(OTHER)])) == [ec.WRONG_PRODUCT]
    two = [{"product_id": P, "product_text": "Mine", "qty": 2}]
    assert _check(items=two, found=ec.Lookup(rows=[_row()])) == [ec.MORE_THAN_SOLD]
    # DEC-119: the packets of one item count together
    packet = {**two[0], "qty": 1, "other_packets": [{"return_no": "ECR/1", "qty": 1}]}
    assert _check(items=[packet], found=ec.Lookup(rows=[_row()])) == [ec.MORE_THAN_SOLD]
    assert _check(items=[packet], found=ec.Lookup(rows=[_row(), _row()])) == []
    # a replacement was sent as well: both pieces can come back
    assert _check(items=two, found=ec.Lookup(rows=[_row(), _row()])) == []
    # a return row alone (the sale is in an older report) proves no quantity
    assert _check(items=two, found=ec.Lookup(rows=[_row(event_type="REFUND")])) == []
    early = date(2026, 11, 30)
    assert _check(entry_date=early, found=ec.Lookup(rows=[_row()])) == [ec.BEFORE_ORDER]


def test_a_different_product_is_not_compared() -> None:
    item = [{"product_id": None, "product_text": "Glasses", "qty": 5}]
    assert _check(items=item, found=ec.Lookup(rows=[_row()])) == []
