/** DEC-121: the small forms every step of the online returns shares. */
import React, { useState } from 'react';

import { Badge, Button, Input } from '@/components/ui';

import type { Count, Piece } from './online';
import type { Quality } from './quality';
import type { Option } from './types';

const TONE: Record<Quality, 'success' | 'danger' | 'warning' | 'info'> = {
  GOOD: 'success',
  DAMAGED: 'danger',
  OTHER_BRAND: 'warning',
  WRONG_PRODUCT: 'info',
};

export const QualityBadge: React.FC<{ code: Quality; options: Option[]; qty?: number }> = ({
  code,
  options,
  qty,
}) => (
  <Badge variant={TONE[code]}>
    {options.find((o) => o.code === code)?.label ?? code}
    {qty === undefined ? '' : ` ${String(qty)}`}
  </Badge>
);

export interface FormRow {
  id: string;
  title: string;
  sub?: React.ReactNode;
  max: number;
}

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

const Row: React.FC<{ row: FormRow; children: React.ReactNode; error?: string | null }> = ({
  row,
  children,
  error,
}) => (
  <li className="space-y-2 py-3">
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="m-0 break-words text-sm font-semibold">{row.title}</p>
        {row.sub ? <p className="m-0 text-xs text-foreground-muted">{row.sub}</p> : null}
      </div>
      <div className="flex flex-wrap items-end gap-2">{children}</div>
    </div>
    {error ? (
      <p className="form-control__error" role="alert">
        {error}
      </p>
    ) : null}
  </li>
);

/** A number with its label above it; 44 px high. */
export const NumberBox: React.FC<{
  label: string;
  name: string;
  value: string;
  max: number;
  disabled?: boolean;
  onChange: (v: string) => void;
}> = ({ label, name, value, max, disabled, onChange }) => (
  <label className="block w-28 space-y-1 text-xs font-medium">
    {label}
    <Input
      type="number"
      inputMode="numeric"
      min={0}
      max={max}
      className="min-h-[44px] text-right"
      aria-label={`${label}, ${name}`}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  </label>
);

/** Count goods in: every row, prefilled with the expected quantity; less needs a reason. */
export const CountForm: React.FC<{
  rows: FormRow[];
  button: string;
  busy: boolean;
  testId: string;
  onSubmit: (lines: Count[]) => void;
}> = ({ rows, button, busy, testId, onSubmit }) => {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const read = rows.map((r) => {
    const n = whole(qty[r.id] ?? String(r.max));
    const note = (notes[r.id] ?? '').trim();
    const error =
      Number.isNaN(n) || n > r.max
        ? `Enter 0 to ${String(r.max)}`
        : n < r.max && !note
          ? 'Give the reason for the missing pieces'
          : null;
    return { row: r, n, note, error };
  });
  return (
    <div data-testid={testId}>
      <ul className="m-0 list-none divide-y divide-border p-0">
        {read.map(({ row, n, error }) => (
          <Row key={row.id} row={row} error={error}>
            <NumberBox
              label={`Counted (of ${String(row.max)})`}
              name={row.title}
              value={qty[row.id] ?? String(row.max)}
              max={row.max}
              disabled={busy}
              onChange={(v) => {
                setQty((p) => ({ ...p, [row.id]: v }));
              }}
            />
            {n < row.max ? (
              <label className="block min-w-0 flex-1 space-y-1 text-xs font-medium sm:w-56">
                Reason
                <Input
                  className="min-h-[44px]"
                  maxLength={300}
                  aria-label={`Reason, ${row.title}`}
                  value={notes[row.id] ?? ''}
                  disabled={busy}
                  onChange={(e) => {
                    const text = e.target.value;
                    setNotes((p) => ({ ...p, [row.id]: text }));
                  }}
                />
              </label>
            ) : null}
          </Row>
        ))}
      </ul>
      <Button
        type="button"
        className="mt-2 min-h-[44px] w-full sm:w-auto"
        disabled={busy || read.some((r) => r.error)}
        onClick={() => {
          onSubmit(
            read.map((r) => ({ id: r.row.id, qty: r.n, note: r.n < r.row.max ? r.note : null })),
          );
        }}
      >
        {button}
      </Button>
    </div>
  );
};

