"""DEC-106: Match Products. Clear listings are matched by the system, the rest by a person.
Database rolled back per test; every row is invented."""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _sheet, _upload
from tests.integration.test_ecommerce_returns import (
    _h,
    _key,
    client,  # noqa: F401 - fixture
    product,  # noqa: F401 - fixture
    storage,  # noqa: F401 - fixture
)
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    Team,
    _portal_return,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_marketplace_adapters import fk, fk_return, flipkart_file

LISTINGS = f"{SETTLE}/listings"
CLEAR = {"SKU": "SKU:zqx 777_spy", "Product Title/Description": "Hicks Test Device"}
VAGUE = {"Order Item ID": "9", "FSN": "FSNVAGUE", "SKU": "SKU:BLUE", "Order ID": "OD9"}


@pytest.fixture
def model(db_conn: Connection, product: dict[str, Any]) -> dict[str, Any]:  # noqa: F811
    """The test product carries a model number no other product has."""
    as_admin(db_conn).execute(
        text("update public.products set name = 'ZQX-777 TEST DEVICE' where id = :i"),
        {"i": product["id"]},
    )
    return product


async def _rows(client: AsyncClient, token: str) -> dict[str, dict[str, Any]]:  # noqa: F811
    res = await client.get(LISTINGS, headers=_h(token))
    assert res.status_code == 200, res.text
    return {r["sku"]: r for r in res.json()["rows"]}


async def test_the_button_matches_clear_listings_and_later_refunds_follow(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],
    db_conn: Connection,
) -> None:
    await _upload(
        client,
        team.exec,
        "FLIPKART",
        flipkart_file([fk(**CLEAR), fk_return(**CLEAR), fk(**VAGUE)]),
    )
    ret = await _portal_return(
        client,
        storage,
        team,
        model,
        ("REFUND", 2),
        qty=2,
        platform_code="FLIPKART",
        order_id="OD111111111111111111",
    )
    before = await _rows(client, team.accounts)
    assert before["zqx 777_spy"]["system_can_match"] is True
    assert before["zqx 777_spy"]["product_id"] is None  # nothing is stored by looking
    assert before["BLUE"]["system_can_match"] is False
    assert (await _sheet(client, team.accounts, ret["id"]))["items"][0][
        "match_status"
    ] == "ITEM_NOT_MATCHED"

    idem = _key()
    res = await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, idem))
    assert res.status_code == 200, res.text
    assert res.json()["matched_now"] == 1
    again = await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, idem))
    assert again.json()["matched_now"] == 1  # double click: the first answer
    rows = await _rows(client, team.accounts)
    assert rows["zqx 777_spy"]["product_id"] == str(model["id"])
    assert rows["zqx 777_spy"]["matched_by_system"] is True
    assert rows["zqx 777_spy"]["match_reason"] == "Same model number: ZQX-777"
    assert rows["BLUE"]["product_id"] is None

    sheet = await _sheet(client, team.accounts, ret["id"])
    assert sheet["items"][0]["match_status"] == "MATCHED" and sheet["can_issue"] is True


async def test_a_persons_match_wins(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],
    db_conn: Connection,
    users: UserFactory,
) -> None:
    await _upload(client, team.exec, "FLIPKART", flipkart_file([fk(**CLEAR), fk(**VAGUE)]))
    other = fetch_all(
        as_admin(db_conn),
        "select id from public.products where is_active and id <> :p order by code limit 1",
        p=model["id"],
    )[0]["id"]
    row = (await _rows(client, team.accounts))["zqx 777_spy"]
    body = {k: row[k] for k in ("marketplace", "listing_id", "sku")} | {
        "product_id": str(other),
        "pieces_per_unit": 3,
    }
    res = await client.put(LISTINGS, json=body, headers=_h(team.accounts, _key()))
    assert res.status_code == 200, res.text
    res = await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))
    assert res.json()["matched_now"] == 0
    row = (await _rows(client, team.accounts))["zqx 777_spy"]
    assert (row["product_id"], row["pieces_per_unit"], row["matched_by_system"]) == (
        str(other),
        3,
        False,
    )
    users.set_actor(team.accounts_id)
    with pytest.raises(DBAPIError, match="ECOM_LISTING_MATCHED"), db_conn.begin_nested():
        as_admin(db_conn).execute(
            text(
                "update public.marketplace_listing_map set matched_by_system = true,"
                " match_reason = 'x', product_id = :p"
            ),
            {"p": model["id"]},
        )
    users.set_actor(None)

    missing = {**body, "listing_id": "NOPE"}
    res = await client.put(LISTINGS, json=missing, headers=_h(team.accounts, _key()))
    assert res.json()["error"]["code"] == "LISTING_NOT_FOUND"


async def test_only_accounts_matches(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],
    db_conn: Connection,
    users: UserFactory,
) -> None:
    await _upload(client, team.exec, "FLIPKART", flipkart_file([fk(**CLEAR)]))
    for token in (team.exec, team.mgmt, team.ri, team.gate):
        res = await client.post(f"{LISTINGS}/auto-match", headers=_h(token, _key()))
        assert res.status_code == 403
    assert (await client.get(LISTINGS, headers=_h(team.gate))).status_code == 403
    assert (await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts))).status_code in (
        400,
        422,
    )
    users.set_actor(team.exec_id)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), db_conn.begin_nested():
        as_admin(db_conn).execute(
            text(
                "insert into public.marketplace_listing_map (marketplace, listing_id, sku,"
                " product_id) values ('FLIPKART', 'L', 'S', :p)"
            ),
            {"p": model["id"]},
        )
    users.set_actor(None)


