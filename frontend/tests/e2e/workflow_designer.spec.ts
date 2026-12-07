import { expect, test, type Page } from '@playwright/test';

import { USERS, apiAvailable, asUser, expectNoHorizontalOverflow } from './support/stack';

/**
 * Workflow Designer + Administration config screens against the REAL local stack (refreshed
 * 2026-12-07, DEC-79 wave 5.8 gate; same treatment as form_builder.spec in DEC-80). The former
 * version mocked the API but never established a session, so every screen showed "Sign in", and
 * it clicked sidebar buttons that the Phase 3 shell moved into the Administration accordion.
 *
 * Read-only on purpose: creating / publishing a workflow version would change the live workflow
 * every business-flow spec runs on. Draft / publish editing of forms is covered by
 * config_admin.spec.ts. Assertions pin the screens' own copy, not seed data.
 */
test.describe('Workflow Designer & Admin Configuration UI (real stack)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(
      testInfo.project.name !== 'desktop-chrome' && testInfo.project.name !== 'mobile-pixel-7',
      'desktop-chrome + mobile-pixel-7',
    );
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  async function open(page: Page, path: string): Promise<void> {
    await page.goto(`/#${path}`);
    await page.waitForLoadState('networkidle');
  }

  test('workflow designer shows the published version and opens a step in the drawer', async ({
    browser,
  }) => {
    const d = await asUser(browser, USERS.admin, '/workflow');
    try {
      const { page } = d;
      await expect(
        page.getByRole('heading', { level: 1, name: /Workflow Designer: RMS Standard/i }),
      ).toBeVisible();
      // The heading renders before the workflow loads (v1 fallback); the status badge marks the
      // loaded state, which can take a few seconds on a busy stack.
      await expect(page.getByText('PUBLISHED', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });
      await expectNoHorizontalOverflow(page);

      // A step card opens the kit Drawer (read-only look; nothing is saved).
      // Step cards carry the step code in mono; the view switcher also uses aria-pressed.
      const step = page
        .locator('main button[aria-pressed]')
        .filter({ has: page.locator('.font-mono') })
        .first();
      await step.scrollIntoViewIfNeeded();
      await step.click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByRole('heading', { name: /Step Details:/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(d.errors, 'console errors').toEqual([]);
    } finally {
      await d.context.close();
    }
  });

  test('config screens render: guards, number series, settings, templates, history', async ({
    browser,
  }) => {
    const d = await asUser(browser, USERS.admin, '/guards');
    try {
      const { page } = d;
      await expect(page.getByRole('heading', { name: /System Guards Catalogue/i })).toBeVisible();
      await expect(page.getByText('G-01', { exact: true })).toBeVisible();
      await expect(page.getByText('G-18', { exact: true })).toBeVisible();
      await expect(page.getByText(/Read-Only System Security/i)).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await open(page, '/numbering');
      await expect(
        page.getByRole('heading', { name: /Number Series Configuration/i }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Next 3 Numbers Live Preview' }),
      ).toBeVisible();
      await expect(page.getByText('SAMPLE PREVIEW', { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await open(page, '/settings');
      await expect(
        page.getByRole('heading', { name: /System Settings & Provisional Business Rules/i }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await open(page, '/templates');
      await expect(
        page.getByRole('heading', { name: /Print Templates & Document Layout Designer/i }),
      ).toBeVisible();
      await expect(page.getByText(/SAMPLE PREVIEW \(NO DATA PERSISTED\)/)).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await open(page, '/history');
      await expect(
        page.getByRole('heading', { name: /Configuration Change History & Audit Trail/i }),
      ).toBeVisible();
      await expect(page.getByText('Loading change log...')).toHaveCount(0, { timeout: 15_000 });
      await expectNoHorizontalOverflow(page);
      expect(d.errors, 'console errors').toEqual([]);
    } finally {
      await d.context.close();
    }
  });
});
