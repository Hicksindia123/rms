"""E-Commerce settlement (DEC-76 executive step; DEC-102 user request 2026-12-28): the E-Commerce
Executive's portal resolution decides the money (Refund -> one credit note per order by
E-Commerce Accounts, right away; Free Replacement -> nothing), and Intermediate Store RI receives
every piece into its E-Commerce ledger, from which it sends pieces to repair (and back), issues
them to the store or books wastage. The DB guards behind every step.

Uses the HTTP helpers of test_ecommerce_returns (FakeStorage uploads, Idempotency-Key headers).
The DB is the local Supabase Postgres, rolled back per test.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_ecommerce_returns import (
    BASE,
    TICKETS,
    _db_item,
    _db_return,
    _h,
    _item,
    _key,
    _payload,
    _res,
    _submitted,
    client,  # noqa: F401 - fixture
    product,  # noqa: F401 - fixture
    storage,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage

SETTLE = "/api/v1/ecommerce-settlement"
JOURNEY = "/api/v1/me/journey"


@dataclass
class Team:
    gate: str
    gate_id: uuid.UUID
    exec: str
    exec_id: uuid.UUID
    ri: str
    ri_id: uuid.UUID
    other_store: str
    other_store_id: uuid.UUID
    accounts: str
    accounts_id: uuid.UUID
    mgmt: str
    ri_location: Any


@pytest.fixture
def team(users: UserFactory, make_token: JwtFactory, db_conn: Connection) -> Team:
    ri = fetch_all(
        as_admin(db_conn),
        "select s.id, s.location_id from public.intermediate_stores s "
        "where s.id = rms_private.ecom_ri_store()",
    )
    assert ri, "the seed has no Intermediate Store RI"
    ids = {
        "gate": users.create(roles=["ECOM_GATE"], full_name="Ecom Gate"),
        "exec": users.create(roles=["TICKET_HANDLER"], full_name="Ecom Executive"),
        "ri": users.create(roles=["ISTORE_RI"], full_name="RI Store"),
        "other": users.create(roles=["ISTORE_DT"], full_name="DT Store"),
        "accounts": users.create(roles=["ECOM_ACCOUNTS"], full_name="Ecom Accounts"),
        "mgmt": users.create(roles=["MANAGEMENT"], full_name="Mgmt"),
    }
    return Team(
        gate=make_token(ids["gate"]),
        gate_id=ids["gate"],
        exec=make_token(ids["exec"]),
        exec_id=ids["exec"],
        ri=make_token(ids["ri"]),
        ri_id=ids["ri"],
        other_store=make_token(ids["other"]),
        other_store_id=ids["other"],
        accounts=make_token(ids["accounts"]),
        accounts_id=ids["accounts"],
        mgmt=make_token(ids["mgmt"]),
        ri_location=ri[0]["location_id"],
    )


async def _ticket_return(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any] | None,  # noqa: F811
    resolution: tuple[str, int],
    **over: Any,
) -> dict[str, Any]:
    """Gate entry (ticket route) -> raised -> claim received -> closed with the resolution."""
    body = await _submitted(client, storage, team.gate, _payload(product, **over))
    tid = body["ticket"]["id"]
    res = await client.post(f"{TICKETS}/{tid}/raise", headers=_h(team.exec, _key()))
    assert res.status_code == 200, res.text
    res = await client.post(
        f"{TICKETS}/{tid}/response",
        json={"response_code": "CLAIM_RECEIVED", "claim_amount": "250.00"},
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"{TICKETS}/{tid}/close", json=_res(body, *resolution), headers=_h(team.exec, _key())
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "PENDING_UNBOXING"
    return dict(res.json())


async def _portal_return(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any] | None,  # noqa: F811
    resolution: tuple[str, int],
    **over: Any,
) -> dict[str, Any]:
    """Gate entry without a ticket -> the executive's portal check."""
    body = await _submitted(
        client, storage, team.gate, _payload(product, qc_routing_code="ISSUE_TO_CHECKING", **over)
    )
    assert body["status"] == "IN_CHECKING"
    res = await client.post(
        f"{TICKETS}/portal-checks/{body['id']}",
        json=_res(body, *resolution),
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "PENDING_UNBOXING"
    return dict(res.json())


def _balance(conn: Connection, return_id: str, location_id: Any) -> int:
    rows = fetch_all(
        as_admin(conn),
        """
        select coalesce(sum(b.qty), 0) as qty
          from public.stock_balances b join public.stock_lots l on l.id = b.lot_id
         where l.ecommerce_return_id = cast(:rid as uuid) and b.location_id = cast(:loc as uuid)
        """,
        rid=return_id,
        loc=str(location_id),
    )
    return int(rows[0]["qty"])


def _commit_checks(conn: Connection) -> None:
    """Fire the deferred (commit-time) constraint triggers now: the test transaction is rolled
    back, so without this they would never run."""
    conn.execute(text("set constraints all immediate"))
    conn.execute(text("set constraints all deferred"))


def _location(conn: Connection, code: str) -> Any:
    return fetch_all(
        as_admin(conn), "select id from public.inventory_locations where code = :c", c=code
    )[0]["id"]


def _cn(cn_no: str = "ECN-1001", **over: Any) -> dict[str, Any]:
    """The value is what the preparation sheet shows (see _verify): 400 + 5% GST."""
    return {"cn_no": cn_no, "cn_date": date.today().isoformat(), "expected_total": "420.00", **over}


async def _verify(client: AsyncClient, team: Team, ret: dict[str, Any]) -> None:  # noqa: F811
    """DEC-104: no marketplace report is imported here, so Accounts enters the value by hand."""
    res = await client.put(
        f"{SETTLE}/refunds/{ret['id']}/items/{ret['items'][0]['id']}/match",
        json={
            "manual_taxable": "400.00",
            "manual_gst_pct": "5",
            "is_inter_state": True,
            "reason": "Value from the seller portal",
        },
        headers=_h(team.accounts, _key()),
    )
    assert res.status_code == 200, res.text


async def _detail(client: AsyncClient, token: str, return_id: str) -> dict[str, Any]:  # noqa: F811
    res = await client.get(f"{BASE}/{return_id}", headers=_h(token))
    assert res.status_code == 200, res.text
    return dict(res.json())


# --- executive ---------------------------------------------------------------------------------
async def test_portal_check_and_follow_ups(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
) -> None:
    body = await _submitted(
        client, storage, team.gate, _payload(product, qc_routing_code="ISSUE_TO_CHECKING")
    )
    queue = await client.get(f"{TICKETS}/portal-checks", headers=_h(team.exec))
    assert queue.status_code == 200
    assert {o["code"] for o in queue.json()["resolution_options"]} >= {"FREE_REPLACEMENT", "REFUND"}
    assert any(r["return_id"] == body["id"] for r in queue.json()["rows"])
    # Only the executive records it; the qty is at most the received qty.
    res = await client.post(
        f"{TICKETS}/portal-checks/{body['id']}",
        json=_res(body, "REFUND", 1),
        headers=_h(team.gate, _key()),
    )
    assert res.status_code == 403
    res = await client.post(
        f"{TICKETS}/portal-checks/{body['id']}",
        json=_res(body, "REFUND", 5),
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 422 and "lines.0.resolution_qty" in res.json()["error"]["details"]
    res = await client.post(
        f"{TICKETS}/portal-checks/{body['id']}",
        json=_res(body, "FREE_REPLACEMENT", 2, "FR"),
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["items"][0]["resolution_label"] == "Free Replacement"
    # Done once.
    res = await client.post(
        f"{TICKETS}/portal-checks/{body['id']}",
        json=_res(body, "REFUND", 1),
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 409

    # Follow-ups on a raised ticket.
    t = await _submitted(client, storage, team.gate, _payload(product, order_id="171-2222222-3"))
    tid = t["ticket"]["id"]
    res = await client.post(
        f"{TICKETS}/{tid}/follow-up", json={"note": "Chased"}, headers=_h(team.exec, _key())
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_TICKET_NOT_RAISED"
    await client.post(f"{TICKETS}/{tid}/raise", headers=_h(team.exec, _key()))
    next_on = (date.today() + timedelta(days=2)).isoformat()
    res = await client.post(
        f"{TICKETS}/{tid}/follow-up",
        json={"note": "Called seller support", "next_follow_up_on": next_on},
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["ticket"]["follow_up_count"] == 1
    assert res.json()["ticket"]["next_follow_up_on"] == next_on
    assert res.json()["events"][-1]["event_code"] == "TICKET_FOLLOW_UP"
    res = await client.post(
        f"{TICKETS}/{tid}/follow-up",
        json={"note": "past date", "next_follow_up_on": "2020-01-01"},
        headers=_h(team.exec, _key()),
    )
    assert res.status_code == 422


def test_db_guard_ticket_close_needs_resolution(
    db_conn: Connection, users: UserFactory, team: Team
) -> None:
    """Closing the ticket alone leaves the return TICKET_RAISED: refused at commit."""
    conn = as_admin(db_conn)
    rid = _db_return(conn, users, team.gate_id, "TICKET_RAISE")
    conn.execute(
        text(
            "update public.ecommerce_returns set status='PENDING_TICKET', submitted_at=now() "
            "where id=:id"
        ),
        {"id": rid},
    )
    conn.execute(
        text("insert into public.ecommerce_tickets (return_id, sla_due_at) values (:id, now())"),
        {"id": rid},
    )
    users.set_actor(team.exec_id)
    conn.execute(
        text(
            "update public.ecommerce_tickets set raised_at=now(), assigned_handler_id=:u, "
            "response_code='REJECTED', response_label='Rejected', rejection_remark='Not covered', "
            "responded_at=now() where return_id=:id"
        ),
        {"id": rid, "u": team.exec_id},
    )
    with pytest.raises(DBAPIError, match="ECOM_RESOLUTION_REQUIRED"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_tickets set closed_at=now(), closed_by=:u "
                "where return_id=:id"
            ),
            {"id": rid, "u": team.exec_id},
        )
        conn.execute(text("set constraints all immediate"))
    users.set_actor(None)


# --- DEC-102: refund -> credit note per order; RI receipt + ledger -----------------------------
async def test_refund_cn_ri_receipt_ledger_repair_issue_close(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    ret = await _portal_return(client, storage, team, product, ("REFUND", 2), qty=3)
    rid = ret["id"]

    # Refund: E-Commerce Accounts sees the order at once (before any goods move).
    res = await client.get(f"{SETTLE}/refunds", headers=_h(team.accounts))
    assert res.status_code == 200, res.text
    row = next(r for r in res.json()["rows"] if r["return_id"] == rid)
    assert (row["refund_qty"], row["credit_note"], row["status_label"]) == (
        2,
        None,
        "Awaiting RI Receipt",
    )
    assert res.json()["can_issue"]
    assert (await client.get(f"{SETTLE}/refunds", headers=_h(team.ri))).status_code == 403
    url = f"{SETTLE}/refunds/{rid}/credit-note"
    res = await client.post(url, json=_cn(), headers=_h(team.accounts, _key()))
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_CN_INCOMPLETE"
    await _verify(client, team, ret)
    future = (date.today() + timedelta(days=1)).isoformat()
    res = await client.post(url, json=_cn(cn_date=future), headers=_h(team.accounts, _key()))
    assert res.status_code == 422 and res.json()["error"]["code"] == "ECOM_CN_INVALID"
    assert (await client.post(url, json=_cn(), headers=_h(team.ri, _key()))).status_code == 403
    res = await client.post(
        url, json=_cn(remarks="Amazon refund"), headers=_h(team.accounts, _key())
    )
    assert res.status_code == 200, res.text
    assert res.json()["credit_note"]["cn_no"] == "ECN-1001"
    res = await client.post(url, json=_cn("ECN-1002"), headers=_h(team.accounts, _key()))
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_CN_ISSUED"

    # RI receipt: only a user of the RI store.
    queue = await client.get(f"{SETTLE}/ri/receipts", headers=_h(team.ri))
    assert queue.status_code == 200, queue.text
    assert [r["item_id"] for r in queue.json()["rows"] if r["return_id"] == rid] == [
        ret["items"][0]["id"]
    ]
    res = await client.post(
        f"{SETTLE}/ri/receipts", json={"return_ids": [rid]}, headers=_h(team.other_store, _key())
    )
    assert res.status_code == 403
    res = await client.post(
        f"{SETTLE}/ri/receipts", json={"return_ids": [rid]}, headers=_h(team.ri, _key())
    )
    assert res.status_code == 201, res.text
    assert res.json() == {"received": [ret["return_no"]], "pieces": 3, "wastage": 0}
    res2 = await client.post(
        f"{SETTLE}/ri/receipts", json={"return_ids": [rid]}, headers=_h(team.ri, _key())
    )
    assert res2.status_code == 409 and res2.json()["error"]["code"] == "ECOM_NOT_AWAITING_RECEIPT"
    assert _balance(db_conn, rid, team.ri_location) == 3
    _commit_checks(db_conn)

    # Ledger: the line and the per-item list.
    ledger = (await client.get(f"{SETTLE}/ri/ledger", headers=_h(team.ri))).json()
    assert ledger["can_act"] and ledger["issue_location_name"] == "Main Store"
    line = next(ln for ln in ledger["lines"] if ln["return_id"] == rid)
    assert (line["received_qty"], line["at_ri"], line["at_repair"]) == (3, 3, 0)
    prod = next(p for p in ledger["products"] if p["product_id"] == str(product["id"]))
    assert prod["at_ri"] >= 3
    repair_loc = ledger["repair_locations"][0]["id"]
    mgmt = (await client.get(f"{SETTLE}/ri/ledger", headers=_h(team.mgmt))).json()
    assert not mgmt["can_act"]
    item = line["item_id"]
    move = f"{SETTLE}/ri/lines/{item}/move"
    back = f"{SETTLE}/ri/lines/{item}/repair-back"

    for body, code in (
        ({"action": "TO_REPAIR", "qty": 4, "location_id": repair_loc}, "ECOM_RI_BALANCE"),
        ({"action": "TO_REPAIR", "qty": 1}, "ECOM_REPAIR_LOCATION"),
    ):
        res = await client.post(move, json=body, headers=_h(team.ri, _key()))
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code
    assert (
        await client.post(move, json={"action": "WASTAGE", "qty": 1}, headers=_h(team.mgmt, _key()))
    ).status_code == 403
    res = await client.post(
        move,
        json={"action": "TO_REPAIR", "qty": 2, "location_id": repair_loc, "note": "Not working"},
        headers=_h(team.ri, _key()),
    )
    assert res.status_code == 200, res.text
    assert (res.json()["at_ri"], res.json()["at_repair"]) == (1, 2)
    assert res.json()["repairs"][0]["qty"] == 2
    assert _balance(db_conn, rid, repair_loc) == 2
    res = await client.post(
        move, json={"action": "ISSUE_TO_STORE", "qty": 1}, headers=_h(team.ri, _key())
    )
    assert res.status_code == 200, res.text
    assert _balance(db_conn, rid, _location(db_conn, "MAIN_STORE")) == 1

    # Back from repair: 1 OK (to RI), 1 scrap (wastage).
    res = await client.post(
        back,
        json={"location_id": repair_loc, "qty_ok": 2, "qty_scrap": 1},
        headers=_h(team.ri, _key()),
    )
    assert res.status_code == 422 and res.json()["error"]["code"] == "ECOM_RI_BALANCE"
    res = await client.post(
        back,
        json={"location_id": repair_loc, "qty_ok": 1, "qty_scrap": 1},
        headers=_h(team.ri, _key()),
    )
    assert res.status_code == 200, res.text
    assert (res.json()["at_ri"], res.json()["at_repair"], res.json()["wastage"]) == (1, 0, 1)
    assert _balance(db_conn, rid, _location(db_conn, "REJECTED_HOLD")) == 1
    assert (await _detail(client, team.mgmt, rid))["status"] == "UNBOXED"

    # The last piece issued: nothing at RI, CN issued -> CLOSED.
    res = await client.post(
        move, json={"action": "ISSUE_TO_STORE", "qty": 1}, headers=_h(team.ri, _key())
    )
    assert res.status_code == 200, res.text
    detail = await _detail(client, team.mgmt, rid)
    assert detail["status"] == "CLOSED"
    st = detail["settlement"]
    assert st["refund_qty"] == 2 and st["credit_note"]["cn_no"] == "ECN-1001"
    (it,) = st["items"]
    assert (it["received_qty"], it["at_ri"], it["issued"], it["wastage"]) == (3, 0, 2, 1)
    assert [m["kind"] for m in it["movements"]] == [
        "RECEIVED",
        "TO_REPAIR",
        "ISSUED_TO_STORE",
        "REPAIR_OK",
        "REPAIR_SCRAP",
        "ISSUED_TO_STORE",
    ]
    codes = [e["event_code"] for e in detail["events"]]
    assert {"CN_ISSUED", "RI_RECEIVED", "RI_TO_REPAIR", "RI_REPAIR_BACK", "CLOSED"} <= set(codes)
    res = await client.post(move, json={"action": "WASTAGE", "qty": 1}, headers=_h(team.ri, _key()))
    assert res.status_code == 409
    _commit_checks(db_conn)


async def test_free_replacement_never_reaches_accounts_different_product_is_wastage(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    ret = await _ticket_return(
        client,
        storage,
        team,
        None,
        ("FREE_REPLACEMENT", 1),
        order_id="FR-OTHER-1",
        items=[_item(product, qty=2), _item(qty=1)],
    )
    rid = ret["id"]
    pending = (await client.get(f"{SETTLE}/refunds?state=ALL", headers=_h(team.accounts))).json()
    assert all(r["return_id"] != rid for r in pending["rows"])
    res = await client.post(
        f"{SETTLE}/refunds/{rid}/credit-note", json=_cn("ECN-9"), headers=_h(team.accounts, _key())
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_CN_NOT_NEEDED"

    res = await client.post(
        f"{SETTLE}/ri/receipts", json={"return_ids": [rid]}, headers=_h(team.ri, _key())
    )
    assert res.status_code == 201, res.text
    assert (res.json()["pieces"], res.json()["wastage"]) == (2, 1)
    detail = await _detail(client, team.ri, rid)
    assert detail["status"] == "UNBOXED"
    items = detail["settlement"]["items"]
    assert [(i["received_qty"], i["wastage_at_receipt"], i["at_ri"]) for i in items] == [
        (2, 0, 2),
        (0, 1, 0),
    ]
    ledger = (await client.get(f"{SETTLE}/ri/ledger", headers=_h(team.ri))).json()
    lines = [ln for ln in ledger["lines"] if ln["return_id"] == rid]
    assert len(lines) == 1  # the different product is not stocked
    res = await client.post(
        f"{SETTLE}/ri/lines/{lines[0]['item_id']}/move",
        json={"action": "ISSUE_TO_STORE", "qty": 2},
        headers=_h(team.ri, _key()),
    )
    assert res.status_code == 200, res.text
    assert (await _detail(client, team.ri, rid))["status"] == "CLOSED"  # no CN needed
    _commit_checks(db_conn)


async def test_work_queues_and_menus(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
) -> None:
    async def entries(token: str) -> list[dict[str, Any]]:
        res = await client.get(JOURNEY, headers=_h(token))
        assert res.status_code == 200, res.text
        return list(res.json()["entries"])

    async def count(token: str, code: str) -> int:
        entry = next((e for e in await entries(token) if e["code"] == code), None)
        assert entry is not None, f"{code} missing"
        return int(entry["count"] or 0)

    ri0 = await count(team.ri, "ECOM_RI_RECEIPT")
    cn0 = await count(team.accounts, "ECOM_REFUND_CN")
    await _portal_return(client, storage, team, product, ("REFUND", 1), order_id="Q-1")
    assert await count(team.ri, "ECOM_RI_RECEIPT") == ri0 + 1
    assert await count(team.accounts, "ECOM_REFUND_CN") == cn0 + 1
    mine = {e["code"] for e in await entries(team.ri)}
    assert {"ECOM_RI_RECEIPT", "ECOM_RI_LEDGER"} <= mine
    assert not {"ECOM_STORE_RECEIPTS", "ECOM_UNBOXING"} & mine


async def test_db_guards_ri_ledger_and_refund_cn(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    free = await _portal_return(client, storage, team, product, ("FREE_REPLACEMENT", 1), qty=2)
    refund = await _portal_return(
        client, storage, team, product, ("REFUND", 1), order_id="DB-REF-1"
    )
    conn = as_admin(db_conn)

    # Refund credit note: Accounts only, refund orders only, the executive's qty.
    users.set_actor(team.ri_id)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), conn.begin_nested():
        conn.execute(
            text(
                "insert into public.ecommerce_refund_credit_notes "
                "(return_id, cn_qty, cn_no, cn_date, cn_value) "
                "values (:r, 1, 'X1', current_date, 1)"
            ),
            {"r": refund["id"]},
        )
    users.set_actor(team.accounts_id)
    for rid, qty, match in (
        (free["id"], 1, "ECOM_CN_NOT_NEEDED"),
        (refund["id"], 2, "ECOM_CN_NOT_NEEDED"),
    ):
        with pytest.raises(DBAPIError, match=match), conn.begin_nested():
            conn.execute(
                text(
                    "insert into public.ecommerce_refund_credit_notes "
                    "(return_id, cn_qty, cn_no, cn_date, cn_value) "
                    "values (:r, :q, 'X2', current_date, 1)"
                ),
                {"r": rid, "q": qty},
            )

    # The DEC-76 steps are retired.
    with pytest.raises(DBAPIError, match="ECOM_STEP_RETIRED"), conn.begin_nested():
        conn.execute(
            text(
                "insert into public.ecommerce_action_sheets"
                " (sheet_no, platform_code, platform_label) values ('EAS/X', 'AMAZON', 'Amazon')"
            )
        )

    # The receipt: only RI, and every piece of our product (no repair split at receipt).
    item = free["items"][0]["id"]
    users.set_actor(team.other_store_id)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_return_items set good_qty=2, repair_qty=0, "
                "wastage_qty=0, cn_qty=0 where id=:i"
            ),
            {"i": item},
        )
    users.set_actor(team.ri_id)
    with pytest.raises(DBAPIError, match="ECOM_RI_RECEIPT_SHAPE"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_return_items set good_qty=1, repair_qty=0, "
                "wastage_qty=1, cn_qty=0 where id=:i"
            ),
            {"i": item},
        )
    users.set_actor(None)

    # Received through the API; then the ledger guards.
    res = await client.post(
        f"{SETTLE}/ri/receipts", json={"return_ids": [free["id"]]}, headers=_h(team.ri, _key())
    )
    assert res.status_code == 201, res.text
    rec = fetch_all(
        conn,
        "select * from public.ecommerce_ri_movements where item_id = cast(:i as uuid)",
        i=item,
    )[0]
    users.set_actor(team.ri_id)
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), conn.begin_nested():
        conn.execute(
            text("update public.ecommerce_ri_movements set qty = 1 where id = :id"),
            {"id": rec["id"]},
        )
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), conn.begin_nested():
        conn.execute(
            text("delete from public.ecommerce_ri_movements where id = :id"), {"id": rec["id"]}
        )
    # More than at RI / without its stock movement
    for qty, match in ((3, "ECOM_RI_BALANCE"), (1, "ECOM_MOVEMENT_MISMATCH")):
        with pytest.raises(DBAPIError, match=match), conn.begin_nested():
            conn.execute(
                text(
                    """insert into public.ecommerce_ri_movements
                         (return_id, item_id, product_id, kind, qty, lot_id, stock_movement_id)
                       values (:r, :i, :p, 'WASTAGE', :q, :lot, :m)"""
                ),
                {
                    "r": free["id"],
                    "i": item,
                    "p": rec["product_id"],
                    "q": qty,
                    "lot": rec["lot_id"],
                    "m": rec["stock_movement_id"],
                },
            )
    users.set_actor(team.other_store_id)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), conn.begin_nested():
        conn.execute(
            text(
                """insert into public.ecommerce_ri_movements
                     (return_id, item_id, product_id, kind, qty, lot_id, stock_movement_id)
                   values (:r, :i, :p, 'WASTAGE', 1, :lot, :m)"""
            ),
            {
                "r": free["id"],
                "i": item,
                "p": rec["product_id"],
                "lot": rec["lot_id"],
                "m": rec["stock_movement_id"],
            },
        )
    # Not closed while pieces are at RI.
    users.set_actor(team.ri_id)
    with pytest.raises(DBAPIError, match="ECOM_NOT_SETTLED"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_returns set status='CLOSED', closed_at=now() where id=:r"
            ),
            {"r": free["id"]},
        )
    users.set_actor(None)
    _commit_checks(db_conn)


# --- DEC-91: products of an order ---------------------------------------------------------------
async def test_order_products_are_validated_per_line(
    client: AsyncClient,  # noqa: F811
    team: Team,
    product: dict[str, Any],  # noqa: F811
) -> None:
    async def create(items: list[dict[str, Any]]) -> Any:
        return await client.post(BASE, json=_payload(items=items), headers=_h(team.gate, _key()))

    res = await create(
        [_item(product), _item(product), _item(different_product_desc=" "), _item(product_id=None)]
    )
    assert res.status_code == 422
    details = res.json()["error"]["details"]
    assert set(details) == {"items.1.product_id", "items.2.different_product_desc"}, details
    assert (await create([])).status_code == 422


def test_db_guards_products_of_an_order(
    db_conn: Connection, users: UserFactory, team: Team
) -> None:
    conn = as_admin(db_conn)
    rid = _db_return(conn, users, team.gate_id, "ISSUE_TO_CHECKING", qty=3)
    item = conn.execute(
        text("select id from public.ecommerce_return_items where return_id=:id"), {"id": rid}
    ).scalar_one()
    # A second line makes the products add up to more than the order.
    with pytest.raises(DBAPIError, match="ECOM_ITEMS_MISMATCH"), conn.begin_nested():
        _db_item(conn, rid, 2, 1)
        conn.execute(text("set constraints all immediate"))
    with pytest.raises(DBAPIError, match="ECOM_ITEMS_MISMATCH"), conn.begin_nested():
        _db_item(conn, rid, 2, 1)
        conn.execute(
            text(
                "update public.ecommerce_returns set status='IN_CHECKING', submitted_at=now() "
                "where id=:id"
            ),
            {"id": rid},
        )
    # The gate data of a product is never edited or deleted.
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), conn.begin_nested():
        conn.execute(
            text("update public.ecommerce_return_items set qty=1 where id=:id"), {"id": item}
        )
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), conn.begin_nested():
        conn.execute(text("delete from public.ecommerce_return_items where id=:id"), {"id": item})
    # No product is resolved before the gate submitted the return.
    users.set_actor(team.exec_id)
    with pytest.raises(DBAPIError, match="ECOM_INVALID_STATE"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_return_items set resolution_code='REFUND', "
                "resolution_label='x', resolution_qty=1 where id=:id"
            ),
            {"id": item},
        )
    # No product is added after the gate entry.
    users.set_actor(team.gate_id)
    conn.execute(
        text(
            "update public.ecommerce_returns set status='IN_CHECKING', submitted_at=now() "
            "where id=:id"
        ),
        {"id": rid},
    )
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), conn.begin_nested():
        _db_item(conn, rid, 2, 1)
    # A product resolved without its order moving on is refused at commit.
    users.set_actor(team.exec_id)
    with pytest.raises(DBAPIError, match="ECOM_ITEMS_MISMATCH"), conn.begin_nested():
        conn.execute(
            text(
                "update public.ecommerce_return_items set resolution_code='REFUND', "
                "resolution_label='x', resolution_qty=1 where id=:id"
            ),
            {"id": item},
        )
        conn.execute(text("set constraints all immediate"))
    users.set_actor(None)
