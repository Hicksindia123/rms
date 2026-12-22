# ruff: noqa: E501 -- CSV fixture rows are data, kept one row per line.
"""DEC-93 Party Invoice Finder: CSV parsing rules and the Google Sheet reader (no database)."""

from __future__ import annotations

from decimal import Decimal

import httpx
import pytest

from app.modules.invoice_finder import sheet_source
from app.modules.invoice_finder.csv_import import (
    CsvLayoutError,
    parse_csv,
    party_key,
    search_tokens,
)
from app.modules.invoice_finder.sheet_source import SheetSourceError, export_url, fetch_csv

COLUMNS = {
    "bill_no": "Bill No.",
    "bill_date": "Bill Date",
    "bill_amount": "Bill Amount",
    "party_name": "Client Name",
    "product_name": "Product",
    "quantity": "Quantity",
    "rate": "Rate",
    "discount": "Discount",
    "line_value": "Total value of order",
}
HEADER = "Bill No.,Bill Date,Bill Amount,Client Name,Product,Quantity,Rate,Total value of order,Discount\n"
SHEET_ID = "1wO5t7pstFFQXK8A6mFEZwBRAvJuA9d9J0UftvPC9ugo"


def test_party_key_normalises_case_and_spacing_only() -> None:
    assert party_key("  Care  Medical\tSupplies ") == "CARE MEDICAL SUPPLIES"
    assert party_key("THE EMPLOYEE A/C ALIGARH") != party_key("THE EMPLOYEE AA/CC ALIGARH")
    assert search_tokens("  care   GHAZIABAD ") == ["CARE", "GHAZIABAD"]
    assert search_tokens("   ") == []


def test_numbers_dates_and_optional_columns() -> None:
    csv_text = (
        "\ufeff"  # Excel BOM
        "bill no., BILL DATE ,Client Name,Product,Quantity,Rate\n"  # headings: case / spacing
        'SI-1,2-Jun-2025,P,X,"1,200",₹ 87.22\n'
        "SI-2,2026-01-05,P,Y,3,16.5170370\n"
    )
    res = parse_csv(csv_text, COLUMNS)
    assert res.rejected == []
    a, b = res.lines
    assert (a.quantity, a.rate, a.bill_date.isoformat()) == (
        Decimal(1200),
        Decimal("87.22"),
        "2025-06-02",
    )
    assert (b.rate, b.bill_date.isoformat()) == (Decimal("16.5170370"), "2026-01-05")
    assert a.bill_amount is None and a.discount_pct is None and a.line_value is None


def test_rejects_rows_with_reasons_and_never_drops_silently() -> None:
    csv_text = HEADER + (
        "SI-1,2-Jun-2025,10,P,X,1,10,10,\n"
        ",2-Jun-2025,10,P,X,1,10,10,\n"
        "SI-3,2-Jun-2025,10,,X,1,10,10,\n"
        "SI-4,2-Jun-2025,10,P,,1,10,10,\n"
        "SI-5,06/02/2025,10,P,X,1,10,10,\n"
        "SI-6,2-Jun-2025,10,P,X,0,10,10,\n"
        "SI-7,2-Jun-2025,10,P,X,-2,10,10,\n"
        "SI-8,2-Jun-2025,10,P,X,1,-1,10,\n"
        "SI-9,2-Jun-2025,10,P,X,1,ten,10,\n"
        "SI-10,2-Jun-2025,10,P,X,1,10,10,120%\n"
        ",,,,,,,,\n"  # blank line: not a record
    )
    res = parse_csv(csv_text, COLUMNS)
    assert res.rows_read == 10
    assert [ln.bill_no for ln in res.lines] == ["SI-1"]
    assert res.rejected == [
        (3, "Bill No. is empty"),
        (4, "party is empty"),
        (5, "product is empty"),
        (6, "Bill Date '06/02/2025' is not a date like 2-Jun-2025"),
        (7, "Quantity must be a number above 0"),
        (8, "Quantity must be a number above 0"),
        (9, "Rate is negative"),
        (10, "'ten' is not a number"),
        (11, "Discount must be between 0% and 100%"),
    ]


