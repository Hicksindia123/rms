"""DEC-104: read one marketplace report into the common structure (pure functions, no database).

* FLIPKART "Sales Report" (.xlsx): one row per order item event. The Orders Report and the Returns
  Report are read by flipkart_status.py (DEC-113).
* AMAZON "Merchant Tax Report" B2C / B2B (.zip or .csv): one row per shipment / refund / cancel.

Rules
* Rows are never dropped silently: a row that cannot be used is a FailedRow with its reason.
* Amounts are stored positive; the event type carries the sign (Flipkart mixes signs on returns).
* The GST rate of the ROW is used, never a rate looked up by HSN.
* Amazon dates rewritten by a spreadsheet program are turned back, or the file is refused (DEC-118).
* The value of a row is taxable + GST. The marketplace's own total is only compared (flag).
* Customer names, addresses, pincodes and GSTINs are never read into the result.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import zipfile
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any, BinaryIO

from openpyxl import load_workbook

if TYPE_CHECKING:
    from app.modules.marketplace.flipkart_status import StatusReport

MAX_FILE_BYTES = 40 * 1024 * 1024
MAX_UNPACKED_BYTES = 600 * 1024 * 1024
MAX_ROWS = 200_000
_CENT = Decimal("0.01")
_TOLERANCE = Decimal("1.00")  # rupees; marketplace rounding is not an inconsistency
_ORDER_ID = re.compile(r"^[A-Za-z0-9-]{3,40}$")


class ReportError(ValueError):
    """The whole file is unusable (wrong report, empty, damaged): nothing is imported."""


class RowError(ValueError):
    """One row is unusable; the message is shown in the batch exceptions."""


@dataclass(slots=True)
class Row:
    source_row: int
    row_key: str
    event_type: str
    order_id: str
    item_ref: str
    listing_id: str
    sku: str
    product_title: str
    hsn: str | None
    qty: int
    order_date: date | None
    event_date: date
    invoice_no: str | None
    invoice_date: date | None
    marketplace_cn_no: str | None
    marketplace_cn_date: date | None
    ship_state: str | None
    gross_amount: Decimal
    seller_discount: Decimal
    platform_discount: Decimal
    shipping_amount: Decimal
    taxable_value: Decimal
    gst_pct: Decimal
    cgst_amount: Decimal
    sgst_amount: Decimal
    igst_amount: Decimal
    total_value: Decimal
    flags: list[str]
    source: dict[str, str]
    content_hash: str = ""
    payment_type: str | None = None  # information only: not part of the content hash (DEC-108)

    def record(self) -> dict[str, Any]:
        out = asdict(self)
        out.pop("source_row")
        return out


@dataclass(slots=True)
class FailedRow:
    source_row: int
    order_id: str | None
    reason: str


@dataclass(slots=True)
class Report:
    kind: str
    rows: list[Row] = field(default_factory=list)
    failed: list[FailedRow] = field(default_factory=list)
    # Rows repeated with the same content inside the file.
    repeated: int = 0

    @property
    def total(self) -> int:
        return len(self.rows) + len(self.failed) + self.repeated


Cells = dict[str, str]


# --- cell helpers ------------------------------------------------------------------------------
def _clean(value: Any) -> str:
    """Flipkart wraps texts in quotes and prefixes SKUs with SKU:."""
    out = "" if value is None else str(value)
    return re.sub(r"\s+", " ", out.strip().strip('"').strip())


def _money(cells: Cells, col: str) -> Decimal:
    raw = _clean(cells.get(col)).replace(",", "")
    if raw in ("", "-", "NA"):
        return Decimal(0)
    try:
        value = Decimal(raw)
    except InvalidOperation as exc:
        raise RowError(f"'{col}' is not a number") from exc
    if not value.is_finite() or abs(value) >= Decimal("1e11"):
        raise RowError(f"'{col}' is not a usable number")
    return abs(value)


def _amount(cells: Cells, col: str) -> Decimal:
    return _money(cells, col).quantize(_CENT)


def _qty(cells: Cells, col: str) -> int:
    value = _money(cells, col)
    if value != value.to_integral_value() or value > 100_000:
        raise RowError(f"'{col}' is not a whole number")
    return int(value)


def _day(cells: Cells, col: str) -> date | None:
    raw = _clean(cells.get(col))
    if not raw:
        return None
    try:
        return date.fromisoformat(raw[:10])
    except ValueError as exc:
        raise RowError(f"'{col}' is not a date RMS can read: {raw[:30]}") from exc


def _finish(row: Row, stated_total: Decimal | None) -> Row:
    tax = row.cgst_amount + row.sgst_amount + row.igst_amount
    row.total_value = row.taxable_value + tax
    if abs(row.taxable_value * row.gst_pct / 100 - tax) > _TOLERANCE:
        row.flags.append("TAX_MISMATCH")
    if stated_total is not None and abs(stated_total - row.total_value) > _TOLERANCE:
        row.flags.append("TOTAL_DIFFERS")
    if row.event_type in ("SALE", "REFUND"):
        if row.qty < 1:
            raise RowError("The quantity is missing")
        if row.taxable_value <= 0:
            raise RowError("The taxable value is missing or zero")
        if not row.listing_id and not row.sku:
            raise RowError("The product id and SKU are missing")
    body = row.record()
    body.pop("content_hash")
    body.pop("payment_type")
    row.content_hash = hashlib.sha256(
        json.dumps(body, sort_keys=True, default=str).encode()
    ).hexdigest()
    return row


def _order_id(cells: Cells, col: str) -> str:
    value = _clean(cells.get(col))
    if not _ORDER_ID.match(value):
        raise RowError("The order id is missing or not valid")
    return value


# --- Flipkart ----------------------------------------------------------------------------------
FLIPKART_SHEET = "Sales Report"
_F_TAXABLE = "Taxable Value (Final Invoice Amount -Taxes)"
_F_SGST_RATE = "SGST Rate (or UTGST as applicable)"
_F_SGST = "SGST Amount (Or UTGST as applicable)"
_F_FINAL = "Final Invoice Amount (Price after discount+Shipping Charges)"
_F_EVENTS = {
    "sale": "SALE",
    "return": "REFUND",
    "cancellation": "CANCELLATION",
    "return cancellation": "REFUND_CANCELLED",
}
FLIPKART_COLUMNS = (
    "Order ID",
    "Order Item ID",
    "Product Title/Description",
    "FSN",
    "SKU",
    "HSN Code",
    "Event Type",
    "Event Sub Type",
    "Order Date",
    "Item Quantity",
    "Price before discount",
    "Total Discount",
    "Seller Share",
    "Bank Offer Share",
    "Shipping Charges",
    _F_FINAL,
    _F_TAXABLE,
    "IGST Rate",
    "IGST Amount",
    "CGST Rate",
    "CGST Amount",
    _F_SGST_RATE,
    _F_SGST,
    "Buyer Invoice ID",
    "Buyer Invoice Date",
    "Buyer Invoice Amount",
    "Customer's Delivery State",
)


FLIPKART_PAYMENT = "Order Type"
_F_PAYMENT = {"prepaid": "PREPAID", "postpaid": "POSTPAID", "partpaid": "PART_PAID"}


def flipkart_row(cells: Cells, source_row: int) -> Row:
    sub_type = _clean(cells.get("Event Sub Type"))
    event = _F_EVENTS.get(sub_type.lower())
    if event is None:
        raise RowError(f"Unknown event '{sub_type[:40]}'")
    order_id = _order_id(cells, "Order ID")
    item_ref = _clean(cells.get("Order Item ID"))
    doc_no = _clean(cells.get("Buyer Invoice ID"))
    if not item_ref or not doc_no:
        raise RowError("The order item id or the document number is missing")
    doc_date = _day(cells, "Buyer Invoice Date")
    if doc_date is None:
        raise RowError("The document date is missing")
    refund = event == "REFUND"
    row = Row(
        source_row=source_row,
        row_key=f"{item_ref}|{event}|{doc_no}",
        event_type=event,
        order_id=order_id,
        item_ref=item_ref,
        listing_id=_clean(cells.get("FSN")),
        sku=re.sub(r"^SKU:\s*", "", _clean(cells.get("SKU")), flags=re.IGNORECASE),
        product_title=_clean(cells.get("Product Title/Description"))[:300],
        hsn=_clean(cells.get("HSN Code")) or None,
        qty=_qty(cells, "Item Quantity"),
        order_date=_day(cells, "Order Date"),
        event_date=doc_date,
        invoice_no=None if refund else doc_no,
        invoice_date=None if refund else doc_date,
        marketplace_cn_no=doc_no if refund else None,
        marketplace_cn_date=doc_date if refund else None,
        ship_state=_clean(cells.get("Customer's Delivery State")) or None,
        gross_amount=_amount(cells, "Price before discount"),
        seller_discount=_amount(cells, "Seller Share"),
        platform_discount=_amount(cells, "Bank Offer Share"),
        shipping_amount=_amount(cells, "Shipping Charges"),
        taxable_value=_amount(cells, _F_TAXABLE),
        gst_pct=(
            _money(cells, "IGST Rate") + _money(cells, "CGST Rate") + _money(cells, _F_SGST_RATE)
        ).quantize(_CENT),
        cgst_amount=_amount(cells, "CGST Amount"),
        sgst_amount=_amount(cells, _F_SGST),
        igst_amount=_amount(cells, "IGST Amount"),
        total_value=Decimal(0),
        flags=[],
        source={c: v for c in FLIPKART_COLUMNS if (v := _clean(cells.get(c)))},
        payment_type=_F_PAYMENT.get(_clean(cells.get(FLIPKART_PAYMENT)).lower()),
    )
    return _finish(row, _amount(cells, "Buyer Invoice Amount"))


# --- Amazon ------------------------------------------------------------------------------------
_A_EVENTS = {
    "shipment": "SALE",
    "refund": "REFUND",
    "cancel": "CANCELLATION",
    "freereplacement": "FREE_REPLACEMENT",
}
AMAZON_COLUMNS = (
    "Transaction Type",
    "Order Id",
    "Shipment Id",
    "Shipment Item Id",
    "Shipment Date",
    "Order Date",
    "Quantity",
    "Item Description",
    "Asin",
    "Hsn/sac",
    "Sku",
    "Ship From State",
    "Ship To State",
    "Invoice Number",
    "Invoice Date",
    "Invoice Amount",
    "Tax Exclusive Gross",
    "Total Tax Amount",
    "Cgst Rate",
    "Sgst Rate",
    "Utgst Rate",
    "Igst Rate",
    "Compensatory Cess Tax",
    "Principal Amount",
    "Shipping Amount",
    "Item Promo Discount",
    "Shipping Promo Discount",
    "Cgst Tax",
    "Sgst Tax",
    "Utgst Tax",
    "Igst Tax",
    "Credit Note No",
    "Credit Note Date",
)


AMAZON_PAYMENT = "Payment Method Code"


def _amazon_payment(cells: Cells, event: str) -> str | None:
    """COD = paid on delivery. A replacement is not paid; "...POA" codes are not explained by
    Amazon's report, so they stay unknown."""
    code = _clean(cells.get(AMAZON_PAYMENT)).upper()
    if not code or event == "FREE_REPLACEMENT" or "POA" in code:
        return None
    return "POSTPAID" if code == "COD" else "PREPAID"


