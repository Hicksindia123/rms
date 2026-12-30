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
 * DEC-92 P1 (user spec + answers 2026-12-18) against the REAL local stack at 360 px and 1280 px.
 * The Intermediate Store user RI (ristore@rms.local) generates the transfer slip of a goods slip
 * whose item belongs to his own store, opens it from "Acknowledge Transfer Slips" and acknowledges
 * it himself (segregation of duties waived for a slip addressed to his own store). The Replacement
 * Executive no longer sees Transfer Slips in the menu. The seed maps PRISMATIC to OP; the test
 * moves it to RI through the Admin API for its run and restores it afterwards.
 * No console errors, no horizontal scroll, touch targets >= 44 px.
 */
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  sheet_no: string;
  slip_no: string;
  store: { code: string };
}
interface StoreRow {
  id: string;
  code: string;
}
interface Mapping {
  category_ids: string[];
  subcategory_ids: string[];
}

async function prismaticAtRi(): Promise<() => Promise<void>> {
  const stores = await api<StoreRow[]>(USERS.admin, 'GET', '/admin/intermediate-stores');
  const ri = stores.find((s) => s.code === 'RI');
  const op = stores.find((s) => s.code === 'OP');
  if (!ri || !op) throw new Error('expected the OP and RI stores');
  const cats = await api<Array<{ id: string; code: string }>>(
    USERS.aman,
    'GET',
    '/itemization/lookups/categories',
  );
  const prismatic = cats.find((c) => c.code === 'PRISMATIC')?.id ?? '';
  const before = {
    op: await api<Mapping>(USERS.admin, 'GET', `/admin/intermediate-stores/${op.id}/mapping`),
    ri: await api<Mapping>(USERS.admin, 'GET', `/admin/intermediate-stores/${ri.id}/mapping`),
  };
  await api(USERS.admin, 'PUT', `/admin/intermediate-stores/${ri.id}/mapping`, {
    category_ids: [...before.ri.category_ids, prismatic],
    subcategory_ids: before.ri.subcategory_ids,
    reassign: true,
    reason: 'DEC-92 E2E: RI store test products',
  });
  return async () => {
    await api(USERS.admin, 'PUT', `/admin/intermediate-stores/${op.id}/mapping`, {
      ...before.op,
      reassign: true,
      reason: 'DEC-92 E2E: restore the default mapping',
    });
    await api(USERS.admin, 'PUT', `/admin/intermediate-stores/${ri.id}/mapping`, {
      ...before.ri,
      reassign: true,
      reason: 'DEC-92 E2E: restore the default mapping',
    });
  };
}

test.describe('DEC-92 RI generates and acknowledges own transfer slips', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`RI generates and self-acknowledges at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const restore = await prismaticAtRi();
      try {
        const prism = await productOf('PRISMATIC');
        // DEC-92 P2: RI's Allowed / Not Allowed is still open after the lock.
        const gs = await lockedGs(`D92${String(vp.width)}`, [[prism, 2]], 'none');

        // The menu (DB-driven, /me/journey): Transfer Slips left the Executive and opened for RI.
        type Journey = { entries: Array<{ code: string }> };
        const codes = async (email: string) =>
          (await api<Journey>(email, 'GET', '/me/journey')).entries.map((e) => e.code);
        expect(await codes(USERS.aman)).not.toContain('TRANSFER_SLIPS');
        expect(await codes(USERS.ristore)).toContain('TRANSFER_SLIPS');

        // P2: the Transfer Slips list blocks the goods slip until RI finalises the verdict.
        const ri0 = await asUser(browser, USERS.ristore, '/transfer-slips');
        await ri0.page.setViewportSize({ width: vp.width, height: vp.height });
        const card = ri0.page.getByTestId('pending-gs').filter({ hasText: gs.gs_no });
        await expect(card.getByTestId('pending-gs-verdict-open')).toBeVisible({ timeout: 20_000 });
        await expect(card.getByRole('checkbox', { name: `Select ${gs.gs_no}` })).toBeDisabled();
        await expectNoHorizontalOverflow(ri0.page);
        await card.getByRole('button', { name: 'Allowed / Not Allowed' }).click();

        // The verdict screen: 1 of 2 pieces Not Allowed, finalise.
        await expect(ri0.page.getByTestId('item-verdict-page')).toBeVisible({ timeout: 20_000 });
        await expect(ri0.page.getByTestId('verdict-line')).toHaveCount(1);
        const inc = ri0.page.getByRole('button', { name: /^Increase Not Allowed pieces/ });
        expect((await inc.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        await inc.click();
        await expect(ri0.page.getByTestId('verdict-totals')).toHaveText(
          '1 Allowed · 1 Not Allowed',
        );
        await expectNoHorizontalOverflow(ri0.page);
        await ri0.page.screenshot({
          path: `test-results/dec92/${vp.name}-verdict.png`,
          fullPage: true,
        });
        await ri0.page.getByRole('button', { name: 'Finalise' }).click();
        await ri0.page.getByRole('alertdialog').getByRole('button', { name: 'Finalise' }).click();
        await expect(ri0.page.getByTestId('verdict-saved')).toBeVisible({ timeout: 20_000 });
        await ri0.page.getByRole('button', { name: 'Back to Transfer Slips' }).click();
        const done = ri0.page.getByTestId('pending-gs').filter({ hasText: gs.gs_no });
        await expect(done.getByTestId('pending-gs-verdict-done')).toBeVisible({ timeout: 20_000 });
        await expect(done.getByRole('checkbox', { name: `Select ${gs.gs_no}` })).toBeEnabled();
        expect(ri0.errors).toEqual([]);
        await ri0.context.close();

        const gen = await api<{ slips: Slip[] }>(
          USERS.ristore,
          'POST',
          '/transfer-slips',
          { gs_ids: [gs.id] },
          true,
        );
        const slip = gen.slips.find((s) => s.store.code === 'RI');
        if (!slip) throw new Error('expected an RI slip');

        const ri = await asUser(browser, USERS.ristore, '/transfer-slips/acknowledge');
        await ri.page.setViewportSize({ width: vp.width, height: vp.height });
        const list = ri.page.getByTestId('slip-list');
        const sheet = list.getByTestId('slip-sheet').filter({ hasText: slip.sheet_no });
        await expect(sheet).toBeVisible({ timeout: 20_000 });
        await expectNoHorizontalOverflow(ri.page);
        await sheet.getByRole('button', { name: /Intermediate Store RI/ }).click();
        const ack = ri.page.getByRole('button', { name: /Acknowledge receipt/ });
        expect((await ack.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        await ack.click();
        const dialog = ri.page.getByRole('dialog');
        await expect(dialog).toContainText('2 pc');
        await dialog.getByRole('button', { name: 'Confirm receipt' }).click();
        await expect(ri.page.getByText(/acknowledged\. The goods are now in/)).toBeVisible({
          timeout: 20_000,
        });
        expect(await gsStatus(gs.id)).toBe('STORE_ACKNOWLEDGED');
        await expectNoHorizontalOverflow(ri.page);
        await ri.page.screenshot({
          path: `test-results/dec92/${vp.name}-ri-ack.png`,
          fullPage: true,
        });
        expect(ri.errors).toEqual([]);
        await ri.context.close();
      } finally {
        await restore();
      }
    });
  }
});
