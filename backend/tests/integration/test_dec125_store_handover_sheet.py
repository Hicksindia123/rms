"""DEC-125: the A4 handover sheet of an issue from Packaging to the Main Store.

It shows exactly the issued pieces, one row per product, and changes nothing.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from app.modules.online_returns import documents
from tests.integration.conftest import as_admin, fetch_all
from tests.integration.gate_v4.test_p5_transfer_slips import _pdf_text
from tests.integration.test_dec121_online_returns import (  # noqa: F401 - fixtures
    API,
    DAY,
    D,
    Flow,
    client,
    flow,
    product,
    storage,
    team,
)
from tests.integration.test_ecommerce_returns import _h

# ruff: noqa: F811 - fixtures imported from the other E-Commerce tests


def _url(transfer_id: str) -> str:
    return f"{API}/store-transfers/{transfer_id}/handover-sheet.pdf"


async def _sheet(flow: Flow, token: str, transfer_id: str) -> str:
    res = await flow.http.get(_url(transfer_id), headers=_h(token))
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    assert f"{DAY:%d-%m-%Y}" in res.headers["content-disposition"]
    return _pdf_text(res.content)


async def test_sheet_of_an_issue_before_and_after_the_receipt(flow: Flow) -> None:
    await flow.entry({"GOOD": 7})
    d = await flow.packaged(await flow.handover(await flow.slips()))
    line = d["packaging"][0]
    d = await flow.post(
        flow.pack, f"{D}/packaging/to-store", {"lines": [{"id": line["id"], "qty": 7}]}
    )
    t = d["transfers"][0]
    before = flow.stock()

    words = await _sheet(flow, flow.pack, t["id"])
    for expected in (
        "Goods Handover to Main Store",
        t["transfer_no"],
        f"{DAY:%d-%m-%Y}",
        flow.product["code"],
        "Packaging Department",
        "Name: Pack One",
        "Main Store",
    ):
        assert expected in words, expected
    # Not received yet: nothing that could be taken for a count of the store.
    assert "Received in RMS" not in words
    assert "Store One" not in words
    # The Main Store prints it too; printing moves nothing.
    assert t["transfer_no"] in await _sheet(flow, flow.store, t["id"])
    assert flow.stock() == before
    assert (await flow.get(flow.store))["transfers"][0]["received_at"] is None

    body = {"lines": [{"id": t["lines"][0]["id"], "qty": 5, "note": "Two not in the box"}]}
    await flow.post(flow.store, f"{API}/store-transfers/{t['id']}/receive", body)
    words = await _sheet(flow, flow.store, t["id"])
    assert "Received in RMS" in words
    assert "5 pc" in words
    assert "Name: Store One" in words
    assert "Two not in the box" in words


async def test_every_issue_has_its_own_sheet(flow: Flow) -> None:
    """Pieces packaged later go with a second sheet that shows only them."""
    await flow.entry({"GOOD": 9})
    d = await flow.packaged(await flow.handover(await flow.slips()))
    line = d["packaging"][0]["id"]
    for qty in (4, 5):
        d = await flow.post(
            flow.pack, f"{D}/packaging/to-store", {"lines": [{"id": line, "qty": qty}]}
        )
    first, second = d["transfers"]
    words = await _sheet(flow, flow.pack, first["id"])
    assert first["transfer_no"] in words
    assert second["transfer_no"] not in words


async def test_who_may_print(flow: Flow) -> None:
    await flow.entry({"GOOD": 1})
    d = await flow.packaged(await flow.handover(await flow.slips()))
    d = await flow.post(
        flow.pack,
        f"{D}/packaging/to-store",
        {"lines": [{"id": d["packaging"][0]["id"], "qty": 1}]},
    )
    url = _url(d["transfers"][0]["id"])
    assert (await flow.http.get(url)).status_code == 401
    assert (await flow.http.get(url, headers=_h(flow.tech))).status_code == 403
    missing = await flow.http.get(_url(str(uuid.uuid4())), headers=_h(flow.store))
    assert missing.status_code == 404


def test_a_product_in_two_lines_is_one_row() -> None:
    def line(code: str, qty: int, received: int | None, note: str | None = None) -> dict[str, Any]:
        return {
            "product_code": code,
            "product_name": f"Name {code}",
            "qty": qty,
            "received_qty": received,
            "note": note,
        }

    now = datetime(2027, 1, 2, 15, 5)
    head = {
        "transfer_no": "OGS/2026-27/0002",
        "entry_date": date(2026, 12, 29),
        "created_at": now,
        "received_at": None,
        "created_by_name": "Packer",
        "received_by_name": None,
    }

    def words(**given: Any) -> list[str]:
        pdf = documents.store_handover(
            template=None, logo=None, printed_at=now, **{"head": head, **given}
        )
        return _pdf_text(pdf).split(" ")

    text = words(lines=[line("A-1", 23, None), line("A-1", 1, None), line("B-2", 38, None)])
    assert text.count("A-1") == 2  # the code and the name, once each
    assert "24" in text
    assert "23" not in text
    assert "62" in text
    done = {**head, "received_at": now, "received_by_name": "Storekeeper"}
    text = words(head=done, lines=[line("A-1", 23, 23), line("A-1", 1, 0, "Missing")])
    assert text.count("23") >= 2  # the row and the total
    assert "Missing" in text


def test_one_published_template(db_conn: Any) -> None:
    rows = fetch_all(
        as_admin(db_conn),
        "select layout from public.print_templates "
        "where code = 'ECOM_STORE_SLIP' and status = 'PUBLISHED'",
    )
    assert len(rows) == 1
    assert [b["role"] for b in rows[0]["layout"]["signature_blocks"]] == [
        "Packaging Department",
        "Main Store",
    ]
