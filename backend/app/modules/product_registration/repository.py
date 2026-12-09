"""Product Registration SQL (DEC-83). SQL only, no business rules (CLAUDE.md rule g)."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def _all(db: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in db.execute(text(sql), params or {}).mappings()]


def _one(db: Session, sql: str, params: dict[str, Any] | None = None) -> dict[str, Any] | None:
    row = db.execute(text(sql), params or {}).mappings().first()
    return dict(row) if row else None


# --- configuration -----------------------------------------------------------------------------
def get_setting(db: Session, key: str) -> Any:
    return db.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def next_number(db: Session, series_code: str) -> str:
    return str(
        db.execute(
            text("select rms_private.next_number(:code, rms_private.business_today())"),
            {"code": series_code},
        ).scalar_one()
    )


def option_label(db: Session, set_code: str, code: str) -> str | None:
    value = db.execute(
        text(
            """select oi.label from public.option_items oi
                 join public.option_sets os on os.id = oi.option_set_id
                where os.code = :s and oi.code = :c and oi.is_active"""
        ),
        {"s": set_code, "c": code},
    ).scalar()
    return str(value) if value is not None else None


def options(db: Session, set_code: str) -> list[dict[str, Any]]:
    return _all(
        db,
        """select oi.code, oi.label from public.option_items oi
             join public.option_sets os on os.id = oi.option_set_id
            where os.code = :s and oi.is_active order by oi.sort_order, oi.label""",
        {"s": set_code},
    )


def insert_audit(
    db: Session, *, table: str, row_id: str | None, action: str, details: dict[str, Any]
) -> None:
    """G-17: a read-type event (labels printed / registrations exported) in the audit log."""
    db.execute(
        text(
            """insert into public.audit_log (table_name, row_id, action, "new", actor_id, request_id)
               values (:t, :r, :a, cast(:n as jsonb), rms_private.current_actor(),
                       rms_private.current_request_id())"""
        ),
        {"t": table, "r": row_id, "a": action, "n": json.dumps(details, default=str)},
    )


# --- pack sizes --------------------------------------------------------------------------------
_PACK_SELECT = """
select p.id as product_id, p.code as product_code, p.name as product_name,
       c.name as category_name, p.is_active, ps.units_per_carton, ps.updated_at
  from public.products p
  left join public.product_categories c on c.id = p.category_id
  left join public.product_pack_sizes ps on ps.product_id = p.id
