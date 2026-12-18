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
 * DEC-78 (Oximeter visual-quality triage) against the REAL local stack, at 360 px and 1280 px.
 * 1. Routing: the RI store sees the suggested department per condition, applies the suggestions in
 *    one tap and saves (a Body Broken line goes to Repairing / Technician).
 * 2. Receiving back: only Working / Non-Working are offered; Non-Working says "Not Allowed (locked)".
 * 3. Analysis: the Non-Working piece is Not Allowed and locked; the store submits.
 * 4. Admin → Item Field Profiles: the suggested department per condition is editable.
 * No console errors, no horizontal scroll.
 */
const RI_STORE = 'ristore@rms.local';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

interface Slip {
  id: string;
  store: { id: string; code: string };
}
interface Din {
  id: string;
  department_code: string;
}
interface DinLine {
  id: string;
  condition_options: Array<{ field_id: string; code: string }>;
}
interface Head {
  id: string;
  code: string;
}

test.describe('DEC-78 Oximeter triage', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`route with suggestions, receive Non-Working, analyse at ${vp.name}`, async ({
      browser,
    }) => {
      test.setTimeout(300_000);
      const oxi = await productOf('OXIMETER');
      const gs = await lockedGs(`OXI${String(vp.width)}`, [
        [{ ...oxi, bucket: 'OXI_BROKEN_BODY' }, 2],
      ]);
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

      // 1. Routing with the suggested department.
      const ri = await asUser(browser, RI_STORE, `/store-routing/${gs.id}`);
      await ri.page.setViewportSize({ width: vp.width, height: vp.height });
      const routing = ri.page.getByTestId('store-routing-gs');
      await expect(routing.getByText('Suggested', { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await routing.getByTestId('apply-suggested').click();
      await expect(routing.locator('input[type="number"][value="2"]')).toHaveCount(1);
      await expectNoHorizontalOverflow(ri.page);
      await ri.page.screenshot({
        path: `test-results/dec78/${vp.name}-routing.png`,
        fullPage: true,
      });
      await ri.page.getByRole('button', { name: 'Save routing' }).click();
      const confirm = ri.page.getByRole('dialog');
      await confirm.getByRole('button', { name: /Save & issue/ }).click();
      await expect(ri.page.getByText(/Routing saved for/)).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => gsStatus(gs.id)).toBe('STORE_PROCESSING');

      // 2. Receiving back: Oximeter heads only; Non-Working is locked Not Allowed.
      const errors = [...ri.errors];
      await ri.context.close();
      const rec = await asUser(browser, RI_STORE, '/store-receiving');
      await rec.page.setViewportSize({ width: vp.width, height: vp.height });
      const receiving = rec.page.getByTestId('store-receiving');
      const card = receiving.getByRole('listitem').filter({ hasText: gs.gs_no }).first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      await card.getByRole('button', { name: 'Receive' }).click();
      const dialog = rec.page.getByRole('dialog');
      await expect(dialog.getByText('Receive from Department')).toBeVisible({ timeout: 20_000 });
      const outcome = dialog.getByLabel('Outcome').first();
      await expect(outcome.locator('option')).toHaveText(['Working', 'Non-Working']);
      await outcome.selectOption({ label: 'Non-Working' });
      await expect(dialog.getByText(/Not Allowed \(locked\)/)).toBeVisible();
      await expectNoHorizontalOverflow(rec.page);
      await rec.page.screenshot({
        path: `test-results/dec78/${vp.name}-receive.png`,
        fullPage: true,
      });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      errors.push(...rec.errors);
      await rec.context.close();

      // Receive 1 Non-Working (stays Body Broken) + 1 Working (Sellable) through the API.
      const dins = await api<{ dins: Din[] }>(
        RI_STORE,
        'GET',
        `/department-routing/store/gs/${gs.id}`,
      );
      const din = dins.dins.find((d) => d.department_code === 'REPAIR');
      if (!din) throw new Error('expected a Repair DIN');
      const detail = await api<{ lines: DinLine[] }>(
        RI_STORE,
        'GET',
        `/department-routing/${din.id}`,
      );
      const line = detail.lines[0];
      if (!line) throw new Error('expected a DIN line');
      const heads = await api<Head[]>(RI_STORE, 'GET', '/department-routing/outcome-heads');
      const head = (code: string) => heads.find((h) => h.code === code)?.id ?? '';
      const cond = (code: string) =>
        line.condition_options.find((o) => o.code === code)?.field_id ?? '';
      await api(
        RI_STORE,
        'POST',
        `/department-routing/store/routings/${din.id}/receive`,
        {
          lines: [
            {
              routing_line_id: line.id,
              outcome_head_id: head('OXI_NON_WORKING'),
              quantity: 1,
              condition_field_id: cond('OXI_BROKEN_BODY'),
            },
            {
              routing_line_id: line.id,
              outcome_head_id: head('OXI_WORKING'),
              quantity: 1,
              condition_field_id: cond('OXI_VISUALLY_OK_SELLABLE'),
            },
          ],
        },
        true,
      );

      // 3. Analysis: the Non-Working piece is Not Allowed, locked.
      const an = await asUser(browser, RI_STORE, `/store-analysis/${gs.id}`);
      await an.page.setViewportSize({ width: vp.width, height: vp.height });
      const analysis = an.page.getByTestId('store-analysis-gs');
      await expect(analysis.getByTestId('locked-not-allowed')).toHaveText(
        /1 pcs came back Non-Working: Not Allowed, locked/,
        { timeout: 20_000 },
      );
      const item = analysis.getByTestId('analysis-item-1');
      await expect(
        item.getByRole('button', { name: /^Increase Allowed pieces, Damaged \/ Broken - Body/ }),
      ).toBeDisabled();
      await item.getByRole('button', { name: 'All 1 pcs Allowed' }).click();
      await item
        .getByRole('button', { name: 'All 1 allowed pcs: Send Repaired Pieces to Party' })
        .click();
      await expectNoHorizontalOverflow(an.page);
      await an.page.screenshot({
        path: `test-results/dec78/${vp.name}-analysis.png`,
        fullPage: true,
      });
      await an.page.getByRole('button', { name: /Review & submit/ }).click();
      await an.page.getByRole('dialog').getByRole('button', { name: 'Submit analysis' }).click();
      await expect(an.page.getByText(/Analysis submitted for/)).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => gsStatus(gs.id)).toBe('ACCOUNTS_PENDING');
      expect([...errors, ...an.errors]).toEqual([]);
      await an.context.close();
    });

    test(`Admin sees the suggested department per condition at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const admin = await asUser(browser, USERS.admin, '/field-profiles');
      await admin.page.setViewportSize({ width: vp.width, height: vp.height });
      const category = admin.page.getByLabel(/^Category/);
      await expect(category.locator('option', { hasText: 'Oximeter' })).toHaveCount(1, {
        timeout: 20_000,
      });
      await category.selectOption({ label: 'Oximeter' });
      const panel = admin.page.getByTestId('default-departments');
      await expect(panel.getByLabel('Dirty', { exact: true })).toHaveValue(/.+/, {
        timeout: 20_000,
      });
      await expect(panel.getByLabel('Dirty', { exact: true }).locator('option:checked')).toHaveText(
        'Cleaning',
      );
      await expectNoHorizontalOverflow(admin.page);
      await admin.page.screenshot({
        path: `test-results/dec78/${vp.name}-admin.png`,
        fullPage: true,
      });
      expect(admin.errors).toEqual([]);
      await admin.context.close();
    });
  }
});
