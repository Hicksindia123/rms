/**
 * DEC-76: E-Commerce unboxing by the unboxing / verifier user.
 *
 * Every return the E-Commerce Executive finished is shown at a glance, per platform and per day.
 * For each order the user splits the received pieces: Good / Fresh → Store (the store acknowledges
 * them), Production / Repair (back to the store after repair) or Damaged / Wastage. Submitting the
 * selected orders of ONE platform creates one E-Commerce Action Sheet (order ids, Qty Received,
 * Qty Issue CN) for Accounts. A "Different Product" is not in the product master: all its pieces
 * are wastage. The server enforces every rule again; labels come from configuration (rule e).
 * DEC-91: an order can hold several products; each product is split on its own, and all products of
 * an order go on the same action sheet together.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ChevronRight, PackageOpen, RefreshCw, Wrench } from 'lucide-react';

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
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { CHOICE_OPTION, CHOICE_STRIP } from './choiceStrip';

import { settlementApi } from './api';
import type { Location, RepairRow, UnboxingQueue, UnboxingRow } from './types';

interface Props {
  canEdit: boolean;
  onOpen: (returnId: string) => void;
  onOpenSheet: (sheetId: string) => void;
}

/** One order id with all its products (the queue rows sharing a return_id). */
interface Order {
  return_id: string;
  return_no: string;
  order_id: string;
  entry_date: string;
  platform_code: string;
  platform_label: string;
  resolution_note: string | null;
  cn_qty: number;
  items: UnboxingRow[];
}

function groupOrders(rows: UnboxingRow[]): Order[] {
  const orders = new Map<string, Order>();
  for (const r of rows) {
    const o = orders.get(r.return_id);
    if (o) {
      o.items.push(r);
      o.cn_qty += r.cn_qty;
    } else {
      orders.set(r.return_id, {
        return_id: r.return_id,
        return_no: r.return_no,
        order_id: r.order_id,
        entry_date: r.entry_date,
        platform_code: r.platform_code,
        platform_label: r.platform_label,
        resolution_note: r.resolution_note,
        cn_qty: r.cn_qty,
        items: [r],
      });
    }
  }
  return [...orders.values()];
}

/** The split of one product. */
interface Draft {
  good: number;
  repair: number;
  wastage: number;
  repairLoc: string;
  note: string;
}

function defaultDraft(r: UnboxingRow): Draft {
  return {
    good: r.is_company_product ? r.qty : 0,
    repair: 0,
    wastage: r.is_company_product ? 0 : r.qty,
    repairLoc: '',
    note: '',
  };
}

function problemOf(r: UnboxingRow, d: Draft): string | null {
  if (d.good + d.repair + d.wastage !== r.qty) {
    return `Store + repair + wastage must be ${String(r.qty)}`;
  }
  if (d.repair > 0 && !d.repairLoc) return 'Choose the repair department';
  return null;
}

