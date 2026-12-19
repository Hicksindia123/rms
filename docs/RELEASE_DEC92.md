# Release: DEC-92 offline returns workflow (P1 – P7)

**Branch:** `feature/dec92-offline-workflow` (not pushed) · **Prepared:** 2026-12-19 (P7)
**Status:** NOT deployed. The user approves the push and the production run separately.
**Production:** Supabase Cloud (Free plan: no automatic backups) + Render. Last migration known on
production: `20261217000100_dec91_ecommerce_multi_product_returns.sql` (DEC-91).
**Scope:** offline goods slips only. E-commerce returns are not touched.

Do the steps in order. Stop at the first surprise.

## 1. First check (read-only)

```powershell
supabase migration list --linked
```

Expected: everything up to `20261217000100` is applied on **Remote**, and exactly the 8 files in step 4
are missing.

## 2. Backup

```powershell
$d = Get-Date -Format yyyyMMdd
New-Item -ItemType Directory -Force "backups/prod-before-dec92-$d"
supabase db dump --linked -f "backups/prod-before-dec92-$d/schema.sql"
supabase db dump --linked --data-only --use-copy -f "backups/prod-before-dec92-$d/data.sql"
supabase db dump --linked --role-only -f "backups/prod-before-dec92-$d/roles.sql"
```

Check that the three files are not empty. Keep them out of Git.

## 3. Push the code (needs the user's approval)

Merge `feature/dec92-offline-workflow` into `main` and push. Deploy Render only in step 7, after the
database.

## 4. Migrations (one `supabase db push`)

```powershell
supabase db push --linked --dry-run   # must list exactly these, in this order
supabase db push --linked
```

| # | Migration | What it does on production |
|---|---|---|
| 1 | `20261218000100_dec92_p1_ri_transfer_slips_two_stores.sql` | RI generates transfer slips (permission, menu, alerts, slip PDF signature). It renames DT to "Intermediate Store User 2" and maps Oval + Prismatic to it, maps Veterinary to RI, and deactivates OP once OP has no open work. |
| 2 | `20261218000200_dec92_p2_ri_verdict_gate.sql` | RI's Allowed / Not Allowed gate before the slips. Only goods slips locked **after** this migration need it; older ones finish on the old rules. |
| 3 | `20261218000300_dec92_p2b_ri_party_objections.sql` | RI may send any item to Management (new piece / Credit Note). |
| 4 | `20261218000400_dec92_p3_department_handshake.sql` | Department sub-reasons, role `PRODUCTION_USER`, Department Work handshake. On the live catalogue it remaps Grading / Mercury Extraction to Production. |
| 5 | `20261218000500_dec92_p4_mercury_ledger.sql` | Mercury ledger and batches, setting `mercury.batch_threshold` = 500, mercury-bearing item types. |
| 6 | `20261218000600_dec92_p5_ledgers_disposition.sql` | Head disposition, Not Repaired mercury pieces go to the ledger, Ledgers views + menu. |
| 7 | `20261219000100_dec92_p6_accounts_action_sheet.sql` | Accounts Action Sheet (setting `accounts.action_sheet_columns`, view, permission, menu). |
| 8 | `20261219000200_dec92_admin_reasons_dispositions.sql` | Admin screens: the API may add / edit department reasons (never delete). Receipt lines get a `disposition` snapshot, backfilled from their head, and the Not Repaired ledger reads it. |

## 5. Live-catalogue snippet (SQL editor)

The migrations already call the apply functions. Run the combined snippet once more anyway: it is
idempotent, and it reports what it did.

```
supabase/snippets/release_20261218_dec92_live_catalogue.sql
```

Expected: one row with `true` in every column (`p1_two_stores`,
`p3_grading_mercury_to_production`, `p4_mercury_bearing_types`, `p5_head_dispositions`).
`release_20261218_dec92_p1_two_stores.sql` is part of this snippet; you do not need to run it
separately.

**Rule for later:** re-run this snippet after any catalogue reload (the DEC-87 / DEC-89 snippets).
Re-running the DEC-89 snippet maps Oval / Prismatic back to OP.

## 6. Checks on production (read-only)

```sql
-- Two active stores; OP inactive (stays active while OP still has open work: re-run step 5 later)
select code, name, is_active from public.intermediate_stores order by code;
-- RI holds the slip permission; the Executive no longer does
select r.code from public.role_permissions rp join public.roles r on r.id = rp.role_id
  join public.permissions p on p.id = rp.permission_id
 where p.module_code = 'transfer_slips' and p.action = 'create' order by 1;
-- The three DEC-92 settings
select key, value from public.system_settings
 where key in ('department.receiving_roles', 'mercury.batch_threshold', 'accounts.action_sheet_columns');
-- Mercury-bearing item types
select code, contains_mercury from public.product_categories where contains_mercury
union all select code, contains_mercury from public.product_subcategories where contains_mercury;
```

## 7. Users and Render

1. **Administration → Users:** give the Production person the role **Production User** (`PRODUCTION_USER`).
   Check that the Technician user holds `TECHNICIAN` and the store users hold `ISTORE_RI` /
   `ISTORE_DT`. Accounts users see the Accounts Action Sheet through `ACCOUNTS`.
2. Render: deploy `rms-api`, `rms-worker` and `rms-web` from `main` (the user does this).

## 8. Smoke test on production (one real goods slip)

1. The Executive locks a Replacement goods slip. RI opens **Transfer Slips**: the goods slip shows
   **Allowed / Not Allowed open** and cannot be selected yet. RI finalises, then generates the slips.
2. User 2 / RI acknowledge and route. Technician / Production work shows in **Department Work**, and
   the store confirms the report in **Receive from Departments**.
3. **Ledgers**, **Mercury Ledger** and **Accounts Action Sheet** open without errors.
4. Administration → **Department Reasons** shows Technician (Repair, Inspection) and Production
   (Mercury Extraction, Repackaging, Cleaning, Grading); **Received-Back Heads** shows each head's
   disposition.

## Rollback

There is no down-migration. Restore from the step 2 backup and redeploy the previous Render build.
The new tables stay empty until they are used, so a quick rollback right after the release loses
nothing else.

## Tests behind this release (local, 2026-12-19)

pgTAP 62 files / 1051 · pytest 1222 passed / 3 skipped · vitest 396 · Playwright at 360 + 1280 px:
`offline_replacement_flow` (full flow with RI verdict, Technician handshake and Accounts Action Sheet;
CSR; Edit Request), `dec92_*`, `dec88`, `p5`, `p6`, `p7`, `p11`. See `docs/PROGRESS.md`.
