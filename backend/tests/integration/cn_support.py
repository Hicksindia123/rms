"""DEC-104 test helpers: a small GP dataset for a goods slip, and issuing its Credit Note."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Any

from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.integration.conftest import as_admin, fetch_all
from tests.integration.test_gate_inward import _auth
from tests.integration.test_itemization import key

REVIEW = "/api/v1/cn-review"


@dataclass
class Gp:
    """One invoice line of the GP sheet."""

    rate: str | None
    discount: str | None = None
    gst: str | None = "5"
    on: date = date(2026, 1, 15)
    bill: str = "INV-1"
    qty: int = 1000
    party: str | None = None  # default: the goods slip's party
    product: str | None = None  # default: every product of the goods slip


def load_gp(conn: Connection, gs_id: str, lines: list[Gp], *, map_names: bool = True) -> None:
    """Replace the active GP dataset with `lines` for the goods slip's party and products. The
    goods slip is put in the company's state (UP) so that the GST split is known."""
    state_of_gs(conn, gs_id, "UP")
    admin = as_admin(conn)
    head = fetch_all(
        admin,
        "select p.id, p.name from public.goods_slips g join public.parties p on p.id = g.party_id"
        " where g.id = :g",
        g=gs_id,
    )[0]
    products = fetch_all(
        admin,
        "select distinct p.id, p.code from public.gs_items i"
        " join public.products p on p.id = i.product_id where i.gs_id = :g",
        g=gs_id,
    )
    admin.execute(
        text(
            "update public.invoice_finder_imports set status = 'SUPERSEDED' where status = 'ACTIVE'"
        )
    )
    import_id = uuid.uuid4()
    rows = [
        (ln, ln.party or head["name"], name)
        for ln in lines
        for name in ([ln.product] if ln.product else [p["code"] for p in products])
    ]
    admin.execute(
        text(
            "insert into public.invoice_finder_imports (id, source, source_ref, content_sha256,"
            " rows_read, lines_imported, rows_rejected, party_count, invoice_count)"
            " values (:id, 'CSV_UPLOAD', 'test', :sha, :n, :n, 0, 1, 1)"
        ),
        {"id": import_id, "sha": uuid.uuid4().hex * 2, "n": len(rows)},
    )
    for n, (ln, party, product) in enumerate(rows, start=2):
        admin.execute(
            text(
                "insert into public.invoice_finder_lines (import_id, line_key, source_row, bill_no,"
                " bill_date, party_name, party_key, product_name, product_key, quantity, rate,"
                " discount_pct, gst_pct, gst_basis) values (:i, :k, :n, :bill, :on, :party,"
                " rms_private.norm_key(:party), :product, rms_private.norm_key(:product), :qty,"
                " :rate, :disc, :gst, case when cast(:gst as numeric) is null then null"
                " else 'BILL' end)"
            ),
            {
                "i": import_id,
                "k": f"{n:024x}-1",
                "n": n,
                "bill": ln.bill,
                "on": ln.on,
                "party": party,
                "product": product,
                "qty": ln.qty,
                "rate": ln.rate,
                "disc": ln.discount,
                "gst": ln.gst,
            },
        )
    admin.execute(
        text(
            "insert into public.invoice_finder_parties (import_id, party_key, party_name,"
            " invoice_count, line_count, first_bill_date, last_bill_date)"
            " select import_id, party_key, max(party_name), 1, count(*), min(bill_date),"
            " max(bill_date) from public.invoice_finder_lines where import_id = :i"
            " group by import_id, party_key"
        ),
        {"i": import_id},
    )
    if map_names:  # the test masters may share a name with seeded parties: confirm the mapping
        admin.execute(
            text(
                "insert into public.gp_party_map (party_key, party_id)"
                " values (rms_private.norm_key(:n), :id) on conflict (party_key)"
                " do update set party_id = excluded.party_id"
            ),
            {"n": head["name"], "id": head["id"]},
        )
        for p in products:
            admin.execute(
                text(
                    "insert into public.gp_product_map (product_key, product_id)"
                    " values (rms_private.norm_key(:n), :id) on conflict (product_key)"
                    " do update set product_id = excluded.product_id"
                ),
                {"n": p["code"], "id": p["id"]},
            )


def state_of_gs(conn: Connection, gs_id: str, code: str | None) -> None:
    """Put the goods slip and its party in a state (None = unknown), as fixture setup."""
    admin = as_admin(conn)
    admin.execute(text("set local session_replication_role = replica"))
    sqls = [
        "update public.goods_slips set state_id = (select id from public.states where code = :c)"
        " where id = :g",
    ]
    if code is None:  # the party's own state is the fallback
        sqls.append(
            "update public.parties set state_id = (select id from public.states where code = :c)"
            " where id = (select party_id from public.goods_slips where id = :g)"
        )
    for sql in sqls:
        admin.execute(text(sql), {"c": code, "g": gs_id})
    admin.execute(text("set local session_replication_role = origin"))


async def sheet(client: AsyncClient, token: str, gs_id: str) -> dict[str, Any]:
    res = await client.get(f"{REVIEW}/{gs_id}", headers=_auth(token))
    assert res.status_code == 200, res.text
    return dict(res.json())


async def issue(
    client: AsyncClient, token: str, gs_id: str, cn_no: str, idem: str | None = None, **over: Any
) -> Any:
    view = await sheet(client, token, gs_id)
    body = {
        "slip_id": view["slip_id"],
        "cn_no": cn_no,
        "cn_date": date.today().isoformat(),
        "expected_total": view["totals"]["total_value"] if view["totals"] else "1.00",
        **over,
    }
    return await client.post(
        f"{REVIEW}/{gs_id}/issue", json=body, headers=_auth(token, idem or key())
    )
