---
name: ledger-reconciliation
description: Rules for the RMS offline-return ledgers - Not Repaired (pending dismantling), Wastage (destroyed) and Mercury Extraction (pending -> sent -> received, grams). Use when building or changing any of these ledgers, their views, or anything that moves pieces into or out of them.
---

# Ledger reconciliation (offline returns, spec 2026-12-18)

Business spec: `offline-returns-workflow` skill. Persistence rules: `rms-supabase-persistence` skill.

## Principle
Every ledger is **derived from or written by the same transaction that moves the pieces**. Stock
itself only moves through `rms_private.rms_move_stock` (CLAUDE.md f); a ledger row never replaces a
stock movement and is never edited in place (append-only; corrections are reversing rows with a
reason).

## Not Repaired ledger
- IN: return-head rows whose head is flagged "not repaired" (configuration flag on
  `department_outcome_heads`, never the label).
- OUT: dismantling batch input (existing `dismantle_batches` / `dismantle_inputs`, BR-26..29).
- Balance per item = in - out >= 0 (DB CHECK / guard).

## Wastage ledger
- IN: categorisation condition with `is_wastage` and return heads with `is_wastage`.
- Destroyed count only; no OUT except an audited reversal.

## Mercury Extraction ledger
States per item type (sub-category or product, decided by configuration):
| state | qty | grams |
|---|---|---|
| PENDING | + when a piece is booked for mercury extraction | - |
| SENT | batch of ONE item type, qty <= pending; allowed once pending >= threshold (setting, default 500) | - |
| ACKNOWLEDGED | Production acknowledges the batch | grams_extracted (> 0) |
| RECEIVED | RI confirms | grams_received (<= extracted; variance kept) |
Invariants:
- pending(item) = booked - sent >= 0; one batch = one item type.
- grams fields only on ACKNOWLEDGED / RECEIVED, numeric(12,3) > 0.
- NEVER part of any goods-slip gate (`gs_management_gate_problem`, G-03 exits, closure checklist):
  the ledger can never block a GS from completion.

## Reconciliation query (must always hold)
For each item: received into stores = fresh issued + repaired held + not-repaired held +
wastage + mercury pending + mercury sent + still at departments + variance. Write a pgTAP test for it.
