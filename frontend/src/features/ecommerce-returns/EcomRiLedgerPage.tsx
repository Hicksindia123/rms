/**
 * DEC-102 (user request 2026-12-28): the E-Commerce ledger of Intermediate Store RI. Per item: the
 * pieces at RI, at repair, issued to the store and wastage. Per product line of each return RI
 * sends pieces to repair (a department), records them back (OK -> RI, scrap -> wastage), issues
 * them to the store or books wastage. The server and the database keep every balance >= 0.
 * Read-only roles (Management) see the ledger without the actions. 360 px friendly.
 */
import React, { useCallback, useRef, useState } from 'react';
import { BookOpen, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
  QtyStepper,
  Select,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { CHOICE_OPTION, CHOICE_STRIP } from './choiceStrip';

import { settlementApi } from './api';
import type { LedgerLine, RiAction, RiLedger } from './types';

interface Props {
  onOpen: (returnId: string) => void;
}

type Dialog =
  | { kind: 'move'; line: LedgerLine; action: RiAction }
  | { kind: 'back'; line: LedgerLine; locationId: string };

const ACTION_LABEL: Record<RiAction, string> = {
  TO_REPAIR: 'Send to repair',
  ISSUE_TO_STORE: 'Issue to store',
  WASTAGE: 'Wastage',
};

export const EcomRiLedgerPage: React.FC<Props> = ({ onOpen }) => {
  const [state, setState] = useState<'OPEN' | 'ALL'>('OPEN');
  const fetcher = useCallback(() => settlementApi.riLedger(state), [state]);
  const query = useApiQuery<RiLedger>(fetcher);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const data = query.data;
  const products = (data?.products ?? []).filter(
    (p) => state === 'ALL' || p.at_ri + p.at_repair > 0,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-ri-ledger">
      <PageHeader
        title="E-Commerce Ledger"
        icon={<BookOpen size={20} aria-hidden="true" />}
        subtitle={`E-Commerce pieces at ${data?.store_name ?? 'Intermediate Store RI'}: send to repair, issue to store or wastage.`}
        actions={
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
        }
      />
      <div className={CHOICE_STRIP} role="tablist" aria-label="Ledger lines">
        {(['OPEN', 'ALL'] as const).map((s) => (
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
            {s === 'OPEN' ? 'Pieces at RI / repair' : 'All received'}
          </button>
        ))}
      </div>
      {done ? (
        <p
          className="rounded-lg border border-success-border bg-success-soft p-3 text-sm text-success-fg"
          role="status"
          data-testid="ri-ledger-done"
        >
          {done}
        </p>
      ) : null}

      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the ledger" />
      ) : !data ? (
        <LoadingState label="Loading the E-Commerce ledger…" />
      ) : data.lines.length === 0 && products.length === 0 ? (
        <EmptyState
          title={state === 'OPEN' ? 'No E-Commerce pieces at RI' : 'Nothing received yet'}
          hint="Pieces appear here when RI receives E-Commerce returns (E-Commerce Receipt)."
        />
      ) : (
        <>
          <section aria-label="Items at RI" className="space-y-2">
            <h2 className="m-0 text-base font-semibold">Items</h2>
            <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2" data-testid="ri-products">
              {products.map((p) => (
                <li
                  key={p.product_id}
                  className="space-y-1 rounded-xl border border-border bg-surface p-3 shadow-sm"
                >
                  <div className="break-words font-semibold">{p.product_text}</div>
                  <div className="flex flex-wrap gap-2 text-sm">
                    <Badge variant="info">At RI {p.at_ri}</Badge>
                    {p.at_repair ? <Badge variant="warning">At repair {p.at_repair}</Badge> : null}
                    <Badge variant="success">Issued {p.issued}</Badge>
                    {p.wastage ? <Badge variant="danger">Wastage {p.wastage}</Badge> : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label="Lines per return" className="space-y-2">
            <h2 className="m-0 text-base font-semibold">Per return</h2>
            <ul className="m-0 list-none space-y-3 p-0">
              {data.lines.map((ln) => (
                <li
                  key={ln.item_id}
                  className="space-y-2 rounded-xl border border-border bg-surface p-4 shadow-sm"
                  data-testid={`ri-line-${ln.return_no}`}
                >
                  <button
                    type="button"
                    className="min-h-[44px] w-full space-y-1 border-0 bg-transparent p-0 text-left"
                    onClick={() => {
                      onOpen(ln.return_id);
                    }}
                  >
                    <div className="break-words font-semibold">{ln.product_text}</div>
                    <div className="break-all text-sm text-ink-600">
                      {ln.platform_label} · Order {ln.order_id} · {ln.return_no}
                    </div>
                    <div className="text-xs text-foreground-muted">
                      Received {ln.received_qty} · {formatDateTime(ln.received_at)}
                    </div>
                  </button>
                  <div className="flex flex-wrap gap-2 text-sm">
                    <Badge variant="info" data-testid="ri-at">
                      At RI {ln.at_ri}
                    </Badge>
                    {ln.repairs.map((r) => (
                      <Badge key={r.location_id} variant="warning">
                        {r.location_name} {r.qty}
                      </Badge>
                    ))}
                    <Badge variant="success">Issued {ln.issued}</Badge>
                    {ln.wastage ? <Badge variant="danger">Wastage {ln.wastage}</Badge> : null}
                  </div>
                  {data.can_act && (ln.at_ri > 0 || ln.repairs.length > 0) ? (
                    <div className="flex flex-wrap gap-2">
                      {ln.at_ri > 0
                        ? (['ISSUE_TO_STORE', 'TO_REPAIR', 'WASTAGE'] as const).map((a) => (
                            <Button
                              key={a}
                              type="button"
                              size="md"
                              variant={a === 'ISSUE_TO_STORE' ? 'primary' : 'outline'}
                              disabled={a === 'TO_REPAIR' && data.repair_locations.length === 0}
                              onClick={() => {
                                setDone(null);
                                setDialog({ kind: 'move', line: ln, action: a });
                              }}
                            >
                              {ACTION_LABEL[a]}
                            </Button>
                          ))
                        : null}
                      {ln.repairs.map((r) => (
                        <Button
                          key={r.location_id}
                          type="button"
                          size="md"
                          variant="outline"
                          onClick={() => {
                            setDone(null);
                            setDialog({ kind: 'back', line: ln, locationId: r.location_id });
                          }}
                        >
                          Back from {r.location_name}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {dialog && data ? (
        <LedgerDialog
          dialog={dialog}
          ledger={data}
          onClose={() => {
            setDialog(null);
          }}
          onDone={(text) => {
            setDialog(null);
            setDone(text);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
};

function LedgerDialog({
  dialog,
  ledger,
  onClose,
  onDone,
}: {
  dialog: Dialog;
  ledger: RiLedger;
  onClose: () => void;
  onDone: (text: string) => void;
}): React.ReactElement {
  const ln = dialog.line;
  const repair =
    dialog.kind === 'back'
      ? ln.repairs.find((r) => r.location_id === dialog.locationId)
      : undefined;
  const max = dialog.kind === 'move' ? ln.at_ri : (repair?.qty ?? 0);
  const [qty, setQty] = useState(max);
  const [scrap, setScrap] = useState(0);
  const [location, setLocation] = useState(ledger.repair_locations[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const key = useRef(newIdempotencyKey());

  const total = dialog.kind === 'back' ? qty + scrap : qty;
  const valid =
    total > 0 &&
    total <= max &&
    (dialog.kind !== 'move' || dialog.action !== 'TO_REPAIR' || location !== '');
  const title =
    dialog.kind === 'move'
      ? ACTION_LABEL[dialog.action]
      : `Back from ${repair?.location_name ?? 'repair'}`;
  const where =
    dialog.kind === 'move'
      ? dialog.action === 'ISSUE_TO_STORE'
        ? `to ${ledger.issue_location_name ?? 'the store'}`
        : dialog.action === 'WASTAGE'
          ? `to ${ledger.wastage_location_name ?? 'wastage'}`
          : ''
      : '';

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (dialog.kind === 'move') {
        await settlementApi.riMove(
          ln.item_id,
          {
            action: dialog.action,
            qty,
            location_id: dialog.action === 'TO_REPAIR' ? location : null,
            note: note.trim() || null,
          },
          key.current,
        );
        onDone(
          `${ln.product_text}: ${String(qty)} pc(s) – ${ACTION_LABEL[dialog.action]} ${where}.`.trim(),
        );
      } else {
        await settlementApi.riRepairBack(
          ln.item_id,
          {
            location_id: dialog.locationId,
            qty_ok: qty,
            qty_scrap: scrap,
            note: note.trim() || null,
          },
          key.current,
        );
        onDone(`${ln.product_text}: ${String(qty)} OK back at RI, ${String(scrap)} scrap.`);
      }
    } catch (err) {
      console.error('E-Commerce ledger action failed', { err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title={`${title} · ${ln.product_text}`}
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void save();
            }}
          >
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-3" data-testid="ri-ledger-dialog">
        <p className="m-0 text-sm text-ink-700">
          {ln.return_no} · Order {ln.order_id} ·{' '}
          {dialog.kind === 'move'
            ? `${String(ln.at_ri)} pc(s) at RI`
            : `${String(max)} pc(s) at the department`}
        </p>
        {dialog.kind === 'move' && dialog.action === 'TO_REPAIR' ? (
          <div>
            <label className="form-label" htmlFor="ri-repair-loc">
              Repair department
            </label>
            <Select
              id="ri-repair-loc"
              value={location}
              options={ledger.repair_locations.map((l) => ({ value: l.id, label: l.name }))}
              onChange={(e) => {
                setLocation(e.target.value);
              }}
            />
          </div>
        ) : null}
        <div>
          <p className="form-label m-0 mb-1" aria-hidden="true">
            {dialog.kind === 'move' ? `Pieces ${where}`.trim() : 'Repaired (OK) – back to RI'}
          </p>
          <QtyStepper
            label={dialog.kind === 'move' ? 'Pieces' : 'Repaired pieces'}
            value={qty}
            max={max}
            onChange={setQty}
          />
        </div>
        {dialog.kind === 'back' ? (
          <div>
            <p className="form-label m-0 mb-1" aria-hidden="true">
              Scrap – to wastage
            </p>
            <QtyStepper
              label="Scrap pieces"
              value={scrap}
              max={max}
              onChange={setScrap}
              tone="danger"
            />
          </div>
        ) : null}
        {total > max ? <p className="form-control__error m-0">At most {max} piece(s).</p> : null}
        <div>
          <label className="form-label" htmlFor="ri-note">
            Note (optional)
          </label>
          <Textarea
            id="ri-note"
            rows={2}
            maxLength={300}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </div>
        {error ? <ErrorState error={error} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
