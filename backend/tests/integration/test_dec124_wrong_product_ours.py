"""DEC-124: Wrong Product = we sent our product A and received our product B.

The return keeps A; from the slips on the piece is B by its condition. It is counted once: in the
stock of B, never of A. Accounts sees A short (Received Wrong Product) and B extra.
"""

from __future__ import annotations

import io
import uuid
from datetime import date
from typing import Any

import pytest
from openpyxl import load_workbook
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_dec121_online_returns import (  # noqa: F401 - fixtures
    API,
    DAY,
    RECON,
    D,
    Flow,
    client,
    flow,
    product,
    storage,
    team,
)
from tests.integration.test_dec122_category_slips import _print, _slips
from tests.integration.test_ecommerce_returns import BASE, _h, _item, _key, _payload

# ruff: noqa: F811 - fixtures imported from the other E-Commerce tests
FIX = f"{API}/corrections"


def _stock(flow: Flow) -> dict[tuple[str, str], int]:
    """Pieces by product (A, B) and place."""
    rows = fetch_all(
        as_admin(flow.conn),
        """
        select i.product_id, il.code, sum(b.qty)::int as qty
          from public.stock_balances b join public.stock_lots l on l.id = b.lot_id
          join public.stock_items i on i.id = l.stock_item_id
          join public.ecom_batches h on h.id = l.ecom_batch_id
          join public.inventory_locations il on il.id = b.location_id
         where h.entry_date = :d and b.qty <> 0 group by 1, 2
        """,
        d=DAY,
    )
    names = {flow.product["id"]: "A", flow.second["id"]: "B"}
    return {(names[r["product_id"]], r["code"]): r["qty"] for r in rows}


def _entries(d: dict[str, Any]) -> dict[tuple[str, str], int]:
    """Pieces RI has available, by product and quality."""
    return {
        (e["product_code"], e["quality_code"]): e["available"]
        for e in d["ri_entries"]
        if e["available"]
    }


async def test_a_sent_b_received_from_the_gate_to_accounts(flow: Flow) -> None:
    a, b = flow.product["code"], flow.second["code"]
    flow.eligible(False)
    ret = await flow.entry(
        {"GOOD": 3, "DAMAGED": 1, "WRONG_PRODUCT": 3}, received={"GOOD": 2, "DAMAGED": 1}
    )
    shown = (await flow.get(flow.team.gate, f"{BASE}/{ret['id']}"))["items"][0]
    wrong = next(q for q in shown["qualities"] if q["quality_code"] == "WRONG_PRODUCT")
    assert {(f["product_code"], f["quality_code"], f["qty"]) for f in wrong["found"]} == {
        (b, "GOOD", 2),
        (b, "DAMAGED", 1),
    }
    assert b in wrong["found_desc"] and shown["product_code"] == a

    d = await flow.get(flow.team.exec)
    assert (d["received"], d["good"], d["damaged"], d["wrong_product"]) == (7, 3, 1, 3)
    d = await flow.slips()
    assert {(s["product_code"], s["quality_code"], s["qty"]) for s in d["slips"]} == {
        (a, "GOOD", 3),
        (b, "GOOD", 2),
        (a, "DAMAGED", 1),
        (b, "DAMAGED", 1),
    }
    # One slip per category: the received product lies with the goods of its condition.
    assert {c: n for c, (n, _) in _slips(d).items()} == {"GOOD": 5, "DAMAGED": 2}
    printed, _ = await _print(flow, "GOOD")
    assert "Received instead of: 2 x" in printed and ret["return_no"] in printed and b in printed

    d = await flow.ri_all(await flow.handover(d))
    assert {(p["product_code"], p["handed_qty"]) for p in d["packaging"]} == {(a, 3), (b, 2)}
    assert _entries(d) == {(a, "DAMAGED"): 1, (b, "DAMAGED"): 1}
    instead = {e["product_code"]: e["instead_of"] for e in d["ri_entries"]}
    assert instead == {a: None, b: flow.product["name"]}
    await flow.to_store(await flow.packaged(d))
    assert _stock(flow) == {
        ("A", "MAIN_STORE"): 3,
        ("B", "MAIN_STORE"): 2,
        ("A", "ECOM_RI_GOODS"): 1,
        ("B", "ECOM_RI_GOODS"): 1,
    }

    await flow.answer(ret, "REFUND", 7, "ECN-124-1")  # the Credit Note is for A
    r = await flow.get(flow.team.accounts, RECON)
    assert (r["received"], r["cn"], r["store"]) == (7, 7, 5)
    rows = {p["product_code"]: p for p in r["products"]}
    assert (rows[a]["received"], rows[a]["cn"], rows[a]["store"], rows[a]["found"]) == (7, 7, 3, 0)
    assert (rows[b]["received"], rows[b]["cn"], rows[b]["store"], rows[b]["found"]) == (0, 0, 2, 3)
    assert {(p["product_code"], p["head_code"], p["qty"]) for p in r["proposal"]} == {
        (a, "RECEIVED_DAMAGED", -1),
        (a, "RECEIVED_WRONG_PRODUCT", -3),
        (b, "EXCESS_RECEIVED", 2),
    }
    assert b in r["returns"][0]["found_desc"]
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert (r["stage"], r["adjusted"], r["proposal"]) == ("DONE", -2, [])
    res = await flow.http.get(
        f"{API}/reconciliation/export.xlsx",
        params={"by": "product", "date_from": DAY.isoformat(), "date_to": DAY.isoformat()},
        headers=_h(flow.team.accounts),
    )
    sheet = load_workbook(io.BytesIO(res.content)).worksheets[0]
    cells = [c for row in sheet.values for c in row]
    assert "Received instead of another product" in cells and b in cells


