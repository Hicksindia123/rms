"""Database access layer for Department Routing, Receiving and G-20 Reconciliation.
(Change plan 2026-11-12 Phase 6; AMD-10, AMD-14, AMD-15; DEC-42, DEC-43; Guard G-20).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_OUTCOME_HEAD_SELECT = """
        select h.id, h.code, h.label, h.is_wastage, h.returns_to_routing, h.sort_order, h.is_active,
               h.forces_not_allowed, h.requires_weight, h.is_system,
               d.code as destination_location_code, l.name as destination_location_name
          from public.department_outcome_heads h
          -- DEC-56 Q8 / Q17: configured destination, default as in the DB receipt guard.
          cross join lateral (
            select coalesce(h.destination_location_code,
                            case when h.is_wastage then 'SCRAP_DISPOSED'
                                 else 'INTERMEDIATE_STORE' end) as code
          ) d
          left join public.inventory_locations l on l.code = d.code
"""


def list_outcome_heads(session: Session, *, active_only: bool = True) -> list[dict[str, Any]]:
    stmt = text(
        _OUTCOME_HEAD_SELECT
        + """
         where (not :active_only or h.is_active)
           and not h.is_system  -- DEC-92: system heads (Mercury Pending) are never offered
         order by h.sort_order asc, h.label asc
        """
    )
    rows = session.execute(stmt, {"active_only": active_only}).mappings().all()
    return [dict(r) for r in rows]


# --- Command helpers (SQL only; business rules live in the service) -------------------------------


def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def lock_goods_slip(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    """Row-lock the GS for the rest of the transaction (G-20 serialisation)."""
    row = (
        session.execute(
            text("select id, gs_no, status from public.goods_slips where id = :id for update"),
            {"id": gs_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def lock_routing_header(session: Session, routing_id: UUID) -> dict[str, Any] | None:
    """Row-lock the routing header (concurrent receipts against one routing are serialised)."""
    row = (
        session.execute(
            text(
                "select id, gs_id, status, location_id, store_id, routing_no, handshake_role_code,"
                " dept_acknowledged_at, is_mercury_booking from public.department_routings"
                " where id = :id for update"
            ),
            {"id": routing_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def get_department_field(session: Session, field_id: UUID) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select id, code, label, is_active from public.item_field_library
                 where id = :id and field_group = 'DEPARTMENT'
                """
            ),
            {"id": field_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def department_is_no_work(session: Session, department_code: str) -> bool:
    """DEC-55: the DB function is the single reading of `department.no_work_codes`."""
    return bool(
        session.execute(
            text("select rms_private.department_is_no_work(:code)"), {"code": department_code}
        ).scalar()
    )


def has_current_ac_slip(session: Session, gs_id: UUID) -> bool:
    return bool(
        session.execute(
            text(
                "select 1 from public.ac_action_slips where gs_id = :gs_id and status = 'CURRENT'"
            ),
            {"gs_id": gs_id},
        ).scalar()
    )


def get_item_condition_balances(session: Session, gs_item_id: UUID) -> list[dict[str, Any]]:
    """DEC-55 Q6 / DEC-56: the item's current condition split (original = counting split) with the
    pieces committed per condition and still free to plan (DB function, also used by G-20)."""
    rows = session.execute(
        text(
            """
            select b.field_id, b.field_code, b.field_label, b.original_qty, b.current_qty,
                   b.committed_qty, b.free_qty,
                   -- DEC-78: department suggested for the condition (live library; a suggestion).
                   l.default_department_id
              from rms_private.item_condition_balances(:item_id) b
              left join public.item_field_library l on l.id = b.field_id
            """
        ),
        {"item_id": gs_item_id},
    ).mappings()
    return [dict(r) for r in rows]


def get_condition_options(session: Session, gs_item_id: UUID) -> list[dict[str, Any]]:
    """DEC-56 Q7: the categorisation list of the item's product, under the GS profile version."""
    rows = session.execute(
        text(
            """
            select r.field_id, r.code, r.label
              from public.gs_items gi
              join public.goods_slips gs on gs.id = gi.gs_id
              cross join lateral rms_private.resolve_item_field_profile(
                gi.product_id, gs.item_field_profile_version_id) r
             where gi.id = :item_id and r.field_group = 'CATEGORISATION'
             order by r.sort_order asc, r.label asc
            """
        ),
        {"item_id": gs_item_id},
    ).mappings()
    return [dict(r) for r in rows]


def get_item_plan_totals(session: Session, gs_item_id: UUID) -> dict[str, int]:
    """Open plan quantities of one item: PLANNED (waiting for the Store issue) and NO_WORK."""
    row = (
        session.execute(
            text(
                """
                select coalesce(sum(qty) filter (where status = 'PLANNED'), 0)::int as planned,
                       coalesce(sum(qty) filter (where status = 'NO_WORK'), 0)::int as no_work
                  from public.department_routing_plan_lines
                 where gs_item_id = :item_id
                """
            ),
            {"item_id": gs_item_id},
        )
        .mappings()
        .one()
    )
    return {"planned": int(row["planned"]), "no_work": int(row["no_work"])}


def planned_qty_by_item(session: Session, gs_id: UUID) -> dict[UUID, int]:
    """PLANNED (waiting for the Store issue) pieces per GS item."""
    rows = session.execute(
        text(
            """
            select gs_item_id, sum(qty)::int as qty
              from public.department_routing_plan_lines
             where gs_id = :gs_id and status = 'PLANNED'
             group by gs_item_id
            """
        ),
        {"gs_id": gs_id},
    ).mappings()
    return {r["gs_item_id"]: int(r["qty"]) for r in rows}


_PLAN_LINE_COLS = """
    p.id, p.gs_id, gs.gs_no, p.gs_item_id, gi.line_no,
    coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
    coalesce(gi.product_code_snapshot, pr.code) as sku_code,
    p.source_bucket_field_id, p.source_bucket_label,
    p.department_field_id, p.department_code, p.department_label, p.is_no_work,
    p.qty, p.status, p.notes, p.planned_at, pb.full_name as planned_by_name,
    p.routing_id, r.routing_no, p.issued_at, ib.full_name as issued_by_name,
    p.cancelled_at, p.cancel_reason, p.store_id, ist.code as store_code
"""
_PLAN_LINE_JOINS = """
    join public.goods_slips gs on gs.id = p.gs_id
    join public.gs_items gi on gi.id = p.gs_item_id
    left join public.products pr on pr.id = gi.product_id
    left join public.department_routings r on r.id = p.routing_id
    left join public.profiles pb on pb.id = p.planned_by
    left join public.profiles ib on ib.id = p.issued_by
    left join public.intermediate_stores ist on ist.id = p.store_id
"""


def insert_plan_line(
    session: Session,
    *,
    gs_id: UUID,
    gs_item_id: UUID,
    source_bucket_field_id: UUID | None,
    department_field_id: UUID,
    qty: int,
    notes: str | None,
    planned_by: UUID,
    store_id: UUID | None = None,
) -> UUID:
    """Insert one plan line. Snapshots, is_no_work and status are set by the DB guard.
    `store_id` set = DEC-67 store routing; None = legacy RM plan (DEC-55)."""
    value = session.execute(
        text(
            """
            insert into public.department_routing_plan_lines
              (gs_id, gs_item_id, source_bucket_field_id, department_field_id,
               department_code, department_label, qty, notes, planned_by, store_id)
            values
              (:gs_id, :gs_item_id, :bucket_id, :dept_id, '-', '-', :qty, :notes, :planned_by,
               :store_id)
            returning id
            """
        ),
        {
            "store_id": store_id,
            "gs_id": gs_id,
            "gs_item_id": gs_item_id,
            "bucket_id": source_bucket_field_id,
            "dept_id": department_field_id,
            "qty": qty,
            "notes": notes,
            "planned_by": planned_by,
        },
    ).scalar_one()
    return UUID(str(value))


def list_plan_lines(
    session: Session,
    *,
    gs_id: UUID | None = None,
    ids: list[UUID] | None = None,
    status: str | None = None,
    for_update: bool = False,
) -> list[dict[str, Any]]:
    where = ["true"]
    params: dict[str, Any] = {}
    if gs_id is not None:
        where.append("p.gs_id = :gs_id")
        params["gs_id"] = gs_id
    if ids is not None:
        where.append("p.id = any(:ids)")
        params["ids"] = ids
    if status is not None:
        where.append("p.status = :status")
        params["status"] = status
    lock = " for update of p" if for_update else ""
    rows = session.execute(
        text(
            f"select {_PLAN_LINE_COLS} from public.department_routing_plan_lines p"  # noqa: S608
            f" {_PLAN_LINE_JOINS} where {' and '.join(where)}"
            f" order by gi.line_no, p.planned_at, p.id{lock}"
        ),
        params,
    ).mappings()
    return [dict(r) for r in rows]


def mark_plan_line_issued(
    session: Session,
    *,
    plan_line_id: UUID,
    routing_id: UUID,
    routing_line_id: UUID,
    issued_by: UUID,
) -> None:
    session.execute(
        text(
            """
            update public.department_routing_plan_lines
               set status = 'ISSUED', routing_id = :routing_id, routing_line_id = :routing_line_id,
                   issued_by = :issued_by, issued_at = now()
             where id = :id and status = 'PLANNED'
            """
        ),
        {
            "id": plan_line_id,
            "routing_id": routing_id,
            "routing_line_id": routing_line_id,
            "issued_by": issued_by,
        },
    )


def cancel_plan_line(
    session: Session, *, plan_line_id: UUID, cancelled_by: UUID, reason: str
) -> None:
    session.execute(
        text(
            """
            update public.department_routing_plan_lines
               set status = 'CANCELLED', cancelled_by = :by, cancelled_at = now(),
                   cancel_reason = :reason
             where id = :id and status in ('PLANNED', 'NO_WORK')
            """
        ),
        {"id": plan_line_id, "by": cancelled_by, "reason": reason},
    )


def list_issue_queue(session: Session) -> list[dict[str, Any]]:
    """DEC-55: PLANNED lines waiting for the Store issue, one group per GS + department."""
    lines = list_plan_lines(session, status="PLANNED")
    groups: dict[tuple[Any, Any], dict[str, Any]] = {}
    party = {
        r["id"]: r["party_name"]
        for r in session.execute(
            text(
                """
                select gs.id, pa.name as party_name
                  from public.goods_slips gs left join public.parties pa on pa.id = gs.party_id
                 where gs.id = any(:ids)
                """
            ),
            {"ids": list({ln["gs_id"] for ln in lines})},
        ).mappings()
    }
    for ln in lines:
        key = (ln["gs_id"], ln["department_field_id"])
        grp = groups.get(key)
        if grp is None:
            grp = {
                "gs_id": ln["gs_id"],
                "gs_no": ln["gs_no"],
                "party_name": party.get(ln["gs_id"]),
                "department_field_id": ln["department_field_id"],
                "department_code": ln["department_code"],
                "department_label": ln["department_label"],
                "planned_since": ln["planned_at"],
                "total_qty": 0,
                "lines": [],
            }
            groups[key] = grp
        grp["total_qty"] += ln["qty"]
        grp["planned_since"] = min(grp["planned_since"], ln["planned_at"])
        grp["lines"].append(ln)
    return sorted(groups.values(), key=lambda g: (g["planned_since"], g["gs_no"]))


def get_gs_item(session: Session, gs_id: UUID, item_id: UUID) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select gi.id, gi.gs_id, gi.line_no, gi.product_id,
                       coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name
                  from public.gs_items gi
                  left join public.products pr on pr.id = gi.product_id
                 where gi.id = :item_id and gi.gs_id = :gs_id
                """
            ),
            {"item_id": item_id, "gs_id": gs_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def is_department_allowed(session: Session, product_id: UUID, department_field_id: UUID) -> bool:
    """Phase 4 resolver: is the department in the product's effective DEPARTMENT group?"""
    return bool(
        session.execute(
            text(
                """
                select 1 from rms_private.resolve_item_field_profile(:product_id)
                 where field_group = 'DEPARTMENT' and field_id = :dept_id
                """
            ),
            {"product_id": product_id, "dept_id": department_field_id},
        ).scalar()
    )


def find_any_lot_for_item(session: Session, gs_item_id: UUID) -> UUID | None:
    value = session.execute(
        text(
            "select id from public.stock_lots where gs_item_id = :item_id"
            " order by created_at limit 1"
        ),
        {"item_id": gs_item_id},
    ).scalar()
    return UUID(str(value)) if value else None


def next_number(session: Session, series_code: str) -> str:
    return str(
        session.execute(
            text("select rms_private.next_number(:code)"), {"code": series_code}
        ).scalar_one()
    )


def validate_reconciliation(session: Session, gs_id: UUID) -> None:
    """Run the DB G-20 check (raises a 'G-20: …' DB error on violation)."""
    session.execute(
        text("select rms_private.validate_department_reconciliation(:gs_id)"), {"gs_id": gs_id}
    )


def get_outcome_head_by_id(session: Session, head_id: UUID) -> dict[str, Any] | None:
    stmt = text(_OUTCOME_HEAD_SELECT + " where h.id = :id")
    row = session.execute(stmt, {"id": head_id}).mappings().first()
    return dict(row) if row else None


def list_rm_routing_queue(session: Session) -> list[dict[str, Any]]:
    """Return all GSs held at intermediate store for the RM routing queue."""
    stmt = text(
        """
        select
          gs.id as gs_id,
          gs.gs_no,
          p.name as party_name,
          count(distinct gi.id)::int as item_count,
          coalesce(sum(gi.received_qty), 0)::int as total_counted_qty,
          gs.updated_at as held_since,
          coalesce((
            select count(*)::int
              from public.department_routings dr
             where dr.gs_id = gs.id and dr.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')
          ), 0) as active_routings_count
        from public.goods_slips gs
        left join public.parties p on p.id = gs.party_id
        left join public.gs_items gi on gi.gs_id = gs.id
        where gs.status = 'HELD_AT_INTERMEDIATE_STORE'
        group by gs.id, gs.gs_no, p.name, gs.updated_at
        order by gs.updated_at desc
        """
    )
    rows = session.execute(stmt).mappings().all()
    results: list[dict[str, Any]] = []

    for r in rows:
        row_dict = dict(r)
        # Compute in_store and at_departments for summary
        gs_id = row_dict["gs_id"]
        recon = get_gs_reconciliation(session, gs_id)
        row_dict["in_store_qty"] = recon["total_in_store"]
        row_dict["at_departments_qty"] = recon["total_at_departments"]
        row_dict["planned_qty"] = recon["total_planned"]
        row_dict["no_work_qty"] = recon["total_no_work"]
        row_dict["unplanned_qty"] = recon["total_unplanned"]
        results.append(row_dict)

    return results


def get_gs_routing_state(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    """Fetch GS routing state: header, items with bucket breakdown, available quantities and
    resolved departments."""
    stmt_header = text(
        """
        select gs.id, gs.gs_no, gs.status, p.name as party_name, gs.created_at, gs.updated_at
          from public.goods_slips gs
          left join public.parties p on p.id = gs.party_id
         where gs.id = :gs_id
        """
    )
    header_row = session.execute(stmt_header, {"gs_id": gs_id}).mappings().first()
    if not header_row:
        return None

    header = dict(header_row)

    # Fetch items with products
    stmt_items = text(
        """
        select
          gi.id as item_id,
          gi.line_no,
          coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
          coalesce(gi.product_code_snapshot, pr.code) as sku_code,
          gi.product_id,
          gi.received_qty as counted_qty
        from public.gs_items gi
        left join public.products pr on pr.id = gi.product_id
        where gi.gs_id = :gs_id
        order by gi.line_no asc
        """
    )
    item_rows = session.execute(stmt_items, {"gs_id": gs_id}).mappings().all()

    items: list[dict[str, Any]] = []
    for ir in item_rows:
        it = dict(ir)
        item_id = it["item_id"]
        prod_id = it["product_id"]

        # Resolved departments for product
        stmt_depts = text(
            """
            select field_id, code, label, sort_order,
                   rms_private.department_is_no_work(code) as is_no_work
              from rms_private.resolve_item_field_profile(:product_id)
             where field_group = 'DEPARTMENT'
             order by sort_order asc, label asc
            """
        )
        depts = [
            dict(d) for d in session.execute(stmt_depts, {"product_id": prod_id}).mappings().all()
        ]
        it["allowed_departments"] = depts

        # Categorisation buckets for item
        stmt_buckets = text(
            """
            select
              b.id,
              b.field_id,
              l.code as field_code,
              coalesce(b.label_snapshot, l.label) as field_label,
              b.qty
            from public.gs_item_buckets b
            join public.item_field_library l on l.id = b.field_id
            where b.gs_item_id = :item_id
            order by l.sort_order asc, l.label asc
            """
        )
        buckets = [
            dict(b) for b in session.execute(stmt_buckets, {"item_id": item_id}).mappings().all()
        ]
        it["buckets"] = buckets

        # Quantities breakdown
        item_recon = get_item_reconciliation(
            session, item_id, it["counted_qty"], it["line_no"], it["item_name"], it["sku_code"]
        )
        it["in_store_qty"] = item_recon["in_store_qty"]
        it["at_departments_qty"] = item_recon["at_departments_qty"]
        it["outcome_heads_qty"] = item_recon["outcome_heads_qty"]
        it["actioned_qty"] = item_recon["actioned_qty"]
        it["planned_qty"] = item_recon["planned_qty"]
        it["no_work_qty"] = item_recon["no_work_qty"]
        it["unplanned_qty"] = item_recon["unplanned_qty"]

        # DEC-55 Q6 / DEC-56: per CURRENT condition, what is still free to plan (never more than
        # the item's unplanned). `buckets` stays the counting split (history).
        balances = get_item_condition_balances(session, item_id)
        by_field = {c["field_id"]: c for c in balances}
        it["conditions"] = [
            {**c, "plannable_qty": max(min(c["free_qty"], item_recon["unplanned_qty"]), 0)}
            for c in balances
        ]
        for b in buckets:
            bal = by_field.get(b["field_id"])
            b["routed_qty"] = bal["committed_qty"] if bal else 0
            b["plannable_qty"] = max(
                min(bal["free_qty"] if bal else 0, item_recon["unplanned_qty"]), 0
            )
        items.append(it)

    header["items"] = items
    header["plan_lines"] = list_plan_lines(session, gs_id=gs_id)
    return header


def get_item_reconciliation(
    session: Session,
    item_id: UUID,
    counted_qty: int,
    line_no: int,
    item_name: str,
    sku_code: str | None,
) -> dict[str, Any]:
    """Compute quantity conservation for a single GS item (G-20)."""
    # 1. At departments
    stmt_dept = text(
        """
        select coalesce(sum(rl.qty_sent - rl.qty_received), 0)::int as at_dept
          from public.department_routing_lines rl
          join public.department_routings r on r.id = rl.routing_id
         where rl.gs_item_id = :item_id
           and r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')
        """
    )
    at_dept = session.execute(stmt_dept, {"item_id": item_id}).scalar() or 0

    # 2. Terminal outcome heads (where returns_to_routing is false)
    stmt_outcomes = text(
        """
        select coalesce(sum(rcl.quantity), 0)::int as outcomes
          from public.department_receipt_lines rcl
          join public.department_routing_lines rl on rl.id = rcl.routing_line_id
         where rl.gs_item_id = :item_id
           and not rcl.returns_to_routing
        """
    )
    outcomes = session.execute(stmt_outcomes, {"item_id": item_id}).scalar() or 0

    # 3. Actioned by RM
    stmt_actioned = text(
        """
        select coalesce(sum(act.qty), 0)::int as actioned
          from public.rm_item_actions act
         where act.gs_item_id = :item_id
           and act.is_current = true
           and act.round_no = 1  -- DEC-57: later rounds re-action Pending pieces (same as G-20)
        """
    )
    actioned = session.execute(stmt_actioned, {"item_id": item_id}).scalar() or 0

    # 4. In store. Phase 7 (AMD-16, G-20 fix-forward, same rule as the DB function): RM final
    # actions cover pieces in outcome heads first, then pieces in store, so a returned piece that is
    # actioned is not counted twice. outcome_heads = outcome qty not yet actioned.
    outcomes = max(outcomes - actioned, 0)
    in_store = counted_qty - at_dept - outcomes - actioned

    # DEC-55: plan quantities are part of in_store (PLANNED waits for the Store issue, NO_WORK
    # stays). unplanned = what the RM can still plan (display / service check; G4 refines NO_WORK).
    plan = get_item_plan_totals(session, item_id)
    unplanned = max(in_store - plan["planned"] - plan["no_work"], 0)

    is_conserved = (
        (in_store >= 0)
        and (plan["planned"] <= in_store)
        and ((in_store + at_dept + outcomes + actioned) == counted_qty)
    )

    return {
        "gs_item_id": item_id,
        "line_no": line_no,
        "item_name": item_name,
        "sku_code": sku_code,
        "counted_qty": counted_qty,
        "in_store_qty": in_store,
        "at_departments_qty": at_dept,
        "outcome_heads_qty": outcomes,
        "actioned_qty": actioned,
        "planned_qty": plan["planned"],
        "no_work_qty": plan["no_work"],
        "unplanned_qty": unplanned,
        "is_conserved": is_conserved,
    }


def get_gs_reconciliation(session: Session, gs_id: UUID) -> dict[str, Any]:
    """Compute full G-20 reconciliation panel data for a GS."""
    stmt_gs = text("select id, gs_no from public.goods_slips where id = :gs_id")
    gs_row = session.execute(stmt_gs, {"gs_id": gs_id}).mappings().first()
    gs_no = gs_row["gs_no"] if gs_row else ""

    stmt_items = text(
        """
        select
          gi.id as item_id,
          gi.line_no,
          coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
          coalesce(gi.product_code_snapshot, pr.code) as sku_code,
          gi.received_qty as counted_qty
        from public.gs_items gi
        left join public.products pr on pr.id = gi.product_id
        where gi.gs_id = :gs_id
        order by gi.line_no asc
        """
    )
    items_data: list[dict[str, Any]] = []
    tot_counted = 0
    tot_in_store = 0
    tot_at_dept = 0
    tot_outcomes = 0
    tot_actioned = 0
    tot_planned = 0
    tot_no_work = 0
    tot_unplanned = 0
    fully_reconciled = True

    for r in session.execute(stmt_items, {"gs_id": gs_id}).mappings().all():
        it_recon = get_item_reconciliation(
            session,
            r["item_id"],
            r["counted_qty"],
            r["line_no"],
            r["item_name"],
            r["sku_code"],
        )
        tot_counted += it_recon["counted_qty"]
        tot_in_store += it_recon["in_store_qty"]
        tot_at_dept += it_recon["at_departments_qty"]
        tot_outcomes += it_recon["outcome_heads_qty"]
        tot_actioned += it_recon["actioned_qty"]
        tot_planned += it_recon["planned_qty"]
        tot_no_work += it_recon["no_work_qty"]
        tot_unplanned += it_recon["unplanned_qty"]
        if not it_recon["is_conserved"]:
            fully_reconciled = False
        items_data.append(it_recon)

    return {
        "gs_id": gs_id,
        "gs_no": gs_no,
        "is_fully_reconciled": fully_reconciled,
        "total_counted": tot_counted,
        "total_in_store": tot_in_store,
        "total_at_departments": tot_at_dept,
        "total_outcomes": tot_outcomes,
        "total_actioned": tot_actioned,
        "total_planned": tot_planned,
        "total_no_work": tot_no_work,
        "total_unplanned": tot_unplanned,
        "items": items_data,
    }


def create_department_routing(
    session: Session,
    *,
    routing_no: str,
    gs_id: UUID,
    department_field_id: UUID,
    department_code: str,
    department_label: str,
    dispatched_by: UUID,
    location_id: UUID,
    remarks: str | None = None,
    lines: list[dict[str, Any]],
    store_id: UUID | None = None,
    is_mercury_booking: bool = False,
) -> dict[str, Any]:
    """Insert a new department routing header and lines. Each line dict gets its new `id`.
    `store_id` set = DEC-67 (the store's location is the source); None = legacy (DEC-55)."""
    stmt_ins = text(
        """
        insert into public.department_routings (
          routing_no, gs_id, department_field_id, department_code, department_label,
          status, dispatched_by, notes, location_id, store_id, is_mercury_booking
        ) values (
          :routing_no, :gs_id, :dept_field_id, :dept_code, :dept_label,
          'DISPATCHED', :dispatched_by, :notes, :location_id, :store_id, :mercury
        )
        returning id, routing_no, gs_id, department_field_id, department_code, department_label,
                  status, dispatched_at, dispatched_by, notes as remarks
        """
    )
    routing_row = (
        session.execute(
            stmt_ins,
            {
                "mercury": is_mercury_booking,
                "routing_no": routing_no,
                "gs_id": gs_id,
                "dept_field_id": department_field_id,
                "dept_code": department_code,
                "dept_label": department_label,
                "dispatched_by": dispatched_by,
                "notes": remarks,
                "location_id": location_id,
                "store_id": store_id,
            },
        )
        .mappings()
        .one()
    )

    routing_id = routing_row["id"]

    stmt_line = text(
        """
        insert into public.department_routing_lines (
          routing_id, gs_item_id, source_bucket_field_id, lot_id, qty_sent, qty_received, notes,
          sub_reason_code
        ) values (
          :routing_id, :gs_item_id, :source_bucket_field_id, :lot_id, :qty_sent, 0, :notes,
          :sub_reason_code
        )
        returning id
        """
    )
    for line in lines:
        line["id"] = session.execute(
            stmt_line,
            {
                "routing_id": routing_id,
                "gs_item_id": line["gs_item_id"],
                "source_bucket_field_id": line.get("source_bucket_field_id"),
                "lot_id": line.get("lot_id"),
                "qty_sent": line["qty_sent"],
                "notes": line.get("notes"),
                "sub_reason_code": line.get("sub_reason_code"),
            },
        ).scalar_one()

    return get_routing(session, routing_id) or {}


def get_routing(session: Session, routing_id: UUID) -> dict[str, Any] | None:
    """Fetch routing detail including lines, items, and dispatched user name."""
    stmt = text(
        """
        select
          r.id,
          r.routing_no,
          r.gs_id,
          gs.gs_no,
          r.department_field_id,
          r.department_code,
          r.department_label,
          r.status,
          r.dispatched_at,
          r.dispatched_by,
          u.full_name as dispatched_by_name,
          r.notes as remarks,
          coalesce(loc.code, 'TECHNICIAN_BENCH') as location_code,
          coalesce(loc.name, 'Technician Bench') as location_name,
          ist.code as store_code,
          ist.name as store_name
        from public.department_routings r
        join public.goods_slips gs on gs.id = r.gs_id
        left join public.profiles u on u.id = r.dispatched_by
        left join public.inventory_locations loc on loc.id = r.location_id
        left join public.intermediate_stores ist on ist.id = r.store_id
        where r.id = :id
        """
    )
    r_row = session.execute(stmt, {"id": routing_id}).mappings().first()
    if not r_row:
        return None

    routing = dict(r_row)

    # Lines
    stmt_lines = text(
        """
        select
          rl.id,
          rl.routing_id,
          rl.gs_item_id,
          gi.line_no,
          coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
          coalesce(gi.product_code_snapshot, pr.code) as sku_code,
          rl.source_bucket_field_id,
          bl.code as source_bucket_code,
          bl.label as source_bucket_label,
          rl.qty_sent,
          rl.qty_received,
          (rl.qty_sent - rl.qty_received)::int as qty_pending,
          rl.notes,
          rl.sub_reason_code,
          rl.sub_reason_label,
          -- DEC-77 / DEC-81: received-back heads allowed for the item's category and
          -- sub-category (DB rule, incl. inactive).
          array(select rms_private.outcome_head_ids_for_item(gi.category_id, pr.subcategory_id))
            as outcome_head_ids
        from public.department_routing_lines rl
        join public.gs_items gi on gi.id = rl.gs_item_id
        left join public.products pr on pr.id = gi.product_id
        left join public.item_field_library bl on bl.id = rl.source_bucket_field_id
        where rl.routing_id = :id
        order by gi.line_no asc
        """
    )
    lines = [dict(row) for row in session.execute(stmt_lines, {"id": routing_id}).mappings().all()]
    options: dict[UUID, list[dict[str, Any]]] = {}
    for ln in lines:
        ln["outcome_head_ids"] = list(ln["outcome_head_ids"] or [])
        # DEC-56 Q7: only pieces routed from a condition are received with a condition.
        if ln["source_bucket_field_id"] is None:
            ln["condition_options"] = []
            continue
        if ln["gs_item_id"] not in options:
            options[ln["gs_item_id"]] = get_condition_options(session, ln["gs_item_id"])
        ln["condition_options"] = options[ln["gs_item_id"]]
    routing["lines"] = lines
    return routing


def list_receiving_queue(session: Session) -> list[dict[str, Any]]:
    """Legacy routings waiting to be received (DISPATCHED or PARTIALLY_RECEIVED, no store)."""
    stmt = text(
        """
        select
          r.id as routing_id,
          r.routing_no,
          r.gs_id,
          gs.gs_no,
          r.department_code,
          r.department_label,
          r.status,
          r.dispatched_at,
          u.full_name as dispatched_by_name,
          coalesce(sum(rl.qty_sent), 0)::int as total_sent,
          coalesce(sum(rl.qty_received), 0)::int as total_received,
          coalesce(sum(rl.qty_sent - rl.qty_received), 0)::int as total_pending
        from public.department_routings r
        join public.goods_slips gs on gs.id = r.gs_id
        join public.department_routing_lines rl on rl.routing_id = r.id
        left join public.profiles u on u.id = r.dispatched_by
        where r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')
          -- DEC-68: store routings are received by their Intermediate Store (store queue).
          and r.store_id is null
        group by r.id, r.routing_no, r.gs_id, gs.gs_no, r.department_code, r.department_label,
                 r.status, r.dispatched_at, u.full_name
        order by r.dispatched_at asc
        """
    )
    rows = session.execute(stmt).mappings().all()
    return [dict(r) for r in rows]


def create_department_receipt(
    session: Session,
    *,
    receipt_no: str,
    routing_id: UUID,
    received_by: UUID,
    remarks: str | None = None,
    lines: list[dict[str, Any]],
    completion_report_id: UUID | None = None,
    count_dispute_id: UUID | None = None,
) -> dict[str, Any]:
    """Insert a receipt header and receipt outcome breakdown lines (DEC-92: a handshake note's
    receipt names the completion report it confirms; DEC-100: or the count difference it
    corrects)."""
    stmt_ins = text(
        """
        insert into public.department_receipts (
          receipt_no, routing_id, received_by, remarks, completion_report_id, count_dispute_id
        ) values (
          :receipt_no, :routing_id, :received_by, :remarks, :report_id, :dispute_id
        )
        returning id, receipt_no, routing_id, received_by, received_at, remarks
        """
    )
    rec_row = (
        session.execute(
            stmt_ins,
            {
                "receipt_no": receipt_no,
                "routing_id": routing_id,
                "received_by": received_by,
                "remarks": remarks,
                "report_id": completion_report_id,
                "dispute_id": count_dispute_id,
            },
        )
        .mappings()
        .one()
    )

    receipt_id = rec_row["id"]

    stmt_line = text(
        """
        insert into public.department_receipt_lines (
          receipt_id, routing_line_id, outcome_head_id, outcome_code, outcome_label,
          is_wastage, returns_to_routing, quantity, remarks, condition_field_id, weight_grams
        ) values (
          :receipt_id, :routing_line_id, :outcome_head_id, :outcome_code, :outcome_label,
          :is_wastage, :returns_to_routing, :quantity, :remarks, :condition_field_id,
          :weight_grams
        )
        returning id, destination_location_code
        """
    )
    for line in lines:
        # One row per statement: the Phase 6 AFTER-row G-20 trigger needs each row's
        # qty_received update before the next row. The DB guard snapshots the destination
        # (DEC-56); the caller moves the stock there.
        inserted = (
            session.execute(
                stmt_line,
                {
                    "receipt_id": receipt_id,
                    "routing_line_id": line["routing_line_id"],
                    "outcome_head_id": line["outcome_head_id"],
                    "outcome_code": line["outcome_code"],
                    "outcome_label": line["outcome_label"],
                    "is_wastage": line["is_wastage"],
                    "returns_to_routing": line["returns_to_routing"],
                    "quantity": line["quantity"],
                    "remarks": line.get("remarks"),
                    "condition_field_id": line.get("condition_field_id"),
                    "weight_grams": line.get("weight_grams"),
                },
            )
            .mappings()
            .one()
        )
        line["id"] = inserted["id"]
        line["destination_location_code"] = inserted["destination_location_code"]

    return get_receipt(session, receipt_id) or {}


def get_receipt(session: Session, receipt_id: UUID) -> dict[str, Any] | None:
    """Fetch receipt details with outcome lines."""
    stmt = text(
        """
        select
          rc.id,
          rc.receipt_no,
          rc.routing_id,
          rc.received_by,
          u.full_name as received_by_name,
          rc.received_at,
          rc.remarks
        from public.department_receipts rc
        left join public.profiles u on u.id = rc.received_by
        where rc.id = :id
        """
    )
    rc_row = session.execute(stmt, {"id": receipt_id}).mappings().first()
    if not rc_row:
        return None

    receipt = dict(rc_row)

    stmt_lines = text(
        """
        select
          rcl.id,
          rcl.receipt_id,
          rcl.routing_line_id,
          rcl.outcome_head_id,
          rcl.outcome_code,
          rcl.outcome_label,
          rcl.is_wastage,
          rcl.returns_to_routing,
          rcl.quantity,
          rcl.remarks,
          rcl.weight_grams,
          rcl.created_at,
          rcl.source_condition_field_id,
          rcl.condition_field_id,
          rcl.condition_code,
          rcl.condition_label,
          rcl.destination_location_code
        from public.department_receipt_lines rcl
        where rcl.receipt_id = :id
        order by rcl.created_at asc
        """
    )
    receipt["lines"] = [
        dict(r) for r in session.execute(stmt_lines, {"id": receipt_id}).mappings().all()
    ]
    return receipt


def get_gs_department_legs(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    """Return all department legs (dispatches, receipts, lines) for a GS timeline."""
    stmt_routings = text(
        """
        select
          r.id as routing_id,
          r.routing_no,
          r.department_code,
          r.department_label,
          r.status,
          r.dispatched_at,
          u.full_name as dispatched_by_name,
          coalesce(sum(rl.qty_sent), 0)::int as qty_sent,
          coalesce(sum(rl.qty_received), 0)::int as qty_received,
          coalesce(sum(rl.qty_sent - rl.qty_received), 0)::int as qty_pending
        from public.department_routings r
        left join public.profiles u on u.id = r.dispatched_by
        join public.department_routing_lines rl on rl.routing_id = r.id
        where r.gs_id = :gs_id
        group by r.id, r.routing_no, r.department_code, r.department_label, r.status,
                 r.dispatched_at, u.full_name
        order by r.dispatched_at asc
        """
    )
    legs: list[dict[str, Any]] = []
    for r in session.execute(stmt_routings, {"gs_id": gs_id}).mappings().all():
        leg = dict(r)
        routing_id = leg["routing_id"]

        # Detail lines
        r_detail = get_routing(session, routing_id)
        leg["lines"] = r_detail.get("lines", []) if r_detail else []

        # Receipts
        stmt_rc = text(
            """
            select id from public.department_receipts
             where routing_id = :routing_id order by received_at asc
            """
        )
        rc_ids = [row[0] for row in session.execute(stmt_rc, {"routing_id": routing_id}).fetchall()]
        receipts = []
        for rc_id in rc_ids:
            rc_detail = get_receipt(session, rc_id)
            if rc_detail:
                receipts.append(rc_detail)
        leg["receipts"] = receipts
        legs.append(leg)

    return legs


# --- DEC-67 (Phase P7): department routing by the Intermediate Store user ------------------------


def get_store(session: Session, store_id: UUID) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select s.id, s.code, s.name, s.role_id, s.location_id, s.is_active,
                       l.code as location_code, r.code as role_code
                  from public.intermediate_stores s
                  join public.inventory_locations l on l.id = s.location_id
                  left join public.roles r on r.id = s.role_id
                 where s.id = :id
                """
            ),
            {"id": store_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def user_store_role_ids(session: Session, user_id: UUID) -> list[UUID]:
    """Stores whose own role the user holds (Management is not a store user, DEC-66)."""
    rows = session.execute(
        text(
            """
            select s.id from public.intermediate_stores s
              join public.user_roles ur on ur.role_id = s.role_id
             where ur.user_id = :uid
             order by s.sort_order, s.code
            """
        ),
        {"uid": user_id},
    ).scalars()
    return [UUID(str(r)) for r in rows]


def user_acts_for_store(session: Session, user_id: UUID, store_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.user_acts_for_store(:u, :s)"), {"u": user_id, "s": store_id}
        ).scalar_one()
    )


def get_routing_gs(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select g.id, g.gs_no, g.status, g.item_field_profile_version_id,
                       pa.name as party_name, st.name as station_name
                  from public.goods_slips g
                  left join public.parties pa on pa.id = g.party_id
                  left join public.stations st on st.id = g.station_id
                 where g.id = :id
                """
            ),
            {"id": gs_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def store_progress(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    """DEC-67: per Intermediate Store on the GS (DB function, also used by the journey queue)."""
    rows = session.execute(
        text(
            """
            select store_id, store_code, store_name, total_qty, unrouted_qty, at_dept_qty,
                   no_work_qty, status
              from rms_private.gs_store_routing_progress(:g)
            """
        ),
        {"g": gs_id},
    ).mappings()
    return [dict(r) for r in rows]


def routing_items(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    """Physical lines of the GS with their store (live transfer slips), acknowledgement and the
    pieces still to route / at departments (the DB helpers the guards use)."""
    rows = session.execute(
        text(
            """
            select gi.id as item_id, gi.line_no, gi.product_id, gi.received_qty,
                   coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
                   coalesce(gi.product_code_snapshot, pr.code) as sku_code,
                   s.id as store_id, s.code as store_code, s.name as store_name,
                   coalesce(rms_private.gs_item_acknowledged(gi.id), false) as acknowledged,
                   rms_private.gs_item_routable_qty(gi.id) as routable_qty,
                   coalesce((select sum(rl.qty_sent - rl.qty_received)
                               from public.department_routing_lines rl
                               join public.department_routings r on r.id = rl.routing_id
                              where rl.gs_item_id = gi.id
                                and r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')), 0)::int
                     as at_departments_qty
              from public.gs_items gi
              left join public.products pr on pr.id = gi.product_id
              left join public.intermediate_stores s on s.id = rms_private.gs_item_store(gi.id)
             where gi.gs_id = :g and gi.removed_at is null and gi.received_qty > 0
             order by gi.line_no
            """
        ),
        {"g": gs_id},
    ).mappings()
    return [dict(r) for r in rows]


def allowed_departments(
    session: Session, product_id: UUID, version_id: UUID | None
) -> list[dict[str, Any]]:
    """DEC-67 (P0 F9): the product's departments under the GS's pinned profile version."""
    rows = session.execute(
        text(
            """
            select field_id, code, label, sort_order,
                   rms_private.department_is_no_work(code) as is_no_work
              from rms_private.resolve_item_field_profile(:product_id, :version_id)
             where field_group = 'DEPARTMENT'
             order by sort_order asc, label asc
            """
        ),
        {"product_id": product_id, "version_id": version_id},
    ).mappings()
    return [dict(r) for r in rows]


def list_gs_dins(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    rows = session.execute(
        text(
            """
            select r.id, r.routing_no, r.department_code, r.department_label, r.status,
                   r.store_id, s.code as store_code, r.dispatched_at,
                   u.full_name as dispatched_by_name,
                   coalesce(sum(rl.qty_sent), 0)::int as qty_sent,
                   coalesce(sum(rl.qty_received), 0)::int as qty_received
              from public.department_routings r
              join public.department_routing_lines rl on rl.routing_id = r.id
              left join public.intermediate_stores s on s.id = r.store_id
              left join public.profiles u on u.id = r.dispatched_by
             where r.gs_id = :g
             group by r.id, s.code, u.full_name
             order by r.dispatched_at, r.routing_no
            """
        ),
        {"g": gs_id},
    ).mappings()
    return [dict(r) for r in rows]


def item_has_current_action(session: Session, gs_item_id: UUID) -> bool:
    """A current final action exists for the item (it is analysed; Q32 undo closes)."""
    return bool(
        session.execute(
            text(
                "select 1 from public.rm_item_actions where gs_item_id = :i and is_current limit 1"
            ),
            {"i": gs_item_id},
        ).scalar()
    )


def store_routing_queue(session: Session, statuses: tuple[str, ...]) -> list[dict[str, Any]]:
    """GSs on the Intermediate Stores (P6/P7 statuses) with the time their first slip was
    acknowledged. The per-store progress is read per GS by the service."""
    rows = session.execute(
        text(
            """
            select g.id as gs_id, g.gs_no, g.status, pa.name as party_name,
                   st.name as station_name,
                   (select min(s.acknowledged_at)
                      from public.transfer_slip_gs tg
                      join public.transfer_slips s on s.id = tg.slip_id
                     where tg.gs_id = g.id and s.status = 'ACKNOWLEDGED') as since
              from public.goods_slips g
              left join public.parties pa on pa.id = g.party_id
              left join public.stations st on st.id = g.station_id
             where g.status = any(:statuses)
             order by since nulls last, g.gs_no
            """
        ),
        {"statuses": list(statuses)},
    ).mappings()
    return [dict(r) for r in rows]


def store_receiving_dins(
    session: Session, *, gs_id: UUID | None = None, routing_id: UUID | None = None
) -> list[dict[str, Any]]:
    """DEC-68: open DINs of the Intermediate Stores (store routings DISPATCHED / PARTIALLY_
    RECEIVED) with their GS, party and sent / received / pending qty. Oldest first."""
    rows = session.execute(
        text(
            """
            select r.id, r.routing_no, r.department_code, r.department_label, r.status,
                   r.store_id, s.code as store_code, s.name as store_name, r.dispatched_at,
                   u.full_name as dispatched_by_name,
                   g.id as gs_id, g.gs_no, g.status as gs_status, pa.name as party_name,
                   st.name as station_name,
                   coalesce(sum(rl.qty_sent), 0)::int as qty_sent,
                   coalesce(sum(rl.qty_received), 0)::int as qty_received,
                   coalesce(sum(rl.qty_sent - rl.qty_received), 0)::int as qty_pending,
                   r.handshake_role_code, r.dept_acknowledged_at,
                   ua.full_name as dept_acknowledged_by_name
              from public.department_routings r
              join public.intermediate_stores s on s.id = r.store_id
              left join public.profiles ua on ua.id = r.dept_acknowledged_by
              join public.department_routing_lines rl on rl.routing_id = r.id
              join public.goods_slips g on g.id = r.gs_id
              left join public.parties pa on pa.id = g.party_id
              left join public.stations st on st.id = g.station_id
              left join public.profiles u on u.id = r.dispatched_by
             where r.store_id is not null
               and (cast(:routing_id as uuid) is not null
                    or r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED'))
               and (cast(:gs_id as uuid) is null or r.gs_id = cast(:gs_id as uuid))
               and (cast(:routing_id as uuid) is null or r.id = cast(:routing_id as uuid))
             group by r.id, s.code, s.name, u.full_name, g.id, pa.name, st.name, ua.full_name
             order by r.dispatched_at, r.routing_no
            """
        ),
        {
            "gs_id": str(gs_id) if gs_id else None,
            "routing_id": str(routing_id) if routing_id else None,
        },
    ).mappings()
    return [dict(r) for r in rows]


# --- DEC-92: sub-reasons and the department handshake -------------------------------------------
def gs_on_dec92_flow(session: Session, gs_id: UUID) -> bool:
    return bool(
        session.execute(text("select rms_private.gs_on_dec92_flow(:g)"), {"g": gs_id}).scalar()
    )


def sub_reasons(session: Session) -> dict[str, list[dict[str, Any]]]:
    """Active sub-reasons per department code, in their order."""
    rows = session.execute(
        text(
            """select department_code, code, label, books_mercury_ledger
                 from public.department_sub_reasons
                where is_active order by department_code, sort_order, label"""
        )
    ).mappings()
    out: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        out.setdefault(r["department_code"], []).append(
            {
                "code": r["code"],
                "label": r["label"],
                "books_mercury_ledger": r["books_mercury_ledger"],
            }
        )
    return out


def set_dept_acknowledged(session: Session, routing_id: UUID, user_id: UUID) -> None:
    session.execute(
        text(
            """update public.department_routings
                  set dept_acknowledged_at = now(), dept_acknowledged_by = :u
                where id = :id"""
        ),
        {"id": routing_id, "u": user_id},
    )


def insert_completion_report(session: Session, routing_id: UUID, remarks: str | None) -> UUID:
    return UUID(
        str(
            session.execute(
                text(
                    """insert into public.department_completion_reports (routing_id, remarks)
                       values (:r, :rem) returning id"""
                ),
                {"r": routing_id, "rem": remarks},
            ).scalar_one()
        )
    )


def insert_completion_line(session: Session, report_id: UUID, line: dict[str, Any]) -> None:
    session.execute(
        text(
            """insert into public.department_completion_lines
                 (report_id, routing_line_id, outcome_head_id, quantity, condition_field_id,
                  weight_grams, remarks)
               values (:rep, :rl, :head, :qty, :cond, :w, :rem)"""
        ),
        {
            "rep": report_id,
            "rl": line["routing_line_id"],
            "head": line["outcome_head_id"],
            "qty": line["quantity"],
            "cond": line.get("condition_field_id"),
            "w": line.get("weight_grams"),
            "rem": line.get("remarks"),
        },
    )


def open_reports(session: Session, routing_ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
    """routing_id -> its OPEN completion report with lines."""
    if not routing_ids:
        return {}
    heads = session.execute(
        text(
            """
            select c.id, c.routing_id, c.status, c.remarks, c.reported_at,
                   p.full_name as reported_by_name
              from public.department_completion_reports c
              left join public.profiles p on p.id = c.reported_by
             where c.routing_id = any(cast(:ids as uuid[])) and c.status = 'OPEN'
            """
        ),
        {"ids": [str(i) for i in routing_ids]},
    ).mappings()
    out = {r["routing_id"]: {**dict(r), "lines": []} for r in heads}
    if not out:
        return out
    by_id = {v["id"]: v for v in out.values()}
    lines = session.execute(
        text(
            """
            select cl.report_id, cl.routing_line_id, cl.outcome_head_id, cl.outcome_code,
                   cl.outcome_label, cl.quantity, cl.condition_field_id,
                   f.label as condition_label, cl.weight_grams, cl.remarks,
                   coalesce(gi.product_name_snapshot, pr.name) as item_name
              from public.department_completion_lines cl
              join public.department_routing_lines rl on rl.id = cl.routing_line_id
              join public.gs_items gi on gi.id = rl.gs_item_id
              join public.products pr on pr.id = gi.product_id
              left join public.item_field_library f on f.id = cl.condition_field_id
             where cl.report_id = any(cast(:ids as uuid[]))
             order by cl.created_at, rl.id, cl.outcome_label, cl.quantity
            """
        ),
        {"ids": [str(i) for i in by_id]},
    ).mappings()
    for ln in lines:
        by_id[ln["report_id"]]["lines"].append(dict(ln))
    return out


def confirm_completion_report(session: Session, report_id: UUID, receipt_id: UUID) -> None:
    session.execute(
        text(
            """update public.department_completion_reports
                  set status = 'CONFIRMED', receipt_id = :rec
                where id = :id"""
        ),
        {"id": report_id, "rec": receipt_id},
    )


def department_work_routings(
    session: Session, role_codes: list[str] | None
) -> list[dict[str, Any]]:
    """DEC-92: open handshake notes for the given roles (None = every role: Super Admin)."""
    return [
        dict(r)
        for r in session.execute(
            text(
                """
                select r.id, r.handshake_role_code, r.dept_acknowledged_at,
                       ua.full_name as dept_acknowledged_by_name,
                       g.gs_no, pa.name as party_name, s.name as store_name
                  from public.department_routings r
                  join public.goods_slips g on g.id = r.gs_id
                  left join public.parties pa on pa.id = g.party_id
                  left join public.intermediate_stores s on s.id = r.store_id
                  left join public.profiles ua on ua.id = r.dept_acknowledged_by
                 where r.handshake_role_code is not null
                   and r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')
                   and g.status = 'STORE_PROCESSING'
                   and (cast(:roles as text[]) is null
                        or r.handshake_role_code = any(cast(:roles as text[])))
                 order by r.dispatched_at, r.routing_no
                """
            ),
            {"roles": role_codes},
        ).mappings()
    ]


def user_role_codes(session: Session, user_id: UUID) -> list[str]:
    return [
        str(c)
        for c in session.execute(
            text(
                """select r.code from public.user_roles ur join public.roles r on r.id = ur.role_id
                    where ur.user_id = :u"""
            ),
            {"u": user_id},
        ).scalars()
    ]


def product_contains_mercury(session: Session, product_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.product_contains_mercury(:p)"), {"p": product_id}
        ).scalar()
    )


def system_head_id(session: Session, code: str) -> UUID | None:
    val = session.execute(
        text("select id from public.department_outcome_heads where code = :c and is_system"),
        {"c": code},
    ).scalar()
    return UUID(str(val)) if val else None


def routing_rule(session: Session, product_id: UUID, field_id: UUID) -> dict[str, Any] | None:
    """DEC-96: the fixed department (field id + code) and reason a verdict rule sets for a product
    + condition, or None."""
    row = (
        session.execute(
            text(
                """
                select r.route_department_code as department_code,
                       r.route_sub_reason_code as sub_reason_code,
                       l.id as department_field_id, l.label as department_label
                  from rms_private.verdict_rule_for(:p, :f) r
                  left join public.item_field_library l
                         on l.field_group = 'DEPARTMENT' and l.code = r.route_department_code
                 where r.route_department_code is not null
                """
            ),
            {"p": product_id, "f": field_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


# --- DEC-99: Technician counted receipt + check sheet ------------------------------------------
def routing_needs_count(session: Session, routing_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.tech_routing_needs_count(:id)"), {"id": routing_id}
        ).scalar()
    )


def sheet_line_ids(session: Session, routing_ids: list[UUID]) -> set[UUID]:
    """Routing lines worked with the check sheet (setting technician.check_sheet_conditions)."""
    if not routing_ids:
        return set()
    rows = session.execute(
        text(
            """select ln.id from public.department_routing_lines ln
                where ln.routing_id = any(cast(:ids as uuid[]))
                  and rms_private.tech_line_needs_sheet(ln.id)"""
        ),
        {"ids": [str(i) for i in routing_ids]},
    ).scalars()
    return {UUID(str(r)) for r in rows}


def count_routings(session: Session, routing_ids: list[UUID]) -> set[UUID]:
    """Routings that need a counted receipt (setting technician.count_check_subcategories)."""
    if not routing_ids:
        return set()
    rows = session.execute(
        text(
            """select r.id from public.department_routings r
                where r.id = any(cast(:ids as uuid[]))
                  and rms_private.tech_routing_needs_count(r.id)"""
        ),
        {"ids": [str(i) for i in routing_ids]},
    ).scalars()
    return {UUID(str(r)) for r in rows}


def insert_ack_count(
    session: Session, routing_id: UUID, routing_line_id: UUID, counted_qty: int
) -> None:
    session.execute(
        text(
            """insert into public.department_ack_counts (routing_line_id, routing_id, counted_qty)
               values (:line, :routing, :qty)"""
        ),
        {"line": routing_line_id, "routing": routing_id, "qty": counted_qty},
    )


def routing_has_report(session: Session, routing_id: UUID) -> bool:
    return bool(
        session.execute(
            text(
                "select exists (select 1 from public.department_completion_reports "
                "where routing_id = :id)"
            ),
            {"id": routing_id},
        ).scalar()
    )


def check_sheets(session: Session, routing_ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
    """routing_line_id -> its check sheet with fixes."""
    if not routing_ids:
        return {}
    rows = session.execute(
        text(
            """
            select sh.id, sh.routing_line_id, sh.routing_id, sh.qty, sh.functional_qty,
                   sh.non_functional_qty, sh.battery_not_required_qty, sh.battery_changed_qty,
                   sh.not_repaired_qty, sh.sellable_qty, sh.remarks, sh.created_at,
                   p.full_name as created_by_name
              from public.technician_check_sheets sh
              left join public.profiles p on p.id = sh.created_by
             where sh.routing_id = any(cast(:ids as uuid[]))
            """
        ),
        {"ids": [str(i) for i in routing_ids]},
    ).mappings()
    out = {r["routing_line_id"]: {**dict(r), "fixes": []} for r in rows}
    if not out:
        return out
    by_id = {v["id"]: v for v in out.values()}
    fixes = session.execute(
        text(
            """select f.sheet_id, f.fix_code, f.fix_label_snapshot as fix_label, f.qty
                 from public.technician_check_sheet_fixes f
                where f.sheet_id = any(cast(:ids as uuid[]))
                order by f.fix_label_snapshot"""
        ),
        {"ids": [str(i) for i in by_id]},
    ).mappings()
    for f in fixes:
        by_id[f["sheet_id"]]["fixes"].append(dict(f))
    return out


def delete_check_sheet(session: Session, routing_line_id: UUID) -> None:
    session.execute(
        text("delete from public.technician_check_sheets where routing_line_id = :id"),
        {"id": routing_line_id},
    )


# --- DEC-101: Technician work sheet (Inspection -> Repair -> Cleaning & Packaging) ----------
def option_items(session: Session, set_code: str) -> list[dict[str, Any]]:
    """Active items of an option set (Admin Panel -> Options), in display order."""
    return [
        dict(r)
        for r in session.execute(
            text(
                """select i.code, i.label from public.option_items i
                     join public.option_sets s on s.id = i.option_set_id
                    where s.code = :c and i.is_active
                    order by i.sort_order, i.label"""
            ),
            {"c": set_code},
        ).mappings()
    ]


def work_sheets(session: Session, routing_ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
    """routing_line_id -> its work sheet with results, repairs and cleaning."""
    if not routing_ids:
        return {}
    rows = session.execute(
        text(
            """
            select ws.id, ws.routing_line_id, ws.routing_id, ws.qty, ws.ok_qty, ws.fault_qty,
                   ws.repaired_qty, ws.non_repairable_qty, ws.working_qty, ws.packed_qty,
                   ws.remarks, ws.inspected_at, ws.inspected_by, ws.repair_done_at,
                   ws.repair_done_by, ws.packed_at, ws.packed_by,
                   pi.full_name as inspected_by_name, pr.full_name as repair_done_by_name,
                   pp.full_name as packed_by_name,
                   case when ws.packed_at is not null then 'PACKED'
                        when ws.repair_done_at is not null then 'REPAIRED'
                        else 'INSPECTED' end as stage
              from public.technician_work_sheets ws
              left join public.profiles pi on pi.id = ws.inspected_by
              left join public.profiles pr on pr.id = ws.repair_done_by
              left join public.profiles pp on pp.id = ws.packed_by
             where ws.routing_id = any(cast(:ids as uuid[]))
            """
        ),
        {"ids": [str(i) for i in routing_ids]},
    ).mappings()
    out = {
        r["routing_line_id"]: {**dict(r), "results": [], "repairs": [], "cleaning": []}
        for r in rows
    }
    if not out:
        return out
    by_id = {v["id"]: v for v in out.values()}
    ids = {"ids": [str(i) for i in by_id]}
    for r in session.execute(
        text(
            """select x.sheet_id, x.result_code as code, x.result_label_snapshot as label, x.qty
                 from public.technician_work_sheet_results x
                 left join public.option_sets s on s.code = 'TECH_INSPECTION_RESULT'
                 left join public.option_items i
                        on i.option_set_id = s.id and i.code = x.result_code
                where x.sheet_id = any(cast(:ids as uuid[]))
                order by i.sort_order nulls last, x.result_label_snapshot"""
        ),
        ids,
    ).mappings():
        by_id[r["sheet_id"]]["results"].append(dict(r))
    for r in session.execute(
        text(
            """select x.sheet_id, x.result_code, x.step_code, x.step_label_snapshot as step_label,
                      x.qty
                 from public.technician_work_sheet_repairs x
                where x.sheet_id = any(cast(:ids as uuid[]))
                order by x.result_code, x.step_label_snapshot"""
        ),
        ids,
    ).mappings():
        by_id[r["sheet_id"]]["repairs"].append(dict(r))
    for r in session.execute(
        text(
            """select x.sheet_id, x.method_code as code, x.method_label_snapshot as label, x.qty
                 from public.technician_work_sheet_cleaning x
                where x.sheet_id = any(cast(:ids as uuid[]))
                order by x.method_label_snapshot"""
        ),
        ids,
    ).mappings():
        by_id[r["sheet_id"]]["cleaning"].append(dict(r))
    return out


def delete_work_sheet(session: Session, routing_line_id: UUID) -> None:
    session.execute(
        text("delete from public.technician_work_sheets where routing_line_id = :id"),
        {"id": routing_line_id},
    )


def insert_work_sheet(session: Session, data: dict[str, Any]) -> UUID:
    return UUID(
        str(
            session.execute(
                text(
                    """
                    insert into public.technician_work_sheets
                      (routing_line_id, routing_id, qty, ok_qty, fault_qty, inspected_at,
                       inspected_by, repaired_qty, non_repairable_qty, repair_done_at,
                       repair_done_by, packed_qty, packed_at, packed_by, remarks)
                    values (:routing_line_id, :routing_id, :qty, :ok_qty, :fault_qty,
                            :inspected_at, :inspected_by, :repaired_qty, :non_repairable_qty,
                            :repair_done_at, :repair_done_by, :packed_qty, :packed_at,
                            :packed_by, :remarks)
                    returning id
                    """
                ),
                data,
            ).scalar_one()
        )
    )


def insert_work_sheet_result(
    session: Session, sheet_id: UUID, code: str, label: str, qty: int
) -> None:
    session.execute(
        text(
            """insert into public.technician_work_sheet_results
                 (sheet_id, result_code, result_label_snapshot, qty)
               values (:s, :c, :l, :q)"""
        ),
        {"s": sheet_id, "c": code, "l": label, "q": qty},
    )


def insert_work_sheet_repair(
    session: Session, sheet_id: UUID, result_code: str, step_code: str, label: str, qty: int
) -> None:
    session.execute(
        text(
            """insert into public.technician_work_sheet_repairs
                 (sheet_id, result_code, step_code, step_label_snapshot, qty)
               values (:s, :r, :c, :l, :q)"""
        ),
        {"s": sheet_id, "r": result_code, "c": step_code, "l": label, "q": qty},
    )


def insert_work_sheet_cleaning(
    session: Session, sheet_id: UUID, code: str, label: str, qty: int
) -> None:
    session.execute(
        text(
            """insert into public.technician_work_sheet_cleaning
                 (sheet_id, method_code, method_label_snapshot, qty)
               values (:s, :c, :l, :q)"""
        ),
        {"s": sheet_id, "c": code, "l": label, "q": qty},
    )


def head_by_code(session: Session, code: str) -> dict[str, Any] | None:
    row = (
        session.execute(
            text("select id, code, label from public.department_outcome_heads where code = :c"),
            {"c": code},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


# --- DEC-100: count difference reports -------------------------------------------------------
def insert_count_dispute(session: Session, routing_id: UUID) -> UUID:
    return UUID(
        str(
            session.execute(
                text(
                    "insert into public.department_count_disputes (routing_id) "
                    "values (:r) returning id"
                ),
                {"r": routing_id},
            ).scalar_one()
        )
    )


def insert_count_dispute_line(
    session: Session, dispute_id: UUID, routing_line_id: UUID, sent_qty: int, counted_qty: int
) -> None:
    session.execute(
        text(
            """insert into public.department_count_dispute_lines
                 (dispute_id, routing_line_id, sent_qty, counted_qty)
               values (:d, :l, :s, :c)"""
        ),
        {"d": dispute_id, "l": routing_line_id, "s": sent_qty, "c": counted_qty},
    )


def count_disputes(
    session: Session, routing_ids: list[UUID], *, open_only: bool
) -> dict[UUID, dict[str, Any]]:
    """routing_id -> its OPEN count difference (open_only) or its latest one, with lines."""
    if not routing_ids:
        return {}
    rows = session.execute(
        text(
            """
            select distinct on (d.routing_id)
                   d.id, d.routing_id, d.status, d.reported_at, d.resolved_at,
                   d.resolution_note, pr.full_name as reported_by_name,
                   ps.full_name as resolved_by_name
              from public.department_count_disputes d
              left join public.profiles pr on pr.id = d.reported_by
              left join public.profiles ps on ps.id = d.resolved_by
             where d.routing_id = any(cast(:ids as uuid[]))
               and (not :open_only or d.status = 'OPEN')
             order by d.routing_id, d.reported_at desc
            """
        ),
        {"ids": [str(i) for i in routing_ids], "open_only": open_only},
    ).mappings()
    out = {r["routing_id"]: {**dict(r), "lines": []} for r in rows}
    if not out:
        return out
    by_id = {v["id"]: v for v in out.values()}
    lines = session.execute(
        text(
            """
            select dl.dispute_id, dl.routing_line_id, gi.line_no, dl.sent_qty, dl.counted_qty,
                   coalesce(gi.product_name_snapshot, p.name) as item_name,
                   f.label as source_bucket_label
              from public.department_count_dispute_lines dl
              join public.department_routing_lines rl on rl.id = dl.routing_line_id
              join public.gs_items gi on gi.id = rl.gs_item_id
              join public.products p on p.id = gi.product_id
              left join public.item_field_library f on f.id = rl.source_bucket_field_id
             where dl.dispute_id = any(cast(:ids as uuid[]))
             order by gi.line_no, f.label
            """
        ),
        {"ids": [str(i) for i in by_id]},
    ).mappings()
    for ln in lines:
        by_id[ln["dispute_id"]]["lines"].append(dict(ln))
    return out


def resolve_count_dispute(
    session: Session,
    dispute_id: UUID,
    *,
    status: str,
    note: str | None,
    by: UUID,
    receipt_id: UUID | None = None,
    extra_routing_id: UUID | None = None,
) -> None:
    session.execute(
        text(
            """update public.department_count_disputes
                  set status = :st, resolution_note = :note, resolved_by = :by,
                      resolved_at = now(), receipt_id = :rec, extra_routing_id = :extra
                where id = :id"""
        ),
        {
            "id": dispute_id,
            "st": status,
            "note": note,
            "by": by,
            "rec": receipt_id,
            "extra": extra_routing_id,
        },
    )