def amazon_row(cells: Cells, source_row: int) -> Row:
    kind = _clean(cells.get("Transaction Type"))
    event = _A_EVENTS.get(kind.lower())
    if event is None:
        raise RowError(f"Unknown transaction type '{kind[:40]}'")
    order_id = _order_id(cells, "Order Id")
    item_ref = _clean(cells.get("Shipment Item Id"))
    cn_no = _clean(cells.get("Credit Note No")) or None
    invoice_no = _clean(cells.get("Invoice Number")) or None
    if _money(cells, "Compensatory Cess Tax") != 0:
        raise RowError("The row has a compensation cess, which RMS does not calculate")
    refund = event == "REFUND"
    if refund and cn_no is None:
        raise RowError("The refund has no credit note number")
    cn_date = _day(cells, "Credit Note Date")
    invoice_date = _day(cells, "Invoice Date")
    event_date = cn_date or invoice_date or _day(cells, "Shipment Date")
    if event_date is None or not item_ref:
        raise RowError("The date or the shipment item id is missing")
    # "Igst Tax" / "Cgst Tax" ... are the tax BEFORE the promotional discounts. The tax of the
    # invoice (and of the refund) is "Total Tax Amount"; it is split by the rates of the row.
    rates = {t: _money(cells, f"{t} Rate") for t in ("Cgst", "Sgst", "Utgst", "Igst")}
    rate = sum(rates.values(), Decimal(0))
    tax = _amount(cells, "Total Tax Amount")
    igst = tax if rates["Igst"] > 0 else Decimal("0.00")
    cgst = (
        (tax * rates["Cgst"] / rate).quantize(_CENT, rounding=ROUND_HALF_UP)
        if rate > 0 and igst == 0
        else Decimal("0.00")
    )
    if tax > 0 and rate == 0:
        raise RowError("The row has GST but no GST rate")
    row = Row(
        source_row=source_row,
        row_key="|".join((order_id, item_ref, event, (cn_no if refund else invoice_no) or "")),
        event_type=event,
        order_id=order_id,
        item_ref=item_ref,
        listing_id=_clean(cells.get("Asin")),
        sku=_clean(cells.get("Sku")),
        product_title=_clean(cells.get("Item Description"))[:300],
        hsn=_clean(cells.get("Hsn/sac")) or None,
        qty=_qty(cells, "Quantity"),
        order_date=_day(cells, "Order Date"),
        event_date=event_date,
        invoice_no=invoice_no,
        invoice_date=invoice_date,
        marketplace_cn_no=cn_no,
        marketplace_cn_date=cn_date,
        ship_state=_clean(cells.get("Ship To State")) or None,
        gross_amount=_amount(cells, "Principal Amount"),
        seller_discount=_amount(cells, "Item Promo Discount")
        + _amount(cells, "Shipping Promo Discount"),
        platform_discount=Decimal(0),
        shipping_amount=_amount(cells, "Shipping Amount"),
        taxable_value=_amount(cells, "Tax Exclusive Gross"),
        gst_pct=(rate * 100).quantize(_CENT),
        cgst_amount=cgst,
        sgst_amount=tax - igst - cgst,
        igst_amount=igst,
        total_value=Decimal(0),
        flags=[],
        source={c: v for c in AMAZON_COLUMNS if (v := _clean(cells.get(c)))},
        payment_type=_amazon_payment(cells, event),
    )
    return _finish(row, _amount(cells, "Invoice Amount"))


