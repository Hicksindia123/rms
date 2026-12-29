"""DEC-93 Party Invoice Finder: SQL only, no business rules (rule g)."""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.modules.invoice_finder.csv_import import ParsedLine, ParsedParty

_IMPORT_LOCK = "invoice_finder.import"
_CHUNK = 5_000


def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def lock_import(session: Session) -> None:
    """Serialise dataset replacement for the rest of the transaction."""
    session.execute(text("select pg_advisory_xact_lock(hashtext(:k))"), {"k": _IMPORT_LOCK})


def claim_auto_refresh(session: Session, minutes: int) -> bool:
    """DEC-104: start the next automatic check if the interval has passed (one worker wins)."""
    return bool(
        session.execute(
            text(
                """
                insert into public.gp_refresh_state (id, checked_at, outcome)
                values (true, now(), 'RUNNING')
                on conflict (id) do update
                   set checked_at = now(), outcome = 'RUNNING', message = null
                 where gp_refresh_state.checked_at <= now() - make_interval(mins => :minutes)
                returning true
                """
            ),
            {"minutes": minutes},
        ).scalar()
    )


def finish_auto_refresh(session: Session, outcome: str, message: str | None) -> None:
    session.execute(
        text("update public.gp_refresh_state set outcome = :outcome, message = :message where id"),
        {"outcome": outcome, "message": message},
    )


