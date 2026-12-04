# Visual-quality triage and routing (DEC-78)

How a returned item is triaged by its visual quality, routed to a department, received back and
decided, using the offline-return flow. The flow is category-agnostic: **Oximeter → Pulse Oximeter
(YK-82, YK-81A, HM-P0101)** was the first category set up this way (2026-12-04), after BP Monitors
(DEC-77). Each category has its own conditions and received-back heads. Departments and actions are
shared codes.

The portal tracks **quantities per item line and condition** (for example "YK-82 × 12, Dirty"), not
serial-numbered units. Every stage below moves pieces of an item line between states, and every
step is audited: the actor, the time, before / after and the reason (`audit_log`, the append-only
decision rows, and the goods-slip status history).

## Stages

| # | Stage | Who | What is recorded | Rules |
|---|---|---|---|---|
| 1 | **Categorisation** (counting screen) | Replacement Executive (`INWARD_VERIFIER`) | Pieces per condition (`gs_item_buckets`), locked at the categorisation lock (`POST /gs/{id}/categorisation/lock`) | Conditions come from the category's CATEGORISATION list (Admin → Item Field Profiles). "Damaged / Broken" with its required follow-up is two condition codes, `OXI_BROKEN_BODY` and `OXI_BROKEN_SCREEN`, so the sub-choice is stored and not just shown on screen. |
| — | Transfer slip and acknowledgement | Replacement Manager, then the Intermediate Store | Slip per store (Oximeter → **RI**) | DEC-65 / DEC-66 |
| 2 | **Department routing** | Intermediate Store user (`ISTORE_RI`) | Department Issue Note per department (`POST /department-routing/store/gs/{id}/route`); stock moves to the department location | Each condition has a **suggested department** (configuration, below). The store user may route any quantity to any department allowed for the product. One condition can be split across departments. "Issue to Store" means no work. |
| 3 | **Receiving back** | Intermediate Store user (DEC-68; it stands in for the "department head") | Per DIN line: qty, **Working / Non-Working** head, condition after work (`POST /department-routing/store/routings/{id}/receive`) | A category with its own heads is received only with them (DEC-77). Partial receipts are allowed. A "return to routing" head sends pieces back for another department (several departments in a row). |
| 4 | **Final action** (store analysis) | Intermediate Store user | Per item + condition: **Allowed** (split into **Send New** / **Send Repaired**) or **Not Allowed** (`POST /store-analysis/gs/{id}/submit`) | **Non-Working ⇒ Not Allowed, locked** (below). Every piece is decided exactly once (G-21). |
| CN | **Credit-note escalation** | Store proposes, **Management** decides | Pieces + proposal *Issue CN* (`gs_management_request_lines`), with or after the submission, until Accounts completes the goods slip | **Requested** = the request is OPEN. **Approved** = Management keeps or sets *Issue CN* and approves. **Rejected** = Management decides another action (its decision is final). Accounts enters the CN only for *Issue CN* lines. The request records the store user, reason, time, approver and approval time. |

## Goods-slip status chain

```mermaid
stateDiagram-v2
    CATEGORISATION --> PENDING_TRANSFER_SLIP: categorisation lock
    PENDING_TRANSFER_SLIP --> TRANSFER_SLIP_GENERATED: RM generates slips
    TRANSFER_SLIP_GENERATED --> STORE_ACKNOWLEDGED: every slip acknowledged
    STORE_ACKNOWLEDGED --> STORE_PROCESSING: first routing
    STORE_PROCESSING --> ANALYSIS_COMPLETED: every store submitted
    ANALYSIS_COMPLETED --> ACCOUNTS_PENDING: no open Management request
    ANALYSIS_COMPLETED --> NOT_ALLOWED_HOLD: everything Not Allowed
    ANALYSIS_COMPLETED --> ANALYSIS_COMPLETED: Management changes / approves the request
    ACCOUNTS_PENDING --> ANALYSIS_COMPLETED: pieces sent to Management (reopens)
```

Every other transition is refused, both in the DB (G-03 status trigger) and in the services.

## Pieces of one item line

