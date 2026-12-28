/**
 * DEC-92 (user spec 2026-12-18): "Department Work" for the Technician / Production users. Goods an
 * Intermediate Store issued to the user's department, per Department Issue Note: acknowledge the
 * goods, do the work, then report what came out in return heads + qty (a line may come back in
 * fewer or more heads than it was sent; what is not reported stays at the department). The store
 * then confirms the report as its receipt. Loading / empty / error (retry + request id) / success
 * states; 360 px friendly.
 *
 * DEC-99 (user request 2026-12-25): for Digital Thermometers the Technician counts every line
 * before acknowledging (each count must equal the pieces sent) and works the Visually Ok lines
 * with a step-by-step check sheet (On-Off, screen test / battery, repairs); those lines are
 * reported from the sheet (sellable / not repaired), the others by hand as before.
 *
 * DEC-100: a count that does not match is sent to the store, which corrects the note or says the
 * counts stand; until then the goods cannot be acknowledged.
 *
 * DEC-101 (management change request 2026-12-28): the check sheet is replaced by the work sheet
 * (Inspection -> Repair -> Cleaning & Packaging, every stage counted and saved on its own); the
 * line is reported from it: packed pieces = Repaired Packed, Non-Repairable = Not Repaired ledger.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ClipboardCheck, ClipboardList, PackageCheck, RefreshCw, Wrench } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  QtyStepper,
} from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { departmentRoutingApi } from '@/features/department-routing/api';
import { DepartmentReceiveModal } from '@/features/department-routing/DepartmentReceiveModal';
import type {
  DepartmentRoutingLineOut,
  DepartmentWorkItem,
} from '@/features/department-routing/types';

import { WorkSheetModal } from './WorkSheetModal';

/** DEC-99 / DEC-101: lines still worked with the work sheet (open pieces). */
function sheetLines(w: DepartmentWorkItem): Set<string> {
  return new Set(w.check_sheet_line_ids ?? []);
}

/** DEC-99: the count mismatch / missing lines the server names in error details. */
function detailLines(err: ApiError): string[] {
  const d = err.details as { lines?: unknown } | null | undefined;
  return Array.isArray(d?.lines) ? d.lines.map(String) : [];
}

