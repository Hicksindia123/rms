"""QR label sheets, vendor CSV and the pack-size Excel template (DEC-83).

Layout only: the owning service passes plain data (codes, serials, product, URLs); nothing here
decides business values. Sheets are A4 (user decision pending on sticker sizes; docs/DECISIONS.md):
  * unit labels   : 5 x 12 per page, 40 x 24 mm, QR left (22 mm incl. 2-module quiet zone, 1 mm
                    white margin), serial and product right;
  * carton labels : 2 per page (top / bottom half), large QR, product, serial, unit range, batch.
Print at 100 % ("Actual size"), never "Fit to page": the module size is set for that.
"""

from __future__ import annotations

import csv
import io
import itertools
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import FILL_NON_ZERO, Canvas

PAGE_W, PAGE_H = A4


@dataclass(frozen=True, slots=True)
class UnitLabel:
    url: str
    serial: str
    product: str


@dataclass(frozen=True, slots=True)
class CartonLabel:
    url: str
    serial: str
    product: str
    product_code: str
    units: int
    first_unit: str
    last_unit: str
    batch_no: str
    carton_no: int
    carton_count: int


# Quiet zone (ISO/IEC 18004: 4 blank modules). 2 modules are painted white inside the drawn
# square and the label keeps >= 1 mm of white sticker round it (~4 modules in all), so the code
# scans when the sticker is cut at its edge and stuck on a dark product, while the modules stay
# as big as possible for 203 dpi label printers (decode-tested 2026-12-10, DEC-84).
QUIET_MODULES = 2
# Each run overlaps the row below by this share of a module (no white seams between rows).
OVERLAP = 0.02


def _qr(canvas: Canvas, value: str, x: float, y: float, size: float) -> None:
    """`size` includes the quiet zone (white background painted, never left to the product).

    The modules are drawn as ONE filled path of horizontal runs, each run overlapping the row
    below by a hair: separately drawn squares leave white seams between rows on screen renderers
    and printers, and a phone reads a seam as light modules (QR scan failures).
    """
    widget = QrCodeWidget(value, barLevel="M", barBorder=QUIET_MODULES)
    widget.qr.make()
    modules = widget.qr.modules
    count = len(modules)
    box = size / (count + 2 * QUIET_MODULES)
    overlap = box * OVERLAP
    canvas.saveState()
    canvas.setFillGray(1)
    canvas.rect(x, y, size, size, stroke=0, fill=1)
    canvas.setFillGray(0)
    path = canvas.beginPath()
    top = y + size - QUIET_MODULES * box
    for r, row in enumerate(modules):
        c = 0
        for dark, run in itertools.groupby(bool(m) for m in row):
            n = len(list(run))
            if dark:
                last_row = r == count - 1
                path.rect(
                    x + (QUIET_MODULES + c) * box,
                    top - (r + 1) * box - (0 if last_row else overlap),
                    n * box,
                    box + (0 if last_row else overlap),
                )
            c += n
    canvas.drawPath(path, stroke=0, fill=1, fillMode=FILL_NON_ZERO)  # overlaps stay dark
    canvas.restoreState()


def _fit(text: str, font: str, size: float, width: float) -> str:
    if stringWidth(text, font, size) <= width:
        return text
    while text and stringWidth(text + "…", font, size) > width:
        text = text[:-1]
    return text + "…"


def _wrap(text: str, font: str, size: float, width: float, max_lines: int) -> list[str]:
    words, lines, current = text.split(), [], ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if stringWidth(candidate, font, size) <= width:
            current = candidate
            continue
        if current:
            lines.append(current)
        current = word
        if len(lines) == max_lines:
            break
    if current and len(lines) < max_lines:
        lines.append(current)
    if len(lines) == max_lines and " ".join(lines) != " ".join(words):
        lines[-1] = _fit(lines[-1] + " …", font, size, width)
    return [_fit(line, font, size, width) for line in lines]


