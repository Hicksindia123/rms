import { expect, test } from '@playwright/test';

import { api, apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';
import { lockedGs } from './support/transfer_slips';

/**
 * DEC-99 (user request 2026-12-25) against the REAL local stack at 360 px and 1280 px. Needs the
 * business catalogue (DEC-87 ... DEC-98 snippets); skipped when it is not loaded.
 * 3 Digital Thermometers (Visually Ok (no packing)) reach store DT (User 2), which routes them to
 * the Technician (Repair) by API. In "Department Work" the Technician counts the pieces before
 * acknowledging (a wrong count is shown), fills the check sheet step by step (On-Off 2 + 1, screen
 * test 1 + 1, repairs: Battery Cleaning 1), sees 3 sellable, and sends the report straight from the
 * sheet. No console errors, no horizontal scroll.
 */
const DT_STORE = 'dtstore@rms.local';
const PRODUCT = 'DMT-101 DIGITAL THERMOMETER';
const COND = 'COND_VISUALLY_OK_NO_PACKING';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  store: { id: string; code: string };
}
interface RoutingView {
  items: Array<{
    item_id: string;
    store: { id: string; code: string };
    conditions: Array<{ field_id: string; field_code: string; current_qty: number }>;
    allowed_departments: Array<{ code: string; field_id: string }>;
  }>;
}

async function digitalThermometer(): Promise<string | null> {
  const rows = await api<Array<{ id: string; name: string }>>(
    USERS.aman,
    'GET',
    `/itemization/lookups/products?q=${encodeURIComponent('DMT-101')}&limit=20`,
  );
  return rows.find((r) => r.name === PRODUCT)?.id ?? null;
}

test.describe('DEC-99 Technician check sheet', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`counted receipt, check sheet and report at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const product = await digitalThermometer();
      test.skip(product === null, 'business catalogue not loaded locally');
      const gs = await lockedGs(`D99${String(vp.width)}`, [
        [{ id: product ?? '', bucket: COND }, 3],
      ]);
      const gen = await api<{ slips: Slip[] }>(
        USERS.ristore,
        'POST',
        '/transfer-slips',
        { gs_ids: [gs.id] },
        true,
      );
      const dtSlip = gen.slips.find((s) => s.store.code === 'DT');
      if (!dtSlip) throw new Error('expected a DT slip');
      await api(DT_STORE, 'POST', `/transfer-slips/${dtSlip.id}/acknowledge`, {}, true);
      const view = await api<RoutingView>(DT_STORE, 'GET', `/department-routing/store/gs/${gs.id}`);
      const item = view.items.find((i) => i.store.code === 'DT');
      if (!item) throw new Error('expected a DT item');
      const cond = item.conditions.find((c) => c.field_code === COND);
      const repair = item.allowed_departments.find((d) => d.code === 'REPAIR');
      if (!cond || !repair) throw new Error('expected Visually Ok and the Technician');
      await api(
        DT_STORE,
        'POST',
        `/department-routing/store/gs/${gs.id}/route`,
        {
          store_id: dtSlip.store.id,
          lines: [
            {
              gs_item_id: item.item_id,
              source_bucket_field_id: cond.field_id,
              department_field_id: repair.field_id,
              qty: 3,
              sub_reason_code: 'REPAIR',
            },
          ],
        },
        true,
      );

      // --- counted receipt ----------------------------------------------------------------
      const tech = await asUser(browser, USERS.tech, '/department-work');
      const page = tech.page;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const card = () =>
        page.getByTestId('department-work-item').filter({ hasText: gs.gs_no }).first();
      await expect(card()).toBeVisible({ timeout: 20_000 });
      await expect(card()).toContainText('Check sheet to fill');
      await card().getByRole('button', { name: 'Acknowledge goods' }).click();
      const ack = page.getByRole('alertdialog');
      const counted = ack.getByRole('spinbutton', { name: /^Counted, item 1/ });
      await counted.fill('2');
      await expect(ack.getByText('Does not match: 3 sent.')).toBeVisible();
      await counted.fill('3');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec99/${vp.name}-count.png`, fullPage: true });
      await ack.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(page.getByTestId('department-work-done')).toBeVisible({ timeout: 20_000 });

      // --- check sheet, one step at a time --------------------------------------------------
      await card().getByRole('button', { name: 'Fill check sheet' }).click();
      const sheet = page.getByRole('dialog');
      const next = sheet.getByRole('button', { name: 'Next' });
      await sheet.getByRole('spinbutton', { name: 'Functional pieces', exact: true }).fill('2');
      await sheet.getByRole('spinbutton', { name: 'Non-functional pieces', exact: true }).fill('1');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec99/${vp.name}-on-off.png`, fullPage: true });
      await next.click();
      await sheet
        .getByRole('spinbutton', { name: 'Display fine (Battery Not Required)', exact: true })
        .fill('1');
      await expect(next).toBeDisabled();
      await sheet
        .getByRole('spinbutton', { name: 'Low display (Battery Changed)', exact: true })
        .fill('1');
      await next.click();
      await sheet.getByRole('spinbutton', { name: 'Battery Cleaning', exact: true }).fill('1');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec99/${vp.name}-repairs.png`, fullPage: true });
      await next.click();
      await expect(sheet.getByTestId('check-sheet-sellable')).toHaveText('Sellable pieces: 3 of 3');
      await sheet.getByRole('button', { name: 'Save check sheet' }).click();
      await expect(card().getByTestId('check-sheet-done')).toContainText(
        'Check sheet: 3 sellable · 0 not repaired',
        { timeout: 20_000 },
      );

      // --- report straight from the sheet ----------------------------------------------------
      await card().getByRole('button', { name: 'Report completion' }).click();
      const rep = page.getByRole('alertdialog');
      await expect(rep).toContainText('3 sellable, 0 not repaired');
      await rep.getByRole('button', { name: 'Send report' }).click();
      await expect(card().getByText('Report sent · waiting for the store')).toBeVisible({
        timeout: 20_000,
      });
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec99/${vp.name}-reported.png`, fullPage: true });
      expect(tech.errors).toEqual([]);
      await tech.context.close();
    });
  }
});
