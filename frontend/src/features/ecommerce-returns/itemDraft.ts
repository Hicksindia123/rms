import type { ProductTypeCode } from './types';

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
}

export const newItem = (key: number): ItemDraft => ({
  key,
  type: '',
  productId: '',
  differentDesc: '',
  qty: '1',
});
