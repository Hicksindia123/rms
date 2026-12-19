"""DEC-92 (user request 2026-12-19): Admin screens for the department reasons and the head
dispositions.

* Department reasons: list per department (with the handshake role), add to a work department
  (idempotent), relabel / reorder / deactivate; the code and department never change and a reason
  is never deleted (DB trigger); no reasons for "no work" / wastage departments; config:configure
  only; every change in the config change log.
* Head disposition: set / clear on Received-Back Heads; not with Wastage / Back to routing; never on
  a system head. The disposition is snapshotted on each receipt line, so a later change does not
  rewrite the store analysis or the ledgers.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import products, rm
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p9_store_analysis import _item, _op_back, _ready, _state
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["dec59", "products", "rm", "routing_products", "stores"]

REASONS = "/api/v1/config/department-reasons"
HEADS = "/api/v1/config/outcome-heads"


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Ada Admin"))


def _dept(listing: list[dict[str, Any]], code: str) -> dict[str, Any]:
    return next(d for d in listing if d["code"] == code)


def _changes(db_conn: Connection, entity_id: str) -> list[str]:
    rows = fetch_all(
        as_admin(db_conn),
        """select action from public.config_change_log
            where entity_type = 'department_sub_reason' and entity_id = :i order by changed_at""",
        i=entity_id,
    )
    return [r["action"] for r in rows]


async def test_department_reasons_admin(
    client: AsyncClient, admin: str, db_conn: Connection
) -> None:
    res = await client.get(REASONS, headers=_auth(admin))
    assert res.status_code == 200, res.text
    listing = res.json()
    repair = _dept(listing, "REPAIR")
    assert [r["code"] for r in repair["reasons"]] == ["REPAIR", "INSPECTION"]
    assert repair["handshake_role_code"] == "TECHNICIAN" and repair["accepts_reasons"]
    assert _dept(listing, "STORE")["accepts_reasons"] is False  # no work
    assert _dept(listing, "WASTE_MANAGEMENT")["accepts_reasons"] is False  # wastage
    production = _dept(listing, "PRODUCTION")  # reasons only (test seed has no library row)
    mercury = next(r for r in production["reasons"] if r["code"] == "MERCURY_EXTRACTION")
    assert mercury["books_mercury_ledger"] is True

    # Add (idempotent replay), then a duplicate code and wrong departments are refused.
    idem = key()
    body = {"department_code": "REPAIR", "label": "Calibration  check"}
    first = await client.post(REASONS, json=body, headers=_auth(admin, idem))
    assert first.status_code == 201, first.text
    created = first.json()
    assert (created["code"], created["label"], created["is_active"]) == (
        "CALIBRATION_CHECK",
        "Calibration check",
        True,
    )
    assert created["sort_order"] == 30  # after Repair 10, Inspection 20
    replay = await client.post(REASONS, json=body, headers=_auth(admin, idem))
    assert replay.status_code == 201 and replay.json() == created
    dup = await client.post(REASONS, json=body, headers=_auth(admin, key()))
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "DUPLICATE_CODE"
    store = await client.post(
        REASONS, json={"department_code": "STORE", "label": "X"}, headers=_auth(admin, key())
    )
    assert store.status_code == 422
    assert store.json()["error"]["code"] == "DEPARTMENT_TAKES_NO_REASONS"
    unknown = await client.post(
        REASONS, json={"department_code": "NOPE", "label": "X"}, headers=_auth(admin, key())
    )
    assert unknown.status_code == 422 and unknown.json()["error"]["code"] == "DEPARTMENT_NOT_FOUND"

    # Relabel, reorder, deactivate; the routing options follow (active only, in order).
    upd = await client.patch(
        f"{REASONS}/{created['id']}",
        json={"label": "Calibration", "sort_order": 5, "is_active": False, "reason": "rename"},
        headers=_auth(admin),
    )
    assert upd.status_code == 200, upd.text
    assert (upd.json()["label"], upd.json()["sort_order"], upd.json()["is_active"]) == (
        "Calibration",
        5,
        False,
    )
    active = fetch_all(
        as_admin(db_conn),
        """select code from public.department_sub_reasons
            where department_code = 'REPAIR' and is_active order by sort_order""",
    )
    assert [r["code"] for r in active] == ["REPAIR", "INSPECTION"]
    assert _changes(db_conn, created["id"]) == [
        "DEPARTMENT_REASON_CREATE",
        "DEPARTMENT_REASON_UPDATE",
    ]
    # Unknown fields (the code) are ignored, never applied.
    same = await client.patch(
        f"{REASONS}/{created['id']}", json={"code": "OTHER"}, headers=_auth(admin)
    )
    assert same.status_code == 200 and same.json()["code"] == "CALIBRATION_CHECK"


async def test_department_reasons_permissions(
    client: AsyncClient, users: UserFactory, make_token: JwtFactory
) -> None:
    gate = make_token(users.create(roles=["GATE_INWARD"], full_name="Gina Gate"))
    assert (await client.get(REASONS, headers=_auth(gate))).status_code == 403
    res = await client.post(
        REASONS, json={"department_code": "REPAIR", "label": "X"}, headers=_auth(gate, key())
    )
    assert res.status_code == 403


def test_db_keeps_reason_code_and_rows(db_conn: Connection) -> None:
    """Rule e: the code / department never change and a reason is never deleted (DB trigger,
    even for the database owner)."""
    c = as_admin(db_conn)
    for sql in (
        "update public.department_sub_reasons set code = 'X' where code = 'INSPECTION'",
        "update public.department_sub_reasons set department_code = 'X' where code = 'INSPECTION'",
        "delete from public.department_sub_reasons where code = 'INSPECTION'",
    ):
        nested = c.begin_nested()
        with pytest.raises(DBAPIError, match="DEC-92"):
            c.execute(text(sql))
        nested.rollback()


async def test_head_disposition_rules(client: AsyncClient, admin: str) -> None:
    heads = {h["code"]: h for h in (await client.get(HEADS, headers=_auth(admin))).json()}
    assert heads["REPAIRED"]["disposition"] == "REPAIRED"
    assert heads["MERCURY_PENDING"]["is_system"] is True

    # Set, then clear (null) the disposition of a head.
    cleaned = heads["CLEANED"]
    res = await client.patch(
        f"{HEADS}/{cleaned['id']}", json={"disposition": "REPAIRED"}, headers=_auth(admin)
    )
    assert res.status_code == 200 and res.json()["disposition"] == "REPAIRED"
    res = await client.patch(
        f"{HEADS}/{cleaned['id']}", json={"disposition": None}, headers=_auth(admin)
    )
    assert res.status_code == 200 and res.json()["disposition"] is None
    # Not sent = unchanged.
    res = await client.patch(
        f"{HEADS}/{cleaned['id']}", json={"sort_order": 7}, headers=_auth(admin)
    )
    assert res.json()["disposition"] is None

    # Wastage / Back to routing pieces do not stay in the store: no disposition.
    for code in ("WASTAGE", "RE_ROUTE"):
        bad = await client.patch(
            f"{HEADS}/{heads[code]['id']}", json={"disposition": "FRESH"}, headers=_auth(admin)
        )
        assert bad.status_code == 422, code
        assert bad.json()["error"]["code"] == "HEAD_DISPOSITION_CONFLICT"
    flip = await client.patch(
        f"{HEADS}/{heads['REPAIRED']['id']}", json={"is_wastage": True}, headers=_auth(admin)
    )
    assert flip.status_code == 422 and flip.json()["error"]["code"] == "HEAD_DISPOSITION_CONFLICT"
    system = await client.patch(
        f"{HEADS}/{heads['MERCURY_PENDING']['id']}",
        json={"disposition": "FRESH"},
        headers=_auth(admin),
    )
    assert system.status_code == 422 and system.json()["error"]["code"] == "HEAD_SYSTEM"
    # A new head may carry a disposition from the start.
    new = await client.post(
        HEADS,
        json={"label": "Refurbished", "disposition": "FRESH"},
        headers=_auth(admin, key()),
    )
    assert new.status_code == 201 and new.json()["disposition"] == "FRESH"


@pytest.mark.usefixtures("legacy_goods_slips")
async def test_disposition_is_snapshotted_on_the_receipt(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    admin: str,
    db_conn: Connection,
) -> None:
    """G-18: changing a head's disposition later does not rewrite what was received."""
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    await _op_back(client, stores, r)  # OP's piece comes back Repaired
    lines = fetch_all(
        as_admin(db_conn),
        """select rcl.disposition from public.department_receipt_lines rcl
             join public.department_receipts rc on rc.id = rcl.receipt_id
             join public.department_routings ro on ro.id = rc.routing_id
            where ro.gs_id = :g""",
        g=r.gs_id,
    )
    assert [x["disposition"] for x in lines] == ["REPAIRED"]
    before = _item((await _state(client, stores.op, r.gs_id)).json(), "OP")["disposition"]
    assert before == {"REPAIRED": 1}

    heads = {h["code"]: h for h in (await client.get(HEADS, headers=_auth(admin))).json()}
    res = await client.patch(
        f"{HEADS}/{heads['REPAIRED']['id']}",
        json={"disposition": "NOT_REPAIRED", "reason": "test"},
        headers=_auth(admin),
    )
    assert res.status_code == 200, res.text
    after = _item((await _state(client, stores.op, r.gs_id)).json(), "OP")["disposition"]
    assert after == {"REPAIRED": 1}
    nr = (await client.get("/api/v1/offline-ledgers/not-repaired", headers=_auth(rm))).json()
    assert r.gs_id not in {x["gs_id"] for x in nr}
