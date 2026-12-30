"""DEC-112: the Admin checks the gate entries against the imported reports."""

from __future__ import annotations

from typing import Any

from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _upload
from tests.integration.test_dec106_match_products import LISTINGS, model  # noqa: F401
from tests.integration.test_ecommerce_returns import _h, _key, client, product, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    Team,
    _payload,
    _submitted,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage
from tests.unit.test_flipkart_status import order, status_file
from tests.unit.test_marketplace_adapters import fk, flipkart_file

CHECK = "/api/v1/ecommerce-returns/entry-check"
SOLD = "OD977000000000000050"
SENT = "OD977000000000000060"


async def test_the_admin_sees_wrong_entries_and_nothing_changes(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    sold = {
        "OD977000000000000010": "2026-09-01",
        SOLD: "2026-09-02",
        SENT: "2026-09-02",
        "OD977000000000000090": "2026-09-20",
    }
    # DEC-113: the Orders Report lists every order of its days, so a missing one is a mistake
    report = status_file([order(o[2:], o, day, quantity="2") for o, day in sold.items()], "Orders")
    assert (await _upload(client, team.exec, "FLIPKART", report)).status_code == 201
    await client.post(f"{LISTINGS}/auto-match", headers=_h(team.accounts, _key()))

    typed = {
        "right": ("FLIPKART", SENT, 2),
        "too_many": ("FLIPKART", SOLD, 3),
        "extra_digit": ("FLIPKART", SOLD + "0", 2),
        "platform": ("FLIPKART", "406-9999999-9999999", 2),
        "missing": ("FLIPKART", "OD977000000000000025", 2),
        "later": ("FLIPKART", "OD988000000000000000", 2),
    }
    numbers: dict[str, str] = {}
    for name, (platform, order_id, qty) in typed.items():
        ret = await _submitted(
            client,
            storage,
            team.gate,
            _payload(
                model,
                qc_routing_code="ISSUE_TO_CHECKING",
                qty=qty,
                platform_code=platform,
                order_id=order_id,
            ),
        )
        numbers[ret["return_no"]] = name

    for token in (team.gate, team.exec, team.mgmt, team.accounts):
        assert (await client.get(CHECK, headers=_h(token))).status_code == 403
    admin = make_token(users.create(super_admin=True))
    state = "select jsonb_agg(to_jsonb(r) order by r.id) as j from public.ecommerce_returns r"
    before = fetch_all(as_admin(db_conn), state)
    res = await client.get(CHECK, headers=_h(admin))
    assert res.status_code == 200, res.text
    body = res.json()

    def codes(rows: list[dict[str, Any]]) -> dict[str, list[str]]:
        return {
            numbers[r["return_no"]]: [f["code"] for f in r["findings"]]
            for r in rows
            if r["return_no"] in numbers
        }

    assert codes(body["problems"]) == {
        "too_many": ["MORE_THAN_SOLD"],
        "extra_digit": ["WRONG_ORDER_ID"],
        "platform": ["WRONG_PLATFORM"],
        "missing": ["ORDER_MISSING"],
    }
    assert codes(body["not_checked"]) == {"later": ["NOT_IN_REPORT"]}
    texts = {numbers[r["return_no"]]: r["findings"][0]["text"] for r in body["problems"]}
    assert SOLD in texts["extra_digit"]
    assert body["checked"] == body["correct"] + len(body["problems"]) + len(body["not_checked"])
    assert fetch_all(as_admin(db_conn), state) == before


async def test_a_missing_order_of_the_sales_report_is_no_mistake(
    client: AsyncClient,  # noqa: F811
    storage: FakeStorage,  # noqa: F811
    team: Team,  # noqa: F811
    model: dict[str, Any],  # noqa: F811
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    """The Sales Report holds an order only once it is invoiced (ECR 00086: ten days later)."""
    sales = [
        fk(**{"Order ID": f"OD97700000000000{n}", "Order Item ID": n, "Buyer Invoice ID": n})
        for n in ("0010", "0090")
    ]
    await _upload(client, team.exec, "FLIPKART", flipkart_file(sales))
    ret = await _submitted(
        client,
        storage,
        team.gate,
        _payload(
            model,
            qc_routing_code="ISSUE_TO_CHECKING",
            platform_code="FLIPKART",
            order_id="OD977000000000000025",
        ),
    )
    res = await client.get(CHECK, headers=_h(make_token(users.create(super_admin=True))))
    found = {r["return_no"]: r["findings"][0]["code"] for r in res.json()["not_checked"]}
    assert found[ret["return_no"]] == "NOT_IN_REPORT"


async def test_a_broken_setting_is_reported(
    client: AsyncClient,  # noqa: F811
    db_conn: Connection,
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = '{\"order_id_formats\": 7}'"
            " where key = 'ecommerce_entry_check'"
        )
    )
    res = await client.get(CHECK, headers=_h(make_token(users.create(super_admin=True))))
    assert res.status_code == 503 and res.json()["error"]["code"] == "SETTING_INVALID"
