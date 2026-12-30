"""DEC-113: General Return and the answers from Flipkart's Orders and Returns Reports.
Database rolled back per test; every row is invented."""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _counts, _upload
from tests.integration.test_dec106_match_products import LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    TICKETS,
    Team,
    _cn,
    _commit_checks,
    _payload,
    _portal_return,
    _submitted,
    _verify,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_flipkart_status import order, ret, status_file

CHECK = f"{TICKETS}/portal-checks/from-reports"
KINDS = ("courier", "refund", "replace", "exchange", "open")
OD = {k: f"OD97700000000000{n}000" for n, k in enumerate(KINDS, start=1)}
ITEM = {k: v[2:] for k, v in OD.items()}
REF = {k: f"555000000{n}" for n, k in enumerate(KINDS, start=1)}


def _orders(**over: Any) -> bytes:
    rows = [
        order(ITEM[k], OD[k], "2026-09-01", quantity="2", return_id=f"R:{REF[k]}", **over)
        for k in KINDS
    ]
    again = {"quantity": "2", "order_item_status": "DELIVERED"}
    for k in ("courier", "replace"):  # both have a second item: only the return type tells
        rows.append(order(ITEM[k][:-1] + "9", OD[k], "2026-09-08", **again))
    # an exchange sends another listing
    rows.append(order(ITEM["exchange"][:-1] + "9", OD["exchange"], "2026-09-08", sku="SKU:OTHER"))
    return status_file(rows, "Orders")


def _returns(open_status: str = "init") -> bytes:
    what = {
        "courier": {"return_result": "new-tech-addition"},
        "refund": {"return_type": "customer_return"},
        "replace": {"return_type": "customer_return", "return_result": "Replace"},
        "exchange": {"return_type": "customer_return", "return_result": "Exchange"},
        "open": {"return_status": open_status},
    }
    return status_file(
        [
            ret(REF[k], ITEM[k], "2026-09-08", return_completion_date="12/09/2026", **what[k])
            for k in KINDS
        ],
        "Returns",
    )


async def _gate(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
) -> dict[str, dict[str, Any]]:
    return {
        k: await _submitted(
            client,
            storage,
            team.gate,
            _payload(
                model,
                qc_routing_code="ISSUE_TO_CHECKING",
                qty=2,
                platform_code="FLIPKART",
                order_id=OD[k],
            ),
        )
        for k in KINDS
    }


async def test_the_two_reports_answer_the_portal_check(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    gate = await _gate(client, storage, team, model)
    first = await _upload(client, team.exec, "FLIPKART", _orders())
    assert first.status_code == 201, first.text
    assert first.json()["report_kind"] == "FLIPKART_ORDERS" and _counts(first.json())[1] == 8
    # A listing known from the Orders Report only is on the Match Products page.
    matched = await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))
    assert matched.status_code == 200, matched.text

    async def queue() -> dict[str, dict[str, Any]]:
        res = await client.get(f"{TICKETS}/portal-checks", headers=_h(team.exec))
        assert res.status_code == 200, res.text
        body = res.json()
        assert {o["code"]: o["needs_cn"] for o in body["resolution_options"]} == {
            "FREE_REPLACEMENT": False,
            "REFUND": True,
            "GENERAL_RETURN": True,  # DEC-115
        }
        return {r["order_id"]: r for r in body["rows"]}

    seen = await queue()
    assert {seen[o]["report_answers"][0]["status"] for o in OD.values()} == {"NO_REFUND_YET"}

    # The import records every proven answer by itself.
    second = await _upload(client, team.exec, "FLIPKART", _returns())
    assert second.status_code == 201, second.text
    _commit_checks(db_conn)
    rows = fetch_all(
        as_admin(db_conn),
        "select r.order_id, i.resolution_code as code, i.resolution_qty as qty"
        " from public.ecommerce_returns r"
        " join public.ecommerce_return_items i on i.return_id = r.id"
        " where r.order_id = any(:o) and i.resolution_code is not null",
        o=list(OD.values()),
    )
    assert {r["order_id"]: (r["code"], r["qty"]) for r in rows} == {
        OD["courier"]: ("GENERAL_RETURN", 2),
        OD["refund"]: ("REFUND", 2),
        OD["replace"]: ("FREE_REPLACEMENT", 2),
        OD["exchange"]: ("FREE_REPLACEMENT", 2),
    }
    left = await queue()
    assert set(OD.values()) & set(left) == {OD["open"]}
    waiting = left[OD["open"]]["report_answers"][0]
    assert (waiting["status"], waiting["resolution_label"]) == ("WAIT_FOR_REPORT", "General Return")

    # A later file: only the changed return is new information; an older one changes nothing back.
    newer = await _upload(client, team.exec, "FLIPKART", _returns("completed"))
    assert _counts(newer.json()) == (5, 0, 4, 1, 0, 0)
    older = await _upload(client, team.exec, "FLIPKART", _returns())
    assert _counts(older.json()) == (5, 0, 5, 0, 0, 0)
    assert OD["open"] not in await queue()

    answers = fetch_all(
        as_admin(db_conn),
        "select a.* from public.ecommerce_returns r"
        " cross join lateral rms_private.ecom_date_answers(r.entry_date) a"
        " where r.id = :i and a.product_id = :p",
        i=gate["courier"]["id"],
        p=model["id"],
    )[0]
    assert [answers[f"{k}_qty"] for k in ("refund", "replacement", "general", "open", "cn")] == [
        2,
        4,
        4,
        0,
        0,
    ]