def unit_labels_pdf(labels: Sequence[UnitLabel], title: str) -> bytes:
    cols, rows = 5, 12
    lw, lh = 40 * mm, 24 * mm
    mx = (PAGE_W - cols * lw) / 2
    my = (PAGE_H - rows * lh) / 2
    qr = 22 * mm  # including the quiet zone
    buf = io.BytesIO()
    canvas = Canvas(buf, pagesize=A4, invariant=True)
    canvas.setTitle(title)
    per_page = cols * rows
    for i, label in enumerate(labels):
        if i and i % per_page == 0:
            canvas.showPage()
        slot = i % per_page
        col, row = slot % cols, slot // cols
        x = mx + col * lw
        y = PAGE_H - my - (row + 1) * lh
        canvas.setLineWidth(0.2)
        canvas.setStrokeGray(0.8)
        canvas.rect(x, y, lw, lh)
        _qr(canvas, label.url, x + 1 * mm, y + (lh - qr) / 2, qr)
        # Text starts after the quiet zone (which is inside the QR square).
        tx = x + qr + 1 * mm
        tw = lw - qr - 2 * mm
        canvas.setFillGray(0)
        canvas.setFont("Helvetica", 5.5)
        for n, line in enumerate(_wrap(label.product, "Helvetica", 5.5, tw, 4)):
            canvas.drawString(tx, y + lh - 5 * mm - n * 2.3 * mm, line)
        canvas.setFont("Courier-Bold", 6)
        serial_lines = label.serial.split("-", 1)
        canvas.drawString(tx, y + 6 * mm, _fit(serial_lines[0], "Courier-Bold", 6, tw))
        if len(serial_lines) > 1:
            canvas.drawString(tx, y + 3.2 * mm, _fit("-" + serial_lines[1], "Courier-Bold", 6, tw))
    canvas.save()
    return buf.getvalue()


def carton_labels_pdf(labels: Sequence[CartonLabel], title: str) -> bytes:
    buf = io.BytesIO()
    canvas = Canvas(buf, pagesize=A4, invariant=True)
    canvas.setTitle(title)
    half = PAGE_H / 2
    qr = 70 * mm
    for i, label in enumerate(labels):
        if i and i % 2 == 0:
            canvas.showPage()
        y0 = half if i % 2 == 0 else 0
        x0 = 15 * mm
        canvas.setLineWidth(0.4)
        canvas.setStrokeGray(0.6)
        canvas.setDash(3, 3)
        canvas.rect(8 * mm, y0 + 8 * mm, PAGE_W - 16 * mm, half - 16 * mm)
        canvas.setDash()
        _qr(canvas, label.url, x0, y0 + (half - qr) / 2, qr)
        tx = x0 + qr + 10 * mm
        tw = PAGE_W - tx - 15 * mm
        top = y0 + half - 30 * mm
        canvas.setFillGray(0)
        canvas.setFont("Helvetica", 9)
        canvas.drawString(tx, top, "CARTON")
        canvas.setFont("Courier-Bold", 22)
        canvas.drawString(tx, top - 10 * mm, _fit(label.serial, "Courier-Bold", 22, tw))
        canvas.setFont("Helvetica-Bold", 12)
        line_y = top - 20 * mm
        for line in _wrap(label.product, "Helvetica-Bold", 12, tw, 3):
            canvas.drawString(tx, line_y, line)
            line_y -= 5.5 * mm
        canvas.setFont("Helvetica", 10)
        details = [
            f"Item code: {label.product_code}",
            f"Units: {label.units}",
            f"From: {label.first_unit}",
            f"To:   {label.last_unit}",
            f"Batch: {label.batch_no}  ·  Carton {label.carton_no} of {label.carton_count}",
        ]
        for d in details:
            line_y -= 1 * mm
            canvas.drawString(tx, line_y, _fit(d, "Helvetica", 10, tw))
            line_y -= 5 * mm
    canvas.save()
    return buf.getvalue()


