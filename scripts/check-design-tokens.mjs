#!/usr/bin/env node
/**
 * Design-token burn-down report (DEC-79, docs/UI_TRANSFORMATION_PROMPT.md §3.3 / Phase 0 step 7).
 *
 * REPORT-ONLY for now: prints, per source folder of frontend/src, how much styling still bypasses
 * the design tokens. Later phases switch on enforcement folder by folder (allow-list shrinks every
 * wave until empty). The exit code is always 0 unless the scan itself fails.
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
 * Usage:  node scripts/check-design-tokens.mjs [--json]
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
  r.hex += count(text, RE.hex);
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
