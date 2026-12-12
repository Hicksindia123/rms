import { expect, test } from '@playwright/test';

import {
  addItem,
  api,
  apiAvailable,
  asUser,
  createGs,
  expectNoHorizontalOverflow,
  unboxed,
  USERS,
} from './support/stack';

/**
 * DEC-87 (items.xlsx catalogue) against the REAL local stack, at 360 px and 1280 px.
 * Needs the business catalogue loaded locally (supabase/snippets/release_20261212_dec87_catalogue.sql);
 * skipped when it is not.
 * An adult diaper (expiry item) is categorised: Old Model, Expired and Short Expiry are offered;
 * Short Expiry pieces ask the months until expiry before the line saves; the saved line shows them.
 * No console errors, no horizontal scroll.
 */
const PRODUCT = 'FREEDOM DIAPER PANT L';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

async function diaperProduct(): Promise<string | null> {
  const rows = await api<Array<{ id: string; name: string }>>(
    USERS.aman,
    'GET',
    `/itemization/lookups/products?q=${encodeURIComponent('FREEDOM DIAPER PANT')}&limit=20`,
  );
  return rows.find((r) => r.name === PRODUCT)?.id ?? null;
}

test.describe('DEC-87 catalogue: Short Expiry with months', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`categorise Short Expiry with months at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const product = await diaperProduct();
      test.skip(product === null, 'DEC-87 catalogue not loaded locally');
      const gs = await createGs(`EXP${String(vp.width)}`);
      await unboxed(gs);
      await addItem(gs.id, product ?? '', 4, 4);
      await api(
        USERS.aman,
        'POST',
        `/gs/${gs.id}/itemization/return-choice`,
        { category_code: 'RO' },
        true,
      );

      const dev = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      await dev.page.setViewportSize({ width: vp.width, height: vp.height });
      const page = dev.page;
      await page.getByRole('button', { name: 'Edit line 1' }).click();
      const editor = page.getByTestId('line-split-editor');
      for (const label of ['Visually Ok', 'Old Model', 'Expired', 'Short Expiry']) {
        await expect(editor.getByLabel(label, { exact: true })).toBeVisible({ timeout: 20_000 });
      }
      await editor.getByLabel('Visually Ok', { exact: true }).fill('1');
      await editor.getByLabel('Short Expiry', { exact: true }).fill('3');
      const save = page.getByRole('button', { name: 'Save line' });
      await expect(editor.getByText('Enter 1 to 120 months')).toBeVisible();
      await expect(save).toBeDisabled();
      await editor.getByLabel('Expires in (months)').fill('6');
      await expect(save).toBeEnabled();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec87/${vp.name}-split.png`, fullPage: true });
      await save.click();
      await expect(page.getByTestId('line-split').first()).toContainText(
        'Short Expiry: 3 (expires in 6 mo)',
        { timeout: 20_000 },
      );
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec87/${vp.name}-saved.png`, fullPage: true });
      expect(dev.errors).toEqual([]);
      await dev.context.close();
    });
  }
});
