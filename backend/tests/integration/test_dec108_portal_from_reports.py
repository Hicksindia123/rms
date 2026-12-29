"""DEC-108: the portal check recorded from the imported reports; payment type of old rows."""

from __future__ import annotations

import io
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _upload
from tests.integration.test_dec106_match_products import CLEAR, LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    TICKETS,
    Team,
    _commit_checks,
    _payload,
    _submitted,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_marketplace_adapters import fk, fk_return, flipkart_file

BATCHES = "public.marketplace_import_batches"
CHECK = f"{TICKETS}/portal-checks/from-reports"
ORDERS = {k: f"OD{k * 18}" for k in "1234"}


def _rows() -> list[dict[str, str]]:
    def sale(k: str, item: str, ordered: str, on: str) -> dict[str, str]:
        ids = {"Order ID": ORDERS[k], "Order Item ID": k + item, "Buyer Invoice ID": f"I{k}{item}"}
        days = {"Order Date": f"{ordered} 00:00:00", "Buyer Invoice Date": f"{on} 00:00:00.0"}
        return fk(**{**CLEAR, **ids, **days})

    def back(k: str, item: str, ordered: str, on: str) -> dict[str, str]:
        ids = {"Order ID": ORDERS[k], "Order Item ID": k + item, "Buyer Invoice ID": f"R{k}{item}"}
        days = {"Order Date": f"{ordered} 00:00:00", "Buyer Invoice Date": f"{on} 00:00:00.0"}
        return fk_return(**{**CLEAR, **ids, **days})

    return [
        sale("1", "00", "2026-09-01", "2026-09-02"),  # 1 = refund
        back("1", "00", "2026-09-01", "2026-09-08"),
        sale("2", "00", "2026-09-01", "2026-09-02"),  # 2 = replaced
        back("2", "00", "2026-09-01", "2026-09-08"),
        sale("2", "01", "2026-09-08", "2026-09-09"),
        sale("3", "00", "2026-09-01", "2026-09-02"),  # 3 = only sold
    ]


def _with_payment(content: bytes, value: str) -> bytes:
    book = load_workbook(io.BytesIO(content))
    ws = book["Sales Report"]
    col = ws.max_column + 1
    ws.cell(1, col, "Order Type")
    for r in range(2, ws.max_row + 1):
        ws.cell(r, col, value)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


