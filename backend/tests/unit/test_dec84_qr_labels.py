"""DEC-84 (2026-12-10): printed QR codes must scan.

* The modules are filled as ONE non-zero path: separately drawn squares (or an even-odd fill of
  overlapping runs) leave white seams between module rows, which phones misread.
* Every QR square has a white quiet zone and the unit-label text stays clear of it.
"""

from __future__ import annotations

import base64
import re
import zlib

from app.modules.product_registration import labels

URL = "https://rms-web.onrender.com/r/ABCDEFGHJKMN"


def _content(pdf: bytes) -> str:
    streams = re.findall(rb"(?<!end)stream\r?\n(.*?)endstream", pdf, re.S)
    out = []
    for raw in streams:  # ReportLab: /ASCII85Decode /FlateDecode
        data = raw.strip()
        if data.endswith(b"~>"):
            data = base64.a85decode(data[:-2])
        try:
            out.append(zlib.decompress(data).decode("latin1"))
        except zlib.error:
            out.append(data.decode("latin1"))
    return "\n".join(out)


def _module_paths(content: str) -> list[str]:
    """Fill operators of the paths with many rectangles (the QR modules)."""
    paths = re.findall(r"((?:[\d.]+ [\d.]+ [\d.]+ [\d.]+ re\s+)+)(f\*?|B\*?|S)\b", content)
    return [op for rects, op in paths if rects.count(" re") > 50]


def test_unit_qr_is_one_non_zero_fill_with_quiet_zone() -> None:
    label = labels.UnitLabel(url=URL, serial="C0000001-0001", product="P")
    content = _content(labels.unit_labels_pdf([label], "t"))
    # White quiet-zone square (22 mm = 62.3622 pt) painted under the code.
    assert re.search(r"1 g\s+n [\d.]+ [\d.]+ 62\.3622 62\.3622 re f", content)
    # All modules in ONE path, non-zero fill ("f"), never even-odd ("f*": overlaps turn white).
    assert _module_paths(content) == ["f"]
    assert labels.QUIET_MODULES >= 2 and 0 < labels.OVERLAP < 0.1


def test_carton_qr_uses_the_same_drawing() -> None:
    label = labels.CartonLabel(
        url=URL[:-2],
        serial="C0000001",
        product="P",
        product_code="ITM-1",
        units=10,
        first_unit="C0000001-0001",
        last_unit="C0000001-0010",
        batch_no="QB-1",
        carton_no=1,
        carton_count=1,
    )
    content = _content(labels.carton_labels_pdf([label], "t"))
    assert _module_paths(content) == ["f"]
