# Credit Note management and reconciliation (DEC-104)

How RMS prepares and issues Credit Notes for offline goods slips (from the GP Sheet) and for E-Commerce refunds
(from the Amazon and Flipkart reports), and how they relate to the Challan. For Accounts, the E-Commerce team,
Management and developers.

**Status:** live on the own server since 2026-12-29 (see section 11).

## 1. The two workflows

### 1.1 E-Commerce refund

1. The **E-Commerce Executive** uploads the monthly reports under **Marketplace Import**. Amazon and Flipkart are
   two separate uploads. The page shows the row statistics, the rows that were not read, and which refunded returns
   the reports cover. It shows no amounts of returns.
2. RMS records the portal result of every return the reports prove (section 3, DEC-108); the Executive records the
   others. **Refund** sends the order to E-Commerce Accounts. A free
   replacement never gets there.
3. **E-Commerce Accounts** opens the order under **E-Commerce Refund CN**. The **CN Preparation Sheet** shows the
   order, every record the marketplace reported for it, the calculation per item, warnings and what is missing.
4. If a listing is new, Accounts confirms once which RMS product it is and how many pieces one unit holds (a pack of
   3 = 3). Later orders of that listing match by themselves.
5. If the match is not clear, Accounts verifies it by hand and gives a reason: choose the marketplace record(s), or
   type the taxable value, GST % and tax type from the seller portal or the invoice.
6. **Issue CN** asks for the CN Number and CN Date and issues one Credit Note for the order. Accounts uses its own
   number; the marketplace's own credit note number is shown for reference only.

| Match status | Meaning | Can the CN be issued? |
|---|---|---|
| Refund matched | The refund records hold exactly the returned pieces | Yes |
| Verified by Accounts | Chosen or typed by Accounts, with a reason | Yes |
| Refund not in report yet | The sale is imported, the refund is not | No |
| Replacement sent, no refund | Flipkart sent a replacement for this return (DEC-108) | No, verify |
| Not in Sales Report – upload a newer one | No imported Sales Report (Amazon: MTR) has the order ID | No |
| Product not matched | The order is there, but no listing is confirmed as this product | No |
| More than one refund | Several refunds fit | No, choose one |
| Quantity differs | The marketplace refunded another quantity | No, verify |
| No report for this platform | Sold on the website | No, type the value |

RMS never picks between unclear records.

### 1.2 Offline goods slip

1. The Intermediate Store and Management decide the quantity for each item as before. Only Management approves an
   Issue CN. A **Complete Sales Return** needs no Management approval (DEC-88, unchanged).
2. **Accounts** opens **CN Review Sheet**. Each goods slip shows its approved quantities. They cannot be changed.
3. For each item RMS takes the party's **latest GP invoice of that product on or before the goods slip date** and
   uses its rate **after the invoice's discount**.
4. Taxable value = quantity × net rate. GST is added and shown separately: CGST + SGST when the party is in the
   company's state, otherwise IGST. The Credit Note value includes GST.
5. **Issue CN** asks for the CN Number and CN Date. The whole calculation is stored with the Credit Note and never
   changes, even when the GP Sheet changes later.

What stops the Credit Note, and who resolves it:

| Shown on the sheet | What to do |
|---|---|
| The party is not matched | Accounts picks the party's name in the GP Sheet (once) |
| The product is not matched | Accounts picks the product's name in the GP Sheet (once) |
| No invoice up to the goods slip date, no usable rate, or GST % not known | Accounts types the rate and GST % of the original invoice, with a reason |
| The latest invoice date has different rates | Accounts chooses the invoice, with a reason |
| The state of the party is missing | Add the state to the party |
| The GP Sheet is not loaded | Refresh it in Party Invoice Finder |

Warnings that do not stop it: more pieces than the party bought, a later invoice exists, the GP line's value does not
fit its rate, a rate typed by hand.

### 1.3 Credit Note and Challan

They are independent. Each has its own status (Not required, Pending, Issued), number, date, user and time.

| | Credit Note | Challan |
|---|---|---|
| Where | CN Review Sheet / E-Commerce Refund CN | Accounts Entry |
| Number | Typed by Accounts | Typed by Accounts, any letters and digits |
| Value | Calculated | Quantity × amount per piece, as before |
| Effect on the other | None | None |

- A goods slip with a Credit Note and goods to ship can be dispatched while its Credit Note is pending.
- A goods slip with only a Credit Note is complete in Accounts when the Credit Note is issued.
- A goods slip closes only when both are done. The closure checklist has a new item for the Credit Note.
- RMS creates no invoice for a Challan.

