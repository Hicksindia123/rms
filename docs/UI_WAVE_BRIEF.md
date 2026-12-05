# DEC-79 Phase 5 — sub-agent migration brief (used for waves 5.2–5.8; read fully before editing)

Repo: `C:\Kuldeep510V07\RMS--` (React 18 + TS strict, Vite, Tailwind 3.4, frontend in `frontend/`).
Plan: `docs/UI_TRANSFORMATION_PROMPT.md` (sections 3, 4.3, 5, 7, 8). Rules: `CLAUDE.md`.

## Goal
Move the files you own onto the design tokens + component kit. **Visual / UX structure only.**

## Hard rules (a violation means the work is rejected)
1. NO behaviour change: keep every state, effect, handler, API call, validation, condition, permission
   check, text the tests use, and the order of operations. Move JSX into kit components; do not
   rewrite logic. Never edit `src/lib/api/*`, any feature `api.ts` / `types.ts`, backend, supabase.
2. Keep EVERY `data-testid`, element `id`, `htmlFor`, `aria-*`, `role`, accessible name (button /
   label text), and heading level. Before editing a file, grep `frontend/tests` (unit + e2e) for its
   strings / testids / roles and keep them working. If a change would break a locator, don't make it.
3. Only edit the files you are assigned (plus nothing else). Do NOT edit `src/styles/*.css`,
   `src/components/**`, or other features. If you think a kit change is needed, say so in the report.
4. Do NOT run Playwright, do NOT start servers, do NOT commit or touch git state (no stash/checkout).
5. Keep buttons >= 44 px (the kit `Button` already is; don't shrink with utilities). No horizontal
   overflow at 360 px. Every interactive element keyboard reachable.

## What "migrated" means for a file
- 0 `style={{…}}` except genuinely dynamic geometry (a computed width % / height); justify each one
  you keep with a short comment.
- 0 hex colour literals, 0 raw Tailwind palette classes (`text-slate-500`, `bg-emerald-50` …), 0
  shadcn aliases (`text-muted-foreground`, `bg-card`, `bg-destructive`, `bg-muted`, `bg-accent`,
  `bg-secondary`, `border-input`, `bg-popover`).
- Run `node ../scripts/check-design-tokens.mjs` from `frontend/` to see per-folder counts.

## Token vocabulary (Tailwind classes that exist — use only these families)
- Text: `text-ink-950` (headings), `text-ink-900/800/700` (body), `text-foreground-muted` (secondary
  text, AA-safe), `text-brand-600/700`, status fg: `text-success-fg text-warning-fg text-danger-fg
  text-info-fg text-pending-fg`, solid status: `text-success text-warning text-danger text-info`.
- Surfaces: `bg-canvas bg-surface bg-raised bg-sunken`, soft status: `bg-success-soft bg-warning-soft
  bg-danger-soft bg-info-soft bg-pending-soft bg-neutral-soft`, `bg-brand-50/100/600`.
- Borders: `border-border border-border-strong`, status `border-success-border border-warning-border
  border-danger-border border-info-border border-pending-border`.
- Radius: `rounded-xs rounded-control rounded-input rounded-card rounded-dialog rounded-full`.
- Shadow: `shadow-xs shadow-elev-sm shadow-elev-md shadow-focus`.
- Type: `font-display`, `font-mono`, `text-overline`, `text-h3`, `text-body`, `text-sm`, `text-xs`,
  `tabular-nums`. Module accent (page colour): `text-module bg-module-soft`.
- Spacing/layout: normal Tailwind (flex, grid, gap-*, p-*, m-*, min-w-0, break-words …).
- Map old values: `#0f172a/#1e293b`→ink-950/900, `#334155/#475569`→ink-800/700,
  `#64748b/#94a3b8/var(--color-muted)`→foreground-muted, `#e2e8f0/#cbd5e1/var(--color-border)`→
  border / border-strong, `#f8fafc/#f1f5f9`→raised, green→success, amber/orange→warning,
  red/rose→danger, blue/indigo/#2a47f0/#3f63fb→brand, violet/purple→pending, cyan/sky→info.

## Component kit (`@/components/ui`, `@/components/erp`) — prefer these over hand-rolled markup
`Button` (variants primary|secondary|outline|ghost|danger|danger-soft|link, sizes sm|md|lg, props
`leftIcon` / `rightIcon` / `isLoading`; put icons in the slots, not inline with margins), `Badge`
(variants default|info|success|warning|danger|neutral|…), `StatusBadge`, `Card` (+`accent`,
`interactive`), `CardHeader` (title, subtitle, actions, level 2|3), `Callout` (tone
info|success|warning|danger|neutral, title, icon, actions; pass role="alert"/"status" when the old
element had it), `KeyValueGrid` (items {label,value,mono,full}, cols 1–4; renders dl/dt/dd),
`StatTile`, `Progress` (value,max,label,tone), `Meter` (value,target,label,stateText),
`Modal` (isOpen,onClose,title,size,footer), `Tabs` (role=tab), `SegmentedControl` (role=radio —
only if tests don't click the old element as a `button`), `StickyActionBar` (summary + actions),
`QtyStepper` (value,max,min,onChange,label,tone,size), `EmptyState`, `ErrorState` (error,onRetry,
title — shows request id), `LoadingState`, `Skeleton`, `Timeline`, `PageHeader` (title, subtitle,
icon, back {label,onClick}, meta, actions, sticky), layouts in `@/components/erp`:
`PageFrame` (width narrow|default|wide|full), `QueueLayout`, `RegisterLayout`, `RecordHubLayout`,
`WorkspaceLayout`, `SettingsLayout`, `DocumentLayout`, `SectionHeading`, `QueueList`/`QueueRowCard`.
Read the component file before using it (props are typed; TS strict, `exactOptionalPropertyTypes`).

## CSS cascade pitfall (important)
`src/styles/legacy.css`, `components.css`, `print.css` are UNLAYERED and load AFTER the Tailwind
utilities. Any legacy class you keep on an element (e.g. `.card`, `.page`, `.page__subtitle`,
`.input`, `.banner`, `.kv`, `.tag-*`, `.print-*`) WINS over a utility with the same property. So:
when you keep a legacy class hook (tests may need it), don't expect `m-0`/`p-4`/`pl-9` utilities to
override the same property it sets — check the rule in the CSS files (read-only for you). Wrapper
variants like `[&_.input]:pl-9` (higher specificity) do work. `.card` has no padding (add `p-4`).

## Error handling (CLAUDE.md j / h)
If you find an error that is swallowed or shown as a generic string, show `ErrorState`
(with request id + retry) or include the request id, and `console.error` it with context. Keep the
user-visible text tests assert on.

## Checks you must run (from `frontend/`) and report with real output
1. `pnpm exec prettier --write <your files>`
2. `pnpm typecheck` (whole project; if an error is in a file you don't own, re-run once — others
   are editing in parallel — and report it if it persists).
3. `pnpm exec eslint <your folders> --max-warnings 0`
4. `pnpm exec vitest run <the unit test files that import your components>` (find them with grep in
   `tests/unit`).
5. `node ../scripts/check-design-tokens.mjs` — report your folders' row before → after.

## Report (your final message)
Files changed; per-folder burn-down before → after; any inline style kept (+ why); any locator /
text you had to change (should be none); anything you were unsure about or deliberately left;
the exact check outputs (pass/fail lines).
