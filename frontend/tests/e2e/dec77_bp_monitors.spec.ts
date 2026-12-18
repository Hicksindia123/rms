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
import { lockedGs, productOf } from './support/transfer_slips';

/**
 * DEC-77 (BP Monitors) against the REAL local stack, at 360 px and 1280 px.
 * 1. Item addition: the Replacement Executive filters the product list by Category "BP Monitors" and
 *    sees the sub-categories "Digital BP Monitors" and "Old Model"; categorising a BP line offers
 *    the five BP conditions and the Packaging count.
 * 2. Received back: the RI store routes a BP line to a work department and receives it back; the
 *    outcome list shows only the three BP heads.
 * No console errors, no horizontal scroll.
 */
const RI_STORE = 'ristore@rms.local';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];
const BP_CONDITIONS = [
  'Broken / Damage - Body',
  'Broken / Damage - Screen / Display',
  'Dirty',
  'Scratched',
  'Visually OK (Sellable Condition)',
];
const BP_HEADS = ['Visually OK Working', 'Visually NOT OK but Working', 'Non-Working'];

interface Slip {
  id: string;
  store: { id: string; code: string };
}
interface RoutingView {
  items: Array<{
    item_id: string;
    is_mine: boolean;
    conditions: Array<{ field_id: string; current_qty: number }>;
    allowed_departments: Array<{ field_id: string; code: string }>;
  }>;
}

test.describe('DEC-77 BP Monitors', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`item addition and categorisation of a BP Monitor at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(180_000);
      const gs = await createGs(`BP${String(vp.width)}`);
      await unboxed(gs);
      const re = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      await re.page.setViewportSize({ width: vp.width, height: vp.height });
      const editor = re.page.getByTestId('line-editor');
      const category = editor.getByLabel('Filter by category');
      await expect(category.locator('option', { hasText: 'BP Monitors' })).toHaveCount(1, {
        timeout: 20_000,
      });
      await category.selectOption({ label: 'BP Monitors' });
      const sub = editor.getByLabel('Filter by sub-category');
      await expect(sub).toBeEnabled();
      await expect(sub.locator('option')).toContainText(['Digital BP Monitors', 'Old Model']);
      await sub.selectOption({ label: 'Old Model' });
      await expectNoHorizontalOverflow(re.page);
      await re.page.screenshot({
        path: `test-results/dec77/${vp.name}-filters.png`,
        fullPage: true,
      });
      await re.context.close();

      // Categorisation of an N-825 line: BP conditions + Packaging count.
      const bp = await productOf('BP_MONITORS');
      await addItem(gs.id, bp.id, 2, 2);
      await api(
        USERS.aman,
        'POST',
        `/gs/${gs.id}/itemization/return-choice`,
        { category_code: 'RO' },
        true,
      );
      await expect.poll(() => gsStatus(gs.id)).toBe('CATEGORISATION');
      const cat = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      await cat.page.setViewportSize({ width: vp.width, height: vp.height });
      await cat.page.getByRole('button', { name: 'Edit line 1' }).click();
      const split = cat.page.getByTestId('line-split-editor');
      for (const label of BP_CONDITIONS) {
        await expect(split.getByLabel(label, { exact: true })).toBeVisible();
      }
      await expect(split.getByLabel('Packaging', { exact: true })).toBeVisible();
      await split.getByLabel('Broken / Damage - Screen / Display', { exact: true }).fill('2');
      await split.getByLabel('Packaging', { exact: true }).fill('1');
      await expect(cat.page.getByTestId('split-total')).toHaveText('Split 2 / Physical 2');
      await expectNoHorizontalOverflow(cat.page);
      await cat.page.screenshot({
        path: `test-results/dec77/${vp.name}-categorise.png`,
        fullPage: true,
      });
      await cat.page.getByRole('button', { name: 'Save line' }).click();
      await expect(cat.page.getByTestId('lock-categorisation')).toBeEnabled({ timeout: 20_000 });
      expect([...re.errors, ...cat.errors]).toEqual([]);
      await cat.context.close();
    });

    test(`the RI store receives a BP Monitor back at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const bp = await productOf('BP_MONITORS');
      const gs = await lockedGs(`BPR${String(vp.width)}`, [[bp, 2]]);
      const gen = await api<{ slips: Slip[] }>(
        USERS.ristore,
        'POST',
        '/transfer-slips',
        { gs_ids: [gs.id] },
        true,
      );
      const slip = gen.slips.find((s) => s.store.code === 'RI');
      if (!slip) throw new Error('expected an RI slip');
      await api(RI_STORE, 'POST', `/transfer-slips/${slip.id}/acknowledge`, {}, true);
      const view = await api<RoutingView>(RI_STORE, 'GET', `/department-routing/store/gs/${gs.id}`);
      const item = view.items.find((i) => i.is_mine);
      if (!item) throw new Error('expected an RI item');
      expect(item.allowed_departments.map((d) => d.code).sort()).toEqual(
        ['CLEANING', 'REPAIR', 'STORE', 'WASTE_MANAGEMENT'].sort(),
      );
      const repair = item.allowed_departments.find((d) => d.code === 'REPAIR');
      if (!repair) throw new Error('expected Repairing / Technician');
      await api(
        RI_STORE,
        'POST',
        `/department-routing/store/gs/${gs.id}/route`,
        {
          store_id: slip.store.id,
          lines: item.conditions
            .filter((c) => c.current_qty > 0)
            .map((c) => ({
              gs_item_id: item.item_id,
              source_bucket_field_id: c.field_id,
              department_field_id: repair.field_id,
              qty: c.current_qty,
            })),
        },
        true,
      );
      await expect.poll(() => gsStatus(gs.id)).toBe('STORE_PROCESSING');

      const ri = await asUser(browser, RI_STORE, '/store-receiving');
      await ri.page.setViewportSize({ width: vp.width, height: vp.height });
      const page = ri.page.getByTestId('store-receiving');
      const card = page.getByRole('listitem').filter({ hasText: gs.gs_no }).first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await card.getByRole('button', { name: 'Receive' }).click();
      const dialog = ri.page.getByRole('dialog');
      await expect(dialog.getByText('Receive from Department')).toBeVisible({ timeout: 20_000 });
      const outcome = dialog.getByLabel('Outcome').first();
      await expect(outcome.locator('option')).toHaveText(BP_HEADS);
      await outcome.selectOption({ label: 'Visually NOT OK but Working' });
      await dialog.getByLabel('Condition after work').first().selectOption({ label: 'Scratched' });
      await expectNoHorizontalOverflow(ri.page);
      await ri.page.screenshot({
        path: `test-results/dec77/${vp.name}-receive.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: /Confirm receipt \(2 pcs\)/ }).click();
      await expect(page.getByText(/Receipt recorded for/)).toBeVisible({ timeout: 20_000 });
      const after = await api<{ stores: Array<{ store_code: string; status: string }> }>(
        RI_STORE,
        'GET',
        `/department-routing/store/gs/${gs.id}`,
      );
      expect(after.stores.find((s) => s.store_code === 'RI')?.status).toBe('READY_FOR_ANALYSIS');
      expect(ri.errors).toEqual([]);
      await ri.context.close();
    });
  }
});
