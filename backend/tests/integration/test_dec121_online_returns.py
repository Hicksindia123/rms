"""DEC-121 (management request 2026-12-31): the online returns goods flow.

Gate quality -> carton slips -> HANDOVER GOODS -> Packaging / Intermediate Store RI -> Main Store /
vendor -> Accounts. API, stock, slips and every DB guard, by the scenarios of the request.
"""

from __future__ import annotations

import io
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.modules.inventory import ledger_service
from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.gate_v4.test_p5_transfer_slips import _pdf_text
from tests.integration.test_ecommerce_returns import (
    BASE,
    TICKETS,
    _h,
    _item,
    _key,
    _payload,
    _res,
    _submitted,
    client,  # noqa: F401 - fixture
    product,  # noqa: F401 - fixture
    storage,  # noqa: F401 - fixture
)
from tests.integration.test_ecommerce_settlement import (
    SETTLE,
    Team,
    _cn,
    _commit_checks,
    _verify,
    team,  # noqa: F401 - fixture
)
from tests.integration.test_unboxing import FakeStorage

# ruff: noqa: F811 - fixtures imported from the other E-Commerce tests
API = "/api/v1/online-returns"
DAY = date.today() - timedelta(days=1)
D = f"{API}/days/{DAY}"
RECON = f"{API}/reconciliation/{DAY}"


@dataclass
class Flow:
    """The date under test with every user of the flow."""

    http: AsyncClient
    storage: FakeStorage
    team: Team
    conn: Connection
    product: dict[str, Any]
    pack: str
    pack_id: uuid.UUID
    store: str
    admin: str
    admin_id: uuid.UUID
    tech: str

    async def post(
        self, token: str, url: str, body: Any = None, ok: bool = True, key: str | None = None
    ) -> Any:
        res = await self.http.post(url, json=body, headers=_h(token, key or _key()))
        if ok:
            assert res.status_code in (200, 201), res.text
            _commit_checks(self.conn)  # the deferred guards of a commit
            return res.json()
        assert res.status_code in (403, 409, 422), res.text
        return res

    async def refused(self, token: str, url: str, body: Any, code: str) -> Any:
        with_error = (await self.post(token, url, body, ok=False)).json()["error"]
        assert with_error["code"] == code, with_error
        return with_error

    async def get(self, token: str, url: str = D, **params: Any) -> Any:
        res = await self.http.get(url, params=params, headers=_h(token))
        assert res.status_code == 200, res.text
        return res.json()

    async def entry(
        self,
        qualities: dict[str, int],
        *,
        ours: bool = True,
        product: dict[str, Any] | None = None,
        received: dict[str, int] | None = None,
        name: str = "A blue plastic toy car",
        day: date = DAY,
    ) -> dict[str, Any]:
        """`received` (DEC-124): the condition of the Wrong Product pieces, all of `second`."""
        rows: list[dict[str, Any]] = [
            {"quality_code": q, "qty": n, "found": []} for q, n in qualities.items()
        ]
        for row in rows:
            if ours and row["quality_code"] == "WRONG_PRODUCT":
                row["found"] = [
                    {"product_id": str(self.second["id"]), "quality_code": c, "qty": n}
                    for c, n in (received or {"DAMAGED": row["qty"]}).items()
                ]
        item = _item(
            (product or self.product) if ours else None,
            qty=sum(qualities.values()),
            qualities=rows,
            different_product_desc=None if ours else name,
        )
        return await _submitted(
            self.http,
            self.storage,
            self.team.gate,
            _payload(
                None,
                qc_routing_code="ISSUE_TO_CHECKING",
                entry_date=day.isoformat(),
                items=[item],
            ),
        )

    @property
    def second(self) -> dict[str, Any]:
        """Another product of ours."""
        return fetch_all(
            as_admin(self.conn),
            "select id, code, name from public.products where is_active and id <> :p "
            "order by code limit 1",
            p=self.product["id"],
        )[0]

    async def answer(self, ret: dict[str, Any], code: str, qty: int, cn: str | None = None) -> None:
        res = await self.http.post(
            f"{TICKETS}/portal-checks/{ret['id']}",
            json=_res(ret, code, qty),
            headers=_h(self.team.exec, _key()),
        )
        assert res.status_code == 200, res.text
        if cn:
            await _verify(self.http, self.team, ret)
            res = await self.http.post(
                f"{SETTLE}/refunds/{ret['id']}/credit-note",
                json=_cn(cn, expected_total=f"{420:.2f}"),
                headers=_h(self.team.accounts, _key()),
            )
            assert res.status_code == 200, res.text
            _commit_checks(self.conn)

    # --- the usual steps -----------------------------------------------------------------------
    async def slips(self, **per_carton: int) -> dict[str, Any]:
        return dict(await self.post(self.team.exec, f"{D}/slips", {"per_carton": per_carton}))

    async def handover(self, d: dict[str, Any], *quality: str) -> dict[str, Any]:
        ids = [
            x["id"]
            for x in d["slips"]
            if x["status"] == "OPEN" and (not quality or x["quality_code"] in quality)
        ]
        return dict(await self.post(self.team.exec, f"{D}/handover", {"slip_ids": ids}))

    async def packaged(self, d: dict[str, Any], not_available: int = 0) -> dict[str, Any]:
        """Packaging receives everything and records the result."""
        new = [x for x in d["packaging"] if x["received_qty"] is None]
        body = {"lines": [{"id": x["id"], "qty": x["handed_qty"]} for x in new]}
        await self.post(self.pack, f"{D}/packaging/receive", body)
        lines = [
            {
                "id": x["id"],
                "packaged_qty": x["handed_qty"] - not_available,
                "not_available_qty": not_available,
            }
            for x in new
        ]
        return dict(await self.post(self.pack, f"{D}/packaging/outcome", {"lines": lines}))

    async def to_store(self, d: dict[str, Any], short: int = 0) -> dict[str, Any]:
        body = {
            "lines": [
                {"id": x["id"], "qty": x["ready_qty"]} for x in d["packaging"] if x["ready_qty"]
            ]
        }
        d = await self.post(self.pack, f"{D}/packaging/to-store", body)
        t = next(x for x in d["transfers"] if x["received_at"] is None)
        body = {
            "lines": [
                {
                    "id": x["id"],
                    "qty": x["qty"] - short,
                    "note": "Not in the box" if short else None,
                }
                for x in t["lines"]
            ]
        }
        return dict(await self.post(self.store, f"{API}/store-transfers/{t['id']}/receive", body))

    async def ri_all(self, d: dict[str, Any]) -> dict[str, Any]:
        lines = [
            {"id": e["id"], "qty": e["handed_qty"]}
            for e in d["ri_entries"]
            if e["received_qty"] is None
        ]
        return dict(await self.post(self.team.ri, f"{D}/ri/receive", {"lines": lines}))

    def stock(self) -> dict[str, int]:
        rows = fetch_all(
            as_admin(self.conn),
            """
            select il.code, sum(b.qty)::int as qty
              from public.stock_balances b join public.stock_lots l on l.id = b.lot_id
              join public.ecom_batches h on h.id = l.ecom_batch_id
              join public.inventory_locations il on il.id = b.location_id
             where h.entry_date = :d and b.qty <> 0 group by il.code
            """,
            d=DAY,
        )
        return {r["code"]: r["qty"] for r in rows}

    def eligible(self, value: bool = True) -> None:
        as_admin(self.conn).execute(
            text(
                "insert into public.ecom_vendor_rules (product_id, eligible) values (:p, :e) "
                "on conflict (product_id) do update set eligible = excluded.eligible"
            ),
            {"p": self.product["id"], "e": value},
        )


