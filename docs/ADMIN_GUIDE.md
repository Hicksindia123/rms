# RMS Administrator & Governance Guide

**Document Version:** 1.1.0 (12-step offline return flow, 2026-11-23)  
**Target Audience:** Super Administrators, System Architects, IT Operations, and Compliance Officers  
**Security Level:** Internal & Operational  

---

## 1. Governance Architecture Overview

The **Replacement Management System (RMS)** separates business logic, data models, and user interfaces into an auditable, configuration-driven platform. 

Administrators have granular authority over:
- Identity, authentication, and the Role-Based Access Control (RBAC) permission matrix.
- Master data records (Parties, Products, Transporters, Containers, Locations).
- Option catalogues, dropdown hierarchies, and conditional form fields.
- Workflow versions, step routing, and escalation timelines.
- Number series formatting and fiscal year reset behavior.
- Document print layouts and email/SMS/WhatsApp notification dispatch rules.
- **Provisional decision toggles (DEC-01 … DEC-34)** implemented in `system_settings`.

### 1.1 Fundamental Administrative Principles
1. **Historical Immutability (Guard G-18):** Changes made in the Admin Panel never retroactively mutate or corrupt closed or in-flight Goods Slips. Every transaction pins its form version, option snapshot, and workflow version.
2. **System Guards are Non-Bypassable:** Guards G-01 through G-18 are hardcoded into database constraints, row-level policies, and core services. Even a `SUPER_ADMIN` cannot bypass or turn off a System Guard.
3. **Audit Trail Completeness (Guard G-17):** Every configuration create, update, or publish action is permanently recorded in `config_change_log` with user ID, timestamp, prior state, new state, and mandatory justification reason.

---

## 2. Managing Users, Roles & Permissions

### 2.1 Role Catalogue (§3.3)
The offline-return roles are below (the 12-step flow added `MANAGEMENT` and one role per Intermediate Store, DEC-60 / DEC-61; DEC-92 added `PRODUCTION_USER`; the e-commerce roles are in the DEC-73 / DEC-76 notes). Role names are editable, codes are not:

| Role Code | Description / Department | Typical Personnel | Key Responsibilities |
|---|---|---|---|
| `SUPER_ADMIN` | Global System Administrator | IT Admin | Full administrative access, user creation, config publishing. |
| `GATE_INWARD` | Gate User (Offline) | Anuj | Step 1: gate entry, cartons, documents, GS tag. |
| `INWARD_VERIFIER` | Replacement Executive | Aman | Steps 2a–2c: carton videos, items, Replacement / Sales Return, categorisation + lock; daily container audit. |
| `REPLACEMENT_MANAGER` | Replacement Manager | (retired) | **Retired by DEC-86 (2026-12-11)**: cannot be assigned; its users were deactivated. Since DEC-92 the Intermediate Store user RI (`ISTORE_RI`) decides Allowed / Not Allowed and generates the transfer slips. |
| `INTERMEDIATE_STORE_MANAGER` | Intermediate Store Manager (earlier flow) | Sahil | Custody of the old `INTERMEDIATE_STORE` location and DEPT_* locations, Main Store issues. Not used by the 12-step flow. |
| `ISTORE_RI` | Intermediate Store RI (default store; the replacement manager) | RI user | DEC-92: Allowed / Not Allowed for every item after the lock, transfer slips (may acknowledge a slip addressed to RI), party objections to Management for any item, Mercury Ledger, Ledgers, Accounts Action Sheet; Steps 3–8 for RI's items. |
| `ISTORE_DT` | "Intermediate Store User 2" (Digital, Enclosed Oval incl. XL, Prismatic) | User 2 | Steps 3–8 for its own items: acknowledge slips, department routing, receiving back (confirms Technician / Production reports), analysis; Ledgers. |
| `ISTORE_OP` | Intermediate Store OP | (inactive) | DEC-92: merged into User 2 on the live catalogue; the store is deactivated when idle, never deleted. |
| `PRODUCTION_USER` | Production department, also **Packaging** of online returns | Production user | DEC-121: receives Good online returns, records Packaged / Packaging Not Available, hands over to the Main Store. DEC-92: acknowledges goods routed to Production (Repackaging, Cleaning, Grading), reports outcomes; acknowledges mercury batches with the grams extracted. |
| `TECHNICIAN_COORDINATOR` | Servicing Batch Coordinator | Aman, Sahil | Allots batches to technician, logs servicing results, tracks CR2032 battery stock. |
| `TECHNICIAN` | Servicing & Repair Technician | Raj Kumar Ji | Performs cleaning, component fixes, and battery installations. DEC-92: acknowledges goods routed to Technician (Repair, Inspection) in **Department Work** and reports the outcomes. |
| `SPARE_PARTS_TECHNICIAN` | Parts Recovery Technician | Parts Recovery Tech | Dismantles non-good units, logs TIP/BODY/WIRE/PCB, records PCB model & supplier. |
| `SPARE_PARTS_MANAGER` | Spare Parts Custodian | Spare Parts Manager | Exclusive custody of non-functional stock, scrap register, hazardous disposal manifests. |
| `ACCOUNTS` | Accounts Team | Deepak Ji | Gate documents check; Steps 11–12: one Challan / Credit Note per goods slip, completion → Dispatch Slip; party email; Accounts Action Sheet (DEC-92). |
| `DISPATCH` | Replacement Dispatch Team | Logistics Dispatch | Issues replacement dispatch notes, records tracking details for Send New/Repaired. |
| `MAIN_STORE` | Central Commercial Warehouse | Main Store Manager | Receives certified functional stock from Intermediate Store for sales replenishment. |
| `MANAGEMENT` | Management (approver) | mgmt user | Edits a locked GS until routing (Edit Requests), changes any analysis decision incl. Issue CN, approves (e-approval stamp, DEC-70). |
| `MANAGEMENT_VIEWER` | Executive & MIS Stakeholders | Management / Auditors | Read-only access to all reports (R-01…R-18), dashboards, and audit logs. |

