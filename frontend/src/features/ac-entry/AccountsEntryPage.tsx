import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, FileText, Printer, Save, Send, Truck } from 'lucide-react';

import { Badge, Button, ErrorState, Input, LoadingState, Modal, Textarea } from '@/components/ui';
import { StatusChip } from '@/features/goods-slips/display';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { newIdempotencyKey } from '@/features/itemization/api';
import { useAuth } from '@/features/auth/useAuth';
import { toApiError, type ApiError } from '@/lib/api/client';

import { acEntryApi, dispatchSlipsApi } from './api';
import {
  draftComplete,
  draftIssues,
  draftTotals,
  gsDraftComplete,
  gsDraftDirty,
  gsDraftIssues,
  initialDrafts,
  isDirty,
  localToday,
  toDraft,
  toGsDraft,
  toGsEntryBody,
  toSaveLines,
  type GsEntryDraft,
} from './rules';
import type { AcEntryLine, AcEntryState, AcGsEntry, AcItemValue, Drafts, LineDraft } from './types';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenGs: (gsId: string) => void;
  /** Phase 9 (AMD-20): party email / notification screen of the goods slip. */
  onOpenPartyNotification?: (gsId: string) => void;
  /** DEC-104: CN Review Sheet of the goods slip. */
  onOpenCnReview?: ((gsId: string) => void) | undefined;
}

/**
 * Accounts entry per action line (change plan Phase 8; AMD-18, AMD-19; DEC-22; G-22).
 * Each line shows only the fields its action flags require. Completing generates the Dispatch Slip
 * PDF for the lines that ship goods and notifies Dispatch.
 *
 * DEC-71 (P11): a goods slip of the Intermediate Store flow takes ONE Challan (only if goods ship)
 * for the whole goods slip; its Replacement Slip lines are read-only here. DEC-104: its Credit Note
 * is issued on the CN Review Sheet, independently of the Challan.
 */
