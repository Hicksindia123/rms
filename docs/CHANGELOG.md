# Changelog

All notable changes to the **Replacement Management System (RMS)** project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to Semantic Versioning.

---

## [Unreleased] - 2027-01-02 · DEC-125 Handover sheet to the Main Store

### Added
- **Issue to Main Store** (was *Send to Main Store*) downloads an A4 handover sheet: date of the returns, issue number, products, issued quantity, empty boxes for the received quantity, signatures of Packaging and Main Store. Packaging and Main Store can print it again any time, also for earlier issues. Template `ECOM_STORE_SLIP` version 2, migration `20270102000400`. Release API, web and migration together.

### Changed
- The Main Store counts a product once, as on the sheet, also when it came in several lines.

## [Unreleased] - 2027-01-02 · DEC-124 Wrong Product is another product of ours

### Changed
- **Wrong Product** under Our Product now records the product of ours that was received and its condition (Good / Damage). From the slips on, the piece is handled and stocked as the received product; the order and its Credit Note stay with the product we sent. Accounts sees the sent product short (*Received Wrong Product*) and the received product extra. New table `ecom_found_products`, migration `20270102000300`. Release API, web and migration together.
- Admin correction after the handover: to, from and between received products.

## [Unreleased] - 2027-01-02 · DEC-123 Qualities by product type

### Changed
- Online returns GS form: **Our Product** offers Good, Damage, Wrong Product; **Different Product** offers Other Brand, Different Product. The same choices apply to the quality review and the Admin correction. Migration `20270102000200`. Release API, web and migration together.

## [Unreleased] - 2027-01-02 · DEC-122 One slip per category

### Changed
- Online returns print **one thermal slip per category** (Good, Damaged / Wastage, Different / Wrong), not one A5 slip per product. The slip shows corrections; *Send To Vendor* is marked.
- `POST /online-returns/days/{day}/slips/print` takes `categories` instead of `slip_ids`. Migration `20270102000100`. Release API, web and migration together.

### Added
- Admin correction: pieces recorded as a *different product* that are ours get their product and quality, with history.
- Pieces moved by a correction are marked in the lists of Intermediate Store RI.

## [Unreleased] - 2026-12-31 · DEC-121 New Online Returns workflow

### Added
- Gate entry records the **quality of every piece**: Good, Damaged, Other Brand, Wrong/Different Product.
- **Carton slips** (A5) with print history, and **Handover Goods** to Packaging and Intermediate Store RI.
- **Packaging** with *Packaging Not Available*, Main Store receipt with differences to settle.
- **E-Commerce Goods Ledger** with *Send To Vendor*, and one list of the products that may go to a vendor.
- **Online Returns Reconciliation** with postings by reason, reversal and Excel export.
- `scripts/dec121/` moves 28 and 29 December 2026 to the new flow (export, preview, apply, report).

### Changed
- The Technician no longer takes part in online returns. The DEC-109 records stay readable; nothing can be written to them.
- Module `online_returns` replaces `ecommerce_handover`. Migration `20261231000100`. Release API, web and migration together.

## [Unreleased] - 2026-12-17 · DEC-91 Several products in one E-Commerce Return

### Added
- E-Commerce Gate Entry: **Add another product** records several products of one Order ID in one return (every platform). Portal resolution, unboxing, repair, store receipt and Qty Issue CN are kept per product.
- **Copy Order ID** button on Portal Check and Platform Tickets, and on the return detail.

### Changed
- Migration `20261217000100` moves the product data of `ecommerce_returns` to `ecommerce_return_items`; the API of create / portal check / ticket close / unboxing takes one line per product. Deploy the API and the web app together, right after the migration.

## [Unreleased] - 2026-12-14 · DEC-89 Oval / Prismatic thermometer masters

### Changed
- **Oval Thermometers** and **Prismatic Thermometers** are their own sub-categories (split from Mercury /
  Glass Thermometers, product codes kept) with new lists: Oval - Inner Broken, Body Broken, Visually Ok,
  Wastage; Prismatic - Visually Ok, Body Broken with Mercury, Wastage; both - departments Grading, Mercury
  Extraction, Production, Waste Management; received back Packaged Goods / Receive Mercury (in gms);
  actions Send New, Issue CN (Management), Not Allowed.
- Non-Contact and Room thermometers now go to Intermediate Store **RI** (were OP).

### Added
- Department **Production** (location `DEPT_PRODUCTION`), condition **Body Broken with Mercury**, heads
  **Packaged Goods** and **Receive Mercury (in gms)**.

