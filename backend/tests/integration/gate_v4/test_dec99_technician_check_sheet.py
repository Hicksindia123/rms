"""DEC-99 (user request + answers 2026-12-25): Technician check sheet for Digital Thermometers.

Goods a store routes to the Technician (REPAIR, DEC-92 handshake):
* counted receipt: for a sub-category of setting technician.count_check_subcategories every line
  is counted before the acknowledgement and each count must equal the pieces sent (service 422
  ACK_COUNT_REQUIRED / ACK_COUNT_MISMATCH + DB triggers);
* check sheet for the lines of setting technician.check_sheet_conditions: On-Off (functional +
  non-functional = pieces), screen test (battery not required + battery changed = functional),
  repairs (per fix + not repaired = non-functional); sellable = functional + repaired;
* the completion report of a sheet line is generated from the sheet (sellable / not repaired
  heads of setting technician.check_sheet_heads) and the DB refuses anything else; the other
  lines are reported by hand as before.

The test seed has no Digital Clinical Thermometers sub-category: the test puts the DT product in
its own sub-category and points the settings at it (rolled back with the test).
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, _locked, mgmt, products, rm
from tests.integration.gate_v4.test_p6_store_acknowledgement import _ack
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    _line,
    _route,
    _view,
    stores,
)
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _rl
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["mgmt", "products", "rm", "stores"]

_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"
WORK = "/api/v1/department-routing/work"
SUB = "DEC99_DIGITAL"


@pytest.fixture
def dec99(db_conn: Connection, products: dict[str, str]) -> str:
    """DT product in sub-category DEC99_DIGITAL; counted receipt for it; check sheet on its first
    condition; sheet heads = the seed's Repaired / Not Repaired. Returns that condition code."""
    c = as_admin(db_conn)
    c.execute(
        text(
            """insert into public.product_subcategories (category_id, code, name, is_active)
               select category_id, :sub, 'DEC-99 Digital', true from public.products
                where id = :p"""
        ),
        {"sub": SUB, "p": products["DT"]},
    )
    c.execute(
        text(
            """update public.products set subcategory_id =
                 (select id from public.product_subcategories where code = :sub)
                where id = :p"""
        ),
        {"sub": SUB, "p": products["DT"]},
    )
    # DEC-59 masters, then the profile version (one per transaction, written after every step).
    assert c.execute(text("select rms_private.apply_thermometer_masters()")).scalar_one()
    # The seed's DMT departments have no Technician: the sub-category gets it (+ Store).
    c.execute(
        text(
            """update public.item_field_library set is_active = true
                where field_group = 'DEPARTMENT' and code = 'REPAIR'"""
        )
    )
    c.execute(
        text(
            """insert into public.item_field_assignments
                 (field_id, field_group, scope_type, subcategory_id, is_included, sort_order)
               select l.id, 'DEPARTMENT', 'SUBCATEGORY', s.id, true, row_number() over ()
                 from public.item_field_library l, public.product_subcategories s
                where l.field_group = 'DEPARTMENT' and l.code in ('REPAIR', 'STORE')
                  and s.code = :sub"""
        ),
        {"sub": SUB},
    )
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    cond = c.execute(
        text(
            """select code from rms_private.resolve_item_field_profile(cast(:p as uuid))
                where field_group = 'CATEGORISATION' order by sort_order, code limit 1"""
        ),
        {"p": products["DT"]},
    ).scalar_one()
    for k, v in (
        ("technician.count_check_subcategories", f'["{SUB}"]'),
        ("technician.check_sheet_conditions", f'{{"{SUB}": ["{cond}"]}}'),
        (
            "technician.check_sheet_heads",
            '{"SELLABLE": "REPAIRED", "NOT_REPAIRED": "NOT_REPAIRED"}',
        ),
    ):
        c.execute(
            text("update public.system_settings set value = cast(:v as jsonb) where key = :k"),
            {"k": k, "v": v},
        )
    return str(cond)


