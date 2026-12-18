"""DEC-92 P2b (user spec 2026-12-18, section 4): after the Allowed / Not Allowed verdict the
Intermediate Store RI may act on a party objection for ANY item (Allowed or Not Allowed): a new
replacement piece or a Credit Note, escalated for Management approval.

The DEC-75 path is reused (POST /store-analysis/gs/{id}/management-approval): RI (holder of
item_verdicts.create) may send the pieces of any store's item, once that store submitted its
analysis. A user of another store still cannot; the Executive cannot. The DB guards
(gs_management_request_lines_guard, gs_management_approval_requests_guard) carry the same branch.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import mgmt, products, rm
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p9_store_analysis import _decide, _item, _ready, _state, _submit
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

# fixtures re-used from the P5 / P7 tests
__all__ = ["dec59", "mgmt", "products", "rm", "routing_products", "stores"]

SA = "/api/v1/store-analysis"


def _mline(item: dict[str, Any], group: int, frm: str, proposed: str, qty: int) -> dict[str, Any]:
    g = item["groups"][group]
    return {
        "gs_item_id": item["gs_item_id"],
        "condition_field_id": g["condition_field_id"],
        "from_action_code": frm,
        "proposed_action_code": proposed,
        "qty": qty,
    }


async def _send(client: AsyncClient, token: str, gs_id: str, lines: list[dict[str, Any]]) -> Any:
    return await client.post(
        f"{SA}/gs/{gs_id}/management-approval",
        json={"lines": lines, "reason": "Party objects"},
        headers=_auth(token, key()),
    )


async def test_ri_sends_a_party_objection_for_another_stores_item(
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
    # RI: 1 of the 3 DT pieces Not Allowed (the goods are at store DT = User 2, not at RI).
    r = await _ready(
        client,
        storage,
        actors,
        masters,
        routing_products,
        rm,
        stores,
        verdict_na={routing_products["DT"]: 1},
    )
    dt = _item((await _state(client, stores.dt, r.gs_id)).json(), "DT")
    objection = [_mline(dt, 0, "NOT_ALLOWED", "ISSUE_CN", 1)]

    # Not before DT submitted its analysis (the pieces have no decision yet).
    early = await _send(client, rm, r.gs_id, objection)
    assert early.status_code == 409 and early.json()["error"]["code"] == "ANALYSIS_NOT_SUBMITTED"

    done = await _submit(
        client,
        stores.dt,
        r.gs_id,
        r.dt_store,
        [_decide(dt, 0, SEND_NEW=1, NOT_ALLOWED=1), _decide(dt, 1, SEND_REPAIRED=1)],
    )
    assert done.status_code == 200, done.text

    # RI sees every store's items and may send them.
    view = (await _state(client, rm, r.gs_id)).json()
    assert view["handles_party_actions"] is True
    assert r.dt_store in view["approval_store_ids"]

    # A user of another store (OP) cannot; the Executive cannot.
    other = await _send(client, stores.op, r.gs_id, objection)
    assert other.status_code == 403, other.text
    executive = make_token(users.create(roles=["INWARD_VERIFIER"]))
    assert (await _send(client, executive, r.gs_id, objection)).status_code == 403

    # RI: the party objects to the Not Allowed piece -> Credit Note proposal for Management.
    sent = await _send(client, rm, r.gs_id, objection)
    assert sent.status_code == 200, sent.text
    lines = sent.json()["request_lines"]
    assert [(ln["from_action_code"], ln["proposed_action_code"], ln["qty"]) for ln in lines] == [
        ("NOT_ALLOWED", "ISSUE_CN", 1)
    ]
    assert sent.json()["open_approval_request"]["status"] == "OPEN"

    # An Allowed piece too (Send New -> Credit Note), joining the same OPEN request.
    more = await _send(client, rm, r.gs_id, [_mline(dt, 0, "SEND_NEW", "ISSUE_CN", 1)])
    assert more.status_code == 200, more.text
    assert len(more.json()["request_lines"]) == 2
    requested_by = db_conn.execute(
        text(
            "select count(distinct requested_by) from public.gs_management_request_lines"
            " where gs_id = :g"
        ),
        {"g": r.gs_id},
    ).scalar_one()
    assert requested_by == 1


def test_db_guards_let_ri_send_any_store_s_pieces(db_conn: Connection) -> None:
    for fn in ("gs_management_request_lines_guard", "gs_management_approval_requests_guard"):
        src = db_conn.execute(
            text(f"select pg_get_functiondef('rms_private.{fn}'::regproc)")
        ).scalar_one()
        assert "user_holds_permission(v_actor, 'item_verdicts', 'create')" in src, fn
        assert "user_acts_for_store(v_actor" in src, fn
