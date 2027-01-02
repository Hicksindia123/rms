# RMS End-User Guide (Role-by-Role Operations)

**System:** Replacement Management System (RMS)  
**Version:** 1.2.0 (offline returns with RI's Allowed / Not Allowed, department work and ledgers, DEC-92, 2026-12-19)  
**Target Audience:** Operational teams, Store Managers, Technicians, Coordinators, Accounts, and Administrators  
**Device Support:** Desktop Web Browsers (Chrome, Firefox, Edge, Safari) & Mobile Phones (Android & iOS)

---

## Table of Contents
1. [General System Navigation & Shell](#1-general-system-navigation--shell)
   - [1.3 Your journey: one page per role](#13-your-journey-one-page-per-role)
2. [Gate User — Step 1 (Anuj)](#2-gate-user--step-1-anuj)
3. [Replacement Executive — Steps 2a–2c (Aman)](#3-replacement-executive--steps-2a2c-aman)
4. [Intermediate Store RI — Allowed / Not Allowed and transfer slips, Step 2d](#4-intermediate-store-ri--allowed--not-allowed-and-transfer-slips-step-2d)
5. [Intermediate Store users RI / User 2 — Steps 3–8](#5-intermediate-store-users-ri--user-2--steps-38)
   - [5a. Management — corrections, Steps 9–10](#5a-management--corrections-steps-910)
   - [5b. Technician and Production — Department Work](#5b-technician-and-production--department-work)
6. [Technician Coordinator Guide (Aman / Sahil)](#6-technician-coordinator-guide-aman--sahil)
7. [Spare Parts & Parts Recovery Guide (Technician & Manager)](#7-spare-parts--parts-recovery-guide-technician--manager)
8. [Accounts — Steps 11–12 (Deepak Ji)](#8-accounts--steps-1112-deepak-ji)
9. [Dispatch Team Guide](#9-dispatch-team-guide)
10. [Super Administrator Guide](#10-super-administrator-guide)
11. [Appendix: goods slips from the earlier flow](#11-appendix-goods-slips-from-the-earlier-flow)

---

## 1. General System Navigation & Shell

### 1.1 Responsive Layout Overview
RMS adapts to your device:
- **Desktop (≥ 1024 px):** left-hand menu, top header with Global Search, notification bell and sign-out.
- **Phone (360 px and up):** ☰ opens the menu; the bottom bar has **My Work**, **Goods Slips**,
  **Dashboard** and **Alerts**. Every screen works on a 360 px phone without sideways scrolling, and
  every button is at least 44 px tall.

### 1.2 Accessing Your Tasks ("My Work")
1. After signing in you land on **My Work**. At the top, **My journey** shows one card per step you
   work on, in the order you work: how many goods slips (GS) are waiting at the step and the **next**
   one (the one waiting longest). **Open next** takes you to that GS's screen; **View all** lists every
   GS waiting at the step, oldest first.
2. Store users see **only their own store's** work (RI or User 2): the counts and lists are per store.
3. The left menu shows **only your own steps and tools**, with the number waiting next to each step.
4. Alerts (the bell) tell you when work reaches you, e.g. a transfer slip for your store, a goods slip
   sent for Management approval, or a goods slip at Accounts. Email alerts are not switched on yet.

### 1.3 Your journey: one page per role
Each role's menu follows the goods slip from where it reaches you to where you hand it on. The
administrator can rename steps or change the order (Administration → Role Journeys); the defaults are:

| Step | Role (person) | Menu entry → what you do | Tools |
|---|---|---|---|
| 1 | **Gate User** (Anuj) | **Gate Entry**: party, cartons, how the goods came, optional documents → summary → Submit → print the GS tag | Goods Slips |
| 2a–2c | **Replacement Executive** (Aman) | **Carton Opening** (one video per carton, optional carton document) → **Counting & Categorisation** (items and quantities → Replacement / Complete Sales Return → split each item by condition → **Lock**) | Container Register, Goods Slips, Reports |
| 2d | **Intermediate Store RI** (DEC-92) | **Transfer Slips**: **Allowed / Not Allowed** for every item, then one slip per Intermediate Store for one or many goods slips, or an **Edit Request** to Management | Mercury Ledger, Ledgers, Accounts Action Sheet, Goods Slips; **E-Commerce Receipt** + **E-Commerce Ledger** (DEC-102, §8a) |
| 3–8 | **Intermediate Store RI / User 2** | **Acknowledge Transfer Slips** → **Department Routing** → **Receive from Departments** → **Analysis** (Dispatch New / Dispatch Repaired / Not Allowed; optionally send for Management approval) | Ledgers, Goods Slips |
| 5–6 | **Technician** / **Production** | **Department Work**: acknowledge the goods, report the outcomes | — |
| 9–10 | **Management** | **Management Approval** (change any decision, incl. Issue CN; approve = e-approval stamp) · **Edit Requests** (correct a locked goods slip) | Dashboard, Goods Slips, Pendency Register, Reports, Audit Explorer |
| 11–12 | **Accounts** (Deepak Ji) | **Gate Documents Check** · **Accounts Entry** (one Challan and, if needed, one Credit Note per goods slip → Dispatch Slip) · **Party Email** | Accounts Action Sheet, Goods Slips, Credit Notes, Reports |
| — | **Dispatch** | **Dispatch**: ship each ready Dispatch Slip | Goods Slips, Dispatch Queue |
| — | **Management Viewer** | Read-only | Dashboard, Goods Slips, Pendency Register, Reports, Audit Explorer |
| — | **Super Admin** | Every step and tool, plus Administration | All |

A goods slip moves through these statuses (labels are configurable): Gate Created → Carton Opening →
Counting → Categorisation → **Pending Transfer Slip** → **Transfer Slip Generated** → **Acknowledged
by Store** → **In Store Processing** → **Analysis Completed** → **At Accounts** → **Pending Dispatch**
→ In Process → Closed. A Complete Sales Return follows the same path without categorisation and
without RI's Allowed / Not Allowed (DEC-88). Parking status: **On Hold – Not Allowed** (every piece Not
Allowed: no Accounts entry).

---

## 2. Gate User — Step 1 (Anuj)

**Role:** `GATE_INWARD` · **Device:** phone or tablet

### 2.1 Creating a Goods Slip
1. Menu → **Gate Entry** (or **+ New**).
2. **Return Type**: Offline or E-Commerce. For Offline enter the **Gate Entry Date** and **Gate Entry
   No.** (the number is unique in the financial year).
   E-Commerce opens its own form; there **Attach video** (package opening) and **Attach images** are
   optional, each from the **Camera** or **Gallery / Files**.
3. **State → Station → Party**: pick the state, then the station, then search the party.
4. **Cartons**: how many cartons arrived.
5. **Received Through**: Courier (courier name + docket no.), Transport (transport name) or By Hand.
6. **Documents From Party** (optional): one row per document (Invoice, GST Debit Note, Hand Written
   Slip) with its photo, or choose **No Documents From Party**. **Documents From Transport** (optional):
   e.g. the courier slip with its photo. Only photos are needed, no document numbers or dates.
7. Tap **Submit & Create GS**. A **summary** opens: check party, station, cartons, transport and
   documents. **Back to edit** returns to the form without creating anything; **Submit** creates the GS.
8. The GS number appears (e.g. `GS/2026-27/00042`). Tap **Print GS Tag** and stick one tag on each
   carton. The photos upload right after; a failed upload shows **Retry**.

---

## 3. Replacement Executive — Steps 2a–2c (Aman)

**Role:** `INWARD_VERIFIER` (shown as "Replacement Executive") · **Device:** phone with camera

### 3.1 Carton Opening (Step 2a)
1. Menu → **Carton Opening** → open the GS → **Start**.
2. **Attach video for carton N** → **Camera** (record now) or **Gallery / Files**: **one video per
   carton**. On a computer wait for the red **REC** sign before you open the carton, then **Stop
   recording** → **Use this video**. The checklist shows "Carton videos 1 of 2 · carton 2
   missing" until every carton has its video.
3. Optional: if a document is found inside a carton, choose its type (Invoice, GST Debit Note, Hand
   Written Slip), **Attach photo** (Camera or Gallery / Files) and tap **Save document**. If the gate recorded "No Documents From
   Party", this document clears that tag.
4. **Next** is enabled once every carton has a video. It opens the item screen.

### 3.2 Items (Step 2b)
1. For each product: search by name or code, enter **As per document** (optional) and **Physically
   received**, tap **Add line**.
2. Tap **Next**. A popup asks: **Replacement** or **Complete Sales Return**.
   - **Complete Sales Return** (DEC-88): no categorisation. The GS waits for its transfer slip, the
     stores issue the pieces to the store, and Accounts issues the credit note. RI gives no Allowed /
     Not Allowed for it.
   - **Replacement**: the categorisation screen opens.

### 3.3 Categorisation and Lock (Step 2c)
1. For each line tap **Edit line** and split the physical quantity across the conditions offered for
   that product's category (e.g. 3 OK + 1 Broken). The line shows "Split 4 / Physical 4" when it adds up.
2. **Lock** is enabled only when every line adds up. Tap **Lock** and confirm. The goods are booked into
   Inward Staging. Your part ends here: the Intermediate Store user RI now decides Allowed / Not
   Allowed and generates the transfer slips (DEC-92).
3. After the lock only Management (or the Super Admin) can change the GS, and only until department
   routing has started.

### 3.4 Daily DMT Container Audit
Menu → **Container Register**: count each DMT bin, tick the confirmation and submit.

---

## 4. Intermediate Store RI — Allowed / Not Allowed and transfer slips, Step 2d

**Role:** `ISTORE_RI` (Intermediate Store RI, the replacement manager) · **Device:** desktop or phone

### 4.1 Allowed / Not Allowed (before the transfer slip)
1. Menu → **Transfer Slips** → tab **Pending Transfer Slip**. A goods slip that still needs your
   decision shows **Allowed / Not Allowed open**. You cannot select it for a slip yet.
2. Tap **Allowed / Not Allowed**. For every item and condition, set how many pieces are **Not Allowed**
   with the + / − buttons. The rest are Allowed. The total line shows e.g. "5 Allowed · 1 Not Allowed".
3. **Finalise** and confirm. The goods slip can now go on its transfer slip. Until the slip is
   generated you can open the screen again and change your decision.
4. If Management corrects a locked line, your decision for that goods slip opens again: decide it
   again before the slip.
5. A Complete Sales Return needs no decision.

### 4.2 Generating transfer slips
1. On **Pending Transfer Slip**, tick one goods slip, several, or all of them. **View items** shows a
   goods slip's items.
2. Tap **Generate Transfer Slip**. RMS makes **one single slip** (DEC-110) with one number, e.g.
   `TS/2026-27/0001`. It has a separate table and signature box for each Intermediate Store. The
   confirmation shows the goods of each store, for example "DT · 2 GS · 7 pc". Confirm.
3. There are two stores. **Intermediate Store User 2** gets Digital, Enclosed Oval (including XL) and
   Prismatic thermometers. **RI** gets every other item. The mapping is set in Administration →
   Intermediate Stores.
4. Each store user sees and acknowledges only their own part of the slip. You acknowledge the RI part
   (§5.1).
5. Tab **Generated slips**: open a slip to see its lines, subtotals and the grand total. **Download
   PDF** prints it.

### 4.3 Edit Request instead of a slip
If a locked goods slip is wrong (for example a wrong product or count), tap **Send Edit Request** on its
card, write what should be corrected and tap **Send to Management**. The goods slip shows "Edit
requested" until Management resolves it. If Management changes a goods slip that already has a slip,
that slip is voided and the goods slip comes back to your pending list. Decide Allowed / Not Allowed
again, then generate the slip again.

### 4.4 Party asks for a new piece or a credit note
For any item, Allowed or Not Allowed, and in either store, you can send pieces to Management with a
proposal (**new piece** or **Credit Note**). You do this from the **Analysis** screen of the goods slip
(§5.4), once that item's store has submitted its analysis. Management decides (§5a.2).

### 4.5 Mercury Ledger
Menu → **Mercury Ledger**. Pieces booked for mercury extraction wait here, counted per item type
(§5.2). They never hold up their goods slip.
1. When an item type reaches the batch size (setting, default 500 pieces), tap **Send for
   extraction**. One batch holds one item type and takes all of its pending pieces.
2. Production acknowledges the batch and enters the grams extracted.
3. When the mercury reaches you, tap **Confirm grams received** and enter the grams received.

## 5. Intermediate Store users RI / User 2 — Steps 3–8

**Roles:** `ISTORE_RI` (RI) and `ISTORE_DT` ("Intermediate Store User 2"). The Admin can add stores.
**Device:** phone or desktop. You only see your own store's slips and items. **Show all items of this
GS** shows the other store's items read-only.

### 5.1 Acknowledge the transfer slip (Step 3)
1. Menu → **Acknowledge Transfer Slips** → open the slip. Check the goods against the lines.
2. Tap **Acknowledge receipt**, add a remark if you like, **Confirm receipt**. The goods are now in
   your store's location. A slip is always acknowledged in full.
3. Something wrong (e.g. a damaged carton)? Tap **Report discrepancy** and describe it. RI and
   Management are alerted. You still acknowledge the slip afterwards.

### 5.2 Department Routing (Steps 4–5)
1. Menu → **Department Routing** → open the GS ("DT: Routing pending (3 pcs)"). You can start as soon
   as **your** slip is acknowledged; you do not wait for the other stores.
2. For each item and condition, enter how many pieces go to which department. "Issue to Store" (stays
   in store) means no department work.
3. **Technician** and **Production** need a **reason**:
   - Technician: Repair or Inspection;
   - Production: Mercury Extraction, Repackaging, Cleaning or Grading.
   **Save routing** stays off until every such line has its reason.
4. **Production / Mercury Extraction** does not send the pieces anywhere. They are booked to the
   **Mercury Ledger** (§4.5) and count as settled for this goods slip.
5. **Save routing** → check the summary → **Save & issue**. Saving issues the pieces at once: a
   Department Issue Note (DIN) is created; tap it to print. The pieces wait at the department.
6. Saved an "Issue to Store" line by mistake? Tap **Undo**, give a reason, and route those pieces again
   (possible until the piece is analysed).

### 5.3 Receive from Departments (Step 6)
1. Menu → **Receive from Departments** shows each GS with goods still at a department (per party).
2. **Technician / Production goods**: the department user reports what came out (§5b). When the DIN
   shows **Report ready**, check the report and tap **Confirm receipt**. The report becomes your
   receipt; you cannot receive those goods any other way.
3. **Other departments**: tap **Receive** on a DIN. Enter the quantity back, the outcome (e.g. Repaired, Cleaned / Calibrated,
   Not Repaired, **Return for Re-routing**) and the condition after the work. Partial receipts are
   fine. **Confirm receipt**: the stock goes back to your store.
4. "Return for Re-routing" sends the pieces back to your Department Routing list.
5. What happens to each outcome:
   - **Fresh** (e.g. Cleaned / Calibrated): can be issued to the Main Store.
   - **Repaired**: held for dispatch to the party.
   - **Not Repaired**: held for dismantling. A Not Repaired piece of a mercury item (Oval, Prismatic,
     Veterinary) goes to the Mercury Ledger instead.
   - **Wastage**: destroyed.
6. When everything of your store is back (or stayed in store), the GS is **ready for analysis**.

### 5.4 Analysis (Steps 7–8)
1. Menu → **Analysis** → open the GS ("DT: Ready for analysis"). Each item shows RI's decision
   ("Decided by Intermediate Store RI: 2 Allowed · 1 Not Allowed") and where its pieces are now
   (repaired, not repaired, mercury, wastage).
2. RI's Not Allowed pieces stay Not Allowed. An Allowed piece becomes Not Allowed only if it came back
   Non-Working. For each item and condition decide the pieces: **Dispatch New Piece**, **Dispatch Repaired Piece**
   or **Not Allowed** (you may split, e.g. 1 new + 2 repaired). The one-tap buttons put every piece of
   a condition on one decision.
   **Issue CN Request** (DEC-74): a store cannot issue a credit note itself, but it can put pieces on
   **Issue CN Request** (with the quantity) for Management to decide. On submit, the dialog shows how
   many pieces go to Management and takes an optional note. The GS then waits for Management: it
   cannot go to Accounts until Management has decided those pieces (Issue CN or another action) and
   approved it.
3. **Submit analysis**. A submission is final for your store (only Management can change it later).
4. **Send for Management Approval** (optional, Step 9): after your own submission, with a reason. If
   your store is the last one to submit, tick **Also send for Management approval** in the submit
   dialog; otherwise the GS goes straight on to Accounts.
5. When every store on the GS has submitted, the GS is *Analysis Completed* and moves on by itself: to
   Accounts, or on hold if every piece is Not Allowed.

### 5.5 Ledgers
Menu → **Ledgers** (RI, User 2, Management) is read-only. It shows, per item type:
- pieces received;
- pieces back fresh or repaired;
- pieces not repaired (held for dismantling);
- wastage (destroyed);
- the mercury figures (pending, sent, received, grams).
Below that come the lists of Not Repaired pieces and wastage. Tap a goods slip number to open it.

---

## 5a. Management — corrections, Steps 9–10

**Role:** `MANAGEMENT` · **Device:** phone or desktop

### 5a.1 Edit Requests (after the lock)
1. Menu → **Edit Requests** → open the GS. The request is shown at the top.
2. **Change line** (quantities, product or condition split; a reason is required), or add / remove a
   line. Possible until department routing has started. A change voids that GS's transfer slips and
   re-opens RI's Allowed / Not Allowed. RI decides again and generates them again.
3. **Mark as edited** closes the request, or **Reject request** with a note to RI.

### 5a.2 Management Approval (Steps 9–10)
1. Menu → **Management Approval** lists the goods slips that stores or RI sent to you, with their
   reason and proposal (new piece or Credit Note, §4.4). You can also search any analysed goods slip.
2. Open a GS. You may change any decision to any other, including **Issue CN** (only Management sets
   Issue CN), change quantities, and add or remove decision lines. Every change needs a reason;
   **Save changes**.
   **Issue CN Request from a store** (DEC-74): the queue marks it ("Issue CN Request · N pcs"), and each
   condition shows "Store requests Issue CN for N pcs". Those pieces start undecided. Put them on
   **Issue CN** (the one-tap **Issue CN N pcs** button) or on any other action, give a reason, and save.
   **Approve** stays off until no piece is left on the request.
3. **Approve**. The goods slip gets the **"Digitally approved by Management"** stamp (your name, role,
   time and a reference). It is a system e-approval, not a legal digital signature. **Verify** checks
   that the approved content is unchanged. The stamp prints on the Replacement Slip and Dispatch Slip.
4. A goods slip with Issue CN always carries this stamp. Approving sends the GS on to Accounts (or on
   hold). Until Accounts completes it you may still change it: the Replacement Slip is withdrawn and
   your next approval sends version 2 to Accounts.

---

## 5b. Technician and Production — Department Work

**Roles:** `TECHNICIAN` (Repair, Inspection) and `PRODUCTION_USER` (Repackaging, Cleaning, Grading;
Mercury Extraction batches) · **Device:** phone or desktop

1. Menu → **Department Work** lists the goods the stores sent you, with the reason (e.g. Repair).
2. When the goods arrive, tap **Acknowledge goods** and confirm.
3. When the work is done, tap **Report completion**. For each line choose an **Outcome** (e.g.
   Repaired, Not Repaired, Cleaned) and the **Qty**. Use **Split: add another outcome** to report
   several outcomes for one line. You can report fewer pieces than you got: the rest stays open as a
   difference. **Send report**.
4. The card shows "Report sent · waiting for the store" until the store confirms the receipt.
5. Production also acknowledges mercury batches in **Mercury Ledger** (**Acknowledge · grams
   extracted**, §4.5).

**Digital Thermometers, Visually Ok (no packing) — work sheet (DEC-101).** The store does not choose a
department for these pieces: they are routed to the Technician (reason Inspection) automatically, and
the store only reviews them and saves the routing.

1. **Acknowledge goods**: count the pieces of every category first. You can receive only when every
   count matches what the store sent (otherwise **Send the difference to the store**).
2. On the Visually Ok line tap **Start inspection**. The work sheet has three stages. Save each stage
   when it is done; you can come back later (**Continue work sheet**).
   - **Inspection** (On/Off or Battery Test): enter how many pieces are **OK**, **Not Working**,
     **On with Error** and **Low Battery**. Every piece gets one result. **Save inspection**.
   - **Repair**: only the faulty results are shown, each with its own steps in order:
     Not Working → Battery Clean, Battery Replace, Sensor Wire Check, Tip Check; On with Error →
     Sensor Wire Check; Low Battery → Battery Clean, Battery Replace. Enter how many pieces each step
     made work. What is left is **Non-Repairable**. **Save repairs**.
   - **Cleaning & Packaging**: the system shows the working pieces (OK + repaired). Enter how many
     were cleaned with **Water / Soap** and with **Chemical**, then the **Pieces packed** (all of
     them). **Save & finish**.
3. The **Result** shows the pieces ready to go (packed) and the Non-Repairable pieces. Then **Report
   completion**: the report is made from the work sheet (packed → Repaired Packed Pieces,
   Non-Repairable → Not-Repaired, kept in the Not Repaired ledger until dismantling is decided).
4. Changing a saved stage clears the stages after it (they are entered again). Nothing can be changed
   once the report is sent.

---

## 6. Technician Coordinator Guide (Aman / Sahil)

**Personas:** Aman or Sahil  
**System Role:** `TECHNICIAN_COORDINATOR`  
**Primary Devices:** Workshop Terminal / Tablet  

### 6.1 Allotting Servicing Batches (BR-23)
1. Open **Servicing Workshop** → **New Batch Allotment**.
2. Select Technician: **Raj Kumar Ji**.
3. Select eligible units in Intermediate Store needing servicing (Dirty, Scratched, Display Issue).
4. System automatically assigns batch number (e.g., `TECH/2026-27/00015`).
5. Hand over physical units with printed batch slip.

### 6.2 Recording Servicing Results & Battery Deductions (G-10)
1. When technician returns serviced batch, open batch record.
2. Enter results:
   - **Cleaned & Functional:** Pieces restored to working order.
   - **Batteries Installed:** Exact number of CR2032 batteries consumed.
     > 💡 **Automated Stock Deduction:** System immediately deducts this exact quantity from `BATTERY_STORE` ledger.
   - **Permanent Scratches:** Classified as `NON_SELLABLE`.
   - **Non-Repairable:** Classified as `NON_GOOD` (routes to Parts Recovery).
3. Tap **"Receive Batch"** to update stock categories.

---

## 7. Spare Parts & Parts Recovery Guide (Technician & Manager)

**Personas:** Spare Parts Technician (`spt@rms.local`) & Spare Parts Manager (`spm@rms.local`)  
**Roles:** `SPARE_PARTS_TECHNICIAN`, `SPARE_PARTS_MANAGER`  
**Primary Devices:** Dismantling Bench Terminal / Desktop  

### 7.1 Dismantling Non-Good Units (BR-26, G-11)
1. Spare Parts Technician opens **Dismantling Queue**.
2. Select lots marked `NON_GOOD`.
3. Choose storage method: **Dedicated Containers** or **Partitioned Bins**.
4. Enter extracted component quantities:
   - **TIP** (Pcs)
   - **BODY** (Pcs)
   - **WIRE** (Pcs)
   - **PCB** (Pcs)
5. **Mandatory PCB Metadata (G-11):** Enter PCB Model Code and Supplier Name. System will strictly reject submission without both.
6. Select target container barcode (e.g., `PART-BIN-B4`).
7. Tap **"Complete Dismantling"**. Recovered parts are instantly available in spare parts inventory.

### 7.2 Scrap & Hazardous Waste Disposal (DEC-11, G-05)
1. Spare Parts Manager opens **Scrap Register** (`/#/scrap`).
2. Review stock awaiting disposal (Scrap body parts and Mercury-quarantined units).
3. Select lot to dispose and click **"Mark for Disposal"**.
4. Enter mandatory **Authorized Waste Manifest Number** and Government-authorized Contractor Name.
5. Click **"Confirm Disposal"**.
6. Lot transfers to `SCRAP_DISPOSED` with immutable audit log.

---

## 8. Accounts — Steps 11–12 (Deepak Ji)

**Role:** `ACCOUNTS` · **Device:** desktop (works on a phone too)

### 8.1 Gate Documents Check
Menu → **Gate Documents Check**: the party documents photographed at the gate and in the cartons, for
the GST input check. Acknowledge each.

### 8.2 Accounts Entry per goods slip
1. A goods slip reaches you only when **every** Intermediate Store on it has submitted its analysis
   and no Management approval is pending. You get an alert; the Replacement Slip is ready.
2. Menu → **Accounts Entry** → tab **To enter**. Each card says what is needed (e.g. "Challan to
   enter"). Tab **On hold** lists goods slips where every piece is Not Allowed: they never need an
   Accounts entry.
3. Open the GS. **Print Replacement Slip** prints the GS-wise slip (lines with store, condition,
   decision and quantity, totals per decision, Management stamp if any).
4. Enter, for the whole goods slip:
   - **Challan No.** + **Challan Date**: shown only if goods ship (Dispatch New / Dispatch Repaired);
   - **CN No.** + **CN Date** + **CN Value (₹)**: shown only if the GS has Issue CN.
   Dates cannot be in the future, the CN number must be unique and the value must be above 0. **Save**.
5. **Complete** → **Complete & generate Dispatch Slip**. The Dispatch Slip (with the Challan, Credit
   Note and stamp) goes to Dispatch and the GS shows *Pending Dispatch*. If nothing ships (Issue CN
   only), completing settles the pieces and the GS goes on to closure.
6. **Party Email** (menu): send the party the Credit Note / Challan / dispatch details.

### 8.3 Accounts Action Sheet
Menu → **Accounts Action Sheet** (also RI and Management) is read-only. It covers offline returns only.
1. It lists the goods slips by gate entry date: the last 30 days, or the dates you choose (up to one
   year). Search by GS number or party and tap **Show**.
2. For each goods slip and item it shows:
   - **Received Qty**;
   - **Sending New Qty**;
   - **Issuing CN Qty**;
   - **Sending Repaired Qty (Challan)**;
   - **Other / Not Decided**: Not Allowed, pending, waiting for Management, wastage or mercury.
   Each row adds up to the received quantity. A goods slip with several items has a **Total**.
3. The figures follow the current decisions, so a Management change shows at once. **Accounts done**
   marks a goods slip whose Accounts entry is complete.
4. **Open** shows one goods slip. **CSV** downloads the list (one row per item).

### 8.4 Party Invoice Finder (credit-note amounts)
Menu → **Party Invoice Finder** (Accounts and E-Commerce Accounts). It is a calculator only: nothing
is posted, saved or sent, and the Google Sheet is never changed.
1. The top box shows which invoice data is loaded and when. **Refresh from Google Sheet** reloads
   the "Item wise" worksheet (about 10 seconds). **Upload CSV** loads a CSV export of the same
   worksheet instead. **Data checks** lists the rows that need a look in the sheet, such as rows
   without a rate or repeated rows.
2. Type part of the party name, for example "care ghaziabad", and pick the party. Case and extra
   spaces do not matter. Similar names stay separate parties, so check the city.
3. Every invoice of the party is listed, newest first, with one row per product: invoice qty and
   original rate. Use the filters to find a product, an invoice number or a date range.
4. Type the **Credit note qty** on any product line. Only whole numbers are accepted. The
   **Amount** is the quantity × the net rate: the original rate less any line discount on the
   invoice. A discounted line also shows the amount at the original rate. Below the amount you
   see the **GST** and the **Total incl. GST**. The bar at the bottom adds up every line you filled
   in: Taxable + GST = Credit note total. Filters never clear what you typed. **Clear quantities**
   removes them all.
5. GST: the sheet has no GST column, so the GST % is learned from the invoices whose Bill Amount
   includes tax, per product and per period (before and from 22 Sep 2025). Next to each GST you
   see where the GST % came from: "shown by this bill", "learned from other bills" or "set by
   Accounts".
6. **GST % per product** (Accounts) lists the products whose GST % is not known yet. Type the GST %
   and tap **Save**. Your entry also replaces a learned rate. Empty the box to go back to the
   learned rate. Until a product has a GST %, its lines show "GST % not known" and the bar counts
   them separately.
7. Warnings: more than the invoice quantity; **Rate Not Available** (no amount is calculated).

---

## 8a. E-Commerce Returns after the gate (DEC-102, DEC-109)

Only the **E-Commerce Executive's** decision (from the portal or the platform ticket) matters:

| Executive records | What happens |
|---|---|
| **Free Replacement** | Nothing more for the money: no credit note, ever. |
| **Refund** | The order goes straight to **E-Commerce Accounts** for a credit note (one per order). It does not wait for the goods. |

**E-Commerce Accounts** · Menu → **E-Commerce Refund CN** → *CN to issue* → **Issue credit note**
(CN No., CN date (not later than today), CN value, remarks). *CN issued* lists what was done.

**The goods move date by date (DEC-121).** All returns gate-entered on one date (Amazon and Flipkart
together) belong together. Menu → **Online Returns Goods** lists every date with its status and whose turn it
is; open a date for its sections. The section marked *Your turn* is yours. "GS No." here is the return number,
for example ECR/2026-27/00012.

| Step | Who | What |
|---|---|---|
| 1 | **Online Gate User** | Records the return and the **Item Quality** of every piece. **Our Product:** Good, Damage or Wrong Product. **Different Product:** Other Brand or Different Product. The pieces must add up to the received quantity. **Wrong Product** means we sent one of our products and another of our products came back: choose the **product received** and its condition, **Good** or **Damage**. If the item is not ours, the product type is Different Product. |
| 2 | **E-Commerce Executive** | **Make the slips**: one per category, **Good**, **Damaged / Wastage** and **Different / Wrong**. Print one, several or all on the thermal printer. *Send To Vendor* pieces are marked on the Damaged / Wastage slip. After this no return can be added to the date. A Wrong Product piece lies with the goods of its condition; the slip says which product it came instead of. |
| 3 | **E-Commerce Executive** | **Handover Goods** when the goods leave: Good goes to Packaging, everything else to Intermediate Store RI. A Wrong Product piece goes as the product received: Good to Packaging, Damage to Intermediate Store RI. All slips, or only the ticked ones. |
| 4 | **Packaging** | Receives the goods, then enters **Packaged** and **Packaging Not Available**; both must add up to the received quantity. Then **Issue to Main Store**: the **handover sheet** (A4 PDF with the date) downloads at once. Print it, sign it and send it with the goods. It can be printed again under *Handover sheets for Main Store*. |
| 5 | **Main Store** | Counts the goods, writes the received quantity on the printed handover sheet and signs it. Then enters the same quantities in RMS and accepts. Stock is added only for the counted pieces. Fewer pieces than sent need a note and stay an open difference until they are found or confirmed missing. |
| 6 | **Intermediate Store RI** | Receives the damaged, other-brand and wrong goods into the **E-Commerce Goods Ledger**. |
| 7 | **Accounts (E-Commerce)** | Posts the difference between Credit Notes and Main Store in **Online Returns Reconciliation**. |

- **Printing does not hand over anything.** Every print is counted. Only **Handover Goods** moves the goods, once.
- **A mistake in the quality:** before the slips, change it on the date. After the slips, cancel all slips (only while
  none is handed over). After the handover, the Super Admin corrects it with a reason.
- **Packaging Not Available** pieces wait with Packaging. When material arrives, enter them under *packaged now*.
- The **Technician** no longer takes part in online returns.

**E-Commerce Goods Ledger (Intermediate Store RI).** One tab each for Damaged, Other Brand and Wrong/Different,
with the received, available and pending quantity per return and the history of every entry.

**Send To Vendor.** Damaged nebulizers, BP monitors, anti mattresses and vaporizers show *Send To Vendor -
Pending* by themselves. On the tab **Send To Vendor** choose the pieces, enter vendor, challan number and date, and press
**Send**. Enter what comes back, also in parts. Then check every returned piece: **OK** goes to Packaging and from there
to the Main Store; **Still faulty** stays in the Damaged ledger.

**Online Returns Reconciliation (Accounts).** One line per date: Received, Good / OK, Damaged, Other Brand,
Wrong / Different, Issue CN, Issued To Store and Adjustment. Open a date for its products and returns. When the
goods have been counted and every Credit Note is finished, press **Post the adjustment**:

- Credit Notes 10, store 8: **-2**, with the reason *Received Damaged* (or Other Brand, Wrong Product, Short Received).
- Credit Notes 8, store 10: **+2** at value 0, *Received Without Credit Note*.

A posting does not move stock and cannot be changed. The Super Admin can reverse it with a reason; then it is posted
again. Goods at a vendor do not hold up the posting. If one comes back OK later, the date opens again for a small extra posting.
A Credit Note never counts as goods received in the store. The Excel button gives the report by date or by product.

**Refund, Free Replacement or General Return (DEC-113).** In **Marketplace Import** upload Flipkart's **Orders
Report** first, then the **Returns Report**. RMS records the answer of every return the files prove:

- **General Return:** the parcel was never delivered and came back (also when Flipkart ships it again).
  Accounts issues a Credit Note, prepaid or postpaid, because the sale was invoiced.
- **Refund:** the customer returned it and gets the money back. Accounts issues the Credit Note.
- **Free Replacement:** the customer returned it and a new piece, or another
  product in exchange, was sent. No Credit Note.

The others stay in **Portal Check** with the reason, for example another quantity. The Sales
Report is still needed: it gives the amounts of the Credit Notes.

**Credit Notes of a date (E-Commerce Accounts, DEC-115).** Open **E-Commerce Refund CN** and press **Credit
Notes of a date**. RMS lists the Refunds and General Returns of that date with their amounts. Enter our own Credit
Note numbers, or type the first one and press **Number all**; an order without a number is left out. Then issue
them together. An issued Credit Note cannot be changed. **Not ready** orders name the reason, mostly a missing
newer Sales Report.

**Flipkart shows two quantities (DEC-120).** If the Orders Report says more pieces than Flipkart invoiced in the
Sales Report, RMS uses the invoiced quantity and names both numbers in the answer.

**Several packets of one order (DEC-119).** Record every packet on the day it arrives, with the same Order ID.
If the same item is recorded already, RMS shows where and asks you to tick **This is another packet of the same
order**. Do not tick it if you are not sure: it may be the same packet typed twice. Accounts issue one Credit
Note per packet, each for its own pieces.

**Check gate entries (Admin, DEC-112).** On **E-Commerce Returns** the Super Admin presses **Check gate
entries**. RMS compares every entry with the uploaded Amazon and Flipkart reports: platform, Order ID,
product, quantity and date.

- **Please check:** the entry does not fit the report. The reason is shown, for a typing mistake also the
  likely Order ID. A set sold as one listing but recorded as two products appears here too, unless RMS
  knows the set. It knows Flipkart PG-001: 1 Sphygmomanometer + 1 free Stethoscope Mark-II. Record both
  pieces; they get the same answer, and the stethoscope stands on the Credit Note with ₹0 (DEC-117).
- **Not checked yet:** the uploaded reports do not hold the order yet. Upload newer reports, check again.

The check changes nothing. Open an entry to correct it.

**Correct a gate entry (Admin, DEC-116).** Open the return and press **Correct entry**. Change only what is
wrong, give a reason and press **Save correction**. The history keeps the old and the new values.

- **Before the slips of the date are made:** date, platform, Order ID, products, quantity and quality.
- **After the slips:** only platform and Order ID, because the slips show the recorded products.
- **Not possible** once Accounts verified or issued the Credit Note, or the return is closed or voided.
- If the return already had an answer (Refund, General Return, Free Replacement), it is removed and the
  return is checked again. A change of the date alone keeps the answer.

## 9. Dispatch Team Guide

**Role:** `DISPATCH`

1. Menu → **Dispatch** lists the ready Dispatch Slips.
2. Open a slip, pack the goods (Dispatch New: a fresh piece from the Main Store; Dispatch Repaired: the
   repaired piece from the store), enter the dispatch date, transporter / courier and docket or vehicle
   number, and confirm.
3. Dispatching moves the stock: the old piece of a "Dispatch New" goes to the Non-Functional Store, Not
   Allowed pieces to the Rejected Hold, repaired pieces out as dispatched.

---

## 10. Super Administrator Guide

**Persona:** System Administrator  
**System Role:** `SUPER_ADMIN`  
**Primary Devices:** Desktop Browser  

### 10.1 User & Role Management
- Navigate to **Admin Panel** → **Users & Permissions**.
- Create users, deactivate departures, assign multiple roles, and review the RBAC permission matrix.

### 10.2 Option Sets & The Critical NO → YES Warning
- Navigate to **Admin Panel** → **Option Sets**.
- You can relabel options safely at any time (G-18 protects historical records).
- ⚠️ **Critical Compliance Warning:** If you attempt to change an option from "Not Allowed" to "Allowed" (e.g., hazardous mercury conditions), the system requires administrative re-authentication, mandatory justification remarks, and alerts company compliance officers. Locked System Guards (G-01 … G-18) can never be disabled.

### 10.3 Form & Workflow Versioning
- Use the visual **Form Builder** to configure fields and rules.
- When ready, click **"Publish Version"**. The system increments the version counter (`v1` → `v2`) and pins all active Goods Slips to their current version to ensure complete audit integrity.

### 10.4 Role Journeys & modules on hold (change plan Phase 10)
- **Administration → Role Journeys:** pick a role, then add, remove or reorder its steps and tools
  (▲ / ▼), give a reason and **Save journey**. Under *Steps and tools* you can rename an entry, change
  its hint, or deactivate it for everyone. Every change is in Config History. Screens and queue
  definitions are fixed; a menu entry never hides a permission check (an entry also needs the
  matching permission to appear).
- **Modules on hold:** setting `features.on_hold` (Administration → System Settings) lists the
  modules whose menu entries are hidden (default: dismantling, spare_parts, battery,
  pcb_subinventory). Remove a code to show its screens again. Nothing is deleted.

### 10.5 Intermediate Stores and category mapping
- **Administration → Intermediate Stores**: rename a store, add a new one (each has its own role and
  stock location) and map product categories / sub-categories to it. A sub-category mapping overrides
  its category; anything unmapped goes to the default store. See `docs/ADMIN_GUIDE.md` §3.4.

### 10.6 Department Reasons and head dispositions (DEC-92)
- **Administration → Department Reasons**: the reasons a store picks when it sends goods to
  Technician (Repair, Inspection) or Production (Mercury Extraction, Repackaging, Cleaning,
  Grading). **Add reason**, **Edit** (label, order) or **Deactivate**. Codes never change and
  reasons are never deleted.
- **Administration → Received-Back Heads → Edit → Disposition after the receipt**: Fresh · issuable
  to store, Repaired · held for dispatch, or Not repaired · held for dismantling. Past receipts keep
  the disposition they were booked with. See `docs/ADMIN_GUIDE.md` §3.5a.

---

## 11. Appendix: goods slips from the earlier flow

Goods slips created before the 12-step flow (RM Review, RM department routing, Store Manager
acceptance / issue, RE department receiving, RM Final Actions, CSR approval, Inspection & Grading)
still open from **Goods Slips** → the GS page, which shows the buttons for their current step. Those
menu entries are hidden for new work; the administrator can switch one back on in Administration →
Role Journeys if an old goods slip needs it. Accounts enters their Credit Note / Challan per line as
before.