**Online returns (DEC-121).** The users and their rights:

| Step | Role | Permission |
|---|---|---|
| Quality of the pieces | `ECOM_GATE` | `ecommerce_quality:edit` |
| Slips (one per category), Handover Goods | `TICKET_HANDLER` | `ecommerce_handover:create` |
| Packaging | `PRODUCTION_USER` | `ecommerce_packaging:create` |
| Count into the Main Store | `MAIN_STORE` | `ecommerce_goods_store:create` |
| Ledger, vendor | `ISTORE_RI` | `ecommerce_ri:create` |
| Report and posting | `ECOM_ACCOUNTS` | `ecommerce_reconciliation:view`, `ecommerce_accounts:edit` |
| Reversal, vendor products, correction of a quality | `SUPER_ADMIN` | `ecommerce_adjustments:approve`, `ecommerce_vendor_rules:edit`, `ecommerce_entry_correct:edit` |

**Which products may go to a vendor** is set in one place: Menu → **E-Commerce Goods Ledger** → *Vendor products*. A
setting on a product overrides the one of its sub-category. The labels of the qualities, stages and adjustment reasons
are option sets (`ECOM_ITEM_QUALITY`, `ECOM_SLIP_CATEGORY`, `ECOM_GOODS_STAGE`, `ECOM_ADJUSTMENT_HEAD`); the carton slip is the print template
`ECOM_CARTON_SLIP`.

**Slips and product correction (DEC-122).** The thermal paper width is the setting `ecommerce_slip_width_mm` (80; 50 to 110).
A slip always shows the pieces as recorded now, so print it again after a correction. Returns of this date → **Change quality**
→ tick **This is our product** when a "different product" turns out to be ours; Intermediate Store RI must have received it, and the
portal answer must not be recorded yet.

### 2.2 User Provisioning & Immediate Deactivation
- **Creating a User:**
  1. Open **Admin Panel** → **Users**.
  2. Click **"+ Add User"**.
  3. Enter Full Name, Email, and assign one or more Roles.
  4. User is provisioned in Supabase Auth and receives an invitation or out-of-band password.
- **Multi-Role Assignment:**
  - Users can hold multiple roles (e.g., Aman holds both `INWARD_VERIFIER` and `TECHNICIAN_COORDINATOR`).
  - In the application shell, a role switcher dropdown appears, allowing users to switch between active operational contexts without logging out.
- **Immediate Deactivation:**
  - Toggling `is_active = false` immediately terminates the user's active session.
  - Future API calls return `403 ACCOUNT_INACTIVE`.

### 2.3 The Role-Permission Matrix
- Open **Admin Panel** → **Permission Matrix**.
- Permissions are structured by Module (`goods_slips`, `unboxing`, `inspection`, `custody`, `servicing`, `credit_notes`, etc.) and Action (`view`, `create`, `edit`, `approve`, `delete`, `export`, `configure`).
- Modifications apply dynamically to all users holding the updated role upon their next API call.

