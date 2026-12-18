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
 * DEC-92 P2b (user spec 2026-12-18, section 4) against the REAL local stack at 360 px and 1280 px.
 * RI decides 1 of 3 DMT pieces Not Allowed; the goods go to store DT (User 2), which routes them
 * ("Issue to Store") and submits its analysis keeping RI's verdict (API setup). The party objects:
 * RI (ristore@rms.local, not a DT user) opens the goods slip's analysis, sends the Not Allowed piece
 * to Management with the proposal Issue CN while the goods slip is at Accounts; the request is open
 * and the goods slip goes back to Management. No console errors, no
 * horizontal scroll.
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
    allowed_departments: Array<{ field_id: string; is_no_work: boolean }>;
  }>;
}
interface AnalysisView {
  items: Array<{
    gs_item_id: string;
    is_mine: boolean;
    store_id: string;
    groups: Array<{ condition_field_id: string | null; qty: number }>;
  }>;
}

async function analysedByDt(tag: string): Promise<{ id: string; gs_no: string }> {
  const dmt = await productOf('DMT');
  const gs = await lockedGs(tag, [[dmt, 3]], { [dmt.id]: 1 });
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
  // DT keeps RI's verdict: 1 Not Allowed, the rest Send New (one condition of 3 pieces).
  const state = await api<AnalysisView>(DT_STORE, 'GET', `/store-analysis/gs/${gs.id}`);
  const mine = state.items.find((i) => i.is_mine);
  if (!mine) throw new Error('expected the DT item');
  let na = 1;
  await api(
    DT_STORE,
    'POST',
    `/store-analysis/gs/${gs.id}/submit`,
    {
      store_id: mine.store_id,
      remarks: 'checked',
      lines: mine.groups.map((g) => {
        const n = Math.min(na, g.qty);
        na -= n;
        return {
          gs_item_id: mine.gs_item_id,
          condition_field_id: g.condition_field_id,
          decisions: [
            ...(n ? [{ action_code: 'NOT_ALLOWED', qty: n }] : []),
            ...(g.qty - n ? [{ action_code: 'SEND_NEW', qty: g.qty - n }] : []),
          ],
        };
      }),
    },
    true,
  );
  return gs;
}

test.describe('DEC-92 P2b RI sends a party objection for another store item', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`RI sends a Not Allowed piece for a Credit Note at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const gs = await analysedByDt(`D92B${String(vp.width)}`);
      // Nothing for Management: the goods slip went straight to Accounts (DEC-71).
      expect(await gsStatus(gs.id)).toBe('ACCOUNTS_PENDING');

      const ri = await asUser(browser, USERS.ristore, `/store-analysis/${gs.id}`);
      await ri.page.setViewportSize({ width: vp.width, height: vp.height });
      const page = ri.page.getByTestId('store-analysis-gs');
      await expect(page.getByRole('heading', { name: `Analysis ${gs.gs_no}` })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId('ri-verdict').first()).toContainText('1 Not Allowed');
      const send = ri.page.getByRole('button', { name: 'Send for Management approval' });
      expect((await send.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await expectNoHorizontalOverflow(ri.page);
      await send.click();

      const dialog = ri.page.getByRole('dialog');
      const row = dialog
        .locator('[data-testid^="mgmt-pick-"]')
        .filter({ hasText: 'Currently Not Allowed' })
        .first();
      await row.getByRole('spinbutton').fill('1');
      await row.getByRole('radio', { name: 'Issue CN' }).click();
      await dialog.getByLabel('Note for Management (optional)').fill('Party objects; wants a CN');
      await ri.page.screenshot({
        path: `test-results/dec92/${vp.name}-p2b-send.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();

      await expect(page.getByTestId('approval-request')).toContainText('Not Allowed → Issue CN', {
        timeout: 20_000,
      });
      // The objection withdraws the Replacement Slip: back to Management (DEC-71 reopen).
      await expect.poll(() => gsStatus(gs.id)).toBe('ANALYSIS_COMPLETED');
      await expectNoHorizontalOverflow(ri.page);
      await ri.page.screenshot({
        path: `test-results/dec92/${vp.name}-p2b-sent.png`,
        fullPage: true,
      });
      expect(ri.errors).toEqual([]);
      await ri.context.close();
    });
  }
});
