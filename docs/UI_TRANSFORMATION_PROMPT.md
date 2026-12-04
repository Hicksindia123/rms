# RMS Portal — Visual Transformation ("Premium SaaS" redesign)

> **How to use this file:** start a fresh Claude Code session at the repo root and say:
> *"Read `docs/UI_TRANSFORMATION_PROMPT.md` and `CLAUDE.md`, then execute Phase 0 only. Stop and report."*
> Then run each later phase the same way ("execute Phase N"). **One phase per session/run.** Every phase ends
> with its quality gate, a commit, and a completion report. Never start phase N+1 if phase N's gate is red.

---

## 0. Mission

Transform the RMS frontend (`frontend/`, React 18 + TS strict + Vite + Tailwind 3) into a portal that looks and
feels like a **best-in-class modern SaaS product** (think Linear / Vercel / Stripe Dashboard / Attio quality):
crisp typography, a disciplined design system, generous but efficient spacing, purposeful colour, calm surfaces,
smooth micro-interactions, excellent phone ergonomics, and **zero functional regressions**.

This is a **visual & UX-structure transformation only**:

- **No backend changes. No API changes. No migration changes. No business-rule changes.**
- Do not change what any screen *does*: same data, same commands, same permissions, same validations, same
  routes (`#/…` hash routes stay identical), same workflow.
- You **may** change layout, hierarchy, grouping, component choice, colour, typography, spacing, motion, and
  how actions are presented (e.g. grouping 14 header buttons into a primary action + overflow menu), as long as
  every action stays reachable and keeps its accessible name.

The end state must be a **fully working, error-free portal**, proven by the test gates in §9.

---

## 1. Non-negotiable guardrails (read before touching anything)

These come from `CLAUDE.md` plus what the repo's tests pin. Violating any of them is a failed phase.

1. **CLAUDE.md rules still apply**, especially:
   - (e) Business values (labels, options, menu entries, role names, templates, branding text/logo URL) come from
     DB config / API. **Never hard-code business labels in React.** Visual tokens (colours, radii, shadows) are
     fine in code; *business* strings are not.
   - (h) Every screen has loading / empty / error (retry + request id) / success states; works at **360 px** with
     no horizontal scroll (except opt-in wide reports); touch targets **≥ 44 px**; desktop layouts at ≥ 1024 px.
   - (j) No placeholder buttons, no dead links, no mock data in production paths, no swallowed errors.
   - (i) Nothing secret in the frontend; `scripts/check-secrets.ps1` must keep passing.
2. **Test hooks are a contract. Preserve every one of them:**
   - All `data-testid` values, all element `id`s (e.g. `#login-email`, `#login-password`, `#user-search`,
     `#form-select`, `#field-*`, `#role-*`, `#new-password`, `#confirm-password`).
   - All accessible names: button labels, link names, heading text, `aria-label`s, tab names, dialog titles.
     Visible copy may be *restyled* (case via CSS is OK only if the accessible name is unchanged — prefer not to).
   - Roles: `role="tab"/"tablist"/"dialog"/"alertdialog"/"status"/"alert"/"combobox"/"listbox"/"option"`.
   - Heading **levels**: 9 specs pin `getByRole('heading', { level })`. Before changing any h1/h2/h3 level run
     `grep -rn "level" frontend/tests` and keep pinned ones (or update the test in the same commit *only* if the
     change is a genuine improvement and the test intent is preserved).
   - CSS class hooks used by tests — keep them emitted on the same elements (restyle freely):
     `btn`, `btn--{primary|secondary|danger|ghost|outline|link}`, `btn--{sm|md|lg}`, `badge--*`,
     `dataview__table`, `dataview__card`, `dataview__totals`, `dataview__totals-card`, `dataview__link`,
     `dash-card`, `dash-skeleton`, `dash-editor__list`, `mywork-group`, `report-tile`, `report-viewer__meta`,
     `report-print*`, `report-link`, `report-card`, `column-chooser`, `saas-profile-pill`, `rms-pwd-toggle`,
     `mobile-bottom-bar`, `mobile-bottom-bar__item`, `dynamic-form`, `mobile-preview-frame`, `gate-summary__row`,
     `category-option`, `upload-item__meta`, `thumb`, `replacement-slip-sheet`, `tag-sheet*`, `print-note*`,
     `no-print`, `data-rms-overlay` (attribute on every overlay root).
   - Literal copy pinned by `tests/e2e/workflow_designer.spec.ts` (e.g. "Stage 1: Gate & Unboxing",
     "Read-Only System Security", "SAMPLE PREVIEW (NO DATA PERSISTED)", "PUBLISHED", "DRAFT",
     "Workflow Designer: RMS Standard") and `form_builder.spec.ts` ("Form Builder & Version Manager",
     "Option Sets & Dropdown Catalogue", "Live Form Preview", "Live Preview", "Desktop Full", "Mobile (360px)").
   - Rule: **before editing a screen, grep `frontend/tests` for its testids, ids, texts and classes** and keep
     them working. If you rename/move a hook you must update tests in the same commit and say so in the report.
3. **Printing must keep working** (GS tag, Transfer Note, Replacement Slip, Credit Note, Store Issue,
   Department Issue Note, Closure Certificate, Report print, E-com Action Sheet). Server-PDF flows
   (`window.open` then PDF URL in ac-entry / dispatch slips / final-actions) must not change behaviour.
4. **Stay on Tailwind 3.4** (no v4 migration). Keep `corePlugins.preflight: false` (turning preflight on would
   restyle every screen at once); consolidate the existing mini-preflight instead.
5. **Small, reviewable commits.** One commit per sub-step (`ui(Pn): …`). Never mix a visual refactor with a
   behaviour change. If a screen has a real functional bug, log it in the report (and fix it in its own commit
   with a test only if trivial and clearly a bug).
6. **Do not break the API type contract** (`src/features/*/api.ts`, `types.ts`) — leave them alone.

---

## 2. What the inspection found (baseline, 2026-12-04)

Facts measured on `main` @ `da33550`. Use them as the "before" picture and as the hit-list.

### 2.1 Scale
- ~57 top-level hash routes (`STATIC_TABS` in `src/app/App.tsx`) plus sub-routes (`/gs/:id`, `/gs/:id/tag`, …)
  and **9 print pages**. ~180 feature `.tsx` files. `App.tsx` is 2,450 lines (shell + route switch).
