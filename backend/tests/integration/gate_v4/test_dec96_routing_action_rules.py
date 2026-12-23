"""DEC-96 (user request + answers 2026-12-23): Diapers / Underpads, Face Masks (N-95 MASK only),
Nebulizers, Steam Inhalers & Vaporisers, BP Monitors; fixed routing and fixed final action on the
verdict rules (migration 20261223000300).

* Condition sets + rules on the live catalogue (DEC-87 + 94 + 95 + 96).
* Nebulizer: Current Model -> Send To Vendor, Old Model -> Technician (Repair), FIXED: the store
  cannot route elsewhere (service 422 ROUTING_RULE_LOCKED + DB triggers).
* Diapers: system-Allowed pieces are FIXED Send New in the store Analysis (service 422
  ACTION_RULE_LOCKED + deferred DB check).
* Admin API: fixed action only on Allowed rules; a fixed department with reasons needs one.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec95_verdict_rules import _patch
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p4_categorisation_lock import (
    _choose,
    _items_gs,
    _line,
    _lock,
)
from tests.integration.gate_v4.test_p5_transfer_slips import rm
from tests.integration.gate_v4.test_p7_store_routing import _ack, _route, _view
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _receive
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["rm"]

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
RULES = "/api/v1/config/verdict-rules"
ANALYSIS = "/api/v1/store-analysis"
NEB = "NEB-217 COMPRESSURE NEBULIZER"
DIAPER = "FREEDOM DIAPER PANT L"


@pytest.fixture
def catalogue96(db_conn: Connection) -> dict[str, str]:
    """Live catalogue DEC-87 + 94 + 95 + 96 in the test transaction, then its profile version (one
    version per transaction: written once, after every step)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    c.execute(text("select rms_private.apply_catalogue_removal_dec94()"))
    assert c.execute(text("select rms_private.apply_condition_set_dec95()")).scalar_one()
    assert c.execute(text("select rms_private.apply_condition_set_dec96()")).scalar_one()
    assert c.execute(text("select rms_private.apply_condition_set_dec96b()")).scalar_one() == 4
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Rita Rules"))


def _conditions(c: Connection, product_id: str) -> list[str]:
    rows = fetch_all(
        c,
        """select code from rms_private.resolve_item_field_profile(cast(:p as uuid))
            where field_group = 'CATEGORISATION' order by sort_order""",
        p=product_id,
    )
    return [r["code"] for r in rows]


def test_condition_sets_and_rules(db_conn: Connection, catalogue96: dict[str, str]) -> None:
    c = as_admin(db_conn)
    assert _conditions(c, catalogue96[DIAPER]) == [
        "COND_PACKAGING_DAMAGED",
        "COND_PRODUCT_DAMAGED",
        "COND_SELLABLE_PACKAGED",
    ]
    assert _conditions(c, catalogue96["FREEDOM UNDER PAD"]) == _conditions(c, catalogue96[DIAPER])
    for name in (NEB, "MESH NEBULIZER", "VAPORISER", "N-950 DIGITAL BP MONITOR"):
        assert _conditions(c, catalogue96[name]) == ["COND_CURRENT_MODEL", "COND_OLD_MODEL"], name
    assert _conditions(c, catalogue96["N-95 MASK"]) == [
        "COND_SHORT_EXPIRY",
        "COND_EXPIRED",
        "COND_DAMAGED_DIRTY",
        "COND_GOOD_PIECE",
        "COND_PACKAGING_DAMAGED",
    ]
    masks = fetch_all(
        c,
        """select p.name from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
            where s.code = 'FACE_MASKS' and p.is_active""",
    )
    assert [r["name"] for r in masks] == ["N-95 MASK"]
    rules = {
        (r["sub"], r["cond"]): (r["verdict"], r["act"], r["dept"], r["rsn"])
        for r in fetch_all(
            c,
            """select s.code as sub, l.code as cond, v.verdict, v.fixed_action_code as act,
                      v.route_department_code as dept, v.route_sub_reason_code as rsn
                 from public.verdict_rules v
                 join public.product_subcategories s on s.id = v.subcategory_id
                 join public.item_field_library l on l.id = v.condition_field_id
                where v.is_active""",
        )
    }
    assert rules[("DIGITAL_BP_MONITORS", "COND_CURRENT_MODEL")] == (
        "ALLOWED",
        "SEND_NEW",
        "SEND_TO_VENDOR",
        None,
    )
    # Old Model goes for repair: fixed Send Repaired (user answer).
    assert rules[("MESH_NEBULIZERS", "COND_OLD_MODEL")] == (
        "ALLOWED",
        "SEND_REPAIRED",
        "REPAIR",
        "REPAIR",
    )
    assert rules[("ADULT_DIAPERS", "COND_PRODUCT_DAMAGED")] == ("NOT_ALLOWED", None, None, None)
    assert rules[("UNDERPADS_BED_PADS", "COND_SELLABLE_PACKAGED")][:2] == ("ALLOWED", "SEND_NEW")
    # DEC-95 Allowed rules got the fixed Send New too; every Allowed rule has it.
    assert rules[("BANDAGES", "COND_GOOD_PIECE")][:2] == ("ALLOWED", "SEND_NEW")
    assert all(
        v[1] == ("SEND_REPAIRED" if cond == "COND_OLD_MODEL" else "SEND_NEW")
        for (_, cond), v in rules.items()
        if v[0] == "ALLOWED"
    )
    assert len(rules) == 35 + 6 + 5 + 8


