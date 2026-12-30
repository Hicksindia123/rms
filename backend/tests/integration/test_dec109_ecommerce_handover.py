"""DEC-109 (user request 2026-12-30): the E-Commerce goods of one date move as a whole.

Gate -> Technician -> Good / Damaged / Vendor -> Intermediate Store RI -> Store -> Accounts
compares the store count with the Credit Notes of the date. API, stock, slips and every DB guard.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_p5_transfer_slips import _pdf_text as _text_of
from tests.integration.test_ecommerce_returns import (
    BASE,
    TICKETS,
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
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    Team,
    _cn,
    _commit_checks,
    _portal_return,
    _verify,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage

API = "/api/v1/ecommerce-handovers"
DAY = date.today() - timedelta(days=1)


@dataclass
class Crew:
    tech: str
    tech_id: uuid.UUID
    store: str
    store_id: uuid.UUID


@pytest.fixture
def crew(users: UserFactory, make_token: JwtFactory) -> Crew:
    tech = users.create(roles=["TECHNICIAN"], full_name="Tech One")
    store = users.create(roles=["MAIN_STORE"], full_name="Store One")
    return Crew(make_token(tech), tech, make_token(store), store)


async def _post(
    client: AsyncClient,  # noqa: F811
    token: str,
    step: str,
    body: Any = None,
    day: date = DAY,
    key: str | None = None,
) -> Any:
    return await client.post(f"{API}/{day}/{step}", json=body, headers=_h(token, key or _key()))


async def _get(client: AsyncClient, token: str, day: date = DAY) -> dict[str, Any]:  # noqa: F811
    res = await client.get(f"{API}/{day}", headers=_h(token))
    assert res.status_code == 200, res.text
    return dict(res.json())


async def _date_goods(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
) -> dict[str, Any]:
    """Amazon: 3 of ours (refund 2). Flipkart: 2 of ours + 1 not ours, not answered yet."""
    refund = await _portal_return(
        client, storage, team, product, ("REFUND", 2), qty=3, entry_date=DAY.isoformat()
    )
    waiting = await _submitted(
        client,
        storage,
        team.gate,
        _payload(
            None,
            qc_routing_code="ISSUE_TO_CHECKING",
            platform_code="FLIPKART",
            order_id="OD-109-1",
            entry_date=DAY.isoformat(),
            items=[_item(product, qty=2), _item(qty=1)],
        ),
    )
    return {"refund": refund, "waiting": waiting}


async def _other_only(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
) -> dict[str, Any]:
    """DEC-111: an order with nothing of ours; a platform ticket is to be raised."""
    return await _submitted(
        client,
        storage,
        team.gate,
        _payload(
            None,
            qc_routing_code="TICKET_RAISE",
            platform_code="FLIPKART",
            order_id="OD-111-1",
            entry_date=DAY.isoformat(),
            items=[_item(qty=2)],
        ),
    )


def _split(detail: dict[str, Any], *ours: int) -> dict[str, Any]:
    good, damaged, vendor = ours
    return {
        "lines": [
            {
                "line_id": ln["id"],
                "good_qty": good,
                "damaged_qty": damaged,
                "vendor_qty": vendor,
            }
            for ln in detail["lines"]
        ]
    }


def _counts(detail: dict[str, Any], col: str, short: int = 0) -> dict[str, Any]:
    return {
        "lines": [
            {
                "line_id": ln["id"],
                "qty": ln[col] - short,
                "note": "Not in the box" if short else None,
            }
            for ln in detail["lines"]
        ]
    }


def _stock(conn: Connection, day: date = DAY) -> dict[str, int]:
    rows = fetch_all(
        as_admin(conn),
        """
        select il.code, sum(b.qty)::int as qty
          from public.stock_balances b join public.stock_lots l on l.id = b.lot_id
          join public.ecommerce_handovers h on h.id = l.ecommerce_handover_id
          join public.inventory_locations il on il.id = b.location_id
         where h.entry_date = :d and b.qty <> 0 group by il.code
        """,
        d=day,
    )
    return {r["code"]: r["qty"] for r in rows}


async def _pdf_text(
    client: AsyncClient,  # noqa: F811
    token: str,
    doc: str,
) -> str:
    res = await client.get(f"{API}/{DAY}/pdf", params={"document": doc}, headers=_h(token))
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    return " ".join(_text_of(res.content).split())


async def test_one_date_from_the_gate_to_the_adjustment(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    crew: Crew,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    goods = await _date_goods(client, storage, team, product)

    # The list of the date, before anything is issued.
    d = await _get(client, team.exec)
    assert (d["status"], d["handover_no"], d["orders"], d["qty"]) == ("AT_GATE", None, 2, 5)
    assert d["platform_qty"] == {"Amazon": 3, "Flipkart": 2} and d["can_act"]
    # DEC-111: the different product of the second order is not on the list to issue.
    assert [ln["qty"] for ln in d["lines"]] == [5]
    assert d["held_qty"] == 1 and [h["qty"] for h in d["held"]] == [1]
    assert d["lines"][0]["platform_qty"] == {"Amazon": 3, "Flipkart": 2}
    assert d["documents"] == ["GOODS_LIST"]
    listing = await _pdf_text(client, team.exec, "GOODS_LIST")
    assert "E-Commerce Goods List" in listing and product["name"] in listing
    assert "Not issued yet" in listing and "Kept with the E-Commerce Executive" in listing
    res = await client.get(
        f"{API}/{DAY}/pdf", params={"document": "STORE_SLIP"}, headers=_h(team.exec)
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_SLIP_NOT_READY"

    # Issue: the Executive, the whole date, once; the same key gives the same answer.
    assert (await _post(client, crew.tech, "issue")).status_code == 403
    key = _key()
    res = await _post(client, team.exec, "issue", key=key)
    assert res.status_code == 201, res.text
    d = res.json()
    assert d["status"] == "ISSUED" and d["handover_no"].startswith("EGH/")
    assert (await _post(client, team.exec, "issue", key=key)).json() == d
    res = await _post(client, team.exec, "issue")
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_DATE_ISSUED"
    _commit_checks(db_conn)

    # The date is closed for new gate entries, and its returns cannot be voided.
    res = await client.post(
        BASE,
        json=_payload(product, order_id="LATE-1", entry_date=DAY.isoformat()),
        headers=_h(team.gate, _key()),
    )
    assert res.status_code == 422 and "entry_date" in res.json()["error"]["details"]
    res = await client.post(
        f"{BASE}/{goods['waiting']['id']}/void",
        json={"reason": "Wrong entry"},
        headers=_h(team.mgmt, _key()),
    )
    assert res.status_code in (403, 409), res.text

    # Receive: every item, at most what was issued, a missing piece needs a note.
    res = await _post(client, crew.tech, "receive", {"lines": _counts(d, "qty")["lines"] * 2})
    assert res.status_code == 422 and res.json()["error"]["code"] == "ECOM_HANDOVER_INCOMPLETE"
    too_many = _counts(d, "qty")
    too_many["lines"][0]["qty"] += 1
    assert (await _post(client, crew.tech, "receive", too_many)).status_code == 422
    silent = _counts(d, "qty", 1)
    silent["lines"][0]["note"] = " "
    assert (await _post(client, crew.tech, "receive", silent)).status_code == 422
    assert (await _post(client, team.exec, "receive", _counts(d, "qty"))).status_code == 403
    res = await _post(client, crew.tech, "receive", _counts(d, "qty"))
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["status"] == "AT_TECHNICIAN" and d["can_act"]
    assert _stock(db_conn) == {"DEPT_TECHNICIAN_REPAIR": 5}
    slip = await _pdf_text(client, crew.tech, "TECHNICIAN_SLIP")
    assert "Total 5 5" in slip and "Kept with" not in slip
    assert "Total 5 5 3" not in slip  # the split is still to be filled in

    # Split: adds up exactly.
    res = await _post(client, crew.tech, "categorise", _split(d, 3, 1, 0))
    assert res.status_code == 422 and "add up to 5" in res.json()["error"]["message"]
    res = await _post(client, crew.tech, "categorise", _split(d, 3, 1, 1))
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["status"] == "CATEGORISED" and not d["can_act"]
    slip = await _pdf_text(client, crew.tech, "TECHNICIAN_SLIP")
    assert "Tech One" in slip and "Total 5 5 3 1 1" in slip

    # RI issues the good pieces only.
    assert (await _post(client, team.other_store, "issue-to-store")).status_code == 403
    res = await _post(client, team.ri, "issue-to-store")
    assert res.status_code == 200, res.text
    d = res.json()
    ri_code = fetch_all(
        as_admin(db_conn),
        "select code from public.inventory_locations where id = :i",
        i=team.ri_location,
    )[0]["code"]
    assert _stock(db_conn) == {ri_code: 3, "REJECTED_HOLD": 1, "DEPT_SEND_TO_VENDOR": 1}

    res = await _post(client, crew.store, "store-receive", _counts(d, "good_qty"))
    assert res.status_code == 200, res.text
    d = res.json()
    assert _stock(db_conn) == {"MAIN_STORE": 3, "REJECTED_HOLD": 1, "DEPT_SEND_TO_VENDOR": 1}
    assert "Store One" in await _pdf_text(client, crew.store, "STORE_SLIP")
    assert "PROVISIONAL" in await _pdf_text(client, team.accounts, "ADJUSTMENT_SLIP")

    # Accounts: only when every return is answered and every refund has its Credit Note.
    res = await _post(client, team.accounts, "adjust", {})
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_DATE_OPEN"
    assert res.json()["error"]["details"] == {"unanswered": 1, "cn_open": 1}
    await _verify(client, team, goods["refund"])
    res = await client.post(
        f"{SETTLE}/refunds/{goods['refund']['id']}/credit-note",
        json=_cn(),
        headers=_h(team.accounts, _key()),
    )
    assert res.status_code == 200, res.text
    w = goods["waiting"]
    body = _res(w, "FREE_REPLACEMENT", 2)
    body["lines"][1]["resolution_qty"] = 1
    res = await client.post(
        f"{TICKETS}/portal-checks/{w['id']}", json=body, headers=_h(team.exec, _key())
    )
    assert res.status_code == 200, res.text  # answered while the goods had moved on
    res = await _post(client, team.accounts, "adjust", {"note": "Tally 109"})
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["status"] == "ADJUSTED" and not d["can_act"]
    ours = d["lines"][0]
    # 3 in the store, 2 credited -> 1 more, at 0 value
    assert (ours["store_received_qty"], ours["cn_qty"], ours["adjust_qty"]) == (3, 2, 1)
    assert [s["status"] for s in d["steps"]][-1] == "ADJUSTED" and len(d["steps"]) == 6
    slip = await _pdf_text(client, team.accounts, "ADJUSTMENT_SLIP")
    assert "Total 3 2 1 0" in slip and "Tally 109" in slip and "PROVISIONAL" not in slip
    for r in goods.values():
        got = (await client.get(f"{BASE}/{r['id']}", headers=_h(team.exec))).json()
        assert got["status"] == "CLOSED" and got["handover"]["handover_no"] == d["handover_no"]
        assert {"GOODS_ISSUED", "CLOSED"} <= {e["event_code"] for e in got["events"]}
    _commit_checks(db_conn)

    # The board: gone from the open dates, still found with all dates.
    res = await client.get(API, headers=_h(team.mgmt))
    assert all(x["entry_date"] != DAY.isoformat() for x in res.json()["days"])
    res = await client.get(
        API,
        params={"open_only": "false", "date_from": str(DAY), "date_to": str(DAY)},
        headers=_h(team.mgmt),
    )
    (row,) = res.json()["days"]
    assert row["status"] == "ADJUSTED" and not row["can_act"]
    assert res.json()["stages"][0]["code"] == "AT_GATE"


async def test_short_pieces_and_less_than_credited(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    crew: Crew,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    ret = await _portal_return(
        client, storage, team, product, ("REFUND", 3), qty=3, entry_date=DAY.isoformat()
    )
    await _verify(client, team, ret)
    res = await client.post(
        f"{SETTLE}/refunds/{ret['id']}/credit-note", json=_cn(), headers=_h(team.accounts, _key())
    )
    assert res.status_code == 200, res.text
    d = (await _post(client, team.exec, "issue")).json()
    d = (await _post(client, crew.tech, "receive", _counts(d, "qty", 1))).json()
    assert d["lines"][0]["tech_received_qty"] == 2 and d["lines"][0]["tech_note"]
    d = (await _post(client, crew.tech, "categorise", _split(d, 2, 0, 0))).json()
    d = (await _post(client, team.ri, "issue-to-store")).json()
    res = await _post(client, crew.store, "store-receive", _counts(d, "good_qty", 1))
    assert res.status_code == 200, res.text
    assert sorted(_stock(db_conn).values()) == [1, 1] and _stock(db_conn)["MAIN_STORE"] == 1
    d = (await _post(client, team.accounts, "adjust", {})).json()
    assert d["lines"][0]["adjust_qty"] == -2  # 1 in the store, 3 credited -> remove 2
    assert "Total 1 3 0 2" in await _pdf_text(client, team.accounts, "ADJUSTMENT_SLIP")
    _commit_checks(db_conn)


async def test_different_products_stay_with_the_executive(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    crew: Crew,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    """DEC-111 (user request 2026-12-30): only our products are issued to the Technician."""
    other = await _other_only(client, storage, team)
    # Nothing of ours on the date: nothing to issue, and it is nobody's open date.
    res = await _post(client, team.exec, "issue")
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_NOT_OUR_PRODUCT"
    listed = (await client.get(API, headers=_h(team.exec))).json()["days"]
    assert all(x["entry_date"] != DAY.isoformat() for x in listed)
    mine = (await client.get("/api/v1/me/journey/ECOM_HANDOVER", headers=_h(team.exec))).json()
    assert all(i["gs_no"] != DAY.isoformat() for i in mine["items"])

    await _portal_return(
        client, storage, team, product, ("FREE_REPLACEMENT", 3), qty=3, entry_date=DAY.isoformat()
    )
    d = await _get(client, team.exec)
    assert (d["orders"], d["qty"], d["held_qty"], d["unanswered"]) == (1, 3, 2, 0)
    assert [h["return_no"] for h in d["held"]] == [other["return_no"]]
    res = await _post(client, team.exec, "issue")
    assert res.status_code == 201, res.text
    d = res.json()
    assert (d["orders"], d["qty"]) == (1, 3) and [ln["qty"] for ln in d["lines"]] == [3]
    _commit_checks(db_conn)

    # The DB refuses it too, also for a Super Admin.
    conn = as_admin(db_conn)
    hid = fetch_all(conn, "select id from public.ecommerce_handovers where entry_date=:d", d=DAY)[
        0
    ]["id"]
    users.set_actor(None)
    admin = users.create(roles=["SUPER_ADMIN"])
    for actor in (team.exec_id, admin):
        users.set_actor(actor)
        with pytest.raises(DBAPIError, match="ECOM_NOT_OUR_PRODUCT"), conn.begin_nested():
            conn.execute(
                text("update public.ecommerce_returns set handover_id = :h where id = :r"),
                {"h": hid, "r": other["id"]},
            )
        with pytest.raises(DBAPIError, match="product_id"), conn.begin_nested():
            conn.execute(
                text(
                    "insert into public.ecommerce_handover_lines "
                    "(handover_id, line_no, product_name, platform_qty, qty) "
                    "values (:h, 9, 'A toy car', '{}', 1)"
                ),
                {"h": hid},
            )
    users.set_actor(None)

    # The Executive still raises the ticket; the date is finished without it.
    got = (await client.get(f"{BASE}/{other['id']}", headers=_h(team.exec))).json()
    assert got["status"] == "PENDING_TICKET" and got["handover"] is None
    d = (await _post(client, crew.tech, "receive", _counts(d, "qty"))).json()
    d = (await _post(client, crew.tech, "categorise", _split(d, 3, 0, 0))).json()
    d = (await _post(client, team.ri, "issue-to-store")).json()
    d = (await _post(client, crew.store, "store-receive", _counts(d, "good_qty"))).json()
    res = await _post(client, team.accounts, "adjust", {})
    assert res.status_code == 200 and res.json()["status"] == "ADJUSTED", res.text
    got = (await client.get(f"{BASE}/{other['id']}", headers=_h(team.exec))).json()
    assert got["status"] == "PENDING_TICKET"
    _commit_checks(db_conn)


async def test_unfinished_gate_entries_hold_the_date(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
) -> None:
    await _date_goods(client, storage, team, product)
    res = await client.post(
        BASE,
        json=_payload(product, order_id="DRAFT-109", entry_date=DAY.isoformat()),
        headers=_h(team.gate, _key()),
    )
    assert res.status_code == 201, res.text
    no = res.json()["ecommerce_return"]["return_no"]
    assert (await _get(client, team.exec))["drafts"] == 1
    res = await _post(client, team.exec, "issue")
    assert res.status_code == 409 and res.json()["error"]["code"] == "ECOM_DATE_HAS_DRAFTS"
    assert res.json()["error"]["details"] == {"returns": [no]}
    empty = DAY - timedelta(days=4000)
    assert (await client.get(f"{API}/{empty}", headers=_h(team.exec))).status_code == 404
    assert (await _post(client, team.exec, "issue", day=empty)).status_code == 404


async def test_every_role_sees_its_dates_in_my_work(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    crew: Crew,
    product: dict[str, Any],  # noqa: F811
) -> None:
    async def mine(token: str) -> bool:
        res = await client.get("/api/v1/me/journey/ECOM_HANDOVER", headers=_h(token))
        assert res.status_code == 200, res.text
        return any(i["gs_no"] == DAY.isoformat() for i in res.json()["items"])

    await _portal_return(
        client, storage, team, product, ("FREE_REPLACEMENT", 1), qty=1, entry_date=DAY.isoformat()
    )
    order = [team.exec, crew.tech, crew.tech, team.ri, crew.store, team.accounts]
    d: dict[str, Any] = {}
    steps: list[tuple[str, Callable[[], Any]]] = [
        ("issue", lambda: None),
        ("receive", lambda: _counts(d, "qty")),
        ("categorise", lambda: _split(d, 1, 0, 0)),
        ("issue-to-store", lambda: None),
        ("store-receive", lambda: _counts(d, "good_qty")),
        ("adjust", lambda: {}),
    ]
    for token, (step, body) in zip(order, steps, strict=True):
        for other in set(order):
            assert await mine(other) is (other == token), step
        res = await _post(client, token, step, body())
        assert res.status_code in (200, 201), res.text
        d.clear()
        d.update(res.json())
    assert not any([await mine(t) for t in set(order)])
    assert not await mine(team.mgmt)


# --- DB guards ---------------------------------------------------------------------------------
async def test_db_guards(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    crew: Crew,
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    goods = await _date_goods(client, storage, team, product)
    conn = as_admin(db_conn)

    def refused(match: str, actor: uuid.UUID, sql: str, **p: Any) -> None:
        users.set_actor(actor)
        with pytest.raises(DBAPIError, match=match), conn.begin_nested():
            conn.execute(text(sql), p)
            conn.execute(text("set constraints all immediate"))
        users.set_actor(None)

    insert = (
        "insert into public.ecommerce_handovers (handover_no, entry_date, orders, qty, issued_by)"
        " values ('EGH/T', :d, :o, 5, :u)"
    )
    # Only the Executive; never a part of the date.
    refused("ECOM_FORBIDDEN", crew.tech_id, insert, d=DAY, o=2, u=crew.tech_id)
    refused("ECOM_HANDOVER_INCOMPLETE", team.exec_id, insert, d=DAY, o=1, u=team.exec_id)

    d = (await _post(client, team.exec, "issue")).json()
    _commit_checks(db_conn)
    hid = fetch_all(conn, "select id from public.ecommerce_handovers where entry_date=:d", d=DAY)[
        0
    ]["id"]
    line = d["lines"][0]["id"]

    # Nothing joins, leaves or is voided after the issue.
    refused(
        "ECOM_DATE_HANDED_OVER",
        team.gate_id,
        "insert into public.ecommerce_returns (return_no, entry_date, platform_code, "
        "platform_label, order_id, qty, qc_routing_code, qc_routing_label) select 'LATE/1', "
        "entry_date, platform_code, platform_label, 'LATE-2', qty, qc_routing_code, "
        "qc_routing_label from public.ecommerce_returns where id = :r",
        r=goods["refund"]["id"],
    )
    refused(
        "ECOM_RETURN_IMMUTABLE",
        team.exec_id,
        "update public.ecommerce_returns set handover_id = null where id = :r",
        r=goods["refund"]["id"],
    )
    admin = users.create(roles=["SUPER_ADMIN"])
    refused(
        "handed over; it cannot be voided",
        admin,
        "update public.ecommerce_returns set status='VOIDED', voided_at=now(), voided_by=:u, "
        "void_reason='x' where id = :r",
        r=goods["refund"]["id"],
        u=admin,
    )
    for table in ("ecommerce_handovers", "ecommerce_handover_lines"):
        refused("ECOM_HANDOVER_IMMUTABLE", team.exec_id, f"delete from public.{table}")  # noqa: S608

    # Steps: in order, by their own role, for every item, with the stock behind them. Super Admin
    # does not get around them.
    step = "update public.ecommerce_handovers set status=:s, {c}_at=now(), {c}_by=:u where id=:h"
    got = step.format(c="received")
    refused("ECOM_FORBIDDEN", team.exec_id, got, s="AT_TECHNICIAN", u=team.exec_id, h=hid)
    refused("ECOM_HANDOVER_INCOMPLETE", crew.tech_id, got, s="AT_TECHNICIAN", u=crew.tech_id, h=hid)
    refused("ECOM_HANDOVER_INCOMPLETE", admin, got, s="AT_TECHNICIAN", u=admin, h=hid)
    refused(
        "ECOM_INVALID_TRANSITION",
        crew.tech_id,
        step.format(c="categorised"),
        s="CATEGORISED",
        u=crew.tech_id,
        h=hid,
    )
    set_line = "update public.ecommerce_handover_lines set {} where id = :l"
    refused("ECOM_FORBIDDEN", team.exec_id, set_line.format("tech_received_qty=5"), l=line)
    refused("short_tech", crew.tech_id, set_line.format("tech_received_qty=4"), l=line)
    refused("ECOM_HANDOVER_IMMUTABLE", crew.tech_id, set_line.format("cn_qty=1"), l=line)
    refused("ECOM_HANDOVER_IMMUTABLE", crew.tech_id, set_line.format("qty=9"), l=line)
    other_lot = fetch_all(
        conn, "select id from public.stock_lots where ecommerce_handover_id is null limit 1"
    )
    if other_lot:
        refused(
            "ECOM_LOT_MISMATCH",
            crew.tech_id,
            set_line.format("tech_received_qty=5, lot_id=:lot"),
            l=line,
            lot=other_lot[0]["id"],
        )

    d = (await _post(client, crew.tech, "receive", _counts(d, "qty"))).json()
    refused(
        "split",
        crew.tech_id,
        set_line.format("good_qty=1, damaged_qty=1, vendor_qty=1"),
        l=line,
    )
    refused(
        "ECOM_HANDOVER_IMMUTABLE",
        crew.tech_id,
        set_line.format("tech_received_qty=4, tech_note='x'"),
        l=line,
    )
    d = (await _post(client, crew.tech, "categorise", _split(d, 4, 1, 0))).json()
    out = step.format(c="store_issued")
    refused("ECOM_FORBIDDEN", team.other_store_id, out, s="ISSUED_TO_STORE", u=team.ri_id, h=hid)
    refused("ECOM_HANDOVER_INCOMPLETE", team.ri_id, out, s="ISSUED_TO_STORE", u=team.ri_id, h=hid)
    d = (await _post(client, team.ri, "issue-to-store")).json()
    d = (await _post(client, crew.store, "store-receive", _counts(d, "good_qty"))).json()

    # The adjustment needs every answer and Credit Note, also from a direct write.
    users.set_actor(team.accounts_id)
    conn.execute(
        text("update public.ecommerce_handover_lines set cn_qty = 0 where handover_id = :h"),
        {"h": hid},
    )
    adj = step.format(c="adjusted")
    refused("ECOM_DATE_OPEN", team.accounts_id, adj, s="ADJUSTED", u=team.accounts_id, h=hid)
    refused(
        "ECOM_NOT_SETTLED",
        team.accounts_id,
        "update public.ecommerce_returns set status='CLOSED', closed_at=now() where id=:r",
        r=goods["refund"]["id"],
    )
