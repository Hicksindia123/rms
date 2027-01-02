"""Documents of the online returns.

Thermal slips (DEC-122): one slip per category of a date.

Good, Damaged / Wastage, Different / Wrong. Black on white, paper as wide as the setting
`ecommerce_slip_width_mm` and as long as the list. Title and footer come from the published print
template ECOM_CARTON_SLIP.

Handover sheet (DEC-125): A4, one per issue from Packaging to the Main Store, signed on paper by
both. Texts and signature boxes come from the published print template ECOM_STORE_SLIP.
"""

from __future__ import annotations

import io
from collections.abc import Callable
from datetime import date, datetime
from typing import Any

from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas

from app.shared.pdf import (
    SlipColumn,
    SlipDocument,
    SlipField,
    SlipSection,
    SlipSignature,
    SlipTable,
    render_slip_pdf,
)

Row = dict[str, Any]
REGULAR, BOLD = "Helvetica", "Helvetica-Bold"
MARGIN = 4 * mm


def _text(value: object) -> str:
    """The built-in fonts know Latin-1 only; other signs print as '?', never as a broken page."""
    return str(value or "").encode("latin-1", "replace").decode("latin-1")


class _Tape:
    """Collects the slip from top to bottom; the length of the paper is known at the end."""

    def __init__(self, width: float) -> None:
        self.width = width
        self.right = width - MARGIN
        self.room = width - 2 * MARGIN
        self.y = 5 * mm
        self._ops: list[Callable[[Canvas, float], None]] = []

    def text(self, value: object, size: float, font: str = BOLD, *, center: bool = False) -> None:
        for line in simpleSplit(_text(value), font, size, self.room):
            self.y += size * 1.2
            x = self.width / 2 if center else MARGIN
            self._put(line, x, font, size, "drawCentredString" if center else "drawString")

    def pair(self, left: object, right: object, size: float, font: str = BOLD) -> None:
        """Wrapped text on the left, one number on the right of its first line."""
        value = _text(right)
        room = self.room - stringWidth(value, BOLD, size) - 3 * mm
        for n, line in enumerate(simpleSplit(_text(left), font, size, room) or [""]):
            self.y += size * 1.2
            self._put(line, MARGIN, font, size, "drawString")
            if n == 0:
                self._put(value, self.right, BOLD, size, "drawRightString")

    def rule(self, weight: float = 0.8) -> None:
        self.y += 1.8 * mm
        y = self.y

        def draw(c: Canvas, top: float) -> None:
            c.setLineWidth(weight)
            c.line(MARGIN, top - y, self.right, top - y)

        self._ops.append(draw)
        self.y += 0.8 * mm

    def space(self, height: float) -> None:
        self.y += height

    def _put(self, value: str, x: float, font: str, size: float, how: str) -> None:
        y = self.y

        def draw(c: Canvas, top: float) -> None:
            c.setFont(font, size)
            getattr(c, how)(x, top - y, value)

        self._ops.append(draw)

    def page(self, c: Canvas) -> None:
        height = max(self.y + 6 * mm, self.width + 1)  # never wider than long: no printer turns it
        c.setPageSize((self.width, height))
        for op in self._ops:
            op(c, height)
        c.showPage()


def _slip(t: _Tape, layout: Row, day: date, slip: Row) -> None:
    t.text(layout.get("header_title"), 9, center=True)
    t.text(layout.get("header_subtitle") or "Online Returns", 9, REGULAR, center=True)
    t.rule(1.4)
    t.text(_text(slip["label"]).upper(), 19, center=True)
    t.rule(1.4)
    t.pair("Returns received on", f"{day:%d-%m-%Y}", 10, REGULAR)
    t.pair("Slip no.", slip["slip_no"], 10, REGULAR)
    if slip["copy_no"] > 1:
        t.text(f"REPRINT - COPY {slip['copy_no']}", 10)
    t.space(1 * mm)
    t.pair("TOTAL PIECES", slip["qty"], 17)
    t.rule()
    t.pair("PRODUCT", "QTY", 8, REGULAR)
    for line in slip["lines"]:
        t.space(1.2 * mm)
        t.pair(line["product_name"], line["qty"], 10.5)
        if line["product_code"]:
            t.text(line["product_code"], 8, REGULAR)
        if line["note"]:
            t.text(line["note"], 9)
        for found in line["found"]:
            t.text(f"Found: {found}", 8.5, REGULAR)
        for instead in line["instead"]:  # DEC-124
            t.text(f"Received instead of: {instead}", 8.5, REGULAR)
        if line["returns"]:  # not on the Good slip: the returns are listed in RMS
            t.text("GS: " + ", ".join(line["returns"]), 8.5, REGULAR)
    t.rule()
    t.pair("Returns (GS)", slip["returns"], 10, REGULAR)
    for who in ("Handed over by", "Received by"):
        t.space(9 * mm)
        t.rule(0.6)
        t.text(f"{who} (name, sign, date)", 8, REGULAR)
    t.space(2 * mm)
    t.text(layout.get("footer_text"), 8, REGULAR, center=True)


