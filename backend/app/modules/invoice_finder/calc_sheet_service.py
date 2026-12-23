"""DEC-97 (user request + answers 2026-12-23): Calculation Sheet + Credit Note from the Party
Invoice Finder.

Accounts tick invoice lines with a credit-note qty and generate a Calculation Sheet: the SERVER
recomputes every amount from the active invoice data (the browser's figures are never trusted):
taxable = qty x net rate (Rate less the line discount, DEC-93 (a)), rounded half-up to the paisa
per line; GST = taxable x the line's GST % (Accounts' rate wins over the learned one), rounded the
same way; lines without a GST % carry no GST and are counted. The screen does the same arithmetic
(frontend money.ts), so the sheet equals what Accounts saw.

"Issue CN" (one click): CN No. (unique, case-insensitive), CN Date (not after today) and the value,
pre-filled with the sheet's TAXABLE total (user answer); another value needs a reason (user
answer). The DB copies the sheet value from the sheet and refuses a changed value without a reason
(trigger invoice_finder_credit_notes_guard); the Admin Panel lists the credit notes, modified ones
first-class (sheet value, CN value, difference, reason, who, when). Standalone: no goods slip.
Sheets and credit notes are insert-only. Commands run in one transaction with an Idempotency-Key.
"""

from __future__ import annotations

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.invoice_finder import repository as repo
from app.modules.invoice_finder.csv_import import party_key
from app.modules.invoice_finder.schemas import (
    CalcSheetCreate,
    CalcSheetLineOut,
    CalcSheetListOut,
    CalcSheetOut,
    CreditNoteCreate,
    CreditNoteListOut,
    CreditNoteOut,
)
from app.shared.branding import template_logo
from app.shared.pdf import (
    SlipColumn,
    SlipDocument,
    SlipField,
    SlipSection,
    SlipSignature,
    SlipTable,
    render_slip_pdf,
)

log = structlog.get_logger(__name__)

TEMPLATE_CODE = "INVOICE_CALC_SHEET"
PAISA = Decimal("0.01")
RATE_PLACES = Decimal("0.0000001")
MAX_CN_VALUE = Decimal("999999999999.99")
PARTY_SHEETS_LIMIT = 50


