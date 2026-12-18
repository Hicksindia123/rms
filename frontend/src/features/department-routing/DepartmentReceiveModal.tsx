/**
 * Department receiving (AMD-14 / DEC-42 / DEC-43; gap plan G3 / DEC-56 Q7, Q8, Q17).
 *
 * Per routing line the receiver books one or more rows of qty + outcome + condition after work
 * (the categorisation list of the product). The item's current condition split is updated by the
 * DB; the stock goes where the outcome head says (labels and destinations come from the API).
 *
 * DEC-68 (Phase P8): with `storeMode` the Intermediate Store that routed the goods receives its
 * own DIN back (store endpoint); "back to the store" is that store's location.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, Plus, Trash2 } from 'lucide-react';
import type {
  DepartmentOutcomeHead,
  DepartmentReceiptLineIn,
  DepartmentRoutingLineOut,
  DepartmentRoutingOut,
} from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';
import { Button, Callout, IconButton, LoadingState, Modal } from '@/components/ui';
import { newIdempotencyKey } from '@/lib/api/client';

interface DepartmentReceiveModalProps {
  routing: DepartmentRoutingOut;
  onClose: () => void;
  onSuccess: () => void;
  /** DEC-68: receive a store's DIN through the store endpoint (the store user). */
  storeMode?: boolean;
  /** DEC-92: the department reports its work instead (same lines; the store confirms later). */
  submit?: (
    payload: { lines: DepartmentReceiptLineIn[]; remarks?: string | undefined },
    idempotencyKey: string,
  ) => Promise<unknown>;
  title?: string;
  submitLabel?: string;
}

/** DEC-56 default destination: a head without its own location sends the pieces "back to the
 * store" (system location code, not a label). */
const BACK_TO_STORE = 'INTERMEDIATE_STORE';

interface Split {
  key: string;
  outcome_head_id: string;
  quantity: number;
  condition_field_id: string;
  remarks: string;
  /** DEC-81: grams, as typed (only for a head that requires a weight). */
  weight: string;
}

let splitSeq = 0;
const nextKey = () => {
  splitSeq += 1;
  return `split-${String(splitSeq)}`;
};

/** DEC-56: a line routed from a condition is received with a condition after work. */
const needsCondition = (ln: DepartmentRoutingLineOut) => Boolean(ln.source_bucket_field_id);

/** Default condition after work = the condition the pieces left in, when the product lists it. */
const defaultCondition = (ln: DepartmentRoutingLineOut) =>
  (ln.condition_options ?? []).some((o) => o.field_id === ln.source_bucket_field_id)
    ? (ln.source_bucket_field_id ?? '')
    : '';

/** DEC-77: the outcome heads of the line's category (a category may have its own received-back
 * heads); an older API without the list leaves every head available. */
const headsForLine = (heads: DepartmentOutcomeHead[], ln: DepartmentRoutingLineOut) => {
  const allowed = ln.outcome_head_ids;
  return allowed ? heads.filter((h) => allowed.includes(h.id)) : heads;
};

/** DEC-81: a positive weight in grams with at most 3 decimals, else null. */
const parseWeight = (raw: string): number | null => {
  const t = raw.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
};

const inputCls =
  'min-h-[44px] w-full min-w-0 rounded-input border border-border-strong bg-surface px-2.5 text-sm text-ink-900 focus:border-brand-500 focus:shadow-focus focus:outline-none';
const labelCls = 'mb-1 block text-[11px] font-medium text-foreground-muted';

