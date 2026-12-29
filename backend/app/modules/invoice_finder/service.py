"""DEC-93 (user request 2026-12-22): Party Invoice Finder for the Accounts Department.

Accounts search a party, see every historical invoice product line (bill no., date, product,
original qty, original Rate) and calculate a credit-note amount = entered qty x the line's original
Rate in the browser. This is a calculation helper only: nothing here posts a credit note, moves
stock or touches a goods slip.

Data: a read-only copy of the Google Sheet worksheet "Item wise" (setting invoice_finder.source,
rule e). A refresh (from the sheet, or an uploaded CSV of the same worksheet) replaces the dataset
in ONE transaction (rule f pattern, Idempotency-Key); the sheet itself is never written. Rows that
cannot be used are rejected with row number + reason, inconsistencies are flagged, nothing is
silently corrected or dropped (see csv_import).

GST (DEC-93, user decisions 2026-12-22): the credit-note amount uses the NET rate (Rate less the
line discount; the screen shows the original-rate amount beside it). The sheet has no tax column,
so each import learns the GST % per product + GST period from the Bill Amounts (gst.py, setting
invoice_finder.gst); Accounts enter or override a product's GST % per period in
invoice_finder_gst_rates (permission invoice_finder.edit). Manual > learned.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter, OrderedDict
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, DomainError, NotFound, ServiceUnavailable, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.invoice_finder import repository as repo
from app.modules.invoice_finder.csv_import import (
    FIELDS,
    REJECTED_SAMPLE,
    REQUIRED_FIELDS,
    CsvLayoutError,
    ParseResult,
    parse_csv,
    party_key,
    search_tokens,
)
from app.modules.invoice_finder.gst import GstConfig, GstStats, learn_gst
from app.modules.invoice_finder.schemas import (
    DatasetOut,
    GstPeriodOut,
    GstRateIn,
    GstRateRowOut,
    GstRatesOut,
    ImportResultOut,
    InvoiceOut,
    LineOut,
    PartyInvoicesOut,
    PartyOut,
    PartySearchOut,
    RejectedRowOut,
    StatusOut,
)
from app.modules.invoice_finder.sheet_source import SheetSourceError, fetch_csv, valid_sheet_ref

log = structlog.get_logger(__name__)

SETTING_KEY = "invoice_finder.source"
AUTO_REFRESH_KEY = "invoice_finder.auto_refresh"
GST_SETTING_KEY = "invoice_finder.gst"
SEARCH_LIMIT_DEFAULT = 20
SEARCH_LIMIT_MAX = 50
# The busiest party today has 431 lines; a party above this cap gets its newest lines and
# `truncated` so the screen says so (never a silent cut).
MAX_PARTY_LINES = 5_000
_INVOICE_FLAGS = ("INV_MULTI_PARTY", "INV_MULTI_DATE", "INV_MULTI_AMOUNT", "INV_TOTAL_MISMATCH")


def _setting_invalid(reason: str, key: str = SETTING_KEY) -> Conflict:
    log.error("invoice_finder_setting_invalid", key=key, reason=reason)
    return Conflict(
        f"System setting '{key}' is not valid: {reason}",
        code="SETTING_INVALID",
        details={"key": key, "reason": reason},
    )


def _gst_config(session: Session) -> GstConfig:
    raw = repo.get_setting(session, GST_SETTING_KEY)

    def bad(reason: str) -> Conflict:
        return _setting_invalid(reason, GST_SETTING_KEY)

    if not isinstance(raw, dict):
        raise bad("the setting is missing or not an object")
    try:
        raw_dates = raw.get("rate_change_dates") or []
        dates = tuple(sorted(date.fromisoformat(str(d)) for d in raw_dates))
        slabs = tuple(Decimal(str(x)) for x in raw.get("slabs") or [])
        tolerance = Decimal(str(raw.get("tolerance_rupees", "1")))
    except (ValueError, InvalidOperation, TypeError) as exc:
        raise bad(f"dates must be YYYY-MM-DD and slabs / tolerance numbers ({exc})") from exc
    if not slabs or any(not (Decimal(0) < s <= Decimal(100)) for s in slabs):
        raise bad("slabs must be a non-empty list of GST % between 0 and 100")
    if not (Decimal(0) <= tolerance <= Decimal(100)):
        raise bad("tolerance_rupees must be between 0 and 100")
    return GstConfig(rate_change_dates=dates, slabs=slabs, tolerance=tolerance)


def _periods(cfg: GstConfig) -> list[GstPeriodOut]:
    starts: list[date | None] = [None, *cfg.rate_change_dates]
    out: list[GstPeriodOut] = []
    for i, start in enumerate(starts):
        nxt = starts[i + 1] if i + 1 < len(starts) else None
        out.append(GstPeriodOut(start=start, next_start=nxt))
    return out


def _gst_pct_text(value: str | None) -> Decimal | None:
    """A GST % typed by Accounts: 0-100, at most 2 decimals; None / '' = remove."""
    if value is None or value.strip() == "":
        return None
    try:
        pct = Decimal(value.strip())
    except InvalidOperation as exc:
        raise ValidationFailed(f"GST % '{value}' is not a number", code="GST_INVALID") from exc
    if not pct.is_finite() or pct < 0 or pct > 100 or pct != pct.quantize(Decimal("0.01")):
        raise ValidationFailed(
            f"GST % '{value}' must be between 0 and 100 with at most 2 decimals",
            code="GST_INVALID",
        )
    return pct


def _source(session: Session) -> dict[str, Any]:
    raw = repo.get_setting(session, SETTING_KEY)
    if not isinstance(raw, dict):
        raise _setting_invalid("the setting is missing or not an object")
    return raw


def _columns(source: dict[str, Any]) -> dict[str, str]:
    cols = source.get("columns")
    if not isinstance(cols, dict):
        raise _setting_invalid("columns must be an object of field -> column heading")
    out: dict[str, str] = {}
    for f in FIELDS:
        v = cols.get(f)
        if v is None and f not in REQUIRED_FIELDS:
            continue
        if not isinstance(v, str) or not v.strip():
            raise _setting_invalid(f"columns.{f} must be a non-empty text")
        out[f] = v.strip()
    return out


def _plain(value: Decimal | None) -> str | None:
    """Decimal as plain text without exponent or trailing zeros ('87.2200000' -> '87.22')."""
    if value is None:
        return None
    text = format(value.normalize(), "f")
    return text


def _dataset_out(row: dict[str, Any]) -> DatasetOut:
    return DatasetOut(
        import_id=str(row["id"]),
        source=row["source"],
        source_ref=row["source_ref"],
        imported_at=row["imported_at"],
        imported_by_name=row["imported_by_name"],
        rows_read=row["rows_read"],
        lines_imported=row["lines_imported"],
        rows_rejected=row["rows_rejected"],
        party_count=row["party_count"],
        invoice_count=row["invoice_count"],
        issue_counts=dict(row["issue_counts"] or {}),
        rejected_sample=[RejectedRowOut(**r) for r in (row["rejected_sample"] or [])],
    )


def _party_out(row: dict[str, Any]) -> PartyOut:
    return PartyOut(
        party_key=row["party_key"],
        party_name=row["party_name"],
        name_variants=list(row["name_variants"] or []),
        invoice_count=row["invoice_count"],
        line_count=row["line_count"],
        first_bill_date=row["first_bill_date"],
        last_bill_date=row["last_bill_date"],
    )


def _line_gst(
    row: dict[str, Any], manual: dict[tuple[str, date | None], Decimal]
) -> dict[str, Any]:
    key = (row["product_key"], row["gst_period_start"])
    if key in manual:
        return {"gst_pct": _plain(manual[key]), "gst_basis": "MANUAL"}
    return {"gst_pct": _plain(row["gst_pct"]), "gst_basis": row["gst_basis"]}


class InvoiceFinderService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ------------------------------------------------------------------ reads
    def status(self, user: CurrentUser) -> StatusOut:
        with self._uow.transaction(user.id) as session:
            active = repo.active_import(session)
            raw = repo.get_setting(session, SETTING_KEY)
        source = raw if isinstance(raw, dict) else {}
        sheet_name = source.get("sheet_name")
        return StatusOut(
            dataset=_dataset_out(active) if active else None,
            sheet_configured=valid_sheet_ref(source.get("spreadsheet_id"), source.get("gid")),
            sheet_name=sheet_name if isinstance(sheet_name, str) else None,
        )

    def _active_id(self, session: Session) -> tuple[UUID, Any]:
        active = repo.active_import(session)
        if active is None:
            raise NotFound(
                "No invoice data has been imported yet. Refresh it from the Google Sheet first.",
                code="INVOICE_DATA_NOT_LOADED",
            )
        return UUID(str(active["id"])), active["imported_at"]

    def search_parties(self, user: CurrentUser, q: str, limit: int | None) -> PartySearchOut:
        tokens = search_tokens(q)
        if not tokens:
            return PartySearchOut(parties=[])
        size = min(max(limit or SEARCH_LIMIT_DEFAULT, 1), SEARCH_LIMIT_MAX)
        with self._uow.transaction(user.id) as session:
            import_id, _ = self._active_id(session)
            rows = repo.search_parties(session, import_id, tokens, party_key(q), size)
        return PartySearchOut(parties=[_party_out(r) for r in rows])

    def party_invoices(self, user: CurrentUser, key: str) -> PartyInvoicesOut:
        norm = party_key(key)
        if not norm:
            raise ValidationFailed("Choose a party", code="PARTY_REQUIRED")
        with self._uow.transaction(user.id) as session:
            import_id, imported_at = self._active_id(session)
            party = repo.get_party(session, import_id, norm)
            if party is None:
                raise NotFound("This party is not in the invoice data", code="PARTY_NOT_FOUND")
            rows = repo.party_lines(session, import_id, norm, MAX_PARTY_LINES + 1)
            truncated = len(rows) > MAX_PARTY_LINES
            rows = rows[:MAX_PARTY_LINES]
            multi_party = sorted(
                {r["bill_no"] for r in rows if "INV_MULTI_PARTY" in (r["flags"] or [])}
            )
            others = repo.other_parties_of_bills(session, import_id, norm, multi_party)
            manual = repo.manual_gst_rates(session, sorted({r["product_key"] for r in rows}))
        if truncated:
            log.warning("invoice_finder_party_truncated", party_key=norm, cap=MAX_PARTY_LINES)

        # Group per invoice = bill no. + bill date (a bill no. dated twice in the source is shown
        # as two groups, both flagged INV_MULTI_DATE). Rows arrive newest first.
        groups: OrderedDict[tuple[str, Any], list[dict[str, Any]]] = OrderedDict()
        for r in rows:
            groups.setdefault((r["bill_no"], r["bill_date"]), []).append(r)
        invoices: list[InvoiceOut] = []
        for (bill_no, bill_date), lines in groups.items():
            amounts = {r["bill_amount"] for r in lines if r["bill_amount"] is not None}
            values = [r["line_value"] for r in lines]
            flags = sorted({f for r in lines for f in (r["flags"] or []) if f in _INVOICE_FLAGS})
            invoices.append(
                InvoiceOut(
                    bill_no=bill_no,
                    bill_date=bill_date,
                    # The repeated per-invoice figure: shown once, never summed (multi = flagged).
                    bill_amount=_plain(next(iter(amounts))) if len(amounts) == 1 else None,
                    lines_value_total=(
                        _plain(sum(values, Decimal(0)))
                        if all(v is not None for v in values)
                        else None
                    ),
                    flags=flags,
                    other_parties=others.get(bill_no, []),
                    lines=[
                        LineOut(
                            line_key=r["line_key"],
                            source_row=r["source_row"],
                            product_name=r["product_name"],
                            quantity=_plain(r["quantity"]) or "0",
                            rate=_plain(r["rate"]),
                            discount_pct=_plain(r["discount_pct"]),
                            line_value=_plain(r["line_value"]),
                            flags=[f for f in (r["flags"] or []) if f not in _INVOICE_FLAGS],
                            **_line_gst(r, manual),
                        )
                        for r in lines
                    ],
                )
            )
        return PartyInvoicesOut(
            party=_party_out(party),
            invoices=invoices,
            line_count=len(rows),
            truncated=truncated,
            dataset_imported_at=imported_at,
        )

    # ------------------------------------------------------------------ imports
    def refresh_from_sheet(self, user: CurrentUser, idem: IdempotencyKey) -> IdempotentResult:
        ref, content, columns, gst_cfg = self._read_sheet(user)
        parsed, gst = self._parse(content, columns, gst_cfg)
        return self._import(user, idem, "GOOGLE_SHEET", ref, parsed, gst)

    def auto_refresh(self) -> int:
        """DEC-104: worker job (every minute). Reads the GP sheet when the interval of the setting
        invoice_finder.auto_refresh has passed since the last check. Returns 1 when new data was
        imported. The active dataset stays in use when the sheet cannot be read or lost most of
        its lines (e.g. emptied by mistake)."""
        with self._uow.transaction() as session:
            raw = repo.get_setting(session, AUTO_REFRESH_KEY)
            cfg = raw if isinstance(raw, dict) else {}
            minutes = cfg.get("interval_minutes")
            if cfg.get("enabled") is not True:
                return 0
            if not isinstance(minutes, int) or not 5 <= minutes <= 1440:
                raise _setting_invalid(
                    "interval_minutes must be a whole number from 5 to 1440", key=AUTO_REFRESH_KEY
                )
            if not repo.claim_auto_refresh(session, minutes):
                return 0
        try:
            ref, content, columns, gst_cfg = self._read_sheet(None)
            parsed, gst = self._parse(content, columns, gst_cfg)
            with self._uow.transaction() as session:
                active = repo.active_import(session)
                if active is not None and len(parsed.lines) * 2 < active["lines_imported"]:
                    raise Conflict(
                        f"The GP sheet now has {len(parsed.lines)} lines instead of "
                        f"{active['lines_imported']}: not imported automatically. Check the sheet; "
                        "Refresh in the Party Invoice Finder imports it anyway.",
                        code="GP_SHEET_SHRUNK",
                    )
                result = self._replace(session, "GOOGLE_SHEET", ref, parsed, gst)[1]
                repo.finish_auto_refresh(
                    session, "UNCHANGED" if result.unchanged else "IMPORTED", None
                )
        except DomainError as exc:
            with self._uow.transaction() as session:
                repo.finish_auto_refresh(session, "FAILED", exc.message[:500])
            raise
        return 0 if result.unchanged else 1

    def _read_sheet(self, user: CurrentUser | None) -> tuple[str, str, dict[str, str], GstConfig]:
        with self._uow.transaction(user.id if user else None) as session:
            source = _source(session)
            columns = _columns(source)
            gst_cfg = _gst_config(session)
        spreadsheet_id, gid = source.get("spreadsheet_id"), source.get("gid")
        if not (
            isinstance(spreadsheet_id, str)
            and isinstance(gid, str)
            and valid_sheet_ref(spreadsheet_id, gid)
        ):
            raise _setting_invalid("spreadsheet_id / gid are missing or not valid")
        # Network read OUTSIDE the transaction: no DB transaction is held open while Google answers.
        try:
            content = fetch_csv(spreadsheet_id, gid)
        except SheetSourceError as exc:
            if exc.code == "SHEET_UNREACHABLE":
                raise ServiceUnavailable(exc.message, code=exc.code) from exc
            raise Conflict(exc.message, code=exc.code) from exc
        sheet_name = source.get("sheet_name")
        ref = f"{sheet_name if isinstance(sheet_name, str) else 'sheet'} (gid {gid})"
        return ref, content, columns, gst_cfg

    def import_csv(
        self, user: CurrentUser, idem: IdempotencyKey, file_name: str, content: str
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            columns = _columns(_source(session))
            gst_cfg = _gst_config(session)
        parsed, gst = self._parse(content, columns, gst_cfg)
        return self._import(user, idem, "CSV_UPLOAD", file_name.strip()[:300], parsed, gst)

    @staticmethod
    def _parse(
        content: str, columns: dict[str, str], gst_cfg: GstConfig
    ) -> tuple[ParseResult, GstStats]:
        try:
            parsed = parse_csv(content, columns)
        except CsvLayoutError as exc:
            raise ValidationFailed(str(exc), code="CSV_LAYOUT", details=exc.details) from exc
        if not parsed.lines:
            raise ValidationFailed(
                "The file has no usable invoice line: nothing was imported",
                code="CSV_NO_LINES",
                details={"rows_read": parsed.rows_read, "rejected": parsed.rejected[:20]},
            )
        gst = learn_gst(parsed.lines, gst_cfg)
        counts = Counter(f for ln in parsed.lines for f in ln.flags)
        if gst.lines_without_gst:
            counts["GST_UNKNOWN"] = gst.lines_without_gst
        parsed.issue_counts = dict(sorted(counts.items()))
        # Same file + same columns + same GST setting = nothing to reload.
        parsed.content_sha256 = hashlib.sha256(
            json.dumps(
                {
                    "content": parsed.content_sha256,
                    "columns": columns,
                    "gst": [
                        [d.isoformat() for d in gst_cfg.rate_change_dates],
                        [str(x) for x in gst_cfg.slabs],
                        str(gst_cfg.tolerance),
                    ],
                },
                sort_keys=True,
            ).encode()
        ).hexdigest()

        return parsed, gst

    def _import(
        self,
        user: CurrentUser,
        idem: IdempotencyKey,
        source: str,
        source_ref: str,
        parsed: ParseResult,
        gst: GstStats,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: self._replace(session, source, source_ref, parsed, gst),
            )

    def _replace(
        self,
        session: Session,
        source: str,
        source_ref: str,
        parsed: ParseResult,
        gst: GstStats,
    ) -> tuple[int, ImportResultOut]:
        repo.lock_import(session)
        active = repo.active_import(session)
        if active is not None and active["content_sha256"] == parsed.content_sha256:
            return 200, ImportResultOut(dataset=_dataset_out(active), unchanged=True)
        old = repo.supersede_active(session)
        import_id = self._store(session, source, source_ref, parsed)
        log.info(
            "invoice_finder_imported",
            import_id=str(import_id),
            superseded=str(old) if old else None,
            source=source,
            rows_read=parsed.rows_read,
            lines=len(parsed.lines),
            rejected=len(parsed.rejected),
            parties=len(parsed.parties),
            invoices=parsed.invoice_count,
            issues=parsed.issue_counts,
            gst_rates_learned=gst.learned_rates,
            gst_conflicts=gst.conflicting,
        )
        fresh = repo.active_import(session)
        if fresh is None:  # inserted above in this transaction: cannot happen
            raise Conflict("The import was not stored", code="IMPORT_NOT_STORED")
        return 201, ImportResultOut(dataset=_dataset_out(fresh), unchanged=False)

    @staticmethod
    def _store(session: Session, source: str, source_ref: str, parsed: ParseResult) -> UUID:
        import_id = repo.insert_import(
            session,
            {
                "source": source,
                "source_ref": source_ref,
                "content_sha256": parsed.content_sha256,
                "rows_read": parsed.rows_read,
                "lines_imported": len(parsed.lines),
                "rows_rejected": len(parsed.rejected),
                "party_count": len(parsed.parties),
                "invoice_count": parsed.invoice_count,
                "issue_counts": parsed.issue_counts,
                "rejected_sample": [
                    {"row": row, "reason": reason}
                    for row, reason in parsed.rejected[:REJECTED_SAMPLE]
                ],
            },
        )
        repo.insert_lines(session, import_id, parsed.lines)
        repo.insert_parties(session, import_id, parsed.parties)
        return import_id

    # ------------------------------------------------------------------ GST % per product
    def gst_rates(self, user: CurrentUser) -> GstRatesOut:
        with self._uow.transaction(user.id) as session:
            import_id, _ = self._active_id(session)
            return self._gst_rates_in(session, import_id, _gst_config(session))

    def save_gst_rates(
        self, user: CurrentUser, idem: IdempotencyKey, rates: list[GstRateIn]
    ) -> IdempotentResult:
        parsed = [(r, _gst_pct_text(r.gst_pct)) for r in rates]
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, GstRatesOut]:
                import_id, _ = self._active_id(session)
                cfg = _gst_config(session)
                starts = {p.start for p in _periods(cfg)}
                names = repo.product_names(session, import_id)
                for item, pct in parsed:
                    key = party_key(item.product_key)
                    if key not in names:
                        raise ValidationFailed(
                            f"'{item.product_key}' is not a product of the invoice data",
                            code="GST_PRODUCT_UNKNOWN",
                        )
                    if item.period_start not in starts:
                        raise ValidationFailed(
                            f"{item.period_start} is not the start of a GST period",
                            code="GST_PERIOD_UNKNOWN",
                        )
                    if pct is None:
                        repo.delete_manual_gst(session, key, item.period_start)
                    else:
                        repo.upsert_manual_gst(session, key, names[key], item.period_start, pct)
                log.info("invoice_finder_gst_rates_saved", count=len(parsed))
                return 200, self._gst_rates_in(session, import_id, cfg)

            return run_idempotent(session, idem, user.id, command)

    @staticmethod
    def _gst_rates_in(session: Session, import_id: UUID, cfg: GstConfig) -> GstRatesOut:
        rows = repo.product_periods(session, import_id)
        manual = repo.manual_gst_rows(session)
        out = []
        for r in rows:
            m = manual.get((r["product_key"], r["gst_period_start"]))
            out.append(
                GstRateRowOut(
                    product_key=r["product_key"],
                    product_name=r["product_name"],
                    period_start=r["gst_period_start"],
                    line_count=r["line_count"],
                    learned_pct=_plain(r["learned_pct"]),
                    manual_pct=_plain(m["gst_pct"]) if m else None,
                    manual_updated_at=m["updated_at"] if m else None,
                    manual_updated_by_name=m["updated_by_name"] if m else None,
                )
            )
        return GstRatesOut(periods=_periods(cfg), rates=out)
