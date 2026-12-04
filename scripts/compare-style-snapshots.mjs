#!/usr/bin/env node
/**
 * Compare two computed-style snapshot sets (frontend/tests/e2e/style_snapshot.spec.ts, DEC-79).
 *
 *   node scripts/compare-style-snapshots.mjs <phaseA> <phaseB> [--max 15] [--ignore-route id,id]
 *
 * Reads <repo>/test-results/styles/<phase>/*.json. For every file present in both sets it reports
 * elements whose computed properties differ (or that exist in only one run). Exit code 1 when
 * anything differs, 0 when every compared page is identical — the proof that a CSS refactor is a
 * pure refactor. Files missing on one side are listed and also count as a difference.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const [phaseA, phaseB] = args.filter(
  (a) => !a.startsWith("--") && !/^\d+$/.test(a),
);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const MAX = Number(opt("max", "15"));
const IGNORE = new Set(
  String(opt("ignore-route", "")).split(",").filter(Boolean),
);
if (!phaseA || !phaseB) {
  console.error(
    "usage: compare-style-snapshots.mjs <phaseA> <phaseB> [--max N] [--ignore-route a,b]",
  );
  process.exit(2);
}
const dirA = join(ROOT, "test-results", "styles", phaseA);
const dirB = join(ROOT, "test-results", "styles", phaseB);
for (const d of [dirA, dirB]) {
  if (!existsSync(d)) {
    console.error(`missing ${d}`);
    process.exit(2);
  }
}

const routeOf = (f) => f.replace(/-(\d+|print)\.json$/, "");
const filesA = new Set(readdirSync(dirA).filter((f) => f.endsWith(".json")));
const filesB = new Set(readdirSync(dirB).filter((f) => f.endsWith(".json")));
const both = [...filesA]
  .filter((f) => filesB.has(f) && !IGNORE.has(routeOf(f)))
  .sort();
const onlyA = [...filesA].filter(
  (f) => !filesB.has(f) && !IGNORE.has(routeOf(f)),
);
const onlyB = [...filesB].filter(
  (f) => !filesA.has(f) && !IGNORE.has(routeOf(f)),
);

let changedFiles = 0;
let changedElements = 0;
const propTotals = new Map();
for (const f of both) {
  const a = JSON.parse(readFileSync(join(dirA, f), "utf-8"));
  const b = JSON.parse(readFileSync(join(dirB, f), "utf-8"));
  const props = a.props;
  const mapB = new Map(b.rows.map((r) => [r[0], r]));
  const diffs = [];
  const seen = new Set();
  for (const ra of a.rows) {
    seen.add(ra[0]);
    const rb = mapB.get(ra[0]);
    if (!rb) {
      diffs.push(`  - only in ${phaseA}: ${ra[0]} .${ra[1]}`);
      continue;
    }
    const parts = [];
    for (const [slot, label] of [
      [2, ""],
      [3, "::before "],
      [4, "::after "],
    ]) {
      const va = ra[slot];
      const vb = rb[slot];
      if (!va && !vb) continue;
      if (!va || !vb) {
        parts.push(`${label}pseudo ${va ? "removed" : "added"}`);
        continue;
      }
      for (let i = 0; i < props.length; i++) {
        if (va[i] !== vb[i]) {
          parts.push(`${label}${props[i]}: ${va[i]} → ${vb[i]}`);
          propTotals.set(props[i], (propTotals.get(props[i]) ?? 0) + 1);
        }
      }
    }
    if (parts.length)
      diffs.push(
        `  ~ ${ra[0]} .${ra[1]}\n      ${parts.slice(0, 6).join("\n      ")}`,
      );
  }
  for (const rb of b.rows) {
    if (!seen.has(rb[0]))
      diffs.push(`  + only in ${phaseB}: ${rb[0]} .${rb[1]}`);
  }
  if (diffs.length) {
    changedFiles += 1;
    changedElements += diffs.length;
    console.log(`\n${f}: ${String(diffs.length)} element(s) differ`);
    for (const d of diffs.slice(0, MAX)) console.log(d);
    if (diffs.length > MAX)
      console.log(`  … ${String(diffs.length - MAX)} more`);
  }
}

console.log("\n=== summary ===");
console.log(
  `compared files: ${String(both.length)}; differing files: ${String(changedFiles)}; differing elements: ${String(changedElements)}`,
);
if (onlyA.length) console.log(`only in ${phaseA}: ${onlyA.join(", ")}`);
if (onlyB.length) console.log(`only in ${phaseB}: ${onlyB.join(", ")}`);
if (propTotals.size) {
  console.log("changed properties:");
  for (const [p, n] of [...propTotals].sort((x, y) => y[1] - x[1]))
    console.log(`  ${p}: ${String(n)}`);
}
process.exit(changedFiles || onlyA.length || onlyB.length ? 1 : 0);
