"""DEC-92 P4 (user spec + answers 2026-12-18): Mercury Extraction as a deferred ledger.

A store routing line to Production with the sub-reason Mercury Extraction is not dispatched: the
pieces are booked at once (system head MERCURY_PENDING, location MERCURY_PENDING) and wait as
PENDING per item type. The goods slip goes on (the pieces still get their party decision). Once an
item type reaches the threshold (setting mercury.batch_threshold) RI sends ONE batch with all of
them; Production acknowledges with the grams extracted; RI confirms the grams received.

The test seed has no Production department: the fixture gives the Oval test product Production
wherever it has Grading (configuration, rolled back with the test) and lowers the threshold.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_dec92_p3_department_handshake import _op_at_store
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import mgmt, products, rm
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    _line,
    _route,
    routing_products,
    stores,
)
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_itemization import key
from tests.integration.test_unboxing import FakeStorage

pytestmark = pytest.mark.gate_v4

# fixtures re-used from the P5 / P7 tests
__all__ = ["mgmt", "products", "rm", "routing_products", "stores"]

LEDGER = "/api/v1/mercury-ledger"
_VERSION_TRIGGERS = "item_field_library_version, item_field_assignments_version"


@pytest.fixture
def dec59(db_conn: Connection) -> None:
    """Overrides the P7 fixture: the DEC-59 masters, then Production wherever Grading is allowed
    (configuration), then the profile version (one per transaction, written at the first
    `set constraints ... immediate`; the GS lock pins it). Threshold 3 for the test."""
    c = as_admin(db_conn)
    assert c.execute(text("select rms_private.apply_thermometer_masters()")).scalar_one()
    c.execute(
        text(
            """insert into public.item_field_library
                 (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing,
                  source_ref)
               values ('DEPARTMENT', 'PRODUCTION', 'Production', 60, true, false, false, 'test')
               on conflict (field_group, code) do update set is_active = true"""
        )
    )
    c.execute(
        text(
            """insert into public.item_field_assignments
                 (field_id, field_group, scope_type, category_id, subcategory_id, product_id,
                  is_included, sort_order)
               select (select id from public.item_field_library
                        where field_group = 'DEPARTMENT' and code = 'PRODUCTION'),
                      'DEPARTMENT', a.scope_type, a.category_id, a.subcategory_id, a.product_id,
                      true, 60
                 from public.item_field_assignments a
                 join public.item_field_library f on f.id = a.field_id
                where f.field_group = 'DEPARTMENT' and f.code = 'GRADING' and a.is_included"""
        )
    )
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} immediate"))
    c.execute(text(f"set constraints {_VERSION_TRIGGERS} deferred"))
    c.execute(
        text(
            "update public.system_settings set value = '4'::jsonb"
            " where key = 'mercury.batch_threshold'"
        )
    )


def _stock(conn: Connection, gs_id: str) -> dict[str, int]:
    rows = fetch_all(
        conn,
        """select l.code, sum(b.qty)::int as qty from public.stock_balances b
             join public.inventory_locations l on l.id = b.location_id
             join public.stock_lots s on s.id = b.lot_id
            where s.gs_id = :g and b.qty > 0 group by l.code""",
        g=gs_id,
    )
    return {r["code"]: r["qty"] for r in rows}


async def _ledger(client: AsyncClient, token: str) -> Any:
    res = await client.get(LEDGER, headers=_auth(token))
    assert res.status_code == 200, res.text
    return res.json()


async def test_mercury_extraction_is_booked_then_batched(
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
    prod_dept = next(d for d in item["allowed_departments"] if d["code"] == "PRODUCTION")
    assert {r["code"]: r["books_mercury_ledger"] for r in prod_dept["sub_reasons"]}[
        "MERCURY_EXTRACTION"
    ]
    n0, n1 = (c["current_qty"] for c in item["conditions"][:2])

    # Both conditions (2 + 1 pcs) -> Mercury Extraction: booked at once, not dispatched.
    res = await _route(
        client,
        stores.op,
        gs_id,
        store_id,
        [
            {**_line(item, 0, "PRODUCTION", n0), "sub_reason_code": "MERCURY_EXTRACTION"},
            {**_line(item, 1, "PRODUCTION", n1), "sub_reason_code": "MERCURY_EXTRACTION"},
        ],
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["store"]["status"] == "READY_FOR_ANALYSIS"  # nothing waits at a department
    din = next(d for d in body["dins"] if d["department_code"] == "PRODUCTION")
    assert din["status"] == "COMPLETED"
    total = n0 + n1
    assert _stock(db_conn, gs_id).get("MERCURY_PENDING") == total

    led = await _ledger(client, rm)
    oval = next(t for t in led["item_types"] if t["pending_qty"] == total)
    assert not oval["can_send"]  # 3 < threshold 4

    # Below the threshold: refused (service + DB).
    send = await client.post(
        f"{LEDGER}/batches",
        json={"item_type_key": oval["item_type_key"]},
        headers=_auth(rm, key()),
    )
    assert send.status_code == 409 and send.json()["error"]["code"] == "MERCURY_BELOW_THRESHOLD"

    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = '3'::jsonb"
            " where key = 'mercury.batch_threshold'"
        )
    )
    prod = make_token(users.create(roles=["PRODUCTION_USER"], full_name="Prod"))
    assert (
        await client.post(
            f"{LEDGER}/batches",
            json={"item_type_key": oval["item_type_key"]},
            headers=_auth(prod, key()),
        )
    ).status_code == 403
    idem = key()
    send = await client.post(
        f"{LEDGER}/batches", json={"item_type_key": oval["item_type_key"]}, headers=_auth(rm, idem)
    )
    assert send.status_code == 201, send.text
    replay = await client.post(
        f"{LEDGER}/batches", json={"item_type_key": oval["item_type_key"]}, headers=_auth(rm, idem)
    )
    assert replay.headers.get("Idempotency-Replayed") == "true"
    batch = send.json()["batches"][0]
    assert (batch["status"], batch["qty"]) == ("SENT", total)
    assert _stock(db_conn, gs_id).get("DEPT_PRODUCTION") == total

    # Production acknowledges with the grams extracted; RI confirms the grams received.
    assert (
        await client.post(
            f"{LEDGER}/batches/{batch['id']}/receive",
            json={"grams_received": "1"},
            headers=_auth(rm, key()),
        )
    ).status_code == 409
    ack = await client.post(
        f"{LEDGER}/batches/{batch['id']}/acknowledge",
        json={"grams_extracted": "12.5"},
        headers=_auth(prod, key()),
    )
    assert ack.status_code == 200, ack.text
    got = await client.post(
        f"{LEDGER}/batches/{batch['id']}/receive",
        json={"grams_received": "12.250"},
        headers=_auth(rm, key()),
    )
    assert got.status_code == 200, got.text
    final = got.json()
    done = next(b for b in final["batches"] if b["id"] == batch["id"])
    assert done["status"] == "RECEIVED"
    assert (float(done["grams_extracted"]), float(done["grams_received"])) == (12.5, 12.25)
    row = next(t for t in final["item_types"] if t["item_type_key"] == oval["item_type_key"])
    assert (row["pending_qty"], row["sent_qty"], row["received_qty"]) == (0, 0, total)
    stock = _stock(db_conn, gs_id)
    assert stock.get("SCRAP_DISPOSED") == total and "DEPT_PRODUCTION" not in stock


async def test_db_guards_of_the_mercury_ledger(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
) -> None:
    gs_id, item, store_id = await _op_at_store(
        client, storage, actors, masters, routing_products, rm, stores
    )
    res = await _route(
        client,
        stores.op,
        gs_id,
        store_id,
        [{**_line(item, 0, "PRODUCTION", 1), "sub_reason_code": "REPACKAGING"}],
    )
    assert res.status_code == 200, res.text
    din_id = next(d for d in res.json()["dins"] if d["department_code"] == "PRODUCTION")["id"]
    c = as_admin(db_conn)
    # A Mercury Extraction line never rides on an ordinary (handshake) note.
    with pytest.raises(DBAPIError, match="MERCURY_BOOKING_MISMATCH"), c.begin_nested():
        c.execute(
            text(
                """insert into public.department_routing_lines
                     (routing_id, gs_item_id, qty_sent, sub_reason_code)
                   select :r, gs_item_id, 1, 'MERCURY_EXTRACTION'
                     from public.department_routing_lines where routing_id = :r limit 1"""
            ),
            {"r": din_id},
        )
    # Pieces enter the ledger only through a Mercury Extraction receipt.
    with (
        pytest.raises(DBAPIError, match="only through a Mercury Extraction receipt"),
        c.begin_nested(),
    ):
        c.execute(
            text(
                """insert into public.mercury_ledger_pieces
                     (receipt_line_id, gs_id, gs_item_id, product_id, item_type_key,
                      item_type_label, qty)
                   select gen_random_uuid(), :g, gi.id, gi.product_id, 'X', 'X', 1
                     from public.gs_items gi
                    where gi.gs_id = :g limit 1"""
            ),
            {"g": gs_id},
        )
    # No batch below the threshold, whoever inserts it.
    with pytest.raises(DBAPIError, match="DEC-92"), c.begin_nested():
        c.execute(
            text(
                """insert into public.mercury_batches
                     (batch_no, item_type_key, item_type_label, qty)
                   values ('PYTEST-MXB', 'C:none', 'none', 1)"""
            )
        )