export const EcomUnboxingPage: React.FC<Props> = ({ canEdit, onOpen, onOpenSheet }) => {
  const fetcher = useCallback(() => settlementApi.unboxing(), []);
  const query = useApiQuery<UnboxingQueue>(fetcher);
  const [platform, setPlatform] = useState<string>('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  // Orders are included until the user unticks them.
  const [excluded, setExcluded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [repairing, setRepairing] = useState<RepairRow | null>(null);
  const submitKey = useRef(newIdempotencyKey());

  const data = query.data;
  const orders = useMemo(() => groupOrders(data?.rows ?? []), [data]);
  const platforms = useMemo(() => {
    const counts = new Map<string, { label: string; n: number }>();
    for (const r of orders) {
      const c = counts.get(r.platform_code) ?? { label: r.platform_label, n: 0 };
      c.n += 1;
      counts.set(r.platform_code, c);
    }
    return [...counts.entries()].map(([code, v]) => ({ code, ...v }));
  }, [orders]);
  const active = platforms.some((p) => p.code === platform) ? platform : (platforms[0]?.code ?? '');
  const rows = useMemo(() => orders.filter((o) => o.platform_code === active), [orders, active]);
  const byDate = useMemo(() => {
    const groups = new Map<string, Order[]>();
    for (const r of rows) {
      const list = groups.get(r.entry_date) ?? [];
      list.push(r);
      groups.set(r.entry_date, list);
    }
    return [...groups.entries()];
  }, [rows]);

  const draftOf = (r: UnboxingRow): Draft => drafts[r.item_id] ?? defaultDraft(r);
  const setDraft = (r: UnboxingRow, patch: Partial<Draft>) => {
    setDrafts((prev) => ({
      ...prev,
      [r.item_id]: { ...(prev[r.item_id] ?? defaultDraft(r)), ...patch },
    }));
  };
  const label = (code: string, fallback: string) =>
    data?.buckets.find((b) => b.code === code)?.label ?? fallback;

  const chosen = rows.filter((o) => !excluded[o.return_id]);
  const problems = chosen.filter((o) => o.items.some((r) => problemOf(r, draftOf(r))));
  const cnTotal = chosen.reduce((sum, r) => sum + r.cn_qty, 0);
  const activeLabel = platforms.find((p) => p.code === active)?.label ?? '';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const sheet = await settlementApi.unbox(
        active,
        chosen
          .flatMap((o) => o.items)
          .map((r) => {
            const d = draftOf(r);
            return {
              item_id: r.item_id,
              good_qty: d.good,
              repair_qty: d.repair,
              wastage_qty: d.wastage,
              repair_location_id: d.repair > 0 ? d.repairLoc : null,
              note: d.note.trim() || null,
            };
          }),
        submitKey.current,
      );
      submitKey.current = newIdempotencyKey();
      setDrafts({});
      setExcluded({});
      onOpenSheet(sheet.id);
    } catch (err) {
      console.error('Unboxing failed', { platform: active, err });
      setError(toApiError(err));
      submitKey.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-unboxing">
      <PageHeader
        title="E-Commerce Unboxing"
        subtitle="Split each order's pieces between the store, repair and wastage. One platform per action sheet."
        actions={
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
        }
      />

      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the returns" />
      ) : !data ? (
        <LoadingState label="Loading returns…" />
      ) : (
        <>
          {data.rows.length === 0 ? (
            <EmptyState
              title="Nothing to unbox"
              hint="Returns appear here after the E-Commerce Executive records the ticket outcome or the portal check."
            />
          ) : (
            <>
              <div className={CHOICE_STRIP} role="tablist" aria-label="Platform">
                {platforms.map((p) => (
                  <button
                    key={p.code}
                    type="button"
                    role="tab"
                    aria-selected={active === p.code}
                    className={CHOICE_OPTION}
                    data-testid={`unbox-platform-${p.code}`}
                    onClick={() => {
                      setPlatform(p.code);
                    }}
                  >
                    {p.label} ({p.n})
                  </button>
                ))}
              </div>

              {byDate.map(([day, list]) => (
                <section
                  key={day}
                  className="space-y-3"
                  aria-label={`Returns of ${formatDate(day)}`}
                >
                  <h2 className="m-0 text-sm font-semibold text-ink-600">
                    {formatDate(day)} · {list.length} order(s)
                  </h2>
                  <ul className="m-0 list-none space-y-3 p-0">
                    {list.map((o) => {
                      const include = !excluded[o.return_id];
                      const bad = include && o.items.some((r) => problemOf(r, draftOf(r)));
                      return (
                        <li
                          key={o.return_id}
                          className={`space-y-3 rounded-xl border bg-surface p-4 shadow-sm ${
                            bad ? 'border-danger-border' : 'border-border'
                          }`}
                          data-testid={`unbox-${o.return_no}`}
                        >
                          <div className="flex items-start gap-3">
                            {canEdit ? (
                              <input
                                type="checkbox"
                                className="mt-1 h-6 w-6 shrink-0"
                                aria-label={`Include ${o.return_no}`}
                                checked={include}
                                onChange={(e) => {
                                  const on = e.target.checked;
                                  setExcluded((prev) => ({ ...prev, [o.return_id]: !on }));
                                }}
                              />
                            ) : null}
                            <button
                              type="button"
                              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left"
                              onClick={() => {
                                onOpen(o.return_id);
                              }}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="break-all font-semibold">
                                    Order {o.order_id}
                                  </span>
                                  {o.items.length > 1 ? (
                                    <Badge variant="info">{o.items.length} products</Badge>
                                  ) : null}
                                  {o.cn_qty > 0 ? (
                                    <Badge variant="info">Qty Issue CN {o.cn_qty}</Badge>
                                  ) : null}
                                </div>
                                <div className="text-sm text-ink-600">{o.return_no}</div>
                                {o.resolution_note ? (
                                  <div className="break-words text-xs text-foreground-muted">
                                    “{o.resolution_note}”
                                  </div>
                                ) : null}
                              </div>
                              <ChevronRight
                                className="h-5 w-5 shrink-0 text-foreground-muted"
                                aria-hidden="true"
                              />
                            </button>
                          </div>
                          {o.items.map((r) => (
                            <ItemSplit
                              key={r.item_id}
                              row={r}
                              draft={draftOf(r)}
                              editable={canEdit && include}
                              label={label}
                              locations={data.repair_locations}
                              onChange={(patch) => {
                                setDraft(r, patch);
                              }}
                            />
                          ))}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </>
          )}

          <RepairSection
            repairs={data.repairs}
            canEdit={canEdit}
            onOpen={onOpen}
            onRecord={setRepairing}
          />
        </>
      )}

      {error ? <ErrorState error={error} title="Could not create the action sheet" /> : null}

      {canEdit && data && rows.length > 0 ? (
        <div className="sticky bottom-[calc(var(--bottom-bar-h)+env(safe-area-inset-bottom))] z-20 rounded-2xl border border-border bg-surface/95 p-3 shadow-xl shadow-ink-900/10 backdrop-blur sm:bottom-3 sm:p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="m-0 flex-1 text-sm">
              <strong>{activeLabel}</strong> · {chosen.length} order(s) · Qty Issue CN {cnTotal}
              {problems.length > 0 ? (
                <span className="text-danger-fg"> · fix {problems.length} order(s)</span>
              ) : null}
            </p>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={busy || chosen.length === 0 || problems.length > 0}
              data-testid="unbox-submit"
              onClick={() => {
                void submit();
              }}
            >
              <PackageOpen className="h-4 w-4" aria-hidden="true" /> Create action sheet
            </Button>
          </div>
        </div>
      ) : null}

      {repairing ? (
        <RepairBackModal
          row={repairing}
          onClose={() => {
            setRepairing(null);
          }}
          onDone={() => {
            setRepairing(null);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
};

/** One product of the order: what the portal shows, and where its received pieces go. */
function ItemSplit({
  row: r,
  draft: d,
  editable,
  label,
  locations,
  onChange,
}: {
  row: UnboxingRow;
  draft: Draft;
  editable: boolean;
  label: (code: string, fallback: string) => string;
  locations: Location[];
  onChange: (patch: Partial<Draft>) => void;
}) {
  const problem = editable ? problemOf(r, d) : null;
  return (
    <div
      role="group"
      aria-label={r.product_text}
      className="space-y-3 border-t border-border pt-3"
      data-testid={`unbox-item-${String(r.line_no)}`}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words text-sm font-semibold">
            {r.product_text} · Received {r.qty}
          </span>
          <Badge variant={r.cn_qty > 0 ? 'warning' : 'success'}>
            {r.resolution_label} · {r.resolution_qty}
          </Badge>
        </div>
        {r.store_name ? (
          <div className="text-xs text-foreground-muted">Store: {r.store_name}</div>
        ) : null}
      </div>
      {editable ? (
        <>
          {r.is_company_product ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <QtyField
                label={label('TO_STORE', 'Store')}
                value={d.good}
                max={r.qty}
                tone="success"
                testId="unbox-good"
                onChange={(v) => {
                  onChange({ good: v });
                }}
              />
              <QtyField
                label={label('TO_REPAIR', 'Repair')}
                value={d.repair}
                max={r.qty}
                tone="warning"
                testId="unbox-repair"
                onChange={(v) => {
                  onChange({ repair: v });
                }}
              />
              <QtyField
                label={label('WASTAGE', 'Wastage')}
                value={d.wastage}
                max={r.qty}
                tone="danger"
                testId="unbox-wastage"
                onChange={(v) => {
                  onChange({ wastage: v });
                }}
              />
            </div>
          ) : (
            <p className="m-0 text-sm text-ink-600">
              Not our product: all {r.qty} piece(s) are recorded as {label('WASTAGE', 'wastage')}.
            </p>
          )}
          {d.repair > 0 ? (
            <Select
              id={`repair-loc-${r.item_id}`}
              aria-label="Repair department"
              placeholder="-- Repair department --"
              options={locations.map((l) => ({ value: l.id, label: l.name }))}
              value={d.repairLoc}
              onChange={(e) => {
                onChange({ repairLoc: e.target.value });
              }}
            />
          ) : null}
          <Textarea
            aria-label={`Note for ${r.return_no} ${r.product_text}`}
            placeholder="Note (optional)"
            rows={1}
            maxLength={300}
            value={d.note}
            onChange={(e) => {
              onChange({ note: e.target.value });
            }}
          />
          {problem ? (
            <p className="form-control__error m-0" role="alert">
              {problem}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function QtyField({
  label,
  value,
  max,
  tone,
  testId,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  tone: 'success' | 'warning' | 'danger';
  testId: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1" data-testid={testId}>
      <span className="block text-xs font-medium text-ink-600">{label}</span>
      <QtyStepper value={value} max={max} tone={tone} label={label} onChange={onChange} />
    </div>
  );
}

function RepairSection({
  repairs,
  canEdit,
  onOpen,
  onRecord,
}: {
  repairs: RepairRow[];
  canEdit: boolean;
  onOpen: (returnId: string) => void;
  onRecord: (r: RepairRow) => void;
}) {
  return (
    <section className="space-y-3" aria-label="Pieces at repair">
      <h2 className="m-0 flex items-center gap-2 text-base font-semibold">
        <Wrench className="h-4 w-4" aria-hidden="true" /> At repair ({repairs.length})
      </h2>
      {repairs.length === 0 ? (
        <p className="m-0 text-sm text-foreground-muted">
          No E-Commerce piece is at a repair department.
        </p>
      ) : (
        <ul className="m-0 list-none space-y-2 p-0">
          {repairs.map((r) => (
            <li
              key={r.repair_id}
              className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3 sm:flex-row sm:items-center"
              data-testid={`repair-${r.return_no}`}
            >
              <button
                type="button"
                className="min-h-[44px] min-w-0 flex-1 border-0 bg-transparent p-0 text-left"
                onClick={() => {
                  onOpen(r.return_id);
                }}
              >
                <div className="font-semibold">
                  {r.platform_label} · Order {r.order_id}
                </div>
                <div className="break-words text-sm text-ink-600">
                  {r.product_text} · {r.qty_sent} pc(s) at {r.location_name} since{' '}
                  {formatDateTime(r.sent_at)}
                </div>
              </button>
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  data-testid="repair-record"
                  onClick={() => {
                    onRecord(r);
                  }}
                >
                  Record back from repair
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RepairBackModal({
  row,
  onClose,
  onDone,
}: {
  row: RepairRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const [ok, setOk] = useState(row.qty_sent);
  const [note, setNote] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const scrap = row.qty_sent - ok;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await settlementApi.repairReturn(
        row.repair_id,
        { qty_ok: ok, qty_scrap: scrap, note: note.trim() || null },
        key.current,
      );
      onDone();
    } catch (err) {
      console.error('Recording the repair return failed', { repairId: row.repair_id, err });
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
      title={`Back from repair · Order ${row.order_id}`}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="min-h-[44px]"
            disabled={busy}
            data-testid="repair-save"
            onClick={() => {
              void save();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="m-0 text-sm text-ink-600">
          {row.qty_sent} pc(s) sent to {row.location_name}. OK pieces go to the store (the store
          acknowledges them); the rest are scrapped.
        </p>
        <div className="space-y-1">
          <span className="block text-xs font-medium">OK (to the store)</span>
          <QtyStepper
            value={ok}
            max={row.qty_sent}
            tone="success"
            label="OK pieces"
            onChange={setOk}
          />
        </div>
        <p className="m-0 text-sm">Scrap: {scrap}</p>
        <Textarea
          aria-label="Note"
          placeholder="Note (optional)"
          rows={2}
          maxLength={300}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
        {error ? <ErrorState error={error} title="Could not save" /> : null}
      </div>
    </Modal>
  );
}