@pytest.fixture
def flow(
    client: AsyncClient,
    storage: FakeStorage,
    team: Team,
    product: dict[str, Any],
    db_conn: Connection,
    users: UserFactory,
    make_token: JwtFactory,
) -> Flow:
    pack = users.create(roles=["PRODUCTION_USER"], full_name="Pack One")
    store = users.create(roles=["MAIN_STORE"], full_name="Store One")
    admin = users.create(roles=["SUPER_ADMIN"], full_name="Admin One")
    tech = users.create(roles=["TECHNICIAN"], full_name="Tech One")
    return Flow(
        client,
        storage,
        team,
        db_conn,
        product,
        make_token(pack),
        pack,
        make_token(store),
        make_token(admin),
        admin,
        make_token(tech),
    )


def _figures(row: dict[str, Any]) -> tuple[int, ...]:
    keys = ("received", "good", "damaged", "other_brand", "wrong_product", "cn", "store")
    return tuple(row[k] for k in (*keys, "adjusted"))


# --- scenario 1 · good goods ---------------------------------------------------------------------
async def test_good_pieces_from_the_gate_to_the_main_store(flow: Flow) -> None:
    ret = await flow.entry({"GOOD": 10})
    d = await flow.get(flow.team.exec)
    assert (d["stage"], d["wait_executive"], d["can_act"], d["good"]) == ("SLIPS", 10, True, 10)
    assert d["items"][0]["return_no"] == ret["return_no"] and d["slips"] == []
    (group,) = d["slip_groups"]

    # Slips: Executive only, once, cartons of 4; the same key gives the same answer.
    await flow.refused(flow.team.gate, f"{D}/slips", {}, "PERMISSION_DENIED")
    key, body = _key(), {"per_carton": {group["key"]: 4}}
    d = await flow.post(flow.team.exec, f"{D}/slips", body, key=key)
    assert [(s["qty"], s["carton_no"], s["carton_count"]) for s in d["slips"]] == [
        (4, 1, 3),
        (4, 2, 3),
        (2, 3, 3),
    ]
    assert (await flow.post(flow.team.exec, f"{D}/slips", body, key=key)) == d
    await flow.refused(flow.team.exec, f"{D}/slips", {}, "ECOM_SLIPS_MADE")
    assert flow.stock() == {}  # slips and prints move nothing

    # Print: recorded, repeatable, no handover.
    ids = [s["id"] for s in d["slips"]]
    for n in (1, 2):
        res = await flow.http.post(
            f"{D}/slips/print", json={"categories": ["GOOD"]}, headers=_h(flow.team.exec)
        )
        assert res.status_code == 200 and res.headers["content-type"] == "application/pdf"
        shown = " ".join(_pdf_text(res.content).split())
        assert f"{d['batch_no']}-G" in shown and "TOTAL PIECES 10" in shown
        assert "GOOD" in shown and flow.product["code"] in shown
        assert ("COPY 2" in shown) is (n == 2)
    d = await flow.get(flow.team.exec)
    assert [c["prints"] for c in d["category_slips"]] == [2] and d["stage"] == "HANDOVER"

    # HANDOVER GOODS, in part: one carton first; never twice.
    d = await flow.post(flow.team.exec, f"{D}/handover", {"slip_ids": ids[:1]})
    assert d["packaging"][0]["handed_qty"] == 4 and d["ri_entries"] == []
    await flow.refused(flow.team.exec, f"{D}/handover", {"slip_ids": ids}, "ECOM_SLIP_DONE")
    d = await flow.handover(d)
    assert sum(p["handed_qty"] for p in d["packaging"]) == 10 and flow.stock() == {}
    assert {s["handed_by"] for s in d["slips"]} == {"Ecom Executive"}

    d = await flow.packaged(d)
    assert flow.stock() == {"DEPT_REPACKAGING": 10}
    d = await flow.to_store(d)
    assert flow.stock() == {"MAIN_STORE": 10} and d["store"] == 10
    assert d["transfers"][0]["received_by_name"] == "Store One"
    got = (await flow.http.get(f"{BASE}/{ret['id']}", headers=_h(flow.team.exec))).json()
    assert got["handover"]["status"] == "CREDIT_NOTES"
    assert {"CARTON_SLIPS_MADE", "GOODS_HANDED_OVER"} <= {e["event_code"] for e in got["events"]}


# --- scenario 2 · damaged goods and the vendor -----------------------------------------------------  # noqa: E501
async def test_damaged_pieces_go_to_ri_and_to_the_vendor(flow: Flow) -> None:
    flow.eligible()
    await flow.entry({"DAMAGED": 5})
    d = await flow.ri_all(await flow.handover(await flow.slips()))
    assert d["packaging"] == [] and flow.stock() == {"ECOM_RI_GOODS": 5}
    (e,) = d["ri_entries"]
    assert (e["vendor_state"], e["vendor_pending"], e["available"]) == ("NOT_SENT", 5, 5)

    ledger = f"{API}/ledger"
    found = await flow.get(flow.team.ri, ledger, vendor_only=True)
    assert [t["vendor_pending"] for t in found["totals"]] == [5, 0, 0] and found["can_act"]
    send = f"{API}/vendor-dispatches"
    body = {
        "vendor_name": "Omega Service",
        "challan_no": "CH-1",
        "sent_on": date.today().isoformat(),
        "lines": [{"id": e["id"], "qty": 6}],
    }
    await flow.refused(flow.team.ri, send, body, "VALIDATION_FAILED")  # more than available
    body["lines"][0]["qty"] = 4
    await flow.refused(flow.team.exec, send, body, "PERMISSION_DENIED")
    out = await flow.post(flow.team.ri, send, body)
    v = out["rows"][0]
    assert (v["sent"], v["pending"], v["state"]) == (4, 4, "AWAITING_RETURN")
    assert flow.stock() == {"ECOM_RI_GOODS": 1, "DEPT_SEND_TO_VENDOR": 4}

    back = f"{send}/{v['id']}/receipts"
    today = date.today().isoformat()
    lines = [{"id": e["id"], "qty": 3}]
    out = await flow.post(flow.team.ri, back, {"received_on": today, "lines": lines})
    assert (out["rows"][0]["pending"], out["rows"][0]["state"]) == (1, "PARTIALLY_RECEIVED")
    await flow.refused(
        flow.team.ri, back, {"received_on": today, "lines": lines}, "VALIDATION_FAILED"
    )
    # Back from the vendor is not Good: RI checks it first.
    assert flow.stock() == {"ECOM_RI_GOODS": 4, "DEPT_SEND_TO_VENDOR": 1}
    check = f"{ledger}/{e['id']}/vendor-check"
    await flow.refused(flow.team.ri, check, {"ok_qty": 4, "faulty_qty": 0}, "ECOM_RI_BALANCE")
    out = await flow.post(flow.team.ri, check, {"ok_qty": 2, "faulty_qty": 1})
    assert (out["entry"]["available"], out["entry"]["to_check"], out["entry"]["at_vendor"]) == (
        2,
        0,
        1,
    )
    assert out["entry"]["vendor_pending"] == 1  # never sent; the faulty piece stays with RI
    assert [m["kind"] for m in out["moves"]] == [
        "RECEIVED",
        "VENDOR_SENT",
        "VENDOR_RECEIVED",
        "VENDOR_FAULTY",
        "VENDOR_OK",
    ]
    d = await flow.get(flow.pack)
    assert [(p["source"], p["handed_qty"]) for p in d["packaging"]] == [("VENDOR", 2)]
    d = await flow.to_store(await flow.packaged(d))
    assert flow.stock() == {"ECOM_RI_GOODS": 2, "DEPT_SEND_TO_VENDOR": 1, "MAIN_STORE": 2}


