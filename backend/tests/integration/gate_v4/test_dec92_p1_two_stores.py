"""DEC-92 P1 (user spec + answers 2026-12-18): two Intermediate Stores on the live catalogue.

rms_private.apply_offline_workflow_dec92_p1 (migration 20261218000100), run on the DEC-87 catalogue
+ DEC-89 masters:
* Digital, Oval and Prismatic thermometers -> DT, renamed "Intermediate Store User 2" (one slip,
  one user); Veterinary, Non-Contact and Room thermometers (and everything unmapped) -> RI.
* OP is deactivated (never deleted) when nothing is open on it.
* Idempotent. The slip grants (RI generates, the Executive does not) are covered by
  test_p5_transfer_slips / test_dec86_retire_rm / test_journeys.
"""

from __future__ import annotations

import pytest
from sqlalchemy import Connection, text

from tests.integration.conftest import as_admin, fetch_all

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
OVAL = "ENCLOSED SCALE OVAL THERMOMETER"
PRISMATIC = "PRISMATIC THERMOMETER (Other Brand)"
DIGITAL = "DMT-101 DIGITAL THERMOMETER"
NON_CONTACT = "HICKS NON-CONTACT INFRARED THERMOMETER"
ROOM = "ROOM THERMOMETER"
VETERINARY = "VETERINARY THERMOMETER"


@pytest.fixture
def products(db_conn: Connection) -> dict[str, str]:
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    assert c.execute(text("select rms_private.apply_thermometer_masters_dec89()")).scalar_one()
    assert c.execute(text("select rms_private.apply_offline_workflow_dec92_p1()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


def _stores(c: Connection, products: dict[str, str]) -> dict[str, str]:
    return {
        name: c.execute(
            text(
                "select s.code from public.intermediate_stores s"
                " where s.id = rms_private.store_for_product(:p)"
            ),
            {"p": products[name]},
        ).scalar_one()
        for name in (OVAL, PRISMATIC, DIGITAL, NON_CONTACT, ROOM, VETERINARY)
    }


def test_user_2_takes_digital_oval_prismatic_and_ri_the_rest(
    db_conn: Connection, products: dict[str, str]
) -> None:
    c = as_admin(db_conn)
    assert _stores(c, products) == {
        OVAL: "DT",
        PRISMATIC: "DT",
        DIGITAL: "DT",
        NON_CONTACT: "RI",
        ROOM: "RI",
        VETERINARY: "RI",
    }
    stores = {
        r["code"]: r
        for r in fetch_all(
            c,
            """select s.code, s.name, s.is_active, s.is_default, r.name as role_name
                 from public.intermediate_stores s join public.roles r on r.id = s.role_id""",
        )
    }
    assert stores["OP"]["is_active"] is False  # deactivated, never deleted (DEC-61)
    assert stores["DT"]["name"] == stores["DT"]["role_name"] == "Intermediate Store User 2"
    assert stores["RI"]["is_active"] and stores["RI"]["is_default"]
    assert [
        r["code"]
        for r in fetch_all(
            c,
            """select s.code from public.intermediate_store_category_map m
             join public.intermediate_stores s on s.id = m.store_id where s.code = 'OP'""",
        )
    ] == []


def test_rerun_changes_nothing(db_conn: Connection, products: dict[str, str]) -> None:
    c = as_admin(db_conn)
    snap = """select m.store_id::text, m.category_id::text, m.subcategory_id::text
                from public.intermediate_store_category_map m order by 1, 2, 3"""
    before = (fetch_all(c, snap), _stores(c, products))
    assert c.execute(text("select rms_private.apply_offline_workflow_dec92_p1()")).scalar_one()
    assert (fetch_all(c, snap), _stores(c, products)) == before
    assert (
        c.execute(
            text(
                "select count(*) from public.print_templates"
                " where code = 'TRANSFER_SLIP' and status = 'PUBLISHED'"
            )
        ).scalar_one()
        == 1
    )