/** Choose how many pieces go on; prefilled with everything, 0 leaves a row out. */
export const PieceForm: React.FC<{
  rows: FormRow[];
  label: string;
  button: string;
  busy: boolean;
  testId: string;
  start?: 'all' | 'none';
  disabled?: boolean;
  onSubmit: (lines: Piece[]) => void;
}> = ({ rows, label, button, busy, testId, start = 'all', disabled = false, onSubmit }) => {
  const [qty, setQty] = useState<Record<string, string>>({});
  const read = rows.map((r) => {
    const text = qty[r.id] ?? (start === 'all' ? String(r.max) : '0');
    const n = whole(text);
    return {
      row: r,
      text,
      n,
      error: Number.isNaN(n) || n > r.max ? `Enter 0 to ${String(r.max)}` : null,
    };
  });
  const lines = read.filter((r) => r.n > 0).map((r) => ({ id: r.row.id, qty: r.n }));
  return (
    <div data-testid={testId}>
      <ul className="m-0 list-none divide-y divide-border p-0">
        {read.map(({ row, text, error }) => (
          <Row key={row.id} row={row} error={error}>
            <NumberBox
              label={`${label} (of ${String(row.max)})`}
              name={row.title}
              value={text}
              max={row.max}
              disabled={busy}
              onChange={(v) => {
                setQty((p) => ({ ...p, [row.id]: v }));
              }}
            />
          </Row>
        ))}
      </ul>
      <Button
        type="button"
        className="mt-2 min-h-[44px] w-full sm:w-auto"
        disabled={busy || disabled || lines.length === 0 || read.some((r) => r.error)}
        onClick={() => {
          onSubmit(lines);
        }}
      >
        {button}
      </Button>
    </div>
  );
};

/** Packaging result: packaged + Packaging Not Available = received. */
export const OutcomeForm: React.FC<{
  rows: FormRow[];
  busy: boolean;
  onSubmit: (
    lines: {
      id: string;
      packaged_qty: number;
      not_available_qty: number;
      remarks: string | null;
    }[],
  ) => void;
}> = ({ rows, busy, onSubmit }) => {
  const [na, setNa] = useState<Record<string, string>>({});
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const read = rows.map((r) => {
    const n = whole(na[r.id] ?? '0');
    return {
      row: r,
      n,
      error: Number.isNaN(n) || n > r.max ? `Enter 0 to ${String(r.max)}` : null,
    };
  });
  return (
    <div data-testid="pack-outcome">
      <ul className="m-0 list-none divide-y divide-border p-0">
        {read.map(({ row, n, error }) => (
          <Row key={row.id} row={row} error={error}>
            <p className="m-0 w-24 text-xs font-medium">
              Packaged
              <span className="block min-h-[44px] pt-2 text-lg font-semibold tabular-nums">
                {error ? '—' : row.max - n}
              </span>
            </p>
            <NumberBox
              label="Not available"
              name={row.title}
              value={na[row.id] ?? '0'}
              max={row.max}
              disabled={busy}
              onChange={(v) => {
                setNa((p) => ({ ...p, [row.id]: v }));
              }}
            />
            <label className="block min-w-0 flex-1 space-y-1 text-xs font-medium sm:w-48">
              Remarks
              <Input
                className="min-h-[44px]"
                maxLength={500}
                aria-label={`Remarks, ${row.title}`}
                value={remarks[row.id] ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const text = e.target.value;
                  setRemarks((p) => ({ ...p, [row.id]: text }));
                }}
              />
            </label>
          </Row>
        ))}
      </ul>
      <Button
        type="button"
        className="mt-2 min-h-[44px] w-full sm:w-auto"
        disabled={busy || read.some((r) => r.error)}
        onClick={() => {
          onSubmit(
            read.map((r) => ({
              id: r.row.id,
              packaged_qty: r.row.max - r.n,
              not_available_qty: r.n,
              remarks: (remarks[r.row.id] ?? '').trim() || null,
            })),
          );
        }}
      >
        Save packaging result
      </Button>
    </div>
  );
};

/** One step or one quality. `open`: a finished or long section starts folded; the user can open it. */
export const Section: React.FC<{
  title: string;
  hint?: string | undefined;
  mine?: boolean;
  count?: string | undefined;
  testId?: string;
  open?: boolean;
  children: React.ReactNode;
}> = ({ title, hint, mine = false, count, testId, open = true, children }) => {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const shown = chosen ?? (mine || open);
  return (
    <section
      aria-label={title}
      data-testid={testId}
      className="space-y-3 rounded-xl border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-base font-semibold">{title}</h2>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          {count}
          {mine ? <Badge variant="warning">Your turn</Badge> : null}
          <Button
            type="button"
            variant="ghost"
            className="min-h-[44px]"
            aria-expanded={shown}
            aria-label={`${shown ? 'Hide' : 'Show'} ${title}`}
            onClick={() => {
              setChosen(!shown);
            }}
          >
            {shown ? 'Hide' : 'Show'}
          </Button>
        </span>
      </div>
      {shown ? (
        <>
          {hint ? <p className="m-0 text-sm text-foreground-muted">{hint}</p> : null}
          {children}
        </>
      ) : null}
    </section>
  );
};