async def _locked_gs(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    product: str,
    split: list[dict[str, Any]],
) -> str:
    qty = sum(int(b["qty"]) for b in split)
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, product, qty, qty)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    res = await _patch(client, actors.aman, gs_id, item, split)
    assert res.status_code == 200, res.text
    res = await _lock(client, actors.aman, gs_id)
    assert res.status_code == 200, res.text
    return gs_id


async def _at_store(client: AsyncClient, rm: str, gs_id: str) -> tuple[dict[str, Any], str]:
    """RI's verdict (all lines ruled: nothing to decide), slip generated and acknowledged by RI;
    returns the routing item and the store id."""
    res = await client.post(
        f"/api/v1/gs/{gs_id}/verdicts/finalise", json={"lines": []}, headers=_auth(rm, key())
    )
    assert res.status_code == 200, res.text
    gen = await client.post(
        "/api/v1/transfer-slips", json={"gs_ids": [gs_id]}, headers=_auth(rm, key())
    )
    assert gen.status_code == 201, gen.text
    slip = gen.json()["slips"][0]
    await _ack(client, rm, slip["id"])
    view = (await _view(client, rm, gs_id)).json()
    return view["items"][0], str(slip["store"]["id"])


def _cell(
    item: dict[str, Any], cond_code: str, dept: str, qty: int, **extra: Any
) -> dict[str, Any]:
    depts = {d["code"]: d["field_id"] for d in item["allowed_departments"]}
    cond = next(c for c in item["conditions"] if c["field_code"] == cond_code)
    return {
        "gs_item_id": item["item_id"],
        "source_bucket_field_id": cond["field_id"],
        "department_field_id": depts[dept],
        "qty": qty,
        **extra,
    }


