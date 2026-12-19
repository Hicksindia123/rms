/**
 * DEC-92 P6 (user spec 2026-12-18, step 10): Accounts Action Sheet of the offline returns. Per
 * goods slip and item: Received Qty | Sending New Qty | Issuing CN Qty | Sending Repaired Qty, from
 * the current decisions. Column headings come from the API (setting accounts.action_sheet_columns);
 * "other" = received pieces in no column, so each row adds up. Read-only.
 *
 * Two modes: a list over a gate-entry date range (+ search, CSV download) and one goods slip
 * (`gsId`). Loading / empty / error (retry + request id) states; 360 px friendly (cards with a
 * figure grid, no wide table).
 */
import React, { useCallback, useState } from 'react';
import { ArrowLeft, Download, FileSpreadsheet, RefreshCw } from 'lucide-react';

import { Badge, Button, Card, EmptyState, ErrorState, Input, LoadingState } from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate } from '@/features/goods-slips/format';
import { toApiError, type ApiError } from '@/lib/api/client';

import { type ActionSheet, type SheetFilters, type SheetGs, acActionSheetApi } from './api';

interface Props {
  /** One goods slip's sheet; omitted = the list over a date range. */
  gsId?: string;
  canExport: boolean;
  onOpenGs: (gsId: string) => void;
  onOpenSheet: (gsId: string) => void;
  onBack: () => void;
}

function Figure({
  label,
  value,
  testId,
}: {
  label: string;
  value: number;
  testId?: string;
}): React.ReactElement {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[11px] leading-tight text-foreground-muted">{label}</dt>
      <dd className="m-0 text-sm font-semibold tabular-nums text-ink-900">{value}</dd>
    </div>
  );
}

function Figures({
  sheet,
  received,
  columnQty,
  other,
}: {
  sheet: ActionSheet;
  received: number;
  columnQty: Record<string, number>;
  other: number;
}): React.ReactElement {
  return (
    <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <Figure label={sheet.received_label} value={received} testId="sheet-received" />
      {sheet.columns.map((c) => (
        <Figure
          key={c.key}
          label={c.label}
          value={columnQty[c.key] ?? 0}
          testId={`sheet-${c.key}`}
        />
      ))}
      <Figure label={sheet.other_label} value={other} testId="sheet-other" />
    </dl>
  );
}

