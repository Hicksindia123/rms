"""DEC-104: match the refunded items of one return to the marketplace rows of its order.

Pure functions. Match by order id, then by the exact item (a listing confirmed as the product).
An unclear case is never decided here: it gets a status and waits for a person.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

MATCHED = "MATCHED"  # one clear answer
CONFIRMED = "CONFIRMED"  # decided by Accounts with a reason
ORDER_NOT_FOUND = "ORDER_NOT_FOUND"
ITEM_NOT_MATCHED = "ITEM_NOT_MATCHED"
REFUND_PENDING = "REFUND_PENDING"
AMBIGUOUS = "AMBIGUOUS"
QTY_DIFFERS = "QTY_DIFFERS"
REPLACEMENT_SENT = "REPLACEMENT_SENT"  # DEC-108: the return was replaced, not refunded
NO_REPORT = "NO_REPORT"  # sold outside Amazon / Flipkart: no report exists
READY = frozenset({MATCHED, CONFIRMED})

FREE_ITEM = "FREE_ITEM"  # basis of a credit note line (DEC-117)
_CENT = Decimal("0.01")
AMOUNTS = ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount")


@dataclass(slots=True)
class Use:
    """One line of the credit note: `pieces` of a marketplace row, or a manual value."""

    pieces: int
    basis: str
    amounts: dict[str, Decimal]
    gst_pct: Decimal
    row: dict[str, Any] | None = None
    reason: str | None = None

    @property
    def total(self) -> Decimal:
        return sum(self.amounts.values(), Decimal(0))


@dataclass(slots=True)
class ItemMatch:
    status: str
    uses: list[Use] = field(default_factory=list)


def share(row: dict[str, Any], pieces: int) -> dict[str, Decimal]:
    """The part of the row for `pieces`; same rounding as rms_private.issue_ecom_refund_cn."""
    whole = Decimal(row["pieces"])
    return {
        a: (Decimal(row[a]) * pieces / whole).quantize(_CENT, rounding=ROUND_HALF_UP)
        for a in AMOUNTS
    }


def manual_amounts(taxable: Decimal, gst_pct: Decimal, inter_state: bool) -> dict[str, Decimal]:
    def tax(divisor: int) -> Decimal:
        return (taxable * gst_pct / divisor).quantize(_CENT, rounding=ROUND_HALF_UP)

    zero = Decimal("0.00")
    return {
        "taxable_value": taxable.quantize(_CENT),
        "cgst_amount": zero if inter_state else tax(200),
        "sgst_amount": zero if inter_state else tax(200),
        "igst_amount": tax(100) if inter_state else zero,
    }


def match_free_item(qty: int, free: dict[str, Any], main: ItemMatch) -> ItemMatch:
    """DEC-117: the free piece of a set; its price is inside the credit of the main product."""
    if qty > free["pieces"]:
        return ItemMatch(QTY_DIFFERS)
    nothing = {a: Decimal("0.00") for a in AMOUNTS}
    reason = f"Free with {free['main_text']}"
    # Not clearer than the main product: without its credit the free piece has none either.
    status = MATCHED if main.status in READY else main.status
    return ItemMatch(status, [Use(qty, FREE_ITEM, nothing, Decimal(0), None, reason)])


def drop_cancelled_refunds(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A "Return Cancellation" takes back one refund of the same order item (the latest one before
    it): that refund gives no credit value."""
    refunds: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        if r["event_type"] == "REFUND":
            refunds[r["item_ref"]].append(r)
    dropped: set[UUID] = set()
    cancels = sorted(
        (r for r in rows if r["event_type"] == "REFUND_CANCELLED"), key=lambda r: r["event_date"]
    )
    for c in cancels:
        live = [r for r in refunds[c["item_ref"]] if r["id"] not in dropped]
        before = [r for r in live if r["event_date"] <= c["event_date"]] or live
        if before:
            dropped.add(max(before, key=lambda r: r["event_date"])["id"])
    return [r for r in rows if r["id"] not in dropped]


