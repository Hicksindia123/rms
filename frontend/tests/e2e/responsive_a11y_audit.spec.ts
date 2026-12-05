import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

import { TAB_ROUTES, type TourRoute } from './support/routes';
import { PASSWORD, USERS, apiAvailable, asUser } from './support/stack';

/**
 * Responsive & accessibility quality gate (P4-06, refreshed for DEC-79 / DEC-80) against the REAL
 * local stack: each route is opened by the UAT user that owns it (support/routes.ts), no API mocks.
 * The former catch-all mocks answered `[]` to every request, so after sign-in MyWork, the container
 * audit banner and the notification centre crashed and the matrix measured an error page.
 *
 * Per route × 390 / 768 / 1280 px:
 * 1. No horizontal overflow.
 * 2. Mobile bottom bar visible on phones (≤ 640 px), hidden from tablet up.
 * 3. Form grids single-column on phones.
 * 4. Tap targets ≥ 44 px on phones (`.btn--sm` 36 px on this fine-pointer project, `.btn--link`
 *    exempt — the same rule as visual_tour_full.spec.ts).
 * 5. axe (wcag2a / wcag2aa): zero serious / critical violations on the routes in A11Y_ENFORCED.
 *    The remaining routes are migrated in DEC-79 Phase 5; their findings are attached as an
 *    annotation (report-only) and the route moves into A11Y_ENFORCED with its wave.
 * Plus keyboard-only flows: login, GS creation, CN workspace.
 *
 * Needs the API (RMS_E2E_API) and the web app (RMS_E2E_PORT); run with --workers=1.
 */

/** Routes audited (ids from support/routes.ts TAB_ROUTES). */
const AUDIT_IDS = [
  'dashboard',
  'mywork-rm',
  'notifications',
  'reports',
  'gs-new',
  'gs',
  'credit-notes',
  'custody',
  'inventory',
  'servicing',
  'dismantling',
  'audit',
  'users',
  'forms',
  'workflow',
  'masters',
  'options',
  'settings',
  'guards',
] as const;

/**
 * axe must be clean here (zero serious / critical). Grows with each DEC-79 migration wave; never
 * shrinks. Not yet enforced: forms, credit-notes, servicing, dismantling, audit, users, workflow
 * (Phase 5 waves).
 */
const A11Y_ENFORCED = new Set<string>([
  'login',
  'dashboard',
  'mywork-rm', // DEC-79 Phase 4 reference screen (archetype A)
  'notifications',
  'reports',
  'gs-new',
  'gs',
  'custody',
  'inventory',
  'masters',
  'options',
  'settings',
  'guards',
]);

const VIEWPORTS = [
  { width: 390, height: 844, label: '390px-mobile', isMobile: true },
  { width: 768, height: 1024, label: '768px-tablet', isMobile: false },
  { width: 1280, height: 800, label: '1280px-desktop', isMobile: false },
];

function routeById(id: string): TourRoute {
  const r = TAB_ROUTES.find((x) => x.id === id);
  if (!r) throw new Error(`route ${id} is not in support/routes.ts`);
  return r;
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/Loading/).filter({ visible: true })).toHaveCount(0, {
    timeout: 20_000,
  });
  await page.waitForTimeout(250); // let resize-driven layout settle
}

