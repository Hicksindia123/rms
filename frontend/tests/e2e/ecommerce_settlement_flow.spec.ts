import { expect, test, type Page } from '@playwright/test';

import { apiAvailable, asUser, expectNoHorizontalOverflow } from './support/stack';

/**
 * DEC-76 / DEC-102 against the REAL local stack (API + Supabase Storage), at 360 px (phone) and
 * 1280 px (desktop): the whole E-Commerce return settlement.
 *
 *  1. Gate (ECOM_GATE): order A (DEC-91: two products in one return: our product qty 2 and a
 *     different item qty 1, Ticket Raise) and order B (a different product, qty 1, no ticket), both
 *     Amazon.
 *  2. E-Commerce Executive (TICKET_HANDLER): raises A's ticket, follows it up, records the claim and
 *     closes it with "Refund 2" / "Free Replacement 1" per product; Portal Check of B: "Free Replacement 1".
 *  3. E-Commerce Accounts (ECOM_ACCOUNTS): A's refund is there at once; issues its credit note
 *     (DEC-102: one per order, before the goods). B (free replacement) never appears.
 *  4. DEC-121: the executive sees the goods of the date; RI has nothing to do before the handover.
 *  5. The detail of A shows the credit note and that its goods are not issued yet.
 * No console errors, no horizontal scroll at either width.
 */
const GATE = 'ecomgate@rms.local';
const EXEC = 'tickets@rms.local';
const RI = 'ristore@rms.local';
const ACCOUNTS = 'ecomaccounts@rms.local';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

