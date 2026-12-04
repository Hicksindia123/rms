import { expect, test, type Page } from '@playwright/test';

import { apiAvailable, asUser, USERS } from './support/stack';

/**
 * Option Sets and Form Builder against the REAL local stack (Super Admin). Both screens used to
 * call `VITE_API_URL` (never set → http://localhost:8000, no token) on endpoints the API does not
 * have; this proves they now load, save and validate through the real config endpoints.
 *
 * Re-runnable: the option item relabel is reverted, and the form keeps one open draft (the API
 * returns the existing draft). Publishing adds a form version for good, so it only runs with
 * RMS_E2E_PUBLISH=1. Run with --workers=1 (RMS_E2E_API / RMS_E2E_PORT for a second stack).
 */
const FORM = 'S1_CSR_APPROVAL';

function trackFailures(page: Page): string[] {
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(`${String(r.status())} ${r.request().method()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    const err = r.failure()?.errorText ?? '';
    if (!err.includes('ERR_ABORTED')) failed.push(`${err} ${r.method()} ${r.url()}`);
  });
  return failed;
}

test.describe('Config admin screens on the real API', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'One desktop run is enough');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  test('Option Sets: load a set, relabel an item, restore it', async ({ browser }) => {
    test.setTimeout(120_000);
    const d = await asUser(browser, USERS.admin, '/options');
    const failed = trackFailures(d.page);
    const page = d.page;

    await expect(
      page.getByRole('heading', { name: /Option Sets & Dropdown Catalogue/i }),
    ).toBeVisible();
    await expect(page.locator('#option-set-select')).toBeVisible();
    const edit = page.getByRole('button', { name: 'Edit', exact: true }).first();
    await expect(edit).toBeVisible({ timeout: 20_000 });

    const relabel = async (from: (old: string) => string): Promise<string> => {
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      const label = dialog.getByRole('textbox').nth(1); // [0] = code (disabled), [1] = label
      const old = await label.inputValue();
      await label.fill(from(old));
      await dialog.getByRole('button', { name: 'Save Changes' }).click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });
      return old;
    };
    const original = await relabel((old) => `${old} (e2e)`);
    await expect(page.getByText(`${original} (e2e)`)).toBeVisible({ timeout: 20_000 });
    await relabel(() => original);
    await expect(page.getByText(`${original} (e2e)`)).toHaveCount(0, { timeout: 20_000 });

    expect(failed, 'failed requests').toEqual([]);
    expect(d.errors, 'console errors').toEqual([]);
    await d.context.close();
  });

  test('Form Builder: open the draft, save, validate, diff', async ({ browser }) => {
    test.setTimeout(120_000);
    const d = await asUser(browser, USERS.admin, '/forms');
    const failed = trackFailures(d.page);
    const page = d.page;

    await expect(
      page.getByRole('heading', { name: /Form Builder & Version Manager/i }),
    ).toBeVisible();
    await page.locator('#form-select').selectOption(FORM);
    await expect(page.getByText(/PUBLISHED v\d+/)).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: '+ Create New Draft' }).click();
    await expect(page.getByText(/DRAFT v\d+/)).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByText('Draft fields saved successfully.')).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: 'Validate' }).click();
    await expect(page.getByText(/Draft passed all validation checks/)).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: 'Diff Versions' }).click();
    await expect(page.getByText(/Added Fields \(\d+\)/)).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Escape');

    if (process.env.RMS_E2E_PUBLISH === '1') {
      await page.getByRole('button', { name: 'Publish...' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').fill('DEC-79 bug-2 verification (no field change)');
      await dialog
        .getByRole('button', { name: /Publish/ })
        .last()
        .click();
      await expect(page.getByText(/Form version \d+ published successfully!/)).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText(/PUBLISHED v\d+/)).toBeVisible();
    }

    expect(failed, 'failed requests').toEqual([]);
    expect(d.errors, 'console errors').toEqual([]);
    await d.context.close();
  });
});
