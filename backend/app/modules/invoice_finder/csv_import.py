"""DEC-93: parse the "Item wise" CSV (one row per invoice product line) into finder lines.

Pure functions, no database. Rules:
* Rows are never dropped silently: a row that cannot be used (no bill no. / party / product, a date
  or quantity that does not parse, a quantity <= 0) is REJECTED with its row number and reason.
* Nothing is "corrected": inconsistencies are FLAGGED for investigation, never changed.
  Line flags:   RATE_MISSING (empty Rate), RATE_ZERO, DISCOUNTED (Discount > 0, the Rate is
                before that discount), VALUE_MISMATCH (Qty x Rate less discount differs from the
                line value by more than 1 rupee), DUPLICATE_ROW (the whole source row repeats an
                earlier one; both are kept).
  Invoice flags (on every line of the bill no.): INV_MULTI_PARTY (the bill no. appears under
                several parties), INV_MULTI_DATE, INV_MULTI_AMOUNT (different Bill Amounts),
                INV_TOTAL_MISMATCH (sum of line values differs from the Bill Amount by > 1 rupee).
* Bill Amount is a per-invoice figure repeated on every line: it is kept per line and never summed.
* Party key = upper case + single spaces (the only normalisation; similar names stay separate).
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

FIELDS = (
    "bill_no",
    "bill_date",
    "bill_amount",
    "party_name",
    "product_name",
    "quantity",
    "rate",
    "discount",
    "line_value",
)
REQUIRED_FIELDS = ("bill_no", "bill_date", "party_name", "product_name", "quantity", "rate")
OPTIONAL_FIELDS = tuple(f for f in FIELDS if f not in REQUIRED_FIELDS)

MAX_ROWS = 300_000
MAX_TEXT = 300
REJECTED_SAMPLE = 200
_TOLERANCE = Decimal("1")  # rupees: rounding in the sheet is not an inconsistency
_DATE_FORMATS = ("%d-%b-%Y", "%Y-%m-%d")
_WS = re.compile(r"\s+")
_NUM_STRIP = re.compile(r"[,\s₹]")


class CsvLayoutError(ValueError):
    """The file does not have the configured headings (nothing can be imported)."""

    def __init__(self, message: str, details: dict[str, object]) -> None:
        super().__init__(message)
        self.details = details


def party_key(name: str) -> str:
    """Case and spacing only: 'Care  Medical ' == 'CARE MEDICAL'. Never fuzzy."""
    return _WS.sub(" ", name).strip().upper()


def search_tokens(query: str) -> list[str]:
    return [t for t in party_key(query).split(" ") if t]


@dataclass(slots=True)
class ParsedLine:
    source_row: int
    line_key: str
    bill_no: str
    bill_date: date
    bill_amount: Decimal | None
    party_name: str
    party_key: str
    product_name: str
    quantity: Decimal
    rate: Decimal | None
    discount_pct: Decimal | None
    line_value: Decimal | None
    flags: list[str] = field(default_factory=list)
    product_key: str = ""
    # DEC-93 GST, set by gst.learn_gst after parsing (None = not known).
    gst_period_start: date | None = None
    gst_pct: Decimal | None = None
    gst_basis: str | None = None


@dataclass(slots=True)
class ParsedParty:
    party_key: str
    party_name: str
    name_variants: list[str]
    invoice_count: int
    line_count: int
    first_bill_date: date
    last_bill_date: date


@dataclass(slots=True)
class ParseResult:
    rows_read: int
    lines: list[ParsedLine]
    rejected: list[tuple[int, str]]
    parties: list[ParsedParty]
    invoice_count: int
    issue_counts: dict[str, int]
    content_sha256: str


def _decimal(raw: str | None, *, percent: bool = False) -> Decimal | None:
    """'' -> None; '1,234.50' / '₹ 87.22' / '2.00%' -> Decimal; anything else raises."""
    s = _NUM_STRIP.sub("", raw or "")
    if percent:
        s = s.removesuffix("%")
    if s == "":
        return None
    try:
        value = Decimal(s)
    except InvalidOperation as exc:
        raise ValueError(f"'{(raw or '').strip()}' is not a number") from exc
    if not value.is_finite():
        raise ValueError(f"'{(raw or '').strip()}' is not a number")
    return value


def _date(raw: str) -> date:
    s = raw.strip()
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"Bill Date '{s}' is not a date like 2-Jun-2025")


def _line_hash(*parts: str) -> str:
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:24]


def _resolve_columns(header: list[str], columns: dict[str, str]) -> dict[str, int | None]:
    """Field -> column index. Headings match on case and spacing only."""
    by_heading: dict[str, int] = {}
    for i, h in enumerate(header):
        by_heading.setdefault(party_key(h), i)
    resolved: dict[str, int | None] = {}
    missing: list[str] = []
    for f in FIELDS:
        heading = columns.get(f)
        idx = by_heading.get(party_key(heading)) if heading else None
        if idx is None and f in REQUIRED_FIELDS:
            missing.append(heading or f)
        resolved[f] = idx
    if missing:
        raise CsvLayoutError(
            "The file does not have the expected columns: " + ", ".join(missing),
            {"missing_columns": missing, "found_columns": header[:60]},
        )
    return resolved


def parse_csv(content: str, columns: dict[str, str]) -> ParseResult:
    content = content.removeprefix("\ufeff")
    sha = hashlib.sha256(content.encode("utf-8")).hexdigest()
    reader = csv.reader(io.StringIO(content, newline=""))
    try:
        header = next(reader)
    except StopIteration as exc:
        raise CsvLayoutError("The file is empty", {}) from exc
    idx = _resolve_columns(header, columns)

    lines: list[ParsedLine] = []
    rejected: list[tuple[int, str]] = []
    seen_rows: set[tuple[str, ...]] = set()
    key_seen: Counter[str] = Counter()
    rows_read = 0

    for row_no, row in enumerate(reader, start=2):
        if not any(cell.strip() for cell in row):
            continue  # a blank line is not a record
        rows_read += 1
        if rows_read > MAX_ROWS:
            raise CsvLayoutError(f"The file has more than {MAX_ROWS} rows", {"max_rows": MAX_ROWS})

        def cell(f: str, row: list[str] = row) -> str:
            i = idx[f]
            return row[i] if i is not None and i < len(row) else ""

        try:
            # Kept exactly as in the source (trimmed only); party_key does the normalising.
            bill_no = cell("bill_no").strip()
            party = cell("party_name").strip()
            product = cell("product_name").strip()
            for label, value in (("Bill No.", bill_no), ("party", party), ("product", product)):
                if not value:
                    raise ValueError(f"{label} is empty")
                if len(value) > MAX_TEXT:
                    raise ValueError(f"{label} is longer than {MAX_TEXT} characters")
            bill_date = _date(cell("bill_date"))
            quantity = _decimal(cell("quantity"))
            if quantity is None or quantity <= 0:
                raise ValueError("Quantity must be a number above 0")
            rate = _decimal(cell("rate"))
            if rate is not None and rate < 0:
                raise ValueError("Rate is negative")
            discount = _decimal(cell("discount"), percent=True)
            if discount is not None and not (0 <= discount <= 100):
                raise ValueError("Discount must be between 0% and 100%")
            bill_amount = _decimal(cell("bill_amount"))
            line_value = _decimal(cell("line_value"))
        except ValueError as exc:
            rejected.append((row_no, str(exc)))
            continue

        flags: list[str] = []
        if rate is None:
            flags.append("RATE_MISSING")
        elif rate == 0:
            flags.append("RATE_ZERO")
        if discount:
            flags.append("DISCOUNTED")
        if rate is not None and line_value is not None:
            expected = quantity * rate * (Decimal(100) - (discount or 0)) / Decimal(100)
            if abs(expected - line_value) > _TOLERANCE:
                flags.append("VALUE_MISMATCH")
        full_row = tuple(c.strip() for c in row)
        if full_row in seen_rows:
            flags.append("DUPLICATE_ROW")
        seen_rows.add(full_row)

        base = _line_hash(
            bill_no,
            bill_date.isoformat(),
            party,
            product,
            str(quantity),
            "" if rate is None else str(rate),
            "" if discount is None else str(discount),
            "" if line_value is None else str(line_value),
        )
        key_seen[base] += 1
        lines.append(
            ParsedLine(
                source_row=row_no,
                line_key=f"{base}-{key_seen[base]}",
                bill_no=bill_no,
                bill_date=bill_date,
                bill_amount=bill_amount,
                party_name=party,
                party_key=party_key(party),
                product_name=product,
                quantity=quantity,
                rate=rate,
                discount_pct=discount,
                line_value=line_value,
                flags=flags,
                product_key=party_key(product),
            )
        )

    _flag_invoices(lines)
    parties = _parties(lines)
    issue_counts: Counter[str] = Counter(f for ln in lines for f in ln.flags)
    return ParseResult(
        rows_read=rows_read,
        lines=lines,
        rejected=rejected,
        parties=parties,
        invoice_count=len({ln.bill_no for ln in lines}),
        issue_counts=dict(sorted(issue_counts.items())),
        content_sha256=sha,
    )


def _flag_invoices(lines: list[ParsedLine]) -> None:
    by_bill: dict[str, list[ParsedLine]] = defaultdict(list)
    for ln in lines:
        by_bill[ln.bill_no].append(ln)
    for group in by_bill.values():
        flags: list[str] = []
        if len({ln.party_key for ln in group}) > 1:
            flags.append("INV_MULTI_PARTY")
        if len({ln.bill_date for ln in group}) > 1:
            flags.append("INV_MULTI_DATE")
        amounts = {ln.bill_amount for ln in group if ln.bill_amount is not None}
        if len(amounts) > 1:
            flags.append("INV_MULTI_AMOUNT")
        elif len(amounts) == 1 and all(ln.line_value is not None for ln in group):
            total = sum((ln.line_value or Decimal(0) for ln in group), Decimal(0))
            if abs(total - next(iter(amounts))) > _TOLERANCE:
                flags.append("INV_TOTAL_MISMATCH")
        for ln in group:
            ln.flags.extend(flags)


def _parties(lines: list[ParsedLine]) -> list[ParsedParty]:
    names: dict[str, Counter[str]] = defaultdict(Counter)
    bills: dict[str, set[str]] = defaultdict(set)
    counts: Counter[str] = Counter()
    first: dict[str, date] = {}
    last: dict[str, date] = {}
    for ln in lines:
        k = ln.party_key
        names[k][ln.party_name] += 1
        bills[k].add(ln.bill_no)
        counts[k] += 1
        first[k] = min(first.get(k, ln.bill_date), ln.bill_date)
        last[k] = max(last.get(k, ln.bill_date), ln.bill_date)
    out: list[ParsedParty] = []
    for k in sorted(names):
        ranked = sorted(names[k].items(), key=lambda kv: (-kv[1], kv[0]))
        out.append(
            ParsedParty(
                party_key=k,
                party_name=ranked[0][0],
                name_variants=[n for n, _ in ranked[1:]],
                invoice_count=len(bills[k]),
                line_count=counts[k],
                first_bill_date=first[k],
                last_bill_date=last[k],
            )
        )
    return out