- Shared kit: `src/components/ui/*` (Button, Badge, Modal, Drawer, ConfirmDialog, Toast, StateViews, Input,
  Select, Textarea, Checkbox, RadioGroup, MultiSelect, AsyncCombobox, FileUpload, QtyStepper, useOverlay) and
  `src/components/erp/*` (PageHeader, DataView, DynamicForm, FilterBar).

### 2.2 The core problem: five styling dialects at once
1. **BEM classes in `styles/index.css`** (4,304 lines) — itself three stacked generations: legacy → dark "SaaS"
   shell (~L2960) → "RMS THEME 2026" overrides (~L3798). `.card`, `.banner`, `.tabs__tab`, `.modal-*`,
   `.journey-step` are each defined 2–3 times. Its first `:root` sets `font-family: system-ui`, overriding the
   token font until the later theme block re-sets it.
2. **Inline `style={{}}`** — **2,042 inline style objects** across features, mostly with hard-coded slate/brand
   hex (`#64748b #e2e8f0 #cbd5e1 #2a47f0 #dc2626 #d97706 #16a34a #ffffff`) and legacy `var(--color-*)`.
3. **Raw Tailwind palette** — ~2,000 `bg-/text-/border-{slate|rose|emerald|amber|violet…}-NNN` usages instead
   of semantic tokens. `blue` and `indigo` are remapped to the brand scale in `tailwind.config.ts`.
4. **shadcn-style class names that compile to nothing** (no such theme keys): `text-muted-foreground`,
   `bg-muted`, `bg-card`, `bg-destructive`, `hover:bg-accent/40`, `text-foreground` (as used), plus
   Tailwind-4-only `shadow-xs` and invalid `pl-12.5`. **Silent visual bugs today** in:
   `container-audit/{AuditBanner,ComplianceCalendar,DailyAuditPage}.tsx` (missed-day colours never render),
   `credit-notes/RmCnDecisionPage.tsx`, `dispatch/{DispatchModal,DispatchQueuePage}.tsx`,
   `rm-actions/ResolutionBoardPage.tsx`, `store-issue/{StoreIssuePage,StoreIssuePrintPage}.tsx`,
   `components/ui/StateViews.tsx`.
5. **Feature CSS files with private palettes**: `auth/login.css` (586 lines, duplicated selector blocks, own
   brand hexes), `users/users.css` (358), `goods-slips/gateForm.css` (218, also imported by e-com),
   `intermediate-stores/intermediate-stores.css` (168).

`Button` and `Badge` style the same element twice (Tailwind utilities **and** `.btn--*` / `.badge--*` rules
in index.css). `tokens.css` and `index.css` both define `--color-*` and `--chart-*`.

### 2.3 Component duplication / bypassing the kit
- **Modals:** shared `Modal` used in ~40 files, but **≥ 9 hand-rolled overlays**: `inspection/NotAllowedModal`,
  InspectionLineCard reopen dialog, `department-routing/{DepartmentReceiveModal,RmRoutingPlanModal}`,
  RmSegregationPage override modal, `dispatch/DispatchModal` (no `role="dialog"`),
  AccountsCreditNoteQueuePage "Draft CN", CreditNoteWorkspacePage "Rate Verification" + "Cancel CN".
- **Native dialogs:** `window.confirm` ×7 (DashboardLayoutEditor ×2, NotificationAdminPage, CreditNoteWorkspace,
  UnboxingPage, PermissionMatrixView ×2), `confirm()` in ItemizationPage, `alert()` ×6 (FormBuilder ×2,
  CreditNoteWorkspace ×3, GoodsSlipDetailPage), `window.prompt` ×1 (BatteryStockPage rejection reason).
  The shared `ConfirmDialog` is used **nowhere**.
- **Toasts:** shared toast used only by `StoreAnalysisGsPage`; everything else uses ad-hoc green boxes.
- **Tabs — five implementations:** `.tabs`+`role=tab`; `.gate-return-type`; Tailwind `role=tab`; Button
  "pills"; inline-styled raw buttons with **no ARIA** (CN queue, BatteryStock, Settings, Workflow, NumberSeries,
  Dismantling).
- **Qty steppers — three:** `ui/QtyStepper`, a local one in `itemization/LineParts.tsx`, inline ones in
  `RmSegregationPage` and `servicing/ReceiveBatchPage`.
- **Sticky action bars — three**, with different hard-coded offsets above the phone bottom bar
  (`.sticky-submit`; `sticky bottom-0 bg-white/95`; `bottom-[4.5rem]` vs `max-[640px]:bottom-[64px]`).
- **Page headers:** `PageHeader` used by ~8 screens; the rest hand-roll `.page__title`, `.masters__title`,
  `.notif-head`, inline h1/h2. h1 vs h2 inconsistent (Reports, Config pages use h2).
- **Status pills:** `Badge`, `StatusChip`, `.dash-chip`, raw `badge badge--success` strings, inline spans.
- Duplicate pickers (`DistributorPicker` ≈ `GatePickers`), duplicate doc editors (`GateDocsV4Editor` ≈
  `GateDocumentsEditor`), duplicate pendency row card (`PendencyRegisterPage` ≈ `PendencyTab`).
- Dead code: `features/views/SavedViewSelector.tsx` (imported nowhere) — leave it, or delete in its own commit.

### 2.4 Tables on phones
- `DataView` (table ≥ 768 px, cards below) is used by only ~12 screens. **31 files render raw `<table>`**.
- No phone layout at all (and sometimes not even `overflow-x`): CN queue, **CN workspace (fixed `1fr 1.5fr`
  split, breaks at 360 px)**, dispatch, store-issue, audit explorer (7 cols), FormBuilder (8 cols), OptionSets
  (8 cols), ConfigHistory, DepartmentReconciliationPanel (8 cols), DepartmentLegsTimeline (6 cols),
  GsActivityTab diff table, BatteryStock (fixed `1fr 1fr 1fr`), SystemGuardsViewer (`minmax(360px)` overflows
  at 360 px), WorkflowDesigner diagram (`minWidth: 900px`).

