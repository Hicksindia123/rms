"""Server-side slip PDFs (DEC-41: one server-side template per slip, stored and re-printable).

A slip is described by plain data (`SlipDocument`) built by the owning service from the published
print template (branding, titles, section titles, signature blocks, paper) and the business record.
This module only lays it out; it holds no business values (CLAUDE.md rule e).

Output is deterministic (reportlab `invariant`): the same document data gives the same bytes, so
the stored file's SHA-256 identifies its content.

DEC-109 (user request 2026-12-30): every document is black on white, so it reads the same from any
black and white printer or photocopy. Rules, weight and size carry the structure, never colour:
the only tint is a light grey under table headings, and nothing is said by a tint alone. Text is
at least 8.5 pt and never lighter than dark grey. Only the logo keeps its own colours.

DEC-65 / Q26: an optional logo is drawn when the template has `show_logo` on (the owning service
passes the bytes); a table can be printed struck through (`SlipTable.muted`, a voided part).
DEC-70 (Q17): an optional framed one-line text (`SlipDocument.stamp`), e.g. the approval stamp.
"""

from __future__ import annotations

import io
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, A5, landscape, portrait
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    CondPageBreak,
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

Align = Literal["left", "right", "center"]

INK = colors.black
SOFT_INK = colors.HexColor("#333333")  # labels, footer (contrast 12:1)
RULE = colors.HexColor("#808080")  # thin lines between rows
TINT = colors.HexColor("#e8e8e8")  # table headings


@dataclass(frozen=True, slots=True)
class SlipField:
    label: str
    value: str


@dataclass(frozen=True, slots=True)
class SlipSection:
    """A titled block of label / value pairs (header data)."""

    title: str
    fields: Sequence[SlipField]


@dataclass(frozen=True, slots=True)
class SlipColumn:
    header: str
    weight: float = 1.0
    align: Align = "left"


@dataclass(frozen=True, slots=True)
class SlipTable:
    title: str
    columns: Sequence[SlipColumn]
    rows: Sequence[Sequence[str]]
    total_row: Sequence[str] | None = None
    empty_text: str = "No lines"
    # Struck through: the rows no longer count (e.g. a voided part of a slip).
    muted: bool = False


@dataclass(frozen=True, slots=True)
class SlipSignature:
    label: str
    role: str
    name: str | None = None


@dataclass(frozen=True, slots=True)
class SlipDocument:
    title: str
    subtitle: str | None
    document_ref: str
    sections: Sequence[SlipSection] = field(default_factory=tuple)
    tables: Sequence[SlipTable] = field(default_factory=tuple)
    signatures: Sequence[SlipSignature] = field(default_factory=tuple)
    footer_text: str | None = None
    generated_text: str | None = None
    # Shown under the number in the box at the top right.
    document_date: str | None = None
    paper_size: str = "A4"
    orientation: str = "portrait"
    signatures_title: str = "Signatures"
    # DEC-65 / Q26: PNG / JPEG bytes of the logo (None = company name only).
    logo: bytes | None = None
    # DEC-70: "Digitally approved by Management — name, date time, ref …" (None = no stamp).
    stamp: str | None = None


def _page_size(paper: str, orientation: str) -> tuple[float, float]:
    base = A5 if paper.upper() == "A5" else A4
    w, h = landscape(base) if orientation.lower() == "landscape" else portrait(base)
    return float(w), float(h)


def _text(value: object) -> str:
    """The built-in PDF fonts have no rupee sign: it would print as a black box."""
    return escape(str(value).replace("\u20b9 ", "Rs. ").replace("\u20b9", "Rs. "))


def _p(text: Any, style: ParagraphStyle) -> Paragraph:
    return Paragraph(_text("" if text is None else text).replace("\n", "<br/>"), style)


def _logo_flowable(data: bytes, max_w: float, max_h: float) -> Image:
    """The logo scaled to fit max_w x max_h, keeping its aspect ratio."""
    reader = ImageReader(io.BytesIO(data))
    w, h = reader.getSize()
    scale = min(max_w / float(w), max_h / float(h))
    return Image(io.BytesIO(data), width=float(w) * scale, height=float(h) * scale)