---

## [Unreleased] - 2026-12-12 · DEC-88 Complete Sales Return journey

### Changed
- **Complete Sales Return** no longer parks the goods slip on hold: the pieces are booked into Inward
  Staging and go on the Intermediate Store transfer slips without categorisation. Each store
  acknowledges, reviews its pieces and marks them **Issue To Store** (stock to the Main Store, Issue CN
  for every piece); the last store sends the goods slip to Accounts for the credit note (no Management
  approval). A goods slip already on hold continues with *Continue to transfer slips*.

## [1.1.0] - 2026-11-23 (not deployed)

The 12-step **Offline Return → Replacement** flow (`docs/RMS_PHASE_PROMPTS_20-11-2026.md`, phases
P0 – P12, decisions DEC-60 … DEC-72). Production steps: `docs/RELEASE_OFFLINE_FLOW_2026-11.md`.

### Added
- **Intermediate Stores** OP / DT / RI (Admin can rename and add), each with its own role and stock
  location, and a category / sub-category → store mapping (DEC-61). New role **Management** (approver,
  DEC-60).
- **Gate entry v4** with a summary sheet before the GS is created; image-only party and transport
  documents (DEC-62).
- **Unboxing**: one video per carton (G-02 changed by DEC-63) and one optional carton document.
- **Items → Replacement / Complete Sales Return popup → categorisation → Lock**; stock booked at the
  lock; Sales Return parks in *Sales Return – On Hold* (DEC-64).
- **Transfer slips** by the RM: one slip per Intermediate Store, many goods slips per slip, PDF with the
  HICKS logo; **Edit Request** to Management; a Management change voids the slips (DEC-65).
- **Store acknowledgement** per slip with discrepancy reports (DEC-66); **department routing** by the
  store user (saving = issue, DIN) with undo of "Issue to Store" lines (DEC-67); **receiving back** per
  store (DEC-68); **analysis** per item + condition: Dispatch New / Dispatch Repaired / Not Allowed,
  optionally sent for Management approval (DEC-69).
- **Management approval**: change any decision incl. Issue CN, approve with a verifiable
  "Digitally approved by Management" e-approval stamp (SHA-256 of the approved snapshot) (DEC-70).
- **Accounts per goods slip**: the GS reaches Accounts only when every store has submitted and no
  approval is pending; GS-wise **Replacement Slip**; one Challan and one Credit Note per GS; Dispatch
  Slip on completion; all Not Allowed → *On Hold – Not Allowed* (DEC-71).
- E2E `frontend/tests/e2e/offline_replacement_flow.spec.ts` (whole flow for 3 goods slips across the
  three stores at 1280 px and 360 px; Sales Return branch; Edit Request → void → regenerate).

### Changed
- Role menus follow the new flow (`docs/USER_GUIDE.md` §1.3). `INWARD_VERIFIER` is labelled
  "Replacement Executive".
- `docs/USER_GUIDE.md`, `docs/ADMIN_GUIDE.md` and `docs/UAT.md` (script O-01 … O-14) rewritten for the
  new flow.

### Retired (hidden, not deleted; goods slips from the earlier flow keep working from the GS page)
- RM Review edits, RM department routing plan, Store Manager acceptance / department issue, RE
  department receiving, RM final actions, the RM missing-document exception, the RM Approvals inbox and
  Inspection & Grading menus (DEC-63 … DEC-68, DEC-72); legacy widgets on the RM / RE dashboards.

### Known open points
- Q43: GENERAL products have no condition fields, so nothing reaches the RI store with today's masters.
- Email alerts for the new steps are deferred (Q22); in-app alerts only.

## [1.0.0] - 2026-11-07

### Added
- **Phase 1: Foundation, DB, Auth & Admin**
  - Supabase PostgreSQL schema with Role-Based Access Control (RBAC), Row Level Security (RLS) on all tables, and insert-only audit triggers.
  - FastAPI modular architecture with Dependency Injection, Unit of Work pattern (`UowDep`), Pydantic v2 schemas, and structured error responses (`DomainError`, `SystemGuardViolation`).
  - Dynamic Form Builder and rules engine with published form versioning (`draft`, `published`, `retired`) ensuring historical safety (G-18).
  - Workflow engine supporting step assignments, SLA timers, escalation policies, and number series formatting (`GS/{FY}/{SEQ:5}`).
  - Responsive React 18 frontend shell with mobile bottom navigation bar, token-based design system, and unified AppShell.

