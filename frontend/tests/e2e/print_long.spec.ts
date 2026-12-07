import { mkdirSync, readFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import {
  ARTIFACTS,
  concretePath,
  PRINT_ROUTES,
  resolveRecords,
  type RecordKey,
} from './support/routes';
import { apiAvailable, asUser } from './support/stack';

/**
 * Long-document print check (DEC-79 Phase 6, docs/UI_TRANSFORMATION_PROMPT.md §6: "page breaks sane
 * on a 40-line document, totals and signatures on the last page"). No DB writes: each print page's
 * API responses are intercepted and every line array (`lines`, `items`, `rows` …) is repeated to
 * 40 entries with unique ids. The page is then printed to an A4 PDF in
 * <repo>/test-results/print/<phase>-long/<route>.pdf for review, and the test asserts the document
 * really spans more than one page and that print emulation shows no screen-only (.no-print) UI.
 * GS tag (label geometry) and the report (server-paginated rows) are out of scope here.
 */
const PHASE = process.env.RMS_TOUR_PHASE ?? 'current';
const OUT = `${ARTIFACTS}/print/${PHASE}-long`;
const TARGET = 40;
const LINE_KEY = /(^|_)(lines|items|rows|entries|details)$/i;
const SKIP = new Set(['print-gs-tag', 'print-report']);
const SHELL =
  /\/api\/v1\/(me|notifications|search|lookups|dashboards?|config)(\/|$)|\/lookups(\/|$)/;
/** React's duplicate-key warning can only come from the synthetic repeated rows. */
const SYNTHETIC = /Encountered two children with the same key/;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function bump(row: Json, n: number): Json {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return row;
  const out: { [k: string]: Json } = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'string' && (k === 'id' || k.endsWith('_id')) ? `${v}-x${String(n)}` : v;
  }
  return out;
}

/** Repeat every line-like array of objects to TARGET entries (recursively). */
function inflate(value: Json): Json {
  if (Array.isArray(value)) return value.map(inflate);
  if (value === null || typeof value !== 'object') return value;
  const out: { [k: string]: Json } = {};
  for (const [k, v] of Object.entries(value)) {
    if (
      LINE_KEY.test(k) &&
      Array.isArray(v) &&
      v.length > 0 &&
      v.length < TARGET &&
      v.every((r) => r !== null && typeof r === 'object' && !Array.isArray(r))
    ) {
      const rows: Json[] = [];
      for (let i = 0; i < TARGET; i++) rows.push(bump(inflate(v[i % v.length] ?? null), i));
      out[k] = rows;
    } else {
      out[k] = inflate(v);
    }
  }
  return out;
}

let records: Record<RecordKey, string | null> | null = null;

test.describe('Print pages — 40-line documents (DEC-79 Phase 6)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'page.pdf() is Chromium-only');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const route of PRINT_ROUTES.filter((r) => !SKIP.has(r.id))) {
    test(`${route.id} with ${String(TARGET)} lines`, async ({ browser }) => {
      test.setTimeout(120_000);
      records ??= resolveRecords();
      const path = concretePath(route, records);
      test.skip(path === null, `no ${route.record ?? ''} record in the local DB`);
      if (path === null) return;

      const d = await asUser(browser, route.user, '/mywork');
      const { page } = d;
      let inflated = 0;
      await page.route('**/api/v1/**', async (r) => {
        // Only the document's own data: shell requests (journey, notifications, badges, me) and
        // lookups keep their real payloads.
        if (r.request().method() !== 'GET' || SHELL.test(new URL(r.request().url()).pathname)) {
          return r.continue();
        }
        const res = await r.fetch();
        const type = res.headers()['content-type'] ?? '';
        if (!type.includes('application/json')) return r.fulfill({ response: res });
        const body = (await res.json()) as Json;
        const before = JSON.stringify(body);
        const after = JSON.stringify(inflate(body));
        if (after !== before) inflated++;
        return r.fulfill({ response: res, body: after });
      });
      await page.goto(`/#${path}`);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/Loading|Preparing/).filter({ visible: true })).toHaveCount(0, {
        timeout: 20_000,
      });
      // The newest record of a kind can have no lines (e.g. a transfer another spec left empty);
      // an empty array has no row shape to repeat, so there is nothing long to print. Skip only
      // then — a record that has lines must have been inflated to TARGET rows.
      const rows = await page.locator('main tbody tr').count();
      test.skip(
        inflated === 0 && rows === 0,
        `the newest ${route.record ?? ''} record has no lines to inflate`,
      );
      expect(inflated, 'a line array was inflated').toBeGreaterThan(0);
      expect(rows, `${route.id}: rows on the sheet`).toBeGreaterThanOrEqual(TARGET);

      await page.emulateMedia({ media: 'print' });
      await expect(page.locator('.no-print').filter({ visible: true })).toHaveCount(0);
      mkdirSync(OUT, { recursive: true });
      const file = `${OUT}/${route.id}.pdf`;
      await page.pdf({ path: file, format: 'A4', printBackground: true, preferCSSPageSize: true });
      const pages = (readFileSync(file, 'latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
      test.info().annotations.push({ type: 'pages', description: String(pages) });
      expect(pages, `${route.id}: a ${String(TARGET)}-line document spans pages`).toBeGreaterThan(
        1,
      );
      expect(
        d.errors.filter((e) => !SYNTHETIC.test(e)),
        'console errors (other than the synthetic duplicate-key warning)',
      ).toEqual([]);
      await d.context.close();
    });
  }
});
