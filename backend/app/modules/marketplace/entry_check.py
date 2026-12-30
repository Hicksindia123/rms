"""DEC-112: was a gate entry typed correctly? Compared with the imported reports (pure functions).

A finding is a problem only when the entry contradicts the reports or the form of the platform's
order numbers. What the reports cannot tell yet is "not checked", never "correct".
"""

from __future__ import annotations

import re
import string
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

# problems
WRONG_PLATFORM = "WRONG_PLATFORM"
WRONG_ORDER_ID = "WRONG_ORDER_ID"
ORDER_MISSING = "ORDER_MISSING"
WRONG_PRODUCT = "WRONG_PRODUCT"
MORE_THAN_SOLD = "MORE_THAN_SOLD"
BEFORE_ORDER = "BEFORE_ORDER"
# not checked
NO_REPORT = "NO_REPORT"
NOT_IN_REPORT = "NOT_IN_REPORT"
LISTING_NOT_MATCHED = "LISTING_NOT_MATCHED"

_NOT_CHECKED = frozenset({NO_REPORT, NOT_IN_REPORT, LISTING_NOT_MATCHED})
_SOLD = ("SALE", "FREE_REPLACEMENT")


@dataclass(frozen=True, slots=True)
class Finding:
    code: str
    text: str

    @property
    def problem(self) -> bool:
        return self.code not in _NOT_CHECKED


@dataclass(slots=True)
class Lookup:
    """What the reports hold for one order id."""

    rows: list[dict[str, Any]] = field(default_factory=list)  # repository.order_rows
    elsewhere: str | None = None  # another marketplace that has exactly this order
    similar: list[dict[str, Any]] = field(default_factory=list)  # order_id, product_title
    ordered_on: date | None = None  # from the neighbouring order numbers
    due: bool = False  # the reports reach far enough: the order should be in them


def _day(d: date) -> str:
    return f"{d.day} {d:%b %Y}"


def variants(order_id: str) -> set[str]:
    """Every order id one typing mistake away: a character too many, missing, wrong or swapped."""
    s = order_id.upper()
    out = {s}
    for i in range(len(s) + 1):
        head, tail = s[:i], s[i:]
        out.update(head + c + tail for c in string.digits)
        if tail:
            out.add(head + tail[1:])
            out.update(head + c + tail[1:] for c in string.digits)
        if len(tail) > 1:
            out.add(head + tail[1] + tail[0] + tail[2:])
    out.discard(order_id)
    return out


def fits(platform: str, order_id: str, formats: dict[str, str]) -> bool | None:
    """None = no form is configured for the platform."""
    pattern = formats.get(platform)
    return None if pattern is None else re.fullmatch(pattern, order_id) is not None


def check(
    *,
    platform_code: str,
    order_id: str,
    entry_date: date,
    items: Iterable[dict[str, Any]],
    found: Lookup,
    formats: dict[str, str],
    labels: dict[str, str],
    has_report: bool,
) -> list[Finding]:
    """`items`: product_id, product_text, qty (a different product has no product_id and is not
    compared: the gate already recorded that the parcel held something else), other_packets
    (DEC-119: return_no and qty of the same item in other packets of the order)."""
    if found.rows:
        return _check_found(items, entry_date, found.rows)
    mine = labels.get(platform_code, platform_code)
    form_ok = fits(platform_code, order_id, formats)
    other = found.elsewhere or next(
        (
            p
            for p in sorted(formats)
            if not form_ok and p != platform_code and fits(p, order_id, formats)
        ),
        None,
    )
    if other:
        name = labels.get(other, other)
        return [Finding(WRONG_PLATFORM, f"Recorded as {mine}, but this is an order of {name}")]
    if found.similar:
        options = "; ".join(
            f"{s['order_id']} ({s['product_title']})" if s["product_title"] else s["order_id"]
            for s in found.similar[:3]
        )
        return [Finding(WRONG_ORDER_ID, f"Typing mistake? The report has {options}")]
    if form_ok is False:
        return [
            Finding(
                WRONG_ORDER_ID,
                f"This is not the form of a {mine} order number ({len(order_id)} characters)",
            )
        ]
    if not has_report:
        return [Finding(NO_REPORT, f"No {mine} report is imported")]
    if found.due and found.ordered_on:
        return [
            Finding(
                ORDER_MISSING,
                f"The number belongs to about {_day(found.ordered_on)}. The report covers those "
                "days, but the order is not in it",
            )
        ]
    return [Finding(NOT_IN_REPORT, f"The order is not in the imported {mine} reports yet")]


def _check_found(
    items: Iterable[dict[str, Any]], entry_date: date, rows: list[dict[str, Any]]
) -> list[Finding]:
    out: list[Finding] = []
    ordered = [r["order_date"] for r in rows if r["order_date"] is not None]
    if ordered and entry_date < min(ordered):
        out.append(
            Finding(BEFORE_ORDER, f"The entry date is before the order of {_day(min(ordered))}")
        )
    for item in items:
        if item["product_id"] is None:
            continue
        free = item.get("free_pieces")  # DEC-117: the free piece of a set
        if free is not None:
            if item["qty"] > free:
                out.append(
                    Finding(
                        MORE_THAN_SOLD,
                        f"Recorded {item['qty']} of {item['product_text']}, the set holds {free}",
                    )
                )
            continue
        mine = [r for r in rows if r["product_id"] == item["product_id"]]
        if not mine:
            unknown = [r["product_title"] or r["sku"] for r in rows if r["product_id"] is None]
            if unknown:
                names = ", ".join(dict.fromkeys(unknown))
                out.append(
                    Finding(
                        LISTING_NOT_MATCHED,
                        f"The report shows {names}; this listing is not matched to a product yet",
                    )
                )
            else:
                # the title shows a set (two products sold as one listing) to the reader
                names = ", ".join(
                    dict.fromkeys(f"{r['product_text']} ({r['product_title']})" for r in rows)
                )
                out.append(
                    Finding(
                        WRONG_PRODUCT, f"Recorded {item['product_text']}, the report shows {names}"
                    )
                )
            continue
        sold = sum(r["pieces"] for r in mine if r["event_type"] in _SOLD)
        packets = item.get("other_packets") or []
        total = item["qty"] + sum(p["qty"] for p in packets)
        if sold and total > sold:
            also = ", ".join(p["return_no"] for p in packets)
            out.append(
                Finding(
                    MORE_THAN_SOLD,
                    f"Recorded {total} of {item['product_text']}"
                    + (f" together with {also}" if also else "")
                    + f", the report shows {sold}",
                )
            )
    return out
