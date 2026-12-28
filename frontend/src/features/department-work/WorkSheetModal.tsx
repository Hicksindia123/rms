/**
 * DEC-101 (management change request 2026-12-28): Technician work sheet of one routing line
 * (Visually Ok Digital Thermometers). Inspection always comes first; each stage is saved on its
 * own, so the work can be done over time:
 *   1. Inspection - On/Off or Battery Test: pieces per result (OK, Not Working, On with Error,
 *      Low Battery ...) = the pieces received;
 *   2. Repair - for every faulty result, its repair steps in order (configuration): pieces made
 *      working at each step; what no step made work is Non-Repairable;
 *   3. Cleaning & Packaging - every working piece (OK + repaired) cleaned (pieces per method) and
 *      packed;
 *   4. Result - pieces ready to go (packed) and Non-Repairable (Not Repaired ledger).
 * Results, steps and methods come from the server (Admin-editable). The server and the database
 * check the same totals. Loading / error (retry + request id) states; 360 px friendly (44 px
 * steppers).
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
  WorkSheet,
  WorkSheetConfig,
} from '@/features/department-routing/types';

interface WorkSheetModalProps {
  routingId: string;
  line: DepartmentRoutingLineOut;
  existing: WorkSheet | null;
  /** A DEC-99 check sheet filled before the work sheet replaced it. */
  legacy: CheckSheet | null;
  onClose: () => void;
  /** Called after every saved stage (the page reloads its list). */
  onSaved: (item: DepartmentWorkItem) => void;
}

const STEPS = [
  { id: 'inspection', label: 'Inspection' },
  { id: 'repair', label: 'Repair' },
  { id: 'packing', label: 'Cleaning & Packaging' },
  { id: 'result', label: 'Result' },
];

/** The step to show for a sheet: the first stage still to do. */
function stepFor(ws: WorkSheet | null): number {
  if (!ws) return 0;
  if (ws.stage === 'INSPECTED') return 1;
  if (ws.stage === 'REPAIRED') return 2;
  return 3;
}

const repairKey = (result: string, step: string) => `${result}|${step}`;

function fromSheet(ws: WorkSheet | null) {
  return {
    results: Object.fromEntries((ws?.results ?? []).map((r) => [r.code, r.qty])),
    repairs: Object.fromEntries(
      (ws?.repairs ?? []).map((r) => [repairKey(r.result_code, r.step_code), r.qty]),
    ),
    cleaning: Object.fromEntries((ws?.cleaning ?? []).map((c) => [c.code, c.qty])),
    packed: ws?.packed_qty ?? 0,
    remarks: ws?.remarks ?? '',
  };
}

/** A visible label above the touch-friendly stepper (the stepper's own label is its a11y name). */
function Count({
  label,
  name,
  value,
  max,
  onChange,
  tone,
}: {
  label: string;
  /** Accessible name when the visible label alone is ambiguous. */
  name?: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
  tone?: 'danger';
}): React.ReactElement {
  return (
    <div className="min-w-0">
      <p className="form-label m-0 mb-1 break-words" aria-hidden="true">
        {label}
      </p>
      <QtyStepper
        label={name ?? label}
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
    <Badge variant={ok ? 'success' : 'danger'} data-testid="work-sheet-total">
      {text}
    </Badge>
  );
}

