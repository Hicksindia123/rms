---
name: offline-returns-workflow
description: Canonical business spec of the RMS OFFLINE returns workflow (user spec 2026-12-18) - roles (Replacement Executive, Intermediate Store RI + User 2, Technician, Production), Allowed/Not Allowed gate before transfer slips, store split, department routing with sub-reasons, asymmetric return heads, deferred Mercury Extraction ledger, post-receipt disposition and the Accounts Action Sheet. Use before changing any offline-return code (goods slips, unboxing, categorisation, transfer slips, store routing/receiving, store analysis, accounts sheet). Never applies to E-Commerce returns.
---

# Offline returns workflow (spec 2026-12-18)

Source: user task "Modify Offline-Returns Workflow" (2026-12-18). Requirements still come from
`RMS_DEVELOPMENT_MASTER_PLAN.md` + `docs/DECISIONS.md`; this skill records the 2026-12-18 target and
which parts are still **PENDING USER DECISION** because they contradict a confirmed decision.
Current implementation map: `docs/CURRENT_STATE.md`.

## Scope
- OFFLINE returns only (goods slips, `goods_slips.category_code` RO / CSR). E-Commerce returns
  (`ecommerce_returns*`, `ecommerce_settlement`) are OUT OF SCOPE: never modify them.
- Build ends at "goods received back by the intermediate store users" + the **Accounts Action Sheet**.
  Existing later steps (Accounts entry, dispatch, closure) are kept working, not removed.

## Roles
| Role | Does | Stops at |
|---|---|---|
| Replacement Executive (`INWARD_VERIFIER`) | unboxing, item addition, counting, categorisation | categorisation lock (no slips - see C1) |
| Intermediate Store User **RI** (= replacement manager) | Allowed / Not Allowed per item, party objections (new piece / CN request -> Management), transfer slips, receives all items except the User-2 group, department routing, receiving back | - |
| Intermediate Store **User 2** | receives + routes ONLY Digital Thermometers, Enclosed Oval (incl. XL), Prismatic - one shared slip, one user | - |
| Technician | acknowledges routed goods; sub-reasons **Repair, Inspection** | intimates completion with return heads |
| Production User | acknowledges routed goods; sub-reasons **Mercury Extraction, Repackaging, Cleaning, Grading** | intimates completion with return heads |

Exactly two intermediate stores to start: RI and User 2.

## Sequence
1. Gate -> unboxing -> counting -> categorisation (Executive).
2. **HARD GATE:** RI sets Allowed / Not Allowed for EVERY item (+condition). Transfer slips are
   refused (DB + service, not UI) until RI finalises it.
3. Later, for any item (Allowed or Not Allowed), RI may record a party request for a **new piece**
   or a **Credit Note**; may be escalated to **Management approval**.
4. RI generates transfer slips: User-2 group -> one slip to User 2; all other items -> RI.
5. Store user acknowledges the slip (digital receipt).
6. Department routing by the store user: to Technician (Repair | Inspection) or Production
   (Mercury Extraction | Repackaging | Cleaning | Grading).
7. Receiving role acknowledges routed goods (Technician or Production user).
   DEC-101 (2026-12-28): Visually Ok (no packing) Digital Clinical Thermometers are routed to the
   Technician (reason Inspection) by a fixed verdict rule - the store only reviews. The Technician
   counts at receipt (DEC-99) and works them with the work sheet: Inspection (On/Off or Battery
   Test: OK / Not Working / On with Error / Low Battery) -> Repair (configured steps per result;
   rest = Non-Repairable) -> Cleaning & Packaging (Water / Soap | Chemical; packed = working). The
   report is generated: packed -> Repaired Packed, Non-Repairable -> Not Repaired ledger
   (dismantling decided later).
8. Work done -> completion intimated with **return heads**: `sent_qty` of one routed line maps to
   any number of `{return_head, qty}` rows (fewer or more heads than sent); variance
   `sent - sum(returned)` is tracked, never silently forced to zero.
9. Store user receives back; disposition is visible:
   - Fresh / good pieces -> issuable to Main Store (inventory addition)
   - Repaired -> held for dispatch to the party
   - Not Repaired -> held for dismantling
10. **Accounts Action Sheet** (offline only), per item: Received Qty | Sending New Qty |
    Issuing CN Qty | Sending Repaired Qty (challan).

## Mercury Extraction (deferred ledger, never blocking)
- Mercury-bearing = every thermometer EXCEPT digital, non-contact, room thermometers (decided by
  configuration on the sub-category, never by label text).
- Choosing Mercury Extraction does NOT dispatch: it adds to a **pending** balance per item type.
- At **500** pending (threshold = setting, not code) RI sends ONE item type in one batch ->
  "sent"; Production acknowledges and reports **grams extracted**; RI confirms **grams received**.
- Must never hold, block or restrict completion of any GS. Details: `ledger-reconciliation` skill.

## Rules that always apply (CLAUDE.md)
- Guards in DB **and** service; Idempotency-Key + `rms_move_stock` for every stock move.
- Codes, not labels; new migration files only; cite DEC-xx in code/tests.
- Stop and report when the repo conflicts with this spec.

## Conflicts with earlier decisions - RESOLVED by the user 2026-12-18 (DEC-92)
- C1 + C3: DEC-86 and DEC-75 superseded for NEW goods slips: RI sets Allowed / Not Allowed right
  after the categorisation lock (hard gate) and RI generates the slips. GSs already past the lock
  finish on the old rules.
- C2: OP merged into DT = "User 2" (Digital + Oval + Prismatic); Veterinary -> RI (default store);
  OP deactivated, never deleted.
- C4 + C5: two departments (Technician: Repair, Inspection; Production: Mercury Extraction,
  Repackaging, Cleaning, Grading) with Technician / Production users who acknowledge and report
  completion; the store user confirms the receipt back.
- C6: booking to Mercury Extraction = mercury PENDING ledger; settles the piece for its GS.
- C7 (PROVISIONAL, Claude): returned qty stays <= sent qty (CHECK kept); any number of heads;
  variance = sent - returned, shown, never forced to zero.
