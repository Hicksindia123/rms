"""DEC-85 (user request 2026-12-10).

* Issue To Store: with its analysis the Intermediate Store marks ready-packed sellable pieces that
  came back from the departments (heads flagged `can_issue_to_store`); they move to the Main Store
  in the same transaction (rms_move_stock). Never more than came back that way; never the pieces
  the decisions still send from the store (Send Repaired). DB guard: append-only, store user, before
  the submission, matching movement, issuable qty.
* Management proposals: Send Repaired too (Not Allowed pieces reversed by Management).
* Accounts: item-wise Amount + Invoice Date; CN / Challan values computed by the DB (qty x amount);
  DB guards on the item values (G-22).
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import _stock_by_location, mgmt, products, rm
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p9_store_analysis import (
    _decide,
    _item,
    _op_back,
    _ready,
    _state,
)
from tests.integration.gate_v4.test_p10_management_approval import (
    _change,
    _changes,
    _gs,
    _mitem,
)
from tests.integration.gate_v4.test_p11_accounts import (
    _dt_submit,
    _entry,
    _op_submit,
    _save,
    accounts,
)
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

# DEC-92: these tests prove the store-analysis rules (DEC-69/75) that goods slips locked before
# DEC-92 still follow; the RI verdict path is in test_dec92_p2_verdict_gate.py.
pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]

# fixtures re-used from the P5 / P7 / P11 tests
__all__ = ["accounts", "dec59", "mgmt", "products", "rm", "routing_products", "stores"]

SA = "/api/v1/store-analysis"
TODAY = date.today().isoformat()


def _issuable_head(conn: Connection, code: str = "REPAIRED") -> None:
    """Flag the head the OP part comes back with as ready sellable (configuration, rolled back)."""
    as_admin(conn).execute(
        text(
            "update public.department_outcome_heads set can_issue_to_store = true where code = :c"
        ),
        {"c": code},
    )


async def _op_submit_with(
    client: AsyncClient, st: StoreUsers, gs_id: str, store: str, issue: int, **qty: int
) -> Any:
    op = _item((await _state(client, st.op, gs_id)).json(), "OP")
    return await client.post(
        f"{SA}/gs/{gs_id}/submit",
        json={
            "store_id": store,
            "lines": [_decide(op, 0, **qty)],
            "issue_to_store": [{"gs_item_id": op["gs_item_id"], "qty": issue}] if issue else [],
        },
        headers=_auth(st.op, key()),
    )


# --- Issue To Store: limits, reservation, stock move, summary ------------------------------------
async def test_issue_to_store_moves_ready_pieces_to_main_store(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    mgmt: str,
    stores: StoreUsers,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    _issuable_head(db_conn)
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    await _dt_submit(client, stores, r, a={"NOT_ALLOWED": 2}, b={"NOT_ALLOWED": 1})
    await _op_back(client, stores, r)
    state = (await _state(client, stores.op, r.gs_id)).json()
    op = _item(state, "OP")
    dt = _item(state, "DT")
    # The OP piece came back "Repaired" (issuable); the DT pieces never went to a department.
    assert (op["issuable_qty"], op["issued_to_store_qty"]) == (1, 0)
    assert dt["issuable_qty"] == 0
    # DEC-85: Send Repaired is also a proposal for Management.
    assert "SEND_REPAIRED" in [p["code"] for p in state["proposals"]]

    # More than came back ready sellable: refused.
    res = await _op_submit_with(client, stores, r.gs_id, r.op_store, 2, NOT_ALLOWED=1)
    assert res.status_code == 422 and res.json()["error"]["code"] == "ISSUE_TO_STORE_TOO_MANY"
    # The piece is needed for Send Repaired: refused, nothing moved.
    res = await _op_submit_with(client, stores, r.gs_id, r.op_store, 1, SEND_REPAIRED=1)
    assert res.status_code == 422 and res.json()["error"]["code"] == "NOT_ENOUGH_PIECES_IN_STORE"
    assert _stock_by_location(db_conn, r.gs_id) == {"ISTORE_DT": 3, "ISTORE_OP": 1}
    # Another store's item: refused.
    res = await client.post(
        f"{SA}/gs/{r.gs_id}/submit",
        json={
            "store_id": r.op_store,
            "lines": [_decide(op, 0, NOT_ALLOWED=1)],
            "issue_to_store": [{"gs_item_id": dt["gs_item_id"], "qty": 1}],
        },
        headers=_auth(stores.op, key()),
    )
    assert res.status_code == 422 and res.json()["error"]["code"] == "ITEM_NOT_IN_STORE"

    res = await _op_submit_with(client, stores, r.gs_id, r.op_store, 1, NOT_ALLOWED=1)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "NOT_ALLOWED_HOLD"
    op_after = _item(body, "OP")
    assert (op_after["issuable_qty"], op_after["issued_to_store_qty"]) == (0, 1)
    assert _stock_by_location(db_conn, r.gs_id) == {"ISTORE_DT": 3, "MAIN_STORE": 1}
    c = as_admin(db_conn)
    mv = c.execute(
        text(
            "select m.movement_type, m.reference_type, i.qty from public.gs_store_issue_lines i"
            " join public.stock_movements m on m.id = i.stock_movement_id where i.gs_id = :g"
        ),
        {"g": r.gs_id},
    ).one()
    assert tuple(mv) == ("ISSUE", "GS_STORE_ISSUE", 1)

    # Management reverses Not Allowed: Send Repaired of the issued OP piece is refused (it left
    # the store); the DT pieces are still there.
    view = (await _gs(client, mgmt, r.gs_id)).json()
    res = await _changes(
        client, mgmt, r.gs_id, [_change(_mitem(view, "OP"), 0, "repair it", SEND_REPAIRED=1)]
    )
    assert res.status_code == 422 and res.json()["error"]["code"] == "NOT_ENOUGH_PIECES_IN_STORE"
    res = await _changes(
        client, mgmt, r.gs_id, [_change(_mitem(view, "DT"), 0, "repair it", SEND_REPAIRED=2)]
    )
    assert res.status_code == 200, res.text

    # DB guard: the line is append-only.
    users.set_actor(stores.op_id)
    with pytest.raises(DBAPIError, match="DEC-85"), c.begin_nested():
        c.execute(
            text("update public.gs_store_issue_lines set qty = 2 where gs_id = :g"), {"g": r.gs_id}
        )
    with pytest.raises(DBAPIError, match="DEC-85"), c.begin_nested():
        c.execute(text("delete from public.gs_store_issue_lines where gs_id = :g"), {"g": r.gs_id})


async def test_db_refuses_issue_to_store_bypass(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    _issuable_head(db_conn)
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    await _op_back(client, stores, r)
    op = _item((await _state(client, stores.op, r.gs_id)).json(), "OP")
    dt = _item((await _state(client, stores.dt, r.gs_id)).json(), "DT")
    c = as_admin(db_conn)
    lot, store_loc, main_loc, dt_store_loc = c.execute(
        text(
            "select (select id from public.stock_lots where gs_item_id = :i"
            "         order by (condition_class = 'AS_RECEIVED') desc, created_at limit 1),"
            " (select location_id from public.intermediate_stores where id = :s),"
            " (select id from public.inventory_locations where code = 'MAIN_STORE'),"
            " (select location_id from public.intermediate_stores where id = :d)"
        ),
        {"i": op["gs_item_id"], "s": r.op_store, "d": r.dt_store},
    ).one()

    def insert(item: str, store: str, qty: int, movement: str) -> None:
        c.execute(
            text(
                "insert into public.gs_store_issue_lines"
                " (gs_id, gs_item_id, store_id, qty, stock_movement_id)"
                " values (:g, :i, :s, :q, :m)"
            ),
            {"g": r.gs_id, "i": item, "s": store, "q": qty, "m": movement},
        )

    def move(qty: int, to: str) -> str:
        return str(
            c.execute(
                text(
                    "select rms_private.rms_move_stock(p_lot := :l, p_from := :f, p_to := :t,"
                    " p_qty := :q, p_type := 'ISSUE', p_ref_type := 'TEST', p_ref_id := null,"
                    " p_idem_key := :k, p_actor := null, p_reason := 'test')"
                ),
                {"l": lot, "f": store_loc, "t": to, "q": qty, "k": key()},
            ).scalar_one()
        )

    # Not a user of the item's store.
    users.set_actor(stores.dt_id)
    with pytest.raises(DBAPIError, match="only a user"), c.begin_nested():
        insert(op["gs_item_id"], r.op_store, 1, move(1, main_loc))
    users.set_actor(stores.op_id)
    # Another store named for the item.
    with pytest.raises(DBAPIError, match="Intermediate Store of the item"), c.begin_nested():
        insert(op["gs_item_id"], r.dt_store, 1, move(1, main_loc))
    # A movement that does not go to the Main Store.
    with pytest.raises(DBAPIError, match="matching stock movement"), c.begin_nested():
        insert(op["gs_item_id"], r.op_store, 1, move(1, dt_store_loc))
    # More than came back as ready sellable goods (the DT item: nothing).
    users.set_actor(stores.dt_id)
    with pytest.raises(DBAPIError, match="came back as ready sellable"), c.begin_nested():
        insert(dt["gs_item_id"], r.dt_store, 1, move(1, main_loc))

    # After the submission: no more Issue To Store lines.
    res = await _op_submit_with(client, stores, r.gs_id, r.op_store, 0, NOT_ALLOWED=1)
    assert res.status_code == 200, res.text
    users.set_actor(stores.op_id)
    with pytest.raises(DBAPIError, match=r"already submitted|status"), c.begin_nested():
        insert(op["gs_item_id"], r.op_store, 1, move(1, main_loc))


# --- Accounts: item-wise Amount + Invoice Date, computed values, DB guards ---------------------
async def test_accounts_item_values_and_computed_values(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    accounts: str,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    await _dt_submit(client, stores, r, a={"SEND_NEW": 2}, b={"NOT_ALLOWED": 1})
    done = await _op_submit(client, stores, r, SEND_REPAIRED=1)
    assert done["status"] == "ACCOUNTS_PENDING"
    state = (await _entry(client, accounts, r.gs_id)).json()
    values = {v["line_no"]: v for v in state["item_values"]}
    # Every item with a Challan / CN quantity; the Not Allowed piece needs no value.
    assert sorted((v["challan_qty"], v["cn_qty"]) for v in values.values()) == [(1, 0), (2, 0)]
    assert any("Amount and Invoice Date are missing" in b for b in state["complete_blockers"])
    slip = state["ac_action_slip_id"]
    by_qty = {v["challan_qty"]: v["gs_item_id"] for v in values.values()}

    future = (date.today() + timedelta(days=1)).isoformat()
    bad = await _save(
        client,
        accounts,
        r.gs_id,
        slip,
        items=[{"gs_item_id": by_qty[2], "amount": "5", "invoice_date": future}],
    )
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "DATE_IN_FUTURE"
    # Values only (no Challan yet) are saved; the totals follow.
    part = await _save(
        client,
        accounts,
        r.gs_id,
        slip,
        items=[
            {"gs_item_id": by_qty[2], "amount": "100.25", "invoice_date": TODAY},
            {"gs_item_id": by_qty[1], "amount": "40", "invoice_date": TODAY},
        ],
    )
    assert part.status_code == 200, part.text
    st = part.json()
    assert st["challan_value_total"] == "240.50" and st["can_complete"] is False
    totals = {v["challan_qty"]: v["challan_total"] for v in st["item_values"]}
    assert totals == {2: "200.50", 1: "40.00"}
    ok = await _save(client, accounts, r.gs_id, slip, challan_no="DC-1", challan_date=TODAY)
    assert ok.status_code == 200, ok.text
    assert ok.json()["gs_entry"]["challan_value"] == "240.50"
    assert ok.json()["can_complete"] is True

    # DB guards (G-22): the value is computed, never typed; item values need a Challan / CN
    # line, no future date, never deleted; a changed amount recomputes the stored value.
    c = as_admin(db_conn)
    users.set_actor(actors.executive_id)
    c.execute(
        text("update public.ac_gs_entries set challan_value = 1 where ac_action_slip_id = :s"),
        {"s": slip},
    )
    stored = c.execute(
        text("select challan_value from public.ac_gs_entries where ac_action_slip_id = :s"),
        {"s": slip},
    ).scalar_one()
    assert str(stored) == "240.50"
    c.execute(
        text(
            "update public.ac_gs_item_values set amount = 50 where ac_action_slip_id = :s"
            " and gs_item_id = :i"
        ),
        {"s": slip, "i": by_qty[2]},
    )
    stored = c.execute(
        text("select challan_value from public.ac_gs_entries where ac_action_slip_id = :s"),
        {"s": slip},
    ).scalar_one()
    assert str(stored) == "140.00"
    with pytest.raises(DBAPIError, match="future"), c.begin_nested():
        c.execute(
            text(
                "update public.ac_gs_item_values set invoice_date = current_date + 5"
                " where ac_action_slip_id = :s"
            ),
            {"s": slip},
        )
    with pytest.raises(DBAPIError, match="never deleted"), c.begin_nested():
        c.execute(
            text("delete from public.ac_gs_item_values where ac_action_slip_id = :s"), {"s": slip}
        )
    na_item = c.execute(
        text(
            "select gi.id from public.gs_items gi where gi.gs_id = :g and gi.id not in"
            " (select gs_item_id from public.ac_entry_lines where ac_action_slip_id = :s"
            "   and (requires_cn or requires_challan))"
        ),
        {"g": r.gs_id, "s": slip},
    ).scalar()
    if na_item is not None:
        with pytest.raises(DBAPIError, match="needs no Credit Note or Challan"), c.begin_nested():
            c.execute(
                text(
                    "insert into public.ac_gs_item_values (gs_id, ac_action_slip_id, gs_item_id,"
                    " amount, invoice_date) values (:g, :s, :i, 1, current_date)"
                ),
                {"g": r.gs_id, "s": slip, "i": na_item},
            )


async def test_db_refuses_documents_before_item_values(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    await _dt_submit(client, stores, r, a={"SEND_NEW": 2}, b={"NOT_ALLOWED": 1})
    await _op_submit(client, stores, r, SEND_REPAIRED=1)
    c = as_admin(db_conn)
    users.set_actor(actors.executive_id)
    slip = c.execute(
        text(
            "select s.id from public.ac_action_slips s where s.gs_id = :g and s.status = 'CURRENT'"
        ),
        {"g": r.gs_id},
    ).scalar_one()
    with pytest.raises(DBAPIError, match="Amount and Invoice Date of every item"), c.begin_nested():
        c.execute(
            text(
                "update public.ac_gs_entries set challan_no = 'X', challan_date = current_date"
                " where ac_action_slip_id = :s"
            ),
            {"s": slip},
        )
    # Completion refused while an item has no value (the DEC-71 fields alone are not enough).
    with pytest.raises(DBAPIError, match="G-22"), c.begin_nested():
        c.execute(
            text(
                "insert into public.ac_entry_completions (gs_id, ac_action_slip_id, completed_by)"
                " values (:g, :s, :u)"
            ),
            {"g": r.gs_id, "s": slip, "u": actors.executive_id},
        )
