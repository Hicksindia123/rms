"""DEC-95 (user request + answers 2026-12-23): new condition set and automatic Allowed / Not
Allowed rules for Decision Sheet rows 1, 3, 4, 6, 10, 20, 22 (migration 20261223000200).

* The 7 sub-categories have ONLY Short Expiry, Expired, Damaged/Dirty, Good Piece, Packaging
  Damaged; Bandages keep Flexi Crepe + CMS Cotton Crepe; every other category is unchanged.
* Short Expiry takes the expiry month (expiry_on; months computed by the service and the DB) or
  the time left in months; a past month is refused (service 422 + DB trigger).
* Verdict rules (Admin): a line with a rule is decided by the system and locked for RI (service
  422 VERDICT_RULE_LOCKED + DB trigger gs_item_verdicts_rule_guard); RI_DECIDES hands a product
  back to RI; rules are never deleted and their scope / condition never change.
"""

from __future__ import annotations

from datetime import date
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
from tests.integration.gate_v4.test_p5_transfer_slips import rm
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["rm"]

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
RULES = "/api/v1/config/verdict-rules"
FLEXI = "FLEXI CREPE 4''"
NEW_SET = [
    "Short Expiry",
    "Expired",
    "Damaged/Dirty",
    "Good Piece (Over 1 yr to expire)",
    "Packaging Damaged (piece is good)",
]
SUBS = {
    "BANDAGES",
    "GAUZE_SWABS_DRESSING_PADS",
    "COTTON_SWABS",
    "SKIN_PREP_BLADES",
    "ANTISEPTIC_SOLUTIONS",
    "PREGNANCY_TEST_KITS",
    "LANCETS",
}
REMOVED_BANDAGES = {
    "BANDAGE (Other Brand)",
    "BANDAGE (REGULER)",
    "ELASTIC ADHESIVE BANDAGE",
    "WASH PROOF BANDAGE",
}


