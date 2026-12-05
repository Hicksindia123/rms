import { useCallback } from 'react';

import { Badge, Button, Drawer, ErrorState, KeyValueGrid, LoadingState } from '@/components/ui';
import { formatDateTime, humanize } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { inventoryApi } from './api';
import { gsRef, itemTitle } from './rules';
import type { Balance, StockCard, StockRow } from './types';

interface Props {
  row: StockRow;
  canAssign: boolean;
  canRequestAdjustment: boolean;
  reloadToken: number;
  onClose: () => void;
  onAssign: (row: StockRow) => void;
  onRequestAdjustment: (card: StockCard, balance: Balance) => void;
  onOpenTransfer: (transferId: string) => void;
}

/** Stock card: the lot's balances, custody assignments and its full movement path. */
export function StockCardDrawer({
  row,
  canAssign,
  canRequestAdjustment,
  reloadToken,
  onClose,
  onAssign,
  onRequestAdjustment,
  onOpenTransfer,
}: Props) {
  const fetcher = useCallback(
    () => inventoryApi.stockCard(row.lot_id),
    // reloadToken forces a refetch after a command on this lot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [row.lot_id, reloadToken],
  );
  const { data: card, error, loading, reload } = useApiQuery<StockCard>(fetcher);

  return (
    <Drawer
      isOpen
      onClose={onClose}
      title={`Stock card · ${itemTitle(row)}`}
      subtitle={`${gsRef(row)} · ${humanize(row.condition_class)}`}
      footer={
        canAssign && row.assignment_codes.length > 0 ? (
          <Button
            type="button"
            variant="primary"

            onClick={() => {
              onAssign(row);
            }}
          >
            Custody assignment
          </Button>
        ) : undefined
      }
    >
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !card ? (
        <LoadingState label="Loading stock card…" />
      ) : card ? (
        <div className="grid gap-5">
          <section aria-label="Lot details">
            <KeyValueGrid
              items={[
                ...(card.product_name ? [{ label: 'Product', value: card.product_name }] : []),
                ...(card.part_type ? [{ label: 'Part type', value: card.part_type }] : []),
                ...(card.pcb_model_name
                  ? [
                      {
                        label: 'PCB model / supplier',
                        value: `${card.pcb_model_name} / ${card.pcb_supplier_name ?? '—'}`,
                      },
                    ]
                  : []),
                ...(card.container_code
                  ? [
                      {
                        label: 'Container',
                        value: [card.container_code, card.partition_code]
                          .filter(Boolean)
                          .join(' / '),
                      },
                    ]
                  : []),
                { label: 'Condition', value: humanize(card.condition_class) },
                ...(card.source_condition_code
                  ? [
                      {
                        label: 'Inspected as',
                        value: card.source_condition_label ?? humanize(card.source_condition_code),
                      },
                    ]
                  : []),
                ...(card.lineage.length > 1
                  ? [
                      {
                        label: 'Derived from',
                        value: `${String(card.lineage.length - 1)} earlier lot(s)`,
                      },
                    ]
                  : []),
              ]}
            />
          </section>

          <section aria-label="Current balances">
            <h3 className="m-0 mb-2 text-body font-semibold text-ink-950">Where it is now</h3>
            {card.balances.length === 0 ? (
              <p className="m-0 text-foreground-muted">No stock left in any location.</p>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {card.balances.map((b) => (
                  <li
                    key={b.location_id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span>
                      {b.location_name} · <strong>{b.qty}</strong>
                    </span>
                    {canRequestAdjustment &&
                    b.location_class !== 'TRANSIT' &&
                    card.item_kind !== 'BATTERY' ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"

                        onClick={() => {
                          onRequestAdjustment(card, b);
                        }}
                      >
                        Report count difference
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {card.assignments.length > 0 ? (
            <section aria-label="Custody assignments">
              <h3 className="m-0 mb-2 text-body font-semibold text-ink-950">Custody assignments</h3>
              <ul className="m-0 pl-5">
                {card.assignments.map((a) => (
                  <li key={a.id}>
                    {a.assignment_label} · {a.qty} → {a.to_location_name}
                    {a.transfer_no && a.transfer_id ? (
                      <>
                        {' '}
                        (
                        <button
                          type="button"
                          className="dataview__link"

                          onClick={() => {
                            if (a.transfer_id) onOpenTransfer(a.transfer_id);
                          }}
                        >
                          {a.transfer_no}
                        </button>
                        )
                      </>
                    ) : null}
                    <p className="timeline__meta">
                      {a.created_by_name ?? '—'} · {formatDateTime(a.created_at)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-label="Movement history">
            <h3 className="m-0 mb-3 text-body font-semibold text-ink-950">Movement history</h3>
            {card.movements.length === 0 ? (
              <p className="m-0 text-foreground-muted">No movements recorded.</p>
            ) : (
              <ol className="timeline">
                {card.movements.map((m) => (
                  <li
                    key={m.id}
                    className={`timeline__item${m.is_ancestor ? ' timeline__item--ancestor' : ''}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={m.is_ancestor ? 'neutral' : 'info'}>
                        {humanize(m.movement_type)}
                      </Badge>
                      <strong>{m.qty}</strong>
                      <span>
                        {m.from_location_name ?? '—'} → {m.to_location_name ?? '—'}
                      </span>
                    </div>
                    <p className="timeline__meta">
                      {formatDateTime(m.created_at)} · {m.created_by_name ?? 'System'}
                      {m.reference_no ? ` · ${m.reference_no}` : ''}
                      {m.is_ancestor ? ` · earlier lot (${humanize(m.lot_condition_class)})` : ''}
                    </p>
                    {m.reason ? <p className="timeline__meta">{m.reason}</p> : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      ) : null}
    </Drawer>
  );
}