async function recordReturn(
  page: Page,
  opts: { orderId: string; ours: boolean; qty: number; ticket: boolean; extra?: string },
): Promise<string> {
  await page.getByLabel(/Platform/).selectOption({ label: 'Amazon' });
  await page.getByLabel(/Order ID/).fill(opts.orderId);
  if (opts.ours) {
    await page.getByLabel('Our Product').check();
    await page.getByRole('textbox', { name: 'Product' }).fill('a');
    await page.getByRole('listbox').getByRole('option').first().click();
  } else {
    await page.getByLabel('Different Product').check();
    await page.getByLabel(/Different Product Name/).fill('Empty box with a brick');
  }
  await page.getByLabel(/^Qty/).fill(String(opts.qty));
  // DEC-121: every piece gets its quality.
  if (opts.ours) await page.getByLabel('Good', { exact: true }).fill(String(opts.qty));
  else await page.getByLabel(/^Wrong/).check();
  if (opts.extra) {
    // DEC-91: a second product of the same order id, in the same return.
    await page.getByTestId('ecom-add-item').click();
    const second = page.getByTestId('ecom-item-2');
    await second.getByLabel('Different Product').check();
    await second.getByLabel(/Different Product Name/).fill(opts.extra);
    await second.getByLabel('Other Brand', { exact: true }).check();
    await expect(page.getByTestId('ecom-items-total')).toContainText('2 product(s)');
    await expectNoHorizontalOverflow(page);
  }
  await page.getByLabel(opts.ticket ? 'Ticket Raise' : 'Issue to Checking Department').check();
  await page.getByTestId('ecom-record').click();
  const success = page.getByTestId('ecom-success');
  await expect(success).toBeVisible({ timeout: 60_000 });
  const returnNo = (await success.locator('p').first().innerText()).trim();
  expect(returnNo).toMatch(/^ECR\//);
  return returnNo;
}

test.describe('E-Commerce settlement: executive → accounts (refund CN) → RI ledger', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`full settlement at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const stamp = `${String(vp.width)}-${String(Date.now()).slice(-6)}`;
      const orderA = `S76A-${stamp}`;
      const orderB = `S76B-${stamp}`;
      const size = async (p: Page) => {
        await p.setViewportSize({ width: vp.width, height: vp.height });
      };

      // 1. Gate entry.
      const gate = await asUser(browser, GATE, '/ecom-returns/new');
      await size(gate.page);
      const returnA = await recordReturn(gate.page, {
        orderId: orderA,
        ours: true,
        qty: 2,
        ticket: true,
        extra: 'Coffee mug of another seller',
      });
      await expect(gate.page.getByTestId('ecom-success')).toContainText('Coffee mug');
      await gate.page.getByRole('button', { name: 'Record another' }).click();
      const returnB = await recordReturn(gate.page, {
        orderId: orderB,
        ours: false,
        qty: 1,
        ticket: false,
      });
      await expect(gate.page.getByTestId('ecom-success')).toContainText('Portal Check Pending');

      // 2. E-Commerce Executive: ticket of A (raise, follow-up, claim, close with Refund 2).
      const exec = await asUser(browser, EXEC, '/ecom-tickets');
      await size(exec.page);
      const card = exec.page.getByTestId(`ticket-${returnA}`);
      await expect(card).toBeVisible();
      await expect(card).toContainText('2 products');
      // One click copies the order id for the platform portal.
      await exec.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await card.getByRole('button', { name: 'Copy Order ID' }).click();
      await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
      expect(await exec.page.evaluate(() => navigator.clipboard.readText())).toBe(orderA);
      await card.getByTestId('ticket-raise').click();
      await expect(card).toContainText('Ticket Raised');
      await card.getByTestId('ticket-follow-up').click();
      await exec.page
        .getByRole('dialog')
        .getByLabel(/What happened/)
        .fill('Asked for an update');
      await exec.page.getByTestId('follow-up-save').click();
      await expect(card.getByTestId('ticket-follow-ups')).toContainText('1 follow-up');
      await card.getByTestId('ticket-respond').click();
      let dialog = exec.page.getByRole('dialog');
      await dialog.getByLabel('Claim Received').check();
      await dialog.getByLabel(/Claim amount/).fill('350');
      await exec.page.getByTestId('ticket-response-save').click();
      await expect(card).toContainText('Claim Received');
      await card.getByTestId('ticket-close').click();
      dialog = exec.page.getByRole('dialog');
      await dialog.getByTestId('resolution-line-1').getByLabel('Refund').check();
      await dialog.getByTestId('resolution-line-1').getByLabel(/^Qty/).fill('2');
      await dialog.getByTestId('resolution-line-2').getByLabel('Free Replacement').check();
      await dialog.getByLabel('Short note').fill('Refund shown on portal');
      await expectNoHorizontalOverflow(exec.page);
      await exec.page.getByTestId('resolution-save').click();
      await expect(card).toHaveCount(0);

      // Portal check of B: Free Replacement 1.
      await exec.page.goto('/#/ecom-portal-check');
      const portal = exec.page.getByTestId(`portal-${returnB}`);
      await expect(portal).toBeVisible();
      await expectNoHorizontalOverflow(exec.page);
      await portal.getByRole('button', { name: 'Copy Order ID' }).click();
      await expect(portal.getByRole('button', { name: 'Copied' })).toBeVisible();
      expect(await exec.page.evaluate(() => navigator.clipboard.readText())).toBe(orderB);
      await portal.getByTestId('portal-check-record').click();
      await exec.page.getByRole('dialog').getByLabel('Free Replacement').check();
      await exec.page.getByTestId('resolution-save').click();
      await expect(portal).toHaveCount(0);

      // 3. E-Commerce Accounts: the refund of A at once (no goods yet); B needs no credit note.
      const acc = await asUser(browser, ACCOUNTS, '/ecom-refund-cns');
      await size(acc.page);
      const refund = acc.page.getByTestId(`refund-${returnA}`);
      await expect(refund).toBeVisible();
      await expect(refund).toContainText('Refund qty 2');
      await expect(acc.page.getByTestId(`refund-${returnB}`)).toHaveCount(0);
      await expectNoHorizontalOverflow(acc.page);
      // DEC-104: no marketplace report has this order, so the value is typed with a reason.
      await refund.click();
      await acc.page.getByRole('button', { name: 'Verify by hand' }).click();
      const verify = acc.page.getByRole('dialog');
      await verify.getByLabel(/Taxable value/).fill('700');
      await verify.getByLabel(/GST %/).fill('5');
      await verify.getByLabel(/Tax type/).selectOption('yes');
      await verify.getByLabel(/Reason/).fill('Value from the seller portal');
      await verify.getByRole('button', { name: 'Save' }).click();
      await expect(acc.page.getByTestId('cn-totals')).toContainText('735.00');
      await acc.page.getByRole('button', { name: 'Issue CN', exact: true }).click();
      const cnDialog = acc.page.getByRole('dialog');
      await cnDialog.getByLabel(/CN Number/).fill(`CN-${stamp}`);
      await acc.page.screenshot({
        path: `test-results/dec102/${vp.name}-refund-cn.png`,
        fullPage: true,
      });
      await expectNoHorizontalOverflow(acc.page);
      await cnDialog.getByRole('button', { name: /^Issue CN for/ }).click();
      await expect(acc.page.getByTestId('refund-cn-done')).toContainText(`CN-${stamp}`);

      // 4. DEC-121: the goods of today. No slips are made here: they lock the gate entry of the date,
      // and the other width of this spec still records returns on it. The steps themselves are
      // covered by backend/tests/integration/test_dec121_online_returns.py.
      await exec.page.goto('/#/ecom-handover');
      await expect(exec.page.getByTestId('ecom-goods')).toBeVisible();
      await exec.page
        .getByRole('button', { name: /^Open the goods of/ })
        .first()
        .click();
      await expect(exec.page.getByTestId('ecom-goods-day')).toBeVisible();
      await expectNoHorizontalOverflow(exec.page);
      const ri = await asUser(browser, RI, '/ecom-ledger');
      await size(ri.page);
      await expect(ri.page.getByRole('tab', { name: 'Send To Vendor' })).toBeVisible();
      await expectNoHorizontalOverflow(ri.page);

      // 5. The detail shows the credit note; the return closes with the goods of its date.
      await acc.page.goto('/#/ecom-returns');
      await acc.page.getByRole('button', { name: new RegExp(returnA) }).click();
      const detail = acc.page.getByTestId('ecom-return-detail');
      await expect(detail).toContainText('Decision Recorded');
      await expect(detail.getByTestId('ecom-refund-cn')).toContainText(`CN-${stamp}`);
      await expect(detail.getByTestId('ecom-return-goods')).toContainText('no carton slip yet');
      await expect(detail.getByTestId('ecom-products')).toContainText('Products (2)');
      await expectNoHorizontalOverflow(acc.page);

      for (const [who, s] of [
        ['gate', gate],
        ['executive', exec],
        ['accounts', acc],
        ['RI', ri],
      ] as const) {
        expect(s.errors, `${who} console errors`).toEqual([]);
        await s.context.close();
      }
    });
  }
});
