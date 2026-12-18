"""DEC-92 P5 (user spec 2026-12-18, section 8): read-only ledgers of the offline returns.

At any time, per item type (sub-category, else category): pieces received on locked offline goods
slips, back FRESH (issuable to store) or REPAIRED (held for dispatch), NOT REPAIRED (held for
dismantling), destroyed (wastage), and the mercury ledger (pending / sent / received + grams).
The figures come from the receipt lines, routing plan lines and the mercury ledger; nothing here
changes data or gates a goods slip.
"""

from __future__ import annotations

from app.core.db import UnitOfWork
from app.core.security import CurrentUser
from app.modules.offline_ledgers import repository as repo
from app.modules.offline_ledgers.schemas import (
    ItemTypeSummaryOut,
    LedgerSummaryOut,
    NotRepairedLineOut,
    WastageLineOut,
)


class OfflineLedgersService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def summary(self, user: CurrentUser) -> LedgerSummaryOut:
        with self._uow.transaction(user.id) as session:
            return LedgerSummaryOut(
                item_types=[ItemTypeSummaryOut.model_validate(r) for r in repo.summary(session)]
            )

    def not_repaired(self, user: CurrentUser) -> list[NotRepairedLineOut]:
        with self._uow.transaction(user.id) as session:
            return [NotRepairedLineOut.model_validate(r) for r in repo.not_repaired(session)]

    def wastage(self, user: CurrentUser) -> list[WastageLineOut]:
        with self._uow.transaction(user.id) as session:
            return [WastageLineOut.model_validate(r) for r in repo.wastage(session)]
