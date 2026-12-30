"""DEC-104: marketplace import (new / duplicate / changed / locked / failed rows) and the refund
credit note prepared from it. Database rolled back per test; every row is invented."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from app.modules.ecommerce_returns import repository as returns_repo
from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_ecommerce_returns import (
    _h,
    _item,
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
from tests.unit.test_marketplace_adapters import (
    F_TAXABLE,
    amazon_file,
    az,
    az_refund,
    fk,
    fk_return,
    flipkart_file,
)

IMPORTS = "/api/v1/marketplace-imports"


async def _upload(
    client: AsyncClient,  # noqa: F811
    token: str,
    marketplace: str,
    content: bytes,
    idem: str | None = None,
    name: str = "report.xlsx",
) -> Any:
    return await client.post(
        f"{IMPORTS}/{marketplace}",
        params={"file_name": name},
        content=content,
        headers={**_h(token, idem or _key()), "Content-Type": "application/octet-stream"},
    )


def _counts(batch: dict[str, Any]) -> tuple[int, ...]:
    return tuple(
        batch[f"rows_{k}"] for k in ("total", "new", "duplicate", "updated", "locked", "failed")
    )


async def _sheet(client: AsyncClient, token: str, return_id: str) -> dict[str, Any]:  # noqa: F811
    res = await client.get(f"{SETTLE}/refunds/{return_id}", headers=_h(token))
    assert res.status_code == 200, res.text
    return dict(res.json())


async def _confirm(
    client: AsyncClient,  # noqa: F811
    token: str,
    return_id: str,
    row_id: str,
    product_id: Any,
    pieces: int = 1,
) -> dict[str, Any]:
    res = await client.put(
        f"{SETTLE}/refunds/{return_id}/rows/{row_id}/listing",
        json={"product_id": str(product_id), "pieces_per_unit": pieces},
        headers=_h(token, _key()),
    )
    assert res.status_code == 200, res.text
    return dict(res.json())


def _cn(total: str, cn_no: str = "ECN-104-1", **over: Any) -> dict[str, Any]:
    return {"cn_no": cn_no, "cn_date": date.today().isoformat(), "expected_total": total, **over}


async def test_import_new_duplicate_changed_and_failed_rows(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
) -> None:
    second = fk(**{"Order Item ID": "2"})
    first = flipkart_file([fk(), second, fk(**{"Order Item ID": "3", "Item Quantity": "x"})])
    idem = _key()
    res = await _upload(client, team.exec, "FLIPKART", first, idem)
    assert res.status_code == 201, res.text
    batch = res.json()
    assert _counts(batch) == (3, 2, 0, 0, 0, 1)
    assert batch["uploaded_by_name"] == "Ecom Executive"
    again = await _upload(client, team.exec, "FLIPKART", first, idem)  # double submission
    assert again.json()["id"] == batch["id"]
    # The same file later, plus one new row and one corrected by the marketplace.
    res = await _upload(
        client,
        team.exec,
        "FLIPKART",
        flipkart_file([fk(), {**second, F_TAXABLE: "100.0", "IGST Amount": "12.0"}, fk_return()]),
    )
    assert _counts(res.json()) == (3, 1, 1, 1, 0, 0)
    old = fetch_all(
        as_admin(db_conn),
        "select h.snapshot->>'taxable_value' as was, t.taxable_value as now, t.version"
        " from public.marketplace_transaction_history h"
        " join public.marketplace_transactions t on t.id = h.transaction_id",
    )
    assert [(o["was"], str(o["now"]), o["version"]) for o in old] == [("200.00", "100.00", 2)]

    listed = (await client.get(IMPORTS, headers=_h(team.exec))).json()
    assert listed["can_import"] is True and len(listed["batches"]) == 2
    issues = (await client.get(f"{IMPORTS}/{batch['id']}/issues", headers=_h(team.exec))).json()
    assert [(i["kind"], i["source_row"]) for i in issues["issues"]] == [("FAILED", 4)]


async def test_amazon_file_saved_by_excel_and_the_original_are_the_same_records(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
) -> None:
    """DEC-118: rewritten dates are read; the original file later changes nothing."""
    dates = {"Order Date": "2026-10-13 09:15:20", "Invoice Date": "2026-10-14 10:00:07"}
    excel = {
        "Order Date": "13/10/26 09:15",
        "Invoice Date": "14/10/26 10:00",
        "Invoice Amount": "210.0",
    }
    res = await _upload(client, team.exec, "AMAZON", amazon_file([az(**excel)]))
    assert res.status_code == 201, res.text
    assert _counts(res.json()) == (1, 1, 0, 0, 0, 0)
    assert res.json()["first_event"] == "2026-10-14"
    res = await _upload(client, team.exec, "AMAZON", amazon_file([az(**dates)]))
    assert _counts(res.json()) == (1, 0, 1, 0, 0, 0)
    # A real change is still a change.
    res = await _upload(client, team.exec, "AMAZON", amazon_file([az(**excel, Sku="DMT-103")]))
    assert _counts(res.json()) == (1, 0, 0, 1, 0, 0)


async def test_import_refusals_and_permissions(
    client: AsyncClient,  # noqa: F811
    team: Team,  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    res = await _upload(client, team.exec, "FLIPKART", amazon_file([az()]))
    assert res.status_code == 422 and res.json()["error"]["code"] == "IMPORT_FILE_INVALID"
    assert (await _upload(client, team.exec, "AMAZON", b"")).status_code == 422
    assert (await _upload(client, team.exec, "MEESHO", b"x")).status_code == 422
    for token in (team.accounts, team.mgmt, team.ri, team.gate):
        assert (await _upload(client, token, "AMAZON", amazon_file([az()]))).status_code == 403
    # Accounts may look, the store may not; the executive never sees the CN values.
    assert (await client.get(IMPORTS, headers=_h(team.accounts))).json()["can_import"] is False
    assert (await client.get(IMPORTS, headers=_h(team.ri))).status_code == 403
    assert (await client.get(f"{SETTLE}/refunds", headers=_h(team.exec))).status_code == 403
    # The calculation is for who issues or oversees the CN, not for every reader of the list.
    verifier = make_token(users.create(roles=["INWARD_VERIFIER"], full_name="Verifier"))
    sheet = f"{SETTLE}/refunds/{uuid.uuid4()}"
    for token, status in ((verifier, 403), (team.accounts, 404), (team.mgmt, 404)):
        res = await client.get(sheet, headers=_h(token))
        assert res.status_code == status, res.text
    users.set_actor(team.accounts_id)
    with pytest.raises(DBAPIError, match="ECOM_FORBIDDEN"), db_conn.begin_nested():
        as_admin(db_conn).execute(
            text(
                "insert into public.marketplace_import_batches (marketplace, report_kind,"
                " file_name, file_sha256, rows_total, rows_new, rows_duplicate, rows_updated,"
                " rows_locked, rows_failed) values ('AMAZON', 'AMAZON_MTR_B2C', 'x',"
                " repeat('a', 64), 0, 0, 0, 0, 0, 0)"
            )
        )
    users.set_actor(None)


async def test_refund_to_credit_note_and_next_order_matches_by_itself(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    order = "404-1111111-1111111"
    ret = await _portal_return(client, storage, team, product, ("REFUND", 1), order_id=order)
    rid = ret["id"]
    sheet = await _sheet(client, team.accounts, rid)
    assert [i["match_status"] for i in sheet["items"]] == ["ORDER_NOT_FOUND"]

    await _upload(client, team.exec, "AMAZON", amazon_file([az()]))
    sheet = await _sheet(client, team.accounts, rid)
    assert [i["match_status"] for i in sheet["items"]] == ["ITEM_NOT_MATCHED"]
    # Accounts confirms once what the listing is; the refund itself is not reported yet.
    sheet = await _confirm(client, team.accounts, rid, sheet["rows"][0]["id"], product["id"])
    assert [i["match_status"] for i in sheet["items"]] == ["REFUND_PENDING"]
    assert sheet["totals"] is None and sheet["can_issue"] is False

    await _upload(client, team.exec, "AMAZON", amazon_file([az(), az_refund()]))
    seen = (await client.get(f"{IMPORTS}/return-matches", headers=_h(team.exec))).json()["rows"]
    mine = next(r for r in seen if r["return_id"] == rid)
    assert mine["match_status"] == "MATCHED" and not any("value" in k for k in mine)
    sheet = await _sheet(client, team.accounts, rid)
    assert sheet["totals"] == {
        "taxable_value": "200.00",
        "cgst_amount": "5.00",
        "sgst_amount": "5.00",
        "igst_amount": "0.00",
        "total_value": "210.00",
    }
    url = f"{SETTLE}/refunds/{rid}/credit-note"
    assert (await _sheet(client, team.mgmt, rid))["can_issue"] is False
    assert (
        await client.post(url, json=_cn("210.00"), headers=_h(team.mgmt, _key()))
    ).status_code == 403
    res = await client.post(url, json=_cn("209.00"), headers=_h(team.accounts, _key()))
    assert res.json()["error"]["code"] == "ECOM_CN_VALUE_CHANGED"
    late = (date.today() + timedelta(days=1)).isoformat()
    res = await client.post(
        url, json=_cn("210.00", cn_date=late), headers=_h(team.accounts, _key())
    )
    assert res.json()["error"]["code"] == "ECOM_CN_INVALID"
    idem = _key()
    res = await client.post(url, json=_cn("210.00"), headers=_h(team.accounts, idem))
    assert res.status_code == 200, res.text
    assert res.json()["credit_note"]["cn_value"] == "210.00"
    # A repeated click returns the same result; a second CN is refused.
    assert (await client.post(url, json=_cn("210.00"), headers=_h(team.accounts, idem))).json()[
        "credit_note"
    ]["cn_no"] == "ECN-104-1"
    res = await client.post(url, json=_cn("210.00", "OTHER"), headers=_h(team.accounts, _key()))
    assert res.json()["error"]["code"] == "ECOM_CN_ISSUED"

    # Amazon corrects the refund afterwards: the record behind the CN stays as it was.
    res = await _upload(
        client,
        team.exec,
        "AMAZON",
        amazon_file([az_refund(**{"Tax Exclusive Gross": "-100", "Total Tax Amount": "-5"})]),
    )
    assert _counts(res.json()) == (1, 0, 0, 0, 1, 0)
    sheet = await _sheet(client, team.accounts, rid)
    assert sheet["items"][0]["lines"][0]["total_value"] == "210.00"
    assert sheet["items"][0]["match_status"] == "ISSUED"
    for sql in (
        "update public.marketplace_transactions set qty = 9 where event_type = 'REFUND'",
        "delete from public.marketplace_transactions",
        "update public.ecommerce_refund_cn_lines set pieces = 9",
    ):
        with pytest.raises(DBAPIError, match="ECOM_IMPORT"), db_conn.begin_nested():
            as_admin(db_conn).execute(text(sql))

    # The next order of the same listing needs no confirmation.
    other = {"Order Id": "404-2222222-2222222", "Credit Note No": "C-9"}
    await _upload(client, team.exec, "AMAZON", amazon_file([az_refund(**other)]))
    nxt = await _portal_return(
        client, storage, team, product, ("REFUND", 1), order_id=other["Order Id"]
    )
    sheet = await _sheet(client, team.accounts, nxt["id"])
    assert sheet["items"][0]["match_status"] == "MATCHED" and sheet["can_issue"] is True
    # DEC-22: one CN number for one credit note.
    res = await client.post(
        f"{SETTLE}/refunds/{nxt['id']}/credit-note",
        json=_cn("210.00", " ecn-104-1 "),
        headers=_h(team.accounts, _key()),
    )
    assert res.status_code == 422 and "already used" in res.text
    rows = (
        await client.get(
            f"{SETTLE}/refunds",
            params={"state": "ALL", "platform": "AMAZON", "q": "2222222"},
            headers=_h(team.accounts),
        )
    ).json()["rows"]
    assert [r["return_id"] for r in rows] == [nxt["id"]]

    # Management overview: both orders, no Challan for either; nobody else sees the values.
    url = "/api/v1/cn-overview"
    everything = (await client.get(url, headers=_h(team.mgmt))).json()
    assert everything["counts"]["rows"] >= 2
    view = (
        await client.get(url, params={"channel": "ECOMMERCE", "q": "404-"}, headers=_h(team.mgmt))
    ).json()
    assert [
        (r["party_or_order"], r["cn_status"], r["match_status"], r["challan_status"])
        for r in view["rows"]
    ] == [
        (other["Order Id"], "PENDING", "MATCHED", "NOT_REQUIRED"),
        (order, "ISSUED", "ISSUED", "NOT_REQUIRED"),
    ]
    assert (view["counts"]["ecom_cn_issued"], view["counts"]["ecom_cn_value"]) == (1, "210.00")
    for token in (team.exec, team.accounts, team.ri):
        assert (await client.get(url, headers=_h(token))).status_code == 403


async def test_multi_product_partial_and_ambiguous_refunds(
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    # The last part credits the same item from two returns, as entered before DEC-105.
    monkeypatch.setattr(returns_repo, "recorded_items", lambda *_: [])
    as_admin(db_conn).execute(
        text("alter table public.ecommerce_returns disable trigger ecommerce_returns_item_once")
    )
    other = fetch_all(
        as_admin(db_conn),
        "select id from public.products where is_active and id <> :p order by code desc limit 1",
        p=product["id"],
    )[0]
    order = "OD111111111111111111"
    b = {"Order Item ID": "22", "FSN": "FSNB", "SKU": "SKU:B"}
    await _upload(
        client,
        team.exec,
        "FLIPKART",
        flipkart_file(
            [
                fk(),
                fk(**b),
                fk_return(),  # product A: 2 units
                fk_return(**b, **{"Buyer Invoice ID": "RET2"}),  # product B: 2 units
                fk_return(**b, **{"Buyer Invoice ID": "RET3"}),
            ]
        ),
    )
    ret = await _portal_return(
        client,
        storage,
        team,
        product,
        ("REFUND", 1),
        platform_code="FLIPKART",
        order_id=order,
        items=[_item(product, qty=1), _item({"id": other["id"]}, qty=1)],
    )
    rid = ret["id"]
    sheet = await _sheet(client, team.accounts, rid)
    assert [i["match_status"] for i in sheet["items"]] == ["ITEM_NOT_MATCHED"] * 2
    row = {(r["event_type"], r["marketplace_cn_no"]): r["id"] for r in sheet["rows"]}
    await _confirm(client, team.accounts, rid, row[("REFUND", "RET1")], product["id"])
    sheet = await _confirm(client, team.accounts, rid, row[("REFUND", "RET2")], other["id"])
    # A: Flipkart refunded 2, the return says 1. B: two refunds. Neither is chosen by RMS.
    assert [i["match_status"] for i in sheet["items"]] == ["QTY_DIFFERS", "AMBIGUOUS"]
    assert sheet["totals"] is None and len(sheet["blockers"]) == 2

    async def choose(line: int, **body: Any) -> Any:
        return await client.put(
            f"{SETTLE}/refunds/{rid}/items/{sheet['items'][line]['item_id']}/match",
            json=body,
            headers=_h(team.accounts, _key()),
        )

    a_refund, b_refund = row[("REFUND", "RET1")], row[("REFUND", "RET3")]
    assert (await choose(0, transaction_ids=[a_refund])).status_code == 422  # reason missing
    assert (await choose(0, transaction_ids=[str(uuid.uuid4())], reason="guess")).status_code == 422
    assert (
        await choose(0, transaction_ids=[a_refund], reason="1 of 2 came back")
    ).status_code == 200
    res = await choose(1, transaction_ids=[b_refund], reason="Second refund is this one")
    assert res.status_code == 200, res.text
    sheet = res.json()
    # Half of each 2-piece refund: 2 x (100.00 + 12.00).
    assert sheet["totals"]["total_value"] == "224.00" and sheet["can_issue"] is True
    res = await client.post(
        f"{SETTLE}/refunds/{rid}/credit-note",
        json=_cn("224.00"),
        headers=_h(team.accounts, _key()),
    )
    assert res.status_code == 200, res.text

    # A second return of the same order gets the rest, and only the rest. The same item twice is
    # refused since DEC-105; this is an entry made before that rule (see the start of the test).
    second = await _portal_return(
        client,
        storage,
        team,
        product,
        ("REFUND", 1),
        platform_code="FLIPKART",
        order_id=order,
    )
    sheet = await _sheet(client, team.accounts, second["id"])
    assert sheet["items"][0]["match_status"] == "MATCHED"
    assert sheet["totals"]["total_value"] == "112.00"


async def test_two_packets_of_one_item_share_one_refund(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    """DEC-119: the report refunds two pieces at once, the gate received them in two packets."""
    order = "404-1111111-1111111"
    await _upload(client, team.exec, "AMAZON", amazon_file([az_refund(Quantity="2")]))
    first = await _portal_return(
        client, storage, team, product, ("REFUND", 1), qty=1, order_id=order
    )
    sheet = await _sheet(client, team.accounts, first["id"])
    await _confirm(client, team.accounts, first["id"], sheet["rows"][0]["id"], product["id"])
    sheet = await _sheet(client, team.accounts, first["id"])
    assert sheet["items"][0]["match_status"] == "QTY_DIFFERS"  # the other piece is not here yet

    second = await _portal_return(
        client, storage, team, product, ("REFUND", 1), qty=1, order_id=order, another_packet=True
    )
    for n, ret in enumerate((first, second), start=1):
        sheet = await _sheet(client, team.accounts, ret["id"])
        assert sheet["items"][0]["match_status"] == "MATCHED"
        assert sheet["totals"]["total_value"] == "105.00"
        res = await client.post(
            f"{SETTLE}/refunds/{ret['id']}/credit-note",
            json=_cn("105.00", f"ECN-119-{n}"),
            headers=_h(team.accounts, _key()),
        )
        assert res.status_code in (200, 201), res.text

    # A third packet finds nothing left to credit.
    third = await _portal_return(
        client, storage, team, product, ("REFUND", 1), qty=1, order_id=order, another_packet=True
    )
    sheet = await _sheet(client, team.accounts, third["id"])
    assert sheet["items"][0]["match_status"] == "REFUND_PENDING"
    assert sheet["totals"] is None


async def test_locked_function_refuses_what_the_service_refuses(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    product: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
) -> None:
    order = "404-1111111-1111111"
    await _upload(
        client,
        team.exec,
        "AMAZON",
        amazon_file([az_refund(), az_refund(**{"Order Id": "404-9999999-9999999"})]),
    )
    ret = await _portal_return(client, storage, team, product, ("REFUND", 1), order_id=order)
    admin = as_admin(db_conn)
    ids = {
        r["order_id"]: str(r["id"])
        for r in fetch_all(admin, "select order_id, id from public.marketplace_transactions")
    }
    item = ret["items"][0]["id"]
    sql = text(
        "select rms_private.issue_ecom_refund_cn(:r, 'DB-1', current_date, null, :t,"
        " jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('item_id', cast(:i as text),"
        " 'transaction_id', cast(:x as text), 'pieces', cast(:p as int)))))"
    )

    def attempt(match: str, tx: str | None, pieces: int = 1, total: str = "210") -> None:
        with pytest.raises(DBAPIError, match=match), db_conn.begin_nested():
            db_conn.execute(sql, {"r": ret["id"], "t": total, "i": item, "x": tx, "p": pieces})

    users.set_actor(team.exec_id)
    attempt("ECOM_FORBIDDEN", ids[order])
    users.set_actor(team.accounts_id)
    attempt("ECOM_CN_INCOMPLETE", None)  # a manual value without its reason
    attempt("ECOM_CN_INCOMPLETE", ids[order], pieces=2)  # more than the refunded quantity
    attempt("ECOM_CN_WRONG_ORDER", ids["404-9999999-9999999"])
    attempt("ECOM_CN_WRONG_ITEM", ids[order])  # listing not confirmed
    admin.execute(
        text(
            "insert into public.marketplace_listing_map (marketplace, listing_id, sku, product_id)"
            " values ('AMAZON', 'B0TEST0001', 'DMT-102', :p)"
        ),
        {"p": product["id"]},
    )
    attempt("ECOM_CN_VALUE_CHANGED", ids[order], total="500")
    # The API role has no direct way to write a credit note.
    with pytest.raises(DBAPIError, match="permission denied"), db_conn.begin_nested():
        db_conn.execute(text("set local role rms_api"))
        db_conn.execute(text("insert into public.ecommerce_refund_credit_notes default values"))
    as_admin(db_conn)
    users.set_actor(None)