```mermaid
stateDiagram-v2
    [*] --> Condition: categorised (e.g. Dirty)
    Condition --> AtDepartment: routed (DIN)
    Condition --> AtStore: Issue to Store (no work)
    AtDepartment --> Condition: back for re-routing
    AtDepartment --> Working: received Working
    AtDepartment --> NonWorking: received Non-Working
    Working --> Allowed
    Working --> NotAllowed
    AtStore --> Allowed
    AtStore --> NotAllowed
    NonWorking --> NotAllowed: automatic, locked
    Allowed --> SendNew
    Allowed --> SendRepaired
    Allowed --> CNRequested: store proposes Issue CN
    NotAllowed --> CNRequested: store proposes Issue CN (except locked pieces)
    CNRequested --> IssueCN: Management approves
    CNRequested --> OtherAction: Management decides otherwise
```

## Configuration (no code change for a new category)

| What | Where | Notes |
|---|---|---|
| Conditions, departments and actions per category / sub-category / product | Admin → Item Field Profiles | Codes are immutable; labels are editable. |
| **Suggested department per condition** | Admin → Item Field Profiles → *Quantity buckets* panel (`item_field_library.default_department_id`) | A suggestion only, shown as "Suggested" and filled by "Use suggested departments". A suggestion outside the product's allowed departments is not offered. |
| Received-back heads per category | `department_outcome_heads` + `department_outcome_head_categories` (migration) | `forces_not_allowed` marks heads like Non-Working. |
| Allowed / Not Allowed verdicts | setting `store_analysis.verdicts` | |
| Proposals a store may send to Management | setting `store_analysis.management_proposals` | |
| Store per category | Admin → Intermediate Stores | |

Oximeter suggestions: Damaged / Broken (Body, Screen), Battery Missing and Scratched → Repairing /
Technician; Dirty → Cleaning; Visually Okay but Packaging Damaged → Repackaging; Visually Okay and
Sellable → Issue to Store. Battery Missing has no battery-stock movement.

## Non-Working ⇒ Not Allowed (cannot be overridden)

Pieces received with a head flagged `forces_not_allowed` stay under a Not Allowed action:

* **DB:** each receipt line copies the head's flag when it is inserted (`department_receipt_lines
  .forces_not_allowed`; the caller's value is ignored and the copy cannot be updated). A deferred
  trigger on `rm_item_actions` refuses, at commit, any decision set that gives Not Allowed to fewer
  pieces than are locked. A trigger on `gs_management_request_lines` refuses sending locked pieces
  to Management. Error code `NON_WORKING_NOT_ALLOWED` (HTTP 409).
* **Service:** store submit, pieces sent to Management, and Management changes are refused with 422
  `NON_WORKING_NOT_ALLOWED` before the DB is reached.
* **UI:** the pieces are pre-set Not Allowed and the Allowed stepper is capped. They are not offered
  for Management. On the Management page, "All N pcs: X" leaves them Not Allowed.

This applies to Management too, which is the only exception to "Management's decision is final".

## Role matrix

| Action | Replacement Executive | Replacement Manager | Intermediate Store user (RI) | Management | Accounts | Super Admin |
|---|---|---|---|---|---|---|
| Categorise + lock | ✔ | | | edits after lock | | ✔ |
| Generate transfer slip | | ✔ | | | | ✔ |
| Acknowledge, route, receive back | | | ✔ (own store) | | | ✔ |
| Allowed / Not Allowed, Send New / Repaired | | | ✔ (own store) | | | ✔ |
| Propose Issue CN | | | ✔ (after its submission) | | | |
| Decide / approve (incl. Issue CN) | | | | ✔ | | |
| Enter CN / challan | | | | | ✔ | |
| Configure suggestions, conditions, heads | | | | | | ✔ |

DEC-51 applies: any user of an eligible role may do a step, no matter who did the previous step.

## Tests

`backend/tests/integration/gate_v4/test_dec78_oximeter.py` (whole flow, lock in service and DB, CN
path, Admin API), `supabase/tests/57_dec78_oximeter.test.sql`, and the frontend unit tests
`store_routing`, `store_analysis`, `management_approval` and `item_field_profiles`.
`frontend/tests/e2e/dec78_oximeter.spec.ts` runs the flow in the browser at 360 px and 1280 px.