# --- scenarios 3 and 4 · other brand, wrong product ------------------------------------------------  # noqa: E501
async def test_other_brand_and_wrong_product_stay_separate(flow: Flow) -> None:
    await flow.entry({"GOOD": 2})
    wrong = await flow.entry({"WRONG_PRODUCT": 1}, ours=False, name="Omron thermometer")
    other = await flow.entry({"OTHER_BRAND": 2}, ours=False)
    d = await flow.slips()
    assert sorted((s["quality_code"], s["qty"]) for s in d["slips"]) == [
        ("GOOD", 2),
        ("OTHER_BRAND", 2),
        ("WRONG_PRODUCT", 1),
    ]
    res = await flow.http.post(
        f"{D}/slips/print",
        json={"categories": ["GOOD", "DIFFERENT"]},
        headers=_h(flow.team.exec),
    )
    assert "Omron thermometer" in " ".join(_pdf_text(res.content).split())
    d = await flow.ri_all(await flow.handover(d))
    assert flow.stock() == {}  # not our product, never our stock
    seen = {e["quality_code"]: e for e in d["ri_entries"]}
    assert seen["WRONG_PRODUCT"]["return_no"] == wrong["return_no"]
    assert seen["WRONG_PRODUCT"]["product_name"] == "Omron thermometer"
    assert seen["OTHER_BRAND"]["return_no"] == other["return_no"]
    assert all(not e["vendor_eligible"] and e["vendor_state"] is None for e in seen.values())
    only = await flow.get(flow.team.ri, f"{API}/ledger", quality="OTHER_BRAND")
    assert [r["quality_code"] for r in only["rows"]] == ["OTHER_BRAND"]
    slip = next(s for s in d["slips"] if s["quality_code"] == "OTHER_BRAND")
    by_slip = await flow.get(flow.team.ri, f"{API}/ledger", q=slip["slip_no"])
    assert [r["return_no"] for r in by_slip["rows"]] == [other["return_no"]]
    body = {
        "vendor_name": "Omega",
        "challan_no": "1",
        "sent_on": date.today().isoformat(),
        "lines": [{"id": seen["OTHER_BRAND"]["id"], "qty": 1}],
    }
    err = await flow.refused(flow.team.ri, f"{API}/vendor-dispatches", body, "VALIDATION_FAILED")
    assert "may not be sent" in err["message"]


# --- scenario 5 · partial packaging --------------------------------------------------------------
async def test_packaging_not_available_stays_pending(flow: Flow) -> None:
    await flow.entry({"GOOD": 20})
    d = await flow.handover(await flow.slips())
    (p,) = d["packaging"]
    one = [{"id": p["id"], "qty": 21}]
    await flow.refused(flow.pack, f"{D}/packaging/receive", {"lines": one}, "VALIDATION_FAILED")
    one[0]["qty"] = 19
    err = await flow.refused(
        flow.pack, f"{D}/packaging/receive", {"lines": one}, "VALIDATION_FAILED"
    )
    assert "say why 1" in err["message"]
    one[0]["qty"] = 20
    await flow.post(flow.pack, f"{D}/packaging/receive", {"lines": one})
    split = {"id": p["id"], "packaged_qty": 15, "not_available_qty": 4}
    await flow.refused(flow.pack, f"{D}/packaging/outcome", {"lines": [split]}, "VALIDATION_FAILED")
    split |= {"not_available_qty": 5, "remarks": "No blister"}
    d = await flow.post(flow.pack, f"{D}/packaging/outcome", {"lines": [split]})
    assert flow.stock() == {"DEPT_REPACKAGING": 15, "ECOM_PACKAGING_PENDING": 5}
    d = await flow.to_store(d)
    assert flow.stock() == {"MAIN_STORE": 15, "ECOM_PACKAGING_PENDING": 5}
    assert (d["stage"], d["not_available"]) == ("IN_PROGRESS", 5)
    pending = f"{D}/packaging/pending-packed"
    await flow.refused(
        flow.pack, pending, {"lines": [{"id": p["id"], "qty": 6}]}, "VALIDATION_FAILED"
    )
    d = await flow.post(flow.pack, pending, {"lines": [{"id": p["id"], "qty": 5}]})
    await flow.to_store(d)
    assert flow.stock() == {"MAIN_STORE": 20}


async def test_store_shortage_is_a_discrepancy_until_resolved(flow: Flow) -> None:
    await flow.entry({"GOOD": 6})
    d = await flow.to_store(await flow.packaged(await flow.handover(await flow.slips())), short=2)
    assert (d["discrepancy"], d["store"]) == (2, 4)
    assert flow.stock() == {"MAIN_STORE": 4, "DEPT_REPACKAGING": 2}
    line = d["transfers"][0]["lines"][0]
    fix = f"{API}/store-transfer-lines/{line['id']}/resolve"
    await flow.refused(
        flow.pack, fix, {"resolution": "MISSING", "note": "gone"}, "PERMISSION_DENIED"
    )
    d = await flow.post(flow.store, fix, {"resolution": "RETURNED", "note": "Still in Packaging"})
    assert d["packaging"][0]["ready_qty"] == 2 and d["discrepancy"] == 0
    d = await flow.to_store(d, short=1)
    line = next(t for t in d["transfers"] if t["lines"][0]["qty"] == 2)["lines"][0]
    d = await flow.post(
        flow.store,
        f"{API}/store-transfer-lines/{line['id']}/resolve",
        {"resolution": "MISSING", "note": "Not found"},
    )
    assert flow.stock() == {"MAIN_STORE": 5} and d["packaging"][0]["missing_qty"] == 1
    assert d["stage"] == "CREDIT_NOTES"


