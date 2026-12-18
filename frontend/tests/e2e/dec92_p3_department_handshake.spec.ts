import { expect, test } from '@playwright/test';

import { api, apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';
import { lockedGs, productOf } from './support/transfer_slips';

/**
 * DEC-92 P3 (user spec 2026-12-18) against the REAL local stack at 360 px and 1280 px.
 * A DMT goods slip (3 pcs) reaches store DT (User 2). The DT user routes it to Technician / Repair
 * and must pick the reason (Repair); the Technician (rajkumar@rms.local) acknowledges the goods in
 * "Department Work", then reports 2 pcs Repaired + 1 pc Not Repaired (two return heads); the DT
 * user sees the report and confirms it as the receipt; P5: the analysis shows the disposition
 * (2 repaired, 1 not repaired) and RI's Ledgers list the Not Repaired piece. No console errors,
 * no horizontal scroll.
 */
const DT_STORE = 'dtstore@rms.local';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  store: { id: string; code: string };
}

test.describe('DEC-92 P3 department handshake', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`store routes with a reason, Technician reports, store confirms at ${vp.name}`, async ({
      browser,
    }) => {
      test.setTimeout(300_000);
      const dmt = await productOf('DMT');
      const gs = await lockedGs(`D92C${String(vp.width)}`, [[dmt, 3]]);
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

      // --- the store routes to Technician / Repair: the reason is required -----------------
      const dt = await asUser(browser, DT_STORE, `/store-routing/${gs.id}`);
      await dt.page.setViewportSize({ width: vp.width, height: vp.height });
      const qty = dt.page.getByLabel(/^Technician \/ Repair/).first();
      await expect(qty).toBeVisible({ timeout: 20_000 });
      await qty.fill('3');
      const save = dt.page.getByRole('button', { name: 'Save routing' });
      await expect(dt.page.getByTestId('route-reason-missing')).toBeVisible();
      await expect(save).toBeDisabled();
      const reason = dt.page.getByLabel('Reason for Technician / Repair').first();
      expect((await reason.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await reason.selectOption('REPAIR');
      await expect(save).toBeEnabled();
      await expectNoHorizontalOverflow(dt.page);
      await dt.page.screenshot({
        path: `test-results/dec92/${vp.name}-p3-route.png`,
        fullPage: true,
      });
      await save.click();
      await dt.page.getByRole('button', { name: 'Save & issue' }).click();
      await expect(dt.page.getByText(/DIN\//).first()).toBeVisible({ timeout: 20_000 });
      expect(dt.errors).toEqual([]);
      await dt.context.close();

      // --- the Technician acknowledges and reports -----------------------------------------
      const tech = await asUser(browser, USERS.tech, '/department-work');
      await tech.page.setViewportSize({ width: vp.width, height: vp.height });
      const card = tech.page
        .getByTestId('department-work-item')
        .filter({ hasText: gs.gs_no })
        .first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card).toContainText('Repair');
      await card.getByRole('button', { name: 'Acknowledge goods' }).click();
      await tech.page.getByRole('alertdialog').getByRole('button', { name: 'Acknowledge' }).click();
      await expect(tech.page.getByTestId('department-work-done')).toBeVisible({ timeout: 20_000 });
      const card2 = tech.page
        .getByTestId('department-work-item')
        .filter({ hasText: gs.gs_no })
        .first();
      await card2.getByRole('button', { name: 'Report completion' }).click();
      const dialog = tech.page.getByRole('dialog');
      await expect(dialog.getByText('Report completion').first()).toBeVisible();
      // Two return heads: 2 Repaired + 1 Not Repaired.
      await dialog.getByLabel(/^Qty/).first().fill('2');
      await dialog
        .getByRole('button', { name: /Split: add another outcome/ })
        .first()
        .click();
      await dialog
        .getByLabel(/^Outcome/)
        .nth(1)
        .selectOption({ label: 'Not Repaired' });
      await dialog.getByLabel(/^Qty/).nth(1).fill('1');
      await expectNoHorizontalOverflow(tech.page);
      await tech.page.screenshot({
        path: `test-results/dec92/${vp.name}-p3-report.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: /Send report/ }).click();
      await expect(
        tech.page
          .getByTestId('department-work-item')
          .filter({ hasText: gs.gs_no })
          .getByText('Report sent · waiting for the store'),
      ).toBeVisible({ timeout: 20_000 });
      expect(tech.errors).toEqual([]);
      await tech.context.close();

      // --- the store confirms the report as its receipt -------------------------------------
      const back = await asUser(browser, DT_STORE, `/store-receiving/${gs.id}`);
      await back.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(back.page.getByTestId('din-handshake').first()).toContainText('Report ready', {
        timeout: 20_000,
      });
      await expectNoHorizontalOverflow(back.page);
      await back.page.getByRole('button', { name: 'Confirm receipt' }).first().click();
      await back.page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Confirm receipt' })
        .click();
      await expect(back.page.getByText(/from the department's report/)).toBeVisible({
        timeout: 20_000,
      });
      await back.page.screenshot({
        path: `test-results/dec92/${vp.name}-p3-confirmed.png`,
        fullPage: true,
      });
      expect(back.errors).toEqual([]);
      await back.context.close();

      // --- DEC-92 P5: the disposition on the analysis and RI's Ledgers ---------------------
      const an = await asUser(browser, DT_STORE, `/store-analysis/${gs.id}`);
      await an.page.setViewportSize({ width: vp.width, height: vp.height });
      const disp = an.page.getByTestId('item-disposition').first();
      await expect(disp).toContainText('Repaired · held for dispatch 2', { timeout: 20_000 });
      await expect(disp).toContainText('Not repaired · held for dismantling 1');
      await expectNoHorizontalOverflow(an.page);
      await an.page.screenshot({
        path: `test-results/dec92/${vp.name}-p5-disposition.png`,
        fullPage: true,
      });
      expect(an.errors).toEqual([]);
      await an.context.close();

      const led = await asUser(browser, USERS.ristore, '/offline-ledgers');
      await led.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(
        led.page.getByTestId('ledger-nr').filter({ hasText: gs.gs_no }).first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(led.page.getByTestId('ledger-type').first()).toBeVisible();
      await expectNoHorizontalOverflow(led.page);
      await led.page.screenshot({
        path: `test-results/dec92/${vp.name}-p5-ledgers.png`,
        fullPage: true,
      });
      expect(led.errors).toEqual([]);
      await led.context.close();
    });
  }
});