def replacements(rows: list[dict[str, Any]]) -> dict[UUID, str]:
    """Flipkart: refund row id -> item_ref of the replacement sent for it (one for one)."""
    live = drop_cancelled_refunds(rows)
    cancelled = {r["item_ref"] for r in rows if r["event_type"] == "CANCELLATION"}
    sales = [r for r in live if r["event_type"] == "SALE"]
    out: dict[UUID, str] = {}
    for refund in sorted(
        (r for r in live if r["event_type"] == "REFUND"),
        key=lambda r: (r["event_date"], r["item_ref"]),
    ):
        for s in sorted(sales, key=lambda r: r["item_ref"]):
            if (
                s["marketplace"] == "FLIPKART"
                and s["item_ref"] != refund["item_ref"]
                and s["item_ref"] not in cancelled
                and s["item_ref"] not in out.values()
                and (s["listing_id"], s["sku"]) == (refund["listing_id"], refund["sku"])
                and s["qty"] == refund["qty"]
                and refund["order_date"] is not None
                and s["order_date"] == refund["event_date"]
                and s["order_date"] > refund["order_date"]
            ):
                out[refund["id"]] = s["item_ref"]
                break
    return out


def _allocate(rows: list[dict[str, Any]], qty: int, reason: str | None) -> list[Use]:
    out: list[Use] = []
    left = qty
    for r in rows:
        pieces = min(left, r["free"])
        if pieces > 0:
            basis = "REFUND_ROW" if r["event_type"] == "REFUND" else "SALE_ROW"
            out.append(Use(pieces, basis, share(r, pieces), Decimal(r["gst_pct"]), r, reason))
            left -= pieces
    return out if left == 0 else []


def match_item(
    *,
    platform_has_report: bool,
    product_id: UUID | None,
    qty: int,
    rows: list[dict[str, Any]],
    choice: dict[str, Any] | None,
    shipped_again: bool = False,
    others: int = 0,
) -> ItemMatch:
    """`rows`: every row of the order, with product_id / pieces from the confirmed listing map
    (None = not confirmed) and `used` = pieces already credited. `shipped_again`: a General Return
    (DEC-113); a second shipment has its own sale and does not replace the credit of the first.
    `others` (DEC-119): pieces of the same item in other packets of the order, not credited yet."""
    if choice is not None and choice["manual_taxable"] is not None:
        gst = Decimal(choice["manual_gst_pct"])
        amounts = manual_amounts(
            Decimal(choice["manual_taxable"]), gst, bool(choice["is_inter_state"])
        )
        return ItemMatch(CONFIRMED, [Use(qty, "MANUAL", amounts, gst, None, choice["reason"])])
    if not platform_has_report:
        return ItemMatch(NO_REPORT)
    if not rows:
        return ItemMatch(ORDER_NOT_FOUND)
    live = []
    for r in drop_cancelled_refunds(rows):
        if r["pieces"] is not None and r["event_type"] in ("REFUND", "SALE"):
            live.append({**r, "free": r["pieces"] - r["used"]})
    if choice is not None:
        chosen = [r for r in live if r["id"] in set(choice["transaction_ids"])]
        uses = _allocate(chosen, qty, choice["reason"])
        if uses and len(chosen) == len(set(choice["transaction_ids"])):
            return ItemMatch(CONFIRMED, uses)
        # The chosen rows no longer cover the quantity (credited elsewhere, refund taken back).
    mine = [r for r in live if product_id is not None and r["product_id"] == product_id]
    if not mine:
        return ItemMatch(ITEM_NOT_MATCHED)
    refunds = [r for r in mine if r["event_type"] == "REFUND" and r["free"] > 0]
    if not refunds:
        return ItemMatch(REFUND_PENDING)
    replaced = {} if shipped_again else replacements(mine)
    refunds = [r for r in refunds if r["id"] not in replaced]
    if not refunds:
        return ItemMatch(REPLACEMENT_SENT)
    if sum(r["free"] for r in refunds) in (qty, qty + others):
        return ItemMatch(MATCHED, _allocate(refunds, qty, None))
    if len(refunds) == 1:
        return ItemMatch(QTY_DIFFERS)
    return ItemMatch(AMBIGUOUS)