async def _gate(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> dict[str, dict[str, Any]]:
    out = {}
    for k, order in ORDERS.items():
        out[k] = await _submitted(
            client,
            storage,
            team.gate,
            _payload(
                model,
                qc_routing_code="ISSUE_TO_CHECKING",
                qty=2,
                platform_code="FLIPKART",
                order_id=order,
            ),
        )
    return out


def _cover_until_today(conn: Connection) -> None:
    """The reports reach today (the rows of the days in between are of no interest here)."""
    for sql in (
        f"alter table {BATCHES} disable trigger user",
        "update public.marketplace_import_batches set last_event = rms_private.business_today()",
        f"alter table {BATCHES} enable trigger user",
    ):
        as_admin(conn).execute(text(sql))


async def test_proven_answers_are_recorded_and_the_others_wait(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    gate = await _gate(client, storage, team, model, db_conn)
    file = flipkart_file(_rows())
    assert (await _upload(client, team.exec, "FLIPKART", file)).status_code == 201
    await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))

    async def queue() -> dict[str, dict[str, Any]]:
        res = await client.get(f"{TICKETS}/portal-checks", headers=_h(team.exec))
        assert res.status_code == 200, res.text
        return {r["order_id"]: r for r in res.json()["rows"]}

    seen = await queue()
    states = [seen[ORDERS[k]]["report_answers"][0]["status"] for k in "1234"]
    assert states == ["WAIT_FOR_REPORT", "WAIT_FOR_REPORT", "NO_REFUND_YET", "ORDER_NOT_FOUND"]
    assert seen[ORDERS["2"]]["report_answers"][0]["resolution_label"] == "Free Replacement"

    _cover_until_today(db_conn)
    seen = await queue()
    assert [seen[ORDERS[k]]["report_proven"] for k in "1234"] == [True, True, False, False]
    denied = await client.post(CHECK, headers=_h(team.gate, _key()))
    assert denied.status_code == 403

    idem = _key()
    res = await client.post(CHECK, headers=_h(team.exec, idem))
    assert res.status_code == 200, res.text
    mine = {r["order_id"]: r["resolution_labels"] for r in res.json()["recorded"]}
    assert mine == {ORDERS["1"]: ["Refund"], ORDERS["2"]: ["Free Replacement"]}
    again = await client.post(CHECK, headers=_h(team.exec, idem))
    assert again.json() == res.json()  # double click
    _commit_checks(db_conn)
    left = await queue()
    assert ORDERS["1"] not in left and ORDERS["3"] in left and ORDERS["4"] in left

    ret = (
        await client.get(f"/api/v1/ecommerce-returns/{gate['1']['id']}", headers=_h(team.exec))
    ).json()
    assert ret["status"] == "PENDING_UNBOXING"
    event = fetch_all(
        as_admin(db_conn),
        "select e.details->>'source' as source, e.details->>'note' as note, r.resolved_by"
        " from public.ecommerce_return_events e"
        " join public.ecommerce_returns r on r.id = e.return_id"
        " where e.event_code = 'RESOLUTION_RECORDED' and r.order_id = :o",
        o=ORDERS["1"],
    )[0]
    assert event["source"] == "REPORT" and "returned on 8 Sep 2026" in event["note"]
    assert str(event["resolved_by"]) == str(team.exec_id)


async def test_an_import_records_the_proven_answers(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    await _upload(client, team.exec, "FLIPKART", flipkart_file(_rows()))
    await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))
    _cover_until_today(db_conn)
    await _gate(client, storage, team, model, db_conn)
    status = "select order_id, status from public.ecommerce_returns where order_id like 'OD%'"

    def states() -> list[str]:
        found = {r["order_id"]: r["status"] for r in fetch_all(as_admin(db_conn), status)}
        return [found[ORDERS[k]] for k in "1234"]

    switch = (
        "update public.system_settings set value = jsonb_set(value, '{after_import}', :v)"
        " where key = 'marketplace.portal_check'"
    )
    as_admin(db_conn).execute(text(switch.replace(":v", "'false'")))
    await _upload(client, team.exec, "FLIPKART", flipkart_file(_rows()))
    assert states() == ["IN_CHECKING"] * 4
    as_admin(db_conn).execute(text(switch.replace(":v", "'true'")))
    await _upload(client, team.exec, "FLIPKART", flipkart_file(_rows()))
    assert states() == ["PENDING_UNBOXING", "PENDING_UNBOXING", "IN_CHECKING", "IN_CHECKING"]


async def test_a_second_upload_fills_the_payment_type_only(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    file = flipkart_file(_rows())
    await _upload(client, team.exec, "FLIPKART", file)
    res = await _upload(client, team.exec, "FLIPKART", _with_payment(file, "Postpaid"))
    assert (res.json()["rows_duplicate"], res.json()["rows_updated"]) == (6, 0), res.text
    rows = fetch_all(
        as_admin(db_conn),
        "select distinct payment_type, version from public.marketplace_transactions"
        " where order_id = any(:o)",
        o=list(ORDERS.values()),
    )
    assert [(r["payment_type"], r["version"]) for r in rows] == [("POSTPAID", 1)]
    # Only an empty payment type is filled without a new version; the list of values is closed.
    with pytest.raises(DBAPIError, match="payment_type"), db_conn.begin_nested():
        as_admin(db_conn).execute(
            text("update public.marketplace_transactions set payment_type = 'CASH'")
        )
