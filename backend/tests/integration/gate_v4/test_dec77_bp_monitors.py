"""DEC-77 (user request 2026-12-03): category "BP Monitors" through the whole offline flow.

Catalogue BP Monitors -> Digital BP Monitors (N-825, N-820, N-950, N-850) + Old Model (empty).
Masters (migration 20261203000100, rms_private.apply_bp_monitor_masters):
* Categorisation: Broken / Damage - Body, Broken / Damage - Screen / Display, Dirty, Scratched,
  Visually OK (Sellable Condition) + the Packaging count (packaging recovery).
* Departments (shared): Issue to Store, Waste Management, Cleaning, Repairing / Technician.
* Received-back heads (BP only): Visually OK Working, Visually NOT OK but Working, Non-Working.
  A category with its own heads is received only with them (service 422 + DB "G-18").
* Actions: the DEC-75 verdicts; Issue CN via Management (party demands a CN).
* Store: Intermediate Store RI ("Rest of the Items").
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
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, mgmt, rm
from tests.integration.gate_v4.test_p7_store_routing import _ack, _route, _view
from tests.integration.gate_v4.test_p7_store_routing import _line as _route_line
from tests.integration.gate_v4.test_p8_store_receiving import _din_line, _heads, _receive, _rl
from tests.integration.gate_v4.test_p9_store_analysis import _item, _state
from tests.integration.gate_v4.test_p10_management_approval import _approve, _gs, _mitem
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

# DEC-92: these tests prove the store-analysis rules (DEC-69/75) that goods slips locked before
# DEC-92 still follow; the RI verdict path is in test_dec92_p2_verdict_gate.py.
pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]

__all__ = ["mgmt", "rm"]  # fixtures re-used from the P5 tests

SA = "/api/v1/store-analysis"
_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"

BP_CONDITIONS = [
    ("BPM_BROKEN_BODY", "Broken / Damage - Body"),
    ("BPM_BROKEN_SCREEN", "Broken / Damage - Screen / Display"),
    ("BPM_DIRTY", "Dirty"),
    ("BPM_SCRATCHED", "Scratched"),
    ("BPM_VISUALLY_OK_SELLABLE", "Visually OK (Sellable Condition)"),
]
BP_DEPARTMENTS = {"STORE", "WASTE_MANAGEMENT", "CLEANING", "REPAIR"}
BP_HEADS = {"BPM_VISUALLY_OK_WORKING", "BPM_VISUALLY_NOT_OK_WORKING", "BPM_NON_WORKING"}


class Bp:
    def __init__(self, product_id: str, ri_id: str, ri: str) -> None:
        self.product = product_id
        self.ri_id = ri_id
        self.ri = ri


@pytest.fixture
def bp(db_conn: Connection, users: UserFactory, make_token: JwtFactory) -> Bp:
    """BP masters applied (idempotent) + their profile version written now (the version trigger is
    deferred to commit, which a rolled-back test never reaches; the GS lock pins the latest)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_bp_monitor_masters()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    product = c.execute(
        text(
            """select p.id from public.products p
                 join public.product_subcategories s on s.id = p.subcategory_id
                where s.code = 'DIGITAL_BP_MONITORS' and p.name ilike 'N-825 %'"""
        )
    ).scalar_one()
    ri_id = users.create(roles=["ISTORE_RI"], full_name="Rita RI Store")
    return Bp(str(product), ri_id, make_token(ri_id))


# --- catalogue + masters -------------------------------------------------------------------------
def test_catalogue_and_store(db_conn: Connection, bp: Bp) -> None:
    c = as_admin(db_conn)
    rows = fetch_all(
        c,
        """select s.code as sub, s.name as sub_name, p.name
             from public.product_subcategories s
             join public.product_categories c on c.id = s.category_id
             left join public.products p on p.subcategory_id = s.id and p.is_active
            where c.code = 'BP_MONITORS' and c.name = 'BP Monitors'
            order by s.code, p.name""",
    )
    assert [(r["sub"], r["name"]) for r in rows] == [
        ("DIGITAL_BP_MONITORS", "N-820 DIGITAL BP MONITOR"),
        ("DIGITAL_BP_MONITORS", "N-825 DIGITAL BP MONITOR"),
        ("DIGITAL_BP_MONITORS", "N-850 DIGITAL BP MONITOR"),
        ("DIGITAL_BP_MONITORS", "N-950 DIGITAL BP MONITOR"),
        ("OLD_MODEL", None),  # Old Model: sub-category only, products follow (user)
    ]
    assert {r["sub_name"] for r in rows} == {"Digital BP Monitors", "Old Model"}
    store = c.execute(
        text(
            """select s.code from public.intermediate_stores s
                where s.id = rms_private.store_for_product(:p)"""
        ),
        {"p": bp.product},
    ).scalar_one()
    assert store == "RI"
    # Idempotent: a second run changes nothing and creates no duplicate product.
    before = c.execute(text("select count(*) from public.products")).scalar_one()
    assert c.execute(text("select rms_private.apply_bp_monitor_masters()")).scalar_one()
    assert c.execute(text("select count(*) from public.products")).scalar_one() == before