def test_line_and_invoice_flags() -> None:
    csv_text = HEADER + (
        "A-1,2-Jun-2025,100,P,X,2,50,100,\n"  # clean
        "A-2,2-Jun-2025,85,P,X,1,100,85,15.00%\n"  # discounted, consistent
        "A-3,2-Jun-2025,90,P,X,1,100,90,\n"  # value differs from qty x rate
        "A-4,2-Jun-2025,0,P,X,1,,0,\n"  # rate missing
        "A-5,2-Jun-2025,0,P,X,1,0,0,\n"  # rate zero
        "A-6,2-Jun-2025,118,P,X,1,100,100,\n"  # bill amount incl. something else
        "A-7,2-Jun-2025,10,P,X,1,10,10,\n"
        "A-7,3-Jun-2025,20,Q,X,1,10,10,\n"  # same bill no.: other party, date, amount
    )
    flags = {(ln.bill_no, ln.party_name): ln.flags for ln in parse_csv(csv_text, COLUMNS).lines}
    assert flags[("A-1", "P")] == []
    assert flags[("A-2", "P")] == ["DISCOUNTED"]
    assert flags[("A-3", "P")] == ["VALUE_MISMATCH"]
    assert flags[("A-4", "P")] == ["RATE_MISSING"]
    assert flags[("A-5", "P")] == ["RATE_ZERO"]
    assert flags[("A-6", "P")] == ["INV_TOTAL_MISMATCH"]
    assert flags[("A-7", "P")] == ["INV_MULTI_PARTY", "INV_MULTI_DATE", "INV_MULTI_AMOUNT"]


def test_duplicates_kept_and_line_keys_stable_across_refreshes() -> None:
    rows = "D-1,2-Jun-2025,20,P,X,1,10,10,\nD-1,2-Jun-2025,20,P,X,1,10,10,\nD-2,3-Jun-2025,5,P,Y,1,5,5,\n"
    first = parse_csv(HEADER + rows, COLUMNS)
    assert [ln.flags for ln in first.lines] == [[], ["DUPLICATE_ROW"], []]
    keys = [ln.line_key for ln in first.lines]
    assert len(set(keys)) == 3
    assert keys[0].endswith("-1") and keys[1].endswith("-2")
    # A row added above (new sheet row numbers) does not change the existing lines' keys.
    second = parse_csv(HEADER + "N-1,1-Jun-2025,1,Z,Z,1,1,1,\n" + rows, COLUMNS)
    assert [ln.line_key for ln in second.lines][1:] == keys
    assert [ln.source_row for ln in second.lines] == [2, 3, 4, 5]


def test_parties_group_spellings_and_count_invoices_not_lines() -> None:
    csv_text = HEADER + (
        "B-1,2-Jun-2025,20,Mr. A   Aligarh,X,1,10,10,\n"
        "B-1,2-Jun-2025,20,MR. A ALIGARH,Y,1,10,10,\n"
        "B-2,9-Jun-2025,5,MR. A ALIGARH,Y,1,5,5,\n"
        "B-3,1-Jun-2025,5,MR. AB ALIGARH,Y,1,5,5,\n"
    )
    res = parse_csv(csv_text, COLUMNS)
    by_key = {p.party_key: p for p in res.parties}
    a = by_key["MR. A ALIGARH"]
    assert (a.party_name, a.name_variants) == ("MR. A ALIGARH", ["Mr. A   Aligarh"])
    assert (a.invoice_count, a.line_count) == (2, 3)
    assert (a.first_bill_date.isoformat(), a.last_bill_date.isoformat()) == (
        "2025-06-02",
        "2025-06-09",
    )
    assert by_key["MR. AB ALIGARH"].invoice_count == 1
    # The source spelling of each line is kept exactly.
    assert res.lines[0].party_name == "Mr. A   Aligarh"


def test_layout_errors() -> None:
    with pytest.raises(CsvLayoutError) as exc:
        parse_csv("Bill No.,Bill Date,Client Name,Product,Quantity\n", COLUMNS)
    assert exc.value.details["missing_columns"] == ["Rate"]
    with pytest.raises(CsvLayoutError):
        parse_csv("", COLUMNS)


# ------------------------------------------------------------------ Google Sheet reader


def _client(handler: httpx.MockTransport) -> httpx.Client:
    return httpx.Client(transport=handler, follow_redirects=False)


def test_export_url_is_built_from_validated_parts_only() -> None:
    assert export_url(SHEET_ID, "248957347") == (
        f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid=248957347"
    )
    for sheet, gid in [("https://evil.example/x", "1"), (SHEET_ID, "1;rm"), ("short", "1")]:
        with pytest.raises(SheetSourceError) as exc:
            export_url(sheet, gid)
        assert exc.value.code == "SHEET_NOT_CONFIGURED"


def test_follows_google_redirect_and_returns_csv() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "docs.google.com":
            return httpx.Response(
                307, headers={"location": "https://doc-10.sheets.googleusercontent.com/export/x"}
            )
        assert req.url.host == "doc-10.sheets.googleusercontent.com"
        return httpx.Response(200, headers={"content-type": "text/csv"}, content=b"a,b\n1,2\n")

    assert fetch_csv(SHEET_ID, "1", _client(httpx.MockTransport(handler))) == "a,b\n1,2\n"


