import { useCallback, useRef, useState } from 'react';
import { FileUp, RefreshCw, UploadCloud } from 'lucide-react';

import { DataView, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Select,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { marketplaceApi } from './api';
import { MATCH_STATUS, REPORT_LABEL } from './format';
import type { ImportBatch, ImportIssues, Marketplace, ReturnMatch } from './types';

const SOURCES: { code: Marketplace; name: string; accept: string; hint: string }[] = [
  {
    code: 'AMAZON',
    name: 'Amazon',
    accept: '.zip,.csv',
    hint: 'Merchant Tax Report (MTR), B2C or B2B: the .zip as downloaded, or its .csv. The All Orders report has no tax or refund values.',
  },
  {
    code: 'FLIPKART',
    name: 'Flipkart',
    accept: '.xlsx',
    hint: 'Orders Report, Returns Report or Sales Report (.xlsx) as downloaded; RMS sees which one it is. Upload Orders first, then Returns: they answer the portal check. The Sales Report gives the credit note amounts.',
  },
];

const ISSUE_LABEL: Record<string, string> = {
  FAILED: 'Not read',
  UPDATED: 'Changed',
  LOCKED: 'Kept (CN issued)',
};

const statistics = (b: ImportBatch): string =>
  [
    `${String(b.rows_new)} new`,
    `${String(b.rows_duplicate)} already there`,
    `${String(b.rows_updated)} changed`,
    `${String(b.rows_locked)} kept (CN issued)`,
    `${String(b.rows_failed)} not read`,
  ].join(' · ');

/** DEC-104: the E-Commerce Executive uploads the Amazon and Flipkart reports (two separate
 * imports) and sees which refunded returns they cover. No amounts here. */
export function MarketplaceImportPage() {
  const query = useApiQuery(marketplaceApi.history);
  const [refreshKey, setRefreshKey] = useState(0);
  const [opened, setOpened] = useState<ImportBatch | null>(null);

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6" data-testid="marketplace-import">
      <PageHeader
        title="Marketplace Import"
        icon={<FileUp size={20} aria-hidden="true" />}
        subtitle="Upload the Amazon and Flipkart reports. Rows already imported are recognised, so overlapping files are fine."
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={() => {
              query.reload();
              setRefreshKey((k) => k + 1);
            }}
          >
            Refresh
          </Button>
        }
      />
      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the imports" />
      ) : !query.data ? (
        <LoadingState label="Loading the imports…" />
      ) : (
        <>
          {query.data.can_import ? (
            <div className="grid gap-4 md:grid-cols-2">
              {SOURCES.map((s) => (
                <UploadCard
                  key={s.code}
                  source={s}
                  maxMb={query.data?.max_file_mb ?? 0}
                  onDone={() => {
                    query.reload();
                    setRefreshKey((k) => k + 1);
                  }}
                  onOpenIssues={setOpened}
                />
              ))}
            </div>
          ) : null}
          <ReturnMatches key={refreshKey} />
          <section aria-label="Import history">
            <h2 className="mb-2 text-h3">Import history</h2>
            <DataView
              rows={query.data.batches}
              rowKey={(b) => b.id}
              emptyTitle="No report imported yet"
              onRowClick={setOpened}
              rowLabel={(b) => `Open the details of ${b.file_name}`}
              columns={[
                { key: 'at', header: 'Uploaded', render: (b) => formatDateTime(b.uploaded_at) },
                { key: 'by', header: 'By', render: (b) => b.uploaded_by_name ?? '—' },
                {
                  key: 'report',
                  header: 'Report',
                  render: (b) => (
                    <>
                      <span className="font-medium">
                        {REPORT_LABEL[b.report_kind] ?? b.report_kind}
                      </span>
                      <span className="block break-all text-xs text-foreground-muted">
                        {b.file_name}
                      </span>
                    </>
                  ),
                },
                {
                  key: 'period',
                  header: 'Period',
                  render: (b) => `${formatDate(b.first_event)} – ${formatDate(b.last_event)}`,
                },
                { key: 'rows', header: 'Rows', align: 'right', render: (b) => b.rows_total },
                { key: 'result', header: 'Result', render: statistics },
              ]}
              renderCard={(b) => (
                <div className="space-y-1 text-sm">
                  <p className="m-0 font-semibold">
                    {REPORT_LABEL[b.report_kind] ?? b.report_kind}
                  </p>
                  <p className="m-0 break-all text-xs text-foreground-muted">{b.file_name}</p>
                  <p className="m-0">
                    {b.rows_total} rows: {statistics(b)}
                  </p>
                  <p className="m-0 text-xs text-foreground-muted">
                    {formatDateTime(b.uploaded_at)} · {b.uploaded_by_name ?? '—'}
                  </p>
                </div>
              )}
            />
          </section>
        </>
      )}
      {opened ? (
        <IssuesDialog
          batch={opened}
          onClose={() => {
            setOpened(null);
          }}
        />
      ) : null}
    </div>
  );
}

