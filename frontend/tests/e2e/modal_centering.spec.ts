import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  addItem,
  apiAvailable,
  asUser,
  chooseNoPartyDocuments,
  createGs,
  expectNoHorizontalOverflow,
  unboxed,
  USERS,
} from './support/stack';
import { lockedGs, productOf } from './support/transfer_slips';

/**
 * Regression for "confirmation prompts render off-screen at 100 % zoom" (2026-12-03).
 *
 * Root cause: `.saas-main` kept `transform: translateY(0)` from its fade-in animation (fill-mode
 * both), which made it the containing block for every `position: fixed` dialog inside a page, so the
 * overlay was page-tall and the dialog was centred in the page instead of the viewport.
 *
 * Against the REAL local stack, at default device scale (100 % zoom), for each viewport:
 *  - the overlay covers exactly the viewport (fixed + viewport-relative);
 *  - the dialog panel lies fully inside the viewport and is centred on both axes (± TOL px);
 *  - the dialog's action buttons are inside the viewport and ≥ 44 px tall;
 *  - the page never scrolls horizontally.
 * A viewport screenshot of each prompt goes to e2e-screenshots/modal-centering/<tag>/ (RMS_SHOT_TAG,
 * default "after"; git-ignored).
 */
const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'iphone-390x844', width: 390, height: 844 },
  { name: 'android-360x740', width: 360, height: 740 },
];
const TOL = 12;
// 44 px touch target, allowing sub-pixel layout (a centred panel can sit at a fractional y).
const MIN_TAP = 43.5;
const TAG = process.env.RMS_SHOT_TAG ?? 'after';

async function snap(page: Page, vp: string, name: string): Promise<void> {
  // Let finite enter animations (dialog fade-in) settle so the shot shows the final frame.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  // Outside test-results/ (Playwright empties that folder at the start of every run).
  await page.screenshot({ path: `e2e-screenshots/modal-centering/${TAG}/${vp}-${name}.png` });
}

/** The overlay element (portalled, full-viewport layer) that holds this dialog. */
function overlayOf(dialog: Locator): Locator {
  // Modal / ConfirmDialog put role=dialog on the overlay itself; Drawer puts it on the panel.
  return dialog
    .locator('xpath=ancestor-or-self::*[@data-rms-overlay]')
    .or(dialog.locator('xpath=self::*[contains(@class,"fixed")]'))
    .first();
}

async function expectOverlayCoversViewport(page: Page, dialog: Locator): Promise<void> {
  const vp = page.viewportSize();
  const box = await overlayOf(dialog).boundingBox();
  expect(vp).not.toBeNull();
  expect(box, 'overlay is rendered').not.toBeNull();
  if (!vp || !box) return;
  expect(Math.abs(box.x), 'overlay left = viewport left').toBeLessThanOrEqual(1);
  expect(Math.abs(box.y), 'overlay top = viewport top').toBeLessThanOrEqual(1);
  expect(Math.abs(box.width - vp.width), 'overlay width = viewport width').toBeLessThanOrEqual(1);
  expect(Math.abs(box.height - vp.height), 'overlay height = viewport height').toBeLessThanOrEqual(
    1,
  );
}

async function expectInViewport(page: Page, el: Locator, what: string): Promise<void> {
  const vp = page.viewportSize();
  const box = await el.boundingBox();
  expect(box, `${what} is rendered`).not.toBeNull();
  if (!vp || !box) return;
  expect(box.x, `${what} left edge on screen`).toBeGreaterThanOrEqual(-1);
  expect(box.y, `${what} top edge on screen`).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, `${what} right edge on screen`).toBeLessThanOrEqual(vp.width + 1);
  expect(box.y + box.height, `${what} bottom edge on screen`).toBeLessThanOrEqual(vp.height + 1);
}

