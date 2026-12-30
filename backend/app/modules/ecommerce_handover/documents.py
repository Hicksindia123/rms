"""The printed documents of an E-Commerce date (DEC-109), as data for `app.shared.pdf`.

Titles, footer, paper and signature blocks come from the published print template of each document;
an entry that is not known yet prints as an empty box to fill in by hand.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.core.errors import Conflict
from app.modules.ecommerce_handover import repository as repo
from app.modules.ecommerce_handover.schemas import DayDetailOut, HandoverDocument, LineOut
from app.shared.branding import template_logo
from app.shared.pdf import (
    SlipColumn,
    SlipDocument,
    SlipField,
    SlipSection,
    SlipSignature,
    SlipTable,
)

TEMPLATE = {
    HandoverDocument.GOODS_LIST: "ECOM_GOODS_LIST",
    HandoverDocument.TECHNICIAN_SLIP: "ECOM_TECHNICIAN_SLIP",
    HandoverDocument.STORE_SLIP: "ECOM_STORE_SLIP",
    HandoverDocument.ADJUSTMENT_SLIP: "ECOM_ADJUSTMENT_SLIP",
}
# Who signs each block of a document, in the order of its signature blocks.
SIGNED_AT = {
    HandoverDocument.GOODS_LIST: ("ISSUED",),
    HandoverDocument.TECHNICIAN_SLIP: ("ISSUED", "CATEGORISED"),
    HandoverDocument.STORE_SLIP: ("ISSUED_TO_STORE", "STORE_RECEIVED"),
    HandoverDocument.ADJUSTMENT_SLIP: ("STORE_RECEIVED", "ADJUSTED"),
}

Cell = Callable[[LineOut], int | None]


def _n(value: int | None) -> str:
    return "" if value is None else str(value)


def _table(
    title: str,
    lines: list[LineOut],
    columns: list[tuple[str, Cell]],
    *,
    notes: Callable[[LineOut], str | None] | None = None,
    empty: str = "No items",
) -> SlipTable:
    cols = [SlipColumn("No.", 0.6, "right"), SlipColumn("Code", 1.5), SlipColumn("Item", 2.7)]
    cols += [SlipColumn(h, 1.25, "right") for h, _ in columns]
    if notes:
        cols.append(SlipColumn("Remarks", 1.5))
    rows = [
        [
            str(n),
            ln.product_code or "",
            ln.product_name,
            *(_n(cell(ln)) for _, cell in columns),
            *([notes(ln) or ""] if notes else []),
        ]
        for n, ln in enumerate(lines, start=1)
    ]
    totals = []
    for _, cell in columns:
        values = [cell(ln) for ln in lines]
        totals.append(
            "" if any(v is None for v in values) else str(sum(v for v in values if v is not None))
        )
    total_row = ["", "", "Total", *totals, *([""] if notes else [])]
    return SlipTable(
        title=title,
        columns=cols,
        rows=rows,
        total_row=total_row if rows else None,
        empty_text=empty,
    )


def _held(d: DayDetailOut) -> SlipTable:
    """DEC-111: what the Executive keeps, on the Executive's own list only."""
    return SlipTable(
        title="Kept with the E-Commerce Executive (different product, not issued)",
        columns=[
            SlipColumn("No.", 0.6, "right"),
            SlipColumn("Return No.", 1.8),
            SlipColumn("Order ID", 2.0),
            SlipColumn("Product", 2.7),
            SlipColumn("Qty", 0.8, "right"),
        ],
        rows=[
            [str(n), h.return_no, f"{h.platform_label} {h.order_id}", h.product_name, str(h.qty)]
            for n, h in enumerate(d.held, start=1)
        ],
        total_row=["", "", "", "Total", str(d.held_qty)],
    )


