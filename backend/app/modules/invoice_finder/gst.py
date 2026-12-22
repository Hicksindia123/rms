"""DEC-93 GST: learn the GST % of each product per GST period from the invoices' Bill Amounts.

The sheet has no tax column: Rate and the line value ("Total value of order") are before tax, and
only the invoice's Bill Amount includes GST - on some bills. Pure functions, no database.

* Period: the configured rate-change dates split time (default the GST rate cut of 22 Sep 2025);
  a line belongs to the period of its bill date (period_start None = before the first date).
* A bill SHOWS tax when its Bill Amount exceeds the sum of its line values by more than the
  round-off tolerance (bills with several Bill Amounts / dates / parties are never used).
* Single-product bill: Bill Amount = line total x (1 + slab/100) within the tolerance -> that slab
  for (product, period). Two different slabs for the same (product, period) = conflict: not learned.
* Several products: when exactly one product of the bill is still unknown, the tax left after the
  known products' tax must match a slab on that product's value -> learned (repeated until stable).
* Each line then gets the rate of its (product, period): basis BILL when its own bill's Bill Amount
  confirms the rates of all its lines, LEARNED otherwise; None when the rate cannot be learned.
* A bill whose Bill Amount = line total + the GST of its lines is not an inconsistency: its
  INV_TOTAL_MISMATCH flag is removed (the difference is the tax).
Nothing is guessed: a rate is only ever a configured slab proven by at least one Bill Amount.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from app.modules.invoice_finder.csv_import import ParsedLine

_HUNDRED = Decimal(100)
_MAX_PASSES = 10
_Key = tuple[str, date | None]
_BILL_FLAGS = ("INV_MULTI_PARTY", "INV_MULTI_DATE", "INV_MULTI_AMOUNT")


@dataclass(frozen=True, slots=True)
class GstConfig:
    rate_change_dates: tuple[date, ...]
    slabs: tuple[Decimal, ...]
    tolerance: Decimal


@dataclass(frozen=True, slots=True)
class GstStats:
    learned_rates: int
    conflicting: int
    lines_with_gst: int
    lines_without_gst: int


def period_start(d: date, change_dates: tuple[date, ...]) -> date | None:
    start: date | None = None
    for c in sorted(change_dates):
        if c <= d:
            start = c
    return start


def _match(base: Decimal, tax: Decimal, cfg: GstConfig) -> Decimal | None:
    """The slab s with base x s/100 == tax within the tolerance (the closest one)."""
    if base <= 0:
        return None
    best: tuple[Decimal, Decimal] | None = None
    for s in cfg.slabs:
        diff = abs(base * s / _HUNDRED - tax)
        if diff <= cfg.tolerance and (best is None or diff < best[0]):
            best = (diff, s)
    return best[1] if best else None


def learn_gst(lines: list[ParsedLine], cfg: GstConfig) -> GstStats:
    for ln in lines:
        ln.gst_period_start = period_start(ln.bill_date, cfg.rate_change_dates)
        ln.gst_pct = None
        ln.gst_basis = None

    # Usable bills: one Bill Amount, one date, one party, every line value known, tax visible.
    bills: list[tuple[list[ParsedLine], Decimal]] = []
    by_bill: dict[str, list[ParsedLine]] = defaultdict(list)
    for ln in lines:
        by_bill[ln.bill_no].append(ln)
    for group in by_bill.values():
        if any(f in group[0].flags for f in _BILL_FLAGS):
            continue
        amount = group[0].bill_amount
        if amount is None or any(ln.line_value is None for ln in group):
            continue
        total = sum((ln.line_value or Decimal(0) for ln in group), Decimal(0))
        tax = amount - total
        if tax > cfg.tolerance:
            bills.append((group, tax))

    votes: dict[_Key, set[Decimal]] = defaultdict(set)

    def value_by_key(group: list[ParsedLine]) -> dict[_Key, Decimal]:
        out: dict[_Key, Decimal] = defaultdict(Decimal)
        for ln in group:
            out[(ln.product_key, ln.gst_period_start)] += ln.line_value or Decimal(0)
        return out

    for group, tax in bills:
        values = value_by_key(group)
        if len(values) == 1:
            ((key, base),) = values.items()
            slab = _match(base, tax, cfg)
            if slab is not None:
                votes[key].add(slab)
    conflicting = {k for k, v in votes.items() if len(v) > 1}
    learned: dict[_Key, Decimal] = {k: next(iter(v)) for k, v in votes.items() if len(v) == 1}

    for _ in range(_MAX_PASSES):
        added = False
        for group, tax in bills:
            values = value_by_key(group)
            unknown = [k for k in values if k not in learned]
            if len(unknown) != 1 or unknown[0] in conflicting:
                continue
            key = unknown[0]
            known_tax = sum(
                (v * learned[k] / _HUNDRED for k, v in values.items() if k != key), Decimal(0)
            )
            slab = _match(values[key], tax - known_tax, cfg)
            if slab is not None:
                learned[key] = slab
                added = True
        if not added:
            break

    confirmed_bills: set[str] = set()
    for group, tax in bills:
        values = value_by_key(group)
        if all(k in learned for k in values):
            expected = sum((v * learned[k] / _HUNDRED for k, v in values.items()), Decimal(0))
            if abs(expected - tax) <= cfg.tolerance:
                confirmed_bills.add(group[0].bill_no)

    with_gst = 0
    for ln in lines:
        rate = learned.get((ln.product_key, ln.gst_period_start))
        if rate is None:
            continue
        ln.gst_pct = rate
        ln.gst_basis = "BILL" if ln.bill_no in confirmed_bills else "LEARNED"
        with_gst += 1
    for ln in lines:
        if ln.bill_no in confirmed_bills and "INV_TOTAL_MISMATCH" in ln.flags:
            ln.flags.remove("INV_TOTAL_MISMATCH")
    return GstStats(
        learned_rates=len(learned),
        conflicting=len(conflicting),
        lines_with_gst=with_gst,
        lines_without_gst=len(lines) - with_gst,
    )
