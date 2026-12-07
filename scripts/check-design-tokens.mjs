#!/usr/bin/env node
/**
 * Design-token burn-down report (DEC-79, docs/UI_TRANSFORMATION_PROMPT.md §3.3 / Phase 0 step 7).
 *
 * Prints, per source folder of frontend/src, how much styling still bypasses the design tokens.
 * With --enforce (part of `pnpm lint` since DEC-79 wave 5.1) every folder in ENFORCED below must
 * have zero hex / palette / alias / native dialogs and at most its recorded inline-style budget
 * (dynamic geometry only, each one justified next to the entry); a violation exits 1. Each wave
 * adds its migrated folders; Phase 8 enforces everything.
 *
 * Columns
 *   styles   inline style objects:      style={{ … }}
 *   hex      hex colour literals in .ts/.tsx ('#2a47f0', "#fff", `#64748b` …)
 *   palette  raw Tailwind palette classes (bg-slate-100, text-rose-600, border-t-emerald-200 …)
 *   alias    shadcn-style class names (text-muted-foreground, bg-card, bg-destructive,
 *            hover:bg-accent …). They compiled to nothing until DEC-79 Phase 1; they now resolve
 *            through TRANSITIONAL aliases in tailwind.config.ts and move to real token names in
 *            each wave (aliases removed in Phase 8). Also counts invalid spacing such as pl-12.5.
 *   dialogs  native window.confirm / alert / prompt calls
 *
 * Plus every .css file under src with its line count (feature CSS files and the index.css
 * monolith are burned down too).
 *
 * Usage:  node scripts/check-design-tokens.mjs [--json] [--enforce]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "frontend", "src");

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const UTIL =
  "bg|text|border(?:-[trblxyse])?|ring|ring-offset|from|via|to|fill|stroke|divide|outline|placeholder|shadow|decoration|accent|caret";

const RE = {
  style: /style=\{\{/g,
  // A hex colour inside a string / CSS-ish context; '#add-item' style ids are not matched.
  hex: /(?<=['"`\s(:,])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?=['"`\s),;])/g,
  palette: new RegExp(
    `(?<![\\w-])(?:${UTIL})-(?:${PALETTE})-(?:50|[1-9]00|950)(?:/\\d+)?(?![\\w-])`,
    "g",
  ),
  // Transitional alias keys of tailwind.config.ts (DEC-79 Phase 1) + invalid fractional spacing.
  alias: new RegExp(
    [
      `(?<![\\w-])(?:${UTIL})-(?:muted|card|destructive|accent|popover|secondary|input)(?:-foreground)?(?:/\\d+)?(?![\\w-])`,
      `(?<![\\w-])(?:${UTIL})-muted-foreground(?![\\w-])`,
      "(?<![\\w-])[pm][trblxy]?-12\\.5(?![\\w-])",
    ].join("|"),
    "g",
  ),
  // window.confirm / alert / prompt, plus bare alert(). A bare confirm() / prompt() is not counted:
  // several screens have their own local `confirm` functions (ItemizationPage, TransferDetailPage …).
  dialogs: /(?<![\w.])(?:window\.(?:confirm|alert|prompt)|alert)\(/g,
};

/**
 * Inline-style budgets (DEC-79). Since Phase 8 `--enforce` checks EVERY folder of frontend/src
 * (empty allow-list): hex / palette / alias / native dialogs must be 0 everywhere, and inline
 * style objects must stay within the budget below (0 for any folder not listed). Every budget is
 * genuinely dynamic geometry or data, justified by a comment at the call site.
 */