# --- scenario 6 · Accounts ---------------------------------------------------------------------------  # noqa: E501
async def test_more_credited_than_stored(flow: Flow) -> None:
    """CN 10, store 8 -> -2 Received Damaged; later one comes back from the vendor -> +1."""
    flow.eligible()
    ret = await flow.entry({"GOOD": 8, "DAMAGED": 2})
    d = await flow.handover(await flow.slips())
    await flow.refused(flow.team.accounts, f"{RECON}/adjustments", {}, "ECOM_DATE_OPEN")
    d = await flow.to_store(await flow.packaged(d))
    d = await flow.ri_all(d)
    err = await flow.refused(flow.team.accounts, f"{RECON}/adjustments", {}, "ECOM_DATE_OPEN")
    assert err["details"] == {"unanswered": 1}
    await flow.answer(ret, "REFUND", 10, "ECN-121-1")
    # The Credit Note alone put nothing into the store.
    r = await flow.get(flow.team.accounts, RECON)
    assert _figures(r) == (10, 8, 2, 0, 0, 10, 8, 0) and r["can_post"]
    assert [(p["head_code"], p["qty"]) for p in r["proposal"]] == [("RECEIVED_DAMAGED", -2)]
    await flow.refused(flow.team.exec, f"{RECON}/adjustments", {}, "PERMISSION_DENIED")
    key = _key()
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {"note": "Tally 1"}, key=key)
    assert _figures(r)[-1] == -2 and r["stage"] == "DONE" and not r["can_post"]
    line = r["adjustments"][0]["lines"][0]
    assert (line["cn"], line["store"], line["qty"], line["value"]) == (10, 8, -2, "0.00")
    assert line["head_label"] == "Received Damaged"
    assert (
        await flow.post(flow.team.accounts, f"{RECON}/adjustments", {"note": "Tally 1"}, key=key)
    ) == r
    await flow.refused(flow.team.accounts, f"{RECON}/adjustments", {}, "ECOM_ALREADY_POSTED")
    assert flow.stock()["MAIN_STORE"] == 8  # a posting moves no stock
    got = (await flow.http.get(f"{BASE}/{ret['id']}", headers=_h(flow.team.exec))).json()
    assert got["status"] == "CLOSED"

    e = d["ri_entries"][0]
    today = date.today().isoformat()
    out = await flow.post(
        flow.team.ri,
        f"{API}/vendor-dispatches",
        {
            "vendor_name": "Omega",
            "challan_no": "2",
            "sent_on": today,
            "lines": [{"id": e["id"], "qty": 1}],
        },
    )
    await flow.post(
        flow.team.ri,
        f"{API}/vendor-dispatches/{out['rows'][0]['id']}/receipts",
        {"received_on": today, "lines": [{"id": e["id"], "qty": 1}]},
    )
    await flow.post(
        flow.team.ri, f"{API}/ledger/{e['id']}/vendor-check", {"ok_qty": 1, "faulty_qty": 0}
    )
    await flow.to_store(await flow.packaged(await flow.get(flow.pack)))
    r = await flow.get(flow.team.accounts, RECON)
    assert r["stage"] == "ACCOUNTS"
    assert [(p["head_code"], p["qty"]) for p in r["proposal"]] == [("VENDOR_REPAIRED", 1)]
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert _figures(r)[-3:] == (10, 9, -1)

    # Reversal: Super Admin, with a reason, the last posting first, each once.
    first, second = (a["id"] for a in r["adjustments"])
    rev = f"{API}/adjustments/{{}}/reverse"
    why = {"reason": "Posted on the wrong day"}
    await flow.refused(flow.team.accounts, rev.format(second), why, "PERMISSION_DENIED")
    await flow.refused(flow.admin, rev.format(first), why, "ECOM_INVALID_STATE")
    await flow.post(flow.admin, rev.format(second), why)
    r = await flow.post(flow.admin, rev.format(first), why)
    assert _figures(r)[-1] == 0 and r["stage"] == "ACCOUNTS"
    assert [a["kind"] for a in r["adjustments"]] == ["POST", "POST", "REVERSAL", "REVERSAL"]
    await flow.refused(flow.admin, rev.format(first), why, "ECOM_INVALID_STATE")
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert _figures(r)[-3:] == (10, 9, -1) and r["stage"] == "DONE"


async def test_more_stored_than_credited_and_equal(flow: Flow) -> None:
    """Two returns: CN 8 + 0, store 10 -> +2 at value 0. All in one date, one product."""
    credited = await flow.entry({"GOOD": 8})
    replaced = await flow.entry({"GOOD": 2})
    await flow.to_store(await flow.packaged(await flow.handover(await flow.slips())))
    await flow.answer(credited, "REFUND", 8, "ECN-121-2")
    await flow.answer(replaced, "FREE_REPLACEMENT", 2)
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert _figures(r) == (10, 10, 0, 0, 0, 8, 10, 2)
    line = r["adjustments"][0]["lines"][0]
    assert (line["head_code"], line["qty"], line["value"]) == ("EXCESS_RECEIVED", 2, "0.00")
    assert {x["cn_no"]: x["cn"] for x in r["returns"]} == {"ECN-121-2": 8, None: 0}

    # List and export show the same numbers.
    listed = await flow.get(
        flow.team.accounts, f"{API}/reconciliation", date_from=str(DAY), date_to=str(DAY)
    )
    assert _figures(listed["rows"][0]) == _figures(r) == _figures(listed["total"])
    for by, first in (("date", 1), ("product", 3)):
        res = await flow.http.get(
            f"{API}/reconciliation/export.xlsx",
            params={"date_from": str(DAY), "date_to": str(DAY), "by": by},
            headers=_h(flow.team.accounts),
        )
        assert res.status_code == 200, res.text
        rows = list(load_workbook(io.BytesIO(res.content))["Report"].iter_rows(values_only=True))
        shown = rows[1][first:]
        assert (*shown[:5], *shown[6:9]) == _figures(r)


async def test_equal_quantities_post_without_a_difference(flow: Flow) -> None:
    ret = await flow.entry({"GOOD": 3})
    await flow.to_store(await flow.packaged(await flow.handover(await flow.slips())))
    await flow.answer(ret, "REFUND", 3, "ECN-121-3")
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert _figures(r)[-3:] == (3, 3, 0) and r["stage"] == "DONE"
    assert [(x["head_code"], x["qty"]) for x in r["adjustments"][0]["lines"]] == [(None, 0)]


