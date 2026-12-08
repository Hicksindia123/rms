"""DEC-81 (user request 2026-12-08): the product catalogue and its masters are replaced by
PRODUCTS.xlsx (migration 20261208000100, rms_private.apply_product_catalogue_dec81).

* 65 products in 14 categories / 25 sub-categories; every other product, category, condition,
  department and received-back head is deleted (unused) or deactivated (history).
* Thermometer and BP Monitor carry their masters per SUB-CATEGORY (conditions, departments and
  received-back heads differ per sub-category).
* "Waste" and "NR (Not Repairable)" need no receiving (department.no_work_codes).
* "Mercury Receiving" requires the weight in grams (service 422 WEIGHT_REQUIRED, DB trigger).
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
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["rm"]  # fixture re-used from the P5 tests

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"

CATEGORIES = {
    "THERMOMETER": 20,
    "BP_MONITOR": 5,
    "NEBULIZER": 4,
    "OXIMETER": 2,
    "VAPORIZER": 3,
    "PREGNANCY_TEST_KIT": 3,
    "CREPE_BANDAGES": 8,
    "HOT_WATER_BOTTLE": 6,
    "TAPE_DIAPERS": 3,
    "PANT_DIAPERS": 3,
    "STETHOSCOPE": 3,
    "AIR_MATTRESS": 1,
    "WEIGHING_SCALE": 3,
    "SPHYGMOMANOMETER": 1,
}
DIGITAL = "DMT-102 Digital (with Beeper Alarm)"
PRISMATIC = "A-01 Akutem Thermometer"
NEBULIZER = "NEB-220 Compressor Nebulizer"
BP_DIGITAL = "N-825 Digital BP Monitor"


class Cat81:
    def __init__(self, products: dict[str, str], op_id: str, op: str, dt_id: str, dt: str) -> None:
        self.products = products
        self.op_id = op_id
        self.op = op
        self.dt_id = dt_id
        self.dt = dt


@pytest.fixture
def cat81(db_conn: Connection, users: UserFactory, make_token: JwtFactory) -> Cat81:
    """Catalogue applied + its profile version written now (the version trigger is deferred to
    commit, which a rolled-back test never reaches)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec81()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    op_id = users.create(roles=["ISTORE_OP"], full_name="Omar OP Store")
    dt_id = users.create(roles=["ISTORE_DT"], full_name="Dina DT Store")
    return Cat81(
        {r["name"]: r["id"] for r in rows}, op_id, make_token(op_id), dt_id, make_token(dt_id)
    )


# --- catalogue -----------------------------------------------------------------------------------
def test_catalogue_is_replaced(db_conn: Connection, cat81: Cat81) -> None:
    c = as_admin(db_conn)
    counts = fetch_all(
        c,
        """select c.code, count(p.id)::int as n
             from public.product_categories c
             join public.products p on p.category_id = c.id and p.is_active
            where c.is_active
            group by c.code""",
    )
    assert {r["code"]: r["n"] for r in counts} == CATEGORIES
    # Nothing else is active: no other category, product, condition or received-back head.
    assert c.execute(text("select count(*) from public.products where is_active")).scalar() == 65
    assert (
        c.execute(text("select count(*) from public.product_categories where is_active")).scalar()
        == 14
    )
    prefixes = "THD|THP|THO|THR|THN|BPD|BPA|NEB|OXM|VAP|PTK|CRB|HWB|TDP|PDP|STH|AMT|WSC|SPH"
    stray = fetch_all(
        c,
        """select code from public.item_field_library
            where field_group = 'CATEGORISATION' and is_active and code !~ :pattern""",
        pattern=f"^({prefixes})_",
    )
    assert stray == []
    assert (
        c.execute(
            text(
                """select count(*) from public.department_outcome_heads
                    where is_active and code in ('REPAIRED', 'WASTAGE', 'OXI_WORKING')"""
            )
        ).scalar()
        == 0
    )
    # Sub-category scope: a digital and a prismatic thermometer have different conditions.
    stores = {
        name: c.execute(
            text(
                """select s.code from public.intermediate_stores s
                    where s.id = rms_private.store_for_product(:p)"""
            ),
            {"p": cat81.products[name]},
        ).scalar_one()
        for name in (DIGITAL, PRISMATIC, NEBULIZER, BP_DIGITAL)
    }
    assert stores == {DIGITAL: "DT", PRISMATIC: "OP", NEBULIZER: "RI", BP_DIGITAL: "RI"}
    no_work = c.execute(
        text("select value from public.system_settings where key = 'department.no_work_codes'")
    ).scalar_one()
    assert {"STORE", "WASTE_MANAGEMENT", "NOT_REPAIRABLE"} <= set(no_work)
    # Idempotent: a second run changes nothing.
    before = c.execute(text("select count(*) from public.products")).scalar_one()
    assert c.execute(text("select rms_private.apply_product_catalogue_dec81()")).scalar_one()
    assert c.execute(text("select count(*) from public.products")).scalar_one() == before
    assert c.execute(text("select count(*) from public.products where is_active")).scalar() == 65