**CN & Challan Overview** shows Management every goods slip and refunded order with both statuses, totals and filters.

## 2. Amazon file

**Merchant Tax Report (MTR)**, B2C and B2B, as the downloaded `.zip` or its `.csv`. The *All Orders* report is refused
with an explanation: it has no refund amounts and no tax split.

| RMS field | MTR column |
|---|---|
| Event | Transaction Type: Shipment = sale, Refund, Cancel, FreeReplacement |
| Order ID | Order Id |
| Item reference | Shipment Item Id |
| Listing, SKU, title, HSN | Asin, Sku, Item Description, Hsn/sac |
| Quantity | Quantity |
| Payment type | Payment Method Code: COD = postpaid, other codes = prepaid, codes with POA = not known |
| Invoice | Invoice Number, Invoice Date, Invoice Amount |
| Amazon's credit note | Credit Note No, Credit Note Date |
| Taxable value | Tax Exclusive Gross |
| GST amount | Total Tax Amount, split by the rates of the row |
| GST rate | Cgst Rate + Sgst Rate + Utgst Rate + Igst Rate (fractions, × 100) |
| Price, discount, shipping | Principal Amount; Item + Shipping Promo Discount; Shipping Amount |
| State | Ship To State |

- *Igst Tax*, *Cgst Tax* and so on hold the tax **before** promotions. On 20 of the supplied rows they are higher than
  the tax of the invoice, so RMS uses *Total Tax Amount*. With it, all supplied rows agree with their invoice amount.
- Refund amounts are negative in the file and stored as positive.
- A row with compensation cess is not read, because RMS does not calculate cess.
- B2B is recognised by the column *Customer Bill To Gstid*. Customer names, addresses and GSTINs are not stored.

## 3. Flipkart file

**Sales Report** (`.xlsx`), sheet *Sales Report*. The *Cash Back Report* sheet is not read.

| RMS field | Column |
|---|---|
| Event | Event Sub Type: Sale, Return = refund, Cancellation, Return Cancellation = refund taken back |
| Order ID, item reference | Order ID, Order Item ID |
| Listing, SKU, title, HSN | FSN, SKU (without the prefix `SKU:`), Product Title/Description, HSN Code |
| Quantity | Item Quantity |
| Payment type | Order Type (Prepaid, Postpaid, PartPaid) |
| Invoice, or Flipkart's credit note for a return | Buyer Invoice ID, Buyer Invoice Date, Buyer Invoice Amount |
| Taxable value | Taxable Value (Final Invoice Amount -Taxes) |
| GST | IGST, CGST and SGST/UTGST: Rate and Amount |
| Price, seller discount, bank offer, shipping | Price before discount, Seller Share, Bank Offer Share, Shipping Charges |
| State | Customer's Delivery State |

- Signs are mixed in the file. RMS stores positive amounts and takes the direction from the event.
- The Credit Note value is taxable value + GST. A bank offer is shown separately and is not deducted again.
- A *Return Cancellation* cancels the refund it belongs to, so that refund gives no credit.
- Rows whose GST or total does not fit are imported with a warning, which appears on the CN Preparation Sheet.

### Refund or Free Replacement (DEC-108)

**Portal Check** shows for every waiting return what the reports say, and records the proven answers after an import
or with **Record from the reports**. The rules are in `backend/app/modules/marketplace/report_answer.py`.

| Report | Answer |
|---|---|
| Flipkart: returned, and no replacement in the next 10 days of reports | Refund |
| Flipkart: returned, and the same listing ordered again under the order ID on the day of the return | Free Replacement, once the reports reach the gate entry date |
| Amazon: a Refund row | Refund |
| Amazon: a FreeReplacement row for this order ID | Free Replacement |
| Anything else | None; the card says what is missing |

The reports must follow each other without missing days. The waiting days and the recording after an import are in
the setting `marketplace.portal_check`. Reports imported before DEC-108 have no payment type: import the same file
once more to fill it.

### Match Products (DEC-106)

E-Commerce Refund CN → **Match Products** lists every Amazon and Flipkart listing of the imported reports.
The button matches the listings with clear evidence: one model number that RMS has, or at least 3 returns
that the gate always recorded as the same product. E-Commerce Accounts matches the others by hand, once
per listing. Each match shows who made it and why, and later returns of the listing use it. The rules are
in `backend/app/modules/marketplace/listing_match.py`, the spellings in the setting `marketplace.listing_match`.