async def test_heads_follow_the_recorded_quality(flow: Flow) -> None:
    """Other brand, wrong product and a missing piece have their own heads."""
    ret = await flow.entry({"GOOD": 5, "WRONG_PRODUCT": 2})
    brand = await flow.entry({"OTHER_BRAND": 1}, ours=False)
    d = await flow.ri_all(await flow.handover(await flow.slips()))
    d = await flow.to_store(await flow.packaged(d), short=1)
    line = d["transfers"][0]["lines"][0]
    await flow.post(
        flow.store,
        f"{API}/store-transfer-lines/{line['id']}/resolve",
        {"resolution": "MISSING", "note": "Not found"},
    )
    await flow.answer(ret, "REFUND", 7, "ECN-121-4")
    await flow.answer(brand, "REFUND", 1, "ECN-121-5")
    r = await flow.get(flow.team.accounts, RECON)
    assert {p["head_code"]: p["qty"] for p in r["proposal"]} == {
        "RECEIVED_OTHER_BRAND": -1,
        "RECEIVED_WRONG_PRODUCT": -2,
        "SHORT_RECEIVED": -1,
    }
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert _figures(r)[-3:] == (8, 4, -4)


# --- quality at the gate, review and corrections ---------------------------------------------------  # noqa: E501
async def test_gate_records_the_quality_of_every_piece(flow: Flow) -> None:
    for qualities, ours in (
        ([], True),
        ([{"quality_code": "GOOD", "qty": 1}], True),
        ([{"quality_code": "GOOD", "qty": 3}], True),
        ([{"quality_code": "GOOD", "qty": 1}, {"quality_code": "GOOD", "qty": 1}], True),
        ([{"quality_code": "WRONG_PRODUCT", "qty": 2}], True),  # what was found?
        ([{"quality_code": "OTHER_BRAND", "qty": 2, "found_desc": "Omron"}], True),  # DEC-123
        ([{"quality_code": "GOOD", "qty": 2}], False),
    ):
        item = _item(flow.product if ours else None, qty=2, qualities=qualities)
        res = await flow.http.post(
            BASE,
            json=_payload(None, entry_date=DAY.isoformat(), items=[item]),
            headers=_h(flow.team.gate, _key()),
        )
        assert res.status_code == 422, (qualities, res.text)
        assert "items.0.qualities" in res.json()["error"]["details"]


async def test_review_before_and_correction_after_the_handover(flow: Flow) -> None:
    ret = await flow.entry({"GOOD": 10})
    item = ret["items"][0]["id"]
    url = f"{D}/qualities"

    def split(good: int, damaged: int, reason: str | None = "Counted again") -> dict[str, Any]:
        rows = [("GOOD", good), ("DAMAGED", damaged)]
        return {
            "items": [
                {
                    "item_id": item,
                    "qualities": [{"quality_code": c, "qty": n} for c, n in rows if n],
                }
            ],
            "reason": reason,
        }

    await flow.refused(flow.team.exec, url, split(9, 1), "PERMISSION_DENIED")
    await flow.refused(flow.team.gate, url, split(9, 1, None), "VALIDATION_FAILED")
    await flow.refused(flow.team.gate, url, split(9, 2), "VALIDATION_FAILED")
    d = await flow.post(flow.team.gate, url, split(9, 1))
    assert (d["good"], d["damaged"]) == (9, 1)

    d = await flow.slips()
    await flow.refused(flow.team.gate, url, split(8, 2), "ECOM_INVALID_STATE")
    fix: dict[str, Any] = {
        "item_id": item,
        "from_quality": "GOOD",
        "to_quality": "DAMAGED",
        "qty": 2,
        "reason": "Cracked display seen in Packaging",
    }
    url = f"{API}/corrections"
    await flow.refused(flow.admin, url, fix, "ECOM_INVALID_STATE")  # still on an open slip
    d = await flow.ri_all(await flow.handover(d))
    await flow.refused(flow.admin, url, fix, "ECOM_INVALID_STATE")  # Packaging has not got it
    line = d["packaging"][0]["id"]
    await flow.post(flow.pack, f"{D}/packaging/receive", {"lines": [{"id": line, "qty": 9}]})
    await flow.refused(flow.team.gate, url, fix, "PERMISSION_DENIED")
    d = await flow.post(flow.admin, url, fix)
    assert (d["good"], d["damaged"], d["packaging"][0]["corrected_out"]) == (7, 3, 2)
    assert flow.stock() == {"DEPT_REPACKAGING": 7, "ECOM_RI_GOODS": 3}
    # ... and back again: a new line for Packaging, moved when it is received.
    d = await flow.post(
        flow.admin, url, {**fix, "from_quality": "DAMAGED", "to_quality": "GOOD", "qty": 1}
    )
    assert (d["good"], d["damaged"]) == (8, 2)
    new = next(p for p in d["packaging"] if p["source"] == "CORRECTION")
    await flow.post(flow.pack, f"{D}/packaging/receive", {"lines": [{"id": new["id"], "qty": 1}]})
    assert flow.stock() == {"DEPT_REPACKAGING": 8, "ECOM_RI_GOODS": 2}
    # Damaged -> Wrong Product: not ours, so it leaves our stock. Never Other Brand (DEC-123).
    to_other = {**fix, "from_quality": "DAMAGED", "to_quality": "WRONG_PRODUCT", "qty": 1}
    brand = {**to_other, "to_quality": "OTHER_BRAND", "found_desc": "Omron device"}
    await flow.refused(flow.admin, url, brand, "VALIDATION_FAILED")
    await flow.refused(flow.admin, url, to_other, "VALIDATION_FAILED")
    d = await flow.post(flow.admin, url, {**to_other, "found_desc": "Omron device"})
    assert (d["damaged"], d["wrong_product"], flow.stock()["ECOM_RI_GOODS"]) == (1, 1, 1)
    log = fetch_all(
        as_admin(flow.conn),
        "select source, reason from public.ecom_quality_changes where item_id = :i "
        "order by created_at",
        i=item,
    )
    assert [r["source"] for r in log].count("CORRECTION") == 3
    assert sum(1 for r in log if r["reason"] is None) == 1  # the gate entry itself


async def test_slips_can_be_voided_until_the_handover(flow: Flow) -> None:
    ret = await flow.entry({"GOOD": 2})
    late = _payload(flow.product, order_id="LATE-121", entry_date=DAY.isoformat())
    d = await flow.slips()
    res = await flow.http.post(BASE, json=late, headers=_h(flow.team.gate, _key()))
    assert res.status_code == 422 and "entry_date" in res.json()["error"]["details"]
    d = await flow.post(flow.team.exec, f"{D}/slips/void", {"reason": "One parcel forgotten"})
    assert d["slips"] == [] and d["stage"] == "SLIPS" and d["batch_no"] is None
    await _submitted(flow.http, flow.storage, flow.team.gate, late)
    d = await flow.slips()
    assert d["orders"] == 2 and sum(s["qty"] for s in d["slips"]) == 4
    d = await flow.handover(d)
    await flow.refused(
        flow.team.exec, f"{D}/slips/void", {"reason": "Too late"}, "ECOM_INVALID_STATE"
    )
    res = await flow.http.post(
        f"{BASE}/{ret['id']}/void", json={"reason": "Wrong"}, headers=_h(flow.admin, _key())
    )
    assert res.status_code == 409, res.text