async def test_damaged_b_goes_to_the_vendor_of_b(flow: Flow) -> None:
    """The vendor rule of the received product counts, not that of the product we sent."""
    flow.eligible(False)
    b = flow.second
    as_admin(flow.conn).execute(
        text(
            "insert into public.ecom_vendor_rules (product_id, eligible) values (:p, true) "
            "on conflict (product_id) do update set eligible = true"
        ),
        {"p": b["id"]},
    )
    await flow.entry({"DAMAGED": 1, "WRONG_PRODUCT": 1})
    d = await flow.slips()
    line = {x["product_code"]: x["vendor"] for c in d["category_slips"] for x in c["lines"]}
    assert line == {flow.product["code"]: False, b["code"]: True}
    d = await flow.ri_all(await flow.handover(d))
    e = next(x for x in d["ri_entries"] if x["product_code"] == b["code"])
    await flow.post(
        flow.team.ri,
        f"{API}/vendor-dispatches",
        {
            "vendor_name": "Omega",
            "challan_no": "1",
            "sent_on": date.today().isoformat(),
            "lines": [{"id": e["id"], "qty": 1}],
        },
    )
    assert _stock(flow) == {("A", "ECOM_RI_GOODS"): 1, ("B", "DEPT_SEND_TO_VENDOR"): 1}


async def test_the_gate_must_name_another_product_of_ours(flow: Flow) -> None:
    b = str(flow.second["id"])
    one = {"product_id": b, "quality_code": "GOOD", "qty": 1}
    for found, message in (
        ([], "choose our product"),
        ([one], "add up to 2"),
        ([one, one], "once per quality"),
        ([{**one, "qty": 2, "product_id": str(flow.product["id"])}], "the one we sent"),
        ([{**one, "qty": 2, "product_id": str(uuid.uuid4())}], "not active"),
    ):
        row = {"quality_code": "WRONG_PRODUCT", "qty": 2, "found": found, "found_desc": "Omron"}
        res = await flow.http.post(
            BASE,
            json=_payload(
                None,
                entry_date=DAY.isoformat(),
                items=[_item(flow.product, qty=2, qualities=[row])],
            ),
            headers=_h(flow.team.gate, _key()),
        )
        assert res.status_code == 422, res.text
        assert message in str(res.json()["error"]["details"]["items.0.qualities"]), res.text