def _tables(d: DayDetailOut, doc: HandoverDocument) -> list[SlipTable]:
    good, damaged, vendor = (
        d.result_labels.get(k, k.title()) for k in ("GOOD", "DAMAGED", "VENDOR")
    )
    if doc is HandoverDocument.GOODS_LIST:
        platforms: list[tuple[str, Cell]] = [
            (p, lambda ln, p=p: ln.platform_qty.get(p, 0))  # type: ignore[misc]
            for p in sorted(d.platform_qty)
        ]
        items = _table(
            "Items for the Technician", d.lines, [*platforms, ("Total Qty", lambda ln: ln.qty)]
        )
        return [items, _held(d)] if d.held else [items]
    if doc is HandoverDocument.TECHNICIAN_SLIP:
        return [
            _table(
                "Items for checking",
                d.lines,
                [
                    ("Issued", lambda ln: ln.qty),
                    ("Received", lambda ln: ln.tech_received_qty),
                    (good, lambda ln: ln.good_qty),
                    (damaged, lambda ln: ln.damaged_qty),
                    (vendor, lambda ln: ln.vendor_qty),
                ],
                notes=lambda ln: ln.tech_note,
            )
        ]
    if doc is HandoverDocument.STORE_SLIP:
        kept = [ln for ln in d.lines if (ln.damaged_qty or 0) + (ln.vendor_qty or 0) > 0]
        return [
            _table(
                "Issued to the store",
                [ln for ln in d.lines if (ln.good_qty or 0) > 0],
                [
                    ("Issued", lambda ln: ln.good_qty),
                    ("Received", lambda ln: ln.store_received_qty),
                ],
                notes=lambda ln: ln.store_note,
                empty="No good pieces on this date",
            ),
            _table(
                "Not issued to the store",
                kept,
                [(damaged, lambda ln: ln.damaged_qty), (vendor, lambda ln: ln.vendor_qty)],
                empty="Every piece is issued to the store",
            ),
        ]

    def diff(ln: LineOut) -> int:
        return (ln.store_received_qty or 0) - ln.cn_qty

    return [
        _table(
            "Inventory of this date",
            [ln for ln in d.lines if ln.store_received_qty or ln.cn_qty],
            [
                ("Received in store", lambda ln: ln.store_received_qty),
                ("Credit Note Qty", lambda ln: ln.cn_qty),
                ("Add at 0 value", lambda ln: max(diff(ln), 0)),
                ("Remove", lambda ln: max(-diff(ln), 0)),
            ],
            notes=lambda ln: ln.store_note,
            empty="No piece reached the store and no Credit Note was issued",
        )
    ]


def build(session: Session, d: DayDetailOut, doc: HandoverDocument) -> SlipDocument:
    template = repo.template(session, TEMPLATE[doc])
    if template is None:
        raise Conflict(
            f"No published {TEMPLATE[doc]} print template", code="TEMPLATE_NOT_PUBLISHED"
        )
    layout = template["layout"] or {}
    tz = ZoneInfo(repo.setting_text(session, "timezone") or "Asia/Kolkata")

    def when(value: datetime | None) -> str:
        return value.astimezone(tz).strftime("%d-%m-%Y %H:%M") if value else ""

    done = {s.status: s for s in d.steps}
    day = d.entry_date.strftime("%d-%m-%Y")
    ref = d.handover_no or f"Goods of {day}"
    draft = doc is HandoverDocument.ADJUSTMENT_SLIP and d.status != "ADJUSTED"
    sections = [
        SlipSection(
            "Details",
            [
                SlipField("Goods received on", day),
                SlipField("Slip No.", d.handover_no or "Not issued yet"),
                SlipField("Orders", str(d.orders)),
                SlipField("Total quantity", str(d.qty)),
                SlipField(
                    "Marketplace", ", ".join(f"{p}: {q}" for p, q in sorted(d.platform_qty.items()))
                ),
            ],
        ),
        SlipSection(
            "Progress",
            [SlipField(s.label, f"{when(s.at)}  {s.by_name or ''}".strip()) for s in d.steps]
            or [SlipField("Status", d.status_label)],
        ),
    ]
    signatures = [
        SlipSignature(
            label=str(block.get("label", "")),
            role=str(block.get("role", "")),
            name=done[step].by_name if step in done else None,
        )
        for block, step in zip(layout.get("signature_blocks", []), SIGNED_AT[doc], strict=False)
    ]
    return SlipDocument(
        title=str(layout.get("header_title") or template["name"]),
        subtitle=str(layout.get("header_subtitle") or template["name"]),
        document_ref=ref,
        document_date=day,
        sections=sections,
        tables=_tables(d, doc),
        signatures=signatures,
        footer_text=str(layout.get("footer_text") or ""),
        stamp=(
            f"PROVISIONAL: {d.unanswered} return(s) not answered, {d.cn_open} Credit Note(s) open. "
            "Accounts has not adjusted this date yet."
            if draft
            else (f"Accounts note: {d.adjust_note}" if d.adjust_note else None)
        )
        if doc is HandoverDocument.ADJUSTMENT_SLIP
        else None,
        paper_size=str(layout.get("paper_size") or "A4"),
        orientation=str(layout.get("orientation") or "portrait"),
        logo=template_logo(session, layout),
    )