async def test_drafts_and_old_flow_hold_the_slips(flow: Flow) -> None:
    await flow.entry({"GOOD": 1})
    res = await flow.http.post(
        BASE,
        json=_payload(flow.product, order_id="DRAFT-121", entry_date=DAY.isoformat()),
        headers=_h(flow.team.gate, _key()),
    )
    assert res.status_code == 201, res.text
    err = await flow.refused(flow.team.exec, f"{D}/slips", {}, "ECOM_DATE_HAS_DRAFTS")
    assert err["details"]["returns"] == [res.json()["ecommerce_return"]["return_no"]]
    res = await flow.http.get(f"{API}/days/2015-01-01", headers=_h(flow.team.exec))
    assert res.status_code == 404


# --- scenario 8 · permissions and My Work ------------------------------------------------------------  # noqa: E501
async def test_every_role_sees_only_its_own_step(flow: Flow) -> None:
    async def mine(token: str) -> bool:
        res = await flow.http.get("/api/v1/me/journey/ECOM_HANDOVER", headers=_h(token))
        return res.status_code == 200 and any(
            i["gs_no"] == DAY.isoformat() for i in res.json()["items"]
        )

    tm = flow.team
    everyone = [tm.gate, tm.exec, flow.pack, tm.ri, flow.store, tm.accounts]

    async def only(*tokens: str) -> None:
        assert [t for t in everyone if await mine(t)] == [t for t in everyone if t in tokens]

    ret = await flow.entry({"GOOD": 1, "DAMAGED": 1})
    await only(tm.exec)
    d = await flow.handover(await flow.slips())
    await only(flow.pack, tm.ri)
    d = await flow.ri_all(d)
    await only(flow.pack)
    d = await flow.packaged(d)
    d = await flow.post(
        flow.pack,
        f"{D}/packaging/to-store",
        {"lines": [{"id": d["packaging"][0]["id"], "qty": 1}]},
    )
    await only(flow.store)
    t = d["transfers"][0]
    body = {"lines": [{"id": t["lines"][0]["id"], "qty": 1}]}
    receive = f"{API}/store-transfers/{t['id']}/receive"
    await flow.refused(flow.pack, receive, body, "PERMISSION_DENIED")
    await flow.post(flow.store, receive, body)
    await flow.refused(flow.store, receive, body, "ECOM_TRANSFER_DONE")
    await only()
    await flow.answer(ret, "FREE_REPLACEMENT", 2)
    await only(tm.accounts)
    await flow.post(tm.accounts, f"{RECON}/adjustments", {})
    await only()

    # The Technician has nothing to do with online returns any more.
    for url in (D, f"{API}/ledger", f"{API}/reconciliation"):
        assert (await flow.http.get(url, headers=_h(flow.tech))).status_code == 403
    assert (await flow.http.get(f"{API}/ledger", headers=_h(flow.pack))).status_code == 403
    res = await flow.http.post(f"{D}/ri/receive", json={"lines": []}, headers=_h(tm.other_store))
    assert res.status_code in (403, 422)


async def test_vendor_rules_have_one_place(flow: Flow) -> None:
    url = f"{API}/vendor-rules"
    body = {"product_id": str(flow.product["id"]), "eligible": True}
    res = await flow.http.put(url, json=body, headers=_h(flow.team.ri, _key()))
    assert res.status_code == 403
    res = await flow.http.put(url, json=body, headers=_h(flow.admin, _key()))
    assert res.status_code == 200, res.text
    assert [p["code"] for p in res.json()["products"]].count(flow.product["code"]) == 1
    await flow.entry({"DAMAGED": 1})
    d = await flow.handover(await flow.slips())
    assert d["ri_entries"][0]["vendor_eligible"]
    res = await flow.http.put(url, json={**body, "eligible": None}, headers=_h(flow.admin, _key()))
    assert flow.product["code"] not in [p["code"] for p in res.json()["products"]]
    res = await flow.http.put(url, json={"eligible": True}, headers=_h(flow.admin, _key()))
    assert res.status_code == 422