async def test_conditions_follow_the_sub_category(
    client: AsyncClient, actors: Actors, cat81: Cat81
) -> None:
    async def buckets(name: str) -> list[str]:
        res = await client.get(
            f"/api/v1/itemization/lookups/products/{cat81.products[name]}/fields",
            headers=_auth(actors.aman),
        )
        assert res.status_code == 200, res.text
        return [b["field_label"] for b in res.json()["allowed_buckets"]]

    assert await buckets(DIGITAL) == ["Visually Ok", "Dirty/Scratched", "Damaged"]
    assert await buckets(PRISMATIC) == [
        "Visually Ok",
        "Bulb Broken without Mercury",
        "Broken with Mercury",
    ]
    assert await buckets(NEBULIZER) == ["Old Model (Short Remark)", "Return To Vendor"]


# --- flow helpers --------------------------------------------------------------------------------
async def _routed(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    token: str,
    product: str,
    buckets: dict[str, int],
    routes: list[tuple[str, str, int]],
) -> tuple[str, list[dict[str, Any]]]:
    """A locked GS with one line of `product` split into `buckets`, its slip acknowledged by the
    store user `token`, routed (condition code, department code, qty). Returns (gs, DINs)."""
    qty = sum(buckets.values())
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, product, qty, qty)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    res = await client.patch(
        f"/api/v1/gs/{gs_id}/items/{item}",
        json={"buckets": [{"field_code": k, "qty": v} for k, v in buckets.items()]},
        headers=_auth(actors.aman),
    )
    assert res.status_code == 200, res.text
    res = await _lock(client, actors.aman, gs_id)
    assert res.status_code == 200, res.text
    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slip = gen.json()["slips"][0]
    await _ack(client, token, slip["id"])
    view = (await _view(client, token, gs_id)).json()
    st_item = view["items"][0]
    order = [cnd["field_code"] for cnd in st_item["conditions"]]
    res = await _route(
        client,
        token,
        gs_id,
        slip["store"]["id"],
        [_route_line(st_item, order.index(code), dept, n) for code, dept, n in routes],
    )
    assert res.status_code == 200, res.text
    return gs_id, res.json()["dins"]


async def _din_line(client: AsyncClient, token: str, din_id: str) -> dict[str, Any]:
    res = await client.get(f"/api/v1/department-routing/{din_id}", headers=_auth(token))
    assert res.status_code == 200, res.text
    line: dict[str, Any] = res.json()["lines"][0]
    return line


def _cond(din_line: dict[str, Any], code: str) -> str:
    return str(next(o["field_id"] for o in din_line["condition_options"] if o["code"] == code))


