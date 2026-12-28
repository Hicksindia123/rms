import { expect, test } from '@playwright/test';

import { api, apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';
import { lockedGs } from './support/transfer_slips';

/**
 * DEC-101 (management change request 2026-12-28; replaces the DEC-99 check sheet spec) against
 * the REAL local stack at 360 px and 1280 px. Needs the business catalogue (DEC-87 ... DEC-101
 * snippets); skipped when it is not loaded.
 * 4 Digital Thermometers (Visually Ok (no packing)) reach store DT (User 2). On the store routing
 * screen they are already routed to the Technician (reason Inspection, fixed by system rule): the
 * store only reviews and saves. In "Department Work" the Technician counts the pieces before
 * acknowledging (DEC-99), then works the work sheet: Inspection (OK 1, Not Working 2, Low
 * Battery 1) -> Repair (Not Working: Tip Check 1; Low Battery: Battery Replace 1 -> 1
 * Non-Repairable) -> Cleaning & Packaging (Water / Soap 2, Chemical 1, packed 3), and sends the
 * report straight from the sheet. No console errors, no horizontal scroll.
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
    conditions: Array<{
      field_id: string;
      field_code: string;
      current_qty: number;
      fixed_department_field_id: string | null;
      fixed_sub_reason_code: string | null;
    }>;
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

test.describe('DEC-101 Technician work sheet', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`default routing, inspection, repair, packing and report at ${vp.name}`, async ({
      browser,
    }) => {
      test.setTimeout(300_000);
      const product = await digitalThermometer();
      test.skip(product === null, 'business catalogue not loaded locally');
      const gs = await lockedGs(`D101${String(vp.width)}`, [
        [{ id: product ?? '', bucket: COND }, 4],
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
      const cond = item?.conditions.find((c) => c.field_code === COND);
      const repair = item?.allowed_departments.find((d) => d.code === 'REPAIR');
      if (!item || !cond || !repair) throw new Error('expected Visually Ok and the Technician');
      // DEC-101: the system rule routes Visually Ok Digital Thermometers to the Technician.
      expect(cond.fixed_department_field_id).toBe(repair.field_id);
      expect(cond.fixed_sub_reason_code).toBe('INSPECTION');

      // --- the store only reviews the default routing -----------------------------------------
      const dt = await asUser(browser, DT_STORE, `/store-routing/${gs.id}`);
      await dt.page.setViewportSize({ width: vp.width, height: vp.height });
      const cell = dt.page.locator(
        `[id="route-${item.item_id}|${cond.field_id}|${repair.field_id}"]`,
      );
      await expect(cell).toHaveValue('4', { timeout: 20_000 });
      await expect(dt.page.getByText('Fixed by system rule').first()).toBeVisible();
      await expectNoHorizontalOverflow(dt.page);
      await dt.page.screenshot({
        path: `test-results/dec101/${vp.name}-routing.png`,
        fullPage: true,
      });
      await dt.page.getByRole('button', { name: 'Save routing' }).click();
      await dt.page.getByRole('button', { name: /Save & issue/ }).click();
      await expect(dt.page.getByText(/DIN\//).first()).toBeVisible({ timeout: 20_000 });
      expect(dt.errors).toEqual([]);
      await dt.context.close();

      // --- counted receipt ----------------------------------------------------------------
      const tech = await asUser(browser, USERS.tech, '/department-work');
      const page = tech.page;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const card = () =>
        page.getByTestId('department-work-item').filter({ hasText: gs.gs_no }).first();
      await expect(card()).toBeVisible({ timeout: 20_000 });
      await expect(card()).toContainText('Inspection');
      await expect(card()).toContainText('Work sheet: inspection to do');
      await card().getByRole('button', { name: 'Acknowledge goods' }).click();
      const ack = page.getByRole('alertdialog');
      await ack.getByRole('spinbutton', { name: /^Counted, item 1/ }).fill('4');
      await ack.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(page.getByTestId('department-work-done')).toBeVisible({ timeout: 20_000 });

      // --- work sheet: inspection -----------------------------------------------------------
      await card().getByRole('button', { name: 'Start inspection' }).click();
      const sheet = page.getByRole('dialog');
      const count = (name: string) => sheet.getByRole('spinbutton', { name, exact: true });
      await count('OK').fill('1');
      await count('Not Working').fill('2');
      await count('Low Battery').fill('1');
      await expect(sheet.getByTestId('work-sheet-total')).toContainText('4 of 4 pc(s) tested');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({
        path: `test-results/dec101/${vp.name}-inspection.png`,
        fullPage: true,
      });
      await sheet.getByRole('button', { name: 'Save inspection' }).click();

      // --- repair -----------------------------------------------------------------------------
      await expect(sheet.getByTestId('work-sheet-repair')).toBeVisible({ timeout: 20_000 });
      await count('Not Working: Tip Check – made working').fill('1');
      await count('Low Battery: Battery Replace – made working').fill('1');
      await expect(sheet.getByTestId('non-repairable-NOT_WORKING')).toHaveText('Non-Repairable: 1');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec101/${vp.name}-repair.png`, fullPage: true });
      await sheet.getByRole('button', { name: 'Save repairs' }).click();

      // --- cleaning & packaging -----------------------------------------------------------------
      await expect(sheet.getByTestId('work-sheet-packing')).toBeVisible({ timeout: 20_000 });
      await count('Cleaned with Water / Soap').fill('2');
      await count('Cleaned with Chemical').fill('1');
      await count('Pieces packed').fill('3');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec101/${vp.name}-packing.png`, fullPage: true });
      await sheet.getByRole('button', { name: 'Save & finish' }).click();
      await expect(sheet.getByTestId('work-sheet-ready')).toHaveText(
        'Ready to go (packed): 3 of 4',
        { timeout: 20_000 },
      );
      await expect(sheet.getByTestId('work-sheet-non-repairable')).toContainText(
        'Non-Repairable: 1',
      );
      await page.screenshot({ path: `test-results/dec101/${vp.name}-result.png`, fullPage: true });
      await sheet.getByRole('button', { name: 'Done' }).click();
      await expect(card().getByTestId('work-sheet-done')).toContainText(
        'Work sheet done: 3 packed · 1 non-repairable',
        { timeout: 20_000 },
      );

      // --- report straight from the sheet ----------------------------------------------------
      await card().getByRole('button', { name: 'Report completion' }).click();
      const rep = page.getByRole('alertdialog');
      await expect(rep).toContainText('3 packed, 1 non-repairable');
      await rep.getByRole('button', { name: 'Send report' }).click();
      await expect(card().getByText('Report sent · waiting for the store')).toBeVisible({
        timeout: 20_000,
      });
      await expectNoHorizontalOverflow(page);
      await page.screenshot({
        path: `test-results/dec101/${vp.name}-reported.png`,
        fullPage: true,
      });
      expect(tech.errors).toEqual([]);
      await tech.context.close();
    });
  }
});