**Upload mapping sheet (DEC-107)** on the same page reads a CSV with the columns `Matched SKU's` (RMS product)
and `Flipkart's SKU` (title or SKU of the listing), optionally `RMS item code` and `Pieces`. It shows the new
matches, saves only the ticked ones and never changes an existing match. Names that differ from RMS are in the
setting `marketplace.sheet_names`.

## 4. GP Sheet

The Google Sheet already used by Party Invoice Finder (tab *Item wise*).

| Column | Use |
|---|---|
| Bill No., Bill Date | Invoice the rate comes from |
| Client Name | Party, by the same name or a confirmed match |
| Product | Product, by the same name or code, or a confirmed match |
| Quantity | Warning when the Credit Note has more pieces |
| Rate, Discount | Net rate = Rate × (1 − Discount %) |
| Bill Amount | Used to learn the GST % (DEC-93) |
| Product Cost, GP, GP %, Transport, Final GP | Never imported |

**Automatic refresh:** every 60 minutes at first. The Super Admin changes the interval (5 to 1440 minutes) or switches it
off under **System Settings → General Settings**, at any time and without a restart (setting
`invoice_finder.auto_refresh`). If the sheet cannot be read, or has lost
more than half of its lines, RMS keeps the earlier data and shows the reason on the CN Review Sheet.

## 5. Import rules

Each marketplace record has a key: Amazon = order + shipment item + event + document number; Flipkart = order item +
event + document number. RMS compares every row of a file by its key and content:

| Row | Result |
|---|---|
| New key | Added |
| Same key, same content | Counted as already there. Nothing changes |
| Same key, other content | Updated. The earlier version is kept in the history and the change is listed |
| Same key, other content, Credit Note already issued from it | **Kept as it was** and listed for attention |
| Cannot be read | Not imported, listed with its row number and reason. The other rows are imported |
| Same key twice in one file with different content | Neither is imported; both are listed |

Files may overlap and may be uploaded again. A return quantity can be credited only once: RMS counts the pieces already
credited from each record, across all returns of the order. When a return covers part of a record, the amount is taken in
proportion.

Limits: 40 MB per file. A supplied Flipkart month (12 MB, 35,080 rows) took 43 seconds on the test PC, and 30 seconds when
uploaded again. The rest of the API kept answering during the import.

## 6. Who can do what

| Role | Marketplace Import | Refund CN list | CN Preparation Sheet | CN Review Sheet | Overview |
|---|---|---|---|---|---|
| E-Commerce Executive | Upload and view | No | No | No | No |
| E-Commerce Accounts | View | View | Issue | No | No |
| Accounts | No | No | No | Issue | No |
| Management, Management Viewer | No | View | View | View | View |
| Inward Verifier | No | View (as before) | No | No | No |
| Super Admin | All | All | All | All | All |

Dispatch can still read Accounts Entry, but not the CN Review Sheet with the party's rates.

Permissions `marketplace_import.view`, `marketplace_import.create` and `cn_overview.view` are new. The two
calculation sheets need `ecommerce_accounts.edit` or `ac_entry.edit` (to issue), or `cn_overview.view` (to look). All are
enforced by the API; the issuing rules also by the database.

## 7. Safeguards in the database

- One Credit Note per goods slip and per refunded order; issued Credit Notes and their lines cannot be changed or deleted.
- One CN number is used once across goods slips, E-Commerce refunds and the older Credit Note records. Capital letters
  and outer spaces make no difference.
- The database calculates the value again when the CN is issued. If it differs from the total on the user's screen,
  nothing is issued.
- The approved quantity behind an issued Credit Note cannot change.
- Imported records cannot be deleted, and cannot change once a Credit Note uses them.
- A repeated click or a repeated request returns the first result (`Idempotency-Key`).

## 8. Database changes

`20261229000100_dec104_offline_credit_notes.sql`

| Table | Content |
|---|---|
| `gs_credit_notes`, `gs_credit_note_lines` | Issued offline Credit Note and its stored calculation (one per goods slip) |
| `gs_cn_rate_choices` | Rate chosen by Accounts for an item, with the reason |
| `gp_party_map`, `gp_product_map` | Confirmed GP names of parties and products |
| `gp_refresh_state` | Last automatic GP refresh |

`20261229000200_dec104_marketplace_refund_credit_notes.sql`

| Table | Content |
|---|---|
| `marketplace_import_batches`, `marketplace_import_issues` | Uploads and the rows that need attention |
| `marketplace_transactions`, `marketplace_transaction_history` | Common record of both marketplaces, and its earlier versions |
| `marketplace_listing_map` | Listing + SKU → RMS product and pieces per unit |
| `ecommerce_refund_cn_choices`, `ecommerce_refund_cn_lines` | Manual verification, and the stored calculation of the refund CN |

