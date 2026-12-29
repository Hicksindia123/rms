"""SQL of the Credit Note and Challan overview (DEC-104): read only, SQL only."""

from __future__ import annotations

from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

# One row per goods slip in Accounts and per refunded E-Commerce order. A CN typed before DEC-104
# has no gs_credit_notes record: it counts as issued by the person who saved the entry.
_ROWS = """
select 'OFFLINE' as channel, g.id as ref_id, g.gs_no as ref_no,
       coalesce(g.gate_entry_date, (g.created_at at time zone 'Asia/Kolkata')::date) as ref_date,
       null::text as platform_code, null::text as platform_label, p.name as party_or_order,
       case when not ge.requires_cn then 'NOT_REQUIRED'
            when ge.cn_no is null then 'PENDING' else 'ISSUED' end as cn_status,
       ge.cn_no, ge.cn_date, ge.cn_value,
       case when ge.cn_no is not null then coalesce(ip.full_name, ep.full_name) end as cn_by_name,
       case when ge.cn_no is not null then coalesce(c.issued_at, ge.entered_at) end as cn_at,
       case when not ge.requires_challan then 'NOT_REQUIRED'
            when done.id is null then 'PENDING' else 'ISSUED' end as challan_status,
       ge.challan_no, ge.challan_date,
       case when ge.requires_challan then dp.full_name end as challan_by_name,
       case when ge.requires_challan then done.completed_at end as challan_at
  from public.ac_gs_entries ge
  join public.ac_action_slips s on s.id = ge.ac_action_slip_id and s.status = 'CURRENT'
  join public.goods_slips g on g.id = ge.gs_id
  left join public.parties p on p.id = g.party_id
  left join public.gs_credit_notes c on c.gs_id = g.id
  left join public.profiles ip on ip.id = c.issued_by
  left join public.profiles ep on ep.id = ge.entered_by
  left join public.ac_entry_completions done on done.ac_action_slip_id = s.id
  left join public.profiles dp on dp.id = done.completed_by
 where g.status <> 'CANCELLED'
union all
select 'ECOMMERCE', r.id, r.return_no, r.entry_date, r.platform_code, r.platform_label, r.order_id,
       case when c.id is null then 'PENDING' else 'ISSUED' end,
       c.cn_no, c.cn_date, c.cn_value, p.full_name, c.created_at,
       'NOT_REQUIRED', null, null, null, null
  from public.ecommerce_returns r
  left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
  left join public.profiles p on p.id = c.created_by
 where r.resolved_at is not null and r.status <> 'VOIDED'
   and (c.id is not null or r.status in ('PENDING_UNBOXING', 'UNBOXED'))
   and rms_private.ecom_refund_qty(r.id) > 0
"""

_FILTER = """
 where (cast(:channel as text) is null or x.channel = :channel)
   and (cast(:platform as text) is null or x.platform_code = :platform)
   and (cast(:cn as text) is null or x.cn_status = :cn)
   and (cast(:challan as text) is null or x.challan_status = :challan)
   and (cast(:q as text) is null or x.ref_no ilike :q or x.party_or_order ilike :q
        or x.cn_no ilike :q or x.challan_no ilike :q)
   and (cast(:by as text) is null or x.cn_by_name ilike :by or x.challan_by_name ilike :by)
   and (cast(:date_from as date) is null or x.ref_date >= :date_from)
   and (cast(:date_to as date) is null or x.ref_date <= :date_to)
"""


def rows(session: Session, filters: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    sql = f"""
        select * from ({_ROWS}) x {_FILTER}
         order by ('PENDING' in (x.cn_status, x.challan_status)) desc, x.ref_date desc, x.ref_no
         limit :limit
    """  # noqa: S608 - constant fragments
    return [dict(r) for r in session.execute(text(sql), {**filters, "limit": limit}).mappings()]


def counts(session: Session, filters: dict[str, Any]) -> dict[str, Any]:
    parts = ["count(*)::int as rows"]
    for name, channel in (("offline", "OFFLINE"), ("ecom", "ECOMMERCE")):
        for status in ("PENDING", "ISSUED"):
            parts.append(
                f"count(*) filter (where channel = '{channel}' and cn_status = '{status}')::int"
                f" as {name}_cn_{status.lower()}"
            )
        parts.append(
            f"coalesce(sum(cn_value) filter (where channel = '{channel}'), 0) as {name}_cn_value"
        )
    for status in ("PENDING", "ISSUED"):
        parts.append(
            f"count(*) filter (where challan_status = '{status}')::int as challan_{status.lower()}"
        )
    sql = f"select {', '.join(parts)} from ({_ROWS}) x {_FILTER}"  # noqa: S608 - constants
    return dict(session.execute(text(sql), filters).mappings().one())
