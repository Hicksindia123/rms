"""DEC-92 P2 (user spec + answers 2026-12-18): Allowed / Not Allowed by the Intermediate Store RI
right after the categorisation lock - a HARD GATE before the transfer slips.

* GET /gs/{id}/verdicts lists every live item line and condition split; the pending slip list
  shows verdict_required / verdict_finalised.
* POST /gs/{id}/verdicts/finalise (Idempotency-Key) decides every line in one transaction; only RI
  (item_verdicts.create) or the Super Admin; refused for missing lines and qty above the line.
* No transfer slip before the verdict (service 409 VERDICT_NOT_FINALISED; the DB trigger is proven
  in supabase/tests/61_dec92_p2_verdict_gate.test.sql).
* The store analysis keeps the verdict per item: RI's Not Allowed pieces stay Not Allowed, Allowed
  pieces only become Not Allowed when they came back Non-Working (DEC-78) - service 422
  VERDICT_NOT_KEPT and the deferred DB check gs_store_analysis_verdict_check.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import (
    _finalise_verdict,
    _generate,
    _locked,
    _status,
    mgmt,
    products,
    rm,
)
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


async def _verdicts(client: AsyncClient, token: str, gs_id: str) -> Any:
    return await client.get(f"/api/v1/gs/{gs_id}/verdicts", headers=_auth(token))


async def test_ri_verdict_gates_the_transfer_slips(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    gs_id, _ = await _locked(
        client, storage, actors, masters, [(products["DT"], 3), (products["RI"], 2)]
    )
    view = (await _verdicts(client, rm, gs_id)).json()
    assert view["verdict_required"] and not view["finalised"] and view["can_edit"]
    assert view["labels"] == {"allowed": "Allowed", "not_allowed": "Not Allowed"}
    assert view["total_qty"] == 5 and all(ln["not_allowed_qty"] is None for ln in view["lines"])
    assert {ln["store_code"] for ln in view["lines"]} == {"DT", "RI"}

    pending = (await client.get("/api/v1/transfer-slips/pending", headers=_auth(rm))).json()
    row = next(p for p in pending if p["gs_id"] == gs_id)
    assert row["verdict_required"] and not row["verdict_finalised"]

    # HARD GATE: no slip before the verdict.
    res = await client.post(
        "/api/v1/transfer-slips", json={"gs_ids": [gs_id]}, headers=_auth(rm, key())
    )
    assert res.status_code == 409 and res.json()["error"]["code"] == "VERDICT_NOT_FINALISED"

    # Only RI decides: not the Executive, not a store user of another store.
    all_allowed = {
        "lines": [
            {
                "gs_item_id": ln["gs_item_id"],
                "condition_field_id": ln["condition_field_id"],
                "not_allowed_qty": 0,
            }
            for ln in view["lines"]
        ]
    }
    for roles in (["INWARD_VERIFIER"], ["ISTORE_DT"]):
        other = make_token(users.create(roles=roles))
        res = await client.post(
            f"/api/v1/gs/{gs_id}/verdicts/finalise", json=all_allowed, headers=_auth(other, key())
        )
        assert res.status_code == 403, res.text

    lines = view["lines"]
    first = lines[0]
    missing = await client.post(
        f"/api/v1/gs/{gs_id}/verdicts/finalise",
        json={
            "lines": [
                {
                    "gs_item_id": first["gs_item_id"],
                    "condition_field_id": first["condition_field_id"],
                    "not_allowed_qty": 0,
                }
            ]
        },
        headers=_auth(rm, key()),
    )
    assert missing.status_code == 422 and missing.json()["error"]["code"] == "LINES_MISSING"
    too_many = await client.post(
        f"/api/v1/gs/{gs_id}/verdicts/finalise",
        json={
            "lines": [
                {
                    "gs_item_id": ln["gs_item_id"],
                    "condition_field_id": ln["condition_field_id"],
                    "not_allowed_qty": ln["qty"] + 1,
                }
                for ln in lines
            ]
        },
        headers=_auth(rm, key()),
    )
    assert too_many.status_code == 422
    assert too_many.json()["error"]["code"] == "VERDICT_QTY_TOO_HIGH"

    # RI decides 1 DT piece Not Allowed, the rest Allowed (idempotent replay).
    idem = key()
    body = {
        "lines": [
            {
                "gs_item_id": ln["gs_item_id"],
                "condition_field_id": ln["condition_field_id"],
                "not_allowed_qty": 1 if ln is first else 0,
            }
            for ln in lines
        ]
    }
    done = await client.post(
        f"/api/v1/gs/{gs_id}/verdicts/finalise", json=body, headers=_auth(rm, idem)
    )
    assert done.status_code == 200, done.text
    replay = await client.post(
        f"/api/v1/gs/{gs_id}/verdicts/finalise", json=body, headers=_auth(rm, idem)
    )
    assert replay.headers.get("Idempotency-Replayed") == "true"
    out = done.json()
    assert out["finalised"] and out["finalised_by_name"]
    assert (out["allowed_qty"], out["not_allowed_qty"]) == (4, 1)
    stored = db_conn.execute(
        text(
            "select sum(allowed_qty), sum(not_allowed_qty) from public.gs_item_verdicts"
            " where gs_id = :g"
        ),
        {"g": gs_id},
    ).one()
    assert tuple(stored) == (4, 1)

    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    assert _status(db_conn, gs_id) == "TRANSFER_SLIP_GENERATED"
    # Once the goods are on slips the verdict is fixed.
    again = await _finalise_verdict(client, rm, gs_id)
    assert again.status_code == 409
    assert not (await _verdicts(client, rm, gs_id)).json()["can_edit"]


async def test_complete_sales_return_and_legacy_goods_slips_need_no_verdict(
    db_conn: Connection,
) -> None:
    """A goods slip locked before DEC-92 keeps verdict_required = false (default), and the lock
    stamps it only for Replacement (RO) goods slips."""
    src = db_conn.execute(
        text("select pg_get_functiondef('rms_private.goods_slips_verdict_stamp'::regproc)")
    ).scalar_one()
    assert "new.category_code = 'RO'" in src
    default = db_conn.execute(
        text(
            "select column_default from information_schema.columns"
            " where table_name = 'goods_slips' and column_name = 'verdict_required'"
        )
    ).scalar_one()
    assert default == "false"


async def test_store_analysis_keeps_ri_verdict(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
) -> None:
    # RI: 1 of the 3 DT pieces Not Allowed.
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
    state = (await _state(client, stores.dt, r.gs_id)).json()
    dt = _item(state, "DT")
    assert (dt["ri_allowed_qty"], dt["ri_not_allowed_qty"]) == (2, 1)

    async def refused(lines: list[dict[str, Any]]) -> str:
        res = await _submit(client, stores.dt, r.gs_id, r.dt_store, lines)
        assert res.status_code == 422, res.text
        return str(res.json()["error"]["code"])

    # RI's Not Allowed never becomes Allowed at the store ...
    allowed_all = [_decide(dt, 0, SEND_NEW=2), _decide(dt, 1, SEND_REPAIRED=1)]
    assert await refused(allowed_all) == "VERDICT_NOT_KEPT"
    # ... and RI's Allowed pieces do not become Not Allowed (nothing came back Non-Working).
    too_strict = [_decide(dt, 0, NOT_ALLOWED=2), _decide(dt, 1, SEND_REPAIRED=1)]
    assert await refused(too_strict) == "VERDICT_NOT_KEPT"

    # Kept: Not Allowed 1, Allowed 2 (split between Send New / Send Repaired).
    ok = [_decide(dt, 0, SEND_NEW=1, NOT_ALLOWED=1), _decide(dt, 1, SEND_REPAIRED=1)]
    res = await _submit(client, stores.dt, r.gs_id, r.dt_store, ok)
    assert res.status_code == 200, res.text


async def test_db_keeps_ri_not_allowed_at_the_store_analysis(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The deferred DB check gs_store_analysis_verdict_check refuses a store submission that
    turns RI's Not Allowed pieces into Allowed (service check switched off for this test)."""
    from app.modules.item_verdicts import service as verdict_service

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
    monkeypatch.setattr(verdict_service, "check_store_not_allowed", lambda **_: None)
    as_admin(db_conn).execute(text("set constraints gs_store_analysis_verdict_check immediate"))
    res = await _submit(
        client,
        stores.dt,
        r.gs_id,
        r.dt_store,
        [_decide(dt, 0, SEND_NEW=2), _decide(dt, 1, SEND_REPAIRED=1)],
    )
    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "VERDICT_NOT_KEPT"