### 2.5 Visual-debt hotspots (worst first)
| # | File(s) | Why |
|---|---|---|
| 1 | `credit-notes/CreditNoteWorkspacePage.tsx` (1,885 L) | 172 inline styles, non-responsive split, 2 hand modals, `alert`/`confirm` |
| 2 | `inventory/batteries/BatteryStockPage.tsx` | 124 inline styles, ARIA-less tabs, fixed 3-col grid, `window.prompt` |
| 3 | `servicing/ReceiveBatchPage.tsx`, `AllotBatchPage`, `TechnicianBoardPage` | ~180 inline styles, hand steppers, hand empty state |
| 4 | `config/*` (Settings, Workflow, FormBuilder, NumberSeries, PrintTemplates, OptionSets, History, Guards) | 50–95 hex each, zero ui components, hand toggles/tabs, fixed 2-col grids |
| 5 | `credit-notes/AccountsCreditNoteQueuePage.tsx` | 85 inline styles, hand tabs/pills, fixed modal, tables w/o phone layout |
| 6 | `rm-actions/RmSegregationPage.tsx`, `ReplacementSlipPrintPage.tsx` | hand modal/drawer/sticky bar/steppers; 4th print-styling approach |
| 7 | `inspection/*` | entire folder inline hex, raw number inputs, custom dialogs |
| 8 | `rm-review/RmReviewPage.tsx` | 62 inline styles, no testids/ARIA |
| 9 | `department-routing/{DepartmentIssue,DepartmentReceivingQueue,RmRoutingQueue}Page`, the two big modals | no PageHeader/Button/StateViews, hand modals |
| 10 | `admin/audit/AuditExplorerPage.tsx`, `search/{SearchPage,GlobalSearchBar}.tsx`, `users/UserActivityPage.tsx` | 40–60 inline styles; search dropdown hard-codes a dark theme; JS hover styling |
| 11 | `goods-slips/GoodsSlipDetailPage.tsx` | ~14 header buttons in 6 variants, hand tabs, `alert()` |
| 12 | `auth/login.css` | separate design language, duplicated blocks |

### 2.6 Existing test assets to build on
- `tests/e2e/visual_tour.spec.ts` — real-stack tour (5 roles, 360/1280 px, console-error & overflow checks,
  screenshots to `test-results/tour`). Covers only ~12 paths.
- `tests/e2e/responsive_a11y_audit.spec.ts` — axe + overflow + bottom-bar checks on ~20 routes (mocked API).
  **It is partly broken/stale:** its tap-target check targets `button.btn-primary, button.btn-secondary`
  (classes `Button` never emits → effectively checks only the bottom bar), and it uses
  `getByLabel('Email Address')` while the label is "Email". Fix both in Phase 0.
- `tests/e2e/modal_centering.spec.ts`, `tests/unit/*` (42 files), 49 e2e specs across 6 Playwright projects.
- **No pixel-diff visual regression exists.**

---

## 3. Design direction

### 3.1 Personality
"**Calm, confident, operational.**" A tool warehouse staff use all day on phones and accountants use on wide
monitors. Premium through restraint: neutral canvas, one strong brand colour, colour used to **mean**
something (status, module, urgency), crisp type with tabular numbers, consistent 4-px rhythm, soft layered
shadows, 150–200 ms motion. No gratuitous gradients on every button; gradients reserved for brand moments
(sign-in hero, sidebar brand mark, KPI accent strip).

### 3.2 Typography
- **UI / body:** `Inter Variable` (self-hosted via `@fontsource-variable/inter`), with
  `font-feature-settings: "cv11", "ss01", "ss03"` and `font-variant-numeric: tabular-nums` on numbers, tables,
  KPIs, quantities, money.
- **Display (page titles, KPI values, auth hero):** `Plus Jakarta Sans` (keep for brand continuity;
  self-host via `@fontsource-variable/plus-jakarta-sans`).
- **Mono (GS / CN / slip numbers, request ids, codes):** `JetBrains Mono` (self-host via
  `@fontsource-variable/jetbrains-mono`).
- Remove the Google Fonts `<link>`s from `index.html` (self-hosting = no external CDN dependency, no FOUT
  flash, works on restricted networks). Preload the Inter woff2.
- **Type scale** (rem, line-height): `display 2.25/1.15 -0.025em` · `h1 1.625/1.2 -0.02em` (phones 1.375) ·
  `h2 1.25/1.3 -0.015em` · `h3 1.0625/1.4` · `body 0.9375/1.55` · `sm 0.8125/1.5` · `xs 0.75/1.4` ·
  `overline 0.6875/1.2 +0.08em uppercase 600`. Minimum on-screen text **12 px** (no more `text-[9px]/[10px]` on
  screens; print may use 9–10 pt).

### 3.3 Colour system (one source of truth: `src/styles/tokens.css`)
Define everything as HSL channels so Tailwind's `<alpha-value>` works; expose through `tailwind.config.ts`.

- **Neutrals ("ink"):** a slate-blue neutral scale `ink-0 … ink-950` (canvas `ink-25 ≈ #f7f8fb`, surface white,
  raised `ink-50`, border `ink-150`, strong border `ink-250`, muted text `ink-500`, body `ink-800`,
  headings `ink-950 ≈ #0b1230`).
- **Brand:** keep the royal-blue scale (`brand-50 … brand-950`, primary `#2a47f0`) — it's established and
  recognisable. Hicks red (`#e2231a`) **only** as a brand accent (logo, 2 px top rule, sign-in), never for
  errors.
- **Semantic (status) tones**, each with `solid / soft-bg / border / fg` + dark-ready values:
  `success` (emerald), `warning` (amber), `danger` (rose), `info` (sky), `pending` (violet — existing
  `--status-bp`), `neutral` (ink). Contrast: fg on soft-bg ≥ 4.5:1 (fix e.g. `text-amber-500` heading in
  `AuditBanner`).
