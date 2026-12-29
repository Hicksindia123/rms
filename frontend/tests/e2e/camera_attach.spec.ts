import { expect, test, type Page } from '@playwright/test';

import { expectNoHorizontalOverflow } from './support/stack';

/**
 * DEC-103 Attach → Camera / Gallery for the unboxing user and the E-Commerce gate user, in the
 * installed Google Chrome with its fake webcam: a real getUserMedia + MediaRecorder run, so the MP4
 * itself is checked. API, sign-in and storage are mocked: no backend is needed or contacted.
 * Phone behaviour (native camera input) runs with a phone user agent at 360 px.
 *
 * Run: RMS_E2E_PORT=<vite port> playwright test camera_attach --project=desktop-chrome
 */
test.use({
  channel: 'chrome',
  permissions: ['camera', 'microphone'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const MB = 1024 * 1024;

const FORM_CONFIG = {
  return_types: [{ code: 'ECOMMERCE_RETURN', label: 'E-Commerce Return' }],
  platforms: [{ code: 'AMAZON', label: 'Amazon' }],
  product_types: [{ code: 'DIFFERENT_PRODUCT', label: 'Different Product' }],
  qc_routings: [{ code: 'TICKET_RAISE', label: 'Ticket Raise' }],
  business_today: '2026-12-29',
  min_entry_date: '2026-12-22',
  order_id_pattern: '^[A-Za-z0-9-]{3,40}$',
  video: {
    mime_types: ['video/mp4', 'video/quicktime'],
    extensions: ['mov', 'mp4', 'qt'],
    max_bytes: 1024 * MB,
  },
  images: {
    mime_types: ['image/jpeg', 'image/png'],
    extensions: ['jpeg', 'jpg', 'png'],
    max_bytes_each: 25 * MB,
    max_total_bytes: 50 * MB,
  },
  ticket_sla_hours: 2,
  max_items: 50,
};

const UNBOXING = {
  goods_slip: {
    id: 'gs-1',
    gs_no: 'GS/2026-27/00001',
    status: 'UNBOXING',
    party_name: 'Demo Party',
    station_name: 'Agra',
    carton_count: 2,
    box_count: 2,
    missing_documentation: false,
    gate_document_code: null,
    gate_document_label: null,
  },
  checklist: {
    video_ok: false,
    video_count: 0,
    doc_photo_count: 0,
    classified_doc_photo_count: 0,
    parcel_photo_count: 0,
    missing_documentation: false,
    video_per_box_required: true,
    carton_count: 2,
    cartons_with_video: 0,
    boxes_missing_video: [1, 2],
    missing: ['VIDEO_PER_CARTON'],
    ready: false,
  },
  attachments: [],
  documents: [],
  exceptions: [],
  form_version_id: 'fv',
  form_snapshot: { form_code: 'S1_UNBOXING', name: 'Unboxing', version_no: 2, fields: [] },
  limits: {
    max_video_bytes: 1024 * MB,
    max_document_bytes: 25 * MB,
    resumable_threshold_bytes: 6 * MB,
  },
  permissions: { can_perform: true },
  gate_documents: [],
  document_types: [{ code: 'INVOICE', label: 'Invoice', required_fields: [] }],
};

interface Declared {
  mime_type: string;
  size_bytes: number;
  file_name: string;
  box_no?: number;
}

/** Signed-in session, mocked API and storage. Collects console errors and declared uploads. */
async function mockStack(page: Page) {
  const errors: string[] = [];
  const declared: Declared[] = [];
  const created: Array<{ video?: Declared; images: Declared[] }> = [];
  const puts: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const session = {
      access_token: 'fake-jwt',
      token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      expires_in: 3600,
      refresh_token: 'fake',
      user: { id: 'u-1', aud: 'authenticated', role: 'authenticated', email: 'u@example.com' },
    };
    for (const host of ['127', 'localhost']) {
      window.localStorage.setItem(`sb-${host}-auth-token`, JSON.stringify(session));
    }
  });
  // Realtime: accepted and left silent.
  await page.routeWebSocket(/\/realtime\/v1\//, () => undefined);
  await page.route('**/auth/v1/**', (r) => r.fulfill({ json: { id: 'u-1' } }));
  await page.route('**/mock-storage/**', async (r) => {
    puts.push(r.request().headers()['content-type'] ?? '');
    await r.fulfill({ status: 200, json: {} });
  });
  await page.route('**/api/v1/**', async (r) => {
    const url = new URL(r.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const ticket = { method: 'SIGNED_PUT', url: `${url.origin}/mock-storage/f`, object_path: 'p' };
    if (path === '/me/journey') return r.fulfill({ json: { entries: [], hidden_features: [] } });
    if (path === '/me') {
      return r.fulfill({
        json: {
          profile: { id: 'u-1', email: 'u@example.com', full_name: 'Test', is_super_admin: true },
          roles: [],
          permissions: [],
          step_codes: [],
        },
      });
    }
    if (path === '/ecommerce-returns/form-config') return r.fulfill({ json: FORM_CONFIG });
    if (path === '/ecommerce-returns' && r.request().method() === 'POST') {
      const body = r.request().postDataJSON() as { video?: Declared; images: Declared[] };
      created.push(body);
      const files = [...(body.video ? [body.video] : []), ...body.images];
      return r.fulfill({
        json: {
          ecommerce_return: { id: 'r-1', return_no: 'ECR/1', status_label: 'Draft', items: [] },
          uploads: files.map((f, i) => ({
            media: {
              id: `m-${String(i)}`,
              kind: f.mime_type.startsWith('video/') ? 'PACKAGE_VIDEO' : 'IMAGE',
              ...f,
            },
            upload: ticket,
          })),
        },
      });
    }
    if (path.endsWith('/submit')) {
      return r.fulfill({
        json: { id: 'r-1', return_no: 'ECR/1', status_label: 'Ticket Pending', items: [] },
      });
    }
    if (path.endsWith('/unboxing')) return r.fulfill({ json: UNBOXING });
    if (path.endsWith('/attachments/upload-url')) {
      const body = r.request().postDataJSON() as Declared;
      declared.push(body);
      return r.fulfill({ json: { attachment: { id: 'a-1' }, upload: ticket } });
    }
    if (path.endsWith('/confirm')) return r.fulfill({ json: { id: 'a-1' } });
    return r.fulfill({ json: [] });
  });
  return { errors, declared, created, puts };
}

/** Record ~3 s, then check the real file behind the review player. */
async function recordVideo(page: Page) {
  await page.getByTestId('attach-camera').click();
  await expect(page.getByTestId('camera-dialog')).toHaveAttribute('data-phase', 'live');
  await expectNoHorizontalOverflow(page);
  await page.getByTestId('camera-shoot').click();
  await expect(page.getByTestId('camera-clock')).toHaveText('REC 00:02', { timeout: 20_000 });
  await page.screenshot({
    path: `test-results/camera/recording-${String(page.viewportSize()?.width)}.png`,
  });
  await page.getByTestId('camera-stop').click();
  const review = page.getByTestId('camera-review');
  await expect(review).toBeVisible();
  const info = await review.evaluate(async (el: HTMLVideoElement) => {
    const file = new Uint8Array(await (await fetch(el.src)).arrayBuffer());
    const text = new TextDecoder('latin1').decode(file);
    if (el.readyState < 1) {
      await new Promise((ok) => {
        el.addEventListener('loadedmetadata', ok, { once: true });
      });
    }
    await el.play();
    await new Promise((ok) => setTimeout(ok, 500));
    return {
      box: text.slice(4, 8),
      h264: /avc[13]/.test(text),
      bytes: file.length,
      error: el.error?.message ?? null,
      duration: el.duration,
      width: el.videoWidth,
      played: el.currentTime > 0,
    };
  });
  test.info().annotations.push({ type: 'recorded', description: JSON.stringify(info) });
  expect(info.box, 'a real MP4 container').toBe('ftyp');
  expect(info.h264, JSON.stringify(info)).toBe(true);
  expect(info.width, JSON.stringify(info)).toBeGreaterThanOrEqual(640);
  expect(info.duration).toBeGreaterThan(2);
  expect(info.duration).toBeLessThan(15);
  expect(info.played).toBe(true);
  await page.getByTestId('camera-use').click();
  await expect(page.getByTestId('camera-dialog')).toHaveCount(0);
}

test.beforeEach(({ browserName }, testInfo) => {
  test.skip(
    browserName !== 'chromium' || testInfo.project.name !== 'desktop-chrome',
    'Sets browser, user agent and widths itself',
  );
});

for (const width of [360, 1280]) {
  test(`unboxing: attach → camera records an MP4 for the carton at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const m = await mockStack(page);
    await page.goto('/#/gs/gs-1/unboxing');
    await page.getByTestId('record-video').click();
    for (const id of ['attach-camera', 'attach-gallery']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: `test-results/camera/choice-${String(width)}.png` });
    await recordVideo(page);
    await expect.poll(() => m.puts).toEqual(['video/mp4']);
    expect(m.declared[0]).toMatchObject({
      kind: 'UNBOXING_VIDEO',
      mime_type: 'video/mp4',
      box_no: 1,
    });
    expect(m.declared[0]?.file_name).toMatch(/\.mp4$/);
    expect(m.declared[0]?.size_bytes).toBeGreaterThan(10_000);

    // Carton document: a photo from the webcam.
    await page.getByRole('button', { name: 'Attach photo' }).click();
    await page.getByTestId('attach-camera').click();
    await expect(page.getByTestId('camera-dialog')).toHaveAttribute('data-phase', 'live');
    await page.getByTestId('camera-shoot').click();
    await page.getByTestId('camera-use').click();
    await expect(page.getByLabel('Photos to upload')).toContainText(/photo-.*\.jpg/);
    await expectNoHorizontalOverflow(page);
    expect(m.errors).toEqual([]);
  });

  test(`gate online: video from the camera, image from the gallery at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const m = await mockStack(page);
    await page.goto('/#/ecom-returns/new');
    await page.getByLabel(/Platform/).selectOption('AMAZON');
    await page.getByLabel(/Order ID/).fill('OD-123');
    await page.getByLabel('Different Product').check();
    await page.getByLabel(/Different Product Name/).fill('Toy car');
    await page.getByLabel('Ticket Raise').check();
    await page
      .getByTestId('picker-ecom-video')
      .getByRole('button', { name: 'Attach video' })
      .click();
    await recordVideo(page);
    await expect(page.getByTestId('picker-ecom-video')).toContainText(/video-.*\.mp4/);

    await page.getByRole('button', { name: 'Attach images' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('attach-gallery').click();
    await (
      await chooser
    ).setFiles({ name: 'box.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(2048, 7) });
    await expect(page.getByTestId('picker-ecom-images')).toContainText('box.jpg');
    await expectNoHorizontalOverflow(page);
    await page.screenshot({
      path: `test-results/camera/gate-${String(width)}.png`,
      fullPage: true,
    });
    await page.getByTestId('ecom-record').click();
    await expect.poll(() => m.puts).toEqual(['video/mp4', 'image/jpeg']);
    expect(m.created[0]?.video?.mime_type).toBe('video/mp4');
    expect(m.created[0]?.images).toHaveLength(1);
    expect(m.errors).toEqual([]);
  });
}

test.describe('phone', () => {
  test.use({
    userAgent: PHONE_UA,
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
  });

  for (const screen of [
    { path: '/#/gs/gs-1/unboxing', open: 'Attach video for carton 1' },
    { path: '/#/ecom-returns/new', open: 'Attach video' },
  ]) {
    test(`opens the phone's own camera on ${screen.path}`, async ({ page }) => {
      const m = await mockStack(page);
      await page.goto(screen.path);
      await page.getByRole('button', { name: screen.open }).tap();
      const chooser = page.waitForEvent('filechooser');
      await page.getByTestId('attach-camera').tap();
      const input = (await chooser).element();
      expect(await input.getAttribute('capture')).toBe('environment');
      expect(await input.getAttribute('accept')).toBe('video/*');
      await expect(page.getByTestId('camera-dialog')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      expect(m.errors).toEqual([]);
    });
  }
});
