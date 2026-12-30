/**
 * DEC-76: the E-Commerce Executive's portal resolution (what the portal shows for the order id:
 * Free Replacement / Refund / General Return, from the ECOM_PORTAL_RESOLUTION option set) with its
 * qty and a short note. Used when closing a platform ticket and in the Portal Check queue. The
 * backend tells which answer needs a credit note (DEC-113); a free replacement never gets one.
 * DEC-91: an order can hold several products; each one gets its own resolution and qty, and all of
 * them are saved together.
 */
import React, { useRef, useState } from 'react';

import { Button, ErrorState, Input, Modal, RadioGroup, Textarea } from '@/components/ui';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import type { ItemBrief, ResolutionIn, ResolutionOption } from './types';

interface Line {
  code: string;
  qty: string;
}

interface Props {
  title: string;
  intro?: React.ReactNode;
  options: ResolutionOption[];
  items: ItemBrief[];
  submitLabel: string;
  onSubmit: (body: ResolutionIn, idempotencyKey: string) => Promise<unknown>;
  onClose: () => void;
  onDone: () => void;
}

export const ResolutionModal: React.FC<Props> = ({
  title,
  intro,
  options,
  items,
  submitLabel,
  onSubmit,
  onClose,
  onDone,
}) => {
  const [lines, setLines] = useState<Record<string, Line>>(() =>
    Object.fromEntries(items.map((i) => [i.item_id, { code: '', qty: String(i.qty) }])),
  );
  const [note, setNote] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  const several = items.length > 1;
  const lineOf = (i: ItemBrief): Line => lines[i.item_id] ?? { code: '', qty: String(i.qty) };
  const setLine = (i: ItemBrief, patch: Partial<Line>) => {
    setLines((prev) => ({
      ...prev,
      [i.item_id]: { ...(prev[i.item_id] ?? { code: '', qty: String(i.qty) }), ...patch },
    }));
  };
  const save = async () => {
    setFieldError(null);
    for (const i of items) {
      const l = lineOf(i);
      const n = Number(l.qty);
      const which = several ? `Product ${String(i.line_no)}: ` : '';
      if (!l.code) {
        setFieldError(
          several
            ? `${which}choose what the portal shows`
            : 'Choose what the portal shows for this order',
        );
        return;
      }
      if (!Number.isInteger(n) || n < 1 || n > i.qty) {
        setFieldError(`${which}Qty must be 1 to ${String(i.qty)}`);
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(
        {
          lines: items.map((i) => ({
            item_id: i.item_id,
            resolution_code: lineOf(i).code,
            resolution_qty: Number(lineOf(i).qty),
          })),
          resolution_note: note.trim() || null,
        },
        key.current,
      );
      onDone();
    } catch (err) {
      console.error('Recording the portal resolution failed', { err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="min-h-[44px]"
            disabled={busy}
            data-testid="resolution-save"
            onClick={() => {
              void save();
            }}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {intro}
        {items.map((i) => (
          <ResolutionLine
            key={i.item_id}
            item={i}
            line={lineOf(i)}
            several={several}
            options={options}
            onChange={(patch) => {
              setLine(i, patch);
            }}
          />
        ))}
        <div>
          <label htmlFor="resolution-note" className="form-control__label">
            Short note
          </label>
          <Textarea
            id="resolution-note"
            rows={2}
            maxLength={200}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </div>
        {fieldError ? (
          <p className="form-control__error" role="alert">
            {fieldError}
          </p>
        ) : null}
        {error ? <ErrorState error={error} title="Could not save" /> : null}
      </div>
    </Modal>
  );
};

/** What the portal shows for one product of the order, and for how many pieces. */
function ResolutionLine({
  item,
  line,
  several,
  options,
  onChange,
}: {
  item: ItemBrief;
  line: Line;
  several: boolean;
  options: ResolutionOption[];
  onChange: (patch: Partial<Line>) => void;
}) {
  const n = Number(line.qty);
  const qtyId = `resolution-qty-${String(item.line_no)}`;
  return (
    <div
      role="group"
      aria-label={item.product_text}
      data-testid={`resolution-line-${String(item.line_no)}`}
      className={several ? 'space-y-3 rounded-xl border border-border p-3' : 'space-y-4'}
    >
      <p className="m-0 break-words text-sm font-semibold">
        {several ? `${String(item.line_no)}. ` : ''}
        {item.product_text} · Received {item.qty}
      </p>
      <p className="form-control__label m-0">
        Portal shows <span className="text-danger-fg">*</span>
      </p>
      <RadioGroup
        id={`portal-resolution-${String(item.line_no)}`}
        name={`resolution_code_${String(item.line_no)}`}
        value={line.code}
        options={options.map((o) => ({ value: o.code, label: o.label }))}
        onChange={(v) => {
          onChange({ code: v });
        }}
      />
      <div>
        <label htmlFor={qtyId} className="form-control__label">
          Qty <span className="text-danger-fg">*</span>
        </label>
        <Input
          id={qtyId}
          type="number"
          inputMode="numeric"
          min={1}
          max={item.qty}
          step={1}
          value={line.qty}
          onChange={(e) => {
            onChange({ qty: e.target.value });
          }}
        />
        <p className="m-0 mt-1 text-xs text-foreground-muted">
          {options.find((o) => o.code === line.code)?.needs_cn
            ? `Accounts issues a credit note for ${String(Number.isInteger(n) ? n : 0)} pc(s).`
            : line.code
              ? 'No credit note for this product.'
              : `Up to the ${String(item.qty)} received.`}
        </p>
      </div>
    </div>
  );
}

/** DEC-76: a follow-up with the platform on a raised ticket. */
export const FollowUpModal: React.FC<{
  title: string;
  today: string;
  onSubmit: (
    body: { note: string; next_follow_up_on: string | null },
    key: string,
  ) => Promise<unknown>;
  onClose: () => void;
  onDone: () => void;
}> = ({ title, today, onSubmit, onClose, onDone }) => {
  const [note, setNote] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ note: note.trim(), next_follow_up_on: next || null }, key.current);
      onDone();
    } catch (err) {
      console.error('Saving the follow-up failed', { err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="min-h-[44px]"
            disabled={busy || note.trim().length < 3}
            data-testid="follow-up-save"
            onClick={() => {
              void save();
            }}
          >
            Save follow-up
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="follow-up-note" className="form-control__label">
            What happened <span className="text-danger-fg">*</span>
          </label>
          <Textarea
            id="follow-up-note"
            rows={3}
            maxLength={300}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor="follow-up-next" className="form-control__label">
            Next follow-up on
          </label>
          <Input
            id="follow-up-next"
            type="date"
            min={today}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
            }}
          />
        </div>
        {error ? <ErrorState error={error} title="Could not save" /> : null}
      </div>
    </Modal>
  );
};
