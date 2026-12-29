# ruff: noqa: E501 -- CSV fixture rows are data, kept one row per line.
"""DEC-93 Party Invoice Finder (user request 2026-12-22): API, data integrity and access.

The dataset is a read-only copy of the Google Sheet "Item wise" worksheet. Each test imports its
own small CSV (fixtures live only in tests, rule j); the import replaces the active dataset inside
the test's rolled-back transaction.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.orm import sessionmaker

from app.core.db import UnitOfWork
from app.core.errors import Conflict
from app.modules.invoice_finder import service as finder_service
from app.modules.invoice_finder.sheet_source import SheetSourceError
from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all

BASE = "/api/v1/invoice-finder"
HEADER = (
    "Bill No.,Bill Date,Bill Amount,Client Name,City of Delivery,Product,Quantity,Rate,"
    "Product Cost,Total value of order,Discount\n"
)
# Row numbers in comments = sheet rows (row 1 = headings).
FIXTURE = HEADER + (
    # 2-3: one invoice, two products (Bill Amount repeated per line, equals the line sum)
    "TST-001,2-Jun-2025,45000,ZZT CARE MEDICAL SUPPLIES GHAZIABAD,GZB,DMT 401R DIGITAL THERMOMETER,500,87.22,32.40,43610.00,\n"
    "TST-001,2-Jun-2025,45000,ZZT CARE MEDICAL SUPPLIES GHAZIABAD,GZB,OVAL THERMOMETER,10,139,47.5,1390.00,\n"
    # 4: discounted line (Rate is before the 15% discount)
    "TST-002,15-Jan-2026,850,ZZT CARE MEDICAL SUPPLIES GHAZIABAD,GZB,N-820 BP MONITOR,2,500,300,850.00,15.00%\n"
    # 5: same party, other spelling (case / spacing), zero rate
    'TST-003,3-Mar-2026,0,"ZZT  Care Medical Supplies  GHAZIABAD",GZB,FREE SAMPLE,5,0,10,0.00,\n'
    # 6-8: similar name = other party; missing rate; exact duplicate row
    "TST-004,4-Apr-2026,0,ZZT CARE MEDICAL AGENCY GHAZIABAD,GZB,NEBULIZER MASK ADULT,2,,33,0.00,\n"
    "TST-005,5-May-2026,300,ZZT CARE MEDICAL AGENCY GHAZIABAD,GZB,STERI-SWAB,1,150,90,150.00,\n"
    "TST-005,5-May-2026,300,ZZT CARE MEDICAL AGENCY GHAZIABAD,GZB,STERI-SWAB,1,150,90,150.00,\n"
    # 9-10: one bill no. under two parties
    "TST-006,6-May-2026,1000,ZZT OTHER PARTY PATNA,PAT,KNEE CAP (XL),1,500,200,500.00,\n"
    "TST-006,6-May-2026,1000,ZZT SOLO PARTY RANCHI,RAN,KNEE CAP (XL),1,500,200,500.00,\n"
    # 11-12: rejected rows (reported with row number, never dropped silently)
    "TST-007,31/02/2026,10,ZZT SOLO PARTY RANCHI,RAN,KNEE CAP (XL),1,10,5,10.00,\n"
    "TST-008,7-Jun-2026,10,ZZT SOLO PARTY RANCHI,RAN,KNEE CAP (XL),abc,10,5,10.00,\n"
)
CARE = "ZZT CARE MEDICAL SUPPLIES GHAZIABAD"
AGENCY = "ZZT CARE MEDICAL AGENCY GHAZIABAD"


def _auth(token: str, key: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}"}
    if key:
        headers["Idempotency-Key"] = key
    return headers


def _key() -> str:
    return str(uuid.uuid4())


async def _import(
    client: AsyncClient, token: str, csv_text: str = FIXTURE, key: str | None = None
) -> Any:
    return await client.post(
        f"{BASE}/import",
        json={"file_name": "GP - Item wise.csv", "csv_text": csv_text},
        headers=_auth(token, key or _key()),
    )


@pytest.fixture
def accounts(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(roles=["ACCOUNTS"], full_name="Accounts User"))


async def _invoices(client: AsyncClient, token: str, party_key: str) -> dict[str, Any]:
    res = await client.get(
        f"{BASE}/party-invoices", params={"party_key": party_key}, headers=_auth(token)
    )
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


async def test_import_reports_counts_flags_and_rejected_rows(
    client: AsyncClient, accounts: str
) -> None:
    res = await _import(client, accounts)
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["unchanged"] is False
    ds = body["dataset"]
    assert ds["source"] == "CSV_UPLOAD"
    assert ds["imported_by_name"] == "Accounts User"
    assert (ds["rows_read"], ds["lines_imported"], ds["rows_rejected"]) == (11, 9, 2)
    assert (ds["party_count"], ds["invoice_count"]) == (4, 6)
    assert ds["rejected_sample"] == [
        {"row": 11, "reason": "Bill Date '31/02/2026' is not a date like 2-Jun-2025"},
        {"row": 12, "reason": "'abc' is not a number"},
    ]
    assert ds["issue_counts"] == {
        "DISCOUNTED": 1,
        "DUPLICATE_ROW": 1,
        "GST_UNKNOWN": 9,  # no Bill Amount in this file shows tax
        "INV_MULTI_PARTY": 2,
        "RATE_MISSING": 1,
        "RATE_ZERO": 1,
    }
    status = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()
    assert status["dataset"]["import_id"] == ds["import_id"]
    assert status["sheet_configured"] is True
    assert status["sheet_name"] == "Item wise"


async def test_party_search_exact_partial_case_spacing_and_similar_names(
    client: AsyncClient, accounts: str
) -> None:
    assert (await _import(client, accounts)).status_code == 201

    async def names(q: str) -> list[str]:
        res = await client.get(f"{BASE}/parties", params={"q": q}, headers=_auth(accounts))
        assert res.status_code == 200, res.text
        return [p["party_name"] for p in res.json()["parties"]]

    # Exact name, any case / spacing.
    assert await names(CARE) == [CARE]
    assert await names("  zzt   care medical SUPPLIES ghaziabad ") == [CARE]
    # Partial: words in any order; similar names stay two separate parties.
    assert sorted(await names("care medical")) == sorted([CARE, AGENCY])
    assert await names("ghaziabad supplies") == [CARE]
    assert await names("agency") == [AGENCY]
    assert await names("no such party xyz") == []
    assert await names("   ") == []
    # LIKE wildcards typed by the user are literal characters, not patterns.
    assert await names("%") == []
    assert await names("_") == []

    res = await client.get(f"{BASE}/parties", params={"q": "supplies"}, headers=_auth(accounts))
    care = res.json()["parties"][0]
    assert care["party_key"] == CARE
    assert care["name_variants"] == ["ZZT  Care Medical Supplies  GHAZIABAD"]
    assert (care["invoice_count"], care["line_count"]) == (3, 4)
    assert (care["first_bill_date"], care["last_bill_date"]) == ("2025-06-02", "2026-03-03")


async def test_party_invoices_keep_invoice_product_lines_and_original_rates(
    client: AsyncClient, accounts: str
) -> None:
    assert (await _import(client, accounts)).status_code == 201
    body = await _invoices(client, accounts, "zzt care  medical supplies ghaziabad")
    assert body["party"]["party_name"] == CARE
    assert body["line_count"] == 4
    assert body["truncated"] is False
    # Newest invoice first.
    assert [(i["bill_no"], i["bill_date"]) for i in body["invoices"]] == [
        ("TST-003", "2026-03-03"),
        ("TST-002", "2026-01-15"),
        ("TST-001", "2025-06-02"),
    ]
    tst1 = body["invoices"][2]
    # One invoice, two products: two lines, sheet order, never merged.
    assert [
        (ln["source_row"], ln["product_name"], ln["quantity"], ln["rate"]) for ln in tst1["lines"]
    ] == [
        (2, "DMT 401R DIGITAL THERMOMETER", "500", "87.22"),
        (3, "OVAL THERMOMETER", "10", "139"),
    ]
    # Bill Amount shown once (never summed across its repeated lines); line sum alongside.
    assert (tst1["bill_amount"], tst1["lines_value_total"], tst1["flags"]) == ("45000", "45000", [])
    assert len({ln["line_key"] for ln in tst1["lines"]}) == 2

    tst2 = body["invoices"][1]["lines"][0]
    assert (tst2["rate"], tst2["discount_pct"], tst2["line_value"]) == ("500", "15", "850")
    assert tst2["flags"] == ["DISCOUNTED"]
    tst3 = body["invoices"][0]["lines"][0]
    assert (tst3["rate"], tst3["flags"]) == ("0", ["RATE_ZERO"])

    agency = await _invoices(client, accounts, AGENCY)
    missing = agency["invoices"][1]["lines"][0]
    assert (missing["product_name"], missing["rate"]) == ("NEBULIZER MASK ADULT", None)
    assert missing["flags"] == ["RATE_MISSING"]
    dup = agency["invoices"][0]["lines"]
    # The repeated source row is kept (investigate, never delete) and flagged on the repeat.
    assert [ln["flags"] for ln in dup] == [[], ["DUPLICATE_ROW"]]
    assert dup[0]["line_key"] != dup[1]["line_key"]
    assert dup[0]["line_key"].endswith("-1") and dup[1]["line_key"].endswith("-2")

    # A party with one invoice; the bill no. also appears under another party: flagged + named.
    solo = await _invoices(client, accounts, "ZZT SOLO PARTY RANCHI")
    assert len(solo["invoices"]) == 1
    inv = solo["invoices"][0]
    assert inv["flags"] == ["INV_MULTI_PARTY"]
    assert inv["other_parties"] == ["ZZT OTHER PARTY PATNA"]
    assert [ln["product_name"] for ln in inv["lines"]] == ["KNEE CAP (XL)"]


async def test_unknown_party_and_no_dataset(
    client: AsyncClient, accounts: str, db_conn: Connection
) -> None:
    assert (await _import(client, accounts)).status_code == 201
    res = await client.get(
        f"{BASE}/party-invoices", params={"party_key": "NO SUCH PARTY"}, headers=_auth(accounts)
    )
    assert (res.status_code, res.json()["error"]["code"]) == (404, "PARTY_NOT_FOUND")

    as_admin(db_conn).execute(
        text("update public.invoice_finder_imports set status = 'SUPERSEDED'")
    )
    res = await client.get(f"{BASE}/parties", params={"q": "care"}, headers=_auth(accounts))
    assert (res.status_code, res.json()["error"]["code"]) == (404, "INVOICE_DATA_NOT_LOADED")
    status = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()
    assert status["dataset"] is None


async def test_reimport_is_idempotent_unchanged_or_replaces_atomically(
    client: AsyncClient, accounts: str, db_conn: Connection
) -> None:
    key = _key()
    first = await _import(client, accounts, key=key)
    assert first.status_code == 201, first.text
    replay = await _import(client, accounts, key=key)
    assert replay.status_code == 201
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert replay.json() == first.json()

    same = await _import(client, accounts)
    assert (same.status_code, same.json()["unchanged"]) == (200, True)
    assert same.json()["dataset"]["import_id"] == first.json()["dataset"]["import_id"]

    changed = FIXTURE.replace(
        "TST-001,2-Jun-2025,45000,ZZT CARE MEDICAL SUPPLIES GHAZIABAD,GZB,DMT 401R DIGITAL THERMOMETER,500,87.22",
        "TST-001,2-Jun-2025,45000,ZZT CARE MEDICAL SUPPLIES GHAZIABAD,GZB,DMT 401R DIGITAL THERMOMETER,500,88.10",
    )
    new = await _import(client, accounts, changed)
    assert new.status_code == 201, new.text
    new_id = new.json()["dataset"]["import_id"]
    rows = (
        as_admin(db_conn)
        .execute(
            text(
                "select i.status, (select count(*) from public.invoice_finder_lines l"
                " where l.import_id = i.id) as lines from public.invoice_finder_imports i"
                " where i.id = any(cast(:ids as uuid[]))"
            ),
            {"ids": [first.json()["dataset"]["import_id"], new_id]},
        )
        .all()
    )
    # Old import kept as history without its lines; only the new data is served.
    assert sorted((r.status, r.lines) for r in rows) == [("ACTIVE", 9), ("SUPERSEDED", 0)]
    body = await _invoices(client, accounts, CARE)
    assert body["invoices"][2]["lines"][0]["rate"] == "88.1"


async def test_bad_layout_or_empty_file_changes_nothing(client: AsyncClient, accounts: str) -> None:
    first = await _import(client, accounts)
    assert first.status_code == 201
    no_rate = FIXTURE.replace(",Rate,", ",Price,", 1)
    res = await _import(client, accounts, no_rate)
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "CSV_LAYOUT"
    assert err["details"]["missing_columns"] == ["Rate"]

    only_bad = HEADER + "TST-009,not a date,1,P,C,X,1,1,1,1,\n"
    res = await _import(client, accounts, only_bad)
    assert (res.status_code, res.json()["error"]["code"]) == (422, "CSV_NO_LINES")

    status = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()
    assert status["dataset"]["import_id"] == first.json()["dataset"]["import_id"]


async def test_auto_refresh_follows_its_interval_and_keeps_the_data_on_failure(
    client: AsyncClient, accounts: str, db_conn: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DEC-104: the worker job calls auto_refresh every minute."""
    calls = 0
    content = FIXTURE

    def fetch(spreadsheet_id: str, gid: str) -> str:
        nonlocal calls
        calls += 1
        return content

    def run() -> int:
        as_admin(db_conn)
        factory = sessionmaker(bind=db_conn, join_transaction_mode="create_savepoint")
        return finder_service.InvoiceFinderService(UnitOfWork(factory)).auto_refresh()

    def later() -> None:
        as_admin(db_conn).execute(
            text("update public.gp_refresh_state set checked_at = now() - interval '61 minutes'")
        )

    def outcome() -> str:
        found = fetch_all(as_admin(db_conn), "select outcome from public.gp_refresh_state")
        return str(found[0]["outcome"])

    monkeypatch.setattr(finder_service, "fetch_csv", fetch)
    assert (run(), calls, outcome()) == (1, 1, "IMPORTED")
    assert (run(), calls) == (0, 1)  # the interval (60 minutes) has not passed
    later()
    assert (run(), calls, outcome()) == (0, 2, "UNCHANGED")

    before = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()["dataset"]
    content = "\n".join(FIXTURE.splitlines()[:2]) + "\n"  # most lines gone
    later()
    with pytest.raises(Conflict, match="not imported automatically"):
        run()
    assert outcome() == "FAILED"
    after = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()["dataset"]
    assert after["import_id"] == before["import_id"]

    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = '{\"enabled\": false}'"
            " where key = 'invoice_finder.auto_refresh'"
        )
    )
    later()
    assert (run(), calls) == (0, 3)


