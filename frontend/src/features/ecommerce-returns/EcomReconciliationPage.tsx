/**
 * DEC-121: Received, Credit Note and Main Store quantities of the online returns, date by date.
 * A Credit Note never counts as goods in the store; the difference is an audited adjustment.
 */
import React, { useCallback, useState } from 'react';
import { ArrowLeft, Download, RefreshCw, Scale } from 'lucide-react';

import { DataView, PageHeader, type DataViewColumn } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PromptDialog,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import {
  NARROW_TABLE,
  onlineApi,
  type Adjustment,
  type Figures,
  type Recon,
  type ReconDay,
  type ReconDetail,
} from './online';
import { Section } from './onlineParts';
import { useCommand } from './useCommand';
import { counted } from './quality';

const signed = (n: number) => (n > 0 ? `+${String(n)}` : String(n));
const nameOf = (x: { product_code: string | null; product_name: string }) =>
  x.product_code ? `${x.product_name} (${x.product_code})` : x.product_name;

/** DEC-124: why a product has goods in the store without a return of its own. */
const Found: React.FC<{ n: number }> = ({ n }) =>
  n > 0 ? (
    <span className="block text-xs text-foreground-muted">
      {counted(n, 'piece')} received instead of another product
    </span>
  ) : null;

const FIGURES: [keyof Figures, string][] = [
  ['received', 'Received'],
  ['good', 'Good / OK'],
  ['damaged', 'Damaged'],
  ['other_brand', 'Other Brand'],
  ['wrong_product', 'Wrong / Different'],
  ['cn', 'Issue CN'],
  ['store', 'Issued To Store'],
  ['adjusted', 'Adjustment'],
];
const show = (f: Figures, k: keyof Figures) => (k === 'adjusted' ? signed(f[k]) : f[k]);
const figureColumns = <T extends Figures>(): DataViewColumn<T>[] =>
  FIGURES.map(([key, header]) => ({
    key,
    header,
    align: 'right' as const,
    render: (r: T) => show(r, key),
  }));
const FigureGrid: React.FC<{ f: Figures }> = ({ f }) => (
  <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
    {FIGURES.map(([key, header]) => (
      <div key={key} className="flex justify-between gap-2">
        <dt className="text-foreground-muted">{header}</dt>
        <dd className="m-0 font-semibold tabular-nums">{show(f, key)}</dd>
      </div>
    ))}
  </dl>
);

const WAITING: Record<string, string> = {
  slips: 'carton slips not handed over',
  pack_receive: 'pc not received by Packaging',
  pack_outcome: 'pc without packaging result',
  packaging_not_available: 'pc Packaging Not Available',
  to_store: 'packaged pc not sent to Main Store',
  in_transit: 'pc on the way to Main Store',
  discrepancy: 'pc of a count difference not settled',
  ri_receive: 'pc not received by Intermediate Store RI',
  unanswered: 'returns without portal check',
  cn_open: 'Credit Notes pending',
};

