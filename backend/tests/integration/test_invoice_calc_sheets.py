"""DEC-97 (user request + answers 2026-12-23): Calculation Sheet + Credit Note from the Party
Invoice Finder.

* The server recomputes every amount (net rate after discount, GST per line, half-up per paisa);
  lines must be the party's lines of the active data with a rate.
* One CN per sheet; value pre-filled with the sheet's TAXABLE total; another value needs a reason;
  CN No. unique; CN Date not in the future. The DB takes the sheet value from the sheet and refuses
  a changed value without a reason; sheets and CNs are insert-only.
* Admin Panel list (config.view) with the modified credit notes; PDF download.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from app.modules.invoice_finder.calc_sheet_service import calc_line
from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.test_invoice_finder import AGENCY, CARE, _auth, _import, _invoices, accounts

__all__ = ["accounts"]

BASE = "/api/v1/invoice-finder"


def _key() -> str:
    return str(uuid.uuid4())


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Admin Audit"))


def _lines(body: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {ln["product_name"]: ln for inv in body["invoices"] for ln in inv["lines"]}


async def _sheet(client: AsyncClient, token: str, lines: list[dict[str, Any]]) -> Any:
    return await client.post(
        f"{BASE}/calc-sheets",
        json={"party_key": CARE, "lines": lines, "remarks": "Damaged in transit"},
        headers=_auth(token, _key()),
    )


def test_arithmetic_matches_the_screen() -> None:
    from decimal import Decimal

    c = calc_line(3, Decimal("87.22"), None, Decimal("12"))
    assert (c["taxable"], c["gst"], c["total"]) == (
        Decimal("261.66"),
        Decimal("31.40"),
        Decimal("293.06"),
    )
    # Discounted rate, half-up to the paisa: 7 x 16.517037 x 0.85 = 98.276370... -> 98.28
    d = calc_line(7, Decimal("16.5170370"), Decimal("15"), None)
    assert (d["taxable"], d["gst"]) == (Decimal("98.28"), None)


async def test_calc_sheet_and_credit_note(
    client: AsyncClient, accounts: str, admin: str, db_conn: Connection
) -> None:
    assert (await _import(client, accounts)).status_code == 201
    lines = _lines(await _invoices(client, accounts, CARE))
    dmt = lines["DMT 401R DIGITAL THERMOMETER"]
    bp = lines["N-820 BP MONITOR"]
    free = lines["FREE SAMPLE"]
    res = await client.put(
        f"{BASE}/gst-rates",
        json={
            "rates": [
                {
                    "product_key": "DMT 401R DIGITAL THERMOMETER",
                    "period_start": None,
                    "gst_pct": "12",
                }
            ]
        },
        headers=_auth(accounts, _key()),
    )
    assert res.status_code == 200, res.text

    # Refused: a line without a rate, a line of another party, the same line twice.
    agency_line = next(iter(_lines(await _invoices(client, accounts, AGENCY)).values()))
    for sel, status, code in [
        ([{"line_key": free["line_key"], "cn_qty": 1}], 422, "RATE_MISSING"),
        ([{"line_key": agency_line["line_key"], "cn_qty": 1}], 409, "LINE_NOT_IN_DATA"),
        (
            [
                {"line_key": dmt["line_key"], "cn_qty": 1},
                {"line_key": dmt["line_key"], "cn_qty": 2},
            ],
            422,
            "DUPLICATE_LINE",
        ),
    ]:
        res = await _sheet(client, accounts, sel)
        assert res.status_code == status, res.text
        assert res.json()["error"]["code"] == code

    # 3 x 87.22 (GST 12%) + 1 x 500 less 15% (no GST %): computed by the server.
    res = await _sheet(
        client,
        accounts,
        [{"line_key": dmt["line_key"], "cn_qty": 3}, {"line_key": bp["line_key"], "cn_qty": 1}],
    )
    assert res.status_code == 201, res.text
    sheet = res.json()
    assert sheet["sheet_no"].startswith("CS/")
    assert sheet["party_name"] == CARE
    assert (sheet["line_count"], sheet["total_qty"]) == (2, 4)
    assert (sheet["taxable_amount"], sheet["gst_amount"], sheet["total_amount"]) == (
        "686.66",
        "31.40",
        "718.06",
    )
    assert sheet["gst_missing_lines"] == 1
    first, second = sheet["lines"]
    assert (first["product_name"], first["net_rate"], first["gst_pct"], first["gst_basis"]) == (
        "DMT 401R DIGITAL THERMOMETER",
        "87.22",
        "12",
        "MANUAL",
    )
    assert (second["net_rate"], second["taxable_amount"], second["gst_amount"]) == (
        "425",
        "425.00",
        None,
    )
    assert sheet["credit_note"] is None

    listed = (
        await client.get(f"{BASE}/calc-sheets", params={"party_key": CARE}, headers=_auth(accounts))
    ).json()
    # Newest first (sheets of this party from other runs in the database may follow).
    assert listed["sheets"][0]["sheet_no"] == sheet["sheet_no"]

    pdf = await client.get(f"{BASE}/calc-sheets/{sheet['id']}/pdf", headers=_auth(accounts))
    assert pdf.status_code == 200, pdf.text
    assert pdf.headers["content-type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF")

    # Credit note: a value other than the taxable total needs a reason; no future date.
    url = f"{BASE}/calc-sheets/{sheet['id']}/credit-note"
    today = date.today().isoformat()
    for body, status, code in [
        ({"cn_no": "CN/101", "cn_date": today, "cn_value": "700"}, 422, "CN_VALUE_REASON_REQUIRED"),
        (
            {
                "cn_no": "CN/101",
                "cn_date": (date.today() + timedelta(days=2)).isoformat(),
                "cn_value": "686.66",
            },
            422,
            "CN_DATE_IN_FUTURE",
        ),
        ({"cn_no": "CN/101", "cn_date": today, "cn_value": "-5"}, 422, "CN_VALUE_INVALID"),
    ]:
        res = await client.post(url, json=body, headers=_auth(accounts, _key()))
        assert res.status_code == status, res.text
        assert res.json()["error"]["code"] == code
    res = await client.post(
        url,
        json={
            "cn_no": " CN/101 ",
            "cn_date": today,
            "cn_value": "700.00",
            "reason": "Freight added as agreed",
        },
        headers=_auth(accounts, _key()),
    )
    assert res.status_code == 201, res.text
    cn = res.json()["credit_note"]
    assert (cn["cn_no"], cn["sheet_value"], cn["cn_value"], cn["value_difference"]) == (
        "CN/101",
        "686.66",
        "700.00",
        "13.34",
    )
    assert cn["is_value_modified"] and cn["override_reason"] == "Freight added as agreed"
    again = await client.post(
        url,
        json={"cn_no": "CN/102", "cn_date": today, "cn_value": "686.66"},
        headers=_auth(accounts, _key()),
    )
    assert again.status_code == 409 and again.json()["error"]["code"] == "CN_ALREADY_ISSUED"

    # A second sheet: the same CN No. (any case) is refused; the sheet value needs no reason.
    res = await _sheet(client, accounts, [{"line_key": dmt["line_key"], "cn_qty": 1}])
    assert res.status_code == 201, res.text
    url2 = f"{BASE}/calc-sheets/{res.json()['id']}/credit-note"
    dup = await client.post(
        url2,
        json={"cn_no": "cn/101", "cn_date": today, "cn_value": "87.22"},
        headers=_auth(accounts, _key()),
    )
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "DUPLICATE_CN_NO"
    ok = await client.post(
        url2,
        json={"cn_no": "CN/103", "cn_date": today, "cn_value": "87.22", "reason": "ignored"},
        headers=_auth(accounts, _key()),
    )
    assert ok.status_code == 201, ok.text
    assert ok.json()["credit_note"]["is_value_modified"] is False
    assert ok.json()["credit_note"]["override_reason"] is None

    # Admin Panel list (config.view); Accounts have no access to it.
    assert (await client.get(f"{BASE}/credit-notes", headers=_auth(accounts))).status_code == 403
    audit = (
        await client.get(
            f"{BASE}/credit-notes", params={"modified_only": True}, headers=_auth(admin)
        )
    ).json()
    assert audit["modified_count"] >= 1
    mine = [c for c in audit["credit_notes"] if c["cn_no"] in ("CN/101", "CN/103")]
    assert [(c["cn_no"], c["created_by_name"]) for c in mine] == [("CN/101", "Accounts User")]

    # DB guards: insert-only sheets / CNs; the sheet value comes from the sheet.
    c = as_admin(db_conn)
    for sql, match in [
        ("update public.invoice_calc_sheets set taxable_amount = 1 where id = :s", "DEC-97"),
        ("delete from public.invoice_calc_sheet_lines where sheet_id = :s", "DEC-97"),
        (
            "update public.invoice_finder_credit_notes set cn_value = 1 where sheet_id = :s",
            "DEC-97",
        ),
    ]:
        c.execute(text("savepoint dec97"))
        with pytest.raises(DBAPIError, match=match):
            c.execute(text(sql), {"s": sheet["id"]})
        c.execute(text("rollback to savepoint dec97"))
    third = await _sheet(client, accounts, [{"line_key": bp["line_key"], "cn_qty": 2}])
    assert third.status_code == 201, third.text
    c.execute(text("savepoint dec97"))
    with pytest.raises(DBAPIError, match="CN_VALUE_REASON_REQUIRED"):
        c.execute(
            text(
                """insert into public.invoice_finder_credit_notes
                     (sheet_id, cn_no, cn_date, sheet_value, cn_value)
                   values (:s, 'CN/FAKE', current_date, 999, 999)"""
            ),
            {"s": third.json()["id"]},
        )
    c.execute(text("rollback to savepoint dec97"))


async def test_view_only_user_cannot_generate(
    client: AsyncClient, accounts: str, users: UserFactory, make_token: JwtFactory
) -> None:
    assert (await _import(client, accounts)).status_code == 201
    dmt = _lines(await _invoices(client, accounts, CARE))["DMT 401R DIGITAL THERMOMETER"]
    nobody = make_token(users.create(roles=["INWARD_VERIFIER"], full_name="Not Accounts"))
    res = await _sheet(client, nobody, [{"line_key": dmt["line_key"], "cn_qty": 1}])
    assert res.status_code == 403, res.text