---

## 3. Master Data Management

Navigate to **Admin Panel** → **Masters** to manage enterprise reference entities:

### 3.1 Parties Master (`public.parties`)
- Fields: Party Code, Name, GSTIN (validated against GST checksum regex), State, Station, Contact Person, Phone, Email.
- **Provisional Parties:** Parties created by Gate users during off-hours are flagged `is_provisional = true`. Accounts or Admins must review, populate complete GSTIN details, and toggle off provisional status.

### 3.2 Products Master (`public.products`)
- Fields: Product Code, Name, Product Category (DMT, Prismatic, Enclosed Oval), Unit of Measure (UOM, default: `PCS`), HSN Code (4–8 numeric digits).
- Products are linked to categories to control condition grading workflows (BR-11).

### 3.3 Inventory Locations (`public.inventory_locations`)
- Key Locations:
  - `GATE_STAGE`: Unboxed stock prior to custody handover.
  - `INTERMEDIATE_STORE`: Sahil's verified functional/repaired staging area.
  - `BATTERY_STORE`: Stores CR2032 coin batteries for technician servicing.
  - `NON_FUNCTIONAL_STORE`: SPM's holding area for defective stock awaiting dismantling.
  - `HAZARD_QUARANTINE`: Segregated storage for mercury-contaminated units.
  - `SCRAP_DISPOSED`: Terminal output location for manifested scrap.
  - `MAIN_STORE`: Central company warehouse.

### 3.4 Intermediate Stores & category mapping (DEC-61)
**Administration → Intermediate Stores.** Each store has an immutable code, a name, its own role and
its own stock location (class FUNCTIONAL). Seeded: OP, DT, RI (`ISTORE_OP` / `ISTORE_DT` /
`ISTORE_RI`, locations `ISTORE_OP` / `ISTORE_DT` / `ISTORE_RI`); RI is the **default** store.
**DEC-92 (live catalogue):** two stores. DT is renamed "Intermediate Store User 2" and gets Digital,
Enclosed Oval (incl. XL) and Prismatic thermometers. Veterinary thermometers go to RI. OP is
deactivated when idle. The local test seed keeps the three stores.
- **Rename** a store or **add** a new one (code, name; the role and location are created with it).
  Give users the store's role in Administration → Users. Stores are never deleted.
- **Mapping:** pick the categories and sub-categories a store handles. A sub-category mapping
  overrides its category's; anything unmapped goes to the default store. Moving a mapped category to
  another store needs "reassign". Default (Q4): OP = ENCLOSED_OVAL + PRISMATIC, DT = DMT,
  RI = GENERAL + unmapped.
- Transfer slips are split by this mapping when RI generates them (DEC-92); a slip already generated
  keeps its store.
- ⚠️ A product can only pass the categorisation lock when its category (or sub-category / product)
  has **condition fields** in Item Field Profiles (§10a, guard G-19). With the current masters GENERAL
  has none, so nothing reaches RI until condition fields are assigned to GENERAL or another category is
  mapped to RI (open question Q43).

