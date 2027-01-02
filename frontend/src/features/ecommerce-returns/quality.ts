import type { Option, QualityChoices } from './types';

/** DEC-121: the quality of every piece of a returned product, while it is being entered. */
export type Quality = 'GOOD' | 'DAMAGED' | 'OTHER_BRAND' | 'WRONG_PRODUCT';

export interface QualityQty {
  quality_code: Quality;
  qty: number;
  found_desc: string | null;
}

/** Text of the fields; an empty text is no piece. */
export interface QualityDraft {
  counts: Partial<Record<Quality, string>>;
  found: Partial<Record<Quality, string>>;
}

export const noQuality: QualityDraft = { counts: {}, found: {} };
export const NOT_OURS: Quality[] = ['OTHER_BRAND', 'WRONG_PRODUCT'];
export const QUALITIES: Quality[] = ['GOOD', 'DAMAGED', ...NOT_OURS];
/** DEC-123: what the forms offer comes from the API, by product type. */
export const choicesFor = (choices: QualityChoices, isOurs: boolean): Option[] =>
  isOurs ? choices.ours : choices.different;

const count = (d: QualityDraft, q: Quality) => Number(d.counts[q] ?? '') || 0;
const used = (d: QualityDraft) => QUALITIES.filter((q) => (d.counts[q] ?? '').trim() !== '');
export const isEmpty = (d: QualityDraft) => used(d).length === 0;
export const entered = (d: QualityDraft) => QUALITIES.reduce((sum, q) => sum + count(d, q), 0);
export const allOf = (q: Quality, qty: number): QualityDraft => ({
  counts: { [q]: String(qty) },
  found: {},
});

export const fromApi = (rows: QualityQty[]): QualityDraft => ({
  counts: Object.fromEntries(rows.map((r) => [r.quality_code, String(r.qty)])),
  found: Object.fromEntries(rows.map((r) => [r.quality_code, r.found_desc ?? ''])),
});

export const toApi = (d: QualityDraft, isOurs: boolean): QualityQty[] =>
  QUALITIES.filter((q) => count(d, q) > 0).map((q) => ({
    quality_code: q,
    qty: count(d, q),
    found_desc: isOurs && NOT_OURS.includes(q) ? (d.found[q] ?? '').trim() || null : null,
  }));

/** What is wrong with the entry; the API and the database check the same. */
export function qualityError(d: QualityDraft, qty: number, isOurs: boolean): string | null {
  if (isEmpty(d)) return 'Choose the item quality';
  if (used(d).some((q) => !/^\d+$/.test((d.counts[q] ?? '').trim()))) return 'Enter whole numbers';
  const sum = entered(d);
  if (sum !== qty) return `The qualities add up to ${String(sum)}; ${String(qty)} were received`;
  if (isOurs && NOT_OURS.some((q) => count(d, q) > 0 && (d.found[q] ?? '').trim().length < 3))
    return 'Enter what was found in the packet';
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
