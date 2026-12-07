#!/usr/bin/env node
/**
 * DEC-79 Phase 8: before / after gallery. Pairs every route's Phase 0 baseline screenshot with the
 * final one at 360 and 1280 px (plus the print-emulated documents) in one static HTML page.
 *
 *   node scripts/build-before-after-gallery.mjs [beforePhase=baseline] [afterPhase=final]
 *
 * Reads <repo>/test-results/tour/<phase>/<route>-<width>.png and
 * <repo>/test-results/print/<phase>/<route>.png; writes
 * <repo>/test-results/gallery-dec79/index.html (image paths are relative, open it locally).
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [before = 'baseline', after = 'final'] = process.argv.slice(2);
const TR = join(ROOT, 'test-results');
const OUT = join(TR, 'gallery-dec79');
const WIDTHS = [360, 1280];

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const rel = (p) => relative(OUT, p).split('\\').join('/');

function routes(dir) {
  if (!existsSync(dir)) return [];
  const ids = new Set();
  for (const f of readdirSync(dir)) {
    const m = /^(.+)-(\d+)\.png$/.exec(f);
    if (m) ids.add(m[1]);
  }
  return [...ids].sort();
}

const tourBefore = join(TR, 'tour', before);
const tourAfter = join(TR, 'tour', after);
const ids = [...new Set([...routes(tourBefore), ...routes(tourAfter)])].sort();
const cell = (p, label) =>
  existsSync(p)
    ? `<figure><figcaption>${label}</figcaption><a href="${rel(p)}"><img loading="lazy" src="${rel(p)}" alt="${esc(label)}"></a></figure>`
    : `<figure class="missing"><figcaption>${label}</figcaption><p>not captured</p></figure>`;

let sections = '';
for (const id of ids) {
  let rows = '';
  for (const w of WIDTHS) {
    rows += `<div class="pair">${cell(join(tourBefore, `${id}-${w}.png`), `before · ${w}px`)}${cell(join(tourAfter, `${id}-${w}.png`), `after · ${w}px`)}</div>`;
  }
  sections += `<section id="${esc(id)}"><h2>${esc(id)}</h2>${rows}</section>`;
}
const printBefore = join(TR, 'print', before);
const printAfter = join(TR, 'print', after);
const prints = existsSync(printAfter)
  ? readdirSync(printAfter).filter((f) => f.endsWith('.png')).sort()
  : [];
for (const f of prints) {
  const id = f.replace(/\.png$/, '');
  sections += `<section id="${esc(id)}"><h2>${esc(id)} (print)</h2><div class="pair">${cell(join(printBefore, f), 'before · print')}${cell(join(printAfter, f), 'after · print')}</div></section>`;
}

const nav = [...ids, ...prints.map((f) => f.replace(/\.png$/, ''))]
  .map((id) => `<a href="#${esc(id)}">${esc(id)}</a>`)
  .join(' ');
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RMS DEC-79 — before / after (${esc(before)} → ${esc(after)})</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#f6f7f9;color:#0f172a}
h1{margin:0 0 4px}nav{margin:12px 0 24px;line-height:2}nav a{margin-right:10px}
section{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin:0 0 20px}
h2{margin:0 0 12px;font-size:16px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
figure{margin:0}figcaption{font-weight:600;margin-bottom:6px}img{max-width:100%;border:1px solid #e2e8f0;border-radius:6px}
.missing p{color:#64748b}
</style></head><body>
<h1>RMS portal — DEC-79 visual transformation</h1>
<p>Before = Phase 0 baseline (<code>${esc(before)}</code>), after = <code>${esc(after)}</code>. ${ids.length} routes at ${WIDTHS.join(' / ')} px + ${prints.length} print documents. Click an image for full size.</p>
<nav>${nav}</nav>${sections}</body></html>`;
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'index.html'), html);
console.log(`gallery: ${join(OUT, 'index.html')} (${ids.length} routes, ${prints.length} prints)`);