async def test_review_changes_the_received_product_before_the_slips(flow: Flow) -> None:
    ret = await flow.entry({"WRONG_PRODUCT": 2})
    found = [{"product_id": str(flow.second["id"]), "quality_code": "GOOD", "qty": 2}]
    row = {"quality_code": "WRONG_PRODUCT", "qty": 2, "found": found}
    body = {
        "items": [{"item_id": ret["items"][0]["id"], "qualities": [row]}],
        "reason": "It is in good condition",
    }
    await flow.post(flow.team.gate, f"{D}/qualities", body)
    d = await flow.slips()
    assert [(s["product_code"], s["quality_code"]) for s in d["slips"]] == [
        (flow.second["code"], "GOOD")
    ]


async def test_corrections_after_the_handover_keep_one_place_per_piece(flow: Flow) -> None:
    a, b = flow.product["code"], flow.second["code"]
    ret = await flow.entry({"GOOD": 4})
    d = await flow.handover(await flow.slips())
    line = d["packaging"][0]["id"]
    await flow.post(flow.pack, f"{D}/packaging/receive", {"lines": [{"id": line, "qty": 4}]})
    good_b = {"product_id": str(flow.second["id"]), "quality_code": "GOOD"}
    bad_b = {**good_b, "quality_code": "DAMAGED"}
    fix: dict[str, Any] = {
        "item_id": ret["items"][0]["id"],
        "from_quality": "GOOD",
        "to_quality": "WRONG_PRODUCT",
        "to_found": good_b,
        "qty": 2,
        "reason": "Packaging opened the box",
    }
    await flow.refused(flow.team.gate, FIX, fix, "PERMISSION_DENIED")
    await flow.refused(flow.admin, FIX, {**fix, "to_quality": "DAMAGED"}, "VALIDATION_FAILED")
    same = {**good_b, "product_id": str(flow.product["id"])}
    await flow.refused(flow.admin, FIX, {**fix, "to_found": same}, "VALIDATION_FAILED")

    # A good -> B good: two pieces leave the stock of A; Packaging receives B. Once per key (G-16).
    key = _key()
    d = await flow.post(flow.admin, FIX, fix, key=key)
    again = await flow.post(flow.admin, FIX, fix, key=key)
    assert again["wrong_product"] == d["wrong_product"] == 2 and d["good"] == 2
    assert _stock(flow) == {("A", "DEPT_REPACKAGING"): 2}
    new = [p for p in d["packaging"] if p["source"] == "CORRECTION"]
    assert [(p["product_code"], p["handed_qty"]) for p in new] == [(b, 2)]
    await flow.post(
        flow.pack, f"{D}/packaging/receive", {"lines": [{"id": new[0]["id"], "qty": 2}]}
    )
    assert _stock(flow) == {("A", "DEPT_REPACKAGING"): 2, ("B", "DEPT_REPACKAGING"): 2}

    # One of them is damaged; the received product must be named.
    wrong = {**fix, "from_quality": "WRONG_PRODUCT", "to_found": bad_b, "qty": 1}
    await flow.refused(flow.admin, FIX, wrong, "VALIDATION_FAILED")
    d = await flow.post(flow.admin, FIX, {**wrong, "from_found": good_b})
    assert _entries(d) == {(b, "DAMAGED"): 1}
    assert _stock(flow) == {
        ("A", "DEPT_REPACKAGING"): 2,
        ("B", "DEPT_REPACKAGING"): 1,
        ("B", "ECOM_RI_GOODS"): 1,
    }
    # It was A after all, and good: RI gives it away, Packaging receives one more A.
    back = {**fix, "from_quality": "WRONG_PRODUCT", "from_found": bad_b, "to_quality": "GOOD"}
    d = await flow.post(flow.admin, FIX, {**back, "to_found": None, "qty": 1})
    assert (d["good"], d["wrong_product"]) == (3, 1) and _entries(d) == {}
    new = [p for p in d["packaging"] if p["received_qty"] is None]
    assert [(p["product_code"], p["handed_qty"]) for p in new] == [(a, 1)]
    await flow.post(
        flow.pack, f"{D}/packaging/receive", {"lines": [{"id": new[0]["id"], "qty": 1}]}
    )
    assert _stock(flow) == {("A", "DEPT_REPACKAGING"): 3, ("B", "DEPT_REPACKAGING"): 1}
    row = d["items"][0]["qualities"]
    assert {(q["quality_code"], q["qty"], len(q["found"])) for q in row} == {
        ("GOOD", 3, 0),
        ("WRONG_PRODUCT", 1, 1),
    }
    # The rest goes on as usual: 3 A and 1 B reach the Main Store.
    lines = [
        {
            "id": p["id"],
            "packaged_qty": p["received_qty"] - p["corrected_out"],
            "not_available_qty": 0,
        }
        for p in (await flow.get(flow.pack))["packaging"]
        if p["packaged_qty"] is None
    ]
    d = await flow.post(flow.pack, f"{D}/packaging/outcome", {"lines": lines})
    await flow.to_store(d)
    assert _stock(flow) == {("A", "MAIN_STORE"): 3, ("B", "MAIN_STORE"): 1}


