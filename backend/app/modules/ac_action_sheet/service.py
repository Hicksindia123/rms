"""DEC-92 P6 (user spec 2026-12-18, step 10; decision F): Accounts Action Sheet, offline only.

Per goods slip, per item: Received Qty | Sending New Qty | Issuing CN Qty | Sending Repaired Qty
(challan). Each column counts the item's CURRENT decisions (rm_item_actions, DEC-69/70) whose ACTION
code the setting `accounts.action_sheet_columns` lists for it (rule e: codes, never labels). The
received pieces outside every column (Not Allowed, Pending, a CN request still at Management,
wastage / mercury, not yet decided) are shown as "other", so each row adds up to the received qty.
Read-only: nothing here changes data or gates a goods slip. E-commerce returns are never listed.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.security import CurrentUser
from app.modules.ac_action_sheet import repository as repo
from app.modules.ac_action_sheet.schemas import (
    ActionSheetOut,
    SheetColumnOut,
    SheetGsOut,
    SheetItemOut,
)

log = structlog.get_logger(__name__)

SETTING_KEY = "accounts.action_sheet_columns"
DEFAULT_RANGE_DAYS = 30
MAX_RANGE_DAYS = 366
MAX_GOODS_SLIPS = 500


@dataclass(frozen=True, slots=True)
class _Column:
    key: str
    label: str
    action_codes: frozenset[str]


@dataclass(frozen=True, slots=True)
class _Config:
    received_label: str
    other_label: str
    columns: tuple[_Column, ...]


def _setting_invalid(reason: str) -> Conflict:
    log.error("ac_action_sheet_setting_invalid", key=SETTING_KEY, reason=reason)
    return Conflict(
        f"System setting '{SETTING_KEY}' is not valid: {reason}",
        code="SETTING_INVALID",
        details={"key": SETTING_KEY, "reason": reason},
    )


def _text(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise _setting_invalid(f"{field} must be a non-empty text")
    return value.strip()


def _config(session: Session) -> _Config:
    raw = repo.get_setting(session, SETTING_KEY)
    if not isinstance(raw, dict):
        raise _setting_invalid("the setting is missing or not an object")
    cols_raw = raw.get("columns")
    if not isinstance(cols_raw, list) or not cols_raw:
        raise _setting_invalid("columns must be a non-empty list")
    columns: list[_Column] = []
    seen_keys: set[str] = set()
    seen_codes: set[str] = set()
    for i, c in enumerate(cols_raw):
        if not isinstance(c, dict):
            raise _setting_invalid(f"columns[{i}] must be an object")
        key = _text(c.get("key"), f"columns[{i}].key")
        codes = c.get("action_codes")
        if not isinstance(codes, list) or not codes:
            raise _setting_invalid(f"columns[{i}].action_codes must be a non-empty list")
        code_set = frozenset(_text(x, f"columns[{i}].action_codes") for x in codes)
        if key in seen_keys:
            raise _setting_invalid(f"column key {key} is listed twice")
        if code_set & seen_codes:
            # A decision counted in two columns would make the row add up to more than received.
            raise _setting_invalid(f"an ACTION code of column {key} is already in another column")
        seen_keys.add(key)
        seen_codes |= code_set
        columns.append(_Column(key, _text(c.get("label"), f"columns[{i}].label"), code_set))
    return _Config(
        received_label=_text(raw.get("received_label", "Received Qty"), "received_label"),
        other_label=_text(raw.get("other_label", "Other"), "other_label"),
        columns=tuple(columns),
    )


def _today(session: Session) -> date:
    name = repo.get_setting(session, "timezone")
    try:
        tz = ZoneInfo(str(name)) if name else ZoneInfo("Asia/Kolkata")
    except ZoneInfoNotFoundError:
        log.error("timezone_setting_invalid", value=name)
        raise Conflict(
            "System setting 'timezone' is not a valid time zone",
            code="SETTING_INVALID",
            details={"key": "timezone"},
        ) from None
    return datetime.now(tz).date()


def _build(cfg: _Config, rows: list[dict[str, Any]]) -> list[SheetGsOut]:
    """Group the view rows by goods slip, keeping their order."""
    by_gs: dict[UUID, dict[str, Any]] = {}
    for r in rows:
        gs = by_gs.get(r["gs_id"])
        if gs is None:
            gs = {
                "gs_id": r["gs_id"],
                "gs_no": r["gs_no"],
                "gs_date": r["gs_date"],
                "category_code": r["category_code"],
                "gs_status": r["gs_status"],
                "party_name": r["party_name"],
                "replacement_slip_no": r["replacement_slip_no"],
                "accounts_completed": bool(r["accounts_completed"]),
                "items": [],
            }
            by_gs[r["gs_id"]] = gs
        actions: dict[str, Any] = r["action_qty"] or {}
        column_qty = {
            c.key: sum(int(actions.get(code, 0)) for code in c.action_codes) for c in cfg.columns
        }
        received = int(r["received_qty"])
        gs["items"].append(
            SheetItemOut(
                gs_item_id=r["gs_item_id"],
                line_no=int(r["line_no"]),
                product_code=r["product_code"],
                product_name=r["product_name"],
                store_name=r["store_name"],
                received_qty=received,
                column_qty=column_qty,
                # Never negative: decisions are capped by the pieces to decide (G-21).
                other_qty=max(received - sum(column_qty.values()), 0),
            )
        )
    out: list[SheetGsOut] = []
    for gs in by_gs.values():
        items: list[SheetItemOut] = gs["items"]
        out.append(
            SheetGsOut(
                **gs,
                received_total=sum(i.received_qty for i in items),
                column_totals={c.key: sum(i.column_qty[c.key] for i in items) for c in cfg.columns},
                other_total=sum(i.other_qty for i in items),
            )
        )
    return out


def _sheet(
    cfg: _Config, gss: list[SheetGsOut], d_from: date | None, d_to: date | None
) -> ActionSheetOut:
    return ActionSheetOut(
        received_label=cfg.received_label,
        other_label=cfg.other_label,
        columns=[SheetColumnOut(key=c.key, label=c.label) for c in cfg.columns],
        date_from=d_from,
        date_to=d_to,
        goods_slips=gss,
    )


def _csv_cell(value: Any) -> str:
    out = "" if value is None else str(value)
    # CSV formula injection: a leading = + - @ tab / CR is neutralised for spreadsheet apps.
    return f"'{out}" if out[:1] in ("=", "+", "-", "@", "\t", "\r") else out


class AcActionSheetService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def _range(
        self, session: Session, date_from: date | None, date_to: date | None
    ) -> tuple[date, date]:
        d_to = date_to or _today(session)
        d_from = date_from or (d_to - timedelta(days=DEFAULT_RANGE_DAYS))
        if d_from > d_to:
            raise ValidationFailed(
                "The start date is after the end date",
                code="DATE_RANGE_INVALID",
                details={"date_from": d_from.isoformat(), "date_to": d_to.isoformat()},
            )
        if (d_to - d_from).days > MAX_RANGE_DAYS:
            raise ValidationFailed(
                f"The date range is limited to {MAX_RANGE_DAYS} days; narrow it",
                code="DATE_RANGE_TOO_LONG",
                details={"max_days": MAX_RANGE_DAYS},
            )
        return d_from, d_to

    def _list(
        self,
        session: Session,
        date_from: date | None,
        date_to: date | None,
        search: str | None,
    ) -> ActionSheetOut:
        cfg = _config(session)
        d_from, d_to = self._range(session, date_from, date_to)
        term = (search or "").strip() or None
        total = repo.count_goods_slips(session, date_from=d_from, date_to=d_to, search=term)
        if total > MAX_GOODS_SLIPS:
            raise ValidationFailed(
                f"{total} goods slips match; the sheet shows up to {MAX_GOODS_SLIPS}. "
                "Narrow the dates or search.",
                code="ACTION_SHEET_TOO_LARGE",
                details={"total": total, "limit": MAX_GOODS_SLIPS},
            )
        rows = repo.lines_in_range(session, date_from=d_from, date_to=d_to, search=term)
        return _sheet(cfg, _build(cfg, rows), d_from, d_to)

    def sheet(
        self,
        user: CurrentUser,
        *,
        date_from: date | None,
        date_to: date | None,
        search: str | None,
    ) -> ActionSheetOut:
        with self._uow.transaction(user.id) as session:
            return self._list(session, date_from, date_to, search)

    def gs_sheet(self, user: CurrentUser, gs_id: UUID) -> ActionSheetOut:
        with self._uow.transaction(user.id) as session:
            cfg = _config(session)
            if not repo.gs_exists(session, gs_id):
                raise NotFound("Goods slip not found", code="GS_NOT_FOUND")
            rows = repo.lines_of_gs(session, gs_id)
            if not rows:
                raise NotFound(
                    "This goods slip has no Accounts Action Sheet yet: its items are not "
                    "categorised, or it is cancelled",
                    code="ACTION_SHEET_NOT_READY",
                )
            return _sheet(cfg, _build(cfg, rows), None, None)

    def export_csv(
        self,
        user: CurrentUser,
        *,
        date_from: date | None,
        date_to: date | None,
        search: str | None,
    ) -> tuple[str, str]:
        """(CSV text, file name): one row per goods slip item."""
        with self._uow.transaction(user.id) as session:
            sheet = self._list(session, date_from, date_to, search)
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\r\n")
        writer.writerow(
            [
                "GS No",
                "GS Date",
                "Party",
                "Return Type",
                "Replacement Slip",
                "Line",
                "Product Code",
                "Product",
                "Store",
                sheet.received_label,
                *[c.label for c in sheet.columns],
                sheet.other_label,
            ]
        )
        for gs in sheet.goods_slips:
            for it in gs.items:
                writer.writerow(
                    [
                        _csv_cell(v)
                        for v in (
                            gs.gs_no,
                            gs.gs_date.isoformat(),
                            gs.party_name,
                            gs.category_code,
                            gs.replacement_slip_no,
                            it.line_no,
                            it.product_code,
                            it.product_name,
                            it.store_name,
                            it.received_qty,
                            *[it.column_qty[c.key] for c in sheet.columns],
                            it.other_qty,
                        )
                    ]
                )
        log.info(
            "ac_action_sheet_exported",
            goods_slips=len(sheet.goods_slips),
            date_from=str(sheet.date_from),
            date_to=str(sheet.date_to),
        )
        name = f"accounts-action-sheet_{sheet.date_from}_{sheet.date_to}.csv"
        return buf.getvalue(), name
