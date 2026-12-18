import { expect, test } from '@playwright/test';

import {
  addItem,
  api,
  apiAvailable,
  asUser,
  createGs,
  expectNoHorizontalOverflow,
  gsStatus,
  productId,
  unboxed,
  USERS,
} from './support/stack';

/**
 * DEC-88 against the REAL local stack, at 360 px (phone) and 1280 px (desktop): the Replacement
 * Executive records a Complete Sales Return (no categorisation) → the GS waits for its transfer
 * slip → the slips are generated and acknowledged → each Intermediate Store reviews its pieces
 * and issues them to the store → the GS goes to Accounts for the credit note. No console errors,
 * no horizontal scroll, touch targets ≥ 44 px.
 */
const DT_STORE = 'dtstore@rms.local';
const RI_STORE = 'ristore@rms.local';
const DT_PRODUCT = process.env.RMS_E2E_DT_PRODUCT ?? 'ITM-00165';
const RI_PRODUCT = process.env.RMS_E2E_RI_PRODUCT ?? 'ITM-00001';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  store: { code: string };
}

async function touchTarget(page: import('@playwright/test').Page, testId: string): Promise<void> {
  // Polled: a dialog scales in, so its buttons measure smaller until the animation ends.
  await expect
    .poll(async () => (await page.getByTestId(testId).first().boundingBox())?.height ?? 0, {
      message: `${testId} is a ≥ 44 px touch target`,
    })
    .toBeGreaterThanOrEqual(44);
}

test.describe('DEC-88 Complete Sales Return → stores → Accounts', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`Complete Sales Return journey at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const gs = await createGs(`CSR${String(vp.width)}`);
      await unboxed(gs);
      await addItem(gs.id, await productId(DT_PRODUCT), 3, 3);
      await addItem(gs.id, await productId(RI_PRODUCT), 2, 2);

      // a) Items → Next → popup "Complete Sales Return" → straight to the transfer slips.
      const re = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      await re.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(re.page.getByText(gs.gs_no)).toBeVisible();
      await re.page.getByTestId('items-next').click();
      const dialog = re.page.getByRole('dialog');
      await dialog.getByLabel('Complete Sales Return', { exact: true }).check();
      await re.page.getByTestId('return-choice-confirm').click();
      await expect(re.page.getByTestId('csr-to-stores')).toContainText(
        'Waiting for the transfer slip',
      );
      await expect.poll(() => gsStatus(gs.id)).toBe('PENDING_TRANSFER_SLIP');
      await expectNoHorizontalOverflow(re.page);
      await re.page.screenshot({ path: `test-results/dec88/${vp.name}-1-csr.png`, fullPage: true });

      // The Executive sees it on the pending list, marked Complete Sales Return.
      await re.page.goto('/#/transfer-slips');
      const row = re.page.locator('li, article, tr').filter({ hasText: gs.gs_no }).first();
      await expect(row.getByTestId('pending-gs-csr')).toBeVisible();
      await expectNoHorizontalOverflow(re.page);
      await re.page.screenshot({
        path: `test-results/dec88/${vp.name}-2-pending.png`,
        fullPage: true,
      });
      expect(re.errors).toEqual([]);
      await re.context.close();

      // b) Slips generated (Executive) and the DT slip acknowledged (API set-up).
      const gen = await api<{ slips: Slip[] }>(
        USERS.ristore,
        'POST',
        '/transfer-slips',
        { gs_ids: [gs.id] },
        true,
      );
      const slip = (code: string) => gen.slips.find((s) => s.store.code === code)?.id ?? '';
      await api(DT_STORE, 'POST', `/transfer-slips/${slip('DT')}/acknowledge`, {}, true);

      // c) DT reviews its pieces and issues them to the store.
      const dt = await asUser(browser, DT_STORE, `/store-analysis/${gs.id}`);
      await dt.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(dt.page.getByTestId('csr-issue')).toBeVisible();
      await expect(dt.page.getByTestId('csr-note')).toContainText('working and sellable');
      await expectNoHorizontalOverflow(dt.page);
      await touchTarget(dt.page, 'csr-issue-open');
      await dt.page.screenshot({
        path: `test-results/dec88/${vp.name}-3-store.png`,
        fullPage: true,
      });
      await dt.page.getByTestId('csr-issue-open').click();
      await touchTarget(dt.page, 'csr-issue-confirm');
      await dt.page.getByLabel('Remarks (optional)').fill('Checked, all sellable');
      await dt.page.getByTestId('csr-issue-confirm').click();
      await expect(dt.page.getByText(/issued to the store/).first()).toBeVisible();
      await expect(dt.page.getByTestId('csr-issue-open')).toHaveCount(0);
      await expectNoHorizontalOverflow(dt.page);
      await dt.page.screenshot({
        path: `test-results/dec88/${vp.name}-4-dt-issued.png`,
        fullPage: true,
      });
      expect(dt.errors).toEqual([]);
      await dt.context.close();

      // d) RI acknowledges and issues: the GS goes to Accounts.
      await api(RI_STORE, 'POST', `/transfer-slips/${slip('RI')}/acknowledge`, {}, true);
      const ri = await asUser(browser, RI_STORE, `/store-analysis/${gs.id}`);
      await ri.page.setViewportSize({ width: vp.width, height: vp.height });
      await ri.page.getByTestId('csr-issue-open').click();
      await ri.page.getByTestId('csr-issue-confirm').click();
      await expect(ri.page.getByText(/at Accounts for the credit note/)).toBeVisible();
      await expect.poll(() => gsStatus(gs.id)).toBe('ACCOUNTS_PENDING');
      await expectNoHorizontalOverflow(ri.page);
      await ri.page.screenshot({
        path: `test-results/dec88/${vp.name}-5-accounts.png`,
        fullPage: true,
      });
      expect(ri.errors).toEqual([]);
      await ri.context.close();

      // Accounts sees the GS with a Credit Note to enter (no Challan).
      const acc = await asUser(browser, USERS.accounts, `/accounts-entry/${gs.id}`);
      await acc.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(acc.page.getByText(gs.gs_no).first()).toBeVisible();
      await expectNoHorizontalOverflow(acc.page);
      await acc.page.screenshot({
        path: `test-results/dec88/${vp.name}-6-ac-entry.png`,
        fullPage: true,
      });
      expect(acc.errors).toEqual([]);
      await acc.context.close();
    });
  }
});