function GsCard({
  sheet,
  gs,
  onOpenGs,
  onOpenSheet,
}: {
  sheet: ActionSheet;
  gs: SheetGs;
  onOpenGs: (gsId: string) => void;
  onOpenSheet?: (gsId: string) => void;
}): React.ReactElement {
  return (
    <Card as="section" className="space-y-3 p-3" data-testid="sheet-gs" aria-label={gs.gs_no}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <button
            type="button"
            className="inline-flex min-h-[44px] items-center break-all border-0 bg-transparent p-0 font-mono text-sm font-semibold text-brand-700 underline-offset-2 hover:underline"
            onClick={() => {
              onOpenGs(gs.gs_id);
            }}
          >
            {gs.gs_no}
          </button>
          <p className="m-0 break-words text-xs text-foreground-muted">
            {formatDate(gs.gs_date)}
            {gs.party_name ? ` · ${gs.party_name}` : ''}
            {gs.replacement_slip_no ? ` · Replacement Slip ${gs.replacement_slip_no}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {gs.accounts_completed ? <Badge variant="success">Accounts done</Badge> : null}
          {onOpenSheet ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-[44px]"
              onClick={() => {
                onOpenSheet(gs.gs_id);
              }}
            >
              Open
            </Button>
          ) : null}
        </div>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {gs.items.map((it) => (
          <li
            key={it.gs_item_id}
            className="space-y-1 rounded-lg border border-border p-2"
            data-testid="sheet-item"
          >
            <p className="m-0 break-words text-xs font-semibold text-ink-900">
              #{it.line_no} {it.product_name}
              {it.product_code ? (
                <span className="font-mono font-normal text-foreground-muted">
                  {' '}
                  · {it.product_code}
                </span>
              ) : null}
              {it.store_name ? (
                <span className="font-normal text-foreground-muted"> · {it.store_name}</span>
              ) : null}
            </p>
            <Figures
              sheet={sheet}
              received={it.received_qty}
              columnQty={it.column_qty}
              other={it.other_qty}
            />
          </li>
        ))}
      </ul>
      {gs.items.length > 1 ? (
        <div className="rounded-lg bg-sunken p-2" data-testid="sheet-total">
          <p className="m-0 mb-1 text-xs font-semibold text-ink-900">Total</p>
          <Figures
            sheet={sheet}
            received={gs.received_total}
            columnQty={gs.column_totals}
            other={gs.other_total}
          />
        </div>
      ) : null}
    </Card>
  );
}

export function AcActionSheetPage({
  gsId,
  canExport,
  onOpenGs,
  onOpenSheet,
  onBack,
}: Props): React.ReactElement {
  const [draft, setDraft] = useState<SheetFilters>({});
  const [filters, setFilters] = useState<SheetFilters>({});
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<ApiError | null>(null);

  const fetcher = useCallback(
    () => (gsId ? acActionSheetApi.gs(gsId) : acActionSheetApi.list(filters)),
    [gsId, filters],
  );
  const query = useApiQuery<ActionSheet>(fetcher);

  /** The filters with the dates the sheet shows (the API defaults them when not chosen). */
  const shownFilters = (f: SheetFilters): SheetFilters => {
    const out: SheetFilters = { ...f };
    if (!out.date_from && query.data?.date_from) out.date_from = query.data.date_from;
    if (!out.date_to && query.data?.date_to) out.date_to = query.data.date_to;
    if (out.q !== undefined) out.q = out.q.trim();
    return out;
  };

  const exportCsv = () => {
    setExporting(true);
    setExportError(null);
    acActionSheetApi
      .exportCsv(shownFilters(filters))
      .catch((err: unknown) => {
        setExportError(toApiError(err));
      })
      .finally(() => {
        setExporting(false);
      });
  };

  const header = (
    <PageHeader
      title="Accounts Action Sheet"
      icon={<FileSpreadsheet size={20} aria-hidden="true" />}
      subtitle="Offline returns per goods slip and item: received, sending new, issuing CN, sending repaired."
      actions={
        <div className="flex flex-wrap gap-2">
          {gsId ? (
            <Button
              type="button"
              variant="outline"
              leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
              onClick={onBack}
            >
              Back
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={query.reload}
          >
            Refresh
          </Button>
        </div>
      }
    />
  );

  const filterBar = gsId ? null : (
    <form
      className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-3 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end"
      aria-label="Filters"
      onSubmit={(e) => {
        e.preventDefault();
        setFilters(shownFilters(draft));
      }}
    >
      <div className="min-w-0">
        <label htmlFor="sheet-from" className="mb-1 block text-xs font-medium text-ink-700">
          From (gate entry)
        </label>
        <Input
          id="sheet-from"
          type="date"
          value={draft.date_from ?? query.data?.date_from ?? ''}
          onChange={(e) => {
            setDraft((d) => ({ ...d, date_from: e.target.value }));
          }}
        />
      </div>
      <div className="min-w-0">
        <label htmlFor="sheet-to" className="mb-1 block text-xs font-medium text-ink-700">
          To
        </label>
        <Input
          id="sheet-to"
          type="date"
          value={draft.date_to ?? query.data?.date_to ?? ''}
          onChange={(e) => {
            setDraft((d) => ({ ...d, date_to: e.target.value }));
          }}
        />
      </div>
      <div className="min-w-0">
        <label htmlFor="sheet-q" className="mb-1 block text-xs font-medium text-ink-700">
          GS no. or party
        </label>
        <Input
          id="sheet-q"
          type="search"
          maxLength={100}
          value={draft.q ?? ''}
          onChange={(e) => {
            setDraft((d) => ({ ...d, q: e.target.value }));
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" className="min-h-[44px]">
          Show
        </Button>
        {canExport ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<Download size={16} aria-hidden="true" />}
            disabled={exporting || !query.data || query.data.goods_slips.length === 0}
            onClick={exportCsv}
          >
            {exporting ? 'Downloading…' : 'CSV'}
          </Button>
        ) : null}
      </div>
    </form>
  );

  let body: React.ReactNode;
  if (query.error) {
    body = (
      <ErrorState
        title="The Accounts Action Sheet could not be loaded"
        error={query.error}
        onRetry={query.reload}
      />
    );
  } else if (query.loading || !query.data) {
    body = <LoadingState label="Loading the Accounts Action Sheet…" />;
  } else if (query.data.goods_slips.length === 0) {
    body = (
      <EmptyState
        title="No goods slips"
        hint="No categorised offline goods slip has a gate entry date in this range."
      />
    );
  } else {
    const sheet = query.data;
    body = (
      <div className="flex flex-col gap-3">
        {gsId ? null : (
          <p className="m-0 text-xs text-foreground-muted" role="status">
            {sheet.goods_slips.length} goods slip(s), {formatDate(sheet.date_from)} –{' '}
            {formatDate(sheet.date_to)}
          </p>
        )}
        {sheet.goods_slips.map((gs) => (
          <GsCard
            key={gs.gs_id}
            sheet={sheet}
            gs={gs}
            onOpenGs={onOpenGs}
            {...(gsId ? {} : { onOpenSheet })}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 pb-24" data-testid="ac-action-sheet">
      {header}
      {filterBar}
      {exportError ? (
        <ErrorState
          title="The CSV could not be downloaded"
          error={exportError}
          onRetry={exportCsv}
        />
      ) : null}
      {body}
    </div>
  );
}
