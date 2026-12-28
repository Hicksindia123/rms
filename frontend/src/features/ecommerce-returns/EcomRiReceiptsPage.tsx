/**
 * DEC-102 (user request 2026-12-28): E-Commerce returns the E-Commerce Executive finished, waiting
 * for Intermediate Store RI. RI selects the orders it physically received and receives them in one
 * go: every piece of our products enters RI's E-Commerce ledger; a "different product" is wastage
 * (not in the product master, not stocked). Read-only roles see the queue only.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { PackageCheck, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';

import { settlementApi } from './api';
import { REFUND, type RiReceiptQueue, type RiReceiptRow } from './types';

interface Props {
  canEdit: boolean;
  onOpen: (returnId: string) => void;
}

interface Order {
  returnId: string;
  rows: RiReceiptRow[];
}

export const EcomRiReceiptsPage: React.FC<Props> = ({ canEdit, onOpen }) => {
  const fetcher = useCallback(() => settlementApi.riReceipts(), []);
  const query = useApiQuery<RiReceiptQueue>(fetcher);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());

  const orders = useMemo<Order[]>(() => {
    const map = new Map<string, RiReceiptRow[]>();
    for (const r of query.data?.rows ?? []) {
      map.set(r.return_id, [...(map.get(r.return_id) ?? []), r]);
    }
    return [...map.entries()].map(([returnId, rows]) => ({ returnId, rows }));
  }, [query.data]);
  const chosen = orders.filter((o) => selected.has(o.returnId));
  const pieces = chosen
    .flatMap((o) => o.rows)
    .filter((r) => r.is_company_product)
    .reduce((s, r) => s + r.qty, 0);
  const storeName = query.data?.store_name ?? 'Intermediate Store RI';

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const receive = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await settlementApi.riReceive(
        chosen.map((o) => o.returnId),
        key.current,
      );
      key.current = newIdempotencyKey();
      setSelected(new Set());
      setConfirming(false);
      setDone(
        `${String(res.received.length)} return(s) received: ${String(res.pieces)} piece(s) in the E-Commerce ledger` +
          (res.wastage ? `, ${String(res.wastage)} wastage (not our product).` : '.'),
      );
      query.reload();
    } catch (err) {
      console.error('Receiving the E-Commerce returns failed', { err });
      setError(toApiError(err));
      setConfirming(false);
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-ri-receipts">
      <PageHeader
        title="E-Commerce Receipt"
        subtitle={`Returns the E-Commerce Executive finished. Receive the pieces into the E-Commerce ledger of ${storeName}.`}
        actions={
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
        }
      />
      {done ? (
        <p
          className="rounded-lg border border-success-border bg-success-soft p-3 text-sm text-success-fg"
          role="status"
          data-testid="ri-receipt-done"
        >
          {done}
        </p>
      ) : null}
      {error ? <ErrorState error={error} title="Not received" /> : null}

      {query.error ? (
        <ErrorState
          error={query.error}
          onRetry={query.reload}
          title="Could not load the receipts"
        />
      ) : !query.data ? (
        <LoadingState label="Loading returns…" />
      ) : orders.length === 0 ? (
        <EmptyState
          title="Nothing to receive"
          hint="Returns appear here when the E-Commerce Executive records Free Replacement or Refund."
        />
      ) : (
        <>
          {canEdit ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                onClick={() => {
                  setSelected(
                    chosen.length === orders.length
                      ? new Set()
                      : new Set(orders.map((o) => o.returnId)),
                  );
                }}
              >
                {chosen.length === orders.length ? 'Clear selection' : 'Select all'}
              </Button>
              <Button
                type="button"
                className="min-h-[44px]"
                disabled={busy || chosen.length === 0}
                data-testid="ri-receive"
                onClick={() => {
                  setConfirming(true);
                }}
              >
                <PackageCheck className="h-4 w-4" aria-hidden="true" /> Receive ({chosen.length})
              </Button>
            </div>
          ) : null}
          <ul className="m-0 list-none space-y-3 p-0" aria-label="Returns to receive">
            {orders.map(({ returnId, rows }) => {
              const head = rows[0];
              if (!head) return null;
              return (
                <li
                  key={returnId}
                  className="flex items-start gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm"
                  data-testid={`ri-order-${head.return_no}`}
                >
                  {canEdit ? (
                    <input
                      type="checkbox"
                      className="mt-1 h-6 w-6 shrink-0"
                      aria-label={`Select ${head.return_no}`}
                      checked={selected.has(returnId)}
                      onChange={(e) => {
                        toggle(returnId, e.target.checked);
                      }}
                    />
                  ) : null}
                  <button
                    type="button"
                    className="min-h-[44px] min-w-0 flex-1 space-y-1 border-0 bg-transparent p-0 text-left"
                    onClick={() => {
                      onOpen(returnId);
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{head.return_no}</span>
                      <Badge variant="neutral">{head.platform_label}</Badge>
                      <span className="break-all text-sm text-ink-600">Order {head.order_id}</span>
                    </div>
                    <ul className="m-0 list-none space-y-1 p-0 text-sm">
                      {rows.map((r) => (
                        <li key={r.item_id} className="flex flex-wrap items-center gap-2">
                          <span className="break-words">{r.product_text}</span>
                          <Badge variant="info">Qty {r.qty}</Badge>
                          <Badge variant={r.resolution_code === REFUND ? 'warning' : 'success'}>
                            {r.resolution_label} {r.resolution_qty}
                          </Badge>
                          {!r.is_company_product ? (
                            <Badge variant="danger">Not our product → wastage</Badge>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <div className="text-xs text-foreground-muted">
                      Executive finished {formatDateTime(head.resolved_at)}
                      {head.resolution_note ? ` · ${head.resolution_note}` : ''}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <ConfirmDialog
        isOpen={confirming}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirm={receive}
        isLoading={busy}
        title={`Receive ${String(chosen.length)} return(s)?`}
        confirmLabel="Receive"
        description={
          <span>
            {pieces} piece(s) enter the E-Commerce ledger of {storeName}. Check that you have every
            piece in hand.
          </span>
        }
      />
    </div>
  );
};
