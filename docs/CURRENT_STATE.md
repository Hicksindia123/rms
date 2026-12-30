# Offline returns: current state (2026-12-18)

> **Superseded 2026-12-19:** DEC-92 (P1–P7) is now built. This file records the flow as it was
> *before* that change. Use it to compare, not as the current flow. For the current flow see
> `docs/USER_GUIDE.md` §3–§5b and §8.3, `docs/ADMIN_GUIDE.md` §2.1 and §3.5a, and `docs/RELEASE_DEC92.md`.

This map shows the offline-return flow as it is built today. It was written before any change for the 2026-12-18 spec (skill
`.claude/skills/offline-returns-workflow`). E-Commerce returns (`ecommerce_returns`,
`ecommerce_settlement`, `ecommerce-returns` UI) are out of scope. Nothing here touches them.

## 1. Flow today (DEC-60 … DEC-89)

| # | Step | Actor (role code) | Backend | Frontend | Status after |
|---|---|---|---|---|---|
| 1 | Gate entry | Gate User (`GATE_INWARD`) | `modules/goods_slips` | `features/goods-slips` | GATE_CREATED |
| 2 | Unboxing (carton video) | Replacement Executive (`INWARD_VERIFIER`) | `modules/unboxing` | `features/unboxing` | UNBOXING |
| 3 | Item addition, counting, RO / CSR choice, categorisation, **lock** (stock booked to Inward Staging) | Executive | `modules/itemization` (`/categorisation/lock`) | `features/itemization` | PENDING_TRANSFER_SLIP |
| 4 | Transfer slips: one slip with a part per store (DEC-110, multi-GS), generate / void | **Executive** (DEC-86) | `modules/transfer_slips` | `features/transfer-slips` | TRANSFER_SLIP_GENERATED |
| 5 | Slip acknowledgement / discrepancy | Store role of the slip's store | `transfer_slips` `/acknowledge` | same | STORE_ACKNOWLEDGED |
| 6 | Store department routing (plan + issue in one tx) | Store user | `modules/department_routing` (`/store/gs/{id}/route`) | `features/department-routing` | STORE_PROCESSING |
| 7 | Receiving back in heads (several heads per line, qty each, weight for mercury) | **Store user** (no Technician / Production step) | `department_routing` `/store/routings/{id}/receive` | same | (per store READY_FOR_ANALYSIS) |
| 8 | **Store analysis: Allowed / Not Allowed**, then Send New / Send Repaired; Issue To Store (store → Main Store) | Store user | `modules/final_actions` (StoreAnalysisService, `/store-analysis/*`) | `features/store-analysis` | ANALYSIS_COMPLETED |
| 9 | Management approval (Issue CN, proposals, edits, e-stamp) | `MANAGEMENT` | `modules/management_approval` | `features/management-approval` | ACCOUNTS_PENDING / NOT_ALLOWED_HOLD |
| 10 | Replacement Slip = per-GS action sheet; Accounts Challan / CN + item amounts | Accounts | `modules/ac_entry` (`ac_action_slips`, `ac_gs_entries`, `ac_gs_item_values`) | `features/ac-entry` | DISPATCH_PENDING → IN_PROCESS |
| CSR | Complete Sales Return: no categorisation and no routing; the store does Issue To Store, then CN | Executive / store | `final_actions` `/csr-issue-to-store` | `features/store-analysis` | as 8–10 |

## 2. Stores today (`intermediate_stores`, `intermediate_store_category_map`)
Three stores, each with its own role:
- **DT**: Digital Clinical Thermometers.
- **OP**: Oval Thermometers, Prismatic Thermometers, Veterinary Thermometers (DEC-89).
- **RI**: default store. It gets every other item, plus Infrared / Non-Contact and Room & Environmental (DEC-89).

## 3. Departments and heads today (configuration)
- Departments (`item_field_library` DEPARTMENT) form a flat list: Grading, Technician (code REPAIR), Waste
  Management (no receiving), Send To Vendor, Mercury Extraction, Production (DEC-87/89).