# --- Amazon dates (DEC-118) --------------------------------------------------------------------
# Amazon writes 2026-12-29 19:20:33. A spreadsheet program that saves the .csv again rewrites that
# in the computer's own style (29/12/26 19:20). The order of day and month is taken from the whole
# file, never guessed: a wrong guess would put an invoice or credit note into another month.
_A_DATES = ("Shipment Date", "Order Date", "Invoice Date", "Credit Note Date")
_A_NUMBERS = frozenset(
    name
    for name in AMAZON_COLUMNS
    if name.endswith((" Amount", " Rate", " Tax", " Gross", " Discount"))
)
_LOCAL_DATE = re.compile(
    r"^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})"
    r"(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?: ?([AaPp])[Mm])?)?$"
)


def _local_date(value: str, *, day_first: bool) -> str | None:
    """The date in Amazon's own style; None when it is no such date. The time is kept as given."""
    found = _LOCAL_DATE.match(value)
    if found is None:
        return None
    a, _, b, y, hour, minute, second, half = found.groups()
    day, month = (a, b) if day_first else (b, a)
    hours = int(hour or 0)
    if half:
        if not 1 <= hours <= 12:
            return None
        hours = hours % 12 + (12 if half in "Pp" else 0)
    try:
        when = datetime(
            int(y) + (2000 if len(y) == 2 else 0),
            int(month),
            int(day),
            hours,
            int(minute or 0),
            int(second or 0),
        )
    except ValueError:
        return None
    if hour is None:
        return when.strftime("%Y-%m-%d")
    return when.strftime("%Y-%m-%d %H:%M:%S" if second else "%Y-%m-%d %H:%M")


