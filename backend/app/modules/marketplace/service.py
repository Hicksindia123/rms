"""Marketplace import and refund CN preparation (DEC-104).

Import: rows are new, unchanged (duplicate), changed (the earlier version is kept), locked (a
Credit Note was made from the row: never changed) or failed. One bad row never rejects the file.

Preparation: the refunded items of a return are matched live to the imported rows (matching.py);
the amounts shown are recalculated and written by rms_private.issue_ecom_refund_cn.
"""

from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from multiprocessing import get_context
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ServiceUnavailable, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.marketplace import entry_check as ec
from app.modules.marketplace import flipkart_status as fs
from app.modules.marketplace import listing_match as lm
from app.modules.marketplace import mapping_sheet as ms
from app.modules.marketplace import matching as m
from app.modules.marketplace import report_answer as ra
from app.modules.marketplace import repository as repo
from app.modules.marketplace.adapters import (
    MAX_FILE_BYTES,
    Report,
    ReportError,
    parse,
    same_source,
)
from app.modules.marketplace.schemas import (
    Amounts,
    CnLineOut,
    CnListDateOut,
    CnListOut,
    CnListRowOut,
    ImportBatchOut,
    ImportHistoryOut,
    ImportIssueOut,
    ImportIssuesOut,
    IssuedCnOut,
    IssueRefundCnIn,
    ListingChoiceIn,
    ListingMapIn,
    ListingRowOut,
    ListingsOut,
    MatchChoiceIn,
    PreparationOut,
    PrepItemOut,
    ProductChoiceOut,
    ReturnMatchesOut,
    ReturnMatchOut,
    SheetDifferenceOut,
    SheetMatchOut,
    SheetPreviewOut,
    SheetProblemOut,
    SheetSaveIn,
    SourceRowOut,
)

log = structlog.get_logger(__name__)

FLIPKART = "FLIPKART"
MARKETPLACES = ("AMAZON", FLIPKART)
HISTORY_LIMIT = 200
ISSUE_LIMIT = 1000
LIST_LIMIT = 500
SHEET_TITLES = 100  # titles listed as "not imported"
OPEN_STATUSES = ("PENDING_UNBOXING", "UNBOXED")
_INLINE_BYTES = 512 * 1024  # small files are read in place; large ones in their own process

_BLOCKERS = {
    m.ORDER_NOT_FOUND: "the order is not in the imported reports; import the report of that month",
    m.ITEM_NOT_MATCHED: "no listing of the order is confirmed as this product",
    m.REFUND_PENDING: "the sale is imported, but the marketplace has not reported a refund yet",
    m.REPLACEMENT_SENT: "Flipkart sent a replacement for this return, so it is no refund; check it",
    m.AMBIGUOUS: "several refunds fit; choose the right one",
    m.QTY_DIFFERS: "the refunded quantity of the marketplace differs from the return",
    m.NO_REPORT: "sold on the website: enter the value from the invoice",
}
_FLAG_TEXT = {
    "TAX_MISMATCH": "the GST amount does not fit the GST rate of the report",
    "TOTAL_DIFFERS": "taxable value + GST differs from the invoice total of the report",
}


@dataclass(frozen=True, slots=True)
class ReportAnswers:
    """DEC-108: the answers of the reports for one return, by return item."""

    payment_type: str | None
    items: dict[UUID, ra.Answer]

    @property
    def proven(self) -> bool:
        return bool(self.items) and all(a.proven for a in self.items.values())


def read_report(marketplace: str, content: bytes) -> Report | fs.StatusReport:
    """A 35,000-row workbook takes a while: parsing it in its own process keeps the API free."""
    if len(content) <= _INLINE_BYTES:
        return parse(marketplace, content)
    with ProcessPoolExecutor(max_workers=1, mp_context=get_context("spawn")) as pool:
        try:
            return pool.submit(parse, marketplace, content).result()
        except BrokenProcessPool as exc:
            log.error("marketplace_parse_process_died", exc_info=exc)
            raise ServiceUnavailable(
                "The file could not be read now; nothing was imported. Try again",
                code="IMPORT_PARSER_FAILED",
            ) from exc


