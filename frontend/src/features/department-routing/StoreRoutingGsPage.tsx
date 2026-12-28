/**
 * Phase P7 (DEC-67; Q14, Q29): the Intermediate Store user routes ITS lines of one goods slip, per
 * item + current condition, to departments (labels from the DEC-59 department masters under the
 * goods slip's profile version). A condition can be split across departments. Saving is the issue:
 * one Department Issue Note (DIN) per department, the stock leaves the store now; "Issue to Store"
 * (no work) moves no stock and is ready for analysis.
 *
 * By default only the user's own items show; "Show all items of this GS" adds the other stores'
 * items read-only, with their store name.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Printer, ShieldCheck, Wand2 } from 'lucide-react';

import { Badge, Button, EmptyState, ErrorState, LoadingState, Modal } from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { StatusChip } from '@/features/goods-slips/display';

import { departmentRoutingApi } from './api';
import { StoreProgressChip } from './storeRoutingDisplay';
import type {
  StoreRoutingGs,
  StoreRoutingItem,
  StoreRoutingLineIn,
  StoreRoutingResult,
} from './types';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenGs: (gsId: string) => void;
  onOpenPrint: (routingId: string) => void;
  /** DEC-68 (P8): open "Receive from Departments" for this GS (users who may receive). */
  onReceive?: (gsId: string) => void;
}

/** DIN statuses with pieces still at the department (system statuses, not options). */
const OPEN_DIN = new Set(['DISPATCHED', 'PARTIALLY_RECEIVED']);

interface Row {
  key: string;
  bucketId: string | null;
  label: string;
  current: number;
  free: number;
  /** DEC-78: suggested department of the condition (one of the allowed departments). */
  defaultDept: string | null;
  /** DEC-96: department (+ reason) fixed by a system rule. */
  fixedDept: string | null;
  fixedReason: string | null;
}

/** Rows to route: the item's current conditions, or "All pieces" for an item without a split. */
function rowsFor(it: StoreRoutingItem): Row[] {
  if (it.conditions.length === 0) {
    return [
      {
        key: `${it.item_id}|`,
        bucketId: null,
        label: 'All pieces',
        current: it.received_qty,
        free: it.routable_qty,
        defaultDept: null,
        fixedDept: null,
        fixedReason: null,
      },
    ];
  }
  return it.conditions.map((c) => ({
    key: `${it.item_id}|${c.field_id}`,
    bucketId: c.field_id,
    label: c.field_label,
    current: c.current_qty,
    free: c.routable_qty,
    defaultDept:
      c.default_department_field_id &&
      it.allowed_departments.some((d) => d.field_id === c.default_department_field_id)
        ? c.default_department_field_id
        : null,
    fixedDept: c.fixed_department_field_id ?? null,
    fixedReason: c.fixed_sub_reason_code ?? null,
  }));
}

/**
 * DEC-101: rows a system rule routes (e.g. Visually Ok Digital Thermometers -> Technician,
 * reason Inspection) are filled in when the goods slip loads: the store only reviews them. Only
 * the rows of the store being routed, and only rows the user has not entered yet.
 */
function fixedPrefill(
  d: StoreRoutingGs,
  storeId: string | null,
): { qty: Record<string, number>; reason: Record<string, string> } {
  const mine = d.stores.filter((x) => x.is_mine && x.status === 'ROUTING_PENDING');
  const store = mine.find((x) => x.store_id === storeId) ?? mine[0] ?? null;
  const qty: Record<string, number> = {};
  const reason: Record<string, string> = {};
  if (!store) return { qty, reason };
  for (const it of d.items) {
    if (!it.is_mine || it.store?.id !== store.store_id || it.routable_qty <= 0) continue;
    for (const r of rowsFor(it)) {
      if (r.free <= 0 || !r.fixedDept || r.defaultDept !== r.fixedDept) continue;
      const cell = `${r.key}|${r.fixedDept}`;
      qty[cell] = r.free;
      if (r.fixedReason) reason[cell] = r.fixedReason;
    }
  }
  return { qty, reason };
}

/** Add prefilled cells for rows the user has not touched. */
function mergeUntouched<T>(prev: Record<string, T>, add: Record<string, T>): Record<string, T> {
  const next = { ...prev };
  for (const [cell, v] of Object.entries(add)) {
    const row = cell.split('|').slice(0, 2).join('|');
    if (!Object.keys(prev).some((k) => k.startsWith(`${row}|`))) next[cell] = v;
  }
  return next;
}

