import { expect, test } from '@playwright/test';

import { apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';

/**
 * DEC-92 admin screens against the REAL local stack, at 360 px and 1280 px; no console errors, no
 * horizontal scroll, touch targets >= 44 px.
 * 1. Administration -> Department Reasons: the Technician card shows its reasons and the role that
 *    reports the work; the admin adds a reason and deactivates it (reasons are never deleted).
 * 2. Administration -> Received-Back Heads: the admin changes the disposition of "Cleaned /
 *    Calibrated" to Repaired and back to Fresh (the card chip follows).
 * Leaves an inactive test reason behind: run scripts/reset-db.ps1 afterwards.
 */
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

test.describe('DEC-92: Department Reasons and head dispositions admin', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`admin adds and deactivates a department reason at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const label = `E2E Reason ${String(vp.width)} ${String(Date.now())}`;
      const a = await asUser(browser, USERS.admin, '/department-reasons');
      await a.page.setViewportSize({ width: vp.width, height: vp.height });
      const repair = a.page.getByTestId('dept-REPAIR');
      await expect(repair).toBeVisible({ timeout: 20_000 });
      await expect(repair).toContainText('acknowledged and reported by: Technician');
      await expect(repair.getByTestId('reason-REPAIR-REPAIR')).toBeVisible();
      await expect(repair.getByTestId('reason-REPAIR-INSPECTION')).toBeVisible();
      await expectNoHorizontalOverflow(a.page);

      const add = repair.getByRole('button', { name: /^Add reason to/ });
      expect((await add.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await add.click();
      const dialog = a.page.getByRole('dialog');
      await dialog.getByLabel('Label').fill(label);
      await expectNoHorizontalOverflow(a.page);
      await a.page.screenshot({
        path: `test-results/dec92/${vp.name}-reasons-form.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: 'Add reason' }).click();
      await expect(a.page.getByRole('status').filter({ hasText: `Added ${label}` })).toBeVisible({
        timeout: 20_000,
      });
      const row = repair.locator('li').filter({ hasText: label });
      await expect(row).toContainText('Active');
      await a.page.screenshot({
        path: `test-results/dec92/${vp.name}-reasons.png`,
        fullPage: true,
      });

      await row.getByRole('button', { name: /^Deactivate / }).click();
      await expect(a.page.getByRole('status').filter({ hasText: 'is now inactive' })).toBeVisible({
        timeout: 20_000,
      });
      await expect(repair.locator('li').filter({ hasText: label })).toHaveCount(0);
      await a.page.getByLabel('Show inactive reasons').check();
      await expect(repair.locator('li').filter({ hasText: label })).toContainText('Inactive');
      await expectNoHorizontalOverflow(a.page);
      expect(a.errors).toEqual([]);
      await a.context.close();
    });

    test(`admin changes a head's disposition at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const a = await asUser(browser, USERS.admin, '/outcome-heads');
      await a.page.setViewportSize({ width: vp.width, height: vp.height });
      const card = a.page.getByTestId('ohead-CLEANED');
      await expect(card.getByTestId('ohead-disposition')).toContainText(
        'Fresh · issuable to store',
        { timeout: 20_000 },
      );

      const setTo = async (value: string, chip: string) => {
        await card.getByRole('button', { name: /^Edit / }).click();
        const dialog = a.page.getByRole('dialog');
        await dialog.getByLabel('Disposition after the receipt').selectOption(value);
        await expectNoHorizontalOverflow(a.page);
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(a.page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible({
          timeout: 20_000,
        });
        await expect(card.getByTestId('ohead-disposition')).toContainText(chip);
      };
      await setTo('REPAIRED', 'Repaired · held for dispatch');
      await a.page.screenshot({
        path: `test-results/dec92/${vp.name}-head-disposition.png`,
        fullPage: true,
      });
      await setTo('FRESH', 'Fresh · issuable to store');
      expect(a.errors).toEqual([]);
      await a.context.close();
    });
  }
});
