"""SQL of the CN Review Sheet (DEC-104). SQL only. The calculation is
rms_private.gs_cn_review_lines and the issue is rms_private.issue_gs_credit_note, so the preview
and the stored Credit Note cannot differ."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def _all(session: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings()]


def _one(session: Session, sql: str, params: dict[str, Any] | None = None) -> dict[str, Any] | None:
    row = session.execute(text(sql), params or {}).mappings().first()
    return dict(row) if row else None


_ROW = """
select g.id as gs_id, g.gs_no, g.status as gs_status,
       coalesce(g.gate_entry_date, (g.created_at at time zone 'Asia/Kolkata')::date) as gs_date,
       g.party_id, p.name as party_name, p.code as party_code,
       s.id as slip_id, s.slip_no, s.version_no, s.finalised_at as approved_at,
       (select coalesce(sum(e.qty), 0)::int from public.ac_entry_lines e
         where e.ac_action_slip_id = s.id and e.requires_cn) as cn_qty,
       case when ge.cn_no is null then 'PENDING' else 'ISSUED' end as cn_status,
       ge.cn_no, ge.cn_date, ge.cn_value,
       coalesce(ip.full_name, ep.full_name) as issued_by_name,
       coalesce(c.issued_at, case when ge.cn_no is not null then ge.entered_at end) as issued_at,
       case when not ge.requires_challan then 'NOT_REQUIRED'
            when done.id is null then 'PENDING' else 'ISSUED' end as challan_status,
       ge.challan_no
  from public.ac_gs_entries ge
  join public.ac_action_slips s on s.id = ge.ac_action_slip_id and s.status = 'CURRENT'
  join public.goods_slips g on g.id = ge.gs_id
  left join public.parties p on p.id = g.party_id
  left join public.gs_credit_notes c on c.gs_id = g.id
  left join public.profiles ip on ip.id = c.issued_by
  left join public.profiles ep on ge.cn_no is not null and ep.id = ge.entered_by
  left join public.ac_entry_completions done on done.ac_action_slip_id = s.id
 where ge.requires_cn and g.status <> 'CANCELLED'
"""


def rows(
    session: Session,
    *,
    state: str,
    q: str | None,
    date_from: date | None,
    date_to: date | None,
    limit: int,
) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select * from ({_ROW}) r
         where (:state = 'ALL' or r.cn_status = :state)
           and (cast(:q as text) is null or r.gs_no ilike :q or r.party_name ilike :q
                or r.cn_no ilike :q)
           and (cast(:date_from as date) is null or r.gs_date >= :date_from)
           and (cast(:date_to as date) is null or r.gs_date <= :date_to)
         order by (r.cn_status = 'ISSUED'),
                  case when r.cn_status = 'PENDING' then r.approved_at end, r.issued_at desc
         limit :limit
        """,  # noqa: S608 - constant fragment
        {
            "state": state,
            "q": f"%{q}%" if q else None,
            "date_from": date_from,
            "date_to": date_to,
            "limit": limit,
        },
    )


