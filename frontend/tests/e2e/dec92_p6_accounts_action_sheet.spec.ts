import { expect, test } from '@playwright/test';

import {
  api,
  apiAvailable,
  asUser,
  expectNoHorizontalOverflow,
  gsStatus,
  USERS,
} from './support/stack';
import { lockedGs, productOf } from './support/transfer_slips';

/**
 * DEC-92 P6 (user spec 2026-12-18, step 10) against the REAL local stack at 360 px and 1280 px.
 * Setup through the API: a DMT goods slip (3 pcs, RI verdict all Allowed) reaches store DT, is
 * routed "Issue to Store" and analysed: per condition group 1 pc Send Repaired, the rest Send New.
 * In the browser Accounts opens the Accounts Action Sheet, finds the goods slip, sees Received /
 * Sending New / Issuing CN / Sending Repaired / Other per item, opens the one-GS sheet and
 * downloads the CSV. No console errors, no horizontal scroll.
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
interface RoutingView {
  items: Array<{
    item_id: string;
    is_mine: boolean;
    conditions: Array<{ field_id: string; current_qty: number }>;
    allowed_departments: Array<{ field_id: string; code: string; is_no_work: boolean }>;
  }>;
}
interface AnalysisView {
  items: Array<{
    gs_item_id: string;
    is_mine: boolean;
    groups: Array<{ condition_field_id: string | null; qty: number }>;
  }>;
}

/** A goods slip whose DT part is analysed; returns the expected column totals. */
async function analysed(
  tag: string,
): Promise<{ id: string; gs_no: string; sendNew: number; repaired: number }> {
  const dmt = await productOf('DMT');
  const gs = await lockedGs(tag, [[dmt, 3]]);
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
  const item = view.items.find((i) => i.is_mine);
  const noWork = item?.allowed_departments.find((d) => d.is_no_work);
  if (!item || !noWork) throw new Error('expected a DT item with "Issue to Store"');
  await api(
    DT_STORE,
    'POST',
    `/department-routing/store/gs/${gs.id}/route`,
    {
      store_id: dtSlip.store.id,
      lines: item.conditions
        .filter((c) => c.current_qty > 0)
        .map((c) => ({
          gs_item_id: item.item_id,
          source_bucket_field_id: c.field_id,
          department_field_id: noWork.field_id,
          qty: c.current_qty,
        })),
    },
    true,
  );
  const analysis = await api<AnalysisView>(DT_STORE, 'GET', `/store-analysis/gs/${gs.id}`);
  let sendNew = 0;
  let repaired = 0;
  const lines = analysis.items
    .filter((i) => i.is_mine)
    .flatMap((i) =>
      i.groups
        .filter((g) => g.qty > 0)
        .map((g) => {
          repaired += 1;
          sendNew += g.qty - 1;
          return {
            gs_item_id: i.gs_item_id,
            condition_field_id: g.condition_field_id,
            decisions: [
              { action_code: 'SEND_REPAIRED', qty: 1 },
              ...(g.qty > 1 ? [{ action_code: 'SEND_NEW', qty: g.qty - 1 }] : []),
            ],
          };
        }),
    );
  await api(
    DT_STORE,
    'POST',
    `/store-analysis/gs/${gs.id}/submit`,
    { store_id: dtSlip.store.id, lines },
    true,
  );
  await expect.poll(() => gsStatus(gs.id)).toBe('ACCOUNTS_PENDING');
  return { ...gs, sendNew, repaired };
}

test.describe('DEC-92 P6 Accounts Action Sheet', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`Accounts reads the sheet of a goods slip at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const gs = await analysed(`D92S${String(vp.width)}`);

      const a = await asUser(browser, USERS.accounts, '/ac-action-sheet');
      await a.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(a.page.getByRole('heading', { name: 'Accounts Action Sheet' })).toBeVisible({
        timeout: 20_000,
      });
      await a.page.getByLabel('GS no. or party').fill(gs.gs_no);
      await a.page.getByRole('button', { name: 'Show' }).click();
      const card = a.page.getByTestId('sheet-gs').filter({ hasText: gs.gs_no });
      await expect(card).toHaveCount(1, { timeout: 20_000 });
      const item = card.getByTestId('sheet-item').first();
      await expect(item.getByTestId('sheet-received')).toContainText('Received Qty3');
      await expect(item.getByTestId('sheet-SEND_NEW')).toContainText(
        `Sending New Qty${String(gs.sendNew)}`,
      );
      await expect(item.getByTestId('sheet-ISSUE_CN')).toContainText('Issuing CN Qty0');
      await expect(item.getByTestId('sheet-SEND_REPAIRED')).toContainText(String(gs.repaired));
      await expect(item.getByTestId('sheet-other')).toContainText('0');
      await expectNoHorizontalOverflow(a.page);
      const open = card.getByRole('button', { name: 'Open' });
      expect((await open.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await a.page.screenshot({
        path: `test-results/dec92/${vp.name}-p6-sheet.png`,
        fullPage: true,
      });

      // CSV of the filtered list.
      const download = a.page.waitForEvent('download');
      await a.page.getByRole('button', { name: 'CSV' }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^accounts-action-sheet_.*\.csv$/);

      // One goods slip.
      await open.click();
      await expect(a.page).toHaveURL(new RegExp(`/ac-action-sheet/${gs.id}`));
      await expect(a.page.getByTestId('sheet-gs')).toHaveCount(1, { timeout: 20_000 });
      await expect(a.page.getByLabel('From (gate entry)')).toHaveCount(0);
      await expectNoHorizontalOverflow(a.page);
      await a.page.screenshot({
        path: `test-results/dec92/${vp.name}-p6-sheet-gs.png`,
        fullPage: true,
      });
      expect(a.errors).toEqual([]);
      await a.context.close();
    });
  }
});
