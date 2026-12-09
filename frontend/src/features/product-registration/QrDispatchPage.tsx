/**
 * DEC-83: Carton Dispatch — record the cartons sent to a distributor against an invoice, challan
 * or warehouse-out document. Every unit in those cartons is then linked to that distributor, so a
 * later registration shows who sold it.
 */
import React, { useCallback, useRef, useState } from 'react';
import { RefreshCw, Search, Trash2, Truck } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  AsyncCombobox,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Select,
  usePrompt,
  useToast,
  type ComboboxOption,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import { qrApi } from './api';
import { Info, Pager } from './QrCodesPage';
import type { CartonCheckRow, DocType } from './types';

const nf = new Intl.NumberFormat('en-IN');

// --- list ------------------------------------------------------------------------------------
export const QrDispatchListPage: React.FC<{
  canCreate: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
}> = ({ canCreate, onNew, onOpen }) => {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const fetcher = useCallback(
    () => qrApi.dispatches({ q: search, page, page_size: 20 }),
    [search, page],
  );
  const query = useApiQuery(fetcher);
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.page_size)) : 1;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="qr-dispatch">
      <PageHeader
        title="Carton Dispatch"
        subtitle="Cartons sent to distributors. Units registered later show the distributor of their carton."
        icon={<Truck className="h-5 w-5" aria-hidden="true" />}
        actions={
          canCreate ? (
            <Button variant="primary" className="min-h-[44px]" onClick={onNew}>
              New dispatch
            </Button>
          ) : null
        }
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearch(q.trim());
        }}
      >
        <Input
          aria-label="Search dispatches"
          placeholder="Dispatch no, document no, distributor or carton serial"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
          className="min-h-[44px]"
        />
        <Button type="submit" variant="outline" className="min-h-[44px]" aria-label="Search">
          <Search className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          onClick={query.reload}
          aria-label="Refresh"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </Button>
      </form>
      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load dispatches" />
      ) : !query.data ? (
        <LoadingState label="Loading dispatches…" />
      ) : query.data.items.length === 0 ? (
        <EmptyState
          title="No dispatch"
          hint={
            search
              ? 'Nothing matches this search.'
              : 'Record the cartons sent to a distributor with New dispatch.'
          }
        />
      ) : (
        <>
          <ul className="m-0 list-none space-y-2 p-0" aria-label="Dispatches">
            {query.data.items.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="flex min-h-[44px] w-full flex-col gap-1 rounded-xl border border-border bg-surface p-4 text-left shadow-sm sm:flex-row sm:items-center sm:gap-4"
                  onClick={() => {
                    onOpen(d.id);
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{d.dispatch_no}</span>
                      {d.status === 'CANCELLED' ? <Badge variant="neutral">Cancelled</Badge> : null}
                    </div>
                    <div className="truncate text-sm">{d.party_name}</div>
                    <div className="text-xs text-foreground-muted">
                      {d.doc_type_label} {d.doc_no} · {formatDate(d.doc_date)}
                    </div>
                  </div>
                  <div className="text-sm tabular-nums">
                    {nf.format(d.carton_count)} cartons · {nf.format(d.unit_count)} units
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <Pager page={page} pages={pages} total={query.data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
};

// --- new dispatch ------------------------------------------------------------------------------
export const QrDispatchNewPage: React.FC<{
  onBack: () => void;
  onCreated: (id: string) => void;
}> = ({ onBack, onCreated }) => {
  const { toast } = useToast();
  const docTypesFetcher = useCallback(() => qrApi.docTypes(), []);
  const docTypes = useApiQuery<DocType[]>(docTypesFetcher);
  const [partyId, setPartyId] = useState('');
  const [partyLabel, setPartyLabel] = useState<string | undefined>(undefined);
  const [pickedDocType, setDocType] = useState('');
  const [docNo, setDocNo] = useState('');
  const [docDate, setDocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [remarks, setRemarks] = useState('');
  const [scan, setScan] = useState('');
  const [rows, setRows] = useState<CartonCheckRow[]>([]);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const labels = useRef<Record<string, string>>({});

  const loadParties = useCallback(async (q: string): Promise<ComboboxOption[]> => {
    const list = await qrApi.parties(q);
    for (const p of list) labels.current[p.id] = p.name;
    return list.map((p) => ({
      value: p.id,
      label: p.name,
      sublabel: [p.code, p.station_name].filter(Boolean).join(' · '),
    }));
  }, []);

  const addCodes = async (raw: string) => {
    const codes = raw
      .split(/[\s,;]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (codes.length === 0) return;
    setChecking(true);
    try {
      const all = [...rows.map((r) => r.input), ...codes];
      setRows(await qrApi.checkCartons(all));
      setScan('');
    } catch (err) {
      toast.error('Could not check the cartons', toApiError(err).message);
    } finally {
      setChecking(false);
      scanRef.current?.focus();
    }
  };

  const remove = async (index: number) => {
    const rest = rows.filter((_, i) => i !== index).map((r) => r.input);
    if (rest.length === 0) {
      setRows([]);
      return;
    }
    try {
      setRows(await qrApi.checkCartons(rest));
    } catch (err) {
      toast.error('Could not check the cartons', toApiError(err).message);
    }
  };

  // The first configured document type until the user picks one.
  const docType = pickedDocType || docTypes.data?.[0]?.code || '';
  const okRows = rows.filter((r) => r.ok);
  const bad = rows.length - okRows.length;
  const canSave = partyId && docType && docNo.trim() && docDate && okRows.length > 0 && bad === 0;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const d = await qrApi.createDispatch({
        party_id: partyId,
        doc_type_code: docType,
        doc_no: docNo.trim(),
        doc_date: docDate,
        remarks: remarks.trim() || null,
        cartons: okRows.map((r) => r.serial_no ?? r.input),
      });
      toast.success(
        `${d.dispatch_no} saved`,
        `${String(d.carton_count)} cartons · ${String(d.unit_count)} units`,
      );
      onCreated(d.id);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6" data-testid="qr-dispatch-new">
      <PageHeader title="New dispatch" back={{ label: 'Carton Dispatch', onClick: onBack }} />
      <section className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2">
        <Field label="Distributor" required className="sm:col-span-2">
          {(c) => (
            <AsyncCombobox
              id={c.id}
              name="party"
              value={partyId}
              selectedLabel={partyLabel}
              loadOptions={loadParties}
              placeholder="Type to search the party master"
              onChange={(v) => {
                setPartyId(v);
                setPartyLabel(labels.current[v]);
              }}
            />
          )}
        </Field>
        <Field label="Document type" required>
          {(c) =>
            docTypes.error ? (
              <ErrorState
                error={docTypes.error}
                onRetry={docTypes.reload}
                title="Could not load document types"
              />
            ) : (
              <Select
                id={c.id}
                value={docType}
                onChange={(e) => {
                  setDocType(e.target.value);
                }}
                options={(docTypes.data ?? []).map((d) => ({ value: d.code, label: d.label }))}
                className="min-h-[44px]"
              />
            )
          }
        </Field>
        <Field label="Document no." required>
          {(c) => (
            <Input
              id={c.id}
              maxLength={60}
              value={docNo}
              onChange={(e) => {
                setDocNo(e.target.value);
              }}
              className="min-h-[44px]"
            />
          )}
        </Field>
        <Field label="Document date" required>
          {(c) => (
            <Input
              id={c.id}
              type="date"
              value={docDate}
              onChange={(e) => {
                setDocDate(e.target.value);
              }}
              className="min-h-[44px]"
            />
          )}
        </Field>
        <Field label="Remarks">
          {(c) => (
            <Input
              id={c.id}
              maxLength={500}
              value={remarks}
              onChange={(e) => {
                setRemarks(e.target.value);
              }}
              className="min-h-[44px]"
            />
          )}
        </Field>
      </section>

      <section
        className="space-y-3 rounded-xl border border-border bg-surface p-4"
        aria-label="Cartons"
      >
        <h2 className="m-0 text-base font-semibold">Cartons</h2>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void addCodes(scan);
          }}
        >
          <Input
            ref={scanRef}
            aria-label="Scan carton QR or type serials"
            placeholder="Scan carton QR, or type serials (several allowed)"
            value={scan}
            autoFocus
            onChange={(e) => {
              setScan(e.target.value);
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (/[\s,;]/.test(text.trim())) {
                e.preventDefault();
                void addCodes(text);
              }
            }}
            className="min-h-[44px]"
          />
          <Button type="submit" variant="outline" className="min-h-[44px]" isLoading={checking}>
            Add
          </Button>
        </form>
        {rows.length === 0 ? (
          <p className="m-0 text-sm text-foreground-muted">
            A scanner gun types the QR link and Enter; each carton is checked at once.
          </p>
        ) : (
          <>
            <ul
              className="m-0 list-none divide-y divide-border rounded-lg border border-border p-0"
              aria-label="Cartons in this dispatch"
            >
              {rows.map((r, i) => (
                <li key={`${r.input}-${String(i)}`} className="flex items-center gap-3 p-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm font-semibold">{r.serial_no ?? r.input}</div>
                    <div className="truncate text-xs text-foreground-muted">
                      {r.ok ? (
                        `${r.product_name ?? ''} · ${String(r.unit_count ?? 0)} units`
                      ) : (
                        <span className="text-danger">{r.problem}</span>
                      )}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    className="min-h-[44px]"
                    aria-label={`Remove ${r.serial_no ?? r.input}`}
                    onClick={() => void remove(i)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
            <p className="m-0 text-sm">
              <strong>{okRows.length}</strong> carton(s) ·{' '}
              <strong>{nf.format(okRows.reduce((s, r) => s + (r.unit_count ?? 0), 0))}</strong>{' '}
              units
              {bad ? (
                <span className="text-danger">
                  {' '}
                  · remove {bad} carton(s) with a problem to save
                </span>
              ) : null}
            </p>
          </>
        )}
      </section>
      {error ? <ErrorState error={error} title="Could not save the dispatch" /> : null}
      <div className="flex justify-end">
        <Button
          variant="primary"
          className="min-h-[44px] w-full sm:w-auto"
          disabled={!canSave || saving}
          isLoading={saving}
          onClick={() => void save()}
        >
          Save dispatch
        </Button>
      </div>
    </div>
  );
};

// --- detail ------------------------------------------------------------------------------------
export const QrDispatchDetailPage: React.FC<{
  dispatchId: string;
  canCreate: boolean;
  onBack: () => void;
}> = ({ dispatchId, canCreate, onBack }) => {
  const { toast } = useToast();
  const prompt = usePrompt();
  const fetcher = useCallback(() => qrApi.dispatch(dispatchId), [dispatchId]);
  const query = useApiQuery(fetcher);
  if (query.error) {
    return (
      <div className="mx-auto max-w-4xl p-4 sm:p-6">
        <ErrorState
          error={query.error}
          onRetry={query.reload}
          title="Could not load the dispatch"
        />
      </div>
    );
  }
  if (!query.data) return <LoadingState label="Loading dispatch…" />;
  const d = query.data;

  const cancel = async () => {
    const reason = await prompt({
      title: `Cancel ${d.dispatch_no}?`,
      description:
        'Its cartons return to the warehouse and can be dispatched again. Registrations already made keep their distributor.',
      fieldLabel: 'Reason',
      required: true,
      danger: true,
      maxLength: 500,
      submitLabel: 'Cancel dispatch',
    });
    if (!reason) return;
    try {
      query.setData(await qrApi.cancelDispatch(d.id, reason));
      toast.success(`${d.dispatch_no} cancelled`);
    } catch (err) {
      toast.error('Could not cancel', toApiError(err).message);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6" data-testid="qr-dispatch-detail">
      <PageHeader
        title={d.dispatch_no}
        subtitle={d.party_name}
        back={{ label: 'Carton Dispatch', onClick: onBack }}
        meta={
          d.status === 'CANCELLED' ? (
            <Badge variant="neutral">Cancelled</Badge>
          ) : (
            <Badge variant="success">Active</Badge>
          )
        }
        actions={
          canCreate && d.status === 'ACTIVE' ? (
            <Button variant="danger-soft" className="min-h-[44px]" onClick={() => void cancel()}>
              Cancel dispatch
            </Button>
          ) : null
        }
      />
      <dl className="m-0 grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-4 text-sm sm:grid-cols-3">
        <Info label="Document" value={`${d.doc_type_label} ${d.doc_no}`} />
        <Info label="Document date" value={formatDate(d.doc_date)} />
        <Info
          label="Cartons / units"
          value={`${nf.format(d.carton_count)} / ${nf.format(d.unit_count)}`}
        />
        <Info
          label="Recorded"
          value={`${formatDateTime(d.created_at)}${d.created_by_name ? ` by ${d.created_by_name}` : ''}`}
        />
        <Info label="Remarks" value={d.remarks ?? '—'} />
        {d.cancel_reason ? (
          <Info
            label="Cancelled"
            value={`${d.cancel_reason} (${formatDateTime(d.cancelled_at)})`}
          />
        ) : null}
      </dl>
      <ul
        className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0"
        aria-label="Cartons"
      >
        {(d.cartons ?? []).map((c) => (
          <li
            key={c.carton_id}
            className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:gap-4"
          >
            <span className="font-mono font-semibold sm:w-32">{c.serial_no}</span>
            <span className="min-w-0 flex-1 truncate text-sm">
              {c.product_name} <span className="text-foreground-muted">· {c.product_code}</span>
            </span>
            <span className="text-sm tabular-nums">
              {nf.format(c.unit_count)} units · {nf.format(c.registered_units)} registered
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};
