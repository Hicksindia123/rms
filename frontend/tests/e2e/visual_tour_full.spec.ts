import { mkdirSync, writeFileSync } from 'node:fs';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import {
  ALL_ROUTES,
  ARTIFACTS,
  concretePath,
  resolveRecords,
  shotName,
  type RecordKey,
  type TourRoute,
} from './support/routes';
import { apiAvailable, asUser } from './support/stack';

/**
 * Full visual tour (DEC-79 Phase 0, docs/UI_TRANSFORMATION_PROMPT.md §6 / §9.2 item 4) against the
 * REAL local stack: every route of the route & role matrix (support/routes.ts) at 360 / 768 / 1280
 * / 1536 px, as the role that opens it.
 *
 * Per route and width it asserts: no console errors, no failed requests (4xx / 5xx; 403 permission
 * probes are recorded but allowed), no horizontal overflow, a visible page heading, and no
 * "Loading…" left after 20 s. Screenshots: <repo>/test-results/tour/<phase>/<route>-<width>.png,
 * findings: <repo>/test-results/tour/<phase>/summary/<route>.json. RMS_TOUR_PHASE names the set (default
 * "current"; Phase 0 captured "baseline").
 *
 * Heading: an <h1> inside <main> is the target (§4.3 PageHeader; the topbar has its own <h1>).
 * Until the screens are migrated an <h2> page heading is accepted and the route is listed as `h1Missing` in its summary; set
 * RMS_TOUR_STRICT_H1=1 to require the <h1>.
 *
 * Accessibility (§9.2 item 5), at 360 and 1280 px: axe (wcag2a / wcag2aa) serious + critical
 * violations, and tap targets (button.btn, a.btn, [role=tab], .mobile-bottom-bar__item; 44 px,
 * `.btn--sm` 36 px, `.btn--link` exempt — same rule as responsive_a11y_audit.spec.ts) at 360 px.
 * Recorded in the summary; REPORT-ONLY until the screens are migrated (RMS_TOUR_STRICT_A11Y=1
 * makes them fail the test).
 *
 * Needs the API (RMS_E2E_API) and web app (RMS_E2E_PORT); run with --workers=1 on desktop-chrome.
 * Record routes use the newest record in the local DB; run the business-flow specs first.
 */
const PHASE = process.env.RMS_TOUR_PHASE ?? 'current';
const STRICT_H1 = process.env.RMS_TOUR_STRICT_H1 === '1';
const STRICT_A11Y = process.env.RMS_TOUR_STRICT_A11Y === '1';
const A11Y_WIDTHS = new Set([360, 1280]);
const OUT = `${ARTIFACTS}/tour/${PHASE}`;

const WIDTHS = [
  { width: 360, height: 780 },
  { width: 768, height: 1024 },
  { width: 1280, height: 900 },
  { width: 1536, height: 960 },
];

let records: Record<RecordKey, string | null> | null = null;
function recordIds(): Record<RecordKey, string | null> {
  records ??= resolveRecords();
  return records;
}

interface WidthFindings {
  width: number;
  consoleErrors: string[];
  failedRequests: string[];
  forbidden: string[];
  overflowPx: number;
  heading: 'h1' | 'h2' | 'none';
  stuckLoading: boolean;
  /** axe serious / critical violations as "<rule id> (<node count>)"; null = not measured. */
  axe: string[] | null;
  /** Tap targets under the minimum; null = not measured (only at 360 px). */
  smallTargets: string[] | null;
}

/** Chrome logs every failed resource as a console error; 403 probes are tracked separately. */
const isForbiddenNoise = (text: string): boolean =>
  /status of 403/.test(text) || /\b403\b.*Forbidden/i.test(text);