"""


def _pack_where(
    q: str | None, category_id: UUID | None, missing_only: bool, active_only: bool
) -> tuple[str, dict[str, Any]]:
    clauses: list[str] = []
    params: dict[str, Any] = {}
    if q:
        clauses.append("(p.code ilike :q or p.name ilike :q)")
        params["q"] = f"%{q}%"
    if category_id:
        clauses.append("p.category_id = :cat")
        params["cat"] = category_id
    if missing_only:
        clauses.append("ps.product_id is null")
    if active_only:
        clauses.append("p.is_active")
    return (" where " + " and ".join(clauses)) if clauses else "", params


def list_pack_sizes(
    db: Session,
    *,
    q: str | None,
    category_id: UUID | None,
    missing_only: bool,
    active_only: bool,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    where, params = _pack_where(q, category_id, missing_only, active_only)
    total = db.execute(
        text(
            f"""select count(*) from public.products p
                  left join public.product_pack_sizes ps on ps.product_id = p.id{where}"""
        ),
        params,
    ).scalar_one()
    rows = _all(
        db,
        f"{_PACK_SELECT}{where} order by p.name, p.code limit :limit offset :offset",
        {**params, "limit": limit, "offset": offset},
    )
    return rows, int(total)


def all_pack_sizes(db: Session) -> list[dict[str, Any]]:
    return _all(db, f"{_PACK_SELECT} where p.is_active order by c.name nulls last, p.name")


def get_pack_size(db: Session, product_id: UUID) -> dict[str, Any] | None:
    return _one(db, f"{_PACK_SELECT} where p.id = :id", {"id": product_id})


def products_by_code(db: Session, codes: Sequence[str]) -> dict[str, dict[str, Any]]:
    rows = _all(
        db,
        """select p.id, upper(p.code) as code_key, p.code, p.is_active, ps.units_per_carton
             from public.products p
             left join public.product_pack_sizes ps on ps.product_id = p.id
            where upper(p.code) = any(:codes)""",
        {"codes": [c.upper() for c in codes]},
    )
    return {str(r["code_key"]): r for r in rows}


def upsert_pack_size(db: Session, product_id: UUID, units_per_carton: int) -> None:
    db.execute(
        text(
            """insert into public.product_pack_sizes (product_id, units_per_carton)
               values (:p, :u)
               on conflict (product_id) do update
                  set units_per_carton = excluded.units_per_carton,
                      updated_by = rms_private.current_actor()
                where product_pack_sizes.units_per_carton is distinct from excluded.units_per_carton"""
        ),
        {"p": product_id, "u": units_per_carton},
    )


# --- batches -----------------------------------------------------------------------------------
_BATCH_SELECT = """
select b.id, b.batch_no, b.product_id, b.product_code, b.product_name, b.units_per_carton,
       b.carton_count, b.unit_count, b.first_carton_serial, b.last_carton_serial, b.status,
       b.remarks, b.void_reason, b.voided_at, b.created_at, pr.full_name as created_by_name,
       (select count(*) from public.qr_units u
         where u.batch_id = b.id and u.status = 'REGISTERED')::int as registered_units,
       (select count(*) from public.qr_dispatch_cartons dc
          join public.qr_cartons c on c.id = dc.carton_id
         where c.batch_id = b.id and dc.is_active)::int as dispatched_cartons
  from public.qr_batches b
  left join public.profiles pr on pr.id = b.created_by
"""


def generate_batch(
    db: Session, product_id: UUID, cartons: int, units_per_carton: int, remarks: str | None
) -> UUID:
    value = db.execute(
        text("select rms_private.qr_generate_batch(:p, :c, :u, :r)"),
        {"p": product_id, "c": cartons, "u": units_per_carton, "r": remarks},
    ).scalar_one()
    return UUID(str(value))


def void_batch(db: Session, batch_id: UUID, reason: str) -> None:
    db.execute(text("select rms_private.qr_void_batch(:b, :r)"), {"b": batch_id, "r": reason})


def get_batch(db: Session, batch_id: UUID) -> dict[str, Any] | None:
    return _one(db, f"{_BATCH_SELECT} where b.id = :id", {"id": batch_id})


def list_batches(
    db: Session,
    *,
    q: str | None,
    product_id: UUID | None,
    status: str | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    clauses: list[str] = []
    params: dict[str, Any] = {}
    if q:
        clauses.append(
            "(b.batch_no ilike :q or b.product_code ilike :q or b.product_name ilike :q"
            " or :qs between b.first_carton_serial and b.last_carton_serial)"
        )
        params["q"] = f"%{q}%"
        params["qs"] = q.upper()
    if product_id:
        clauses.append("b.product_id = :pid")
        params["pid"] = product_id
    if status:
        clauses.append("b.status = :st")
        params["st"] = status
    where = (" where " + " and ".join(clauses)) if clauses else ""
    total = db.execute(
        text(f"select count(*) from public.qr_batches b{where}"), params
    ).scalar_one()
    rows = _all(
        db,
        f"{_BATCH_SELECT}{where} order by b.created_at desc limit :limit offset :offset",
        {**params, "limit": limit, "offset": offset},
    )
    return rows, int(total)


def batch_cartons(db: Session, batch_id: UUID) -> list[dict[str, Any]]:
    return _all(
        db,
        """select c.id, c.carton_no, c.serial_no, c.token, c.status,
                  (select count(*) from public.qr_units u where u.carton_id = c.id)::int as unit_count,
                  (select count(*) from public.qr_units u
                    where u.carton_id = c.id and u.status = 'REGISTERED')::int as registered_units,
                  d.id as dispatch_id, d.dispatch_no, d.party_name
             from public.qr_cartons c
             left join public.qr_dispatch_cartons dc on dc.carton_id = c.id and dc.is_active
             left join public.qr_dispatches d on d.id = dc.dispatch_id
            where c.batch_id = :b
            order by c.carton_no""",
        {"b": batch_id},
    )


def batch_label_rows(db: Session, batch_id: UUID) -> list[dict[str, Any]]:
    """Every carton with its units, in print order."""
    return _all(
        db,
        """select c.carton_no, c.serial_no as carton_serial, c.token as carton_token,
                  u.unit_no, u.serial_no as unit_serial, u.token as unit_token
             from public.qr_cartons c
             join public.qr_units u on u.carton_id = c.id
            where c.batch_id = :b
            order by c.carton_no, u.unit_no""",
        {"b": batch_id},
    )


# --- lookup ------------------------------------------------------------------------------------
_CARTON_SELECT = """
select c.id, c.serial_no, c.token, c.status, c.batch_id, b.batch_no, b.product_code, b.product_name,
       (select count(*) from public.qr_units u where u.carton_id = c.id)::int as unit_count,
       (select count(*) from public.qr_units u
         where u.carton_id = c.id and u.status = 'REGISTERED')::int as registered_units
  from public.qr_cartons c
  join public.qr_batches b on b.id = c.batch_id
