"""DEC-100 (user request 2026-12-26): the store's correction step for a Technician count that does
not match the note (DEC-99).

* The Technician reports the difference (every line counted, at least one differs); while it is
  open the note cannot be acknowledged (service 409 + DB ACK_COUNT_DISPUTE_OPEN).
* The store CORRECTs it: pieces not received are booked back to the store with the system head
  Not sent (count correction) (they can be routed again; G-20 stays conserved); extra pieces are
  issued on a new note to the same department and reason. Or the counts stand (note required).
* The DB refuses a correction receipt that is not exactly the shortfall, and the head anywhere
  else.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec99_technician_check_sheet import (
    WORK,
    _at_technician,
    dec99,
)
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, _locked, mgmt, products, rm
from tests.integration.gate_v4.test_p6_store_acknowledgement import _ack
from tests.integration.gate_v4.test_p7_store_routing import StoreUsers, _line, _route, _view, stores
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["dec99", "mgmt", "products", "rm", "stores"]

STORE = "/api/v1/department-routing/store"


def _counts(sline: dict[str, Any], oline: dict[str, Any], a: int, b: int) -> dict[str, Any]:
    return {
        "counts": [
            {"routing_line_id": sline["id"], "counted_qty": a},
            {"routing_line_id": oline["id"], "counted_qty": b},
        ]
    }


async def _resolve(client: AsyncClient, token: str, din: str, body: dict[str, Any]) -> Any:
    return await client.post(
        f"{STORE}/routings/{din}/count-dispute/resolve", json=body, headers=_auth(token, key())
    )


@pytest.mark.usefixtures("dec99")
async def test_shortfall_is_booked_back_to_the_store(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    gs_id, din, sline, oline = await _at_technician(
        client, storage, actors, masters, products, rm, stores
    )
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    dispute_url = f"{WORK}/{din['id']}/count-dispute"
    # Counts that match are acknowledged, not reported.
    res = await client.post(
        dispute_url, json=_counts(sline, oline, 4, 1), headers=_auth(tech, key())
    )
    assert res.status_code == 422 and res.json()["error"]["code"] == "COUNTS_MATCH"
    res = await client.post(
        dispute_url, json=_counts(sline, oline, 3, 1), headers=_auth(tech, key())
    )
    assert res.status_code == 200, res.text
    work = res.json()
    assert not work["can_acknowledge"]
    assert [(ln["sent_qty"], ln["counted_qty"]) for ln in work["open_count_dispute"]["lines"]] in (
        [(4, 3), (1, 1)],
        [(1, 1), (4, 3)],
    )
    res = await client.post(
        dispute_url, json=_counts(sline, oline, 3, 1), headers=_auth(tech, key())
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "COUNT_DISPUTE_OPEN"
    res = await client.post(
        f"{WORK}/{din['id']}/acknowledge",
        json=_counts(sline, oline, 4, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "ACK_COUNT_DISPUTE_OPEN"
    c = as_admin(db_conn)
    c.execute(text("savepoint dec100"))
    with pytest.raises(DBAPIError, match="ACK_COUNT_DISPUTE_OPEN"):
        c.execute(
            text(
                "update public.department_routings set dept_acknowledged_at = now() where id = :d"
            ),
            {"d": din["id"]},
        )
    c.execute(text("rollback to savepoint dec100"))

    # The store sees it; only its users resolve it; counts stand needs a note.
    rows = (
        await client.get(f"{STORE}/receiving", params={"gs_id": gs_id}, headers=_auth(stores.dt))
    ).json()
    sdin = next(d for r in rows for d in r["dins"] if d["id"] == din["id"])
    assert sdin["open_count_dispute"]["status"] == "OPEN"
    assert (
        await _resolve(client, stores.op, din["id"], {"resolution": "CORRECT"})
    ).status_code == 403
    res = await _resolve(client, stores.dt, din["id"], {"resolution": "COUNTS_STAND"})
    assert res.status_code == 422 and res.json()["error"]["code"] == "NOTE_REQUIRED"

    # CORRECT: the missing piece goes back to the store with Not sent (count correction).
    res = await _resolve(
        client, stores.dt, din["id"], {"resolution": "CORRECT", "note": "1 kept back"}
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "CORRECTED"
    booked = fetch_all(
        c,
        """select rl.outcome_code, rl.quantity, rl.returns_to_routing, rl.routing_line_id::text as l
             from public.department_receipt_lines rl
             join public.department_receipts r on r.id = rl.receipt_id
            where r.routing_id = :d""",
        d=din["id"],
    )
    assert [
        (b["outcome_code"], b["quantity"], b["returns_to_routing"], b["l"]) for b in booked
    ] == [("COUNT_NOT_SENT", 1, True, sline["id"])]
    c.execute(text("set constraints all immediate"))  # deferred checks + G-20 on the real data
    c.execute(text("set constraints all deferred"))
    item = next(
        i
        for i in (await _view(client, stores.dt, gs_id)).json()["items"]
        if i["store"]["code"] == "DT"
    )
    assert item["routable_qty"] == 1  # the piece can be routed again

    # The Technician now counts 3 + 1 and receives.
    res = await client.post(
        f"{WORK}/{din['id']}/acknowledge",
        json=_counts(sline, oline, 3, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["last_count_dispute"]["status"] == "CORRECTED"


@pytest.mark.usefixtures("dec99")
async def test_extra_pieces_go_on_a_new_note(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    """The store routed 3 of 4 pieces; the Technician got all 4: the 4th goes on a new note."""
    gs_id, _ = await _locked(client, storage, actors, masters, [(products["DT"], 5)])
    gen = await _generate(client, rm, [gs_id])
    slip = next(s for s in gen.json()["slips"] if s["store"]["code"] == "DT")
    assert (await _ack(client, stores.dt, slip["id"])).status_code == 200
    item = next(
        i
        for i in (await _view(client, stores.dt, gs_id)).json()["items"]
        if i["store"]["code"] == "DT"
    )
    lines = [
        {**_line(item, 0, "REPAIR", 3), "sub_reason_code": "REPAIR"},
        {**_line(item, 1, "REPAIR", 1), "sub_reason_code": "REPAIR"},
    ]
    res = await _route(client, stores.dt, gs_id, str(slip["store"]["id"]), lines)
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    din_lines = (
        await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(stores.dt))
    ).json()["lines"]
    by_cond = {ln["source_bucket_field_id"]: ln for ln in din_lines}
    sline = by_cond[item["conditions"][0]["field_id"]]
    oline = by_cond[item["conditions"][1]["field_id"]]
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    res = await client.post(
        f"{WORK}/{din['id']}/count-dispute",
        json=_counts(sline, oline, 4, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    res = await _resolve(client, stores.dt, din["id"], {"resolution": "CORRECT"})
    assert res.status_code == 200, res.text
    c = as_admin(db_conn)
    extra = c.execute(
        text(
            """select r.id::text, r.department_code, rl.qty_sent, rl.sub_reason_code
                 from public.department_count_disputes d
                 join public.department_routings r on r.id = d.extra_routing_id
                 join public.department_routing_lines rl on rl.routing_id = r.id
                where d.routing_id = :d"""
        ),
        {"d": din["id"]},
    ).one()
    assert tuple(extra[1:]) == ("REPAIR", 1, "REPAIR")
    c.execute(text("set constraints all immediate"))
    c.execute(text("set constraints all deferred"))
    # Both notes are received with their own counts.
    work = {w["routing"]["id"]: w for w in (await client.get(WORK, headers=_auth(tech))).json()}
    assert work[din["id"]]["can_acknowledge"] and work[extra[0]]["can_acknowledge"]
    res = await client.post(
        f"{WORK}/{din['id']}/acknowledge",
        json=_counts(sline, oline, 3, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    xline = work[extra[0]]["routing"]["lines"][0]
    res = await client.post(
        f"{WORK}/{extra[0]}/acknowledge",
        json={"counts": [{"routing_line_id": xline["id"], "counted_qty": 1}]},
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text


@pytest.mark.usefixtures("dec99")
async def test_counts_stand_and_db_guards(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    _gs, din, sline, oline = await _at_technician(
        client, storage, actors, masters, products, rm, stores
    )
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    # Extra pieces the store does not have cannot be issued: the correction is refused.
    res = await client.post(
        f"{WORK}/{din['id']}/count-dispute",
        json=_counts(sline, oline, 5, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    c = as_admin(db_conn)
    dispute = c.execute(
        text("select id from public.department_count_disputes where routing_id = :d"),
        {"d": din["id"]},
    ).scalar_one()
    heads = {
        r["code"]: r["id"]
        for r in fetch_all(c, "select code, id::text as id from public.department_outcome_heads")
    }

    # DB: a correction receipt that is not exactly the shortfall (here: nothing is short) and the
    # head on an ordinary receipt are refused.
    for receipt_dispute, code in (
        (dispute, "COUNT_CORRECTION_MISMATCH"),
        (None, "COUNT_CORRECTION_MISMATCH|HANDSHAKE_REQUIRED"),
    ):
        c.execute(text("savepoint dec100"))
        # as the DT store user (the receipt guard: only the routing store receives)
        c.execute(text("select set_config('app.user_id', :u, true)"), {"u": str(stores.dt_id)})
        with pytest.raises(DBAPIError, match=code):
            rec = c.execute(
                text(
                    """insert into public.department_receipts
                         (receipt_no, routing_id, count_dispute_id)
                       values ('T-DEC100', :d, :x) returning id"""
                ),
                {"d": din["id"], "x": receipt_dispute},
            ).scalar_one()
            c.execute(
                text(
                    """insert into public.department_receipt_lines
                         (receipt_id, routing_line_id, outcome_head_id, quantity,
                          condition_field_id)
                       values (:r, :l, :h, 1, :f)"""
                ),
                {
                    "r": rec,
                    "l": sline["id"],
                    "h": heads["COUNT_NOT_SENT"],
                    "f": sline["source_bucket_field_id"],
                },
            )
            c.execute(text("set constraints all immediate"))
        c.execute(text("rollback to savepoint dec100"))
    c.execute(text("savepoint dec100"))
    with pytest.raises(DBAPIError, match="DEC-100"):
        c.execute(
            text(
                """insert into public.department_count_dispute_lines
                     (dispute_id, routing_line_id, sent_qty, counted_qty)
                   values (:x, :l, 9, 1)"""
            ),
            {"x": dispute, "l": oline["id"]},
        )
    c.execute(text("rollback to savepoint dec100"))

    res = await _resolve(client, stores.dt, din["id"], {"resolution": "CORRECT"})
    assert res.status_code in (409, 422), res.text
    still = c.execute(
        text("select status from public.department_count_disputes where id = :x"), {"x": dispute}
    ).scalar_one()
    assert still == "OPEN"

    # The counts stand: resolved with the store's note; the Technician recounts and receives.
    res = await _resolve(
        client, stores.dt, din["id"], {"resolution": "COUNTS_STAND", "note": "Sent 4 + 1, recount"}
    )
    assert res.status_code == 200, res.text
    assert (res.json()["status"], res.json()["resolution_note"]) == (
        "COUNTS_STAND",
        "Sent 4 + 1, recount",
    )
    res = await _resolve(client, stores.dt, din["id"], {"resolution": "CORRECT"})
    assert res.status_code == 409 and res.json()["error"]["code"] == "NO_OPEN_COUNT_DISPUTE"
    res = await client.post(
        f"{WORK}/{din['id']}/acknowledge",
        json=_counts(sline, oline, 4, 1),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
