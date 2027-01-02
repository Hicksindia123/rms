# Online Returns (DEC-121): test report

Date: 2026-12-31. All tests ran on test databases, never on the live system. "Live copy" is a restored copy of
the live database of 2026-12-31.

## 1. Result

| Check | Result |
|---|---|
| Backend tests (`pytest`, ten groups) | 1444 passed, 3 skipped, **7 failed** (known before this change, section 4) |
| New tests of this workflow (`test_dec121_online_returns.py`) | all passed, part of the line above |
| Direct database access refused (`test_rls_postgrest.py`, 18 new tables included) | 111 passed |
| Database tests (pgTAP) | 64 files, 1078 passed, 0 failed |
| Frontend tests (`vitest`) | 485 passed |
| Type checks, lint, design rules, secrets, production build | clean |
| Migration of 28 and 29 December on the live copy | passed (section 3) |
| Browser walk-through in Chrome, driven by Playwright, all roles, 1280 and 360 px | no console errors, no sideways scrolling |
| Playwright specs of the repository (`pnpm e2e`) | **not run** (section 5) |

## 2. Scenarios

A = automated API and database test, B = browser. Evidence names are tests in
`backend/tests/integration/test_dec121_online_returns.py`.

| # | Case | Expected | Actual | | Evidence |
|---|---|---|---|---|---|
| 1 | Good goods, gate to Main Store | Stock is added only when the store counts | As expected | Pass | A `test_good_pieces_from_the_gate_to_the_main_store`, B |
| 1a | Print a slip twice | Two prints in the history, goods not moved | As expected | Pass | same test, B |
| 1b | Hand over the same slip twice | Refused | Refused | Pass | same test |
| 2 | Damaged nebulizer to the vendor, back in parts | *Send To Vendor - Pending* by itself; OK pieces to Packaging, faulty stay at RI | As expected | Pass | A `test_damaged_pieces_go_to_ri_and_to_the_vendor`, B |
| 2a | Damaged product that is not eligible | No vendor step | As expected | Pass | same test |
| 3 | Other Brand | RI ledger, never our stock | As expected | Pass | A `test_other_brand_and_wrong_product_stay_separate` |
| 4 | Wrong/Different Product | Own RI ledger, never our stock | As expected | Pass | same test |
| 5 | Packaging: received = packaged + not available (request example: 20 = 15 + 5) | The rest stays pending and can be packed later; other totals refused | As expected | Pass | A `test_packaging_not_available_stays_pending`, B (5 pieces pending) |
| 6a | Credit Notes 10, store 8 | -2, Received Damaged | -2, Received Damaged | Pass | A `test_more_credited_than_stored`, B |
| 6b | Credit Notes 8, store 10, two returns on one date | +2 at value 0 | +2, 0.00 | Pass | A `test_more_stored_than_credited_and_equal` |
| 6c | Equal quantities | Closed without a difference | As expected | Pass | A `test_equal_quantities_post_without_a_difference` |
| 6d | Shortage by quality | One reason per quality | As expected | Pass | A `test_heads_follow_the_recorded_quality` |
| 6e | Store counts fewer than sent | Open difference, no posting until settled | As expected | Pass | A `test_store_shortage_is_a_discrepancy_until_resolved` |
| 6f | Post twice | Refused, also with a repeated request | Refused | Pass | A `test_more_credited_than_stored` |
| 6g | Reverse and post again | Only Super Admin, with a reason; both entries stay | As expected | Pass | same test, B |
| 7 | Historical dates | Only certain data moves; run twice = once | As expected | Pass | A `test_history_moves_only_what_is_certain`, section 3 |
| 8 | Each role | Only its own step; Technician refused | As expected | Pass | A `test_every_role_sees_only_its_own_step`, B |
| 8a | Rules bypassed by direct database writes | Refused by the database | Refused | Pass | A `test_db_guards`, `test_db_guards_of_the_posting` |
| 9 | The rest of RMS | Unchanged | No new failure | Pass | full suites in section 1 |

## 3. Migration on the live copy

| Check | Expected | Actual |
|---|---|---|
| Returns before and after | 179 / 179 | 179 / 179 |
| Pieces taken out of the Technician's location | 181 in 24 movements | 181 in 24 movements |
| Pieces recorded as Good | 100 (95 returns) | 100 (95 returns) |
| Pieces left for staff to classify | 89 | 89 |
| Carton slips or handovers created | 0 | 0 |
| Duplicate return numbers, negative stock | 0, 0 | 0, 0 |
| Preview leaves changes behind | none | none |
| Apply without approval | refused | refused |
| Second run | nothing changes | "already moved: nothing to do" |

## 4. The 7 failing tests

They failed before this change too (recorded with DEC-117 to DEC-120) and test the offline returns:

- `test_p4_categorisation_lock` (2), `test_p6_store_acknowledgement` (1): notifications expect the role Management.
- `test_goods_slips_transition` (2), `test_container_audit` (2): older offline steps.

They are not counted as passed. Correcting them is a separate task.

## 5. Not tested

- **`pnpm e2e`.** It needs a second complete Supabase with sign-in and file storage on this computer, next to the live
  one. The two E-Commerce specs are updated and type-checked, but not run. The browser walk-through used the real API
  and database with a test sign-in instead.
- **Printing on paper.** The slips were checked as PDF (21 pages A5), not on the office printer.
- **Firefox, Safari, real phones.**
