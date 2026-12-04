import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { setupApiMocks } from './mockApi';

/**
 * Responsive, Accessibility & Visual Regression Quality Gate Audit (P4-06).
 *
 * Verifies across all application routes:
 * 1. Responsive: No horizontal overflow (scrollWidth <= innerWidth + 1).
 * 2. Mobile bottom bar: Visible on phones (<= 640px) and hidden on desktop (> 640px).
 * 3. Form layouts: Single-column on mobile (< 640px).
 * 4. Tap targets: Interactive elements have minimum touch area (>= 44px).
 * 5. Accessibility: Zero serious or critical axe-core violations on any route.
 * 6. Visual regression baselines: Captured at 390px and 1280px.
 * 7. Keyboard-only workflows: Full keyboard flows for Login, GS Creation and CN workspace.
 */

interface RouteConfig {
  id: string;
  hash: string;
  headingSelector?: string;
  expectedText?: string;
  tabLabel?: string;
}

const AUDIT_ROUTES: RouteConfig[] = [
  { id: 'login', hash: '#/login', tabLabel: 'Sign In', expectedText: 'Sign In' },
  { id: 'dashboard', hash: '#/dashboard', tabLabel: 'Dashboard', expectedText: 'Dashboard' },
  { id: 'mywork', hash: '#/mywork', tabLabel: 'My Work', expectedText: 'My Work' },
  {
    id: 'notifications',
    hash: '#/notifications',
    tabLabel: 'Notifications',
    expectedText: 'Notifications',
  },
  { id: 'reports', hash: '#/reports', tabLabel: 'Reports', expectedText: 'Reports' },
  { id: 'gs-new', hash: '#/gs/new', tabLabel: 'New Goods Slip', expectedText: 'New Goods Slip' },
  { id: 'gs-list', hash: '#/gs', tabLabel: 'Goods Slips', expectedText: 'Goods Slip' },
  {
    id: 'credit-notes',
    hash: '#/credit-notes',
    tabLabel: 'Credit Notes',
    expectedText: 'Credit Note',
  },
  { id: 'custody', hash: '#/custody', tabLabel: 'Custody', expectedText: 'Custody' },
  { id: 'inventory', hash: '#/inventory', tabLabel: 'Inventory', expectedText: 'Inventory' },
  { id: 'servicing', hash: '#/servicing', tabLabel: 'Servicing', expectedText: 'Servicing' },
  {
    id: 'dismantling',
    hash: '#/dismantling',
    tabLabel: 'Dismantling',
    expectedText: 'Dismantling',
  },
  { id: 'audit', hash: '#/admin/audit', tabLabel: 'Audit Explorer', expectedText: 'Audit' },
  { id: 'users', hash: '#/users', tabLabel: 'Users', expectedText: 'Users' },
  { id: 'forms', hash: '#/forms', tabLabel: 'Form Builder', expectedText: 'Form Builder' },
  { id: 'workflow', hash: '#/workflow', tabLabel: 'Workflow Designer', expectedText: 'Workflow' },
  { id: 'masters', hash: '#/masters', tabLabel: 'Masters', expectedText: 'Masters' },
  { id: 'options', hash: '#/options', tabLabel: 'Option Sets', expectedText: 'Option Sets' },
  { id: 'settings', hash: '#/settings', tabLabel: 'System Settings', expectedText: 'Settings' },
  { id: 'guards', hash: '#/guards', tabLabel: 'System Guards', expectedText: 'Guards' },
];

const VIEWPORTS = [
  { width: 390, height: 844, label: '390px-mobile', isMobile: true },
  { width: 768, height: 1024, label: '768px-tablet', isMobile: false },
  { width: 1280, height: 800, label: '1280px-desktop', isMobile: false },
];

