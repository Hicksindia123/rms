import { expect, test } from '@playwright/test';

import { api, apiAvailable, asUser, expectNoHorizontalOverflow, USERS } from './support/stack';
import { lockedGs } from './support/transfer_slips';

/**
 * DEC-100 (user request 2026-12-26) against the REAL local stack at 360 px and 1280 px. Needs the
 * business catalogue (DEC-87 ... DEC-98 snippets + DEC-100 system heads); skipped when it is not.
 * Store DT routes 3 Digital Thermometers to the Technician (API). The Technician counts 2 and sends
 * the difference to the store; the DT user sees it on Store Receiving and corrects the note (1 piece
 * back to the store); the Technician sees the answer, counts 2 and receives. No console errors, no
 * horizontal scroll.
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
    conditions: Array<{ field_id: string; field_code: string }>;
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

test.describe('DEC-100 store count correction', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`Technician sends the difference, store corrects at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const product = await digitalThermometer();
      test.skip(product === null, 'business catalogue not loaded locally');
      const gs = await lockedGs(`D100${String(vp.width)}`, [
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
      const cond = item?.conditions.find((c) => c.field_code === COND);
      const repair = item?.allowed_departments.find((d) => d.code === 'REPAIR');
      if (!item || !cond || !repair) throw new Error('expected Visually Ok and the Technician');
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
              // DEC-101: Visually Ok Digital Thermometers go to the Technician for Inspection.
              sub_reason_code: 'INSPECTION',
            },
          ],
        },
        true,
      );

      // --- the Technician counts 2 and sends the difference -----------------------------------
      const tech = await asUser(browser, USERS.tech, '/department-work');
      await tech.page.setViewportSize({ width: vp.width, height: vp.height });
      const card = () =>
        tech.page.getByTestId('department-work-item').filter({ hasText: gs.gs_no }).first();
      await expect(card()).toBeVisible({ timeout: 20_000 });
      await card().getByRole('button', { name: 'Acknowledge goods' }).click();
      const ack = tech.page.getByRole('alertdialog');
      await ack.getByRole('spinbutton', { name: /^Counted, item 1/ }).fill('2');
      await expect(ack.getByTestId('count-difference')).toBeVisible();
      await expectNoHorizontalOverflow(tech.page);
      await tech.page.screenshot({
        path: `test-results/dec100/${vp.name}-difference.png`,
        fullPage: true,
      });
      await ack.getByRole('button', { name: 'Send the difference to the store' }).click();
      await expect(card().getByTestId('count-dispute-open')).toBeVisible({ timeout: 20_000 });
      expect(tech.errors).toEqual([]);
      await tech.context.close();

      // --- the store corrects the note -----------------------------------------------------------
      const store = await asUser(browser, DT_STORE, `/store-receiving/${gs.id}`);
      await store.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(store.page.getByTestId('din-count-dispute').first()).toContainText(
        'sent 3, counted 2',
        { timeout: 20_000 },
      );
      await expectNoHorizontalOverflow(store.page);
      await store.page.getByRole('button', { name: 'Correct the note' }).first().click();
      const dlg = store.page.getByRole('alertdialog');
      await expect(dlg).toContainText('1 back to the store (route again)');
      await store.page.screenshot({
        path: `test-results/dec100/${vp.name}-store-correct.png`,
        fullPage: true,
      });
      await dlg.getByRole('button', { name: 'Correct the note' }).click();
      await expect(store.page.getByText(/corrected\. The department counts/)).toBeVisible({
        timeout: 20_000,
      });
      expect(store.errors).toEqual([]);
      await store.context.close();

      // --- the Technician sees the answer, counts 2 and receives -------------------------------------
      const back = await asUser(browser, USERS.tech, '/department-work');
      await back.page.setViewportSize({ width: vp.width, height: vp.height });
      const card2 = back.page
        .getByTestId('department-work-item')
        .filter({ hasText: gs.gs_no })
        .first();
      await expect(card2.getByTestId('count-dispute-resolved')).toContainText(
        'The store corrected the note',
        { timeout: 20_000 },
      );
      await card2.getByRole('button', { name: 'Acknowledge goods' }).click();
      const ack2 = back.page.getByRole('alertdialog');
      await ack2.getByRole('spinbutton', { name: /^Counted, item 1/ }).fill('2');
      await ack2.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(back.page.getByTestId('department-work-done')).toContainText('acknowledged', {
        timeout: 20_000,
      });
      await expectNoHorizontalOverflow(back.page);
      expect(back.errors).toEqual([]);
      await back.context.close();
    });
  }
});
