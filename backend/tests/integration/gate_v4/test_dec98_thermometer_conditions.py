"""DEC-98 (user request + answers 2026-12-24, Thermometer Default Decision Sheet): system default
decisions for Digital, Oval and Prismatic thermometers (migration 20261224000100).

* The 25 Digital Clinical Thermometers share ONE group: Dirty/Scratched, Visually Ok (no packing),
  New Pcs (packed), Damaged / Other Brand, Old Model; product-scope lists are gone. The shared
  conditions of other sub-categories keep their labels.
* Rules: every condition Allowed + fixed Send New except Damaged / Other Brand (Digital) and
  Wastage (Oval, Prismatic) = Not Allowed; locked for RI (DEC-95 guard).
* Old Model of a digital thermometer asks the typed Model No. (service 422 MODEL_NO_REQUIRED /
  MODEL_NO_NOT_APPLICABLE + DB trigger gs_item_buckets_zz_model_no).
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import as_admin, fetch_all
from tests.integration.gate_v4.test_dec95_verdict_rules import _patch
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p4_categorisation_lock import (
    _choose,
    _items_gs,
    _line,
    _lock,
)
from tests.integration.gate_v4.test_p5_transfer_slips import rm
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["rm"]

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
DIGITAL = "DMT-101 DIGITAL THERMOMETER"
JITO = "DT-10 DIGITAL THERMOMETER (JITO)"
OVAL = "ENCLOSED SCALE OVAL THERMOMETER"
PRISM = "DUMARK"
DIGITAL_SET = [
    "COND_DIRTY_SCRATCHED",
    "COND_VISUALLY_OK_NO_PACKING",
    "COND_NEW_PCS_IN_PACK",
    "COND_DAMAGED_OTHER_BRAND",
    "COND_OLD_MODEL_WITH_MODEL_NO",
]


@pytest.fixture
def catalogue98(db_conn: Connection) -> dict[str, str]:
    """Live catalogue DEC-87 + 89 + 94 + 95 + 96 + 98 in the test transaction, then its profile
    version."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    assert c.execute(text("select rms_private.apply_thermometer_masters_dec89()")).scalar_one()
    c.execute(text("select rms_private.apply_catalogue_removal_dec94()"))
    assert c.execute(text("select rms_private.apply_condition_set_dec95()")).scalar_one()
    assert c.execute(text("select rms_private.apply_condition_set_dec96()")).scalar_one()
    c.execute(text("select rms_private.apply_condition_set_dec96b()"))
    assert c.execute(text("select rms_private.apply_thermometer_conditions_dec98()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


def _conditions(c: Connection, product_id: str) -> list[str]:
    rows = fetch_all(
        c,
        """select code from rms_private.resolve_item_field_profile(cast(:p as uuid))
            where field_group = 'CATEGORISATION' order by sort_order""",
        p=product_id,
    )
    return [r["code"] for r in rows]


def test_condition_groups_and_rules(db_conn: Connection, catalogue98: dict[str, str]) -> None:
    c = as_admin(db_conn)
    counts = {
        r["sub"]: r["n"]
        for r in fetch_all(
            c,
            """select s.code as sub, count(*)::int as n from public.products p
                 join public.product_subcategories s on s.id = p.subcategory_id
                where p.is_active and s.code in ('DIGITAL_CLINICAL_THERMOMETERS',
                      'OVAL_THERMOMETERS', 'PRISMATIC_THERMOMETERS')
                group by s.code""",
        )
    }
    assert counts == {
        "DIGITAL_CLINICAL_THERMOMETERS": 25,
        "OVAL_THERMOMETERS": 3,
        "PRISMATIC_THERMOMETERS": 8,
    }
    digital = fetch_all(
        c,
        """select p.id::text as id, p.name from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
            where p.is_active and s.code = 'DIGITAL_CLINICAL_THERMOMETERS'""",
    )
    # One shared group for all 25 (DT-10 (JITO) had its own product-scope list before).
    for p in digital:
        assert _conditions(c, p["id"]) == DIGITAL_SET, p["name"]
    assert _conditions(c, catalogue98[OVAL]) == [
        "COND_INNER_BROKEN",
        "COND_BODY_BROKEN",
        "COND_VISUALLY_OK",
        "COND_WASTAGE",
    ]
    assert _conditions(c, catalogue98[PRISM]) == [
        "COND_VISUALLY_OK",
        "COND_BODY_BROKEN_WITH_MERCURY",
        "COND_WASTAGE",
    ]
    labels = {
        r["code"]: (r["label"], r["requires_model_no"])
        for r in fetch_all(
            c,
            """select code, label, requires_model_no from public.item_field_library
                where field_group = 'CATEGORISATION'""",
        )
    }
    assert labels["COND_VISUALLY_OK_NO_PACKING"] == ("Visually Ok (no packing)", False)
    assert labels["COND_NEW_PCS_IN_PACK"] == ("New Pcs (packed)", False)
    assert labels["COND_DAMAGED_OTHER_BRAND"] == ("Damaged / Other Brand", False)
    assert labels["COND_OLD_MODEL_WITH_MODEL_NO"] == ("Old Model", True)
    # The shared conditions of the other sub-categories are untouched.
    assert labels["COND_VISUALLY_OK"] == ("Visually Ok", False)
    assert labels["COND_DAMAGED"] == ("Damaged", False)
    assert labels["COND_OLD_MODEL"] == ("Old Model", False)

    rules = {
        (r["sub"], r["cond"]): (r["verdict"], r["act"])
        for r in fetch_all(
            c,
            """select s.code as sub, l.code as cond, v.verdict, v.fixed_action_code as act
                 from public.verdict_rules v
                 join public.product_subcategories s on s.id = v.subcategory_id
                 join public.item_field_library l on l.id = v.condition_field_id
                where v.is_active and v.source_ref = 'DEC-98'""",
        )
    }
    not_allowed = {
        ("DIGITAL_CLINICAL_THERMOMETERS", "COND_DAMAGED_OTHER_BRAND"),
        ("OVAL_THERMOMETERS", "COND_WASTAGE"),
        ("PRISMATIC_THERMOMETERS", "COND_WASTAGE"),
    }
    assert len(rules) == 5 + 4 + 3
    for k, v in rules.items():
        assert v == (("NOT_ALLOWED", None) if k in not_allowed else ("ALLOWED", "SEND_NEW")), k

    # Idempotent: a second run changes nothing.
    assert c.execute(text("select rms_private.apply_thermometer_conditions_dec98()")).scalar_one()
    assert _conditions(c, catalogue98[JITO]) == DIGITAL_SET
    n = c.execute(text("select count(*) from public.verdict_rules where source_ref = 'DEC-98'"))
    assert n.scalar_one() == 12


async def test_old_model_asks_model_no(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue98: dict[str, str],
    db_conn: Connection,
) -> None:
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, catalogue98[DIGITAL], 3, 3)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200

    bad: list[tuple[list[dict[str, Any]], str]] = [
        (
            [
                {"field_code": "COND_OLD_MODEL_WITH_MODEL_NO", "qty": 1},
                {"field_code": "COND_DIRTY_SCRATCHED", "qty": 2},
            ],
            "MODEL_NO_REQUIRED",
        ),
        (
            [
                {"field_code": "COND_OLD_MODEL_WITH_MODEL_NO", "qty": 1, "model_no": "   "},
                {"field_code": "COND_DIRTY_SCRATCHED", "qty": 2},
            ],
            "MODEL_NO_REQUIRED",
        ),
        (
            [
                {"field_code": "COND_OLD_MODEL_WITH_MODEL_NO", "qty": 1, "model_no": "DMT-99"},
                {"field_code": "COND_DIRTY_SCRATCHED", "qty": 2, "model_no": "DMT-99"},
            ],
            "MODEL_NO_NOT_APPLICABLE",
        ),
    ]
    for buckets, code in bad:
        res = await _patch(client, actors.aman, gs_id, item, buckets)
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code

    res = await _patch(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_OLD_MODEL_WITH_MODEL_NO", "qty": 1, "model_no": " DMT-99 "},
            {"field_code": "COND_DIRTY_SCRATCHED", "qty": 2},
        ],
    )
    assert res.status_code == 200, res.text
    state = (await client.get(f"/api/v1/gs/{gs_id}/itemization", headers=_auth(actors.aman))).json()
    line = next(i for i in state["items"] if i["id"] == item)
    by_code = {b["field_code"]: b for b in line["buckets"]}
    assert by_code["COND_OLD_MODEL_WITH_MODEL_NO"]["model_no"] == "DMT-99"
    assert by_code["COND_DIRTY_SCRATCHED"]["model_no"] is None

    # The database refuses the same, whatever the client.
    c = as_admin(db_conn)
    for sql, code in (
        (
            """update public.gs_item_buckets set model_no = ' '
                where gs_item_id = :i and field_code = 'COND_OLD_MODEL_WITH_MODEL_NO'""",
            "MODEL_NO_REQUIRED",
        ),
        (
            """update public.gs_item_buckets set model_no = 'X'
                where gs_item_id = :i and field_code = 'COND_DIRTY_SCRATCHED'""",
            "MODEL_NO_NOT_APPLICABLE",
        ),
    ):
        c.execute(text("savepoint dec98"))
        with pytest.raises(DBAPIError, match=code):
            c.execute(text(sql), {"i": item})
        c.execute(text("rollback to savepoint dec98"))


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