def _plain(value: Any) -> str | None:
    """A Decimal as plain text without exponent / trailing zeros beyond its scale."""
    if value is None:
        return None
    d = Decimal(str(value))
    text = format(d, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text


def _money(value: Any) -> str:
    return format(Decimal(str(value)).quantize(PAISA), "f")


def calc_line(
    qty: int, rate: Decimal, discount: Decimal | None, gst_pct: Decimal | None
) -> dict[str, Decimal | None]:
    """DEC-93 / DEC-97 arithmetic (same as frontend money.ts): exact, rounded half-up once."""
    with localcontext() as ctx:
        ctx.prec = 60
        factor = (Decimal(100) - (discount or Decimal(0))) / Decimal(100)
        net = rate * factor
        taxable = (Decimal(qty) * net).quantize(PAISA, rounding=ROUND_HALF_UP)
        gst = (
            (taxable * gst_pct / Decimal(100)).quantize(PAISA, rounding=ROUND_HALF_UP)
            if gst_pct is not None
            else None
        )
        return {
            "net_rate": net.quantize(RATE_PLACES, rounding=ROUND_HALF_UP),
            "taxable": taxable,
            "gst": gst,
            "total": taxable + (gst or Decimal(0)),
        }


def _line_out(r: dict[str, Any]) -> CalcSheetLineOut:
    return CalcSheetLineOut(
        line_no=r["line_no"],
        line_key=r["line_key"],
        bill_no=r["bill_no"],
        bill_date=r["bill_date"],
        product_name=r["product_name"],
        invoice_qty=_plain(r["invoice_qty"]) or "0",
        cn_qty=r["cn_qty"],
        rate=_plain(r["rate"]) or "0",
        discount_pct=_plain(r["discount_pct"]),
        net_rate=_plain(r["net_rate"]) or "0",
        taxable_amount=_money(r["taxable_amount"]),
        gst_pct=_plain(r["gst_pct"]),
        gst_basis=r["gst_basis"],
        gst_amount=_money(r["gst_amount"]) if r["gst_amount"] is not None else None,
        total_amount=_money(r["total_amount"]),
        qty_above_invoice=bool(r["qty_above_invoice"]),
    )


def _cn_out(r: dict[str, Any]) -> CreditNoteOut:
    return CreditNoteOut(
        id=str(r["id"]),
        sheet_id=str(r["sheet_id"]),
        sheet_no=r["sheet_no"],
        party_name=r["party_name"],
        cn_no=r["cn_no"],
        cn_date=r["cn_date"],
        sheet_value=_money(r["sheet_value"]),
        cn_value=_money(r["cn_value"]),
        is_value_modified=bool(r["is_value_modified"]),
        value_difference=_money(r["value_difference"]),
        override_reason=r["override_reason"],
        created_at=r["created_at"],
        created_by_name=r["created_by_name"],
    )


def _sheet_out(
    r: dict[str, Any], lines: list[dict[str, Any]], cn: dict[str, Any] | None
) -> CalcSheetOut:
    return CalcSheetOut(
        id=str(r["id"]),
        sheet_no=r["sheet_no"],
        party_key=r["party_key"],
        party_name=r["party_name"],
        line_count=r["line_count"],
        total_qty=r["total_qty"],
        taxable_amount=_money(r["taxable_amount"]),
        gst_amount=_money(r["gst_amount"]),
        total_amount=_money(r["total_amount"]),
        gst_missing_lines=r["gst_missing_lines"],
        remarks=r["remarks"],
        created_at=r["created_at"],
        created_by_name=r["created_by_name"],
        dataset_imported_at=r["dataset_imported_at"],
        lines=[_line_out(ln) for ln in lines],
        credit_note=_cn_out(cn) if cn else None,
    )


def _cn_value(text: str) -> Decimal:
    try:
        value = Decimal(text.strip().replace(",", ""))
    except InvalidOperation as exc:
        raise ValidationFailed(
            f"CN value '{text}' is not a number", code="CN_VALUE_INVALID"
        ) from exc
    if (
        not value.is_finite()
        or value <= 0
        or value > MAX_CN_VALUE
        or value != value.quantize(PAISA)
    ):
        raise ValidationFailed(
            f"CN value '{text}' must be above 0 with at most 2 decimals",
            code="CN_VALUE_INVALID",
        )
    return value


def _inr(value: Any) -> str:
    """Rs with Indian digit grouping: 218050.5 -> 'Rs 2,18,050.50' (PDF text)."""
    d = Decimal(str(value)).quantize(PAISA)
    sign = "-" if d < 0 else ""
    whole, frac = format(abs(d), "f").split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups: list[str] = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join([*groups, tail])
    return f"{sign}Rs {whole}.{frac}"


class CalcSheetService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ------------------------------------------------------------------ reads
    def party_sheets(self, user: CurrentUser, key: str) -> CalcSheetListOut:
        norm = party_key(key)
        if not norm:
            raise ValidationFailed("Choose a party", code="PARTY_REQUIRED")
        with self._uow.transaction(user.id) as session:
            rows = repo.party_sheets(session, norm, PARTY_SHEETS_LIMIT)
            cns = repo.credit_notes_of_sheets(session, [r["id"] for r in rows])
            return CalcSheetListOut(sheets=[_sheet_out(r, [], cns.get(r["id"])) for r in rows])

    def get(self, user: CurrentUser, sheet_id: UUID) -> CalcSheetOut:
        with self._uow.transaction(user.id) as session:
            return self._view(session, sheet_id)

    def _view(self, session: Session, sheet_id: UUID) -> CalcSheetOut:
        row = repo.get_sheet(session, sheet_id)
        if row is None:
            raise NotFound("Calculation sheet not found", code="SHEET_NOT_FOUND")
        cn = repo.credit_notes_of_sheets(session, [sheet_id]).get(sheet_id)
        return _sheet_out(row, repo.sheet_lines(session, sheet_id), cn)

    def credit_notes(self, user: CurrentUser, modified_only: bool, limit: int) -> CreditNoteListOut:
        with self._uow.transaction(user.id) as session:
            rows = repo.list_credit_notes(session, modified_only, limit)
            return CreditNoteListOut(
                credit_notes=[_cn_out(r) for r in rows],
                modified_count=repo.modified_count(session),
            )

    # ------------------------------------------------------------------ generate
    def create(
        self, user: CurrentUser, payload: CalcSheetCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        norm = party_key(payload.party_key)
        if not norm:
            raise ValidationFailed("Choose a party", code="PARTY_REQUIRED")
        keys = [ln.line_key for ln in payload.lines]
        if len(set(keys)) != len(keys):
            raise ValidationFailed("An invoice line is selected twice", code="DUPLICATE_LINE")
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (201, self._create(session, norm, payload).model_dump(mode="json")),
            )

    def _create(self, session: Session, norm: str, payload: CalcSheetCreate) -> CalcSheetOut:
        active = repo.active_import(session)
        if active is None:
            raise NotFound("No invoice data has been imported yet", code="INVOICE_DATA_NOT_LOADED")
        import_id = UUID(str(active["id"]))
        party = repo.get_party(session, import_id, norm)
        if party is None:
            raise NotFound("This party is not in the invoice data", code="PARTY_NOT_FOUND")
        found = repo.lines_by_keys(session, import_id, norm, [ln.line_key for ln in payload.lines])
        missing = [ln.line_key for ln in payload.lines if ln.line_key not in found]
        if missing:
            raise Conflict(
                f"{len(missing)} selected line(s) are no longer in this party's invoice data "
                "(the data was refreshed); select them again",
                code="LINE_NOT_IN_DATA",
                details={"line_keys": missing},
            )
        manual = repo.manual_gst_rates(session, sorted({r["product_key"] for r in found.values()}))
        lines: list[dict[str, Any]] = []
        for i, sel in enumerate(payload.lines, start=1):
            src = found[sel.line_key]
            rate = src["rate"]
            if rate is None or Decimal(str(rate)) <= 0 or "RATE_ZERO" in (src["flags"] or []):
                raise ValidationFailed(
                    f"Bill {src['bill_no']} {src['product_name']} has no rate; it cannot go on a "
                    "calculation sheet",
                    code="RATE_MISSING",
                    details={"line_key": sel.line_key},
                )
            discount = (
                Decimal(str(src["discount_pct"])) if src["discount_pct"] is not None else None
            )
            mkey = (src["product_key"], src["gst_period_start"])
            if mkey in manual:
                gst_pct: Decimal | None = manual[mkey]
                basis: str | None = "MANUAL"
            else:
                gst_pct = Decimal(str(src["gst_pct"])) if src["gst_pct"] is not None else None
                basis = src["gst_basis"] if gst_pct is not None else None
            calc = calc_line(sel.cn_qty, Decimal(str(rate)), discount, gst_pct)
            lines.append(
                {
                    "line_no": i,
                    "line_key": sel.line_key,
                    "bill_no": src["bill_no"],
                    "bill_date": src["bill_date"],
                    "product_name": src["product_name"],
                    "invoice_qty": src["quantity"],
                    "cn_qty": sel.cn_qty,
                    "rate": rate,
                    "discount_pct": discount,
                    "net_rate": calc["net_rate"],
                    "taxable_amount": calc["taxable"],
                    "gst_pct": gst_pct,
                    "gst_basis": basis,
                    "gst_amount": calc["gst"],
                    "total_amount": calc["total"],
                    "qty_above_invoice": Decimal(sel.cn_qty) > Decimal(str(src["quantity"])),
                }
            )
        taxable = sum((ln["taxable_amount"] for ln in lines), Decimal(0))
        if taxable <= 0:
            raise ValidationFailed("The selected lines add up to nothing", code="SHEET_VALUE_ZERO")
        gst = sum((ln["gst_amount"] or Decimal(0) for ln in lines), Decimal(0))
        sheet_no = repo.next_sheet_no(session)
        sheet_id = repo.insert_sheet(
            session,
            {
                "sheet_no": sheet_no,
                "party_key": norm,
                "party_name": party["party_name"],
                "import_id": import_id,
                "line_count": len(lines),
                "total_qty": sum(ln["cn_qty"] for ln in lines),
                "taxable_amount": taxable,
                "gst_amount": gst,
                "total_amount": taxable + gst,
                "gst_missing_lines": sum(1 for ln in lines if ln["gst_pct"] is None),
                "remarks": (payload.remarks or "").strip() or None,
            },
        )
        repo.insert_sheet_lines(session, sheet_id, lines)
        log.info(
            "invoice_calc_sheet_created",
            sheet_no=sheet_no,
            party_key=norm,
            lines=len(lines),
            taxable=str(taxable),
        )
        return self._view(session, sheet_id)

    # ------------------------------------------------------------------ credit note
    def issue_credit_note(
        self, user: CurrentUser, sheet_id: UUID, payload: CreditNoteCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        cn_no = " ".join(payload.cn_no.split())
        value = _cn_value(payload.cn_value)
        reason = (payload.reason or "").strip() or None
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, dict[str, Any]]:
                if not repo.lock_sheet(session, sheet_id):
                    raise NotFound("Calculation sheet not found", code="SHEET_NOT_FOUND")
                sheet = repo.get_sheet(session, sheet_id)
                if sheet is None:  # pragma: no cover - locked just above
                    raise NotFound("Calculation sheet not found", code="SHEET_NOT_FOUND")
                if repo.credit_notes_of_sheets(session, [sheet_id]):
                    raise Conflict(
                        f"A credit note was already issued for {sheet['sheet_no']}",
                        code="CN_ALREADY_ISSUED",
                    )
                if payload.cn_date > repo.business_today(session):
                    raise ValidationFailed(
                        "The CN date cannot be in the future", code="CN_DATE_IN_FUTURE"
                    )
                if repo.cn_no_exists(session, cn_no):
                    raise Conflict(f"CN No. {cn_no} is already used", code="DUPLICATE_CN_NO")
                sheet_value = Decimal(str(sheet["taxable_amount"])).quantize(PAISA)
                if value != sheet_value and (reason is None or len(reason) < 3):
                    raise ValidationFailed(
                        f"The CN value differs from the sheet value {_inr(sheet_value)}; give a "
                        "reason (at least 3 characters)",
                        code="CN_VALUE_REASON_REQUIRED",
                        details={"sheet_value": _money(sheet_value)},
                    )
                repo.insert_credit_note(
                    session,
                    {
                        "sheet_id": sheet_id,
                        "cn_no": cn_no,
                        "cn_date": payload.cn_date,
                        "sheet_value": sheet_value,
                        "cn_value": value,
                        "override_reason": reason if value != sheet_value else None,
                    },
                )
                log.info(
                    "invoice_finder_credit_note_issued",
                    sheet_no=sheet["sheet_no"],
                    cn_no=cn_no,
                    modified=value != sheet_value,
                )
                return 201, self._view(session, sheet_id).model_dump(mode="json")

            return run_idempotent(session, idem, user.id, command)

    # ------------------------------------------------------------------ PDF
    def pdf(self, user: CurrentUser, sheet_id: UUID) -> tuple[bytes, str]:
        with self._uow.transaction(user.id) as session:
            sheet = self._view(session, sheet_id)
            template = repo.published_template(session, TEMPLATE_CODE)
            if template is None:
                raise Conflict(
                    "The print template of the calculation sheet is not published",
                    code="TEMPLATE_NOT_PUBLISHED",
                    details={"template": TEMPLATE_CODE},
                )
            layout = template["layout"] if isinstance(template["layout"], dict) else {}
            tz_name = repo.get_setting(session, "timezone")
            try:
                tz = ZoneInfo(str(tz_name)) if tz_name else ZoneInfo("Asia/Kolkata")
            except ZoneInfoNotFoundError:
                log.error("timezone_setting_invalid", value=tz_name)
                tz = ZoneInfo("Asia/Kolkata")
            doc = self._document(session, sheet, template, layout, tz)
        name = f"{sheet.sheet_no.replace('/', '-')}.pdf"
        return render_slip_pdf(doc), name

    def _document(
        self,
        session: Session,
        s: CalcSheetOut,
        template: dict[str, Any],
        layout: dict[str, Any],
        tz: ZoneInfo,
    ) -> SlipDocument:
        titles = {
            str(sec.get("id")): str(sec.get("title") or "")
            for sec in layout.get("sections", [])
            if isinstance(sec, dict)
        }

        def title(section_id: str, fallback: str) -> str:
            return titles.get(section_id) or fallback

        created = s.created_at.astimezone(tz).strftime("%d-%m-%Y %H:%M")
        sections = [
            SlipSection(
                title("sheet", "Calculation Sheet"),
                [
                    SlipField("Sheet No.", s.sheet_no),
                    SlipField("Party", s.party_name),
                    SlipField("Prepared", f"{created} by {s.created_by_name or '-'}"),
                    SlipField(
                        "Invoice data of",
                        s.dataset_imported_at.astimezone(tz).strftime("%d-%m-%Y %H:%M"),
                    ),
                    *([SlipField("Remarks", s.remarks)] if s.remarks else []),
                ],
            )
        ]
        if s.credit_note:
            cn = s.credit_note
            fields = [
                SlipField("CN No.", cn.cn_no),
                SlipField("CN Date", cn.cn_date.strftime("%d-%m-%Y")),
                SlipField("CN Value", _inr(cn.cn_value)),
            ]
            if cn.is_value_modified:
                fields += [
                    SlipField("Sheet Value", _inr(cn.sheet_value)),
                    SlipField(
                        "Changed by Accounts", f"{_inr(cn.value_difference)}: {cn.override_reason}"
                    ),
                ]
            sections.append(SlipSection(title("credit_note", "Credit Note"), fields))
        rows = [
            [
                str(ln.line_no),
                ln.product_name,
                f"{ln.bill_no}\n{ln.bill_date.strftime('%d-%m-%Y')}",
                str(ln.cn_qty) + (" *" if ln.qty_above_invoice else ""),
                _inr(ln.rate)
                if Decimal(ln.rate) == Decimal(ln.rate).quantize(PAISA)
                else f"Rs {ln.rate}",
                f"{ln.discount_pct}%" if ln.discount_pct else "",
                f"Rs {Decimal(ln.net_rate).quantize(PAISA)}",
                _inr(ln.taxable_amount),
                f"{ln.gst_pct}%" if ln.gst_pct is not None else "-",
                _inr(ln.gst_amount) if ln.gst_amount is not None else "-",
                _inr(ln.total_amount),
            ]
            for ln in s.lines
        ]
        table = SlipTable(
            title=title("items", "Items"),
            columns=[
                SlipColumn("#", 0.35, "right"),
                SlipColumn("Item", 2.6),
                SlipColumn("Bill No. / Date", 1.3),
                SlipColumn("Qty", 0.55, "right"),
                SlipColumn("Rate", 0.9, "right"),
                SlipColumn("Disc.", 0.55, "right"),
                SlipColumn("Net Rate", 0.9, "right"),
                SlipColumn("Amount", 1.1, "right"),
                SlipColumn("GST %", 0.55, "right"),
                SlipColumn("GST", 0.95, "right"),
                SlipColumn("Total", 1.1, "right"),
            ],
            rows=rows,
            total_row=[
                "",
                "Grand Total",
                "",
                str(s.total_qty),
                "",
                "",
                "",
                _inr(s.taxable_amount),
                "",
                _inr(s.gst_amount),
                _inr(s.total_amount),
            ],
        )
        notes = []
        if any(ln.qty_above_invoice for ln in s.lines):
            notes.append("* CN qty above the invoice qty.")
        if s.gst_missing_lines:
            notes.append(f"{s.gst_missing_lines} line(s) without a GST % carry no GST.")
        footer = " ".join([str(layout.get("footer_text") or ""), *notes]).strip()
        signatures = [
            SlipSignature(
                label=str(block.get("label", "")),
                role=str(block.get("role", "")),
                name=s.created_by_name if i == 0 else None,
            )
            for i, block in enumerate(layout.get("signature_blocks", []))
            if isinstance(block, dict)
        ]
        printed = datetime.now(tz).strftime("%d-%m-%Y %H:%M")
        return SlipDocument(
            title=str(layout.get("header_title") or template.get("name") or ""),
            subtitle=str(layout.get("header_subtitle") or template.get("name") or ""),
            document_ref=f"{s.sheet_no} · {s.party_name}",
            sections=sections,
            tables=[table],
            signatures=signatures,
            footer_text=footer,
            generated_text=f"Printed {printed}",
            brand_color=str(repo.get_setting(session, "branding_primary_color") or ""),
            paper_size=str(layout.get("paper_size") or "A4"),
            orientation=str(layout.get("orientation") or "landscape"),
            logo=template_logo(session, layout),
        )
