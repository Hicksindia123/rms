/** DEC-121 / DEC-123: the quality of every piece of one product, from the choices of its type. */
import React from 'react';

import { Input } from '@/components/ui';

import { allOf, entered, NOT_OURS, type Quality, type QualityDraft } from './quality';
import type { Option } from './types';

export const QualityFields: React.FC<{
  id: string;
  options: Option[];
  qty: number;
  isOurs: boolean;
  value: QualityDraft;
  error?: string | undefined;
  disabled?: boolean;
  onChange: (value: QualityDraft) => void;
}> = ({ id, options, qty, isOurs, value, error, disabled = false, onChange }) => {
  const label = (q: Quality) => options.find((o) => o.code === q)?.label ?? q;
  const offered = options.map((o) => o.code as Quality);
  const one = qty <= 1;
  const set = (q: Quality, text: string) => {
    onChange({ ...value, counts: { ...value.counts, [q]: text } });
  };
  return (
    <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0" disabled={disabled} data-testid={id}>
      <legend className="form-control__label p-0">
        Item Quality <span className="text-danger-fg">*</span>
      </legend>
      {one ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {offered.map((q) => (
            <label
              key={q}
              className="flex min-h-[44px] items-center gap-3 rounded-md border border-border bg-surface px-3 text-sm font-medium"
            >
              <input
                type="radio"
                className="h-5 w-5"
                name={`${id}-quality`}
                checked={(value.counts[q] ?? '') !== ''}
                onChange={() => {
                  onChange({ ...allOf(q, 1), found: value.found });
                }}
              />
              {label(q)}
            </label>
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {offered.map((q) => (
              <label
                key={q}
                className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium"
              >
                {label(q)}
                <span className="w-20 shrink-0">
                  <Input
                    id={`${id}-${q}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={qty}
                    placeholder="0"
                    className="text-right"
                    value={value.counts[q] ?? ''}
                    onChange={(e) => {
                      set(q, e.target.value);
                    }}
                  />
                </span>
              </label>
            ))}
          </div>
          <p className="m-0 text-xs text-foreground-muted" aria-live="polite">
            {entered(value)} of {qty} pieces entered
          </p>
        </>
      )}
      {isOurs
        ? NOT_OURS.filter((q) => Number(value.counts[q] ?? '') > 0).map((q) => (
            <label key={q} className="block space-y-1 text-sm font-medium">
              {label(q)}: what was found? <span className="text-danger-fg">*</span>
              <Input
                id={`${id}-${q}-found`}
                maxLength={300}
                autoComplete="off"
                value={value.found[q] ?? ''}
                placeholder="Brand or name of the item"
                onChange={(e) => {
                  onChange({ ...value, found: { ...value.found, [q]: e.target.value } });
                }}
              />
            </label>
          ))
        : null}
      {error ? (
        <p className="form-control__error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
};
