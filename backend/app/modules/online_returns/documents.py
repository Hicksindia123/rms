"""A5 carton slips (DEC-121): one page per carton, black on white, readable from a distance.

Titles and footer come from the published print template ECOM_CARTON_SLIP. A slip with more
returns than fit goes on on a further A5 page with the same slip number.
"""

from __future__ import annotations

import io
from datetime import date
from typing import Any
from uuid import UUID

from reportlab.lib.pagesizes import A5
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas

Row = dict[str, Any]
W, H = A5
LEFT, RIGHT = 9 * mm, W - 9 * mm
WIDTH = RIGHT - LEFT
REGULAR, BOLD = "Helvetica", "Helvetica-Bold"
LINE = 5.2 * mm


def _text(value: object) -> str:
    """The built-in fonts know Latin-1 only; other signs print as '?', never as a broken page."""
    return str(value or "").encode("latin-1", "replace").decode("latin-1")


def _fit(value: str, font: str, size: float, width: float, smallest: float = 8) -> float:
    while size > smallest and stringWidth(value, font, size) > width:
        size -= 0.5
    return size


def _label(c: Canvas, x: float, y: float, value: str) -> None:
    c.setFont(REGULAR, 8)
    c.drawString(x, y, _text(value).upper())


def _head(c: Canvas, layout: Row, slip: Row, page: str) -> float:
    c.setFont(BOLD, 10)
    c.drawString(LEFT, H - 13 * mm, _text(layout.get("header_title")))
    c.setFont(REGULAR, 9)
    c.drawRightString(RIGHT, H - 13 * mm, page)
    c.setFont(BOLD, 17)
    c.drawString(LEFT, H - 21.5 * mm, _text(layout.get("header_subtitle") or "Carton Slip"))
    no = _text(slip["slip_no"])
    c.setFont(BOLD, _fit(no, BOLD, 17, WIDTH * 0.6))
    c.drawRightString(RIGHT, H - 21.5 * mm, no)
    c.setLineWidth(1.6)
    c.line(LEFT, H - 25 * mm, RIGHT, H - 25 * mm)
    return float(H - 25 * mm)


def _facts(c: Canvas, y: float, slip: Row, day: date, quality: str) -> float:
    _label(c, LEFT, y - 6 * mm, "Date received")
    _label(c, LEFT + WIDTH * 0.42, y - 6 * mm, "Carton")
    c.setFont(BOLD, 13)
    c.drawString(LEFT, y - 11.5 * mm, f"{day:%d-%m-%Y}")
    c.drawString(
        LEFT + WIDTH * 0.42, y - 11.5 * mm, f"{slip['carton_no']} of {slip['carton_count']}"
    )
    if slip["prints"]:
        c.setFont(BOLD, 10)
        c.drawRightString(RIGHT, y - 11.5 * mm, f"REPRINT {slip['prints'] + 1}")
    y -= 19 * mm
    _label(c, LEFT, y, "Product")
    lines = simpleSplit(_text(slip["product_name"]), BOLD, 15, WIDTH)
    if len(lines) > 3:
        lines = [*lines[:2], lines[2][:-3] + "..."]
    c.setFont(BOLD, 15)
    for ln in lines:
        y -= 6.2 * mm
        c.drawString(LEFT, y, ln)
    y -= 5.5 * mm
    c.setFont(REGULAR, 11)
    code = _text(slip["product_code"]) or "not in our product list"
    c.drawString(LEFT, y, f"Code / SKU: {code}")
    y -= 5 * mm
    box = 22 * mm
    c.setLineWidth(1.6)
    c.rect(LEFT, y - box, WIDTH, box)
    split = LEFT + WIDTH * 0.36
    c.line(split, y - box, split, y)
    _label(c, LEFT + 3 * mm, y - 5 * mm, "Quantity")
    _label(c, split + 3 * mm, y - 5 * mm, "Item quality")
    c.setFont(BOLD, 34)
    c.drawString(LEFT + 3 * mm, y - 18 * mm, str(slip["qty"]))
    name = _text(quality).upper()
    room = RIGHT - split - 6 * mm
    c.setFont(BOLD, _fit(name, BOLD, 24, room))
    c.drawString(split + 3 * mm, y - 16.5 * mm, name)
    return float(y - box)


def carton_slips(
    *,
    template: Row | None,
    day: date,
    slips: list[Row],
    items: dict[UUID, list[Row]],
    labels: dict[str, str],
) -> bytes:
    layout: Row = (template or {}).get("layout") or {}
    footer = _text(layout.get("footer_text"))
    buf = io.BytesIO()
    c = Canvas(buf, pagesize=A5, lang="en-IN")
    c.setTitle(f"Carton slips {day:%d-%m-%Y}")
    c.setAuthor(_text(layout.get("header_title")))
    for slip in slips:
        # Every return of the carton, with what was found when another item came back.
        rows: list[tuple[str, str, list[str]]] = []
        for i in items[slip["id"]]:
            found = _text(i["found_desc"])
            note = simpleSplit(f"Found: {found}", REGULAR, 9, WIDTH - 4 * mm) if found else []
            rows.append((_text(i["return_no"]), str(i["qty"]), note))
        pages: list[list[tuple[str, str, list[str]]]] = [[]]
        y = _facts_height(slip)
        for row in rows:
            need = LINE * (1 + 0.85 * len(row[2]))
            if y - need < 16 * mm and pages[-1]:
                pages.append([])
                y = H - 25 * mm - 12 * mm
            pages[-1].append(row)
            y -= need
        for n, part in enumerate(pages, start=1):
            top = _head(c, layout, slip, f"Page {n} of {len(pages)}" if len(pages) > 1 else "")
            if n == 1:
                top = _facts(c, top, slip, day, labels.get(slip["quality_code"], ""))
            top -= 6.5 * mm
            _label(c, LEFT, top, f"Return (GS) no. - {len(rows)} return(s)")
            c.setFont(REGULAR, 8)
            c.drawRightString(RIGHT, top, "PIECES")
            c.setLineWidth(0.6)
            c.line(LEFT, top - 1.5 * mm, RIGHT, top - 1.5 * mm)
            y = top - 1.5 * mm
            for no, qty, note in part:
                y -= LINE
                c.setFont(BOLD, 11)
                c.drawString(LEFT, y, no)
                c.drawRightString(RIGHT, y, qty)
                c.setFont(REGULAR, 9)
                for ln in note:
                    y -= LINE * 0.85
                    c.drawString(LEFT + 4 * mm, y, ln)
            c.setLineWidth(0.6)
            c.line(LEFT, 11 * mm, RIGHT, 11 * mm)
            c.setFont(REGULAR, _fit(footer, REGULAR, 9, WIDTH, 6))
            c.drawString(LEFT, 7 * mm, footer)
            c.showPage()
    c.save()
    return buf.getvalue()


def _facts_height(slip: Row) -> float:
    """Where the list of returns starts on the first page (same steps as `_facts`)."""
    names = min(len(simpleSplit(_text(slip["product_name"]), BOLD, 15, WIDTH)), 3)
    return float(H - 25 * mm - 19 * mm - names * 6.2 * mm - 10.5 * mm - 22 * mm - 8 * mm)