# --- Mercury Receiving: weight required ----------------------------------------------------------
async def test_mercury_receiving_requires_the_weight(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    cat81: Cat81,
) -> None:
    _, dins = await _routed(
        client,
        storage,
        actors,
        masters,
        rm,
        cat81.op,
        cat81.products[PRISMATIC],
        {"THP_BROKEN_WITH_MERCURY": 2, "THP_VISUALLY_OK": 1},
        [
            ("THP_BROKEN_WITH_MERCURY", "MERCURY_EXTRACTION", 2),
            ("THP_VISUALLY_OK", "STORE", 1),
        ],
    )
    assert [d["department_code"] for d in dins] == ["MERCURY_EXTRACTION"]
    din = dins[0]
    heads = await _heads(client, cat81.op)
    line = await _din_line(client, cat81.op, din["id"])
    by_id = {v: k for k, v in heads.items()}
    # Prismatic sub-category heads only.
    assert {by_id[h] for h in line["outcome_head_ids"]} == {"THP_MERCURY_RECEIVING"}
    cond = _cond(line, "THP_BROKEN_WITH_MERCURY")

    res = await _receive(
        client, cat81.op, din["id"], [_rl(line, heads["THP_MERCURY_RECEIVING"], 2, cond)]
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "WEIGHT_REQUIRED"

    # A head of another sub-category (Digital Thermometer) is refused for this line.
    other = _rl(line, heads["THD_VISUALLY_OKAY_AND_WORKING"], 2, cond)
    res = await _receive(client, cat81.op, din["id"], [other])
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "OUTCOME_HEAD_NOT_FOR_CATEGORY"

    ok = {**_rl(line, heads["THP_MERCURY_RECEIVING"], 2, cond), "weight_grams": "12.5"}
    res = await _receive(client, cat81.op, din["id"], [ok])
    assert res.status_code == 200, res.text
    lines = res.json()["receipt"]["lines"]
    assert [(ln["outcome_code"], float(ln["weight_grams"])) for ln in lines] == [
        ("THP_MERCURY_RECEIVING", 12.5)
    ]
    assert res.json()["store"]["status"] == "READY_FOR_ANALYSIS"


async def test_weight_is_refused_on_other_heads(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    cat81: Cat81,
) -> None:
    """Digital Thermometer: Waste needs no receiving (no DIN); Cleaning heads take no weight."""
    _, dins = await _routed(
        client,
        storage,
        actors,
        masters,
        rm,
        cat81.dt,
        cat81.products[DIGITAL],
        {"THD_DAMAGED": 1, "THD_DIRTY_SCRATCHED": 2},
        [("THD_DAMAGED", "WASTE_MANAGEMENT", 1), ("THD_DIRTY_SCRATCHED", "CLEANING", 2)],
    )
    assert [d["department_code"] for d in dins] == ["CLEANING"]
    heads = await _heads(client, cat81.dt)
    line = await _din_line(client, cat81.dt, dins[0]["id"])
    by_id = {v: k for k, v in heads.items()}
    assert {by_id[h] for h in line["outcome_head_ids"]} == {
        "THD_VISUALLY_OKAY_BUT_NOT_WORKING",
        "THD_DIRTY_SCRATCHED_WORKING",
        "THD_DIRTY_SCRATCHED_NOT_WORKING",
        "THD_VISUALLY_OKAY_AND_WORKING",
    }
    rl = {
        **_rl(line, heads["THD_DIRTY_SCRATCHED_WORKING"], 2, _cond(line, "THD_DIRTY_SCRATCHED")),
        "weight_grams": "3",
    }
    res = await _receive(client, cat81.dt, dins[0]["id"], [rl])
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "WEIGHT_NOT_APPLICABLE"


# --- DB guards -----------------------------------------------------------------------------------
async def test_db_enforces_weight_and_sub_category_heads(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    cat81: Cat81,
    users: UserFactory,
    db_conn: Connection,
) -> None:
    """Direct SQL cannot bypass the service: weight required / refused, head scope, history."""
    _, dins = await _routed(
        client,
        storage,
        actors,
        masters,
        rm,
        cat81.op,
        cat81.products[PRISMATIC],
        {"THP_BROKEN_WITH_MERCURY": 3},
        [("THP_BROKEN_WITH_MERCURY", "MERCURY_EXTRACTION", 3)],
    )
    line = await _din_line(client, cat81.op, dins[0]["id"])
    cond = _cond(line, "THP_BROKEN_WITH_MERCURY")
    c = as_admin(db_conn)
    users.set_actor(cat81.op_id)
    receipt = c.execute(
        text(
            """insert into public.department_receipts (receipt_no, routing_id, received_by)
               values ('DEC80-RCPT', :r, :u) returning id"""
        ),
        {"r": dins[0]["id"], "u": cat81.op_id},
    ).scalar_one()

    def insert(head: str, weight: str | None) -> Any:
        return c.execute(
            text(
                """insert into public.department_receipt_lines
                     (receipt_id, routing_line_id, outcome_head_id, outcome_code, outcome_label,
                      quantity, condition_field_id, weight_grams)
                   select :rc, :rl, h.id, h.code, h.label, 1, :cond, cast(:w as numeric)
                     from public.department_outcome_heads h where h.code = :head
                   returning id"""
            ),
            {"rc": receipt, "rl": line["id"], "cond": cond, "head": head, "w": weight},
        ).scalar_one()

    with pytest.raises(DBAPIError, match="WEIGHT_REQUIRED"), c.begin_nested():
        insert("THP_MERCURY_RECEIVING", None)
    with pytest.raises(DBAPIError, match="G-18: outcome THO_MERCURY_RECEIVING"), c.begin_nested():
        insert("THO_MERCURY_RECEIVING", "4")  # Oval head on a Prismatic line
    line_id = insert("THP_MERCURY_RECEIVING", "4.250")
    with pytest.raises(DBAPIError, match="G-18"), c.begin_nested():
        c.execute(
            text("update public.department_receipt_lines set weight_grams = 1 where id = :i"),
            {"i": line_id},
        )
