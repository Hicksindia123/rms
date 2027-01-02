"""SQL of the online returns goods flow (DEC-121). SQL only, no business rules (rule g); stock moves
through the inventory ledger service (rule f)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

Row = dict[str, Any]


def _all(session: Session, sql: str, params: Row | None = None) -> list[Row]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings()]


def _one(session: Session, sql: str, params: Row | None = None) -> Row | None:
    row = session.execute(text(sql), params or {}).mappings().first()
    return dict(row) if row else None


def _run(session: Session, sql: str, params: Row | Sequence[Row]) -> None:
    session.execute(text(sql), params)


def insert(session: Session, table: str, fields: Row) -> UUID:
    """`table` and the column names are constants of the services, never user input."""
    cols = ", ".join(fields)
    marks = ", ".join(f":{c}" for c in fields)
    return UUID(
        str(
            session.execute(
                text(f"insert into public.{table} ({cols}) values ({marks}) returning id"),  # noqa: S608
                fields,
            ).scalar_one()
        )
    )


def update(session: Session, table: str, row_id: UUID, fields: Row) -> None:
    sets = ", ".join(f"{c} = :{c}" for c in fields)
    _run(
        session,
        f"update public.{table} set {sets} where id = :row_id",  # noqa: S608 - constants
        {**fields, "row_id": row_id},
    )


# --- shared  ---
def may(session: Session, user_id: UUID, step: str) -> bool:
    return bool(
        session.execute(
            text("select rms_private.ecom_flow_may(:u, :s)"), {"u": user_id, "s": step}
        ).scalar()
    )


def lock_date(session: Session, day: date) -> None:
    _run(session, "select rms_private.ecom_lock_date(:d)", {"d": day})


def date_closed(session: Session, day: date) -> bool:
    return bool(
        session.execute(text("select rms_private.ecom_date_closed(:d)"), {"d": day}).scalar()
    )


def next_no(session: Session, series: str, day: date) -> str:
    return str(
        session.execute(
            text("select rms_private.next_number(:c, :d)"), {"c": series, "d": day}
        ).scalar_one()
    )


def business_today(session: Session) -> date:
    value = session.execute(text("select rms_private.business_today()")).scalar_one()
    assert isinstance(value, date)  # noqa: S101 - SQL type
    return value


def options(session: Session, set_code: str) -> list[Row]:
    return _all(
        session,
        """
        select oi.code, oi.label from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :c order by oi.sort_order
        """,
        {"c": set_code},
    )


def active_options(session: Session, set_code: str) -> list[Row]:
    """What a form offers; `options` also knows the labels of items switched off."""
    return _all(
        session,
        """
        select oi.code, oi.label from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :c and oi.is_active order by oi.sort_order
        """,
        {"c": set_code},
    )


def setting_text(session: Session, key: str) -> str | None:
    value = session.execute(
        text("select value #>> '{}' from public.system_settings where key = :k"), {"k": key}
    ).scalar()
    return str(value) if value else None


def setting_location(session: Session, key: str, default: str) -> UUID | None:
    value = session.execute(
        text("select rms_private.ecom_setting_location(:k, :d)"), {"k": key, "d": default}
    ).scalar()
    return UUID(str(value)) if value else None


def template(session: Session, code: str) -> Row | None:
    return _one(
        session,
        "select name, coalesce(snapshot, layout) as layout from public.print_templates "
        "where code = :c and status = 'PUBLISHED'",
        {"c": code},
    )


# --- dates  ---
def date_range(session: Session) -> Row:
    row = _one(
        session,
        "select min(entry_date) as first, max(entry_date) as last from public.ecommerce_returns "
        "where status <> 'VOIDED' and unboxed_at is null",
    )
    assert row is not None  # noqa: S101 - aggregate
    return row


def board(session: Session, first: date, last: date, *, open_only: bool, limit: int) -> list[Row]:
    where = "where stage <> 'DONE'" if open_only else ""
    return _all(
        session,
        f"select * from rms_private.ecom_date_board(:f, :t) {where} "  # noqa: S608 - constant
        "order by entry_date desc limit :limit",
        {"f": first, "t": last, "limit": limit},
    )


def open_batch(session: Session, day: date, *, lock: bool = False) -> Row | None:
    suffix = " for update" if lock else ""
    return _one(
        session,
        "select * from public.ecom_batches where entry_date = :d and status = 'OPEN'"  # noqa: S608
        + suffix,
        {"d": day},
    )


def lock_batch(session: Session, batch_id: UUID) -> Row:
    row = _one(
        session, "select * from public.ecom_batches where id = :id for update", {"id": batch_id}
    )
    assert row is not None  # noqa: S101 - foreign key
    return row


def items(
    session: Session, *, day: date | None = None, item_ids: list[UUID] | None = None
) -> list[Row]:
    """Products of the returns of a date (drafts and voided returns do not count)."""
    return _all(
        session,
        """
        select i.id as item_id, r.id as return_id, r.return_no, r.entry_date, r.batch_id,
               r.platform_label, r.order_id, r.status as return_status, i.line_no, i.qty,
               i.product_id, i.product_code_snapshot as product_code,
               coalesce(i.product_name_snapshot, i.different_product_desc) as product_name,
               coalesce((select jsonb_agg(jsonb_build_object('quality_code', q.quality_code,
                                'qty', q.qty, 'found_desc', q.found_desc, 'found',
                                case when q.quality_code = 'WRONG_PRODUCT'
                                     then rms_private.ecom_found_json(i.id) else '[]' end)
                                order by q.quality_code)
                           from public.ecom_item_qualities q where q.item_id = i.id), '[]')
                 as qualities, i.resolution_code,
               (select concat_ws(', ', 'Good ' || l.good_qty,
                          case when l.damaged_qty > 0 then 'Damaged ' || l.damaged_qty end,
                          case when l.vendor_qty > 0 then 'Send To Vendor ' || l.vendor_qty end)
                  from public.ecommerce_handover_lines l
                 where l.handover_id = r.handover_id and l.product_id = i.product_id
                   and l.damaged_qty + l.vendor_qty > 0) as hint
          from public.ecommerce_returns r
          join public.ecommerce_return_items i on i.return_id = r.id
         where r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
           and (cast(:day as date) is null or r.entry_date = :day)
           and (cast(:ids as uuid[]) is null or i.id = any(cast(:ids as uuid[])))
         order by r.return_no, i.line_no
        """,
        {"day": day, "ids": item_ids},
    )


def draft_nos(session: Session, day: date) -> list[str]:
    return [
        str(r["return_no"])
        for r in _all(
            session,
            "select return_no from public.ecommerce_returns "
            "where entry_date = :d and status = 'DRAFT' order by return_no",
            {"d": day},
        )
    ]


# --- quality  ---
def replace_qualities(
    session: Session, item: Row, rows: list[Row], *, source: str, reason: str | None
) -> None:
    keys = {"return_id": item["return_id"], "item_id": item["id"]}
    for table in ("ecom_found_products", "ecom_item_qualities"):
        _run(session, f"delete from public.{table} where item_id = :i", {"i": item["id"]})  # noqa: S608
    for r in rows:
        insert(
            session,
            "ecom_item_qualities",
            {**keys, **{k: r[k] for k in ("quality_code", "qty", "found_desc")}},
        )
        for f in r["found"]:  # DEC-124
            insert(session, "ecom_found_products", {**keys, **f})
    _run(
        session,
        """
        insert into public.ecom_quality_changes (return_id, item_id, source, before, after, reason)
        values (:r, :i, :source, cast(:before as jsonb), cast(:after as jsonb), :reason)
        """,
        {
            "r": item["return_id"],
            "i": item["id"],
            "source": source,
            "before": json.dumps(item["before"], default=str),
            "after": json.dumps(rows, default=str),
            "reason": reason,
        },
    )


def lock_returns(session: Session, ids: list[UUID]) -> None:
    _run(
        session,
        "select 1 from public.ecommerce_returns where id = any(:ids) order by id for update",
        {"ids": ids},
    )


def insert_events(
    session: Session, rows: list[Row], code: str, details: Row, to: str | None = None
) -> None:
    """History of the returns; `rows` carry id and status."""
    if rows:
        _run(
            session,
            """
            insert into public.ecommerce_return_events
              (return_id, event_code, from_status, to_status, details, created_at)
            values (:id, :code, :st, :to, cast(:details as jsonb), clock_timestamp())
            """,
            [
                {
                    "id": r["id"],
                    "code": code,
                    "st": r["status"],
                    "to": to or r["status"],
                    "details": json.dumps(details, default=str),
                }
                for r in rows
            ],
        )


# --- carton slips  ---
def join_batch(session: Session, batch_id: UUID, day: date) -> list[Row]:
    return _all(
        session,
        """
        update public.ecommerce_returns set batch_id = :b
         where entry_date = :d and unboxed_at is null and status not in ('DRAFT','VOIDED','CLOSED')
        returning id, status
        """,
        {"b": batch_id, "d": day},
    )


def leave_batch(session: Session, batch_id: UUID) -> list[Row]:
    return _all(
        session,
        "update public.ecommerce_returns set batch_id = null where batch_id = :b "
        "returning id, status",
        {"b": batch_id},
    )


def insert_slip_items(session: Session, rows: list[Row]) -> None:
    _run(
        session,
        "insert into public.ecom_carton_slip_items (slip_id, item_id, return_id, qty) "
        "values (:slip_id, :item_id, :return_id, :qty)",
        rows,
    )


def slips(session: Session, batch_id: UUID, *, lock: bool = False) -> list[Row]:
    if lock:
        _run(
            session,
            "select 1 from public.ecom_carton_slips where batch_id = :b order by id for update",
            {"b": batch_id},
        )
    return _all(
        session,
        """
        select s.*, h.handover_no, h.created_at as handed_at, p.full_name as handed_by,
               (select count(*)::int from public.ecom_slip_prints x where x.slip_id = s.id)
                 as prints,
               (select max(x.created_at) from public.ecom_slip_prints x where x.slip_id = s.id)
                 as last_printed_at,
               (select array_agg(r.return_no order by r.return_no)
                  from public.ecom_carton_slip_items x
                  join public.ecommerce_returns r on r.id = x.return_id where x.slip_id = s.id)
                 as return_nos
          from public.ecom_carton_slips s
          left join public.ecom_goods_handovers h on h.id = s.handover_id
          left join public.profiles p on p.id = h.created_by
         where s.batch_id = :b order by s.slip_no
        """,
        {"b": batch_id},
    )


def category_prints(session: Session, batch_id: UUID) -> dict[str, Row]:
    return {
        r["category_code"]: r
        for r in _all(
            session,
            "select category_code, count(*)::int as prints, max(created_at) as last_printed_at "
            "from public.ecom_category_slip_prints where batch_id = :b group by 1",
            {"b": batch_id},
        )
    }


def active_product(session: Session, product_id: UUID) -> Row | None:
    return _one(
        session,
        "select id as product_id, code as product_code, name as product_name "
        "from public.products where id = :p and is_active",
        {"p": product_id},
    )


def set_item_product(session: Session, item_id: UUID, product: Row, type_label: str) -> None:
    """DEC-122. The guard of the table accepts it only inside a correction."""
    _run(
        session,
        """
        update public.ecommerce_return_items
           set product_type_code = 'COMPANY_PRODUCT', product_type_label = :label,
               product_id = :product_id, product_code_snapshot = :product_code,
               product_name_snapshot = :product_name, different_product_desc = null
         where id = :i
        """,
        {**product, "i": item_id, "label": type_label},
    )


def slip_items(session: Session, slip_ids: list[UUID]) -> list[Row]:
    return _all(
        session,
        """
        select x.slip_id, x.item_id, x.return_id, x.qty, r.return_no, s.quality_code,
               s.product_id, s.product_code, s.product_name, q.found_desc
          from public.ecom_carton_slip_items x
          join public.ecom_carton_slips s on s.id = x.slip_id
          join public.ecommerce_returns r on r.id = x.return_id
          left join public.ecom_item_qualities q
            on q.item_id = x.item_id and q.quality_code = s.quality_code
         where x.slip_id = any(:ids) order by r.return_no
        """,
        {"ids": slip_ids},
    )


def set_slips(session: Session, ids: list[UUID], status: str, handover_id: UUID | None) -> None:
    _run(
        session,
        "update public.ecom_carton_slips set status = :s, handover_id = :h where id = any(:ids)",
        {"s": status, "h": handover_id, "ids": ids},
    )


def vendor_eligible(session: Session, product_id: UUID | None) -> bool:
    return bool(
        session.execute(
            text("select rms_private.ecom_vendor_eligible(:p)"), {"p": product_id}
        ).scalar()
    )


# --- packaging and Main Store  ---
def packaging_lines(session: Session, batch_id: UUID, ids: list[UUID] | None = None) -> list[Row]:
    return _all(
        session,
        """
        select l.*, l.pna_qty as not_available_qty,
               coalesce(l.packaged_qty, 0) - l.sent_qty as ready_qty, p.full_name as received_by,
               (select string_agg(x.remarks, '; ' order by x.created_at)
                  from public.ecom_packaging_records x where x.line_id = l.id) as remarks
          from public.ecom_packaging_lines l left join public.profiles p on p.id = l.received_by
         where l.batch_id = :b
           and (cast(:ids as uuid[]) is null or l.id = any(cast(:ids as uuid[])))
         order by l.product_name, l.created_at
        """,
        {"b": batch_id, "ids": ids},
    )


def transfers(session: Session, batch_id: UUID) -> list[Row]:
    return _all(
        session,
        """
        select t.*, a.full_name as created_by_name, b.full_name as received_by_name
          from public.ecom_store_transfers t
          left join public.profiles a on a.id = t.created_by
          left join public.profiles b on b.id = t.received_by
         where t.batch_id = :b order by t.created_at
        """,
        {"b": batch_id},
    )


def transfer_lines(
    session: Session, *, batch_id: UUID | None = None, transfer_id: UUID | None = None,
    line_id: UUID | None = None,
) -> list[Row]:  # fmt: skip
    return _all(
        session,
        """
        select x.*, l.product_code, l.product_name, l.lot_id, t.batch_id, l.sent_qty, l.stored_qty,
               l.missing_qty
          from public.ecom_store_transfer_lines x
          join public.ecom_store_transfers t on t.id = x.transfer_id
          join public.ecom_packaging_lines l on l.id = x.line_id
         where (cast(:b as uuid) is null or t.batch_id = :b)
           and (cast(:t as uuid) is null or t.id = :t) and (cast(:l as uuid) is null or x.id = :l)
         order by l.product_name, x.id
        """,
        {"b": batch_id, "t": transfer_id, "l": line_id},
    )


def transfer(session: Session, transfer_id: UUID) -> Row | None:
    return _one(
        session,
        "select t.*, b.entry_date, p.full_name as created_by_name, r.full_name as received_by_name "
        "from public.ecom_store_transfers t join public.ecom_batches b on b.id = t.batch_id "
        "left join public.profiles p on p.id = t.created_by "
        "left join public.profiles r on r.id = t.received_by where t.id = :id",
        {"id": transfer_id},
    )


# --- Intermediate Store RI  ---
_ENTRIES = """
    select e.*, b.entry_date, b.batch_no, r.return_no, r.order_id, x.available,
           x.at_vendor, x.to_check,
           x.vendor_sent, x.vendor_back, x.vendor_pending,
           (select coalesce(sum(l.qty), 0)::int from public.ecom_ri_ledger l
             where l.entry_id = e.id and l.kind = 'CORRECTED_OUT') as corrected_out,
           case when e.product_id <> i.product_id then i.product_name_snapshot end as instead_of
      from public.ecom_ri_entries e
      join public.ecom_batches b on b.id = e.batch_id
      join public.ecommerce_returns r on r.id = e.return_id
      join public.ecommerce_return_items i on i.id = e.item_id
      cross join lateral rms_private.ecom_ri_balances(e.id) x