### 3.5 Settings used by the 12-step flow
| Setting | Default | Effect |
|---|---|---|
| `branding_print_logo` | `hicks-logo.png` | Logo drawn on the Transfer Slip, Replacement Slip and Dispatch Slip PDFs (file in `backend/app/assets/branding/`). |
| `management_approval_stamp_title` | "Digitally approved by Management" | Title of the e-approval stamp (screens + PDFs). |
| Print templates `TRANSFER_SLIP`, `AC_ACTIONS_SLIP` ("Replacement Slip"), Dispatch Slip | published | Edit names / layout in the Template Designer (§8). |
| GS_STATUS option labels | e.g. "At Accounts", "On Hold – Not Allowed" | Status labels everywhere; codes never change. |
| `department.receiving_roles` | `{"REPAIR": "TECHNICIAN", "PRODUCTION": "PRODUCTION_USER"}` | DEC-92: departments whose goods are acknowledged and reported by a department user (handshake); the store then confirms the report as its receipt. A department not listed is received by the store directly. |
| `mercury.batch_threshold` | `500` | DEC-92: pending pieces of ONE item type needed before RI sends a mercury batch. |
| `ecommerce_ri_store_code` | `"RI"` | DEC-102: the Intermediate Store that issues the E-Commerce goods of a date to the store (DEC-109). |
| `ecommerce_packaging_location_code` | `"DEPT_REPACKAGING"` | DEC-121: stock location of Good online returns while Packaging works on them. |
| `ecommerce_pna_location_code` | `"ECOM_PACKAGING_PENDING"` | DEC-121: stock location of Good online returns waiting for packaging material. |
| `ecommerce_ri_goods_location_code` | `"ECOM_RI_GOODS"` | DEC-121: stock location of damaged online returns at Intermediate Store RI (not saleable). |
| `ecommerce_issue_location_code` | `"MAIN_STORE"` | DEC-102 / DEC-109: the store that receives the Good / Ok E-Commerce pieces. Wastage: `ecommerce_wastage_location_code`. `ecommerce_repair_location_codes` is no longer used. |
| `technician.check_sheet_conditions` | `{"DIGITAL_CLINICAL_THERMOMETERS": ["COND_VISUALLY_OK_NO_PACKING"]}` | DEC-99 / DEC-101: which Technician lines (sub-category + condition) are worked with the work sheet. |
| `technician.work_sheet` | `ok_result` OK; `repair_steps` Not Working = Battery Clean, Battery Replace, Sensor Wire Check, Tip Check; On with Error = Sensor Wire Check; Low Battery = Battery Clean, Battery Replace | DEC-101: the inspection result that needs no repair, and the repair steps of every other result (TECH_REPAIR_FIX codes, in order). A result without steps goes straight to Non-Repairable. Results = option set TECH_INSPECTION_RESULT, cleaning methods = TECH_CLEANING_METHOD (Admin Panel → Options). |
| `technician.check_sheet_heads` | `{"SELLABLE": "RTN_REPAIRED_PACKED", "NOT_REPAIRED": "RTN_NOT_REPAIRED_SPARES"}` | DEC-99 / DEC-101: the return heads the work sheet reports (packed pieces / Non-Repairable). |
| `accounts.action_sheet_columns` | Sending New Qty = `SEND_NEW`, Issuing CN Qty = `ISSUE_CN`, Sending Repaired Qty (Challan) = `SEND_REPAIRED`; `received_label`, `other_label` | DEC-92: columns of the Accounts Action Sheet: heading + the ACTION codes counted in it. A code may be in one column only (otherwise the sheet answers `SETTING_INVALID`). Pieces in no column are shown under `other_label`. |

### 3.5a DEC-92 configuration (offline returns)
- **Department reasons** (**Administration → Department Reasons**, `config:view` to see,
  `config:configure` to change): Technician (`REPAIR`) = Repair, Inspection; Production
  (`PRODUCTION`) = Mercury Extraction, Repackaging, Cleaning, Grading. While a department has active
  reasons, a store routing line to it (DEC-92 goods slips) must name one.
  - **Add reason** (work departments only; "no work" and wastage departments take none), **Edit**
    (label, sort order) and **Deactivate / Activate**. The code is made from the label when left
    empty and never changes. Reasons are never deleted. Each card shows how often a reason was used
    and which role acknowledges and reports the work (setting `department.receiving_roles`).
  - Saved routings keep the label they were saved with; a relabel affects new routings only.
  - "Books to the Mercury Ledger" (`books_mercury_ledger`, Mercury Extraction) is set by the
    release and shown read-only: those pieces go to the Mercury Ledger instead of being issued.
- **Mercury-bearing item types:** flag `contains_mercury` on product categories / sub-categories
  (live: Oval, Prismatic, Veterinary thermometers). Not Repaired pieces of these go to the Mercury
  Ledger.
- **Received-back heads** (Administration → Received-Back Heads): **Disposition after the
  receipt** = Fresh · issuable to store / Repaired · held for dispatch / Not repaired · held for
  dismantling, or none. It drives the Ledgers and the analysis chips. It cannot be combined with
  Wastage or Back to routing (those pieces do not stay in the store). Each receipt line keeps the
  disposition it was received with, so a change affects new receipts only. The system head
  `MERCURY_PENDING` (never offered for a manual receipt) keeps its disposition.
- **Live catalogue:** after a catalogue reload (DEC-87 / DEC-89 snippets) re-run
  `supabase/snippets/release_20261218_dec92_live_catalogue.sql` (store merge, Grading / Mercury
  Extraction -> Production, mercury-bearing types, head dispositions). It is idempotent.
  Then re-run `supabase/snippets/release_20261223_dec94_remove_categories.sql` (DEC-94: the 14
  removed Decision Sheet categories, 28 products); without it the DEC-87 snippet brings them back.

