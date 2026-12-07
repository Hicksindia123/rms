import { useCallback, useMemo, useState } from 'react';
import { BadgeCheck, Package } from 'lucide-react';

import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
  Select,
  Textarea,
} from '@/components/ui';
import { humanize } from '@/features/goods-slips/format';
import { QtyStepper } from '@/features/itemization/LineParts';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { custodyApi } from './api';
import { lineTitle } from './rules';
import type { StoreStock, StoreStockRow } from './types';

type GroupBy = 'gs' | 'product' | 'condition' | 'routing';
const GROUPS: Array<{ value: GroupBy; label: string }> = [
  { value: 'gs', label: 'Goods slip' },
  { value: 'product', label: 'Product' },
  { value: 'condition', label: 'Condition' },
  { value: 'routing', label: 'Routing hint' },
];

function groupKey(r: StoreStockRow, by: GroupBy): string {
  if (by === 'gs') return r.gs_no;
  if (by === 'product') return r.product_name ?? r.product_code ?? '—';
  if (by === 'condition') return r.condition_label ?? humanize(r.condition_class);
  return humanize(r.routing_hint ?? 'NONE');
}

/** BR-22 Intermediate Store stock; DEC-14 direct classification and DEC-27 packaging check. */
export function IntermediateStorePanel({ onOpenGs }: { onOpenGs: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState<GroupBy>('gs');
  const fetcher = useCallback(() => custodyApi.storeStock(query ? { q: query } : {}), [query]);
  const { data, error, loading, reload } = useApiQuery<StoreStock>(fetcher);
  const [classifyRow, setClassifyRow] = useState<StoreStockRow | null>(null);
  const [packagingRow, setPackagingRow] = useState<StoreStockRow | null>(null);

  const groups = useMemo(() => {
    const out = new Map<string, StoreStockRow[]>();
    for (const r of data?.rows ?? []) {
      const k = groupKey(r, groupBy);
      out.set(k, [...(out.get(k) ?? []), r]);
    }
    return [...out.entries()];
  }, [data, groupBy]);

  return (
    <section aria-label="Intermediate Store stock">
      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
        }}
      >
        <Field id="store-q" label="Search GS / product" className="flex-[1_1_200px]">
          {(f) => (
            <Input
              {...f}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          )}
        </Field>
        <Field id="store-group" label="Group by" className="flex-[1_1_160px]">
          {(f) => (
            <Select
              {...f}
              value={groupBy}
              placeholder=""
              options={GROUPS}
              onChange={(e) => {
                setGroupBy(e.target.value as GroupBy);
              }}
            />
          )}
        </Field>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <LoadingState />
      ) : !data || data.rows.length === 0 ? (
        <EmptyState
          title="The Intermediate Store is empty"
          hint="Accepted handovers appear here."
        />
      ) : (
        groups.map(([title, rows]) => (
          <div key={title} className="mb-4">
            <h2 className="m-0 mb-2 text-body font-semibold text-ink-950">
              {title} · {String(rows.reduce((a, r) => a + r.qty, 0))} pcs
            </h2>
            <ul className="custody-lines">
              {rows.map((r) => (
                <li key={r.lot_id} className="card custody-line">
                  <div className="custody-line__head">
                    <strong>{lineTitle(r)}</strong>
                    <Badge variant="neutral">{String(r.qty)} pcs</Badge>
                    {r.condition_label ? <Badge variant="info">{r.condition_label}</Badge> : null}
                    <Badge variant={r.next_step === 'AWAITING_TECHNICIAN' ? 'warning' : 'success'}>
                      {humanize(r.next_step)}
                    </Badge>
                  </div>
                  <p className="m-0 mt-1 text-sm text-foreground-muted">
                    GS{' '}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        onOpenGs(r.gs_id);
                      }}
                    >
                      {r.gs_no}
                    </Button>
                    · {humanize(r.condition_class)}
                    {r.routing_hint ? ` · routing ${humanize(r.routing_hint)}` : ''}
                    {r.last_packaging_check
                      ? ` · packaging ${humanize(r.last_packaging_check.result_code)}`
                      : ''}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {r.can_classify ? (
                      <Button
                        type="button"
                        variant="primary"
                        leftIcon={<BadgeCheck size={16} aria-hidden="true" />}
                        onClick={() => {
                          setClassifyRow(r);
                        }}
                      >
                        Classify Functional Good
                      </Button>
                    ) : null}
                    {data.can_check_packaging ? (
                      <Button
                        type="button"
                        variant="outline"
                        leftIcon={<Package size={16} aria-hidden="true" />}
                        onClick={() => {
                          setPackagingRow(r);
                        }}
                      >
                        Packaging check
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}

      {classifyRow ? (
        <ClassifyModal
          row={classifyRow}
          onClose={() => {
            setClassifyRow(null);
          }}
          onDone={() => {
            setClassifyRow(null);
            reload();
          }}
        />
      ) : null}
      {packagingRow ? (
        <PackagingModal
          row={packagingRow}
          onClose={() => {
            setPackagingRow(null);
          }}
          onDone={() => {
            setPackagingRow(null);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function useCommand() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const run = async (action: (key: string) => Promise<unknown>, onDone: () => void) => {
    setBusy(true);
    setFailure(null);
    try {
      await action(idemKey);
      onDone();
    } catch (err) {
      const apiErr = toApiError(err);
      setFailure(apiErr);
      if (apiErr.status >= 400 && apiErr.status < 500) setIdemKey(newIdempotencyKey());
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run };
}

function ClassifyModal({
  row,
  onClose,
  onDone,
}: {
  row: StoreStockRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const [qty, setQty] = useState(row.qty);
  const [remarks, setRemarks] = useState('');
  const { busy, failure, run } = useCommand();
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Classify ${lineTitle(row)}`}
      footer={
        <Button
          type="button"
          variant="primary"
          isLoading={busy}
          disabled={qty < 1}
          onClick={() => {
            void run(
              (k) => custodyApi.classify(row.lot_id, qty, remarks.trim() || null, k),
              onDone,
            );
          }}
        >
          Classify {String(qty)} as Functional Good
        </Button>
      }
    >
      <p className="mt-0">Visually OK lots routed sellable skip the technician.</p>
      <QtyStepper
        id="classify-qty"
        label={`Quantity (max ${String(row.qty)})`}
        value={qty}
        onChange={(v) => {
          setQty(Math.min(v, row.qty));
        }}
      />
      <label className="form-label" htmlFor="classify-remarks">
        Remarks (optional)
      </label>
      <Textarea
        id="classify-remarks"
        rows={2}
        value={remarks}
        onChange={(e) => {
          setRemarks(e.target.value);
        }}
      />
      {failure ? <ErrorState error={failure} title="Not classified" /> : null}
    </Modal>
  );
}

function PackagingModal({
  row,
  onClose,
  onDone,
}: {
  row: StoreStockRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const [replaced, setReplaced] = useState(0);
  const [remarks, setRemarks] = useState('');
  const { busy, failure, run } = useCommand();
  const submit = (result: 'OK' | 'REPLACED') => {
    void run(
      (k) =>
        custodyApi.packagingCheck(
          row.lot_id,
          { result, qty_replaced: result === 'OK' ? 0 : replaced, remarks: remarks.trim() || null },
          k,
        ),
      onDone,
    );
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Packaging check · ${lineTitle(row)}`}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            isLoading={busy}
            onClick={() => {
              submit('OK');
            }}
          >
            Packaging OK
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={replaced < 1}
            onClick={() => {
              submit('REPLACED');
            }}
          >
            Replaced {String(replaced)}
          </Button>
        </div>
      }
    >
      <QtyStepper
        id="packaging-qty"
        label={`Packaging replaced (max ${String(row.qty)})`}
        value={replaced}
        onChange={(v) => {
          setReplaced(Math.min(v, row.qty));
        }}
      />
      <label className="form-label" htmlFor="packaging-remarks">
        Remarks (optional)
      </label>
      <Textarea
        id="packaging-remarks"
        rows={2}
        value={remarks}
        onChange={(e) => {
          setRemarks(e.target.value);
        }}
      />
      {failure ? <ErrorState error={failure} title="Packaging check not recorded" /> : null}
    </Modal>
  );
}
