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
 * DEC-98 (Thermometer Default Decision Sheet) against the REAL local stack, at 360 px and 1280 px.
 * Needs the business catalogue + DEC-98 loaded locally (snippets DEC-87 ... DEC-98); skipped when
 * it is not.
 * A digital thermometer is categorised: only the shared group is offered (Dirty/Scratched,
 * Visually Ok (no packing), New Pcs (packed), Damaged / Other Brand, Old Model); Old Model pieces
 * ask the typed Model No. before the line saves; the saved line shows it.
 * No console errors, no horizontal scroll.
 */
const PRODUCT = 'DMT-101 DIGITAL THERMOMETER';
const GROUP = [
  'Dirty/Scratched',
  'Visually Ok (no packing)',
  'New Pcs (packed)',
  'Damaged / Other Brand',
  'Old Model',
];
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

async function thermometer(): Promise<string | null> {
  const rows = await api<Array<{ id: string; name: string }>>(
    USERS.aman,
    'GET',
    `/itemization/lookups/products?q=${encodeURIComponent('DMT-101')}&limit=20`,
  );
  return rows.find((r) => r.name === PRODUCT)?.id ?? null;
}

test.describe('DEC-98 digital thermometers: shared group, Old Model asks Model No.', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`categorise Old Model with Model No. at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const product = await thermometer();
      test.skip(product === null, 'DEC-87 catalogue not loaded locally');
      const gs = await createGs(`THM${String(vp.width)}`);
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
      for (const label of GROUP) {
        await expect(editor.getByLabel(label, { exact: true })).toBeVisible({ timeout: 20_000 });
      }
      await expect(editor.getByLabel('Visually Ok', { exact: true })).toHaveCount(0);
      await editor.getByLabel('Dirty/Scratched', { exact: true }).fill('3');
      await expect(editor.getByLabel('Model No.', { exact: true })).toHaveCount(0);
      await editor.getByLabel('Old Model', { exact: true }).fill('1');
      const save = page.getByRole('button', { name: 'Save line' });
      await expect(editor.getByText('Enter the Model No.')).toBeVisible();
      await expect(save).toBeDisabled();
      await editor.getByLabel('Model No.', { exact: true }).fill('DMT-99');
      await expect(save).toBeEnabled();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec98/${vp.name}-split.png`, fullPage: true });
      await save.click();
      await expect(page.getByTestId('line-split').first()).toContainText(
        'Old Model: 1 (Model No. DMT-99)',
        { timeout: 20_000 },
      );
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/dec98/${vp.name}-saved.png`, fullPage: true });
      expect(dev.errors).toEqual([]);
      await dev.context.close();
    });
  }
});