async function audit(
  page: Page,
  id: string,
  vp: (typeof VIEWPORTS)[number],
  hasShell: boolean,
): Promise<void> {
  // 1. Horizontal overflow
  const overflowPx = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return Math.max(0, el.scrollWidth - window.innerWidth);
  });
  expect.soft(overflowPx, 'horizontal overflow (px)').toBeLessThanOrEqual(1);

  // 2. Mobile bottom bar (the sign-in page has no shell, hence no bar)
  const bottomBar = page.getByTestId('mobile-bottom-bar');
  if (vp.isMobile && hasShell) await expect.soft(bottomBar).toBeVisible();
  else await expect.soft(bottomBar).toBeHidden();

  if (vp.isMobile) {
    // 3. Single-column form grids on phones
    const multiCol = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '.form-grid, .form-grid-2, .form-grid-3, .form-grid-4',
        ),
      ).some(
        (g) => window.getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length > 1,
      ),
    );
    expect.soft(multiCol, 'multi-column form grid on a phone').toBe(false);

    // 4. Tap targets (CLAUDE.md h)
    const small = await page.evaluate(() => {
      const bad: string[] = [];
      const els = document.querySelectorAll<HTMLElement>(
        'button.btn, a.btn, [role="tab"], .mobile-bottom-bar__item',
      );
      for (const b of Array.from(els)) {
        if (b.classList.contains('btn--link')) continue;
        if (!b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.right <= 0) continue; // off-canvas
        const min = b.classList.contains('btn--sm') ? 36 : 44;
        if (r.height < min || r.width < min) {
          const name = (b.getAttribute('aria-label') ?? b.textContent).trim().slice(0, 30);
          bad.push(`"${name}" ${String(Math.round(r.width))}x${String(Math.round(r.height))}`);
        }
      }
      return bad;
    });
    expect.soft(small, 'tap targets under 44 px').toEqual([]);
  }

  // 5. axe serious / critical
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = res.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${String(v.nodes.length)})`);
  if (A11Y_ENFORCED.has(id)) {
    expect.soft(serious, 'axe serious / critical').toEqual([]);
  } else if (serious.length > 0) {
    test.info().annotations.push({
      type: 'a11y-report-only',
      description: `${id} @ ${vp.label}: ${serious.join(', ')}`,
    });
  }
}

test.describe('Responsive & accessibility audit (P4-06, real stack)', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(
      testInfo.project.name !== 'desktop-chrome' && testInfo.project.name !== 'desktop-chromium',
      'Sets 390 / 768 / 1280 px itself',
    );
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of VIEWPORTS) {
    test(`login at ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/#/login');
      await expect(page.locator('#login-email')).toBeVisible();
      await settle(page);
      await audit(page, 'login', vp, false);
    });
  }

  for (const id of AUDIT_IDS) {
    test(`${id} at 390 / 768 / 1280 px`, async ({ browser }) => {
      const route = routeById(id);
      const d = await asUser(browser, route.user, route.path);
      try {
        for (const vp of VIEWPORTS) {
          await test.step(vp.label, async () => {
            await d.page.setViewportSize({ width: vp.width, height: vp.height });
            await expect(d.page.locator('main')).toBeVisible();
            await settle(d.page);
            await audit(d.page, id, vp, true);
          });
        }
        expect(d.errors, 'console errors').toEqual([]);
      } finally {
        await d.context.close();
      }
    });
  }

  // Keyboard-only flows
  test('keyboard-only flow: login', async ({ page }) => {
    await page.goto('/#/login');
    await page.getByLabel('Email', { exact: true }).focus();
    await page.keyboard.type(USERS.rm);
    await page.keyboard.press('Tab');
    await page.keyboard.type(PASSWORD); // RMS_DEMO_PASSWORD = the local UAT password
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 15_000 });
  });

  test('keyboard-only flow: GS creation reaches a form control', async ({ browser }) => {
    const d = await asUser(browser, USERS.gate, '/gs/new');
    try {
      await settle(d.page);
      await d.page
        .locator('main')
        .focus()
        .catch(() => undefined);
      let tag = '';
      for (let i = 0; i < 40 && !['INPUT', 'SELECT', 'TEXTAREA'].includes(tag); i += 1) {
        await d.page.keyboard.press('Tab');
        tag = await d.page.evaluate(() =>
          document.activeElement?.closest('main') ? document.activeElement.tagName : '',
        );
      }
      expect(['INPUT', 'SELECT', 'TEXTAREA']).toContain(tag);
    } finally {
      await d.context.close();
    }
  });

  test('keyboard-only flow: CN workspace has a focusable control in main', async ({ browser }) => {
    const d = await asUser(browser, USERS.accounts, '/credit-notes');
    try {
      await settle(d.page);
      let inMain = false;
      for (let i = 0; i < 60 && !inMain; i += 1) {
        await d.page.keyboard.press('Tab');
        inMain = await d.page.evaluate(() => {
          const a = document.activeElement;
          return !!a && a !== document.body && !!a.closest('main');
        });
      }
      expect(inMain, 'Tab reaches a control inside <main>').toBe(true);
    } finally {
      await d.context.close();
    }
  });
});
