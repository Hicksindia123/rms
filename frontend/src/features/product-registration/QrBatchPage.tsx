/** DEC-83: one QR batch — its cartons, downloads (unit labels, carton labels, codes CSV), void. */
import React, { useCallback, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  StatTile,
  usePrompt,
  useToast,
} from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError } from '@/lib/api/client';

import { qrApi } from './api';
import { Info } from './QrCodesPage';
import type { Batch, Carton } from './types';

const nf = new Intl.NumberFormat('en-IN');

interface Props {
  batchId: string;
  canCreate: boolean;
  onBack: () => void;
}

export const QrBatchPage: React.FC<Props> = ({ batchId, canCreate, onBack }) => {
  const { toast } = useToast();
  const prompt = usePrompt();
  const fetcher = useCallback(async (): Promise<{ batch: Batch; cartons: Carton[] }> => {
    const [batch, cartons] = await Promise.all([qrApi.batch(batchId), qrApi.cartons(batchId)]);
    return { batch, cartons };
  }, [batchId]);
  const query = useApiQuery(fetcher);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const download = async (what: string, run: () => Promise<void>) => {
    setBusy(what);
    try {
      await run();
    } catch (err) {
      toast.error('Download failed', toApiError(err).message);
    } finally {
      setBusy(null);
    }
  };

  if (query.error) {
    return (
      <div className="mx-auto max-w-6xl p-4 sm:p-6">
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the batch" />
      </div>
    );
  }
  if (!query.data) return <LoadingState label="Loading batch…" />;
  const { batch, cartons } = query.data;
  const active = batch.status === 'ACTIVE';
  const lo = Number(from || 1);
  const hi = Number(to || batch.carton_count);
  const rangeOk =
    Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && hi >= lo && hi <= batch.carton_count;
  const ranged = from !== '' || to !== '';

  const voidBatch = async () => {
    const reason = await prompt({
      title: `Void ${batch.batch_no}?`,
      description:
        'Every carton and unit code of this batch stops working. Use this only for misprinted labels.',
      fieldLabel: 'Reason',
      required: true,
      danger: true,
      maxLength: 500,
      submitLabel: 'Void batch',
    });
    if (!reason) return;
    try {
      await qrApi.voidBatch(batch.id, reason);
      toast.success(`${batch.batch_no} voided`);
      query.reload();
    } catch (err) {
      toast.error('Could not void', toApiError(err).message);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="qr-batch">
      <PageHeader
        title={batch.batch_no}
        subtitle={`${batch.product_name} · ${batch.product_code}`}
        back={{ label: 'QR Codes', onClick: onBack }}
        meta={<Badge variant={active ? 'success' : 'neutral'}>{active ? 'Active' : 'Void'}</Badge>}
        actions={
          canCreate && active && batch.dispatched_cartons === 0 && batch.registered_units === 0 ? (
            <Button variant="danger-soft" className="min-h-[44px]" onClick={() => void voidBatch()}>
              Void batch
            </Button>
          ) : null
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Cartons"
          value={nf.format(batch.carton_count)}
          hint={`${batch.first_carton_serial} – ${batch.last_carton_serial}`}
        />
        <StatTile
          label="Units"
          value={nf.format(batch.unit_count)}
          hint={`${nf.format(batch.units_per_carton)} per carton`}
        />
        <StatTile
          label="Cartons dispatched"
          value={nf.format(batch.dispatched_cartons)}
          tone="info"
        />
        <StatTile
          label="Units registered"
          value={nf.format(batch.registered_units)}
          tone="success"
        />
      </div>
      <dl className="m-0 grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-4 text-sm sm:grid-cols-3">
        <Info
          label="Generated"
          value={`${formatDateTime(batch.created_at)}${batch.created_by_name ? ` by ${batch.created_by_name}` : ''}`}
        />
        <Info label="Remarks" value={batch.remarks ?? '—'} />
        {batch.void_reason ? (
          <Info
            label="Void reason"
            value={`${batch.void_reason} (${formatDateTime(batch.voided_at)})`}
          />
        ) : null}
      </dl>

      {active && canCreate ? (
        <section
          className="space-y-3 rounded-xl border border-border bg-surface p-4"
          aria-label="Downloads"
        >
          <h2 className="m-0 text-base font-semibold">Labels and codes</h2>
          <p className="m-0 text-sm text-foreground-muted">
            A4 sheets: unit labels 60 per page (40 × 24 mm), carton labels 2 per page. The CSV lists
            every code with its link for a label printer or packaging vendor.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex items-end gap-2">
              <label className="text-sm">
                <span className="block text-xs text-foreground-muted">Cartons from</span>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={batch.carton_count}
                  placeholder="1"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                  }}
                  className="min-h-[44px] w-24"
                />
              </label>
              <label className="text-sm">
                <span className="block text-xs text-foreground-muted">to</span>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={batch.carton_count}
                  placeholder={String(batch.carton_count)}
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                  }}
                  className="min-h-[44px] w-24"
                />
              </label>
            </div>
            <Button
              variant="primary"
              className="min-h-[44px]"
              disabled={!rangeOk || busy !== null}
              isLoading={busy === 'units'}
              onClick={() =>
                void download('units', () =>
                  qrApi.downloadUnitLabels(batch, ranged ? { from: lo, to: hi } : undefined),
                )
              }
            >
              <Download className="h-4 w-4" aria-hidden="true" /> Unit labels (PDF)
            </Button>
            <Button
              variant="outline"
              className="min-h-[44px]"
              disabled={busy !== null}
              isLoading={busy === 'cartons'}
              onClick={() => void download('cartons', () => qrApi.downloadCartonLabels(batch))}
            >
              <Download className="h-4 w-4" aria-hidden="true" /> Carton labels (PDF)
            </Button>
            <Button
              variant="outline"
              className="min-h-[44px]"
              disabled={busy !== null}
              isLoading={busy === 'csv'}
              onClick={() => void download('csv', () => qrApi.downloadCodes(batch))}
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" /> Codes (CSV)
            </Button>
          </div>
          {!rangeOk ? (
            <p className="m-0 text-sm text-danger" role="alert">
              Enter a carton range between 1 and {batch.carton_count}.
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-label="Cartons" className="space-y-2">
        <h2 className="m-0 text-base font-semibold">Cartons</h2>
        {cartons.length === 0 ? (
          <EmptyState title="No carton" />
        ) : (
          <ul className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0">
            {cartons.map((c) => (
              <li
                key={c.id}
                className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="w-14 text-xs text-foreground-muted">#{c.carton_no}</div>
                <div className="font-mono font-semibold sm:w-32">{c.serial_no}</div>
                <div className="flex-1 text-sm">
                  {nf.format(c.unit_count)} units · {nf.format(c.registered_units)} registered
                </div>
                <div className="text-sm">
                  {c.dispatch_no ? (
                    <span>
                      <Badge variant="info">{c.dispatch_no}</Badge> {c.party_name}
                    </span>
                  ) : (
                    <span className="text-foreground-muted">
                      {c.status === 'VOID' ? 'Void' : 'In warehouse'}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