@pytest.mark.parametrize("credited", [True, False])
async def test_the_setting_decides_the_credit_note(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    credited: bool,
) -> None:
    switch = (
        "update public.system_settings set value = cast(:v as jsonb)"
        " where key = 'ecommerce_general_return_cn'"
    )
    done = await _portal_return(client, storage, team, product, ("GENERAL_RETURN", 2), qty=2)
    if not credited:  # on by default (DEC-115)
        as_admin(db_conn).execute(text(switch), {"v": "false"})

    async def listed(state: str) -> list[str]:
        res = await client.get(
            f"{SETTLE}/refunds", params={"state": state}, headers=_h(team.accounts)
        )
        assert res.status_code == 200, res.text
        return [r["return_id"] for r in res.json()["rows"]]

    url = f"{SETTLE}/refunds/{done['id']}/credit-note"
    if not credited:
        assert done["id"] not in await listed("PENDING")
        res = await client.post(url, json=_cn(), headers=_h(team.accounts, _key()))
        assert res.status_code in (404, 409, 422), res.text
        with pytest.raises(DBAPIError, match="ECOM_"), db_conn.begin_nested():
            as_admin(db_conn).execute(
                text(
                    "insert into public.ecommerce_refund_credit_notes (return_id, cn_qty, cn_no,"
                    " cn_date, cn_value, created_by) values (:r, 2, 'X-1', current_date, 1, :u)"
                ),
                {"r": done["id"], "u": team.accounts_id},
            )
        return
    assert done["id"] in await listed("PENDING")
    await _verify(client, team, done)
    res = await client.post(url, json=_cn(), headers=_h(team.accounts, _key()))
    assert res.status_code == 200, res.text
    # Switched off later: the credit note already issued stays counted.
    as_admin(db_conn).execute(text(switch), {"v": "false"})
    qty = fetch_all(as_admin(db_conn), "select rms_private.ecom_refund_qty(:i) as n", i=done["id"])[
        0
    ]
    assert qty["n"] == 2


async def test_db_guards_of_the_report_records(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    await _upload(client, team.exec, "FLIPKART", _orders())
    await _upload(client, team.exec, "FLIPKART", _returns())

    def refused(sql: str, match: str, user: Any = None) -> None:
        with pytest.raises(DBAPIError, match=match), db_conn.begin_nested():
            if user:
                users.set_actor(user)
            as_admin(db_conn).execute(text(sql))

    for table in ("marketplace_order_items", "marketplace_return_items"):
        refused(f"delete from public.{table}", "ECOM_IMPORT_IMMUTABLE")  # noqa: S608
        refused(f"update public.{table} set sku = 'x'", "ECOM_FORBIDDEN", team.gate_id)  # noqa: S608
        refused(f"update public.{table} set item_ref = 'x'", "ECOM_IMPORT_IMMUTABLE", team.exec_id)  # noqa: S608
