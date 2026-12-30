/**
 * Phase P5 (DEC-65; DEC-92 Intermediate Store RI): the "Pending Transfer Slip" screen. Goods slips whose
 * categorisation is locked are listed with their items (read-only). The RM selects one or more
 * (or all) and generates ONE transfer slip (DEC-110) with a part per Intermediate Store: each
 * store receives only its own part. Or the RM sends an Edit Request (reason) to
 * Management / Super Admin; that GS cannot be selected until the request is resolved.
 * The second tab lists the generated slips (history, including voided ones).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FileDown,
  FileText,
  Inbox,
  MessageSquareWarning,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  Field,
  Input,
  LoadingState,
  Modal,
  Select,
  StickyActionBar,
  Tabs,
  Textarea,
} from '@/components/ui';
import { PageHeader, QueueLayout } from '@/components/erp';
import { newIdempotencyKey } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import {
  type GenerateResult,
  type PendingGs,
  type SlipStatus,
  type SlipSummary,
  bySheet,
  slipErrorMessage,
  transferSlipsApi,
} from './api';
import { SlipStatusBadge } from './SlipStatusBadge';

interface Props {
  canGenerate: boolean;
  onOpenGs: (gsId: string) => void;
  onOpenSlip: (slipId: string) => void;
  /** DEC-92: open RI's Allowed / Not Allowed screen of a goods slip. */
  onOpenVerdict?: (gsId: string) => void;
}

/** DEC-92: a goods slip waits for RI's Allowed / Not Allowed before its transfer slip. */
const awaitsVerdict = (gs: PendingGs): boolean =>
  Boolean(gs.verdict_required) && !gs.verdict_finalised;
const isBlocked = (gs: PendingGs): boolean => Boolean(gs.open_edit_request) || awaitsVerdict(gs);

/** Error with the request id (slipErrorMessage appends it) and an optional retry. */
function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Callout
      tone="danger"
      role="alert"
      {...(onRetry
        ? {
            actions: (
              <Button type="button" variant="outline" onClick={onRetry}>
                Retry
              </Button>
            ),
          }
        : {})}
    >
      <span className="break-words font-medium">{message}</span>
    </Callout>
  );
}

/** Empty list: same look as the kit EmptyState, keeping the h3 title the screen always had. */
function EmptyBox({ title, hint }: { title: string; hint?: string }) {
  return (
    <Card className="flex flex-col items-center px-6 py-10 text-center">
      <Inbox className="mb-2 h-10 w-10 text-foreground-muted" aria-hidden="true" />
      <h3 className="m-0 text-sm font-semibold text-ink-900">{title}</h3>
      {hint ? <p className="m-0 mt-1 text-sm text-foreground-muted">{hint}</p> : null}
    </Card>
  );
}

/** Pieces of the GS not yet on a live slip, per store (what a generation would hand over). */
function openQtyByStore(gs: PendingGs): Map<string, { name: string; qty: number }> {
  const out = new Map<string, { name: string; qty: number }>();
  for (const ln of gs.lines) {
    if (ln.on_slip_no || !ln.store || ln.received_qty <= 0) continue;
    const cur = out.get(ln.store.code) ?? { name: ln.store.name, qty: 0 };
    cur.qty += ln.received_qty;
    out.set(ln.store.code, cur);
  }
  return out;
}

const GsItems: React.FC<{ gs: PendingGs }> = ({ gs }) => (
  <ul
    className="m-0 list-none divide-y divide-border rounded-control border border-border p-0 text-xs"
    data-testid="pending-gs-items"
  >
    {gs.lines.map((ln) => (
      <li key={ln.item_id} className="px-3 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="min-w-0 break-words font-semibold text-ink-900">
            #{ln.line_no} {ln.product_code ? `${ln.product_code} · ` : ''}
            {ln.product_name}
          </span>
          <span className="shrink-0 tabular-nums text-foreground-muted">
            Doc {ln.documented_qty} · Physical <b>{ln.received_qty}</b>
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {ln.store ? <Badge variant="info">{ln.store.name}</Badge> : null}
          {ln.on_slip_no ? <Badge variant="neutral">On {ln.on_slip_no}</Badge> : null}
          {ln.buckets.map((b) => (
            <span
              key={`${ln.item_id}-${b.field_code ?? b.label}`}
              className="rounded-full bg-neutral-soft px-2 py-0.5 text-ink-700"
            >
              {b.label}: {b.qty}
            </span>
          ))}
        </div>
      </li>
    ))}
  </ul>
);

