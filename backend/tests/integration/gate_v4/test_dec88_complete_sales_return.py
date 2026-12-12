"""DEC-88 (user request 2026-12-12): the Complete Sales Return on the Intermediate Store flow.

a) Counting -> popup "Complete Sales Return": no categorisation, the pieces are booked into Inward
   Staging and wait for their transfer slips. A CSR parked by DEC-64 (SALES_RETURN_HOLD) continues
   the same way.
b) The Replacement Executive generates the transfer slips (lines without a condition); the stores
   acknowledge. No department routing.
c) Each store reviews its pieces and marks them "Issue To Store": every piece moves to the Main
   Store, Issue CN is recorded for the full qty (BR-09), the store's part is submitted.
d) The last store sends the goods slip to Accounts (no Management approval); Accounts enters the
   Credit Note and completes.
Guards in the service and the DB (G-03, G-21, G-16, rule f).
"""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p4_categorisation_lock import _choose, _items_gs, _line
from tests.integration.gate_v4.test_p5_transfer_slips import (
    _generate,
    _status,
    _stock_by_location,
    mgmt,
    products,
    rm,
)
from tests.integration.gate_v4.test_p7_store_routing import StoreUsers, _ack, _store_id, stores
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["mgmt", "products", "rm", "stores"]  # fixtures re-used from the P5 / P7 tests

SA = "/api/v1/store-analysis"
AC = "/api/v1/ac-entry"
TODAY = date.today().isoformat()


@pytest.fixture
def accounts(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(roles=["ACCOUNTS"], full_name="Acc User"))


async def _csr(
    client: AsyncClient,
    storage: FakeStorage,
    a: Actors,
    m: Masters,
    lines: list[tuple[str, int]],
) -> tuple[str, Any]:
    gs_id = await _items_gs(client, storage, a, m)
    for product, qty in lines:
        await _line(client, a.aman, gs_id, product, qty, qty)
    res = await _choose(client, a.aman, gs_id, "CSR")
    assert res.status_code == 200, res.text
    return gs_id, res.json()["state"]


async def _view(client: AsyncClient, token: str, gs_id: str) -> Any:
    return await client.get(f"{SA}/gs/{gs_id}", headers=_auth(token))


async def _issue(
    client: AsyncClient, token: str, gs_id: str, store_id: str, idem: str | None = None
) -> Any:
    return await client.post(
        f"{SA}/gs/{gs_id}/csr-issue-to-store",
        json={"store_id": store_id, "remarks": "Checked, all sellable"},
        headers=_auth(token, idem or key()),
    )


def _actions(conn: Connection, gs_id: str) -> list[tuple[int, str, int]]:
    rows = fetch_all(
        conn,
        """select gi.line_no, a.action_code, a.qty from public.rm_item_actions a
             join public.gs_items gi on gi.id = a.gs_item_id
            where gi.gs_id = :g and a.is_current order by gi.line_no""",
        g=gs_id,
    )
    return [(r["line_no"], r["action_code"], r["qty"]) for r in rows]


