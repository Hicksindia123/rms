"""DEC-122: one thermal slip per category, and a "different product" that turns out to be ours."""

from __future__ import annotations

import re
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import as_admin, fetch_all
from tests.integration.gate_v4.test_p5_transfer_slips import _pdf_text
from tests.integration.test_dec121_online_returns import (  # noqa: F401 - fixtures
    API,
    DAY,
    D,
    Flow,
    _h,
    client,
    flow,
    product,
    storage,
    team,
)

URL = f"{API}/corrections"


def _slips(d: dict[str, Any]) -> dict[str, tuple[int, str | None]]:
    return {c["code"]: (c["qty"], c["slip_no"]) for c in d["category_slips"]}


async def _print(flow: Flow, *categories: str) -> tuple[str, list[tuple[int, int]]]:  # noqa: F811
    res = await flow.http.post(
        f"{D}/slips/print", json={"categories": list(categories)}, headers=_h(flow.team.exec)
    )
    assert res.status_code == 200, res.text
    return " ".join(_pdf_text(res.content).split()), [
        (round(float(w) / 72 * 25.4), round(float(h) / 72 * 25.4))
        for w, h in re.findall(rb"/MediaBox \[ 0 0 ([\d.]+) ([\d.]+) \]", res.content)
    ]


async def test_one_slip_per_category(flow: Flow) -> None:  # noqa: F811
    await flow.entry({"GOOD": 5, "DAMAGED": 2})
    await flow.entry({"GOOD": 1})
    await flow.entry({"WRONG_PRODUCT": 1}, ours=False, name="Omron thermometer")
    wrong = await flow.entry({"OTHER_BRAND": 2}, ours=False)
    d = await flow.get(flow.team.exec)
    assert _slips(d) == {"GOOD": (6, None), "DAMAGED": (2, None), "DIFFERENT": (3, None)}
    d = await flow.slips()
    no = d["batch_no"]
    assert _slips(d) == {
        "GOOD": (6, f"{no}-G"),
        "DAMAGED": (2, f"{no}-D"),
        "DIFFERENT": (3, f"{no}-W"),
    }
    shown, pdf = await _print(flow, "GOOD", "DAMAGED", "DIFFERENT")
    assert len(pdf) == 3  # one piece of paper per category, 80 mm wide
    assert {w for w, _ in pdf} == {80}
    assert all(h > w for w, h in pdf)
    for part in ("DAMAGED / WASTAGE", "DIFFERENT / WRONG", "Omron thermometer", wrong["return_no"]):
        assert part in shown
    assert (
        "Different Product" in shown and "Other Brand" in shown
    )  # DEC-123: labels by product type
    d = await flow.handover(d, "GOOD")
    state = {c["code"]: (len(c["open_ids"]), c["handed_by"]) for c in d["category_slips"]}
    assert state["GOOD"] == (0, "Ecom Executive") and state["DAMAGED"] == (1, None)
    found = await flow.get(flow.team.ri, f"{API}/ledger", q=f"{no}-W")
    assert found["rows"] == []  # not handed over yet
    await flow.handover(d)
    found = await flow.get(flow.team.ri, f"{API}/ledger", q=f"{no}-W")
    assert {r["quality_code"] for r in found["rows"]} == {"OTHER_BRAND", "WRONG_PRODUCT"}


async def test_print_checks(flow: Flow) -> None:  # noqa: F811
    await flow.entry({"GOOD": 1})
    await flow.slips()
    url = f"{D}/slips/print"
    await flow.refused(flow.team.gate, url, {"categories": ["GOOD"]}, "PERMISSION_DENIED")
    await flow.refused(flow.team.exec, url, {"categories": ["DAMAGED"]}, "ECOM_SLIP_UNKNOWN")
    await flow.refused(flow.team.exec, url, {"categories": []}, "VALIDATION_FAILED")
    as_admin(flow.conn).execute(
        text("update public.system_settings set value='58' where key='ecommerce_slip_width_mm'")
    )
    _, pdf = await _print(flow, "GOOD")
    with pytest.raises(DBAPIError, match="ECOM_IMMUTABLE"), flow.conn.begin_nested():
        as_admin(flow.conn).execute(text("delete from public.ecom_category_slip_prints"))
    assert pdf[0][0] == 58
    as_admin(flow.conn).execute(
        text("update public.system_settings set value='5' where key='ecommerce_slip_width_mm'")
    )
    await flow.refused(flow.team.exec, url, {"categories": ["GOOD"]}, "ECOM_SLIP_WIDTH")


