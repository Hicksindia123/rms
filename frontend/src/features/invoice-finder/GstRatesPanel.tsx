/**
 * DEC-93 GST: the GST % of every product per GST period. The rate learned from the Bill Amounts
 * is shown; Accounts (invoice_finder.edit) enter a rate the data cannot show, or override one.
 * An empty box = no manual rate (the learned one applies). Saved in one command (Idempotency-Key).
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Percent, Save } from 'lucide-react';

import {
  Button,
  Callout,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate } from '@/features/goods-slips/format';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import { invoiceFinderApi, type GstPeriod, type GstRateRow, type GstRates } from './api';

const PCT = /^\d{0,3}(\.\d{0,2})?$/;
const rowKey = (r: { product_key: string; period_start: string | null }) =>
  `${r.product_key}|${r.period_start ?? ''}`;

function periodLabel(p: GstPeriod): string {
  if (p.start === null) return p.next_start ? `Before ${formatDate(p.next_start)}` : 'All dates';
  return `From ${formatDate(p.start)}`;
}

export function GstRatesPanel({
  canEdit,
  onSaved,
}: {
  canEdit: boolean;
  onSaved: () => void;
}): React.ReactElement {
  const fetcher = useCallback(() => invoiceFinderApi.gstRates(), []);
  const query = useApiQuery<GstRates>(fetcher);
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const periods = useMemo(() => {
    const m = new Map<string, GstPeriod>();
    for (const p of query.data?.periods ?? []) m.set(p.start ?? '', p);
    return m;
  }, [query.data]);

  const rows = useMemo(() => {
    const q = search.replace(/\s+/g, ' ').trim().toUpperCase();
    return (query.data?.rates ?? []).filter((r) => {
      if (q && !r.product_key.includes(q)) return false;
      if (onlyMissing && (r.learned_pct !== null || r.manual_pct !== null) && !(rowKey(r) in edits))
        return false;
      return true;
    });
  }, [query.data, search, onlyMissing, edits]);

  const missing = (query.data?.rates ?? []).filter(
    (r) => r.learned_pct === null && r.manual_pct === null,
  ).length;
  const changed = Object.keys(edits).length;

  const save = () => {
    const data = query.data;
    if (!data) return;
    const byKey = new Map(data.rates.map((r) => [rowKey(r), r]));
    const rates = Object.entries(edits).flatMap(([k, v]) => {
      const r = byKey.get(k);
      return r ? [{ product_key: r.product_key, period_start: r.period_start, gst_pct: v }] : [];
    });
    setSaving(true);
    setError(null);
    setSaved(null);
    invoiceFinderApi
      .saveGstRates(rates, newIdempotencyKey())
      .then((res) => {
        query.setData(res);
        setEdits({});
        setSaved(`Saved ${String(rates.length)} GST rate${rates.length === 1 ? '' : 's'}.`);
        onSaved();
      })
      .catch((err: unknown) => {
        setError(toApiError(err));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  let body: React.ReactNode;
  if (query.error) {
    body = (
      <ErrorState
        title="The GST rates could not be loaded"
        error={query.error}
        onRetry={query.reload}
      />
    );
  } else if (query.loading || !query.data) {
    body = <LoadingState label="Loading the GST rates…" />;
  } else {
    body = (
      <div className="space-y-3">
        <p className="m-0 text-xs text-ink-700">
          The sheet has no GST column. The GST % below is learned from the invoices whose Bill
          Amount includes tax, per product and per GST period. {missing} product / period
          {missing === 1 ? ' has' : 's have'} no GST % yet.
          {canEdit
            ? ' Enter a GST % to fill a gap or to override a learned rate; leave the box empty to use the learned rate.'
            : ''}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="min-w-0">
            <label htmlFor="gst-search" className="mb-1 block text-xs font-medium text-ink-700">
              Product
            </label>
            <Input
              id="gst-search"
              type="search"
              maxLength={100}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
          </div>
          <Checkbox
            label="Only without a GST %"
            checked={onlyMissing}
            onChange={(e) => {
              setOnlyMissing(e.target.checked);
            }}
          />
        </div>
        {rows.length === 0 ? (
          <EmptyState
            title={onlyMissing ? 'Every product has a GST %' : 'No product matches'}
            hint={
              onlyMissing
                ? 'Untick "Only without a GST %" to see all of them.'
                : 'Change the search.'
            }
          />
        ) : (
          <ul
            className="m-0 flex max-h-[28rem] list-none flex-col gap-2 overflow-y-auto p-0"
            aria-label="GST rates"
          >
            {rows.map((r: GstRateRow) => {
              const k = rowKey(r);
              const period = periods.get(r.period_start ?? '');
              const value = edits[k] ?? r.manual_pct ?? '';
              return (
                <li
                  key={k}
                  className={cn(
                    'grid grid-cols-[1fr_auto] items-center gap-2 rounded-lg border p-2',
                    k in edits ? 'border-brand-400 bg-brand-50/60' : 'border-border',
                  )}
                  data-testid="gst-row"
                >
                  <div className="min-w-0 text-xs text-foreground-muted">
                    <p className="m-0 break-words text-sm font-medium text-ink-900">
                      {r.product_name}
                    </p>
                    <p className="m-0">
                      {period ? periodLabel(period) : r.period_start} · {r.line_count} line
                      {r.line_count === 1 ? '' : 's'} ·{' '}
                      {r.learned_pct !== null ? (
                        <>learned {r.learned_pct}%</>
                      ) : (
                        <span className="text-warning-fg">not in the data</span>
                      )}
                      {r.manual_pct !== null
                        ? ` · set to ${r.manual_pct}%${r.manual_updated_by_name ? ` by ${r.manual_updated_by_name}` : ''}`
                        : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Input
                      aria-label={`GST % for ${r.product_name}, ${period ? periodLabel(period) : ''}`}
                      inputMode="decimal"
                      className="min-h-[44px] w-20 text-right tabular-nums"
                      placeholder={r.learned_pct ?? '—'}
                      disabled={!canEdit}
                      value={value}
                      onChange={(e) => {
                        const v = e.target.value.trim();
                        if (!PCT.test(v) || Number(v) > 100) return;
                        setEdits((all) => {
                          if (v === (r.manual_pct ?? '')) {
                            return Object.fromEntries(Object.entries(all).filter(([x]) => x !== k));
                          }
                          return { ...all, [k]: v };
                        });
                      }}
                    />
                    <span className="text-sm text-ink-700">%</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {saved ? (
          <Callout tone="success" role="status">
            {saved}
          </Callout>
        ) : null}
        {error ? <ErrorState title="The GST rates could not be saved" error={error} /> : null}
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              className="min-h-[44px]"
              leftIcon={<Save size={16} aria-hidden="true" />}
              disabled={changed === 0 || saving}
              onClick={save}
            >
              {saving ? 'Saving…' : `Save ${String(changed)} change${changed === 1 ? '' : 's'}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={changed === 0 || saving}
              onClick={() => {
                setEdits({});
              }}
            >
              Discard changes
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <details className="rounded-card border border-border bg-surface p-3" data-testid="gst-panel">
      <summary className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-ink-900">
        <Percent size={16} aria-hidden="true" />
        GST % per product
      </summary>
      <div className="mt-2">{body}</div>
    </details>
  );
}
