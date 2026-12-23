/**
 * DEC-95 (user answer 2026-12-23): Short Expiry is booked with EITHER the expiry date (MM/YY,
 * sent as expiry_on = first day of that month; the server computes the months left) OR the time
 * left until expiry (YY/MM, sent as expiry_months). The server and the DB check the same limits
 * (not before the current month, at most 120 months ahead).
 */
import React from 'react';

import { Input, SegmentedControl } from '@/components/ui';

import { expiryPayload, type ExpiryMode, type ExpiryValue } from './expiry';

interface Props {
  id: string;
  value: ExpiryValue;
  onChange: (value: ExpiryValue) => void;
}

export function ExpiryField({ id, value, onChange }: Props): React.ReactElement {
  const result = expiryPayload(value);
  const error = 'error' in result && (value.a !== '' || value.b !== '') ? result.error : undefined;
  const missing = 'error' in result && value.a === '' && value.b === '';
  const labels =
    value.mode === 'date'
      ? { a: 'Month (MM)', b: 'Year (YY)', pa: 'MM', pb: 'YY' }
      : { a: 'Years', b: 'Months', pa: 'YY', pb: 'MM' };
  const setMode = (mode: ExpiryMode) => {
    if (mode !== value.mode) onChange({ mode, a: '', b: '' });
  };
  return (
    <fieldset className="mt-2 min-w-0 border-0 p-0" data-testid={`${id}-expiry`}>
      <legend className="form-label">Expiry</legend>
      <SegmentedControl
        className="mb-2"
        size="sm"
        label="Expiry entered as"
        value={value.mode}
        options={[
          { value: 'date', label: 'Expiry date (MM/YY)' },
          { value: 'left', label: 'Expires in (YY/MM)' },
        ]}
        onChange={(mode) => {
          setMode(mode === 'left' ? 'left' : 'date');
        }}
      />
      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <label className="form-label" htmlFor={`${id}-a`}>
            {labels.a}
          </label>
          <Input
            id={`${id}-a`}
            inputMode="numeric"
            maxLength={2}
            placeholder={labels.pa}
            className="min-h-11"
            value={value.a}
            onChange={(e) => {
              onChange({ ...value, a: e.target.value.replace(/\D/g, '').slice(0, 2) });
            }}
          />
        </div>
        <div className="min-w-0">
          <label className="form-label" htmlFor={`${id}-b`}>
            {labels.b}
          </label>
          <Input
            id={`${id}-b`}
            inputMode="numeric"
            maxLength={2}
            placeholder={labels.pb}
            className="min-h-11"
            value={value.b}
            onChange={(e) => {
              onChange({ ...value, b: e.target.value.replace(/\D/g, '').slice(0, 2) });
            }}
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="form-control__error mt-1">
          {error}
        </p>
      ) : missing ? (
        <p className="mt-1 text-xs text-foreground-muted">Required for Short Expiry pieces.</p>
      ) : null}
    </fieldset>
  );
}
