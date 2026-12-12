"""DEC-87 (user request 2026-12-12): items.xlsx catalogue, Old Model, Expired / Short Expiry
(rms_private.apply_product_catalogue_dec87, migration 20261212000100).

* 314 products (318 sheet rows, exact duplicates skipped) in 17 categories / 54 sub-categories;
  everything else deleted (unused) or deactivated (history).
* Conditions: SET_DIGITAL / SET_MERCURY per the sheet (blank = the sub-category's set), Old Model on
  every item, Expired + Short Expiry on every item with an expiry date.
* Departments: Grading, Technician, Waste Management, Send To Vendor, Mercury Extraction.
* Received-back heads: Repaired Packed, Not-Repaired (Spare Parts), Fresh Packed (issuable to the
  Main Store), Wastage, Mercury Received (grams).
* Short Expiry is booked with the months until expiry: service 422 EXPIRY_MONTHS_REQUIRED /
  EXPIRY_MONTHS_NOT_APPLICABLE and the DB trigger gs_item_buckets_zz_expiry_months.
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
from tests.integration.gate_v4.test_p4_categorisation_lock import _choose, _items_gs, _line
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
DIAPER = "FREEDOM DIAPER PANT L"  # expiry item, standard set (blank in the sheet)
DIGITAL = "DMT-101 DIGITAL THERMOMETER"  # SET_DIGITAL in the sheet
JITO = "DT-10 DIGITAL THERMOMETER (JITO)"  # SET_MERCURY in the sheet, digital sub-category
RECTAL = "RECTAL"  # blank in the sheet, mercury / glass sub-category
FINGER_COT = "FINGER COT (L)"  # expiry item in a non-expiry sub-category
KNEE = "KNEE CAP (LARGE)"
STANDARD = ["Dirty/Scratched", "Visually Ok", "New Pcs Packed", "Damaged", "Old Model"]
MERCURY = ["Good", "Inner Broken", "Body Broken", "Wastage", "Old Model"]
EXPIRY = ["Expired", "Short Expiry"]


@pytest.fixture
def products(db_conn: Connection) -> dict[str, str]:
    """Catalogue applied + its profile version written now (the version trigger is deferred to
    commit, which a rolled-back test never reaches)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


def test_catalogue_is_the_sheet(db_conn: Connection, products: dict[str, str]) -> None:
    c = as_admin(db_conn)
    assert len(products) == 314
    # Names verbatim (sheet spellings kept), exact duplicates once.
    assert {"FREEDAM ADULT DIAPER M", "MACHENICAL WEIGHING SCALE"} <= products.keys()
    assert (
        c.execute(
            text("select count(*) from public.products where name = 'JH-106 COMPRESSURE NEBULIZER'")
        ).scalar()
        == 1
    )
    assert (
        c.execute(text("select count(*) from public.product_categories where is_active")).scalar()
        == 17
    )
    assert (
        c.execute(
            text("select count(*) from public.product_subcategories where is_active")
        ).scalar()
        == 54
    )
    placed = fetch_all(
        c,
        """select p.name, s.code from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
            where p.name in ('N-950 DIGITAL BP MONITOR', 'N-95 MASK',
                             'MERCURY FREE SPHYGMOMANOMETER', 'MERCURY FREE CLINICAL THERMOMETER',
                             'NEBULIZER (Other Brand)', 'IV CANNULA FIXATOR')""",
    )
    assert {r["name"]: r["code"] for r in placed} == {
        "N-950 DIGITAL BP MONITOR": "DIGITAL_BP_MONITORS",
        "N-95 MASK": "FACE_MASKS",
        "MERCURY FREE SPHYGMOMANOMETER": "SPHYGMOMANOMETERS",
        "MERCURY FREE CLINICAL THERMOMETER": "DIGITAL_CLINICAL_THERMOMETERS",
        "NEBULIZER (Other Brand)": "COMPRESSOR_NEBULIZERS",
        "IV CANNULA FIXATOR": "CANNULA_FIXATORS",
    }
    depts = fetch_all(
        c,
        "select code, label from public.item_field_library"
        " where field_group = 'DEPARTMENT' and is_active order by sort_order",
    )
    assert [(d["code"], d["label"]) for d in depts] == [
        ("GRADING", "Grading"),
        ("REPAIR", "Technician"),
        ("WASTE_MANAGEMENT", "Waste Management"),
        ("SEND_TO_VENDOR", "Send To Vendor"),
        ("MERCURY_EXTRACTION", "Mercury Extraction"),
    ]
    heads = fetch_all(
        c,
        """select code, label, is_wastage, requires_weight, can_issue_to_store
             from public.department_outcome_heads where is_active order by sort_order""",
    )
    assert [
        (h["label"], h["is_wastage"], h["requires_weight"], h["can_issue_to_store"]) for h in heads
    ] == [
        ("Repaired Packed Pieces", False, False, False),
        ("Not-Repaired (Spare Parts Can Be Used)", False, False, False),
        ("Fresh Packed Pieces", False, False, True),
        ("Wastage", True, False, False),
        ("Mercury Received (in grams)", False, True, False),
    ]
    mercury_cats = fetch_all(
        c,
        """select c.code from public.department_outcome_head_categories m
             join public.department_outcome_heads h on h.id = m.outcome_head_id
             join public.product_categories c on c.id = m.category_id
            where h.code = 'RTN_MERCURY_RECEIVED'""",
    )
    assert [r["code"] for r in mercury_cats] == ["THERMOMETERS"]
    stores = {
        name: c.execute(
            text(
                "select s.code from public.intermediate_stores s"
                " where s.id = rms_private.store_for_product(:p)"
            ),
            {"p": products[name]},
        ).scalar_one()
        for name in (DIGITAL, RECTAL, DIAPER)
    }
    assert stores == {DIGITAL: "DT", RECTAL: "OP", DIAPER: "RI"}
    every = c.execute(
        text(
            """select count(*) from public.products p
                where p.is_active and exists (
                  select 1 from rms_private.resolve_item_field_profile(p.id) r
                   where r.code = 'COND_OLD_MODEL')"""
        )
    ).scalar()
    assert every == 314
    # Idempotent: a second run changes nothing (same codes).
    before = fetch_all(c, "select code, name from public.products order by code")
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    assert fetch_all(c, "select code, name from public.products order by code") == before


