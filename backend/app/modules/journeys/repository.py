"""Role journey SQL (change plan Phase 10, AMD-22). SQL only, no business rules.

Each work queue (`journey_steps.queue_code`) is one fixed SQL fragment that yields the goods slips
waiting at that step. The fragments mirror the queue screens of the owning modules (cited per
queue) so the counts in My Work match what the queue screen shows.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

# "Since" for a status queue: when the GS entered its current status.
_SINCE_STATUS = """coalesce((select max(h."at") from public.gs_status_history h
                             where h.gs_id = g.id and h.to_status = g.status), g.created_at)"""

# Every fragment selects: gs_id, gs_no, party_name, station_name, target_id, since.
_GS_COLS = "g.id as gs_id, g.gs_no, pa.name as party_name, st.name as station_name"
_GS_JOINS = """left join public.parties pa on pa.id = g.party_id
               left join public.stations st on st.id = g.station_id"""

_QUEUES: dict[str, str] = {
    # AMD-04: Carton Opening works GATE_CREATED / UNBOXING (unboxing module).
    "CARTON_OPENING": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status in ('GATE_CREATED', 'UNBOXING')""",  # noqa: S608
    # DEC-53: Counting & Categorisation are one step: ITEMIZATION plus slips the RM sent back to
    # CATEGORISATION (split-only). The CATEGORISATION queue is kept for any role still mapped.
    "COUNTING": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status in ('ITEMIZATION', 'CATEGORISATION')""",  # noqa: S608
    "CATEGORISATION": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'CATEGORISATION'""",  # noqa: S608
    # Phase 2 / P2-05: Product Inspection & Grading (inspection module).
    "INSPECTION": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'INSPECTION'""",  # noqa: S608
    # AMD-12: RM review until the RM approves and the Transfer Slip is generated (rm_review).
    "RM_REVIEW": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'RM_REVIEW' and g.transfer_slip_id is null""",  # noqa: S608
    # AMD-13: Transfer Slip waiting for the intermediate store to accept it (custody).
    "STORE_ACCEPT": f"""
        select {_GS_COLS}, t.id as target_id, t.initiated_at as since
          from public.goods_slips g
          join public.custody_transfers t on t.id = g.transfer_slip_id {_GS_JOINS}
         where g.status = 'RM_REVIEW' and t.status = 'INITIATED'""",  # noqa: S608
    # AMD-14 / DEC-55: held at the store, nothing planned or routed yet, not finalised
    # (department_routing queue).
    "DEPT_ROUTING": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'HELD_AT_INTERMEDIATE_STORE'
           and not exists (select 1 from public.department_routings dr
                            where dr.gs_id = g.id and dr.status <> 'CANCELLED')
           and not exists (select 1 from public.department_routing_plan_lines p
                            where p.gs_id = g.id and p.status <> 'CANCELLED')
           and not exists (select 1 from public.ac_action_slips s
                            where s.gs_id = g.id and s.status = 'CURRENT')""",  # noqa: S608
    # DEC-55: planned lines waiting for the Store issue (department_routing issue queue).
    "DEPT_ISSUE": f"""
        select {_GS_COLS}, g.id as target_id, min(p.planned_at) as since
          from public.department_routing_plan_lines p
          join public.goods_slips g on g.id = p.gs_id {_GS_JOINS}
         where p.status = 'PLANNED'
         group by g.id, g.gs_no, pa.name, st.name""",  # noqa: S608
    # AMD-15: legacy routings DISPATCHED / PARTIALLY_RECEIVED (department_routing receiving
    # queue). DEC-68: store routings are received by their Intermediate Store (STORE_RECEIVING).
    "DEPT_RECEIVING": f"""
        select {_GS_COLS}, r.id as target_id, r.dispatched_at as since
          from public.department_routings r
          join public.goods_slips g on g.id = r.gs_id {_GS_JOINS}
         where r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED') and r.store_id is null""",  # noqa: S608
    # AMD-16 / DEC-46 / DEC-55: held, routed or planned before (a STORE "no work" plan counts),
    # nothing at a department or waiting for the Store issue now, not finalised yet.
    "FINAL_ACTIONS": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'HELD_AT_INTERMEDIATE_STORE'
           and (exists (select 1 from public.department_routings dr
                         where dr.gs_id = g.id and dr.status <> 'CANCELLED')
                or exists (select 1 from public.department_routing_plan_lines p
                            where p.gs_id = g.id and p.status <> 'CANCELLED'))
           and not exists (select 1 from public.department_routings dr
                            where dr.gs_id = g.id
                              and dr.status in ('DISPATCHED', 'PARTIALLY_RECEIVED'))
           and not exists (select 1 from public.department_routing_plan_lines p
                            where p.gs_id = g.id and p.status = 'PLANNED')
           and not exists (select 1 from public.ac_action_slips s
                            where s.gs_id = g.id and s.status = 'CURRENT')
        union all
        -- DEC-57 (Q10): Pending pieces to re-action — the last round is settled and left pieces
        -- Pending, or a re-action round is saved but not finalised yet.
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
          cross join lateral (
            select coalesce(max(a.round_no), 0) as r
              from public.rm_item_actions a
              join public.gs_items gi on gi.id = a.gs_item_id
             where gi.gs_id = g.id and a.is_current) lr
         where g.status in ('IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION')
           and lr.r > 0
           and ((rms_private.final_action_round_settled(g.id, lr.r)
                 and rms_private.final_action_pending_qty(g.id, lr.r) > 0)
                or (lr.r > 1
                    and not exists (select 1 from public.ac_action_slips s
                                     where s.gs_id = g.id and s.round_no = lr.r
                                       and s.status = 'CURRENT')))""",  # noqa: S608
    # AMD-05 / BR-06: documents not yet acknowledged by Accounts (unboxing document queue).
    "ACCOUNTS_DOCS": f"""
        select {_GS_COLS}, g.id as target_id,
               (select min(d.created_at) from public.gs_documents d
                 where d.gs_id = g.id and d.accounts_acknowledged_at is null) as since
          from public.goods_slips g {_GS_JOINS}
         where g.status not in ('GATE_CREATED', 'UNBOXING', 'CANCELLED')
           and exists (select 1 from public.gs_documents d
                        where d.gs_id = g.id and d.accounts_acknowledged_at is null)""",  # noqa: S608
    # AMD-18: CURRENT A/c Actions slip not yet completed by Accounts (ac_entry queue).
    "ACCOUNTS_ENTRY": f"""
        select {_GS_COLS}, g.id as target_id, s.finalised_at as since
          from public.ac_action_slips s
          join public.goods_slips g on g.id = s.gs_id {_GS_JOINS}
         where s.status = 'CURRENT' and g.status <> 'CANCELLED'
           and not exists (select 1 from public.ac_entry_completions c
                            where c.ac_action_slip_id = s.id)""",  # noqa: S608
    # AMD-19: Dispatch Slip READY, not dispatched yet (ac_entry dispatch slips).
    "DISPATCH_SLIP": f"""
        select {_GS_COLS}, d.id as target_id, d.generated_at as since
          from public.dispatch_slips d
          join public.goods_slips g on g.id = d.gs_id {_GS_JOINS}
         where d.status = 'READY'""",  # noqa: S608
    # AMD-20 / DEC-48: Accounts completed, no party email SENT yet, GS still open.
    "PARTY_EMAIL": f"""
        select {_GS_COLS}, g.id as target_id, c.completed_at as since
          from public.ac_entry_completions c
          join public.ac_action_slips s on s.id = c.ac_action_slip_id and s.status = 'CURRENT'
          join public.goods_slips g on g.id = c.gs_id {_GS_JOINS}
         where g.status not in ('CLOSED', 'CANCELLED')
           and not exists (select 1 from public.party_emails e
                            where e.ac_action_slip_id = s.id and e.status = 'SENT')""",  # noqa: S608
    # DEC-65: categorisation locked, waiting for the RM's transfer slip, no open edit request
    # (transfer_slips pending list).
    "PENDING_TRANSFER_SLIP": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'PENDING_TRANSFER_SLIP'
           and not exists (select 1 from public.gs_edit_requests r
                            where r.gs_id = g.id and r.status = 'OPEN')""",  # noqa: S608
    # DEC-66: transfer slips waiting for the signed-in user's Intermediate Store (one row per slip;
    # gs_no = the slip number, party_name = its goods slips). Scoped by :uid (Super Admin: all).
    "STORE_ACK": """
        select (select g.gs_id from public.transfer_slip_gs g
                 where g.slip_id = s.id order by g.gs_no_snapshot limit 1) as gs_id,
               s.slip_no as gs_no,
               (select string_agg(g.gs_no_snapshot, ', ' order by g.gs_no_snapshot)
                  from public.transfer_slip_gs g where g.slip_id = s.id) as party_name,
               s.store_name_snapshot as station_name, s.id as target_id, s.generated_at as since
          from public.transfer_slips s
         where s.status = 'GENERATED'
           and rms_private.user_acts_for_store(cast(:uid as uuid), s.store_id)""",
    # DEC-67: goods slips on which one of the signed-in user's Intermediate Stores still has goods
    # to route (department_routing store queue, Q29: right after its own acknowledgement).
    # Scoped by :uid (Super Admin: all stores).
    "STORE_ROUTING": f"""
        select {_GS_COLS}, g.id as target_id,
               coalesce((select min(s.acknowledged_at)
                           from public.transfer_slip_gs tg
                           join public.transfer_slips s on s.id = tg.slip_id
                          where tg.gs_id = g.id and s.status = 'ACKNOWLEDGED'),
                        g.created_at) as since
          from public.goods_slips g {_GS_JOINS}
         where g.status in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED', 'STORE_PROCESSING')
           and exists (select 1 from rms_private.gs_store_routing_progress(g.id) p
                        where p.status = 'ROUTING_PENDING'
                          and rms_private.user_acts_for_store(cast(:uid as uuid), p.store_id))""",  # noqa: S608
    # DEC-68: goods slips with goods of the signed-in user's Intermediate Stores still at a
    # department (one row per GS, party-wise; department_routing store receiving). Scoped by :uid
    # (Super Admin: all stores).
    "STORE_RECEIVING": f"""
        select {_GS_COLS}, g.id as target_id, min(r.dispatched_at) as since
          from public.department_routings r
          join public.goods_slips g on g.id = r.gs_id {_GS_JOINS}
         where r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED') and r.store_id is not null
           and rms_private.user_acts_for_store(cast(:uid as uuid), r.store_id)
         group by g.id, g.gs_no, pa.name, st.name""",  # noqa: S608
    # DEC-69: goods slips on which one of the signed-in user's Intermediate Stores is ready for
    # analysis (everything back from the departments or no work) and has not submitted it yet.
    # Scoped by :uid (Super Admin: all stores).
    "STORE_ANALYSIS": f"""
        select {_GS_COLS}, g.id as target_id, {_SINCE_STATUS} as since
          from public.goods_slips g {_GS_JOINS}
         where g.status = 'STORE_PROCESSING'
           and exists (select 1 from rms_private.gs_store_analysis_progress(g.id) p
                        where p.analysis_status = 'PENDING'
                          and rms_private.user_acts_for_store(cast(:uid as uuid), p.store_id))""",  # noqa: S608
    # DEC-65: the RM's open edit requests on locked GSs (Management / Super Admin).
    "EDIT_REQUESTS": f"""
        select {_GS_COLS}, g.id as target_id, r.requested_at as since
          from public.gs_edit_requests r
          join public.goods_slips g on g.id = r.gs_id {_GS_JOINS}
         where r.status = 'OPEN'""",  # noqa: S608
    # DEC-70: goods slips a store sent for Management approval (open request).
    "MANAGEMENT_APPROVAL": f"""
        select {_GS_COLS}, g.id as target_id, r.requested_at as since
          from public.gs_management_approval_requests r
          join public.goods_slips g on g.id = r.gs_id {_GS_JOINS}
         where r.status = 'OPEN'""",  # noqa: S608
    # E-Commerce (DEC-76): the rows are E-Commerce Returns or action sheets, not goods
    # slips. gs_no carries the return / sheet number, party_name the platform, station_name the
    # order id; target_id opens the item (item_screen_key ecom-return / ecom-action-sheet).
    # DEC-76: returns without a ticket waiting for the executive's portal check.
    "ECOM_PORTAL_CHECK": """
        select r.id as gs_id, r.return_no as gs_no, r.platform_label as party_name,
               'Order ' || r.order_id as station_name, r.id as target_id, r.submitted_at as since
          from public.ecommerce_returns r
         where r.status = 'IN_CHECKING'""",
    # DEC-76: returns the executive finished, waiting for unboxing.
    "ECOM_UNBOXING": """
        select r.id as gs_id, r.return_no as gs_no, r.platform_label as party_name,
               'Order ' || r.order_id as station_name, r.id as target_id, r.resolved_at as since
          from public.ecommerce_returns r
         where r.status = 'PENDING_UNBOXING'""",
    # DEC-76: pieces issued to the signed-in user's Intermediate Stores, not acknowledged yet.
    # Scoped by :uid (Super Admin: all stores).
    "ECOM_STORE_RECEIPTS": """
        select r.id as gs_id, r.return_no as gs_no, r.platform_label as party_name,
               'Order ' || r.order_id as station_name, r.id as target_id, x.created_at as since
          from public.ecommerce_store_receipts x
          join public.ecommerce_returns r on r.id = x.return_id
         where x.status = 'PENDING'
           and rms_private.user_acts_for_store(cast(:uid as uuid), x.store_id)""",
    # DEC-76: action sheets waiting for the credit note of E-Commerce Accounts.
    "ECOM_ACTION_SHEETS": """
        select s.id as gs_id, s.sheet_no as gs_no, s.platform_label as party_name,
               null::text as station_name, s.id as target_id, s.created_at as since
          from public.ecommerce_action_sheets s
         where s.status = 'PENDING_ACCOUNTS'""",
    # DEC-121: dates with goods that wait for the user's own step (Gate quality, Executive,
    # Packaging, RI, Main Store, Accounts). gs_no carries the date (YYYY-MM-DD); its screen opens.
    "ECOM_HANDOVER": """
        select x.id as gs_id, to_char(x.entry_date, 'YYYY-MM-DD') as gs_no,
               x.batch_no as party_name, x.pieces || ' pc' as station_name, x.id as target_id,
               x.since
          from (select d.entry_date, d.batch_no, d.since,
                       coalesce(d.batch_id, (select min(r.id::text)::uuid
                                               from public.ecommerce_returns r
                                              where r.entry_date = d.entry_date)) as id,
                       case when m.quality then d.wait_quality else 0 end
                       + case when m.executive then d.wait_executive else 0 end
                       + case when m.packaging then d.wait_packaging + d.not_available else 0 end
                       + case when m.ri then d.wait_ri else 0 end
                       + case when m.store then d.wait_store + d.discrepancy else 0 end
                       + case when m.accounts and d.stage = 'ACCOUNTS' then d.received else 0 end
                         as pieces
                  from (select min(entry_date) as first, max(entry_date) as last
                          from public.ecommerce_returns) r
                 cross join (select rms_private.ecom_flow_may(u.id, 'QUALITY') as quality,
                                    rms_private.ecom_flow_may(u.id, 'EXECUTIVE') as executive,
                                    rms_private.ecom_flow_may(u.id, 'PACKAGING') as packaging,
                                    rms_private.ecom_flow_may(u.id, 'RI') as ri,
                                    rms_private.ecom_flow_may(u.id, 'STORE') as store,
                                    rms_private.ecom_flow_may(u.id, 'ACCOUNTS') as accounts
                               from (select cast(:uid as uuid) as id) u) m
                 cross join lateral rms_private.ecom_date_board(r.first, r.last) d) x
         where x.pieces > 0""",
    # DEC-102: refunded orders without their credit note (E-Commerce Accounts).
    "ECOM_REFUND_CN": """
        select r.id as gs_id, r.return_no as gs_no, r.platform_label as party_name,
               'Order ' || r.order_id as station_name, r.id as target_id, r.resolved_at as since
          from public.ecommerce_returns r
         where r.status in ('PENDING_UNBOXING', 'UNBOXED')
           and rms_private.ecom_refund_qty(r.id) > 0
           and not exists (select 1 from public.ecommerce_refund_credit_notes c
                            where c.return_id = r.id)""",
}