CSV_HEADER = [
    "level",
    "batch_no",
    "product_code",
    "product_name",
    "carton_no",
    "carton_serial",
    "unit_no",
    "serial_no",
    "code",
    "url",
]


def codes_csv(rows: Iterable[Sequence[Any]]) -> bytes:
    """UTF-8 with BOM (opens cleanly in Excel)."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(CSV_HEADER)
    for row in rows:
        writer.writerow(row)
    return ("﻿" + buf.getvalue()).encode("utf-8")


def rows_csv(header: Sequence[str], rows: Iterable[Sequence[Any]]) -> Iterator[bytes]:
    """Streamed CSV (UTF-8 BOM first, then one encoded chunk per row)."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(header)
    yield ("﻿" + buf.getvalue()).encode("utf-8")
    for row in rows:
        buf.seek(0)
        buf.truncate()
        writer.writerow(row)
        yield buf.getvalue().encode("utf-8")


# --- pack-size template ------------------------------------------------------------------------
TEMPLATE_HEADERS = ["Product Code", "Product Name", "Category", "Units per Carton"]


def pack_size_template(rows: Sequence[dict[str, Any]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None  # noqa: S101
    ws.title = "Pack Sizes"
    ws.append(TEMPLATE_HEADERS)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    fill = PatternFill("solid", fgColor="FFF4CC")
    for r in rows:
        ws.append(
            [
                r["product_code"],
                r["product_name"],
                r.get("category_name") or "",
                r.get("units_per_carton"),
            ]
        )
        ws.cell(row=ws.max_row, column=4).fill = fill
    dv = DataValidation(
        type="whole", operator="between", formula1="1", formula2="9999", allow_blank=True
    )
    dv.error = "Units per carton must be a whole number from 1 to 9999"
    ws.add_data_validation(dv)
    dv.add(f"D2:D{max(ws.max_row, 2)}")
    for col, width in zip("ABCD", (22, 48, 24, 18), strict=True):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A2"
    notes = wb.create_sheet("How to fill")
    for line in (
        "Fill the yellow column 'Units per Carton' (1 to 9999) for each product.",
        "Leave it blank to keep the current value. Do not change the Product Code column.",
        "Upload the file in RMS → QR Codes → Pack Sizes. Nothing changes until you confirm.",
    ):
        notes.append([line])
    notes.column_dimensions["A"].width = 100
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


class TemplateFormatError(ValueError):
    pass


def _norm(value: Any) -> str:
    return " ".join(str(value).strip().lower().split()) if value is not None else ""


def parse_pack_sizes(file_name: str, content: bytes) -> list[tuple[int, str, Any]]:
    """(row number, product code, raw units value) for every non-empty row."""
    lower = file_name.lower()
    table: list[list[Any]]
    if lower.endswith(".xlsx"):
        try:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:  # openpyxl raises many types for a broken file
            raise TemplateFormatError("The file is not a readable .xlsx workbook") from exc
        ws = wb["Pack Sizes"] if "Pack Sizes" in wb.sheetnames else wb.worksheets[0]
        table = [list(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
    elif lower.endswith(".csv"):
        try:
            decoded = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise TemplateFormatError("The CSV file must be UTF-8") from exc
        table = [list(r) for r in csv.reader(io.StringIO(decoded))]
    else:
        raise TemplateFormatError("Upload the template as .xlsx or .csv")
    if not table:
        raise TemplateFormatError("The file is empty")
    header = [_norm(h) for h in table[0]]
    try:
        code_col = header.index("product code")
        units_col = header.index("units per carton")
    except ValueError as exc:
        raise TemplateFormatError(
            "The first row must contain the columns 'Product Code' and 'Units per Carton'"
        ) from exc
    out: list[tuple[int, str, Any]] = []
    for n, row in enumerate(table[1:], start=2):
        code = (
            str(row[code_col]).strip() if code_col < len(row) and row[code_col] is not None else ""
        )
        units = row[units_col] if units_col < len(row) else None
        if not code and (units is None or str(units).strip() == ""):
            continue
        out.append((n, code, units))
    return out