### 3.5b Verdict Rules (DEC-95)
Administration → **Verdict Rules** (`config:view` to read, `config:configure` to change).

- A rule says, for a **category, sub-category or product** and a **condition**, whether the pieces
  are **Allowed**, **Not Allowed** or **RI decides**. The narrowest active rule wins (product, then
  sub-category, then category). "RI decides" is an exception: it hands one product or sub-category
  back to the Intermediate Store RI although a wider rule exists.
- On RI's Allowed / Not Allowed screen a line with a rule is decided by the system and **locked**
  (badge *System rule*); RI decides only the other lines. The database refuses a verdict against
  its rule (`VERDICT_RULE_LOCKED`), whatever the client.
- A change applies to verdicts finalised after it; a finalised verdict keeps the rule it used.
  Rules are never deleted (deactivate them) and their scope and condition never change (add a
  new rule). Every change is in the config history.
- Seeded (user request 2026-12-23): Bandages, Gauze Swabs & Dressing Pads, Cotton Swabs, Skin
  Prep & Blades, Antiseptic Solutions, Pregnancy Test Kits, Lancets: Short Expiry, Expired,
  Damaged/Dirty = Not Allowed; Good Piece, Packaging Damaged = Allowed.
- Short Expiry is entered as the expiry date (MM/YY) or the time left (YY/MM). After a catalogue
  reload (DEC-87 snippet) re-run `supabase/snippets/release_20261223_dec94_remove_categories.sql`
  and `supabase/snippets/release_20261223_dec95_condition_set.sql` (rules changed by an Admin are kept).
- DEC-96: a rule may also **fix the final action** (Allowed rules only, e.g. Send New: the store's
  Analysis must keep those pieces on it, `ACTION_RULE_LOCKED`) and **fix the department** (+ its
  reason) the store must route the pieces to (`ROUTING_RULE_LOCKED`; the routing screen offers only
  that department). Seeded: Diapers / Underpads (Product Damaged Not Allowed; Packaging Damaged,
  Sellable Packaged Goods Allowed + Send New), Face Masks (Bandages set), Nebulizers, Steam
  Inhalers & Vaporisers, BP Monitors (Current Model -> Send To Vendor, Old Model -> Technician /
  Repair; both Allowed; Current Model Send New, Old Model Send Repaired). Re-run `supabase/snippets/release_20261223_dec96_condition_sets.sql`
  after the DEC-95 snippet.

- **DEC-101 default routing:** the Verdict Rule of Digital Clinical Thermometers + Visually Ok (no
  packing) has the fixed department Technician, reason Inspection (the store only reviews the routing).
  Change or clear it in Admin Panel → Verdict Rules. Re-run
  `supabase/snippets/release_20261228_dec101_technician_routing.sql` after the DEC-98 snippet (it never
  overwrites a routing the Admin set).

### 3.6 Retired menus (hidden, not deleted)
The 12-step flow hid these journey steps (Administration → Role Journeys → Steps and tools): RM Review,
Store Acceptance, Department Routing (RM plan), Department Issue (Store Manager), Department Receiving
(RE), Final Actions (RM), Approvals (RM: CSR approval + line corrections) and Inspection & Grading
(DEC-64 … DEC-68, DEC-72). The rows stay; switch one back on only if a goods slip from the earlier flow
still needs it (the production snippets do this check themselves).

---

## 4. Option Sets & The Critical "NO → YES" Warning

### 4.1 Safe Option Relabeling (G-18)
- Navigating to **Admin Panel** → **Option Sets** allows modifying the display text of options (e.g., changing "DIRTY" to "DIRTY / SURFACE SOIL").
- Because historical Goods Slips pin their exact option snapshot at time of grading, changing option text does **not** corrupt historical data.

### 4.2 The Critical "NO → YES" Compliance Warning
> ⚠️ **CRITICAL COMPLIANCE NOTICE (G-04, G-05, G-12):**
> 
> In RMS, certain conditions are permanently classified as **Not Allowed** (e.g., DMT Other Brands, Broken/Body Damage, Prismatic Mercury Broken, Enclosed Oval Mercury Absent).
> 
> If an administrator attempts to modify a condition disposition from **Disallowed to Allowed (NO → YES)**:
> 1. The system displays a prominent modal alert explaining the regulatory, hazardous material, and financial risks.
> 2. Administrator must re-enter their credentials.
> 3. Administrator must input a mandatory justification reason (minimum 20 characters) which is permanently logged to `config_change_log`.
> 4. An automated high-priority compliance notification (`HAZARD_DETECTED` / `COMPLIANCE_ALERT`) is instantly dispatched to senior management.
> 5. **Note:** Locked System Guards (such as G-05 prohibiting mercury in functional inventory) will reject the operation at the database level even if attempted.

