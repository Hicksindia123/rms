"""DEC-104: marketplace adapters and matching rules (pure functions, invented rows)."""

from __future__ import annotations

import io
import uuid
import zipfile
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from openpyxl import Workbook

from app.modules.marketplace import matching as m
from app.modules.marketplace.adapters import (
    AMAZON_COLUMNS,
    FLIPKART_COLUMNS,
    ReportError,
    amazon_row,
    flipkart_row,
    parse_amazon,
    parse_flipkart,
    same_source,
)

F_TAXABLE = "Taxable Value (Final Invoice Amount -Taxes)"


def fk(**over: str) -> dict[str, str]:
    """A Flipkart sale: 2 pieces, 200 + 12% IGST."""
    row = dict.fromkeys(FLIPKART_COLUMNS, "")
    row |= {
        "Order ID": "OD111111111111111111",
        "Order Item ID": "11111111111111111",
        "Product Title/Description": '"""Digital Thermometer"""',
        "FSN": '"""THMFSN0000000001"""',
        "SKU": '"""SKU:DMT-102"""',
        "Event Type": "Sale",
        "Event Sub Type": "Sale",
        "Order Date": "2026-10-01 10:00:00",
        "Item Quantity": "2.0",
        "Price before discount": "260.0",
        "Total Discount": "-36.0",
        "Seller Share": "-26.0",
        "Bank Offer Share": "-10.0",
        F_TAXABLE: "200.0",
        "IGST Rate": "12.0",
        "IGST Amount": "24.0",
        "Buyer Invoice ID": "INV1",
        "Buyer Invoice Date": "2026-10-02 00:00:00.0",
        "Buyer Invoice Amount": "224.0",
        "Customer's Delivery State": "Delhi",
    }
    return {**row, **over}


def fk_return(**over: str) -> dict[str, str]:
    """Flipkart mixes signs on returns: positive prices, negative taxable value and tax."""
    base = {
        "Event Type": "Return",
        "Event Sub Type": "Return",
        F_TAXABLE: "-200.0",
        "IGST Amount": "-24.0",
        "Buyer Invoice ID": "RET1",
        "Buyer Invoice Date": "2026-10-20 00:00:00.0",
        "Buyer Invoice Amount": "-224.0",
    }
    return fk(**{**base, **over})