async function axeSerious(page: Page): Promise<string[]> {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  return res.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${String(v.nodes.length)})`);
}

async function smallTapTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      'button.btn, a.btn, [role="tab"], .mobile-bottom-bar__item',
    );
    for (const b of Array.from(els)) {
      if (b.classList.contains('btn--link')) continue;
      if (!b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right <= 0) continue;
      const min = b.classList.contains('btn--sm') ? 36 : 44;
      if (r.height < min || r.width < min) {
        const name = (b.getAttribute('aria-label') ?? b.textContent).trim().slice(0, 30);
        bad.push(`"${name}" ${String(Math.round(r.width))}x${String(Math.round(r.height))}`);
      }
    }
    return bad;
  });
}

async function measure(page: Page): Promise<{ overflowPx: number; heading: 'h1' | 'h2' | 'none' }> {
  return page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    const overflowPx = Math.max(0, el.scrollWidth - el.clientWidth);
    const visible = (sel: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(sel)).some((h) => {
        const r = h.getBoundingClientRect();
        const s = window.getComputedStyle(h);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      });
    const heading = visible('main h1') ? 'h1' : visible('main h2') ? 'h2' : 'none';
    return { overflowPx, heading } as const;
  });
}

test.describe('Full visual tour (DEC-79)', () => {
  test.describe.configure({ mode: 'default' });

  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    // The tour sets 360 / 768 / 1280 / 1536 px itself, so the mobile / tablet projects would only
    // repeat it; the three desktop engines each run it (§9.3 item 4: Chromium, Firefox, WebKit).
    test.skip(
      !['desktop-chrome', 'desktop-firefox', 'desktop-webkit'].includes(testInfo.project.name),
      'Sets 360 / 768 / 1280 / 1536 px itself; runs on the three desktop engines',
    );
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const route of ALL_ROUTES) {
    test(`${route.kind} ${route.id} (${route.user.split('@')[0] ?? ''})`, async ({ browser }) => {
      test.setTimeout(240_000);
      const path = concretePath(route, recordIds());
      test.skip(
        path === null,
        `no ${route.record ?? ''} record in the local DB — run the business-flow specs first`,
      );
      if (path === null) return;

      const d = await asUser(browser, route.user, path);
      const failed: string[] = [];
      const forbidden: string[] = [];
      d.page.on('response', (r) => {
        if (r.status() === 403) forbidden.push(`403 ${r.request().method()} ${r.url()}`);
        else if (r.status() >= 400) {
          failed.push(`${String(r.status())} ${r.request().method()} ${r.url()}`);
        }
      });
      d.page.on('requestfailed', (r) => {
        const err = r.failure()?.errorText ?? '';
        if (!err.includes('ERR_ABORTED')) failed.push(`${err} ${r.method()} ${r.url()}`);
      });

      const findings: WidthFindings[] = [];
      mkdirSync(`${OUT}/summary`, { recursive: true });
      for (const vp of WIDTHS) {
        const errStart = d.errors.length;
        const failStart = failed.length;
        const forbidStart = forbidden.length;
        await d.page.setViewportSize(vp);
        await d.page.waitForLoadState('networkidle');
        const loading = d.page.getByText(/Loading|Preparing/).filter({ visible: true });
        let stuckLoading = false;
        try {
          await expect(loading).toHaveCount(0, { timeout: 20_000 });
        } catch {
          stuckLoading = true;
        }
        await d.page.waitForTimeout(250); // let resize-driven layout settle
        const m = await measure(d.page);
        const axe = A11Y_WIDTHS.has(vp.width) ? await axeSerious(d.page) : null;
        const smallTargets = vp.width === 360 ? await smallTapTargets(d.page) : null;
        // Full page, clipped at 16,000 px: long lists on a busy test DB exceed WebKit's 32,767 px
        // screenshot limit (the checks above already measured the whole page).
        const pageHeight = await d.page.evaluate(() => document.documentElement.scrollHeight);
        await d.page.screenshot({
          path: `${OUT}/${shotName(route, vp.width)}.png`,
          fullPage: true,
          ...(pageHeight > 16_000 ? { clip: { x: 0, y: 0, width: vp.width, height: 16_000 } } : {}),
        });
        const f: WidthFindings = {
          width: vp.width,
          consoleErrors: d.errors.slice(errStart).filter((e) => !isForbiddenNoise(e)),
          failedRequests: failed.slice(failStart),
          forbidden: forbidden.slice(forbidStart),
          overflowPx: m.overflowPx,
          heading: m.heading,
          stuckLoading,
          axe,
          smallTargets,
        };
        findings.push(f);
        expect.soft(f.consoleErrors, `console errors at ${String(vp.width)}`).toEqual([]);
        expect.soft(f.failedRequests, `failed requests at ${String(vp.width)}`).toEqual([]);
        expect.soft(f.overflowPx, `horizontal overflow at ${String(vp.width)}`).toBe(0);
        expect.soft(f.stuckLoading, `still "Loading…" at ${String(vp.width)}`).toBe(false);
        expect
          .soft(
            STRICT_H1 ? f.heading === 'h1' : f.heading !== 'none',
            `page heading at ${String(vp.width)}`,
          )
          .toBe(true);
        if (STRICT_A11Y) {
          expect.soft(f.axe ?? [], `axe serious/critical at ${String(vp.width)}`).toEqual([]);
          expect.soft(f.smallTargets ?? [], `tap targets at ${String(vp.width)}`).toEqual([]);
        }
      }
      writeFileSync(
        `${OUT}/summary/${route.id}.json`,
        JSON.stringify(
          {
            route: { ...route, concretePath: path } satisfies TourRoute & { concretePath: string },
            h1Missing: findings.some((f) => f.heading !== 'h1'),
            axeSerious: [...new Set(findings.flatMap((f) => f.axe ?? []))],
            smallTargets: findings.find((f) => f.width === 360)?.smallTargets ?? [],
            findings,
          },
          null,
          2,
        ),
      );
      await d.context.close();
    });
  }
});