async def test_damaged_a_is_good_b(flow: Flow) -> None:
    """The stock of A at RI ends; B starts as its own stock when Packaging receives it."""
    ret = await flow.entry({"DAMAGED": 1})
    d = await flow.ri_all(await flow.handover(await flow.slips()))
    fix = {
        "item_id": ret["items"][0]["id"],
        "from_quality": "DAMAGED",
        "to_quality": "WRONG_PRODUCT",
        "to_found": {"product_id": str(flow.second["id"]), "quality_code": "GOOD"},
        "qty": 1,
        "reason": "Another item of ours in the box",
    }
    d = await flow.post(flow.admin, FIX, fix)
    assert _stock(flow) == {}
    await flow.to_store(await flow.packaged(d))
    assert _stock(flow) == {("B", "MAIN_STORE"): 1}


async def test_db_guards(flow: Flow, users: UserFactory) -> None:
    conn = as_admin(flow.conn)
    ret = await flow.entry({"GOOD": 1, "WRONG_PRODUCT": 2})
    item, rid = ret["items"][0]["id"], ret["id"]
    add = (
        "insert into public.ecom_found_products (return_id, item_id, product_id, product_code, "
        "product_name, quality_code, qty) values (:r, :i, :p, 'X', 'X', :q, 1)"
    )
    drop = "delete from public.ecom_found_products where item_id = :i"

    def refused(code: str, actor: uuid.UUID, sql: str, **params: Any) -> None:
        users.set_actor(actor)
        with pytest.raises(DBAPIError, match=code), as_admin(conn).begin_nested():
            conn.execute(text(sql), params)
            conn.execute(text("set constraints all immediate"))
        conn.execute(text("set constraints all deferred"))
        users.set_actor(None)

    gate, b = flow.team.gate_id, flow.second["id"]
    keys = {"r": rid, "i": item, "q": "GOOD"}
    refused("ECOM_FOUND_PRODUCT", gate, add, **keys, p=flow.product["id"])
    refused("ECOM_FOUND_SUM", gate, add, **keys, p=b)
    refused("ECOM_FOUND_REQUIRED", gate, drop, i=item)
    refused("ECOM_FORBIDDEN", flow.team.exec_id, drop, i=item)
    refused(
        "ECOM_IMMUTABLE",
        gate,
        "update public.ecom_found_products set qty = 1 where item_id = :i",
        i=item,
    )
    d = await flow.slips()
    refused("ECOM_FORBIDDEN", gate, drop, i=item)  # on carton slips
    await flow.handover(d)
    slips = fetch_all(as_admin(conn), "select count(*)::int as n from public.ecom_found_products")
    assert slips[0]["n"] >= 1