def _day_comes_first(values: set[str]) -> bool:
    """Reads the order of day and month from all rewritten dates of the file together."""
    parts = [m for v in values if (m := _LOCAL_DATE.match(v))]
    day_first = any(int(m[1]) > 12 for m in parts)
    month_first = any(int(m[3]) > 12 for m in parts)
    if not day_first and not month_first:  # only days 1-12: a report has no dates in the future
        latest = (date.today() + timedelta(days=1)).isoformat()
        future = {
            order: any((_local_date(v, day_first=order) or "")[:10] > latest for v in values)
            for order in (True, False)
        }
        day_first, month_first = future[False], future[True]
    if day_first == month_first:
        raise ReportError(
            "The dates of this file were changed by another program (for example Excel) and it is "
            "not certain which number is the day and which is the month. Import the file exactly "
            "as downloaded from Amazon, without opening and saving it"
        )
    return day_first


def _amazon_lines(text: str, header: list[str]) -> Iterator[tuple[int, list[str]]]:
    """The data lines, with rewritten dates turned back into Amazon's own style."""
    columns = [header.index(name) for name in _A_DATES if name in header]

    def data() -> Iterator[list[str]]:
        reader = csv.reader(io.StringIO(text, newline=""))
        next(reader, None)
        return reader

    local = {
        value
        for line in data()
        for i in columns
        if i < len(line) and _LOCAL_DATE.match(value := _clean(line[i]))
    }
    day_first = _day_comes_first(local) if local else True
    for number, line in enumerate(data(), start=2):
        for i in columns:
            if i < len(line) and (value := _clean(line[i])) in local:
                line[i] = _local_date(value, day_first=day_first) or value
        yield number, line


