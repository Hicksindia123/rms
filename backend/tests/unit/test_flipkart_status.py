"""DEC-113: Flipkart's Orders Report and Returns Report. Every row is invented."""

from __future__ import annotations

import io
from datetime import date
from typing import Any

import pytest
from openpyxl import Workbook

from app.modules.marketplace import flipkart_status as fs
from app.modules.marketplace.adapters import ReportError, parse
from tests.unit.test_marketplace_adapters import shrink_dimension

ORDER_HEAD = [
    "order_item_id", "order_id", "fulfilment_source", "order_date", "order_item_status", "sku",
    "fsn", "product_title", "quantity", "dispatched_date", "order_delivery_date", "return_id",
]  # fmt: skip
RETURN_HEAD = [
    "return_id", "order_item_id", "return_approval_date", "return_status", "return_reason",
    "return_type", "return_result", "sku", "product_title", "return_completion_date",
]  # fmt: skip


def order(item: str, order_id: str, on: str, **over: Any) -> dict[str, str]:
    return {
        "order_item_id": f"OI:{item}",
        "order_id": order_id,
        "fulfilment_source": "x",
        "order_date": f"{on} 10:07:43",
        "order_item_status": "DELIVERED",
        "sku": '"""SKU:zqx 777_spy"""',
        "fsn": "FSNTEST0000001",
        "product_title": "Hicks Test Device",
        "quantity": "1",
        "dispatched_date": f"{on} 18:00:00",
        "order_delivery_date": "",
        "return_id": "",
        **over,
    }


def ret(ref: str, item: str, on: str, **over: Any) -> dict[str, str]:
    return {
        "return_id": f"RI:{ref}",
        "order_item_id": f"OI:{item}",
        "return_approval_date": f"{on} 00:00:00.0",
        "return_status": "completed",
        "return_reason": "ORDER_CANCELLED",
        "return_type": "courier_return",
        "return_result": "Refund",
        "sku": "SKU:zqx 777_spy",
        "product_title": "Hicks Test Device",
        "return_completion_date": "",
        **over,
    }


def status_file(rows: list[dict[str, str]], sheet: str) -> bytes:
    book = Workbook()
    book.active.title = "Help"  # type: ignore[union-attr]
    ws = book.create_sheet(sheet)
    head = ORDER_HEAD if sheet == "Orders" else RETURN_HEAD
    ws.append(head)
    for r in rows:
        ws.append([r[c] for c in head])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def read(rows: list[dict[str, str]], sheet: str) -> fs.StatusReport:
    got = parse("FLIPKART", status_file(rows, sheet))
    assert isinstance(got, fs.StatusReport)
    return got


OD = "OD977000000000000010"


def test_an_order_item_is_read_and_its_lines_are_merged() -> None:
    got = read(
        [
            order("9770000001", OD, "2026-11-02", order_item_status="CANCELLED"),
            order("9770000001", OD, "2026-11-02", quantity="2", return_id="R:5550000001"),
            order("9770000002", OD, "2026-11-03", order_item_status="CANCELLED"),
        ],
        "Orders",
    )
    assert (got.kind, got.total, got.repeated) == (fs.ORDERS, 3, 1)
    first, second = got.records
    assert (first["qty"], first["item_status"]) == (2, "DELIVERED")
    assert first["return_qty"] == {"5550000001": 2}
    assert (first["sku"], first["order_date"]) == ("zqx 777_spy", date(2026, 11, 2))
    assert (second["qty"], second["item_status"]) == (0, "CANCELLED")


@pytest.mark.parametrize(
    ("printed", "expected"),
    [
        ("28/11/2026", date(2026, 11, 28)),
        ("28/12/2027", date(2026, 12, 28)),  # Flipkart's wrong year
        ("05/01/2027", date(2027, 1, 5)),  # a real new year
        ("", None),
    ],
)
def test_the_completion_date_and_its_wrong_year(printed: str, expected: date | None) -> None:
    rows = [ret("5550000001", "9770000001", "2026-11-16", return_completion_date=printed)]
    assert read(rows, "Returns").records[0]["completed_on"] == expected


def test_a_row_that_cannot_be_used_is_reported() -> None:
    got = read(
        [
            ret("5550000001", "9770000001", "2026-11-16", return_type="customer_return"),
            ret("5550000002", "9770000002", "2026-11-16", return_result="Gift"),
            ret("5550000003", "", "2026-11-16"),
        ],
        "Returns",
    )
    assert [r["return_type"] for r in got.records] == ["CUSTOMER"]
    assert got.failed[0].reason == "Unknown return_result 'Gift'"
    assert len(got.failed) == 2 and got.total == 3


def test_a_wrong_declared_size_and_missing_columns() -> None:
    content = status_file([order("9770000001", OD, "2026-11-02")], "Orders")
    assert parse("FLIPKART", shrink_dimension(content)).total == 1
    book = Workbook()
    book.active.title = "Orders"  # type: ignore[union-attr]
    book.active.append(["order_id"])  # type: ignore[union-attr]
    out = io.BytesIO()
    book.save(out)
    with pytest.raises(ReportError, match="missing column"):
        parse("FLIPKART", out.getvalue())
    with pytest.raises(ReportError, match="no data rows"):
        read([], "Returns")


def test_an_older_file_never_moves_a_record_back() -> None:
    done, still_open = {"return_status": "COMPLETED"}, {"return_status": "OPEN"}
    assert fs.is_newer(fs.RETURNS, still_open, done)
    assert not fs.is_newer(fs.RETURNS, done, still_open)
    sent, delivered = {"item_status": "READY_TO_SHIP"}, {"item_status": "DELIVERED"}
    assert fs.is_newer(fs.ORDERS, sent, delivered) and not fs.is_newer(fs.ORDERS, delivered, sent)