class _NumberedCanvas(Canvas):  # type: ignore[misc]
    """Writes "Page x of y" once the number of pages is known."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._pages: list[dict[str, Any]] = []

    def showPage(self) -> None:  # noqa: N802 - reportlab name
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        for n, page in enumerate(self._pages, start=1):
            self.__dict__.update(page)
            self.setFont("Helvetica", 8.5)
            self.setFillColor(SOFT_INK)
            self.drawRightString(
                self._pagesize[0] - MARGIN, FOOTER_Y, f"Page {n} of {len(self._pages)}"
            )
            super().showPage()
        super().save()


MARGIN = 12 * mm
FOOTER_Y = 7 * mm
_FLUSH = [
    ("LEFTPADDING", (0, 0), (-1, -1), 0),
    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ("TOPPADDING", (0, 0), (-1, -1), 0),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
]


def render_slip_pdf(doc: SlipDocument) -> bytes:
    """Lay the slip out on A4/A5 pages and return the PDF bytes."""
    page_w, page_h = _page_size(doc.paper_size, doc.orientation)
    usable_w = page_w - 2 * MARGIN

    normal = getSampleStyleSheet()["Normal"]

    def style(name: str, size: float, *, bold: bool = False, **kw: Any) -> ParagraphStyle:
        return ParagraphStyle(
            f"slip_{name}",
            parent=normal,
            fontName="Helvetica-Bold" if bold else "Helvetica",
            fontSize=size,
            leading=round(size * 1.25, 1),
            textColor=kw.pop("textColor", INK),
            **kw,
        )

    s_company = style("company", 9.5, bold=True)
    s_title = style("title", 17, bold=True, spaceBefore=2)
    s_ref_label = style("ref_label", 8.5, textColor=SOFT_INK)
    s_ref = style("ref", 11, bold=True)
    s_head = style("head", 10.5, bold=True, spaceAfter=2)
    # The page frame has a 6 pt padding that tables ignore: line the title up with its table.
    s_table_head = style("table_head", 10.5, bold=True, spaceAfter=2, leftIndent=-6)
    s_label = style("label", 8.5, textColor=SOFT_INK)
    s_value = style("value", 9.5, bold=True)
    s_stamp = style("stamp", 9.5, bold=True)
    s_sign = style("sign", 9.5, bold=True)
    s_small = style("small", 8.5)
    s_cell = {
        "left": style("cell", 9),
        "right": style("cell_r", 9, alignment=TA_RIGHT),
        "center": style("cell_c", 9, alignment=1),
    }
    s_bold = {
        "left": style("bold", 9, bold=True),
        "right": style("bold_r", 9, bold=True, alignment=TA_RIGHT),
        "center": style("bold_c", 9, bold=True, alignment=1),
    }

    # Heading: logo, company + document name, and the number in a box.
    ref_w = usable_w * 0.31
    ref = Table(
        [
            [_p("No.", s_ref_label)],
            [_p(doc.document_ref, s_ref)],
            *([[_p(f"Date {doc.document_date}", s_small)]] if doc.document_date else []),
        ],
        colWidths=[ref_w],
    )
    ref.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 1, INK),
                ("TOPPADDING", (0, 0), (-1, -1), 1.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    names = [
        _p(doc.title, s_company if doc.subtitle else s_title),
        *([_p(doc.subtitle, s_title)] if doc.subtitle else []),
    ]
    gap = 4 * mm
    logo_w = 30 * mm if doc.logo else 0.0
    head_cells: list[Any] = [names, ref]
    widths = [usable_w - ref_w - (logo_w + gap if doc.logo else 0), ref_w]
    if doc.logo:
        head_cells.insert(0, _logo_flowable(doc.logo, logo_w, 16 * mm))
        widths.insert(0, logo_w + gap)
    head = Table([head_cells], colWidths=widths)
    head.setStyle(
        TableStyle(
            [
                *_FLUSH,
                ("RIGHTPADDING", (-2, 0), (-2, 0), gap),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3 * mm),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LINEBELOW", (0, 0), (-1, -1), 1.6, INK),
            ]
        )
    )
    story: list[Any] = [head, Spacer(1, 4 * mm)]

    # Header sections, two per row.
    col_w = (usable_w - 6 * mm) / 2
    blocks: list[Any] = []
    for section in doc.sections:
        rows = [[_p(section.title, s_head), ""]] + [
            [_p(f.label, s_label), _p(f.value or "\u2014", s_value)] for f in section.fields
        ]
        t = Table(rows, colWidths=[col_w * 0.4, col_w * 0.6])
        t.setStyle(
            TableStyle(
                [
                    ("SPAN", (0, 0), (1, 0)),
                    ("LINEBELOW", (0, 0), (1, 0), 0.8, INK),
                    ("LINEBELOW", (0, 1), (-1, -1), 0.3, RULE),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 2),
                    ("TOPPADDING", (0, 0), (-1, -1), 2.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                ]
            )
        )
        blocks.append(t)
    for i in range(0, len(blocks), 2):
        pair = [*blocks[i : i + 2], ""][:2]
        grid = Table([[pair[0], "", pair[1]]], colWidths=[col_w, 6 * mm, col_w])
        grid.setStyle(TableStyle([*_FLUSH, ("VALIGN", (0, 0), (-1, -1), "TOP")]))
        story += [grid, Spacer(1, 4 * mm)]

    if doc.stamp:
        box = Table([[_p(doc.stamp, s_stamp)]], colWidths=[usable_w])
        box.setStyle(
            TableStyle(
                [
                    ("BOX", (0, 0), (-1, -1), 1.4, INK),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        story += [box, Spacer(1, 4 * mm)]

    # Line tables.
    for table in doc.tables:
        total_weight = sum(c.weight for c in table.columns) or 1.0
        widths = [usable_w * c.weight / total_weight for c in table.columns]
        data: list[list[Any]] = [[_p(c.header, s_bold[c.align]) for c in table.columns]]
        for row in table.rows:
            cells = zip(row, table.columns, strict=True)
            if table.muted:
                data.append(
                    [
                        Paragraph(f"<strike>{_text(v)}</strike>" if v else "", s_cell[c.align])
                        for v, c in cells
                    ]
                )
            else:
                data.append([_p(v, s_cell[c.align]) for v, c in cells])
        if not table.rows:
            data.append([_p(table.empty_text, s_cell["left"])] + [""] * (len(table.columns) - 1))
        if table.total_row is not None:
            data.append(
                [
                    _p(v, s_bold[c.align])
                    for v, c in zip(table.total_row, table.columns, strict=True)
                ]
            )
        t = Table(data, colWidths=widths, repeatRows=1)
        rules: list[tuple[Any, ...]] = [
            ("BACKGROUND", (0, 0), (-1, 0), TINT),
            ("LINEABOVE", (0, 0), (-1, 0), 1, INK),
            ("LINEBELOW", (0, 0), (-1, 0), 1, INK),
            ("INNERGRID", (0, 1), (-1, -1), 0.4, RULE),
            ("LINEBELOW", (0, -1), (-1, -1), 1, INK),
            ("LINEBEFORE", (0, 0), (0, -1), 0.4, RULE),
            ("LINEAFTER", (-1, 0), (-1, -1), 0.4, RULE),
            ("VALIGN", (0, 0), (-1, 0), "BOTTOM"),
            ("VALIGN", (0, 1), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 4),
            ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 3.5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
        ]
        if not table.rows:
            rules.append(("SPAN", (0, 1), (-1, 1)))
        if table.total_row is not None:
            rules.append(("LINEABOVE", (0, -1), (-1, -1), 1, INK))
        t.setStyle(TableStyle(rules))
        story += [CondPageBreak(30 * mm), _p(table.title, s_table_head), t, Spacer(1, 5 * mm)]

    # Signatures: up to four in a row.
    if doc.signatures:
        sign_rows: list[Any] = [_p(doc.signatures_title, s_table_head)]
        per_row = min(len(doc.signatures), 4)
        for i in range(0, len(doc.signatures), per_row):
            row_signs = list(doc.signatures[i : i + per_row])
            boxes: list[Any] = [
                [
                    _p(s.label, s_sign),
                    _p(s.role, s_small),
                    Spacer(1, 13 * mm),
                    _p(f"Name: {s.name or ''}", s_small),
                    _p("Date:", s_small),
                ]
                for s in row_signs
            ]
            boxes += [""] * (per_row - len(boxes))
            sig = Table([boxes], colWidths=[usable_w / per_row] * per_row)
            sig.setStyle(
                TableStyle(
                    [("BOX", (n, 0), (n, 0), 0.8, INK) for n in range(len(row_signs))]
                    + [
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("TOPPADDING", (0, 0), (-1, -1), 4),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ]
                )
            )
            sign_rows += [sig, Spacer(1, 2 * mm)]
        story.append(KeepTogether(sign_rows))

    footer = doc.footer_text or ""
    line = "   ".join(x for x in (doc.document_ref, doc.generated_text) if x)

    def _decorate(canvas: Any, _: Any) -> None:
        canvas.saveState()
        canvas.setStrokeColor(INK)
        canvas.setLineWidth(0.6)
        canvas.line(MARGIN, FOOTER_Y + 8.5 * mm, page_w - MARGIN, FOOTER_Y + 8.5 * mm)
        canvas.setFont("Helvetica", 8.5)
        canvas.setFillColor(SOFT_INK)
        if footer:
            canvas.drawString(MARGIN, FOOTER_Y + 4.5 * mm, footer[:120])
        canvas.drawString(MARGIN, FOOTER_Y, line[:100])
        canvas.restoreState()

    buf = io.BytesIO()
    template = SimpleDocTemplate(
        buf,
        pagesize=(page_w, page_h),
        leftMargin=MARGIN,
        rightMargin=MARGIN,
        topMargin=MARGIN,
        bottomMargin=FOOTER_Y + 11 * mm,
        title=f"{doc.subtitle or doc.title} {doc.document_ref}".strip(),
        author="RMS",
        subject=doc.title,
        lang="en-IN",  # screen readers
        invariant=True,
    )
    template.build(
        story, onFirstPage=_decorate, onLaterPages=_decorate, canvasmaker=_NumberedCanvas
    )
    # Sanity: the output must be a PDF (never store anything else as GENERATED_PDF).
    out = buf.getvalue()
    if not out.startswith(b"%PDF-"):
        raise RuntimeError("PDF renderer produced no PDF output")
    return out


__all__ = [
    "SlipColumn",
    "SlipDocument",
    "SlipField",
    "SlipSection",
    "SlipSignature",
    "SlipTable",
    "render_slip_pdf",
]