async def _at_technician(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any]]:
    """5 DT pieces (4 + 1 in two conditions) routed by store DT to the Technician (Repair).
    Returns gs id, the DIN and its two routing lines (sheet line, other line)."""
    gs_id, _ = await _locked(client, storage, actors, masters, [(products["DT"], 5)])
    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slip = next(s for s in gen.json()["slips"] if s["store"]["code"] == "DT")
    assert (await _ack(client, stores.dt, slip["id"])).status_code == 200
    view = (await _view(client, stores.dt, gs_id)).json()
    item = next(i for i in view["items"] if i["store"]["code"] == "DT")
    assert "REPAIR" in {d["code"] for d in item["allowed_departments"]}
    n0, n1 = (c["current_qty"] for c in item["conditions"][:2])
    assert (n0, n1) == (4, 1)
    lines = [
        {**_line(item, 0, "REPAIR", n0), "sub_reason_code": "REPAIR"},
        {**_line(item, 1, "REPAIR", n1), "sub_reason_code": "REPAIR"},
    ]
    res = await _route(client, stores.dt, gs_id, str(slip["store"]["id"]), lines)
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    din_lines = (
        await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(stores.dt))
    ).json()["lines"]
    by_cond = {ln["source_bucket_field_id"]: ln for ln in din_lines}
    return (
        gs_id,
        din,
        by_cond[item["conditions"][0]["field_id"]],
        by_cond[item["conditions"][1]["field_id"]],
    )


def _sheet(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "functional_qty": 2,
        "non_functional_qty": 2,
        "battery_not_required_qty": 1,
        "battery_changed_qty": 1,
        "fixes": [{"fix_code": "BATTERY_CLEANING", "qty": 1}],
        "not_repaired_qty": 1,
    }
    return {**base, **over}