function UploadCard({
  source,
  maxMb,
  onDone,
  onOpenIssues,
}: {
  source: (typeof SOURCES)[number];
  maxMb: number;
  onDone: () => void;
  onOpenIssues: (batch: ImportBatch) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<ImportBatch | null>(null);
  const key = useRef(newIdempotencyKey());
  const tooLarge = file !== null && file.size > maxMb * 1024 * 1024;

  const choose = (next: File | null) => {
    setFile(next);
    setError(null);
    setResult(null);
    key.current = newIdempotencyKey();
  };

  const upload = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const batch = await marketplaceApi.upload(source.code, file, key.current);
      choose(null);
      if (input.current) input.current.value = '';
      setResult(batch);
      onDone();
    } catch (err) {
      console.error('Marketplace import failed', { marketplace: source.code, err });
      const apiError = toApiError(err);
      setError(apiError);
      if (apiError.status !== 0) key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  const id = `import-${source.code.toLowerCase()}`;
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-elev-sm"
      aria-label={`Import ${source.name}`}
      data-testid={id}
    >
      <h2 className="m-0 text-h3">{source.name}</h2>
      <p className="m-0 text-sm text-foreground-muted">{source.hint}</p>
      <input
        ref={input}
        id={id}
        type="file"
        accept={source.accept}
        className="sr-only"
        disabled={busy}
        aria-label={`${source.name} report file`}
        onChange={(e) => {
          choose(e.target.files?.[0] ?? null);
        }}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          Choose file
        </Button>
        <span className="min-w-0 flex-1 break-all text-sm">{file?.name ?? 'No file chosen'}</span>
      </div>
      {tooLarge ? (
        <p className="m-0 text-sm text-danger-fg" role="alert">
          The file is larger than {maxMb} MB.
        </p>
      ) : null}
      <Button
        type="button"
        variant="primary"
        className="min-h-[44px]"
        disabled={!file || tooLarge}
        isLoading={busy}
        leftIcon={<UploadCloud size={16} aria-hidden="true" />}
        onClick={() => {
          void upload();
        }}
      >
        {busy ? 'Reading the report…' : `Import ${source.name} report`}
      </Button>
      {error ? <ErrorState error={error} title="Nothing was imported" /> : null}
      {result ? (
        <Callout
          tone={result.rows_failed > 0 ? 'warning' : 'success'}
          role="status"
          title={`${String(result.rows_total)} rows read`}
          actions={
            result.rows_failed + result.rows_locked + result.rows_updated > 0 ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                onClick={() => {
                  onOpenIssues(result);
                }}
              >
                See the rows
              </Button>
            ) : null
          }
        >
          {statistics(result)}
        </Callout>
      ) : null}
    </section>
  );
}

