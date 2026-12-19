# DEC-92: offline returns workflow change (user spec 2026-12-18): phase plan

Spec: `.claude/skills/offline-returns-workflow/SKILL.md` (business) and
`.claude/skills/ledger-reconciliation/SKILL.md` (ledgers). Current map: `docs/CURRENT_STATE.md`.
Offline goods slips only. E-Commerce returns are never touched.
Run the phases in order. Each phase ends with the CLAUDE.md Definition of Done and a tick in §3.

## 1. User answers (2026-12-18, CONFIRMED)
1. DEC-86 + DEC-75 superseded for new GSs: **RI** sets Allowed / Not Allowed for every item right
   after the categorisation lock. This is a hard gate (DB + service): no transfer slip without it. **RI**
   generates the slips, and the Executive stops at the lock.
2. OP merged into DT = **User 2** (Digital + Oval + Prismatic). Veterinary goes to RI (default store). OP is
   deactivated, never deleted.
3. Departments **Technician** (Repair, Inspection) and **Production** (Mercury Extraction,
   Repackaging, Cleaning, Grading). Technician / Production users acknowledge routed goods, then
   report the return heads + qty. The store user confirms the receipt back.
4. Mercury Extraction = deferred ledger. Booking a piece to "mercury pending" settles it for its
   GS. A batch holds ONE item type and is sent at the threshold (setting, default 500). Production reports the grams extracted, and RI confirms the
   grams received. The ledger never blocks a GS.
5. Segregation of duties (answer 2026-12-18): the generator of a transfer slip may acknowledge it
   when the slip is addressed to a store they belong to. This applies to transfer slips only, and other custody transfers
   keep `segregation_of_duties_transfer`.

## 2. Details decided by Claude (PROVISIONAL, recorded in DEC-92)
- A. GSs locked before the DEC-92 migration finish on the old rules (`goods_slips.verdict_required`
  false). CSR goods slips need no verdict (all Issue CN, DEC-88).
- B. The store analysis (DEC-69/75) stays. For a verdict GS its Not Allowed qty per item + condition
  is fixed to RI's verdict (prefilled, DB guard). The store only splits Allowed into Send New / Send
  Repaired. Later party objections (new piece / CN) use the existing Management request path
  (DEC-75), which **RI may raise for any item of the GS**.
- C. Returned qty stays <= sent qty (CHECK kept). Any number of heads is allowed. Variance = sent - returned is
  shown.
- D. Waste Management and Send To Vendor departments stay as configured (the spec is silent).
  Grading / Mercury Extraction as standalone departments are replaced by Production sub-reasons in
  the assignments and stay active for legacy GSs.
- E. A Not Repaired piece of a mercury-bearing item type goes to the mercury PENDING ledger. Other Not
  Repaired pieces go to the Not Repaired (dismantling) ledger. "Mercury-bearing" is a configuration flag
  on the sub-category.
- F. Accounts Action Sheet = per GS, per item: Received Qty | Sending New | Issuing CN | Sending
  Repaired, plus a list over a date range. It reads the current decisions and covers offline goods slips only.

## 3. Phases
| Phase | Content | Status |
|---|---|---|
| P1 | Stores + roles: DT renamed User 2 + Oval / Prismatic mapped to it, Veterinary to RI, OP deactivated; RI gets transfer_slips.create, the Executive loses it; menus; slip alerts; slip PDF; RI self-acknowledges own-store slips (role `PRODUCTION_USER` moved to P3, where it is used) | **DONE 2026-12-18** (local, not committed) |
| P2 | RI verdict gate: `gs_item_verdicts`, `goods_slips.verdict_required` / `verdict_finalised_*`, `GET /gs/{id}/verdicts` + `POST .../finalise`, Allowed / Not Allowed screen, Transfer Slips list blocks undecided GSs, slip gate (DB + service, 409 VERDICT_NOT_FINALISED), store analysis keeps RI's verdict per item (service 422 + deferred DB check, 409 VERDICT_NOT_KEPT) | **DONE 2026-12-18** |
| P2b | Party objection by RI for ANY item (Allowed or Not Allowed; new piece / Credit Note -> Management), incl. User 2's items: DEC-75 path widened to holders of item_verdicts.create (service + both DB guards), from that store's analysis submission until Accounts completes (an objection at Accounts withdraws the Replacement Slip, DEC-71); RI's analysis view shows every store. Before the store analysis RI changes the verdict (until the slips). | **DONE 2026-12-18** |
| P3 | Departments + handshake: `department_sub_reasons` (Technician: Repair, Inspection; Production: Mercury Extraction, Repackaging, Cleaning, Grading), routing-line sub-reason snapshot, setting `department.receiving_roles` (REPAIR -> TECHNICIAN, PRODUCTION -> PRODUCTION_USER), Department Work screen (acknowledge + completion report in return heads + qty), store confirms the report as its receipt; returned <= outstanding, the rest stays as variance; role PRODUCTION_USER; live catalogue Grading / Mercury Extraction -> Production. DEC-92-flow goods slips only. **Open:** no Admin screen for the sub-reasons yet (configuration table). | **DONE 2026-12-18** |
| P4 | Mercury ledger: `contains_mercury` on categories / sub-categories (Oval, Prismatic, Veterinary); Production sub-reason Mercury Extraction (`books_mercury_ledger`) = booking on a mercury note received at once with system head MERCURY_PENDING (location MERCURY_PENDING, no dispatch, G-20 / analysis unchanged, the party decision stays); ledger `mercury_ledger_pieces` (by trigger) + `mercury_batches` (one item type, threshold setting `mercury.batch_threshold` 500, SENT -> ACKNOWLEDGED with grams extracted (Production) -> RECEIVED with grams received (RI), stock MERCURY_PENDING -> DEPT_PRODUCTION -> SCRAP_DISPOSED); Mercury Ledger screen; never in a GS gate. Not Repaired mercury pieces -> ledger (E) moves to P5. | **DONE 2026-12-18** |
| P5 | Ledgers + disposition: head `disposition` (FRESH / REPAIRED / NOT_REPAIRED, configuration); Not Repaired pieces of mercury-bearing items -> MERCURY_PENDING + mercury ledger (decision E); views `v_offline_not_repaired_ledger` (held for dismantling) and `v_offline_wastage_ledger` (wastage heads + no-work routing to a wastage department); module `offline_ledgers` (summary per item type, not repaired, wastage), Ledgers screen (RI, User 2, Management); store analysis shows each item's disposition; combined snippet `release_20261218_dec92_live_catalogue.sql`. **Open:** the head `disposition` is not yet editable in Admin -> Received-Back Heads; dismantling itself is outside this build. | **DONE 2026-12-18** |
| P6 | Accounts Action Sheet: view `v_offline_ac_action_sheet_items` (received qty + current decisions per ACTION code per item), setting `accounts.action_sheet_columns` (column headings + ACTION codes; rest = "Other / Not Decided"), module `ac_action_sheet` (list by gate-entry date range + search, one GS, CSV), permission `ac_action_sheet.view/export` (Accounts, RI, Management), menu + screen `/ac-action-sheet`. | **DONE 2026-12-19** |
| P7 | E2E of the full offline flow at 360 / 1280 (`offline_replacement_flow`: RI verdict in the browser, Technician handshake, RI Not Allowed kept + sent to Management, Accounts Action Sheet; CSR test moved to DEC-88 + no verdict; Edit Request re-finalises the verdict), USER_GUIDE / ADMIN_GUIDE, release list `docs/RELEASE_DEC92.md` | **DONE 2026-12-19** |
