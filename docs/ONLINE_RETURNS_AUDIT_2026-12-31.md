# Online Returns: audit of the current system and implementation plan

Date: 2026-12-31. Sources: the code on `main` (commit `7202a76`) and the live database, read with
read-only transactions at about 12:20 UTC. Nothing was changed.

In RMS an online return is not a Goods Slip (`goods_slips`). It has its own record, the
**E-Commerce Return**, numbered `ECR/2026-27/00001`. Wherever the management instruction says "GS",
this document means the ECR.

## 1. Summary

- The flow was rebuilt on 30-12-2026 (DEC-109, DEC-111). Goods move **one whole date at a time**:
  Executive → Technician → Intermediate Store RI → Main Store → Accounts.
- Quality is decided by the **Technician**, per **product of the date**, as Good, Damaged or Send To
  Vendor. It is not stored on the individual return. The new flow needs it on the return's item.
- There is no carton slip, no packaging step, no tracking of goods sent to a vendor, no working ledger
  for goods at RI and no reversal of an adjustment.
- Both historical dates can be reset safely. No piece has left the Technician's stock location, and no
  Credit Note exists yet.
- 28 December cannot be mapped completely: for 2 pieces the return they belong to was never recorded.
  29 December has **no** classification to carry over.

## 2. Architecture

| Area | Today |
|---|---|
| Frontend | React 18, TypeScript, Vite; `frontend/src/features/ecommerce-returns` |
| Backend | FastAPI, router → service → repository; `ecommerce_returns`, `ecommerce_handover`, `ecommerce_settlement`, `marketplace` |
| Database | Supabase Postgres, 136 migrations; rules repeated in triggers (`rms_private.*_guard`) |
| Sign-in and rights | Supabase Auth; roles → permissions (`role_permissions`); menus from `role_journey_steps` |
| Stock | Every movement through `rms_private.rms_move_stock`; `stock_movements` (append-only), `stock_balances`, `stock_lots` |
| Printing | Server-side PDF (`app/shared/pdf.py`), black on white; A4 and A5 are supported. All four online documents are A4 today |
| Files | Images (and an optional video) per return, uploaded to signed URLs; 338 confirmed images |
| Hosting | Own server, Docker, project `rms-prod`; released with `deploy/own-server/rms.ps1` |

### Tables of the online flow

| Table | Holds | State |
|---|---|---|
| `ecommerce_returns` | One order in one packet: date, platform, order id, quantity, status, link to the handover | In use |
| `ecommerce_return_items` | Products of the return: our product or a "different product" as text, quantity, portal answer | In use |
| `ecommerce_return_media`, `_tickets`, `_events` | Files, platform tickets, history | In use |
| `ecommerce_handovers`, `ecommerce_handover_lines` | One row per date, one line per product: received, good, damaged, vendor, store count, Credit Note quantity, adjustment | In use |
| `ecommerce_refund_credit_notes`, `_cn_lines` | One Credit Note per return | In use, empty |
| `ecommerce_ri_movements` | RI ledger of DEC-102 | Retired by DEC-109, menu hidden |
| `ecommerce_action_sheets`, `_repairs`, `_store_receipts` | Older flow of DEC-76 | Retired |

**Duplicated information:** quantities exist on the return items and, added up, on the handover
lines. A commit check keeps the two equal. The quality split exists only on the handover lines.

## 3. What each user does today

| Step | User (role) | Action | Stock |
|---|---|---|---|
| 1 | Gate User (`ECOM_GATE`) | Records the return: platform, order id, products, quantity, images | None |
| 2 | E-Commerce Executive (`TICKET_HANDLER`) | Portal check: Refund, Free Replacement or General Return; platform tickets | None |
| 3 | E-Commerce Executive | Issues the whole date to the Technician; different products stay with the Executive | None |
| 4 | Technician (`TECHNICIAN`) | Counts the goods in | Into `DEPT_TECHNICIAN_REPAIR` |
| 5 | Technician | Splits each product into Good, Damaged, Send To Vendor | None |
| 6 | Intermediate Store RI (`ISTORE_RI`) | Issues the good pieces | Good → RI, Damaged → `REJECTED_HOLD`, Vendor → `DEPT_SEND_TO_VENDOR` |
| 7 | Main Store (`MAIN_STORE`) | Counts the goods in | RI → `MAIN_STORE` |
| 8 | Accounts E-Commerce (`ECOM_ACCOUNTS`) | Issues Credit Notes; then compares the date with them | None |

### Inventory facts that shape the accounts design

- RMS holds **quantities only**. There is no valuation, no unit cost, no opening stock and no table of
  adjustment heads.
- All 24 stock movements in the live system are the online goods at the Technician (181 pieces). Main
  Store has no balance.
- A Credit Note does **not** move RMS stock. The current adjustment (store count minus Credit Note
  quantity) is therefore a record for the accounts books and moves no stock.
- If Credit Note 10 / store 8 removed 2 pieces from Main Store in RMS, it would take out 2 pieces that
  never went in. The adjustment must stay a separate posting, linked to its sources.

## 4. Problems in the current flow

1. Quality is not traceable to the return: 10 returns of one nebulizer show "9 good, 1 vendor".
2. Damaged and vendor pieces drop out of sight after step 6: no ledger, no vendor name, no challan, no return.
3. Any product can be marked Send To Vendor.
4. Damaged pieces use the same stock class as good ones (`AS_RECEIVED`), so guard G-04 does not stop
   them from moving to Main Store.
5. A short count at the store leaves the difference in RI's stock with a note; nobody has to resolve it.
6. The adjustment has no head, no reason per product and no reversal.
7. A different product has no destination after its ticket (open point of DEC-111).

## 5. Gap analysis

