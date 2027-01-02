"""DEC-117: a listing sold as a set with a free piece. Every row is invented."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _sheet, _upload
from tests.integration.test_dec106_match_products import CLEAR, LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    TICKETS,
    Team,
    _commit_checks,
    _payload,
    _submitted,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_flipkart_status import order, ret, status_file
from tests.unit.test_marketplace_adapters import fk, fk_return, flipkart_file

OD = "OD977000000000000010"
CHECK = "/api/v1/ecommerce-returns/entry-check"


@pytest.fixture
def gift(db_conn: Connection, model: dict[str, Any]) -> dict[str, Any]:  # noqa: F811
    """Another active product."""
    sql = "select id, code, name from public.products where is_active and id <> :i order by code"
    return dict(fetch_all(as_admin(db_conn), sql, i=model["id"])[0])


def _line(item: dict[str, Any], qty: int) -> dict[str, Any]:
    return {
        "product_type_code": "COMPANY_PRODUCT",
        "product_id": str(item["id"]),
        "qty": qty,
        "qualities": [{"quality_code": "GOOD", "qty": qty}],  # DEC-121
    }


async def _entry(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    *lines: dict[str, Any],
) -> dict[str, Any]:
    body = _payload(
        model, qc_routing_code="ISSUE_TO_CHECKING", platform_code="FLIPKART", order_id=OD
    )
    return dict(await _submitted(client, storage, team.gate, {**body, "items": list(lines)}))


async def _reports(client: AsyncClient, team: Team) -> None:  # noqa: F811
    """One order of two sets; both came back undelivered."""
    ids = {**CLEAR, "Order ID": OD, "Order Item ID": OD[2:]}
    sales = flipkart_file([fk(**ids), fk_return(**ids)])
    orders = [order(OD[2:], OD, "2026-09-01", quantity="2", return_id="R:5550000001")]
    back = [ret("5550000001", OD[2:], "2026-09-08", return_completion_date="12/09/2026")]
    for file in (sales, status_file(orders, "Orders"), status_file(back, "Returns")):
        assert (await _upload(client, team.exec, "FLIPKART", file)).status_code == 201
        await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))


def _make_set(conn: Connection, actor: Any, gift_id: Any) -> int:
    conn.execute(text("select set_config('app.user_id', :u, true)"), {"u": str(actor)})
    return conn.execute(
        text(
            "insert into public.marketplace_listing_free_items"
            " (marketplace, listing_id, sku, product_id)"
            " select marketplace, listing_id, sku, :g from public.marketplace_listing_map"
        ),
        {"g": gift_id},
    ).rowcount


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Admin"))


async def _problems(client: AsyncClient, admin: str) -> list[str]:  # noqa: F811
    res = await client.get(CHECK, headers=_h(admin))
    return [f["text"] for r in res.json()["problems"] for f in r["findings"] if r["order_id"] == OD]


async def test_the_free_piece_follows_the_main_product(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    gift: dict[str, Any],
    db_conn: Connection,
    admin: str,
) -> None:
    await _reports(client, team)
    entry = await _entry(client, storage, team, model, _line(model, 2), _line(gift, 2))
    check = f"{TICKETS}/portal-checks/from-reports"
    assert "the report shows" in (await _problems(client, admin))[0]
    res = await client.post(check, headers=_h(team.exec, _key()))
    assert res.json()["recorded"] == []  # without the set rule a person decides

    conn = as_admin(db_conn)
    assert _make_set(conn, team.accounts_id, gift["id"]) > 0
    assert await _problems(client, admin) == []
    res = await client.post(check, headers=_h(team.exec, _key()))
    assert [r["return_id"] for r in res.json()["recorded"]] == [entry["id"]], res.text

    sheet = await _sheet(client, team.accounts, entry["id"])
    assert sheet["blockers"] == [] and sheet["can_issue"]
    main, free = sheet["items"]
    assert main["resolution_label"] == free["resolution_label"] == "General Return"
    assert [ln["basis"] for ln in main["lines"]] == ["REFUND_ROW"]
    assert [(ln["basis"], ln["total_value"], ln["pieces"]) for ln in free["lines"]] == [
        ("FREE_ITEM", "0.00", 2)
    ]
    assert sheet["totals"]["total_value"] == main["lines"][0]["total_value"]

    url = f"{SETTLE}/refunds/{entry['id']}/credit-note"
    body = {
        "cn_no": "SET-1",
        "cn_date": date.today().isoformat(),
        "expected_total": sheet["totals"]["total_value"],
    }
    res = await client.post(url, json=body, headers=_h(team.accounts, _key()))
    assert res.status_code in (200, 201), res.text
    _commit_checks(as_admin(db_conn))
    lines = fetch_all(
        as_admin(db_conn),
        "select l.basis, l.total_value, l.reason from public.ecommerce_refund_cn_lines l"
        " join public.ecommerce_return_items i on i.id = l.item_id where i.return_id = :r"
        " order by i.line_no",
        r=entry["id"],
    )
    assert lines[1]["basis"] == "FREE_ITEM" and lines[1]["total_value"] == 0
    assert model["name"] in lines[1]["reason"] or "ZQX-777" in lines[1]["reason"]


async def test_too_many_free_pieces_or_the_gift_alone_wait_for_a_person(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    gift: dict[str, Any],
    db_conn: Connection,
    admin: str,
) -> None:
    await _reports(client, team)
    _make_set(as_admin(db_conn), team.accounts_id, gift["id"])
    entry = await _entry(client, storage, team, model, _line(model, 2), _line(gift, 3))
    assert "the set holds 2" in (await _problems(client, admin))[0]
    check = f"{TICKETS}/portal-checks/from-reports"
    res = await client.post(check, headers=_h(team.exec, _key()))
    assert res.json()["recorded"] == []
    # one of the three is corrected away: the main product is missing now
    fixed = await client.post(
        f"/api/v1/ecommerce-returns/{entry['id']}/correct",
        json={
            "entry_date": entry["entry_date"],
            "platform_code": "FLIPKART",
            "order_id": OD,
            "items": [_line(gift, 1)],
            "reason": "only the gift came",
        },
        headers=_h(admin, _key()),
    )
    assert fixed.json()["status"] == "IN_CHECKING", fixed.text
    assert "the report shows" in (await _problems(client, admin))[0]


async def test_the_database_guards_sets_and_free_lines(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    gift: dict[str, Any],
    db_conn: Connection,
) -> None:
    await _reports(client, team)
    conn = as_admin(db_conn)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), conn.begin_nested():
        _make_set(conn, team.exec_id, gift["id"])
    # a free line of a product that is no gift: the main product itself for nothing
    _make_set(conn, team.accounts_id, gift["id"])
    entry = await _entry(client, storage, team, model, _line(model, 2), _line(gift, 2))
    await client.post(f"{TICKETS}/portal-checks/from-reports", headers=_h(team.exec, _key()))
    main, free = (i["id"] for i in entry["items"])
    conn = as_admin(db_conn)
    issue = text(
        "select rms_private.issue_ecom_refund_cn(:r, 'FREE-1', current_date, null, 0,"
        " jsonb_build_array("
        " jsonb_build_object('item_id', cast(:m as text), 'pieces', 2, 'free', true),"
        " jsonb_build_object('item_id', cast(:f as text), 'pieces', 2, 'free', true)))"
    )
    with pytest.raises(DBAPIError, match="ECOM_CN_WRONG_ITEM"), conn.begin_nested():
        conn.execute(
            text("select set_config('app.user_id', :u, true)"), {"u": str(team.accounts_id)}
        )
        conn.execute(issue, {"r": entry["id"], "m": main, "f": free})
