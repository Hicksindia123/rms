"""DEC-82 (user request 2026-12-08): Admin screen for the received-back heads.

* List / tree for `config:view`; create / update for `config:configure` only.
* Create is idempotent (Idempotency-Key); the code is unique and immutable (G-18, DB trigger).
* "Forces Not Allowed" cannot be combined with Wastage / Back to routing (service + DB CHECK).
* The scope (category / sub-category) drives rms_private.outcome_head_ids_for_item at once.
* Every change is in the config change log.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.test_gate_inward import _auth
from tests.integration.test_itemization import key

BASE = "/api/v1/config/outcome-heads"


def _scope(db_conn: Connection) -> tuple[str, str, str]:
    """A category without heads of its own + a new sub-category of it (rolled back with the test),
    and another category: (category id, sub-category id, other category id)."""
    c = as_admin(db_conn)
    cat = c.execute(
        text(
            """select c.id::text from public.product_categories c
                where not exists (
                        select 1 from public.department_outcome_head_categories m
                         where m.category_id = c.id
                            or m.subcategory_id in (select s.id from public.product_subcategories s
                                                     where s.category_id = c.id))
                order by c.code limit 1"""
        )
    ).scalar_one()
    sub = c.execute(
        text(
            """insert into public.product_subcategories (category_id, code, name)
               values (cast(:c as uuid), 'DEC82_TEST_SUB', 'DEC-82 test sub-category')
               returning id::text"""
        ),
        {"c": cat},
    ).scalar_one()
    other = c.execute(
        text("select id::text from public.product_categories where id <> :c order by code limit 1"),
        {"c": cat},
    ).scalar_one()
    return cat, sub, other


def _heads_for(db_conn: Connection, cat: str, sub: str | None) -> set[str]:
    rows = as_admin(db_conn).execute(
        text(
            """select h.code from public.department_outcome_heads h
                where h.id in (select rms_private.outcome_head_ids_for_item(
                                 cast(:c as uuid), cast(:s as uuid)))"""
        ),
        {"c": cat, "s": sub},
    )
    return {r[0] for r in rows}


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Ada Admin"))


async def _create(client: AsyncClient, token: str, body: dict[str, Any], idem: str) -> Any:
    return await client.post(BASE, json=body, headers=_auth(token, idem))


async def test_create_scope_update_and_history(
    client: AsyncClient, admin: str, db_conn: Connection
) -> None:
    cat, sub, other = _scope(db_conn)
    idem = key()
    body = {
        "label": "  Calibrated   OK ",
        "description": "Back from calibration, working",
        "category_ids": [cat],
    }
    res = await _create(client, admin, body, idem)
    assert res.status_code == 201, res.text
    head = res.json()
    assert (head["code"], head["label"], head["is_active"]) == (
        "CALIBRATED_OK",
        "Calibrated OK",
        True,
    )
    assert [c["id"] for c in head["categories"]] == [cat]
    # Replay: same answer, nothing created twice.
    again = await _create(client, admin, body, idem)
    assert again.status_code == 201
    assert again.headers.get("Idempotency-Replayed") == "true"
    assert again.json()["id"] == head["id"]
    # The category now uses only its own head; another category is unaffected.
    assert _heads_for(db_conn, cat, None) == {"CALIBRATED_OK"}
    assert "CALIBRATED_OK" not in _heads_for(db_conn, other, None)

    dup = await _create(client, admin, {"label": "Calibrated OK"}, key())
    assert dup.status_code == 409, dup.text
    assert dup.json()["error"]["code"] == "DUPLICATE_CODE"

    # Narrow it to one sub-category, require a weight, relabel.
    res = await client.patch(
        f"{BASE}/{head['id']}",
        json={
            "label": "Calibrated (weighed)",
            "requires_weight": True,
            "category_ids": [],
            "subcategory_ids": [sub],
            "reason": "Only this sub-category",
        },
        headers=_auth(admin),
    )
    assert res.status_code == 200, res.text
    out = res.json()
    assert (out["label"], out["requires_weight"], out["categories"]) == (
        "Calibrated (weighed)",
        True,
        [],
    )
    assert [s["id"] for s in out["subcategories"]] == [sub]
    assert _heads_for(db_conn, cat, sub) == {"CALIBRATED_OK"}
    assert "CALIBRATED_OK" not in _heads_for(db_conn, cat, None)

    # Deactivate: listed, flagged inactive; the tree counts only active heads.
    res = await client.patch(
        f"{BASE}/{head['id']}", json={"is_active": False}, headers=_auth(admin)
    )
    assert res.status_code == 200, res.text
    assert res.json()["is_active"] is False
    listed = {h["code"]: h for h in (await client.get(BASE, headers=_auth(admin))).json()}
    assert listed["CALIBRATED_OK"]["is_active"] is False
    tree = (await client.get(f"{BASE}/tree", headers=_auth(admin))).json()
    node = next(c for c in tree if c["id"] == cat)
    assert next(s for s in node["subcategories"] if s["id"] == sub)["active_head_count"] == 0

    actions = [
        r[0]
        for r in as_admin(db_conn).execute(
            text(
                """select action from public.config_change_log
                    where entity_type = 'outcome_head' and entity_id = :i order by id"""
            ),
            {"i": head["id"]},
        )
    ]
    assert actions == ["OUTCOME_HEAD_CREATE", "OUTCOME_HEAD_UPDATE", "OUTCOME_HEAD_UPDATE"]


async def test_flag_conflict_and_unknown_scope(client: AsyncClient, admin: str) -> None:
    res = await _create(
        client, admin, {"label": "Scrap NA", "is_wastage": True, "forces_not_allowed": True}, key()
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "HEAD_FLAGS_CONFLICT"
    res = await _create(
        client,
        admin,
        {"label": "Nowhere", "category_ids": ["00000000-0000-0000-0000-000000000001"]},
        key(),
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "SCOPE_NOT_FOUND"


async def test_update_keeps_flag_rule_with_current_values(client: AsyncClient, admin: str) -> None:
    res = await _create(client, admin, {"label": "Locked NA", "forces_not_allowed": True}, key())
    assert res.status_code == 201, res.text
    res = await client.patch(
        f"{BASE}/{res.json()['id']}", json={"returns_to_routing": True}, headers=_auth(admin)
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "HEAD_FLAGS_CONFLICT"


async def test_permissions(client: AsyncClient, users: UserFactory, make_token: JwtFactory) -> None:
    gate = make_token(users.create(roles=["GATE_INWARD"], full_name="Gina Gate"))
    assert (await client.get(BASE, headers=_auth(gate))).status_code == 403
    res = await _create(client, gate, {"label": "Not mine"}, key())
    assert res.status_code == 403, res.text


def test_db_keeps_the_code(db_conn: Connection) -> None:
    c = as_admin(db_conn)
    with pytest.raises(DBAPIError, match="G-18"), c.begin_nested():
        c.execute(
            text(
                """update public.department_outcome_heads set code = code || '_X'
                    where id = (select id from public.department_outcome_heads limit 1)"""
            )
        )