- Received-back heads (`department_outcome_heads`, Admin screen DEC-82): one routing line may be received
  back into **any number of heads**. The total is capped at the sent qty by the DB CHECK
  `dept_routing_lines_qty_check (qty_received <= qty_sent)`. Partial receipts are allowed, and the
  outstanding quantity is `qty_sent - qty_received`. Head flags: `is_wastage`, `returns_to_routing`,
  `forces_not_allowed`, `requires_weight` (grams, e.g. `RTN_RECEIVE_MERCURY`), `can_issue_to_store`.

## 4. Ledgers today
- Stock ledger: `stock_movements` / `stock_balances` through `rms_move_stock`, by location (store,
  department, MAIN_STORE, scrap, Non-Functional).
- Mercury: only a grams value on a receipt line (`requires_weight` head). There is **no
  pending / sent / received ledger and no 500-piece batch**.
- Not Repaired: the `NOT_REPAIRED` head exists. There is **no Not Repaired ledger**. The legacy dismantling module
  (`modules/dismantling`, `dismantle_batches`, BR-26..29) is not wired to the store flow.
- Wastage: `is_wastage` conditions and heads move pieces to scrap. There is **no Wastage ledger view**.
- Accounts: Replacement Slip (per GS, totals per action). There is **no per-item sheet with Received / Send
  New / CN / Send Repaired columns**.

## 5. Conflicts between the 2026-12-18 spec and confirmed decisions
| # | Spec says | Built and confirmed today | Decision |
|---|---|---|---|
| C1 | RI generates the transfer slips; the Executive stops at categorisation | The Executive generates the slips | DEC-86 (user, 2026-12-11) |
| C2 | 2 stores: User 2 = Digital + Oval (+XL) + Prismatic; RI = everything else | 3 stores OP / DT / RI | DEC-85 / DEC-89 (user) |
| C3 | RI sets Allowed / Not Allowed for every item **before** the slips, as a hard gate | The store sets Allowed / Not Allowed **after** receiving back (store analysis) | DEC-75 (user, 2026-11-25) |
| C4 | Two departments: Technician (Repair, Inspection) and Production (Mercury Extraction, Repackaging, Cleaning, Grading) | Flat list of 6 departments, set per sub-category | DEC-87 / DEC-89 |
| C5 | Technician / Production users acknowledge the goods, then report completion in heads; the store receives after that | The store user issues and receives back. There are no Technician / Production steps | DEC-68 |
| C6 | Mercury Extraction is a deferred ledger with a 500-piece batch of one item type and grams, and never blocks a GS | Mercury Extraction is a department the goods are routed to straight away | DEC-87 / DEC-89 |
| C7 | The return quantity may differ from the sent quantity (variance tracked) | Returns of up to the sent qty; any shortfall stays outstanding on the line | P8 / DEC-68 |

## 6. Files the change would touch (once the conflicts are answered)
- New migration(s) `supabase/migrations/20261218*_dec92_*.sql`: allowed-verdict gate before the slips,
  store map / roles, department sub-reasons, department acknowledgement and completion, mercury and
  ledger tables and views, Accounts Action Sheet view.
- `backend/app/modules/transfer_slips/service.py` (gate + actor), `itemization` (verdict step after the
  lock), `department_routing/service.py` (sub-reason, department ack / completion),
  `final_actions/service.py` (analysis uses the early verdict), `intermediate_stores`, a new
  `ledgers` module (Mercury / Not Repaired / Wastage), and `ac_entry` (Accounts Action Sheet).
- Frontend: `features/transfer-slips`, `features/department-routing`, `features/store-analysis`, and new
  ledger and Accounts Action Sheet screens.
- Untouched: everything under `ecommerce_returns`, `ecommerce_settlement`, `features/ecommerce-returns`.