# --- happy path: popup -> slips -> acknowledgement -> Issue To Store -> Accounts --------------
async def test_complete_sales_return_journey(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    accounts: str,
    db_conn: Connection,
) -> None:
    # a) The popup books the pieces into Inward Staging and the GS waits for its transfer slips.
    gs_id, state = await _csr(
        client, storage, actors, masters, [(products["DT"], 3), (products["OP"], 2)]
    )
    assert state["goods_slip"]["status"] == "PENDING_TRANSFER_SLIP"
    assert state["goods_slip"]["category_code"] == "CSR"
    assert state["permissions"]["can_lock"] is False
    assert state["permissions"]["can_edit_lines"] is False
    assert _stock_by_location(db_conn, gs_id) == {"INWARD_STAGING": 5}
    notes = fetch_all(
        db_conn,
        "select 1 from public.notifications"
        " where entity_id = :g and type = 'CATEGORISATION_LOCKED'",
        g=gs_id,
    )
    assert notes, "the Executive is told the CSR is ready for its transfer slip"
    pending = (await client.get("/api/v1/transfer-slips/pending", headers=_auth(rm))).json()
    row = next(p for p in pending if p["gs_id"] == gs_id)
    assert row["category_code"] == "CSR"
    assert all(ln["buckets"] == [] for ln in row["lines"])

    # b) One slip per store, lines without a condition; the stores acknowledge.
    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slips = {s["store"]["code"]: s for s in gen.json()["slips"]}
    assert set(slips) == {"DT", "OP"}
    assert _status(db_conn, gs_id) == "TRANSFER_SLIP_GENERATED"
    buckets = fetch_all(
        db_conn,
        "select bucket_field_id from public.transfer_slip_lines where gs_id = :g and is_relevant",
        g=gs_id,
    )
    assert buckets and all(b["bucket_field_id"] is None for b in buckets)
    dt_store, op_store = _store_id(db_conn, "DT"), _store_id(db_conn, "OP")

    # Not acknowledged yet: nothing can be issued.
    early = await _issue(client, stores.dt, gs_id, dt_store)
    assert early.status_code == 409 and early.json()["error"]["code"] == "NOT_ACKNOWLEDGED"

    await _ack(client, stores.dt, slips["DT"]["id"])
    tasks = fetch_all(
        db_conn,
        """select t.step_code, r.code from public.workflow_tasks t
             join public.roles r on r.id = t.assigned_role_id
            where t.gs_id = :g and t.status = 'OPEN'""",
        g=gs_id,
    )
    assert ("STORE_ANALYSIS", "ISTORE_DT") in {(t["step_code"], t["code"]) for t in tasks}
    assert not any(t["step_code"] == "STORE_ROUTING" for t in tasks), "no routing on a CSR"

    view = (await _view(client, stores.dt, gs_id)).json()
    assert view["is_complete_sales_return"] is True
    assert view["csr_issuable_store_ids"] == [dt_store]
    assert view["submittable_store_ids"] == [] and view["can_send_to_management"] is False
    queue = (await client.get(f"{SA}/queue?pending=true", headers=_auth(stores.dt))).json()
    assert gs_id in {q["gs_id"] for q in queue}

    # Only the store's own goods; another store's user is refused.
    other = await _issue(client, stores.op, gs_id, dt_store)
    assert other.status_code == 403
    op_early = await _issue(client, stores.op, gs_id, op_store)
    assert op_early.status_code == 409 and op_early.json()["error"]["code"] == "NOT_ACKNOWLEDGED"

    # c) DT issues its 3 pieces: stock to the Main Store, Issue CN for the full qty.
    idem = key()
    res = await _issue(client, stores.dt, gs_id, dt_store, idem)
    assert res.status_code == 200, res.text
    assert _stock_by_location(db_conn, gs_id) == {"MAIN_STORE": 3, "TRANSIT": 2}
    assert _actions(db_conn, gs_id) == [(1, "ISSUE_CN", 3)]
    assert _status(db_conn, gs_id) == "TRANSFER_SLIP_GENERATED"
    replay = await _issue(client, stores.dt, gs_id, dt_store, idem)  # G-16: same result
    assert replay.status_code == 200 and replay.json() == res.json()
    again = await _issue(client, stores.dt, gs_id, dt_store)
    assert (
        again.status_code == 409 and again.json()["error"]["code"] == "ANALYSIS_ALREADY_SUBMITTED"
    )
    assert _stock_by_location(db_conn, gs_id)["MAIN_STORE"] == 3

    # d) OP acknowledges and issues: the last store sends the GS to Accounts (no Management).
    await _ack(client, stores.op, slips["OP"]["id"])
    assert _status(db_conn, gs_id) == "STORE_ACKNOWLEDGED"
    done = await _issue(client, stores.op, gs_id, op_store)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "ACCOUNTS_PENDING"
    assert _stock_by_location(db_conn, gs_id) == {"MAIN_STORE": 5}
    assert _actions(db_conn, gs_id) == [(1, "ISSUE_CN", 3), (2, "ISSUE_CN", 2)]

    entry = (await client.get(f"{AC}/gs/{gs_id}", headers=_auth(accounts))).json()
    assert (entry["gs_entry"]["requires_challan"], entry["gs_entry"]["requires_cn"]) == (
        False,
        True,
    )
    slip = entry["ac_action_slip_id"]
    saved = await client.put(
        f"{AC}/gs/{gs_id}/entry",
        json={
            "ac_action_slip_id": slip,
            "cn_no": "CN-DEC88-1",
            "cn_date": TODAY,
            "items": [
                {"gs_item_id": v["gs_item_id"], "amount": "100.00", "invoice_date": TODAY}
                for v in entry["item_values"]
            ],
        },
        headers=_auth(accounts, key()),
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["gs_entry"]["cn_value"] == "500.00"  # 5 pcs x 100
    completed = await client.post(
        f"{AC}/gs/{gs_id}/complete",
        json={"ac_action_slip_id": slip, "remarks": "CN issued"},
        headers=_auth(accounts, key()),
    )
    assert completed.status_code == 200, completed.text
    body = completed.json()
    assert body["dispatch_slip"] is None
    assert body["gs_status"] not in {"ACCOUNTS_PENDING", "DISPATCH_PENDING"}
    # The credited pieces stay in the Main Store (issued to the store before Accounts).
    assert _stock_by_location(db_conn, gs_id) == {"MAIN_STORE": 5}
    checklist = {
        r["code"]: r
        for r in fetch_all(
            as_admin(db_conn), "select * from rms_private.gs_closure_checklist(:g)", g=gs_id
        )
    }
    assert checklist["CSR_PACKAGING_HANDOVER"]["applicable"] is False
    assert checklist["CSR_PACKAGING_CHECK"]["applicable"] is False
    assert checklist["CSR_CN_ISSUED"]["passed"] is True
    assert checklist["STOCK_ACCOUNTED"]["passed"] is True


# --- a CSR parked by DEC-64 continues to its transfer slips ---------------------------------
async def test_held_complete_sales_return_resumes(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    db_conn: Connection,
) -> None:
    gs_id = await _items_gs(client, storage, actors, masters)
    await _line(client, actors.aman, gs_id, products["DT"], 4, 4)
    c = as_admin(db_conn)
    # A GS parked before DEC-88 (the popup used to do exactly this).
    c.execute(
        text(
            "update public.goods_slips set category_code = 'CSR', original_category_code = 'CSR',"
            " status = 'SALES_RETURN_HOLD' where id = :g"
        ),
        {"g": gs_id},
    )
    state = (await client.get(f"/api/v1/gs/{gs_id}/itemization", headers=_auth(actors.aman))).json()
    assert state["permissions"]["can_resume_csr"] is True
    idem = key()
    res = await client.post(
        f"/api/v1/gs/{gs_id}/complete-sales-return/resume", headers=_auth(actors.aman, idem)
    )
    assert res.status_code == 200, res.text
    assert res.json()["state"]["goods_slip"]["status"] == "PENDING_TRANSFER_SLIP"
    assert _stock_by_location(db_conn, gs_id) == {"INWARD_STAGING": 4}
    replay = await client.post(
        f"/api/v1/gs/{gs_id}/complete-sales-return/resume", headers=_auth(actors.aman, idem)
    )
    assert replay.status_code == 200
    again = await client.post(
        f"/api/v1/gs/{gs_id}/complete-sales-return/resume", headers=_auth(actors.aman, key())
    )
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "GS_NOT_ON_SALES_RETURN_HOLD"
    assert _stock_by_location(db_conn, gs_id) == {"INWARD_STAGING": 4}


# --- the DB refuses shortcuts ---------------------------------------------------------------
async def test_db_refuses_complete_sales_return_bypass(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
) -> None:
    c = as_admin(db_conn)
    # G-03: no transfer slips without the inward booking (lock stamp).
    gs0 = await _items_gs(client, storage, actors, masters)
    await _line(client, actors.aman, gs0, products["DT"], 1, 1)
    with pytest.raises(DBAPIError, match="DEC-88"), c.begin_nested():
        c.execute(
            text(
                "update public.goods_slips set category_code = 'CSR',"
                " original_category_code = 'CSR', status = 'PENDING_TRANSFER_SLIP' where id = :g"
            ),
            {"g": gs0},
        )

    gs_id, _ = await _csr(client, storage, actors, masters, [(products["DT"], 2)])
    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slip_id = gen.json()["slips"][0]["id"]
    item_id = str(
        c.execute(
            text("select id from public.gs_items where gs_id = :g"), {"g": gs_id}
        ).scalar_one()
    )

    def status(to: str) -> None:
        c.execute(
            text("update public.goods_slips set status = :s where id = :g"), {"s": to, "g": gs_id}
        )

    # Not issued: no analysis completed, no Accounts, no routing to departments.
    with pytest.raises(DBAPIError, match=r"DEC-88|G-03"), c.begin_nested():
        status("ANALYSIS_COMPLETED")
    with pytest.raises(DBAPIError, match="G-03"), c.begin_nested():
        status("ACCOUNTS_PENDING")
    await _ack(client, stores.dt, slip_id)
    with pytest.raises(DBAPIError, match="not routed to departments"), c.begin_nested():
        c.execute(
            text(
                """insert into public.department_routing_plan_lines
                     (gs_id, gs_item_id, department_field_id, department_code,
                      department_label, qty)
                   select :g, :i, f.id, f.code, f.label, 1
                     from public.item_field_library f where f.field_group = 'DEPARTMENT' limit 1"""
            ),
            {"g": gs_id, "i": item_id},
        )
    # Decisions: only Issue CN, only for the full qty.
    with pytest.raises(DBAPIError, match=r"DEC-88"), c.begin_nested():
        c.execute(
            text(
                "insert into public.rm_item_actions (gs_item_id, revision_no, round_no,"
                " action_code, qty, decided_by) values (:i, 1, 1, 'SEND_NEW', 2, :u)"
            ),
            {"i": item_id, "u": actors.executive_id},
        )
    with pytest.raises(DBAPIError, match="credited in full"), c.begin_nested():
        c.execute(
            text(
                "insert into public.rm_item_actions (gs_item_id, revision_no, round_no,"
                " action_code, qty, decided_by) values (:i, 1, 1, 'ISSUE_CN', 1, :u)"
            ),
            {"i": item_id, "u": actors.executive_id},
        )
    # A store part is submitted only with every piece issued to the store.
    with pytest.raises(DBAPIError, match=r"DEC-88|DEC-69"), c.begin_nested():
        c.execute(
            text(
                "insert into public.gs_store_analyses (gs_id, store_id, store_code_snapshot,"
                " store_name_snapshot, revision_no, total_qty) values (:g, :s, 'x', 'x', 1, 1)"
            ),
            {"g": gs_id, "s": _store_id(db_conn, "DT")},
        )
    assert _status(db_conn, gs_id) == "STORE_ACKNOWLEDGED"
    assert _actions(db_conn, gs_id) == []
