/**
 * DEC-91: the products of one E-Commerce order in a list or queue row. One product reads as a plain
 * line; several are listed one under the other with their own qty.
 */
import React from 'react';

import type { ItemBrief } from './types';

export const OrderItems: React.FC<{ items: ItemBrief[] }> = ({ items }) => {
  const [only] = items;
  if (items.length === 1 && only) {
    return (
      <div className="break-words text-sm text-ink-600">
        {only.product_text} · Qty {only.qty}
      </div>
    );
  }
  return (
    <div className="space-y-0.5 text-sm text-ink-600" data-testid="order-items">
      <div className="font-semibold">{items.length} products</div>
      {items.map((i) => (
        <div key={i.item_id} className="break-words">
          {i.line_no}. {i.product_text} · Qty {i.qty}
        </div>
      ))}
    </div>
  );
};