"""


def ri_entries(
    session: Session, *, batch_id: UUID | None = None, ids: list[UUID] | None = None
) -> list[Row]:
    return _all(
        session,
        _ENTRIES
        + """
        where (cast(:b as uuid) is null or e.batch_id = :b)
          and (cast(:ids as uuid[]) is null or e.id = any(cast(:ids as uuid[])))
        order by e.quality_code, e.product_name, r.return_no
        """,
        {"b": batch_id, "ids": ids},
    )


def lock_entries(session: Session, ids: list[UUID]) -> None:
    _run(
        session,
        "select 1 from public.ecom_ri_entries where id = any(:ids) order by id for update",
        {"ids": ids},
    )


_LEDGER_WHERE = """
        where (cast(:date_from as date) is null or b.entry_date >= :date_from)
          and (cast(:date_to as date) is null or b.entry_date <= :date_to)
          and (cast(:quality as text) is null or e.quality_code = :quality)
          and (not :open_only or e.received_qty is null
               or x.available + x.at_vendor + x.to_check > 0)
          and (not :vendor_only or (e.vendor_eligible and x.vendor_pending + x.vendor_sent > 0))
          and (cast(:q as text) is null or r.return_no ilike :q or e.product_name ilike :q
               or e.product_code ilike :q or r.order_id ilike :q
               or b.batch_no || case e.quality_code when 'DAMAGED' then '-D' else '-W' end ilike :q
               or exists (select 1 from public.ecom_carton_slip_items si
                            join public.ecom_carton_slips s on s.id = si.slip_id
                           where si.item_id = e.item_id and s.slip_no ilike :q))
