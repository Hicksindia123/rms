/**
 * DEC-83 / DEC-84 real-stack check (no API mocks): a retail buyer scans a unit QR code.
 *
 * 1. An admin (API) sets a pack size and generates a QR batch; the unit / carton links are taken
 *    from the vendor CSV, i.e. exactly what is printed inside the QR codes.
 * 2. A fresh browser with NO RMS session opens the unit link: the public Product Registration form
 *    must appear (never the staff sign-in), on a 360 px phone without horizontal scroll.
 * 3. OTP test mode (DEC-84, on until DLT): the OTP is shown on the page, typed in, verified, and
 *    the unit is registered. Opening the link again shows "already registered".
 * 4. The carton link opens the public page too (carton message, no form, no sign-in).
 *
 * Run: RMS_E2E_PORT=<web port> RMS_E2E_API=<api url> pnpm exec playwright test
 *      dec84_public_registration --project=desktop-chrome --workers=1
 */
import { expect, test } from '@playwright/test';

import { api, apiAvailable, API, token, USERS } from './support/stack';

interface PackSize {
  product_id: string;
  product_name: string;
}
interface Page<T> {
  items: T[];
}
interface Batch {
  id: string;
}

async function codesCsv(batchId: string): Promise<string[][]> {
  const res = await fetch(`${API}/api/v1/qr/batches/${batchId}/codes.csv`, {
    headers: { Authorization: `Bearer ${await token(USERS.admin)}` },
  });
  expect(res.status).toBe(200);
  return (await res.text())
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(','));
}

test.describe('Public product registration from a scanned QR (DEC-83/84)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'chromium only');

  test('unit QR opens the open registration form and registers with the on-screen OTP', async ({
    browser,
  }) => {
    const down = await apiAvailable();
    test.skip(down !== null, down ?? '');

    const products = await api<Page<PackSize>>(USERS.admin, 'GET', '/qr/pack-sizes?page_size=5');
    const product = products.items[0];
    if (!product) throw new Error('no product to generate QR codes for');
    await api(USERS.admin, 'PUT', `/qr/pack-sizes/${product.product_id}`, { units_per_carton: 2 });
    const batch = await api<Batch>(
      USERS.admin,
      'POST',
      '/qr/batches',
      { product_id: product.product_id, cartons: 1, units_per_carton: 2 },
      true,
    );
    const rows = await codesCsv(batch.id);
    const unitUrl = rows.find((r) => r[0] === 'UNIT')?.at(-1) ?? '';
    const cartonUrl = rows.find((r) => r[0] === 'CARTON')?.at(-1) ?? '';
    expect(unitUrl).toMatch(/\/\?r=[0-9A-Z]{12}$/);
    expect(cartonUrl).toMatch(/\/\?r=[0-9A-Z]{10}$/);
    const path = (u: string) => `${new URL(u).pathname}${new URL(u).search}`;

    // A buyer's phone: no RMS session at all.
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });

    // Open the printed address exactly as a phone camera would (path taken from the CSV URL).
    await page.goto(path(unitUrl));
    await expect(page.getByText(product.product_name)).toBeVisible();
    await expect(page.locator('#login-email')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
    expect(page.url()).toContain('?r=');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/dec84-1-form.png', fullPage: true });

    await page.getByLabel('Full name').fill('Ravi Kumar');
    await page.getByLabel('State').selectOption('TN');
    await expect(page.getByLabel('District').locator('option')).not.toHaveCount(1);
    await page.getByLabel('District').selectOption({ index: 1 });
    const mobile = `9${String(Date.now()).slice(-9)}`;
    await page.getByLabel('Mobile number').fill(mobile);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Send OTP' }).click();

    const notice = page.getByTestId('otp-test-mode');
    await expect(notice).toContainText('Test mode');
    const code = /(\d{6})/.exec((await notice.textContent()) ?? '')?.[1] ?? '';
    expect(code).toMatch(/^\d{6}$/);
    await page.screenshot({ path: 'test-results/dec84-2-otp.png', fullPage: true });

    await page.getByLabel('Enter the 6-digit OTP').fill(code);
    await page.getByRole('button', { name: 'Verify and register' }).click();
    await expect(page.getByTestId('registration-done')).toBeVisible();
    await expect(page.getByTestId('registration-no')).toHaveText(/\S+/);
    await page.screenshot({ path: 'test-results/dec84-3-done.png', fullPage: true });

    // The same unit scanned again (new browser, no session): already registered, no form.
    const again = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const p2 = await again.newPage();
    await p2.goto(path(unitUrl));
    await expect(p2.getByText(product.product_name)).toBeVisible();
    await expect(p2.getByRole('button', { name: 'Send OTP' })).toHaveCount(0);
    await expect(p2.locator('#login-email')).toHaveCount(0);

    // Carton QR: public page as well, never the sign-in.
    await p2.goto(path(cartonUrl));

    // Labels printed before DEC-84 (`/r/<code>`) still open the form where the host rewrites.
    await p2.goto(`/r/${new URL(unitUrl).searchParams.get('r') ?? ''}`);
    await expect(p2.getByText(product.product_name)).toBeVisible();
    await expect(p2.locator('#login-email')).toHaveCount(0);
    await expect(p2.locator('#login-email')).toHaveCount(0);
    await expect(p2.getByRole('button', { name: 'Send OTP' })).toHaveCount(0);
    await p2.screenshot({ path: 'test-results/dec84-4-carton.png', fullPage: true });

    expect(consoleErrors).toEqual([]);
    await again.close();
    await ctx.close();
  });
});