- **Phase 2: Gate & Inward Core**
  - Multi-mode Goods Slip inwarding (Courier, Direct Truck, Self Delivery) with automatic party state/station resolution (DEC-02).
  - Mandatory unboxing evidence enforcement (video and classified photo capture) preventing Step-2 entry without documentation (G-02).
  - Itemisation engine with document quantity vs physically received quantity tracking and shortage logging.
  - Complete Sales Return (CSR) approval/rejection decision board by Replacement Manager (G-03).
  - Three-category condition grading: DMT (8 statuses), Prismatic (3 statuses), Enclosed Oval (4 statuses with mandatory full-opening guard G-06).
  - Extraction quantity reconciliation enforcing strict conservation between packaging and container allocations (G-07).
  - Daily DMT Container Register with confirmation checks and compliance calendar tracking.
  - RM item-wise segregation (Send New, Send Repaired, Issue CN, Not Allowed, Pending BP) with Replacement Slip printing and pending transfer lock (G-08).

- **Phase 3: Processing, Servicing & Commercial Resolution**
  - Physical/digital custody synchronization engine with transfer notes, barcode scanning, and two-party count discrepancy reconciliation (G-09).
  - Technician servicing batch allotment, CR2032 battery balance tracking, exact battery stock deduction (G-10), and post-servicing classification.
  - Parts recovery dismantling workflow with TIP/BODY/WIRE/PCB extraction, partitioned container storage, and mandatory PCB model + supplier tracking (G-11).
  - Strict physical segregation boundary: Intermediate Store holds only Functional Good & Repaired stock; Spare Parts Manager exclusively holds Non-Functional, Scratched, and Scrap stock (G-04, G-12).
  - Store issue vouchers for transferring functional stock to Main Store.
  - Replacement dispatch tracking for Send New and Send Repaired units.
  - Comprehensive Credit Note engine: RM CN decision, Accounts party document review, GST portal status checking (G-13), rate verification against historical purchases (G-14), and GST CN vs General CN vs JV issuance.
  - Pre-closure party notification verification ensuring no GS can close without confirmed customer communication (G-15).
  - Formal GS closure snapshot and Closure Certificate generation.

- **Phase 4: Platform, Integration & Hardening**
  - Role-specific dashboards for all 13 system roles with widget configuration and realtime task notifications.
  - 18 comprehensive operational and management reports (R-01 … R-18) with Excel (.xlsx) and CSV export capabilities.
  - Centralized notification outbox and event dispatcher with email and SMS/WhatsApp channels.
  - Global search with PostgreSQL pg_trgm trigram indexes across GS numbers, party GSTINs, dockets, vehicle numbers, and container barcodes.
  - Comprehensive Audit Explorer and immutable GS Activity Timeline (G-17).
  - Security hardening: authorization matrix testing across all 13 roles, IDOR protection, upload file validation (MIME sniffing and path traversal prevention), CSV formula injection escaping, and deactivated-user immediate lockout.
  - Code splitting with Rolldown `manualChunks` reducing initial gzipped bundle to 114.35 kB.
  - Complete test traceability verifying 100% of Business Rules (BR-01 … BR-40) and System Guards (G-01 … G-18).
  - UAT environment reset script (`scripts/uat-reset.ps1`, `scripts/uat-reset.sh`, `backend/scripts/uat_reset.py`) supporting clean zero-demo-transaction database resets, UAT user provisioning, and real CSV data import.

### Fixed
- **Accessibility:** Resolved color contrast failure on active status badges in Option Sets Manager by adjusting green shade to `#166534` (7.87:1 contrast ratio, WCAG 2.1 AA compliant).
- **Code Hygiene:** Corrected ruff formatting and unused imports in `test_traceability_rules_and_guards.py`.
- **E2E Stability:** Resolved timeout during AxeBuilder responsive evaluation on complex multi-table views by tuning suite timeout to 60s.
- **Database Numbering:** Fixed counter cleanup in pgTAP tests to reset both `GS` and `TRANSFER` series sequences.

### Changed
- Refactored `test-all.ps1` and `test-all.sh` to provide an end-to-end unified verification pipeline covering security scans, database resets, pgTAP, backend lint/types/tests, frontend lint/build/tests, API type generation freshness, and database integrity invariants.
- Finalized role catalogue per master plan §3.3 with 13 standard roles and workbook personas.
