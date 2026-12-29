"""DEC-104: the CN Review Sheet of an offline goods slip. Approved quantities, the party's latest GP
rate after discount, GST split, nothing guessed; Credit Note and Challan are independent; the issued
calculation is frozen. Database rolled back per test."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.cn_support import REVIEW, Gp, issue, load_gp, sheet, state_of_gs
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p9_store_analysis import StoreUsers
from tests.integration.gate_v4.test_p10_management_approval import (
    _analysed,
    _approve,
    _change,
    _changes,
    _gs,
    _mitem,
    _slips,
)
from tests.integration.gate_v4.test_p11_accounts import (
    TODAY,
    _complete,
    _entry,
    _items,
    _save,
    accounts,
    dec59,
    mgmt,
    products,
    rm,
    routing_products,
    stores,
)
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]
__all__ = ["accounts", "dec59", "mgmt", "products", "rm", "routing_products", "stores"]


@dataclass
class Case:
    gs_id: str
    client: AsyncClient
    accounts: str
    mgmt: str
    conn: Connection


@pytest.fixture
def make_case(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    mgmt: str,
    stores: StoreUsers,
    accounts: str,
    db_conn: Connection,
) -> Any:
    async def make(*, goods_too: bool) -> Case:
        """2 pieces approved for CN; with goods_too the third piece ships as new."""
        r = await _analysed(client, storage, actors, masters, routing_products, rm, stores)
        dt = _mitem((await _gs(client, mgmt, r.gs_id)).json(), "DT")
        changes = [_change(dt, 0, "credit", ISSUE_CN=2)]
        if not goods_too:
            changes.append(_change(dt, 1, "refused", NOT_ALLOWED=1))
        res = await _changes(client, mgmt, r.gs_id, changes)
        assert res.status_code == 200, res.text
        res = await _approve(client, mgmt, r.gs_id)
        assert res.status_code == 200, res.text
        return Case(r.gs_id, client, accounts, mgmt, db_conn)

    return make


async def test_latest_rate_after_discount_and_gst_split(make_case: Any) -> None:
    c = await make_case(goods_too=False)
    future = date.today() + timedelta(days=5)
    load_gp(
        c.conn,
        c.gs_id,
        [
            Gp("90", on=date(2025, 6, 1), bill="OLD"),
            Gp("100", "12.5", on=date(2026, 3, 1), bill="LATEST"),
            Gp("999", on=future, bill="AFTER-GS"),  # later than the goods slip: not used
            Gp("5", on=date(2026, 5, 1), bill="OTHER", party="SOMEBODY ELSE"),
        ],
    )
    view = await sheet(c.client, c.accounts, c.gs_id)
    (line,) = view["lines"]
    assert (line["qty"], line["bill_no"], line["rate_source"]) == (2, "LATEST", "GP_LATEST")
    assert (float(line["rate"]), float(line["net_rate"])) == (100.0, 87.5)
    # 2 x 87.50 = 175.00; GST 5% inside UP = CGST 2.5% + SGST 2.5%, each rounded (4.375 -> 4.38).
    assert {k: float(v) for k, v in view["totals"].items()} == {
        "qty": 2,
        "taxable_value": 175.00,
        "cgst_amount": 4.38,
        "sgst_amount": 4.38,
        "igst_amount": 0,
        "total_value": 183.76,
    }
    # Unknown state: no tax split can be worked out, so no value is shown.
    state_of_gs(c.conn, c.gs_id, None)
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert view["lines"][0]["problem"] == "STATE_MISSING" and view["totals"] is None
    # Another state: the same value with IGST only.
    state_of_gs(c.conn, c.gs_id, "DL")
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert view["is_inter_state"] is True
    assert float(view["totals"]["igst_amount"]) == 8.75
    assert float(view["totals"]["cgst_amount"]) == 0
    assert float(view["totals"]["total_value"]) == 183.75


@pytest.mark.parametrize(
    ("lines", "problem"),
    [
        ([Gp("100", party="SOMEBODY ELSE")], "PARTY_NOT_MATCHED"),
        ([Gp("100", product="SOME OTHER PRODUCT")], "PRODUCT_NOT_MATCHED"),
        ([Gp("100", on=date(2099, 1, 1))], "NO_INVOICE"),
        ([Gp(None)], "NO_RATE"),
        ([Gp("100", "100")], "NO_RATE"),
        ([Gp("100", gst=None)], "GST_MISSING"),
        ([Gp("100", bill="A"), Gp("101", bill="B")], "RATE_CONFLICT"),
    ],
)
async def test_nothing_is_guessed(make_case: Any, lines: list[Gp], problem: str) -> None:
    c = await make_case(goods_too=False)
    load_gp(c.conn, c.gs_id, lines)
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert [ln["problem"] for ln in view["lines"]] == [problem]
    assert view["totals"] is None and view["can_issue"] is False and view["blockers"]
    assert view["lines"][0]["total_value"] is None
    res = await issue(c.client, c.accounts, c.gs_id, "CN-X")
    assert (res.status_code, res.json()["error"]["code"]) == (409, "CN_REVIEW_INCOMPLETE")
    # The locked function refuses the same without the service.
    with pytest.raises(DBAPIError, match="G-22"), c.conn.begin_nested():
        _issue_in_db(c, "CN-X", "1")


def _issue_in_db(c: Case, cn_no: str, total: str, actor: str | None = None) -> None:
    who = (
        fetch_all(
            as_admin(c.conn),
            "select ur.user_id from public.user_roles ur join public.roles r on r.id = ur.role_id"
            " where r.code = :r order by ur.created_at desc limit 1",
            r=actor or "ACCOUNTS",
        )
    )[0]["user_id"]
    c.conn.execute(text("select set_config('app.user_id', :u, true)"), {"u": str(who)})
    c.conn.execute(
        text(
            "select rms_private.issue_gs_credit_note((select id from public.ac_action_slips"
            " where gs_id = :g and status = 'CURRENT'), :n, current_date, :t)"
        ),
        {"g": c.gs_id, "n": cn_no, "t": total},
    )


async def test_conflict_and_missing_price_are_resolved_with_a_reason(make_case: Any) -> None:
    c = await make_case(goods_too=False)
    load_gp(c.conn, c.gs_id, [Gp("100", bill="A"), Gp("101", bill="B")])
    view = await sheet(c.client, c.accounts, c.gs_id)
    item = view["lines"][0]["gs_item_id"]
    url = f"{REVIEW}/{c.gs_id}/items/{item}/rate"
    pick = next(x for x in view["lines"][0]["candidates"] if x["bill_no"] == "A")["line_key"]

    async def put(token: str, **body: Any) -> Any:
        return await c.client.put(url, json=body, headers=_auth(token, key()))

    assert (await put(c.accounts, line_key=pick)).status_code == 422  # a reason is required
    assert (await put(c.accounts, line_key="0" * 24 + "-9", reason="wrong one")).status_code == 422
    assert (await put(c.accounts, manual_rate="5", reason="no gst given")).status_code == 422
    assert (await put(c.mgmt, line_key=pick, reason="not accounts")).status_code == 403
    res = await put(c.accounts, line_key=pick, reason="Bill A is the returned lot")
    assert res.status_code == 200, res.text
    assert res.json()["lines"][0]["rate_source"] == "GP_CHOSEN"
    assert float(res.json()["totals"]["total_value"]) == 210.0

    res = await put(c.accounts, manual_rate="50", manual_gst_pct="12", reason="Rate of old invoice")
    assert res.json()["lines"][0]["warnings"] == ["MANUAL_RATE"]
    assert float(res.json()["totals"]["total_value"]) == 112.0
    res = await c.client.delete(url, headers=_auth(c.accounts, key()))
    assert res.json()["lines"][0]["problem"] == "RATE_CONFLICT"


async def test_names_are_matched_exactly_or_confirmed(make_case: Any) -> None:
    c = await make_case(goods_too=False)
    load_gp(
        c.conn,
        c.gs_id,
        [Gp("100", party="Truncated Party Na", product="DMT 999 OLD NAME")],
        map_names=False,
    )
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert view["lines"][0]["problem"] == "PARTY_NOT_MATCHED"
    found = await c.client.get(
        f"{REVIEW}/gp-names/party", params={"q": "truncated na"}, headers=_auth(c.accounts)
    )
    assert [n["name"] for n in found.json()["names"]] == ["Truncated Party Na"]
    for kind, body in (
        ("party", {"party_id": view["party_id"], "party_key": "truncated  party na"}),
        (
            "product",
            {"product_id": view["lines"][0]["product_id"], "product_key": "DMT 999 OLD NAME"},
        ),
    ):
        bad = await c.client.post(
            f"{REVIEW}/gp-names/{kind}",
            json={**body, f"{kind}_key": "NOT IN GP"},
            headers=_auth(c.accounts, key()),
        )
        assert bad.status_code == 404
        ok = await c.client.post(
            f"{REVIEW}/gp-names/{kind}", json=body, headers=_auth(c.accounts, key())
        )
        assert ok.status_code == 200, ok.text
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert view["blockers"] == [] and float(view["totals"]["total_value"]) == 210.0
    logs = fetch_all(
        as_admin(c.conn),
        "select 1 from public.audit_log"
        " where table_name in ('public.gp_party_map', 'public.gp_product_map')",
    )
    assert len(logs) >= 2


async def test_cn_and_challan_are_independent(make_case: Any) -> None:
    """Challan first: the goods move on, the CN stays pending and holds the closure."""
    c = await make_case(goods_too=True)
    load_gp(c.conn, c.gs_id, [Gp("100", gst="0")])
    state = (await _entry(c.client, c.accounts, c.gs_id)).json()
    slip = state["ac_action_slip_id"]
    saved = await _save(
        c.client,
        c.accounts,
        c.gs_id,
        slip,
        challan_no="CH/26-27/A7",  # typed, alphanumeric (user answer 5)
        challan_date=TODAY,
        items=_items(state),
    )
    assert saved.status_code == 200 and saved.json()["can_complete"] is True, saved.text
    done = await _complete(c.client, c.accounts, c.gs_id, slip)
    assert done.status_code == 200, done.text
    assert done.json()["gs_status"] == "DISPATCH_PENDING"
    assert done.json()["gs_entry"]["cn_no"] is None

    def cn_row() -> dict[str, Any]:
        return next(
            r
            for r in fetch_all(
                as_admin(c.conn), "select * from rms_private.gs_closure_checklist(:g)", g=c.gs_id
            )
            if r["code"] == "GS_CN_ISSUED"
        )

    assert (cn_row()["applicable"], cn_row()["passed"]) == (True, False)
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert (view["cn_status"], view["challan_status"]) == ("PENDING", "ISSUED")
    res = await c.client.get(
        "/api/v1/cn-overview",
        params={"channel": "OFFLINE", "q": view["gs_no"], "challan_status": "ISSUED"},
        headers=_auth(c.mgmt),
    )
    (seen,) = res.json()["rows"]
    assert (seen["cn_status"], seen["challan_status"]) == ("PENDING", "ISSUED")
    assert (seen["cn_by_name"], seen["challan_no"]) == (None, "CH/26-27/A7")
    assert seen["challan_by_name"] and seen["challan_at"]
    res = await issue(c.client, c.accounts, c.gs_id, "CN-IND-1")
    assert res.status_code == 201, res.text
    # Issuing the CN neither dispatches nor changes the Challan.
    assert res.json()["gs_status"] == "DISPATCH_PENDING"
    after = (await _entry(c.client, c.accounts, c.gs_id)).json()
    assert after["gs_entry"]["challan_no"] == "CH/26-27/A7"
    assert after["gs_entry"]["challan_value"] == done.json()["gs_entry"]["challan_value"]
    assert cn_row()["passed"] is True


async def test_issue_once_frozen_and_permission(
    make_case: Any, users: UserFactory, make_token: JwtFactory
) -> None:
    c = await make_case(goods_too=False)
    # Dispatch reads Accounts Entry (ac_entry.view) but never the party's rates.
    dispatch = make_token(users.create(roles=["DISPATCH"], full_name="Dispatch User"))
    for url in (REVIEW, f"{REVIEW}/{c.gs_id}"):
        assert (await c.client.get(url, headers=_auth(dispatch))).status_code == 403
        assert (await c.client.get(url, headers=_auth(c.mgmt))).status_code == 200
    load_gp(c.conn, c.gs_id, [Gp("100", bill="FIRST")])
    tomorrow = (date.today() + timedelta(days=1)).isoformat()

    async def code(res: Any) -> tuple[int, str]:
        return res.status_code, res.json()["error"]["code"]

    assert await code(await issue(c.client, c.mgmt, c.gs_id, "CN-1")) == (403, "PERMISSION_DENIED")
    assert (await issue(c.client, c.accounts, c.gs_id, "CN-1", cn_date=tomorrow)).status_code == 422
    assert (await issue(c.client, c.accounts, c.gs_id, "   ")).status_code == 422
    assert await code(
        await issue(c.client, c.accounts, c.gs_id, "CN-1", expected_total="209.99")
    ) == (409, "CN_VALUE_CHANGED")
    idem = key()
    first = await issue(c.client, c.accounts, c.gs_id, "CN-1", idem)
    assert first.status_code == 201, first.text
    assert await code(
        await issue(c.client, c.accounts, c.gs_id, "CN-2", expected_total="210.00")
    ) == (409, "CN_ALREADY_ISSUED")

    # A later GP refresh with other prices changes nothing.
    load_gp(c.conn, c.gs_id, [Gp("500", bill="SECOND")])
    view = await sheet(c.client, c.accounts, c.gs_id)
    assert (view["lines"][0]["bill_no"], float(view["cn_value"])) == ("FIRST", 210.0)
    assert float(view["totals"]["total_value"]) == 210.0
    assert view["can_issue"] is False and view["issued_by_name"] == "Acc User"
    listed = (
        await c.client.get(REVIEW, params={"state": "ISSUED", "q": "cn-1"}, headers=_auth(c.mgmt))
    ).json()
    assert [r["gs_id"] for r in listed["rows"]] == [c.gs_id] and listed["can_issue"] is False

    admin = as_admin(c.conn)
    for sql in (
        "update public.gs_credit_notes set cn_no = 'Z'",
        "delete from public.gs_credit_note_lines",
        "update public.ac_gs_entries set cn_no = 'Z' where cn_no = 'CN-1'",
    ):
        with pytest.raises(DBAPIError, match="G-22"), c.conn.begin_nested():
            admin.execute(text(sql))
    # The API role cannot write a Credit Note at all except through the locked function.
    with pytest.raises(DBAPIError, match="permission denied"), c.conn.begin_nested():
        c.conn.execute(text("set local role rms_api"))
        c.conn.execute(text("delete from public.gs_credit_notes"))
    as_admin(c.conn)


async def test_db_function_refuses_other_roles_and_other_totals(make_case: Any) -> None:
    c = await make_case(goods_too=False)
    load_gp(c.conn, c.gs_id, [Gp("100", gst="0")])
    with pytest.raises(DBAPIError, match="issued by Accounts"), c.conn.begin_nested():
        _issue_in_db(c, "CN-DB", "200", actor="MANAGEMENT")
    with pytest.raises(DBAPIError, match="calculated value"), c.conn.begin_nested():
        _issue_in_db(c, "CN-DB", "199")
    _issue_in_db(c, "CN-DB", "200")
    with pytest.raises(DBAPIError, match="already issued"), c.conn.begin_nested():
        _issue_in_db(c, "CN-DB2", "200")


async def test_management_change_after_the_cn_keeps_the_credited_quantity(make_case: Any) -> None:
    c = await make_case(goods_too=True)
    load_gp(c.conn, c.gs_id, [Gp("100", gst="0")])
    assert (await issue(c.client, c.accounts, c.gs_id, "CN-KEEP")).status_code == 201
    dt = _mitem((await _gs(c.client, c.mgmt, c.gs_id)).json(), "DT")
    # Another credited quantity after the CN: refused, everything stays as it was.
    res = await _changes(
        c.client, c.mgmt, c.gs_id, [_change(dt, 0, "less", ISSUE_CN=1, NOT_ALLOWED=1)]
    )
    if res.status_code == 200:
        res = await _approve(c.client, c.mgmt, c.gs_id)
    assert res.status_code == 409 and "CN-KEEP" in res.text, res.text
    # Back to the credited quantity: the new slip version carries the issued CN.
    dt = _mitem((await _gs(c.client, c.mgmt, c.gs_id)).json(), "DT")
    res = await _changes(c.client, c.mgmt, c.gs_id, [_change(dt, 0, "as credited", ISSUE_CN=2)])
    assert res.status_code == 200, res.text
    res = await _approve(c.client, c.mgmt, c.gs_id)
    assert res.status_code == 200, res.text
    assert _slips(c.conn, c.gs_id)[-1] == (2, "CURRENT")
    entry = (await _entry(c.client, c.accounts, c.gs_id)).json()["gs_entry"]
    assert (entry["cn_no"], entry["cn_value"], entry["challan_no"]) == ("CN-KEEP", "200.00", None)
