"""DEC-89 (user request 2026-12-14): Oval / Prismatic thermometer masters, Production department,
Non-Contact + Room thermometers to the RI store
(rms_private.apply_thermometer_masters_dec89, migration 20261214000100; runs on the DEC-87
catalogue).

* Mercury / Glass Thermometers split into Oval Thermometers ("OVAL" in the name) and Prismatic
  Thermometers (the rest); product codes kept.
* Oval: Inner Broken, Body Broken, Visually Ok, Wastage. Prismatic: Visually Ok, Body Broken with
  Mercury, Wastage. Both: Grading, Mercury Extraction, Production, Waste Management; heads Packaged
  Goods + Receive Mercury (in gms); actions Send New, Issue CN, Not Allowed.
* Stores: Oval / Prismatic -> OP, Non-Contact + Room -> RI, Digital -> DT.
* Guard (G-21): a condition outside the product's profile (Good / Old Model on an Oval) is refused.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.integration.conftest import as_admin, fetch_all
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p4_categorisation_lock import _choose, _items_gs, _line
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
OVAL = "ENCLOSED SCALE OVAL THERMOMETER"
OVAL_OTHER = "OVAL THERMOMETER (Other Brand)"
PRISMATIC = "PRISMATIC THERMOMETER (Other Brand)"
RECTAL = "RECTAL THERMOMETER"
AKUTEM_V = "AKUTEM THERMOMETER-V MERCURY"
DIGITAL = "DMT-101 DIGITAL THERMOMETER"
OVAL_DIGITAL = "OVAL DIGITAL THERMOMETER (1053)"  # digital, stays in its sub-category
NON_CONTACT = "HICKS NON-CONTACT INFRARED THERMOMETER"
ROOM = "ROOM THERMOMETER"
OVAL_CONDITIONS = ["Inner Broken", "Body Broken", "Visually Ok", "Wastage"]
PRISMATIC_CONDITIONS = ["Visually Ok", "Body Broken with Mercury", "Wastage"]
DEPARTMENTS = ["GRADING", "MERCURY_EXTRACTION", "PRODUCTION", "WASTE_MANAGEMENT"]
ACTIONS = ["SEND_NEW", "ISSUE_CN", "NOT_ALLOWED"]


@pytest.fixture
def products(db_conn: Connection) -> dict[str, str]:
    """DEC-87 catalogue + DEC-89 masters applied, profile version written now (the version
    trigger is deferred to commit, which a rolled-back test never reaches)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    assert c.execute(text("select rms_private.apply_thermometer_masters_dec89()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


def _profile(c: Connection, product_id: str, group: str) -> list[str]:
    return [
        r["code"]
        for r in fetch_all(
            c,
            """select code from rms_private.resolve_item_field_profile(cast(:p as uuid))
                 where field_group = :g order by sort_order""",
            p=product_id,
            g=group,
        )
    ]


def test_masters(db_conn: Connection, products: dict[str, str]) -> None:
    c = as_admin(db_conn)
    assert len(products) == 314  # nothing added or removed
    placed = {
        r["name"]: r["code"]
        for r in fetch_all(
            c,
            """select p.name, s.code from public.products p
                 join public.product_subcategories s on s.id = p.subcategory_id
                 join public.product_categories c on c.id = p.category_id
                where c.code = 'THERMOMETERS' and p.is_active""",
        )
    }
    assert placed[OVAL] == placed[OVAL_OTHER] == "OVAL_THERMOMETERS"
    assert placed["ENCLOSED SCALE OVAL THERMOMETER (OEM)"] == "OVAL_THERMOMETERS"
    for name in (PRISMATIC, RECTAL, AKUTEM_V, "DUMARK", "RECTAL", "OPTIMA THERMOMETER"):
        assert placed[name] == "PRISMATIC_THERMOMETERS", name
    assert placed[OVAL_DIGITAL] == "DIGITAL_CLINICAL_THERMOMETERS"
    assert sorted(set(placed.values())) == [
        "DIGITAL_CLINICAL_THERMOMETERS",
        "INFRARED_NON_CONTACT",
        "OVAL_THERMOMETERS",
        "PRISMATIC_THERMOMETERS",
        "ROOM_ENVIRONMENTAL",
        "VETERINARY_THERMOMETERS",
    ]
    assert (
        c.execute(
            text(
                """select count(*) from public.product_subcategories
                    where code = 'MERCURY_GLASS_THERMOMETERS' and is_active"""
            )
        ).scalar()
        == 0
    )

    for name in (OVAL, OVAL_OTHER):
        assert _profile(c, products[name], "CATEGORISATION") == [
            "COND_INNER_BROKEN",
            "COND_BODY_BROKEN",
            "COND_VISUALLY_OK",
            "COND_WASTAGE",
        ]
    for name in (PRISMATIC, RECTAL):
        assert _profile(c, products[name], "CATEGORISATION") == [
            "COND_VISUALLY_OK",
            "COND_BODY_BROKEN_WITH_MERCURY",
            "COND_WASTAGE",
        ]
    for name in (OVAL, PRISMATIC):
        assert _profile(c, products[name], "DEPARTMENT") == DEPARTMENTS
        assert _profile(c, products[name], "ACTION") == ACTIONS
    # Other thermometers keep the DEC-87 lists (Send Repaired, Old Model, five departments).
    assert "SEND_REPAIRED" in _profile(c, products[DIGITAL], "ACTION")
    assert "COND_OLD_MODEL" in _profile(c, products[DIGITAL], "CATEGORISATION")
    assert "PRODUCTION" not in _profile(c, products[DIGITAL], "DEPARTMENT")

    labels = {
        r["code"]: r["label"]
        for r in fetch_all(
            c,
            """select code, label from public.item_field_library
                where code in ('PRODUCTION', 'COND_BODY_BROKEN_WITH_MERCURY')""",
        )
    }
    assert labels == {
        "PRODUCTION": "Production",
        "COND_BODY_BROKEN_WITH_MERCURY": "Body Broken with Mercury",
    }
    loc = c.execute(
        text(
            "select value ->> 'PRODUCTION' from public.system_settings"
            " where key = 'department.location_by_code'"
        )
    ).scalar()
    assert loc == "DEPT_PRODUCTION"
    assert (
        c.execute(
            text("select count(*) from public.inventory_locations where code = 'DEPT_PRODUCTION'")
        ).scalar()
        == 1
    )

    def heads(name: str) -> list[tuple[str, bool, bool]]:
        return [
            (h["label"], h["requires_weight"], h["can_issue_to_store"])
            for h in fetch_all(
                c,
                """select h.label, h.requires_weight, h.can_issue_to_store
                      from public.department_outcome_heads h
                     where h.id in (select rms_private.outcome_head_ids_for_item(p.category_id,
                                                                                 p.subcategory_id)
                                      from public.products p where p.id = cast(:p as uuid))
                       and h.is_active
                     order by h.sort_order""",
                p=products[name],
            )
        ]

    expected_heads = [("Packaged Goods", False, True), ("Receive Mercury (in gms)", True, False)]
    assert heads(OVAL) == heads(PRISMATIC) == expected_heads
    assert ("Mercury Received (in grams)", True, False) in heads(DIGITAL)

    stores = {
        name: c.execute(
            text(
                "select s.code from public.intermediate_stores s"
                " where s.id = rms_private.store_for_product(:p)"
            ),
            {"p": products[name]},
        ).scalar_one()
        for name in (OVAL, PRISMATIC, DIGITAL, NON_CONTACT, ROOM)
    }
    assert stores == {OVAL: "OP", PRISMATIC: "OP", DIGITAL: "DT", NON_CONTACT: "RI", ROOM: "RI"}

    # Idempotent: a second run changes nothing.
    snap_sql = """select a.scope_type, a.subcategory_id::text, a.product_id::text, a.field_group,
                         a.field_id::text, a.sort_order
                    from public.item_field_assignments a order by 1, 2, 3, 4, 5"""
    before = (
        fetch_all(c, "select code, name, subcategory_id::text from public.products order by code"),
        fetch_all(c, snap_sql),
    )
    assert c.execute(text("select rms_private.apply_thermometer_masters_dec89()")).scalar_one()
    after = (
        fetch_all(c, "select code, name, subcategory_id::text from public.products order by code"),
        fetch_all(c, snap_sql),
    )
    assert after == before


async def test_conditions_offered_and_guarded(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
) -> None:
    async def fields(name: str) -> list[str]:
        res = await client.get(
            f"/api/v1/itemization/lookups/products/{products[name]}/fields",
            headers=_auth(actors.aman),
        )
        assert res.status_code == 200, res.text
        return [b["field_label"] for b in res.json()["allowed_buckets"]]

    assert await fields(OVAL) == OVAL_CONDITIONS
    assert await fields(PRISMATIC) == PRISMATIC_CONDITIONS

    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, products[OVAL], 4, 4)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200

    async def split(buckets: list[dict[str, Any]]) -> Any:
        return await client.patch(
            f"/api/v1/gs/{gs_id}/items/{item}",
            json={"buckets": buckets},
            headers=_auth(actors.aman),
        )

    # The old mapping (Good / Old Model) and the Prismatic-only condition are refused.
    for code in ("COND_GOOD", "COND_OLD_MODEL", "COND_BODY_BROKEN_WITH_MERCURY"):
        res = await split([{"field_code": code, "qty": 4}])
        assert res.status_code == 422, (code, res.text)
    res = await split(
        [
            {"field_code": "COND_INNER_BROKEN", "qty": 1},
            {"field_code": "COND_BODY_BROKEN", "qty": 1},
            {"field_code": "COND_VISUALLY_OK", "qty": 1},
            {"field_code": "COND_WASTAGE", "qty": 1},
        ]
    )
    assert res.status_code == 200, res.text