def active_import(session: Session) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select i.id, i.source, i.source_ref, i.content_sha256, i.rows_read,
                       i.lines_imported, i.rows_rejected, i.party_count, i.invoice_count,
                       i.issue_counts, i.rejected_sample, i.imported_at,
                       p.full_name as imported_by_name
                  from public.invoice_finder_imports i
                  left join public.profiles p on p.id = i.imported_by
                 where i.status = 'ACTIVE'
                """
            )
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def supersede_active(session: Session) -> UUID | None:
    """Mark the ACTIVE import SUPERSEDED and delete its lines and parties (history row kept)."""
    old = session.execute(
        text(
            "update public.invoice_finder_imports set status = 'SUPERSEDED'"
            " where status = 'ACTIVE' returning id"
        )
    ).scalar()
    if old is not None:
        session.execute(
            text("delete from public.invoice_finder_lines where import_id = :id"), {"id": old}
        )
        session.execute(
            text("delete from public.invoice_finder_parties where import_id = :id"), {"id": old}
        )
    return UUID(str(old)) if old is not None else None


def insert_import(session: Session, values: dict[str, Any]) -> UUID:
    stmt = text(
        """
        insert into public.invoice_finder_imports
          (source, source_ref, content_sha256, rows_read, lines_imported, rows_rejected,
           party_count, invoice_count, issue_counts, rejected_sample)
        values (:source, :source_ref, :content_sha256, :rows_read, :lines_imported,
                :rows_rejected, :party_count, :invoice_count, :issue_counts, :rejected_sample)
        returning id
        """
    ).bindparams(bindparam("issue_counts", type_=JSONB), bindparam("rejected_sample", type_=JSONB))
    return UUID(str(session.execute(stmt, values).scalar_one()))


def _num(value: Any) -> str | None:
    return None if value is None else str(value)


def insert_lines(session: Session, import_id: UUID, lines: list[ParsedLine]) -> None:
    """Bulk insert in chunks: one round trip per chunk via jsonb_to_recordset."""
    stmt = text(
        """
        insert into public.invoice_finder_lines
          (import_id, line_key, source_row, bill_no, bill_date, bill_amount, party_name,
           party_key, product_name, product_key, quantity, rate, discount_pct, line_value, flags,
           gst_period_start, gst_pct, gst_basis)
        select :import_id, r.line_key, r.source_row, r.bill_no, r.bill_date, r.bill_amount,
               r.party_name, r.party_key, r.product_name, r.product_key, r.quantity, r.rate,
               r.discount_pct, r.line_value, r.flags, r.gst_period_start, r.gst_pct, r.gst_basis
          from jsonb_to_recordset(cast(:rows as jsonb)) as r(
                 line_key text, source_row integer, bill_no text, bill_date date,
                 bill_amount numeric, party_name text, party_key text, product_name text,
                 product_key text, quantity numeric, rate numeric, discount_pct numeric,
                 line_value numeric, flags text[], gst_period_start date, gst_pct numeric,
                 gst_basis text)
        """
    )
    for start in range(0, len(lines), _CHUNK):
        rows = [
            {
                "line_key": ln.line_key,
                "source_row": ln.source_row,
                "bill_no": ln.bill_no,
                "bill_date": ln.bill_date.isoformat(),
                "bill_amount": _num(ln.bill_amount),
                "party_name": ln.party_name,
                "party_key": ln.party_key,
                "product_name": ln.product_name,
                "product_key": ln.product_key,
                "quantity": _num(ln.quantity),
                "rate": _num(ln.rate),
                "discount_pct": _num(ln.discount_pct),
                "line_value": _num(ln.line_value),
                "flags": ln.flags,
                "gst_period_start": (
                    ln.gst_period_start.isoformat() if ln.gst_period_start else None
                ),
                "gst_pct": _num(ln.gst_pct),
                "gst_basis": ln.gst_basis,
            }
            for ln in lines[start : start + _CHUNK]
        ]
        session.execute(stmt, {"import_id": import_id, "rows": json.dumps(rows)})


def insert_parties(session: Session, import_id: UUID, parties: list[ParsedParty]) -> None:
    stmt = text(
        """
        insert into public.invoice_finder_parties
          (import_id, party_key, party_name, name_variants, invoice_count, line_count,
           first_bill_date, last_bill_date)
        select :import_id, r.party_key, r.party_name, r.name_variants, r.invoice_count,
               r.line_count, r.first_bill_date, r.last_bill_date
          from jsonb_to_recordset(cast(:rows as jsonb)) as r(
                 party_key text, party_name text, name_variants text[], invoice_count integer,
                 line_count integer, first_bill_date date, last_bill_date date)
        """
    )
    for start in range(0, len(parties), _CHUNK):
        rows = [
            {
                "party_key": p.party_key,
                "party_name": p.party_name,
                "name_variants": p.name_variants,
                "invoice_count": p.invoice_count,
                "line_count": p.line_count,
                "first_bill_date": p.first_bill_date.isoformat(),
                "last_bill_date": p.last_bill_date.isoformat(),
            }
            for p in parties[start : start + _CHUNK]
        ]
        session.execute(stmt, {"import_id": import_id, "rows": json.dumps(rows)})


def search_parties(
    session: Session, import_id: UUID, tokens: list[str], prefix: str, limit: int
) -> list[dict[str, Any]]:
    """Every token must occur in the party key (case / spacing already normalised by the caller).
    Names starting with the query first, then the busiest parties, then by name."""
    patterns = [
        "%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for t in tokens
    ]
    return [
        dict(r)
        for r in session.execute(
            text(
                """
                select party_key, party_name, name_variants, invoice_count, line_count,
                       first_bill_date, last_bill_date
                  from public.invoice_finder_parties
                 where import_id = :import_id
                   and party_key like all (cast(:patterns as text[]))
                 order by (left(party_key, length(:prefix)) = :prefix) desc,
                          invoice_count desc, party_key
                 limit :limit
                """
            ),
            {"import_id": import_id, "patterns": patterns, "prefix": prefix, "limit": limit},
        ).mappings()
    ]


def get_party(session: Session, import_id: UUID, key: str) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select party_key, party_name, name_variants, invoice_count, line_count,
                       first_bill_date, last_bill_date
                  from public.invoice_finder_parties
                 where import_id = :import_id and party_key = :key
                """
            ),
            {"import_id": import_id, "key": key},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def party_lines(session: Session, import_id: UUID, key: str, limit: int) -> list[dict[str, Any]]:
    """The party's lines, newest invoice first, lines in sheet order within an invoice."""
    return [
        dict(r)
        for r in session.execute(
            text(
                """
                select line_key, source_row, bill_no, bill_date, bill_amount, party_name,
                       product_name, product_key, quantity, rate, discount_pct, line_value,
                       flags, gst_period_start, gst_pct, gst_basis
                  from public.invoice_finder_lines
                 where import_id = :import_id and party_key = :key
                 order by bill_date desc, bill_no desc, source_row
                 limit :limit
                """
            ),
            {"import_id": import_id, "key": key, "limit": limit},
        ).mappings()
    ]


def other_parties_of_bills(
    session: Session, import_id: UUID, key: str, bill_nos: list[str]
) -> dict[str, list[str]]:
    """For flagged bills: the other parties the same bill no. appears under."""
    if not bill_nos:
        return {}
    rows = session.execute(
        text(
            """
            select bill_no, array_agg(distinct party_name order by party_name) as parties
              from public.invoice_finder_lines
             where import_id = :import_id and bill_no = any(cast(:bills as text[]))
               and party_key <> :key
             group by bill_no
            """
        ),
        {"import_id": import_id, "bills": bill_nos, "key": key},
    ).mappings()
    return {r["bill_no"]: list(r["parties"]) for r in rows}


# ------------------------------------------------------------------ GST % per product


def manual_gst_rates(
    session: Session, product_keys: list[str]
) -> dict[tuple[str, date | None], Decimal]:
    if not product_keys:
        return {}
    rows = session.execute(
        text(
            "select product_key, period_start, gst_pct from public.invoice_finder_gst_rates"
            " where product_key = any(cast(:keys as text[]))"
        ),
        {"keys": product_keys},
    ).all()
    return {(r.product_key, r.period_start): r.gst_pct for r in rows}


