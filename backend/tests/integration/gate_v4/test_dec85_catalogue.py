"""DEC-85 (user request 2026-12-10): the product catalogue and its masters are replaced by
items_new.csv (rms_private.apply_product_catalogue_dec85, migration 20261210000200).

* 1 category (Thermometer), 3 sub-categories, 17 products; everything else deleted (unused) or
  deactivated (history).
* Digital: Visually Ok / Dirty/Scratched / Damaged -> Technician, Waste Management; received back
  Repaired, Finished Goods (both ready sellable = issuable to store), Wastage.
* Prismatic / Oval: Waste Management, Mercury Extraction, Grading with the suggested department per
  condition; received back Record Mercury (grams), Finished Goods, Wastage, Non-Repairable (Loose,
  Hard), Repairable (Mercury Crack, Slip).
* End to end: Digital pieces come back "Finished Goods" and are issued to the Main Store.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec81_catalogue import _cond, _din_line, _routed
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import _stock_by_location, rm
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _receive, _rl
from tests.integration.gate_v4.test_p9_store_analysis import _decide
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

# DEC-92: these tests prove the store-analysis rules (DEC-69/75) that goods slips locked before
# DEC-92 still follow; the RI verdict path is in test_dec92_p2_verdict_gate.py.
pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]

__all__ = ["rm"]  # fixture re-used from the P5 tests

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
DIGITAL = "DMT-102 Digital (with Beeper Alarm)"
PRISMATIC = "A-01 Akutem Thermometer"
OVAL = "O-01 Oval Thermometers"
NON_CONTACT = "NT-Infra Infrared Non-Contact Thermometer"


class Cat85:
    def __init__(self, products: dict[str, str], op: str, dt: str) -> None:
        self.products = products
        self.op = op
        self.dt = dt


@pytest.fixture
def cat85(db_conn: Connection, users: UserFactory, make_token: JwtFactory) -> Cat85:
    """Catalogue applied + its profile version written now (the version trigger is deferred to
    commit, which a rolled-back test never reaches)."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec85()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    op = make_token(users.create(roles=["ISTORE_OP"], full_name="Omar OP Store"))
    dt = make_token(users.create(roles=["ISTORE_DT"], full_name="Dina DT Store"))
    return Cat85({r["name"]: r["id"] for r in rows}, op, dt)


def test_catalogue_is_the_csv(db_conn: Connection, cat85: Cat85) -> None:
    c = as_admin(db_conn)
    counts = fetch_all(
        c,
        """select c.code as cat, s.code as sub, count(p.id)::int as n
             from public.products p
             join public.product_categories c on c.id = p.category_id
             join public.product_subcategories s on s.id = p.subcategory_id
            where p.is_active group by c.code, s.code""",
    )
    assert {(r["cat"], r["sub"]): r["n"] for r in counts} == {
        ("THERMOMETER", "DIGITAL_THERMOMETER"): 10,
        ("THERMOMETER", "NON_CONTACT_THERMOMETER"): 1,
        ("THERMOMETER", "PRISMATIC_THERMOMETER"): 5,
        ("THERMOMETER", "OVAL_THERMOMETER"): 1,
    }
    assert c.execute(text("select count(*) from public.products where is_active")).scalar() == 17
    assert (
        c.execute(text("select count(*) from public.product_categories where is_active")).scalar()
        == 1
    )
    depts = fetch_all(
        c,
        "select code, label from public.item_field_library"
        " where field_group = 'DEPARTMENT' and is_active order by sort_order",
    )
    assert [(d["code"], d["label"]) for d in depts] == [
        ("REPAIR", "Technician"),
        ("MERCURY_EXTRACTION", "Mercury Extraction"),
        ("GRADING", "Grading"),
        ("WASTE_MANAGEMENT", "Waste Management"),
    ]
    # Suggested department per condition (CSV hints).
    sugg = fetch_all(
        c,
        """select l.code, d.code as dept from public.item_field_library l
             left join public.item_field_library d on d.id = l.default_department_id
            where l.field_group = 'CATEGORISATION' and l.is_active and l.code like 'THO_%'""",
    )
    assert {r["code"]: r["dept"] for r in sugg} == {
        "THO_INNER_BROKEN": "MERCURY_EXTRACTION",
        "THO_BODY_BROKEN": "MERCURY_EXTRACTION",
        "THO_VISUALLY_OK": "GRADING",
        "THO_WASTAGE": "WASTE_MANAGEMENT",
    }
    heads = fetch_all(
        c,
        """select s.code as sub, h.code, h.is_wastage, h.requires_weight, h.can_issue_to_store
             from public.department_outcome_heads h
             join public.department_outcome_head_categories m on m.outcome_head_id = h.id
             join public.product_subcategories s on s.id = m.subcategory_id
            where h.is_active order by h.sort_order""",
    )
    by_sub: dict[str, list[str]] = {}
    for h in heads:
        by_sub.setdefault(h["sub"], []).append(h["code"])
    assert by_sub["DIGITAL_THERMOMETER"] == ["THD_REPAIRED", "THD_FINISHED_GOODS", "THD_WASTAGE"]
    # Non Contact: its own sub-category with the Digital masters of the CSV.
    assert by_sub["NON_CONTACT_THERMOMETER"] == by_sub["DIGITAL_THERMOMETER"]
    assert by_sub["OVAL_THERMOMETER"] == [
        "THO_RECORD_MERCURY",
        "THO_FINISHED_GOODS",
        "THO_WASTAGE",
        "THO_NON_REPAIRABLE_LOOSE",
        "THO_NON_REPAIRABLE_HARD",
        "THO_REPAIRABLE_MERCURY_CRACK",
        "THO_REPAIRABLE_SLIP",
    ]
    flags = {
        h["code"]: (h["is_wastage"], h["requires_weight"], h["can_issue_to_store"]) for h in heads
    }
    assert flags["THP_RECORD_MERCURY"] == (False, True, False)
    assert flags["THD_WASTAGE"] == (True, False, False)
    assert flags["THD_REPAIRED"] == flags["THD_FINISHED_GOODS"] == (False, False, True)
    stores = {
        name: c.execute(
            text(
                "select s.code from public.intermediate_stores s"
                " where s.id = rms_private.store_for_product(:p)"
            ),
            {"p": cat85.products[name]},
        ).scalar_one()
        for name in (DIGITAL, PRISMATIC, OVAL, NON_CONTACT)
    }
    # Digital -> DT; Oval, Prismatic, Non-Contact -> OP (user 2026-12-11).
    assert stores == {DIGITAL: "DT", PRISMATIC: "OP", OVAL: "OP", NON_CONTACT: "OP"}
    # Any other product falls to the default store RI.
    default = c.execute(
        text("select code from public.intermediate_stores where is_default and is_active")
    ).scalar_one()
    assert default == "RI"
    proposals = c.execute(
        text(
            "select value from public.system_settings"
            " where key = 'store_analysis.management_proposals'"
        )
    ).scalar_one()
    assert proposals == ["SEND_NEW", "SEND_REPAIRED", "ISSUE_CN"]
    # Idempotent.
    assert c.execute(text("select rms_private.apply_product_catalogue_dec85()")).scalar_one()
    assert c.execute(text("select count(*) from public.products where is_active")).scalar() == 17


