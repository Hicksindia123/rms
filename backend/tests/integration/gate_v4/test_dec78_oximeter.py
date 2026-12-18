"""DEC-78 (user request 2026-12-04): Oximeter visual-quality triage through the offline flow.

Catalogue Oximeter -> Pulse Oximeter (YK-82 created; YK-81A / HM-P0101 moved from GENERAL).
Masters (migration 20261204000100, rms_private.apply_oximeter_masters):
* Categorisation: Damaged / Broken - Body Broken | Screen Damaged, Battery Missing, Dirty,
  Scratched, Visually Okay but Packaging Damaged, Visually Okay and Sellable.
* Default department per condition (configuration, overridable at routing): Damaged / Battery
  Missing / Scratched -> Repairing / Technician, Dirty -> Cleaning, Packaging Damaged ->
  Repackaging, Sellable -> Issue to Store.
* Received back (Oximeter only): Working, Non-Working. Non-Working "forces Not Allowed": those
  pieces are Not Allowed, locked — store analysis, Management changes and pieces sent to
  Management are refused otherwise (service 422 + DB NON_WORKING_NOT_ALLOWED).
* Actions: the DEC-75 verdicts; Issue CN through Management (the RI store proposes it).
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
from tests.integration.gate_v4.test_p4_categorisation_lock import (
    _choose,
    _items_gs,
    _line,
    _lock,
)
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, rm
from tests.integration.gate_v4.test_p7_store_routing import _ack, _route, _view
from tests.integration.gate_v4.test_p7_store_routing import _line as _route_line
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _receive, _rl
from tests.integration.gate_v4.test_p9_store_analysis import _item, _state
from tests.integration.gate_v4.test_p10_management_approval import (
    _approve,
    _changes,
    _gs,
    _mitem,
)
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

# DEC-92: these tests prove the DEC-78 rules on goods slips locked before DEC-92 (the store routes
# to Technician without a sub-reason and receives back directly); the DEC-92 handshake is in
# test_dec92_p3_department_handshake.py.
pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]

__all__ = ["rm"]  # fixture re-used from the P5 tests

SA = "/api/v1/store-analysis"
FP = "/api/v1/config/item-field-profiles"
_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
LOCK = "rm_item_actions_locked_not_allowed"

OXI_CONDITIONS = [
    ("OXI_BROKEN_BODY", "Damaged / Broken - Body Broken"),
    ("OXI_BROKEN_SCREEN", "Damaged / Broken - Screen Damaged"),
    ("OXI_BATTERY_MISSING", "Battery Missing"),
    ("OXI_DIRTY", "Dirty"),
    ("OXI_SCRATCHED", "Scratched"),
    ("OXI_OK_PACKAGING_DAMAGED", "Visually Okay but Packaging Damaged"),
    ("OXI_VISUALLY_OK_SELLABLE", "Visually Okay and Sellable"),
]
OXI_DEFAULTS = {
    "OXI_BROKEN_BODY": "REPAIR",
    "OXI_BROKEN_SCREEN": "REPAIR",
    "OXI_BATTERY_MISSING": "REPAIR",
    "OXI_DIRTY": "CLEANING",
    "OXI_SCRATCHED": "REPAIR",
    "OXI_OK_PACKAGING_DAMAGED": "REPACKAGING",
    "OXI_VISUALLY_OK_SELLABLE": "STORE",
}
OXI_DEPARTMENTS = {"STORE", "CLEANING", "REPAIR", "REPACKAGING"}
OXI_HEADS = {"OXI_WORKING", "OXI_NON_WORKING"}


class Oxi:
    def __init__(self, product_id: str, ri_id: str, ri: str, mgmt_id: str, mgmt: str) -> None:
        self.product = product_id
        self.ri_id = ri_id
        self.ri = ri
        self.mgmt_id = mgmt_id
        self.mgmt = mgmt


@pytest.fixture
def oxi(db_conn: Connection, users: UserFactory, make_token: JwtFactory) -> Oxi:
    """Oximeter masters applied (idempotent) + their profile version written now (the version
    trigger is deferred to commit, which a rolled-back test never reaches)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_oximeter_masters()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    product = c.execute(
        text(
            """select p.id from public.products p
                 join public.product_subcategories s on s.id = p.subcategory_id
                where s.code = 'PULSE_OXIMETER' and p.name = 'YK-82 FINGER TIPS PULSE OXIMETER'"""
        )
    ).scalar_one()
    ri_id = users.create(roles=["ISTORE_RI"], full_name="Rita RI Store")
    mgmt_id = users.create(roles=["MANAGEMENT"], full_name="Mona Management")
    return Oxi(str(product), ri_id, make_token(ri_id), mgmt_id, make_token(mgmt_id))