@pytest.fixture
def catalogue(db_conn: Connection) -> dict[str, str]:
    """Live catalogue (DEC-87 + DEC-94 + DEC-95) inside the rolled-back test transaction."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_product_catalogue_dec87()")).scalar_one()
    c.execute(text("select rms_private.apply_catalogue_removal_dec94()"))
    assert c.execute(text("select rms_private.apply_condition_set_dec95()")).scalar_one()
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    rows = fetch_all(c, "select name, id::text as id from public.products where is_active")
    return {r["name"]: r["id"] for r in rows}


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Vera Rules"))


def _conditions(c: Connection, product_id: str) -> list[str]:
    rows = fetch_all(
        c,
        """select label from rms_private.resolve_item_field_profile(cast(:p as uuid))
            where field_group = 'CATEGORISATION' order by sort_order""",
        p=product_id,
    )
    return [r["label"] for r in rows]


def _months_ahead(c: Connection, months: int) -> date:
    today = c.execute(text("select rms_private.business_today()")).scalar_one()
    total = today.year * 12 + today.month - 1 + months
    return date(total // 12, total % 12 + 1, 1)


async def _patch(
    client: AsyncClient, token: str, gs_id: str, item: str, buckets: list[dict[str, Any]]
) -> Any:
    return await client.patch(
        f"/api/v1/gs/{gs_id}/items/{item}", json={"buckets": buckets}, headers=_auth(token)
    )


def test_condition_set_and_bandages(db_conn: Connection, catalogue: dict[str, str]) -> None:
    c = as_admin(db_conn)
    assert not REMOVED_BANDAGES & catalogue.keys()
    bandages = fetch_all(
        c,
        """select p.name from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
            where s.code = 'BANDAGES' and p.is_active order by p.name""",
    )
    names = [r["name"] for r in bandages]
    assert len(names) == 8
    assert all(n.startswith(("FLEXI CREPE", "CMS COTTON CREPE BANDAGE")) for n in names)
    # Every product of the 7 sub-categories: exactly the new set, in the user's order.
    seven = fetch_all(
        c,
        """select p.id::text as id, s.code from public.products p
             join public.product_subcategories s on s.id = p.subcategory_id
            where p.is_active and s.code = any(:subs)""",
        subs=sorted(SUBS),
    )
    assert {r["code"] for r in seven} == SUBS
    for r in seven:
        assert _conditions(c, r["id"]) == NEW_SET, r
    # Others unchanged.
    assert _conditions(c, catalogue["KNEE CAP (LARGE)"]) == [
        "Dirty/Scratched",
        "Visually Ok",
        "New Pcs Packed",
        "Damaged",
        "Old Model",
    ]
    rules = fetch_all(
        c,
        """select s.code as sub, l.code as cond, r.verdict from public.verdict_rules r
             join public.product_subcategories s on s.id = r.subcategory_id
             join public.item_field_library l on l.id = r.condition_field_id
            where r.is_active""",
    )
    assert len(rules) == 35 and {r["sub"] for r in rules} == SUBS
    assert {(r["cond"], r["verdict"]) for r in rules} == {
        ("COND_SHORT_EXPIRY", "NOT_ALLOWED"),
        ("COND_EXPIRED", "NOT_ALLOWED"),
        ("COND_DAMAGED_DIRTY", "NOT_ALLOWED"),
        ("COND_GOOD_PIECE", "ALLOWED"),
        ("COND_PACKAGING_DAMAGED", "ALLOWED"),
    }
    # Idempotent, and an Admin change survives a re-run.
    c.execute(
        text(
            """update public.verdict_rules set verdict = 'ALLOWED'
                where condition_field_id = (select id from public.item_field_library
                                             where code = 'COND_SHORT_EXPIRY'
                                               and field_group = 'CATEGORISATION')
                  and subcategory_id = (select id from public.product_subcategories
                                         where code = 'LANCETS')"""
        )
    )
    assert c.execute(text("select rms_private.apply_condition_set_dec95()")).scalar_one()
    assert (
        c.execute(text("select count(*) from public.verdict_rules where is_active")).scalar() == 35
    )
    assert (
        c.execute(
            text(
                "select count(*) from public.verdict_rules where verdict = 'ALLOWED' and is_active"
            )
        ).scalar()
        == 15
    )


async def test_short_expiry_by_date_or_time_left(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue: dict[str, str],
    db_conn: Connection,
) -> None:
    c = as_admin(db_conn)
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, catalogue[FLEXI], 5, 5)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    in5 = _months_ahead(c, 5)
    last_month = _months_ahead(c, -1)

    bad = [
        # the expiry month must not be in the past
        (
            [{"field_code": "COND_SHORT_EXPIRY", "qty": 5, "expiry_on": last_month.isoformat()}],
            "EXPIRY_DATE_PAST",
        ),
        (
            [
                {
                    "field_code": "COND_SHORT_EXPIRY",
                    "qty": 5,
                    "expiry_on": _months_ahead(c, 121).isoformat(),
                }
            ],
            "EXPIRY_DATE_TOO_FAR",
        ),
        # a date on Good Piece (which takes none)
        (
            [{"field_code": "COND_GOOD_PIECE", "qty": 5, "expiry_on": in5.isoformat()}],
            "EXPIRY_MONTHS_NOT_APPLICABLE",
        ),
    ]
    for buckets, code in bad:
        res = await _patch(client, actors.aman, gs_id, item, buckets)
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code
    for buckets in (
        # both forms at once / not the first day of a month -> refused by the request model
        [
            {
                "field_code": "COND_SHORT_EXPIRY",
                "qty": 5,
                "expiry_months": 3,
                "expiry_on": in5.isoformat(),
            }
        ],
        [
            {
                "field_code": "COND_SHORT_EXPIRY",
                "qty": 5,
                "expiry_on": in5.replace(day=15).isoformat(),
            }
        ],
    ):
        res = await _patch(client, actors.aman, gs_id, item, buckets)
        assert res.status_code == 422, res.text

    # Expiry month: the months are computed (5); the time left works as before (0 = this month).
    res = await _patch(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_SHORT_EXPIRY", "qty": 2, "expiry_on": in5.isoformat()},
            {"field_code": "COND_GOOD_PIECE", "qty": 3},
        ],
    )
    assert res.status_code == 200, res.text
    state = (await client.get(f"/api/v1/gs/{gs_id}/itemization", headers=_auth(actors.aman))).json()
    line = next(i for i in state["items"] if i["id"] == item)
    short = next(b for b in line["buckets"] if b["field_code"] == "COND_SHORT_EXPIRY")
    assert (short["expiry_months"], short["expiry_on"]) == (5, in5.isoformat())
    res = await _patch(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_SHORT_EXPIRY", "qty": 2, "expiry_months": 0},
            {"field_code": "COND_GOOD_PIECE", "qty": 3},
        ],
    )
    assert res.status_code == 200, res.text

    # The database computes and refuses the same, whatever the client.
    c.execute(
        text(
            """update public.gs_item_buckets set expiry_months = null, expiry_on = :d
                where gs_item_id = :i and field_code = 'COND_SHORT_EXPIRY'"""
        ),
        {"i": item, "d": _months_ahead(c, 7)},
    )
    assert (
        c.execute(
            text(
                """select expiry_months from public.gs_item_buckets
                    where gs_item_id = :i and field_code = 'COND_SHORT_EXPIRY'"""
            ),
            {"i": item},
        ).scalar()
        == 7
    )
    c.execute(text("savepoint dec95"))
    with pytest.raises(DBAPIError, match="EXPIRY_DATE_PAST"):
        c.execute(
            text(
                """update public.gs_item_buckets set expiry_on = :d
                    where gs_item_id = :i and field_code = 'COND_SHORT_EXPIRY'"""
            ),
            {"i": item, "d": last_month},
        )
    c.execute(text("rollback to savepoint dec95"))


async def _locked_bandage_gs(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    product: str,
) -> str:
    """Locked Replacement GS: 5 pieces = Short Expiry 2 + Good Piece 3."""
    gs_id = await _items_gs(client, storage, actors, masters)
    item = await _line(client, actors.aman, gs_id, product, 5, 5)
    assert (await _choose(client, actors.aman, gs_id, "RO")).status_code == 200
    res = await _patch(
        client,
        actors.aman,
        gs_id,
        item,
        [
            {"field_code": "COND_SHORT_EXPIRY", "qty": 2, "expiry_months": 4},
            {"field_code": "COND_GOOD_PIECE", "qty": 3},
        ],
    )
    assert res.status_code == 200, res.text
    res = await _lock(client, actors.aman, gs_id)
    assert res.status_code == 200, res.text
    return gs_id


async def test_system_verdict_is_locked_for_ri(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    catalogue: dict[str, str],
    rm: str,
    admin: str,
    db_conn: Connection,
) -> None:
    gs_id = await _locked_bandage_gs(client, storage, actors, masters, catalogue[FLEXI])
    url = f"/api/v1/gs/{gs_id}/verdicts"
    view = (await client.get(url, headers=_auth(rm))).json()
    by_code = {ln["condition_code"]: ln for ln in view["lines"]}
    assert by_code["COND_SHORT_EXPIRY"]["rule_verdict"] == "NOT_ALLOWED"
    assert by_code["COND_GOOD_PIECE"]["rule_verdict"] == "ALLOWED"

    # RI may not change a system verdict.
    good = by_code["COND_GOOD_PIECE"]
    res = await client.post(
        f"{url}/finalise",
        json={
            "lines": [
                {
                    "gs_item_id": good["gs_item_id"],
                    "condition_field_id": good["condition_field_id"],
                    "not_allowed_qty": 1,
                }
            ]
        },
        headers=_auth(rm, key()),
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VERDICT_RULE_LOCKED"

    # Every line has a rule: finalised with nothing to decide.
    res = await client.post(f"{url}/finalise", json={"lines": []}, headers=_auth(rm, key()))
    assert res.status_code == 200, res.text
    done = res.json()
    assert done["finalised"] and (done["allowed_qty"], done["not_allowed_qty"]) == (3, 2)
    c = as_admin(db_conn)
    stamped = fetch_all(
        c,
        """select condition_code_snapshot as code, not_allowed_qty, rule_verdict,
                  verdict_rule_id is not null as has_rule
             from public.gs_item_verdicts where gs_id = :g order by code""",
        g=gs_id,
    )
    assert [
        (r["code"], r["not_allowed_qty"], r["rule_verdict"], r["has_rule"]) for r in stamped
    ] == [
        ("COND_GOOD_PIECE", 0, "ALLOWED", True),
        ("COND_SHORT_EXPIRY", 2, "NOT_ALLOWED", True),
    ]

    # DB guard: a verdict line against its rule is refused whatever the client.
    c.execute(text("savepoint dec95"))
    c.execute(text("delete from public.gs_item_verdicts where gs_id = :g"), {"g": gs_id})
    with pytest.raises(DBAPIError, match="VERDICT_RULE_LOCKED"):
        c.execute(
            text(
                """insert into public.gs_item_verdicts
                     (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
                      condition_label_snapshot, qty, allowed_qty, not_allowed_qty)
                   values (:g, :i, :f, 'COND_GOOD_PIECE', 'Good Piece', 3, 2, 1)"""
            ),
            {"g": gs_id, "i": good["gs_item_id"], "f": good["condition_field_id"]},
        )
    c.execute(text("rollback to savepoint dec95"))

    # The Admin hands this product's Good Piece back to RI (RI_DECIDES): RI decides that line.
    res = await client.post(
        RULES,
        json={
            "scope_type": "PRODUCT",
            "product_id": catalogue[FLEXI],
            "condition_field_id": good["condition_field_id"],
            "verdict": "RI_DECIDES",
            "note": "test",
        },
        headers=_auth(admin, key()),
    )
    assert res.status_code == 201, res.text
    view = (await client.get(url, headers=_auth(rm))).json()
    by_code = {ln["condition_code"]: ln for ln in view["lines"]}
    assert by_code["COND_GOOD_PIECE"]["rule_verdict"] is None
    res = await client.post(f"{url}/finalise", json={"lines": []}, headers=_auth(rm, key()))
    assert res.status_code == 422 and res.json()["error"]["code"] == "LINES_MISSING"
    res = await client.post(
        f"{url}/finalise",
        json={
            "lines": [
                {
                    "gs_item_id": good["gs_item_id"],
                    "condition_field_id": good["condition_field_id"],
                    "not_allowed_qty": 1,
                }
            ]
        },
        headers=_auth(rm, key()),
    )
    assert res.status_code == 200, res.text
    assert (res.json()["allowed_qty"], res.json()["not_allowed_qty"]) == (2, 3)


async def test_verdict_rules_admin(
    client: AsyncClient,
    catalogue: dict[str, str],
    admin: str,
    rm: str,
    db_conn: Connection,
) -> None:
    res = await client.get(RULES, headers=_auth(admin))
    assert res.status_code == 200, res.text
    body = res.json()
    assert len([r for r in body["rules"] if r["is_active"]]) == 35
    assert body["labels"] == {"allowed": "Allowed", "not_allowed": "Not Allowed"}
    assert {"COND_GOOD_PIECE", "COND_DAMAGED_DIRTY"} <= {c["code"] for c in body["conditions"]}
    wound = next(c for c in body["categories"] if c["code"] == "WOUND_CARE_DRESSINGS")
    assert "BANDAGES" in {s["code"] for s in wound["subcategories"]}
    cond = {c["code"]: c["id"] for c in body["conditions"]}

    # Only config:configure changes rules; RI reads nothing here either.
    assert (await client.get(RULES, headers=_auth(rm))).status_code == 403
    knee = {
        "scope_type": "PRODUCT",
        "product_id": catalogue["KNEE CAP (LARGE)"],
        "condition_field_id": cond["COND_DAMAGED"],
        "verdict": "NOT_ALLOWED",
    }
    assert (await client.post(RULES, json=knee, headers=_auth(rm, key()))).status_code == 403
    # The scope id must match the scope type.
    res = await client.post(
        RULES, json={**knee, "scope_type": "CATEGORY"}, headers=_auth(admin, key())
    )
    assert res.status_code == 422, res.text

    res = await client.post(RULES, json=knee, headers=_auth(admin, key()))
    assert res.status_code == 201, res.text
    rule = res.json()
    assert (rule["product_name"], rule["condition_code"], rule["usage_count"]) == (
        "KNEE CAP (LARGE)",
        "COND_DAMAGED",
        0,
    )
    dup = await client.post(RULES, json=knee, headers=_auth(admin, key()))
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "DUPLICATE_RULE"

    res = await client.patch(
        f"{RULES}/{rule['id']}",
        json={"verdict": "ALLOWED", "is_active": False, "reason": "trial"},
        headers=_auth(admin),
    )
    assert res.status_code == 200, res.text
    assert (res.json()["verdict"], res.json()["is_active"]) == ("ALLOWED", False)
    found = await client.get(
        f"{RULES}/products", params={"q": "knee cap (lar"}, headers=_auth(admin)
    )
    assert [p["name"] for p in found.json()] == ["KNEE CAP (LARGE)"]

    c = as_admin(db_conn)
    log = fetch_all(
        c,
        """select action from public.config_change_log
            where entity_type = 'verdict_rule' and entity_id = :i order by changed_at""",
        i=rule["id"],
    )
    assert [r["action"] for r in log] == ["VERDICT_RULE_CREATE", "VERDICT_RULE_UPDATE"]
    # Never deleted; scope and condition never change.
    for sql in (
        "delete from public.verdict_rules where id = :i",
        """update public.verdict_rules
              set condition_field_id = (select id from public.item_field_library
                                         where code = 'COND_EXPIRED'
                                           and field_group = 'CATEGORISATION')
            where id = :i""",
    ):
        c.execute(text("savepoint dec95"))
        with pytest.raises(DBAPIError, match="DEC-95"):
            c.execute(text(sql), {"i": rule["id"]})
        c.execute(text("rollback to savepoint dec95"))
