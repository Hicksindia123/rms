import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Component gallery pixel diff (DEC-79 §4.3 / §9.2 item 6). The dev-only gallery (#/__ui) renders
 * every kit primitive in its states without the API; each section is compared with its committed
 * baseline (toHaveScreenshot) at 1280 and 360 px, plus the overlays. Chromium only; fonts are
 * self-hosted (deterministic), animations disabled. Intentional changes: re-baseline with
 * `pnpm exec playwright test ui_gallery --project=desktop-chrome --update-snapshots` and say so in
 * the phase report. Also: axe (wcag2a/aa) zero serious / critical on the gallery.
 */
const SECTIONS = [
  'buttons',
  'badges',
  'forms',
  'tabs',
  'cards',
  'progress',
  'data',
  'calendar',
  'sticky',
  'overlays',
];
const WIDTHS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 360, height: 780 },
];
const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const;

async function openGallery(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/#/__ui');
  await expect(page.getByRole('heading', { level: 1, name: 'Component gallery' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test.describe('Component gallery (DEC-79)', () => {
  test.beforeEach(({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Pixel baselines are Chromium only');
  });

  for (const vp of WIDTHS) {
    test(`sections at ${vp.name}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      await openGallery(page, vp.width, vp.height);
      for (const id of SECTIONS) {
        const section = page.locator(`[data-gallery-section="${id}"]`);
        await section.scrollIntoViewIfNeeded();
        await expect(section).toHaveScreenshot(`${id}-${vp.name}.png`, SHOT);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, 'no horizontal overflow').toBe(false);
      expect(errors).toEqual([]);
    });

    test(`overlays at ${vp.name}`, async ({ page }) => {
      await openGallery(page, vp.width, vp.height);
      const open = async (name: string) => {
        await page.getByRole('button', { name, exact: true }).click();
      };
      await open('Open modal');
      await expect(page.getByRole('dialog', { name: 'Generate transfer slip' })).toBeVisible();
      await expect(page).toHaveScreenshot(`modal-${vp.name}.png`, SHOT);
      await page.keyboard.press('Escape');

      await open('Open confirm');
      await expect(page.getByRole('alertdialog', { name: 'Delete this file?' })).toBeVisible();
      await expect(page).toHaveScreenshot(`confirm-${vp.name}.png`, SHOT);
      await page.keyboard.press('Escape');

      await open('Open prompt');
      await expect(page.getByRole('button', { name: 'Reject adjustment' })).toBeDisabled();
      await expect(page).toHaveScreenshot(`prompt-${vp.name}.png`, SHOT);
      await page.keyboard.press('Escape');

      await open('Open drawer');
      await expect(
        page.getByRole('dialog', { name: 'Check before creating the GS' }),
      ).toBeVisible();
      await expect(page).toHaveScreenshot(`drawer-${vp.name}.png`, SHOT);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Actions', exact: true }).click();
      await expect(page.getByRole('menuitem', { name: 'Cancel GS' })).toBeVisible();
      await expect(page).toHaveScreenshot(`menu-${vp.name}.png`, SHOT);
    });
  }

  test('axe: zero serious / critical on the gallery', async ({ page }) => {
    await openGallery(page, 1280, 900);
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const bad = res.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(bad).toEqual([]);
  });
});