QUEUE_CODES = frozenset(_QUEUES)


def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :k"), {"k": key}
    ).scalar()


def list_catalogue(session: Session) -> list[dict[str, Any]]:
    rows = session.execute(
        text(
            """
            select id, code, label, hint, kind, screen_key, item_screen_key, queue_code,
                   feature_code, perm_module, perm_action, sort_order, is_active
              from public.journey_steps
             order by sort_order, code
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


def list_user_steps(session: Session, user_id: UUID) -> list[dict[str, Any]]:
    """Active steps assigned to any of the user's roles, with the lowest role sort order."""
    rows = session.execute(
        text(
            """
            select s.code, s.label, s.hint, s.kind, s.screen_key, s.item_screen_key, s.queue_code,
                   s.feature_code, s.perm_module, s.perm_action, s.sort_order as catalogue_order,
                   min(rjs.sort_order) as role_order
              from public.user_roles ur
              join public.role_journey_steps rjs on rjs.role_id = ur.role_id
              join public.journey_steps s on s.id = rjs.journey_step_id
             where ur.user_id = :uid and s.is_active
             group by s.id
             order by (s.kind = 'TOOL'), min(rjs.sort_order), s.sort_order
            """
        ),
        {"uid": user_id},
    ).mappings()
    return [dict(r) for r in rows]


def _params(sql: str, user_id: UUID | None) -> dict[str, Any]:
    """A user-scoped queue (DEC-66 STORE_ACK, DEC-67 STORE_ROUTING, DEC-68 STORE_RECEIVING,
    DEC-69 STORE_ANALYSIS) binds
    :uid; the others take no parameters."""
    return {"uid": str(user_id) if user_id else None} if ":uid" in sql else {}


def queue_summary(
    session: Session, queue_code: str, user_id: UUID | None = None
) -> tuple[int, dict[str, Any] | None]:
    """(count, oldest waiting entry) of one queue."""
    sql = _QUEUES[queue_code]
    params = _params(sql, user_id)
    count = int(
        session.execute(text(f"select count(*) from ({sql}) q"), params).scalar_one()  # noqa: S608
    )
    first = (
        session.execute(
            text(f"select * from ({sql}) q order by q.since nulls last, q.gs_no limit 1"),  # noqa: S608
            params,
        )
        .mappings()
        .first()
    )
    return count, (dict(first) if first else None)


def queue_items(
    session: Session, queue_code: str, limit: int, user_id: UUID | None = None
) -> tuple[list[dict[str, Any]], int]:
    sql = _QUEUES[queue_code]
    params = _params(sql, user_id)
    total = int(
        session.execute(text(f"select count(*) from ({sql}) q"), params).scalar_one()  # noqa: S608
    )
    rows = session.execute(
        text(f"select * from ({sql}) q order by q.since nulls last, q.gs_no limit :lim"),  # noqa: S608
        {**params, "lim": limit},
    ).mappings()
    return [dict(r) for r in rows], total


# --- admin ---------------------------------------------------------------------------------------


def list_roles(session: Session) -> list[dict[str, Any]]:
    rows = session.execute(
        text("select id, code, name from public.roles where code <> 'SUPER_ADMIN' order by name")
    ).mappings()
    return [dict(r) for r in rows]


def list_role_assignments(session: Session) -> list[dict[str, Any]]:
    rows = session.execute(
        text(
            """
            select r.code as role_code, s.code as step_code, rjs.sort_order
              from public.role_journey_steps rjs
              join public.roles r on r.id = rjs.role_id
              join public.journey_steps s on s.id = rjs.journey_step_id
             order by r.code, rjs.sort_order, s.sort_order
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


def get_role(session: Session, role_code: str) -> dict[str, Any] | None:
    row = (
        session.execute(
            text("select id, code, name from public.roles where code = :c"), {"c": role_code}
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def step_ids_by_code(session: Session, codes: list[str]) -> dict[str, UUID]:
    rows = session.execute(
        text("select code, id from public.journey_steps where code = any(:codes)"),
        {"codes": codes},
    ).all()
    return {str(r[0]): r[1] for r in rows}


def role_step_codes(session: Session, role_id: UUID) -> list[str]:
    rows = session.execute(
        text(
            """
            select s.code from public.role_journey_steps rjs
              join public.journey_steps s on s.id = rjs.journey_step_id
             where rjs.role_id = :rid
             order by rjs.sort_order, s.sort_order
            """
        ),
        {"rid": role_id},
    ).all()
    return [str(r[0]) for r in rows]


def replace_role_steps(session: Session, role_id: UUID, step_ids: list[UUID]) -> None:
    session.execute(
        text("delete from public.role_journey_steps where role_id = :rid"), {"rid": role_id}
    )
    for i, step_id in enumerate(step_ids):
        session.execute(
            text(
                """
                insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
                values (:rid, :sid, :ord)
                """
            ),
            {"rid": role_id, "sid": step_id, "ord": (i + 1) * 10},
        )


def update_step_label(
    session: Session, code: str, *, label: str, hint: str | None, is_active: bool
) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                update public.journey_steps
                   set label = :label, hint = :hint, is_active = :active
                 where code = :code
                returning id, code, label, hint, kind, screen_key, item_screen_key, queue_code,
                          feature_code, perm_module, perm_action, sort_order, is_active
                """
            ),
            {"code": code, "label": label, "hint": hint, "active": is_active},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def get_step(session: Session, code: str) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select id, code, label, hint, kind, screen_key, item_screen_key, queue_code,
                       feature_code, perm_module, perm_action, sort_order, is_active
                  from public.journey_steps where code = :code
                """
            ),
            {"code": code},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None