async def test_conditions_per_item(
    client: AsyncClient, actors: Actors, products: dict[str, str]
) -> None:
    async def fields(name: str) -> list[dict[str, Any]]:
        res = await client.get(
            f"/api/v1/itemization/lookups/products/{products[name]}/fields",
            headers=_auth(actors.aman),
        )
        assert res.status_code == 200, res.text
        return list(res.json()["allowed_buckets"])

    def labels(rows: list[dict[str, Any]]) -> list[str]:
        return [b["field_label"] for b in rows]

    assert labels(await fields(DIGITAL)) == STANDARD
    assert labels(await fields(JITO)) == MERCURY
    assert labels(await fields(RECTAL)) == MERCURY
    assert labels(await fields(KNEE)) == STANDARD
    assert labels(await fields(DIAPER)) == STANDARD + EXPIRY
    assert labels(await fields(FINGER_COT)) == STANDARD + EXPIRY
    asks = {b["field_code"]: b["requires_expiry_months"] for b in await fields(DIAPER)}
    assert asks["COND_SHORT_EXPIRY"] is True
    assert not any(v for k, v in asks.items() if k != "COND_SHORT_EXPIRY")


async def _patch_split(
    client: AsyncClient, token: str, gs_id: str, item: str, buckets: list[dict[str, Any]]
) -> Any:
    return await client.patch(
        f"/api/v1/gs/{gs_id}/items/{item}", json={"buckets": buckets}, headers=_auth(token)
    )


async def test_short_expiry_needs_months(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    db_conn: Connection,
) -> None:
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, products[DIAPER], 5, 5)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200

    # Short Expiry without its months -> refused.
    res = await _patch_split(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_VISUALLY_OK", "qty": 2},
            {"field_code": "COND_SHORT_EXPIRY", "qty": 3},
        ],
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "EXPIRY_MONTHS_REQUIRED"
    # Months on a condition that does not ask for them -> refused.
    res = await _patch_split(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_VISUALLY_OK", "qty": 2, "expiry_months": 4},
            {"field_code": "COND_SHORT_EXPIRY", "qty": 3, "expiry_months": 6},
        ],
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "EXPIRY_MONTHS_NOT_APPLICABLE"
    # Out of range -> refused by the request model.
    res = await _patch_split(
        client,
        actors.aman,
        gs_id,
        item,
        [{"field_code": "COND_SHORT_EXPIRY", "qty": 5, "expiry_months": 121}],
    )
    assert res.status_code == 422, res.text
    # Correct: saved and shown with the line.
    res = await _patch_split(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_VISUALLY_OK", "qty": 1},
            {"field_code": "COND_EXPIRED", "qty": 1},
            {"field_code": "COND_SHORT_EXPIRY", "qty": 3, "expiry_months": 6},
        ],
    )
    assert res.status_code == 200, res.text
    state = await client.get(f"/api/v1/gs/{gs_id}/itemization", headers=_auth(actors.aman))
    assert state.status_code == 200, state.text
    line = next(i for i in state.json()["items"] if i["id"] == item)
    months = {b["field_code"]: b["expiry_months"] for b in line["buckets"]}
    assert months == {"COND_VISUALLY_OK": None, "COND_EXPIRED": None, "COND_SHORT_EXPIRY": 6}

    # The database refuses the same, whatever the client (guard, not only the API).
    c = as_admin(db_conn)
    for sql in (
        """update public.gs_item_buckets set expiry_months = null
            where gs_item_id = :i and field_code = 'COND_SHORT_EXPIRY'""",
        """update public.gs_item_buckets set expiry_months = 3
            where gs_item_id = :i and field_code = 'COND_VISUALLY_OK'""",
    ):
        c.execute(text("savepoint dec87"))
        with pytest.raises(DBAPIError, match="EXPIRY_MONTHS_"):
            c.execute(text(sql), {"i": item})
        c.execute(text("rollback to savepoint dec87"))


async def test_admin_flag_is_categorisation_only(client: AsyncClient, actors: Actors) -> None:
    res = await client.post(
        "/api/v1/config/item-field-profiles/fields",
        json={
            "field_group": "CATEGORISATION",
            "label": "Near Expiry Test",
            "requires_expiry_months": True,
        },
        headers=_auth(actors.admin, key()),
    )
    assert res.status_code == 201, res.text
    assert res.json()["requires_expiry_months"] is True
    res = await client.post(
        "/api/v1/config/item-field-profiles/fields",
        json={
            "field_group": "DEPARTMENT",
            "label": "Expiry Dept Test",
            "requires_expiry_months": True,
        },
        headers=_auth(actors.admin, key()),
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "FLAG_NOT_ALLOWED"