# --- DB guards: direct writes, also by a Super Admin -------------------------------------------------  # noqa: E501
async def test_db_guards(flow: Flow, users: UserFactory) -> None:
    conn = as_admin(flow.conn)
    flow.eligible()

    def refused(match: str, actor: uuid.UUID, sql: str, **p: Any) -> None:
        users.set_actor(actor)
        with pytest.raises(DBAPIError, match=match), conn.begin_nested():
            conn.execute(text(sql), p)
            conn.execute(text("set constraints all immediate"))
        conn.execute(text("set constraints all deferred"))
        users.set_actor(None)

    ret = await flow.entry({"GOOD": 4, "DAMAGED": 2})
    item = ret["items"][0]["id"]
    admin, gate, execu = flow.admin_id, flow.team.gate_id, flow.team.exec_id
    quality = (
        "update public.ecom_item_qualities set qty = 3 where item_id=:i and quality_code='GOOD'"
    )
    refused("ECOM_QUALITY_SUM", gate, quality, i=item)
    refused("ECOM_FORBIDDEN", execu, quality, i=item)
    refused(
        "ECOM_QUALITY_FOUND",
        gate,
        "insert into public.ecom_item_qualities (return_id, item_id, quality_code, qty) "
        "values (:r, :i, 'WRONG_PRODUCT', 1)",
        r=ret["id"],
        i=item,
    )
    refused(
        "ECOM_QUALITY_OURS",  # DEC-123
        gate,
        "insert into public.ecom_item_qualities (return_id, item_id, quality_code, qty, found_desc)"
        " values (:r, :i, 'OTHER_BRAND', 1, 'Omron')",
        r=ret["id"],
        i=item,
    )
    batch = "insert into public.ecom_batches (batch_no, entry_date) values ('OGD/T', :d)"
    refused("ECOM_FORBIDDEN", gate, batch, d=DAY)
    refused("ECOM_SLIPS_INCOMPLETE", admin, batch, d=DAY)  # no slips for the classified pieces

    d = await flow.slips()
    bid = fetch_all(conn, "select id from public.ecom_batches where entry_date=:d", d=DAY)[0]["id"]
    refused("ecom_batches_one_per_date", admin, batch, d=DAY)
    refused("ECOM_FORBIDDEN", gate, quality, i=item)  # on slips now
    refused(
        "ECOM_DATE_HANDED_OVER",
        gate,
        "insert into public.ecommerce_returns (return_no, entry_date, platform_code, "
        "platform_label, order_id, qty, qc_routing_code, qc_routing_label) select 'LATE/1', "
        "entry_date, platform_code, platform_label, 'LATE-2', qty, qc_routing_code, "
        "qc_routing_label from public.ecommerce_returns where id = :r",
        r=ret["id"],
    )
    refused(
        "ECOM_RETURN_IMMUTABLE",
        admin,
        "update public.ecommerce_returns set batch_id = null where id = :r",
        r=ret["id"],
    )
    refused(
        "cannot be voided",
        admin,
        "update public.ecommerce_returns set status='VOIDED', voided_at=now(), voided_by=:u, "
        "void_reason='x' where id = :r",
        r=ret["id"],
        u=admin,
    )
    refused(
        "ECOM_HANDOVER_INCOMPLETE",
        admin,
        "with h as (insert into public.ecom_goods_handovers (handover_no, batch_id) "
        "values ('OGH/T', :b) returning id) select 1 from h",
        b=bid,
    )
    d = await flow.handover(d)
    slip = d["slips"][0]["id"]
    refused(
        "ECOM_SLIP_DONE",
        admin,
        "update public.ecom_carton_slips set status='OPEN', handover_id=null where id=:s",
        s=slip,
    )
    refused(
        "ECOM_INVALID_STATE|ECOM_IMMUTABLE",
        admin,
        "update public.ecom_batches set status='VOIDED', voided_at=now(), voided_by=:u, "
        "void_reason='test' where id=:b",
        b=bid,
        u=admin,
    )
    line, entry = d["packaging"][0]["id"], d["ri_entries"][0]["id"]
    got = (
        "update public.ecom_packaging_lines set received_qty=4, received_at=now(), received_by=:u "
        "where id=:l"
    )
    refused("ECOM_FORBIDDEN", execu, got, l=line, u=execu)
    refused("ECOM_STOCK_MISMATCH", admin, got, l=line, u=admin)  # counted in without stock
    refused("ECOM_STOCK_MISMATCH", flow.pack_id, got, l=line, u=flow.pack_id)

    d = await flow.ri_all(await flow.packaged(d, not_available=1))
    refused(
        "ecom_packaging_lines_split",
        admin,
        "update public.ecom_packaging_lines set packaged_qty = 4 where id=:l",
        l=line,
    )
    refused(
        "ECOM_STOCK_MISMATCH",
        admin,
        "update public.ecom_packaging_lines set packaged_qty = 4, pna_qty = 0 where id=:l",
        l=line,
    )
    refused(
        "ECOM_IMMUTABLE",
        admin,
        "update public.ecom_packaging_lines set received_qty = 3, receive_note='x' where id=:l",
        l=line,
    )
    ledger = "insert into public.ecom_ri_ledger (entry_id, kind, qty) values (:e, :k, :q)"
    refused("ECOM_RI_RECEIPT", admin, ledger, e=entry, k="RECEIVED", q=2)
    refused("ECOM_RI_BALANCE", admin, ledger, e=entry, k="CORRECTED_OUT", q=3)
    refused("ECOM_RI_BALANCE", admin, ledger, e=entry, k="VENDOR_OK", q=1)
    refused("ECOM_STOCK_MISMATCH", admin, ledger, e=entry, k="CORRECTED_OUT", q=1)
    # G-04: a damaged piece never reaches the Main Store.
    users.set_actor(admin)
    with pytest.raises(DBAPIError, match="G-04"), conn.begin_nested():
        conn.execute(
            text(
                "select rms_private.rms_move_stock(e.lot_id, b.location_id, l.id, 1, "
                "'TRANSFER_IN', 't', null, :k, null, null) from public.ecom_ri_entries e "
                "join public.stock_balances b on b.lot_id = e.lot_id and b.qty > 0 "
                "join public.inventory_locations l on l.code = 'MAIN_STORE' where e.id = :e"
            ),
            {"e": entry, "k": _key()},
        )
    users.set_actor(None)
    refused(
        "ECOM_DATE_OPEN",
        admin,
        "insert into public.ecom_adjustments (adjustment_no, batch_id, kind) "
        "values ('OGA/T', :b, 'POST')",
        b=bid,
    )
    refused(
        "ECOM_NOT_SETTLED|ECOM_INVALID_TRANSITION",
        admin,
        "update public.ecommerce_returns set status='CLOSED', closed_at=now() where id=:r",
        r=ret["id"],
    )
    for table in (
        "ecom_batches",
        "ecom_carton_slips",
        "ecom_carton_slip_items",
        "ecom_goods_handovers",
        "ecom_packaging_lines",
        "ecom_ri_entries",
        "ecom_ri_ledger",
        "ecom_quality_changes",
        "ecom_packaging_records",
    ):
        refused("ECOM_IMMUTABLE", admin, f"delete from public.{table}")  # noqa: S608
    for table in ("ecom_quality_changes", "ecom_carton_slip_items"):
        refused("ECOM_IMMUTABLE", admin, f"update public.{table} set return_id = null")  # noqa: S608  # noqa: E501


async def test_db_guards_of_the_posting(flow: Flow, users: UserFactory) -> None:
    conn = as_admin(flow.conn)
    ret = await flow.entry({"GOOD": 3})
    await flow.to_store(await flow.packaged(await flow.handover(await flow.slips())))
    await flow.answer(ret, "FREE_REPLACEMENT", 3)
    bid = fetch_all(conn, "select id from public.ecom_batches where entry_date=:d", d=DAY)[0]["id"]

    def post(actor: uuid.UUID, qty: int | None, match: str) -> None:
        users.set_actor(actor)
        with pytest.raises(DBAPIError, match=match), conn.begin_nested():
            aid = conn.execute(
                text(
                    "insert into public.ecom_adjustments (adjustment_no, batch_id, kind) "
                    "values ('OGA/T', :b, 'POST') returning id"
                ),
                {"b": bid},
            ).scalar_one()
            if qty is not None:
                conn.execute(
                    text(
                        "insert into public.ecom_adjustment_lines (adjustment_id, product_id, "
                        "product_name, cn_qty, store_qty, head_code, qty) "
                        "values (:a, :p, 'x', 0, 3, 'EXCESS_RECEIVED', :q)"
                    ),
                    {"a": aid, "p": flow.product["id"], "q": qty},
                )
            conn.execute(text("set constraints all immediate"))
        conn.execute(text("set constraints all deferred"))
        users.set_actor(None)

    post(flow.team.exec_id, 3, "ECOM_FORBIDDEN")
    post(flow.admin_id, None, "ECOM_ADJUSTMENT_MISMATCH")
    post(flow.admin_id, 2, "ECOM_ADJUSTMENT_MISMATCH")


