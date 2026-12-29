"""DEC-106: which RMS product is a marketplace listing? Pure functions, no guessing.

SURE needs clear evidence: the model number of the listing names exactly one RMS product, or the
gate recorded the same product on several returned orders of the listing. Anything that disagrees
(two models, a model RMS does not have, a pack) is CHECK: a product may be suggested, but a person
decides. The spellings and the number of returns needed come from the setting
`marketplace.listing_match`.
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any
from uuid import UUID

SURE = "SURE"
CHECK = "CHECK"

Code = tuple[str, str, str]  # family, number, suffix: ("NEB", "210", "")

_CODE = re.compile(
    r"(?<![A-Z0-9])([A-Z]{1,12})[\s-]{0,2}(\d{2,4})(?:[\s-]?([A-Z])(?=[\s).,|]|$))?(?![A-Z0-9])"
)
_BARE = re.compile(r"^(\d{3,4})[\s-]?([A-Z])(?![A-Z0-9])")  # "401-R DIGITAL THERMOMETER"
_NOISE = re.compile(r"_SPY\b|\(?\bPK0*1\b\)?\.?|\bHICKS\b")
_PACK = re.compile(r"\bCOMBO\b|\b(?:PACK|SET) OF 0*(?:[2-9]|[1-9]\d+)\b|\bPK0*(?:[2-9]|[1-9]\d+)\b")
_WORD = re.compile(r"[A-Z]{3,}")
_STOP = frozenset({"THE", "AND", "FOR", "WITH", "OTHER", "BRAND"})
_FAMILY_LETTERS = 4  # longer words before a number ("CUFF 30") are not a model family
_SUGGEST_FROM = 0.75


@dataclass(frozen=True, slots=True)
class Rules:
    aliases: dict[str, str]
    min_returns: int


@dataclass(frozen=True, slots=True)
class Proposal:
    level: str
    product_id: UUID | None
    reason: str


def _clean(value: str) -> str:
    return " ".join(_NOISE.sub(" ", value.upper()).split())


def _label(code: Code) -> str:
    return f"{code[0]}-{code[1]}{code[2]}".lstrip("-")


def _same_word(a: str, b: str) -> bool:
    return a == b or (min(len(a), len(b)) > 5 and SequenceMatcher(None, a, b).ratio() >= 0.85)


class ListingMatcher:
    """`products`: id, name. `used`: product id -> returned order lines the gate recorded."""

    def __init__(self, products: list[dict[str, Any]], used: dict[UUID, int], rules: Rules) -> None:
        self._rules = rules
        self._used = used
        self._codes: dict[Code, set[UUID]] = defaultdict(set)
        self._words: dict[UUID, frozenset[str]] = {}
        self._names: dict[UUID, str] = {p["id"]: p["name"] for p in products}
        for p in products:
            name = _clean(p["name"])
            self._words[p["id"]] = frozenset(_WORD.findall(name)) - _STOP
            for code in self._read(name):
                if len(code[0]) <= _FAMILY_LETTERS:
                    self._codes[code].add(p["id"])
            if bare := _BARE.match(name):
                self._codes[("", bare[1], bare[2])].add(p["id"])
        self._families = {c[0] for c in self._codes if c[0]}

    def _read(self, value: str) -> list[Code]:
        return [
            (self._rules.aliases.get(m[1], m[1]), m[2], m[3] or "") for m in _CODE.finditer(value)
        ]

    def _models(self, value: str) -> set[Code]:
        return {c for c in self._read(value) if c[0] in self._families}

    def _products(self, code: Code) -> set[UUID]:
        found = set(self._codes.get(code, ()))
        if code[2]:  # "401-R" is written without its family in RMS
            found |= self._codes.get(("", code[1], code[2]), set())
        return found

    def _one(self, found: set[UUID]) -> UUID | None:
        """The product, or among several RMS entries of one model the only one the gate uses."""
        if len(found) == 1:
            return next(iter(found))
        used = [p for p in found if self._used.get(p)]
        if len(used) == 1 and self._used[used[0]] >= self._rules.min_returns:
            return used[0]
        return None

    def _suggest(
        self, sku: str, title: str, models: set[Code], seen: dict[UUID, int]
    ) -> UUID | None:
        if seen:
            return max(seen, key=lambda p: (seen[p], str(p)))
        for code in models if len(models) == 1 else ():
            near = {
                p
                for (family, number, _), ids in self._codes.items()
                if family == code[0] and number.lstrip("0") == code[1].lstrip("0")
                for p in ids
            }
            if len(near) == 1:
                return next(iter(near))
        words = set(_WORD.findall(f"{sku} {title}"))
        scores: dict[UUID, tuple[float, int]] = {}
        for product_id, own in self._words.items():
            hits = sum(any(_same_word(w, x) for x in words) for w in own)
            if hits > 1:  # one shared word ("MONITOR") says nothing
                scores[product_id] = (hits / len(own), hits)
        ranked = sorted(scores.items(), key=lambda s: s[1], reverse=True)
        if (
            ranked
            and ranked[0][1][0] >= _SUGGEST_FROM
            and (len(ranked) == 1 or ranked[0][1] > ranked[1][1])
        ):
            return ranked[0][0]
        return None

    def match(self, sku: str, title: str, seen: dict[UUID, int]) -> Proposal:
        """`seen`: products the gate recorded on returned orders holding only this listing."""
        sku, title = _clean(sku), _clean(title)
        seen = {p: n for p, n in seen.items() if p in self._names}
        models = self._models(sku) | self._models(title)
        returns = sum(seen.values())
        always = next(iter(seen)) if len(seen) == 1 and returns >= self._rules.min_returns else None

        def check(reason: str) -> Proposal:
            return Proposal(CHECK, self._suggest(sku, title, models, seen), reason)

        if _PACK.search(f"{sku} {title}"):
            return check("Sold as a pack or combo: the pieces need a person")
        missing = sorted(_label(c) for c in models if not self._products(c))
        if missing:
            return check(f"Model {', '.join(missing)} is not in the RMS product list")
        if len(models) > 1:
            named = {p for c in self._models(sku) for p in self._products(c)}
            if always is not None and len(self._models(sku)) == 1 and always in named:
                return Proposal(
                    SURE, always, f"Model in the SKU, and the product of all {returns} returns"
                )
            names = ", ".join(sorted(_label(c) for c in models))
            return check(f"The listing names different models: {names}")
        if models:
            code = next(iter(models))
            product = self._one(self._products(code))
            if product is None:
                return check(f"RMS has {_label(code)} more than once")
            if sum(n for p, n in seen.items() if p != product) > 1:
                return check(f"Model {_label(code)}, but other products were recorded as returned")
            return Proposal(SURE, product, f"Same model number: {_label(code)}")
        if always is not None:
            return Proposal(SURE, always, f"The product of all {returns} returns of this listing")
        return check("No model number that RMS knows")
