"""DEC-107: the user's mapping sheet (CSV: product name, marketplace listing). Pure functions.

The sheet may hold one row per sale; only distinct pairs count. Reading it decides nothing: the
result is shown to a person, who saves it. An existing match is never changed.
"""

from __future__ import annotations

import csv
import io
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

# Header spellings, compared without case, spaces and punctuation.
_PRODUCT = frozenset({"matchedskus", "matchedsku", "rmsproduct", "product", "productname"})
_CODE = frozenset({"rmsitemcode", "itemcode", "rmscode"})
_LISTING = frozenset(
    {
        *("flipkartssku", "flipkartsku", "amazonssku", "amazonsku"),
        *("sku", "listing", "listingtitle"),
    }
)
_PIECES = frozenset({"pieces", "piecesperunit"})
MAX_PIECES = 1000


class SheetError(Exception):
    """The file cannot be used; the message says why."""


@dataclass(frozen=True, slots=True)
class SheetRow:
    listing: str
    product: str
    code: str
    pieces: int | None  # None = not a usable number


@dataclass(slots=True)
class Sheet:
    rows_read: int
    rows: list[SheetRow]


@dataclass(slots=True)
class Reading:
    """What the sheet says about the imported listings."""

    new: list[dict[str, Any]] = field(default_factory=list)
    different: list[dict[str, Any]] = field(default_factory=list)
    problems: list[dict[str, Any]] = field(default_factory=list)
    already_matched: int = 0
    not_imported: list[str] = field(default_factory=list)


def key(value: str) -> str:
    """Commas, quotes, dashes and case differ between the sheet and the reports."""
    return "".join(c for c in value.casefold() if c.isalnum())


def _pieces(value: str) -> int | None:
    if not value:
        return 1
    return int(value) if value.isdecimal() and 1 <= int(value) <= MAX_PIECES else None


def read_sheet(content: bytes) -> Sheet:
    if content[:2] == b"PK":
        raise SheetError("This is an Excel workbook: save it as CSV and upload that file")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("cp1252", errors="replace")  # Excel's plain "CSV"
    try:
        reader = csv.reader(io.StringIO(text, newline=""))
        header = [key(h) for h in next(reader, [])]

        def column(names: frozenset[str]) -> int | None:
            return next((i for i, h in enumerate(header) if h in names), None)

        listing, product, code = column(_LISTING), column(_PRODUCT), column(_CODE)
        pieces = column(_PIECES)
        if listing is None or (product is None and code is None):
            raise SheetError(
                'The first row must name the columns "Matched SKU\'s" (or "RMS item code")'
                ' and "Flipkart\'s SKU"'
            )

        def cell(row: list[str], index: int | None) -> str:
            value = row[index] if index is not None and index < len(row) else ""
            return " ".join(value.strip().strip('"').split())

        count = 0
        found: dict[SheetRow, None] = {}
        for row in reader:
            if not any(c.strip() for c in row):
                continue
            count += 1
            found[
                SheetRow(
                    cell(row, listing),
                    cell(row, product),
                    cell(row, code).upper(),
                    _pieces(cell(row, pieces)),
                )
            ] = None
    except csv.Error as exc:
        raise SheetError(f"The file is not a readable CSV: {exc}") from exc
    if not found:
        raise SheetError("The sheet has no rows")
    return Sheet(count, list(found))


def compare(
    sheet: Sheet,
    listings: list[dict[str, Any]],
    products: list[dict[str, Any]],
    names: dict[str, str],
) -> Reading:
    """`listings`: marketplace, listing_id, sku, titles, product_id. `names`: agreed sheet name ->
    item code; it goes before the RMS name, because RMS holds some products twice."""
    by_code = {str(p["code"]).upper(): p["id"] for p in products}
    by_name: dict[str, list[UUID]] = defaultdict(list)
    for p in products:
        by_name[key(p["name"])].append(p["id"])
    agreed = {key(n): c.upper() for n, c in names.items()}

    def product(row: SheetRow) -> UUID | str:
        """The product, or what is wrong."""
        if row.code:
            return by_code.get(row.code) or f"Item code {row.code} is not in RMS"
        if not key(row.product):
            return "The sheet names no product"
        if code := agreed.get(key(row.product)):
            return by_code.get(code) or f"Agreed item code {code} is not in RMS"
        found = by_name.get(key(row.product), [])
        if len(found) > 1:
            return f'RMS has "{row.product}" more than once: add the item code'
        return found[0] if found else f'RMS has no product named "{row.product}"'

    rows_of: dict[str, list[SheetRow]] = defaultdict(list)
    for row in sheet.rows:
        if key(row.listing):
            rows_of[key(row.listing)].append(row)
    used: set[str] = set()
    out = Reading()
    for item in listings:
        keys = {k for k in (key(v) for v in (item["sku"], *item["titles"])) if k in rows_of}
        if not keys:
            continue
        used |= keys
        rows = [r for k in sorted(keys) for r in rows_of[k]]
        answers = {(product(r), r.pieces) for r in rows}
        base = {k: item[k] for k in ("marketplace", "listing_id", "sku", "product_title")}
        base["sheet_name"] = " / ".join(dict.fromkeys(r.product or r.code for r in rows))
        found = next(iter(answers)) if len(answers) == 1 else None
        clear = found is not None and isinstance(found[0], UUID) and found[1] is not None
        if item["product_id"]:
            if clear and found is not None and found[0] != item["product_id"]:
                out.different.append({**base, "product_id": found[0]})
            else:
                out.already_matched += 1
        elif found is None:
            out.problems.append(
                {**base, "reason": "The sheet gives several answers for this listing"}
            )
        elif isinstance(found[0], str):
            out.problems.append({**base, "reason": found[0]})
        elif found[1] is None:
            out.problems.append(
                {**base, "reason": f"Pieces must be a whole number from 1 to {MAX_PIECES}"}
            )
        else:
            out.new.append(
                {
                    **base,
                    "product_id": found[0],
                    "pieces_per_unit": found[1],
                    # an item code or an agreed name is a decision, a plain name is only a name
                    "settled": all(r.code or key(r.product) in agreed for r in rows),
                }
            )
    out.not_imported = [rows_of[k][0].listing for k in rows_of if k not in used]
    return out
