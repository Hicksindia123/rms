import { expect, test } from '@playwright/test';

import {
  addItem,
  api,
  apiAvailable,
  asUser,
  createGs,
  expectNoHorizontalOverflow,
  gsStatus,
  unboxed,
  USERS,
} from './support/stack';

/**
 * DEC-82 against the REAL local stack, at 360 px and 1280 px; no console errors, no horizontal
 * scroll.
 * 1. Categorisation: an existing line shows its PRODUCT NAME in the product box, never an id
 *    (user report 2026-12-08, GS/2026-27/00020), also after the category filter re-mounts it.
 * 2. Admin -> Received-Back Heads: list, add a head scoped to a category, deactivate it.
 */
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface Lookup {
  id: string;
  name: string;
  category_id?: string | null;
}

test.describe('DEC-82: product names in categorisation, received-back heads admin', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`categorisation line shows the product name at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(180_000);
      const products = await api<Lookup[]>(
        USERS.aman,
        'GET',
        '/itemization/lookups/products?q=&limit=1',
      );
      const product = products[0];
      if (!product) throw new Error('no product');
      const gs = await createGs(`NAME${String(vp.width)}`);
      await unboxed(gs);
      await addItem(gs.id, product.id, 2, 2);

      const re = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      await re.page.setViewportSize({ width: vp.width, height: vp.height });
      await re.page.getByTestId('items-next').click();
      const dialog = re.page.getByRole('dialog');
      await dialog.getByLabel('Replacement', { exact: true }).check();
      await re.page.getByTestId('return-choice-confirm').click();
      await expect.poll(() => gsStatus(gs.id)).toBe('CATEGORISATION');

      await re.page.getByRole('button', { name: 'Edit line 1' }).click();
      const editor = re.page.getByTestId('line-editor').first();
      const box = editor.getByRole('textbox', { name: 'Product' });
      await expect(box).toHaveValue(product.name);
      expect(await box.inputValue()).not.toMatch(UUID_RE);
      // The category filter re-mounts the picker: the name stays.
      const filter = editor.getByLabel('Filter by category');
      const firstCategory = await filter.locator('option').nth(1).getAttribute('value');
      if (firstCategory) await filter.selectOption(firstCategory);
      await expect(box).toHaveValue(product.name);
      await expect(re.page.getByText(UUID_RE)).toHaveCount(0);
      await expectNoHorizontalOverflow(re.page);
      await re.page.screenshot({ path: `test-results/dec82/${vp.name}-line.png`, fullPage: true });
      expect(re.errors).toEqual([]);
      await re.context.close();
    });

    test(`admin adds and deactivates a received-back head at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const label = `E2E Check ${String(vp.width)} ${String(Date.now())}`;
      const admin = await asUser(browser, USERS.admin, '/outcome-heads');
      await admin.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(admin.page.getByTestId('outcome-heads')).toBeVisible({ timeout: 20_000 });
      await expectNoHorizontalOverflow(admin.page);

      await admin.page.getByRole('button', { name: 'Add head' }).click();
      const dialog = admin.page.getByRole('dialog');
      await dialog.getByLabel('Label').fill(label);
      const firstCat = dialog.locator('input[id^="ohead-cat-"]').first();
      await firstCat.check();
      await expectNoHorizontalOverflow(admin.page);
      await admin.page.screenshot({
        path: `test-results/dec82/${vp.name}-form.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: 'Create head' }).click();
      await expect(
        admin.page.getByRole('status').filter({ hasText: `Created ${label}` }),
      ).toBeVisible({
        timeout: 20_000,
      });

      const card = admin.page.getByRole('article').filter({ hasText: label });
      await expect(card).toBeVisible();
      await admin.page.screenshot({
        path: `test-results/dec82/${vp.name}-list.png`,
        fullPage: true,
      });
      await card.getByRole('button', { name: /^Deactivate / }).click();
      await expect(
        admin.page.getByRole('status').filter({ hasText: 'is now inactive' }),
      ).toBeVisible({
        timeout: 20_000,
      });
      await expect(admin.page.getByRole('article').filter({ hasText: label })).toHaveCount(0);
      expect(admin.errors).toEqual([]);
      await admin.context.close();
    });
  }
});