# --- catalogue + masters -------------------------------------------------------------------------
def test_catalogue_masters_and_store(db_conn: Connection, oxi: Oxi) -> None:
    c = as_admin(db_conn)
    rows = fetch_all(
        c,
        """select c.name as cat, s.name as sub, p.name
             from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
             join public.product_categories c on c.id = p.category_id
            where c.code = 'OXIMETER' and s.code = 'PULSE_OXIMETER'
            order by p.name""",
    )
    assert [(r["cat"], r["sub"], r["name"]) for r in rows] == [
        ("Oximeter", "Pulse Oximeter", "PULSE OXIMETER HM-P0101"),
        ("Oximeter", "Pulse Oximeter", "YK-81A FINGERTIP PULSE OXIMETER"),
        ("Oximeter", "Pulse Oximeter", "YK-82 FINGER TIPS PULSE OXIMETER"),
    ]
    store = c.execute(
        text(
            """select s.code from public.intermediate_stores s
                where s.id = rms_private.store_for_product(:p)"""
        ),
        {"p": oxi.product},
    ).scalar_one()
    assert store == "RI"
    defaults = fetch_all(
        c,
        """select l.code, d.code as dept from public.item_field_library l
             join public.item_field_library d on d.id = l.default_department_id
            where l.field_group = 'CATEGORISATION' and l.code like 'OXI\\_%'""",
    )
    assert {r["code"]: r["dept"] for r in defaults} == OXI_DEFAULTS
    heads = fetch_all(
        c,
        """select h.code, h.forces_not_allowed from public.department_outcome_heads h
            where h.id in (select rms_private.outcome_head_ids_for_category(
                  (select id from public.product_categories where code = 'OXIMETER')))""",
    )
    assert {r["code"]: r["forces_not_allowed"] for r in heads} == {
        "OXI_WORKING": False,
        "OXI_NON_WORKING": True,
    }
    # Idempotent: a second run changes nothing and creates no duplicate product.
    before = c.execute(text("select count(*) from public.products")).scalar_one()
    assert c.execute(text("select rms_private.apply_oximeter_masters()")).scalar_one()
    assert c.execute(text("select count(*) from public.products")).scalar_one() == before


