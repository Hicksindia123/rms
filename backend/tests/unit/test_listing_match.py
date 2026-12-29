"""DEC-106: the system matches a listing only on clear evidence."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from app.modules.marketplace.listing_match import CHECK, SURE, ListingMatcher, Rules

NAMES = [
    "NEB-210 COMPRESSURE NEBULIZER",
    "N-810 DIGITAL BP MONITOR",
    "N-820A DIGITAL BP MONITOR",
    "N-850 DIGITAL BP MONITOR",
    "N-950 DIGITAL BP MONITOR",
    "401-R DIGITAL THERMOMETER",
    "DMT-401R FAST READ DIGITAL THERMOMETER",
    "DMT-416 DIGITAL THERMOMETER",
    "AM-08 (AIR MATTRESS)",
    "HOT WATER BOTTLE DELUXE",
    "HOT WATER BOTTLE PVC",
]
IDS: dict[str, UUID] = {n: uuid4() for n in NAMES}
R401 = "401-R DIGITAL THERMOMETER"
F401 = "DMT-401R FAST READ DIGITAL THERMOMETER"
AM08 = "AM-08 (AIR MATTRESS)"
DELUXE = "HOT WATER BOTTLE DELUXE"


def matcher(used: dict[str, int] | None = None) -> ListingMatcher:
    return ListingMatcher(
        [{"id": i, "name": n} for n, i in IDS.items()],
        {IDS[n]: c for n, c in (used or {}).items()},
        Rules({"DT": "DMT", "MT": "DMT", "NEBULIZER": "NEB"}, 3),
    )


@pytest.mark.parametrize(
    ("sku", "title", "seen", "used", "level", "product"),
    [
        # one model number, whatever the spelling
        ("NEBULIZER-210", "Hicks NEB-210 Machine", {}, {}, SURE, "NEB-210 COMPRESSURE NEBULIZER"),
        ("n 950 (PK01)", "Bp Monitor", {}, {}, SURE, "N-950 DIGITAL BP MONITOR"),
        ("bpm-001", "Hicks N 850 Dual User", {}, {}, SURE, "N-850 DIGITAL BP MONITOR"),
        # RMS holds the model twice: only the entry the gate uses, and only when it is clear
        ("MT-401R", "Fast read", {}, {R401: 4}, SURE, R401),
        ("MT-401R", "Fast read", {}, {}, CHECK, F401),
        (
            "MT-401R",
            "Fast read",
            {},
            {R401: 4, F401: 1},
            CHECK,
            F401,
        ),
        # SKU and title disagree: only when the returned goods settle it
        ("DT 401 R DIGITAL", "Hicks DMT 416 Fast Read", {R401: 3}, {R401: 3}, SURE, R401),
        ("DT 401 R DIGITAL", "Hicks DMT 416 Fast Read", {R401: 2}, {R401: 9}, CHECK, R401),
        ("N-850 PK01", "Hicks ORIGINAL N810 N-950 Bp", {}, {}, CHECK, None),
        # a model RMS does not have is never replaced by a similar one
        ("AM-10", "Hicks AM-10 Air Mattress", {AM08: 5}, {AM08: 9}, CHECK, AM08),
        ("N-820", "Hicks N-820 Bp Monitor", {}, {}, CHECK, "N-820A DIGITAL BP MONITOR"),
        # no model number: the returned goods, when they always agree
        ("RED_WATER_1750ML", "Hot Water Bag", {DELUXE: 3}, {}, SURE, DELUXE),
        ("RED_WATER_1750ML", "Hot Water Bag", {DELUXE: 2}, {}, CHECK, DELUXE),
        ("X", "Bag", {DELUXE: 8, "HOT WATER BOTTLE PVC": 1}, {}, CHECK, DELUXE),
        # the goods contradict the model number
        ("NEB-210", "", {AM08: 2}, {}, CHECK, AM08),
        # packs hold several pieces
        ("NEB-210", "Pack of 2", {}, {}, CHECK, "NEB-210 COMPRESSURE NEBULIZER"),
        ("NEB-210 PK02", "", {}, {}, CHECK, "NEB-210 COMPRESSURE NEBULIZER"),
        ("ZZ", "", {}, {}, CHECK, None),
    ],
)
def test_only_clear_evidence_matches(
    sku: str,
    title: str,
    seen: dict[str, int],
    used: dict[str, int],
    level: str,
    product: str | None,
) -> None:
    found = matcher(used).match(sku, title, {IDS[n]: c for n, c in seen.items()})
    assert (found.level, found.product_id) == (level, IDS[product] if product else None), found


def test_a_product_no_longer_active_is_ignored() -> None:
    assert matcher().match("ZZ", "", {uuid4(): 9}).product_id is None


def test_an_empty_product_list() -> None:
    empty = ListingMatcher([], {}, Rules({}, 3))
    assert empty.match("NEB-210", "Nebulizer Machine", {}).level == CHECK