---

## 5. Dynamic Form Builder & Versioning

### 5.1 Form Lifecycle
Dynamic forms (`S1_GATE`, `S1_UNBOX`, `S1_INSPECT_DMT`, `S1_INSPECT_PRS`, `S1_INSPECT_EO`, `S3_TECH_ALLOT`, etc.) follow a strict lifecycle:
- **DRAFT:** Work in progress. Admin can add, reorder, or edit fields, validation rules, and conditional display criteria.
- **PUBLISHED:** The live active version. Only one version per form code can be PUBLISHED at any time.
- **RETIRED:** Historical version. Read-only. Preserved forever so that older Goods Slips render their exact original form structure.

### 5.2 Form Field Configuration
- Field Types: Text, Number, Dropdown, Multi-select, Date, Checkbox, Textarea, File/Photo, Barcode Scan.
- Conditional Rules: Visual rule builder allowing expressions such as `delivery_mode == 'COURIER'` to toggle visibility and mandatory status of docket fields.

---

## 6. Workflow Versions, Steps & SLA Escalations

- Visual Workflow Designer displays step progression:
  1. `S1_GATE` (Gate Inward)
  2. `S1_UNBOX` (Unboxing & Evidence)
  3. `S1_ITEMIZE` (Itemisation)
  4. `S1_INSPECT` (Condition Grading)
  5. `S2_HANDOVER` (Custody Transfer to Intermediate Store)
  6. `S3_TECH` (Servicing & Allotment)
  7. `S4_DISMANTLE` (Parts Recovery)
  8. `S5_STORE_ISSUE` (Issue to Main Store)
  9. `S6_CN_DECISION` (RM Credit Note Decision)
  10. `S6_CN_ISSUE` (Accounts Credit Note Generation)
  11. `S7_CLOSE` (Party Notification & Formal Closure)
- **SLA Timers & Escalations:** Each step can have an SLA duration in hours. When exceeded, the system creates escalation events and notifies supervisors.

---

## 7. Number Series Configuration

Format pattern tokens in **Admin Panel** → **Numbering**:
- `{FY}`: Indian Financial Year (e.g., `2026-27`). Automatically rolls over on April 1st.
- `{YYYY}`, `{YY}`, `{MM}`: Calendar year and month.
- `{SEQ:X}`: Sequential counter zero-padded to `X` digits.

| Series Code | Name | Default Pattern | Rollover Period |
|---|---|---|---|
| `GS` | Goods Slip | `GS/{FY}/{SEQ:5}` | Annual (April 1) |
| `TRANSFER` | Custody Transfer Note | `TRF/{FY}/{SEQ:5}` | Annual (April 1) |
| `TECH_BATCH` | Technician Batch Allotment | `TECH/{FY}/{SEQ:5}` | Annual (April 1) |
| `DISMANTLE` | Dismantling Batch | `DMTL/{FY}/{SEQ:5}` | Annual (April 1) |
| `STORE_ISSUE` | Store Issue Voucher | `ISS/{FY}/{SEQ:5}` | Annual (April 1) |
| `DISPATCH` | Replacement Dispatch | `DSP/{FY}/{SEQ:5}` | Annual (April 1) |
| `CN_GST` | GST Credit Note | `CN-GST/{FY}/{SEQ:5}` | Annual (April 1) |
| `CN_GEN` | General Credit Note | `CN-GEN/{FY}/{SEQ:5}` | Annual (April 1) |
| `JV` | Accounts Journal Voucher | `JV/{FY}/{SEQ:5}` | Annual (April 1) |

---

## 8. Document & Print Template Designer

Administrators can customize HTML/CSS templates for printed vouchers:
1. **Goods Slip Barcode Tag (4" × 2"):** Compact thermal format with QR code, GS number, Party name, Box sequence.
2. **Replacement Slip (A4 / Thermal):** Lists customer return, item actions (Send New/Repaired/CN), and authorized signatures.
3. **Custody Transfer Note (A4):** Handover document with piece counts and dual-signature blocks.
4. **Store Issue Note (A4):** Store replenishment slip for Main Store custody.
5. **Credit Note Summary (A4):** Accounting statement with tax breakdowns, HSN codes, and GST portal status.