async def test_counted_receipt_check_sheet_and_report(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
    dec99: str,
) -> None:
    _gs, din, sline, oline = await _at_technician(
        client, storage, actors, masters, products, rm, stores
    )
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    work = next(
        w
        for w in (await client.get(WORK, headers=_auth(tech))).json()
        if w["routing"]["id"] == din["id"]
    )
    assert work["count_required"] and work["can_acknowledge"]
    assert work["check_sheet_line_ids"] == [sline["id"]]
    fixes = (await client.get(f"{WORK}/repair-fixes", headers=_auth(tech))).json()
    assert [f["code"] for f in fixes] == [
        "BATTERY_CLEANING",
        "BATTERY_CHANGE",
        "SENSOR_WIRE",
        "TIP",
    ]

    # 1. Counted receipt: every line, each count = pieces sent.
    ack_url = f"{WORK}/{din['id']}/acknowledge"
    good = [
        {"routing_line_id": sline["id"], "counted_qty": 4},
        {"routing_line_id": oline["id"], "counted_qty": 1},
    ]
    for body, code in (
        ({}, "ACK_COUNT_REQUIRED"),
        ({"counts": good[:1]}, "ACK_COUNT_REQUIRED"),
        ({"counts": [good[0], {**good[1], "counted_qty": 2}]}, "ACK_COUNT_MISMATCH"),
    ):
        res = await client.post(ack_url, json=body, headers=_auth(tech, key()))
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code
    # The DB refuses the same, whatever the client.
    c = as_admin(db_conn)
    c.execute(text("savepoint dec99"))
    with pytest.raises(DBAPIError, match="ACK_COUNT_REQUIRED"):
        c.execute(
            text(
                "update public.department_routings set dept_acknowledged_at = now() where id = :d"
            ),
            {"d": din["id"]},
        )
    c.execute(text("rollback to savepoint dec99"))
    c.execute(text("savepoint dec99"))
    with pytest.raises(DBAPIError, match="ACK_COUNT_MISMATCH"):
        c.execute(
            text(
                """insert into public.department_ack_counts
                     (routing_line_id, routing_id, counted_qty)
                   values (:l, :d, 3)"""
            ),
            {"l": sline["id"], "d": din["id"]},
        )
    c.execute(text("rollback to savepoint dec99"))
    res = await client.post(ack_url, json={"counts": good}, headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    assert res.json()["can_fill_check_sheet"] and not res.json()["can_report"]

    # 2. Report needs the sheet first.
    report_url = f"{WORK}/{din['id']}/report"
    heads = await _heads(client, tech)
    other = _rl(oline, heads["REPAIRED"], 1, oline["source_bucket_field_id"])
    res = await client.post(report_url, json={"lines": [other]}, headers=_auth(tech, key()))
    assert res.status_code == 422 and res.json()["error"]["code"] == "SHEET_REQUIRED"

    # 3. Check sheet: the arithmetic of every step.
    sheet_url = f"{WORK}/{din['id']}/lines/{sline['id']}/check-sheet"
    for body, code in (
        (_sheet(functional_qty=3), "ON_OFF_TOTAL"),
        (_sheet(battery_changed_qty=0), "SCREEN_TOTAL"),
        (_sheet(not_repaired_qty=0), "SHEET_FIX_TOTAL"),
        (_sheet(fixes=[{"fix_code": "MAGIC", "qty": 1}]), "FIX_NOT_FOUND"),
    ):
        res = await client.post(sheet_url, json=body, headers=_auth(tech, key()))
        assert res.status_code == 422, res.text
        assert res.json()["error"]["code"] == code
    res = await client.post(
        f"{WORK}/{din['id']}/lines/{oline['id']}/check-sheet",
        json=_sheet(
            functional_qty=1,
            non_functional_qty=0,
            battery_not_required_qty=1,
            battery_changed_qty=0,
            fixes=[],
            not_repaired_qty=0,
        ),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 422 and res.json()["error"]["code"] == "SHEET_NOT_APPLICABLE"

    # A first sheet, then replaced (until the work is reported).
    res = await client.post(sheet_url, json=_sheet(), headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    res = await client.post(
        sheet_url,
        json=_sheet(
            fixes=[{"fix_code": "BATTERY_CLEANING", "qty": 1}, {"fix_code": "TIP", "qty": 1}],
            not_repaired_qty=0,
        ),
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    res = await client.post(sheet_url, json=_sheet(), headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["can_report"]
    (sh,) = body["check_sheets"]
    assert (sh["qty"], sh["sellable_qty"], sh["not_repaired_qty"]) == (4, 3, 1)
    assert [(f["fix_code"], f["fix_label"], f["qty"]) for f in sh["fixes"]] == [
        ("BATTERY_CLEANING", "Battery Cleaning", 1)
    ]

    # DB: fixes that do not add up are refused at commit; a report must be the sheet.
    c.execute(text("savepoint dec99"))
    with pytest.raises(DBAPIError, match="SHEET_FIX_TOTAL"):
        c.execute(
            text(
                """insert into public.technician_check_sheet_fixes
                     (sheet_id, fix_code, fix_label_snapshot, qty)
                   values (:s, 'TIP', 'Tip', 1)"""
            ),
            {"s": sh["id"]},
        )
        c.execute(text("set constraints all immediate"))
    c.execute(text("rollback to savepoint dec99"))
    c.execute(text("savepoint dec99"))
    with pytest.raises(DBAPIError, match="SHEET_REPORT_MISMATCH"):
        rep = c.execute(
            text(
                """insert into public.department_completion_reports (routing_id)
                   values (:d) returning id"""
            ),
            {"d": din["id"]},
        ).scalar_one()
        c.execute(
            text(
                """insert into public.department_completion_lines
                     (report_id, routing_line_id, outcome_head_id, quantity, condition_field_id)
                   values (:r, :l, :h, 4, :f)"""
            ),
            {
                "r": rep,
                "l": sline["id"],
                "h": heads["REPAIRED"],
                "f": sline["source_bucket_field_id"],
            },
        )
        c.execute(text("set constraints all immediate"))
    c.execute(text("rollback to savepoint dec99"))

    # 4. Report: the sheet line comes from the sheet; the other line by hand.
    sent = _rl(sline, heads["REPAIRED"], 4, sline["source_bucket_field_id"])
    res = await client.post(report_url, json={"lines": [sent, other]}, headers=_auth(tech, key()))
    assert res.status_code == 422 and res.json()["error"]["code"] == "SHEET_LINE_FROM_SHEET"
    res = await client.post(report_url, json={"lines": [other]}, headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    assert sorted(
        (ln["routing_line_id"] == sline["id"], ln["outcome_code"], ln["quantity"])
        for ln in res.json()["open_report"]["lines"]
    ) == [(False, "REPAIRED", 1), (True, "NOT_REPAIRED", 1), (True, "REPAIRED", 3)]
    res = await client.post(sheet_url, json=_sheet(), headers=_auth(tech, key()))
    assert res.status_code == 409 and res.json()["error"]["code"] == "SHEET_LOCKED"

    # The commit-time checks (sheet totals, report = sheet) pass on the real data.
    c.execute(text("set constraints all immediate"))
    c.execute(text("set constraints all deferred"))

    # 5. The store confirms as today: the note is complete.
    confirm = await client.post(
        f"/api/v1/department-routing/store/routings/{din['id']}/confirm-report",
        json={},
        headers=_auth(stores.dt, key()),
    )
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["din"]["status"] == "COMPLETED"


async def test_only_sheet_lines_report_with_no_hand_lines(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
    dec99: str,
) -> None:
    """Both conditions on the sheet: the report sends no lines at all."""
    c = as_admin(db_conn)
    cond1 = c.execute(
        text(
            """select code from rms_private.resolve_item_field_profile(cast(:p as uuid))
                where field_group = 'CATEGORISATION' order by sort_order, code offset 1 limit 1"""
        ),
        {"p": products["DT"]},
    ).scalar_one()
    c.execute(
        text(
            """update public.system_settings set value = cast(:v as jsonb)
                where key = 'technician.check_sheet_conditions'"""
        ),
        {"v": f'{{"{SUB}": ["{dec99}", "{cond1}"]}}'},
    )
    _, din, sline, oline = await _at_technician(
        client, storage, actors, masters, products, rm, stores
    )
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    res = await client.post(
        f"{WORK}/{din['id']}/acknowledge",
        json={
            "counts": [
                {"routing_line_id": sline["id"], "counted_qty": 4},
                {"routing_line_id": oline["id"], "counted_qty": 1},
            ]
        },
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    assert sorted(res.json()["check_sheet_line_ids"]) == sorted([sline["id"], oline["id"]])
    for line, body in (
        (sline, _sheet()),
        (
            oline,
            _sheet(
                functional_qty=0,
                non_functional_qty=1,
                battery_not_required_qty=0,
                battery_changed_qty=0,
                fixes=[{"fix_code": "SENSOR_WIRE", "qty": 1}],
                not_repaired_qty=0,
            ),
        ),
    ):
        res = await client.post(
            f"{WORK}/{din['id']}/lines/{line['id']}/check-sheet",
            json=body,
            headers=_auth(tech, key()),
        )
        assert res.status_code == 200, res.text
    res = await client.post(f"{WORK}/{din['id']}/report", json={}, headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    assert sum(ln["quantity"] for ln in res.json()["open_report"]["lines"]) == 5
    c.execute(text("set constraints all immediate"))


async def test_other_technician_notes_are_unchanged(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
    dec99: str,
) -> None:
    """A sub-category not in the settings: no count, no sheet, report by hand as before."""
    as_admin(db_conn).execute(
        text(
            """update public.system_settings set value = '[]'::jsonb
                where key = 'technician.count_check_subcategories';
               update public.system_settings set value = '{}'::jsonb
                where key = 'technician.check_sheet_conditions'"""
        )
    )
    _, din, sline, _oline = await _at_technician(
        client, storage, actors, masters, products, rm, stores
    )
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Raj Tech"))
    res = await client.post(f"{WORK}/{din['id']}/acknowledge", headers=_auth(tech, key()))
    assert res.status_code == 200, res.text
    assert not res.json()["count_required"] and res.json()["check_sheet_line_ids"] == []
    heads = await _heads(client, tech)
    res = await client.post(
        f"{WORK}/{din['id']}/report",
        json={"lines": [_rl(sline, heads["REPAIRED"], 4, sline["source_bucket_field_id"])]},
        headers=_auth(tech, key()),
    )
    assert res.status_code == 200, res.text
    res = await client.post(f"{WORK}/{din['id']}/report", json={}, headers=_auth(tech, key()))
    assert res.status_code in (409, 422)
