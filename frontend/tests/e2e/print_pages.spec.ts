import { mkdirSync } from 'node:fs';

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
 * Print pages (DEC-79 Phase 0 step 5, docs/UI_TRANSFORMATION_PROMPT.md §6 / §9.2 item 7) against
 * the REAL local stack. Each of the nine print pages is opened as its role, then:
 *  - on screen: the toolbar (.no-print) is shown and the document has loaded;
 *  - with print media emulated: every .no-print element is hidden and the document title / number
 *    is present;
 *  - a print-emulated full-page screenshot and a Chromium PDF (A4) are written to
 *    <repo>/test-results/print/<phase>/<route>.{png,pdf} (RMS_TOUR_PHASE, default "current").
 * Record pages use the newest record in the local DB; run the business-flow specs first.
 */
const PHASE = process.env.RMS_TOUR_PHASE ?? 'current';
const OUT = `${ARTIFACTS}/print/${PHASE}`;

/** The element that carries the document title / number in print, per page. */
const DOC_TITLE: Record<string, string> = {
  'print-gs-tag': '[data-testid="tag-sheet"] .tag-label',
};

let records: Record<RecordKey, string | null> | null = null;

test.describe('Print pages (DEC-79)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'page.pdf() is Chromium-only');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const route of PRINT_ROUTES) {
    test(`${route.id} (${route.user.split('@')[0] ?? ''})`, async ({ browser }) => {
      test.setTimeout(120_000);
      records ??= resolveRecords();
      const path = concretePath(route, records);
      test.skip(
        path === null,
        `no ${route.record ?? ''} record in the local DB — run the business-flow specs first`,
      );
      if (path === null) return;

      const d = await asUser(browser, route.user, path);
      const { page } = d;
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/Loading|Preparing/).filter({ visible: true })).toHaveCount(0, {
        timeout: 20_000,
      });
      const title = page.locator(DOC_TITLE[route.id] ?? 'main h1').first();
      await expect(title, 'document loaded on screen').toBeVisible();
      await expect(
        page.locator('.no-print').filter({ visible: true }).first(),
        'toolbar shown on screen',
      ).toBeVisible();

      await page.emulateMedia({ media: 'print' });
      const shownInPrint = await page.locator('.no-print').evaluateAll((els) =>
        els
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
          })
          .map((el) => el.outerHTML.slice(0, 120)),
      );
      expect(shownInPrint, '.no-print hidden in print').toEqual([]);
      await expect(title, 'document title / number present in print').toBeVisible();
      expect((await title.innerText()).trim().length, 'title has text').toBeGreaterThan(0);

      mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: `${OUT}/${route.id}.png`, fullPage: true });
      await page.pdf({ path: `${OUT}/${route.id}.pdf`, format: 'A4', printBackground: true });
      expect(d.errors, 'console errors').toEqual([]);
      await d.context.close();
    });
  }
});
