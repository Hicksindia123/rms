import type { Option, QualityChoices } from './types';

/** DEC-121: the quality of every piece of a returned product, while it is being entered. */
export type Quality = 'GOOD' | 'DAMAGED' | 'OTHER_BRAND' | 'WRONG_PRODUCT';
export type Condition = Extract<Quality, 'GOOD' | 'DAMAGED'>;

/** DEC-124: the product of ours that was received instead of the one we sent. */
export interface Found {
  product_id: string;
  quality_code: Condition;
  qty: number;
}
export type FoundOut = Found & { product_code: string; product_name: string };

export interface QualityQty {
  quality_code: Quality;
  qty: number;
  found_desc: string | null;
  found: FoundOut[];
}
export type QualityIn = Omit<QualityQty, 'found_desc' | 'found'> & { found: Found[] };

/** One received product; its quantity counts only when there are several. */
export interface Received {
  productId: string;
  /** Shown until the product is searched again (an existing entry). */
  productName?: string | undefined;
  condition: Condition | '';
  qty: string;
}

/** Text of the fields; an empty text is no piece. */
export interface QualityDraft {
  counts: Partial<Record<Quality, string>>;
  received: Received[];
}

export const noQuality: QualityDraft = { counts: {}, received: [] };
export const noReceived: Received = { productId: '', condition: '', qty: '' };
export const NOT_OURS: Quality[] = ['OTHER_BRAND', 'WRONG_PRODUCT'];
export const QUALITIES: Quality[] = ['GOOD', 'DAMAGED', ...NOT_OURS];
export const CONDITIONS: Condition[] = ['GOOD', 'DAMAGED'];
/** DEC-123: what the forms offer comes from the API, by product type. */
export const choicesFor = (choices: QualityChoices, isOurs: boolean): Option[] =>
  isOurs ? choices.ours : choices.different;

const count = (d: QualityDraft, q: Quality) => Number(d.counts[q] ?? '') || 0;
const used = (d: QualityDraft) => QUALITIES.filter((q) => (d.counts[q] ?? '').trim() !== '');
export const isEmpty = (d: QualityDraft) => used(d).length === 0;
export const entered = (d: QualityDraft) => QUALITIES.reduce((sum, q) => sum + count(d, q), 0);
export const allOf = (q: Quality, qty: number): QualityDraft => ({
  counts: { [q]: String(qty) },
  received: [],
});

/** The received products of the Wrong Product pieces; a single one takes all of them. */
export function receivedOf(d: QualityDraft): Received[] {
  const wrong = count(d, 'WRONG_PRODUCT');
  if (wrong === 0) return [];
  const [first = noReceived, ...more] = d.received;
  return more.length === 0 ? [{ ...first, qty: String(wrong) }] : d.received;
}

export const fromApi = (rows: QualityQty[]): QualityDraft => ({
  counts: Object.fromEntries(rows.map((r) => [r.quality_code, String(r.qty)])),
  received: rows
    .flatMap((r) => r.found)
    .map((f) => ({
      productId: f.product_id,
      productName: f.product_name,
      condition: f.quality_code,
      qty: String(f.qty),
    })),
});

export const toApi = (d: QualityDraft, isOurs: boolean): QualityIn[] =>
  QUALITIES.filter((q) => count(d, q) > 0).map((q) => ({
    quality_code: q,
    qty: count(d, q),
    found:
      isOurs && q === 'WRONG_PRODUCT'
        ? receivedOf(d).map((r) => ({
            product_id: r.productId,
            quality_code: r.condition as Condition,
            qty: Number(r.qty),
          }))
        : [],
  }));

/** What is wrong with the entry; the API and the database check the same. `sent`: our product. */
export function qualityError(
  d: QualityDraft,
  qty: number,
  isOurs: boolean,
  sent?: string,
): string | null {
  if (isEmpty(d)) return 'Choose the item quality';
  if (used(d).some((q) => !/^\d+$/.test((d.counts[q] ?? '').trim()))) return 'Enter whole numbers';
  const sum = entered(d);
  if (sum !== qty) return `The qualities add up to ${String(sum)}; ${String(qty)} were received`;
  if (!isOurs) return null;
  const received = receivedOf(d);
  if (received.length === 0) return null;
  if (received.some((r) => !r.productId)) return 'Choose the product that was received';
  if (sent && received.some((r) => r.productId === sent))
    return 'The received product is the one we sent; choose the other product';
  if (received.some((r) => !r.condition)) return 'Choose the condition of the received product';
  if (received.some((r) => !/^[1-9]\d*$/.test(r.qty.trim()))) return 'Enter whole numbers';
  const got = received.reduce((n, r) => n + Number(r.qty), 0);
  const wrong = count(d, 'WRONG_PRODUCT');
  if (got !== wrong)
    return `The received products add up to ${String(got)}; ${String(wrong)} were entered`;
  return null;
}

/** One quality for all pieces follows the quantity; a split is entered again by the user. */
export function followQty(d: QualityDraft, qty: string): QualityDraft {
  const [only, ...more] = used(d);
  return only && more.length === 0 ? { ...d, counts: { [only]: qty } } : d;
}

/** "1 line", "2 lines". */
export const counted = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;