"""

_UNIT_SELECT = """
select u.id, u.serial_no, u.token, u.status, u.batch_id, u.carton_id, b.batch_no,
       b.product_id, b.product_code, b.product_name, c.serial_no as carton_serial
  from public.qr_units u
  join public.qr_cartons c on c.id = u.carton_id
  join public.qr_batches b on b.id = u.batch_id
"""


def carton_by(
    db: Session, *, token: str | None = None, serial: str | None = None
) -> dict[str, Any] | None:
    if token:
        return _one(db, f"{_CARTON_SELECT} where c.token = :t", {"t": token})
    return _one(
        db, f"{_CARTON_SELECT} where upper(c.serial_no) = :s", {"s": (serial or "").upper()}
    )


def unit_by(
    db: Session, *, token: str | None = None, serial: str | None = None, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update of u" if for_update else ""
    if token:
        return _one(db, f"{_UNIT_SELECT} where u.token = :t{lock}", {"t": token})
    return _one(
        db, f"{_UNIT_SELECT} where upper(u.serial_no) = :s{lock}", {"s": (serial or "").upper()}
    )


def active_dispatch_for_carton(db: Session, carton_id: UUID) -> dict[str, Any] | None:
    return _one(
        db,
        """select d.id as dispatch_id, d.dispatch_no, d.party_id, d.party_name, d.doc_type_label,
                  d.doc_no, d.doc_date
             from public.qr_dispatch_cartons dc
             join public.qr_dispatches d on d.id = dc.dispatch_id
            where dc.carton_id = :c and dc.is_active""",
        {"c": carton_id},
    )


def registration_for_unit(db: Session, unit_id: UUID) -> dict[str, Any] | None:
    return _one(
        db,
        """select r.id as registration_id, r.registration_no, r.full_name, r.mobile, r.state_name,
                  r.district_name, r.created_at as registered_at
             from public.product_registrations r where r.unit_id = :u""",
        {"u": unit_id},
    )


# --- dispatch ----------------------------------------------------------------------------------
def search_parties(db: Session, q: str, limit: int) -> list[dict[str, Any]]:
    return _all(
        db,
        """select p.id, p.code, p.name, st.name as station_name
             from public.parties p
             left join public.stations st on st.id = p.station_id
            where p.is_active and (p.name ilike :q or p.code ilike :q)
            order by p.name limit :limit""",
        {"q": f"%{q}%", "limit": limit},
    )


def get_party(db: Session, party_id: UUID) -> dict[str, Any] | None:
    return _one(
        db, "select id, code, name, is_active from public.parties where id = :id", {"id": party_id}
    )


def cartons_for_codes(
    db: Session, tokens: Sequence[str], serials: Sequence[str]
) -> list[dict[str, Any]]:
    return _all(
        db,
        f"""{_CARTON_SELECT.replace("select c.id,", "select c.id, upper(c.serial_no) as serial_key,", 1)}
             where c.token = any(:tokens) or upper(c.serial_no) = any(:serials)""",
        {"tokens": list(tokens), "serials": [s.upper() for s in serials]},
    )


def active_dispatch_cartons(db: Session, carton_ids: Sequence[UUID]) -> dict[UUID, str]:
    rows = _all(
        db,
        """select dc.carton_id, d.dispatch_no from public.qr_dispatch_cartons dc
             join public.qr_dispatches d on d.id = dc.dispatch_id
            where dc.is_active and dc.carton_id = any(:ids)""",
        {"ids": list(carton_ids)},
    )
    return {UUID(str(r["carton_id"])): str(r["dispatch_no"]) for r in rows}


def insert_dispatch(db: Session, data: dict[str, Any]) -> UUID:
    value = db.execute(
        text(
            """insert into public.qr_dispatches
                 (dispatch_no, party_id, party_code, party_name, doc_type_code, doc_type_label,
                  doc_no, doc_date, remarks, carton_count)
               values (:dispatch_no, :party_id, :party_code, :party_name, :doc_type_code,
                       :doc_type_label, :doc_no, :doc_date, :remarks, :carton_count)
               returning id"""
        ),
        data,
    ).scalar_one()
    return UUID(str(value))


def insert_dispatch_cartons(db: Session, dispatch_id: UUID, carton_ids: Sequence[UUID]) -> None:
    db.execute(
        text(
            """insert into public.qr_dispatch_cartons (dispatch_id, carton_id)
               select :d, unnest(cast(:ids as uuid[]))"""
        ),
        {"d": dispatch_id, "ids": [str(i) for i in carton_ids]},
    )


_DISPATCH_SELECT = """
select d.id, d.dispatch_no, d.party_id, d.party_code, d.party_name, d.doc_type_code,
       d.doc_type_label, d.doc_no, d.doc_date, d.remarks, d.carton_count, d.status,
       d.cancel_reason, d.cancelled_at, d.created_at, pr.full_name as created_by_name,
       (select count(*) from public.qr_dispatch_cartons dc join public.qr_units u on u.carton_id = dc.carton_id
         where dc.dispatch_id = d.id)::int as unit_count
  from public.qr_dispatches d
  left join public.profiles pr on pr.id = d.created_by
