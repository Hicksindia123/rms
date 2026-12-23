"""DEC-94 (user request 2026-12-23): 14 categories of the Category Default Decision Sheet
(rows 2, 5, 9, 11-17, 19, 21, 24, 26) are removed from the product catalogue
(rms_private.apply_catalogue_removal_dec94, migration 20261223000100).

* the 28 products of the 13 live sub-categories leave the catalogue (deleted when unused);
* the 13 sub-categories and the two categories they emptied (IV & Infusion, Immobilization &
  Casting) go too, with their profile assignments, store map and head map rows;
* nothing else changes; a second run changes nothing.
"""

from __future__ import annotations

import pytest
from sqlalchemy import Connection, text

from tests.integration.conftest import as_admin, fetch_all

pytestmark = pytest.mark.gate_v4

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"

REMOVED_SUBS = {
    ("WOUND_CARE_DRESSINGS", "TAPES"),
    ("WOUND_CARE_DRESSINGS", "CANNULA_FIXATORS"),
    ("INCONTINENCE_BEDCARE", "WIPES"),
    ("ANTISEPTICS_TOPICALS", "OINTMENTS"),
    ("ANTISEPTICS_TOPICALS", "DISINFECTANTS_REPELLENTS"),
    ("ANTISEPTICS_TOPICALS", "MEDICAL_GELS"),
    ("ANTISEPTICS_TOPICALS", "PLASTERS_TOPICALS"),
    ("IV_INFUSION", "IV_SETS"),
    ("IMMOBILIZATION_CASTING", "PLASTER_OF_PARIS"),
    ("PPE", "SURGICAL_CAPS"),
    ("RAPID_DIAGNOSTIC_TESTS", "INFECTIOUS_DISEASE_TESTS"),
    ("RESPIRATORY_CARE", "NEBULIZER_MASKS_ACCESSORIES"),
    ("RESPIRATORY_CARE", "SUCTION_MACHINES"),
}
REMOVED_PRODUCTS = {
    '1" MICROPOROUS TAPE',
    '1/2" MICROPOROUS TAPE',
    '2" MICROPOROUS TAPE',
    '3" MICROPOROUS TAPE',
    "HIXPORE SURGICAL TAPE",
    "I.V. FIX CANNU FIXTOR PA",
    "I.V. FIX CANNU FIXTOR PL",
    "HIXFIX 10CM X 2.7M",
    "HIXFIX 15CM X 2.7M",
    "IV CANNULA FIXATOR",
    'PREMIUM BODYWIPES 10"S',
    "HICKS BABY WIPES",
    "HIXADINE OINTMENT 20 GRAM",
    "HIXADINE OINTMENT 250 GRAM",
    "GO PURE SURFACE DISINFECTANT SPRAY",
    "HICKS MOSQUITO REPELLENT 100ML",
    "HICKS ECG GEL 250ML",
    "ULTRASOUND GEL",
    "CORN PLASTER",
    "IV-08-I.V.SET REGULAR",
    "IV SET REGULAR",
    "PLASTER OF PARIS",
    "DISPOSABLE SURGEONS CAP",
    "MALARIA ANTIGEN (PF/PV) TEST KIT",
    "NEBULIZER MASK ADULT",
    "NEBULIZER MASK PEDIATRIC",
    "HICKS SUCTION MACHINE",
    "SM-010 SUCTION MACHINE",
}


def _active(c: Connection) -> dict[str, tuple[str, str]]:
    rows = fetch_all(
        c,
        """select p.name, c.code as cat, s.code as sub from public.products p
             join public.product_categories c on c.id = p.category_id
             left join public.product_subcategories s on s.id = p.subcategory_id
            where p.is_active""",
    )
    return {r["name"]: (r["cat"], r["sub"]) for r in rows}


def test_fourteen_sheet_categories_leave_the_catalogue(db_conn: Connection) -> None:
    c = as_admin(db_conn)
    # Start from the full DEC-87 catalogue inside this rolled-back transaction.
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    before = _active(c)
    assert len(before) == 314
    assert before.keys() >= REMOVED_PRODUCTS
    assert {before[n][0:2] for n in REMOVED_PRODUCTS} == REMOVED_SUBS

    removed = c.execute(text("select rms_private.apply_catalogue_removal_dec94()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    assert removed == 28

    after = _active(c)
    assert len(after) == 286
    assert not REMOVED_PRODUCTS & after.keys()
    # Every other product is untouched, in its own sub-category.
    assert after == {n: v for n, v in before.items() if n not in REMOVED_PRODUCTS}
    # Unused rows are deleted, not only switched off.
    assert (
        c.execute(
            text("select count(*) from public.products where name = any(:n)"),
            {"n": sorted(REMOVED_PRODUCTS)},
        ).scalar()
        == 0
    )
    subs = fetch_all(
        c,
        """select c.code as cat, s.code, s.is_active from public.product_subcategories s
             join public.product_categories c on c.id = s.category_id""",
    )
    assert not REMOVED_SUBS & {(r["cat"], r["code"]) for r in subs}
    # Active ones: a row that history references stays, inactive (DEC-87 / DEC-94 pattern).
    assert len([r for r in subs if r["is_active"]]) == 41
    cats = {
        r["code"]
        for r in fetch_all(c, "select code from public.product_categories where is_active")
    }
    assert not {"IV_INFUSION", "IMMOBILIZATION_CASTING"} & cats
    assert len(cats) == 15
    # PPE keeps Face Masks, Respiratory Care its nebulizers.
    assert {"PPE", "RESPIRATORY_CARE", "WOUND_CARE_DRESSINGS", "ANTISEPTICS_TOPICALS"} <= cats
    # No dangling master rows.
    assert (
        c.execute(
            text(
                """select count(*) from public.item_field_assignments a
                    where (a.product_id is not null
                           and not exists (select 1 from public.products p
                                            where p.id = a.product_id))
                       or (a.subcategory_id is not null
                           and not exists (select 1 from public.product_subcategories s
                                            where s.id = a.subcategory_id))"""
            )
        ).scalar()
        == 0
    )

    # Idempotent: a second run changes nothing.
    assert c.execute(text("select rms_private.apply_catalogue_removal_dec94()")).scalar_one() == 0
    assert _active(c) == after