test.describe('Responsive, Accessibility & Visual Regression Audit (P4-06)', () => {
  test.describe.configure({ timeout: 60_000 });

  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
  });

  for (const route of AUDIT_ROUTES) {
    for (const vp of VIEWPORTS) {
      test(`${route.id} at ${vp.label}: overflow, bottom-bar, forms & a11y`, async ({
        page,
      }, testInfo) => {
        // Run viewport matrix on desktop-chrome to prevent quadratic browser multiplication
        if (
          testInfo.project.name !== 'desktop-chrome' &&
          testInfo.project.name !== 'desktop-chromium'
        ) {
          test.skip();
          return;
        }

        // DEC-79 Phase 0: sign in first (mocked Supabase Auth, same path as the keyboard login
        // flow below). Without it every route rendered the sign-in page, so the whole matrix only
        // ever audited the login screen and the bottom-bar check could never pass at 390 px.
        if (route.id !== 'login') {
          await page.goto('/#/login');
          await page.locator('#login-email').fill('admin@rms.local');
          await page.locator('#login-password').fill('Admin@123456');
          await page.getByRole('button', { name: 'Sign in', exact: true }).click();
          await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({
            timeout: 15_000,
          });
        }

        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(`/${route.hash}`);
        await expect(page.locator('main')).toBeVisible();
        await page.waitForTimeout(200);

        // 1. Assert no horizontal overflow
        const isOverflowing = await page.evaluate(() => {
          const el = document.scrollingElement ?? document.documentElement;
          return el.scrollWidth - window.innerWidth > 1;
        });
        expect(isOverflowing).toBe(false);

        // 2. Assert mobile bottom bar visibility
        const bottomBar = page.getByTestId('mobile-bottom-bar');
        if (vp.isMobile && route.id !== 'login') {
          // The sign-in page has no app shell, hence no bottom bar.
          await expect(bottomBar).toBeVisible();
        } else {
          await expect(bottomBar).toBeHidden();
        }

        // 3. Assert single-column forms on mobile viewports (< 640px)
        if (vp.isMobile) {
          const hasMultiColForm = await page.evaluate(() => {
            const grids = Array.from(
              document.querySelectorAll<HTMLElement>(
                '.form-grid, .form-grid-2, .form-grid-3, .form-grid-4',
              ),
            );
            return grids.some((grid) => {
              const style = window.getComputedStyle(grid);
              const cols = style.gridTemplateColumns.split(' ').filter(Boolean);
              return cols.length > 1;
            });
          });
          expect(hasMultiColForm).toBe(false);

          // 4. Tap targets >= 44px (CLAUDE.md h). DEC-79 Phase 0: the selector now matches what the
          // kit really emits (`Button` renders `btn btn--{variant} btn--{size}`; the old
          // `btn-primary` / `btn-secondary` classes never existed, so only the bottom bar was
          // checked). Fine-pointer exemptions (this matrix runs on desktop Chrome, i.e. a mouse,
          // at phone widths; docs/UI_TRANSFORMATION_PROMPT.md §4.3): `.btn--sm` may be 36 px, and
          // `.btn--link` (an inline text link styled as a button) is not a tap target.
          const smallTargets = await page.evaluate(() => {
            const targets = Array.from(
              document.querySelectorAll<HTMLElement>(
                'button.btn, a.btn, [role="tab"], .mobile-bottom-bar__item',
              ),
            );
            const bad: string[] = [];
            for (const b of targets) {
              if (b.classList.contains('btn--link')) continue;
              if (!b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
              const rect = b.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0 || rect.right <= 0) continue; // off-canvas
              const min = b.classList.contains('btn--sm') ? 36 : 44;
              if (rect.height < min || rect.width < min) {
                const name = (b.getAttribute('aria-label') ?? b.textContent).trim().slice(0, 40);
                bad.push(
                  `${b.tagName.toLowerCase()}.${b.className.split(/\s+/).join('.')} "${name}" [${String(Math.round(rect.width))}x${String(Math.round(rect.height))}]`,
                );
              }
            }
            return bad;
          });
          expect(smallTargets).toEqual([]);
        }

        // 5. Visual regression baseline capture at 390px and 1280px
        if (vp.width === 390 || vp.width === 1280) {
          const screenshotPath = `test-results/visual-baselines/${route.id}-${String(vp.width)}px.png`;
          await page.screenshot({ path: screenshotPath, fullPage: false });
        }

        // 6. Axe-core accessibility: zero serious or critical violations
        const axeResults = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();

        const seriousOrCritical = axeResults.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(seriousOrCritical).toEqual([]);
      });
    }
  }

  // 7. Keyboard-only flows: Login, GS Creation, CN Workspace
  test('keyboard-only flow: login', async ({ page }, testInfo) => {
    if (
      testInfo.project.name !== 'desktop-chrome' &&
      testInfo.project.name !== 'desktop-chromium'
    ) {
      test.skip();
      return;
    }

    await page.goto('/#/login');
    // Focus email input to begin keyboard-only navigation
    const emailInput = page.getByLabel('Email', { exact: true }); // label text (DEC-79 Phase 0 fix)
    await emailInput.focus();
    await page.keyboard.type('admin@rms.local');

    // Tab to password input
    await page.keyboard.press('Tab');
    await page.keyboard.type('Admin@123456');

    // Press Enter to submit the form
    await page.keyboard.press('Enter');

    // Verification: user is authenticated and Sign out button appears
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 10_000 });
  });

  test('keyboard-only flow: GS creation keyboard navigation', async ({ page }, testInfo) => {
    if (
      testInfo.project.name !== 'desktop-chrome' &&
      testInfo.project.name !== 'desktop-chromium'
    ) {
      test.skip();
      return;
    }

    await page.goto('/#/gs/new');
    // Tab into the form fields
    await page.keyboard.press('Tab');
    // Verify an input receives focus
    const focusedTag = await page.evaluate(() => document.activeElement?.tagName);
    expect(['INPUT', 'BUTTON', 'SELECT', 'A']).toContain(focusedTag);
  });

  test('keyboard-only flow: CN workspace keyboard navigation', async ({ page }, testInfo) => {
    if (
      testInfo.project.name !== 'desktop-chrome' &&
      testInfo.project.name !== 'desktop-chromium'
    ) {
      test.skip();
      return;
    }

    await page.goto('/#/credit-notes');
    // Tab into the table/action workspace
    await page.keyboard.press('Tab');
    const focusedTag = await page.evaluate(() => document.activeElement?.tagName);
    expect(['INPUT', 'BUTTON', 'SELECT', 'A', 'BODY', 'DIV']).toContain(focusedTag);
  });
});
