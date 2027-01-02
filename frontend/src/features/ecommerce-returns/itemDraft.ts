import { formatDate } from '@/features/goods-slips/format';

import { followQty, noQuality, toApi, type QualityDraft } from './quality';
import type { ItemIn, OrderMatch, ProductTypeCode } from './types';

/** Message per field; a product field is `items.<n>.<field>`. */
export type Errors = Record<string, string>;

/** DEC-91: one product of the order while it is being entered. */
export interface ItemDraft {
  key: number;
  type: ProductTypeCode | '';
  productId: string;
  /** Shown until the product is searched again (an existing entry). */
  productName?: string | undefined;
  differentDesc: string;
  qty: string;
  /** DEC-119: confirmed as another packet of an order that has this item already. */
  anotherPacket: boolean;
  /** DEC-121: Good, Damaged, Other Brand, Wrong/Different per piece. */
  quality: QualityDraft;
}

export const newItem = (key: number): ItemDraft => ({
  key,
  type: '',
  productId: '',
  differentDesc: '',
  qty: '1',
  anotherPacket: false,
  quality: noQuality,
});

const plain = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** DEC-119: where this item of the order is recorded already, as text; null = nowhere. */
export function earlierEntries(item: ItemDraft, matches: OrderMatch[]): string | null {
  const found = matches.filter((m) =>
    m.recorded_items.some((r) =>
      item.type === 'COMPANY_PRODUCT'
        ? item.productId !== '' && r.product_id === item.productId
        : item.type === 'DIFFERENT_PRODUCT' &&
          r.product_id === null &&
          plain(r.name) === plain(item.differentDesc),
    ),
  );
  if (found.length === 0) return null;
  return found.map((m) => `${m.return_no} (${formatDate(m.entry_date)})`).join(', ');
}

/** A confirmation counts only for the item it was given for. */
export const patchItem = (item: ItemDraft, patch: Partial<ItemDraft>): ItemDraft => ({
  ...item,
  ...('type' in patch || 'productId' in patch || 'differentDesc' in patch
    ? { anotherPacket: false }
    : {}),
  // Another type offers other qualities; one quality for all pieces follows the quantity.
  ...('type' in patch ? { quality: noQuality } : {}),
  ...(patch.qty !== undefined ? { quality: followQty(item.quality, patch.qty) } : {}),
  ...patch,
});

/** Only the field of the chosen product type is sent. */
export const toItemIn = (item: ItemDraft): ItemIn => ({
  product_type_code: item.type as ProductTypeCode,
  product_id: item.type === 'COMPANY_PRODUCT' ? item.productId : null,
  different_product_desc: item.type === 'DIFFERENT_PRODUCT' ? item.differentDesc.trim() : null,
  qty: Number(item.qty),
  another_packet: item.anotherPacket,
  qualities: toApi(item.quality, item.type === 'COMPANY_PRODUCT'),
});