export const DepartmentReceiveModal: React.FC<DepartmentReceiveModalProps> = ({
  routing,
  onClose,
  onSuccess,
  storeMode = false,
  submit,
  title = 'Receive from Department',
  submitLabel = 'Confirm receipt',
}) => {
  const [outcomeHeads, setOutcomeHeads] = useState<DepartmentOutcomeHead[]>([]);
  const [loadingHeads, setLoadingHeads] = useState(true);
  const [splits, setSplits] = useState<Record<string, Split[]>>({});
  const [generalRemarks, setGeneralRemarks] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // G-16: one Idempotency-Key per modal opening, reused on retry so a double submit or a
  // network retry can never book a receipt (and its stock movement) twice.
  const idempotencyKey = useRef(newIdempotencyKey());
  const formId = useId();

  const pendingLines = useMemo(
    () => routing.lines.filter((l) => l.qty_pending > 0),
    [routing.lines],
  );

  useEffect(() => {
    let mounted = true;
    departmentRoutingApi
      .getOutcomeHeads(true)
      .then((heads) => {
        if (!mounted) return;
        setOutcomeHeads(heads);
        const initial: Record<string, Split[]> = {};
        pendingLines.forEach((ln) => {
          initial[ln.id] = [
            {
              key: nextKey(),
              outcome_head_id: headsForLine(heads, ln)[0]?.id ?? '',
              quantity: ln.qty_pending,
              condition_field_id: defaultCondition(ln),
              remarks: '',
              weight: '',
            },
          ];
        });
        setSplits(initial);
      })
      .catch((err: unknown) => {
        if (mounted) setError(routingErrorMessage(err));
      })
      .finally(() => {
        if (mounted) setLoadingHeads(false);
      });
    return () => {
      mounted = false;
    };
  }, [pendingLines]);

  const headById = useMemo(() => new Map(outcomeHeads.map((h) => [h.id, h])), [outcomeHeads]);

  const updateSplit = (lineId: string, key: string, patch: Partial<Split>) => {
    setSplits((prev) => ({
      ...prev,
      [lineId]: (prev[lineId] ?? []).map((s) => (s.key === key ? { ...s, ...patch } : s)),
    }));
  };

  const addSplit = (ln: DepartmentRoutingLineOut) => {
    setSplits((prev) => {
      const rows = prev[ln.id] ?? [];
      const used = rows.reduce((a, s) => a + s.quantity, 0);
      return {
        ...prev,
        [ln.id]: [
          ...rows,
          {
            key: nextKey(),
            outcome_head_id: headsForLine(outcomeHeads, ln)[0]?.id ?? '',
            quantity: Math.max(ln.qty_pending - used, 0),
            condition_field_id: defaultCondition(ln),
            remarks: '',
            weight: '',
          },
        ],
      };
    });
  };

  const removeSplit = (lineId: string, key: string) => {
    setSplits((prev) => ({
      ...prev,
      [lineId]: (prev[lineId] ?? []).filter((s) => s.key !== key),
    }));
  };

  const lineUsed = (lineId: string) => (splits[lineId] ?? []).reduce((a, s) => a + s.quantity, 0);

  const problems = pendingLines.flatMap((ln) => {
    const out: string[] = [];
    if (lineUsed(ln.id) > ln.qty_pending) {
      out.push(`#${String(ln.line_no)}: more than the ${String(ln.qty_pending)} pcs pending`);
    }
    if ((splits[ln.id] ?? []).some((s) => s.quantity > 0 && !s.outcome_head_id)) {
      out.push(`#${String(ln.line_no)}: choose the outcome`);
    }
    if (
      needsCondition(ln) &&
      (splits[ln.id] ?? []).some((s) => s.quantity > 0 && !s.condition_field_id)
    ) {
      out.push(`#${String(ln.line_no)}: choose the condition after work`);
    }
    if (
      (splits[ln.id] ?? []).some(
        (s) =>
          s.quantity > 0 &&
          headById.get(s.outcome_head_id)?.requires_weight === true &&
          parseWeight(s.weight) === null,
      )
    ) {
      out.push(`#${String(ln.line_no)}: enter the weight in grams`);
    }
    return out;
  });

  const totalReceivingQty = pendingLines.reduce((a, ln) => a + lineUsed(ln.id), 0);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (problems.length > 0 || totalReceivingQty === 0) return;

    const lines: DepartmentReceiptLineIn[] = pendingLines.flatMap((ln) =>
      (splits[ln.id] ?? [])
        .filter((s) => s.quantity > 0)
        .map((s) => ({
          routing_line_id: ln.id,
          outcome_head_id: s.outcome_head_id,
          quantity: s.quantity,
          condition_field_id: needsCondition(ln) ? s.condition_field_id : null,
          remarks: s.remarks.trim() || undefined,
          weight_grams: headById.get(s.outcome_head_id)?.requires_weight
            ? parseWeight(s.weight)
            : undefined,
        })),
    );

    setIsSubmitting(true);
    setError(null);
    const remarks = generalRemarks.trim() || undefined;
    const request = submit
      ? submit({ lines, remarks }, idempotencyKey.current)
      : storeMode
        ? departmentRoutingApi.receiveStoreDin(
            routing.id,
            { lines, remarks },
            idempotencyKey.current,
          )
        : departmentRoutingApi.receiveRouting(
            routing.id,
            { routing_id: routing.id, lines, remarks },
            idempotencyKey.current,
          );
    request
      .then(() => {
        onSuccess();
      })
      .catch((err: unknown) => {
        setError(routingErrorMessage(err));
      })
      .finally(() => {
        setIsSubmitting(false);
      });
  };

  // Kit Modal (DEC-79 wave 5.3): portalled, viewport-centred, Escape / scroll lock via useOverlay.
  // Escape / backdrop / the header X are ignored while the receipt is being recorded (the old
  // dialog kept Escape disabled during submit). The footer "Cancel" button behaves as before.
  const guardedClose = () => {
    if (!isSubmitting) onClose();
  };

  return (
    <Modal
      isOpen
      closeOnBackdrop={false}
      onClose={guardedClose}
      title={title}
      size="lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={isSubmitting || totalReceivingQty === 0 || problems.length > 0}
            leftIcon={
              isSubmitting ? undefined : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            }
          >
            {isSubmitting ? (
              'Recording receipt…'
            ) : (
              <span>
                {submitLabel} ({totalReceivingQty} pcs)
              </span>
            )}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="rounded-control bg-success-soft p-2 text-success-fg">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="m-0 text-xs text-foreground-muted break-words">
            {routing.routing_no} • {routing.department_label}
          </p>
        </div>

        {error && (
          <Callout tone="danger" role="alert" icon={<AlertTriangle size={18} aria-hidden="true" />}>
            <span className="break-words">{error}</span>
          </Callout>
        )}

        <Callout tone="neutral" icon={null} className="text-xs">
          For each line record the outcome and the condition the pieces came back in. Split a line
          when pieces came back differently. Partial receipts are allowed.
        </Callout>

        {loadingHeads ? (
          <LoadingState label="Loading outcomes…" />
        ) : pendingLines.length === 0 ? (
          <div className="py-8 text-center text-sm text-foreground-muted">
            Nothing is pending on this issue note.
          </div>
        ) : outcomeHeads.length === 0 ? (
          <div className="py-8 text-center text-sm text-foreground-muted">
            No active outcomes are configured.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-overline text-foreground-muted">
              <span>Pending lines</span>
              <span className="text-brand-600 tabular-nums">Receiving {totalReceivingQty} pcs</span>
            </div>

            {pendingLines.map((ln) => {
              const rows = splits[ln.id] ?? [];
              const used = lineUsed(ln.id);
              const over = used > ln.qty_pending;
              const options = ln.condition_options ?? [];
              const lineHeads = headsForLine(outcomeHeads, ln);
              return (
                <section
                  key={ln.id}
                  aria-label={`Line ${String(ln.line_no)}`}
                  className="rounded-card border border-border bg-surface p-3 sm:p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-ink-900 break-words">
                        #{ln.line_no} {ln.item_name}
                      </div>
                      <div className="text-xs text-foreground-muted">
                        {ln.source_bucket_label ? `Sent as ${ln.source_bucket_label} • ` : ''}
                        Sent {ln.qty_sent} • Received {ln.qty_received} •{' '}
                        <span className="font-medium text-warning-fg">
                          Pending {ln.qty_pending}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`text-xs tabular-nums ${over ? 'font-semibold text-danger-fg' : 'text-foreground-muted'}`}
                    >
                      {used} of {ln.qty_pending} pcs
                    </span>
                  </div>

                  {needsCondition(ln) && options.length === 0 ? (
                    <p role="alert" className="text-xs font-medium text-danger-fg">
                      No conditions are configured for this product (Admin → Field Profiles).
                    </p>
                  ) : null}
                  {lineHeads.length === 0 ? (
                    <p role="alert" className="text-xs font-medium text-danger-fg">
                      No active outcomes are configured for this product&apos;s category.
                    </p>
                  ) : null}

                  {rows.map((s, idx) => {
                    const head = headById.get(s.outcome_head_id);
                    const base = `rcv-${ln.id}-${s.key}`;
                    return (
                      <div key={s.key} className="rounded-control bg-raised p-3 space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-[6rem_1fr_1fr] gap-2">
                          <div>
                            <label htmlFor={`${base}-qty`} className={labelCls}>
                              Qty
                            </label>
                            <input
                              id={`${base}-qty`}
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={ln.qty_pending}
                              value={s.quantity}
                              onChange={(e) => {
                                const n = parseInt(e.target.value, 10);
                                updateSplit(ln.id, s.key, {
                                  quantity: isNaN(n) ? 0 : Math.max(0, n),
                                });
                              }}
                              className={`${inputCls} text-right font-semibold tabular-nums`}
                            />
                          </div>
                          <div>
                            <label htmlFor={`${base}-outcome`} className={labelCls}>
                              Outcome
                            </label>
                            <select
                              id={`${base}-outcome`}
                              value={s.outcome_head_id}
                              onChange={(e) => {
                                updateSplit(ln.id, s.key, { outcome_head_id: e.target.value });
                              }}
                              className={inputCls}
                            >
                              {lineHeads.map((h) => (
                                <option key={h.id} value={h.id}>
                                  {h.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          {needsCondition(ln) ? (
                            <div>
                              <label htmlFor={`${base}-condition`} className={labelCls}>
                                Condition after work
                              </label>
                              <select
                                id={`${base}-condition`}
                                value={s.condition_field_id}
                                onChange={(e) => {
                                  updateSplit(ln.id, s.key, {
                                    condition_field_id: e.target.value,
                                  });
                                }}
                                className={inputCls}
                              >
                                <option value="">Choose…</option>
                                {options.map((o) => (
                                  <option key={o.field_id} value={o.field_id}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : null}
                        </div>
                        {head?.requires_weight ? (
                          <div className="sm:max-w-[12rem]">
                            <label htmlFor={`${base}-weight`} className={labelCls}>
                              Weight (grams)
                            </label>
                            <input
                              id={`${base}-weight`}
                              type="text"
                              inputMode="decimal"
                              required
                              placeholder="e.g. 12.5"
                              value={s.weight}
                              onChange={(e) => {
                                updateSplit(ln.id, s.key, { weight: e.target.value });
                              }}
                              className={`${inputCls} text-right tabular-nums`}
                            />
                          </div>
                        ) : null}
                        <div className="flex flex-col sm:flex-row gap-2">
                          <label htmlFor={`${base}-remarks`} className="sr-only">
                            Remarks
                          </label>
                          <input
                            id={`${base}-remarks`}
                            type="text"
                            placeholder="Remarks (optional)"
                            value={s.remarks}
                            onChange={(e) => {
                              updateSplit(ln.id, s.key, { remarks: e.target.value });
                            }}
                            className={inputCls}
                          />
                          {rows.length > 1 ? (
                            <IconButton
                              type="button"
                              variant="outline"
                              aria-label={`Remove row ${String(idx + 1)} of line ${String(ln.line_no)}`}
                              icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                              onClick={() => {
                                removeSplit(ln.id, s.key);
                              }}
                            />
                          ) : null}
                        </div>
                        {head ? (
                          <p className="text-[11px] text-foreground-muted">
                            {storeMode
                              ? head.returns_to_routing
                                ? 'Back to your store for routing again. '
                                : head.forces_not_allowed
                                  ? 'Ready for analysis as Not Allowed (locked). '
                                  : 'Ready for analysis. '
                              : head.returns_to_routing
                                ? 'Back to the RM routing queue. '
                                : 'Ready for RM final actions. '}
                            {storeMode &&
                            routing.store_name &&
                            head.destination_location_code === BACK_TO_STORE
                              ? `Stock goes back to ${routing.store_name}.`
                              : head.destination_location_name
                                ? `Stock goes to ${head.destination_location_name}.`
                                : ''}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}

                  {used < ln.qty_pending ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="border-dashed"
                      leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                      onClick={() => {
                        addSplit(ln);
                      }}
                    >
                      Split: add another outcome / condition
                    </Button>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        {problems.length > 0 ? (
          <ul role="alert" className="text-xs font-medium text-danger-fg space-y-0.5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}

        <div>
          <label
            htmlFor="rcv-general-remarks"
            className="block text-xs font-medium text-ink-700 mb-1"
          >
            Receipt remarks
          </label>
          <input
            id="rcv-general-remarks"
            type="text"
            value={generalRemarks}
            onChange={(e) => {
              setGeneralRemarks(e.target.value);
            }}
            className={inputCls}
          />
        </div>
      </form>
    </Modal>
  );
};