- **Module accent hues** (the "different colours for different elements" — purely visual, keyed by route
  group, used for the nav icon chip, page-header icon tile, card top-accent, and charts of that module):

  | Module group | Routes (examples) | Accent |
  |---|---|---|
  | Inward / Gate | `gs`, `gs-new` | sky |
  | Unboxing & Itemisation | `approvals`, unboxing, itemization | violet |
  | Inspection & Analysis | inspection, `store-analysis`, `container-audit` | amber |
  | Store & Routing | `store-routing`, `store-receiving`, `department-*`, `intermediate-stores`, `transfer-slips`, `custody` | teal |
  | Approvals | `management-approval`, rm review / rm actions, `pendencies` | indigo |
  | Commercial | `credit-notes`, `accounts`, `accounts-entry`, `dispatch-slips` | emerald |
  | Outward | `dispatch`, `store-issues`, final actions | orange |
  | E-commerce | `ecom-*` | fuchsia |
  | Inventory & Service | `inventory`, `batteries`, `servicing`, `dismantling`, `scrap` | cyan |
  | Insight | `dashboard`, `reports`, `search`, `notifications` | brand blue |
  | Administration | all `ADMIN_TABS` | ink/slate |

  Implement as `data-module="…"` on the page root that sets `--module-accent` / `--module-accent-soft`
  (in CSS, not per component). The mapping lives in one file (`src/app/modules.ts`) keyed by **route id**,
  not by DB labels.
- **Data-viz palette:** keep the validated categorical `--chart-1…n` order (dataviz P4-01), defined **once**;
  add a sequential (brand) and a diverging (rose↔emerald) ramp. Charts use tokens only.
- **Ban list after migration:** raw hex in `.tsx`, `style={{ color|background|border… }}`, raw Tailwind palette
  classes (`slate-*`, `rose-*`, `emerald-*` …) in feature code. Add an ESLint rule (custom
  `no-restricted-syntax` / regex on className strings, or a small script `scripts/check-design-tokens.mjs`) and
  run it in `pnpm lint` from the phase where each folder is migrated (allow-list not-yet-migrated folders and
  shrink it every wave until empty).

### 3.4 Shape, depth, motion
- Radii: `xs 6` (chips) · `sm 8` (inputs, small buttons) · `md 10` (buttons) · `lg 14` (cards) · `xl 20`
  (modals, sheets) · `full`.
- Shadows (cool, layered, low-opacity): `xs` hairline, `sm` card, `md` raised/hover, `lg` popover,
  `xl` dialog; plus `ring-focus` = `0 0 0 3px hsl(brand-500 / .28)`.
- Spacing: 4-px grid; page gutters 16 (phone) / 24 (tablet) / 32 (desktop); card padding 16 / 20 / 24;
  section gap 24–32.
- Motion: 150 ms ease-out for hover/press, 200 ms `cubic-bezier(.16,1,.3,1)` for overlays (fade + 8 px rise;
  sheets slide), skeleton shimmer; honour `prefers-reduced-motion` everywhere. No layout-shifting animations.
- Dark mode: make the token architecture dark-ready (`.dark` overrides for every token) but **do not ship a dark
  toggle** unless Phase 9 (optional) is approved.

---

## 4. Target architecture

### 4.1 CSS files (replace the 4,304-line monolith progressively)
```
src/styles/
  tokens.css        // ONLY source of design tokens (light + .dark), fonts @font-face/imports
  base.css          // consolidated mini-preflight, element defaults, focus-visible, selection, scrollbars
  components.css    // @layer components: btn, badge, card, field, tabs, table, kv, banner… (the class hooks)
  legacy.css        // the old index.css selectors still in use, re-pointed at tokens; shrinks each wave
  print.css         // ONE print system (A4 @page, .print-doc*, .print-note*, .tag-sheet*, report-print*)
  tailwind.css      // @tailwind components; @tailwind utilities;
```
- `main.tsx` import order: tokens → base → tailwind → components → legacy → print.
- Move feature CSS (`login.css`, `users.css`, `gateForm.css`, `intermediate-stores.css`) into tokens-based
  styles; delete each file once its screen is migrated.
- Track the `legacy.css` line count in every completion report; target **0** (or only print/test-hook rules) at
  the end.

### 4.2 Tailwind config
- Map theme to tokens only: `colors.{canvas,surface,raised,sunken,border,ink,brand,success,warning,danger,info,
  pending,module}`, `fontFamily.{sans,display,mono}`, `fontSize` scale above, `borderRadius`, `boxShadow`,
  `keyframes/animation` (fade-up, scale-in, slide-in-right/bottom, shimmer).
- **Fix the silent bugs** either by migrating those files to real tokens (preferred) or, during transition,
  by adding aliases `muted`, `muted-foreground`, `card`, `accent`, `destructive`, `foreground` so nothing
  compiles to nothing. Add `shadow-xs`. Remove `pl-12.5`.
- Keep `blue`/`indigo` → brand aliases until the last wave, then remove them (forces token usage).

### 4.3 Component kit (build in `src/components/ui` + `src/components/erp`; add a dev-only gallery)
Upgrade / create, each with unit tests (Vitest + Testing Library) and a11y (role, focus, keyboard):