| Requirement | Reuse | Change or add |
|---|---|---|
| Item Quality at the gate | Gate form, item table, correction with history (DEC-116) | New table of quality quantities per return item; must add up to the item quantity |
| Carton slips, A5 | PDF engine, number series, print templates | New slip tables, print history, bulk print |
| Handover Goods | Handover per date, idempotency, stock function | Two destinations in one handover; quantity-based lines; no Technician |
| Packaging | Role `PRODUCTION_USER`, location `DEPT_REPACKAGING` | New receipt and outcome records; "Packaging Not Available" |
| Main Store receipt | Existing count and note | Discrepancy that must be resolved |
| RI ledger | RI store and role | New ledger per product and quality |
| Send To Vendor | Location `DEPT_SEND_TO_VENDOR` | Eligibility table, vendor dispatches, vendor receipts |
| Accounts report | Credit Notes, report exports | Date-wise report with drill-down; adjustment postings with head and reversal |
| Roles | All needed roles exist | New permissions only |

## 6. Design

**Quality.** The unit is quantity per return item and quality: `GOOD`, `DAMAGED`, `OTHER_BRAND`,
`WRONG_PRODUCT`. A "different product" line can only be Other Brand or Wrong/Different. Other Brand and
Wrong/Different pieces are never booked as stock of our product; the RI ledger counts them separately.

**Handover.** One date is handed over once, as today: a new gate entry cannot join a date that is
already on carton slips. Inside the date each line goes to its own destination by quantity. Printing
never changes a status.

**Stock.** Damaged pieces get their own non-saleable lot, so G-04 blocks them from Main Store in the
database. "Packaging Not Available" pieces stay in their own pending location until they are packed.

**Vendor eligibility.** One table, maintained by the Admin, by sub-category with product exceptions:

| Requirement | Sub-category | Products today |
|---|---|---|
| Nebulizers | Compressor Nebulizers, Mesh Nebulizers | 16 |
| BP Monitors | Digital BP Monitors | 21 |
| Anti Mattress | Pressure-Relief Mattresses | 2 (AM-08) |
| Vaporizers | Steam Inhalers & Vaporisers, only the vaporisers | 3 of 6 |

Not included unless management says so: aneroid and mercury-free sphygmomanometers, BP cuffs, steam
inhalers, and the two catalogue items named "(Other Brand)".

**Accounts.** One posting per date and product: Credit Note quantity, Main Store quantity, difference,
head, value 0 for additions, user, time and links. A database constraint allows one active posting; a
reversal is a second, linked record. Nothing is overwritten.

### Schema changes

New migrations only. Existing tables and codes stay, so the finished history remains readable.
New tables: item quality, carton slips with lines and print log, packaging records, RI ledger
entries, vendor dispatches and receipts, vendor eligibility, adjustment postings.
Guards G-01 to G-23 are not changed.

## 7. Historical data: preview for 28 and 29 December 2026

| | 28-12-2026 | 29-12-2026 | Total |
|---|---:|---:|---:|
| Returns (ECR) | 114 | 65 | 179 |
| Pieces | 120 | 69 | 189 |
| Our products, at the Technician | 118 | 63 | 181 |
| Different products, with the Executive | 2 | 6 | 8 |
| Handover | EGH/2026-27/0001 | EGH/2026-27/0002 | |
| Status now | Checked, to Intermediate Store RI | With Technician | |
| Split by the Technician | 116 good, 2 vendor, 0 damaged | **None** | |
| Credit Notes | 0 | 0 | 0 |

These are the only two dates with online returns in the live system.

| Group | Pieces | Proposed new state |
|---|---:|---|
| 28-12: 13 products marked all good | 100 | Good, ready for carton slips |
| 28-12: NEB-210 (10) and AM-08 (8) | 18 | **Exception.** 16 good and 2 vendor, but not recorded on which return |
| 29-12: our products | 63 | **Exception.** Never classified; the quality must be entered |
| Both dates: different products | 8 | **Exception.** Other Brand or Wrong/Different to be confirmed for each |

Some of the 8 descriptions do not fit "different product" at all, for example ECR 00122 "Damage product
hot water bottle Deluxe" and ECR 00134 "Missing product mark second in product spine monometer combo pack".

**Method.** Backup and export first, then a preview, then one transaction. The old handovers are kept
and marked as replaced. The 181 pieces return from the Technician location through `rms_move_stock`
with fixed keys, so a second run does nothing. Portal answers, tickets, images and history stay. No
goods are shown as handed over.

**Until the migration, nobody should press the next step for these two dates.** If RI issues 28
December or the store counts it in, stock moves and the reset becomes larger.

## 8. Decisions needed

**Answered by the user on 2026-12-31** (recorded in DEC-121): 1. one head per recorded quality; 2. after packaging,
without waiting for the vendor; 3. staff mark them in RMS; 4. to Packaging, then Main Store.

| # | Question | Why it matters |
|---|---|---|
| 1 | Which head applies when the store receives fewer pieces than credited for a reason other than damage (other brand, wrong product, missing)? | Management named only "Received Damaged" |
| 2 | When is the adjustment posted, if pieces are still waiting for packaging or at the vendor? | Posting too early removes pieces that arrive later |
| 3 | On which returns are the 2 vendor pieces of 28 December? | Not recorded anywhere |
| 4 | Where does a piece go that the vendor returned in working order? | It affects saleable stock |

## 9. Order of work

1. Database: quality, slips, handover, packaging, ledger, vendor, postings, with guard tests.
2. Backend services and API tests.
3. Screens per role, at 360 px and desktop width.
4. A5 carton slips.
5. Migration, rehearsed on a restored copy of the live data, with preview and reconciliation report.
6. Accounts report and postings.
7. Full test run and test report.
8. Workflow PDF, deployment notes and final report.

The live server is changed only after approval of the migration preview.