/** Modal / ConfirmDialog: overlay = viewport, panel inside and centred, buttons reachable. */
async function expectCentredDialog(page: Page, dialog: Locator): Promise<void> {
  await expect(dialog).toBeVisible();
  await expectOverlayCoversViewport(page, dialog);
  const panel = dialog.locator(':scope > div').first();
  await expectInViewport(page, panel, 'dialog panel');
  const vp = page.viewportSize();
  const box = await panel.boundingBox();
  if (vp && box) {
    expect(Math.abs(box.x + box.width / 2 - vp.width / 2), 'horizontally centred').toBeLessThan(
      TOL,
    );
    expect(Math.abs(box.y + box.height / 2 - vp.height / 2), 'vertically centred').toBeLessThan(
      TOL,
    );
  }
  for (const btn of await dialog.getByRole('button').all()) {
    if (!(await btn.isVisible())) continue;
    const name = (await btn.getAttribute('aria-label')) ?? (await btn.innerText()).trim();
    await expectInViewport(page, btn, `button "${name}"`);
    const b = await btn.boundingBox();
    expect(b?.height ?? 0, `button "${name}" is a ≥ 44 px touch target`).toBeGreaterThanOrEqual(
      MIN_TAP,
    );
  }
  await expectNoHorizontalOverflow(page);
}