async def test_answer_after_the_posting_closes_the_return(flow: Flow) -> None:
    """A different product does not hold the date; its own answer closes it later."""
    ours = await flow.entry({"GOOD": 1})
    other = await flow.entry({"WRONG_PRODUCT": 1}, ours=False)
    d = await flow.ri_all(await flow.handover(await flow.slips()))
    await flow.to_store(await flow.packaged(d))
    await flow.answer(ours, "FREE_REPLACEMENT", 1)
    r = await flow.post(flow.team.accounts, f"{RECON}/adjustments", {})
    assert r["stage"] == "DONE"
    await flow.answer(other, "FREE_REPLACEMENT", 1)
    got = (await flow.http.get(f"{BASE}/{other['id']}", headers=_h(flow.team.exec))).json()
    assert got["status"] == "CLOSED"


# --- scenario 7 · historical data ----------------------------------------------------------------
MIGRATE = Path(__file__).parents[3] / "scripts" / "dec121" / "migrate.sql"


async def test_history_moves_only_what_is_certain(flow: Flow) -> None:
    """28 December: one product all Good, one split by the Technician, one different product."""
    conn, old = flow.conn, date(2026, 12, 28)
    other = dict(
        fetch_all(
            conn,
            "select id, code, name from public.products where is_active and id <> :id "
            "order by code limit 1",
            id=flow.product["id"],
        )[0]
    )
    sure = [await flow.entry({"GOOD": 5}), await flow.entry({"GOOD": 2})]
    split = await flow.entry({"GOOD": 3}, product=other)
    strange = await flow.entry({"WRONG_PRODUCT": 1}, ours=False)
    today = await flow.entry({"GOOD": 4})
    ids = [r["id"] for r in (*sure, split, strange)]

    # The state the retired Technician flow left behind (its guards refuse new rows now).
    c = as_admin(conn)
    c.execute(text("set local session_replication_role = replica"))
    c.execute(
        text("delete from public.ecom_item_qualities where return_id = any(cast(:i as uuid[]))"),
        {"i": ids},
    )
    hand = c.execute(
        text(
            "insert into public.ecommerce_handovers (handover_no, entry_date, status, orders, qty,"
            " issued_by, received_at, received_by, categorised_at, categorised_by)"
            " values ('EGH/T/1', :d, 'CATEGORISED', 4, 11, :u, now(), :u, now(), :u) returning id"
        ),
        {"d": old, "u": flow.admin_id},
    ).scalar_one()
    c.execute(
        text(
            "update public.ecommerce_returns set entry_date = :d, handover_id = :h "
            "where id = any(cast(:i as uuid[]))"
        ),
        {"d": old, "h": hand, "i": ids},
    )
    place = c.execute(
        text("select id from public.inventory_locations where code = 'DEPT_TECHNICIAN_REPAIR'")
    ).scalar_one()
    for n, (p, qty, vendor) in enumerate(((flow.product, 7, 0), (other, 3, 1)), 1):
        with Session(bind=conn, join_transaction_mode="create_savepoint") as s:
            stock_item = ledger_service.finished_good_item(s, p["id"], flow.admin_id)
            s.commit()
        lot = c.execute(
            text(
                "insert into public.stock_lots (stock_item_id, condition_class,"
                " ecommerce_handover_id) values (:i, 'AS_RECEIVED', :h) returning id"
            ),
            {"i": stock_item, "h": hand},
        ).scalar_one()
        c.execute(
            text(
                "insert into public.ecommerce_handover_lines (handover_id, line_no, product_id,"
                " product_code, product_name, platform_qty, qty, lot_id, tech_received_qty,"
                " good_qty, damaged_qty, vendor_qty)"
                " values (:h, :n, :p, :code, :name, '{}', :q, :lot, :q, :good, 0, :v)"
            ),
            {
                "h": hand, "n": n, "p": p["id"], "code": p["code"], "name": p["name"],
                "q": qty, "lot": lot, "good": qty - vendor, "v": vendor,
            },
        )  # fmt: skip
        c.execute(
            text(
                "select rms_private.rms_move_stock(:lot, null, :to, :q, 'RECEIPT', 'TEST', :h,"
                " :k, :u, null)"
            ),
            {"lot": lot, "to": place, "q": qty, "h": hand, "k": f"t:{lot}", "u": flow.admin_id},
        )
    c.execute(text("set local session_replication_role = origin"))
    before = fetch_all(conn, "select * from public.ecommerce_returns order by id")
    where = f"{API}/days/{old}"
    assert (await flow.get(flow.team.exec, where))["stage"] == "OLD_FLOW"

    script = "\n".join(
        line for line in MIGRATE.read_text(encoding="utf-8").splitlines() if line[:1] != "\\"
    )

    def state() -> tuple[Any, ...]:
        row = fetch_all(
            conn,
            "select (select count(*) from public.ecom_quality_changes"
            "         where source = 'TECHNICIAN_MIGRATED') as changes,"
            " (select count(*) from public.stock_movements"
            "   where reference_type = 'ECOM_DEC121_MIGRATION') as moves,"
            " (select coalesce(sum(b.qty), 0) from public.stock_balances b"
            "   where b.location_id = :p) as at_technician,"
            " (select count(*) from public.ecom_batches) as batches",
            p=place,
        )[0]
        return tuple(row.values())

    for _ in range(2):  # the second run changes nothing
        as_admin(conn)
        with conn.connection.cursor() as cur:
            cur.execute(script)
            cur.execute("drop view m_figures; drop table m_dates, m_before, m_other")
            cur.execute("select set_config('app.user_id', '', true)")
            cur.execute("set constraints all deferred")  # the script checked them already
        assert state() == (2, 2, 0, 0)

    # Not one entry changed, and the old handover is still there.
    assert fetch_all(conn, "select * from public.ecommerce_returns order by id") == before
    d = await flow.get(flow.team.gate, where)
    assert (d["stage"], d["received"], d["good"], d["unclassified"]) == ("QUALITY", 11, 7, 4)
    by_no = {i["return_no"]: i for i in d["items"]}
    assert [q["qty"] for r in sure for q in by_no[r["return_no"]]["qualities"]] == [5, 2]
    assert by_no[split["return_no"]]["qualities"] == [] and by_no[split["return_no"]]["hint"]
    assert by_no[strange["return_no"]]["qualities"] == []
    assert (await flow.get(flow.team.exec))["good"] == today["items"][0]["qty"] == 4

    # The staff decide the open ones; then the date continues like any other.
    rows = {
        split["return_no"]: [("GOOD", 2), ("DAMAGED", 1)],
        strange["return_no"]: [("OTHER_BRAND", 1)],
    }
    await flow.post(
        flow.team.gate,
        f"{where}/qualities",
        {
            "items": [
                {
                    "item_id": by_no[no]["item_id"],
                    "qualities": [{"quality_code": q, "qty": n} for q, n in given],
                }
                for no, given in rows.items()
            ]
        },
    )
    d = await flow.post(flow.team.exec, f"{where}/slips", {"per_carton": {}})
    assert (d["stage"], d["good"], d["damaged"], d["other_brand"]) == ("HANDOVER", 9, 1, 1)