async def test_item_fields_of_a_bp_monitor(client: AsyncClient, actors: Actors, bp: Bp) -> None:
    res = await client.get(
        f"/api/v1/itemization/lookups/products/{bp.product}/fields", headers=_auth(actors.aman)
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert [(b["field_code"], b["field_label"]) for b in body["allowed_buckets"]] == BP_CONDITIONS
    assert [b["field_code"] for b in body["allowed_counts"]] == ["PACKAGING"]


# --- whole flow ----------------------------------------------------------------------------------
async def _bp_at_department(
    client: AsyncClient, storage: FakeStorage, actors: Actors, masters: Masters, rm: str, bp: Bp
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    """A locked GS with one N-825 line of 3 (Body 2 + Screen 1, 2 packagings), slip to RI,
    acknowledged; RI routes Body (2) to Repairing and Screen (1) "Issue to Store"."""
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, bp.product, 3, 3)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    res = await client.patch(
        f"/api/v1/gs/{gs_id}/items/{item}",
        json={
            "buckets": [
                {"field_code": "BPM_BROKEN_BODY", "qty": 2},
                {"field_code": "BPM_BROKEN_SCREEN", "qty": 1},
            ],
            "counts": [{"count_type": "PACKAGING", "count_value": 2}],
        },
        headers=_auth(actors.aman),
    )
    assert res.status_code == 200, res.text
    assert [(x["count_type"], x["count_value"]) for x in res.json()["counts"]] == [("PACKAGING", 2)]
    res = await _lock(client, actors.aman, gs_id)
    assert res.status_code == 200, res.text

    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slips = gen.json()["slips"]
    assert [s["store"]["code"] for s in slips] == ["RI"]
    await _ack(client, bp.ri, slips[0]["id"])

    view = (await _view(client, bp.ri, gs_id)).json()
    ri_item = next(i for i in view["items"] if i["store"]["code"] == "RI")
    assert {d["code"] for d in ri_item["allowed_departments"]} == BP_DEPARTMENTS
    assert [c["field_code"] for c in ri_item["conditions"]][:2] == [
        "BPM_BROKEN_BODY",
        "BPM_BROKEN_SCREEN",
    ]
    res = await _route(
        client,
        bp.ri,
        gs_id,
        slips[0]["store"]["id"],
        [_route_line(ri_item, 0, "REPAIR", 2), _route_line(ri_item, 1, "STORE", 1)],
    )
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    assert din["department_code"] == "REPAIR"
    return gs_id, str(slips[0]["store"]["id"]), ri_item, din


def _cond(din_line: dict[str, Any], code: str) -> str:
    """Field id of a condition after work (the product's categorisation list on the DIN line)."""
    return str(next(o["field_id"] for o in din_line["condition_options"] if o["code"] == code))


async def test_bp_monitor_full_flow_with_cn_to_management(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    mgmt: str,
    bp: Bp,
) -> None:
    gs_id, store_id, _, din = await _bp_at_department(client, storage, actors, masters, rm, bp)

    # Received back: only the BP heads are offered for the line.
    heads = await _heads(client, bp.ri)
    line = await _din_line(client, bp.ri, din["id"])
    by_id = {v: k for k, v in heads.items()}
    assert {by_id[h] for h in line["outcome_head_ids"]} == BP_HEADS
    wrong = await _receive(
        client, bp.ri, din["id"], [_rl(line, heads["REPAIRED"], 2, _cond(line, "BPM_DIRTY"))]
    )
    assert wrong.status_code == 422, wrong.text
    assert wrong.json()["error"]["code"] == "OUTCOME_HEAD_NOT_FOR_CATEGORY"
    res = await _receive(
        client,
        bp.ri,
        din["id"],
        [
            _rl(line, heads["BPM_VISUALLY_OK_WORKING"], 1, _cond(line, "BPM_VISUALLY_OK_SELLABLE")),
            _rl(line, heads["BPM_VISUALLY_NOT_OK_WORKING"], 1, _cond(line, "BPM_SCRATCHED")),
        ],
    )
    assert res.status_code == 200, res.text
    assert res.json()["store"]["status"] == "READY_FOR_ANALYSIS"

    # A/c-level analysis: Allowed (Send New / Send Repaired) / Not Allowed only.
    state = (await _state(client, bp.ri, gs_id)).json()
    ri = _item(state, "RI")
    assert {o["code"] for o in ri["options"]} == {"SEND_NEW", "SEND_REPAIRED", "NOT_ALLOWED"}
    groups = {g["condition_code"]: g for g in ri["groups"]}
    assert {k: g["qty"] for k, g in groups.items()} == {
        "BPM_BROKEN_SCREEN": 1,
        "BPM_SCRATCHED": 1,
        "BPM_VISUALLY_OK_SELLABLE": 1,
    }

    def decide(code: str, action: str) -> dict[str, Any]:
        return {
            "gs_item_id": ri["gs_item_id"],
            "condition_field_id": groups[code]["condition_field_id"],
            "decisions": [{"action_code": action, "qty": 1}],
        }

    # The party demands a CN for the broken screen: the RI store sends it to Management.
    res = await client.post(
        f"{SA}/gs/{gs_id}/submit",
        json={
            "store_id": store_id,
            "lines": [
                decide("BPM_VISUALLY_OK_SELLABLE", "SEND_REPAIRED"),
                decide("BPM_SCRATCHED", "SEND_REPAIRED"),
                decide("BPM_BROKEN_SCREEN", "NOT_ALLOWED"),
            ],
            "management_lines": [
                {
                    "gs_item_id": ri["gs_item_id"],
                    "condition_field_id": groups["BPM_BROKEN_SCREEN"]["condition_field_id"],
                    "from_action_code": "NOT_ALLOWED",
                    "proposed_action_code": "ISSUE_CN",
                    "qty": 1,
                }
            ],
            "management_approval_reason": "Party demands a CN",
        },
        headers=_auth(bp.ri, key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "ANALYSIS_COMPLETED"  # the open request holds Accounts

    view = (await _gs(client, mgmt, gs_id)).json()
    assert view["requested_qty"] == 1
    req = _mitem(view, "RI")
    assert any(g["requested"] for g in req["groups"])
    approved = await _approve(client, mgmt, gs_id)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "ACCOUNTS_PENDING"


async def test_db_refuses_a_head_of_another_category(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    bp: Bp,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    _, _, _, din = await _bp_at_department(client, storage, actors, masters, rm, bp)
    line = await _din_line(client, bp.ri, din["id"])
    c = as_admin(db_conn)
    users.set_actor(bp.ri_id)
    receipt = c.execute(
        text(
            """insert into public.department_receipts (receipt_no, routing_id, received_by)
               values ('DEC77-RCPT', :r, :u) returning id"""
        ),
        {"r": din["id"], "u": bp.ri_id},
    ).scalar_one()

    def insert(head_code: str) -> None:
        c.execute(
            text(
                """insert into public.department_receipt_lines
                     (receipt_id, routing_line_id, outcome_head_id, outcome_code, outcome_label,
                      quantity, condition_field_id)
                   select :rc, :rl, h.id, h.code, h.label, 1, :cond
                     from public.department_outcome_heads h where h.code = :h"""
            ),
            {"rc": receipt, "rl": line["id"], "h": head_code, "cond": _cond(line, "BPM_DIRTY")},
        )

    refused = "G-18: outcome REPAIRED is not available"
    with pytest.raises(DBAPIError, match=refused), c.begin_nested():
        insert("REPAIRED")
    insert("BPM_NON_WORKING")  # a BP head passes


def test_thermometer_categories_keep_the_shared_heads(db_conn: Connection, bp: Bp) -> None:
    c = as_admin(db_conn)
    rows = fetch_all(
        c,
        """select h.code from public.department_outcome_heads h
            where h.id in (select rms_private.outcome_head_ids_for_category(
                             (select id from public.product_categories where code = 'DMT')))""",
    )
    codes = {r["code"] for r in rows}
    assert "REPAIRED" in codes and not codes & BP_HEADS
