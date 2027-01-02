/** DEC-124: Wrong Product - which other product of ours was received, and in which condition. */
import { Plus, Trash2 } from 'lucide-react';
import React from 'react';

import { AsyncCombobox, Button, Input } from '@/components/ui';

import { loadProducts } from './loadProducts';
import { CONDITIONS, noReceived, type Received } from './quality';
import type { Option } from './types';

/** One received product: the product and its condition. */
export const ReceivedProduct: React.FC<{
  id: string;
  options: Option[];
  value: Received;
  disabled?: boolean;
  onChange: (value: Received) => void;
}> = ({ id, options, value, disabled = false, onChange }) => (
  <>
    <div>
      <span className="form-control__label">
        Product received <span className="text-danger-fg">*</span>
      </span>
      <AsyncCombobox
        id={`${id}-product`}
        name={`${id}-product`}
        ariaLabel="Product received"
        placeholder="Type product name or code"
        value={value.productId}
        selectedLabel={value.productName}
        loadOptions={loadProducts}
        disabled={disabled}
        onChange={(productId) => {
          onChange({ ...value, productId });
        }}
      />
    </div>
    <fieldset className="m-0 min-w-0 border-0 p-0" disabled={disabled}>
      <legend className="form-control__label p-0">
        Condition of the product received <span className="text-danger-fg">*</span>
      </legend>
      <div className="grid grid-cols-2 gap-2">
        {CONDITIONS.map((c) => (
          <label
            key={c}
            className="flex min-h-[44px] items-center gap-3 rounded-md border border-border bg-surface px-3 text-sm font-medium"
          >
            <input
              type="radio"
              className="h-5 w-5"
              name={`${id}-condition`}
              checked={value.condition === c}
              onChange={() => {
                onChange({ ...value, condition: c });
              }}
            />
            {options.find((o) => o.code === c)?.label ?? c}
          </label>
        ))}
      </div>
    </fieldset>
  </>
);

/** All received products of the Wrong Product pieces. */
export const ReceivedFields: React.FC<{
  id: string;
  options: Option[];
  rows: Received[];
  wrong: number;
  disabled?: boolean;
  onChange: (rows: Received[]) => void;
}> = ({ id, options, rows, wrong, disabled = false, onChange }) => (
  <div
    className="space-y-3 rounded-lg border border-border bg-surface-sunken p-3"
    data-testid={`${id}-received`}
  >
    <p className="m-0 text-sm">
      Which of our products came back instead? If the item is not ours, change the product type
      above.
    </p>
    {rows.map((r, n) => (
      <div
        key={n}
        role="group"
        aria-label={`Received product ${String(n + 1)}`}
        className={
          n > 0 ? 'space-y-3 border-0 border-t border-solid border-border pt-3' : 'space-y-3'
        }
      >
        <ReceivedProduct
          id={`${id}-received-${String(n + 1)}`}
          options={options}
          value={r}
          disabled={disabled}
          onChange={(value) => {
            onChange(rows.map((x, i) => (i === n ? value : x)));
          }}
        />
        {rows.length > 1 ? (
          <div className="flex items-end justify-between gap-3">
            <label className="block w-28 space-y-1 text-sm font-medium">
              Pieces
              <Input
                id={`${id}-received-${String(n + 1)}-qty`}
                type="number"
                inputMode="numeric"
                min={1}
                max={wrong}
                className="min-h-[44px] text-right"
                value={r.qty}
                disabled={disabled}
                onChange={(e) => {
                  onChange(rows.map((x, i) => (i === n ? { ...x, qty: e.target.value } : x)));
                }}
              />
            </label>
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              disabled={disabled}
              aria-label={`Remove received product ${String(n + 1)}`}
              leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                onChange(rows.filter((_, i) => i !== n));
              }}
            >
              Remove
            </Button>
          </div>
        ) : null}
      </div>
    ))}
    {wrong > rows.length ? (
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px] w-full sm:w-auto"
        disabled={disabled}
        leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
        onClick={() => {
          onChange([...rows, noReceived]);
        }}
      >
        Another product or condition
      </Button>
    ) : null}
  </div>
);