test.describe('Prompts are centred in the viewport at 100 % zoom (desktop + phones)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets its own viewports');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of VIEWPORTS) {
    test(`Generate Transfer Slip (multi-GS), result, Send Edit Request at ${vp.name}`, async ({
      browser,
    }) => {
      test.setTimeout(240_000);
      const dmt = await productOf('DMT');
      const eo = await productOf('ENCLOSED_OVAL');
      const tag = `MC${String(vp.width)}`;
      const a = await lockedGs(`${tag}A`, [
        [dmt, 2],
        [eo, 1],
      ]);
      const b = await lockedGs(`${tag}B`, [[dmt, 3]]);
      const c = await lockedGs(`${tag}C`, [[eo, 1]]);

      const rm = await asUser(browser, USERS.ristore, '/transfer-slips');
      const page = rm.page;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.getByText(a.gs_no)).toBeVisible();

      // Multi-select (the selected cards may be far down a long list) → Generate.
      await page.getByLabel(`Select ${a.gs_no}`).check();
      await page.getByLabel(`Select ${b.gs_no}`).check();
      await page.getByRole('button', { name: /Generate Transfer Slip/ }).click();
      const confirm = page.getByRole('dialog', { name: 'Generate transfer slips' });
      await expect(confirm).toBeVisible();
      await snap(page, vp.name, '01-generate-transfer-slips');
      await expectCentredDialog(page, confirm);

      await confirm.getByRole('button', { name: /^Generate \d+ slip/ }).click();
      const result = page.getByRole('dialog', { name: 'Transfer slips generated' });
      await expect(result.getByTestId('generated-slips')).toContainText('TRF/', {
        timeout: 20_000,
      });
      await expect(result).toBeVisible();
      await snap(page, vp.name, '02-transfer-slips-generated');
      await expectCentredDialog(page, result);
      await result.getByRole('button', { name: 'Done' }).click();
      await expect(result).toBeHidden();

      // Edit request prompt for a third GS.
      const cardC = page.getByTestId('pending-gs').filter({ hasText: c.gs_no });
      await cardC.getByRole('button', { name: 'Send Edit Request' }).click();
      const edit = page.getByRole('dialog', { name: `Send Edit Request · ${c.gs_no}` });
      await expect(edit).toBeVisible();
      await snap(page, vp.name, '03-send-edit-request');
      await expectCentredDialog(page, edit);
      await page.keyboard.press('Escape');
      await expect(edit).toBeHidden();
      // Scroll lock released once the last prompt closed.
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

      expect(rm.errors).toEqual([]);
      await rm.context.close();
    });

    test(`Unboxing start, Add Items → Next prompt, Categorisation final lock at ${vp.name}`, async ({
      browser,
    }) => {
      test.setTimeout(180_000);
      // Unboxing screen (start) – no in-app prompt, but must fit the screen.
      const fresh = await createGs(`MCU${String(vp.width)}`);
      const ub = await asUser(browser, USERS.aman, `/gs/${fresh.id}/unboxing`);
      await ub.page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(ub.page.getByRole('heading', { name: fresh.gs_no })).toBeVisible();
      await ub.page.getByRole('button', { name: /^Start / }).click();
      await expect(ub.page.getByTestId('unboxing-next')).toBeVisible();
      await expectNoHorizontalOverflow(ub.page);
      await snap(ub.page, vp.name, '04-unboxing-started');
      expect(ub.errors).toEqual([]);
      await ub.context.close();

      // Add items → Next → "What is this return?" prompt.
      const gs = await createGs(`MCI${String(vp.width)}`);
      await unboxed(gs);
      const dmt = await productOf('DMT');
      await addItem(gs.id, dmt.id, 3, 3);
      const re = await asUser(browser, USERS.aman, `/gs/${gs.id}/itemization`);
      const page = re.page;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.getByText(gs.gs_no)).toBeVisible();
      await page.getByTestId('items-next').click();
      const choice = page.getByRole('dialog', { name: 'What is this return?' });
      await expect(choice).toBeVisible();
      await snap(page, vp.name, '05-items-next-return-choice');
      await expectCentredDialog(page, choice);
      await choice.getByLabel('Replacement', { exact: true }).check();
      await page.getByTestId('return-choice-confirm').click();
      await expect(choice).toBeHidden({ timeout: 20_000 });

      // Categorisation → final lock confirmation (inline): its buttons must be on screen.
      await page.getByRole('button', { name: 'Edit line 1' }).click();
      const editor = page.getByTestId('line-split-editor');
      await editor.locator('input[type="number"]').first().fill('3');
      await page.getByRole('button', { name: 'Save line' }).click();
      await expect(page.getByTestId('lock-categorisation')).toBeEnabled();
      await page.getByTestId('lock-categorisation').click();
      const lockConfirm = page.getByTestId('lock-confirm');
      await lockConfirm.scrollIntoViewIfNeeded();
      await expectInViewport(page, lockConfirm, 'Confirm lock');
      expect((await lockConfirm.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(MIN_TAP);
      await expectNoHorizontalOverflow(page);
      await snap(page, vp.name, '06-categorisation-lock-confirm');

      expect(re.errors).toEqual([]);
      await re.context.close();
    });

    test(`GS Creation summary sheet (Submit & Create GS) at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(150_000);
      const g = await asUser(browser, USERS.gate, '/gs/new');
      const page = g.page;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.getByRole('button', { name: 'Submit & Create GS' })).toBeVisible();
      await page.getByTestId('return-type-OFFLINE_RETURN').click();
      await page.locator('#field-gate_entry_date').fill(new Date().toISOString().slice(0, 10));
      await page.locator('#field-gate_entry_no').fill(String(1 + (Date.now() % 9_000_000)));
      await page.locator('#field-state').selectOption({ label: 'Uttar Pradesh' });
      await page.locator('#field-station').selectOption({ label: 'Agra' });
      await page.locator('#field-party_name input').click();
      const party = page.locator('#field-party_name').getByRole('option').first();
      await expect(party).toBeVisible({ timeout: 15_000 });
      await party.click();
      await page.locator('#field-carton_count').fill('1');
      await page.locator('#field-delivery_mode').selectOption('COURIER_PARCEL');
      await page.locator('#field-courier_name').fill('DTDC');
      await page.locator('#field-docket_no').fill(`MC-${vp.name}-${String(Date.now())}`);
      await chooseNoPartyDocuments(page);

      await page.getByRole('button', { name: 'Submit & Create GS' }).click();
      const sheet = page.getByRole('dialog', { name: 'Check before creating the GS' });
      await expect(sheet.getByTestId('gate-summary')).toBeVisible();
      // Side sheet (right on desktop, full screen on phones): overlay = viewport, sheet + its
      // Submit fully on screen.
      await expectOverlayCoversViewport(page, sheet);
      await expectInViewport(page, sheet, 'summary sheet');
      const submit = sheet.getByRole('button', { name: 'Submit', exact: true });
      await expectInViewport(page, submit, 'Submit');
      expect((await submit.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(MIN_TAP);
      await expectNoHorizontalOverflow(page);
      await snap(page, vp.name, '07-gs-creation-summary');
      // Do not create the GS: back to the form.
      await sheet.getByRole('button', { name: 'Back to edit' }).click();
      await expect(sheet).toBeHidden();

      expect(g.errors).toEqual([]);
      await g.context.close();
    });
  }
});
