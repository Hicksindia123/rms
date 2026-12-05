#!/usr/bin/env node
/**
 * DEC-79 Phase 5 codemod: raw Tailwind palette classes -> design-token classes.
 *
 * Usage: node scripts/codemods/palette-to-tokens.mjs [--dry] <file-or-folder> ...
 *
 * Mapping (tokens.css is the source; every target class exists in tailwind.config.ts):
 *   neutral hues (slate gray zinc neutral stone)  -> ink-<shade>
 *       except text 300-500 -> text-foreground-muted (AA on white),
 *              border 100/200 -> border-border, border 300 -> border-border-strong
 *   brand hues (blue indigo)                       -> brand-<shade>
 *   success (green emerald lime teal), warning (amber yellow orange),
 *   danger (red rose pink), pending (violet purple fuchsia), info (sky cyan):
 *       text  50-300 -> <tone>-soft      text 400-950 -> <tone>-fg
 *       other 50-100 -> <tone>-soft      other 200-300 -> <tone>-border
 *       other 400-700 -> <tone>          other 800-950 -> <tone>-fg
 *   `dark:` variants that use a raw palette colour are removed (the tokens flip under .dark).
 *   Transitional shadcn aliases (muted, card, accent, secondary, popover, destructive, input) map to
 *   their token equivalents (ALIAS below), keeping variants and opacity.
 *   Opacity modifiers (/20) and other variants (hover:, sm:, group-hover: …) are kept.
 *
 * Purely textual; review the diff and run typecheck / tests / the visual tour afterwards.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NEUTRAL = ["slate", "gray", "zinc", "neutral", "stone"];
const BRAND = ["blue", "indigo"];
const TONE = {
  green: "success",
  emerald: "success",
  lime: "success",
  teal: "success",
  amber: "warning",
  yellow: "warning",
  orange: "warning",
  red: "danger",
  rose: "danger",
  pink: "danger",
  violet: "pending",
  purple: "pending",
  fuchsia: "pending",
  sky: "info",
  cyan: "info",
};
const INK_STEPS = new Set(["50", "100", "150", "200", "250", "300", "400", "500", "600", "700", "800", "900", "950"]);
const PALETTE = [...NEUTRAL, ...BRAND, ...Object.keys(TONE)].join("|");
const UTIL =
  "bg|text|border(?:-[trblxyse])?|ring|ring-offset|from|via|to|fill|stroke|divide|outline|placeholder|shadow|decoration|accent|caret";
const RE = new RegExp(
  `(?<![\\w-])((?:[a-z0-9-]+:)*)(${UTIL})-(${PALETTE})-(50|[1-9]00|950)(\\/\\d+)?(?![\\w-])`,
  "g",
);

const ALIAS = {
  "muted-foreground": "foreground-muted",
  muted: "raised",
  "card-foreground": "ink-950",
  card: "surface",
  "accent-foreground": "ink-950",
  accent: "raised",
  "secondary-foreground": "ink-950",
  secondary: "ink-100",
  "popover-foreground": "ink-950",
  popover: "surface",
  "destructive-foreground": "white",
  destructive: "danger",
  input: "border-strong",
};
const ALIAS_RE = new RegExp(
  `(?<![\w-])((?:[a-z0-9-]+:)*)(${UTIL})-(${Object.keys(ALIAS).join("|")})(\/\d+)?(?![\w-])`,
  "g",
);

function target(util, hue, shade) {
  const n = Number(shade);
  const isText = util === "text";
  const isBorder = util.startsWith("border");
  if (NEUTRAL.includes(hue)) {
    if (isText && n >= 300 && n <= 500) return "text-foreground-muted";
    if (isBorder && (n === 100 || n === 200)) return `${util}-border`;
    if (isBorder && n === 300) return `${util}-border-strong`;
    return `${util}-ink-${INK_STEPS.has(shade) ? shade : "500"}`;
  }
  if (BRAND.includes(hue)) return `${util}-brand-${shade}`;
  const tone = TONE[hue];
  if (isText) return n <= 300 ? `text-${tone}-soft` : `text-${tone}-fg`;
  if (n <= 100) return `${util}-${tone}-soft`;
  if (n <= 300) return `${util}-${tone}-border`;
  if (n <= 700) return `${util}-${tone}`;
  return `${util}-${tone}-fg`;
}

function convert(text) {
  let changed = 0;
  let out = text.replace(RE, (m, variants, util, hue, shade, alpha) => {
    changed += 1;
    if (variants.split(":").includes("dark")) return "\u0000"; // removed below with its space
    return `${variants}${target(util, hue, shade)}${alpha ?? ""}`;
  });
  out = out.replace(ALIAS_RE, (m, variants, util, name, alpha) => {
    changed += 1;
    let to = ALIAS[name];
    // text-destructive reads as an error message: use the AA-safe danger foreground.
    if (util === "text" && name === "destructive") to = "danger-fg";
    if (util.startsWith("border") && name === "input") return `${variants}${util}-border-strong${alpha ?? ""}`;
    return `${variants}${util}-${to}${alpha ?? ""}`;
  });
  // Drop removed dark: classes together with one neighbouring space.
  out = out
    .replace(/(['"`]) *(?:\u0000 *)+/g, "$1") // at the start of a class string
    .replace(/(?: *\u0000)+ *(?=['"`])/g, "") // at the end
    .replace(/(?: *\u0000)+ */g, " "); // in the middle
  return { out, changed };
}

function walk(p, acc) {
  if (statSync(p).isDirectory()) {
    for (const n of readdirSync(p)) walk(join(p, n), acc);
  } else if (/\.(tsx|ts)$/.test(p) && !p.endsWith(".d.ts")) {
    acc.push(p);
  }
  return acc;
}

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const files = args.filter((a) => a !== "--dry").flatMap((a) => walk(a, []));
let total = 0;
for (const f of files) {
  const src = readFileSync(f, "utf-8");
  const { out, changed } = convert(src);
  if (changed > 0) {
    total += changed;
    process.stdout.write(`${String(changed).padStart(5)}  ${f}\n`);
    if (!dry) writeFileSync(f, out);
  }
}
process.stdout.write(`${dry ? "[dry] " : ""}${total} palette classes converted in ${files.length} files\n`);