async def test_a_broken_setting_is_reported(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
) -> None:
    await _upload(client, team.exec, "FLIPKART", flipkart_file([fk(**CLEAR)]))
    for value in ('{"aliases": 5}', '{"aliases": {}, "min_returns": 1}'):
        as_admin(db_conn).execute(
            text(
                "update public.system_settings set value = cast(:v as jsonb)"
                " where key = 'marketplace.listing_match'"
            ),
            {"v": value},
        )
        res = await client.get(LISTINGS, headers=_h(team.accounts))
        assert res.status_code == 409 and res.json()["error"]["code"] == "SETTING_INVALID"


SHEET = f"{LISTINGS}/sheet"


async def test_mapping_sheet_preview_then_save(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],
    db_conn: Connection,
) -> None:
    """DEC-107: reading saves nothing; saving takes the confirmed rows, never an existing match."""
    await _upload(client, team.exec, "FLIPKART", flipkart_file([fk(**CLEAR), fk(**VAGUE)]))
    sheet = (
        "Matched SKU's,Flipkart's SKU\n"
        + 'Zqx 777 Test Device,"""""""Hicks Test Device"""""""\n' * 3
        + "NO SUCH PRODUCT,blue\nZQX-777 TEST DEVICE,Never imported\n"
    ).encode()
    res = await client.post(SHEET, content=sheet, headers=_h(team.accounts))
    assert res.status_code == 200, res.text
    seen = res.json()
    assert (seen["rows_read"], seen["already_matched"]) == (5, 0)
    assert [(r["sku"], r["product_id"]) for r in seen["new"]] == [("zqx 777_spy", str(model["id"]))]
    assert [r["sku"] for r in seen["problems"]] == ["BLUE"]
    assert seen["new"][0]["other_suggestion"] is None
    assert seen["not_imported"] == ["Never imported"]
    assert (await _rows(client, team.accounts))["zqx 777_spy"]["product_id"] is None

    fields = ("marketplace", "listing_id", "sku", "product_id", "pieces_per_unit", "sheet_name")
    body = {"rows": [{k: r[k] for k in fields} for r in seen["new"]]}
    idem = _key()
    for _ in range(2):  # double click
        res = await client.post(f"{SHEET}/save", json=body, headers=_h(team.accounts, idem))
        assert res.status_code == 200, res.text
        assert res.json()["matched_now"] == 1
    row = (await _rows(client, team.accounts))["zqx 777_spy"]
    assert row["matched_by_system"] is False
    assert row["match_reason"] == "Mapping sheet: Zqx 777 Test Device"

    other = fetch_all(
        as_admin(db_conn),
        "select id from public.products where is_active and id <> :p order by code limit 1",
        p=model["id"],
    )[0]["id"]
    body["rows"][0]["product_id"] = str(other)
    res = await client.post(f"{SHEET}/save", json=body, headers=_h(team.accounts, _key()))
    assert res.json()["matched_now"] == 0
    assert (await _rows(client, team.accounts))["zqx 777_spy"]["product_id"] == str(model["id"])
    again = (await client.post(SHEET, content=sheet, headers=_h(team.accounts))).json()
    assert again["new"] == [] and again["already_matched"] == 1

    body["rows"][0]["listing_id"] = "NOPE"
    res = await client.post(f"{SHEET}/save", json=body, headers=_h(team.accounts, _key()))
    assert res.json()["error"]["code"] == "LISTING_NOT_FOUND"


async def test_mapping_sheet_refusals(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
) -> None:
    good = b"Matched SKU's,Flipkart's SKU\nA,B\n"
    for token in (team.exec, team.mgmt, team.gate):
        assert (await client.post(SHEET, content=good, headers=_h(token))).status_code == 403
        res = await client.post(f"{SHEET}/save", json={"rows": []}, headers=_h(token, _key()))
        assert res.status_code == 403
    res = await client.post(SHEET, content=b"x,y\n1,2\n", headers=_h(team.accounts))
    assert res.status_code == 422 and res.json()["error"]["code"] == "MAPPING_SHEET_INVALID"
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = '[1]' where key = 'marketplace.sheet_names'"
        )
    )
    res = await client.post(SHEET, content=good, headers=_h(team.accounts))
    assert res.json()["error"]["code"] == "SETTING_INVALID"


async def test_mapping_sheet_marks_a_doubtful_row(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],
    db_conn: Connection,
) -> None:
    """The listing carries the model number of another product than the sheet names."""
    await _upload(client, team.exec, "FLIPKART", flipkart_file([fk(**CLEAR)]))
    other = fetch_all(
        as_admin(db_conn),
        "select code, name from public.products where is_active and id <> :p"
        " and name in (select name from public.products group by name having count(*) = 1)"
        " and code !~ ',' and name !~ '[,\"]' order by code limit 1",
        p=model["id"],
    )[0]
    for head, value, doubt in (
        ("Product", other["name"], True),
        ("RMS item code", other["code"], False),  # a code is a decision
    ):
        sheet = f"{head},SKU\n{value},zqx 777_spy\n".encode()
        res = await client.post(SHEET, content=sheet, headers=_h(team.accounts))
        row = res.json()["new"][0]
        assert (row["other_suggestion"] is not None) is doubt, res.text