const ENFORCED = {
  // kit: computed fill widths (Progress, Meter, Stepper phone bar)
  "components/ui": 3,
  // wave 5.1 — daily ops core
  "features/mywork": 0,
  "features/journey": 0,
  "features/dashboard": 1, // charts.tsx: chart box height computed from the row count
  "features/goods-slips": 0,
  "features/notifications": 0,
  "features/search": 0,
  // wave 5.2 — GS processing
  "features/unboxing": 0,
  "features/itemization": 0,
  "features/inspection": 0,
  "features/closure": 0,
  "features/pendency": 0,
  // wave 5.3 — store & approvals
  "features/store-analysis": 0,
  "features/management-approval": 0,
  "features/department-routing": 0,
  "features/rm-review": 0,
  "features/rm-actions": 1, // ReplacementSlipPrintPage: signature grid columns = template block count
  // wave 5.4 — commercial
  "features/credit-notes": 0,
  "features/accounts": 0,
  "features/ac-entry": 0,
  "features/final-actions": 0,
  "features/dispatch": 0,
  "features/store-issue": 0,
  // wave 5.5 — custody & transfers
  "features/intermediate-stores": 0,
  "features/custody": 0,
  "features/transfer-slips": 0,
  // wave 5.6 — e-commerce
  "features/ecommerce-returns": 0,
  // wave 5.7 — inventory & service
  "features/inventory": 0,
  "features/servicing": 0,
  "features/container-audit": 0,
  "features/dismantling": 0,
  // wave 5.8 — admin & config
  "features/users": 0,
  "features/masters": 0,
  "features/config": 1, // SystemSettingsManager: live header preview = the admin's draft colour
  "features/admin": 0,
  "features/party-notifications": 0,
  "features/reports": 0,
  "features/views": 0,
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** features/<name>, components/<name>, otherwise the first folder (app, lib, hooks, styles …). */
function groupOf(file) {
  const parts = relative(SRC, file).split(sep);
  if (
    (parts[0] === "features" || parts[0] === "components") &&
    parts.length > 2
  ) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts.length > 1 ? (parts[0] ?? ".") : ".";
}

const count = (text, re) => (text.match(re) ?? []).length;

const files = walk(SRC);
const rows = new Map();
const cssFiles = [];
for (const file of files) {
  if (file.endsWith(".css")) {
    cssFiles.push({
      file: relative(ROOT, file).split(sep).join("/"),
      lines: (readFileSync(file, "utf-8").match(/\n/g) ?? []).length,
    });
    continue;
  }
  if (!/\.(ts|tsx)$/.test(file) || file.endsWith(".d.ts")) continue;
  const text = readFileSync(file, "utf-8");
  const g = groupOf(file);
  const r = rows.get(g) ?? {
    group: g,
    files: 0,
    styles: 0,
    hex: 0,
    palette: 0,
    alias: 0,
    dialogs: 0,
  };
  r.files += 1;
  r.styles += count(text, RE.style);
  // A hex literal that is DATA (a colour value sent to the API / an editable setting default), not
  // styling, is exempted line by line with the marker `design-tokens: data-colour` + a reason.
  r.hex += count(
    text
      .split("\n")
      .filter((l) => !l.includes("design-tokens: data-colour"))
      .join("\n"),
    RE.hex,
  );
  r.palette += count(text, RE.palette);
  r.alias += count(text, RE.alias);
  r.dialogs += count(text, RE.dialogs);
  rows.set(g, r);
}

const sorted = [...rows.values()].sort((a, b) =>
  a.group.localeCompare(b.group),
);
const total = sorted.reduce(
  (t, r) => {
    for (const k of ["files", "styles", "hex", "palette", "alias", "dialogs"])
      t[k] += r[k];
    return t;
  },
  {
    group: "TOTAL",
    files: 0,
    styles: 0,
    hex: 0,
    palette: 0,
    alias: 0,
    dialogs: 0,
  },
);
cssFiles.sort((a, b) => a.file.localeCompare(b.file));

if (process.argv.includes("--json")) {
  process.stdout.write(
    `${JSON.stringify({ rows: sorted, total, css: cssFiles }, null, 2)}\n`,
  );
} else {
  const cols = [
    "group",
    "files",
    "styles",
    "hex",
    "palette",
    "alias",
    "dialogs",
  ];
  const width = Math.max(...sorted.map((r) => r.group.length), 5);
  const line = (r) =>
    [
      r.group.padEnd(width),
      ...cols.slice(1).map((c) => String(r[c]).padStart(7)),
    ].join(" ");
  console.log("Design-token burn-down (report-only) — frontend/src");
  console.log(
    [
      `${"group".padEnd(width)}`,
      ...cols.slice(1).map((c) => c.padStart(7)),
    ].join(" "),
  );
  for (const r of sorted) console.log(line(r));
  console.log(line(total));
  console.log("\nCSS files (lines)");
  for (const c of cssFiles)
    console.log(`${String(c.lines).padStart(6)}  ${c.file}`);
}

if (process.argv.includes("--enforce")) {
  const problems = [];
  for (const group of Object.keys(ENFORCED)) {
    if (!rows.has(group)) problems.push(`${group}: folder not found (update ENFORCED)`);
  }
  for (const [group, r] of rows) {
    const styleBudget = ENFORCED[group] ?? 0;
    for (const k of ["hex", "palette", "alias", "dialogs"]) {
      if (r[k] > 0) problems.push(`${group}: ${k} = ${r[k]} (must be 0)`);
    }
    if (r.styles > styleBudget) {
      problems.push(`${group}: inline styles = ${r.styles} (budget ${styleBudget})`);
    }
  }
  if (problems.length > 0) {
    const list = problems.join("\n  ");
    process.stderr.write(
      `\ncheck-design-tokens --enforce: ${problems.length} violation(s)\n  ${list}\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `\ncheck-design-tokens --enforce: OK (all ${rows.size} folders, empty allow-list)\n`,
    );
  }
}
