/**
 * DEC-99 (user request + answers 2026-12-25): Technician check sheet of one routing line (Digital
 * Thermometers, Visually Ok), one step at a time:
 *   1. On-Off check: functional + non-functional pieces = the pieces received;
 *   2. Screen test of the functional pieces: battery not required + battery changed (low display)
 *      = functional;
 *   3. Repairs of the non-functional pieces: pieces made working per fix (Admin-editable list) +
 *      could not be repaired = non-functional;
 *   4. Result: the sellable pieces (functional + repaired).
 * The server and the database check the same totals. Loading / error (retry + request id) states;
 * 360 px friendly (steppers are 44 px touch targets).
 */
import React, { useCallback, useRef, useState } from 'react';

import {
  Badge,
  Button,
  Callout,
  ErrorState,
  LoadingState,
  Modal,
  QtyStepper,
  Stepper,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { departmentRoutingApi } from '@/features/department-routing/api';
import type {
  CheckSheet,
  DepartmentRoutingLineOut,
  DepartmentWorkItem,
  RepairFix,
} from '@/features/department-routing/types';

interface CheckSheetModalProps {
  routingId: string;
  line: DepartmentRoutingLineOut;
  existing: CheckSheet | null;
  onClose: () => void;
  onSaved: (item: DepartmentWorkItem) => void;
}

const STEPS = [
  { id: 'on-off', label: 'On-Off check' },
  { id: 'screen', label: 'Screen test' },
  { id: 'repairs', label: 'Repairs' },
  { id: 'result', label: 'Result' },
];

/** A visible label above the touch-friendly stepper (the stepper's own label is its a11y name). */
function Count({
  label,
  value,
  max,
  onChange,
  tone,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
  tone?: 'danger';
}): React.ReactElement {
  return (
    <div className="min-w-0">
      <p className="form-label m-0 mb-1" aria-hidden="true">
        {label}
      </p>
      <QtyStepper
        label={label}
        value={value}
        max={max}
        onChange={onChange}
        {...(tone ? { tone } : {})}
      />
    </div>
  );
}

function Total({ ok, text }: { ok: boolean; text: string }): React.ReactElement {
  return (
    <Badge variant={ok ? 'success' : 'danger'} data-testid="check-sheet-total">
      {text}
    </Badge>
  );
}

export function CheckSheetModal({
  routingId,
  line,
  existing,
  onClose,
  onSaved,
}: CheckSheetModalProps): React.ReactElement {
  const fetcher = useCallback(() => departmentRoutingApi.repairFixes(), []);
  const fixesQuery = useApiQuery<RepairFix[]>(fetcher);
  const qty = line.qty_pending;
  const [step, setStep] = useState(0);
  const [functional, setFunctional] = useState(existing?.functional_qty ?? 0);
  const [nonFunctional, setNonFunctional] = useState(existing?.non_functional_qty ?? 0);
  const [batteryOk, setBatteryOk] = useState(existing?.battery_not_required_qty ?? 0);
  const [batteryChanged, setBatteryChanged] = useState(existing?.battery_changed_qty ?? 0);
  const [fixQty, setFixQty] = useState<Record<string, number>>(
    Object.fromEntries((existing?.fixes ?? []).map((f) => [f.fix_code, f.qty])),
  );
  const [notRepaired, setNotRepaired] = useState(existing?.not_repaired_qty ?? 0);
  const [remarks, setRemarks] = useState(existing?.remarks ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const key = useRef(newIdempotencyKey());

  const repaired = Object.values(fixQty).reduce((s, n) => s + n, 0);
  const sellable = functional + repaired;
  const valid = [
    functional + nonFunctional === qty,
    batteryOk + batteryChanged === functional,
    repaired + notRepaired === nonFunctional,
    true,
  ];
  const allValid = valid.every(Boolean);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const item = await departmentRoutingApi.saveCheckSheet(
        routingId,
        line.id,
        {
          functional_qty: functional,
          non_functional_qty: nonFunctional,
          battery_not_required_qty: batteryOk,
          battery_changed_qty: batteryChanged,
          fixes: Object.entries(fixQty)
            .filter(([, n]) => n > 0)
            .map(([fix_code, n]) => ({ fix_code, qty: n })),
          not_repaired_qty: notRepaired,
          remarks: remarks.trim() || null,
        },
        key.current,
      );
      key.current = newIdempotencyKey();
      onSaved(item);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (fixesQuery.error) {
    body = (
      <ErrorState
        title="Repair fixes could not be loaded"
        error={fixesQuery.error}
        onRetry={fixesQuery.reload}
      />
    );
  } else if (fixesQuery.loading || !fixesQuery.data) {
    body = <LoadingState label="Loading the check sheet…" />;
  } else if (step === 0) {
    body = (
      <div className="space-y-3">
        <p className="m-0 text-sm text-ink-700">
          Switch every piece on and off. How many work, how many do not?
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Count label="Functional pieces" value={functional} max={qty} onChange={setFunctional} />
          <Count
            label="Non-functional pieces"
            value={nonFunctional}
            max={qty}
            onChange={setNonFunctional}
          />
        </div>
        <Total
          ok={valid[0] ?? false}
          text={`${String(functional + nonFunctional)} of ${String(qty)} pc(s) checked`}
        />
      </div>
    );
  } else if (step === 1) {
    body =
      functional === 0 ? (
        <Callout tone="info">No functional pieces: nothing to test. Go to the repairs.</Callout>
      ) : (
        <div className="space-y-3">
          <p className="m-0 text-sm text-ink-700">
            Visual screen test of the {functional} functional pc(s): a low display gets a new
            battery.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Count
              label="Display fine (Battery Not Required)"
              value={batteryOk}
              max={functional}
              onChange={setBatteryOk}
            />
            <Count
              label="Low display (Battery Changed)"
              value={batteryChanged}
              max={functional}
              onChange={setBatteryChanged}
            />
          </div>
          <Total
            ok={valid[1] ?? false}
            text={`${String(batteryOk + batteryChanged)} of ${String(functional)} functional pc(s)`}
          />
        </div>
      );
  } else if (step === 2) {
    body =
      nonFunctional === 0 ? (
        <Callout tone="info">No non-functional pieces: nothing to repair. See the result.</Callout>
      ) : (
        <div className="space-y-3">
          <p className="m-0 text-sm text-ink-700">
            How many of the {nonFunctional} non-functional pc(s) did each fix make work?
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fixesQuery.data.map((f) => (
              <Count
                key={f.code}
                label={f.label}
                value={fixQty[f.code] ?? 0}
                max={nonFunctional}
                onChange={(n) => {
                  setFixQty((m) => ({ ...m, [f.code]: n }));
                }}
              />
            ))}
            <Count
              label="Could not be repaired"
              tone="danger"
              value={notRepaired}
              max={nonFunctional}
              onChange={setNotRepaired}
            />
          </div>
          <Total
            ok={valid[2] ?? false}
            text={`${String(repaired + notRepaired)} of ${String(nonFunctional)} non-functional pc(s)`}
          />
        </div>
      );
  } else {
    body = (
      <div className="space-y-3" data-testid="check-sheet-result">
        <ul className="m-0 list-none space-y-1 p-0 text-sm text-ink-700">
          <li>
            On-Off: {functional} functional · {nonFunctional} non-functional
          </li>
          <li>
            Screen test: {batteryOk} battery not required · {batteryChanged} battery changed
          </li>
          <li>
            Repairs: {repaired} repaired
            {fixesQuery.data
              .filter((f) => (fixQty[f.code] ?? 0) > 0)
              .map((f) => ` · ${f.label} ${String(fixQty[f.code] ?? 0)}`)
              .join('')}{' '}
            · {notRepaired} could not be repaired
          </li>
        </ul>
        <Callout tone={allValid ? 'success' : 'danger'} role="status">
          <span className="text-base font-bold" data-testid="check-sheet-sellable">
            Sellable pieces: {sellable} of {qty}
          </span>
        </Callout>
        <div>
          <label className="form-label" htmlFor="cs-remarks">
            Remarks (optional)
          </label>
          <Textarea
            id="cs-remarks"
            rows={2}
            maxLength={500}
            value={remarks}
            onChange={(e) => {
              setRemarks(e.target.value);
            }}
          />
        </div>
        {error ? <ErrorState title="Check sheet not saved" error={error} /> : null}
      </div>
    );
  }

  const footer = (
    <div className="flex w-full flex-wrap justify-between gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={
          step === 0
            ? onClose
            : () => {
                setStep((s) => s - 1);
              }
        }
      >
        {step === 0 ? 'Cancel' : 'Back'}
      </Button>
      {step < STEPS.length - 1 ? (
        <Button
          type="button"
          disabled={!valid[step] || !fixesQuery.data}
          onClick={() => {
            setStep((s) => s + 1);
          }}
        >
          Next
        </Button>
      ) : (
        <Button
          type="button"
          onClick={() => {
            void save();
          }}
          isLoading={busy}
          disabled={!allValid}
        >
          Save check sheet
        </Button>
      )}
    </div>
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Check sheet · #${String(line.line_no)} ${line.item_name}`}
      footer={footer}
      size="lg"
    >
      <div className="space-y-4" data-testid="check-sheet">
        <p className="m-0 text-sm text-foreground-muted">
          {line.source_bucket_label ? `${line.source_bucket_label} · ` : ''}
          {qty} pc(s) received
        </p>
        <Stepper steps={STEPS} current={step} label="Check sheet steps" />
        {body}
      </div>
    </Modal>
  );
}
