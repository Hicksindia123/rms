"""DEC-92 P5 (user spec 2026-12-18, sections 7-9): ledgers and the post-receipt disposition.

* A Not Repaired piece of a mercury-bearing item (Enclosed Oval in the test seed) goes to the
  mercury ledger (MERCURY_PENDING) when the store confirms the department's report; a Not
  Repaired piece of another item stays in the store, held for dismantling (Not Repaired ledger).
* Pieces routed with no work to a wastage department are destroyed (Wastage ledger).
* GET /offline-ledgers/summary shows per item type: received, repaired, not repaired, wastage,
  mercury pending; the store analysis shows the disposition per item.

The departments' handshake roles / sub-reasons are configuration set inside the test (rolled
back), as in test_dec92_p3_department_handshake.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec92_p3_department_handshake import (
    _op_at_store,
    grading_handshake,
)
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, _locked, mgmt, products, rm
from tests.integration.gate_v4.test_p6_store_acknowledgement import _ack
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    _line,
    _route,
    _view,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _rl
from tests.integration.gate_v4.test_p9_store_analysis import _item, _state
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

# fixtures re-used from the P3 / P5 / P7 tests
__all__ = ["dec59", "grading_handshake", "mgmt", "products", "rm", "routing_products", "stores"]

WORK = "/api/v1/department-routing/work"
LEDGERS = "/api/v1/offline-ledgers"


async def _handshake(
    client: AsyncClient,
    worker: str,
    store_token: str,
    din_id: str,
    lines: list[dict[str, Any]],
) -> None:
    """The department acknowledges and reports; the store confirms the report."""
    assert (
        await client.post(f"{WORK}/{din_id}/acknowledge", headers=_auth(worker, key()))
    ).status_code == 200
    rep = await client.post(
        f"{WORK}/{din_id}/report", json={"lines": lines}, headers=_auth(worker, key())
    )
    assert rep.status_code == 200, rep.text
    conf = await client.post(
        f"/api/v1/department-routing/store/routings/{din_id}/confirm-report",
        json={},
        headers=_auth(store_token, key()),
    )
    assert conf.status_code == 200, conf.text


@pytest.mark.usefixtures("grading_handshake")
async def test_mercury_not_repaired_to_the_mercury_ledger_and_wastage(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    gs_id, item, store_id = await _op_at_store(
        client, storage, actors, masters, routing_products, rm, stores
    )
    n0, n1 = (c["current_qty"] for c in item["conditions"][:2])
    assert (n0, n1) == (2, 1)
    res = await _route(
        client,
        stores.op,
        gs_id,
        store_id,
        [
            {**_line(item, 0, "GRADING", n0), "sub_reason_code": "SORTING"},
            _line(item, 1, "WASTE_MANAGEMENT", n1),
        ],
    )
    assert res.status_code == 200, res.text
    din = next(d for d in res.json()["dins"] if d["department_code"] == "GRADING")
    rline = (
        await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(stores.op))
    ).json()["lines"][0]
    cond = item["conditions"][0]["field_id"]
    heads = await _heads(client, stores.op)
    prod = make_token(users.create(roles=["PRODUCTION_USER"], full_name="Prod"))
    await _handshake(
        client,
        prod,
        stores.op,
        din["id"],
        [_rl(rline, heads["REPAIRED"], 1, cond), _rl(rline, heads["NOT_REPAIRED"], 1, cond)],
    )

    # The Not Repaired Oval piece (mercury-bearing) is in the mercury ledger, not the store.
    booked = fetch_all(
        db_conn, "select qty from public.mercury_ledger_pieces where gs_id = :g", g=gs_id
    )
    assert [b["qty"] for b in booked] == [1]
    led = (await client.get(f"{LEDGERS}/summary", headers=_auth(rm))).json()
    oval = next(t for t in led["item_types"] if t["received_qty"] >= 3 and t["mercury_pending_qty"])
    assert (oval["repaired_qty"], oval["not_repaired_qty"], oval["mercury_pending_qty"]) == (
        1,
        0,
        1,
    )
    assert oval["wastage_qty"] >= 1
    waste = (await client.get(f"{LEDGERS}/wastage", headers=_auth(rm))).json()
    assert any(w["gs_id"] == gs_id and w["quantity"] == n1 for w in waste)

    # The store analysis shows where the pieces stand.
    state = (await _state(client, stores.op, gs_id)).json()
    assert _item(state, "OP")["disposition"] == {"REPAIRED": 1, "MERCURY": 1, "WASTAGE": 1}


async def test_not_repaired_held_for_dismantling(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    c = as_admin(db_conn)
    c.execute(
        text(
            """update public.system_settings
                  set value = value || '{"REPACKAGING": "TECHNICIAN"}'::jsonb
                where key = 'department.receiving_roles'"""
        )
    )
    c.execute(
        text(
            """insert into public.department_sub_reasons (department_code, code, label)
               values ('REPACKAGING', 'REPACK', 'Repack')"""
        )
    )
    gs_id, _ = await _locked(client, storage, actors, masters, [(routing_products["DT"], 3)])
    gen = await _generate(client, rm, [gs_id])
    slip = next(s for s in gen.json()["slips"] if s["store"]["code"] == "DT")
    assert (await _ack(client, stores.dt, slip["id"])).status_code == 200
    view = (await _view(client, stores.dt, gs_id)).json()
    item = next(i for i in view["items"] if i["store"]["code"] == "DT")
    n0 = item["conditions"][0]["current_qty"]
    res = await _route(
        client,
        stores.dt,
        gs_id,
        str(slip["store"]["id"]),
        [{**_line(item, 0, "REPACKAGING", n0), "sub_reason_code": "REPACK"}],
    )
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    rline = (
        await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(stores.dt))
    ).json()["lines"][0]
    heads = await _heads(client, stores.dt)
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Tech"))
    cond = item["conditions"][0]["field_id"]
    await _handshake(
        client, tech, stores.dt, din["id"], [_rl(rline, heads["NOT_REPAIRED"], n0, cond)]
    )

    # Not mercury-bearing: held for dismantling in the store, not in the mercury ledger.
    assert not fetch_all(
        db_conn, "select 1 from public.mercury_ledger_pieces where gs_id = :g", g=gs_id
    )
    nr = (await client.get(f"{LEDGERS}/not-repaired", headers=_auth(rm))).json()
    assert [(r["gs_id"], r["quantity"]) for r in nr if r["gs_id"] == gs_id] == [(gs_id, n0)]
    state = (await _state(client, stores.dt, gs_id)).json()
    assert _item(state, "DT")["disposition"] == {"NOT_REPAIRED": n0}
    # Only ledger readers see the ledgers.
    executive = make_token(users.create(roles=["INWARD_VERIFIER"]))
    assert (await client.get(f"{LEDGERS}/summary", headers=_auth(executive))).status_code == 403