class MarketplaceService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ================================================================ import ==================
    def import_report(
        self,
        user: CurrentUser,
        marketplace: str,
        file_name: str,
        content: bytes,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        if not content:
            raise ValidationFailed("The file is empty", code="IMPORT_FILE_INVALID")
        try:
            report = read_report(marketplace, content)  # outside the transaction
        except ReportError as exc:
            raise ValidationFailed(str(exc), code="IMPORT_FILE_INVALID") from exc

        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, ImportBatchOut]:
                repo.lock_import(session, marketplace)
                if isinstance(report, fs.StatusReport):
                    batch_id = self._store_status(session, marketplace, file_name, content, report)
                else:
                    batch_id = self._store(session, marketplace, file_name, content, report)
                row = repo.batch(session, batch_id)
                if row is None:  # inserted above in this transaction: cannot happen
                    raise Conflict("The import was not stored", code="IMPORT_NOT_STORED")
                return 201, ImportBatchOut(**row)

            return run_idempotent(session, idem, user.id, command)

    @staticmethod
    def _store(
        session: Session, marketplace: str, file_name: str, content: bytes, report: Report
    ) -> UUID:
        known = repo.existing(session, marketplace, [r.row_key for r in report.rows])
        new: list[dict[str, Any]] = []
        changed: list[dict[str, Any]] = []
        payment: list[dict[str, Any]] = []
        issues = [
            {
                "source_row": f.source_row,
                "kind": "FAILED",
                "order_id": f.order_id,
                "reason": f.reason,
            }
            for f in report.failed
        ]
        locked = 0
        differs = [
            r.row_key
            for r in report.rows
            if (k := known.get(r.row_key)) and k["content_hash"] != r.content_hash
        ]
        sources = repo.sources(session, marketplace, differs)
        for r in report.rows:
            old = known.get(r.row_key)
            if old is None:
                new.append(r.record())
                continue
            # DEC-118: a file saved again by Excel has no seconds; that alone is no change.
            if old["content_hash"] == r.content_hash or same_source(sources[r.row_key], r.source):
                if r.payment_type and old["payment_type"] is None:
                    payment.append({"row_key": r.row_key, "payment_type": r.payment_type})
                continue
            if old["locked"]:
                locked += 1
                reason = "Changed in this report, but a Credit Note was issued from it: kept as is"
            else:
                changed.append(r.record())
                reason = "Changed since the earlier import: updated, the earlier values are kept"
            issues.append(
                {
                    "source_row": r.source_row,
                    "kind": "LOCKED" if old["locked"] else "UPDATED",
                    "order_id": r.order_id,
                    "reason": reason,
                }
            )
        days = [r.event_date for r in report.rows]
        counts = {
            "rows_total": report.total,
            "rows_new": len(new),
            "rows_updated": len(changed),
            "rows_locked": locked,
            "rows_failed": len(report.failed),
        }
        batch_id = repo.insert_batch(
            session,
            {
                "marketplace": marketplace,
                "report_kind": report.kind,
                "file_name": file_name,
                "file_sha256": hashlib.sha256(content).hexdigest(),
                **counts,
                "rows_duplicate": report.total
                - len(new)
                - len(changed)
                - locked
                - len(report.failed),
                "first_event": min(days, default=None),
                "last_event": max(days, default=None),
            },
        )
        repo.insert_rows(session, marketplace, batch_id, new)
        repo.update_rows(session, marketplace, batch_id, changed)
        repo.fill_payment_types(session, marketplace, payment)
        repo.insert_issues(session, batch_id, issues)
        log.info("marketplace_imported", batch_id=str(batch_id), marketplace=marketplace, **counts)
        return batch_id

    @staticmethod
    def _store_status(
        session: Session, marketplace: str, file_name: str, content: bytes, report: fs.StatusReport
    ) -> UUID:
        """DEC-113: Orders Report / Returns Report. The newest state of every record is kept."""
        key = "item_ref" if report.kind == fs.ORDERS else "return_ref"
        known = repo.existing_status(session, report.kind, [r[key] for r in report.records])
        new = [r for r in report.records if r[key] not in known]
        changed = [
            r
            for r in report.records
            if (old := known.get(r[key])) and old != r and fs.is_newer(report.kind, old, r)
        ]
        counts = {
            "rows_total": report.total,
            "rows_new": len(new),
            "rows_updated": len(changed),
            "rows_locked": 0,
            "rows_failed": len(report.failed),
        }
        batch_id = repo.insert_batch(
            session,
            {
                "marketplace": marketplace,
                "report_kind": report.kind,
                "file_name": file_name,
                "file_sha256": hashlib.sha256(content).hexdigest(),
                **counts,
                "rows_duplicate": report.total - len(new) - len(changed) - len(report.failed),
                "first_event": min(report.days, default=None),
                "last_event": max(report.days, default=None),
            },
        )
        repo.save_status(session, report.kind, batch_id, [*new, *changed])
        repo.insert_issues(
            session,
            batch_id,
            [
                {
                    "source_row": f.source_row,
                    "kind": "FAILED",
                    "order_id": f.order_id,
                    "reason": f.reason,
                }
                for f in report.failed
            ],
        )
        log.info("marketplace_imported", batch_id=str(batch_id), marketplace=marketplace, **counts)
        return batch_id

    def history(
        self, user: CurrentUser, marketplace: str | None, *, can_import: bool
    ) -> ImportHistoryOut:
        with self._uow.transaction(user.id) as session:
            found = repo.batches(session, marketplace, HISTORY_LIMIT)
        return ImportHistoryOut(
            can_import=can_import,
            max_file_mb=MAX_FILE_BYTES // (1024 * 1024),
            batches=[ImportBatchOut(**r) for r in found],
        )

    def issues(self, user: CurrentUser, batch_id: UUID) -> ImportIssuesOut:
        with self._uow.transaction(user.id) as session:
            row = repo.batch(session, batch_id)
            if row is None:
                raise NotFound("Import not found", code="IMPORT_NOT_FOUND")
            found = repo.issues(session, batch_id, ISSUE_LIMIT + 1)
        return ImportIssuesOut(
            batch=ImportBatchOut(**row),
            issues=[ImportIssueOut(**r) for r in found[:ISSUE_LIMIT]],
            truncated=len(found) > ISSUE_LIMIT,
        )

    # ================================================================ portal check (DEC-108) ==
    @staticmethod
    def checks_after_import(session: Session) -> bool:
        return repo.portal_check_setting(session).get("after_import") is True

    @staticmethod
    def report_answers(
        session: Session, returns: list[dict[str, Any]], items: list[dict[str, Any]]
    ) -> dict[UUID, ReportAnswers]:
        """Service-to-service: what the reports say about each product of the returns.
        `returns`: return_id, platform_code, order_id; `items`: id, return_id, product_id, qty."""
        rows: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
        for row in repo.order_rows(
            session, sorted({(r["platform_code"], r["order_id"]) for r in returns})
        ):
            rows[(row["marketplace"], row["order_id"])].append(row)
        orders: dict[str, list[dict[str, Any]]] = defaultdict(list)
        back: dict[str, list[dict[str, Any]]] = defaultdict(list)
        numbers = sorted({r["order_id"] for r in returns if r["platform_code"] == FLIPKART})
        for target, found in zip((orders, back), repo.status_rows(session, numbers), strict=True):
            for row in found:
                target[row["order_id"]].append(row)
        of: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
        for i in items:
            of[i["return_id"]].append(i)
        free = repo.free_items(session, [r["return_id"] for r in returns])
        packets = MarketplaceService._packets(session, returns)
        out: dict[UUID, ReportAnswers] = {}
        for r in returns:
            flipkart = r["platform_code"] == FLIPKART
            mine = rows[(r["platform_code"], r["order_id"])]
            paid = sorted(
                (x for x in mine if x["payment_type"]),
                key=lambda x: (x["order_date"] or x["event_date"], x["item_ref"]),
            )
            out[r["return_id"]] = ReportAnswers(
                payment_type=paid[0]["payment_type"] if paid else None,
                items={
                    i["id"]: ra.answer(
                        platform=r["platform_code"],
                        platform_has_report=r["platform_code"] in MARKETPLACES,
                        product_id=i["product_id"],
                        qty=int(i["qty"]),
                        rows=mine,
                        orders=orders[r["order_id"]] if flipkart else [],
                        returns=back[r["order_id"]] if flipkart else [],
                        others=sum(int(p["qty"]) for p in packets(r["return_id"], i["product_id"])),
                        others_open=MarketplaceService._uncredited(
                            packets(r["return_id"], i["product_id"])
                        ),
                    )
                    for i in of[r["return_id"]]
                },
            )
            answers = out[r["return_id"]].items
            for i in of[r["return_id"]]:
                if part := free.get(i["id"]):
                    main = answers[part["main_item_id"]]
                    answers[i["id"]] = ra.free_item(main, int(i["qty"]), part["pieces"])
        return out

    @staticmethod
    def _packets(
        session: Session, returns: list[dict[str, Any]]
    ) -> Callable[[UUID, UUID | None], list[dict[str, Any]]]:
        """DEC-119: the same product in the other returns of the same order.
        `returns`: return_id, platform_code, order_id."""
        order = {r["return_id"]: (r["platform_code"], r["order_id"]) for r in returns}
        found: dict[tuple[str, str, UUID], list[dict[str, Any]]] = defaultdict(list)
        for p in repo.packets(session, sorted(set(order.values()))):
            found[(p["platform_code"], p["order_id"], p["product_id"])].append(p)

        def others(return_id: UUID, product_id: UUID | None) -> list[dict[str, Any]]:
            if product_id is None:
                return []
            same = found.get((*order[return_id], product_id), [])
            return [p for p in same if p["return_id"] != return_id]

        return others

    @staticmethod
    def _uncredited(packets: list[dict[str, Any]]) -> int:
        """Their pieces that a refund of the report can still belong to."""
        return sum(
            int(p["qty"])
            for p in packets
            if not p["credited"] and p["resolution_code"] != ra.FREE_REPLACEMENT
        )

    # ================================================================ gate entries (DEC-112) ==
    @staticmethod
    def report_ends(session: Session) -> dict[str, date]:
        """Last day of the imported reports per marketplace."""
        out: dict[str, date] = {}
        for p in repo.import_periods(session):
            if p["report_kind"] == fs.RETURNS:
                continue  # its days are return days
            known = out.get(p["marketplace"], p["last_event"])
            out[p["marketplace"]] = max(known, p["last_event"])
        return out

    @staticmethod
    def entry_findings(
        session: Session,
        returns: list[dict[str, Any]],
        items: list[dict[str, Any]],
        labels: dict[str, str],
    ) -> dict[UUID, list[ec.Finding]]:
        """Service-to-service: what is wrong with the gate entries, or could not be checked.
        `returns`: id, platform_code, order_id, entry_date; `items`: id, return_id, product_id,
        product_text, qty."""
        setting = repo.entry_check_setting(session)
        formats = setting.get("order_id_formats")
        try:
            if not isinstance(formats, dict):
                raise ValueError("order_id_formats is required")
            for pattern in formats.values():
                re.compile(pattern)
        except (ValueError, TypeError, re.error) as exc:
            log.error("ecommerce_entry_check_setting_invalid", error=str(exc), value=setting)
            raise ServiceUnavailable(
                "System setting ecommerce_entry_check is not valid",
                code="SETTING_INVALID",
                details={"key": "ecommerce_entry_check"},
            ) from exc
        periods = repo.import_periods(session)
        with_report = {p["marketplace"] for p in periods}

        found: dict[tuple[str, str], ec.Lookup] = defaultdict(ec.Lookup)
        keys = sorted({(r["platform_code"], r["order_id"]) for r in returns})
        for row in repo.order_rows(session, keys):
            found[(row["marketplace"], row["order_id"])].rows.append(row)
        # The Orders Report lists every item with its pieces: it wins over the tax report rows.
        flipkart = sorted({o for p, o in keys if p == FLIPKART})
        listed: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in repo.status_rows(session, flipkart)[0]:
            listed[row["order_id"]].append(row)
        for order_id, lines in listed.items():
            found[(FLIPKART, order_id)].rows = lines
        missing = [k for k in keys if not found[k].rows]
        typed = {k: ec.variants(k[1]) for k in missing}
        near = {
            (r["marketplace"], r["order_id"]): r
            for r in repo.orders_in_reports(
                session, sorted({k[1] for k in missing}.union(*typed.values()))
            )
        }
        for key in missing:
            platform, order_id = key
            found[key].elsewhere = next((m for m in MARKETPLACES if (m, order_id) in near), None)
            found[key].similar = [
                near[(platform, v)] for v in sorted(typed[key]) if (platform, v) in near
            ]
        # A Flipkart order number tells its order day, and the Orders Report holds every order of
        # its days. (The Sales Report does not: it lists an order once it is invoiced.)
        numbers = [o for p, o in missing if p == FLIPKART and ec.fits(p, o, formats) is not False]
        covered = ra.coverage(
            [(p["first_event"], p["last_event"]) for p in periods if p["report_kind"] == fs.ORDERS]
        )
        for order_id, (low, high) in repo.neighbour_dates(session, numbers).items():
            hit = found[(FLIPKART, order_id)]
            hit.ordered_on = high
            hit.due = covered(min(low, high), max(low, high))

        free = repo.free_items(session, [r["id"] for r in returns])
        packets = MarketplaceService._packets(
            session, [{**r, "return_id": r["id"]} for r in returns]
        )
        of: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
        for i in items:
            pieces = free[i["id"]]["pieces"] if i["id"] in free else None
            others = packets(i["return_id"], i["product_id"])
            of[i["return_id"]].append({**i, "free_pieces": pieces, "other_packets": others})
        return {
            r["id"]: ec.check(
                platform_code=r["platform_code"],
                order_id=r["order_id"],
                entry_date=r["entry_date"],
                items=of[r["id"]],
                found=found[(r["platform_code"], r["order_id"])],
                formats=formats,
                labels=labels,
                has_report=r["platform_code"] in with_report,
            )
            for r in returns
        }

    # ================================================================ matching ================
    def return_matches(
        self, user: CurrentUser, *, state: str, platform: str | None, q: str | None
    ) -> ReturnMatchesOut:
        """The executive's view: which refunded returns still miss a marketplace record."""
        with self._uow.transaction(user.id) as session:
            found = repo.refunded_returns(
                session, state=state, platform=platform, q=q, limit=LIST_LIMIT
            )
            status = self.match_statuses(session, found)
        return ReturnMatchesOut(
            rows=[
                ReturnMatchOut.model_validate({**r, "match_status": status[r["return_id"]]})
                for r in found
            ]
        )

    @staticmethod
    def refunded_returns(
        session: Session,
        *,
        state: str,
        platform: str | None,
        q: str | None,
        date_from: date | None,
        date_to: date | None,
    ) -> list[dict[str, Any]]:
        """Service-to-service: refunded returns with their credit note (Accounts list)."""
        return repo.refunded_returns(
            session,
            state=state,
            platform=platform,
            q=q,
            date_from=date_from,
            date_to=date_to,
            limit=LIST_LIMIT,
        )

    @classmethod
    def match_statuses(cls, session: Session, returns: list[dict[str, Any]]) -> dict[UUID, str]:
        """One status per return: the first item that is not clear decides."""
        out: dict[UUID, str] = {}
        for return_id, items in cls._match(session, returns).items():
            statuses = [match.status for _, match in items]
            open_ones = [s for s in statuses if s not in m.READY]
            confirmed = m.CONFIRMED if m.CONFIRMED in statuses else m.MATCHED
            out[return_id] = open_ones[0] if open_ones else confirmed
        for r in returns:
            if r["cn_no"]:
                out[r["return_id"]] = "ISSUED"
        return out

    @staticmethod
    def _match(
        session: Session,
        returns: list[dict[str, Any]],
        rows: list[dict[str, Any]] | None = None,
    ) -> dict[UUID, list[tuple[dict[str, Any], m.ItemMatch]]]:
        ids = [r["return_id"] for r in returns]
        if rows is None:
            rows = repo.order_rows(
                session, sorted({(r["platform_code"], r["order_id"]) for r in returns})
            )
        by_order: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            by_order[(row["marketplace"], row["order_id"])].append(row)
        chosen = repo.choices(session, ids)
        items: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
        for i in repo.refund_items(session, ids):
            items[i["return_id"]].append(i)
        packets = MarketplaceService._packets(session, returns)
        out: dict[UUID, list[tuple[dict[str, Any], m.ItemMatch]]] = {}
        for r in returns:
            out[r["return_id"]] = [
                (
                    i,
                    m.match_item(
                        platform_has_report=r["platform_code"] in MARKETPLACES,
                        product_id=i["product_id"],
                        qty=int(i["refund_qty"]),
                        rows=by_order[(r["platform_code"], r["order_id"])],
                        choice=chosen.get(i["item_id"]),
                        shipped_again=i["resolution_code"] == ra.GENERAL_RETURN,
                        others=MarketplaceService._uncredited(
                            packets(r["return_id"], i["product_id"])
                        ),
                    ),
                )
                for i in items[r["return_id"]]
            ]
        free = repo.free_items(session, ids)
        for return_id, found in out.items():
            by_item = {i["item_id"]: match for i, match in found}
            out[return_id] = [
                (i, m.match_free_item(int(i["refund_qty"]), part, by_item[part["main_item_id"]]))
                if (part := free.get(i["item_id"]))
                and part["main_item_id"] in by_item  # the main product is credited too
                and i["item_id"] not in chosen
                else (i, match)
                for i, match in found
            ]
        return out

    # ================================================================ preparation sheet =======
    @classmethod
    def preparation(
        cls, session: Session, return_id: UUID, labels: dict[str, str], *, can_issue: bool
    ) -> PreparationOut:
        ret = repo.refunded_return(session, return_id)
        if ret is None:
            raise Conflict(
                "This order has no refund: a free replacement gets no credit note",
                code="ECOM_CN_NOT_NEEDED",
            )
        rows = repo.order_rows(session, [(ret["platform_code"], ret["order_id"])])
        matches = cls._match(session, [ret], rows)[return_id]
        issued = ret["cn_no"] is not None
        blockers: list[str] = []
        warnings: list[str] = []
        items: list[PrepItemOut] = []
        frozen = repo.issued_lines(session, return_id) if issued else []
        for item, match in matches:
            lines = (
                [CnLineOut(**ln) for ln in frozen if ln["item_id"] == item["item_id"]]
                if issued
                else [cls._line(item["item_id"], u) for u in match.uses]
            )
            if not issued:
                if match.status not in m.READY:
                    blockers.append(f"{item['product_text']}: {_BLOCKERS[match.status]}")
                for use in match.uses:
                    if use.row is None:
                        continue
                    warnings += [
                        f"{item['product_text']}: {_FLAG_TEXT[f]}"
                        for f in use.row["flags"]
                        if f in _FLAG_TEXT
                    ]
                    if use.row["product_id"] != item["product_id"]:
                        warnings.append(
                            f"{item['product_text']}: the refund is for another product "
                            f"({use.row['product_text']})"
                        )
            items.append(
                PrepItemOut(
                    **{k: v for k, v in item.items() if k != "return_id"},
                    match_status="ISSUED" if issued else match.status,
                    lines=lines,
                )
            )
        if not issued and ret["status"] not in OPEN_STATUSES:
            blockers.append(f"{ret['return_no']} is {labels.get(ret['status'], ret['status'])}")
        parts = [ln for i in items for ln in i.lines]
        kept = {r["id"] for r in m.drop_cancelled_refunds(rows)}
        return PreparationOut(
            **{
                k: ret[k]
                for k in (
                    "return_id",
                    "return_no",
                    "entry_date",
                    "platform_code",
                    "platform_label",
                    "order_id",
                    "status",
                    "resolved_at",
                    "resolution_note",
                )
            },
            status_label=labels.get(ret["status"], ret["status"]),
            items=items,
            rows=[
                SourceRowOut.model_validate({**r, "taken_back": r["id"] not in kept}) for r in rows
            ],
            totals=cls._totals(parts) if parts and not blockers else None,
            warnings=warnings,
            blockers=blockers,
            credit_note=IssuedCnOut(
                cn_no=ret["cn_no"],
                cn_date=ret["cn_date"],
                cn_value=ret["cn_value"],
                remarks=ret["remarks"],
                created_at=ret["cn_created_at"],
                created_by_name=ret["cn_created_by_name"],
            )
            if issued
            else None,
            can_edit=can_issue and not issued and ret["status"] in OPEN_STATUSES,
            can_issue=can_issue and not issued and not blockers and bool(parts),
            business_today=repo.business_today(session),
        )

    @staticmethod
    def _line(item_id: UUID, use: m.Use) -> CnLineOut:
        return CnLineOut(
            item_id=item_id,
            basis=use.basis,
            pieces=use.pieces,
            gst_pct=use.gst_pct,
            reason=use.reason,
            transaction_id=use.row["id"] if use.row else None,
            row_pieces=use.row["pieces"] if use.row else None,
            total_value=use.total,
            **use.amounts,
        )

    @staticmethod
    def _totals(lines: list[CnLineOut]) -> Amounts:
        return Amounts(
            **{f: sum((getattr(ln, f) for ln in lines), Decimal(0)) for f in Amounts.model_fields}
        )

    # --- decisions of E-Commerce Accounts (inside the caller's transaction) --------------------
    @staticmethod
    def choose(
        session: Session, sheet: PreparationOut, item_id: UUID, payload: MatchChoiceIn | None
    ) -> None:
        if not sheet.can_edit:
            raise Conflict(
                "The credit note of this return cannot change now", code="ECOM_CN_ISSUED"
            )
        if item_id not in {i.item_id for i in sheet.items}:
            raise NotFound("This item is not on the sheet", code="ITEM_NOT_ON_SHEET")
        if payload is None:
            repo.delete_choice(session, item_id)
            return
        rows = {r.id: r for r in sheet.rows}
        item = next(i for i in sheet.items if i.item_id == item_id)
        pieces = 0
        for tx in set(payload.transaction_ids or []):
            row = rows.get(tx)
            if row is None or row.event_type not in ("REFUND", "SALE") or row.taken_back:
                raise ValidationFailed(
                    "A chosen record is not a refund or sale of this order", code="ROW_NOT_USABLE"
                )
            if row.pieces is None:
                raise ValidationFailed(
                    "Confirm first which product the chosen listing is",
                    code="LISTING_NOT_CONFIRMED",
                )
            pieces += row.pieces - row.used
        if payload.transaction_ids and pieces < item.refund_qty:
            raise ValidationFailed(
                f"The chosen records cover {pieces} of {item.refund_qty} piece(s)",
                code="ROWS_TOO_SHORT",
            )
        ids = sorted({str(t) for t in payload.transaction_ids}) if payload.transaction_ids else None
        repo.upsert_choice(
            session,
            item_id,
            {
                "transaction_ids": ids,
                "manual_taxable": payload.manual_taxable,
                "manual_gst_pct": payload.manual_gst_pct,
                "is_inter_state": payload.is_inter_state,
                "reason": payload.reason.strip(),
            },
        )

    @staticmethod
    def confirm_listing(
        session: Session, sheet: PreparationOut, transaction_id: UUID, payload: ListingMapIn
    ) -> None:
        if not sheet.can_edit:
            raise Conflict(
                "The credit note of this return cannot change now", code="ECOM_CN_ISSUED"
            )
        row = next((r for r in sheet.rows if r.id == transaction_id), None)
        if row is None:
            raise NotFound("The record is not of this order", code="ROW_NOT_USABLE")
        if not repo.product_exists(session, payload.product_id):
            raise NotFound("Product not found", code="PRODUCT_NOT_FOUND")
        repo.map_listing(
            session,
            {"marketplace": sheet.platform_code, "listing_id": row.listing_id, "sku": row.sku},
            payload.product_id,
            payload.pieces_per_unit,
        )
        log.info("marketplace_listing_confirmed", product_id=str(payload.product_id))

    # --- DEC-106: match the listings to the RMS products ----------------------------------------
    @staticmethod
    def _rules(session: Session) -> lm.Rules:
        value = repo.match_rules(session)
        try:
            aliases = {str(k).upper(): str(v).upper() for k, v in value["aliases"].items()}
            rules = lm.Rules(aliases, int(value["min_returns"]))
        except (TypeError, KeyError, AttributeError, ValueError) as exc:
            log.error("listing_match_setting_invalid", value=value)
            raise Conflict(
                "System setting marketplace.listing_match is not valid",
                code="SETTING_INVALID",
                details={"key": "marketplace.listing_match"},
            ) from exc
        if rules.min_returns < 2:
            raise Conflict(
                "System setting marketplace.listing_match: min_returns must be 2 or more",
                code="SETTING_INVALID",
                details={"key": "marketplace.listing_match"},
            )
        return rules

    @classmethod
    def _proposals(
        cls, session: Session, rows: list[dict[str, Any]], products: list[dict[str, Any]]
    ) -> list[lm.Proposal | None]:
        """One per row; None = already matched."""
        if all(r["product_id"] for r in rows):
            return [None] * len(rows)
        matcher = lm.ListingMatcher(products, repo.returned_products(session), cls._rules(session))
        seen: dict[tuple[str, str, str], dict[UUID, int]] = defaultdict(dict)
        for h in repo.returned_by_listing(session):
            key = (h["marketplace"], h["listing_id"], h["sku"])
            seen[key][h["product_id"]] = int(h["returns"])
        return [
            None
            if r["product_id"]
            else matcher.match(
                r["sku"],
                r["product_title"],
                seen.get((r["marketplace"], r["listing_id"], r["sku"]), {}),
            )
            for r in rows
        ]

    @classmethod
    def listings(
        cls, session: Session, *, can_edit: bool, matched_now: int | None = None
    ) -> ListingsOut:
        rows = repo.listings(session)
        products = repo.active_products(session)
        names = {p["id"]: f"{p['code']} - {p['name']}" for p in products}
        out: list[ListingRowOut] = []
        for r, found in zip(rows, cls._proposals(session, rows, products), strict=True):
            suggested = found.product_id if found else None
            out.append(
                ListingRowOut.model_validate(
                    {
                        **r,
                        "match_reason": found.reason if found else r["match_reason"],
                        "system_can_match": found is not None and found.level == lm.SURE,
                        "suggested_id": suggested,
                        "suggested_text": names[suggested] if suggested else None,
                    }
                )
            )
        return ListingsOut(
            rows=out,
            products=[ProductChoiceOut(id=i, text=t) for i, t in names.items()],
            matched_now=matched_now,
            can_edit=can_edit,
        )

    @classmethod
    def match_listings(cls, session: Session) -> ListingsOut:
        """The Match Products button: every open listing with clear evidence, nothing else."""
        rows = repo.listings(session)
        found = cls._proposals(session, rows, repo.active_products(session))
        matched = sum(
            repo.map_listing_by_system(session, r, p.product_id, p.reason)
            for r, p in zip(rows, found, strict=True)
            if p is not None and p.level == lm.SURE and p.product_id is not None
        )
        log.info("marketplace_listings_matched", matched=matched, listings=len(rows))
        return cls.listings(session, can_edit=True, matched_now=matched)

    @classmethod
    def choose_listing(cls, session: Session, payload: ListingChoiceIn) -> ListingsOut:
        key = {
            "marketplace": payload.marketplace,
            "listing_id": payload.listing_id,
            "sku": payload.sku,
        }
        if not any(all(r[k] == v for k, v in key.items()) for r in repo.listings(session)):
            raise NotFound("This listing is not in the imported reports", code="LISTING_NOT_FOUND")
        if not repo.product_exists(session, payload.product_id):
            raise NotFound("Product not found", code="PRODUCT_NOT_FOUND")
        repo.map_listing(session, key, payload.product_id, payload.pieces_per_unit)
        log.info("marketplace_listing_confirmed", product_id=str(payload.product_id))
        return cls.listings(session, can_edit=True)

    # --- DEC-107: the mapping sheet ---------------------------------------------------------------
    @staticmethod
    def read_mapping_sheet(content: bytes) -> ms.Sheet:
        try:
            return ms.read_sheet(content)
        except ms.SheetError as exc:
            raise ValidationFailed(str(exc), code="MAPPING_SHEET_INVALID") from exc

    @classmethod
    def preview_sheet(cls, session: Session, sheet: ms.Sheet) -> SheetPreviewOut:
        names = repo.sheet_names(session) or {}
        if not isinstance(names, dict) or not all(isinstance(v, str) for v in names.values()):
            log.error("sheet_names_setting_invalid", value=names)
            raise Conflict(
                "System setting marketplace.sheet_names is not valid",
                code="SETTING_INVALID",
                details={"key": "marketplace.sheet_names"},
            )
        listings = repo.listings(session)
        products = repo.active_products(session)
        texts = {p["id"]: f"{p['code']} - {p['name']}" for p in products}
        current = {(r["marketplace"], r["listing_id"], r["sku"]): r for r in listings}
        proposals = dict(zip(current, cls._proposals(session, listings, products), strict=True))
        found = ms.compare(sheet, listings, products, names)

        def other(row: dict[str, Any]) -> str | None:
            if row["settled"]:
                return None
            own = proposals[(row["marketplace"], row["listing_id"], row["sku"])]
            if own is None or own.product_id is None or own.product_id == row["product_id"]:
                return None
            return texts[own.product_id]

        return SheetPreviewOut(
            rows_read=sheet.rows_read,
            new=[
                SheetMatchOut(
                    **{k: v for k, v in r.items() if k != "settled"},
                    product_text=texts[r["product_id"]],
                    other_suggestion=other(r),
                )
                for r in found.new
            ],
            different=[
                SheetDifferenceOut.model_validate(
                    {
                        **r,
                        "product_text": texts[r["product_id"]],
                        "current_text": current[(r["marketplace"], r["listing_id"], r["sku"])][
                            "product_text"
                        ],
                    }
                )
                for r in found.different
            ],
            problems=[SheetProblemOut(**r) for r in found.problems],
            already_matched=found.already_matched,
            not_imported=found.not_imported[:SHEET_TITLES],
        )

    @classmethod
    def save_sheet(cls, session: Session, payload: SheetSaveIn) -> ListingsOut:
        """The rows a person confirmed. A listing matched meanwhile keeps its match."""
        known = {(r["marketplace"], r["listing_id"], r["sku"]) for r in repo.listings(session)}
        products = {p["id"] for p in repo.active_products(session)}
        for r in payload.rows:
            if (r.marketplace, r.listing_id, r.sku) not in known:
                raise NotFound(
                    f"Listing {r.sku or r.listing_id} is not in the imported reports",
                    code="LISTING_NOT_FOUND",
                )
            if r.product_id not in products:
                raise NotFound(
                    f"The product of {r.sku or r.listing_id} is not active in RMS",
                    code="PRODUCT_NOT_FOUND",
                )
        saved = sum(
            repo.map_listing_from_sheet(
                session,
                {"marketplace": r.marketplace, "listing_id": r.listing_id, "sku": r.sku},
                r.product_id,
                r.pieces_per_unit,
                f"Mapping sheet: {r.sheet_name}"[:300],
            )
            for r in payload.rows
        )
        log.info("mapping_sheet_saved", saved=saved, rows=len(payload.rows))
        return cls.listings(session, can_edit=True, matched_now=saved)

    @classmethod
    def cn_list(cls, session: Session, day: date | None, labels: dict[str, str]) -> CnListOut:
        """DEC-115: every order of one date that waits for its credit note. Each row is its own
        preparation sheet, so the list and the sheet can never show different amounts."""
        dates = [CnListDateOut(**d) for d in repo.cn_dates(session)]
        chosen = day or (dates[0].entry_date if dates else None)
        rows = []
        if chosen:
            for r in cls.refunded_returns(
                session, state="PENDING", platform=None, q=None, date_from=chosen, date_to=chosen
            ):
                sheet = cls.preparation(session, r["return_id"], labels, can_issue=True)
                used = {ln.transaction_id for i in sheet.items for ln in i.lines}
                docs = [s.marketplace_cn_no for s in sheet.rows if s.id in used]
                rows.append(
                    CnListRowOut(
                        return_id=sheet.return_id,
                        return_no=sheet.return_no,
                        platform_label=sheet.platform_label,
                        order_id=sheet.order_id,
                        products=r["products"] or "",
                        answers=sorted({i.resolution_label or "" for i in sheet.items} - {""}),
                        payment_type=next(
                            (s.payment_type for s in sheet.rows if s.payment_type), None
                        ),
                        marketplace_docs=[d for d in docs if d],
                        total=sheet.totals.total_value if sheet.totals else None,
                        warnings=sheet.warnings,
                        blockers=sheet.blockers,
                    )
                )
        return CnListOut(
            business_today=repo.business_today(session), dates=dates, entry_date=chosen, rows=rows
        )

    @staticmethod
    def issue(session: Session, sheet: PreparationOut, payload: IssueRefundCnIn) -> None:
        """Checks with a clear message; the DB function repeats them and recalculates."""
        if sheet.credit_note is not None:
            raise Conflict(
                f"{sheet.return_no} already has credit note {sheet.credit_note.cn_no}",
                code="ECOM_CN_ISSUED",
            )
        if sheet.blockers or sheet.totals is None:
            raise Conflict(
                "The credit note cannot be issued yet: " + "; ".join(sheet.blockers),
                code="ECOM_CN_INCOMPLETE",
                details={"blockers": sheet.blockers},
            )
        if sheet.totals.total_value != payload.expected_total:
            raise Conflict(
                f"The calculated value is now {sheet.totals.total_value}; reload the sheet and "
                "check it again",
                code="ECOM_CN_VALUE_CHANGED",
            )
        cn_no = payload.cn_no.strip()
        errors: dict[str, list[str]] = {}
        if not cn_no:
            errors["cn_no"] = ["Required"]
        elif holder := repo.cn_no_holder(session, cn_no, sheet.return_id):
            errors["cn_no"] = [f"Credit note {cn_no} is already used on {holder}"]
        if payload.cn_date > sheet.business_today:
            errors["cn_date"] = ["Cannot be later than today"]
        if errors:
            raise ValidationFailed("Check the credit note", code="ECOM_CN_INVALID", details=errors)
        repo.issue_cn(
            session,
            return_id=sheet.return_id,
            cn_no=cn_no,
            cn_date=payload.cn_date,
            remarks=(payload.remarks or "").strip() or None,
            expected_total=payload.expected_total,
            lines=[
                {
                    "item_id": ln.item_id,
                    "pieces": ln.pieces,
                    "reason": ln.reason,
                    **(
                        {"transaction_id": ln.transaction_id}
                        if ln.transaction_id
                        else {"free": True}
                        if ln.basis == m.FREE_ITEM
                        else {
                            "taxable": ln.taxable_value,
                            "gst_pct": ln.gst_pct,
                            "inter_state": ln.igst_amount > 0,
                        }
                    ),
                }
                for i in sheet.items
                for ln in i.lines
            ],
        )
