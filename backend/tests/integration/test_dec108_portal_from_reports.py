"""DEC-108: payment type of old rows. The recorded answers are tested in test_dec113."""

from __future__ import annotations

import io

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec104_marketplace import _upload
from tests.integration.test_dec106_match_products import CLEAR
from tests.integration.test_ecommerce_returns import client, storage  # noqa: F401
from tests.integration.test_ecommerce_settlement import (
    Team,
    team,  # noqa: F401 - fixture
)
from tests.unit.test_marketplace_adapters import fk, fk_return, flipkart_file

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