"""


def get_dispatch(
    db: Session, dispatch_id: UUID, *, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update of d" if for_update else ""
    return _one(db, f"{_DISPATCH_SELECT} where d.id = :id{lock}", {"id": dispatch_id})


def list_dispatches(
    db: Session,
    *,
    q: str | None,
    party_id: UUID | None,
    status: str | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    clauses: list[str] = []
    params: dict[str, Any] = {}
    if q:
        clauses.append(
            "(d.dispatch_no ilike :q or d.doc_no ilike :q or d.party_name ilike :q"
            " or exists (select 1 from public.qr_dispatch_cartons dc join public.qr_cartons c"
            " on c.id = dc.carton_id where dc.dispatch_id = d.id and upper(c.serial_no) = :qs))"
        )
        params["q"] = f"%{q}%"
        params["qs"] = q.upper()
    if party_id:
        clauses.append("d.party_id = :pid")
        params["pid"] = party_id
    if status:
        clauses.append("d.status = :st")
        params["st"] = status
    where = (" where " + " and ".join(clauses)) if clauses else ""
    total = db.execute(
        text(f"select count(*) from public.qr_dispatches d{where}"), params
    ).scalar_one()
    rows = _all(
        db,
        f"{_DISPATCH_SELECT}{where} order by d.created_at desc limit :limit offset :offset",
        {**params, "limit": limit, "offset": offset},
    )
    return rows, int(total)


def dispatch_cartons(db: Session, dispatch_id: UUID) -> list[dict[str, Any]]:
    return _all(
        db,
        """select c.id as carton_id, c.serial_no, b.product_code, b.product_name, dc.is_active,
                  (select count(*) from public.qr_units u where u.carton_id = c.id)::int as unit_count,
                  (select count(*) from public.qr_units u
                    where u.carton_id = c.id and u.status = 'REGISTERED')::int as registered_units
             from public.qr_dispatch_cartons dc
             join public.qr_cartons c on c.id = dc.carton_id
             join public.qr_batches b on b.id = c.batch_id
            where dc.dispatch_id = :d
            order by c.serial_no""",
        {"d": dispatch_id},
    )


def cancel_dispatch(db: Session, dispatch_id: UUID, reason: str) -> None:
    db.execute(
        text("update public.qr_dispatch_cartons set is_active = false where dispatch_id = :d"),
        {"d": dispatch_id},
    )
    db.execute(
        text(
            """update public.qr_dispatches
                  set status = 'CANCELLED', cancel_reason = :r, cancelled_at = now(),
                      cancelled_by = rms_private.current_actor()
                where id = :d"""
        ),
        {"d": dispatch_id, "r": reason},
    )


# --- registrations (internal views) ------------------------------------------------------------
def _reg_where(f: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    clauses: list[str] = []
    params: dict[str, Any] = {}
    if f.get("q"):
        clauses.append(
            "(r.full_name ilike :q or r.mobile like :qd or r.registration_no ilike :q"
            " or r.unit_serial ilike :q or r.carton_serial ilike :q or r.product_name ilike :q)"
        )
        params["q"] = f"%{f['q']}%"
        params["qd"] = f"%{''.join(ch for ch in str(f['q']) if ch.isdigit()) or '#'}%"
    for key, col in (
        ("product_id", "r.product_id"),
        ("state_id", "r.state_id"),
        ("district_id", "r.district_id"),
        ("party_id", "r.party_id"),
        ("customer_id", "r.customer_id"),
    ):
        if f.get(key):
            clauses.append(f"{col} = :{key}")
            params[key] = f[key]
    if f.get("category_id"):
        clauses.append(
            "exists (select 1 from public.products p where p.id = r.product_id and p.category_id = :cat)"
        )
        params["cat"] = f["category_id"]
    if f.get("date_from"):
        clauses.append("r.created_at >= cast(:df as date)")
        params["df"] = f["date_from"]
    if f.get("date_to"):
        clauses.append("r.created_at < cast(:dt as date) + 1")
        params["dt"] = f["date_to"]
    return (" where " + " and ".join(clauses)) if clauses else "", params


_REG_COLUMNS = """r.id, r.registration_no, r.created_at, r.product_id, r.product_code, r.product_name,
       r.unit_serial, r.carton_serial, r.customer_id, r.full_name, r.mobile, r.state_name,
       r.district_name, r.party_name, r.language"""


def list_registrations(
    db: Session, filters: dict[str, Any], *, limit: int, offset: int
) -> tuple[list[dict[str, Any]], int]:
    where, params = _reg_where(filters)
    total = db.execute(
        text(f"select count(*) from public.product_registrations r{where}"), params
    ).scalar_one()
    rows = _all(
        db,
        f"""select {_REG_COLUMNS} from public.product_registrations r{where}
             order by r.created_at desc limit :limit offset :offset""",
        {**params, "limit": limit, "offset": offset},
    )
    return rows, int(total)


def iter_registrations(
    db: Session, filters: dict[str, Any], *, max_rows: int
) -> Iterator[dict[str, Any]]:
    where, params = _reg_where(filters)
    result = db.execute(
        text(
            f"""select {_REG_COLUMNS}, r.batch_id, r.consented_at, r.consent_version
                  from public.product_registrations r{where}
                 order by r.created_at desc limit :limit"""
        ),
        {**params, "limit": max_rows},
    ).mappings()
    for row in result:
        yield dict(row)


def list_customers(
    db: Session,
    *,
    q: str | None,
    state_id: UUID | None,
    district_id: UUID | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    clauses: list[str] = []
    params: dict[str, Any] = {}
    if q:
        clauses.append("(c.full_name ilike :q or c.mobile like :qd)")
        params["q"] = f"%{q}%"
        params["qd"] = f"%{''.join(ch for ch in q if ch.isdigit()) or '#'}%"
    if state_id:
        clauses.append("c.state_id = :sid")
        params["sid"] = state_id
    if district_id:
        clauses.append("c.district_id = :did")
        params["did"] = district_id
    where = (" where " + " and ".join(clauses)) if clauses else ""
    total = db.execute(
        text(f"select count(*) from public.registration_customers c{where}"), params
    ).scalar_one()
    rows = _all(
        db,
        f"""select c.id, c.full_name, c.mobile, s.name as state_name, d.name as district_name,
                   (select count(*) from public.product_registrations r where r.customer_id = c.id)::int
                     as registrations,
                   c.first_registered_at, c.last_registered_at
              from public.registration_customers c
              join public.states s on s.id = c.state_id
              join public.districts d on d.id = c.district_id{where}
             order by c.last_registered_at desc limit :limit offset :offset""",
        {**params, "limit": limit, "offset": offset},
    )
    return rows, int(total)


_GROUPS: dict[str, tuple[str, str, str]] = {
    # group: (key expr, label expr, sublabel expr)
    "state": ("r.state_id::text", "r.state_name", "null"),
    "district": ("r.district_id::text", "r.district_name", "r.state_name"),
    "product": ("r.product_id::text", "r.product_name", "r.product_code"),
    "distributor": ("r.party_id::text", "coalesce(r.party_name, '')", "null"),
}


def summary(db: Session, group: str, filters: dict[str, Any]) -> list[dict[str, Any]]:
    key, label, sub = _GROUPS[group]
    where, params = _reg_where(filters)
    return _all(
        db,
        f"""select {key} as key, {label} as label, {sub} as sublabel,
                   count(*)::int as registrations, count(distinct r.customer_id)::int as customers
              from public.product_registrations r{where}
             group by 1, 2, 3
             order by registrations desc, label
             limit 500""",
        params,
    )


def overview(db: Session) -> dict[str, Any]:
    row = _one(
        db,
        """select (select count(*) from public.product_registrations)::int as registrations,
                  (select count(*) from public.registration_customers)::int as customers,
                  (select coalesce(sum(unit_count), 0) from public.qr_batches where status = 'ACTIVE')::int
                    as units_generated,
                  (select count(*) from public.qr_units where status = 'REGISTERED')::int as units_registered,
                  (select count(*) from public.qr_dispatch_cartons where is_active)::int as cartons_dispatched,
                  (select count(*) from public.product_registrations
                    where created_at >= now() - interval '30 days')::int as registrations_last_30_days""",
    )
    return row or {}


# --- public ------------------------------------------------------------------------------------
def texts(db: Session, lang: str) -> dict[str, str]:
    rows = db.execute(
        text("select key, text from public.registration_texts where lang = :l"), {"l": lang}
    ).all()
    return {str(k): str(v) for k, v in rows}


def language_names(db: Session, langs: Sequence[str]) -> dict[str, str]:
    rows = db.execute(
        text(
            "select lang, text from public.registration_texts where key = 'lang.name' and lang = any(:l)"
        ),
        {"l": list(langs)},
    ).all()
    return {str(k): str(v) for k, v in rows}


def states(db: Session) -> list[dict[str, Any]]:
    return _all(
        db,
        """select s.code, s.name from public.states s
            where s.is_active and s.code is not null
              and exists (select 1 from public.districts d where d.state_id = s.id and d.is_active)
            order by s.name""",
    )


def districts_for_state(db: Session, state_code: str) -> list[dict[str, Any]]:
    return _all(
        db,
        """select d.id, d.name from public.districts d join public.states s on s.id = d.state_id
            where s.code = :c and d.is_active order by d.name""",
        {"c": state_code},
    )


def state_by_code(db: Session, code: str) -> dict[str, Any] | None:
    return _one(db, "select id, name from public.states where code = :c and is_active", {"c": code})


def district(db: Session, district_id: UUID) -> dict[str, Any] | None:
    return _one(
        db,
        "select id, state_id, name, is_active from public.districts where id = :id",
        {"id": district_id},
    )


def latest_otp_at(db: Session, mobile: str) -> datetime | None:
    value = db.execute(
        text("select max(created_at) from public.registration_otps where mobile = :m"),
        {"m": mobile},
    ).scalar()
    return value if isinstance(value, datetime) else None


def otps_since(db: Session, mobile: str, since: datetime) -> int:
    return int(
        db.execute(
            text(
                "select count(*) from public.registration_otps where mobile = :m and created_at >= :s"
            ),
            {"m": mobile, "s": since},
        ).scalar_one()
    )


def lock_mobile(db: Session, mobile: str) -> None:
    """Serialise OTP requests per mobile (transaction-scoped advisory lock)."""
    db.execute(
        text("select pg_advisory_xact_lock(hashtextextended('otp:' || :m, 0))"), {"m": mobile}
    )


def insert_otp(db: Session, data: dict[str, Any]) -> None:
    db.execute(
        text(
            """insert into public.registration_otps
                 (id, mobile, code_hash, expires_at, max_attempts, channel, client_ip)
               values (:id, :mobile, :code_hash, :expires_at, :max_attempts, :channel, :client_ip)"""
        ),
        data,
    )


def get_otp(db: Session, otp_id: UUID) -> dict[str, Any] | None:
    return _one(
        db,
        """select id, mobile, code_hash, expires_at, attempts, max_attempts, verified_at, now() as db_now
             from public.registration_otps where id = :id for update""",
        {"id": otp_id},
    )


def add_otp_attempt(db: Session, otp_id: UUID, *, verified: bool) -> None:
    db.execute(
        text(
            """update public.registration_otps
                  set attempts = attempts + 1,
                      verified_at = case when :v then now() else verified_at end
                where id = :id"""
        ),
        {"id": otp_id, "v": verified},
    )


def insert_session(
    db: Session, token_hash: str, mobile: str, otp_id: UUID, expires_at: datetime
) -> None:
    db.execute(
        text(
            """insert into public.registration_sessions (token_hash, mobile, otp_id, expires_at)
               values (:h, :m, :o, :e)"""
        ),
        {"h": token_hash, "m": mobile, "o": otp_id, "e": expires_at},
    )


def session_mobile(db: Session, token_hash: str) -> str | None:
    value = db.execute(
        text(
            "select mobile from public.registration_sessions where token_hash = :h and expires_at > now()"
        ),
        {"h": token_hash},
    ).scalar()
    return str(value) if value is not None else None


def db_now(db: Session) -> datetime:
    value = db.execute(text("select now()")).scalar_one()
    assert isinstance(value, datetime)  # noqa: S101
    return value


def upsert_customer(
    db: Session, *, mobile: str, full_name: str, state_id: UUID, district_id: UUID
) -> UUID:
    value = db.execute(
        text(
            """insert into public.registration_customers (mobile, full_name, state_id, district_id)
               values (:m, :n, :s, :d)
               on conflict (mobile) do update
                  set full_name = excluded.full_name, state_id = excluded.state_id,
                      district_id = excluded.district_id, last_registered_at = now()
               returning id"""
        ),
        {"m": mobile, "n": full_name, "s": state_id, "d": district_id},
    ).scalar_one()
    return UUID(str(value))


def insert_registration(db: Session, data: dict[str, Any]) -> dict[str, Any]:
    row = (
        db.execute(
            text(
                """insert into public.product_registrations
                 (registration_no, unit_id, carton_id, batch_id, product_id, product_code,
                  product_name, unit_serial, carton_serial, customer_id, full_name, mobile,
                  state_id, state_name, district_id, district_name, dispatch_id, party_id,
                  party_name, language, consent_version, consented_at, client_ip, user_agent)
               values (:registration_no, :unit_id, :carton_id, :batch_id, :product_id,
                       :product_code, :product_name, :unit_serial, :carton_serial, :customer_id,
                       :full_name, :mobile, :state_id, :state_name, :district_id, :district_name,
                       :dispatch_id, :party_id, :party_name, :language, :consent_version, now(),
                       :client_ip, :user_agent)
               returning registration_no, product_name, unit_serial, created_at as registered_at"""
            ),
            data,
        )
        .mappings()
        .one()
    )
    return dict(row)