@pytest.mark.parametrize(
    ("product", "split", "allowed", "not_allowed"),
    [
        (
            DIGITAL,
            [
                {"field_code": "COND_VISUALLY_OK_NO_PACKING", "qty": 2},
                {"field_code": "COND_DAMAGED_OTHER_BRAND", "qty": 1},
                {"field_code": "COND_OLD_MODEL_WITH_MODEL_NO", "qty": 1, "model_no": "DT-9"},
            ],
            3,
            1,
        ),
        (
            OVAL,
            [
                {"field_code": "COND_INNER_BROKEN", "qty": 1},
                {"field_code": "COND_BODY_BROKEN", "qty": 1},
                {"field_code": "COND_WASTAGE", "qty": 2},
            ],
            2,
            2,
        ),
        (
            PRISM,
            [
                {"field_code": "COND_BODY_BROKEN_WITH_MERCURY", "qty": 3},
                {"field_code": "COND_WASTAGE", "qty": 1},
            ],
            3,
            1,
        ),
    ],
)
async def test_system_verdicts_locked_for_ri(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue98: dict[str, str],
    rm: str,
    product: str,
    split: list[dict[str, Any]],
    allowed: int,
    not_allowed: int,
) -> None:
    gs_id = await _locked_gs(client, storage, actors, masters, catalogue98[product], split)
    url = f"/api/v1/gs/{gs_id}/verdicts"
    view = (await client.get(url, headers=_auth(rm))).json()
    assert all(ln["rule_verdict"] in ("ALLOWED", "NOT_ALLOWED") for ln in view["lines"])
    ok = next(ln for ln in view["lines"] if ln["rule_verdict"] == "ALLOWED")
    res = await client.post(
        f"{url}/finalise",
        json={
            "lines": [
                {
                    "gs_item_id": ok["gs_item_id"],
                    "condition_field_id": ok["condition_field_id"],
                    "not_allowed_qty": 1,
                }
            ]
        },
        headers=_auth(rm, key()),
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VERDICT_RULE_LOCKED"
    res = await client.post(f"{url}/finalise", json={"lines": []}, headers=_auth(rm, key()))
    assert res.status_code == 200, res.text
    done = res.json()
    assert (done["allowed_qty"], done["not_allowed_qty"]) == (allowed, not_allowed)
