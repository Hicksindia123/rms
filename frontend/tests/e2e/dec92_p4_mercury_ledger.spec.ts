import { expect, test } from '@playwright/test';

import {
  api,
  ApiError,
  apiAvailable,
  asUser,
  expectNoHorizontalOverflow,
  PASSWORD,
  USERS,
} from './support/stack';
import { lockedGs, productOf } from './support/transfer_slips';

/**
 * DEC-92 P4 (user spec 2026-12-18) against the REAL local stack at 360 px and 1280 px.
 * Setup through the Admin API (configuration, restored afterwards): department Production for the
 * Enclosed Oval test category, mercury threshold 2, a Production user. The OP store routes 2 Oval
 * pieces to Production with the reason Mercury Extraction: booked to the mercury ledger at once
 * (no dispatch). RI sends the batch from "Mercury Ledger"; Production acknowledges it with the
 * grams extracted; RI confirms the grams received. No console errors, no horizontal scroll.
 */
const OP_STORE = 'opstore@rms.local';
const PRODUCTION = 'production@rms.local';
const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];
const FIELDS = '/config/item-field-profiles';

interface Slip {
  id: string;
  store: { id: string; code: string };
}
interface Field {
  id: string;
  code: string;
}
interface Scope {
  groups: Array<{
    field_group: string;
    own: Array<{ field_id: string; is_included: boolean; sort_order: number }>;
    effective: Array<{ field_id: string; code: string }>;
  }>;
}

async function setup(): Promise<() => Promise<void>> {
  const fields = await api<Field[]>(USERS.admin, 'GET', `${FIELDS}/fields?field_group=DEPARTMENT`);
  let prod = fields.find((f) => f.code === 'PRODUCTION');
  if (!prod) {
    prod = await api<Field>(
      USERS.admin,
      'POST',
      `${FIELDS}/fields`,
      { field_group: 'DEPARTMENT', label: 'Production', code: 'PRODUCTION' },
      true,
    );
  }
  const cats = await api<Array<{ id: string; code: string }>>(
    USERS.aman,
    'GET',
    '/itemization/lookups/categories',
  );
  const oval = cats.find((c) => c.code === 'ENCLOSED_OVAL')?.id ?? '';
  const scope = await api<Scope>(USERS.admin, 'GET', `${FIELDS}/scope?category_id=${oval}`);
  const dept = scope.groups.find((g) => g.field_group === 'DEPARTMENT');
  const own = dept?.own ?? [];
  const effective = (dept?.effective ?? []).map((f) => f.field_id);
  const ids = [...new Set([...effective, prod.id])];
  await api(USERS.admin, 'PUT', `${FIELDS}/scope/DEPARTMENT`, {
    category_id: oval,
    fields: ids.map((id, i) => ({ field_id: id, is_included: true, sort_order: (i + 1) * 10 })),
    reason: 'DEC-92 P4 E2E: Production for the Oval test category',
  });
  await api(USERS.admin, 'PUT', '/config/settings/mercury.batch_threshold', {
    value: 2,
    reason: 'DEC-92 P4 E2E',
  });
  try {
    await api(USERS.admin, 'POST', '/admin/users', {
      email: PRODUCTION,
      full_name: 'Production E2E',
      role_codes: ['PRODUCTION_USER'],
      initial_password: PASSWORD,
      must_change_password: false,
    });
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 409) throw err;
  }
  return async () => {
    await api(USERS.admin, 'PUT', `${FIELDS}/scope/DEPARTMENT`, {
      category_id: oval,
      fields: own.map((f) => ({
        field_id: f.field_id,
        is_included: f.is_included,
        sort_order: f.sort_order,
      })),
      reason: 'DEC-92 P4 E2E: restore',
    });
    await api(USERS.admin, 'PUT', '/config/settings/mercury.batch_threshold', {
      value: 500,
      reason: 'DEC-92 P4 E2E: restore',
    });
  };
}

test.describe('DEC-92 P4 mercury ledger', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`booked, sent, extracted, received at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const restore = await setup();
      try {
        const eo = await productOf('ENCLOSED_OVAL');
        const gs = await lockedGs(`D92D${String(vp.width)}`, [[eo, 2]]);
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

        // --- the store: Production + reason Mercury Extraction = booked, not dispatched --------
        const op = await asUser(browser, OP_STORE, `/store-routing/${gs.id}`);
        await op.page.setViewportSize({ width: vp.width, height: vp.height });
        const qty = op.page.getByLabel(/^Production/).first();
        await expect(qty).toBeVisible({ timeout: 20_000 });
        await qty.fill('2');
        await op.page
          .getByLabel('Reason for Production')
          .first()
          .selectOption('MERCURY_EXTRACTION');
        await expectNoHorizontalOverflow(op.page);
        await op.page.getByRole('button', { name: 'Save routing' }).click();
        await op.page.getByRole('button', { name: 'Save & issue' }).click();
        await expect(op.page.getByText(/DIN\//).first()).toBeVisible({ timeout: 20_000 });
        expect(op.errors).toEqual([]);
        await op.context.close();

        // --- RI sends the batch -------------------------------------------------------------
        const ri = await asUser(browser, USERS.ristore, '/mercury-ledger');
        await ri.page.setViewportSize({ width: vp.width, height: vp.height });
        const send = ri.page.getByRole('button', { name: 'Send for extraction' }).first();
        await expect(send).toBeVisible({ timeout: 20_000 });
        expect((await send.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        await expectNoHorizontalOverflow(ri.page);
        await send.click();
        await ri.page.getByRole('alertdialog').getByRole('button', { name: 'Send batch' }).click();
        await expect(ri.page.getByTestId('mercury-done')).toBeVisible({ timeout: 20_000 });
        await ri.page.screenshot({
          path: `test-results/dec92/${vp.name}-p4-sent.png`,
          fullPage: true,
        });
        expect(ri.errors).toEqual([]);
        await ri.context.close();

        // --- Production acknowledges with the grams extracted -----------------------------
        const pr = await asUser(browser, PRODUCTION, '/mercury-ledger');
        await pr.page.setViewportSize({ width: vp.width, height: vp.height });
        await pr.page
          .getByRole('button', { name: /Acknowledge · grams extracted/ })
          .first()
          .click({ timeout: 20_000 });
        const ack = pr.page.getByRole('alertdialog');
        await ack.getByLabel(/Mercury extracted/).fill('10.5');
        await ack.getByRole('button', { name: 'Save' }).click();
        await expect(pr.page.getByTestId('mercury-done')).toContainText('10.5 g extracted', {
          timeout: 20_000,
        });
        await expectNoHorizontalOverflow(pr.page);
        expect(pr.errors).toEqual([]);
        await pr.context.close();

        // --- RI confirms the grams received --------------------------------------------------
        const ri2 = await asUser(browser, USERS.ristore, '/mercury-ledger');
        await ri2.page.setViewportSize({ width: vp.width, height: vp.height });
        await ri2.page
          .getByRole('button', { name: 'Confirm grams received' })
          .first()
          .click({ timeout: 20_000 });
        const rec = ri2.page.getByRole('alertdialog');
        await rec.getByLabel(/Mercury received/).fill('10');
        await rec.getByRole('button', { name: 'Save' }).click();
        await expect(ri2.page.getByTestId('mercury-done')).toContainText('10 g received', {
          timeout: 20_000,
        });
        await ri2.page.screenshot({
          path: `test-results/dec92/${vp.name}-p4-received.png`,
          fullPage: true,
        });
        expect(ri2.errors).toEqual([]);
        await ri2.context.close();
      } finally {
        await restore();
      }
    });
  }
});
