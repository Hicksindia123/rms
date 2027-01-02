"""Online returns goods flow (DEC-121, management request 2026-12-31). Replaces the Technician flow
of DEC-109 / DEC-111.

  Online Gate User      quality of every piece (Good, Damaged, Other Brand, Wrong/Different)
  E-Commerce Executive  slips of a date (printed per category, DEC-122), then HANDOVER GOODS:
                        Good -> Packaging, all other pieces -> Intermediate Store RI
  Packaging             received = packaged + Packaging Not Available; packaged -> Main Store
  Main Store            counts in; missing pieces stay a discrepancy until they are resolved
  Intermediate Store RI ledger per return and quality; eligible damaged pieces go to a vendor
  Accounts              Main Store qty against Credit Note qty, posted by head at value 0

* A Credit Note never proves that the store has the goods; the two numbers are compared.
* DEC-124: Wrong Product under our product A is another product of ours, B. The return keeps A, the
  goods are B in their own condition (`_pieces`); Accounts sees A short and B extra.
* Stock (rms_move_stock) starts when Packaging or RI count the goods in. Only pieces of our product
  are stock. Other Brand and Wrong/Different pieces are counted in the RI ledger only.
* An adjustment is a posting for the accounts books; it moves no stock.
Every rule is repeated in the DB (migration 20261231000100). DEC-51: no ownership lock.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import (
    Conflict,
    NotFound,
    PermissionDenied,
    ServiceUnavailable,
    ValidationFailed,
)
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.inventory import ledger_service
from app.modules.online_returns import documents
from app.modules.online_returns import repository as repo
from app.modules.online_returns import schemas as s
from app.shared.branding import template_logo

log = structlog.get_logger(__name__)

REF_TYPE = "ECOM_ONLINE_RETURN"
LIST_LIMIT = 200
LEDGER_LIMIT = 500
SET_QUALITY = "ECOM_ITEM_QUALITY"
# DEC-123: what the forms offer and accept, by product type (codes of ECOM_ITEM_QUALITY).
SET_QUALITY_OURS = "ECOM_QUALITY_OURS"
SET_QUALITY_DIFFERENT = "ECOM_QUALITY_DIFFERENT"
SET_STAGE = "ECOM_GOODS_STAGE"
SET_HEAD = "ECOM_ADJUSTMENT_HEAD"
SET_SLIP = "ECOM_SLIP_CATEGORY"
SET_PRODUCT_TYPE = "ECOM_PRODUCT_TYPE"
SLIP_WIDTH = ("ecommerce_slip_width_mm", 80, 50, 110)
GOOD, DAMAGED = "GOOD", "DAMAGED"
NOT_OURS = ("OTHER_BRAND", "WRONG_PRODUCT")
# DEC-122: printed slip, suffix of its number, qualities on it.
SLIP_CATEGORIES: tuple[tuple[s.SlipCategory, str, tuple[str, ...]], ...] = (
    ("GOOD", "G", (GOOD,)),
    ("DAMAGED", "D", (DAMAGED,)),
    ("DIFFERENT", "W", NOT_OURS),
)
LOC_PACK = ("ecommerce_packaging_location_code", "DEPT_REPACKAGING")
LOC_PNA = ("ecommerce_pna_location_code", "ECOM_PACKAGING_PENDING")
LOC_STORE = ("ecommerce_issue_location_code", "MAIN_STORE")
LOC_RI = ("ecommerce_ri_goods_location_code", "ECOM_RI_GOODS")
LOC_VENDOR = ("ecommerce_vendor_location_code", "DEPT_SEND_TO_VENDOR")

Row = dict[str, Any]
Errors = dict[str, list[str]]


def _labels(session: Session, set_code: str) -> dict[str, str]:
    return {o["code"]: o["label"] for o in repo.options(session, set_code)}


def _pick(model: type[BaseModel], row: Row, **extra: Any) -> Any:
    return model(**{k: row[k] for k in model.model_fields if k in row}, **extra)


def _raise(errors: Errors) -> None:
    if errors:
        raise ValidationFailed(next(iter(errors.values()))[0], details=errors)


def _other_key(item: Row) -> str:
    return str(item["product_id"] or "x:" + str(item["product_name"]).strip().lower())


class OnlineReturnsService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ================================================================ dates ==================
    def days(
        self, actor: CurrentUser, *, date_from: date | None, date_to: date | None, open_only: bool
    ) -> s.DaysOut:
        with self._uow.transaction(actor.id) as session:
            stages = repo.options(session, SET_STAGE)
            can = self._can(session, actor)
            return s.DaysOut(
                qualities=[s.OptionOut(**o) for o in repo.options(session, SET_QUALITY)],
                stages=[s.OptionOut(**o) for o in stages],
                days=[
                    self._day(r, {o["code"]: o["label"] for o in stages}, can)
                    for r in self._board(session, date_from, date_to, open_only=open_only)
                ],
            )

    @staticmethod
    def _board(
        session: Session, first: date | None, last: date | None, *, open_only: bool = False
    ) -> list[Row]:
        found = repo.date_range(session)
        if found["first"] is None:
            return []
        return repo.board(
            session,
            first or found["first"],
            last or found["last"],
            open_only=open_only,
            limit=LIST_LIMIT,
        )

    @staticmethod
    def _can(session: Session, actor: CurrentUser) -> s.CanOut:
        return s.CanOut(
            **{k: repo.may(session, actor.id, k.upper()) for k in s.CanOut.model_fields}
        )

    @staticmethod
    def _day(r: Row, labels: dict[str, str], can: s.CanOut) -> s.DayOut:
        act = (
            (can.quality and r["wait_quality"] > 0)
            or (can.executive and r["wait_executive"] > 0)
            or (can.packaging and r["wait_packaging"] + r["not_available"] > 0)
            or (can.ri and r["wait_ri"] > 0)
            or (can.store and r["wait_store"] + r["discrepancy"] > 0)
            or (can.accounts and r["stage"] == "ACCOUNTS")
        )
        out: s.DayOut = _pick(
            s.DayOut, r, stage_label=labels.get(r["stage"], r["stage"]), can_act=act
        )
        return out

    def detail(self, actor: CurrentUser, day: date) -> s.DayDetailOut:
        with self._uow.transaction(actor.id) as session:
            return self._detail(session, actor, day)

    def _detail(self, session: Session, actor: CurrentUser, day: date) -> s.DayDetailOut:
        rows = repo.board(session, day, day, open_only=False, limit=1)
        if not rows:
            raise NotFound("No online returns were recorded on this date", code="ECOM_NO_DATE")
        row = rows[0]
        can = self._can(session, actor)
        base = self._day(row, _labels(session, SET_STAGE), can)
        batch = row["batch_id"]
        items = repo.items(session, day=day)
        lines: dict[UUID, list[Row]] = defaultdict(list)
        for ln in repo.transfer_lines(session, batch_id=batch) if batch else []:
            lines[ln["transfer_id"]].append(ln)
        return s.DayDetailOut(
            **base.model_dump(),
            qualities=[s.OptionOut(**o) for o in repo.options(session, SET_QUALITY)],
            quality_choices=self.quality_choices(session),
            can=can,
            items=[
                _pick(
                    s.ItemOut,
                    i,
                    is_ours=i["product_id"] is not None,
                )
                for i in items
            ],
            slip_groups=[]
            if batch or row["stage"] == "OLD_FLOW"
            else [
                s.SlipGroupOut(
                    key=key,
                    product_code=g[0]["product_code"],
                    product_name=g[0]["product_name"],
                    quality_code=g[0]["quality_code"],
                    qty=sum(p["qty"] for p in g),
                    returns=len({p["return_id"] for p in g}),
                )
                for key, g in self._groups(items).items()
            ],
            slips=[_pick(s.SlipOut, x) for x in repo.slips(session, batch)] if batch else [],
            category_slips=[]
            if row["stage"] == "OLD_FLOW"
            else [
                _pick(s.CategorySlipOut, c)
                for c in self._category_slips(session, items, batch, row["batch_no"])
            ],
            packaging=[_pick(s.PackagingOut, x) for x in repo.packaging_lines(session, batch)]
            if batch
            else [],
            transfers=[
                _pick(s.TransferOut, t, lines=[_pick(s.TransferLineOut, x) for x in lines[t["id"]]])
                for t in repo.transfers(session, batch)
            ]
            if batch
            else [],
            ri_entries=[self._entry(e) for e in repo.ri_entries(session, batch_id=batch)]
            if batch
            else [],
        )

    # ================================================================ quality ================
    @staticmethod
    def quality_choices(session: Session) -> s.QualityChoicesOut:
        return s.QualityChoicesOut(
            ours=[s.OptionOut(**o) for o in repo.active_options(session, SET_QUALITY_OURS)],
            different=[
                s.OptionOut(**o) for o in repo.active_options(session, SET_QUALITY_DIFFERENT)
            ],
        )

    @staticmethod
    def checked_qualities(
        session: Session,
        name: str,
        *,
        is_ours: bool,
        product_id: UUID | None,
        choices: s.QualityChoicesOut,
        qty: int,
        given: Sequence[s.QualityQtyIn],
        fail: Callable[[str], None],
        correction: bool = False,
    ) -> list[Row]:
        """Every piece of a product has exactly one quality (also used by the gate entry).
        DEC-124: Wrong Product names the product of ours that was received instead; only a
        `correction` after the handover may say in words that the article is not ours."""
        codes = [q.quality_code for q in given]
        offered = {o.code: o.label for o in (choices.ours if is_ours else choices.different)}
        if not given:
            fail(f"{name}: choose the quality")
        elif len(set(codes)) != len(codes):
            fail(f"{name}: each quality is entered once")
        elif sum(q.qty for q in given) != qty:
            fail(f"{name}: the qualities must add up to {qty}, not {sum(q.qty for q in given)}")
        elif any(c not in offered for c in codes):
            fail(f"{name}: choose one of {', '.join(offered.values())}")
        rows: list[Row] = []
        for q in given:
            row: Row = {
                "quality_code": q.quality_code,
                "qty": q.qty,
                "found_desc": None,
                "found": [],
            }
            rows.append(row)
            if not is_ours or q.quality_code not in NOT_OURS:
                continue
            if not q.found:
                row["found_desc"] = q.found_desc
                if not correction:
                    fail(f"{name}: choose our product that was received instead")
                elif len(q.found_desc or "") < 3:
                    fail(f"{name}: say what was received instead of our product")
                continue
            if len({(f.product_id, f.quality_code) for f in q.found}) != len(q.found):
                fail(f"{name}: each received product is entered once per quality")
            elif sum(f.qty for f in q.found) != q.qty:
                fail(f"{name}: the received products must add up to {q.qty}")
            texts = []
            for f in q.found:
                product = repo.active_product(session, f.product_id)
                if product is None:
                    fail(f"{name}: the received product is not active in the product master")
                    continue
                if f.product_id == product_id:
                    fail(f"{name}: the received product is the one we sent; record it as Good")
                row["found"].append({**product, "quality_code": f.quality_code, "qty": f.qty})
                texts.append(
                    f"{product['product_name']} ({product['product_code']}) x {f.qty}, "
                    f"{offered.get(f.quality_code, f.quality_code)}"
                )
            row["found_desc"] = "; ".join(texts)[:300] or None
        return rows

    @staticmethod
    def _pieces(item: Row) -> list[Row]:
        """The pieces of a product as goods. DEC-124: a piece that came instead of our product is
        the received product in its own condition."""
        out: list[Row] = []
        for q in item["qualities"]:
            plain = {k: v for k, v in q.items() if k != "found"}
            for f in q["found"]:
                out.append({**item, **f, "found_desc": None, "instead_of": item["product_name"]})
            if not q["found"]:
                out.append({**item, **plain, "instead_of": None})
        for p in out:  # ids inside the JSON of the query are text
            p["product_id"] = UUID(str(p["product_id"])) if p["product_id"] else None
        return out

    @staticmethod
    def store_qualities(
        session: Session,
        *,
        return_id: UUID,
        item_id: UUID,
        before: list[Row],
        rows: list[Row],
        source: str,
        reason: str | None = None,
    ) -> None:
        repo.replace_qualities(
            session,
            {"id": item_id, "return_id": return_id, "before": before},
            rows,
            source=source,
            reason=reason,
        )

    def record_qualities(
        self, actor: CurrentUser, day: date, payload: s.QualitiesIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Record, or before the carton slips change, the quality of returns already entered."""

        def work(session: Session) -> None:
            if repo.date_closed(session, day):
                raise Conflict(
                    "The goods of this date are already on carton slips; the Admin corrects them",
                    code="ECOM_INVALID_STATE",
                )
            ids = [i.item_id for i in payload.items]
            found = {i["item_id"]: i for i in repo.items(session, day=day, item_ids=ids)}
            if len(set(ids)) != len(ids) or set(ids) != set(found):
                raise ValidationFailed(
                    "A product on the list does not belong to this date; load the page again",
                    code="ECOM_ITEM_UNKNOWN",
                )
            repo.lock_returns(session, sorted({i["return_id"] for i in found.values()}, key=str))
            errors: Errors = {}
            choices = self.quality_choices(session)
            for given in payload.items:
                item = found[given.item_id]
                key = f"items.{given.item_id}"
                rows = self.checked_qualities(
                    session,
                    f"{item['return_no']} {item['product_name']}",
                    is_ours=item["product_id"] is not None,
                    product_id=item["product_id"],
                    choices=choices,
                    qty=item["qty"],
                    given=given.qualities,
                    fail=lambda m, key=key: errors.setdefault(key, []).append(m),  # type: ignore[misc]
                )
                if item["return_status"] == "CLOSED":
                    errors.setdefault(key, []).append(f"{item['return_no']} is closed")
                changed = bool(item["qualities"])
                if changed and len(payload.reason or "") < 3:
                    errors.setdefault("reason", []).append(
                        "Give the reason for changing a recorded quality"
                    )
                if not errors:
                    self.store_qualities(
                        session,
                        return_id=item["return_id"],
                        item_id=item["item_id"],
                        before=item["qualities"],
                        rows=rows,
                        source="REVIEW",
                        reason=payload.reason if changed else None,
                    )
            _raise(errors)
            log.info("ecom_quality_recorded", day=str(day), items=len(ids))

        return self._on_day(actor, "QUALITY", day, idem, work)

    # ================================================================ carton slips ===========
    @classmethod
    def _groups(cls, items: list[Row]) -> dict[str, list[Row]]:
        """One group per product and quality; a slip never mixes two of them."""
        groups: dict[str, list[Row]] = {}
        for i in items:
            if i["return_status"] == "CLOSED":
                continue
            for p in cls._pieces(i):
                groups.setdefault(f"{_other_key(p)}|{p['quality_code']}", []).append(p)
        order = (GOOD, DAMAGED, *NOT_OURS)
        return dict(
            sorted(
                groups.items(),
                key=lambda kv: (order.index(kv[1][0]["quality_code"]), kv[1][0]["product_name"]),
            )
        )

    @classmethod
    def _category_slips(
        cls, session: Session, items: list[Row], batch: UUID | None, batch_no: str | None
    ) -> list[Row]:
        """DEC-122: what each category holds now, from the recorded qualities (corrections too)."""
        labels = _labels(session, SET_SLIP)
        cartons = repo.slips(session, batch) if batch else []
        prints = repo.category_prints(session, batch) if batch else {}
        # A piece already in the RI ledger keeps the vendor eligibility it was recorded with.
        vendor = {
            (e["item_id"], e["product_id"]): e["vendor_eligible"]
            for e in (repo.ri_entries(session, batch_id=batch) if batch else [])
            if e["quality_code"] == DAMAGED
        }
        out: list[Row] = []
        for code, suffix, qualities in SLIP_CATEGORIES:
            lines: dict[tuple[str, str, bool], Row] = {}
            return_nos: set[str] = set()
            for i in items:
                if i["batch_id"] != batch:
                    continue
                if not batch and i["return_status"] == "CLOSED":
                    continue
                for q in cls._pieces(i):
                    if q["quality_code"] not in qualities:
                        continue
                    key = (q["item_id"], q["product_id"])
                    to_vendor = DAMAGED in qualities and (
                        vendor[key]
                        if key in vendor
                        else repo.vendor_eligible(session, q["product_id"])
                    )
                    line = lines.setdefault(
                        (_other_key(q), q["quality_code"], to_vendor),
                        {
                            "product_code": q["product_code"],
                            "product_name": q["product_name"],
                            "quality_code": q["quality_code"],
                            "qty": 0,
                            "vendor": to_vendor,
                            "found": [],
                            "instead": [],
                            "returns": [],
                        },
                    )
                    line["qty"] += q["qty"]
                    line["returns"].append(i["return_no"])
                    if q["found_desc"]:
                        line["found"].append(q["found_desc"])
                    if q["instead_of"]:
                        line["instead"].append(f"{q['qty']} x {q['instead_of']}, {i['return_no']}")
                    return_nos.add(i["return_no"])
            if not lines:
                continue
            own = [x for x in cartons if x["quality_code"] in qualities and x["status"] != "VOIDED"]
            last = max((x for x in own if x["handed_at"]), key=lambda x: x["handed_at"], default={})
            printed = prints.get(code, {})
            out.append(
                {
                    "code": code,
                    "label": labels.get(code, code),
                    "slip_no": f"{batch_no}-{suffix}" if batch else None,
                    "qty": sum(x["qty"] for x in lines.values()),
                    "returns": len(return_nos),
                    "lines": sorted(lines.values(), key=lambda x: str(x["product_name"])),
                    "return_nos": sorted(return_nos),
                    "slip_ids": [x["id"] for x in own],
                    "open_ids": [x["id"] for x in own if x["status"] == "OPEN"],
                    "handed_at": last.get("handed_at"),
                    "handed_by": last.get("handed_by"),
                    "prints": printed.get("prints", 0),
                    "last_printed_at": printed.get("last_printed_at"),
                }
            )
        return out

    @staticmethod
    def _cartons(pieces: list[Row], size: int) -> list[list[tuple[Row, int]]]:
        """Fill cartons of `size` pieces in the order of the returns."""
        cartons: list[list[tuple[Row, int]]] = [[]]
        room = size
        for p in pieces:
            left = p["qty"]
            while left:
                if room == 0:
                    cartons.append([])
                    room = size
                take = min(left, room)
                cartons[-1].append((p, take))
                left -= take
                room -= take
        return cartons

    def make_slips(
        self, actor: CurrentUser, day: date, payload: s.SlipsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> None:
            if repo.open_batch(session, day):
                raise Conflict("The slips of this date are already made", code="ECOM_SLIPS_MADE")
            if repo.date_closed(session, day):
                raise Conflict(
                    "The goods of this date are still in the earlier Technician flow",
                    code="ECOM_DATE_OLD_FLOW",
                )
            drafts = repo.draft_nos(session, day)
            if drafts:
                raise Conflict(
                    "Unfinished gate entries on this date: "
                    + ", ".join(drafts)
                    + ". Finish or void them first",
                    code="ECOM_DATE_HAS_DRAFTS",
                    details={"returns": drafts},
                )
            items = [i for i in repo.items(session, day=day) if i["return_status"] != "CLOSED"]
            if not items:
                raise NotFound("No online returns wait for slips on this date", code="ECOM_NO_DATE")
            open_items = sorted({i["return_no"] for i in items if not i["qualities"]})
            if open_items:
                raise Conflict(
                    f"The quality of {len(open_items)} return(s) is not recorded yet: "
                    + ", ".join(open_items[:5])
                    + ("…" if len(open_items) > 5 else ""),
                    code="ECOM_QUALITY_REQUIRED",
                    details={"returns": open_items},
                )
            groups = self._groups(items)
            unknown = set(payload.per_carton) - set(groups)
            if unknown:
                raise ValidationFailed(
                    "The goods changed meanwhile; load the page again", code="ECOM_GROUP_UNKNOWN"
                )
            no = repo.next_no(session, "ECOM_BATCH", day)
            batch = repo.insert(session, "ecom_batches", {"batch_no": no, "entry_date": day})
            joined = repo.join_batch(session, batch, day)
            slip_items: list[Row] = []
            count = 0
            for key, pieces in groups.items():
                total = sum(p["qty"] for p in pieces)
                cartons = self._cartons(pieces, payload.per_carton.get(key, total))
                for n, carton in enumerate(cartons, start=1):
                    slip = repo.insert(
                        session,
                        "ecom_carton_slips",
                        {
                            "slip_no": repo.next_no(session, "ECOM_CARTON_SLIP", day),
                            "batch_id": batch,
                            "product_id": pieces[0]["product_id"],
                            "product_code": pieces[0]["product_code"],
                            "product_name": pieces[0]["product_name"],
                            "quality_code": pieces[0]["quality_code"],
                            "qty": sum(q for _, q in carton),
                            "carton_no": n,
                            "carton_count": len(cartons),
                        },
                    )
                    count += 1
                    slip_items += [
                        {
                            "slip_id": slip,
                            "item_id": p["item_id"],
                            "return_id": p["return_id"],
                            "qty": q,
                        }
                        for p, q in carton
                    ]
            repo.insert_slip_items(session, slip_items)
            repo.insert_events(session, joined, "CARTON_SLIPS_MADE", {"batch_no": no})
            log.info("ecom_slips_made", batch_no=no, slips=count, returns=len(joined))

        return self._on_day(actor, "EXECUTIVE", day, idem, work, status=201)

    def void_slips(
        self, actor: CurrentUser, day: date, payload: s.ReasonIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Only while nothing of the date is handed over; the numbers stay in the history."""

        def work(session: Session) -> None:
            batch = self._batch(session, day)
            slips = repo.slips(session, batch["id"], lock=True)
            if any(x["status"] == "HANDED_OVER" for x in slips):
                raise Conflict(
                    "Goods of this date are already handed over; the slips cannot be voided",
                    code="ECOM_INVALID_STATE",
                )
            repo.set_slips(session, [x["id"] for x in slips], "VOIDED", None)
            repo.update(
                session,
                "ecom_batches",
                batch["id"],
                {
                    "status": "VOIDED",
                    "voided_at": datetime.now(UTC),
                    "voided_by": actor.id,
                    "void_reason": payload.reason,
                },
            )
            left = repo.leave_batch(session, batch["id"])
            repo.insert_events(
                session,
                left,
                "CARTON_SLIPS_VOIDED",
                {"batch_no": batch["batch_no"], "reason": payload.reason},
            )

        return self._on_day(actor, "EXECUTIVE", day, idem, work)

    def print_slips(
        self, actor: CurrentUser, day: date, payload: s.SlipPrintIn
    ) -> tuple[str, bytes]:
        """DEC-122: one thermal slip per category. Every print is recorded; no goods move."""
        with self._uow.transaction(actor.id) as session:
            self._assert_may(session, actor, "EXECUTIVE")
            batch = repo.lock_batch(session, self._batch(session, day)["id"])
            found = {
                c["code"]: c
                for c in self._category_slips(
                    session, repo.items(session, day=day), batch["id"], batch["batch_no"]
                )
            }
            if missing := set(payload.categories) - set(found):
                raise ValidationFailed(
                    f"This date has no pieces for: {', '.join(sorted(missing))}",
                    code="ECOM_SLIP_UNKNOWN",
                )
            ours, different = (
                _labels(session, c) for c in (SET_QUALITY_OURS, SET_QUALITY_DIFFERENT)
            )
            slips = [
                {
                    **c,
                    "copy_no": c["prints"] + 1,
                    "lines": [
                        {
                            **x,
                            "note": "SEND TO VENDOR"
                            if x["vendor"]
                            else (ours if x["product_code"] else different).get(x["quality_code"])
                            if code == "DIFFERENT"
                            else None,
                            "returns": [] if code == GOOD else x["returns"],
                        }
                        for x in c["lines"]
                    ],
                }
                for code, c in found.items()
                if code in payload.categories
            ]
            for x in slips:
                repo.insert(
                    session,
                    "ecom_category_slip_prints",
                    {
                        "batch_id": batch["id"],
                        "category_code": x["code"],
                        "copy_no": x["copy_no"],
                        "qty": x["qty"],
                    },
                )
            content = documents.category_slips(
                template=repo.template(session, "ECOM_CARTON_SLIP"),
                day=day,
                slips=slips,
                width_mm=self._slip_width(session),
            )
        log.info("ecom_slips_printed", day=str(day), slips=len(slips))
        return f"online-returns-slips-{day:%d-%m-%Y}.pdf", content

    @staticmethod
    def _slip_width(session: Session) -> int:
        key, default, low, high = SLIP_WIDTH
        value = repo.setting_text(session, key) or str(default)
        if not value.isdigit() or not low <= int(value) <= high:
            raise Conflict(
                f"The paper width of the slips must be {low} to {high} mm (setting {key})",
                code="ECOM_SLIP_WIDTH",
            )
        return int(value)

    @staticmethod
    def _chosen(slips: list[Row], ids: list[UUID]) -> list[Row]:
        chosen = [x for x in slips if x["id"] in set(ids)]
        if len(chosen) != len(set(ids)):
            raise ValidationFailed("A slip does not belong to this date", code="ECOM_SLIP_UNKNOWN")
        return chosen

    def handover(
        self, actor: CurrentUser, day: date, payload: s.SlipIdsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """HANDOVER GOODS: the chosen cartons, once. Good -> Packaging, others -> RI."""

        def work(session: Session) -> None:
            batch = self._batch(session, day)
            slips = self._chosen(repo.slips(session, batch["id"], lock=True), payload.slip_ids)
            done = [x["slip_no"] for x in slips if x["status"] != "OPEN"]
            if done:
                raise Conflict(
                    f"Already handed over: {', '.join(done)}",
                    code="ECOM_SLIP_DONE",
                    details={"slips": done},
                )
            no = repo.next_no(session, "ECOM_GOODS_HANDOVER", repo.business_today(session))
            hid = repo.insert(
                session, "ecom_goods_handovers", {"handover_no": no, "batch_id": batch["id"]}
            )
            repo.set_slips(session, [x["id"] for x in slips], "HANDED_OVER", hid)
            good: dict[UUID, Row] = {}
            for x in slips:
                if x["quality_code"] == GOOD:
                    line = good.setdefault(x["product_id"], {**x, "qty": 0})
                    line["qty"] += x["qty"]
            for line in good.values():
                repo.insert(
                    session,
                    "ecom_packaging_lines",
                    {
                        "batch_id": batch["id"],
                        "source": "GATE",
                        "handover_id": hid,
                        "product_id": line["product_id"],
                        "product_code": line["product_code"],
                        "product_name": line["product_name"],
                        "handed_qty": line["qty"],
                    },
                )
            pieces = repo.slip_items(session, [x["id"] for x in slips])
            others: dict[tuple[UUID, str, UUID | None], Row] = {}
            for p in pieces:
                if p["quality_code"] != GOOD:
                    key = (p["item_id"], p["quality_code"], p["product_id"])
                    entry = others.setdefault(key, {**p, "qty": 0})
                    entry["qty"] += p["qty"]
            for e in others.values():
                self._insert_entry(session, batch["id"], e, e["qty"], handover_id=hid)
            returns = {p["return_id"] for p in pieces}
            repo.insert_events(
                session,
                [
                    {"id": i["return_id"], "status": i["return_status"]}
                    for i in {x["return_id"]: x for x in repo.items(session, day=day)}.values()
                    if i["return_id"] in returns
                ],
                "GOODS_HANDED_OVER",
                {"handover_no": no, "slips": [x["slip_no"] for x in slips]},
            )
            log.info("ecom_goods_handed_over", handover_no=no, slips=len(slips))

        return self._on_day(actor, "EXECUTIVE", day, idem, work)

    @staticmethod
    def _insert_entry(session: Session, batch_id: UUID, e: Row, qty: int, **fields: Any) -> UUID:
        return repo.insert(
            session,
            "ecom_ri_entries",
            {
                "batch_id": batch_id,
                "return_id": e["return_id"],
                "item_id": e["item_id"],
                "quality_code": e["quality_code"],
                "product_id": e["product_id"],
                "product_code": e["product_code"],
                "product_name": e["product_name"],
                "found_desc": e["found_desc"],
                "handed_qty": qty,
                "vendor_eligible": e["quality_code"] == DAMAGED
                and repo.vendor_eligible(session, e["product_id"]),
                **fields,
            },
        )

    # ================================================================ Packaging ==============
    def packaging_receive(
        self, actor: CurrentUser, day: date, payload: s.CountsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> None:
            batch = self._batch(session, day)
            lines = self._lines(session, batch["id"], [x.id for x in payload.lines])
            errors: Errors = {}
            for given in payload.lines:
                ln = lines[given.id]
                if ln["received_qty"] is not None:
                    self._fail(errors, ln, "is already received")
                else:
                    self._check_count(errors, ln, given, ln["handed_qty"])
            _raise(errors)
            pack, ri = self._location(session, LOC_PACK), self._location(session, LOC_RI)
            for given in payload.lines:
                ln, lot = lines[given.id], lines[given.id]["lot_id"]
                key = f"pack-in:{ln['id']}"
                if lot:  # our own piece that RI held as stock (vendor repair, correction)
                    if given.qty:
                        self._move(session, actor, batch, lot, ri, pack, given.qty, key)
                    if given.qty < ln["handed_qty"]:
                        self._move(
                            session,
                            actor,
                            batch,
                            lot,
                            ri,
                            None,
                            ln["handed_qty"] - given.qty,
                            f"pack-short:{ln['id']}",
                            "ADJUST",
                        )
                elif given.qty:
                    lot = self._new_lot(session, actor, batch, ln["product_id"], "AS_RECEIVED")
                    self._move(session, actor, batch, lot, None, pack, given.qty, key, "RECEIPT")
                fields: Row = {
                    "received_qty": given.qty,
                    "receive_note": given.note if given.qty < ln["handed_qty"] else None,
                    "received_at": datetime.now(UTC),
                    "received_by": actor.id,
                    "lot_id": lot,
                }
                if given.qty == 0:  # nothing to package
                    fields |= {"packaged_qty": 0, "pna_qty": 0}
                repo.update(session, "ecom_packaging_lines", ln["id"], fields)
                self._packed(session, ln["id"], "RECEIVED", given.qty)

        return self._on_day(actor, "PACKAGING", day, idem, work)

    def packaging_outcome(
        self, actor: CurrentUser, day: date, payload: s.OutcomesIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Received = packaged + Packaging Not Available."""

        def work(session: Session) -> None:
            batch = self._batch(session, day)
            lines = self._lines(session, batch["id"], [x.id for x in payload.lines])
            errors: Errors = {}
            for given in payload.lines:
                ln = lines[given.id]
                if ln["received_qty"] is None:
                    self._fail(errors, ln, "is not received yet")
                elif ln["packaged_qty"] is not None:
                    self._fail(errors, ln, "already has its packaging result")
                elif (
                    given.packaged_qty + given.not_available_qty
                    != ln["received_qty"] - ln["corrected_out"]
                ):
                    self._fail(
                        errors,
                        ln,
                        "Packaged and Packaging Not Available must add up to "
                        f"{ln['received_qty'] - ln['corrected_out']}",
                    )
            _raise(errors)
            pack, pna = self._location(session, LOC_PACK), self._location(session, LOC_PNA)
            for given in payload.lines:
                ln = lines[given.id]
                repo.update(
                    session,
                    "ecom_packaging_lines",
                    ln["id"],
                    {"packaged_qty": given.packaged_qty, "pna_qty": given.not_available_qty},
                )
                self._packed(
                    session,
                    ln["id"],
                    "OUTCOME",
                    given.packaged_qty + given.not_available_qty,
                    packaged=given.packaged_qty,
                    pna=given.not_available_qty,
                    remarks=given.remarks,
                )
                if given.not_available_qty:
                    self._move(
                        session,
                        actor,
                        batch,
                        ln["lot_id"],
                        pack,
                        pna,
                        given.not_available_qty,
                        f"pna:{ln['id']}",
                    )

        return self._on_day(actor, "PACKAGING", day, idem, work)

    def pna_packed(
        self, actor: CurrentUser, day: date, payload: s.PiecesIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Packaging material arrived: pieces of the pending location are packaged."""

        def work(session: Session) -> None:
            batch = self._batch(session, day)
            lines = self._lines(session, batch["id"], [x.id for x in payload.lines])
            errors: Errors = {}
            for given in payload.lines:
                left = lines[given.id]["pna_qty"] or 0
                if given.qty > left:
                    self._fail(errors, lines[given.id], f"only {left} piece(s) wait for packaging")
            _raise(errors)
            pack, pna = self._location(session, LOC_PACK), self._location(session, LOC_PNA)
            for given in payload.lines:
                ln = lines[given.id]
                repo.update(
                    session,
                    "ecom_packaging_lines",
                    ln["id"],
                    {
                        "packaged_qty": ln["packaged_qty"] + given.qty,
                        "pna_qty": ln["pna_qty"] - given.qty,
                    },
                )
                record = self._packed(
                    session,
                    ln["id"],
                    "PNA_PACKED",
                    given.qty,
                    packaged=given.qty,
                    pna=-given.qty,
                )
                self._move(
                    session,
                    actor,
                    batch,
                    ln["lot_id"],
                    pna,
                    pack,
                    given.qty,
                    f"pna-packed:{record}",
                )

        return self._on_day(actor, "PACKAGING", day, idem, work)

    @staticmethod
    def _packed(
        session: Session,
        line_id: UUID,
        kind: str,
        qty: int,
        *,
        packaged: int = 0,
        pna: int = 0,
        remarks: str | None = None,
    ) -> UUID:
        return repo.insert(
            session,
            "ecom_packaging_records",
            {
                "line_id": line_id,
                "kind": kind,
                "qty": qty,
                "packaged": packaged,
                "pna": pna,
                "remarks": remarks,
            },
        )

    # ================================================================ Main Store =============
    def store_transfer(
        self, actor: CurrentUser, day: date, payload: s.PiecesIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Packaged goods on their way to the Main Store; the store counts them in."""

        def work(session: Session) -> None:
            batch = self._batch(session, day)
            lines = self._lines(session, batch["id"], [x.id for x in payload.lines])
            errors: Errors = {}
            for given in payload.lines:
                ready = lines[given.id]["ready_qty"]
                if given.qty > ready:
                    self._fail(errors, lines[given.id], f"only {ready} packaged piece(s) are ready")
            _raise(errors)
            tid = repo.insert(
                session,
                "ecom_store_transfers",
                {
                    "transfer_no": repo.next_no(
                        session, "ECOM_STORE_TRANSFER", repo.business_today(session)
                    ),
                    "batch_id": batch["id"],
                },
            )
            for given in payload.lines:
                repo.insert(
                    session,
                    "ecom_store_transfer_lines",
                    {"transfer_id": tid, "line_id": given.id, "qty": given.qty},
                )
                repo.update(
                    session,
                    "ecom_packaging_lines",
                    given.id,
                    {"sent_qty": lines[given.id]["sent_qty"] + given.qty},
                )

        return self._on_day(actor, "PACKAGING", day, idem, work)

    def store_handover_sheet(self, actor: CurrentUser, transfer_id: UUID) -> tuple[str, bytes]:
        """DEC-125: the A4 sheet that goes with the goods and is signed. It changes nothing."""
        with self._uow.transaction(actor.id) as session:
            head = repo.transfer(session, transfer_id)
            if head is None:
                raise NotFound("Transfer not found")
            tz = ZoneInfo(repo.setting_text(session, "timezone") or "Asia/Kolkata")
            for k in ("created_at", "received_at"):
                head[k] = head[k].astimezone(tz) if head[k] else None
            template = repo.template(session, "ECOM_STORE_SLIP")
            content = documents.store_handover(
                template=template,
                logo=template_logo(session, (template or {}).get("layout") or {}),
                head=head,
                lines=repo.transfer_lines(session, transfer_id=transfer_id),
                printed_at=datetime.now(tz),
            )
        name = f"{head['transfer_no'].replace('/', '-')}-returns-of-{head['entry_date']:%d-%m-%Y}"
        return f"{name}.pdf", content

    def store_receive(
        self, actor: CurrentUser, transfer_id: UUID, payload: s.CountsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """The Main Store verifies a transfer. Missing pieces need a note and stay open."""

        def work(session: Session) -> date:
            head = repo.transfer(session, transfer_id)
            if head is None:
                raise NotFound("Transfer not found")
            repo.lock_date(session, head["entry_date"])
            head = repo.transfer(session, transfer_id)
            assert head is not None  # noqa: S101 - rows are never deleted
            if head["received_at"] is not None:
                raise Conflict(
                    f"{head['transfer_no']} is already received", code="ECOM_TRANSFER_DONE"
                )
            batch = repo.lock_batch(session, head["batch_id"])
            lines = {x["id"]: x for x in repo.transfer_lines(session, transfer_id=transfer_id)}
            given = {x.id: x for x in payload.lines}
            if len(given) != len(payload.lines) or set(given) != set(lines):
                raise ValidationFailed(
                    "Count every product of the transfer once", code="ECOM_COUNT_INCOMPLETE"
                )
            errors: Errors = {}
            for i, x in given.items():
                self._check_count(errors, lines[i], x, lines[i]["qty"])
            _raise(errors)
            pack, store = self._location(session, LOC_PACK), self._location(session, LOC_STORE)
            for i, x in given.items():
                ln = lines[i]
                repo.update(
                    session,
                    "ecom_store_transfer_lines",
                    i,
                    {"received_qty": x.qty, "note": x.note if x.qty < ln["qty"] else None},
                )
                if x.qty:
                    repo.update(
                        session,
                        "ecom_packaging_lines",
                        ln["line_id"],
                        {"stored_qty": ln["stored_qty"] + x.qty},
                    )
                    self._move(
                        session, actor, batch, ln["lot_id"], pack, store, x.qty, f"store:{i}"
                    )
            repo.update(
                session,
                "ecom_store_transfers",
                transfer_id,
                {"received_at": datetime.now(UTC), "received_by": actor.id},
            )
            log.info("ecom_store_received", transfer_no=head["transfer_no"])
            return head["entry_date"]  # type: ignore[no-any-return]

        return self._command(actor, ("STORE",), idem, work)

    def resolve_shortage(
        self, actor: CurrentUser, line_id: UUID, payload: s.ResolveIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """RETURNED: Packaging still has the pieces. MISSING: they leave the stock."""

        def work(session: Session) -> date:
            found = repo.transfer_lines(session, line_id=line_id)
            if not found:
                raise NotFound("Transfer line not found")
            batch = repo.lock_batch(session, found[0]["batch_id"])
            ln = repo.transfer_lines(session, line_id=line_id)[0]
            if ln["received_qty"] is None or ln["received_qty"] >= ln["qty"]:
                raise Conflict("No pieces are missing here", code="ECOM_INVALID_STATE")
            if ln["resolution"]:
                raise Conflict("This shortage is already resolved", code="ECOM_INVALID_STATE")
            short = ln["qty"] - ln["received_qty"]
            repo.update(
                session,
                "ecom_store_transfer_lines",
                line_id,
                {
                    "resolution": payload.resolution,
                    "resolve_note": payload.note,
                    "resolved_at": datetime.now(UTC),
                    "resolved_by": actor.id,
                },
            )
            if payload.resolution == "RETURNED":
                fields = {"sent_qty": ln["sent_qty"] - short}
            else:
                fields = {"missing_qty": ln["missing_qty"] + short}
                pack = self._location(session, LOC_PACK)
                self._move(
                    session,
                    actor,
                    batch,
                    ln["lot_id"],
                    pack,
                    None,
                    short,
                    f"missing:{line_id}",
                    "ADJUST",
                    payload.note,
                )
            repo.update(session, "ecom_packaging_lines", ln["line_id"], fields)
            return batch["entry_date"]  # type: ignore[no-any-return]

        return self._command(actor, ("STORE", "CORRECT"), idem, work)

    # ================================================================ Intermediate Store RI ==
    def ri_receive(
        self, actor: CurrentUser, day: date, payload: s.CountsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> None:
            batch = self._batch(session, day)
            entries = self._entries(session, [x.id for x in payload.lines])
            errors: Errors = {}
            for given in payload.lines:
                e = entries[given.id]
                if e["batch_id"] != batch["id"]:
                    self._fail(errors, e, "belongs to another date")
                elif e["received_qty"] is not None:
                    self._fail(errors, e, "is already received")
                else:
                    self._check_count(errors, e, given, e["handed_qty"])
            _raise(errors)
            for given in payload.lines:
                e = entries[given.id]
                lot = (
                    self._ri_stock(session, actor, batch, e["product_id"], given.qty, e["id"])
                    if given.qty and e["quality_code"] == DAMAGED
                    else None
                )
                repo.update(
                    session,
                    "ecom_ri_entries",
                    e["id"],
                    {
                        "received_qty": given.qty,
                        "receive_note": given.note if given.qty < e["handed_qty"] else None,
                        "received_at": datetime.now(UTC),
                        "received_by": actor.id,
                        "lot_id": lot,
                    },
                )
                if given.qty:
                    self._ledger(session, e["id"], "RECEIVED", given.qty)

        return self._on_day(actor, "RI", day, idem, work)

    def _ri_stock(
        self, session: Session, actor: CurrentUser, batch: Row, product: UUID, qty: int, ref: UUID
    ) -> UUID:
        """Damaged pieces of our product become a NON_GOOD lot (G-04 keeps it off the store)."""
        lot = self._new_lot(session, actor, batch, product, "NON_GOOD")
        ri = self._location(session, LOC_RI)
        self._move(session, actor, batch, lot, None, ri, qty, f"ri-in:{ref}", "RECEIPT")
        return lot

    @staticmethod
    def _ledger(session: Session, entry_id: UUID, kind: str, qty: int, **fields: Any) -> UUID:
        return repo.insert(
            session,
            "ecom_ri_ledger",
            {"entry_id": entry_id, "kind": kind, "qty": qty, **fields},
        )

    def correct(
        self, actor: CurrentUser, payload: s.CorrectionIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Admin: pieces that were handed over under a wrong quality move to the right one.
        DEC-124: also to, from and between received products (Wrong Product)."""

        def work(session: Session) -> date:
            if (payload.from_quality, payload.from_found) == (payload.to_quality, payload.to_found):
                raise ValidationFailed("Choose another quality", code="ECOM_NOTHING_CHANGED")
            found = repo.items(session, item_ids=[payload.item_id])
            if not found:
                raise NotFound("Product of the return not found")
            repo.lock_date(session, found[0]["entry_date"])
            item = repo.items(session, item_ids=[payload.item_id])[0]
            if item["batch_id"] is None:
                raise Conflict(
                    "Carton slips are not made yet; the quality can be changed directly",
                    code="ECOM_INVALID_STATE",
                )
            if item["return_status"] == "CLOSED":
                raise Conflict(f"{item['return_no']} is closed", code="ECOM_INVALID_STATE")
            batch = repo.lock_batch(session, item["batch_id"])
            product = self._found_product(session, item, payload) if payload.product_id else None
            rows = self._corrected_rows(session, item, payload, product)
            # What the pieces are as goods: which product, in which condition.
            own = {k: item[k] for k in ("product_id", "product_code", "product_name")}
            sent, got = payload.from_found, payload.to_found
            source: Row = {
                "product_id": sent.product_id if sent else item["product_id"],
                "quality_code": sent.quality_code if sent else payload.from_quality,
            }
            target: Row = {
                **((got and repo.active_product(session, got.product_id)) or product or own),
                "quality_code": got.quality_code if got else payload.to_quality,
            }
            found_desc = next(
                r["found_desc"] for r in rows if r["quality_code"] == payload.to_quality
            )
            self._assert_handed_over(session, batch, item, source)
            entry = None
            if source["quality_code"] == GOOD:
                self._take_good(session, actor, batch, source["product_id"], payload)
            else:
                entry = self._take_from_ri(session, actor, batch, item, source, target, payload)
            new = {**item, **target, "found_desc": None if got else found_desc}
            if target["quality_code"] == GOOD:
                if entry is None:  # another product, as good: RI books it in and straight out again
                    new = {**new, "quality_code": "WRONG_PRODUCT", "found_desc": found_desc}
                    entry = {"id": self._corrected_in(session, actor, batch, new, payload)}
                    self._ledger(
                        session,
                        entry["id"],
                        "CORRECTED_OUT",
                        payload.qty,
                        remarks=payload.reason,
                    )
                self._to_packaging(
                    session,
                    batch,
                    {**target, "id": entry["id"]},
                    payload.qty,
                    "CORRECTION",
                    entry.get("good_lot"),
                )
            if product:
                item = self._record_found_product(session, item, product, payload)
            if target["quality_code"] != GOOD:
                self._corrected_in(session, actor, batch, new, payload)
            self.store_qualities(
                session,
                return_id=item["return_id"],
                item_id=item["item_id"],
                before=item["qualities"],
                rows=rows,
                source="CORRECTION",
                reason=payload.reason,
            )
            repo.insert_events(
                session,
                [{"id": item["return_id"], "status": item["return_status"]}],
                "QUALITY_CORRECTED",
                {
                    "product": item["product_name"],
                    "from": payload.from_quality,
                    "to": payload.to_quality,
                    "qty": payload.qty,
                    "reason": payload.reason,
                    **({"received": found_desc} if got else {}),
                },
            )
            log.info("ecom_quality_corrected", return_no=item["return_no"], qty=payload.qty)
            return item["entry_date"]  # type: ignore[no-any-return]

        return self._command(actor, ("CORRECT",), idem, work)

    def _corrected_rows(
        self, session: Session, item: Row, payload: s.CorrectionIn, product: Row | None
    ) -> list[Row]:
        """The qualities of the product after the correction, checked like a new entry."""
        errors: Errors = {}
        sent, got = payload.from_found, payload.to_found
        if (sent and payload.from_quality != "WRONG_PRODUCT") or (
            got and payload.to_quality != "WRONG_PRODUCT"
        ):
            raise ValidationFailed("Only Wrong Product has a received product")
        rows = {
            q["quality_code"]: {
                **q,
                "found": {(UUID(f["product_id"]), f["quality_code"]): f["qty"] for f in q["found"]},
            }
            for q in item["qualities"]
        }
        row = rows.get(payload.from_quality, {"qty": 0, "found": {}})
        has = row["qty"]
        if sent:
            has = row["found"].get((sent.product_id, sent.quality_code), 0)
        elif row["found"]:
            raise ValidationFailed(
                "Choose which received product is corrected",
                details={"from_found": ["Choose the received product"]},
            )
        if payload.qty > has:
            raise ValidationFailed(
                f"Only {has} piece(s) have this quality", details={"qty": [f"At most {has}"]}
            )
        row["qty"] -= payload.qty
        if sent:
            row["found"][(sent.product_id, sent.quality_code)] -= payload.qty
        to = rows.setdefault(
            payload.to_quality,
            {"quality_code": payload.to_quality, "qty": 0, "found_desc": None, "found": {}},
        )
        to["qty"] += payload.qty
        if got:
            key = (got.product_id, got.quality_code)
            to["found"][key] = to["found"].get(key, 0) + payload.qty
        else:
            to["found_desc"] = payload.found_desc or to["found_desc"]
        given = [
            s.QualityQtyIn(
                quality_code=r["quality_code"],
                qty=r["qty"],
                found_desc=r["found_desc"],
                found=[
                    s.FoundIn(product_id=p, quality_code=q, qty=n)
                    for (p, q), n in r["found"].items()
                    if n
                ],
            )
            for r in rows.values()
            if r["qty"] > 0
        ]
        checked = self.checked_qualities(
            session,
            item["product_name"],
            is_ours=product is not None or item["product_id"] is not None,
            product_id=item["product_id"],
            choices=self.quality_choices(session),
            qty=item["qty"],
            given=given,
            fail=lambda m: errors.setdefault("to_quality", []).append(m),
            correction=True,
        )
        _raise(errors)
        return checked

    def _corrected_in(
        self, session: Session, actor: CurrentUser, batch: Row, e: Row, payload: s.CorrectionIn
    ) -> UUID:
        """Pieces that RI holds from now on; damaged ones of our product are stock."""
        lot = (
            self._ri_stock(session, actor, batch, e["product_id"], payload.qty, uuid4())
            if e["quality_code"] == DAMAGED
            else None
        )
        entry = self._insert_entry(
            session,
            batch["id"],
            e,
            payload.qty,
            received_qty=payload.qty,
            received_at=datetime.now(UTC),
            received_by=actor.id,
            lot_id=lot,
        )
        self._ledger(session, entry, "CORRECTED_IN", payload.qty, remarks=payload.reason)
        return entry

    @staticmethod
    def _found_product(session: Session, item: Row, payload: s.CorrectionIn) -> Row:
        """DEC-122: pieces recorded as a different product are a product of ours after all."""
        if item["product_id"] is not None:
            raise ValidationFailed(
                "This return already has a product of ours", code="ECOM_NOTHING_CHANGED"
            )
        if payload.to_quality in NOT_OURS:
            raise ValidationFailed(
                "Our own product is Good or Damaged",
                details={"to_quality": ["Choose Good or Damaged"]},
            )
        if payload.qty != item["qty"]:
            raise ValidationFailed(
                f"The product changes for all {item['qty']} piece(s) together",
                details={"qty": [f"Enter {item['qty']}"]},
            )
        if item["resolution_code"]:
            raise Conflict(
                "The portal answer of this return is recorded; its product cannot change now",
                code="ECOM_INVALID_STATE",
            )
        assert payload.product_id is not None  # noqa: S101 - checked by the caller
        product = repo.active_product(session, payload.product_id)
        if product is None:
            raise ValidationFailed(
                "Choose an active product", details={"product_id": ["Choose an active product"]}
            )
        if any(
            i["return_id"] == item["return_id"] and i["product_id"] == product["product_id"]
            for i in repo.items(session, day=item["entry_date"])
        ):
            raise Conflict(
                f"{item['return_no']} already has {product['product_name']}",
                code="ECOM_INVALID_STATE",
            )
        return product

    @staticmethod
    def _record_found_product(
        session: Session, item: Row, product: Row, payload: s.CorrectionIn
    ) -> Row:
        """First the history with the reason: the database accepts the change only with it."""
        pieces = f" x {item['qty']}"
        repo.insert_events(
            session,
            [{"id": item["return_id"], "status": item["return_status"]}],
            "ENTRY_CORRECTED",
            {
                "reason": payload.reason,
                "changes": [
                    {
                        "field": "Products",
                        "from": item["product_name"] + pieces,
                        "to": product["product_name"] + pieces,
                    }
                ],
                "answer_removed": False,
            },
        )
        label = _labels(session, SET_PRODUCT_TYPE)["COMPANY_PRODUCT"]
        repo.set_item_product(session, item["item_id"], product, label)
        return {**item, **product}

    def _take_good(
        self,
        session: Session,
        actor: CurrentUser,
        batch: Row,
        product_id: UUID,
        payload: s.CorrectionIn,
    ) -> None:
        """Good pieces can be taken back while Packaging has them unpacked."""
        line = next(
            (
                ln
                for ln in repo.packaging_lines(session, batch["id"])
                if ln["product_id"] == product_id
                and ln["received_qty"] is not None
                and ln["packaged_qty"] is None
                and ln["received_qty"] - ln["corrected_out"] >= payload.qty
            ),
            None,
        )
        if line is None:
            raise Conflict(
                "Good pieces can be corrected only after Packaging received them and before the "
                "packaging result is recorded",
                code="ECOM_INVALID_STATE",
            )
        out = line["corrected_out"] + payload.qty
        fields: Row = {"corrected_out": out}
        if out == line["received_qty"]:  # nothing left to package
            fields |= {"packaged_qty": 0, "pna_qty": 0}
        repo.update(session, "ecom_packaging_lines", line["id"], fields)
        record = self._packed(
            session, line["id"], "CORRECTED_OUT", payload.qty, remarks=payload.reason
        )
        self._move(
            session,
            actor,
            batch,
            line["lot_id"],
            self._location(session, LOC_PACK),
            None,
            payload.qty,
            f"corrected:{record}",
            "ADJUST",
            payload.reason,
        )

    def _take_from_ri(
        self,
        session: Session,
        actor: CurrentUser,
        batch: Row,
        item: Row,
        source: Row,
        target: Row,
        payload: s.CorrectionIn,
    ) -> Row:
        """Pieces leave the RI ledger. `good_lot`: their stock, when they stay the same product and
        turned out good."""
        ids = [
            e["id"]
            for e in repo.ri_entries(session, batch_id=batch["id"])
            if e["item_id"] == item["item_id"]
            and e["quality_code"] == source["quality_code"]
            and e["product_id"] == source["product_id"]
        ]
        repo.lock_entries(session, ids)
        entry = next(
            (e for e in repo.ri_entries(session, ids=ids) if e["available"] >= payload.qty), None
        )
        if entry is None:
            raise Conflict(
                "Intermediate Store RI does not have these pieces available (not received yet, or "
                "sent to a vendor)",
                code="ECOM_INVALID_STATE",
            )
        out = self._ledger(
            session, entry["id"], "CORRECTED_OUT", payload.qty, remarks=payload.reason
        )
        lot = None
        if entry["lot_id"]:
            same = entry["product_id"] == target["product_id"]
            if target["quality_code"] == GOOD and same:
                lot = self._to_good_lot(session, actor, batch, entry, payload.qty, out)
            else:
                self._move(
                    session,
                    actor,
                    batch,
                    entry["lot_id"],
                    self._location(session, LOC_RI),
                    None,
                    payload.qty,
                    f"corrected:{out}",
                    "ADJUST",
                    payload.reason,
                )
        return {**entry, "good_lot": lot}

    @staticmethod
    def _assert_handed_over(session: Session, batch: Row, item: Row, source: Row) -> None:
        slips = [x["id"] for x in repo.slips(session, batch["id"]) if x["status"] == "OPEN"]
        if any(
            i["item_id"] == item["item_id"]
            and i["quality_code"] == source["quality_code"]
            and i["product_id"] == source["product_id"]
            for i in repo.slip_items(session, slips)
        ):
            raise Conflict(
                "These pieces are on a carton slip that is not handed over yet. Void the slips of "
                "the date, change the quality and make the slips again",
                code="ECOM_INVALID_STATE",
            )

    def _to_good_lot(
        self, session: Session, actor: CurrentUser, batch: Row, entry: Row, qty: int, ref: UUID
    ) -> UUID:
        """Pieces of a NON_GOOD lot that turned out good continue as a lot of their own."""
        lot = self._new_lot(session, actor, batch, entry["product_id"], "AS_RECEIVED")
        ledger_service.reclassify_lot(
            session,
            source_lot_id=entry["lot_id"],
            target_lot_id=lot,
            location_id=self._location(session, LOC_RI),
            qty=qty,
            reference_type=REF_TYPE,
            reference_id=batch["id"],
            idempotency_key=f"ecom-online:good:{ref}",
            actor_id=actor.id,
            reason=f"Online returns {batch['batch_no']}",
        )
        return lot

    @staticmethod
    def _to_packaging(
        session: Session, batch: Row, entry: Row, qty: int, source: str, lot: UUID | None
    ) -> None:
        repo.insert(
            session,
            "ecom_packaging_lines",
            {
                "batch_id": batch["id"],
                "source": source,
                "ri_entry_id": entry["id"],
                "product_id": entry["product_id"],
                "product_code": entry["product_code"],
                "product_name": entry["product_name"],
                "handed_qty": qty,
                "lot_id": lot,
            },
        )

    # ---------------------------------------------------------------- ledger -----------------
    @staticmethod
    def _entry(e: Row) -> s.RiEntryOut:
        state = None
        if e["vendor_eligible"]:
            state = OnlineReturnsService._vendor_state(e["vendor_sent"], e["vendor_back"])
        out: s.RiEntryOut = _pick(s.RiEntryOut, e, vendor_state=state)
        return out

    @staticmethod
    def _vendor_state(sent: int, back: int) -> str:
        if sent == 0:
            return "NOT_SENT"
        if back == 0:
            return "AWAITING_RETURN"
        return "PARTIALLY_RECEIVED" if back < sent else "FULLY_RECEIVED"

    def ledger(
        self,
        actor: CurrentUser,
        *,
        date_from: date | None,
        date_to: date | None,
        quality: str | None,
        q: str | None,
        open_only: bool,
        vendor_only: bool,
    ) -> s.LedgerOut:
        term = (q or "").strip().replace("\\", "").replace("%", "\\%").replace("_", "\\_")
        filters = {
            "date_from": date_from,
            "date_to": date_to,
            "quality": quality,
            "q": f"%{term}%" if term else None,
            "open_only": open_only,
            "vendor_only": vendor_only,
        }
        with self._uow.transaction(actor.id) as session:
            rows = repo.ledger(session, filters, LEDGER_LIMIT + 1)
            totals = {t["quality_code"]: t for t in repo.ledger_totals(session, filters)}
            zero = dict.fromkeys(
                ("received", "available", "vendor_pending", "at_vendor", "to_check"), 0
            )
            return s.LedgerOut(
                qualities=[
                    s.OptionOut(**o)
                    for o in repo.options(session, SET_QUALITY)
                    if o["code"] != GOOD
                ],
                can_act=repo.may(session, actor.id, "RI"),
                can_correct=repo.may(session, actor.id, "CORRECT"),
                can_edit_rules=repo.may(session, actor.id, "VENDOR_RULES"),
                totals=[
                    s.LedgerTotalOut(**{**zero, **totals.get(c, {}), "quality_code": c})
                    for c in (DAMAGED, *NOT_OURS)
                    if quality in (None, c)
                ],
                rows=[self._entry(e) for e in rows[:LEDGER_LIMIT]],
                truncated=len(rows) > LEDGER_LIMIT,
            )

    def ledger_entry(self, actor: CurrentUser, entry_id: UUID) -> s.LedgerEntryOut:
        with self._uow.transaction(actor.id) as session:
            return self._ledger_entry(session, entry_id)

    def _ledger_entry(self, session: Session, entry_id: UUID) -> s.LedgerEntryOut:
        found = repo.ri_entries(session, ids=[entry_id])
        if not found:
            raise NotFound("Ledger entry not found")
        return s.LedgerEntryOut(
            entry=self._entry(found[0]),
            moves=[s.LedgerMoveOut(**m) for m in repo.ledger_moves(session, entry_id)],
        )

    # ---------------------------------------------------------------- vendor -----------------
    def dispatches(self, actor: CurrentUser) -> s.DispatchesOut:
        with self._uow.transaction(actor.id) as session:
            return self._dispatches(session, actor)

    def _dispatches(self, session: Session, actor: CurrentUser) -> s.DispatchesOut:
        heads = repo.dispatches(session, LIST_LIMIT)
        lines: dict[UUID, list[Row]] = defaultdict(list)
        for ln in repo.dispatch_lines(session, [h["id"] for h in heads]):
            lines[ln["dispatch_id"]].append(ln)
        rows = []
        for h in heads:
            sent = sum(x["sent"] for x in lines[h["id"]])
            back = sum(x["received"] for x in lines[h["id"]])
            rows.append(
                _pick(
                    s.DispatchOut,
                    h,
                    sent=sent,
                    received=back,
                    pending=sent - back,
                    state=self._vendor_state(sent, back),
                    lines=[
                        _pick(s.DispatchLineOut, x, pending=x["sent"] - x["received"])
                        for x in lines[h["id"]]
                    ],
                )
            )
        return s.DispatchesOut(
            can_act=repo.may(session, actor.id, "RI"),
            vendors=repo.vendor_names(session),
            rows=rows,
        )

    def send_to_vendor(
        self, actor: CurrentUser, payload: s.DispatchIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> s.DispatchesOut:
            entries = self._entries(session, [x.id for x in payload.lines])
            errors: Errors = {}
            if payload.sent_on > repo.business_today(session):
                errors["sent_on"] = ["The date cannot be later than today"]
            for x in payload.lines:
                e = entries[x.id]
                if not e["vendor_eligible"]:
                    self._fail(errors, e, "may not be sent to a vendor")
                elif x.qty > e["available"]:
                    self._fail(errors, e, f"only {e['available']} piece(s) are available")
            _raise(errors)
            no = repo.next_no(session, "ECOM_VENDOR_DISPATCH", payload.sent_on)
            did = repo.insert(
                session,
                "ecom_vendor_dispatches",
                {"dispatch_no": no, **payload.model_dump(exclude={"lines"})},
            )
            ri, vendor = self._location(session, LOC_RI), self._location(session, LOC_VENDOR)
            for x in payload.lines:
                e = entries[x.id]
                row = self._ledger(session, e["id"], "VENDOR_SENT", x.qty, dispatch_id=did)
                self._move(
                    session,
                    actor,
                    self._batch_of(e),
                    e["lot_id"],
                    ri,
                    vendor,
                    x.qty,
                    f"vendor-out:{row}",
                    reason=f"{no} {payload.vendor_name}",
                )
            log.info("ecom_vendor_sent", dispatch_no=no, entries=len(payload.lines))
            return self._dispatches(session, actor)

        return self._run(actor, ("RI",), idem, work, status=201)

    def vendor_receive(
        self,
        actor: CurrentUser,
        dispatch_id: UUID,
        payload: s.VendorReceiptIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        """Pieces back from the vendor. They are not Good: RI checks every piece."""

        def work(session: Session) -> s.DispatchesOut:
            head = repo.dispatch(session, dispatch_id)
            if head is None:
                raise NotFound("Vendor dispatch not found")
            entries = self._entries(session, [x.id for x in payload.lines])
            open_qty = {
                x["entry_id"]: x["sent"] - x["received"]
                for x in repo.dispatch_lines(session, [dispatch_id])
            }
            errors: Errors = {}
            if not head["sent_on"] <= payload.received_on <= repo.business_today(session):
                errors["received_on"] = ["The date lies between the sending date and today"]
            for x in payload.lines:
                left = open_qty.get(x.id, 0)
                if x.qty > left:
                    self._fail(
                        errors, entries[x.id], f"only {left} piece(s) are still with this vendor"
                    )
            _raise(errors)
            rid = repo.insert(
                session,
                "ecom_vendor_receipts",
                {"dispatch_id": dispatch_id, **payload.model_dump(exclude={"lines"})},
            )
            ri, vendor = self._location(session, LOC_RI), self._location(session, LOC_VENDOR)
            for x in payload.lines:
                e = entries[x.id]
                row = self._ledger(
                    session,
                    e["id"],
                    "VENDOR_RECEIVED",
                    x.qty,
                    dispatch_id=dispatch_id,
                    receipt_id=rid,
                )
                self._move(
                    session,
                    actor,
                    self._batch_of(e),
                    e["lot_id"],
                    vendor,
                    ri,
                    x.qty,
                    f"vendor-in:{row}",
                    reason=f"Back from {head['vendor_name']} ({head['dispatch_no']})",
                )
            return self._dispatches(session, actor)

        return self._run(actor, ("RI",), idem, work)

    def vendor_check(
        self, actor: CurrentUser, entry_id: UUID, payload: s.VendorCheckIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Working pieces go to Packaging and then the Main Store; faulty ones stay with RI."""

        def work(session: Session) -> s.LedgerEntryOut:
            e = self._entries(session, [entry_id])[entry_id]
            total = payload.ok_qty + payload.faulty_qty
            if total == 0:
                raise ValidationFailed("Enter the checked pieces", details={"ok_qty": ["Required"]})
            if total > e["to_check"]:
                raise ValidationFailed(
                    f"Only {e['to_check']} piece(s) wait for the check",
                    code="ECOM_RI_BALANCE",
                    details={"ok_qty": [f"At most {e['to_check']} together"]},
                )
            if payload.faulty_qty:
                self._ledger(
                    session, entry_id, "VENDOR_FAULTY", payload.faulty_qty, remarks=payload.remarks
                )
            if payload.ok_qty:
                batch = self._batch_of(e)
                row = self._ledger(
                    session, entry_id, "VENDOR_OK", payload.ok_qty, remarks=payload.remarks
                )
                lot = self._to_good_lot(session, actor, batch, e, payload.ok_qty, row)
                self._to_packaging(session, batch, e, payload.ok_qty, "VENDOR", lot)
            return self._ledger_entry(session, entry_id)

        return self._run(actor, ("RI",), idem, work)

    def vendor_rules(self, actor: CurrentUser) -> s.VendorRulesOut:
        with self._uow.transaction(actor.id) as session:
            return self._vendor_rules(session)

    @staticmethod
    def _vendor_rules(session: Session) -> s.VendorRulesOut:
        found = repo.vendor_rules(session)
        return s.VendorRulesOut(**{k: [s.VendorRuleOut(**r) for r in v] for k, v in found.items()})

    def set_vendor_rule(
        self, actor: CurrentUser, payload: s.VendorRuleIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """The one place that says what may go to a vendor. Entries already at RI keep theirs."""

        def work(session: Session) -> s.VendorRulesOut:
            if (payload.subcategory_id is None) == (payload.product_id is None):
                raise ValidationFailed("Choose one sub-category or one product")
            repo.set_vendor_rule(
                session, payload.subcategory_id, payload.product_id, payload.eligible
            )
            return self._vendor_rules(session)

        return self._run(actor, ("VENDOR_RULES",), idem, work)

    # ================================================================ Accounts ===============
    def reconciliation(
        self, actor: CurrentUser, *, date_from: date | None, date_to: date | None
    ) -> s.ReconOut:
        with self._uow.transaction(actor.id) as session:
            labels = _labels(session, SET_STAGE)
            rows = [self._recon_day(r, labels) for r in self._board(session, date_from, date_to)]
            return s.ReconOut(
                rows=rows,
                total=s.ReconRow(
                    **{k: sum(getattr(r, k) for r in rows) for k in s.ReconRow.model_fields}
                ),
            )

    @staticmethod
    def _recon_day(r: Row, labels: dict[str, str]) -> s.ReconDayOut:
        out: s.ReconDayOut = _pick(s.ReconDayOut, r, stage_label=labels.get(r["stage"], r["stage"]))
        return out

    def recon_products(
        self, actor: CurrentUser, *, date_from: date | None, date_to: date | None
    ) -> list[tuple[date, s.ReconProductOut]]:
        """Every product of every date (export)."""
        with self._uow.transaction(actor.id) as session:
            days = [r["entry_date"] for r in self._board(session, date_from, date_to)]
            return [
                (d, _pick(s.ReconProductOut, p)) for d in days for p in repo.products(session, d)
            ]

    def recon_detail(self, actor: CurrentUser, day: date) -> s.ReconDetailOut:
        with self._uow.transaction(actor.id) as session:
            return self._recon_detail(session, actor, day)

    def _recon_detail(self, session: Session, actor: CurrentUser, day: date) -> s.ReconDetailOut:
        rows = repo.board(session, day, day, open_only=False, limit=1)
        if not rows:
            raise NotFound("No online returns were recorded on this date", code="ECOM_NO_DATE")
        row = rows[0]
        batch = row["batch_id"]
        heads = _labels(session, SET_HEAD)
        waiting = repo.waiting(session, batch) if batch else None
        proposal = repo.proposal(session, batch) if batch else []
        lines: dict[UUID, list[Row]] = defaultdict(list)
        for ln in repo.adjustment_lines(session, batch) if batch else []:
            lines[ln["adjustment_id"]].append(ln)

        def head(x: Row) -> str | None:
            return heads.get(x["head_code"], x["head_code"]) if x["head_code"] else None

        return s.ReconDetailOut(
            **self._recon_day(row, _labels(session, SET_STAGE)).model_dump(),
            batch_no=row["batch_no"],
            can_post=row["stage"] == "ACCOUNTS" and repo.may(session, actor.id, "ACCOUNTS"),
            can_reverse=repo.may(session, actor.id, "REVERSE"),
            waiting=s.WaitingOut(**waiting) if waiting else None,
            products=[_pick(s.ReconProductOut, p) for p in repo.products(session, day)],
            proposal=[
                _pick(s.ProposalOut, p, head_label=head(p)) for p in proposal if p["qty"] != 0
            ],
            adjustments=[
                _pick(
                    s.AdjustmentOut,
                    a,
                    lines=[
                        _pick(s.AdjustmentLineOut, x, head_label=head(x)) for x in lines[a["id"]]
                    ],
                )
                for a in (repo.adjustments(session, batch) if batch else [])
            ],
            returns=[s.ReconReturnOut(**r) for r in repo.recon_returns(session, day)],
        )

    def post_adjustment(
        self, actor: CurrentUser, day: date, payload: s.PostIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """Main Store minus Credit Note, minus what is posted already, per product and head."""

        def work(session: Session) -> s.ReconDetailOut:
            repo.lock_date(session, day)
            batch = self._batch(session, day)
            # Credit Notes are issued on the locked return: none can slip in while posting.
            repo.lock_returns(
                session, sorted({i["return_id"] for i in repo.items(session, day=day)}, key=str)
            )
            waiting = {k: v for k, v in repo.waiting(session, batch["id"]).items() if v}
            if waiting:
                raise Conflict(
                    "The goods or the Credit Notes of this date are not finished yet",
                    code="ECOM_DATE_OPEN",
                    details=waiting,
                )
            proposal = repo.proposal(session, batch["id"])
            active = any(
                a["kind"] == "POST" and not a["reversed"]
                for a in repo.adjustments(session, batch["id"])
            )
            if active and all(p["qty"] == 0 for p in proposal):
                raise Conflict(
                    "This date is already posted and nothing changed since",
                    code="ECOM_ALREADY_POSTED",
                )
            rows = [p for p in proposal if p["qty"] != 0] if active else proposal
            no = self._insert_adjustment(session, batch, "POST", payload.note, rows)
            self._close(session, batch["id"], no)
            log.info("ecom_adjustment_posted", adjustment_no=no, day=str(day))
            return self._recon_detail(session, actor, day)

        return self._run(actor, ("ACCOUNTS",), idem, work, status=201)

    def reverse_adjustment(
        self, actor: CurrentUser, adjustment_id: UUID, payload: s.ReasonIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> s.ReconDetailOut:
            seen = repo.adjustment(session, adjustment_id)
            if seen is None:
                raise NotFound("Adjustment not found")
            repo.lock_date(session, seen["entry_date"])
            batch = repo.lock_batch(session, seen["batch_id"])
            active = [
                a
                for a in repo.adjustments(session, batch["id"])
                if a["kind"] == "POST" and not a["reversed"]
            ]
            if adjustment_id not in {a["id"] for a in active}:
                raise Conflict(
                    "This adjustment is a reversal or is already reversed",
                    code="ECOM_INVALID_STATE",
                )
            if active[-1]["id"] != adjustment_id:  # later postings build on earlier ones
                raise Conflict(
                    f"Reverse the later posting {active[-1]['adjustment_no']} first",
                    code="ECOM_INVALID_STATE",
                )
            rows = [
                {**ln, "qty": -ln["qty"]}
                for ln in repo.adjustment_lines(session, batch["id"])
                if ln["adjustment_id"] == adjustment_id
            ]
            no = self._insert_adjustment(
                session, batch, "REVERSAL", payload.reason, rows, reverses_id=adjustment_id
            )
            log.info("ecom_adjustment_reversed", adjustment_no=no)
            return self._recon_detail(session, actor, seen["entry_date"])

        return self._run(actor, ("REVERSE",), idem, work, status=201)

    @staticmethod
    def _insert_adjustment(
        session: Session,
        batch: Row,
        kind: str,
        note: str | None,
        rows: list[Row],
        reverses_id: UUID | None = None,
    ) -> str:
        no = repo.next_no(session, "ECOM_ADJUSTMENT", repo.business_today(session))
        aid = repo.insert(
            session,
            "ecom_adjustments",
            {
                "adjustment_no": no,
                "batch_id": batch["id"],
                "kind": kind,
                "note": note,
                "reverses_id": reverses_id,
            },
        )
        keys = ("product_id", "other_key", "product_code", "product_name", "cn", "store")
        repo.insert_adjustment_lines(
            session,
            [
                {
                    "adjustment_id": aid,
                    "head_code": r["head_code"],
                    "qty": r["qty"],
                    **{k: r[k] for k in keys},
                }
                for r in rows
            ],
        )
        return no

    # ================================================================ service to service =====
    @staticmethod
    def date_closed(session: Session, day: date) -> bool:
        return repo.date_closed(session, day)

    @staticmethod
    def return_locked(session: Session, return_id: UUID) -> bool:
        return repo.return_locked(session, return_id)

    @staticmethod
    def for_return(session: Session, return_id: UUID) -> Row | None:
        row = repo.brief_for_return(session, return_id)
        if row is None:
            return None
        return {**row, "status_label": _labels(session, SET_STAGE).get(row["status"])}

    @classmethod
    def close_return(cls, session: Session, return_id: UUID) -> None:
        """An answer or a Credit Note given after the posting finishes the return itself."""
        batch = repo.batch_of_return(session, return_id)
        if batch is not None:
            cls._close(session, batch, None)

    @staticmethod
    def _close(session: Session, batch_id: UUID, adjustment_no: str | None) -> None:
        closed = repo.close_settled(session, batch_id)
        repo.insert_events(session, closed, "CLOSED", {"adjustment_no": adjustment_no}, to="CLOSED")

    # ================================================================ internals ==============
    @staticmethod
    def _batch(session: Session, day: date) -> Row:
        batch = repo.open_batch(session, day, lock=True)
        if batch is None:
            raise Conflict("Carton slips are not made for this date yet", code="ECOM_NO_SLIPS")
        return batch

    @staticmethod
    def _batch_of(entry: Row) -> Row:
        return {
            "id": entry["batch_id"],
            "batch_no": entry["batch_no"],
            "entry_date": entry["entry_date"],
        }

    @staticmethod
    def _by_id(rows: list[Row], ids: list[UUID]) -> dict[UUID, Row]:
        found = {r["id"]: r for r in rows}
        if len(set(ids)) != len(ids) or set(ids) != set(found):
            raise ValidationFailed(
                "The list does not match the goods; load the page again", code="ECOM_LINE_UNKNOWN"
            )
        return found

    def _lines(self, session: Session, batch_id: UUID, ids: list[UUID]) -> dict[UUID, Row]:
        return self._by_id(repo.packaging_lines(session, batch_id, ids), ids)

    def _entries(self, session: Session, ids: list[UUID]) -> dict[UUID, Row]:
        repo.lock_entries(session, ids)
        return self._by_id(repo.ri_entries(session, ids=ids), ids)

    @staticmethod
    def _fail(errors: Errors, row: Row, message: str) -> None:
        errors.setdefault(f"lines.{row['id']}", []).append(f"{row['product_name']}: {message}")

    def _check_count(self, errors: Errors, row: Row, given: s.CountIn, limit: int) -> None:
        if given.qty > limit:
            self._fail(errors, row, f"at most {limit}")
        elif given.qty < limit and not given.note:
            self._fail(errors, row, f"say why {limit - given.qty} piece(s) are missing")

    @staticmethod
    def _new_lot(
        session: Session, actor: CurrentUser, batch: Row, product_id: UUID, condition: str
    ) -> UUID:
        return ledger_service.create_stock_lot(
            session,
            stock_item_id=ledger_service.finished_good_item(session, product_id, actor.id),
            condition_class=condition,
            source_condition_code="ECOM_ONLINE_RETURN",
            created_by=actor.id,
            ecom_batch_id=batch["id"],
        )

    @staticmethod
    def _move(
        session: Session,
        actor: CurrentUser,
        batch: Row,
        lot: UUID,
        source: UUID | None,
        target: UUID | None,
        qty: int,
        key: str,
        movement_type: str = "TRANSFER_IN",
        reason: str | None = None,
    ) -> None:
        about = f"Online returns {batch['batch_no']} ({batch['entry_date']:%d-%m-%Y})"
        ledger_service.move_stock(
            session,
            lot_id=lot,
            from_location_id=source,
            to_location_id=target,
            qty=qty,
            movement_type=movement_type,
            reference_type=REF_TYPE,
            reference_id=batch["id"],
            idempotency_key=f"ecom-online:{key}",
            actor_id=actor.id,
            reason=f"{about}: {reason}" if reason else about,
        )

    @staticmethod
    def _location(session: Session, setting: tuple[str, str]) -> UUID:
        found = repo.setting_location(session, *setting)
        if found is None:
            log.error("ecom_setting_location_invalid", key=setting[0])
            raise ServiceUnavailable(
                f"System setting {setting[0]} does not name an active location",
                code="SETTING_INVALID",
            )
        return found

    @staticmethod
    def _assert_may(session: Session, actor: CurrentUser, *steps: str) -> None:
        if not any(repo.may(session, actor.id, step) for step in steps):
            raise PermissionDenied("This step belongs to another role")

    def _run(
        self,
        actor: CurrentUser,
        steps: tuple[str, ...],
        idem: IdempotencyKey,
        work: Callable[[Session], BaseModel],
        *,
        status: int = 200,
    ) -> IdempotentResult:
        """One transaction per command; the same key gives the first result again (G-16)."""
        with self._uow.transaction(actor.id) as session:

            def run() -> tuple[int, dict[str, Any]]:
                self._assert_may(session, actor, *steps)
                return status, work(session).model_dump(mode="json")

            return run_idempotent(session, idem, actor.id, run)

    def _command(
        self,
        actor: CurrentUser,
        steps: tuple[str, ...],
        idem: IdempotencyKey,
        work: Callable[[Session], date],
        *,
        status: int = 200,
    ) -> IdempotentResult:
        """A command that answers with the date it worked on."""
        return self._run(
            actor,
            steps,
            idem,
            lambda session: self._detail(session, actor, work(session)),
            status=status,
        )

    def _on_day(
        self,
        actor: CurrentUser,
        step: str,
        day: date,
        idem: IdempotencyKey,
        work: Callable[[Session], None],
        *,
        status: int = 200,
    ) -> IdempotentResult:
        def run(session: Session) -> date:
            repo.lock_date(session, day)  # one command on a date at a time
            work(session)
            return day

        return self._command(actor, (step,), idem, run, status=status)