def flipkart_file(rows: list[dict[str, str]], sheet: str = "Sales Report") -> bytes:
    book = Workbook()
    ws = book.active
    assert ws is not None
    ws.title = sheet
    ws.append(["Seller GSTIN", *FLIPKART_COLUMNS])
    for r in rows:
        ws.append(["09SECRETGSTIN", *(r[c] for c in FLIPKART_COLUMNS)])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def shrink_dimension(content: bytes) -> bytes:
    """Flipkart's own files declare the sheet size as A1."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(content)) as src, zipfile.ZipFile(out, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "xl/worksheets/sheet1.xml":
                start = data.index(b"<dimension")
                end = data.index(b"/>", start) + 2
                data = data[:start] + b'<dimension ref="A1"/>' + data[end:]
            dst.writestr(name, data)
    return out.getvalue()


def az(**over: str) -> dict[str, str]:
    row = dict.fromkeys(AMAZON_COLUMNS, "")
    row |= {
        "Transaction Type": "Shipment",
        "Order Id": "404-1111111-1111111",
        "Shipment Item Id": "900000000001",
        "Order Date": "2026-10-01 10:00:00",
        "Quantity": "1",
        "Item Description": "Thermometer",
        "Asin": "B0TEST0001",
        "Sku": "DMT-102",
        "Invoice Number": "IN-1",
        "Invoice Date": "2026-10-02 10:00:00",
        "Invoice Amount": "210",
        "Tax Exclusive Gross": "200",
        "Total Tax Amount": "10",
        "Cgst Rate": "0.025",
        "Sgst Rate": "0.025",
        "Utgst Rate": "0",
        "Igst Rate": "0",
        "Cgst Tax": "5",
        "Sgst Tax": "5",
    }
    return {**row, **over}


def az_refund(**over: str) -> dict[str, str]:
    base = {
        "Transaction Type": "Refund",
        "Invoice Amount": "-210",
        "Tax Exclusive Gross": "-200",
        "Total Tax Amount": "-10",
        "Credit Note No": "C-1",
        "Credit Note Date": "2026-10-20 10:00:00",
    }
    return az(**{**base, **over})


def amazon_file(rows: list[dict[str, str]], *, zipped: bool = True, b2b: bool = False) -> bytes:
    head = [*AMAZON_COLUMNS, "Ship To City", *(["Customer Bill To Gstid"] if b2b else [])]
    lines = [",".join(f'"{h}"' for h in head)]
    lines += [",".join(f'"{r.get(h, "SECRET CITY")}"' for h in head) for r in rows]
    data = "\ufeff".encode() + "\r\n".join(lines).encode()
    if not zipped:
        return data
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("MTR.csv", data)
    return out.getvalue()


# --- adapters -----------------------------------------------------------------------------------
def test_flipkart_rows_become_positive_amounts_and_clean_texts() -> None:
    report = parse_flipkart(shrink_dimension(flipkart_file([fk(), fk_return()])))
    sale, refund = report.rows
    assert (sale.event_type, sale.listing_id, sale.sku) == ("SALE", "THMFSN0000000001", "DMT-102")
    assert (sale.qty, sale.gst_pct, sale.platform_discount) == (2, Decimal(12), Decimal(10))
    assert (refund.event_type, refund.taxable_value, refund.igst_amount) == (
        "REFUND",
        Decimal("200.00"),
        Decimal("24.00"),
    )
    assert refund.total_value == Decimal("224.00") and refund.flags == []
    assert (refund.marketplace_cn_no, refund.invoice_no) == ("RET1", None)
    assert "SECRET" not in str(report.rows)  # only the listed columns are read


def test_bad_rows_do_not_stop_the_file() -> None:
    report = parse_flipkart(
        flipkart_file(
            [
                fk(),
                fk(),  # the same row twice: counted once
                fk(**{"Order Item ID": "2", "Order ID": "not an id !"}),
                fk(**{"Order Item ID": "3", "Item Quantity": "1.5"}),
                fk(**{"Order Item ID": "4", F_TAXABLE: "abc"}),
                fk(**{"Order Item ID": "5", "Event Sub Type": "Something"}),
                fk(**{"Order Item ID": "6"}),
                fk(**{"Order Item ID": "6", F_TAXABLE: "190.0"}),  # twice, other values
            ]
        )
    )
    assert (report.total, len(report.rows), report.repeated, len(report.failed)) == (8, 1, 1, 6)
    assert {f.source_row for f in report.failed} == {4, 5, 6, 7, 8, 9}


def test_tax_or_total_that_does_not_fit_is_flagged() -> None:
    (row,) = parse_flipkart(flipkart_file([fk(**{"IGST Amount": "40.0"})])).rows
    assert row.flags == ["TAX_MISMATCH", "TOTAL_DIFFERS"]


@pytest.mark.parametrize(
    "content",
    [
        b"not a workbook",
        flipkart_file([fk()], sheet="Other"),
        flipkart_file([]),
        amazon_file([az()]),
    ],
)
def test_wrong_flipkart_files_are_refused(content: bytes) -> None:
    with pytest.raises(ReportError):
        parse_flipkart(content)


def test_amazon_tax_after_promotions_and_split() -> None:
    # "Cgst Tax" is before the promotional discount: 5 + 5 stays 10, "Igst Tax" 70.43 does not.
    report = parse_amazon(
        amazon_file(
            [
                az(),
                az_refund(),
                az_refund(
                    **{
                        "Shipment Item Id": "900000000002",
                        "Credit Note No": "C-2",
                        "Tax Exclusive Gross": "-1366.31",
                        "Total Tax Amount": "-68.32",
                        "Invoice Amount": "-1434.63",
                        "Cgst Rate": "0",
                        "Sgst Rate": "0",
                        "Igst Rate": "0.05",
                        "Igst Tax": "-70.43",
                    }
                ),
                az(
                    **{
                        "Transaction Type": "Cancel",
                        "Shipment Item Id": "3",
                        "Invoice Amount": "0",
                        "Tax Exclusive Gross": "0",
                        "Total Tax Amount": "0",
                    }
                ),
            ]
        )
    )
    assert report.kind == "AMAZON_MTR_B2C" and report.failed == []
    sale, refund, promo, cancel = report.rows
    assert (sale.cgst_amount, sale.sgst_amount, sale.total_value) == (5, 5, 210)
    assert (refund.marketplace_cn_no, refund.event_date) == ("C-1", date(2026, 10, 20))
    assert (promo.igst_amount, promo.total_value) == (Decimal("68.32"), Decimal("1434.63"))
    assert promo.flags == [] and cancel.event_type == "CANCELLATION"
    assert "SECRET" not in str(report.rows)


def test_amazon_file_kinds() -> None:
    assert parse_amazon(amazon_file([az()], zipped=False)).kind == "AMAZON_MTR_B2C"
    assert parse_amazon(amazon_file([az()], b2b=True)).kind == "AMAZON_MTR_B2B"
    with pytest.raises(ReportError, match="Merchant"):
        parse_amazon(b"amazon-order-id\tpurchase-date\n1\t2\n")
    with pytest.raises(ReportError, match="missing column"):
        parse_amazon(b"a,b\n1,2\n")


# --- matching -----------------------------------------------------------------------------------
P1, P2 = uuid.uuid4(), uuid.uuid4()


def tx(event: str, *, product: uuid.UUID | None = P1, pieces: int = 1, **over: Any) -> Any:
    return {
        "id": uuid.uuid4(),
        "marketplace": "FLIPKART",
        "event_type": event,
        "item_ref": "A",
        "listing_id": "L",
        "sku": "S",
        "qty": 1,
        "order_date": date(2026, 9, 20),
        "event_date": date(2026, 10, 1),
        "product_id": product,
        "pieces": pieces if product else None,
        "used": 0,
        "taxable_value": Decimal("100.00"),
        "cgst_amount": Decimal("0"),
        "sgst_amount": Decimal("0"),
        "igst_amount": Decimal("5.00"),
        "gst_pct": Decimal(5),
        **over,
    }


def match(rows: list[Any], qty: int = 1, choice: Any = None, product: Any = P1) -> m.ItemMatch:
    return m.match_item(
        platform_has_report=True, product_id=product, qty=qty, rows=rows, choice=choice
    )


def choice(*ids: uuid.UUID, **over: Any) -> dict[str, Any]:
    return {
        "transaction_ids": list(ids) or None,
        "manual_taxable": None,
        "manual_gst_pct": None,
        "is_inter_state": None,
        "reason": "checked",
        **over,
    }


@pytest.mark.parametrize(
    ("rows", "qty", "status"),
    [
        ([], 1, m.ORDER_NOT_FOUND),
        ([tx("SALE", product=None)], 1, m.ITEM_NOT_MATCHED),
        ([tx("REFUND", product=P2)], 1, m.ITEM_NOT_MATCHED),
        ([tx("SALE")], 1, m.REFUND_PENDING),
        ([tx("SALE"), tx("REFUND")], 1, m.MATCHED),
        ([tx("REFUND"), tx("REFUND", product=P2)], 1, m.MATCHED),  # multi-product order
        ([tx("REFUND"), tx("REFUND", item_ref="B")], 2, m.MATCHED),  # two partial refunds
        ([tx("REFUND"), tx("REFUND", item_ref="B")], 1, m.AMBIGUOUS),
        ([tx("REFUND", pieces=3)], 1, m.QTY_DIFFERS),
        ([tx("REFUND", pieces=3, used=2)], 1, m.MATCHED),  # the rest of an earlier return
        ([tx("REFUND", used=1), tx("SALE")], 1, m.REFUND_PENDING),  # already credited
        ([tx("CANCELLATION")], 1, m.ITEM_NOT_MATCHED),
    ],
)
def test_match_status(rows: list[Any], qty: int, status: str) -> None:
    result = match(rows, qty)
    assert result.status == status
    assert sum(u.pieces for u in result.uses) == (qty if status == m.MATCHED else 0)


def test_a_refund_taken_back_gives_no_credit() -> None:
    refund = tx("REFUND")
    back = tx("REFUND_CANCELLED", event_date=date(2026, 10, 5))
    assert match([tx("SALE"), refund, back]).status == m.REFUND_PENDING
    again = tx("REFUND", event_date=date(2026, 10, 9))  # returned for good later
    result = match([refund, back, again])
    assert result.status == m.MATCHED and result.uses[0].row is not None
    assert result.uses[0].row["id"] == again["id"]


def test_confirmed_choices() -> None:
    big = tx("REFUND", pieces=3)
    result = match([big], 1, choice(big["id"]))
    assert result.status == m.CONFIRMED
    assert result.uses[0].amounts["taxable_value"] == Decimal("33.33")
    assert result.uses[0].amounts["igst_amount"] == Decimal("1.67")
    # The chosen record was credited elsewhere meanwhile: back to a question, never a guess.
    big["used"] = 3
    assert match([big], 1, choice(big["id"])).status == m.REFUND_PENDING
    manual = match(
        [],
        2,
        choice(manual_taxable=Decimal("99.99"), manual_gst_pct=Decimal(5), is_inter_state=False),
    )
    assert manual.uses[0].total == Decimal("104.99")  # 99.99 + 2.50 + 2.50


def test_payment_type_is_read_and_is_not_part_of_the_content_hash() -> None:
    def flipkart(value: str) -> Any:
        return flipkart_row({**fk(), "Order Type": value}, 2)

    assert [flipkart(v).payment_type for v in ("Prepaid", "Postpaid", "PartPaid", "nodata")] == [
        "PREPAID",
        "POSTPAID",
        "PART_PAID",
        None,
    ]
    assert flipkart("Prepaid").content_hash == flipkart_row(fk(), 2).content_hash

    def amazon(value: str, kind: str = "Shipment") -> str | None:
        cells = {**az(), "Payment Method Code": value, "Transaction Type": kind}
        return amazon_row(cells, 2).payment_type

    assert [amazon(v) for v in ("COD", "CC", "Installments_POA", "")] == [
        "POSTPAID",
        "PREPAID",
        None,
        None,
    ]
    assert amazon("GC", "FreeReplacement") is None


# --- DEC-118: Amazon dates rewritten by a spreadsheet program -------------------------------------
def _dates(*rows: dict[str, str]) -> list[tuple[date | None, date | None]]:
    report = parse_amazon(amazon_file(list(rows)))
    assert report.failed == []
    return [(r.invoice_date, r.order_date) for r in report.rows]


def _on(invoice: str, order: str = "", item: str = "1") -> dict[str, str]:
    return az(**{"Invoice Date": invoice, "Order Date": order, "Shipment Item Id": item})


def test_rewritten_amazon_dates_are_read_day_first_or_month_first_from_the_whole_file() -> None:
    first, thirtieth = date(2026, 12, 1), date(2026, 12, 30)
    # 01/12 alone could be 12 January: the 30 of the other row decides for the whole file.
    assert _dates(_on("01/12/26 01:04"), _on("30/12/26 12:28", item="2")) == [
        (first, None),
        (thirtieth, None),
    ]
    assert _dates(_on("12/1/2026 1:04:33 PM"), _on("12/30/2026 12:28:00 AM", item="2")) == [
        (first, None),
        (thirtieth, None),
    ]
    assert _dates(_on("30-12-2026", "01-12-2026")) == [(thirtieth, first)]
    row = parse_amazon(amazon_file([_on("30/12/26 15:08")])).rows[0]
    assert row.source["Invoice Date"] == "2026-12-30 15:08"


def test_unclear_amazon_dates_are_refused_never_guessed() -> None:
    with pytest.raises(ReportError, match="not certain"):
        _dates(_on("01/02/20 10:00"))  # 1 February or 2 January
    with pytest.raises(ReportError, match="not certain"):
        _dates(_on("30/12/20 10:00"), _on("12/30/20 10:00", item="2"))


def test_an_impossible_amazon_date_fails_only_its_row() -> None:
    report = parse_amazon(amazon_file([_on("30/12/20"), _on("31/02/20", item="2")]))
    assert len(report.rows) == 1
    assert [f.reason for f in report.failed] == [
        "'Invoice Date' is not a date RMS can read: 31/02/20"
    ]


def test_only_another_way_of_writing_is_no_change() -> None:
    full = {"Invoice Date": "2026-12-30 15:08:41", "Sku": "A"}
    assert same_source(full, {**full, "Invoice Date": "2026-12-30 15:08"})
    assert same_source({**full, "Invoice Date": "2026-12-30"}, full)
    assert not same_source(full, {**full, "Invoice Date": "2026-12-30 15:09"})
    assert not same_source(full, {"Invoice Date": "2026-12-30 15:08", "Sku": "B"})
    assert same_source({"Igst Tax": "0", "Sku": "A"}, {"Igst Tax": "0.0", "Sku": "A"})
    assert not same_source({"Igst Tax": "0"}, {"Igst Tax": "0.1"})
    assert not same_source({"Sku": "1"}, {"Sku": "1.0"})