async def test_conditions_follow_the_csv(client: AsyncClient, actors: Actors, cat85: Cat85) -> None:
    async def buckets(name: str) -> list[str]:
        res = await client.get(
            f"/api/v1/itemization/lookups/products/{cat85.products[name]}/fields",
            headers=_auth(actors.aman),
        )
        assert res.status_code == 200, res.text
        return [b["field_label"] for b in res.json()["allowed_buckets"]]

    assert await buckets(DIGITAL) == ["Visually Ok", "Dirty/Scratched", "Damaged"]
    assert await buckets(NON_CONTACT) == ["Visually Ok", "Dirty/Scratched", "Damaged"]
    assert await buckets(OVAL) == ["Inner Broken", "Body Broken", "Visually Ok", "Wastage"]


async def test_digital_finished_goods_are_issued_to_the_main_store(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    rm: str,
    cat85: Cat85,
    db_conn: Connection,
) -> None:
    gs_id, dins = await _routed(
        client,
        storage,
        actors,
        masters,
        rm,
        cat85.dt,
        cat85.products[DIGITAL],
        {"THD_DAMAGED": 1, "THD_DIRTY_SCRATCHED": 2},
        [("THD_DAMAGED", "WASTE_MANAGEMENT", 1), ("THD_DIRTY_SCRATCHED", "REPAIR", 2)],
    )
    # Waste Management needs no receiving; the Technician DIN comes back.
    assert [d["department_code"] for d in dins] == ["REPAIR"]
    heads = await _heads(client, cat85.dt)
    line = await _din_line(client, cat85.dt, dins[0]["id"])
    by_id = {v: k for k, v in heads.items()}
    assert {by_id[h] for h in line["outcome_head_ids"]} == {
        "THD_REPAIRED",
        "THD_FINISHED_GOODS",
        "THD_WASTAGE",
    }
    cond = _cond(line, "THD_DIRTY_SCRATCHED")
    res = await _receive(
        client, cat85.dt, dins[0]["id"], [_rl(line, heads["THD_FINISHED_GOODS"], 2, cond)]
    )
    assert res.status_code == 200, res.text
    assert res.json()["store"]["status"] == "READY_FOR_ANALYSIS"

    state = (await client.get(f"/api/v1/store-analysis/gs/{gs_id}", headers=_auth(cat85.dt))).json()
    item = state["items"][0]
    assert (item["issuable_qty"], item["issued_to_store_qty"]) == (2, 0)
    store_id = state["submittable_store_ids"][0]
    lines = [_decide(item, i, NOT_ALLOWED=g["qty"]) for i, g in enumerate(item["groups"])]
    res = await client.post(
        f"/api/v1/store-analysis/gs/{gs_id}/submit",
        json={
            "store_id": store_id,
            "lines": lines,
            "issue_to_store": [{"gs_item_id": item["gs_item_id"], "qty": 2}],
        },
        headers=_auth(cat85.dt, key()),
    )
    assert res.status_code == 200, res.text
    assert res.json()["items"][0]["issued_to_store_qty"] == 2
    # The Waste Management piece (no receiving, DEC-81) waits in the store for the settlement.
    assert _stock_by_location(db_conn, gs_id) == {"MAIN_STORE": 2, "ISTORE_DT": 1}