"""


def ledger(session: Session, filters: Row, limit: int) -> list[Row]:
    return _all(
        session,
        _ENTRIES + _LEDGER_WHERE + "order by b.entry_date desc, r.return_no, e.quality_code "
        "limit :limit",
        {**filters, "limit": limit},
    )


def ledger_totals(session: Session, filters: Row) -> list[Row]:
    """Over everything the filters find, not only the rows shown."""
    return _all(
        session,
        f"""
        select z.quality_code, coalesce(sum(z.received_qty), 0)::int as received,
               sum(z.available)::int as available, sum(z.vendor_pending)::int as vendor_pending,
               sum(z.at_vendor)::int as at_vendor, sum(z.to_check)::int as to_check
          from ({_ENTRIES + _LEDGER_WHERE}) z group by z.quality_code
        """,  # noqa: S608 - constant fragments
        filters,
    )


def ledger_moves(session: Session, entry_id: UUID) -> list[Row]:
    return _all(
        session,
        """
        select l.kind, l.qty, l.created_at as at, p.full_name as by_name, d.dispatch_no,
               d.vendor_name, d.challan_no, r.reference,
               case l.kind when 'VENDOR_SENT' then d.sent_on else r.received_on end as on_date,
               coalesce(l.remarks, case l.kind when 'VENDOR_SENT' then d.remarks else r.remarks end)
                 as remarks
          from public.ecom_ri_ledger l
          left join public.profiles p on p.id = l.created_by
          left join public.ecom_vendor_dispatches d on d.id = l.dispatch_id
          left join public.ecom_vendor_receipts r on r.id = l.receipt_id
         where l.entry_id = :id order by l.seq
        """,
        {"id": entry_id},
    )


def dispatches(session: Session, limit: int) -> list[Row]:
    return _all(
        session,
        "select d.*, p.full_name as created_by_name from public.ecom_vendor_dispatches d "
        "left join public.profiles p on p.id = d.created_by "
        "order by d.sent_on desc, d.dispatch_no desc limit :limit",
        {"limit": limit},
    )


def dispatch_lines(session: Session, ids: list[UUID]) -> list[Row]:
    return _all(
        session,
        """
        select l.dispatch_id, l.entry_id, r.return_no, e.product_code, e.product_name, e.batch_id,
               e.lot_id,
               coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_SENT'), 0)::int as sent,
               coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_RECEIVED'), 0)::int as received
          from public.ecom_ri_ledger l
          join public.ecom_ri_entries e on e.id = l.entry_id
          join public.ecommerce_returns r on r.id = e.return_id
         where l.dispatch_id = any(:ids)
         group by l.dispatch_id, l.entry_id, r.return_no, e.product_code, e.product_name,
                  e.batch_id, e.lot_id
         order by e.product_name, r.return_no
        """,
        {"ids": ids},
    )


def dispatch(session: Session, dispatch_id: UUID) -> Row | None:
    return _one(
        session,
        "select * from public.ecom_vendor_dispatches where id = :id",
        {"id": dispatch_id},
    )


def vendor_names(session: Session) -> list[str]:
    rows = _all(
        session, "select distinct vendor_name from public.ecom_vendor_dispatches order by 1"
    )
    return [str(r["vendor_name"]) for r in rows]


def vendor_rules(session: Session) -> Row:
    return {
        "subcategories": _all(
            session,
            "select s.id as subcategory_id, null::uuid as product_id, c.name as code, s.name, "
            "v.eligible from public.product_subcategories s "
            "join public.product_categories c on c.id = s.category_id "
            "left join public.ecom_vendor_rules v on v.subcategory_id = s.id "
            "order by c.name, s.name",
        ),
        "products": _all(
            session,
            "select null::uuid as subcategory_id, p.id as product_id, p.code, p.name, v.eligible "
            "from public.ecom_vendor_rules v join public.products p on p.id = v.product_id "
            "order by p.name",
        ),
    }


def set_vendor_rule(
    session: Session, subcategory_id: UUID | None, product_id: UUID | None, eligible: bool | None
) -> None:
    column, value = (
        ("subcategory_id", subcategory_id) if subcategory_id else ("product_id", product_id)
    )
    if eligible is None:
        _run(
            session,
            f"delete from public.ecom_vendor_rules where {column} = :v",  # noqa: S608 - constant
            {"v": value},
        )
        return
    _run(
        session,
        f"insert into public.ecom_vendor_rules ({column}, eligible) values (:v, :e) "  # noqa: S608
        f"on conflict ({column}) do update set eligible = excluded.eligible",
        {"v": value, "e": eligible},
    )


# --- Accounts  ---
def products(session: Session, day: date) -> list[Row]:
    return _all(
        session,
        "select * from rms_private.ecom_date_products(:d, :d) order by product_id is null, "
        "product_name",
        {"d": day},
    )


def waiting(session: Session, batch_id: UUID) -> Row:
    row = _one(session, "select * from rms_private.ecom_batch_waiting(:b)", {"b": batch_id})
    assert row is not None  # noqa: S101 - aggregate
    return row


def proposal(session: Session, batch_id: UUID) -> list[Row]:
    return _all(
        session,
        "select * from rms_private.ecom_adjustment_proposal(:b) order by product_name, head_code",
        {"b": batch_id},
    )


def adjustments(session: Session, batch_id: UUID) -> list[Row]:
    return _all(
        session,
        """
        select a.*, p.full_name as created_by_name, o.adjustment_no as reverses_no,
               exists (select 1 from public.ecom_adjustments v where v.reverses_id = a.id)
                 as reversed
          from public.ecom_adjustments a
          left join public.profiles p on p.id = a.created_by
          left join public.ecom_adjustments o on o.id = a.reverses_id
         where a.batch_id = :b order by a.created_at, a.adjustment_no
        """,
        {"b": batch_id},
    )


def adjustment_lines(session: Session, batch_id: UUID) -> list[Row]:
    return _all(
        session,
        "select l.*, l.cn_qty as cn, l.store_qty as store from public.ecom_adjustment_lines l "
        "join public.ecom_adjustments a on a.id = l.adjustment_id where a.batch_id = :b "
        "order by l.product_name, l.head_code",
        {"b": batch_id},
    )


def adjustment(session: Session, adjustment_id: UUID) -> Row | None:
    return _one(
        session,
        "select a.*, b.entry_date from public.ecom_adjustments a "
        "join public.ecom_batches b on b.id = a.batch_id where a.id = :id",
        {"id": adjustment_id},
    )


def insert_adjustment_lines(session: Session, rows: list[Row]) -> None:
    _run(
        session,
        """
        insert into public.ecom_adjustment_lines
          (adjustment_id, product_id, other_key, product_code, product_name, cn_qty, store_qty,
           head_code, qty)
        values (:adjustment_id, :product_id, :other_key, :product_code, :product_name, :cn, :store,
                :head_code, :qty)
        """,
        rows,
    )


def recon_returns(session: Session, day: date) -> list[Row]:
    return _all(
        session,
        """
        select r.id as return_id, r.return_no, r.platform_label, r.order_id,
               i.product_code_snapshot as product_code,
               coalesce(i.product_name_snapshot, i.different_product_desc) as product_name, i.qty,
               coalesce(sum(q.qty) filter (where q.quality_code = 'GOOD'), 0)::int as good,
               coalesce(sum(q.qty) filter (where q.quality_code = 'DAMAGED'), 0)::int as damaged,
               coalesce(sum(q.qty) filter (where q.quality_code = 'OTHER_BRAND'), 0)::int
                 as other_brand,
               coalesce(sum(q.qty) filter (where q.quality_code = 'WRONG_PRODUCT'), 0)::int
                 as wrong_product,
               max(q.found_desc) as found_desc,
               i.resolution_label, c.cn_no,
               case when c.id is not null
                     and rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id)
                    then i.resolution_qty else 0 end as cn
          from public.ecommerce_returns r
          join public.ecommerce_return_items i on i.return_id = r.id
          left join public.ecom_item_qualities q on q.item_id = i.id
          left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
         where r.entry_date = :d and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
         group by r.id, i.id, c.id order by r.return_no, i.line_no
        """,
        {"d": day},
    )


def close_settled(session: Session, batch_id: UUID) -> list[Row]:
    """Returns whose goods are posted and whose Credit Note, if one is needed, is issued."""
    return _all(
        session,
        """
        update public.ecommerce_returns set status = 'CLOSED', closed_at = now()
         where batch_id = :b and status = 'PENDING_UNBOXING'
           and rms_private.ecom_return_settled(id)
        returning id, 'PENDING_UNBOXING' as status
        """,
        {"b": batch_id},
    )


def brief_for_return(session: Session, return_id: UUID) -> Row | None:
    return _one(
        session,
        """
        select b.entry_date, b.batch_no as handover_no, x.stage as status
          from public.ecommerce_returns r join public.ecom_batches b on b.id = r.batch_id
          cross join lateral rms_private.ecom_date_board(b.entry_date, b.entry_date) x
         where r.id = :id
        """,
        {"id": return_id},
    )


def return_locked(session: Session, return_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.ecom_return_locked(:id)"), {"id": return_id}
        ).scalar()
    )


def batch_of_return(session: Session, return_id: UUID) -> UUID | None:
    value = session.execute(
        text("select batch_id from public.ecommerce_returns where id = :id"), {"id": return_id}
    ).scalar()
    return UUID(str(value)) if value else None
