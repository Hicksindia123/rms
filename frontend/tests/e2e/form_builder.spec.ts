import { expect, test } from '@playwright/test';

import { USERS, apiAvailable, asUser, expectNoHorizontalOverflow } from './support/stack';

/**
 * Form Builder & Option Sets UI smoke against the REAL local stack (refreshed 2026-12-05, DEC-80).
 * The former version mocked endpoints the backend never had and never signed in. Editing flows
 * (option relabel, draft save / validate / diff) are covered by config_admin.spec.ts.
 */
test.describe('Form Builder & dynamic form preview (real stack)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(
      testInfo.project.name !== 'desktop-chrome' && testInfo.project.name !== 'mobile-pixel-7',
      'desktop-chrome + mobile-pixel-7',
    );
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  test('Form Builder and Option Sets render without errors', async ({ browser }) => {
    const d = await asUser(browser, USERS.admin, '/forms');
    try {
      await expect(
        d.page.getByRole('heading', { name: /Form Builder & Version Manager/i }),
      ).toBeVisible();
      await expect(d.page.locator('#form-select')).toBeVisible();
      await expectNoHorizontalOverflow(d.page);

      await d.page.goto('/#/options');
      await expect(
        d.page.getByRole('heading', { name: /Option Sets & Dropdown Catalogue/i }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(d.page);
      expect(d.errors, 'console errors').toEqual([]);
    } finally {
      await d.context.close();
    }
  });

  test('live preview switches between desktop and the 360 px phone frame', async ({ browser }) => {
    const d = await asUser(browser, USERS.admin, '/forms');
    try {
      await expect(d.page.locator('#form-select')).toBeVisible();
      await d.page.getByRole('button', { name: 'Live Preview', exact: true }).click();
      await expect(d.page.getByRole('heading', { name: /Live Form Preview/i })).toBeVisible();

      await d.page.getByRole('button', { name: 'Mobile (360px)', exact: true }).click();
      const frame = d.page.locator('.mobile-preview-frame');
      await expect(frame).toBeVisible();
      await expect(frame.locator('.dynamic-form')).toBeVisible();

      await d.page.getByRole('button', { name: 'Desktop Full', exact: true }).click();
      await expect(d.page.locator('.mobile-preview-frame')).toHaveCount(0);
      await expect(d.page.locator('.dynamic-form')).toBeVisible();
      await expectNoHorizontalOverflow(d.page);
      expect(d.errors, 'console errors').toEqual([]);
    } finally {
      await d.context.close();
    }
  });
});