def row(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    return _one(session, _ROW + " and g.id = :gs_id", {"gs_id": gs_id})


def lock_gs(session: Session, gs_id: UUID) -> None:
    session.execute(
        text("select 1 from public.goods_slips where id = :id for update"), {"id": gs_id}
    )


def header(session: Session, slip_id: UUID) -> dict[str, Any]:
    out = _one(session, "select * from rms_private.gs_cn_header(:slip)", {"slip": slip_id})
    return out or {}


def review_lines(session: Session, slip_id: UUID) -> list[dict[str, Any]]:
    return _all(session, "select * from rms_private.gs_cn_review_lines(:slip)", {"slip": slip_id})


def issued_lines(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select l.gs_item_id, l.line_no, l.product_id, l.product_code, l.product_name, l.qty,
               l.rate_source, l.rate_reason, l.source_bill_no as bill_no,
               l.source_bill_date as bill_date, l.source_party_name as gp_party_name,
               l.source_product_name as gp_product_name, l.rate, l.discount_pct, l.net_rate,
               l.gst_pct, l.gst_basis, l.taxable_value, l.cgst_amount, l.sgst_amount,
               l.igst_amount, l.total_value, l.warnings
          from public.gs_credit_note_lines l
          join public.gs_credit_notes c on c.id = l.credit_note_id
         where c.gs_id = :gs_id
         order by l.line_no
        """,
        {"gs_id": gs_id},
    )


def issued_header(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        "select state_code, is_inter_state from public.gs_credit_notes where gs_id = :gs_id",
        {"gs_id": gs_id},
    )


def issue(
    session: Session, *, slip_id: UUID, cn_no: str, cn_date: date, expected_total: Decimal
) -> UUID:
    value = session.execute(
        text("select rms_private.issue_gs_credit_note(:slip, :cn_no, :cn_date, :total)"),
        {"slip": slip_id, "cn_no": cn_no, "cn_date": cn_date, "total": expected_total},
    ).scalar_one()
    return UUID(str(value))


def business_today(session: Session) -> date:
    value = session.execute(text("select rms_private.business_today()")).scalar_one()
    assert isinstance(value, date)  # noqa: S101 - the SQL function returns a date
    return value


# --- rate choice -------------------------------------------------------------------------------
def upsert_choice(session: Session, gs_item_id: UUID, values: dict[str, Any]) -> None:
    session.execute(
        text(
            """
            insert into public.gs_cn_rate_choices
                   (gs_item_id, line_key, manual_rate, manual_gst_pct, reason)
            values (:item, :line_key, :manual_rate, :manual_gst_pct, :reason)
            on conflict (gs_item_id) do update
               set line_key = excluded.line_key, manual_rate = excluded.manual_rate,
                   manual_gst_pct = excluded.manual_gst_pct, reason = excluded.reason
            """
        ),
        {"item": gs_item_id, **values},
    )


def delete_choice(session: Session, gs_item_id: UUID) -> None:
    session.execute(
        text("delete from public.gs_cn_rate_choices where gs_item_id = :item"), {"item": gs_item_id}
    )


# --- GP dataset + names ------------------------------------------------------------------------
def gp_status(session: Session) -> dict[str, Any]:
    out = _one(
        session,
        """
        select i.imported_at, coalesce(i.lines_imported, 0) as lines,
               (select max(p.last_bill_date) from public.invoice_finder_parties p
                 where p.import_id = i.id) as last_bill_date,
               coalesce((x.value->>'enabled')::boolean, false) as auto_enabled,
               (x.value->>'interval_minutes')::int as interval_minutes,
               st.checked_at, st.outcome, st.message
          from (select 1) one
          left join public.invoice_finder_imports i on i.status = 'ACTIVE'
          left join public.system_settings x on x.key = 'invoice_finder.auto_refresh'
          left join public.gp_refresh_state st on st.id
        """,
    )
    return out or {}


def matched_party_names(session: Session, party_id: UUID) -> list[str]:
    return [
        str(r["party_name"])
        for r in _all(
            session,
            """
            select f.party_name from rms_private.gp_party_keys(:party) k(key)
              join public.invoice_finder_parties f on f.party_key = k.key
              join public.invoice_finder_imports i on i.id = f.import_id and i.status = 'ACTIVE'
             order by f.party_name
            """,
            {"party": party_id},
        )
    ]


def search_party_names(session: Session, tokens: list[str], limit: int) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select f.party_key as key, f.party_name as name, f.last_bill_date,
               p.name as mapped_to
          from public.invoice_finder_parties f
          join public.invoice_finder_imports i on i.id = f.import_id and i.status = 'ACTIVE'
          left join public.gp_party_map m on m.party_key = f.party_key
          left join public.parties p on p.id = m.party_id
         where not exists (select 1 from unnest(cast(:tokens as text[])) t
                            where strpos(f.party_key, t) = 0)
         order by f.party_name limit :limit
        """,
        {"tokens": tokens, "limit": limit},
    )


def search_product_names(session: Session, tokens: list[str], limit: int) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select l.product_key as key, max(l.product_name) as name,
               max(l.bill_date) as last_bill_date, max(p.name) as mapped_to
          from public.invoice_finder_lines l
          join public.invoice_finder_imports i on i.id = l.import_id and i.status = 'ACTIVE'
          left join public.gp_product_map m on m.product_key = l.product_key
          left join public.products p on p.id = m.product_id
         where not exists (select 1 from unnest(cast(:tokens as text[])) t
                            where strpos(l.product_key, t) = 0)
         group by l.product_key order by 2 limit :limit
        """,
        {"tokens": tokens, "limit": limit},
    )


def party_key_exists(session: Session, key: str) -> bool:
    return bool(
        session.execute(
            text(
                "select exists (select 1 from public.invoice_finder_parties f"
                " join public.invoice_finder_imports i on i.id = f.import_id"
                " and i.status = 'ACTIVE' where f.party_key = :key)"
            ),
            {"key": key},
        ).scalar()
    )


def product_key_exists(session: Session, key: str) -> bool:
    return bool(
        session.execute(
            text(
                "select exists (select 1 from public.invoice_finder_lines l"
                " join public.invoice_finder_imports i on i.id = l.import_id"
                " and i.status = 'ACTIVE' where l.product_key = :key)"
            ),
            {"key": key},
        ).scalar()
    )


def map_party(session: Session, key: str, party_id: UUID) -> None:
    session.execute(
        text(
            "insert into public.gp_party_map (party_key, party_id) values (:key, :id)"
            " on conflict (party_key) do update set party_id = excluded.party_id"
        ),
        {"key": key, "id": party_id},
    )


def map_product(session: Session, key: str, product_id: UUID) -> None:
    session.execute(
        text(
            "insert into public.gp_product_map (product_key, product_id) values (:key, :id)"
            " on conflict (product_key) do update set product_id = excluded.product_id"
        ),
        {"key": key, "id": product_id},
    )


def record_exists(session: Session, table: str, record_id: UUID) -> bool:
    sql = {
        "parties": "select exists (select 1 from public.parties where id = :id)",
        "products": "select exists (select 1 from public.products where id = :id)",
    }[table]
    return bool(session.execute(text(sql), {"id": record_id}).scalar())