def manual_gst_rows(session: Session) -> dict[tuple[str, date | None], dict[str, Any]]:
    rows = session.execute(
        text(
            """
            select g.product_key, g.period_start, g.gst_pct, g.updated_at,
                   p.full_name as updated_by_name
              from public.invoice_finder_gst_rates g
              left join public.profiles p on p.id = g.updated_by
            """
        )
    ).mappings()
    return {(r["product_key"], r["period_start"]): dict(r) for r in rows}


def product_periods(session: Session, import_id: UUID) -> list[dict[str, Any]]:
    """Every product + GST period of the import: line count, most used spelling, learned %."""
    return [
        dict(r)
        for r in session.execute(
            text(
                """
                select product_key, gst_period_start,
                       mode() within group (order by product_name) as product_name,
                       count(*)::int as line_count,
                       max(gst_pct) filter (where gst_basis is not null) as learned_pct
                  from public.invoice_finder_lines
                 where import_id = :import_id
                 group by product_key, gst_period_start
                 order by product_key, gst_period_start nulls first
                """
            ),
            {"import_id": import_id},
        ).mappings()
    ]


def product_names(session: Session, import_id: UUID) -> dict[str, str]:
    """product_key -> most used spelling, for the import."""
    rows = session.execute(
        text(
            """
            select product_key, mode() within group (order by product_name) as product_name
              from public.invoice_finder_lines
             where import_id = :import_id
             group by product_key
            """
        ),
        {"import_id": import_id},
    ).all()
    return {r.product_key: r.product_name for r in rows}


def upsert_manual_gst(
    session: Session, key: str, name: str, period: date | None, pct: Decimal
) -> None:
    session.execute(
        text(
            """
            insert into public.invoice_finder_gst_rates
              (product_key, product_name, period_start, gst_pct)
            values (:key, :name, :period, :pct)
            on conflict (product_key, period_start) do update
               set gst_pct = excluded.gst_pct, product_name = excluded.product_name,
                   updated_by = rms_private.current_actor()
             where public.invoice_finder_gst_rates.gst_pct is distinct from excluded.gst_pct
            """
        ),
        {"key": key, "name": name, "period": period, "pct": pct},
    )


def delete_manual_gst(session: Session, key: str, period: date | None) -> None:
    session.execute(
        text(
            "delete from public.invoice_finder_gst_rates"
            " where product_key = :key and period_start is not distinct from :period"
        ),
        {"key": key, "period": period},
    )


# ------------------------------------------------------------------ DEC-97 calculation sheets


def lines_by_keys(
    session: Session, import_id: UUID, key: str, line_keys: list[str]
) -> dict[str, dict[str, Any]]:
    """The party's invoice lines of the active dataset, by line key."""
    rows = session.execute(
        text(
            """
            select line_key, bill_no, bill_date, product_name, product_key, quantity, rate,
                   discount_pct, flags, gst_period_start, gst_pct, gst_basis
              from public.invoice_finder_lines
             where import_id = :import_id and party_key = :key
               and line_key = any(cast(:keys as text[]))
            """
        ),
        {"import_id": import_id, "key": key, "keys": line_keys},
    ).mappings()
    return {str(r["line_key"]): dict(r) for r in rows}


def next_sheet_no(session: Session) -> str:
    return str(
        session.execute(text("select rms_private.next_number('INVOICE_CALC_SHEET')")).scalar_one()
    )


def insert_sheet(session: Session, values: dict[str, Any]) -> UUID:
    res = session.execute(
        text(
            """
            insert into public.invoice_calc_sheets
              (sheet_no, party_key, party_name, import_id, line_count, total_qty,
               taxable_amount, gst_amount, total_amount, gst_missing_lines, remarks)
            values (:sheet_no, :party_key, :party_name, :import_id, :line_count, :total_qty,
                    :taxable_amount, :gst_amount, :total_amount, :gst_missing_lines, :remarks)
            returning id
            """
        ),
        values,
    ).scalar_one()
    return UUID(str(res))


def insert_sheet_lines(session: Session, sheet_id: UUID, lines: list[dict[str, Any]]) -> None:
    session.execute(
        text(
            """
            insert into public.invoice_calc_sheet_lines
              (sheet_id, line_no, line_key, bill_no, bill_date, product_name, invoice_qty,
               cn_qty, rate, discount_pct, net_rate, taxable_amount, gst_pct, gst_basis,
               gst_amount, total_amount, qty_above_invoice)
            values (:sheet_id, :line_no, :line_key, :bill_no, :bill_date, :product_name,
                    :invoice_qty, :cn_qty, :rate, :discount_pct, :net_rate, :taxable_amount,
                    :gst_pct, :gst_basis, :gst_amount, :total_amount, :qty_above_invoice)
            """
        ),
        [{**ln, "sheet_id": sheet_id} for ln in lines],
    )