export function DepartmentWorkPage(): React.ReactElement {
  const fetcher = useCallback(() => departmentRoutingApi.departmentWork(), []);
  const query = useApiQuery<DepartmentWorkItem[]>(fetcher);
  const [acking, setAcking] = useState<DepartmentWorkItem | null>(null);
  const [ackBusy, setAckBusy] = useState(false);
  const [ackError, setAckError] = useState<ApiError | null>(null);
  const [reporting, setReporting] = useState<DepartmentWorkItem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const ackKey = useRef<string>(newIdempotencyKey());
  // DEC-99: counted receipt, check sheet, report of only sheet lines.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [sheet, setSheet] = useState<{
    w: DepartmentWorkItem;
    line: DepartmentRoutingLineOut;
  } | null>(null);
  const [sheetReport, setSheetReport] = useState<DepartmentWorkItem | null>(null);
  const [sheetReportBusy, setSheetReportBusy] = useState(false);
  const [sheetReportError, setSheetReportError] = useState<ApiError | null>(null);
  const reportKey = useRef<string>(newIdempotencyKey());
  // DEC-100: sending a count difference to the store.
  const [disputeBusy, setDisputeBusy] = useState(false);
  const disputeKey = useRef<string>(newIdempotencyKey());

  const sendDifference = async () => {
    if (!acking) return;
    setDisputeBusy(true);
    setAckError(null);
    try {
      await departmentRoutingApi.reportCountDispute(
        acking.routing.id,
        acking.routing.lines.map((l) => ({
          routing_line_id: l.id,
          counted_qty: counts[l.id] ?? 0,
        })),
        disputeKey.current,
      );
      disputeKey.current = newIdempotencyKey();
      setDone(
        `${acking.routing.routing_no}: the difference was sent to ${acking.store_name ?? 'the store'}. Count again when it answers.`,
      );
      setAcking(null);
      query.reload();
    } catch (err) {
      setAckError(toApiError(err));
    } finally {
      setDisputeBusy(false);
    }
  };

  const startReport = (w: DepartmentWorkItem) => {
    const onSheet = sheetLines(w);
    const handLines = w.routing.lines.filter((l) => l.qty_pending > 0 && !onSheet.has(l.id));
    if (onSheet.size > 0 && handLines.length === 0) {
      setSheetReportError(null);
      setSheetReport(w);
    } else {
      setReporting(w);
    }
  };

  const sendSheetReport = async () => {
    if (!sheetReport) return;
    setSheetReportBusy(true);
    setSheetReportError(null);
    try {
      await departmentRoutingApi.reportWork(
        sheetReport.routing.id,
        { lines: [] },
        reportKey.current,
      );
      reportKey.current = newIdempotencyKey();
      setDone(
        `${sheetReport.routing.routing_no}: report sent from the work sheet. The store confirms it as its receipt.`,
      );
      setSheetReport(null);
      query.reload();
    } catch (err) {
      setSheetReportError(toApiError(err));
    } finally {
      setSheetReportBusy(false);
    }
  };

  const acknowledge = async () => {
    if (!acking) return;
    setAckBusy(true);
    setAckError(null);
    try {
      await departmentRoutingApi.acknowledgeWork(
        acking.routing.id,
        ackKey.current,
        acking.count_required
          ? acking.routing.lines.map((l) => ({
              routing_line_id: l.id,
              counted_qty: counts[l.id] ?? 0,
            }))
          : undefined,
      );
      ackKey.current = newIdempotencyKey();
      setDone(`${acking.routing.routing_no} acknowledged. Report the work when it is done.`);
      setAcking(null);
      query.reload();
    } catch (err) {
      setAckError(toApiError(err));
    } finally {
      setAckBusy(false);
    }
  };

  const header = (
    <PageHeader
      title="Department Work"
      icon={<Wrench size={20} aria-hidden="true" />}
      subtitle="Goods issued to your department: acknowledge them, then report what came out of the work."
      actions={
        <Button
          type="button"
          variant="outline"
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          onClick={query.reload}
        >
          Refresh
        </Button>
      }
    />
  );

  if (query.error) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        {header}
        <ErrorState
          title="Department work could not be loaded"
          error={query.error}
          onRetry={query.reload}
        />
      </div>
    );
  }
  if (query.loading || !query.data) return <LoadingState label="Loading department work…" />;
  const items = query.data;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 pb-24" data-testid="department-work">
      {header}
      {done ? (
        <Callout tone="success" role="status" data-testid="department-work-done">
          {done}
        </Callout>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          title="Nothing waiting for your department"
          hint="Goods appear here when an Intermediate Store issues them to your department."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((w) => (
            <li key={w.routing.id} data-testid="department-work-item">
              <Card as="div" className="space-y-3 p-3 sm:p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-ink-900">
                    {w.routing.routing_no}
                  </span>
                  <Badge variant="info">{w.routing.department_label}</Badge>
                  {w.open_count_dispute ? (
                    <Badge variant="danger" data-testid="count-dispute-open">
                      Count difference · waiting for the store
                    </Badge>
                  ) : w.open_report ? (
                    <Badge variant="success">Report sent · waiting for the store</Badge>
                  ) : w.dept_acknowledged_at ? (
                    <Badge variant="neutral">In work</Badge>
                  ) : (
                    <Badge variant="warning">To acknowledge</Badge>
                  )}
                </div>
                <p className="m-0 break-words text-sm text-ink-700">
                  {w.gs_no}
                  {w.party_name ? ` · ${w.party_name}` : ''}
                  {w.store_name ? ` · from ${w.store_name}` : ''}
                </p>
                <ul className="m-0 list-none space-y-1 p-0 text-xs text-ink-700">
                  {w.routing.lines.map((l) => (
                    <li key={l.id} className="break-words">
                      #{l.line_no} {l.item_name}
                      {l.source_bucket_label ? ` · ${l.source_bucket_label}` : ''}
                      {l.sub_reason_label ? (
                        <b className="text-ink-900"> · {l.sub_reason_label}</b>
                      ) : null}{' '}
                      · sent {l.qty_sent} · back {l.qty_received} ·{' '}
                      <span className="font-semibold">outstanding {l.qty_pending}</span>
                      {sheetLines(w).has(l.id) ? (
                        <WorkSheetLine
                          w={w}
                          line={l}
                          onOpen={() => {
                            setSheet({ w, line: l });
                          }}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
                {!w.dept_acknowledged_at &&
                !w.open_count_dispute &&
                w.last_count_dispute &&
                w.last_count_dispute.status !== 'OPEN' ? (
                  <Callout tone="info" data-testid="count-dispute-resolved">
                    {w.last_count_dispute.status === 'CORRECTED'
                      ? 'The store corrected the note. Count the pieces again.'
                      : 'The store says the counts stand. Count the pieces again.'}
                    {w.last_count_dispute.resolution_note
                      ? ` Store: ${w.last_count_dispute.resolution_note}`
                      : ''}
                  </Callout>
                ) : null}
                {w.dept_acknowledged_at ? (
                  <p className="m-0 text-xs text-foreground-muted">
                    Acknowledged {formatDateTime(w.dept_acknowledged_at)}
                    {w.dept_acknowledged_by_name ? ` by ${w.dept_acknowledged_by_name}` : ''}
                  </p>
                ) : null}
                {w.open_report ? (
                  <p className="m-0 break-words text-xs text-ink-700">
                    Reported:{' '}
                    {w.open_report.lines
                      .map((l) => `${l.item_name} – ${l.outcome_label} ${String(l.quantity)}`)
                      .join(' · ')}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {w.can_acknowledge ? (
                    <Button
                      type="button"
                      leftIcon={<PackageCheck size={16} aria-hidden="true" />}
                      onClick={() => {
                        setAckError(null);
                        setCounts({});
                        setAcking(w);
                      }}
                    >
                      Acknowledge goods
                    </Button>
                  ) : null}
                  {w.can_report ? (
                    <Button
                      type="button"
                      leftIcon={<ClipboardCheck size={16} aria-hidden="true" />}
                      onClick={() => {
                        startReport(w);
                      }}
                    >
                      Report completion
                    </Button>
                  ) : null}
                  {!w.can_report && w.can_fill_check_sheet ? (
                    <p className="m-0 self-center text-xs text-foreground-muted">
                      Finish the work sheet (inspection, repair, cleaning & packaging) of every
                      Visually Ok line to report.
                    </p>
                  ) : null}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        isOpen={acking !== null}
        onClose={() => {
          setAcking(null);
        }}
        onConfirm={acknowledge}
        isLoading={ackBusy}
        title={`Acknowledge ${acking?.routing.routing_no ?? ''}?`}
        confirmLabel="Acknowledge"
        confirmDisabled={
          acking?.count_required === true &&
          acking.routing.lines.some((l) => counts[l.id] === undefined)
        }
        description={
          acking ? (
            <span>
              You received {acking.routing.lines.reduce((s, l) => s + l.qty_pending, 0)} pc(s) from{' '}
              {acking.store_name ?? 'the store'} for {acking.routing.department_label}.
            </span>
          ) : undefined
        }
      >
        {acking?.count_required ? (
          <div className="space-y-3" data-testid="ack-counts">
            <p className="m-0 text-sm text-ink-700">
              Count the pieces of each category. You can receive only when every count matches what
              the store sent.
            </p>
            {acking.routing.lines.map((l) => (
              <div key={l.id} className="min-w-0">
                <p className="form-label m-0 mb-1 break-words" aria-hidden="true">
                  #{l.line_no} {l.item_name}
                  {l.source_bucket_label ? ` · ${l.source_bucket_label}` : ''} (sent {l.qty_pending}
                  )
                </p>
                <QtyStepper
                  label={`Counted, item ${String(l.line_no)}${
                    l.source_bucket_label ? ` ${l.source_bucket_label}` : ''
                  }`}
                  value={counts[l.id] ?? 0}
                  max={9999}
                  onChange={(n) => {
                    setCounts((m) => ({ ...m, [l.id]: n }));
                  }}
                />
                {counts[l.id] !== undefined && counts[l.id] !== l.qty_pending ? (
                  <p className="form-control__error m-0 mt-1">
                    Does not match: {l.qty_pending} sent.
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {acking?.count_required &&
        acking.routing.lines.every((l) => counts[l.id] !== undefined) &&
        acking.routing.lines.some((l) => counts[l.id] !== l.qty_pending) ? (
          <Callout tone="warning" className="mt-3" data-testid="count-difference">
            <span className="block">
              The count does not match. Do not receive: send the difference to the store.
            </span>
            <Button
              type="button"
              variant="outline"
              className="mt-2"
              isLoading={disputeBusy}
              onClick={() => {
                void sendDifference();
              }}
            >
              Send the difference to the store
            </Button>
          </Callout>
        ) : null}
        {ackError ? (
          <>
            <ErrorState error={ackError} title="Not acknowledged" />
            {detailLines(ackError).length > 0 ? (
              <ul className="m-0 mt-2 list-disc pl-5 text-sm text-danger">
                {detailLines(ackError).map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </ConfirmDialog>

      {sheet ? (
        <WorkSheetModal
          routingId={sheet.w.routing.id}
          line={sheet.line}
          existing={
            (sheet.w.work_sheets ?? []).find((c) => c.routing_line_id === sheet.line.id) ?? null
          }
          legacy={
            (sheet.w.check_sheets ?? []).find((c) => c.routing_line_id === sheet.line.id) ?? null
          }
          onClose={() => {
            setSheet(null);
            query.reload();
          }}
          onSaved={() => {
            setDone(`Work sheet of #${String(sheet.line.line_no)} ${sheet.line.item_name} saved.`);
          }}
        />
      ) : null}

      <ConfirmDialog
        isOpen={sheetReport !== null}
        onClose={() => {
          setSheetReport(null);
        }}
        onConfirm={sendSheetReport}
        isLoading={sheetReportBusy}
        title={`Report ${sheetReport?.routing.routing_no ?? ''}?`}
        confirmLabel="Send report"
        description={
          sheetReport ? (
            <span>
              The report is the work sheet: {sheetSummary(sheetReport).join(' · ')}. The store
              confirms it as its receipt.
            </span>
          ) : undefined
        }
      >
        {sheetReportError ? <ErrorState error={sheetReportError} title="Report not sent" /> : null}
      </ConfirmDialog>

      {reporting ? (
        <DepartmentReceiveModal
          routing={{
            ...reporting.routing,
            lines: reporting.routing.lines.filter((l) => !sheetLines(reporting).has(l.id)),
          }}
          title="Report completion"
          submitLabel="Send report"
          submit={(payload, key) =>
            departmentRoutingApi.reportWork(
              reporting.routing.id,
              { lines: payload.lines, ...(payload.remarks ? { remarks: payload.remarks } : {}) },
              key,
            )
          }
          onClose={() => {
            setReporting(null);
          }}
          onSuccess={() => {
            setDone(
              `${reporting.routing.routing_no}: report sent. The store confirms it as its receipt.`,
            );
            setReporting(null);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** DEC-101: what each work-sheet line reports (a DEC-99 check sheet when no work sheet). */
function sheetSummary(w: DepartmentWorkItem): string[] {
  const onSheet = sheetLines(w);
  return w.routing.lines
    .filter((l) => onSheet.has(l.id) && l.qty_pending > 0)
    .map((l) => {
      const ws = (w.work_sheets ?? []).find((x) => x.routing_line_id === l.id);
      const old = (w.check_sheets ?? []).find((x) => x.routing_line_id === l.id);
      const [ready, nr] = ws
        ? [ws.packed_qty ?? 0, ws.non_repairable_qty ?? 0]
        : [old?.sellable_qty ?? 0, old?.not_repaired_qty ?? 0];
      return `#${String(l.line_no)} ${String(ready)} packed, ${String(nr)} non-repairable`;
    });
}

const STAGE_TEXT: Record<string, string> = {
  INSPECTED: 'Inspected · repair next',
  REPAIRED: 'Repaired · cleaning & packaging next',
};

/** DEC-101: a work-sheet line: its stage / result, or the button to start / continue it. */
function WorkSheetLine({
  w,
  line,
  onOpen,
}: {
  w: DepartmentWorkItem;
  line: DepartmentRoutingLineOut;
  onOpen: () => void;
}): React.ReactElement {
  const ws = (w.work_sheets ?? []).find((c) => c.routing_line_id === line.id);
  const old = (w.check_sheets ?? []).find((c) => c.routing_line_id === line.id);
  let badge: React.ReactNode;
  if (ws?.stage === 'PACKED') {
    badge = (
      <Badge variant="success" data-testid="work-sheet-done">
        Work sheet done: {ws.packed_qty ?? 0} packed · {ws.non_repairable_qty ?? 0} non-repairable
      </Badge>
    );
  } else if (ws) {
    badge = (
      <Badge variant="info" data-testid="work-sheet-stage">
        {STAGE_TEXT[ws.stage] ?? ws.stage}
      </Badge>
    );
  } else if (old) {
    badge = (
      <Badge variant="success" data-testid="check-sheet-done">
        Check sheet: {old.sellable_qty} sellable · {old.not_repaired_qty} not repaired
      </Badge>
    );
  } else {
    badge = <Badge variant="warning">Work sheet: inspection to do</Badge>;
  }
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      {badge}
      {w.can_fill_check_sheet ? (
        <Button
          type="button"
          size="md"
          variant={ws?.stage === 'PACKED' || (!ws && old) ? 'outline' : 'primary'}
          leftIcon={<ClipboardList size={14} aria-hidden="true" />}
          onClick={onOpen}
        >
          {ws?.stage === 'PACKED'
            ? 'View work sheet'
            : ws
              ? 'Continue work sheet'
              : 'Start inspection'}
        </Button>
      ) : null}
    </span>
  );
}