/** Mounted per GS (keyed by the parent), so each request starts empty with its own key. */
const EditRequestModal: React.FC<{
  gs: PendingGs;
  onClose: () => void;
  onSent: () => void;
}> = ({ gs, onClose, onSent }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  const valid = reason.trim().length >= 3;
  const send = () => {
    setBusy(true);
    setError(null);
    transferSlipsApi
      .requestEdit(gs.gs_id, reason.trim(), keyRef.current)
      .then(() => {
        onSent();
      })
      .catch((err: unknown) => {
        setError(slipErrorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Send Edit Request · ${gs.gs_no}`}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={send}
            disabled={!valid || busy}
            isLoading={busy}
          >
            Send to Management
          </Button>
        </>
      }
    >
      <div className="grid gap-3 text-sm">
        <p className="m-0 text-foreground-muted">
          Management and Super Admin are notified. This goods slip stays off the transfer slips
          until they edit it or reject the request.
        </p>
        <Field id="edit-request-reason" label="What should be corrected?">
          {(control) => (
            <Textarea
              {...control}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
              rows={4}
              maxLength={2000}
            />
          )}
        </Field>
        {error ? <ErrorBox message={error} /> : null}
      </div>
    </Modal>
  );
};

const PendingTab: React.FC<Props> = ({ canGenerate, onOpenGs, onOpenSlip, onOpenVerdict }) => {
  const [rows, setRows] = useState<PendingGs[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [party, setParty] = useState('');
  const [store, setStore] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [requestFor, setRequestFor] = useState<PendingGs | null>(null);
  // G-16: one key per selection; a retry of the same selection replays the first result.
  const keyRef = useRef<{ sel: string; key: string } | null>(null);

  useEffect(() => {
    let active = true;
    transferSlipsApi
      .pending()
      .then((data) => {
        if (!active) return;
        setRows(data);
        setError(null);
        setSelected((prev) => new Set([...prev].filter((id) => data.some((g) => g.gs_id === id))));
      })
      .catch((err: unknown) => {
        if (active) setError(slipErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const refresh = () => {
    setLoading(true);
    setReload((k) => k + 1);
  };

  const parties = useMemo(
    () =>
      [...new Map(rows.map((r) => [r.party_id ?? '', r.party_name ?? '—'])).entries()].sort(
        (a, b) => a[1].localeCompare(b[1]),
      ),
    [rows],
  );
  const stores = useMemo(
    () =>
      [
        ...new Map(rows.flatMap((r) => r.stores.map((s) => [s.code, s.name] as const))).entries(),
      ].sort(),
    [rows],
  );
  const visible = useMemo(
    () =>
      rows.filter((r) => {
        if (party && (r.party_id ?? '') !== party) return false;
        if (store && !r.stores.some((s) => s.code === store)) return false;
        const day = r.locked_at ? r.locked_at.slice(0, 10) : '';
        if (from && day < from) return false;
        if (to && day > to) return false;
        return true;
      }),
    [rows, party, store, from, to],
  );
  const selectable = visible.filter((r) => !isBlocked(r));
  const chosen = rows.filter((r) => selected.has(r.gs_id) && !isBlocked(r));
  const allChecked = selectable.length > 0 && selectable.every((r) => selected.has(r.gs_id));

  const plan = useMemo(() => {
    const byStore = new Map<string, { name: string; qty: number; gs: number }>();
    for (const gs of chosen) {
      for (const [code, v] of openQtyByStore(gs)) {
        const cur = byStore.get(code) ?? { name: v.name, qty: 0, gs: 0 };
        cur.qty += v.qty;
        cur.gs += 1;
        byStore.set(code, cur);
      }
    }
    return [...byStore.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [chosen]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allChecked) selectable.forEach((r) => next.delete(r.gs_id));
      else selectable.forEach((r) => next.add(r.gs_id));
      return next;
    });
  };

  const generate = () => {
    const ids = chosen.map((g) => g.gs_id).sort();
    if (ids.length === 0) return;
    const sel = ids.join(',');
    if (keyRef.current?.sel !== sel) keyRef.current = { sel, key: newIdempotencyKey() };
    setBusy(true);
    setGenError(null);
    transferSlipsApi
      .generate(ids, keyRef.current.key)
      .then((res) => {
        setConfirming(false);
        setResult(res);
        setSelected(new Set());
        keyRef.current = null;
        refresh();
      })
      .catch((err: unknown) => {
        setGenError(slipErrorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (loading && rows.length === 0) {
    return (
      <Card>
        <LoadingState label="Loading goods slips pending a transfer slip…" />
      </Card>
    );
  }
  if (error) return <ErrorBox message={error} onRetry={refresh} />;

  return (
    <div className="flex flex-col gap-4">
      <Card className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-4">
        <Field label="Party">
          {(control) => (
            <Select
              {...control}
              value={party}
              placeholder="All parties"
              options={parties.map(([id, name]) => ({ value: id, label: name }))}
              onChange={(e) => {
                setParty(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Store involved">
          {(control) => (
            <Select
              {...control}
              value={store}
              placeholder="All stores"
              options={stores.map(([code, name]) => ({ value: code, label: name }))}
              onChange={(e) => {
                setStore(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Locked from">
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
        <Field label="Locked to">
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
      </Card>

      {visible.length === 0 ? (
        <EmptyBox
          title={rows.length === 0 ? 'No goods slip is waiting for a transfer slip' : 'No match'}
          hint={
            rows.length === 0
              ? 'Goods slips appear here when the Replacement Executive locks the categorisation; the Intermediate Store RI generates their slips.'
              : 'Change the filters to see more goods slips.'
          }
        />
      ) : (
        <>
          {canGenerate ? (
            <label className="flex min-h-[44px] items-center gap-3 px-1 text-sm font-medium text-ink-800">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={allChecked}
                disabled={selectable.length === 0}
                onChange={toggleAll}
                aria-label="Select all goods slips shown"
              />
              Select all ({selectable.length})
            </label>
          ) : null}
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="pending-gs-list">
            {visible.map((gs) => {
              const blocked = isBlocked(gs);
              const isOpen = open.has(gs.gs_id);
              return (
                <li key={gs.gs_id} data-testid="pending-gs">
                  <Card as="div" className="p-3 sm:p-4">
                    <div className="flex items-start gap-3">
                      {canGenerate ? (
                        <input
                          type="checkbox"
                          className="mt-1 h-5 w-5 shrink-0"
                          checked={selected.has(gs.gs_id) && !blocked}
                          disabled={blocked}
                          onChange={() => {
                            toggle(gs.gs_id);
                          }}
                          aria-label={`Select ${gs.gs_no}`}
                        />
                      ) : null}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="inline-flex min-h-[44px] items-center break-all border-0 bg-transparent p-0 font-mono text-sm font-bold text-brand-700 underline-offset-2 hover:underline"
                            onClick={() => {
                              onOpenGs(gs.gs_id);
                            }}
                          >
                            {gs.gs_no}
                          </button>
                          {gs.category_code === 'CSR' ? (
                            <Badge variant="info" data-testid="pending-gs-csr">
                              {gs.category_label ?? gs.category_code}
                            </Badge>
                          ) : null}
                          {gs.open_edit_request ? (
                            <Badge variant="warning">Edit requested</Badge>
                          ) : null}
                          {gs.verdict_required ? (
                            gs.verdict_finalised ? (
                              <Badge variant="success" data-testid="pending-gs-verdict-done">
                                Allowed / Not Allowed done
                              </Badge>
                            ) : (
                              <Badge variant="warning" data-testid="pending-gs-verdict-open">
                                Allowed / Not Allowed pending
                              </Badge>
                            )
                          ) : null}
                          {gs.partially_on_slips ? (
                            <Badge variant="neutral">Partly on slips</Badge>
                          ) : null}
                        </div>
                        <p className="m-0 break-words text-sm text-ink-700">
                          {gs.party_name ?? '—'}
                          {gs.station_name ? ` · ${gs.station_name}` : ''}
                          {gs.state_name ? `, ${gs.state_name}` : ''}
                        </p>
                        <p className="m-0 text-xs text-foreground-muted">
                          {gs.cartons ?? '—'} carton(s) · received {formatDate(gs.received_date)} ·
                          locked {formatDateTime(gs.locked_at)} · <b>{gs.physical_qty} pc</b>
                        </p>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {gs.stores.map((s) => (
                            <Badge key={s.code} variant="info">
                              {s.name}
                            </Badge>
                          ))}
                        </div>
                        {gs.open_edit_request ? (
                          <p className="m-0 break-words text-xs text-warning-fg">
                            Edit request by {gs.open_edit_request.requested_by_name ?? '—'}:{' '}
                            {gs.open_edit_request.reason}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-expanded={isOpen}
                        leftIcon={
                          isOpen ? (
                            <ChevronUp size={16} aria-hidden="true" />
                          ) : (
                            <ChevronDown size={16} aria-hidden="true" />
                          )
                        }
                        onClick={() => {
                          setOpen((prev) => {
                            const next = new Set(prev);
                            if (next.has(gs.gs_id)) next.delete(gs.gs_id);
                            else next.add(gs.gs_id);
                            return next;
                          });
                        }}
                      >
                        {isOpen ? 'Hide items' : 'View items'}
                      </Button>
                      {gs.verdict_required && onOpenVerdict ? (
                        <Button
                          type="button"
                          variant={awaitsVerdict(gs) ? 'primary' : 'outline'}
                          size="sm"
                          leftIcon={<ShieldCheck size={16} aria-hidden="true" />}
                          onClick={() => {
                            onOpenVerdict(gs.gs_id);
                          }}
                        >
                          Allowed / Not Allowed
                        </Button>
                      ) : null}
                      {canGenerate && !gs.open_edit_request ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          leftIcon={<MessageSquareWarning size={16} aria-hidden="true" />}
                          onClick={() => {
                            setRequestFor(gs);
                          }}
                        >
                          Send Edit Request
                        </Button>
                      ) : null}
                    </div>
                    {isOpen ? (
                      <div className="mt-3">
                        <GsItems gs={gs} />
                      </div>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {canGenerate ? (
        // Sticks above the phone bottom bar (--bottom-bar-h, kit StickyActionBar).
        <StickyActionBar
          label="Transfer slip actions"
          summary={<span>{chosen.length} goods slip(s) selected</span>}
        >
          <Button
            type="button"
            variant="primary"
            disabled={chosen.length === 0}
            leftIcon={<Send size={16} aria-hidden="true" />}
            onClick={() => {
              setGenError(null);
              setConfirming(true);
            }}
          >
            Generate Transfer Slip
          </Button>
        </StickyActionBar>
      ) : null}

      <Modal
        isOpen={confirming}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
        title="Generate transfer slip"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Back
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={generate}
              disabled={busy}
              isLoading={busy}
            >
              Generate slip
            </Button>
          </>
        }
      >
        <div className="grid gap-3 text-sm">
          <p className="m-0 text-foreground-muted">
            One transfer slip for the {chosen.length} selected goods slip(s). Each Intermediate
            Store receives only its own items below; they stay “in transit” until that store
            acknowledges them.
          </p>
          <ul className="m-0 list-none divide-y divide-border rounded-control border border-border p-0">
            {plan.map(([code, p]) => (
              <li key={code} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="font-medium text-ink-900">{p.name}</span>
                <span className="tabular-nums text-foreground-muted">
                  {p.gs} GS · {p.qty} pc
                </span>
              </li>
            ))}
          </ul>
          {genError ? <ErrorBox message={genError} /> : null}
        </div>
      </Modal>

      <Modal
        isOpen={result !== null}
        onClose={() => {
          setResult(null);
        }}
        title="Transfer slip generated"
        footer={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setResult(null);
            }}
          >
            Done
          </Button>
        }
      >
        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm" data-testid="generated-slips">
          {bySheet(result?.slips ?? []).map(({ sheetNo, parts }) => (
            <SheetCard key={sheetNo} sheetNo={sheetNo} parts={parts} onOpenSlip={onOpenSlip} />
          ))}
        </ul>
        {genError ? <ErrorBox message={genError} /> : null}
      </Modal>

      {requestFor ? (
        <EditRequestModal
          key={requestFor.gs_id}
          gs={requestFor}
          onClose={() => {
            setRequestFor(null);
          }}
          onSent={() => {
            setRequestFor(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
};

/** DEC-110: one transfer slip = one number and one PDF; each store has its own part and receipt. */
const SheetCard: React.FC<{
  sheetNo: string;
  parts: SlipSummary[];
  onOpenSlip: (id: string) => void;
}> = ({ sheetNo, parts, onOpenSlip }) => {
  const [error, setError] = useState<string | null>(null);
  const first = parts[0];
  if (!first) return null;
  return (
    <li
      className="rounded-control border border-border bg-surface p-3 sm:p-4"
      data-testid="slip-sheet"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="block break-all font-mono font-bold text-ink-950">{sheetNo}</span>
          <span className="text-xs text-foreground-muted">
            {formatDateTime(first.generated_at)} · {first.generated_by_name ?? '—'}
          </span>
        </span>
        <Button
          type="button"
          variant="outline"
          leftIcon={<FileDown size={16} aria-hidden="true" />}
          onClick={() => {
            setError(null);
            transferSlipsApi.downloadPdf(first).catch((err: unknown) => {
              setError(slipErrorMessage(err));
            });
          }}
        >
          PDF
        </Button>
      </div>
      <ul
        className="m-0 mt-2 list-none divide-y divide-border p-0"
        aria-label={`Stores on ${sheetNo}`}
      >
        {parts.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 border-0 bg-transparent px-0 py-2 text-left text-sm"
              onClick={() => {
                onOpenSlip(s.id);
              }}
            >
              <span className="min-w-0 break-words">
                <span className="block font-semibold text-brand-700 underline underline-offset-2">
                  {s.store.name}
                </span>
                <span className="text-xs text-foreground-muted">
                  {s.relevant_qty} pc · {s.gs_nos.join(', ')}
                </span>
                {s.discrepancy_count > 0 ? (
                  <span className="block text-xs font-semibold text-warning-fg">
                    {s.discrepancy_count} discrepancy report(s)
                  </span>
                ) : null}
              </span>
              <SlipStatusBadge status={s.status} />
            </button>
          </li>
        ))}
      </ul>
      {error ? <ErrorBox message={error} /> : null}
    </li>
  );
};

/** Generated slips (P5) — also the store's list in P6 (the API returns only its store's slips). */
export const SlipsTab: React.FC<{
  onOpenSlip: (id: string) => void;
  initialStatus?: SlipStatus | '';
}> = ({ onOpenSlip, initialStatus = '' }) => {
  const [status, setStatus] = useState<SlipStatus | ''>(initialStatus);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<SlipSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Loading = the last answer is for another request (no setState inside the effect body).
  const requestKey = `${status}|${query}|${String(page)}|${String(reload)}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let active = true;
    transferSlipsApi
      .list({ status, q: query, page })
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setTotal(res.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) setError(slipErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoadedKey(requestKey);
      });
    return () => {
      active = false;
    };
  }, [status, query, page, reload, requestKey]);

  const pages = Math.max(1, Math.ceil(total / 25));
  return (
    <div className="flex flex-col gap-4">
      <Card as="div" className="p-3">
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setQuery(q);
          }}
        >
          <Field label="Status">
            {(control) => (
              <Select
                {...control}
                value={status}
                placeholder="All"
                options={[
                  { value: 'GENERATED', label: 'Generated' },
                  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
                  { value: 'VOIDED', label: 'Voided' },
                ]}
                onChange={(e) => {
                  setPage(1);
                  setStatus(e.target.value as SlipStatus | '');
                }}
              />
            )}
          </Field>
          <Field label="Slip or GS number">
            {(control) => (
              <Input
                {...control}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                }}
                placeholder="TS/… or GS/…"
              />
            )}
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
      </Card>
      {loading ? (
        <Card>
          <LoadingState label="Loading transfer slips…" />
        </Card>
      ) : error ? (
        <ErrorBox
          message={error}
          onRetry={() => {
            setReload((k) => k + 1);
          }}
        />
      ) : items.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-10 text-center text-sm text-foreground-muted">
          <Inbox className="mb-2 h-10 w-10 text-foreground-muted" aria-hidden="true" />
          No transfer slips found.
        </Card>
      ) : (
        <div data-testid="slip-list">
          <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Transfer slips">
            {bySheet(items).map(({ sheetNo, parts }) => (
              <SheetCard key={sheetNo} sheetNo={sheetNo} parts={parts} onOpenSlip={onOpenSlip} />
            ))}
          </ul>
        </div>
      )}
      {pages > 1 ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1}
            onClick={() => {
              setPage((p) => p - 1);
            }}
          >
            Previous
          </Button>
          <span className="text-xs tabular-nums text-foreground-muted">
            Page {page} of {pages}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={page >= pages}
            onClick={() => {
              setPage((p) => p + 1);
            }}
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export const TransferSlipsPage: React.FC<Props> = (props) => {
  const [tab, setTab] = useState<'pending' | 'slips'>('pending');
  const [key, setKey] = useState(0);
  return (
    <QueueLayout
      header={
        <PageHeader
          title="Transfer Slips"
          icon={<FileText size={20} />}
          subtitle="Select locked goods slips and generate one transfer slip for all Intermediate Stores."
          actions={
            <Button
              type="button"
              variant="outline"
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
              onClick={() => {
                setKey((k) => k + 1);
              }}
            >
              Refresh
            </Button>
          }
        />
      }
    >
      <Tabs
        label="Transfer slips"
        items={[
          { id: 'pending', label: 'Pending Transfer Slip' },
          { id: 'slips', label: 'Generated slips' },
        ]}
        value={tab}
        onChange={(id) => {
          setTab(id === 'slips' ? 'slips' : 'pending');
        }}
      >
        <div className="pt-4">
          {tab === 'pending' ? (
            <PendingTab key={key} {...props} />
          ) : (
            <SlipsTab key={key} onOpenSlip={props.onOpenSlip} />
          )}
        </div>
      </Tabs>
    </QueueLayout>
  );
};