def category_slips(*, template: Row | None, day: date, slips: list[Row], width_mm: int) -> bytes:
    layout: Row = (template or {}).get("layout") or {}
    buf = io.BytesIO()
    c = Canvas(buf, lang="en-IN")
    c.setTitle(f"Online returns slips {day:%d-%m-%Y}")
    c.setAuthor(_text(layout.get("header_title")))
    for slip in slips:
        tape = _Tape(width_mm * mm)
        _slip(tape, layout, day, slip)
        tape.page(c)
    c.save()
    return buf.getvalue()


def store_handover(
    *, template: Row | None, logo: bytes | None, head: Row, lines: list[Row], printed_at: datetime
) -> bytes:
    """DEC-125. `head` holds local times. One row per product: the store counts a product once.

    Before the receipt in RMS the received quantity is an empty box to write in; afterwards the
    sheet shows what the Main Store counted.
    """
    layout: Row = (template or {}).get("layout") or {}
    titles = {x.get("id"): str(x.get("title") or "") for x in layout.get("sections") or []}
    done: datetime | None = head["received_at"]
    products: dict[str, Row] = {}
    for x in lines:
        p = products.setdefault(
            x["product_code"],
            {"name": x["product_name"], "qty": 0, "received": 0, "notes": []},
        )
        p["qty"] += x["qty"]
        p["received"] += x["received_qty"] or 0
        if x["note"] and x["note"] not in p["notes"]:
            p["notes"].append(x["note"])
    total = sum(p["qty"] for p in products.values())
    received = str(sum(p["received"] for p in products.values())) if done else ""
    blocks = layout.get("signature_blocks") or []
    names = (head["created_by_name"], head["received_by_name"])
    return render_slip_pdf(
        SlipDocument(
            title=str(layout.get("header_title") or ""),
            subtitle=str(layout.get("header_subtitle") or (template or {}).get("name") or ""),
            document_ref=head["transfer_no"],
            document_date=f"{head['created_at']:%d-%m-%Y}",
            sections=[
                SlipSection(
                    titles.get("header", ""),
                    [
                        SlipField("Online returns of", f"{head['entry_date']:%d-%m-%Y}"),
                        SlipField("Issued on", f"{head['created_at']:%d-%m-%Y %H:%M}"),
                        SlipField("Issued by", head["created_by_name"] or ""),
                    ],
                ),
                SlipSection(
                    "Total",
                    [
                        SlipField("Products", str(len(products))),
                        SlipField("Pieces issued", str(total)),
                        *(
                            [SlipField("Received in RMS", f"{received} pc, {done:%d-%m-%Y %H:%M}")]
                            if done
                            else []
                        ),
                    ],
                ),
            ],
            tables=[
                SlipTable(
                    title=titles.get("items", ""),
                    columns=[
                        SlipColumn("No.", 0.45, "right"),
                        SlipColumn("Code", 1.3),
                        SlipColumn("Product", 3.1),
                        SlipColumn("Issued Qty", 0.8, "right"),
                        SlipColumn("Received Qty", 0.9, "right"),
                        SlipColumn("Remarks", 1.7),
                    ],
                    rows=[
                        [
                            str(n),
                            code,
                            p["name"],
                            str(p["qty"]),
                            str(p["received"]) if done else "",
                            "; ".join(p["notes"]),
                        ]
                        for n, (code, p) in enumerate(products.items(), start=1)
                    ],
                    total_row=["", "", "Total", str(total), received, ""],
                )
            ],
            signatures=[
                SlipSignature(str(b.get("label") or ""), str(b.get("role") or ""), name)
                for b, name in zip(blocks, names, strict=False)
            ],
            signatures_title=titles.get("signatures", ""),
            footer_text=str(layout.get("footer_text") or ""),
            generated_text=f"Printed {printed_at:%d-%m-%Y %H:%M}",
            paper_size=str(layout.get("paper_size") or "A4"),
            orientation=str(layout.get("orientation") or "portrait"),
            logo=logo,
        )
    )