_SHEET_SELECT = """
select s.id, s.sheet_no, s.party_key, s.party_name, s.line_count, s.total_qty,
       s.taxable_amount, s.gst_amount, s.total_amount, s.gst_missing_lines, s.remarks,
       s.created_at, p.full_name as created_by_name, i.imported_at as dataset_imported_at
  from public.invoice_calc_sheets s
  join public.invoice_finder_imports i on i.id = s.import_id
  left join public.profiles p on p.id = s.created_by
"""


def get_sheet(session: Session, sheet_id: UUID) -> dict[str, Any] | None:
    row = session.execute(text(f"{_SHEET_SELECT} where s.id = :id"), {"id": sheet_id}).mappings()
    first = row.first()
    return dict(first) if first else None


def lock_sheet(session: Session, sheet_id: UUID) -> bool:
    return (
        session.execute(
            text("select 1 from public.invoice_calc_sheets where id = :id for update"),
            {"id": sheet_id},
        ).first()
        is not None
    )


def party_sheets(session: Session, key: str, limit: int) -> list[dict[str, Any]]:
    rows = session.execute(
        text(f"{_SHEET_SELECT} where s.party_key = :key order by s.created_at desc limit :limit"),
        {"key": key, "limit": limit},
    ).mappings()
    return [dict(r) for r in rows]


def sheet_lines(session: Session, sheet_id: UUID) -> list[dict[str, Any]]:
    rows = session.execute(
        text(
            """
            select line_no, line_key, bill_no, bill_date, product_name, invoice_qty, cn_qty,
                   rate, discount_pct, net_rate, taxable_amount, gst_pct, gst_basis, gst_amount,
                   total_amount, qty_above_invoice
              from public.invoice_calc_sheet_lines
             where sheet_id = :id
             order by line_no
            """
        ),
        {"id": sheet_id},
    ).mappings()
    return [dict(r) for r in rows]


_CN_SELECT = """
select c.id, c.sheet_id, s.sheet_no, s.party_name, c.cn_no, c.cn_date, c.sheet_value,
       c.cn_value, c.is_value_modified, c.value_difference, c.override_reason, c.created_at,
       p.full_name as created_by_name
  from public.invoice_finder_credit_notes c
  join public.invoice_calc_sheets s on s.id = c.sheet_id
  left join public.profiles p on p.id = c.created_by
"""


def credit_notes_of_sheets(session: Session, sheet_ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
    if not sheet_ids:
        return {}
    rows = session.execute(
        text(f"{_CN_SELECT} where c.sheet_id = any(cast(:ids as uuid[]))"),
        {"ids": [str(i) for i in sheet_ids]},
    ).mappings()
    return {r["sheet_id"]: dict(r) for r in rows}


def cn_no_exists(session: Session, cn_no: str) -> bool:
    return (
        session.execute(
            text(
                """select 1 from public.invoice_finder_credit_notes
                    where upper(btrim(cn_no)) = upper(btrim(:n))"""
            ),
            {"n": cn_no},
        ).first()
        is not None
    )


def insert_credit_note(session: Session, values: dict[str, Any]) -> UUID:
    res = session.execute(
        text(
            """
            insert into public.invoice_finder_credit_notes
              (sheet_id, cn_no, cn_date, sheet_value, cn_value, override_reason)
            values (:sheet_id, :cn_no, :cn_date, :sheet_value, :cn_value, :override_reason)
            returning id
            """
        ),
        values,
    ).scalar_one()
    return UUID(str(res))


def list_credit_notes(session: Session, modified_only: bool, limit: int) -> list[dict[str, Any]]:
    rows = session.execute(
        text(
            f"""{_CN_SELECT}
             where (not :mod or c.is_value_modified)
             order by c.created_at desc
             limit :limit"""
        ),
        {"mod": modified_only, "limit": limit},
    ).mappings()
    return [dict(r) for r in rows]


def modified_count(session: Session) -> int:
    return int(
        session.execute(
            text("select count(*) from public.invoice_finder_credit_notes where is_value_modified")
        ).scalar_one()
    )


def published_template(session: Session, code: str) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select code, name, version_no, coalesce(snapshot, layout) as layout
                  from public.print_templates
                 where code = :code and status = 'PUBLISHED'
                 order by version_no desc
                 limit 1
                """
            ),
            {"code": code},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def business_today(session: Session) -> date:
    value = session.execute(text("select rms_private.business_today()")).scalar_one()
    return value if isinstance(value, date) else date.fromisoformat(str(value))
