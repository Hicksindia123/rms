import { expect, test } from '@playwright/test';

import { api, apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';
import { lockedGs } from './support/transfer_slips';

/**
 * DEC-81 (PRODUCTS.xlsx catalogue) against the REAL local stack, at 360 px and 1280 px.
 * Needs the business catalogue loaded locally (supabase/snippets/release_20261208_dec81_catalogue.sql);
 * skipped when it is not.
 * A Prismatic thermometer (A-01) Broken with Mercury goes to the OP store, is routed to Mercury
 * Extraction and received back: only "Mercury Receiving" is offered and it requires the weight
 * in grams. No console errors, no horizontal scroll.
 */
const OP_STORE = 'opstore@rms.local';
const PRODUCT = 'A-01 Akutem Thermometer';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  store: { id: string; code: string };
}
interface StoreItem {
  item_id: string;
  conditions: Array<{ field_id: string; field_code: string }>;
  allowed_departments: Array<{ field_id: string; code: string }>;
}

async function prismaticProduct(): Promise<string | null> {
  const rows = await api<Array<{ id: string; name: string }>>(
    USERS.aman,
    'GET',
    `/itemization/lookups/products?q=${encodeURIComponent('A-01')}&limit=20`,
  );
  return rows.find((r) => r.name === PRODUCT)?.id ?? null;
}

test.describe('DEC-81 catalogue: Mercury Receiving with weight', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`receive mercury with its weight at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const product = await prismaticProduct();
      test.skip(product === null, 'DEC-81 catalogue not loaded locally');
      const gs = await lockedGs(`HG${String(vp.width)}`, [
        [{ id: product ?? '', bucket: 'THP_BROKEN_WITH_MERCURY' }, 2],
      ]);
      const gen = await api<{ slips: Slip[] }>(
        USERS.ristore,
        'POST',
        '/transfer-slips',
        { gs_ids: [gs.id] },
        true,
      );
      const slip = gen.slips.find((s) => s.store.code === 'OP');
      if (!slip) throw new Error('expected an OP slip');
      await api(OP_STORE, 'POST', `/transfer-slips/${slip.id}/acknowledge`, {}, true);
      const view = await api<{ items: StoreItem[] }>(
        OP_STORE,
        'GET',
        `/department-routing/store/gs/${gs.id}`,
      );
      const item = view.items[0];
      if (!item) throw new Error('expected a store item');
      const dept = item.allowed_departments.find((d) => d.code === 'MERCURY_EXTRACTION');
      const cond = item.conditions.find((c) => c.field_code === 'THP_BROKEN_WITH_MERCURY');
      if (!dept || !cond) throw new Error('expected Mercury Extraction for Broken with Mercury');
      await api(
        OP_STORE,
        'POST',
        `/department-routing/store/gs/${gs.id}/route`,
        {
          store_id: slip.store.id,
          lines: [
            {
              gs_item_id: item.item_id,
              source_bucket_field_id: cond.field_id,
              department_field_id: dept.field_id,
              qty: 2,
            },
          ],
        },
        true,
      );

      const rec = await asUser(browser, OP_STORE, '/store-receiving');
      await rec.page.setViewportSize({ width: vp.width, height: vp.height });
      const receiving = rec.page.getByTestId('store-receiving');
      const card = receiving.getByRole('listitem').filter({ hasText: gs.gs_no }).first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await card.getByRole('button', { name: 'Receive' }).click();
      const dialog = rec.page.getByRole('dialog');
      await expect(dialog.getByText('Receive from Department')).toBeVisible({ timeout: 20_000 });
      await expect(dialog.getByLabel('Outcome').first().locator('option')).toHaveText([
        'Mercury Receiving',
      ]);
      const confirm = dialog.getByRole('button', { name: /Confirm receipt/ });
      await expect(dialog.getByText(/enter the weight in grams/)).toBeVisible();
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel('Weight (grams)').fill('12.5');
      await expect(confirm).toBeEnabled();
      await expectNoHorizontalOverflow(rec.page);
      await rec.page.screenshot({
        path: `test-results/dec81/${vp.name}-receive.png`,
        fullPage: true,
      });
      await confirm.click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });
      expect(rec.errors).toEqual([]);
      await rec.context.close();
    });
  }
});
