/**
 * DEC-102 / DEC-104 / DEC-115: orders marked Refund or General Return. E-Commerce Accounts opens the
 * CN Preparation Sheet of an order and issues ONE credit note for it; it does not wait for the
 * goods. A free replacement never appears here. Management sees the same list without the button.
 */
import React, { useCallback, useState } from 'react';
import { FileText, Link2, ListChecks, RefreshCw } from 'lucide-react';

import { DataView, FilterBar, PageHeader, type FilterField } from '@/components/erp';
import { Badge, Button } from '@/components/ui';
import { MATCH_STATUS, rupees } from '@/features/cn-reconciliation/format';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import { settlementApi } from './api';
import { CHOICE_OPTION, CHOICE_STRIP } from './choiceStrip';
import type { RefundList, RefundRow } from './types';

interface Props {
  /** Opens the CN Preparation Sheet. */
  onOpen: (returnId: string) => void;
  /** DEC-106: opens Match Products. */
  onMatchProducts: () => void;
  /** DEC-115: opens the credit note list of a date (only for users who may issue). */
  onList?: (() => void) | undefined;
}

const FIELDS: FilterField[] = [
  { key: 'q', label: 'Order ID, return no. or CN No.', type: 'text' },
  {
    key: 'platform',
    label: 'Marketplace',
    type: 'enum',
    choices: [
      { value: 'AMAZON', label: 'Amazon' },
      { value: 'FLIPKART', label: 'Flipkart' },
    ],
  },
  { key: 'date_from', label: 'Return from', type: 'date' },
  { key: 'date_to', label: 'Return to', type: 'date' },
];

const status = (r: RefundRow) => {
  const [label, variant] = MATCH_STATUS[r.match_status];
  return <Badge variant={variant}>{label}</Badge>;
};
const creditNote = (r: RefundRow) =>
  r.credit_note ? (
    <span data-testid="refund-cn">
      <strong>{r.credit_note.cn_no}</strong> · {formatDate(r.credit_note.cn_date)} ·{' '}
      {rupees(r.credit_note.cn_value)}
      <span className="block text-xs text-foreground-muted">
        {r.credit_note.created_by_name ?? '—'}, {formatDateTime(r.credit_note.created_at)}
      </span>
    </span>
  ) : (
    '—'
  );

export const EcomRefundCnsPage: React.FC<Props> = ({ onOpen, onMatchProducts, onList }) => {
  const [state, setState] = useState<'PENDING' | 'ISSUED'>('PENDING');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  const fetcher = useCallback(() => settlementApi.refunds({ ...applied, state }), [applied, state]);
  const query = useApiQuery<RefundList>(fetcher);
  const show = (next: Record<string, string>) => {
    setDraft(next);
    setApplied(next);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-refund-cns">
      <PageHeader
        title="E-Commerce Refund CN"
        icon={<FileText size={20} aria-hidden="true" />}
        subtitle="Orders marked Refund or General Return, checked against the imported marketplace reports. One credit note per order; free replacements need none."
        actions={
          <>
            {onList ? (
              <Button
                type="button"
                className="min-h-[44px]"
                leftIcon={<ListChecks size={16} aria-hidden="true" />}
                onClick={onList}
              >
                Credit Notes of a date
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              leftIcon={<Link2 size={16} aria-hidden="true" />}
              onClick={onMatchProducts}
            >
              Match Products
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
              onClick={query.reload}
            >
              Refresh
            </Button>
          </>
        }
      />
      <div className={CHOICE_STRIP} role="tablist" aria-label="Refunds">
        {(['PENDING', 'ISSUED'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={state === s}
            className={CHOICE_OPTION}
            onClick={() => {
              setState(s);
            }}
          >
            {s === 'PENDING' ? 'CN to issue' : 'CN issued'}
          </button>
        ))}
      </div>
      <FilterBar
        idPrefix="refund-cn"
        fields={FIELDS}
        values={draft}
        onChange={setDraft}
        onApply={() => {
          setApplied(draft);
        }}
        onReset={() => {
          show({});
        }}
        activeCount={Object.values(applied).filter(Boolean).length}
        applied={applied}
        onClear={(key) => {
          show({ ...applied, [key]: '' });
        }}
      />
      <DataView
        rows={query.data?.rows ?? null}
        loading={query.loading}
        error={query.error}
        onRetry={query.reload}
        rowKey={(r) => r.return_id}
        onRowClick={(r) => {
          onOpen(r.return_id);
        }}
        rowLabel={(r) => `Open the CN Preparation Sheet of ${r.return_no}`}
        emptyTitle={state === 'PENDING' ? 'No credit note to issue' : 'No credit note issued yet'}
        emptyHint="Orders appear here when the E-Commerce Executive records an answer that needs a credit note."
        columns={[
          {
            key: 'order',
            header: 'Order ID',
            render: (r) => (
              <>
                <span className="font-medium">{r.order_id}</span>
                <span className="block text-xs text-foreground-muted">
                  {r.platform_label} · {r.return_no}
                </span>
              </>
            ),
          },
          {
            key: 'products',
            header: 'Products',
            render: (r) => (
              <>
                {r.products}
                <span className="block text-xs text-foreground-muted">
                  {r.status_label} · refund recorded {formatDateTime(r.resolved_at)}
                </span>
              </>
            ),
          },
          { key: 'qty', header: 'Refund qty', align: 'right', render: (r) => r.refund_qty },
          { key: 'match', header: 'Marketplace refund', render: status },
          { key: 'cn', header: 'Credit Note', render: creditNote },
        ]}
        renderCard={(r) => (
          <div className="space-y-1.5 text-sm" data-testid={`refund-${r.return_no}`}>
            <p className="m-0 break-all font-semibold">{r.order_id}</p>
            <p className="m-0 text-xs text-foreground-muted">
              {r.platform_label} · {r.return_no} · {r.status_label}
            </p>
            <p className="m-0 break-words">{r.products}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="neutral">Refund qty {r.refund_qty}</Badge>
              {status(r)}
            </div>
            {r.credit_note ? <p className="m-0">CN {creditNote(r)}</p> : null}
          </div>
        )}
      />
    </div>
  );
};