---

## 9. Notification Rules & Central Outbox

Manage notifications under **Admin Panel** → **Notifications**:
- **Event Types:** `GS_CREATED`, `MISSING_DOCUMENTS`, `CSR_APPROVAL_REQUIRED`, `HAZARD_DETECTED`, `PENDENCY_OPENED`, `TRANSFER_DISCREPANCY`, `BATTERY_LOW_STOCK`, `CN_DECISION_REQUIRED`, `PRIOR_NOTIFICATION_PENDING`, `DAILY_AUDIT_MISSED`.
- **Channels:**
  - **In-App:** Realtime websocket / polling alert bar and notification center.
  - **Email:** Dispatched via configured SMTP server (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`).
  - **SMS / WhatsApp:** Webhook integration for outbound party messages.
- **Outbox Engine:** Notifications are written transactionally with business events (`notification_events` table) and dispatched asynchronously by the background worker, guaranteeing zero lost notifications.

---

## 10. Provisional Business Decisions (DEC-01 … DEC-34 Toggles)

The master plan defines 34 business ambiguities resolved provisionally. Administrators can adjust these toggles in `system_settings`:

| Decision ID | Topic | Admin Config Key / Setting | Default Value | Notes |
|---|---|---|---|---|
| **DEC-01** | GS Number Pattern | `number_series.GS.pattern` | `GS/{FY}/{SEQ:5}` | Configurable starting sequence. |
| **DEC-02** | Gate State/Station | `party_state_station_autofill` | `true` | Allows audited manual override at gate. |
| **DEC-03** | Missing Document Flow | `require_rm_missing_doc_approval` | `true` | RM exception required if no doc attached. |
| **DEC-04** | Max Video File Size | `upload_max_video_bytes` | `1073741824` (1 GB) | Resumable chunked upload. |
| **DEC-05** | Video Retention Period | `video_retention_days` | `0` (Indefinite) | Days before archival. |
| **DEC-06** | Shortage Logging | `auto_log_document_shortage` | `true` | Document Qty − Received Qty. |
| **DEC-07** | Shortage Inspection | `inspect_shortages_separately` | `false` | Inspects received pieces only. |
| **DEC-08** | CSR Whole Consignment | `csr_enforce_entire_gs` | `true` | CSR applies to all lines in GS. |
| **DEC-09** | Disallowed Dispositions | `disallowed_action_mapping` | JSON Map | Routes Other Brands vs Body Damage. |
| **DEC-10** | Mercury Quarantine | `auto_route_mercury_quarantine` | `true` | Strict isolation (G-05). |
| **DEC-11** | Scrap Disposal Manifest | `require_scrap_manifest` | `true` | Mandates manifest before disposal. |
| **DEC-12** | Extraction Containers | `default_dmt_containers` | `["BIN-01"..."04"]` | Seeded container list. |
| **DEC-13** | CN Decision Revision | `allow_rm_action_revision` | `true` | Requires deviation reason. |
| **DEC-14** | Skip Tech for Sellable | `skip_technician_for_sellable` | `true` | Visually perfect DMT skips tech. |
| **DEC-15** | Battery Deduction | `auto_deduct_battery_stock` | `true` | Deducts from `BATTERY_STORE` (G-10). |
| **DEC-16** | Allotment Batching | `servicing_batch_max_size` | `50` | Maximum units per technician batch. |
| **DEC-17** | Permanent Scratches | `treat_scratches_as_non_sellable`| `true` | Moves to Non-Sellable store. |
| **DEC-18** | Dismantling Eligibility | `category_supports_dismantling` | `["DMT"]` | DMT only; Prismatic requires disposal. |
| **DEC-19** | PCB Metadata | `mandate_pcb_model_and_supplier` | `true` | Enforces Guard G-11. |
| **DEC-20** | Department Master | `departments_catalogue` | 5 Depts | Seeded reference list. |
| **DEC-21** | Replacement Dispatch | `require_dispatch_tracking_no` | `true` | Mandates carrier details. |
| **DEC-22** | GST Portal Proof | `require_gst_portal_screenshot` | `false` | Optional audit attachment. |
| **DEC-23** | General CN Repaired | `enforce_general_cn_for_repaired`| `true` | Enforces BR-35 tax compliance. |
| **DEC-24** | Historical Rate Cap | `enforce_historical_rate_ceiling`| `true` | Enforces Guard G-14. |
| **DEC-25** | Prior Party Notice | `block_closure_without_notice` | `true` | Enforces Guard G-15. |
| **DEC-26** | Closure Re-opening | `allow_super_admin_gs_reopen` | `true` | Audited Super Admin override only. |
| **DEC-27** | SLA Escalation Schedule| `escalation_check_cron` | `*/15 * * * *` | Runs every 15 minutes. |
| **DEC-28** | Daily Audit Cutoff | `daily_audit_cutoff_time` | `09:00` | Flags missed audit after 9 AM. |
| **DEC-29** | Print Reprints Marking | `watermark_reprinted_vouchers` | `true` | Watermarks "DUPLICATE / REPRINT". |
| **DEC-30** | Audit Retention | `audit_log_retention_years` | `8` | Exceeds 7-year statutory rule. |
| **DEC-31** | Container Barcodes | `enforce_scanned_container_barcodes`| `true` | Verifies container barcodes. |
| **DEC-32** | Gate Camera Upload | `enable_direct_camera_capture` | `true` | Uses HTML5 Media Capture API. |
| **DEC-33** | Auto Notification Text | `auto_compose_party_message` | `true` | Prefills party SMS/email. |
| **DEC-34** | Technician Master | `technicians_catalogue` | `["Raj Kumar Ji"]`| Technician master list. |

---

## 10a. Item Field Profiles (change plan 2026-11-12 Phase 4)

**Admin → Item Field Profiles.** Pick a Category, optionally a Sub-Category, optionally a Product.
Tabs: **Categorisation** (quantity buckets + item counts such as Packaging / Container / User Manual),
**Departments** (routing destinations), **Actions** (final RM actions).

- **Rule:** for each group, the most specific level that has its own fields wins
  (Product > Sub-Category > Category). Levels without their own fields show the inherited fields greyed.
- **Override here** copies the inherited fields to this level for editing; **Use inherited** removes the
  override. Untick *Included* to exclude a field (an override with only exclusions gives no fields).
- **Create new field** adds a label to the library; its code is generated once and never changes.
  Flags: buckets / departments can be *Wastage* or *Goes to RM routing*; actions can need CN or challan
  details (used by Accounts entry in a later phase).
- Every saved change creates a new **config version**; a goods slip keeps the version it was categorised
  under. Guards (G-05 hazard lock, G-07, G-18) are shown read-only and cannot be changed here.

## 11. System Guards (G-01 … G-18) Reference

Administrators must understand that **System Guards cannot be toggled off**:

- **G-01 (Valid GS Number):** Every transaction must link to an authenticated, sequentially numbered Goods Slip.
- **G-02 (Mandatory Unboxing Evidence):** Video clip and categorized document photos are strictly required before Step-2 itemisation.
- **G-03 (CSR RM Approval):** Complete Sales Returns cannot bypass Replacement Manager approval.
- **G-04 (Segregation Purity):** Non-functional or disallowed conditions can never enter functional inventory locations.
- **G-05 (Hazardous Quarantine):** Mercury-broken pieces must route to `HAZARD_QUARANTINE` and can only exit via manifest disposal.
- **G-06 (EO Full Opening):** Enclosed Oval grading is locked until physical opening checkbox is verified.
- **G-07 (Extraction Conservation):** Extracted packaging and container pieces must exactly balance received quantity.
- **G-08 (Pending BP Transfer Lock):** Units on Pending hold cannot be transferred to intermediate store.
- **G-09 (Custody Synchronicity):** Digital ledger movements require physical handover acceptance; discrepancies freeze transfer.
- **G-10 (Exact Battery Deduction):** Every technician battery installation deducts exact inventory from `BATTERY_STORE`.
- **G-11 (Mandatory PCB Metadata):** Dismantled PCBs must record model code and vendor name.
- **G-12 (Salvaged Separation):** Recovered dismantled parts remain in spare parts custody; cannot enter functional store.
- **G-13 (GST CN Compliance):** GST Credit Notes are refused if portal is unreflected; JV is enforced.
- **G-14 (Rate Verification):** Credit note line rates cannot exceed verified historical purchase/sale rates.
- **G-15 (Pre-Closure Notification):** A Goods Slip cannot close until prior customer notification is recorded.
- **G-16 (Idempotency Header):** Financial and stock mutating APIs require unique `Idempotency-Key` headers.
- **G-17 (Audit Immutability):** Operational audit logs and user activity records are insert-only (updates and deletes prohibited).
- **G-18 (Historical Configuration Safety):** Form and option changes pin new versions; historical records remain immutable.