export function AccountsEntryPage({
  gsId,
  onBack,
  onOpenGs,
  onOpenPartyNotification,
  onOpenCnReview,
}: Props) {
  const { can } = useAuth();
  const [data, setData] = useState<AcEntryState | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [gsDraft, setGsDraft] = useState<GsEntryDraft | null>(null);
  const [busy, setBusy] = useState<'save' | 'complete' | 'print' | 'print-slip' | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const today = localToday();

  const apply = useCallback((state: AcEntryState) => {
    setData(state);
    setDrafts(initialDrafts(state.lines));
    setGsDraft(state.gs_entry ? toGsDraft(state.gs_entry, state.item_values ?? []) : null);
  }, []);

  const load = useCallback(() => {
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    acEntryApi
      .get(gsId)
      .then((s) => {
        if (active) apply(s);
      })
      .catch((err: unknown) => {
        if (active) setError(toApiError(err));
      });
    return () => {
      active = false;
    };
  }, [gsId, apply, reloadKey]);

  const gsEntry = data?.per_gs && data.gs_entry ? data.gs_entry : null;
  const itemValues = useMemo(() => data?.item_values ?? [], [data]);
  const dirty = useMemo(() => {
    if (!data) return false;
    if (gsEntry) return gsDraft ? gsDraftDirty(gsEntry, itemValues, gsDraft) : false;
    return isDirty(data.lines, drafts);
  }, [data, drafts, gsEntry, gsDraft, itemValues]);
  const issues = useMemo(() => {
    if (!data) return [];
    if (gsEntry) return gsDraft ? gsDraftIssues(gsEntry, itemValues, gsDraft, today) : [];
    return data.lines.flatMap((l) =>
      draftIssues(l, drafts[l.id] ?? toDraft(l), today).map(
        (m) => `Line ${String(l.line_no)} ${l.action_label}: ${m}`,
      ),
    );
  }, [data, drafts, today, gsEntry, gsDraft, itemValues]);

  const back = (
    <Button type="button" variant="ghost" onClick={onBack}>
      <ArrowLeft size={16} aria-hidden="true" /> Accounts queue
    </Button>
  );

  if (error) {
    return (
      <div className="page">
        {back}
        <h1 className="page__title">Accounts Entry</h1>
        <ErrorState error={error} onRetry={load} />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page">
        {back}
        <h1 className="page__title">Accounts Entry</h1>
        <LoadingState label="Loading the Accounts entry…" />
      </div>
    );
  }

  const setField = (lineId: string, field: keyof LineDraft, value: string) => {
    setDrafts((prev) => {
      const line = data.lines.find((l) => l.id === lineId);
      const base = prev[lineId] ?? (line ? toDraft(line) : undefined);
      if (!base) return prev;
      return { ...prev, [lineId]: { ...base, [field]: value } };
    });
  };

  const save = () => {
    if (!data.ac_action_slip_id) return;
    setBusy('save');
    setActionError(null);
    setNotice(null);
    const request =
      gsEntry && gsDraft
        ? acEntryApi.saveGsEntry(
            gsId,
            {
              ac_action_slip_id: data.ac_action_slip_id,
              ...toGsEntryBody(gsEntry, itemValues, gsDraft),
            },
            newIdempotencyKey(),
          )
        : acEntryApi.save(
            gsId,
            { ac_action_slip_id: data.ac_action_slip_id, lines: toSaveLines(data.lines, drafts) },
            newIdempotencyKey(),
          );
    request
      .then((state) => {
        apply(state);
        setNotice('Saved.');
      })
      .catch((err: unknown) => {
        setActionError(toApiError(err));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const complete = () => {
    if (!data.ac_action_slip_id) return;
    setBusy('complete');
    setActionError(null);
    setNotice(null);
    acEntryApi
      .complete(gsId, data.ac_action_slip_id, remarks.trim() || null, newIdempotencyKey())
      .then((state) => {
        apply(state);
        setCompleteOpen(false);
        setRemarks('');
        setNotice(
          state.dispatch_slip
            ? `Completed. Dispatch Slip ${state.dispatch_slip.slip_no} is ready and Dispatch has been notified.`
            : 'Completed. No line ships goods, so the goods slip moves on to closure.',
        );
      })
      .catch((err: unknown) => {
        setActionError(toApiError(err));
        setCompleteOpen(false);
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const printSlip = () => {
    const slip = data.dispatch_slip;
    if (!slip) return;
    // Open the tab inside the click (popup blockers), then point it at the stored PDF.
    const win = window.open('', '_blank');
    setBusy('print');
    setActionError(null);
    dispatchSlipsApi
      .print(slip.id)
      .then((out) => {
        if (win) {
          win.opener = null;
          win.location.href = out.url;
        } else {
          window.location.assign(out.url);
        }
        load();
      })
      .catch((err: unknown) => {
        win?.close();
        setActionError(toApiError(err));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const printReplacementSlip = () => {
    const win = window.open('', '_blank');
    setBusy('print-slip');
    setActionError(null);
    acEntryApi
      .printReplacementSlip(gsId)
      .then((out) => {
        if (win) {
          win.opener = null;
          win.location.href = out.url;
        } else {
          window.location.assign(out.url);
        }
      })
      .catch((err: unknown) => {
        win?.close();
        setActionError(toApiError(err));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const editable = data.can_edit;
  const allDraftsComplete =
    gsEntry && gsDraft
      ? gsDraftComplete(gsEntry, itemValues, gsDraft)
      : data.lines.every((l) => draftComplete(l, drafts[l.id] ?? toDraft(l)));
  const dslip = data.dispatch_slip;
  const slipTitle = data.slip_title ?? 'Replacement Slip';

  return (
    <div className="page">
      {back}
      <div className="min-w-0">
        <h1 className="page__title break-all">Accounts Entry · {data.gs_no}</h1>
        <p className="page__subtitle flex flex-wrap items-center gap-2">
          <StatusChip status={data.gs_status} />
          {data.party_name ? <span className="text-sm">{data.party_name}</span> : null}
          {data.slip_no ? (
            <Badge variant="neutral">
              {data.per_gs ? `${slipTitle} ` : ''}
              {data.slip_no} v{data.version_no}
            </Badge>
          ) : null}
          {(data.round_no ?? 1) > 1 ? (
            <Badge variant="warning">Pending re-action · round {data.round_no}</Badge>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              onOpenGs(data.gs_id);
            }}
          >
            Open goods slip
          </Button>
        </p>
      </div>

      {data.is_completed ? (
        <div
          className="mt-3 flex flex-col gap-3 rounded-xl border border-success-border bg-success-soft p-4 text-sm text-success-fg sm:flex-row sm:items-center sm:justify-between"
          role="status"
        >
          <div className="flex items-start gap-2">
            <CheckCircle2 size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            <div>
              <p className="m-0 font-semibold">Accounts entry complete</p>
              <p className="m-0 text-xs">
                {formatDateTime(data.completed_at)}
                {data.completed_by_name ? ` · ${data.completed_by_name}` : ''}
              </p>
              {dslip ? (
                <p className="m-0 mt-1 text-xs">
                  Dispatch Slip {dslip.slip_no} · {dslip.total_qty} pc(s) ·{' '}
                  {dslip.status === 'DISPATCHED'
                    ? `dispatched ${formatDate(dslip.dispatch_date)} via ${dslip.transporter ?? ''}${
                        dslip.docket_no ? ` (${dslip.docket_no})` : ''
                      }`
                    : 'waiting for Dispatch'}
                </p>
              ) : (
                <p className="m-0 mt-1 text-xs">No line ships goods; no Dispatch Slip.</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {onOpenPartyNotification && can('credit_notes', 'view') ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onOpenPartyNotification(data.gs_id);
                }}
              >
                <Send size={16} aria-hidden="true" /> Notify party
              </Button>
            ) : null}
            {dslip && can('ac_entry', 'export') ? (
              <Button type="button" variant="primary" disabled={busy !== null} onClick={printSlip}>
                <Printer size={16} aria-hidden="true" />{' '}
                {dslip.print_count > 0 ? 'Re-print Dispatch Slip' : 'Print Dispatch Slip'}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {data.ac_action_slip_id === null ? (
        <div className="mt-3">
          <ErrorState
            title={data.per_gs ? `No ${slipTitle} at Accounts` : 'No finalised A/c Actions slip'}
            error={{
              message:
                data.complete_blockers[0] ??
                'The Replacement Manager has not finalised the actions of this goods slip, or is revising them.',
            }}
            onRetry={load}
          />
        </div>
      ) : null}

      {data.per_gs && data.ac_action_slip_id ? (
        <div className="mt-3 flex flex-col gap-2 rounded-xl border border-border bg-surface p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="m-0 font-semibold">
              {slipTitle} {data.slip_no} v{data.version_no}
            </p>
            {data.management_stamp ? (
              <p className="m-0 mt-1 text-xs text-success-fg break-words" data-testid="ac-stamp">
                {data.management_stamp}
              </p>
            ) : null}
          </div>
          {can('ac_entry', 'export') ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={printReplacementSlip}
            >
              <Printer size={16} aria-hidden="true" /> Print {slipTitle}
            </Button>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="mt-3 rounded-lg bg-info-soft p-3 text-sm text-info-fg">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <div className="mt-3">
          <ErrorState title="The action was not completed" error={actionError} />
        </div>
      ) : null}

      {gsEntry?.requires_cn ? (
        <div
          className="mt-3 flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
          data-testid="ac-cn-status"
        >
          <p className="m-0 break-words">
            <strong>Credit Note</strong>{' '}
            {gsEntry.cn_no
              ? `${gsEntry.cn_no} of ${formatDate(gsEntry.cn_date)} · ${rupees(Number(gsEntry.cn_value))}`
              : 'pending. It is issued on the CN Review Sheet and does not hold up the Challan.'}
          </p>
          {onOpenCnReview ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => {
                onOpenCnReview(data.gs_id);
              }}
            >
              Open CN Review Sheet
            </Button>
          ) : null}
        </div>
      ) : null}

      {gsEntry?.requires_challan === false ? (
        <ReadOnlyLines lines={data.lines} />
      ) : gsEntry && gsDraft ? (
        <>
          <GsEntryCard
            entry={gsEntry}
            values={itemValues}
            draft={gsDraft}
            editable={editable}
            today={today}
            onChange={(field, value) => {
              setGsDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
            }}
            onItemChange={(itemId, field, value) => {
              setGsDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      items: {
                        ...prev.items,
                        [itemId]: {
                          ...(prev.items[itemId] ?? { amount: '', invoice_date: '' }),
                          [field]: value,
                        },
                      },
                    }
                  : prev,
              );
            }}
          />
          <ReadOnlyLines lines={data.lines} />
        </>
      ) : data.lines.length > 0 ? (
        <>
          <p className="mt-4 text-sm text-ink-600">
            {data.lines_complete} of {data.lines_needing_data} line(s) needing data are entered
            {data.shipping_lines > 0
              ? ` · ${String(data.shipping_lines)} line(s) ship goods`
              : ' · no line ships goods'}
          </p>
          <div className="mt-2 flex flex-col gap-3">
            {data.lines.map((line) => (
              <EntryLineCard
                key={line.id}
                line={line}
                draft={drafts[line.id] ?? toDraft(line)}
                editable={editable}
                today={today}
                onChange={setField}
              />
            ))}
          </div>
        </>
      ) : null}

      {editable ? (
        <div className="sticky bottom-[calc(var(--bottom-bar-h)+env(safe-area-inset-bottom))] mt-4 flex flex-col gap-2 border-t border-border bg-surface/95 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="m-0 text-xs text-foreground-muted">
            {issues.length > 0
              ? issues[0]
              : dirty
                ? 'Unsaved changes.'
                : data.can_complete
                  ? gsEntry
                    ? 'Everything is entered. Complete the goods slip.'
                    : 'Every line is entered. Complete to generate the Dispatch Slip.'
                  : gsEntry
                    ? 'Partial saves are fine; complete once everything is entered.'
                    : 'Partial saves are fine; complete once every line is entered.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={dirty ? 'primary' : 'outline'}
              disabled={!dirty || issues.length > 0 || busy !== null}
              onClick={save}
            >
              <Save size={16} aria-hidden="true" /> {busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              variant={dirty ? 'outline' : 'primary'}
              disabled={!data.can_complete || dirty || !allDraftsComplete || busy !== null}
              onClick={() => {
                setCompleteOpen(true);
              }}
            >
              <FileText size={16} aria-hidden="true" /> Complete
            </Button>
          </div>
        </div>
      ) : null}

      {!data.is_completed && data.complete_blockers.length > 0 ? (
        <ul
          className="mt-2 list-disc pl-5 text-xs text-foreground-muted"
          aria-label="Before completing"
        >
          {data.complete_blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      ) : null}

      <Modal
        isOpen={completeOpen}
        onClose={() => {
          setCompleteOpen(false);
        }}
        title="Complete Accounts entry"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setCompleteOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={busy !== null} onClick={complete}>
              <Truck size={16} aria-hidden="true" />{' '}
              {busy === 'complete'
                ? 'Completing…'
                : data.shipping_lines > 0
                  ? 'Complete & generate Dispatch Slip'
                  : 'Complete'}
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {data.per_gs
            ? `The Challan and the ${slipTitle} are frozen after completion.`
            : 'The entries, the A/c Actions slip and the Replacement Manager\u2019s actions are frozen after completion.'}
          {data.shipping_lines > 0
            ? ' A numbered Dispatch Slip PDF is generated for the lines that ship goods and Dispatch is notified.'
            : ' No line ships goods; the goods slip moves on to closure.'}
        </p>
        <label htmlFor="ac-complete-remarks" className="mt-2 block text-sm font-medium">
          Remarks (optional)
        </label>
        <Textarea
          id="ac-complete-remarks"
          value={remarks}
          maxLength={1000}
          onChange={(e) => {
            setRemarks(e.target.value);
          }}
        />
      </Modal>
    </div>
  );
}

function EntryLineCard({
  line,
  draft,
  editable,
  today,
  onChange,
}: {
  line: AcEntryLine;
  draft: LineDraft;
  editable: boolean;
  today: string;
  onChange: (lineId: string, field: keyof LineDraft, value: string) => void;
}) {
  const needsData = line.requires_cn || line.requires_challan;
  const complete = draftComplete(line, draft);
  const id = (f: string) => `ac-${line.id}-${f}`;
  const field = (f: keyof LineDraft, label: string, type: 'text' | 'date' | 'decimal') => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id(f)} className="text-xs font-medium text-ink-600">
        {label}
      </label>
      <Input
        id={id(f)}
        type={type === 'date' ? 'date' : 'text'}
        inputMode={type === 'decimal' ? 'decimal' : undefined}
        max={type === 'date' ? today : undefined}
        maxLength={type === 'text' ? 60 : undefined}
        className="h-11"
        value={draft[f]}
        disabled={!editable}
        onChange={(e) => {
          onChange(line.id, f, e.target.value);
        }}
      />
    </div>
  );

  return (
    <article
      className="rounded-xl border border-border bg-surface p-4 shadow-sm"
      aria-label={`Line ${String(line.line_no)}${line.condition_label ? ` ${line.condition_label}` : ''} ${line.action_label}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 font-semibold break-words">
            #{line.line_no} {line.product_name}
          </p>
          <p className="m-0 text-xs text-foreground-muted">
            {line.product_code ? `${line.product_code} · ` : ''}
            {line.condition_label ? `${line.condition_label} · ` : ''}
            {line.action_label} · {line.qty} pc(s)
          </p>
        </div>
        {needsData ? (
          <Badge variant={complete ? 'success' : 'warning'}>
            {complete ? 'Entered' : 'Needs data'}
          </Badge>
        ) : (
          <Badge variant="neutral">No Accounts data needed</Badge>
        )}
      </header>

      {line.requires_cn ? (
        <fieldset className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <legend className="mb-1 text-sm font-semibold">Credit Note</legend>
          {field('cn_no', 'CN No.', 'text')}
          {field('cn_date', 'CN Date', 'date')}
          {field('cn_value', 'CN Value (₹)', 'decimal')}
        </fieldset>
      ) : null}
      {line.requires_challan ? (
        <fieldset className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <legend className="mb-1 text-sm font-semibold">Challan</legend>
          {field('challan_no', 'Challan No.', 'text')}
          {field('challan_date', 'Challan Date', 'date')}
        </fieldset>
      ) : null}
      {line.entered_at ? (
        <p className="m-0 mt-2 text-xs text-foreground-muted">
          Last entered {formatDateTime(line.entered_at)}
          {line.entered_by_name ? ` · ${line.entered_by_name}` : ''}
        </p>
      ) : null}
    </article>
  );
}

const rupees = (n: number | null | undefined) =>
  n === null || n === undefined
    ? '—'
    : `₹ ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type GsTextField = 'challan_no' | 'challan_date';

function GsEntryCard({
  entry,
  values,
  draft,
  editable,
  today,
  onChange,
  onItemChange,
}: {
  entry: AcGsEntry;
  values: AcItemValue[];
  draft: GsEntryDraft;
  editable: boolean;
  today: string;
  onChange: (field: GsTextField, value: string) => void;
  onItemChange: (itemId: string, field: 'amount' | 'invoice_date', value: string) => void;
}) {
  const totals = draftTotals(values, draft);
  const field = (f: GsTextField, label: string, type: 'text' | 'date' | 'decimal') => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`ac-gs-${f}`} className="text-xs font-medium text-ink-600">
        {label}
      </label>
      <Input
        id={`ac-gs-${f}`}
        type={type === 'date' ? 'date' : 'text'}
        inputMode={type === 'decimal' ? 'decimal' : undefined}
        max={type === 'date' ? today : undefined}
        maxLength={type === 'text' ? 60 : undefined}
        className="h-11"
        value={draft[f]}
        disabled={!editable}
        onChange={(e) => {
          onChange(f, e.target.value);
        }}
      />
    </div>
  );
  const complete = gsDraftComplete(entry, values, draft);
  return (
    <article
      className="mt-4 rounded-xl border border-border bg-surface p-4 shadow-sm"
      aria-label="Challan of the goods slip"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <p className="m-0 font-semibold">Challan (whole goods slip)</p>
        <Badge variant={complete ? 'success' : 'warning'}>
          {complete ? 'Entered' : 'Needs data'}
        </Badge>
      </header>
      {values.length > 0 ? (
        <fieldset className="mt-3 min-w-0" data-testid="ac-item-values">
          <legend className="mb-1 text-sm font-semibold">Item-wise Amount and Invoice Date</legend>
          <p className="m-0 mb-2 text-xs text-foreground-muted">
            Amount per piece. The item value is qty × amount; the Challan value is the grand total,
            calculated by the system.
          </p>
          <ul className="m-0 list-none divide-y divide-border rounded-lg border border-border p-0">
            {values.map((v) => {
              const d = draft.items[v.gs_item_id] ?? { amount: '', invoice_date: '' };
              const t = totals.items[v.gs_item_id];
              const id = `ac-item-${String(v.line_no)}`;
              return (
                <li key={v.gs_item_id} className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-12">
                  <div className="min-w-0 text-sm sm:col-span-4">
                    <p className="m-0 break-words font-medium">
                      <span className="text-foreground-muted">#{v.line_no}</span> {v.product_name}
                    </p>
                    <p className="m-0 text-xs text-foreground-muted">Challan {v.challan_qty} pcs</p>
                  </div>
                  <div className="flex flex-col gap-1 sm:col-span-3">
                    <label htmlFor={`${id}-amount`} className="text-xs font-medium text-ink-600">
                      Amount (₹ per pc)
                    </label>
                    <Input
                      id={`${id}-amount`}
                      inputMode="decimal"
                      className="h-11"
                      value={d.amount}
                      disabled={!editable}
                      onChange={(e) => {
                        onItemChange(v.gs_item_id, 'amount', e.target.value);
                      }}
                    />
                  </div>
                  <div className="flex flex-col gap-1 sm:col-span-3">
                    <label htmlFor={`${id}-date`} className="text-xs font-medium text-ink-600">
                      Invoice Date
                    </label>
                    <Input
                      id={`${id}-date`}
                      type="date"
                      max={today}
                      className="h-11"
                      value={d.invoice_date}
                      disabled={!editable}
                      onChange={(e) => {
                        onItemChange(v.gs_item_id, 'invoice_date', e.target.value);
                      }}
                    />
                  </div>
                  <div
                    className="text-sm sm:col-span-2 sm:text-right"
                    data-testid={`ac-item-total-${String(v.line_no)}`}
                  >
                    {rupees(t)}
                  </div>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}
      {entry.requires_challan ? (
        <fieldset className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <legend className="mb-1 text-sm font-semibold">Delivery Challan (goods to ship)</legend>
          {field('challan_no', 'Challan No.', 'text')}
          {field('challan_date', 'Challan Date', 'date')}
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-ink-600">Challan Value (calculated)</span>
            <p
              className="m-0 flex h-11 items-center font-mono font-semibold"
              data-testid="ac-challan-value"
            >
              {rupees(totals.challan)}
            </p>
          </div>
        </fieldset>
      ) : null}
      {entry.entered_at ? (
        <p className="m-0 mt-2 text-xs text-foreground-muted">
          Last entered {formatDateTime(entry.entered_at)}
          {entry.entered_by_name ? ` · ${entry.entered_by_name}` : ''}
        </p>
      ) : null}
    </article>
  );
}

/** DEC-71 / DEC-75: the action sheet of a store-flow goods slip — every item with its action and
 * the quantity to act on, plus totals per action (read-only). */
function ReadOnlyLines({ lines }: { lines: AcEntryLine[] }) {
  if (lines.length === 0) return null;
  const totals = new Map<string, { label: string; qty: number }>();
  for (const l of lines) {
    const t = totals.get(l.action_label) ?? { label: l.action_label, qty: 0 };
    t.qty += l.qty;
    totals.set(l.action_label, t);
  }
  const pcs = lines.reduce((s, l) => s + l.qty, 0);
  return (
    <section
      className="mt-4 overflow-hidden rounded-2xl border border-border bg-surface shadow-sm"
      aria-label="Action sheet"
      data-testid="action-sheet"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-gradient-to-r from-brand-50 to-surface px-4 py-3">
        <h2 className="m-0 text-sm font-semibold text-ink-900">Action sheet</h2>
        <span className="text-xs font-medium text-foreground-muted">
          {lines.length} line(s) · {pcs} pcs
        </span>
      </div>
      <div className="flex flex-wrap gap-2 px-4 pt-3">
        {[...totals.values()].map((t) => (
          <span
            key={t.label}
            className="inline-flex items-center gap-2 rounded-full border border-border bg-ink-50 px-3 py-1 text-xs font-semibold text-ink-700"
          >
            {t.label}
            <span className="rounded-full bg-brand-600 px-2 py-0.5 font-mono text-[11px] text-primary-foreground">
              {t.qty}
            </span>
          </span>
        ))}
      </div>
      <div className="hidden px-4 pb-4 pt-3 md:block">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-foreground-muted">
              <th className="border-b border-border py-2 pr-3 font-semibold">#</th>
              <th className="border-b border-border py-2 pr-3 font-semibold">Item</th>
              <th className="border-b border-border py-2 pr-3 font-semibold">Condition</th>
              <th className="border-b border-border py-2 pr-3 font-semibold">Action</th>
              <th className="border-b border-border py-2 text-right font-semibold">Qty</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="hover:bg-ink-50">
                <td className="border-b border-border py-2 pr-3 text-foreground-muted">
                  {l.line_no}
                </td>
                <td className="border-b border-border py-2 pr-3">
                  <span className="font-medium text-ink-900">{l.product_name}</span>
                  {l.product_code ? (
                    <span className="block font-mono text-xs text-foreground-muted">
                      {l.product_code}
                    </span>
                  ) : null}
                </td>
                <td className="border-b border-border py-2 pr-3 text-ink-600">
                  {l.condition_label ?? '—'}
                </td>
                <td className="border-b border-border py-2 pr-3 font-medium text-ink-800">
                  {l.action_label}
                </td>
                <td className="border-b border-border py-2 text-right font-mono font-semibold">
                  {l.qty}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-4 md:hidden">
        {lines.map((l) => (
          <li
            key={l.id}
            className="flex items-start justify-between gap-3 rounded-xl border border-border bg-surface p-3 text-sm"
          >
            <div className="min-w-0">
              <p className="m-0 font-medium break-words">
                #{l.line_no} {l.product_name}
              </p>
              <p className="m-0 text-xs text-foreground-muted">
                {l.product_code ? `${l.product_code} · ` : ''}
                {l.condition_label ? `${l.condition_label} · ` : ''}
                <span className="font-semibold text-ink-700">{l.action_label}</span>
              </p>
            </div>
            <span className="shrink-0 font-mono font-semibold">{l.qty} pcs</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