def same_source(old: dict[str, str], new: dict[str, str]) -> bool:
    """The same record, written differently: one file lost the seconds of its times, or writes the
    amount 0 as 0.0. Numbers are compared as numbers in amount and rate columns only, never in ids.
    """

    def same(name: str) -> bool:
        a, b = sorted((old.get(name, ""), new.get(name, "")), key=len)
        if a == b:
            return True
        if name in _A_DATES:
            return len(a) in (10, 16) and b.startswith(a)
        if name in _A_NUMBERS and a and b:
            try:
                return Decimal(a) == Decimal(b)
            except InvalidOperation:
                return False
        return False

    return old != new and all(same(name) for name in old.keys() | new.keys())


# --- files -------------------------------------------------------------------------------------
def _open_zip(content: bytes) -> zipfile.ZipFile:
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ReportError("The file is damaged or not the expected type") from exc
    if sum(i.file_size for i in archive.infolist()) > MAX_UNPACKED_BYTES:
        raise ReportError("The file is too large when unpacked")
    return archive


def _read_member(source: BinaryIO, limit: int) -> bytes:
    """The declared size of a zip member is not trusted: stop reading at the limit."""
    data = source.read(limit + 1)
    if len(data) > limit:
        raise ReportError("The file is too large when unpacked")
    return data