async def test_refresh_from_google_sheet(
    client: AsyncClient, accounts: str, db_conn: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, str]] = []

    def fake_fetch(spreadsheet_id: str, gid: str) -> str:
        calls.append((spreadsheet_id, gid))
        return FIXTURE

    monkeypatch.setattr(finder_service, "fetch_csv", fake_fetch)
    res = await client.post(f"{BASE}/refresh", headers=_auth(accounts, _key()))
    assert res.status_code == 201, res.text
    ds = res.json()["dataset"]
    assert (ds["source"], ds["source_ref"]) == ("GOOGLE_SHEET", "Item wise (gid 248957347)")
    assert calls == [("1wO5t7pstFFQXK8A6mFEZwBRAvJuA9d9J0UftvPC9ugo", "248957347")]

    def not_shared(spreadsheet_id: str, gid: str) -> str:
        raise SheetSourceError("SHEET_NOT_SHARED", "share it")

    monkeypatch.setattr(finder_service, "fetch_csv", not_shared)
    res = await client.post(f"{BASE}/refresh", headers=_auth(accounts, _key()))
    assert (res.status_code, res.json()["error"]["code"]) == (409, "SHEET_NOT_SHARED")

    def down(spreadsheet_id: str, gid: str) -> str:
        raise SheetSourceError("SHEET_UNREACHABLE", "down")

    monkeypatch.setattr(finder_service, "fetch_csv", down)
    res = await client.post(f"{BASE}/refresh", headers=_auth(accounts, _key()))
    assert (res.status_code, res.json()["error"]["code"]) == (503, "SHEET_UNREACHABLE")

    # A setting that does not name a valid sheet is refused before any network call.
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = jsonb_set(value, '{spreadsheet_id}',"
            " '\"https://evil.example/x\"') where key = 'invoice_finder.source'"
        )
    )
    monkeypatch.setattr(finder_service, "fetch_csv", fake_fetch)
    res = await client.post(f"{BASE}/refresh", headers=_auth(accounts, _key()))
    assert (res.status_code, res.json()["error"]["code"]) == (409, "SETTING_INVALID")
    assert len(calls) == 1
    status = (await client.get(f"{BASE}/status", headers=_auth(accounts))).json()
    assert status["sheet_configured"] is False