async def test_nebulizer_routing_is_fixed(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue96: dict[str, str],
    rm: str,
    db_conn: Connection,
) -> None:
    gs_id = await _locked_gs(
        client,
        storage,
        actors,
        masters,
        catalogue96[NEB],
        [
            {"field_code": "COND_CURRENT_MODEL", "qty": 2},
            {"field_code": "COND_OLD_MODEL", "qty": 1},
        ],
    )
    item, store_id = await _at_store(client, rm, gs_id)
    depts = {d["code"]: d["field_id"] for d in item["allowed_departments"]}
    fixed = {c["field_code"]: c for c in item["conditions"]}
    assert fixed["COND_CURRENT_MODEL"]["fixed_department_field_id"] == depts["SEND_TO_VENDOR"]
    assert fixed["COND_CURRENT_MODEL"]["default_department_field_id"] == depts["SEND_TO_VENDOR"]
    assert fixed["COND_OLD_MODEL"]["fixed_department_field_id"] == depts["REPAIR"]
    assert fixed["COND_OLD_MODEL"]["fixed_sub_reason_code"] == "REPAIR"

    old_ok = _cell(item, "COND_OLD_MODEL", "REPAIR", 1, sub_reason_code="REPAIR")
    for lines in (
        # Current Model to the Technician instead of Send To Vendor
        [_cell(item, "COND_CURRENT_MODEL", "REPAIR", 2, sub_reason_code="REPAIR"), old_ok],
        # Old Model to the Technician with another reason
        [
            _cell(item, "COND_CURRENT_MODEL", "SEND_TO_VENDOR", 2),
            _cell(item, "COND_OLD_MODEL", "REPAIR", 1, sub_reason_code="INSPECTION"),
        ],
    ):
        res = await _route(client, rm, gs_id, store_id, lines)
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == "ROUTING_RULE_LOCKED"

    # DB guard: a plan line to another department is refused whatever the client.
    c = as_admin(db_conn)
    c.execute(text("savepoint dec96"))
    with pytest.raises(DBAPIError, match="ROUTING_RULE_LOCKED"):
        c.execute(
            text(
                """insert into public.department_routing_plan_lines
                     (gs_id, gs_item_id, source_bucket_field_id, department_field_id,
                      department_code, department_label, qty, store_id)
                   values (:g, :i, :f, :d, 'REPAIR', 'Technician', 2, :s)"""
            ),
            {
                "g": gs_id,
                "i": item["item_id"],
                "f": fixed["COND_CURRENT_MODEL"]["field_id"],
                "d": depts["REPAIR"],
                "s": store_id,
            },
        )
    c.execute(text("rollback to savepoint dec96"))

    res = await _route(
        client,
        rm,
        gs_id,
        store_id,
        [_cell(item, "COND_CURRENT_MODEL", "SEND_TO_VENDOR", 2), old_ok],
    )
    assert res.status_code == 200, res.text
    assert sorted(d["department_code"] for d in res.json()["dins"]) == ["REPAIR", "SEND_TO_VENDOR"]


async def test_system_allowed_pieces_are_fixed_send_new(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue96: dict[str, str],
    rm: str,
) -> None:
    gs_id = await _locked_gs(
        client,
        storage,
        actors,
        masters,
        catalogue96[DIAPER],
        [
            {"field_code": "COND_SELLABLE_PACKAGED", "qty": 2},
            {"field_code": "COND_PRODUCT_DAMAGED", "qty": 1},
        ],
    )
    item, store_id = await _at_store(client, rm, gs_id)
    # Everything to Send To Vendor (no fixed routing for diapers), then back as fresh / spares.
    res = await _route(
        client,
        rm,
        gs_id,
        store_id,
        [
            _cell(item, "COND_SELLABLE_PACKAGED", "SEND_TO_VENDOR", 2),
            _cell(item, "COND_PRODUCT_DAMAGED", "SEND_TO_VENDOR", 1),
        ],
    )
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    lines = (await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(rm))).json()[
        "lines"
    ]
    heads = await _heads(client, rm)
    by_cond = {ln["source_bucket_field_id"]: ln for ln in lines}
    received = [
        {
            "routing_line_id": ln["id"],
            "outcome_head_id": heads["RTN_FRESH_PACKED"],
            "quantity": ln["qty_sent"],
            "condition_field_id": cond,
        }
        for cond, ln in by_cond.items()
    ]
    res = await _receive(client, rm, din["id"], received)
    assert res.status_code == 200, res.text

    state = (await client.get(f"{ANALYSIS}/gs/{gs_id}", headers=_auth(rm))).json()
    it = state["items"][0]
    assert it["fixed_actions"] == {"SEND_NEW": 2}
    assert (it["ri_allowed_qty"], it["ri_not_allowed_qty"]) == (2, 1)

    def decide(**qty_by_action: int) -> list[dict[str, Any]]:
        # One group of 3 back-from-vendor pieces, or several groups: fill in order.
        left = dict(qty_by_action)
        out = []
        for g in it["groups"]:
            need = g["qty"]
            decisions = []
            for code in list(left):
                take = min(need, left[code])
                if take:
                    decisions.append({"action_code": code, "qty": take})
                    left[code] -= take
                    need -= take
            out.append(
                {
                    "gs_item_id": it["gs_item_id"],
                    "condition_field_id": g["condition_field_id"],
                    "decisions": decisions,
                }
            )
        return out

    async def submit(lines: list[dict[str, Any]]) -> Any:
        return await client.post(
            f"{ANALYSIS}/gs/{gs_id}/submit",
            json={"store_id": store_id, "lines": lines, "remarks": "checked"},
            headers=_auth(rm, key()),
        )

    res = await submit(decide(NOT_ALLOWED=1, SEND_REPAIRED=2))
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "ACTION_RULE_LOCKED"
    res = await submit(decide(NOT_ALLOWED=1, SEND_NEW=2))
    assert res.status_code == 200, res.text