| Component | Notes |
|---|---|
| `Button`, `IconButton` | **single** style source (keep emitting `btn btn--{variant} btn--{size}` classes). Variants: primary (solid brand, subtle inner highlight — no purple gradient), secondary (soft brand), outline, ghost, danger, danger-soft, link. Sizes sm/md/lg; **all ≥ 44 px tap height on touch** (`@media (pointer:coarse)`), sm may be 36 px on fine pointers. Loading spinner, left/right icon slots. |
| `Badge` / `StatusBadge` | tones from §3.3 + `dot`; `StatusBadge` takes a **status code** and maps to tone via one table (`src/lib/statusTone.ts`); label text still comes from API/data. Replaces `StatusChip`, `.dash-chip`, raw pills. |
| `Card`, `CardHeader`, `CardSection`, `CardFooter` | optional module accent top-border, `interactive` variant (hover lift) for clickable cards. |
| `PageHeader` (upgrade) | breadcrumb/back slot, module icon tile, title (h1), subtitle/meta row (status badge, mono doc number with copy), primary action + secondary actions + overflow `ActionMenu`. Sticky-compact on scroll for record pages. |
| `Tabs` | ONE implementation (`role=tablist/tab/tabpanel`, roving tabindex, arrow keys, underline indicator, scrollable on phones, optional counts). `SegmentedControl` for 2–4 filter options. |
| `Modal`, `ConfirmDialog`, `PromptDialog` | keep `Modal` API & `data-rms-overlay`; phones get a **bottom sheet** presentation (≤ 640 px), desktop centred. `ConfirmDialog` (`role=alertdialog`, danger tone) and `PromptDialog` (required textarea) replace **every** `window.confirm/alert/prompt`; add a `useConfirm()` promise hook so call sites stay small. |
| `Drawer` / `Sheet` | right drawer on desktop, bottom sheet on phones. |
| `Toast` | top-right desktop / top-centre phones (stays clear of the bottom bar); success/error/warning/info/loading; use it for every "saved / created / sent" success that currently renders a green box *(keep inline confirmations that tests assert on — add the toast in addition)*. |
| `ActionMenu` (dropdown) | for overflow actions. Use `@radix-ui/react-dropdown-menu` (+ `react-tooltip`, `react-popover`) for robust a11y — acceptable new deps. |
| `Tooltip` | Radix; for icon-only buttons (still keep `aria-label`). |
| `DataTable` (evolve `DataView`) | keep `DataView` API + classes; add: sticky header, zebra-free row hover, density toggle (comfortable/compact, persisted in localStorage), column alignment & tabular nums, optional row selection, toolbar slot (search, filters, column chooser, export), skeleton rows, pagination with "x–y of z". Phones → cards (existing `renderCard`). **Migrate every raw `<table>` used for data lists to it**; tables that are genuinely documents (print, diffs) use `<Table>` primitive inside an `overflow-x` wrapper with a "scroll for more →" affordance. |
| `FilterBar` (upgrade) | inline on desktop, `Filters (n)` sheet on phones; active-filter chips with clear. |
| `StatTile` / `KpiCard` | value (display font, tabular), label, delta/hint, tone, optional sparkline; clickable variant. |
| `Stepper` | horizontal on desktop, compact "Step 2 of 5" + progress on phones — for Gate entry, Unboxing, Itemisation, Store analysis, Receive batch, CN workspace. |
| `Timeline` | for activity/history/revisions/legs (GsActivityTab, RM review history, DepartmentLegsTimeline, StockCard movements, E-com history). |
| `KeyValueGrid` | replaces `.kv`, `dl` grids; responsive 1/2/3/4 cols; copyable mono values. |
| `Callout` | replaces `.banner*` and ad-hoc amber/sky/emerald boxes (tones + icon + title + actions). |
| `StickyActionBar` | ONE component; uses `--bottom-bar-h` CSS var (0 on desktop, bar height on phones) + safe-area inset. Replaces `.sticky-submit` and the three ad-hoc bars. |
| `QtyStepper` | single implementation (56 px variant for warehouse screens); replace the local copies. |
| `Field` | label, required star (`aria-label="required"`), hint, error, counter; wraps Input/Select/Textarea/Combobox. Inputs 44 px, 10 px radius, clear focus ring. |
| `EmptyState`, `ErrorState`, `LoadingState`, `Skeleton` | fix broken classes; tasteful inline SVG illustrations (no external assets), module-accented. |
| `Avatar`, `Kbd`, `CopyButton`, `MonoId`, `Progress`, `Meter`, `Calendar` (for ComplianceCalendar), `FileDrop`, `MediaThumb` | as needed. |

- **Dev-only component gallery** at `#/__ui` rendered only when `import.meta.env.DEV` (not in nav, not in prod
  bundle via dynamic import guarded by `DEV`). It is the review surface for every primitive in every state and
  hosts deterministic **pixel-diff** tests (§9).

### 4.4 App shell
- Split `App.tsx`: `app/Shell.tsx` (layout), `app/Sidebar.tsx`, `app/Topbar.tsx`, `app/routes.tsx` (route
  switch), `app/modules.ts` (module accent map). Behaviour identical (same hash routes, same `RequireAuth`,
  same must-change-password gate, same journey fetch & counts, same permission checks).
- **Sidebar (desktop ≥ 1024):** refined dark-ink panel (keep brand), 264 px; collapsible to a 72 px icon rail
  (persisted); sections "My Work" / "My Journey" (from API, with count pills) / "Tools" / "Administration"
  (collapsed accordion, as today); active item = soft brand pill + left accent bar; module-colour icon chips;
  tooltips in rail mode; user card at the bottom (avatar, name, role, sign-out) **while keeping the
  `.saas-profile-pill` element and "Sign out" button reachable** (tests use them).
- **Topbar:** 60 px, translucent white + blur; left: menu (phones/tablet), breadcrumb of current page; centre:
  search field that opens a **Command palette** (`Ctrl/⌘ K`) — wraps the existing GlobalSearch API results +
  navigation to the user's journey/tool entries + QR scan action; right: notification bell (popover restyled),
  avatar menu. Restyle `GlobalSearchBar` to tokens (it hard-codes a dark theme today). Every palette entry must
  be functional (rule j).
- **Phone (< 640):** topbar 56 px (menu, logo mark, search icon, bell, avatar); bottom bar restyled (frosted
  light or ink — pick one and be consistent), 4–5 items, active pill, safe-area padding; sets
  `--bottom-bar-h`. Off-canvas sidebar as a sheet with backdrop.
- **Content frame:** max widths by archetype (`narrow 720`, `default 1200`, `wide 1440`, `full`), page gutters
  per §3.4, `data-module` on the page root.

---

## 5. Screen archetypes (different layouts for different screens)

Every screen is assigned exactly one archetype. Build each archetype as a small layout component/template in
Phase 4, then migrate screens onto it.