const card = 'rounded-card border border-border bg-surface p-3 shadow-xs sm:p-4';

interface UndoProps {
  undoing: { id: string; reason: string } | null;
  busy: boolean;
  onStart: (id: string) => void;
  onReason: (reason: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Routed lines of an item; Q32: the store may undo its own "Issue to Store" lines. */
const RoutedLines: React.FC<{ item: StoreRoutingItem; undo: UndoProps }> = ({ item, undo }) =>
  item.routed.length === 0 ? null : (
    <ul className="mt-2 list-none space-y-1 p-0 text-xs text-ink-700" aria-label="Routed">
      {item.routed.map((l) => {
        const canUndo = item.undoable_line_ids.includes(l.id);
        const open = undo.undoing?.id === l.id;
        return (
          <li key={l.id} className="break-words">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {l.source_bucket_label ?? 'All pieces'} → <strong>{l.department_label}</strong> ·{' '}
                {l.qty} pcs
                {l.routing_no ? ` · ${l.routing_no}` : l.is_no_work ? ' · no work' : ''}
              </span>
              {canUndo && !open ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-[44px]"
                  onClick={() => {
                    undo.onStart(l.id);
                  }}
                >
                  Undo
                </Button>
              ) : null}
            </div>
            {open ? (
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <label className="sr-only" htmlFor={`undo-reason-${l.id}`}>
                  Reason for undoing
                </label>
                <input
                  id={`undo-reason-${l.id}`}
                  type="text"
                  value={undo.undoing?.reason ?? ''}
                  placeholder="Reason (required)"
                  onChange={(e) => {
                    undo.onReason(e.target.value);
                  }}
                  className="min-h-[44px] flex-1 rounded-control border border-border-strong bg-surface px-3 text-xs text-ink-900"
                />
                <Button
                  type="button"
                  variant="danger"
                  className="min-h-[44px]"
                  disabled={undo.busy || (undo.undoing?.reason.trim().length ?? 0) < 3}
                  isLoading={undo.busy}
                  onClick={undo.onConfirm}
                >
                  Confirm undo
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={undo.onCancel}
                >
                  Keep
                </Button>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

export const StoreRoutingGsPage: React.FC<Props> = ({
  gsId,
  onBack,
  onOpenGs,
  onOpenPrint,
  onReceive,
}) => {
  const [data, setData] = useState<StoreRoutingGs | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [storeId, setStoreId] = useState<string | null>(null);
  const storeIdRef = useRef<string | null>(null);
  // qty per `${itemId}|${bucketId}|${deptId}`
  const [qty, setQty] = useState<Record<string, number>>({});
  // DEC-92: sub-reason per cell (department with sub-reasons: Technician, Production).
  const [reason, setReason] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<StoreRoutingResult | null>(null);
  const [undoing, setUndoing] = useState<{ id: string; reason: string } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState<ApiError | null>(null);

  const confirmUndo = () => {
    if (!undoing) return;
    setUndoBusy(true);
    setUndoError(null);
    departmentRoutingApi
      .undoStoreLine(undoing.id, undoing.reason.trim())
      .then((d) => {
        setData(d);
        setUndoing(null);
        setResult(null);
      })
      .catch((err: unknown) => {
        setUndoError(toApiError(err));
      })
      .finally(() => {
        setUndoBusy(false);
      });
  };
  const undoProps: UndoProps = {
    undoing,
    busy: undoBusy,
    onStart: (id) => {
      setUndoError(null);
      setUndoing({ id, reason: '' });
    },
    onReason: (reason) => {
      setUndoing((u) => (u ? { ...u, reason } : u));
    },
    onConfirm: confirmUndo,
    onCancel: () => {
      setUndoing(null);
    },
  };
  // G-16: one key per routing; a retry after a network error reuses it (never issues twice).
  const idemKey = useRef(newIdempotencyKey());

  const [reloadKey, setReloadKey] = useState(0);

  // State changes only in the request callbacks (the triggers set `loading`).
  useEffect(() => {
    let active = true;
    departmentRoutingApi
      .getStoreGs(gsId)
      .then((d) => {
        if (active) {
          setData(d);
          setError(null);
          // DEC-101: fixed-rule rows are routed by default (the store reviews them).
          const pre = fixedPrefill(d, storeIdRef.current);
          setQty((prev) => mergeUntouched(prev, pre.qty));
          setReason((prev) => mergeUntouched(prev, pre.reason));
        }
      })
      .catch((err: unknown) => {
        if (active) setError(toApiError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [gsId, reloadKey]);

  const load = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  // Stores the user may route now (a Super Admin may see several).
  const myStores = useMemo(
    () => (data ? data.stores.filter((s) => s.is_mine && s.status === 'ROUTING_PENDING') : []),
    [data],
  );
  const activeStore = myStores.find((s) => s.store_id === storeId) ?? myStores[0] ?? null;
  const hasMine = data ? data.items.some((i) => i.is_mine) : false;
  const visible = data ? data.items.filter((i) => showAll || !hasMine || i.is_mine) : [];
  const editable = (it: StoreRoutingItem) =>
    activeStore !== null &&
    it.is_mine &&
    it.store?.id === activeStore.store_id &&
    it.routable_qty > 0;

  const sums = useMemo(() => {
    const row: Record<string, number> = {};
    const item: Record<string, number> = {};
    for (const [k, v] of Object.entries(qty)) {
      const [itemId = '', bucket = ''] = k.split('|');
      row[`${itemId}|${bucket}`] = (row[`${itemId}|${bucket}`] ?? 0) + v;
      item[itemId] = (item[itemId] ?? 0) + v;
    }
    return { row, item };
  }, [qty]);

  const editItems = data ? data.items.filter(editable) : [];
  const over =
    editItems.some((it) => (sums.item[it.item_id] ?? 0) > it.routable_qty) ||
    editItems.some((it) => rowsFor(it).some((r) => (sums.row[r.key] ?? 0) > r.free));
  const total = Object.values(qty).reduce((a, b) => a + b, 0);
  const subReasonsOf = (deptId: string): Array<{ code: string; label: string }> => {
    for (const it of editItems) {
      const d = it.allowed_departments.find((x) => x.field_id === deptId);
      if (d) return d.sub_reasons ?? [];
    }
    return [];
  };
  // DEC-92: every routed cell of a department with sub-reasons names one.
  const reasonMissing = Object.keys(qty).some(
    (k) => subReasonsOf(k.split('|')[2] ?? '').length > 0 && !reason[k],
  );

  const setCell = (cellKey: string, raw: string) => {
    const n = parseInt(raw, 10);
    setQty((prev) => {
      const rest = Object.fromEntries(Object.entries(prev).filter(([k]) => k !== cellKey));
      return isNaN(n) || n <= 0 ? rest : { ...rest, [cellKey]: n };
    });
  };

  /** DEC-78: route a whole row to its suggested department (the user may still change it). */
  const routeRowTo = (r: Row, deptId: string) => {
    setQty((prev) => {
      const rest = Object.fromEntries(
        Object.entries(prev).filter(([k]) => !k.startsWith(`${r.key}|`)),
      );
      return r.free > 0 ? { ...rest, [`${r.key}|${deptId}`]: r.free } : rest;
    });
    // DEC-96: a fixed reason comes with its fixed department.
    const fixedReason = r.fixedReason;
    if (fixedReason && deptId === r.fixedDept) {
      setReason((prev) => ({ ...prev, [`${r.key}|${deptId}`]: fixedReason }));
    }
  };
  const suggestedRows = editItems.flatMap((it) =>
    rowsFor(it).filter((r) => r.free > 0 && r.defaultDept !== null),
  );
  const applySuggested = () => {
    const prefixes = suggestedRows.map((r) => `${r.key}|`);
    setQty((prev) => {
      const next: Record<string, number> = Object.fromEntries(
        Object.entries(prev).filter(([k]) => !prefixes.some((p) => k.startsWith(p))),
      );
      for (const r of suggestedRows) {
        if (r.defaultDept) next[`${r.key}|${r.defaultDept}`] = r.free;
      }
      return next;
    });
    const fixedReasons = suggestedRows.flatMap((r) =>
      r.fixedReason && r.fixedDept && r.defaultDept === r.fixedDept
        ? [[`${r.key}|${r.fixedDept}`, r.fixedReason] as const]
        : [],
    );
    if (fixedReasons.length > 0) {
      setReason((prev) => ({ ...prev, ...Object.fromEntries(fixedReasons) }));
    }
  };

  const deptLabel = (deptId: string): { label: string; noWork: boolean } => {
    for (const it of editItems) {
      const d = it.allowed_departments.find((x) => x.field_id === deptId);
      if (d) return { label: d.label, noWork: d.is_no_work };
    }
    return { label: deptId, noWork: false };
  };

  const summary = useMemo(() => {
    const byDept = new Map<string, number>();
    for (const [k, v] of Object.entries(qty)) {
      const dept = k.split('|')[2] ?? '';
      byDept.set(dept, (byDept.get(dept) ?? 0) + v);
    }
    return [...byDept.entries()];
  }, [qty]);

  const submit = () => {
    if (!activeStore) return;
    const lines: StoreRoutingLineIn[] = Object.entries(qty).map(([k, v]) => {
      const [itemId = '', bucket = '', dept = ''] = k.split('|');
      return {
        gs_item_id: itemId,
        source_bucket_field_id: bucket || null,
        department_field_id: dept,
        qty: v,
        ...(reason[k] ? { sub_reason_code: reason[k] } : {}),
      };
    });
    setBusy(true);
    setSubmitError(null);
    departmentRoutingApi
      .routeStoreGoods(gsId, { store_id: activeStore.store_id, lines }, idemKey.current)
      .then((res) => {
        setResult(res);
        setQty({});
        setReason({});
        setConfirming(false);
        idemKey.current = newIdempotencyKey();
        load();
      })
      .catch((err: unknown) => {
        setSubmitError(toApiError(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (loading && !data) return <LoadingState label="Loading the goods slip…" />;
  if (error && !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-3 p-4 sm:p-6">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Department Routing
        </Button>
        <ErrorState error={error} onRetry={load} title="Could not load the goods slip" />
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6" data-testid="store-routing-gs">
      <PageHeader
        title={`Department Routing · ${data.gs_no}`}
        subtitle={`${data.party_name ?? '—'}${data.station_name ? ` · ${data.station_name}` : ''}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={onBack}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              onClick={() => {
                onOpenGs(data.gs_id);
              }}
            >
              Open goods slip
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <StatusChip status={data.status} />
        {data.stores.map((p) => (
          <StoreProgressChip key={p.store_id} p={p} />
        ))}
      </div>

      {result ? (
        <div
          role="status"
          className="rounded-card border border-success-border bg-success-soft p-4 text-sm text-success-fg"
        >
          <p className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> Routing saved for{' '}
            {result.store.store_name}
          </p>
          <p className="mt-1">
            {result.dins.length > 0
              ? `${String(result.dins.length)} Department Issue Note(s) created; print them for the departments.`
              : 'No goods left the store.'}
            {result.no_work_qty > 0
              ? ` ${String(result.no_work_qty)} pc(s) stay in the store (no work).`
              : ''}
          </p>
          {result.dins.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {result.dins.map((d) => (
                <Button
                  key={d.id}
                  data-testid="din-print"
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={() => {
                    onOpenPrint(d.id);
                  }}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" /> {d.routing_no} ·{' '}
                  {d.department_label}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? <ErrorState error={error} onRetry={load} title="Could not refresh" /> : null}
      {undoError ? <ErrorState error={undoError} title="The line was not undone" /> : null}

      {myStores.length > 1 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Route for store">
          {myStores.map((s) => (
            <button
              key={s.store_id}
              type="button"
              aria-pressed={activeStore?.store_id === s.store_id}
              onClick={() => {
                setStoreId(s.store_id);
                storeIdRef.current = s.store_id;
                const pre = fixedPrefill(data, s.store_id);
                setQty(pre.qty);
                setReason(pre.reason);
              }}
              className={`min-h-[44px] rounded-control px-4 text-sm font-semibold ${
                activeStore?.store_id === s.store_id
                  ? 'bg-brand-600 text-primary-foreground'
                  : 'border border-border-strong bg-surface text-ink-700'
              }`}
            >
              {s.store_name}
            </button>
          ))}
        </div>
      ) : null}

      {hasMine && data.items.some((i) => !i.is_mine) ? (
        <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm text-ink-700">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={showAll}
            onChange={(e) => {
              setShowAll(e.target.checked);
            }}
          />
          Show all items of this GS (other stores, read-only)
        </label>
      ) : null}

      {suggestedRows.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-card border border-brand-200 bg-brand-50/60 p-3 text-sm text-brand-900 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            Each condition has a suggested department. Use them, then change any quantity you want.
          </span>
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            data-testid="apply-suggested"
            onClick={applySuggested}
          >
            Use suggested departments
          </Button>
        </div>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState title="No items to show" />
      ) : (
        <ul className="m-0 list-none p-0 space-y-3" aria-label="Items">
          {visible.map((it) => {
            const canEdit = editable(it);
            const itemOver = (sums.item[it.item_id] ?? 0) > it.routable_qty;
            return (
              <li
                key={it.item_id}
                className={`${card} ${it.is_mine ? '' : 'opacity-70'}`}
                data-testid={`routing-item-${String(it.line_no)}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="break-words text-sm font-semibold text-ink-900">
                      #{it.line_no} {it.sku_code ? `${it.sku_code} · ` : ''}
                      {it.item_name}
                    </div>
                    <div className="text-xs text-foreground-muted">
                      {it.received_qty} pcs · to route {it.routable_qty} · at departments{' '}
                      {it.at_departments_qty}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {it.store ? (
                      <Badge variant={it.is_mine ? 'info' : 'neutral'}>{it.store.name}</Badge>
                    ) : null}
                    {!it.acknowledged ? <Badge variant="neutral">Not acknowledged</Badge> : null}
                  </div>
                </div>
                {itemOver ? (
                  <p role="alert" className="mt-1 text-xs font-medium text-danger-fg">
                    More than the {it.routable_qty} pcs still to route.
                  </p>
                ) : null}

                {canEdit ? (
                  it.allowed_departments.length === 0 ? (
                    <p className="mt-2 text-xs text-foreground-muted">
                      No departments are enabled for this product (Admin → Field Profiles).
                    </p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {rowsFor(it)
                        .filter((r) => r.free > 0)
                        .map((r) => {
                          const used = sums.row[r.key] ?? 0;
                          const rowOver = used > r.free;
                          return (
                            <fieldset key={r.key} className="rounded-control bg-raised p-3">
                              <legend className="sr-only">
                                {r.label} of item {it.line_no}
                              </legend>
                              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                                <span className="font-semibold text-ink-800">
                                  {r.label}
                                  <span className="font-normal text-foreground-muted">
                                    {' '}
                                    · {r.current} pcs
                                  </span>
                                </span>
                                <span
                                  className={
                                    rowOver
                                      ? 'font-semibold text-danger-fg'
                                      : 'text-foreground-muted'
                                  }
                                >
                                  {used} of {r.free} routed
                                </span>
                              </div>
                              {r.defaultDept ? (
                                <button
                                  type="button"
                                  className="mt-2 min-h-[44px] w-full rounded-control border border-dashed border-brand-300 px-3 text-left text-xs font-medium text-brand-700 hover:bg-brand-50"
                                  onClick={() => {
                                    if (r.defaultDept) routeRowTo(r, r.defaultDept);
                                  }}
                                >
                                  All {r.free} pcs → {r.fixedDept ? 'fixed' : 'suggested'}:{' '}
                                  <strong>
                                    {it.allowed_departments.find(
                                      (d) => d.field_id === r.defaultDept,
                                    )?.label ?? ''}
                                  </strong>
                                </button>
                              ) : null}
                              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {(r.fixedDept
                                  ? it.allowed_departments.filter((d) => d.field_id === r.fixedDept)
                                  : it.allowed_departments
                                ).map((d) => {
                                  const cellKey = `${r.key}|${d.field_id}`;
                                  const lockedReason =
                                    d.field_id === r.fixedDept ? r.fixedReason : null;
                                  const inputId = `route-${cellKey}`;
                                  return (
                                    <div
                                      key={d.field_id}
                                      className="flex flex-wrap items-center justify-between gap-2"
                                    >
                                      <label
                                        htmlFor={inputId}
                                        className="min-w-0 text-xs text-ink-700"
                                      >
                                        {d.label}
                                        {d.field_id === r.defaultDept ? (
                                          <span className="ml-1 inline-block rounded-full bg-brand-100 px-1.5 text-[10px] font-semibold text-brand-700">
                                            {d.field_id === r.fixedDept
                                              ? 'Fixed by system rule'
                                              : 'Suggested'}
                                          </span>
                                        ) : null}
                                        {d.is_no_work ? (
                                          <span className="block text-[10px] text-success-fg">
                                            no work · stays in store
                                          </span>
                                        ) : null}
                                      </label>
                                      <input
                                        id={inputId}
                                        type="number"
                                        inputMode="numeric"
                                        min={0}
                                        max={r.free}
                                        value={qty[cellKey] ?? ''}
                                        placeholder="0"
                                        onChange={(e) => {
                                          setCell(cellKey, e.target.value);
                                          if (lockedReason) {
                                            setReason((prev) => ({
                                              ...prev,
                                              [cellKey]: lockedReason,
                                            }));
                                          }
                                        }}
                                        className="min-h-[44px] w-20 shrink-0 rounded-control border border-border-strong bg-surface px-2 text-right text-sm font-semibold text-ink-900 focus:border-brand-500 focus:outline-none"
                                      />
                                      {(d.sub_reasons ?? []).length > 0 &&
                                      (qty[cellKey] ?? 0) > 0 ? (
                                        <select
                                          aria-label={`Reason for ${d.label}`}
                                          value={reason[cellKey] ?? ''}
                                          disabled={lockedReason !== null}
                                          onChange={(e) => {
                                            setReason((prev) => ({
                                              ...prev,
                                              [cellKey]: e.target.value,
                                            }));
                                          }}
                                          className="basis-full min-h-[44px] w-full rounded-control border border-border-strong bg-surface px-2 text-sm text-ink-900 focus:border-brand-500 focus:outline-none"
                                        >
                                          <option value="">Reason…</option>
                                          {(d.sub_reasons ?? [])
                                            .filter(
                                              (sr) => !lockedReason || sr.code === lockedReason,
                                            )
                                            .map((sr) => (
                                              <option key={sr.code} value={sr.code}>
                                                {sr.label}
                                                {sr.books_mercury_ledger
                                                  ? ' (mercury ledger, not dispatched)'
                                                  : ''}
                                              </option>
                                            ))}
                                        </select>
                                      ) : null}
                                    </div>
                                  );
                                })}
                              </div>
                            </fieldset>
                          );
                        })}
                    </div>
                  )
                ) : null}
                <RoutedLines item={it} undo={undoProps} />
              </li>
            );
          })}
        </ul>
      )}

      {data.dins.length > 0 ? (
        <section className={card} aria-label="Department Issue Notes">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink-900">Department Issue Notes</h2>
            {onReceive &&
            data.dins.some(
              (d) =>
                OPEN_DIN.has(d.status) &&
                data.stores.some((s) => s.is_mine && s.store_id === d.store_id),
            ) ? (
              <Button
                type="button"
                size="sm"
                className="min-h-[44px]"
                onClick={() => {
                  onReceive(data.gs_id);
                }}
              >
                Receive from departments
              </Button>
            ) : null}
          </div>
          <ul className="mt-2 list-none p-0 space-y-2">
            {data.dins.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="min-w-0 break-words">
                  <strong>{d.routing_no}</strong> · {d.department_label}
                  {d.store_code ? ` · ${d.store_code}` : ''} · sent {d.qty_sent}, back{' '}
                  {d.qty_received}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-[44px]"
                  onClick={() => {
                    onOpenPrint(d.id);
                  }}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" /> Print
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {editItems.length > 0 ? (
        <div className="rounded-card border border-border bg-surface p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="flex items-center gap-1.5 text-xs text-ink-700">
              <ShieldCheck className="h-4 w-4 shrink-0 text-success-fg" aria-hidden="true" />
              Routing {total} pcs. Saving issues the goods (DIN) and moves the stock.
              {reasonMissing ? (
                <span className="font-medium text-warning-fg" data-testid="route-reason-missing">
                  {' '}
                  Choose the reason for each Technician / Production line.
                </span>
              ) : null}
            </span>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={total === 0 || over || reasonMissing}
              onClick={() => {
                setSubmitError(null);
                setConfirming(true);
              }}
            >
              Save routing
            </Button>
          </div>
        </div>
      ) : null}

      <Modal
        isOpen={confirming}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
        title="Save routing and issue the goods?"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Back
            </Button>
            <Button type="button" className="min-h-[44px]" isLoading={busy} onClick={submit}>
              Save &amp; issue
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p>
            {activeStore?.store_name}: the pieces below leave the store now, one Department Issue
            Note per department. Pieces marked “no work” stay in the store.
          </p>
          <ul className="m-0 list-none p-0 space-y-1">
            {summary.map(([dept, n]) => {
              const d = deptLabel(dept);
              return (
                <li key={dept} className="flex justify-between gap-2">
                  <span>
                    {d.label}
                    {d.noWork ? ' (no work)' : ''}
                  </span>
                  <strong>{n} pcs</strong>
                </li>
              );
            })}
          </ul>
          {submitError ? (
            <ErrorState error={submitError} title="The routing was not saved" />
          ) : null}
        </div>
      </Modal>
    </div>
  );
};
