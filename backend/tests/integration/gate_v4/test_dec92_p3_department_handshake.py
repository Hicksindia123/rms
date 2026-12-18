"""DEC-92 P3 (user spec + answers 2026-12-18): department sub-reasons and the handshake.

On a goods slip of the DEC-92 flow, goods issued to a department listed in the setting
department.receiving_roles go through the department's user: it ACKNOWLEDGES them, then REPORTS
the completion in return heads + qty (any number of heads per line, returned <= outstanding, the
rest stays outstanding = variance); the store CONFIRMS the report, which books the receipt. A line
to a department with sub-reasons names one. The store cannot receive such a note directly.

The test seed has no Production department; the test maps Grading to PRODUCTION_USER and gives it
a sub-reason through configuration (rolled back with the test).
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
from tests.integration.gate_v4.test_p5_transfer_slips import _generate, _locked, mgmt, products, rm
from tests.integration.gate_v4.test_p6_store_acknowledgement import _ack
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    _line,
    _route,
    _view,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p8_store_receiving import _heads, _receive, _rl
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

# fixtures re-used from the P5 / P7 tests
__all__ = ["dec59", "mgmt", "products", "rm", "routing_products", "stores"]

WORK = "/api/v1/department-routing/work"


@pytest.fixture
def grading_handshake(db_conn: Connection) -> None:
    c = as_admin(db_conn)
    c.execute(
        text(
            """update public.system_settings
                  set value = value || '{"GRADING": "PRODUCTION_USER"}'::jsonb
                where key = 'department.receiving_roles'"""
        )
    )
    c.execute(
        text(
            """insert into public.department_sub_reasons (department_code, code, label, sort_order)
               values ('GRADING', 'SORTING', 'Sorting', 10)"""
        )
    )


async def _op_at_store(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
) -> tuple[str, dict[str, Any], str]:
    """A DEC-92 goods slip with 3 OP pieces acknowledged by store OP."""
    gs_id, _ = await _locked(client, storage, actors, masters, [(routing_products["OP"], 3)])
    gen = await _generate(client, rm, [gs_id])
    assert gen.status_code == 201, gen.text
    slip = next(s for s in gen.json()["slips"] if s["store"]["code"] == "OP")
    assert (await _ack(client, stores.op, slip["id"])).status_code == 200
    view = (await _view(client, stores.op, gs_id)).json()
    item = next(i for i in view["items"] if i["store"]["code"] == "OP")
    return gs_id, item, str(slip["store"]["id"])


@pytest.mark.usefixtures("grading_handshake")
async def test_department_acknowledges_reports_and_store_confirms(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
    db_conn: Connection,
) -> None:
    gs_id, item, store_id = await _op_at_store(
        client, storage, actors, masters, routing_products, rm, stores
    )
    grading = next(d for d in item["allowed_departments"] if d["code"] == "GRADING")
    assert grading["sub_reasons"] == [
        {"code": "SORTING", "label": "Sorting", "books_mercury_ledger": False}
    ]

    # A line to Grading names its sub-reason (both conditions: 2 + 1 pieces).
    n0, n1 = (c["current_qty"] for c in item["conditions"][:2])
    lines = [_line(item, 0, "GRADING", n0), _line(item, 1, "GRADING", n1)]
    res = await _route(client, stores.op, gs_id, store_id, lines)
    assert res.status_code == 422 and res.json()["error"]["code"] == "SUB_REASON_REQUIRED"
    res = await _route(
        client, stores.op, gs_id, store_id, [{**ln, "sub_reason_code": "SORTING"} for ln in lines]
    )
    assert res.status_code == 200, res.text
    din = res.json()["dins"][0]
    din_lines = (
        await client.get(f"/api/v1/department-routing/{din['id']}", headers=_auth(stores.op))
    ).json()["lines"]
    assert {(ln["sub_reason_code"], ln["sub_reason_label"]) for ln in din_lines} == {
        ("SORTING", "Sorting")
    }
    by_cond = {ln["source_bucket_field_id"]: ln for ln in din_lines}
    cond = item["conditions"][0]["field_id"]
    cond1 = item["conditions"][1]["field_id"]
    rline, rline1 = by_cond[cond], by_cond[cond1]
    assert (rline["qty_sent"], rline1["qty_sent"]) == (n0, n1) == (2, 1)
    heads = await _heads(client, stores.op)

    # The store does not receive it directly.
    direct = await _receive(client, stores.op, din["id"], [_rl(rline, heads["REPAIRED"], 1, cond)])
    assert direct.status_code == 409 and direct.json()["error"]["code"] == "HANDSHAKE_REQUIRED"

    # Only the Production user sees and works it; first the acknowledgement.
    prod = make_token(users.create(roles=["PRODUCTION_USER"], full_name="Prod"))
    tech = make_token(users.create(roles=["TECHNICIAN"], full_name="Tech"))
    assert din["id"] not in {
        w["routing"]["id"] for w in (await client.get(WORK, headers=_auth(tech))).json()
    }
    work = next(
        w
        for w in (await client.get(WORK, headers=_auth(prod))).json()
        if w["routing"]["id"] == din["id"]
    )
    assert work["can_acknowledge"] and not work["can_report"]
    report_url = f"{WORK}/{din['id']}/report"
    early = await client.post(
        report_url,
        json={"lines": [_rl(rline, heads["REPAIRED"], 1, cond)]},
        headers=_auth(prod, key()),
    )
    assert early.status_code == 409 and early.json()["error"]["code"] == "DEPT_NOT_ACKNOWLEDGED"
    assert (
        await client.post(f"{WORK}/{din['id']}/acknowledge", headers=_auth(tech, key()))
    ).status_code == 403
    acked = await client.post(f"{WORK}/{din['id']}/acknowledge", headers=_auth(prod, key()))
    assert acked.status_code == 200, acked.text
    assert acked.json()["can_report"] and acked.json()["dept_acknowledged_by_name"] == "Prod"

    # Report 1: condition A's 2 pieces in TWO heads (1 Repaired + 1 Not Repaired); condition B's
    # piece stays at the department (variance, outstanding).
    too_many = await client.post(
        report_url,
        json={"lines": [_rl(rline, heads["REPAIRED"], 3, cond)]},
        headers=_auth(prod, key()),
    )
    assert too_many.status_code == 422 and too_many.json()["error"]["code"] == "OVER_RECEIVE"
    first = await client.post(
        report_url,
        json={
            "lines": [
                _rl(rline, heads["REPAIRED"], 1, cond),
                _rl(rline, heads["NOT_REPAIRED"], 1, cond),
            ],
            "remarks": "graded",
        },
        headers=_auth(prod, key()),
    )
    assert first.status_code == 200, first.text
    assert not first.json()["can_report"]
    assert sorted(
        (ln["outcome_code"], ln["quantity"]) for ln in first.json()["open_report"]["lines"]
    ) == [("NOT_REPAIRED", 1), ("REPAIRED", 1)]

    # The store sees the report and confirms it (a user of another store cannot).
    rows = (
        await client.get(
            "/api/v1/department-routing/store/receiving",
            params={"gs_id": gs_id},
            headers=_auth(stores.op),
        )
    ).json()
    sdin = next(d for r in rows for d in r["dins"] if d["id"] == din["id"])
    assert sdin["handshake_role_code"] == "PRODUCTION_USER" and sdin["open_report"]
    confirm_url = f"/api/v1/department-routing/store/routings/{din['id']}/confirm-report"
    assert (
        await client.post(confirm_url, json={}, headers=_auth(stores.dt, key()))
    ).status_code == 403
    idem = key()
    done = await client.post(confirm_url, json={}, headers=_auth(stores.op, idem))
    assert done.status_code == 200, done.text
    replay = await client.post(confirm_url, json={}, headers=_auth(stores.op, idem))
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert done.json()["din"]["status"] == "PARTIALLY_RECEIVED"
    assert done.json()["din"]["qty_pending"] == 1  # variance: still at the department
    booked = fetch_all(
        db_conn,
        """select rl.outcome_code, rl.quantity from public.department_receipt_lines rl
             join public.department_receipts r on r.id = rl.receipt_id
            where r.routing_id = :d order by rl.outcome_code""",
        d=din["id"],
    )
    assert [(b["outcome_code"], b["quantity"]) for b in booked] == [
        ("NOT_REPAIRED", 1),
        ("REPAIRED", 1),
    ]
    assert (await client.post(confirm_url, json={}, headers=_auth(stores.op, key()))).json()[
        "error"
    ]["code"] == "NO_OPEN_REPORT"

    # Report 2: the last piece; confirming completes the note.
    second = await client.post(
        report_url,
        json={"lines": [_rl(rline1, heads["REPAIRED"], 1, cond1)]},
        headers=_auth(prod, key()),
    )
    assert second.status_code == 200, second.text
    last = await client.post(confirm_url, json={}, headers=_auth(stores.op, key()))
    assert last.status_code == 200, last.text
    assert last.json()["din"]["status"] == "COMPLETED"


@pytest.mark.usefixtures("grading_handshake")
async def test_db_refuses_a_direct_receipt_of_a_handshake_note(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
    users: UserFactory,
) -> None:
    gs_id, item, store_id = await _op_at_store(
        client, storage, actors, masters, routing_products, rm, stores
    )
    res = await _route(
        client,
        stores.op,
        gs_id,
        store_id,
        [
            {
                **_line(item, 0, "GRADING", item["conditions"][0]["current_qty"]),
                "sub_reason_code": "SORTING",
            }
        ],
    )
    din_id = res.json()["dins"][0]["id"]
    c = as_admin(db_conn)
    with pytest.raises(DBAPIError, match="HANDSHAKE_REQUIRED"), c.begin_nested():
        c.execute(
            text(
                """insert into public.department_receipts (receipt_no, routing_id)
                       values ('PYTEST-D92-RCPT', :r)"""
            ),
            {"r": din_id},
        )
    with pytest.raises(DBAPIError, match="SUB_REASON_REQUIRED"), c.begin_nested():
        c.execute(
            text(
                """insert into public.department_routing_lines
                         (routing_id, gs_item_id, qty_sent)
                       select :r, gs_item_id, 1 from public.department_routing_lines
                        where routing_id = :r limit 1"""
            ),
            {"r": din_id},
        )
    # Acknowledgement: only the note's department role; a report only after it.
    tech_id = str(users.create(roles=["TECHNICIAN"], full_name="Tech DB"))
    c.execute(text("select set_config('app.user_id', :u, true)"), {"u": tech_id})
    with pytest.raises(DBAPIError, match="DEPT_ROLE_REQUIRED"), c.begin_nested():
        c.execute(
            text(
                """update public.department_routings
                          set dept_acknowledged_at = now(), dept_acknowledged_by = :u
                        where id = :r"""
            ),
            {"u": tech_id, "r": din_id},
        )
    with pytest.raises(DBAPIError, match="DEPT_NOT_ACKNOWLEDGED"), c.begin_nested():
        c.execute(
            text("insert into public.department_completion_reports (routing_id) values (:r)"),
            {"r": din_id},
        )