export function WorkSheetModal({
  routingId,
  line,
  existing,
  legacy,
  onClose,
  onSaved,
}: WorkSheetModalProps): React.ReactElement {
  const fetcher = useCallback(() => departmentRoutingApi.workSheetConfig(), []);
  const cfgQuery = useApiQuery<WorkSheetConfig>(fetcher);
  const qty = line.qty_pending;
  const [sheet, setSheet] = useState<WorkSheet | null>(existing);
  const [step, setStep] = useState(stepFor(existing));
  const init = fromSheet(existing);
  const [results, setResults] = useState<Record<string, number>>(init.results);
  const [repairs, setRepairs] = useState<Record<string, number>>(init.repairs);
  const [cleaning, setCleaning] = useState<Record<string, number>>(init.cleaning);
  const [packed, setPacked] = useState(init.packed);
  const [remarks, setRemarks] = useState(init.remarks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const key = useRef(newIdempotencyKey());

  const cfg = cfgQuery.data;
  const okCodes = new Set((cfg?.results ?? []).filter((r) => r.is_ok).map((r) => r.code));
  const inspected = Object.values(results).reduce((s, n) => s + n, 0);
  const okQty = Object.entries(results)
    .filter(([c]) => okCodes.has(c))
    .reduce((s, [, n]) => s + n, 0);
  // The faulty results of the SAVED inspection drive the repair step.
  const faults = (cfg?.results ?? [])
    .filter((r) => !r.is_ok)
    .map((r) => ({ ...r, qty: sheet?.results.find((x) => x.code === r.code)?.qty ?? 0 }))
    .filter((r) => r.qty > 0);
  const fixedOf = (result: string) =>
    Object.entries(repairs)
      .filter(([k]) => k.startsWith(`${result}|`))
      .reduce((s, [, n]) => s + n, 0);
  const repaired = faults.reduce((s, f) => s + fixedOf(f.code), 0);
  const faultQty = faults.reduce((s, f) => s + f.qty, 0);
  const repairValid = faults.every((f) => fixedOf(f.code) <= f.qty);
  const working = (sheet?.ok_qty ?? 0) + (sheet?.repaired_qty ?? 0);
  const cleaned = Object.values(cleaning).reduce((s, n) => s + n, 0);
  const inspectionChanged =
    sheet !== null &&
    (sheet.results.length !== Object.values(results).filter((n) => n > 0).length ||
      sheet.results.some((r) => results[r.code] !== r.qty));

  const apply = (item: DepartmentWorkItem) => {
    const ws = (item.work_sheets ?? []).find((w) => w.routing_line_id === line.id) ?? null;
    const next = fromSheet(ws);
    setSheet(ws);
    setResults(next.results);
    setRepairs(next.repairs);
    setCleaning(next.cleaning);
    setPacked(next.packed);
    setRemarks(next.remarks);
    setStep(stepFor(ws));
    onSaved(item);
  };

  const save = async (stage: 'inspection' | 'repair' | 'packing') => {
    setBusy(true);
    setError(null);
    try {
      const payload =
        stage === 'inspection'
          ? {
              results: Object.entries(results)
                .filter(([, n]) => n > 0)
                .map(([code, n]) => ({ code, qty: n })),
              remarks: remarks.trim() || null,
            }
          : stage === 'repair'
            ? {
                repairs: Object.entries(repairs)
                  .filter(([k, n]) => n > 0 && faults.some((f) => k.startsWith(`${f.code}|`)))
                  .map(([k, n]) => {
                    const [result_code = '', step_code = ''] = k.split('|');
                    return { result_code, step_code, qty: n };
                  }),
              }
            : {
                cleaning: Object.entries(cleaning)
                  .filter(([, n]) => n > 0)
                  .map(([code, n]) => ({ code, qty: n })),
                packed_qty: packed,
              };
      const item = await departmentRoutingApi.saveWorkSheetStage(
        routingId,
        line.id,
        stage,
        payload,
        key.current,
      );
      key.current = newIdempotencyKey();
      apply(item);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (cfgQuery.error) {
    body = (
      <ErrorState
        title="The work sheet could not be loaded"
        error={cfgQuery.error}
        onRetry={cfgQuery.reload}
      />
    );
  } else if (cfgQuery.loading || !cfg) {
    body = <LoadingState label="Loading the work sheet…" />;
  } else if (step === 0) {
    body = (
      <div className="space-y-3" data-testid="work-sheet-inspection">
        <p className="m-0 text-sm text-ink-700">
          On/Off or Battery Test: switch every piece on. How many give each result?
        </p>
        {legacy && !sheet ? (
          <Callout tone="info">
            An older check sheet exists ({legacy.sellable_qty} sellable, {legacy.not_repaired_qty}{' '}
            not repaired). Saving the inspection replaces it.
          </Callout>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {cfg.results.map((r) => (
            <Count
              key={r.code}
              label={r.label}
              value={results[r.code] ?? 0}
              max={qty}
              onChange={(n) => {
                setResults((m) => ({ ...m, [r.code]: n }));
              }}
            />
          ))}
        </div>
        <Total
          ok={inspected === qty}
          text={`${String(inspected)} of ${String(qty)} pc(s) tested · ${String(okQty)} OK`}
        />
        <div>
          <label className="form-label" htmlFor="ws-remarks">
            Remarks (optional)
          </label>
          <Textarea
            id="ws-remarks"
            rows={2}
            maxLength={500}
            value={remarks}
            onChange={(e) => {
              setRemarks(e.target.value);
            }}
          />
        </div>
        {inspectionChanged && sheet.stage !== 'INSPECTED' ? (
          <Callout tone="warning">
            The results changed: the repair and packaging entries are cleared when you save.
          </Callout>
        ) : null}
      </div>
    );
  } else if (step === 1) {
    body =
      faults.length === 0 ? (
        <Callout tone="info">Every piece is OK: nothing to repair.</Callout>
      ) : (
        <div className="space-y-4" data-testid="work-sheet-repair">
          <p className="m-0 text-sm text-ink-700">
            Work through the steps in order. Enter how many pieces each step made work; what is left
            at the end is Non-Repairable.
          </p>
          {faults.map((f) => {
            const fixed = fixedOf(f.code);
            const left = f.qty - fixed;
            return (
              <section
                key={f.code}
                className="space-y-2 rounded-card border border-border p-3"
                aria-label={`${f.label} repair`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink-900">{f.label}</span>
                  <Badge variant="neutral">{f.qty} pc(s)</Badge>
                </div>
                {f.repair_steps.length === 0 ? (
                  <p className="m-0 text-sm text-ink-700">
                    No repair step is set for this result: its pieces are Non-Repairable.
                  </p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {f.repair_steps.map((s, i) => {
                      const k = repairKey(f.code, s.code);
                      const mine = repairs[k] ?? 0;
                      return (
                        <Count
                          key={s.code}
                          label={`${String(i + 1)}. ${s.label} – made working`}
                          name={`${f.label}: ${s.label} – made working`}
                          value={mine}
                          max={left + mine}
                          onChange={(n) => {
                            setRepairs((m) => ({ ...m, [k]: n }));
                          }}
                        />
                      );
                    })}
                  </div>
                )}
                <Badge
                  variant={fixed > f.qty ? 'danger' : left > 0 ? 'warning' : 'success'}
                  data-testid={`non-repairable-${f.code}`}
                >
                  {fixed > f.qty
                    ? `${String(fixed)} repaired is more than ${String(f.qty)}`
                    : `Non-Repairable: ${String(left)}`}
                </Badge>
              </section>
            );
          })}
          <Total
            ok={repairValid}
            text={`Working: ${String((sheet?.ok_qty ?? 0) + repaired)} · Non-Repairable: ${String(
              faultQty - repaired,
            )}`}
          />
        </div>
      );
  } else if (step === 2) {
    body =
      working === 0 ? (
        <Callout tone="info">No working pieces: nothing to clean or pack.</Callout>
      ) : (
        <div className="space-y-3" data-testid="work-sheet-packing">
          <p className="m-0 text-sm text-ink-700">
            Clean the {working} working pc(s), then pack them.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {cfg.cleaning_methods.map((m) => (
              <Count
                key={m.code}
                label={`Cleaned with ${m.label}`}
                value={cleaning[m.code] ?? 0}
                max={working}
                onChange={(n) => {
                  setCleaning((c) => ({ ...c, [m.code]: n }));
                }}
              />
            ))}
          </div>
          <Total
            ok={cleaned === working}
            text={`${String(cleaned)} of ${String(working)} pc(s) cleaned`}
          />
          <Count label="Pieces packed" value={packed} max={working} onChange={setPacked} />
          <Total
            ok={packed === working}
            text={`${String(packed)} of ${String(working)} pc(s) packed`}
          />
        </div>
      );
  } else {
    body = sheet ? (
      <div className="space-y-3" data-testid="work-sheet-result">
        <ul className="m-0 list-none space-y-1 p-0 text-sm text-ink-700">
          <li>Inspection: {sheet.results.map((r) => `${r.label} ${String(r.qty)}`).join(' · ')}</li>
          <li>
            Repair:{' '}
            {sheet.repairs.length === 0
              ? 'none'
              : sheet.repairs
                  .map((r) => {
                    const res = cfg.results.find((x) => x.code === r.result_code);
                    return `${res?.label ?? r.result_code} → ${r.step_label} ${String(r.qty)}`;
                  })
                  .join(' · ')}
          </li>
          <li>
            Cleaning:{' '}
            {sheet.cleaning.length === 0
              ? 'none'
              : sheet.cleaning.map((c) => `${c.label} ${String(c.qty)}`).join(' · ')}
          </li>
        </ul>
        <Callout tone="success" role="status">
          <span className="block text-base font-bold" data-testid="work-sheet-ready">
            Ready to go (packed): {sheet.packed_qty ?? 0} of {sheet.qty}
          </span>
          <span className="block" data-testid="work-sheet-non-repairable">
            Non-Repairable: {sheet.non_repairable_qty ?? 0} (Not Repaired ledger)
          </span>
        </Callout>
      </div>
    ) : null;
  }

  const stageOf = ['inspection', 'repair', 'packing'] as const;
  const canSave =
    step === 0
      ? inspected === qty
      : step === 1
        ? repairValid
        : step === 2
          ? working === 0 || (cleaned === working && packed === working)
          : false;
  // A stage after the saved ones cannot be opened yet.
  const reachable = stepFor(sheet);

  const footer = (
    <div className="flex w-full flex-wrap justify-between gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={
          step === 0
            ? onClose
            : () => {
                setError(null);
                setStep((s) => s - 1);
              }
        }
      >
        {step === 0 ? 'Close' : 'Back'}
      </Button>
      <div className="flex flex-wrap gap-2">
        {step < 3 && step < reachable ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setError(null);
              setStep((s) => s + 1);
            }}
          >
            Next
          </Button>
        ) : null}
        {step < 3 && !(step === 2 && working === 0) && !(step === 1 && faults.length === 0) ? (
          <Button
            type="button"
            onClick={() => {
              const st = stageOf[step];
              if (st) void save(st);
            }}
            isLoading={busy}
            disabled={!canSave || !cfg}
          >
            {step === 0 ? 'Save inspection' : step === 1 ? 'Save repairs' : 'Save & finish'}
          </Button>
        ) : null}
        {step === 3 ? (
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        ) : null}
      </div>
    </div>
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Work sheet · #${String(line.line_no)} ${line.item_name}`}
      footer={footer}
      size="lg"
    >
      <div className="space-y-4" data-testid="work-sheet">
        <p className="m-0 text-sm text-foreground-muted">
          {line.source_bucket_label ? `${line.source_bucket_label} · ` : ''}
          {qty} pc(s) received
        </p>
        <Stepper steps={STEPS} current={step} label="Work sheet steps" />
        {body}
        {error ? <ErrorState title="Not saved" error={error} /> : null}
      </div>
    </Modal>
  );
}