| Archetype | Layout | Screens |
|---|---|---|
| **A. Home / Today** | Greeting + date, KPI strip, "Next up" journey steps as large tappable cards with counts, grouped task lists with urgency colour (overdue/due-soon). | `mywork` (MyWorkView + JourneyHome) |
| **B. Dashboard (bento)** | Asymmetric bento grid of widgets (S/M/L from config), KPI tiles with accent strip, charts with Chart/Table toggle, "Updated hh:mm" in card footers, skeletons. Keep phone reorder logic (`layout.ts`). | `dashboard`, `dashboard-config` preview |
| **C. Queue / Inbox** | PageHeader + SegmentedControl filters + search; list of **rich row-cards** (doc no in mono, party, counts, age/SLA chip, status badge, chevron) — card on phones, dense table on desktop where there are > 4 data columns. Empty state with module illustration. | store-analysis, store-routing, store-receiving, management-approval, department-receiving, department-issue, rm-routing, accounts-entry queue, CN accounts queue, ecom tickets/portal-check/store-receipts/action-sheets, approvals, pendencies, dispatch, store-issues, technician board (kanban-ish columns on desktop) |
| **D. Register / Data table** | Toolbar (search, FilterBar, saved filters, column chooser, density, export) + DataTable with sticky header, totals footer, pagination. | `gs` list, reports viewer, inventory panels, audit explorer, notifications centre, users list, ecom-returns list, scrap register, transfers, config history, options |
| **E. Record hub** | Sticky compact header (doc no, status, party, key dates, primary next-step action + `ActionMenu` for the rest), horizontal tabs (Overview / Items / Inspection / Pendency / Closure / Activity), Overview = two-column (main: KeyValueGrid cards, items summary; right rail ≥ 1280: status timeline, documents/media, approval stamp). | `gs/:id` (GoodsSlipDetailPage — replace the 14-button bar), ecom return detail, transfer detail, transfer-slip detail |
| **F. Guided workspace (wizard)** | Stepper at top, one focused task per section, item cards with large 56 px steppers / choice cards, a context side panel on desktop (documents, evidence — reuse `.doc-panel` behaviour) that becomes a bottom sheet on phones, **one** StickyActionBar with progress summary + Back/Next/Submit. | `gs-new` (gate entry), unboxing, itemization, inspection, store-analysis GS, management-approval GS, store-routing GS, RM review, RM segregation, final-actions, accounts-entry, CN workspace, CN decision, receive batch, allot batch, recovery, ecom gate entry, ecom unboxing, handover |
| **G. Settings / Admin console** | Two-pane: left section nav (or tabs on phones), right content in stacked "setting cards" (title, description, control, Save bar appears when dirty — replaces `window.confirm` "discard?" with ConfirmDialog). Builders (Form, Workflow) get a canvas + inspector layout; on phones show a read-only stacked view plus a note that editing is best on desktop **only if** editing genuinely can't fit — prefer making it fit. | users (+UserDrawer), permissions, forms, workflow, masters, options, field-profiles, numbering, settings, templates, history, guards (read-only card grid that fits 360 px), role-journeys, intermediate-stores, notification-admin, report-columns, notification-preferences |
| **H. Document / Print** | On screen: centred paper sheet on a neutral canvas with a floating toolbar (Back, Print/PDF). In print: pure A4 via `print.css` — `@page { size: A4; margin: 12mm }`, `thead { display: table-header-group }`, `tr, .print-avoid-break { break-inside: avoid }`, `print-color-adjust: exact`, black-on-white, 9–10 pt tables, logo + doc number header, signature blocks, watermark kept. | GS tag, Transfer note, Replacement slip, Credit note, Store issue, DIN, Closure certificate, Report print, E-com action sheet |
| **I. Auth** | Split screen: brand hero (gradient mesh in brand blues + subtle Hicks-red accent, product name and value bullets — **text from existing settings/copy, not new business claims**) and a crisp sign-in card; phones = card only with logo. Same for change-password and loading/"Welcome back" states. | login, change-password |
| **J. Search** | Command palette + full results page with grouped results, direct-match hero card, filter chips (token-styled, no JS hover). | `search`, GlobalSearchBar, QrScanModal |

---

## 6. Execution plan (phases)

> Each phase: (1) read the files you'll touch and grep tests for their hooks; (2) implement in small commits;
> (3) run the phase gate (§9.2); (4) update `docs/PROGRESS.md` (new section "UI transformation (DEC-79)");
> (5) completion report. Stop after the phase.

### Phase 0 — Safety net & baseline (no visual changes)
1. Add `DEC-79: Portal visual transformation / design system` to `docs/DECISIONS.md` (scope: visual only;
   tokens; fonts self-hosted; module accent map is visual, keyed by route id; dark mode deferred; Radix deps).
2. **Route & role matrix:** create `tests/e2e/support/routes.ts` listing every route (all `STATIC_TABS`,
   key sub-routes incl. a real `gs/:id`, `gs/:id/tag`, every print page) with the local UAT user that can open
   it (use `tests/e2e/support/stack.ts` USERS; add users as needed from `RMS_USER_CREDENTIALS.txt`).
3. **Full visual tour:** extend `visual_tour.spec.ts` (or add `visual_tour_full.spec.ts`) to visit **every
   route** at **360×780, 768×1024, 1280×900, 1536×960**, asserting: no console errors, no 4xx/5xx except
   expected 403s for permission probes, no horizontal overflow, an `h1` (or pinned heading) visible, not stuck on
   "Loading…". Save screenshots to `test-results/tour/<phase>/<route>-<width>.png`.
4. Capture the **BEFORE** set: `test-results/tour/baseline/`. Copy it to `docs/ui-baseline/` **only as a
   zipped artifact outside git** (do not commit hundreds of PNGs) — store under the scratch/test-results dir and
   reference the path in the report.
5. **Print checks:** a spec that opens each print page, `page.emulateMedia({ media: 'print' })`, screenshots,
   and `page.pdf()` (Chromium) to `test-results/print/<phase>/`; assert the toolbar is hidden in print and the
   doc title/number is present.
6. Fix `responsive_a11y_audit.spec.ts`: tap-target selector → `button.btn, a.btn, [role=tab],
   .mobile-bottom-bar__item` (fine-pointer exemptions documented), login label → `Email`. Record any failures it
   now reveals as the baseline bug list (do not fix yet unless trivial).
7. Add `scripts/check-design-tokens.mjs` (report-only for now): counts per folder of inline style objects, hex
   literals in `.tsx`, raw palette classes, undefined theme classes. Print the table in the report — this is the
   burn-down metric for every later phase.
8. Gate: everything green as it is today (or pre-existing failures listed with output).

### Phase 1 — Foundations (tokens, fonts, Tailwind, CSS split)
- Self-host fonts; new `tokens.css` (light + dark-ready); Tailwind theme mapped to tokens; transitional aliases
  so undefined classes resolve; fix `StateViews` classes.
- Split `index.css` into `base/components/legacy/print.css`; delete duplicated blocks (`.card`, `.banner`,
  `.tabs__tab`, `.modal-*`, `.journey-step`, duplicate `:root`), re-point legacy hex at tokens.
- Expected visual delta: subtle (font + palette harmonisation) — every screen must still look correct.
- Gate + before/after screenshot comparison of all routes (report notable diffs).