async def test_different_product_is_ours(flow: Flow) -> None:  # noqa: F811
    await flow.entry({"GOOD": 2})
    ret = await flow.entry({"OTHER_BRAND": 2}, ours=False)
    d = await flow.slips()
    item = next(i["item_id"] for i in d["items"] if i["return_no"] == ret["return_no"])
    fix: dict[str, Any] = {
        "item_id": item,
        "from_quality": "OTHER_BRAND",
        "to_quality": "DAMAGED",
        "qty": 2,
        "product_id": str(flow.product["id"]),
        "reason": "It is our bottle, damaged",
    }
    await flow.refused(flow.admin, URL, fix, "ECOM_INVALID_STATE")  # slip still open
    d = await flow.handover(d)
    await flow.refused(flow.admin, URL, fix, "ECOM_INVALID_STATE")  # RI has not received it
    d = await flow.ri_all(d)
    await flow.refused(flow.team.gate, URL, fix, "PERMISSION_DENIED")
    await flow.refused(flow.admin, URL, {**fix, "qty": 1}, "VALIDATION_FAILED")
    wrong = {**fix, "to_quality": "WRONG_PRODUCT"}
    await flow.refused(flow.admin, URL, wrong, "VALIDATION_FAILED")
    unknown = {**fix, "product_id": item}
    await flow.refused(flow.admin, URL, unknown, "VALIDATION_FAILED")
    plain = {**fix, "product_id": None}
    await flow.refused(flow.admin, URL, plain, "VALIDATION_FAILED")  # not ours is never Damaged
    assert flow.stock() == {}

    # The database refuses it on its own: no history row, pieces still in the ledger.
    with pytest.raises(DBAPIError, match="ECOM_RETURN_IMMUTABLE"), flow.conn.begin_nested():
        as_admin(flow.conn).execute(
            text("update public.ecommerce_return_items set product_id = :p where id = :i"),
            {"p": flow.product["id"], "i": item},
        )

    d = await flow.post(flow.admin, URL, fix)
    assert (d["received"], d["good"], d["damaged"], d["other_brand"]) == (4, 2, 2, 0)
    assert flow.stock() == {"ECOM_RI_GOODS": 2}
    assert {c: q for c, (q, _) in _slips(d).items()} == {"GOOD": 2, "DAMAGED": 2}
    moved = {(e["quality_code"], e["corrected_out"], e["available"]) for e in d["ri_entries"]}
    assert moved == {("OTHER_BRAND", 2, 0), ("DAMAGED", 0, 2)}
    row = next(i for i in d["items"] if i["item_id"] == item)
    assert row["is_ours"] and row["product_code"] == flow.product["code"]
    log = fetch_all(
        as_admin(flow.conn),
        "select details from public.ecommerce_return_events where return_id = :r "
        "and event_code = 'ENTRY_CORRECTED'",
        r=ret["id"],
    )
    assert [e["details"]["reason"] for e in log] == ["It is our bottle, damaged"]
    await flow.refused(flow.admin, URL, fix, "ECOM_NOTHING_CHANGED")
    shown, _ = await _print(flow, "DAMAGED")  # a slip for pieces a correction added
    assert ret["return_no"] in shown and flow.product["code"] in shown


async def test_different_product_is_ours_and_good(flow: Flow) -> None:  # noqa: F811
    ret = await flow.entry({"WRONG_PRODUCT": 1}, ours=False)
    d = await flow.ri_all(await flow.handover(await flow.slips()))
    fix = {
        "item_id": d["items"][0]["item_id"],
        "from_quality": "WRONG_PRODUCT",
        "to_quality": "GOOD",
        "qty": 1,
        "product_id": str(flow.product["id"]),
        "reason": "It is our thermometer",
    }
    d = await flow.post(flow.admin, URL, fix)
    assert d["good"] == 1 and [p["source"] for p in d["packaging"]] == ["CORRECTION"]
    await flow.to_store(await flow.packaged(d))
    assert flow.stock() == {"MAIN_STORE": 1}
    recon = await flow.get(flow.team.accounts, f"{API}/reconciliation/{DAY.isoformat()}")
    assert [r["product_code"] for r in recon["returns"]] == [flow.product["code"]]
    assert recon["returns"][0]["return_no"] == ret["return_no"]