export const EcomReconciliationPage: React.FC<{ onOpen: (date: string) => void }> = ({
  onOpen,
}) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [failed, setFailed] = useState<ApiError | null>(null);
  const fetcher = useCallback(() => onlineApi.recon(from, to), [from, to]);
  const query = useApiQuery<Recon>(fetcher);
  const total = query.data?.total;
  const save = (by: 'date' | 'product') => {
    setFailed(null);
    onlineApi.exportXlsx(by, from, to).catch((err: unknown) => {
      console.error('Reconciliation export failed', { by, err });
      setFailed(toApiError(err));
    });
  };
  const stage = (r: ReconDay) => (
    <Badge variant={r.stage === 'DONE' ? 'success' : r.stage === 'ACCOUNTS' ? 'warning' : 'info'}>
      {r.stage_label}
    </Badge>
  );
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-recon">
      <PageHeader
        title="Online Returns Reconciliation"
        icon={<Scale size={20} aria-hidden="true" />}
        subtitle="Received goods, Credit Notes and Main Store receipts of each date."
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={query.reload}
          >
            Refresh
          </Button>
        }
      />
      <Card className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <Field label="Goods date from">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Goods date to">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          )}
        </Field>
        {(['date', 'product'] as const).map((by) => (
          <Button
            key={by}
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<Download size={16} aria-hidden="true" />}
            onClick={() => {
              save(by);
            }}
          >
            Excel by {by}
          </Button>
        ))}
      </Card>
      {failed ? <ErrorState error={failed} title="Could not make the Excel file" /> : null}
      <div className={NARROW_TABLE}>
        <DataView
          rows={query.data?.rows ?? null}
          loading={query.loading}
          error={query.error}
          onRetry={query.reload}
          rowKey={(r) => r.entry_date}
          rowLabel={(r) => `Open the reconciliation of ${formatDate(r.entry_date)}`}
          onRowClick={(r) => {
            onOpen(r.entry_date);
          }}
          emptyTitle="No online returns for these dates"
          columns={[
            { key: 'date', header: 'Date', render: (r) => formatDate(r.entry_date) },
            ...figureColumns<ReconDay>(),
            { key: 'stage', header: 'Status', render: stage },
          ]}
          {...(total
            ? { totals: Object.fromEntries(FIGURES.map(([k]) => [k, show(total, k)])) }
            : {})}
          renderCard={(r) => (
            <div className="space-y-2 text-sm">
              <p className="m-0 flex flex-wrap items-center justify-between gap-2 font-semibold">
                {formatDate(r.entry_date)}
                {stage(r)}
              </p>
              <FigureGrid f={r} />
            </div>
          )}
        />
      </div>
    </div>
  );
};

const Posted: React.FC<{ a: Adjustment; onReverse?: (() => void) | undefined }> = ({
  a,
  onReverse,
}) => (
  <li className="space-y-1 py-3 text-sm">
    <p className="m-0 flex flex-wrap items-center gap-2 font-semibold">
      {a.adjustment_no}
      <Badge variant={a.kind === 'REVERSAL' ? 'warning' : a.reversed ? 'default' : 'success'}>
        {a.kind === 'REVERSAL'
          ? `Reversal of ${a.reverses_no ?? ''}`
          : a.reversed
            ? 'Reversed'
            : 'Posted'}
      </Badge>
    </p>
    <p className="m-0 break-words text-xs text-foreground-muted">
      {[formatDateTime(a.created_at), a.created_by_name, a.note].filter(Boolean).join(' · ')}
    </p>
    <ul className="m-0 list-none p-0">
      {a.lines.map((l, i) => (
        <li key={`${l.product_name}-${String(i)}`} className="break-words">
          {nameOf(l)}: <strong>{signed(l.qty)}</strong> {l.head_label}
          <span className="text-xs text-foreground-muted">
            {' '}
            (CN {l.cn}, store {l.store}
            {l.qty > 0 ? `, value ${l.value}` : ''})
          </span>
        </li>
      ))}
    </ul>
    {a.lines.length === 0 ? <p className="m-0">No difference: CN and store are equal.</p> : null}
    {onReverse ? (
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px]"
        aria-label={`Reverse ${a.adjustment_no}`}
        onClick={onReverse}
      >
        Reverse
      </Button>
    ) : null}
  </li>
);

