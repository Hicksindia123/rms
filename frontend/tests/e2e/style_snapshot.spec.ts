import { mkdirSync, writeFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import {
  ALL_ROUTES,
  ARTIFACTS,
  concretePath,
  PRINT_ROUTES,
  resolveRecords,
  type RecordKey,
} from './support/routes';
import { apiAvailable, asUser } from './support/stack';

/**
 * Computed-style snapshot (DEC-79): proves a CSS refactor (file split, de-duplication, moving
 * rules) changes NOTHING on screen. For every route of support/routes.ts at 360 and 1280 px (and
 * the print pages under print media) it records, per element, a fixed list of computed
 * properties, plus ::before / ::after. Compare two runs with
 * `node scripts/compare-style-snapshots.mjs <phaseA> <phaseB>`.
 *
 * Output: <repo>/test-results/styles/<RMS_STYLE_PHASE>/<route>-<width|print>.json. Animations and
 * transitions are switched off so both runs see final states. Real stack, desktop-chrome,
 * --workers=1; run both snapshots against the same data back to back.
 */
const PHASE = process.env.RMS_STYLE_PHASE ?? 'current';
const OUT = `${ARTIFACTS}/styles/${PHASE}`;
const WIDTHS = [360, 1280];

/** Properties that decide what a user sees. Layout sizes are included: a moved rule that changes
 * a margin shows up in the element's and its neighbours' geometry. */
const PROPS = [
  'display',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'z-index',
  'float',
  'box-sizing',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'background-color',
  'background-image',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
  'text-align',
  'text-decoration-line',
  'white-space',
  'word-break',
  'overflow-x',
  'overflow-y',
  'opacity',
  'visibility',
  'box-shadow',
  'transform',
  'outline-style',
  'outline-width',
  'outline-color',
  'cursor',
  'flex-direction',
  'flex-wrap',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'justify-content',
  'align-items',
  'align-self',
  'row-gap',
  'column-gap',
  'grid-template-columns',
  'grid-template-rows',
  'list-style-type',
  'vertical-align',
  'object-fit',
  'fill',
  'stroke',
  'content',
  'break-inside',
  'page-break-inside',
];

const NO_MOTION = `*, *::before, *::after {
  animation: none !important; transition: none !important; caret-color: transparent !important;
}`;

async function snapshot(page: Page): Promise<unknown> {
  return page.evaluate((props) => {
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      let e: Element | null = el;
      while (e && e !== document.documentElement) {
        const parent: Element | null = e.parentElement;
        const idx = parent ? Array.from(parent.children).indexOf(e) + 1 : 1;
        parts.unshift(`${e.tagName.toLowerCase()}:${String(idx)}`);
        e = parent;
      }
      return parts.join('>');
    };
    const read = (cs: CSSStyleDeclaration) => props.map((p) => cs.getPropertyValue(p));
    const rows: Array<[string, string, string[], string[] | null, string[] | null]> = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (el.closest('script, style, noscript')) continue;
      const before = getComputedStyle(el, '::before');
      const after = getComputedStyle(el, '::after');
      const hasPseudo = (cs: CSSStyleDeclaration) =>
        cs.getPropertyValue('content') !== 'none' && cs.getPropertyValue('content') !== 'normal';
      const cls = typeof el.className === 'string' ? el.className : '';
      rows.push([
        pathOf(el),
        cls.slice(0, 120),
        read(getComputedStyle(el)),
        hasPseudo(before) ? read(before) : null,
        hasPseudo(after) ? read(after) : null,
      ]);
    }
    return { props, rows };
  }, PROPS);
}

let records: Record<RecordKey, string | null> | null = null;
const printIds = new Set(PRINT_ROUTES.map((r) => r.id));

test.describe('Computed-style snapshot (DEC-79)', () => {
  test.beforeEach(async ({ browserName }, testInfo) => {
    testInfo.annotations.push({ type: 'browser', description: browserName });
    test.skip(testInfo.project.name !== 'desktop-chrome', 'One engine is enough for a diff');
    const reason = await apiAvailable();
    test.skip(reason !== null, reason ?? '');
  });

  for (const route of ALL_ROUTES) {
    test(route.id, async ({ browser }) => {
      test.setTimeout(180_000);
      records ??= resolveRecords();
      const path = concretePath(route, records);
      test.skip(path === null, `no ${route.record ?? ''} record in the local DB`);
      if (path === null) return;

      const d = await asUser(browser, route.user, path);
      await d.page.addStyleTag({ content: NO_MOTION });
      mkdirSync(OUT, { recursive: true });
      for (const width of WIDTHS) {
        await d.page.setViewportSize({ width, height: 900 });
        await d.page.waitForLoadState('networkidle');
        await expect(d.page.getByText(/Loading|Preparing/).filter({ visible: true })).toHaveCount(
          0,
          { timeout: 20_000 },
        );
        await d.page.waitForTimeout(300);
        writeFileSync(
          `${OUT}/${route.id}-${String(width)}.json`,
          JSON.stringify(await snapshot(d.page)),
        );
      }
      if (printIds.has(route.id)) {
        await d.page.emulateMedia({ media: 'print' });
        await d.page.waitForTimeout(200);
        writeFileSync(`${OUT}/${route.id}-print.json`, JSON.stringify(await snapshot(d.page)));
      }
      await d.context.close();
    });
  }
});
