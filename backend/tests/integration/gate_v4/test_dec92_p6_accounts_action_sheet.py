"""DEC-92 P6 (user spec 2026-12-18, step 10; decision F): Accounts Action Sheet, offline only.

Per goods slip and item: Received Qty | Sending New Qty | Issuing CN Qty | Sending Repaired Qty,
from the current decisions. The columns come from the setting accounts.action_sheet_columns (codes,
never labels; rule e); pieces outside every column are "other", so a row adds up to the received
qty. Read-only; Accounts, RI and Management see it, the Executive does not.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.gate_v4.test_gate_v4 import Actors
from tests.integration.gate_v4.test_p5_transfer_slips import mgmt, products, rm
from tests.integration.gate_v4.test_p7_store_routing import (
    StoreUsers,
    dec59,
    routing_products,
    stores,
)
from tests.integration.gate_v4.test_p9_store_analysis import _decide, _item, _ready, _state, _submit
from tests.integration.test_gate_inward import Masters, _auth
from tests.integration.test_unboxing import FakeStorage

# The decisions are made on the store-analysis path that legacy_goods_slips keeps (DEC-69/75); the
# sheet reads whatever the current decisions are.
pytestmark = [pytest.mark.gate_v4, pytest.mark.usefixtures("legacy_goods_slips")]

__all__ = ["dec59", "mgmt", "products", "rm", "routing_products", "stores"]

SHEET = "/api/v1/ac-action-sheet"


def _gs(sheet: dict[str, Any], gs_id: str) -> dict[str, Any]:
    return next(g for g in sheet["goods_slips"] if g["gs_id"] == gs_id)


async def _decided(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
) -> str:
    """DT item (3 pcs): Send New 1 + Not Allowed 1 (condition A), Send Repaired 1 (condition B).
    OP item (1 pc) still at Grading: not decided."""
    r = await _ready(client, storage, actors, masters, routing_products, rm, stores)
    dt = _item((await _state(client, stores.dt, r.gs_id)).json(), "DT")
    res = await _submit(
        client,
        stores.dt,
        r.gs_id,
        r.dt_store,
        [_decide(dt, 0, SEND_NEW=1, NOT_ALLOWED=1), _decide(dt, 1, SEND_REPAIRED=1)],
    )
    assert res.status_code == 200, res.text
    return r.gs_id


async def test_action_sheet_per_item_and_csv(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    mgmt: str,
    stores: StoreUsers,
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    gs_id = await _decided(client, storage, actors, masters, routing_products, rm, stores)
    accounts = make_token(users.create(roles=["ACCOUNTS"], full_name="Accounts"))

    res = await client.get(SHEET, headers=_auth(accounts))
    assert res.status_code == 200, res.text
    sheet = res.json()
    assert [c["key"] for c in sheet["columns"]] == ["SEND_NEW", "ISSUE_CN", "SEND_REPAIRED"]
    assert sheet["received_label"] == "Received Qty"
    gs = _gs(sheet, gs_id)
    rows = sorted(
        (i["received_qty"], i["column_qty"], i["other_qty"], i["store_name"] is not None)
        for i in gs["items"]
    )
    assert rows == [
        (1, {"SEND_NEW": 0, "ISSUE_CN": 0, "SEND_REPAIRED": 0}, 1, True),
        (3, {"SEND_NEW": 1, "ISSUE_CN": 0, "SEND_REPAIRED": 1}, 1, True),
    ]
    assert (gs["received_total"], gs["column_totals"], gs["other_total"]) == (
        4,
        {"SEND_NEW": 1, "ISSUE_CN": 0, "SEND_REPAIRED": 1},
        2,
    )
    assert gs["accounts_completed"] is False

    # One goods slip; search by GS no.; RI and Management see it too.
    one = await client.get(f"{SHEET}/gs/{gs_id}", headers=_auth(rm))
    assert one.status_code == 200, one.text
    assert one.json()["goods_slips"][0]["gs_no"] == gs["gs_no"]
    found = (await client.get(SHEET, params={"q": gs["gs_no"]}, headers=_auth(rm))).json()
    assert [g["gs_id"] for g in found["goods_slips"]] == [gs_id]
    none = (await client.get(SHEET, params={"q": "no-such-gs-xyz"}, headers=_auth(rm))).json()
    assert none["goods_slips"] == []
    management = (await client.get(SHEET, headers=_auth(mgmt))).json()
    assert gs_id in {g["gs_id"] for g in management["goods_slips"]}

    # CSV: one row per item, same figures, headings from the setting.
    exp = await client.get(f"{SHEET}/export", params={"q": gs["gs_no"]}, headers=_auth(accounts))
    assert exp.status_code == 200, exp.text
    assert exp.headers["content-type"].startswith("text/csv")
    table = list(csv.reader(io.StringIO(exp.text)))
    assert table[0][-5:] == [
        "Received Qty",
        "Sending New Qty",
        "Issuing CN Qty",
        "Sending Repaired Qty (Challan)",
        "Other / Not Decided",
    ]
    assert sorted(r[-5:] for r in table[1:]) == [
        ["1", "0", "0", "0", "1"],
        ["3", "1", "0", "1", "1"],
    ]


async def test_columns_come_from_the_setting(
    client: AsyncClient,
    storage: FakeStorage,
    actors: Actors,
    masters: Masters,
    routing_products: dict[str, str],
    rm: str,
    stores: StoreUsers,
    db_conn: Connection,
) -> None:
    """Rule e: relabel / regroup the columns in configuration; logic keys off ACTION codes."""
    gs_id = await _decided(client, storage, actors, masters, routing_products, rm, stores)
    cfg = {
        "columns": [
            {"key": "SEND_NEW", "label": "New pieces", "action_codes": ["SEND_NEW"]},
            {"key": "NA", "label": "Returned as is", "action_codes": ["NOT_ALLOWED"]},
        ],
        "received_label": "Pieces in",
        "other_label": "Rest",
    }
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = cast(:v as jsonb) "
            "where key = 'accounts.action_sheet_columns'"
        ),
        {"v": json.dumps(cfg)},
    )
    sheet = (await client.get(f"{SHEET}/gs/{gs_id}", headers=_auth(rm))).json()
    assert [(c["key"], c["label"]) for c in sheet["columns"]] == [
        ("SEND_NEW", "New pieces"),
        ("NA", "Returned as is"),
    ]
    dt = next(i for i in sheet["goods_slips"][0]["items"] if i["received_qty"] == 3)
    # SEND_REPAIRED is in no column now: counted under "Rest".
    assert (dt["column_qty"], dt["other_qty"]) == ({"SEND_NEW": 1, "NA": 1}, 1)

    # A code in two columns would double count: refused as an invalid setting, not guessed.
    cfg["columns"][1]["action_codes"] = ["SEND_NEW"]
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = cast(:v as jsonb) "
            "where key = 'accounts.action_sheet_columns'"
        ),
        {"v": json.dumps(cfg)},
    )
    bad = await client.get(f"{SHEET}/gs/{gs_id}", headers=_auth(rm))
    assert bad.status_code == 409 and bad.json()["error"]["code"] == "SETTING_INVALID"


async def test_access_and_validation(
    client: AsyncClient,
    users: UserFactory,
    make_token: JwtFactory,
    rm: str,
) -> None:
    executive = make_token(users.create(roles=["INWARD_VERIFIER"]))
    assert (await client.get(SHEET, headers=_auth(executive))).status_code == 403
    assert (await client.get(f"{SHEET}/export", headers=_auth(executive))).status_code == 403

    bad = await client.get(
        SHEET, params={"date_from": "2026-12-10", "date_to": "2026-12-01"}, headers=_auth(rm)
    )
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "DATE_RANGE_INVALID"
    long = await client.get(
        SHEET, params={"date_from": "2024-01-01", "date_to": "2026-12-01"}, headers=_auth(rm)
    )
    assert long.status_code == 422 and long.json()["error"]["code"] == "DATE_RANGE_TOO_LONG"
    missing = await client.get(
        f"{SHEET}/gs/00000000-0000-0000-0000-000000000000", headers=_auth(rm)
    )
    assert missing.status_code == 404
