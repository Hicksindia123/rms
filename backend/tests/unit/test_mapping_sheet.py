"""DEC-107: reading the mapping sheet and comparing it with the imported listings."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest

from app.modules.marketplace.mapping_sheet import Reading, SheetError, compare, read_sheet

HEAD = "Matched SKU's,Flipkart's SKU\n"
A, B, TWIN = uuid4(), uuid4(), uuid4()
PRODUCTS = [
    {"id": A, "code": "ITM-1", "name": "NEB-210 NEBULIZER"},
    {"id": B, "code": "ITM-2", "name": "HOT WATER BOTTLE DELUXE"},
    {"id": TWIN, "code": "ITM-3", "name": "AM-08 MATTRESS"},
]


def listing(sku: str, *titles: str, product: UUID | None = None) -> dict[str, Any]:
    return {
        "marketplace": "FLIPKART",
        "listing_id": f"L-{sku}",
        "sku": sku,
        "product_title": titles[0],
        "titles": list(titles),
        "product_id": product,
    }


def run(
    body: str, *listings: dict[str, Any], head: str = HEAD, names: dict[str, str] | None = None
) -> Reading:
    return compare(read_sheet((head + body).encode()), list(listings), PRODUCTS, names or {})


def test_one_row_per_sale_and_other_punctuation() -> None:
    row = 'NEB-210 Nebulizer,"""""""Hicks Neb Kids & Adults | Red Blue"""""""\n'
    content = (HEAD + row * 500).encode()
    assert (read_sheet(content).rows_read, len(read_sheet(content).rows)) == (500, 1)
    got = run(row * 3, listing("N1", "Hicks Neb, Kids & Adults | Red, Blue"))
    assert [(r["sku"], r["product_id"], r["pieces_per_unit"]) for r in got.new] == [("N1", A, 1)]


def test_an_older_title_and_the_sku_also_find_the_listing() -> None:
    old = listing("N1", "New title", "Old title")
    assert run("NEB-210 NEBULIZER,Old title\n", old).new[0]["product_id"] == A
    assert run("NEB-210 NEBULIZER,n1\n", old).new[0]["product_id"] == A
    # two rows for one listing that agree are one answer
    assert len(run("NEB-210 NEBULIZER,Old title\nNEB-210 NEBULIZER,N1\n", old).new) == 1


def test_an_agreed_name_goes_before_the_rms_name() -> None:
    names = {"Both side ribbed": "ITM-2", "AM-08 MATTRESS": "ITM-1"}
    got = run(
        "BOTH SIDE RIBBED,T1\nAM-08 MATTRESS,T2\n",
        listing("S1", "T1"),
        listing("S2", "T2"),
        names=names,
    )
    assert [(r["product_id"], r["settled"]) for r in got.new] == [(B, True), (A, True)]
    assert run("NEB-210 NEBULIZER,T1\n", listing("S1", "T1")).new[0]["settled"] is False
    bad = run("BOTH SIDE RIBBED,T1\n", listing("S1", "T1"), names={"Both side ribbed": "ITM-9"})
    assert bad.new == [] and "ITM-9 is not in RMS" in bad.problems[0]["reason"]


def test_an_existing_match_is_only_reported() -> None:
    got = run(
        "NEB-210 NEBULIZER,T1\nNEB-210 NEBULIZER,T2\nUNKNOWN,T3\n",
        listing("S1", "T1", product=A),
        listing("S2", "T2", product=B),
        listing("S3", "T3", product=B),
    )
    assert got.new == [] and got.problems == [] and got.already_matched == 2
    assert [r["sku"] for r in got.different] == ["S2"]


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        ("NEB-210 + BOTTLE,T1\n", "RMS has no product named"),
        (",T1\n", "names no product"),
        ("NEB-210 NEBULIZER,T1\nHOT WATER BOTTLE DELUXE,T1\n", "several answers"),
    ],
)
def test_unclear_rows_are_problems(body: str, reason: str) -> None:
    got = run(body, listing("S1", "T1"))
    assert got.new == [] and reason in got.problems[0]["reason"]


def test_item_code_and_pieces_columns() -> None:
    head = "RMS item code,Pieces,Flipkart SKU\n"
    ok = run("itm-2,3,T1\n", listing("S1", "T1"), head=head)
    assert (ok.new[0]["product_id"], ok.new[0]["pieces_per_unit"]) == (B, 3)
    for body, reason in (("ITM-7,1,T1\n", "ITM-7 is not in RMS"), ("ITM-2,x,T1\n", "Pieces")):
        assert reason in run(body, listing("S1", "T1"), head=head).problems[0]["reason"]


def test_a_product_name_rms_has_twice() -> None:
    twice = [*PRODUCTS, {"id": uuid4(), "code": "ITM-4", "name": "neb 210 nebulizer"}]
    got = compare(
        read_sheet((HEAD + "NEB-210 NEBULIZER,T1\n").encode()), [listing("S1", "T1")], twice, {}
    )
    assert "more than once" in got.problems[0]["reason"]


def test_titles_not_imported_are_listed() -> None:
    assert run("NEB-210 NEBULIZER,Elsewhere\n", listing("S1", "T1")).not_imported == ["Elsewhere"]


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b"PK\x03\x04...", "Excel workbook"),
        (b"", "first row"),
        (b"a,b\n1,2\n", "first row"),
        (HEAD.encode(), "no rows"),
        (HEAD.encode() + b"x," + b"y" * 200_000, "not a readable CSV"),
    ],
)
def test_files_that_cannot_be_used(content: bytes, message: str) -> None:
    with pytest.raises(SheetError, match=message):
        read_sheet(content)


def test_excels_own_encoding() -> None:
    rows = read_sheet((HEAD + "NEB,Nebulizer \u2013 Adults\n").encode("cp1252")).rows
    assert rows[0].listing == "Nebulizer \u2013 Adults"
