/** DEC-91: one product of an order in a form: the gate entry and its correction (DEC-116). */
import { Trash2 } from 'lucide-react';

import { AsyncCombobox, Button, Checkbox, Input, RadioGroup } from '@/components/ui';
import type { ComboboxOption } from '@/components/ui';

import type { Errors, ItemDraft } from './itemDraft';
import { choicesFor } from './quality';
import { QualityFields } from './QualityFields';
import type { FormConfig, ProductTypeCode } from './types';

/** DEC-91: the fields of one product: type, product (or the name of the different item), qty. */
export function ItemFields({
  index,
  item,
  cfg,
  errors,
  disabled,
  loadProducts,
  earlier = null,
  fixed = false,
  onChange,
  onRemove,
}: {
  index: number;
  item: ItemDraft;
  cfg: FormConfig;
  errors: Errors;
  disabled: boolean;
  loadProducts: (q: string) => Promise<ComboboxOption[]>;
  /** DEC-119: where this item of the order is recorded already. */
  earlier?: string | null;
  /** The goods are on carton slips: only the packet confirmation can still change. */
  fixed?: boolean;
  onChange: (patch: Partial<ItemDraft>) => void;
  onRemove?: (() => void) | undefined;
}) {
  const id = (name: string) => `ecom-${name}-${String(index + 1)}`;
  const error = (field: string) => errors[`items.${String(index)}.${field}`];
  const title = `Product ${String(index + 1)}`;
  const companyLabel =
    cfg.product_types.find((o) => o.code === 'COMPANY_PRODUCT')?.label ?? 'Product';
  return (
    <div
      role="group"
      aria-labelledby={id('item-title')}
      className="space-y-4 rounded-xl border border-border bg-surface p-4"
      data-testid={`ecom-item-${String(index + 1)}`}
    >
      <div className="flex min-h-[44px] items-center justify-between gap-2">
        <h3 id={id('item-title')} className="m-0 text-sm font-semibold">
          {title}
        </h3>
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            className="min-h-[44px]"
            disabled={disabled || fixed}
            aria-label={`Remove ${title}`}
            leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
            onClick={onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>

      <div>
        <span className="form-control__label">
          Product Type <span className="text-danger-fg">*</span>
        </span>
        <RadioGroup
          id={id('product-type')}
          name={`product_type_code_${String(item.key)}`}
          value={item.type}
          options={cfg.product_types.map((o) => ({ value: o.code, label: o.label }))}
          error={error('product_type_code')}
          disabled={disabled || fixed}
          onChange={(v) => {
            onChange({ type: v as ProductTypeCode });
          }}
        />
      </div>

      {item.type === 'COMPANY_PRODUCT' ? (
        <div>
          <span className="form-control__label">
            {companyLabel} <span className="text-danger-fg">*</span>
          </span>
          <AsyncCombobox
            id={id('product')}
            name="product_id"
            ariaLabel="Product"
            placeholder="Type product name or code"
            value={item.productId}
            selectedLabel={item.productName}
            loadOptions={loadProducts}
            error={error('product_id')}
            disabled={disabled || fixed}
            onChange={(v) => {
              onChange({ productId: v });
            }}
          />
        </div>
      ) : null}
      {item.type === 'DIFFERENT_PRODUCT' ? (
        <div>
          <label htmlFor={id('different-desc')} className="form-control__label">
            Different Product Name <span className="text-danger-fg">*</span>
          </label>
          <Input
            id={id('different-desc')}
            maxLength={500}
            autoComplete="off"
            value={item.differentDesc}
            placeholder="Name of the item found in the packet"
            error={error('different_product_desc')}
            disabled={disabled || fixed}
            onChange={(e) => {
              onChange({ differentDesc: e.target.value });
            }}
          />
        </div>
      ) : null}

      <div>
        <label htmlFor={id('qty')} className="form-control__label">
          Qty <span className="text-danger-fg">*</span>
        </label>
        <Input
          id={id('qty')}
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          value={item.qty}
          error={error('qty')}
          disabled={disabled || fixed}
          onChange={(e) => {
            onChange({ qty: e.target.value });
          }}
        />
      </div>

      {item.type && Number(item.qty) >= 1 ? (
        <QualityFields
          id={id('quality')}
          options={choicesFor(cfg.quality_choices, item.type === 'COMPANY_PRODUCT')}
          qty={Number(item.qty)}
          isOurs={item.type === 'COMPANY_PRODUCT'}
          value={item.quality}
          error={error('qualities')}
          disabled={disabled || fixed}
          onChange={(quality) => {
            onChange({ quality });
          }}
        />
      ) : null}

      {earlier || error('another_packet') ? (
        <div
          className="rounded-lg border border-warning-border bg-warning-soft p-3"
          data-testid={`ecom-item-${String(index + 1)}-packet`}
        >
          {earlier ? (
            <p className="m-0 mb-1 text-sm text-warning-fg">
              This item is already recorded for this order in {earlier}.
            </p>
          ) : null}
          <Checkbox
            id={id('another-packet')}
            className="min-h-[44px] items-center"
            label="This is another packet of the same order"
            checked={item.anotherPacket}
            error={item.anotherPacket ? undefined : error('another_packet')}
            disabled={disabled}
            onChange={(e) => {
              onChange({ anotherPacket: e.target.checked });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