### Phase 2 — Component kit + gallery
- Build/upgrade everything in §4.3 with unit tests; `#/__ui` gallery; pixel-diff snapshots of the gallery
  (`toHaveScreenshot`, Chromium only, deterministic fonts, animations disabled).
- `useConfirm` / `PromptDialog`; replace **all** native `confirm/alert/prompt` (list in §2.3) in this phase
  (they're behavioural UI, small, high-value). Update any test that relied on `page.on('dialog')`.

### Phase 3 — Shell + Auth
- Split `App.tsx` (pure refactor commit first, zero visual change, tests green), then restyle shell: sidebar,
  rail mode, topbar, breadcrumb, command palette, bell popover, avatar menu, phone bottom bar,
  `--bottom-bar-h`, page frame + `data-module`.
- Auth screens (archetype I): migrate `login.css` to tokens/components, keep ids/labels/`.rms-pwd-toggle`
  (add the toggle to change-password too).

### Phase 4 — Archetype templates
- Implement layout templates for archetypes A–J (`src/components/erp/layouts/*`) and convert **one reference
  screen per archetype** end-to-end (MyWork, Dashboard, StoreAnalysisQueue, GS list, GS detail, StoreAnalysisGs,
  SystemSettings, TransferNotePrint, Login, Search). Review screenshots at all widths before continuing.

### Phase 5 — Screen migration waves
Migrate every screen to its archetype + kit; remove inline styles / hex / raw palette; replace hand-rolled
modals, tabs, steppers, sticky bars, empty states; tables → DataTable (or documented scroll table).
After each wave: shrink the lint allow-list so migrated folders are enforced.

| Wave | Folders |
|---|---|
| 5.1 Daily ops core | `mywork`, `journey`, `dashboard`, `goods-slips` (list, detail, new, activity, pickers & doc editors — merge the duplicates), `notifications`, `search` |
| 5.2 GS processing | `unboxing`, `itemization` (drop local QtyStepper), `inspection` (whole folder; NotAllowedModal → Modal), `closure`, `pendency` (single row card) |
| 5.3 Store & approvals | `store-analysis`, `management-approval`, `department-routing` (both big modals → Modal/Sheet, queues → archetype C, reconciliation & legs tables → DataTable/Timeline), `rm-review`, `rm-actions` (segregation modal/drawer/bar → kit) |
| 5.4 Commercial | `credit-notes` (workspace: responsive split → stacked on < 1024, wizard sections, hand modals → Modal; queue: Tabs + DataTable), `accounts`, `ac-entry`, `final-actions`, `dispatch` (DispatchModal → Modal with `role=dialog`), `store-issue` |
| 5.5 Custody & transfers | `transfer-slips` (drop local `card`/`field` string constants), `custody`, `intermediate-stores` (drop its css) |
| 5.6 E-commerce | `ecommerce-returns` (drop dependency on `gateForm.css`) |
| 5.7 Inventory & service | `inventory`, `inventory/batteries` (ARIA tabs, responsive grid, PromptDialog), `servicing` (all three), `dismantling`, `container-audit` (real Calendar component with visible status colours + legend) |
| 5.8 Admin & config | `users` (drop users.css), `masters`, `config/*` (all eight managers + builders), `admin/*`, `reports`, `party-notifications` |

### Phase 6 — Print system
Migrate all 9 print pages to `print.css` (archetype H). Verify each with print emulation + `page.pdf()` and
compare to the baseline PDFs: same content, same fields, page breaks sane on a 40-line document, totals and
signatures on the last page, watermark present where it was.

### Phase 7 — Polish & micro-interactions
Skeletons everywhere data loads; optimistic hover/press states; focus-visible audit (keyboard walk through
login → GS create → CN workspace as the a11y spec does); empty-state illustrations; number formatting
(tabular, Indian grouping where already used); toasts for successes; scroll-into-view for first form error;
sticky headers; consistent icon sizes (16/18/20) and stroke (1.75).

### Phase 8 — Hardening & full regression (release gate)
Remove transitional aliases (`muted`, `blue/indigo → brand` …), delete `legacy.css` leftovers and feature css
files, flip `check-design-tokens` to **enforcing with an empty allow-list**, run the **complete** §9.3 gate,
produce the before/after gallery, update `docs/USER_GUIDE.md` screenshots references if any, final report.

### Phase 9 — (optional, only if the user approves) Dark mode
Tokens are already dark-ready; add a theme toggle in the avatar menu (persisted), fix chart/print exclusions,
re-run the full gate in both themes.

---

## 7. Screen-specific directives (must-dos found in inspection)

- **GoodsSlipDetailPage:** header shows the *one* next-step action for the current status as primary; the rest
  (Inspection, RM Review, RM Actions, Resolution Board, Replacement Slip, CN Decision, Final Actions, Handover,
  Plan Routing, Notify party, Print tag, Cancel GS) go into grouped `ActionMenu` sections ("Workflow",
  "Documents", "Danger zone") — **same labels, same permission conditions**, still reachable by
  `getByRole('button'|'menuitem', { name })`; check tests and update locators that used `button` if they become
  `menuitem` (prefer keeping the most-used ones as visible buttons on desktop). Replace `alert()`.
- **CreditNoteWorkspacePage:** must work at 360 px (stack panes, sticky totals summary), money columns tabular &
  right-aligned, GST breakdown in a KeyValueGrid card, replace 3× `alert()` + `confirm` + 2 hand modals.
- **NewGoodsSlipPage / EcommerceGateEntryPage:** Stepper + section cards over the existing `DynamicForm`;
  upload progress as a proper progress list; success screen = celebratory card with big mono GS number
  (`created-gs-no`) and the three actions.
- **UnboxingPage / ItemizationPage:** keep `.doc-panel` behaviour (side panel ≥ 1024, sheet below); carton
  picker as segmented chips; checklist as a progress checklist; category options as large choice cards.
- **Inspection:** condition-allocation inputs → QtyStepper fields in a responsive grid; reconciliation meter →
  `Meter` with clear "balanced / over / under" tones; HazardBanner → danger `Callout`.
- **Dashboard charts:** recharts styled via tokens (grid `ink-150`, axis `ink-500`, tooltip = popover style,
  rounded bar tops, module-accented series where single-series); keep the Chart/Table toggle names.
- **WorkflowDesigner:** keep all pinned copy; stage columns as clean kanban cards; diagram canvas scrolls inside
  its own container (page itself must not overflow at 360 px).
- **SystemGuardsViewer:** read-only, lock icon, "Enforced in database" badge; grid `minmax(min(100%,320px),1fr)`.
- **ComplianceCalendar:** real colours for completed / missed / pending days + legend (currently invisible).
- **AuditBanner:** fix contrast (amber-500 heading on light bg) via warning `Callout`.
- **GlobalSearchBar:** token-based light dropdown, keyboard nav preserved (`combobox/listbox/option`).
- **Report print / ReportViewer:** keep all classes the reports specs use.

---

## 8. Working rules for the executing session

- Inspect first (CLAUDE.md a): read each file fully before editing it; grep `frontend/tests` for its hooks.
- Never edit `src/lib/api/*`, feature `api.ts`/`types.ts`, backend, `supabase/`, or the workflow xlsx.
- Prefer composition over rewriting logic: move JSX into kit components; keep state/effects/handlers intact.
- When a screen file is > 800 lines, you may extract presentational sub-components into the same feature
  folder — pure moves, no logic edits, separate commit.
- No new runtime deps except: `@fontsource-variable/{inter,plus-jakarta-sans,jetbrains-mono}`,
  `@radix-ui/react-{dropdown-menu,tooltip,popover}` (and `tailwindcss-animate` if useful). Anything else → ask.
- If a design choice would change behaviour or a pinned test meaningfully, **stop and ask** instead of guessing.
- Commit messages end with the repo's attribution line convention.

### Local environment notes (this machine)
- `uv` is not on PATH: use `backend/.venv/Scripts/{pytest,ruff,mypy,uvicorn}.exe`.
- Start Docker Desktop before `supabase` commands. For a usable app/browser run use
  `scripts/reset-db.ps1 -SkipBackup` (sets the `rms_api` password, provisions UAT users).
  After any DB reset delete `%TEMP%\rms-e2e-sessions.json`.
- Ports 8000/5173 may be held by the user's own servers — run a second stack: uvicorn `--port 8001` with
  `CORS_ORIGINS=http://localhost:5174`, vite `--port 5174` with `VITE_API_BASE_URL=http://localhost:8001`,
  Playwright with `RMS_E2E_PORT=5174 RMS_E2E_API=http://localhost:8001`.
- Real-stack Playwright: `--workers=1` (parallel workers saturate one uvicorn → false "Loading…" failures).
  Set `RMS_DEMO_PASSWORD` to the UAT password from `RMS_USER_CREDENTIALS.txt`.
- Login form: `#login-email`, `#login-password`, button "Sign in" (exact).

---

## 9. Quality gates (the portal must be proven working, not assumed)

### 9.1 Per commit (fast)
`pnpm typecheck` · `pnpm lint` · `pnpm test` (Vitest) for touched areas.

### 9.2 Per phase / wave gate (all must pass; paste real output in the report)
1. `pnpm typecheck` · `pnpm lint` (incl. design-token check for migrated folders) · `pnpm format:check` ·
   `pnpm test` · `pnpm build` (no new warnings; report main bundle size vs baseline, must not grow > 15 %).
2. `scripts/check-secrets.ps1`.
3. Playwright (real stack, `--workers=1`, desktop-chrome + mobile-pixel-7 projects) for **the specs touching
   the migrated folders** + `smoke`, `login_all_users`, `modal_centering`, `responsive_a11y_audit`.
4. **Full visual tour** (Phase 0 spec) for the migrated routes at 360/768/1280/1536: zero console errors,
   zero unexpected 4xx/5xx, zero horizontal overflow, h1 visible, no infinite loading.
5. axe (wcag2a/aa): **zero serious/critical** on migrated routes; tap targets ≥ 44 px on coarse pointers.
6. Gallery pixel-diff (`toHaveScreenshot`) green; intentional changes re-baselined and called out.
7. Print spec for any touched print page (emulated print screenshot + PDF).
8. Manual-style review: open the before/after screenshots for every migrated route at 360 and 1280 and list
   anything that looks wrong (clipping, overlap, low contrast, misalignment, orphaned buttons) — fix before
   closing the phase.
9. Backend logs clean during the e2e run (no unexpected errors/warnings).
10. `docs/PROGRESS.md` updated; token burn-down table (inline styles / hex / raw palette / undefined classes /
    legacy.css lines) before → after.

### 9.3 Release gate (Phase 8 — CLAUDE.md Definition of Done)
1. `supabase db reset` (via `scripts/reset-db.ps1 -SkipBackup`) succeeds.
2. Backend untouched, but still run: `.venv` `pytest -q` (≈ 26 min), `ruff check .`, `mypy app` — all green.
3. Frontend: typecheck, lint (token check **enforcing, empty allow-list**), format, Vitest, build.
4. **Entire** Playwright suite, real stack, `--workers=1`, projects desktop-chrome + mobile-pixel-7 (+
   desktop-firefox and desktop-webkit for `smoke`, `login_all_users`, `visual_tour_full`).
5. Full visual tour: **every route × every relevant role × 360/768/1280/1536** — zero console errors, zero
   overflow, zero unexpected failed requests.
6. axe zero serious/critical on every route; keyboard walk (login → create GS → CN workspace) passes.
7. All 9 print pages: print-emulated screenshots + PDFs reviewed; server-PDF flows still open.
8. End-to-end business flows still pass unchanged: `offline_replacement_flow`, `multi_gs_full_flow`,
   `ecommerce_return_flow`, `ecommerce_settlement_flow`, `lifecycle`, `phase11_new_flow`,
   `dec77_bp_monitors`, `dec78_oximeter`.
9. Metrics: inline style objects ≈ 0 (only dynamic geometry like widths/transforms allowed, each justified),
   hex in `.tsx` = 0, raw palette classes in features = 0, undefined theme classes = 0, native
   `confirm/alert/prompt` = 0, hand-rolled overlays = 0, feature `.css` files = 0, `legacy.css` ≈ 0.
10. Before/after gallery (paths), final completion report: files changed, commands + real outputs, anything
    skipped and why, open questions.

**Never claim the portal is "error-free" without the 9.3 outputs pasted in the report.** If something fails,
report it with the output and fix it before declaring done.
