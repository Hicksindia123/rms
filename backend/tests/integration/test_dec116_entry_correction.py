"""DEC-116: the Admin corrects a wrong E-Commerce gate entry. Every row is invented."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _upload
from tests.integration.test_dec106_match_products import LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    Team,
    _commit_checks,
    _payload,
    _portal_return,
    _submitted,
    _verify,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_flipkart_status import order, status_file
from tests.unit.test_flipkart_status import ret as sent_back

RIGHT = "OD977000000000000050"


def _body(ret: dict[str, Any], **over: Any) -> dict[str, Any]:
    return {
        "entry_date": ret["entry_date"],
        "platform_code": ret["platform_code"],
        "order_id": ret["order_id"],
        "items": [
            {
                "product_type_code": i["product_type_code"],
                "product_id": i["product_id"],
                "different_product_desc": i["different_product_desc"],
                "qty": i["qty"],
            }
            for i in ret["items"]
        ],
        "reason": "Typed wrongly at the gate",
        **over,
    }


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(super_admin=True, full_name="Admin"))


async def _correct(client: AsyncClient, token: str, ret: dict[str, Any], **over: Any) -> Response:  # noqa: F811
    return await client.post(
        f"/api/v1/ecommerce-returns/{ret['id']}/correct",
        json=_body(ret, **over),
        headers=_h(token, _key()),
    )


async def _waiting(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    item: dict[str, Any] | None,
    **over: Any,
) -> dict[str, Any]:
    payload = _payload(item, qc_routing_code="ISSUE_TO_CHECKING", **over)
    return dict(await _submitted(client, storage, team.gate, payload))


async def test_only_the_admin_corrects_and_the_history_keeps_both_values(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    ret = await _waiting(
        client, storage, team, product, platform_code="FLIPKART", order_id="406-9999999-9999999"
    )
    for token in (team.gate, team.exec, team.accounts, team.mgmt):
        assert (await _correct(client, token, ret, platform_code="AMAZON")).status_code == 403
    assert (await _correct(client, admin, ret)).json()["error"]["code"] == "ECOM_NOTHING_CHANGED"
    assert (await _correct(client, admin, ret, reason="  x  ")).status_code == 422
    tomorrow = (date.today() + timedelta(days=2)).isoformat()
    bad = await _correct(
        client, admin, ret, entry_date=tomorrow, platform_code="NOPE", order_id="a b"
    )
    assert set(bad.json()["error"]["details"]) == {"entry_date", "platform_code", "order_id"}

    yesterday = (date.fromisoformat(ret["entry_date"]) - timedelta(days=1)).isoformat()
    done = await _correct(client, admin, ret, platform_code="AMAZON", entry_date=yesterday)
    assert done.status_code == 200, done.text
    body = done.json()
    assert (body["platform_code"], body["entry_date"], body["status"]) == (
        "AMAZON",
        yesterday,
        "IN_CHECKING",
    )
    event = next(e for e in body["events"] if e["event_code"] == "ENTRY_CORRECTED")
    assert event["actor_name"] == "Admin"
    assert event["details"]["reason"] == "Typed wrongly at the gate"
    assert [c["field"] for c in event["details"]["changes"]] == ["Date", "Platform"]
    _commit_checks(as_admin(db_conn))


def _all_of(quality: str, qty: int) -> list[dict[str, Any]]:
    return [{"quality_code": quality, "qty": qty}]


async def test_products_are_added_changed_and_removed(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    ret = await _waiting(client, storage, team, product)
    ours = _body(ret)["items"][0]
    other = {
        "product_type_code": "DIFFERENT_PRODUCT",
        "product_id": None,
        "different_product_desc": "Stethoscope of another make",
        "qty": 1,
        "qualities": _all_of("OTHER_BRAND", 1),
    }

    def seen(res: Response) -> list[tuple[Any, int]]:
        assert res.status_code == 200, res.text
        assert res.json()["qty"] == sum(i["qty"] for i in res.json()["items"])
        _commit_checks(as_admin(db_conn))
        return [(i["product_id"], i["qty"]) for i in res.json()["items"]]

    both = await _correct(
        client,
        admin,
        ret,
        items=[{**ours, "qty": 5, "qualities": _all_of("GOOD", 5)}, other],
    )
    assert seen(both) == [(ours["product_id"], 5), (None, 1)]
    swapped = await _correct(
        client,
        admin,
        ret,
        items=[{**other, "qty": 2, "qualities": _all_of("OTHER_BRAND", 2)}],
    )
    assert seen(swapped) == [(None, 2)]
    ours["qualities"] = _all_of("GOOD", ours["qty"])
    assert seen(await _correct(client, admin, ret, items=[ours])) == [
        (ours["product_id"], ours["qty"])
    ]
    twice = await _correct(client, admin, ret, items=[ours, ours])
    assert twice.status_code == 422


async def test_an_order_item_is_still_recorded_once(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    first = await _waiting(client, storage, team, product, order_id="ONCE-1")
    second = await _waiting(client, storage, team, product, order_id="ONCE-2")
    res = await _correct(client, admin, second, order_id="once-1")
    assert res.status_code == 422 and first["return_no"] in res.text
    # DEC-119: unless the Admin confirms that it was another packet of that order; both entries can
    # be corrected afterwards without a new confirmation.
    third = await _waiting(client, storage, team, product, order_id="ONCE-3")
    packet = {**_body(third)["items"][0], "another_packet": True}
    res = await _correct(client, admin, third, order_id="ONCE-1", items=[packet])
    assert res.status_code == 200, res.text
    assert res.json()["items"][0]["another_packet"] is True
    for entry in (first, res.json()):
        ours = {**_body(entry)["items"][0], "qty": 7, "qualities": _all_of("GOOD", 7)}
        res = await _correct(client, admin, entry, items=[ours])
        assert res.status_code == 200, res.text
        assert res.json()["items"][0]["another_packet"] is (entry is not first)
        _commit_checks(as_admin(db_conn))
    # the database refuses it as well
    conn = as_admin(db_conn)
    admin_id = fetch_all(conn, "select id from public.profiles where full_name = 'Admin'")[0]["id"]
    with pytest.raises(DBAPIError, match="ECOM_ITEM_ALREADY_RECORDED"), conn.begin_nested():
        _as_user(conn, admin_id)
        _write_event(conn, second["id"], admin_id)
        conn.execute(
            text("update public.ecommerce_returns set order_id = 'ONCE-1' where id = :i"),
            {"i": second["id"]},
        )
        _commit_checks(conn)


async def test_a_wrong_answer_is_taken_back_and_the_reports_answer_again(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    orders = status_file(
        [order("9770000050", RIGHT, "2026-09-02", quantity="2", return_id="R:5550000088")], "Orders"
    )
    assert (await _upload(client, team.exec, "FLIPKART", orders)).status_code == 201
    await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))
    returns = status_file(
        [sent_back("5550000088", "9770000050", "2026-09-09", return_completion_date="12/09/2026")],
        "Returns",
    )
    assert (await _upload(client, team.exec, "FLIPKART", returns)).status_code == 201

    ret = await _portal_return(
        client,
        storage,
        team,
        model,
        ("FREE_REPLACEMENT", 2),
        qty=2,
        platform_code="FLIPKART",
        order_id=RIGHT + "0",
    )
    # only the date: the answer stays
    earlier = (date.fromisoformat(ret["entry_date"]) - timedelta(days=1)).isoformat()
    dated = (await _correct(client, admin, ret, entry_date=earlier)).json()
    assert dated["status"] == "PENDING_UNBOXING"
    assert dated["items"][0]["resolution_code"] == "FREE_REPLACEMENT"
    # the order id: the answer is removed, and the report of the right order answers
    fixed = await _correct(client, admin, dated, order_id=RIGHT)
    assert fixed.status_code == 200, fixed.text
    codes = [e["event_code"] for e in fixed.json()["events"]][-2:]
    assert codes == ["ENTRY_CORRECTED", "RESOLUTION_RECORDED"]
    assert fixed.json()["events"][-2]["details"]["answer_removed"] is True
    assert fixed.json()["items"][0]["resolution_code"] == "GENERAL_RETURN"
    _commit_checks(as_admin(db_conn))
    # the order without a report waits for a person
    lost = await _correct(client, admin, fixed.json(), order_id="OD977000000000000999")
    assert lost.json()["status"] == "IN_CHECKING"
    assert lost.json()["items"][0]["resolution_code"] is None
    assert lost.json()["resolved_at"] is None


async def test_nothing_is_corrected_once_accounts_or_the_void_came_first(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    admin: str,
) -> None:
    ret = await _portal_return(client, storage, team, product, ("REFUND", 2), qty=3)
    await _verify(client, team, ret)
    res = await _correct(client, admin, ret, platform_code="AMAZON", order_id="NEW-1")
    assert res.status_code == 409, res.text

    other = await _waiting(client, storage, team, product, order_id="VOID-1")
    url = f"/api/v1/ecommerce-returns/{other['id']}/void"
    await client.post(url, json={"reason": "wrong"}, headers=_h(admin, _key()))
    assert (await _correct(client, admin, other, order_id="VOID-2")).status_code == 409


def _as_user(conn: Connection, user_id: Any) -> None:
    conn.execute(text("select set_config('app.user_id', :u, true)"), {"u": str(user_id)})


def _write_event(conn: Connection, return_id: str, actor: Any, reason: str = "test") -> None:
    conn.execute(
        text(
            "insert into public.ecommerce_return_events (return_id, event_code, details, actor_id)"
            " values (:r, 'ENTRY_CORRECTED', jsonb_build_object('reason', cast(:t as text)), :a)"
        ),
        {"r": return_id, "t": reason, "a": actor},
    )


async def test_the_database_refuses_a_correction_without_reason_or_right(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    ret = await _waiting(client, storage, team, product)
    conn = as_admin(db_conn)
    admin_id = fetch_all(conn, "select id from public.profiles where full_name = 'Admin'")[0]["id"]
    changes = (
        "update public.ecommerce_returns set order_id = 'DB-1' where id = :i",
        "update public.ecommerce_return_items set qty = qty + 1 where return_id = :i",
        "delete from public.ecommerce_return_items where return_id = :i",
    )
    for sql in changes:
        for actor, reason in ((admin_id, None), (admin_id, " "), (team.exec_id, "good reason")):
            with pytest.raises(DBAPIError, match="IMMUTABLE"), conn.begin_nested():
                _as_user(conn, actor)
                if reason is not None:
                    _write_event(conn, ret["id"], actor, reason)
                conn.execute(text(sql), {"i": ret["id"]})
    # with right and reason, but the pieces no longer add up
    with pytest.raises(DBAPIError, match="ECOM_ITEMS_MISMATCH"), conn.begin_nested():
        _as_user(conn, admin_id)
        _write_event(conn, ret["id"], admin_id)
        conn.execute(
            text("update public.ecommerce_returns set qty = qty + 1 where id = :i"),
            {"i": ret["id"]},
        )
        _commit_checks(conn)


async def test_after_the_issue_only_platform_and_order_id_change(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    admin: str,
) -> None:
    day = date.today() - timedelta(days=1)
    ret = await _portal_return(
        client, storage, team, product, ("REFUND", 2), qty=2, entry_date=day.isoformat()
    )
    issued = await client.post(
        f"/api/v1/online-returns/days/{day}/slips", json={}, headers=_h(team.exec, _key())
    )
    assert issued.status_code in (200, 201), issued.text
    _commit_checks(as_admin(db_conn))
    before = (day - timedelta(days=1)).isoformat()
    more = [{**_body(ret)["items"][0], "qty": 5, "qualities": _all_of("GOOD", 5)}]
    for over in ({"items": more}, {"entry_date": before}, {"items": more, "order_id": "NEW-9"}):
        res = await _correct(client, admin, ret, **over)
        assert res.status_code == 409, res.text
    conn = as_admin(db_conn)
    admin_id = fetch_all(conn, "select id from public.profiles where full_name = 'Admin'")[0]["id"]
    for sql in (
        "update public.ecommerce_return_items set qty = 5, resolution_code = null,"
        " resolution_label = null, resolution_qty = null where return_id = :i",
        "update public.ecommerce_returns set entry_date = entry_date - 1 where id = :i",
    ):
        with pytest.raises(DBAPIError, match="are on carton slips"), conn.begin_nested():
            _as_user(conn, admin_id)
            _write_event(conn, ret["id"], admin_id)
            conn.execute(text(sql), {"i": ret["id"]})

    done = await _correct(client, admin, ret, order_id="NEW-9")
    assert done.status_code == 200, done.text
    assert (done.json()["order_id"], done.json()["status"]) == ("NEW-9", "IN_CHECKING")
    assert done.json()["handover"]["status"] == "HANDOVER"
    _commit_checks(as_admin(db_conn))
