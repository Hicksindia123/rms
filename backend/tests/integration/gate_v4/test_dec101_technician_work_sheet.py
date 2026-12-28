"""DEC-101 (management change request 2026-12-28): Technician work sheet for Digital
Thermometers - Inspection -> Repair -> Cleaning & Packaging, every step counted.

* Visually Ok (no packing) Digital Clinical Thermometers are routed to the Technician by default:
  the DEC-98 verdict rule gets the fixed department REPAIR + reason INSPECTION
  (rms_private.apply_technician_routing_dec101).
* Inspection (On/Off or Battery Test): pieces per result (OK, Not Working, On with Error, Low
  Battery) = the line's pieces.
* Repair: per faulty result only its configured steps (setting technician.work_sheet), pieces made
  working per step <= the result's pieces; the rest is Non-Repairable. working = OK + repaired.
* Cleaning & Packaging: pieces per cleaning method = working = packed.
* The report of a work-sheet line is generated (packed -> SELLABLE head, Non-Repairable ->
  NOT_REPAIRED head); service and DB refuse anything else.

Uses the DEC-99 fixture (DT product in its own sub-category, settings pointed at it).
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec98_thermometer_conditions import DIGITAL, catalogue98
from tests.integration.gate_v4.test_dec99_technician_check_sheet import (
    SUB,
    WORK,
    _at_technician,
    dec99,
)
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import mgmt, products, rm
from tests.integration.gate_v4.test_p7_store_routing import StoreUsers, stores
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _rl
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

__all__ = ["catalogue98", "dec99", "mgmt", "products", "rm", "stores"]


def _url(din: dict[str, Any], line: dict[str, Any], stage: str) -> str:
    return f"{WORK}/{din['id']}/lines/{line['id']}/work-sheet/{stage}"


def _counts(**qty: int) -> list[dict[str, Any]]:
    return [{"code": c, "qty": n} for c, n in qty.items() if n]


def _rep(result: str, step: str, qty: int) -> dict[str, Any]:
    return {"result_code": result, "step_code": step, "qty": qty}


async def _acked(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any]]:
    """DIN at the Technician, counted and acknowledged. Returns the Technician token, the DIN and
    its routing lines (work-sheet line of 4 pcs, other line of 1 pc)."""
    _gs, din, sline, oline = await _at_technician(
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
    return tech, din, sline, oline


async def _post(client: AsyncClient, tech: str, url: str, body: dict[str, Any]) -> Any:
    return await client.post(url, json=body, headers=_auth(tech, key()))


def _err(res: Any, status: int, code: str) -> None:
    assert res.status_code == status, res.text
    assert res.json()["error"]["code"] == code, res.text


async def test_work_sheet_inspection_repair_packing_and_report(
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
    tech, din, sline, oline = await _acked(
        client, storage, actors, masters, products, rm, stores, users, make_token
    )

    # Configuration: results with their repair steps (management order), cleaning methods.
    cfg = (await client.get(f"{WORK}/work-sheet-config", headers=_auth(tech))).json()
    assert [(r["code"], r["label"], r["is_ok"]) for r in cfg["results"]] == [
        ("OK", "OK", True),
        ("NOT_WORKING", "Not Working", False),
        ("ON_WITH_ERROR", "On with Error", False),
        ("LOW_BATTERY", "Low Battery", False),
    ]
    steps = {r["code"]: [s["label"] for s in r["repair_steps"]] for r in cfg["results"]}
    assert steps == {
        "OK": [],
        "NOT_WORKING": ["Battery Clean", "Battery Replace", "Sensor Wire Check", "Tip Check"],
        "ON_WITH_ERROR": ["Sensor Wire Check"],
        "LOW_BATTERY": ["Battery Clean", "Battery Replace"],
    }
    assert [m["label"] for m in cfg["cleaning_methods"]] == ["Water / Soap", "Chemical"]

    # Nothing can be reported before the work sheet is finished.
    report_url = f"{WORK}/{din['id']}/report"
    heads = await _heads(client, tech)
    other = _rl(oline, heads["REPAIRED"], 1, oline["source_bucket_field_id"])
    _err(await _post(client, tech, report_url, {"lines": [other]}), 422, "WORKSHEET_INCOMPLETE")

    # Stage order: inspection first, then repair, then packing.
    _err(
        await _post(client, tech, _url(din, sline, "repair"), {"repairs": []}),
        409,
        "WORKSHEET_INSPECTION_FIRST",
    )
    _err(
        await _post(client, tech, _url(din, sline, "packing"), {"cleaning": [], "packed_qty": 0}),
        409,
        "WORKSHEET_INSPECTION_FIRST",
    )

    # a) Inspection: every piece one result.
    insp = _url(din, sline, "inspection")
    for body, code in (
        ({"results": _counts(OK=1, NOT_WORKING=1)}, "INSPECTION_TOTAL"),
        ({"results": _counts(OK=1, MAGIC=3)}, "INSPECTION_RESULT_NOT_FOUND"),
        ({"results": _counts(OK=2) + _counts(OK=2)}, "INSPECTION_RESULT_DUPLICATE"),
    ):
        _err(await _post(client, tech, insp, body), 422, code)
    _err(
        await _post(client, tech, _url(din, oline, "inspection"), {"results": _counts(OK=1)}),
        422,
        "WORKSHEET_NOT_APPLICABLE",
    )
    res = await _post(
        client,
        tech,
        insp,
        {"results": _counts(OK=1, NOT_WORKING=1, ON_WITH_ERROR=1, LOW_BATTERY=1)},
    )
    assert res.status_code == 200, res.text
    (ws,) = res.json()["work_sheets"]
    assert (ws["stage"], ws["ok_qty"], ws["fault_qty"], ws["working_qty"]) == (
        "INSPECTED",
        1,
        3,
        None,
    )
    assert not res.json()["can_report"]
    _err(
        await _post(client, tech, _url(din, sline, "packing"), {"cleaning": [], "packed_qty": 1}),
        409,
        "WORKSHEET_REPAIR_FIRST",
    )

    # b) Repair: only the steps of the result, never more than the result's pieces.
    rep = _url(din, sline, "repair")
    for body, code in (
        ({"repairs": [_rep("ON_WITH_ERROR", "BATTERY_CLEANING", 1)]}, "REPAIR_STEP_INVALID"),
        ({"repairs": [_rep("OK", "TIP", 1)]}, "REPAIR_RESULT_INVALID"),
        ({"repairs": [_rep("ON_WITH_ERROR", "SENSOR_WIRE", 2)]}, "REPAIR_TOTAL"),
        (
            {"repairs": [_rep("NOT_WORKING", "TIP", 1), _rep("NOT_WORKING", "TIP", 1)]},
            "REPAIR_STEP_DUPLICATE",
        ),
    ):
        _err(await _post(client, tech, rep, body), 422, code)
    res = await _post(
        client,
        tech,
        rep,
        {"repairs": [_rep("NOT_WORKING", "TIP", 1), _rep("LOW_BATTERY", "BATTERY_CHANGE", 1)]},
    )
    assert res.status_code == 200, res.text
    (ws,) = res.json()["work_sheets"]
    assert (ws["stage"], ws["repaired_qty"], ws["non_repairable_qty"], ws["working_qty"]) == (
        "REPAIRED",
        2,
        1,
        3,
    )
    assert not res.json()["can_report"]

    # c) Cleaning & Packaging: every working piece cleaned and packed.
    pack = _url(din, sline, "packing")
    for body, code in (
        ({"cleaning": _counts(WATER_SOAP=2), "packed_qty": 3}, "CLEANING_TOTAL"),
        ({"cleaning": _counts(WATER_SOAP=2, CHEMICAL=1), "packed_qty": 2}, "PACKED_TOTAL"),
        ({"cleaning": _counts(BLEACH=3), "packed_qty": 3}, "CLEANING_METHOD_NOT_FOUND"),
    ):
        _err(await _post(client, tech, pack, body), 422, code)
    res = await _post(
        client, tech, pack, {"cleaning": _counts(WATER_SOAP=2, CHEMICAL=1), "packed_qty": 3}
    )
    assert res.status_code == 200, res.text
    assert res.json()["can_report"]
    (ws,) = res.json()["work_sheets"]
    assert (ws["stage"], ws["packed_qty"], ws["packed_by_name"]) == ("PACKED", 3, "Raj Tech")
    assert [(c["label"], c["qty"]) for c in ws["cleaning"]] == [
        ("Chemical", 1),
        ("Water / Soap", 2),
    ]

    # Same inspection again (remarks only): the later stages stay.
    res = await _post(
        client,
        tech,
        insp,
        {
            "results": _counts(OK=1, NOT_WORKING=1, ON_WITH_ERROR=1, LOW_BATTERY=1),
            "remarks": "Batch checked twice",
        },
    )
    (ws,) = res.json()["work_sheets"]
    assert (ws["stage"], ws["remarks"]) == ("PACKED", "Batch checked twice")
    # Changed repairs: the packing must be done again.
    res = await _post(client, tech, rep, {"repairs": [_rep("NOT_WORKING", "TIP", 1)]})
    (ws,) = res.json()["work_sheets"]
    assert (ws["stage"], ws["working_qty"], ws["non_repairable_qty"]) == ("REPAIRED", 2, 2)
    res = await _post(client, tech, pack, {"cleaning": _counts(CHEMICAL=2), "packed_qty": 2})
    assert res.status_code == 200, res.text
    sheet_id = res.json()["work_sheets"][0]["id"]

    # DB guards (whatever the client): stage rows, steps per result, totals, never edited.
    c = as_admin(db_conn)
    for sql, params, match in (
        (
            "update public.technician_work_sheets set remarks = 'x' where id = :s",
            {"s": sheet_id},
            "WORKSHEET_LOCKED",
        ),
        (
            """insert into public.technician_work_sheet_repairs
                 (sheet_id, result_code, step_code, step_label_snapshot, qty)
               values (:s, 'ON_WITH_ERROR', 'TIP', 'Tip Check', 1)""",
            {"s": sheet_id},
            "WORKSHEET_REPAIR_STEP",
        ),
        (
            """insert into public.technician_work_sheet_results
                 (sheet_id, result_code, result_label_snapshot, qty)
               values (:s, 'MAGIC', 'Magic', 1)""",
            {"s": sheet_id},
            "WORKSHEET_CODE_NOT_FOUND",
        ),
    ):
        c.execute(text("savepoint dec101"))
        with pytest.raises(DBAPIError, match=match):
            c.execute(text(sql), params)
        c.execute(text("rollback to savepoint dec101"))
    for sql, match in (
        (
            """insert into public.technician_work_sheet_cleaning
                 (sheet_id, method_code, method_label_snapshot, qty)
               values (:s, 'WATER_SOAP', 'Water / Soap', 1)""",
            "WORKSHEET_CLEANING_TOTAL",
        ),
        (
            """delete from public.technician_work_sheet_results
                where sheet_id = :s and result_code = 'LOW_BATTERY'""",
            "WORKSHEET_INSPECTION_TOTAL",
        ),
        (
            """insert into public.technician_work_sheet_repairs
                 (sheet_id, result_code, step_code, step_label_snapshot, qty)
               values (:s, 'NOT_WORKING', 'BATTERY_CHANGE', 'Battery Replace', 1)""",
            "WORKSHEET_REPAIR_TOTAL",
        ),
    ):
        c.execute(text("savepoint dec101"))
        with pytest.raises(DBAPIError, match=match):
            c.execute(text(sql), {"s": sheet_id})
            c.execute(text("set constraints all immediate"))
        c.execute(text("rollback to savepoint dec101"))
    # packed must be OK + repaired (CHECK)
    c.execute(text("savepoint dec101"))
    with pytest.raises(DBAPIError, match="technician_work_sheets_packing"):
        c.execute(
            text(
                """insert into public.technician_work_sheets
                     (routing_line_id, routing_id, qty, ok_qty, fault_qty, inspected_at,
                      inspected_by, repaired_qty, non_repairable_qty, repair_done_at,
                      repair_done_by, packed_qty, packed_at, packed_by)
                   select routing_line_id, routing_id, qty, ok_qty, fault_qty, inspected_at,
                          inspected_by, repaired_qty, non_repairable_qty, repair_done_at,
                          repair_done_by, packed_qty + 1, packed_at, packed_by
                     from public.technician_work_sheets where id = :s"""
            ),
            {"s": sheet_id},
        )
    c.execute(text("rollback to savepoint dec101"))
    # a report that is not the work sheet
    c.execute(text("savepoint dec101"))
    with pytest.raises(DBAPIError, match="WORKSHEET_REPORT_MISMATCH"):
        rid = c.execute(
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
                "r": rid,
                "l": sline["id"],
                "h": heads["REPAIRED"],
                "f": sline["source_bucket_field_id"],
            },
        )
        c.execute(text("set constraints all immediate"))
    c.execute(text("rollback to savepoint dec101"))

    # Report: the work-sheet line is generated, the other line by hand.
    sent = _rl(sline, heads["REPAIRED"], 4, sline["source_bucket_field_id"])
    _err(
        await _post(client, tech, report_url, {"lines": [sent, other]}),
        422,
        "SHEET_LINE_FROM_SHEET",
    )
    res = await _post(client, tech, report_url, {"lines": [other]})
    assert res.status_code == 200, res.text
    assert sorted(
        (ln["routing_line_id"] == sline["id"], ln["outcome_code"], ln["quantity"])
        for ln in res.json()["open_report"]["lines"]
    ) == [(False, "REPAIRED", 1), (True, "NOT_REPAIRED", 2), (True, "REPAIRED", 2)]
    _err(await _post(client, tech, insp, {"results": _counts(OK=4)}), 409, "WORKSHEET_LOCKED")

    # The commit-time checks pass on the real data.
    c.execute(text("set constraints all immediate"))
    c.execute(text("set constraints all deferred"))

    # The store confirms as today; the Non-Repairable pieces are in the Not Repaired ledger.
    confirm = await client.post(
        f"/api/v1/department-routing/store/routings/{din['id']}/confirm-report",
        json={},
        headers=_auth(stores.dt, key()),
    )
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["din"]["status"] == "COMPLETED"
    nr = fetch_all(
        c,
        """select coalesce(sum(rl.quantity), 0)::int as q
             from public.department_receipt_lines rl
             join public.department_receipts r on r.id = rl.receipt_id
             join public.department_outcome_heads h on h.id = rl.outcome_head_id
            where r.routing_id = :d and h.disposition = 'NOT_REPAIRED'""",
        d=din["id"],
    )
    assert nr[0]["q"] == 2


async def test_all_ok_and_nothing_repairable_skip_stages(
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
    """All OK: no repair step. Nothing works after the repairs: nothing to clean or pack. Both
    lines on the work sheet: the report sends no lines at all."""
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
    tech, din, sline, oline = await _acked(
        client, storage, actors, masters, products, rm, stores, users, make_token
    )
    res = await _post(client, tech, _url(din, sline, "inspection"), {"results": _counts(OK=4)})
    ws = next(w for w in res.json()["work_sheets"] if w["routing_line_id"] == sline["id"])
    assert (ws["stage"], ws["repaired_qty"], ws["working_qty"]) == ("REPAIRED", 0, 4)
    res = await _post(
        client,
        tech,
        _url(din, sline, "packing"),
        {"cleaning": _counts(WATER_SOAP=4), "packed_qty": 4},
    )
    assert res.status_code == 200, res.text

    res = await _post(
        client, tech, _url(din, oline, "inspection"), {"results": _counts(NOT_WORKING=1)}
    )
    assert res.status_code == 200, res.text
    assert not res.json()["can_report"]
    res = await _post(client, tech, _url(din, oline, "repair"), {"repairs": []})
    ws = next(w for w in res.json()["work_sheets"] if w["routing_line_id"] == oline["id"])
    assert (ws["stage"], ws["non_repairable_qty"], ws["packed_qty"]) == ("PACKED", 1, 0)
    assert res.json()["can_report"]

    res = await _post(client, tech, f"{WORK}/{din['id']}/report", {})
    assert res.status_code == 200, res.text
    assert sorted(
        (ln["outcome_code"], ln["quantity"]) for ln in res.json()["open_report"]["lines"]
    ) == [("NOT_REPAIRED", 1), ("REPAIRED", 4)]
    c.execute(text("set constraints all immediate"))


async def test_unfinished_work_sheet_blocks_the_report_in_the_db(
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
    tech, din, sline, oline = await _acked(
        client, storage, actors, masters, products, rm, stores, users, make_token
    )
    res = await _post(
        client, tech, _url(din, sline, "inspection"), {"results": _counts(OK=3, LOW_BATTERY=1)}
    )
    assert res.status_code == 200, res.text
    heads = await _heads(client, tech)
    other = _rl(oline, heads["REPAIRED"], 1, oline["source_bucket_field_id"])
    _err(
        await _post(client, tech, f"{WORK}/{din['id']}/report", {"lines": [other]}),
        422,
        "WORKSHEET_INCOMPLETE",
    )
    c = as_admin(db_conn)
    with pytest.raises(DBAPIError, match="WORKSHEET_INCOMPLETE"):
        rid = c.execute(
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
                   values (:r, :l, :h, 1, :f)"""
            ),
            {
                "r": rid,
                "l": oline["id"],
                "h": heads["REPAIRED"],
                "f": oline["source_bucket_field_id"],
            },
        )
        c.execute(text("set constraints all immediate"))