async def test_admin_fixed_values(
    client: AsyncClient, catalogue96: dict[str, str], admin: str
) -> None:
    body = (await client.get(RULES, headers=_auth(admin))).json()
    assert {a["code"] for a in body["actions"]} == {"SEND_NEW", "SEND_REPAIRED"}
    depts = {d["code"]: d for d in body["departments"]}
    assert {"REPAIR", "INSPECTION"} <= {r["code"] for r in depts["REPAIR"]["reasons"]}
    neb = next(
        r
        for r in body["rules"]
        if r["subcategory_name"] == "Compressor Nebulizers"
        and r["condition_code"] == "COND_OLD_MODEL"
    )
    assert (neb["route_department_label"], neb["route_sub_reason_label"]) == (
        "Technician",
        "Repair",
    )
    cond = {c["code"]: c["id"] for c in body["conditions"]}
    base = {
        "scope_type": "PRODUCT",
        "product_id": catalogue96["KNEE CAP (LARGE)"],
        "condition_field_id": cond["COND_DAMAGED"],
    }
    bad = [
        ({"verdict": "NOT_ALLOWED", "fixed_action_code": "SEND_NEW"}, "FIXED_ACTION_NEEDS_ALLOWED"),
        ({"verdict": "ALLOWED", "fixed_action_code": "NOT_ALLOWED"}, "FIXED_ACTION_INVALID"),
        ({"verdict": "ALLOWED", "route_department_code": "REPAIR"}, "ROUTE_REASON_REQUIRED"),
        (
            {"verdict": "ALLOWED", "route_sub_reason_code": "REPAIR"},
            "ROUTE_REASON_NEEDS_DEPARTMENT",
        ),
    ]
    for extra, code in bad:
        res = await client.post(RULES, json={**base, **extra}, headers=_auth(admin, key()))
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code
    res = await client.post(
        RULES,
        json={
            **base,
            "verdict": "ALLOWED",
            "fixed_action_code": "SEND_REPAIRED",
            "route_department_code": "REPAIR",
            "route_sub_reason_code": "INSPECTION",
        },
        headers=_auth(admin, key()),
    )
    assert res.status_code == 201, res.text
    rule = res.json()
    assert (rule["fixed_action_label"], rule["route_sub_reason_label"]) == (
        "Send Repaired Pieces to Party",
        "Inspection",
    )
    # Not Allowed drops the fixed action; clearing the department drops its reason.
    res = await client.patch(
        f"{RULES}/{rule['id']}",
        json={"verdict": "NOT_ALLOWED", "route_department_code": None},
        headers=_auth(admin),
    )
    assert res.status_code == 200, res.text
    out = res.json()
    assert (
        out["fixed_action_code"],
        out["route_department_code"],
        out["route_sub_reason_code"],
    ) == (
        None,
        None,
        None,
    )
