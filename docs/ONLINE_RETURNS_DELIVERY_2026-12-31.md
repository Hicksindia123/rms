# Online Returns (DEC-121): delivery and release

Date: 2026-12-31, release steps revised 2027-01-02. **State: LIVE since 2027-01-02** (backup `20270102-101533`; data of 28 and 29 December moved, result equal to the preview). Still to do: step 7.

Related documents: [audit](ONLINE_RETURNS_AUDIT_2026-12-31.md) ·
[test report](ONLINE_RETURNS_TEST_REPORT_2026-12-31.md) ·
[workflow in pictures](management/RMS_Updated_Online_Returns_Workflow.pdf) · decisions: DEC-121 in [DECISIONS.md](DECISIONS.md)

## 1. Findings of the audit

The goods moved one whole date at a time through the Technician, who judged each product of the date. The quality
could not be traced to a return. Damaged and vendor pieces dropped out of sight, and there were no carton slips, no
packaging step and no reversal of an adjustment. No goods had reached the Main Store yet.

## 2. New workflow

1. **Online Gate User** records the quality of every piece: Good, Damaged, Other Brand, Wrong/Different Product.
2. **E-Commerce Executive** makes and prints carton slips, then presses **Handover Goods**.
3. Good pieces go to **Packaging**, then to the **Main Store**, which counts them.
4. All other pieces go to the ledger of **Intermediate Store RI**; eligible damaged ones go to a vendor and back.
5. **Accounts** posts the difference between Credit Notes and Main Store for each date.

## 3. What changed

| Area | Change |
|---|---|
| Database | Migration `20261231000100`: 18 new tables, 2 stock locations, 6 number series, 5 permissions, 3 option sets. Rules are enforced in the database too. No existing table or record is removed. |
| Backend | New module `online_returns`; it replaces `ecommerce_handover`. Changes in returns, settlement, ledger and menus. |
| Frontend | New **Online Returns Goods**, **E-Commerce Goods Ledger**, **Online Returns Reconciliation**; quality fields in gate entry and correction. |
| API | `/api/v1/online-returns/…`, listed in [API.md](API.md). `/api/v1/ecommerce-handovers` is removed. |
| Roles | No new role. Packaging uses `PRODUCTION_USER`. The Technician loses access to online returns. |

**Carton slips.** A5, one product and one quality per carton, with date, slip number, GS numbers, product, code, quantity
and quality. Printed singly, chosen or all. Every print is recorded and moves nothing.

**Packaging.** Received = Packaged + Packaging Not Available. The second part waits in its own stock location. The Main
Store adds stock only for the pieces it counts; a shortage stays open until it is settled.

**RI ledger and vendor.** Separate for Damaged, Other Brand and Wrong/Different, per return and product. One list decides
which products may go to a vendor. A piece that comes back is Good only after the RI check.

**Accounts.** Report by date with drill-down and Excel. A posting has a reason, user, time and links to its sources. It is made
once, can only be reversed, and moves no RMS stock.

## 4. Data of 28 and 29 December (rehearsed on a copy)

| | 28 Dec | 29 Dec | Total |
|---|---:|---:|---:|
| Returns | 114 | 65 | 179 |
| Pieces | 120 | 69 | 189 |
| Recorded as Good by the migration | 100 | 0 | 100 |
| Left for staff to classify | 20 | 69 | 89 |

- 28 Dec: the 20 pieces are NEB-210 (10), AM-08 (8) and 2 different products. Two of the 18 were marked Vendor, but not on which return.
- 29 Dec: the Technician recorded no result, so every piece must be looked at.
- Nothing is shown as handed over. The old handovers stay in the history.
- The report lists every return to classify, with order ID and product.

Rehearsed again on 2027-01-02 on a fresh copy of live: same numbers. Both dates then went through the whole flow with
made-up qualities: 120 of 120 and 69 of 69 pieces accounted for, no error.

## 5. Release

About half an hour without users, at a quiet time. Run in PowerShell in `D:\PROJECTS\RMS`.
Until step 6, nobody should press a next step for 28 or 29 December.

1. Backup (RMS stops for about a minute): `.\deploy\own-server\rms.ps1 backup`
2. Until this step the code is only on the branch `feat/dec121-online-returns` (folder `D:\PROJECTS\RMS-dec121`), because
   **`Start-RMS.cmd`, `rms.ps1 up` and `rms.ps1 update` always build what is in `D:\PROJECTS\RMS`**. Bring
   the code in and make the Supabase tool available:
   ```powershell
   git merge --ff-only feat/dec121-online-returns
   $env:Path += ';D:\PROJECTS\RMS-dev-tools\supabase-cli'
   ```
3. Install: `.\deploy\own-server\rms.ps1 update`
4. Set the vendor products (must answer 8):
   ```powershell
   Get-Content supabase\snippets\release_20261231_dec121_vendor_rules.sql | docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1
   ```
5. Save the old records and preview the data change, in Git Bash. The preview changes nothing:
   ```bash
   bash scripts/dec121/migrate.sh export supabase-db postgres
   bash scripts/dec121/migrate.sh preview supabase-db postgres
   ```
   Go on only if it shows 100 Good, 89 without quality, 24 movements / 181 pieces and 0 duplicates.
6. After approval of the preview:
   ```bash
   DEC121_APPROVED=yes bash scripts/dec121/migrate.sh apply supabase-db postgres
   ```
7. Admin → Users: create a user with the role **Production User** for Packaging. The Main Store user signs in and sets a password.
8. Check: `.\deploy\own-server\rms.ps1 status`, then open **Online Returns Goods** as the Gate User: both dates say
   *Quality to be recorded*.

**Way back.** This replaces **all** RMS data with the backup of step 1, so work entered after it is lost. The folder must
hold the old code first, because `up` builds from it:

```powershell
git switch --detach live-before-dec121
.\deploy\own-server\rms.ps1 restore -From backups\own-server\<time>
.\deploy\own-server\rms.ps1 up
```

## 6. Limits

- Slips close their date for new gate entries. To add one, cancel the slips; possible only before the first handover.
- A piece that the vendor returned still faulty stays at RI and cannot be sent again.
- The adjustment is a record for the accounts books; the entry in the accounts program is made by hand.
- A5 slips need a printer that takes A5.

## 7. Decisions for management

1. What finally happens to Damaged, Other Brand and Wrong/Different goods at RI? RMS has no step for it yet.
2. May sphygmomanometers, BP cuffs and steam inhalers go to a vendor? Today they may not.
3. Is it right that only the Super Admin reverses a posting?
4. Who is the Packaging user?