async def test_column_headings_come_from_the_setting(
    client: AsyncClient, accounts: str, db_conn: Connection
) -> None:
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = jsonb_set(value, '{columns,rate}',"
            " '\"Unit Price\"') where key = 'invoice_finder.source'"
        )
    )
    res = await _import(client, accounts, FIXTURE.replace(",Rate,", ",Unit Price,", 1))
    assert res.status_code == 201, res.text
    body = await _invoices(client, accounts, CARE)
    assert body["invoices"][2]["lines"][0]["rate"] == "87.22"


async def test_large_party_history_is_fast_and_cap_is_reported(
    client: AsyncClient, accounts: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [
        f"BIG-{n:05d},{1 + n % 28}-Jan-2026,1000,ZZT BIG DISTRIBUTOR DELHI,DEL,ITEM {k},{k + 1},{k}.5,1,1,\n"
        for n in range(1500)
        for k in range(2)
    ]
    assert (await _import(client, accounts, HEADER + "".join(rows))).status_code == 201
    started = time.perf_counter()
    body = await _invoices(client, accounts, "ZZT BIG DISTRIBUTOR DELHI")
    elapsed = time.perf_counter() - started
    assert (body["line_count"], len(body["invoices"]), body["truncated"]) == (3000, 1500, False)
    assert elapsed < 5, f"3000 lines took {elapsed:.2f}s"

    monkeypatch.setattr(finder_service, "MAX_PARTY_LINES", 100)
    capped = await _invoices(client, accounts, "ZZT BIG DISTRIBUTOR DELHI")
    assert (capped["line_count"], capped["truncated"]) == (100, True)


@pytest.mark.parametrize("role", ["ACCOUNTS", "ECOM_ACCOUNTS"])
async def test_both_accounts_roles_can_view_and_refresh(
    client: AsyncClient, users: UserFactory, make_token: JwtFactory, role: str
) -> None:
    token = make_token(users.create(roles=[role]))
    assert (await _import(client, token)).status_code == 201
    assert (await client.get(f"{BASE}/status", headers=_auth(token))).status_code == 200
    res = await client.get(f"{BASE}/parties", params={"q": "care"}, headers=_auth(token))
    assert res.status_code == 200
    assert (await _invoices(client, token, CARE))["line_count"] == 4


@pytest.mark.parametrize(
    "role", ["INWARD_VERIFIER", "GATE_INWARD", "MANAGEMENT", "ISTORE_RI", "ECOM_GATE"]
)
async def test_other_roles_are_refused(
    client: AsyncClient,
    users: UserFactory,
    make_token: JwtFactory,
    accounts: str,
    role: str,
) -> None:
    assert (await _import(client, accounts)).status_code == 201
    token = make_token(users.create(roles=[role]))
    for res in (
        await client.get(f"{BASE}/status", headers=_auth(token)),
        await client.get(f"{BASE}/parties", params={"q": "care"}, headers=_auth(token)),
        await client.get(
            f"{BASE}/party-invoices", params={"party_key": CARE}, headers=_auth(token)
        ),
        await client.post(f"{BASE}/refresh", headers=_auth(token, _key())),
        await _import(client, token),
    ):
        assert res.status_code == 403, res.text
        assert res.json()["error"]["code"] == "PERMISSION_DENIED"


async def test_unauthenticated_is_refused(client: AsyncClient) -> None:
    for res in (
        await client.get(f"{BASE}/status"),
        await client.get(f"{BASE}/parties", params={"q": "care"}),
        await client.get(f"{BASE}/party-invoices", params={"party_key": CARE}),
        await client.post(f"{BASE}/refresh", headers={"Idempotency-Key": _key()}),
    ):
        assert res.status_code == 401, res.text


async def test_import_requires_an_idempotency_key(client: AsyncClient, accounts: str) -> None:
    res = await client.post(
        f"{BASE}/import",
        json={"file_name": "x.csv", "csv_text": FIXTURE},
        headers=_auth(accounts),
    )
    assert (res.status_code, res.json()["error"]["code"]) == (422, "IDEMPOTENCY_KEY_REQUIRED")


GST_CSV = HEADER + (
    # before the 22 Sep 2025 rate change: single-product bill shows 12% -> A = 12% (BILL)
    "G-1,2-Jun-2025,1120,ZZT GST PARTY,X,PRODUCT A,10,100,1,1000.00,\n"
    # same product + period, Bill Amount without tax -> 12% LEARNED
    "G-2,3-Jun-2025,500,ZZT GST PARTY,X,PRODUCT A,5,100,1,500.00,\n"
    # after the change: A = 5% (single-product bill)
    "G-3,1-Oct-2025,1050,ZZT GST PARTY,X,PRODUCT A,10,100,1,1000.00,\n"
    # two products: A known (5%), the rest of the tax = 18% on B
    "G-4,2-Oct-2025,3410,ZZT GST PARTY,X,PRODUCT A,10,100,1,1000.00,\n"
    "G-4,2-Oct-2025,3410,ZZT GST PARTY,X,PRODUCT B,10,200,1,2000.00,\n"
    # C never appears on a bill that shows tax -> not known
    "G-5,3-Oct-2025,300,ZZT GST PARTY,X,PRODUCT C,3,100,1,300.00,\n"
)


def _gst(body: dict[str, Any]) -> dict[tuple[str, str], tuple[str | None, str | None]]:
    return {
        (inv["bill_no"], ln["product_name"]): (ln["gst_pct"], ln["gst_basis"])
        for inv in body["invoices"]
        for ln in inv["lines"]
    }


async def test_gst_learned_per_product_and_period_and_set_by_accounts(
    client: AsyncClient, accounts: str, users: UserFactory, make_token: JwtFactory
) -> None:
    res = await _import(client, accounts, GST_CSV)
    assert res.status_code == 201, res.text
    assert res.json()["dataset"]["issue_counts"] == {"GST_UNKNOWN": 1}
    body = await _invoices(client, accounts, "ZZT GST PARTY")
    assert _gst(body) == {
        ("G-1", "PRODUCT A"): ("12", "BILL"),
        ("G-2", "PRODUCT A"): ("12", "LEARNED"),
        ("G-3", "PRODUCT A"): ("5", "BILL"),
        ("G-4", "PRODUCT A"): ("5", "BILL"),
        ("G-4", "PRODUCT B"): ("18", "BILL"),
        ("G-5", "PRODUCT C"): (None, None),
    }

    listing = (await client.get(f"{BASE}/gst-rates", headers=_auth(accounts))).json()
    assert listing["periods"] == [
        {"start": None, "next_start": "2025-09-22"},
        {"start": "2025-09-22", "next_start": None},
    ]
    rows = {(r["product_key"], r["period_start"]): r for r in listing["rates"]}
    assert rows[("PRODUCT A", None)]["learned_pct"] == "12"
    assert rows[("PRODUCT A", "2025-09-22")]["learned_pct"] == "5"
    assert rows[("PRODUCT C", "2025-09-22")]["learned_pct"] is None
    assert rows[("PRODUCT C", "2025-09-22")]["line_count"] == 1

    # Accounts set the unknown one and override a learned one (case / spacing of the key ignored).
    res = await client.put(
        f"{BASE}/gst-rates",
        json={
            "rates": [
                {"product_key": "product  c", "period_start": "2025-09-22", "gst_pct": "18"},
                {"product_key": "PRODUCT A", "period_start": None, "gst_pct": "5"},
            ]
        },
        headers=_auth(accounts, _key()),
    )
    assert res.status_code == 200, res.text
    saved = {(r["product_key"], r["period_start"]): r for r in res.json()["rates"]}
    assert saved[("PRODUCT C", "2025-09-22")]["manual_pct"] == "18"
    assert saved[("PRODUCT C", "2025-09-22")]["manual_updated_by_name"] == "Accounts User"
    gst = _gst(await _invoices(client, accounts, "ZZT GST PARTY"))
    assert gst[("G-5", "PRODUCT C")] == ("18", "MANUAL")
    assert gst[("G-1", "PRODUCT A")] == ("5", "MANUAL")
    assert gst[("G-3", "PRODUCT A")] == ("5", "BILL")  # other period untouched

    # An empty value removes the manual rate: the learned one applies again.
    res = await client.put(
        f"{BASE}/gst-rates",
        json={"rates": [{"product_key": "PRODUCT A", "period_start": None, "gst_pct": ""}]},
        headers=_auth(accounts, _key()),
    )
    assert res.status_code == 200, res.text
    gst = _gst(await _invoices(client, accounts, "ZZT GST PARTY"))
    assert gst[("G-1", "PRODUCT A")] == ("12", "BILL")

    # Validation.
    for item, code in [
        (
            {"product_key": "PRODUCT C", "period_start": "2025-09-22", "gst_pct": "12.345"},
            "GST_INVALID",
        ),
        (
            {"product_key": "PRODUCT C", "period_start": "2025-09-22", "gst_pct": "101"},
            "GST_INVALID",
        ),
        (
            {"product_key": "PRODUCT C", "period_start": "2025-09-22", "gst_pct": "abc"},
            "GST_INVALID",
        ),
        ({"product_key": "NO SUCH", "period_start": None, "gst_pct": "5"}, "GST_PRODUCT_UNKNOWN"),
        (
            {"product_key": "PRODUCT C", "period_start": "2025-01-01", "gst_pct": "5"},
            "GST_PERIOD_UNKNOWN",
        ),
    ]:
        res = await client.put(
            f"{BASE}/gst-rates", json={"rates": [item]}, headers=_auth(accounts, _key())
        )
        assert (res.status_code, res.json()["error"]["code"]) == (422, code), res.text

    # Only invoice_finder.edit may change rates.
    other = make_token(users.create(roles=["INWARD_VERIFIER"]))
    res = await client.put(
        f"{BASE}/gst-rates",
        json={"rates": [{"product_key": "PRODUCT C", "period_start": None, "gst_pct": "5"}]},
        headers=_auth(other, _key()),
    )
    assert res.status_code == 403
    assert (await client.get(f"{BASE}/gst-rates", headers=_auth(other))).status_code == 403
    ecom = make_token(users.create(roles=["ECOM_ACCOUNTS"]))
    res = await client.put(
        f"{BASE}/gst-rates",
        json={"rates": [{"product_key": "PRODUCT B", "period_start": None, "gst_pct": "12"}]},
        headers=_auth(ecom, _key()),
    )
    assert res.status_code == 200, res.text