export const EcomReconciliationDayPage: React.FC<{
  date: string;
  onBack: () => void;
  onOpenReturn?: (id: string) => void;
}> = ({ date, onBack, onOpenReturn }) => {
  const fetcher = useCallback(() => onlineApi.reconDay(date), [date]);
  const query = useApiQuery<ReconDetail>(fetcher);
  const command = useCommand();
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [reversing, setReversing] = useState<Adjustment | null>(null);
  const back = (
    <Button
      type="button"
      variant="ghost"
      className="min-h-[44px]"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      onClick={onBack}
    >
      All dates
    </Button>
  );
  const d = query.data;
  if (query.error && !d)
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        {back}
        <ErrorState error={query.error} onRetry={query.reload} />
      </div>
    );
  if (!d) return <LoadingState label="Loading the reconciliation…" />;
  const waiting = Object.entries(d.waiting ?? {}).filter(([, n]) => n > 0);
  const latest = d.adjustments.filter((a) => a.kind === 'POST' && !a.reversed).at(-1);
  const send = (what: string, call: (key: string) => Promise<ReconDetail>) =>
    command.run(what, async (key) => {
      query.setData(await call(key));
    });
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-recon-day">
      {back}
      <PageHeader
        title={`Reconciliation of ${formatDate(d.entry_date)}`}
        subtitle={`${d.batch_no ?? 'No slips yet'} · ${d.stage_label}`}
      />
      {command.done ? (
        <Callout tone="success" role="status">
          {command.done}
        </Callout>
      ) : null}
      {command.error ? <ErrorState error={command.error} title="Not saved" /> : null}

      <div className={NARROW_TABLE}>
        <DataView
          rows={d.products}
          rowKey={(p) => `${p.product_code ?? ''}${p.product_name}`}
          emptyTitle="No goods"
          columns={[
            {
              key: 'product',
              header: 'Product',
              render: (p) => (
                <>
                  {nameOf(p)}
                  <Found n={p.found} />
                </>
              ),
            },
            ...figureColumns<ReconDetail['products'][number]>(),
          ]}
          totals={Object.fromEntries(FIGURES.map(([k]) => [k, show(d, k)]))}
          renderCard={(p) => (
            <div className="space-y-2 text-sm">
              <p className="m-0 break-words font-semibold">{nameOf(p)}</p>
              <Found n={p.found} />
              <FigureGrid f={p} />
            </div>
          )}
        />
      </div>

      <Section
        title="Adjustment"
        testId="recon-adjust"
        mine={d.can_post}
        hint="Store quantity minus Credit Note quantity. Pieces above the Credit Notes are added at zero value."
      >
        {d.batch_no === null ? (
          <Callout tone="info">The goods of this date have no carton slips yet.</Callout>
        ) : waiting.length > 0 ? (
          <Callout tone="warning" title="The date is still open">
            <ul className="m-0 pl-5">
              {waiting.map(([k, n]) => (
                <li key={k}>
                  {n} {WAITING[k] ?? k}
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {d.proposal.length > 0 ? (
          <ul className="m-0 list-none divide-y divide-border p-0 text-sm" aria-label="To adjust">
            {d.proposal.map((p, i) => (
              <li
                key={`${p.product_name}-${String(i)}`}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2"
              >
                <span className="min-w-0 break-words">
                  {nameOf(p)}
                  <span className="block text-xs text-foreground-muted">
                    CN {p.cn} · store {p.store} · {p.head_label}
                  </span>
                </span>
                <strong className="tabular-nums">{signed(p.qty)}</strong>
              </li>
            ))}
          </ul>
        ) : d.batch_no !== null && waiting.length === 0 ? (
          <p className="m-0 text-sm">Nothing is left to adjust.</p>
        ) : null}
        {d.can_post ? (
          <>
            <label className="block space-y-1 text-sm font-medium">
              Note (optional, for example the voucher number)
              <Input
                className="min-h-[44px]"
                maxLength={300}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            </label>
            <Button
              type="button"
              className="min-h-[44px] w-full sm:w-auto"
              data-testid="post-adjustment"
              disabled={command.busy}
              onClick={() => {
                setAsking(true);
              }}
            >
              Post the adjustment
            </Button>
          </>
        ) : null}
        {d.adjustments.length > 0 ? (
          <ul
            className="m-0 list-none divide-y divide-border border-t border-border p-0"
            aria-label="Posted adjustments"
          >
            {d.adjustments.map((a) => (
              <Posted
                key={a.id}
                a={a}
                onReverse={
                  d.can_reverse && a.id === latest?.id
                    ? () => {
                        setReversing(a);
                      }
                    : undefined
                }
              />
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title="Returns of this date" count={counted(d.returns.length, 'line')} open={false}>
        <div className={NARROW_TABLE}>
          <DataView
            rows={d.returns}
            rowKey={(r) => `${r.return_id}${r.product_code ?? ''}${r.product_name}`}
            emptyTitle="No returns"
            rowLabel={(r) => `Open ${r.return_no}`}
            {...(onOpenReturn
              ? {
                  onRowClick: (r: ReconDetail['returns'][number]) => {
                    onOpenReturn(r.return_id);
                  },
                }
              : {})}
            columns={[
              {
                key: 'gs',
                header: 'GS No.',
                render: (r) => (
                  <>
                    {r.return_no}
                    <span className="block text-xs text-foreground-muted">
                      {r.platform_label} {r.order_id}
                    </span>
                  </>
                ),
              },
              {
                key: 'product',
                header: 'Product',
                render: (r) => (
                  <>
                    {nameOf(r)}
                    {r.found_desc ? (
                      <span className="block text-xs text-foreground-muted">
                        Received: {r.found_desc}
                      </span>
                    ) : null}
                  </>
                ),
              },
              { key: 'qty', header: 'Received', align: 'right', render: (r) => r.qty },
              { key: 'good', header: 'Good / OK', align: 'right', render: (r) => r.good },
              { key: 'damaged', header: 'Damaged', align: 'right', render: (r) => r.damaged },
              { key: 'other', header: 'Other Brand', align: 'right', render: (r) => r.other_brand },
              { key: 'wrong', header: 'Wrong', align: 'right', render: (r) => r.wrong_product },
              { key: 'portal', header: 'Portal check', render: (r) => r.resolution_label ?? '—' },
              {
                key: 'cn',
                header: 'Credit Note',
                render: (r) => (r.cn_no ? `${r.cn_no}: ${String(r.cn)}` : '—'),
              },
            ]}
            renderCard={(r) => (
              <div className="space-y-1 text-sm">
                <p className="m-0 break-words font-semibold">{nameOf(r)}</p>
                <p className="m-0 break-words text-xs text-foreground-muted">
                  {r.return_no} · {r.platform_label} {r.order_id}
                  {r.found_desc ? ` · Received: ${r.found_desc}` : ''}
                </p>
                <p className="m-0 text-xs">
                  Received {r.qty} · Good {r.good} · Damaged {r.damaged} · Other Brand{' '}
                  {r.other_brand} · Wrong {r.wrong_product}
                </p>
                <p className="m-0 text-xs">
                  {r.resolution_label ?? 'No portal check'} ·{' '}
                  {r.cn_no ? `CN ${r.cn_no}: ${String(r.cn)}` : 'No Credit Note'}
                </p>
              </div>
            )}
          />
        </div>
      </Section>

      <ConfirmDialog
        isOpen={asking}
        onClose={() => {
          setAsking(false);
        }}
        title="Post the adjustment?"
        description={
          d.proposal.length === 0
            ? 'Credit Notes and store are equal. The date is closed without a difference.'
            : `${d.proposal.length === 1 ? '1 line is' : `${String(d.proposal.length)} lines are`} posted and the date is closed. A posting can only be reversed, not changed.`
        }
        confirmLabel="Post the adjustment"
        isLoading={command.busy}
        onConfirm={async () => {
          if (
            await send('Adjustment posted.', (key) =>
              onlineApi.postAdjustment(date, note.trim() || null, key),
            )
          )
            setNote('');
          setAsking(false);
        }}
      />
      <PromptDialog
        isOpen={reversing !== null}
        onClose={() => {
          setReversing(null);
        }}
        title={`Reverse ${reversing?.adjustment_no ?? ''}?`}
        description="The opposite quantities are posted and the date opens again for Accounts."
        fieldLabel="Reason"
        maxLength={300}
        submitLabel="Reverse"
        submitVariant="danger"
        isLoading={command.busy}
        onSubmit={async (reason) => {
          if (reversing)
            await send('Adjustment reversed.', (key) =>
              onlineApi.reverse(reversing.id, reason, key),
            );
          setReversing(null);
        }}
      />
    </div>
  );
};