function IssuesDialog({ batch, onClose }: { batch: ImportBatch; onClose: () => void }) {
  const fetcher = useCallback(() => marketplaceApi.issues(batch.id), [batch.id]);
  const query = useApiQuery<ImportIssues>(fetcher);
  return (
    <Modal isOpen onClose={onClose} size="lg" title={REPORT_LABEL[batch.report_kind] ?? 'Import'}>
      <p className="m-0 break-all text-sm">{batch.file_name}</p>
      <p className="mt-1 text-sm">
        {batch.rows_total} rows: {statistics(batch)}
      </p>
      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the rows" />
      ) : !query.data ? (
        <LoadingState label="Loading the rows…" />
      ) : query.data.issues.length === 0 ? (
        <Callout tone="success">Every row was read and none needed attention.</Callout>
      ) : (
        <>
          <ul className="m-0 list-none divide-y divide-border p-0" aria-label="Rows to look at">
            {query.data.issues.map((i) => (
              <li key={`${String(i.source_row)}-${i.kind}`} className="space-y-1 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={i.kind === 'FAILED' ? 'danger' : 'warning'}>
                    {ISSUE_LABEL[i.kind] ?? i.kind}
                  </Badge>
                  <span className="text-foreground-muted">Row {i.source_row}</span>
                  {i.order_id ? <span className="break-all">Order {i.order_id}</span> : null}
                </div>
                <p className="m-0 break-words">{i.reason}</p>
              </li>
            ))}
          </ul>
          {query.data.truncated ? (
            <p className="text-xs text-foreground-muted">Only the first rows are listed.</p>
          ) : null}
        </>
      )}
    </Modal>
  );
}

/** Refunded returns against the imported reports: what is still missing. */
function ReturnMatches() {
  const [state, setState] = useState('PENDING');
  const [marketplace, setMarketplace] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const fetcher = useCallback(
    () => marketplaceApi.returnMatches({ state, marketplace, q }),
    [state, marketplace, q],
  );
  const query = useApiQuery<{ rows: ReturnMatch[] }>(fetcher);
  const status = (r: ReturnMatch) => {
    const [label, variant] = MATCH_STATUS[r.match_status];
    return <Badge variant={variant}>{r.cn_no ? `${label} · ${r.cn_no}` : label}</Badge>;
  };
  return (
    <section aria-label="Refunded returns" data-testid="return-matches">
      <h2 className="mb-2 text-h3">Refunded returns in the reports</h2>
      <form
        className="mb-3 grid gap-3 sm:grid-cols-[1fr_1fr_2fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <Select
          aria-label="Credit note"
          placeholder=""
          value={state}
          options={[
            { value: 'PENDING', label: 'CN pending' },
            { value: 'ISSUED', label: 'CN issued' },
            { value: 'ALL', label: 'All' },
          ]}
          onChange={(e) => {
            setState(e.target.value);
          }}
        />
        <Select
          aria-label="Marketplace"
          placeholder="All marketplaces"
          value={marketplace}
          options={SOURCES.map((s) => ({ value: s.code, label: s.name }))}
          onChange={(e) => {
            setMarketplace(e.target.value);
          }}
        />
        <Input
          type="search"
          aria-label="Search Order ID or return no."
          placeholder="Order ID or return no."
          maxLength={60}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
        <Button type="submit" variant="outline" className="min-h-[44px]">
          Search
        </Button>
      </form>
      <DataView
        rows={query.data?.rows ?? null}
        loading={query.loading}
        error={query.error}
        onRetry={query.reload}
        rowKey={(r) => r.return_id}
        emptyTitle="No refunded return here"
        emptyHint="Orders appear here when a Refund is recorded."
        columns={[
          { key: 'order', header: 'Order ID', render: (r) => r.order_id },
          { key: 'return', header: 'Return', render: (r) => r.return_no },
          { key: 'platform', header: 'Platform', render: (r) => r.platform_label },
          { key: 'date', header: 'Date', render: (r) => formatDate(r.entry_date) },
          { key: 'products', header: 'Refunded products', render: (r) => r.products },
          { key: 'status', header: 'Status', render: status },
        ]}
        renderCard={(r) => (
          <div className="space-y-1 text-sm">
            <p className="m-0 break-all font-semibold">{r.order_id}</p>
            <p className="m-0 text-xs text-foreground-muted">
              {r.return_no} · {r.platform_label} · {formatDate(r.entry_date)}
            </p>
            <p className="m-0 break-words">{r.products}</p>
            {status(r)}
          </div>
        )}
      />
    </section>
  );
}