Existing records are not rewritten. A Credit Note typed in Accounts Entry before this release counts as issued; it has no
stored calculation, and the sheet says so.

## 9. Code

| Part | Where |
|---|---|
| CN Review Sheet | `backend/app/modules/credit_note_review/` |
| Import, matching, preparation | `backend/app/modules/marketplace/` (`adapters.py` holds one adapter per marketplace) |
| Overview | `backend/app/modules/cn_overview/` |
| Changed modules | `ac_entry`, `ecommerce_settlement`, `invoice_finder`, `management_approval`, `app/worker.py`, `app/core/errors.py` |
| Screens | `frontend/src/features/cn-reconciliation/`; changed: `ac-entry`, `config/settings` (refresh interval), `ecommerce-returns/EcomRefundCnsPage.tsx`, `app/`, `journey/screens.ts` |
| Isolated test database | `scripts/dev-isolated-db.sh` |

No package was added.

## 10. Tests

Run on 2026-12-29 on a separate test database, port and API. Nothing ran against the production server or its data.

| Check | Result |
|---|---|
| Backend tests (`pytest`) | 1381 passed, 3 skipped, **7 failed** (listed below) |
| Database tests (pgTAP) | 64 files, 1078 passed |
| Frontend tests (`vitest`) | 463 passed |
| Row security through PostgREST | 65 passed (included in the backend total) |
| `ruff check app`, `mypy app`, `tsc`, `eslint`, build, secrets scan | Clean |
| Both migrations on an empty database, with the seed | Applied |
| Supplied Amazon reports (Sept, Oct, Nov) | 5,931 rows read, none failed |
| One supplied Flipkart report | 35,080 rows added; 35,080 "already there" when uploaded again |
| Screens in Chrome at 1280 and 360 px | No console errors, no horizontal scroll |

**The 7 failures also occur on the code before this change.** The likely cause is that they need users or records that an empty test database does not have; this was confirmed for the two container audit tests:

- `test_p4_categorisation_lock.py`: `test_popup_complete_sales_return_goes_to_transfer_slips`, `test_lock_books_stock_exactly_once`
- `test_goods_slips_transition.py`: `test_goods_slip_creation_and_transition_lifecycle`, `test_transition_unauthorized_user_rejected`
- `test_container_audit.py`: `test_worker_evening_alert_and_morning_missed`, `test_morning_missed_flags_days_nobody_opened`
- `test_p6_store_acknowledgement.py`: `test_report_discrepancy_keeps_the_slip_open`

**Not tested:** the Playwright end-to-end suite (two of its files were updated for the new screens but not run, because it needs a
second full Supabase stack), the automatic refresh against the live Google Sheet, and physical phones. `ruff check .` still reports 50 older findings in test files. `src/lib/api/schema.d.ts` was already out of date
and was not regenerated.

## 11. Release

Released to the own server on 2026-12-29, about 14:00, together with DEC-103 and DEC-105.

- The three migrations were first applied to a disposable copy of the production database, which was then deleted.
- Backup before the release: `backups/own-server/20261229-135809`. Previous images: `rms-own/api:before-dec104`,
  `rms-own/web:before-dec104`.
- After the release the number of returns, items, files, users, products and parties was the same as in the backup. The first
  automatic GP refresh loaded 30,914 lines.
- **GST:** 21,425 of these lines have no recognisable GST %. For them Accounts types the GST % of the invoice, with a reason.
- `rms.ps1 update` needs the Supabase CLI, which was not installed on the server PC.

**Going back:** the previous code does not work with the new database rules (a Credit Note can no longer be typed in
Accounts Entry). To go back, restore the backup above together with the previous code. Work entered after the backup
is lost, so decide quickly.

## 12. Business rules to confirm

RMS already behaves as in the second column. Each can be changed.

| Question | What RMS does now |
|---|---|
| An E-Commerce refund when only the sale is in the reports | Waits for the refund. Accounts can use the sale's value with a reason |
| Bank offers paid by Flipkart | Credits the taxable value + GST that Flipkart reports, and shows the offer separately |
| Shipping refunded by the marketplace | Included, because it is part of the reported taxable value |
| Website orders (no report) | Accounts types the taxable value and GST % with a reason |
| CN number also typed in a Party Invoice Finder calculation sheet | Allowed. Those sheets are not checked for repeated numbers |
| Party bought fewer pieces on the GP Sheet than are credited | Warning only |
| A goods slip dated before the party's first GP invoice | Accounts types the rate with a reason |