def test_refuses_redirect_off_google() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://169.254.169.254/latest"})

    with pytest.raises(SheetSourceError) as exc:
        fetch_csv(SHEET_ID, "1", _client(httpx.MockTransport(handler)))
    assert exc.value.code == "SHEET_UNREACHABLE"


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(403), "SHEET_NOT_SHARED"),
        (httpx.Response(404), "SHEET_NOT_SHARED"),
        (
            httpx.Response(200, headers={"content-type": "text/html"}, content=b"<html>"),
            "SHEET_NOT_SHARED",
        ),
        (httpx.Response(500), "SHEET_UNREACHABLE"),
    ],
)
def test_sheet_errors(response: httpx.Response, code: str) -> None:
    with pytest.raises(SheetSourceError) as exc:
        fetch_csv(SHEET_ID, "1", _client(httpx.MockTransport(lambda req: response)))
    assert exc.value.code == code


def test_network_error_and_size_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=req)

    with pytest.raises(SheetSourceError) as exc:
        fetch_csv(SHEET_ID, "1", _client(httpx.MockTransport(boom)))
    assert exc.value.code == "SHEET_UNREACHABLE"

    monkeypatch.setattr(sheet_source, "_MAX_BYTES", 10)
    big = httpx.MockTransport(
        lambda req: httpx.Response(200, headers={"content-type": "text/csv"}, content=b"x" * 50)
    )
    with pytest.raises(SheetSourceError) as exc:
        fetch_csv(SHEET_ID, "1", _client(big))
    assert exc.value.code == "SHEET_TOO_LARGE"


# ------------------------------------------------------------------ GST learning (DEC-93)

from datetime import date  # noqa: E402

from app.modules.invoice_finder.gst import GstConfig, learn_gst, period_start  # noqa: E402

GST_CFG = GstConfig(
    rate_change_dates=(date(2025, 9, 22),),
    slabs=tuple(Decimal(x) for x in ("5", "12", "18", "28", "40")),
    tolerance=Decimal(1),
)


def _learn(rows: str) -> dict[tuple[str, str], tuple[Decimal | None, str | None]]:
    res = parse_csv(HEADER + rows, COLUMNS)
    learn_gst(res.lines, GST_CFG)
    return {(ln.bill_no, ln.product_name): (ln.gst_pct, ln.gst_basis) for ln in res.lines}


def test_gst_period_start() -> None:
    assert period_start(date(2025, 9, 21), GST_CFG.rate_change_dates) is None
    assert period_start(date(2025, 9, 22), GST_CFG.rate_change_dates) == date(2025, 9, 22)


def test_gst_round_off_within_tolerance_and_no_guessing() -> None:
    got = _learn(
        "R-1,2-Jun-2025,1180.60,P,A,1,1000,1000,\n"  # 18% + 0.60 round-off
        "R-2,2-Jun-2025,1100,P,B,1,1000,1000,\n"  # 10% is not a slab: not learned
        "R-3,2-Jun-2025,1000.50,P,C,1,1000,1000,\n"  # within round-off: no tax shown
    )
    assert got[("R-1", "A")] == (Decimal(18), "BILL")
    assert got[("R-2", "B")] == (None, None)
    assert got[("R-3", "C")] == (None, None)


def test_gst_rate_is_per_period_and_conflicts_are_not_learned() -> None:
    got = _learn(
        "C-1,2-Jun-2025,1180,P,A,1,1000,1000,\n"
        "C-2,1-Oct-2025,1050,P,A,1,1000,1000,\n"  # new period: own rate
        "C-3,2-Jun-2025,1120,P,D,1,1000,1000,\n"
        "C-4,3-Jun-2025,1180,P,D,1,1000,1000,\n"  # same product + period, two slabs: conflict
        "C-5,4-Jun-2025,500,P,D,1,500,500,\n"
    )
    assert got[("C-1", "A")] == (Decimal(18), "BILL")
    assert got[("C-2", "A")] == (Decimal(5), "BILL")
    assert got[("C-3", "D")] == (None, None)
    assert got[("C-5", "D")] == (None, None)


def test_gst_bills_with_inconsistent_headers_are_not_used() -> None:
    got = _learn(
        "M-1,2-Jun-2025,1120,P,A,1,1000,1000,\n"
        "M-1,2-Jun-2025,1180,P,B,1,1000,1000,\n"  # two Bill Amounts on one bill: unusable
    )
    assert got[("M-1", "A")] == (None, None)
    assert got[("M-1", "B")] == (None, None)
