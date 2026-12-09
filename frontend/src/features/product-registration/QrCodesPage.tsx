/**
 * DEC-83: QR Codes — generate carton + unit QR codes per product, pack sizes (units per carton,
 * Excel template upload), and lookup of any scanned code or serial.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Download, FileUp, QrCode, RefreshCw, Search } from 'lucide-react';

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
  Modal,
  Tabs,
  useToast,
  type ComboboxOption,
} from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import { fileToBase64, qrApi } from './api';
import type { Batch, LookupResult, PackSize, PackSizeImportResult } from './types';

type View = 'batches' | 'pack-sizes' | 'lookup';

interface Props {
  view: View;
  canCreate: boolean;
  canConfigure: boolean;
  onView: (view: View) => void;
  onOpenBatch: (id: string) => void;
}

const nf = new Intl.NumberFormat('en-IN');

function without(obj: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
}

export const QrCodesPage: React.FC<Props> = ({
  view,
  canCreate,
  canConfigure,
  onView,
  onOpenBatch,
}) => {
  const [generateOpen, setGenerateOpen] = useState(false);
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="qr-codes">
      <PageHeader
        title="QR Codes"
        subtitle="A unique QR code for every unit, linked to its carton QR code. Generate by product and number of cartons."
        icon={<QrCode className="h-5 w-5" aria-hidden="true" />}
        actions={
          canCreate ? (
            <Button
              variant="primary"
              className="min-h-[44px]"
              onClick={() => {
                setGenerateOpen(true);
              }}
            >
              Generate QR codes
            </Button>
          ) : null
        }
      />
      <Tabs
        label="QR codes"
        value={view}
        onChange={(id) => {
          onView(id as View);
        }}
        items={[
          { id: 'batches', label: 'Batches' },
          { id: 'pack-sizes', label: 'Pack sizes' },
          { id: 'lookup', label: 'Lookup' },
        ]}
      >
        {view === 'batches' ? <BatchList onOpen={onOpenBatch} /> : null}
        {view === 'pack-sizes' ? <PackSizes canConfigure={canConfigure} /> : null}
        {view === 'lookup' ? <Lookup /> : null}
      </Tabs>
      {generateOpen ? (
        <GenerateModal
          onClose={() => {
            setGenerateOpen(false);
          }}
          onCreated={(b) => {
            setGenerateOpen(false);
            onOpenBatch(b.id);
          }}
        />
      ) : null}
    </div>
  );
};

// --- batches ----------------------------------------------------------------------------------
const BatchList: React.FC<{ onOpen: (id: string) => void }> = ({ onOpen }) => {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const fetcher = useCallback(
    () => qrApi.batches({ q: search, page, page_size: 20 }),
    [search, page],
  );
  const query = useApiQuery(fetcher);
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.page_size)) : 1;

  return (
    <div className="space-y-3 pt-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearch(q.trim());
        }}
      >
        <Input
          aria-label="Search batches"
          placeholder="Batch no, product or carton serial"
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
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the batches" />
      ) : !query.data ? (
        <LoadingState label="Loading batches…" />
      ) : query.data.items.length === 0 ? (
        <EmptyState
          title="No QR batch yet"
          hint={
            search ? 'Nothing matches this search.' : 'Generate QR codes for a product to start.'
          }
        />
      ) : (
        <>
          <ul className="m-0 list-none space-y-2 p-0" aria-label="QR batches">
            {query.data.items.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className="flex min-h-[44px] w-full flex-col gap-1 rounded-xl border border-border bg-surface p-4 text-left shadow-sm sm:flex-row sm:items-center sm:gap-4"
                  onClick={() => {
                    onOpen(b.id);
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{b.batch_no}</span>
                      <Badge variant={b.status === 'ACTIVE' ? 'success' : 'neutral'}>
                        {b.status === 'ACTIVE' ? 'Active' : 'Void'}
                      </Badge>
                    </div>
                    <div className="truncate text-sm">
                      {b.product_name}{' '}
                      <span className="text-foreground-muted">· {b.product_code}</span>
                    </div>
                    <div className="text-xs text-foreground-muted">
                      {b.first_carton_serial} – {b.last_carton_serial} ·{' '}
                      {formatDateTime(b.created_at)}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-sm sm:w-80">
                    <Num label="Cartons" value={b.carton_count} />
                    <Num label="Units" value={b.unit_count} />
                    <Num label="Registered" value={b.registered_units} />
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

const Num: React.FC<{ label: string; value: number }> = ({ label, value }) => (
  <div>
    <div className="text-xs text-foreground-muted">{label}</div>
    <div className="font-semibold tabular-nums">{nf.format(value)}</div>
  </div>
);

export const Pager: React.FC<{
  page: number;
  pages: number;
  total: number;
  onPage: (p: number) => void;
}> = ({ page, pages, total, onPage }) =>
  pages > 1 ? (
    <nav className="flex items-center justify-between gap-2 text-sm" aria-label="Pages">
      <Button
        variant="outline"
        className="min-h-[44px]"
        disabled={page <= 1}
        onClick={() => {
          onPage(page - 1);
        }}
      >
        Previous
      </Button>
      <span className="text-foreground-muted">
        Page {page} of {pages} · {nf.format(total)} rows
      </span>
      <Button
        variant="outline"
        className="min-h-[44px]"
        disabled={page >= pages}
        onClick={() => {
          onPage(page + 1);
        }}
      >
        Next
      </Button>
    </nav>
  ) : null;

// --- generate ---------------------------------------------------------------------------------
const GenerateModal: React.FC<{ onClose: () => void; onCreated: (b: Batch) => void }> = ({
  onClose,
  onCreated,
}) => {
  const { toast } = useToast();
  const [product, setProduct] = useState<PackSize | null>(null);
  const [options, setOptions] = useState<Record<string, PackSize>>({});
  const [cartons, setCartons] = useState('1');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const n = Number(cartons);
  const valid = product?.units_per_carton != null && Number.isInteger(n) && n >= 1;

  const load = useCallback(async (q: string): Promise<ComboboxOption[]> => {
    const page = await qrApi.packSizes({ q, page_size: 30 });
    setOptions((prev) => ({
      ...prev,
      ...Object.fromEntries(page.items.map((p) => [p.product_id, p])),
    }));
    return page.items.map((p) => ({
      value: p.product_id,
      label: p.product_name,
      sublabel: `${p.product_code} · ${p.units_per_carton != null ? `${String(p.units_per_carton)} per carton` : 'pack size not set'}`,
    }));
  }, []);

  const submit = async () => {
    if (!product || product.units_per_carton == null || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const batch = await qrApi.createBatch({
        product_id: product.product_id,
        cartons: n,
        units_per_carton: product.units_per_carton,
        ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
      });
      toast.success(
        `${batch.batch_no} generated`,
        `${nf.format(batch.carton_count)} cartons · ${nf.format(batch.unit_count)} units`,
      );
      onCreated(batch);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Generate QR codes"
      size="md"
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" className="min-h-[44px]" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            className="min-h-[44px]"
            onClick={() => void submit()}
            disabled={!valid || busy}
            isLoading={busy}
          >
            Generate
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Product" required hint="Search by name or code.">
          {(c) => (
            <AsyncCombobox
              id={c.id}
              name="product"
              value={product?.product_id ?? ''}
              selectedLabel={product?.product_name}
              loadOptions={load}
              placeholder="Type to search products"
              onChange={(v) => {
                setProduct(options[v] ?? null);
              }}
            />
          )}
        </Field>
        {product && product.units_per_carton == null ? (
          <p className="m-0 rounded-lg bg-warning/10 p-3 text-sm" role="alert">
            Units per carton is not set for this product. Set it under Pack sizes first.
          </p>
        ) : null}
        <Field label="Number of cartons" required>
          {(c) => (
            <Input
              id={c.id}
              type="number"
              inputMode="numeric"
              min={1}
              value={cartons}
              onChange={(e) => {
                setCartons(e.target.value);
              }}
              className="min-h-[44px]"
            />
          )}
        </Field>
        {product?.units_per_carton != null && valid ? (
          <div
            className="rounded-xl border border-border bg-sunken p-3 text-sm"
            data-testid="generate-summary"
          >
            <div>
              <strong>{nf.format(n)}</strong> carton QR codes ·{' '}
              <strong>{nf.format(n * product.units_per_carton)}</strong> unit QR codes
            </div>
            <div className="text-foreground-muted">
              {nf.format(product.units_per_carton)} units per carton, numbered in series inside each
              carton.
            </div>
          </div>
        ) : null}
        <Field label="Remarks" hint="Optional, e.g. production lot.">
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
        {error ? <ErrorState error={error} title="Could not generate" /> : null}
      </div>
    </Modal>
  );
};

// --- pack sizes -------------------------------------------------------------------------------
const PackSizes: React.FC<{ canConfigure: boolean }> = ({ canConfigure }) => {
  const { toast } = useToast();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [importState, setImportState] = useState<{
    file: File;
    result: PackSizeImportResult;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fetcher = useCallback(
    () => qrApi.packSizes({ q: search, missing_only: missingOnly, page, page_size: 25 }),
    [search, missingOnly, page],
  );
  const query = useApiQuery(fetcher);
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.page_size)) : 1;

  const save = async (p: PackSize) => {
    const units = Number(editing[p.product_id]);
    if (!Number.isInteger(units) || units < 1 || units > 9999) {
      toast.error('Units per carton must be a whole number from 1 to 9999');
      return;
    }
    try {
      await qrApi.setPackSize(p.product_id, units);
      setEditing((st) => without(st, p.product_id));
      toast.success(`${p.product_code}: ${String(units)} per carton`);
      query.reload();
    } catch (err) {
      const e = toApiError(err);
      toast.error('Could not save', e.message);
    }
  };

  const runImport = async (file: File, dryRun: boolean) => {
    setBusy(true);
    try {
      const result = await qrApi.importPackSizes(file.name, await fileToBase64(file), dryRun);
      if (dryRun) setImportState({ file, result });
      else {
        setImportState(null);
        if (result.applied) {
          toast.success(`${String(result.to_change)} pack size(s) updated`);
          query.reload();
        } else toast.error('Nothing was changed', 'Fix the rows listed and upload again.');
      }
    } catch (err) {
      toast.error('Could not read the file', toApiError(err).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="space-y-3 pt-4">
      {canConfigure ? (
        <div className="flex flex-wrap gap-2 rounded-xl border border-border bg-surface p-3">
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-medium">Template upload</div>
            <div className="text-foreground-muted">
              Download the Excel template, fill <em>Units per Carton</em>, upload it. Nothing
              changes until you confirm.
            </div>
          </div>
          <Button
            variant="outline"
            className="min-h-[44px]"
            onClick={() =>
              void qrApi
                .downloadTemplate()
                .catch((e: unknown) => toast.error('Download failed', toApiError(e).message))
            }
          >
            <Download className="h-4 w-4" aria-hidden="true" /> Template
          </Button>
          <Button
            variant="outline"
            className="min-h-[44px]"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            <FileUp className="h-4 w-4" aria-hidden="true" /> Upload
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv"
            className="hidden"
            aria-label="Pack-size file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void runImport(f, true);
            }}
          />
        </div>
      ) : null}

      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearch(q.trim());
        }}
      >
        <Input
          aria-label="Search products"
          placeholder="Product name or code"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
          className="min-h-[44px] min-w-0 flex-1"
        />
        <Button type="submit" variant="outline" className="min-h-[44px]" aria-label="Search">
          <Search className="h-4 w-4" aria-hidden="true" />
        </Button>
        <label className="flex min-h-[44px] items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={missingOnly}
            onChange={(e) => {
              setPage(1);
              setMissingOnly(e.target.checked);
            }}
          />
          Not set only
        </label>
      </form>

      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load pack sizes" />
      ) : !query.data ? (
        <LoadingState label="Loading products…" />
      ) : query.data.items.length === 0 ? (
        <EmptyState title="No product" hint="Nothing matches this search." />
      ) : (
        <>
          <ul
            className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0"
            aria-label="Pack sizes"
          >
            {query.data.items.map((p) => {
              const draft = editing[p.product_id];
              return (
                <li
                  key={p.product_id}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{p.product_name}</div>
                    <div className="text-xs text-foreground-muted">
                      {p.product_code}
                      {p.category_name ? ` · ${p.category_name}` : ''}
                    </div>
                  </div>
                  {draft !== undefined ? (
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label={`Units per carton for ${p.product_code}`}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={9999}
                        value={draft}
                        onChange={(e) => {
                          setEditing((s) => ({ ...s, [p.product_id]: e.target.value }));
                        }}
                        className="min-h-[44px] w-28"
                      />
                      <Button
                        variant="primary"
                        className="min-h-[44px]"
                        onClick={() => void save(p)}
                      >
                        Save
                      </Button>
                      <Button
                        variant="ghost"
                        className="min-h-[44px]"
                        onClick={() => {
                          setEditing((st) => without(st, p.product_id));
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      {p.units_per_carton != null ? (
                        <span className="tabular-nums">
                          <strong>{nf.format(p.units_per_carton)}</strong>{' '}
                          <span className="text-sm text-foreground-muted">per carton</span>
                        </span>
                      ) : (
                        <Badge variant="warning">Not set</Badge>
                      )}
                      {canConfigure ? (
                        <Button
                          variant="outline"
                          className="min-h-[44px]"
                          onClick={() => {
                            setEditing((s) => ({
                              ...s,
                              [p.product_id]: String(p.units_per_carton ?? ''),
                            }));
                          }}
                        >
                          Edit
                        </Button>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <Pager page={page} pages={pages} total={query.data.total} onPage={setPage} />
        </>
      )}

      {importState ? (
        <Modal
          isOpen
          onClose={() => {
            setImportState(null);
          }}
          title="Check pack-size upload"
          size="md"
          footer={
            <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                variant="outline"
                className="min-h-[44px]"
                onClick={() => {
                  setImportState(null);
                }}
              >
                Close
              </Button>
              {importState.result.errors.length === 0 && importState.result.to_change > 0 ? (
                <Button
                  variant="primary"
                  className="min-h-[44px]"
                  isLoading={busy}
                  onClick={() => void runImport(importState.file, false)}
                >
                  Apply {importState.result.to_change} change(s)
                </Button>
              ) : null}
            </div>
          }
        >
          <div className="space-y-3 text-sm" data-testid="import-check">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Num label="Rows read" value={importState.result.rows_read} />
              <Num label="To change" value={importState.result.to_change} />
              <Num label="Unchanged" value={importState.result.unchanged} />
              <Num label="Blank (kept)" value={importState.result.skipped_blank} />
            </div>
            {importState.result.errors.length > 0 ? (
              <div role="alert">
                <p className="m-0 font-medium text-danger">
                  {importState.result.errors.length} row(s) need fixing. Nothing is applied until
                  every row is valid.
                </p>
                <ul className="mt-2 max-h-60 list-none space-y-1 overflow-auto p-0">
                  {importState.result.errors.map((e) => (
                    <li key={`${String(e.row)}-${e.message}`}>
                      Row {e.row}
                      {e.product_code ? ` (${e.product_code})` : ''}: {e.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : importState.result.to_change === 0 ? (
              <p className="m-0">Every value in the file is already set. Nothing to change.</p>
            ) : (
              <p className="m-0">The file is valid.</p>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
};

// --- lookup -----------------------------------------------------------------------------------
const Lookup: React.FC = () => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const run = async () => {
    if (code.trim().length < 3) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await qrApi.lookup(code.trim()));
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 pt-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <Input
          aria-label="Scan or type a code"
          placeholder="Scan a QR, or type a code / serial (e.g. C0000123-0007)"
          value={code}
          autoFocus
          onChange={(e) => {
            setCode(e.target.value);
          }}
          className="min-h-[44px]"
        />
        <Button type="submit" variant="primary" className="min-h-[44px]" isLoading={busy}>
          Find
        </Button>
      </form>
      {error ? (
        error.status === 404 ? (
          <EmptyState title="Not found" hint="No carton or unit has this code or serial number." />
        ) : (
          <ErrorState error={error} onRetry={() => void run()} title="Lookup failed" />
        )
      ) : null}
      {result ? (
        <div
          className="space-y-3 rounded-xl border border-border bg-surface p-4"
          data-testid="lookup-result"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="info">{result.kind === 'UNIT' ? 'Unit' : 'Carton'}</Badge>
            <span className="font-mono font-semibold">{result.serial_no}</span>
            <Badge
              variant={
                result.status === 'VOID'
                  ? 'neutral'
                  : result.status === 'REGISTERED'
                    ? 'success'
                    : 'default'
              }
            >
              {result.status === 'ACTIVE'
                ? 'Not registered'
                : result.status === 'REGISTERED'
                  ? 'Registered'
                  : 'Void'}
            </Badge>
          </div>
          <dl className="m-0 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <Info label="Product" value={`${result.product_name} (${result.product_code})`} />
            <Info label="Batch" value={result.batch_no} />
            {result.kind === 'UNIT' ? <Info label="Carton" value={result.carton_serial} /> : null}
            {result.kind === 'CARTON' ? (
              <Info
                label="Units"
                value={`${String(result.unit_count ?? 0)} (${String(result.registered_units ?? 0)} registered)`}
              />
            ) : null}
            <Info
              label="Distributor"
              value={
                result.dispatch
                  ? `${result.dispatch.party_name} · ${result.dispatch.doc_type_label} ${result.dispatch.doc_no} (${result.dispatch.dispatch_no})`
                  : 'Not dispatched'
              }
            />
            {result.registration ? (
              <Info
                label="Registered by"
                value={`${result.registration.full_name} · ${result.registration.mobile} · ${result.registration.district_name}, ${result.registration.state_name} · ${formatDateTime(result.registration.registered_at)} (${result.registration.registration_no})`}
              />
            ) : null}
            <Info label="QR link" value={result.url} mono />
          </dl>
        </div>
      ) : null}
    </div>
  );
};

export const Info: React.FC<{ label: string; value: string; mono?: boolean }> = ({
  label,
  value,
  mono,
}) => (
  <div className="min-w-0">
    <dt className="text-xs text-foreground-muted">{label}</dt>
    <dd className={`m-0 break-words ${mono ? 'font-mono text-xs' : ''}`}>{value}</dd>
  </div>
);
