"""DEC-115: the credit notes of one date on one list, all or none. Every row is invented."""

from __future__ import annotations

from datetime import date
from typing import Any

from httpx import AsyncClient
from sqlalchemy import Connection

from tests.integration.conftest import as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _sheet, _upload
from tests.integration.test_dec106_match_products import CLEAR, LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    Team,
    _portal_return,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_marketplace_adapters import fk, fk_return, flipkart_file

URL = f"{SETTLE}/cn-list"
OD = [f"OD97700000000000{n}000" for n in (1, 2, 3)]


async def test_the_list_issues_all_credit_notes_or_none(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
) -> None:
    rows = []
    for n, order in enumerate(OD[:2]):  # the third order is not in the report yet
        ids = {**CLEAR, "Order ID": order, "Order Item ID": f"77{n}"}
        rows += [
            fk(**{**ids, "Buyer Invoice ID": f"INV{n}"}),
            fk_return(**{**ids, "Buyer Invoice ID": f"RET{n}"}),
        ]
    assert (await _upload(client, team.exec, "FLIPKART", flipkart_file(rows))).status_code == 201
    await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))
    rets = [
        await _portal_return(
            client, storage, team, model, (code, 2), qty=2, platform_code="FLIPKART", order_id=o
        )
        for code, o in zip(("GENERAL_RETURN", "REFUND", "GENERAL_RETURN"), OD, strict=True)
    ]
    day = rets[0]["entry_date"]

    for token in (team.gate, team.exec, team.mgmt):
        assert (await client.get(URL, headers=_h(token))).status_code == 403
    res = await client.get(URL, params={"entry_date": day}, headers=_h(team.accounts))
    assert res.status_code == 200, res.text
    seen = {r["order_id"]: r for r in res.json()["rows"]}
    assert day in [d["entry_date"] for d in res.json()["dates"]]
    assert [seen[o]["answers"] for o in OD] == [["General Return"], ["Refund"], ["General Return"]]
    assert [seen[o]["marketplace_docs"] for o in OD] == [["RET0"], ["RET1"], []]
    assert seen[OD[2]]["total"] is None and seen[OD[2]]["blockers"]
    for ret, order in zip(rets[:2], OD, strict=False):  # the same amount as the sheet
        sheet = await _sheet(client, team.accounts, ret["id"])
        assert sheet["totals"]["total_value"] == seen[order]["total"]

    def body(*numbers: str, **over: Any) -> dict[str, Any]:
        return {
            "entry_date": day,
            "cn_date": date.today().isoformat(),
            "lines": [
                {
                    "return_id": rets[i]["id"],
                    "cn_no": no,
                    "expected_total": seen[OD[i]]["total"] or "1.00",
                }
                for i, no in enumerate(numbers)
            ],
            **over,
        }

    def issued() -> int:
        sql = "select count(*) as n from public.ecommerce_refund_credit_notes"
        return int(fetch_all(as_admin(db_conn), sql)[0]["n"])

    async def post(payload: dict[str, Any], key: str | None = None, token: str = "") -> Any:
        return await client.post(
            URL, json=payload, headers=_h(token or team.accounts, key or _key())
        )

    assert (await post(body("A-1", "A-2"), token=team.mgmt)).status_code == 403
    wrong = body("A-1", "A-2")
    wrong["lines"][1]["expected_total"] = "1.00"
    for payload, code in (
        (body("A-1", "a-1 "), "ECOM_CN_INVALID"),  # one number twice
        (body("A-1", "A-2", "A-3"), "ECOM_CN_INCOMPLETE"),  # one order is not ready
        (body("A-1", "A-2", cn_date="2999-01-01"), "ECOM_CN_INVALID"),
        (body("A-1", "A-2", entry_date="2026-01-01"), "ECOM_CN_WRONG_DATE"),
        (wrong, "ECOM_CN_VALUE_CHANGED"),
    ):
        res = await post(payload)
        assert res.json()["error"]["code"] == code, res.text
        assert issued() == 0
    assert "No credit note of this list was issued" in res.json()["error"]["message"]

    key = _key()
    res = await post(body("A-1", "A-2"), key)
    assert res.status_code == 200, res.text
    assert not {OD[0], OD[1]} & {r["order_id"] for r in res.json()["rows"]}
    assert (await post(body("A-1", "A-2"), key)).json() == res.json()  # double click
    assert issued() == 2
    notes = fetch_all(
        as_admin(db_conn),
        "select r.order_id, c.cn_no, c.cn_qty, c.cn_value"
        " from public.ecommerce_refund_credit_notes c"
        " join public.ecommerce_returns r on r.id = c.return_id order by c.cn_no",
    )
    assert [(n["order_id"], n["cn_no"], n["cn_qty"], str(n["cn_value"])) for n in notes] == [
        (OD[0], "A-1", 2, seen[OD[0]]["total"]),
        (OD[1], "A-2", 2, seen[OD[1]]["total"]),
    ]
    again = await post(body("B-1"))
    assert again.json()["error"]["code"] == "ECOM_CN_ISSUED"