def _collect(
    kind: str,
    header: list[str],
    needed: Iterable[str],
    lines: Iterator[tuple[int, Iterable[Any]]],
    parse: Callable[[Cells, int], Row],
    optional: str,
) -> Report:
    wanted = {name: header.index(name) for name in needed if name in header}
    missing = [name for name in needed if name not in wanted]
    if missing:
        raise ReportError(
            "This is not the expected report; missing column(s): " + ", ".join(missing[:8])
        )
    if optional in header:
        wanted[optional] = header.index(optional)
    report = Report(kind)
    seen: dict[str, Row] = {}
    clash: set[str] = set()
    for number, values in lines:
        cells_list = list(values)
        cells = {
            name: _clean(cells_list[i]) if i < len(cells_list) else "" for name, i in wanted.items()
        }
        if not any(cells.values()):
            continue
        if report.total >= MAX_ROWS:
            raise ReportError(f"The file has more than {MAX_ROWS} rows")
        order_id = next(iter(cells[c] for c in ("Order ID", "Order Id") if cells.get(c)), None)
        try:
            row = parse(cells, number)
        except RowError as exc:
            report.failed.append(FailedRow(number, order_id and order_id[:60], str(exc)))
            continue
        earlier = seen.get(row.row_key)
        if earlier is None:
            seen[row.row_key] = row
            report.rows.append(row)
        elif earlier.content_hash == row.content_hash:
            report.repeated += 1
        else:
            clash.add(row.row_key)
            report.failed.append(
                FailedRow(number, order_id, "The file holds this record twice with other values")
            )
    if clash:  # neither of the two is trusted
        for row in [r for r in report.rows if r.row_key in clash]:
            report.failed.append(
                FailedRow(
                    row.source_row,
                    row.order_id,
                    "The file holds this record twice with other values",
                )
            )
        report.rows = [r for r in report.rows if r.row_key not in clash]
    if report.total == 0:
        raise ReportError("The report has no data rows")
    return report


def parse_flipkart(content: bytes) -> Report | StatusReport:
    """Sales Report, Orders Report or Returns Report, told apart by the sheet (DEC-113)."""
    from app.modules.marketplace import flipkart_status as fs

    _open_zip(content).close()
    try:
        book = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except (KeyError, ValueError, OSError, zipfile.BadZipFile) as exc:
        raise ReportError("The file is not a readable Excel workbook (.xlsx)") from exc
    try:
        for name, kind in ((fs.ORDERS_SHEET, fs.ORDERS), (fs.RETURNS_SHEET, fs.RETURNS)):
            if name in book.sheetnames:
                return fs.parse_status_sheet(book[name], kind)
        if FLIPKART_SHEET not in book.sheetnames:
            raise ReportError(
                f"The workbook has no sheet '{FLIPKART_SHEET}', '{fs.ORDERS_SHEET}' or "
                f"'{fs.RETURNS_SHEET}'"
            )
        sheet: Any = book[FLIPKART_SHEET]
        sheet.reset_dimensions()  # Flipkart declares a wrong size: without this no row is read
        lines = enumerate(sheet.iter_rows(values_only=True), start=1)
        first = next(lines, None)
        header = [_clean(v) for v in first[1]] if first else []
        return _collect(
            "FLIPKART_SALES", header, FLIPKART_COLUMNS, lines, flipkart_row, FLIPKART_PAYMENT
        )
    finally:
        book.close()


def parse_amazon(content: bytes) -> Report:
    if content[:2] == b"PK":
        with _open_zip(content) as archive:
            names = [n for n in archive.namelist() if n.lower().endswith(".csv")]
            if len(names) != 1:
                raise ReportError("The zip must hold exactly one .csv report")
            with archive.open(names[0]) as member:
                content = _read_member(member, MAX_UNPACKED_BYTES // 4)  # type: ignore[arg-type]
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ReportError("The report is not a UTF-8 .csv file") from exc
    first_line = text.split("\n", 1)[0].lower()
    if "amazon-order-id" in first_line and "\t" in first_line:
        raise ReportError(
            "This is the All Orders report; it has no refund amounts or GST. Import the Merchant "
            "Tax Report (MTR) B2C / B2B instead"
        )
    try:
        reader = csv.reader(io.StringIO(text, newline=""))
        header = [_clean(v) for v in next(reader, [])]
        kind = "AMAZON_MTR_B2B" if "Customer Bill To Gstid" in header else "AMAZON_MTR_B2C"
        return _collect(
            kind,
            header,
            AMAZON_COLUMNS,
            _amazon_lines(text, header),
            amazon_row,
            AMAZON_PAYMENT,
        )
    except csv.Error as exc:
        raise ReportError("The report is not a readable .csv file") from exc


PARSERS: dict[str, Callable[[bytes], Report | StatusReport]] = {
    "AMAZON": parse_amazon,
    "FLIPKART": parse_flipkart,
}


def parse(marketplace: str, content: bytes) -> Report | StatusReport:
    """Top-level so that it can run in a separate process (large workbooks)."""
    return PARSERS[marketplace](content)
