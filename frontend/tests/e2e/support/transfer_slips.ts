import { expect } from '@playwright/test';

import { addItem, api, createGs, gsStatus, unboxed, USERS } from './stack';

/**
 * Locked Replacement GSs for the transfer-slip specs (P5 RM generation, P6 store acknowledgement),
 * built through the API (P4 endpoints).
 */
export interface Product {
  id: string;
  bucket: string;
}

export async function productOf(category: string): Promise<Product> {
  const cats = await api<Array<{ id: string; code: string }>>(
    USERS.aman,
    'GET',
    '/itemization/lookups/categories',
  );
  const cat = cats.find((c) => c.code === category);
  if (!cat) throw new Error(`no category ${category}`);
  const rows = await api<Array<{ id: string }>>(
    USERS.aman,
    'GET',
    `/itemization/lookups/products?q=&limit=50&category_id=${cat.id}`,
  );
  for (const r of rows) {
    const fields = await api<{ allowed_buckets: Array<{ field_code: string }> }>(
      USERS.aman,
      'GET',
      `/itemization/lookups/products/${r.id}/fields`,
    );
    const first = fields.allowed_buckets[0];
    if (first) return { id: r.id, bucket: first.field_code };
  }
  throw new Error(`no ${category} product with condition buckets`);
}

interface VerdictView {
  verdict_required: boolean;
  finalised: boolean;
  lines: Array<{
    gs_item_id: string;
    product_id: string;
    condition_field_id: string | null;
    qty: number;
  }>;
}

/**
 * DEC-92: the Intermediate Store RI finalises Allowed / Not Allowed (API). `notAllowed` = Not
 * Allowed pieces per product id, spread over its lines in order; the rest is Allowed.
 */
export async function finaliseVerdict(
  gsId: string,
  notAllowed: Record<string, number> = {},
): Promise<void> {
  const view = await api<VerdictView>(USERS.ristore, 'GET', `/gs/${gsId}/verdicts`);
  if (!view.verdict_required || view.finalised) return;
  const left = { ...notAllowed };
  const lines = view.lines.map((l) => {
    const na = Math.min(left[l.product_id] ?? 0, l.qty);
    left[l.product_id] = (left[l.product_id] ?? 0) - na;
    return {
      gs_item_id: l.gs_item_id,
      condition_field_id: l.condition_field_id,
      not_allowed_qty: na,
    };
  });
  await api(USERS.ristore, 'POST', `/gs/${gsId}/verdicts/finalise`, { lines }, true);
}

/**
 * A locked Replacement GS with one line per product (API setup, P4 endpoints). DEC-92: by default
 * RI then finalises Allowed / Not Allowed (all Allowed, or `verdict` = Not Allowed pieces per
 * product id); `verdict: 'none'` leaves it open (the verdict screen specs).
 */
export async function lockedGs(
  tag: string,
  lines: Array<[Product, number]>,
  verdict: 'none' | Record<string, number> = {},
) {
  const gs = await createGs(tag);
  await unboxed(gs);
  const ids: string[] = [];
  for (const [p, qty] of lines) ids.push(await addItem(gs.id, p.id, qty, qty));
  await api(
    USERS.aman,
    'POST',
    `/gs/${gs.id}/itemization/return-choice`,
    { category_code: 'RO' },
    true,
  );
  for (const [i, [p, qty]] of lines.entries()) {
    await api(USERS.aman, 'PATCH', `/gs/${gs.id}/items/${ids[i] ?? ''}`, {
      buckets: [{ field_code: p.bucket, qty }],
    });
  }
  await api(USERS.aman, 'POST', `/gs/${gs.id}/categorisation/lock`, {}, true);
  expect(await gsStatus(gs.id)).toBe('PENDING_TRANSFER_SLIP');
  if (verdict !== 'none') await finaliseVerdict(gs.id, verdict);
  return gs;
}