def test_visually_ok_digital_thermometers_routed_to_technician(
    db_conn: Connection, catalogue98: dict[str, str]
) -> None:
    """The DEC-98 Visually Ok rule of Digital Clinical Thermometers routes to the Technician
    (reason Inspection); the other digital conditions keep the store's choice."""
    c = as_admin(db_conn)
    # as the DEC-98 snippet leaves the rule (a database the migration already ran on keeps it)
    c.execute(
        text(
            """update public.verdict_rules set route_department_code = null,
                      route_sub_reason_code = null
                where source_ref = 'DEC-98' and route_department_code = 'REPAIR'"""
        )
    )
    assert c.execute(text("select rms_private.apply_technician_routing_dec101()")).scalar_one() == 1
    # idempotent, and an Admin's own routing is never overwritten
    assert c.execute(text("select rms_private.apply_technician_routing_dec101()")).scalar_one() == 0
    rows = fetch_all(
        c,
        """select l.code, r.route_department_code, r.route_sub_reason_code
             from public.item_field_library l
             cross join lateral rms_private.verdict_rule_for(cast(:p as uuid), l.id) r
            where l.field_group = 'CATEGORISATION'
              and l.code in ('COND_VISUALLY_OK_NO_PACKING', 'COND_DIRTY_SCRATCHED',
                             'COND_NEW_PCS_IN_PACK')""",
        p=catalogue98[DIGITAL],
    )
    got = {r["code"]: (r["route_department_code"], r["route_sub_reason_code"]) for r in rows}
    assert got == {
        "COND_VISUALLY_OK_NO_PACKING": ("REPAIR", "INSPECTION"),
        "COND_DIRTY_SCRATCHED": (None, None),
        "COND_NEW_PCS_IN_PACK": (None, None),
    }