async def test_item_fields_of_an_oximeter(client: AsyncClient, actors: Actors, oxi: Oxi) -> None:
    res = await client.get(
        f"/api/v1/itemization/lookups/products/{oxi.product}/fields", headers=_auth(actors.aman)
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert [(b["field_code"], b["field_label"]) for b in body["allowed_buckets"]] == OXI_CONDITIONS


# --- flow helpers --------------------------------------------------------------------------------
async def _oxi_routed(
    client: AsyncClient, storage: FakeStorage, actors: Actors, masters: Masters, rm: str, oxi: Oxi
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    """A locked GS with one YK-82 line of 4 (Body Broken 2, Dirty 1, Sellable 1), slip to RI,
    acknowledged; RI routes Body (2) to Repair (suggested), Dirty (1) to Repair (OVERRIDE of the
    suggested Cleaning) and Sellable (1) "Issue to Store" (suggested)."""
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, oxi.product, 4, 4)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    res = await client.patch(
        f"/api/v1/gs/{gs_id}/items/{item}",
        json={
            "buckets": [
                {"field_code": "OXI_BROKEN_BODY", "qty": 2},
                {"field_code": "OXI_DIRTY", "qty": 1},
                {"field_code": "OXI_VISUALLY_OK_SELLABLE", "qty": 1},
            ]
        },
        headers=_auth(actors.aman),
    )
    assert res.status_code == 200, res.text
    res = await _lock(client, actors.aman, gs_id)
    assert res.status_code == 200, res.text

    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slips = gen.json()["slips"]
    assert [s["store"]["code"] for s in slips] == ["RI"]
    await _ack(client, oxi.ri, slips[0]["id"])

    view = (await _view(client, oxi.ri, gs_id)).json()
    ri_item = next(i for i in view["items"] if i["store"]["code"] == "RI")
    depts = {d["field_id"]: d["code"] for d in ri_item["allowed_departments"]}
    assert set(depts.values()) == OXI_DEPARTMENTS
    conds = {c["field_code"]: c for c in ri_item["conditions"]}
    # The suggestion is offered per condition (and is one of the allowed departments).
    assert {code: depts[c["default_department_field_id"]] for code, c in conds.items()} == {
        k: OXI_DEFAULTS[k] for k in conds
    }
    order = [c["field_code"] for c in ri_item["conditions"]]
    body, dirty, ok = (
        order.index(c) for c in ("OXI_BROKEN_BODY", "OXI_DIRTY", "OXI_VISUALLY_OK_SELLABLE")
    )
    res = await _route(
        client,
        oxi.ri,
        gs_id,
        slips[0]["store"]["id"],
        [
            _route_line(ri_item, body, "REPAIR", 2),
            _route_line(ri_item, dirty, "REPAIR", 1),  # overrides the suggested Cleaning
            _route_line(ri_item, ok, "STORE", 1),
        ],
    )
    assert res.status_code == 200, res.text
    dins = res.json()["dins"]
    assert [d["department_code"] for d in dins] == ["REPAIR"]
    return gs_id, str(slips[0]["store"]["id"]), ri_item, dins[0]


async def _din_lines(client: AsyncClient, token: str, din_id: str) -> dict[str, dict[str, Any]]:
    """DIN lines by the code of the condition they were routed from."""
    res = await client.get(f"/api/v1/department-routing/{din_id}", headers=_auth(token))
    assert res.status_code == 200, res.text
    out: dict[str, dict[str, Any]] = {}
    for ln in res.json()["lines"]:
        code = next(
            o["code"]
            for o in ln["condition_options"]
            if o["field_id"] == ln["source_bucket_field_id"]
        )
        out[code] = ln
    return out


def _cond(din_line: dict[str, Any], code: str) -> str:
    return str(next(o["field_id"] for o in din_line["condition_options"] if o["code"] == code))


async def _oxi_ready(
    client: AsyncClient, storage: FakeStorage, actors: Actors, masters: Masters, rm: str, oxi: Oxi
) -> tuple[str, str, dict[str, Any]]:
    """Received back: Body 1 Non-Working (stays Body Broken) + 1 Working (Sellable); Dirty 1
    Working (Sellable). Analysis groups: Body Broken 1 (locked), Sellable 3."""
    gs_id, store_id, _, din = await _oxi_routed(client, storage, actors, masters, rm, oxi)
    heads = await _heads(client, oxi.ri)
    lines = await _din_lines(client, oxi.ri, din["id"])
    by_id = {v: k for k, v in heads.items()}
    assert {by_id[h] for h in lines["OXI_BROKEN_BODY"]["outcome_head_ids"]} == OXI_HEADS
    body, dirty = lines["OXI_BROKEN_BODY"], lines["OXI_DIRTY"]
    res = await _receive(
        client,
        oxi.ri,
        din["id"],
        [
            _rl(body, heads["OXI_NON_WORKING"], 1, _cond(body, "OXI_BROKEN_BODY")),
            _rl(body, heads["OXI_WORKING"], 1, _cond(body, "OXI_VISUALLY_OK_SELLABLE")),
            _rl(dirty, heads["OXI_WORKING"], 1, _cond(dirty, "OXI_VISUALLY_OK_SELLABLE")),
        ],
    )
    assert res.status_code == 200, res.text
    assert res.json()["store"]["status"] == "READY_FOR_ANALYSIS"
    state = (await _state(client, oxi.ri, gs_id)).json()
    return gs_id, store_id, _item(state, "RI")


def _decide(ri: dict[str, Any], code: str, **qty: int) -> dict[str, Any]:
    g = next(x for x in ri["groups"] if x["condition_code"] == code)
    return {
        "gs_item_id": ri["gs_item_id"],
        "condition_field_id": g["condition_field_id"],
        "decisions": [{"action_code": c, "qty": q} for c, q in qty.items()],
    }


def _mline(ri: dict[str, Any], code: str, from_code: str, to_code: str, qty: int) -> dict[str, Any]:
    g = next(x for x in ri["groups"] if x["condition_code"] == code)
    return {
        "gs_item_id": ri["gs_item_id"],
        "condition_field_id": g["condition_field_id"],
        "from_action_code": from_code,
        "proposed_action_code": to_code,
        "qty": qty,
    }


async def _submit(
    client: AsyncClient,
    oxi: Oxi,
    gs_id: str,
    store_id: str,
    lines: list[dict[str, Any]],
    mlines: list[dict[str, Any]] | None = None,
) -> Any:
    body: dict[str, Any] = {"store_id": store_id, "lines": lines}
    if mlines:
        body["management_lines"] = mlines
        body["management_approval_reason"] = "Party demands a CN"
    return await client.post(f"{SA}/gs/{gs_id}/submit", json=body, headers=_auth(oxi.ri, key()))


# --- whole flow ----------------------------------------------------------------------------------
async def test_oximeter_full_flow_non_working_locked_and_cn(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    oxi: Oxi,
    db_conn: Connection,
) -> None:
    gs_id, store_id, ri = await _oxi_ready(client, storage, actors, masters, rm, oxi)
    groups = {g["condition_code"]: g for g in ri["groups"]}
    assert {k: (g["qty"], g["locked_not_allowed_qty"]) for k, g in groups.items()} == {
        "OXI_BROKEN_BODY": (1, 1),
        "OXI_VISUALLY_OK_SELLABLE": (3, 0),
    }
    assert {o["code"] for o in ri["options"]} == {"SEND_NEW", "SEND_REPAIRED", "NOT_ALLOWED"}

    ok_split = _decide(ri, "OXI_VISUALLY_OK_SELLABLE", SEND_NEW=2, SEND_REPAIRED=1)
    # Non-Working pieces cannot be made Allowed.
    res = await _submit(
        client, oxi, gs_id, store_id, [_decide(ri, "OXI_BROKEN_BODY", SEND_REPAIRED=1), ok_split]
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "NON_WORKING_NOT_ALLOWED"
    # ...nor sent to Management for another action.
    res = await _submit(
        client,
        oxi,
        gs_id,
        store_id,
        [_decide(ri, "OXI_BROKEN_BODY", NOT_ALLOWED=1), ok_split],
        [_mline(ri, "OXI_BROKEN_BODY", "NOT_ALLOWED", "ISSUE_CN", 1)],
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "NON_WORKING_NOT_ALLOWED"

    # Valid: Body Not Allowed (locked); the party demands a CN for one sellable piece.
    res = await _submit(
        client,
        oxi,
        gs_id,
        store_id,
        [_decide(ri, "OXI_BROKEN_BODY", NOT_ALLOWED=1), ok_split],
        [_mline(ri, "OXI_VISUALLY_OK_SELLABLE", "SEND_NEW", "ISSUE_CN", 1)],
    )
    assert res.status_code == 200, res.text
    out = res.json()
    assert out["status"] == "ANALYSIS_COMPLETED"  # the open request holds Accounts
    body_group = next(
        g for g in _item(out, "RI")["groups"] if g["condition_code"] == "OXI_BROKEN_BODY"
    )
    assert [(s["action_code"], s["free_qty"]) for s in body_group["sendable"]] == [
        ("NOT_ALLOWED", 0)
    ]

    # Management sees the lock and cannot change it; any other decision is final.
    view = (await _gs(client, oxi.mgmt, gs_id)).json()
    assert view["not_allowed_actions"] == ["NOT_ALLOWED"]
    mitem = _mitem(view, "RI")
    mgroups = {g["condition_code"]: g for g in mitem["groups"]}
    assert mgroups["OXI_BROKEN_BODY"]["locked_not_allowed_qty"] == 1

    def change(code: str, **qty: int) -> dict[str, Any]:
        return {
            "gs_item_id": mitem["gs_item_id"],
            "condition_field_id": mgroups[code]["condition_field_id"],
            "decisions": [{"action_code": c, "qty": q} for c, q in qty.items()],
            "reason": "Management decision",
        }

    res = await _changes(client, oxi.mgmt, gs_id, [change("OXI_BROKEN_BODY", SEND_NEW=1)])
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "NON_WORKING_NOT_ALLOWED"
    res = await _changes(
        client,
        oxi.mgmt,
        gs_id,
        [change("OXI_VISUALLY_OK_SELLABLE", SEND_NEW=1, ISSUE_CN=1, SEND_REPAIRED=1)],
    )
    assert res.status_code == 200, res.text
    approved = await _approve(client, oxi.mgmt, gs_id)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "ACCOUNTS_PENDING"

    rows = fetch_all(
        as_admin(db_conn),
        """select a.condition_code, a.action_code, a.qty from public.rm_item_actions a
             join public.gs_items gi on gi.id = a.gs_item_id
            where gi.gs_id = :g and a.is_current order by 1, 2""",
        g=gs_id,
    )
    assert [(r["condition_code"], r["action_code"], r["qty"]) for r in rows] == [
        ("OXI_BROKEN_BODY", "NOT_ALLOWED", 1),
        ("OXI_VISUALLY_OK_SELLABLE", "ISSUE_CN", 1),
        ("OXI_VISUALLY_OK_SELLABLE", "SEND_NEW", 1),
        ("OXI_VISUALLY_OK_SELLABLE", "SEND_REPAIRED", 1),
    ]


# --- DB layer (no service in between) ------------------------------------------------------------
async def test_db_keeps_non_working_pieces_not_allowed(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    oxi: Oxi,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    gs_id, store_id, ri = await _oxi_ready(client, storage, actors, masters, rm, oxi)
    res = await _submit(
        client,
        oxi,
        gs_id,
        store_id,
        [
            _decide(ri, "OXI_BROKEN_BODY", NOT_ALLOWED=1),
            _decide(ri, "OXI_VISUALLY_OK_SELLABLE", SEND_NEW=3),
        ],
        [_mline(ri, "OXI_VISUALLY_OK_SELLABLE", "SEND_NEW", "ISSUE_CN", 1)],
    )
    assert res.status_code == 200, res.text
    body = next(g for g in ri["groups"] if g["condition_code"] == "OXI_BROKEN_BODY")
    c = as_admin(db_conn)

    # 1. Management (the only writer at ANALYSIS_COMPLETED) re-decides the locked piece: refused
    #    by the deferred check.
    users.set_actor(oxi.mgmt_id)
    with pytest.raises(DBAPIError, match="NON_WORKING_NOT_ALLOWED"), c.begin_nested():
        c.execute(
            text(
                """update public.rm_item_actions set is_current = false
                    where is_current and gs_item_id = :i and condition_field_id = :c"""
            ),
            {"i": ri["gs_item_id"], "c": body["condition_field_id"]},
        )
        c.execute(
            text(
                """insert into public.rm_item_actions
                     (gs_item_id, revision_no, round_no, condition_field_id, action_code, qty,
                      is_current, reason, decided_by)
                   values (:i, 99, 1, :c, 'SEND_NEW', 1, true, 'bypass attempt', :u)"""
            ),
            {"i": ri["gs_item_id"], "c": body["condition_field_id"], "u": oxi.mgmt_id},
        )
        c.execute(text(f"set constraints {LOCK} immediate"))
    c.execute(text(f"set constraints {LOCK} deferred"))

    # 2. The store sends the locked piece to Management directly in SQL: refused.
    users.set_actor(oxi.ri_id)
    request_id = c.execute(
        text(
            """select id from public.gs_management_approval_requests
                where gs_id = :g and status = 'OPEN'"""
        ),
        {"g": gs_id},
    ).scalar_one()
    with pytest.raises(DBAPIError, match="NON_WORKING_NOT_ALLOWED"), c.begin_nested():
        c.execute(
            text(
                """insert into public.gs_management_request_lines
                     (request_id, gs_id, gs_item_id, condition_field_id, store_id,
                      from_action_code, from_action_label, proposed_action_code,
                      proposed_action_label, qty)
                   values (:r, :g, :i, :c, :s, 'NOT_ALLOWED', 'x', 'ISSUE_CN', 'x', 1)"""
            ),
            {
                "r": request_id,
                "g": gs_id,
                "i": ri["gs_item_id"],
                "c": body["condition_field_id"],
                "s": store_id,
            },
        )


async def test_receipt_line_lock_is_taken_from_the_head(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    oxi: Oxi,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    """A caller cannot unlock pieces: the DB copies the head's flag, and the copy is history."""
    _, _, _, din = await _oxi_routed(client, storage, actors, masters, rm, oxi)
    body = (await _din_lines(client, oxi.ri, din["id"]))["OXI_BROKEN_BODY"]
    c = as_admin(db_conn)
    users.set_actor(oxi.ri_id)
    receipt = c.execute(
        text(
            """insert into public.department_receipts (receipt_no, routing_id, received_by)
               values ('DEC78-RCPT', :r, :u) returning id"""
        ),
        {"r": din["id"], "u": oxi.ri_id},
    ).scalar_one()
    line_id = c.execute(
        text(
            """insert into public.department_receipt_lines
                 (receipt_id, routing_line_id, outcome_head_id, outcome_code, outcome_label,
                  quantity, condition_field_id, forces_not_allowed)
               select :rc, :rl, h.id, h.code, h.label, 1, :cond, false
                 from public.department_outcome_heads h where h.code = 'OXI_NON_WORKING'
               returning id"""
        ),
        {"rc": receipt, "rl": body["id"], "cond": _cond(body, "OXI_BROKEN_BODY")},
    ).scalar_one()
    assert c.execute(
        text("select forces_not_allowed from public.department_receipt_lines where id = :i"),
        {"i": line_id},
    ).scalar_one()
    with pytest.raises(DBAPIError, match="G-18"), c.begin_nested():
        c.execute(
            text(
                "update public.department_receipt_lines set forces_not_allowed = false"
                " where id = :i"
            ),
            {"i": line_id},
        )


# --- configuration: default department per condition ---------------------------------------------
async def test_admin_sets_the_default_department(
    client: AsyncClient,
    oxi: Oxi,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    admin = make_token(users.create(super_admin=True, full_name="Admin"))
    c = as_admin(db_conn)
    ids = {
        r["code"]: str(r["id"])
        for r in fetch_all(
            c,
            """select code, id from public.item_field_library
                where (field_group = 'CATEGORISATION' and code = 'OXI_DIRTY')
                   or (field_group = 'DEPARTMENT' and code = 'REPAIR')
                   or (field_group = 'ACTION' and code = 'SEND_NEW')""",
        )
    }

    async def patch(field: str, dept: str | None) -> Any:
        return await client.patch(
            f"{FP}/fields/{field}",
            json={"default_department_id": dept, "reason": "DEC-78 test"},
            headers=_auth(admin),
        )

    res = await patch(ids["OXI_DIRTY"], ids["SEND_NEW"])
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "DEFAULT_DEPARTMENT_INVALID"
    res = await patch(ids["REPAIR"], ids["REPAIR"])
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "DEFAULT_DEPARTMENT_NOT_APPLICABLE"
    res = await patch(ids["OXI_DIRTY"], ids["REPAIR"])
    assert res.status_code == 200, res.text
    assert res.json()["default_department_id"] == ids["REPAIR"]
    res = await patch(ids["OXI_DIRTY"], None)
    assert res.status_code == 200, res.text
    assert res.json()["default_department_id"] is None

    # The DB refuses the same without the service.
    with pytest.raises(DBAPIError, match="DEFAULT_DEPARTMENT_INVALID"), c.begin_nested():
        c.execute(
            text("update public.item_field_library set default_department_id = :d where id = :i"),
            {"d": ids["SEND_NEW"], "i": ids["OXI_DIRTY"]},
        )
    with (
        pytest.raises(DBAPIError, match="item_field_library_default_department_check"),
        c.begin_nested(),
    ):
        c.execute(
            text("update public.item_field_library set default_department_id = :d where id = :i"),
            {"d": ids["REPAIR"], "i": ids["REPAIR"]},
        )
