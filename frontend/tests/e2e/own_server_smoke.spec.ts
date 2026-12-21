import { expect, test } from '@playwright/test';

import {
  API,
  api,
  apiAvailable,
  asUser,
  createGs,
  expectNoHorizontalOverflow,
  FIXTURES,
  USERS,
} from './support/stack';

/**
 * Own_Server smoke test: the self-hosted stack (deploy/own-server) end to end, at 360 px and
 * 1280 px. Run against it with
 *   RMS_E2E_PORT=18080 RMS_E2E_API=http://localhost:18081 RMS_E2E_ENV_FILE=<file with
 *   VITE_SUPABASE_URL=http://localhost:18082 and VITE_SUPABASE_ANON_KEY=...>
 * 1. Sign-in through the real login form (self-hosted Auth via sb-gateway; the API accepts its
 *    tokens), the live-update websocket (/realtime/v1) opens, no console errors.
 * 2. Uploads: the signed upload link points at the PUBLIC Supabase address (SUPABASE_PUBLIC_URL),
 *    the file goes through sb-gateway into Storage, and the unboxing screen shows it again.
 * Needs the e2e users (anuj / aman / admin) to exist on the stack.
 */
// Where the web app expects Supabase / storage links: the separate sb address (domain / local
// mode) or, in quick mode, the app's own address (RMS_E2E_BASE_URL, links path-only).
const SB = process.env.RMS_E2E_SB_URL ?? 'http://localhost:18082';
const QUICK = process.env.RMS_E2E_BASE_URL !== undefined;

const WIDTHS = [
  { name: 'phone-360', width: 360, height: 780 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

test.describe('Own_Server smoke', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Sets 360 / 1280 px widths itself');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const vp of WIDTHS) {
    test(`sign-in form, dashboard and live updates at ${vp.name}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        timezoneId: 'Asia/Kolkata',
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));
      const realtime = page.waitForEvent('websocket', {
        predicate: (ws) => ws.url().includes('/realtime/v1/'),
        timeout: 60_000,
      });

      await page.goto('/');
      await page.locator('#login-email').fill(USERS.aman);
      await page.locator('#login-password').fill(process.env.RMS_DEMO_PASSWORD ?? '');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({
        timeout: 30_000,
      });
      const ws = await realtime;
      expect(ws.url()).toContain(`${new URL(SB).host}/realtime/v1/`);
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/own-server/${vp.name}-signed-in.png` });
      expect(errors).toEqual([]);
      await context.close();
    });
  }

  test('uploads go through the public Supabase address and come back', async ({ browser }) => {
    test.setTimeout(180_000);
    const gs = await createGs('OWNSRV');
    await api(USERS.aman, 'POST', `/gs/${gs.id}/unboxing/start`, {});
    // The signed upload link the API hands out must use the public address, not http://kong:8000.
    const ticket = await api<{ attachment: { id: string }; upload: { url: string } }>(
      USERS.aman,
      'POST',
      `/gs/${gs.id}/attachments/upload-url`,
      {
        kind: 'UNBOXING_VIDEO',
        mime_type: 'video/mp4',
        size_bytes: FIXTURES.VIDEO.length,
        box_no: 1,
      },
    );
    expect(ticket.upload.url.startsWith(QUICK ? '/storage/v1/' : `${SB}/storage/v1/`)).toBe(true);
    expect(ticket.upload.url).not.toContain('kong');
    expect(API.length).toBeGreaterThan(0);
    // The browser-side PUT through sb-gateway into Storage, then the API confirms the object.
    const put = await fetch(new URL(ticket.upload.url, SB), {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'x-upsert': 'false' },
      body: new Uint8Array(FIXTURES.VIDEO),
    });
    expect(put.status, await put.clone().text()).toBe(200);
    await api(USERS.aman, 'POST', `/attachments/${ticket.attachment.id}/confirm`, {});

    const d = await asUser(browser, USERS.aman, `/gs/${gs.id}/unboxing`);
    await d.page.setViewportSize({ width: 1280, height: 900 });
    await expect(d.page.getByTestId('evidence-video')).toHaveCount(1, { timeout: 30_000 });
    await d.page.screenshot({ path: 'test-results/own-server/unboxing-video.png', fullPage: true });
    expect(d.errors).toEqual([]);
    await d.context.close();
  });

  test('a large carton video uses resumable (TUS) upload through the gateway', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const gs = await createGs('OWNTUS');
    const d = await asUser(browser, USERS.aman, `/gs/${gs.id}/unboxing`);
    await d.page.setViewportSize({ width: 1280, height: 900 });
    await d.page.getByRole('button', { name: /^Start / }).click();
    const tus = d.page.waitForRequest(
      (r) =>
        r.url().includes(`${new URL(SB).host}/storage/v1/upload/resumable`) &&
        r.method() === 'PATCH',
      { timeout: 60_000 },
    );
    // 13 MB: above the 6 MB resumable threshold, so the app uploads in 6 MB TUS chunks.
    await d.page.getByTestId('video-file-input').setInputFiles({
      name: 'carton-1.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.alloc(13 * 1024 * 1024, 7),
    });
    await tus;
    await expect(d.page.getByTestId('evidence-video')).toHaveCount(1, { timeout: 180_000 });
    await d.page.screenshot({ path: 'test-results/own-server/unboxing-tus.png', fullPage: true });
    expect(d.errors).toEqual([]);
    await d.context.close();
  });
});
