import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Minus, Plus, X } from 'lucide-react';

import { AsyncCombobox, Badge, Button, Input, Select, Textarea } from '@/components/ui';
import type { ComboboxOption } from '@/components/ui';
import type { Attachment } from '@/features/unboxing/api';
import { DocumentImage } from '@/features/unboxing/SignedMedia';
import { toApiError, type ApiError } from '@/lib/api/client';

import {
  itemizationApi,
  type CategoryLookup,
  type ItemLine,
  type LineInput,
  type ProductFields,
  type ProductLookup,
} from './api';
import { ExpiryField } from './ExpiryField';
import {
  emptyExpiry,
  expiryFromSaved,
  expiryPayload,
  expiryText,
  type ExpiryPayload,
  type ExpiryValue,
} from './expiry';

const STEP_BTN =
  'inline-flex min-h-14 cursor-pointer items-center justify-center rounded-control border border-border-strong bg-surface text-ink-800 shadow-xs transition-colors hover:bg-raised active:bg-sunken focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40';

/** Big touch-friendly number stepper (56 px targets) for counting on a phone.
 *
 * Kept local instead of the kit `QtyStepper` (DEC-79 wave 5.2): callers and tests rely on the
 * input `id` (`#line-new-…`, `input[id$="-received"]`), the visible `<label htmlFor>` and an
 * unbounded maximum; the kit stepper has no id / visible label and requires `max`. */
export function QtyStepper({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="qty-stepper min-w-0">
      <label htmlFor={id} className="mb-1 block font-semibold text-ink-800">
        {label}
      </label>
      <div className="grid grid-cols-[56px_minmax(0,1fr)_56px] gap-1.5">
        <button
          type="button"
          className={STEP_BTN}
          aria-label={`Decrease ${label}`}
          disabled={disabled || value <= 0}
          onClick={() => {
            onChange(Math.max(0, value - 1));
          }}
        >
          <Minus size={20} aria-hidden="true" />
        </button>
        <input
          id={id}
          className="min-h-14 w-full min-w-0 rounded-input border border-border-strong bg-surface text-center font-mono text-2xl font-bold tabular-nums text-ink-950 focus:border-brand-600 focus:shadow-focus focus:outline-none disabled:opacity-60"
          type="number"
          inputMode="numeric"
          min={0}
          value={Number.isFinite(value) ? value : 0}
          disabled={disabled}
          onChange={(e) => {
            const n = Number.parseInt(e.target.value, 10);
            onChange(Number.isFinite(n) && n >= 0 ? n : 0);
          }}
        />
        <button
          type="button"
          className={STEP_BTN}
          aria-label={`Increase ${label}`}
          disabled={disabled}
          onClick={() => {
            onChange(value + 1);
          }}
        >
          <Plus size={20} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** Live short / excess badges (DEC-09: short = documented − received). */
export function QtyBadges({ documented, received }: { documented: number; received: number }) {
  // Change plan Phase 3: the documented qty is optional at counting; without one there is
  // nothing to compare against, so no short / excess is shown.
  if (documented === 0) {
    return <Badge variant="neutral">No document qty</Badge>;
  }
  const short = Math.max(documented - received, 0);
  const excess = Math.max(received - documented, 0);
  if (short === 0 && excess === 0) {
    return <Badge variant="success">Matches document</Badge>;
  }
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {short > 0 ? <Badge variant="warning">Short {short}</Badge> : null}
      {excess > 0 ? <Badge variant="info">Excess {excess}</Badge> : null}
    </span>
  );
}

/** One counted line (read-only). `noSplit`: a Complete Sales Return has no condition split
 * (DEC-88), so a missing split is not flagged. */
export function ItemLineCard({
  item,
  actions,
  noSplit = false,
}: {
  item: ItemLine;
  actions?: React.ReactNode;
  noSplit?: boolean;
}) {
  return (
    <li className="item-line" data-testid="item-line">
      <div className="item-line__head">
        <span className="item-line__no">#{item.line_no}</span>
        <div className="min-w-0 flex-1">
          <div className="item-line__name">{item.product_name ?? item.product_code}</div>
          <div className="item-line__meta">
            {item.category_name ?? item.category_code}
            {item.product_code ? ` · ${item.product_code}` : ''}
          </div>
        </div>
        {actions}
      </div>
      {/* The row is the flex container; the <dl> holds only term/value pairs (axe
          definition-list) and does not create a box of its own. */}
      <div className="item-line__qty">
        <dl className="contents">
          <div>
            <dt>As per document</dt>
            <dd>{item.documented_qty}</dd>
          </div>
          <div>
            <dt>Physically received</dt>
            <dd>{item.received_qty}</dd>
          </div>
        </dl>
        <div className="item-line__badges">
          {item.removed_at ? (
            <Badge variant="danger" data-testid="line-removed">
              Removed{item.removal_reason ? `: ${item.removal_reason}` : ''}
            </Badge>
          ) : null}
          {item.short_qty === 0 && item.excess_qty === 0 && !item.removed_at ? (
            <Badge variant="success">Matches document</Badge>
          ) : null}
          {item.short_qty > 0 ? (
            <Badge variant={item.is_short ? 'warning' : 'neutral'}>Short {item.short_qty}</Badge>
          ) : null}
          {item.excess_qty > 0 ? <Badge variant="info">Excess {item.excess_qty}</Badge> : null}
          {item.stocked_qty !== null ? (
            <Badge variant="neutral">In stock {item.stocked_qty}</Badge>
          ) : null}
        </div>
      </div>
      <LineSplit item={item} noSplit={noSplit} />
      {item.remarks ? <p className="item-line__remarks">{item.remarks}</p> : null}
    </li>
  );
}

/** DEC-53: the condition split (and item counts) recorded with a line, as compact chips. */
export function LineSplit({ item, noSplit = false }: { item: ItemLine; noSplit?: boolean }) {
  const buckets = (item.buckets ?? []).filter((b) => b.qty > 0);
  const counts = item.counts ?? [];
  if (buckets.length === 0 && counts.length === 0) {
    return item.received_qty > 0 && !noSplit ? (
      <div className="item-line__split">
        <Badge variant="warning">Condition split not entered</Badge>
      </div>
    ) : null;
  }
  return (
    <div className="item-line__split" data-testid="line-split">
      {buckets.map((b) => (
        <Badge key={b.id} variant="neutral">
          {b.field_label ?? b.field_code}: {b.qty}
          {expiryText(b)}
          {b.model_no ? ` (Model No. ${b.model_no})` : ''}
        </Badge>
      ))}
      {counts.map((c) => (
        <Badge key={c.id} variant="info">
          {c.field_label ?? c.count_type}: {c.count_value}
        </Badge>
      ))}
      {item.is_balanced === false ? (
        <Badge variant="danger">
          Split {item.bucket_total ?? 0} ≠ physical {item.received_qty}
        </Badge>
      ) : null}
    </div>
  );
}

type QtyMap = Record<string, number>;

const sumOf = (m: QtyMap) => Object.values(m).reduce((a, b) => a + b, 0);

/** Edits after the categorisation lock (DEC-64 d): the save goes to the caller with a reason. */
export interface LockedSave {
  onSubmit: (body: LineInput, reason: string) => Promise<void>;
}

/** Add / edit a line: product search, two big steppers, live badges, the condition split
 * (split total = physical qty, G-19), remarks. DEC-64: the item screen edits quantities only
 * (`withSplit={false}`); the categorisation screen adds the split; after the lock Super Admin /
 * Management edit with a reason (`locked`). */
export function LineEditor({
  gsId,
  initial,
  onSaved,
  onCancel,
  withSplit = true,
  locked,
}: {
  gsId: string;
  initial?: ItemLine | undefined;
  onSaved: () => void;
  onCancel?: (() => void) | undefined;
  withSplit?: boolean;
  locked?: LockedSave | undefined;
}) {
  const known = useRef(new Map<string, ProductLookup>());
  const [productId, setProductId] = useState(initial?.product_id ?? '');
  const [productLabel, setProductLabel] = useState(initial?.product_name ?? '');
  const [documented, setDocumented] = useState(initial?.documented_qty ?? 0);
  const [received, setReceived] = useState(initial?.received_qty ?? 0);
  const [remarks, setRemarks] = useState(initial?.remarks ?? '');
  const [reason, setReason] = useState('');
  // DEC-53: the product's resolved buckets / counts and the quantities entered for them.
  const [fieldsState, setFieldsState] = useState<{
    productId: string;
    reload: number;
    data: ProductFields | null;
    error: ApiError | null;
  } | null>(null);
  const [fieldsReload, setFieldsReload] = useState(0);
  const [split, setSplit] = useState<QtyMap>({});
  // DEC-87 / DEC-95: expiry date or time left per condition that asks for it (Short Expiry).
  const [expiry, setExpiry] = useState<Record<string, ExpiryValue>>({});
  // DEC-98: the Model No. typed per condition that asks for it (Old Model of a digital thermometer).
  const [modelNo, setModelNo] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<QtyMap>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const idPrefix = initial ? `line-${initial.id}` : 'line-new';
  // Counting search (change plan Phase 3, AMD-07): optional Category -> Sub-Category filters.
  const [categories, setCategories] = useState<CategoryLookup[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [filterError, setFilterError] = useState<ApiError | null>(null);
  const subcategories = categories.find((c) => c.id === categoryId)?.subcategories ?? [];

  useEffect(() => {
    let live = true;
    itemizationApi
      .categories()
      .then((rows) => {
        if (live) setCategories(rows);
      })
      .catch((err: unknown) => {
        console.error('Product categories could not be loaded', err);
        if (live) setFilterError(toApiError(err));
      });
    return () => {
      live = false;
    };
  }, []);

  // The saved line (edit mode) seeds the split once, at mount: a parent re-render must not wipe
  // what the user is typing.
  const [seed] = useState(initial);
  useEffect(() => {
    if (!productId || !withSplit) return;
    let live = true;
    itemizationApi
      .productFields(productId)
      .then((res) => {
        if (!live) return;
        const same = seed?.product_id === productId;
        const nextSplit: QtyMap = {};
        const nextExpiry: Record<string, ExpiryValue> = {};
        const nextModelNo: Record<string, string> = {};
        for (const b of res.allowed_buckets) {
          const saved = same ? seed.buckets?.find((x) => x.field_code === b.field_code) : undefined;
          nextSplit[b.field_code] = saved?.qty ?? 0;
          if (b.requires_expiry_months) nextExpiry[b.field_code] = expiryFromSaved(saved);
          if (b.requires_model_no) nextModelNo[b.field_code] = saved?.model_no ?? '';
        }
        const nextCounts: QtyMap = {};
        for (const c of res.allowed_counts) {
          nextCounts[c.field_code] = same
            ? (seed.counts?.find((x) => x.count_type === c.field_code)?.count_value ?? 0)
            : 0;
        }
        setSplit(nextSplit);
        setExpiry(nextExpiry);
        setModelNo(nextModelNo);
        setCounts(nextCounts);
        setFieldsState({ productId, reload: fieldsReload, data: res, error: null });
      })
      .catch((err: unknown) => {
        console.error('Condition fields could not be loaded', err);
        if (live) {
          setFieldsState({ productId, reload: fieldsReload, data: null, error: toApiError(err) });
        }
      });
    return () => {
      live = false;
    };
  }, [productId, fieldsReload, seed, withSplit]);
  // Only a response for the current product (and retry) counts; anything else is "loading".
  const current =
    fieldsState?.productId === productId && fieldsState.reload === fieldsReload
      ? fieldsState
      : null;
  const fields = current?.data ?? null;
  const fieldsError = current?.error ?? null;

  const splitTotal = sumOf(split);
  const needsSplit = received > 0;
  const noBuckets = fields !== null && fields.allowed_buckets.length === 0;
  // DEC-87 / DEC-95: a condition that asks for it needs its expiry date or time left once it has
  // pieces.
  const asksMonths = (code: string) =>
    fields?.allowed_buckets.some((b) => b.field_code === code && b.requires_expiry_months) ?? false;
  const expiryOf = (code: string): ExpiryPayload | Record<string, never> => {
    const r = expiryPayload(expiry[code] ?? emptyExpiry());
    return 'payload' in r ? r.payload : {};
  };
  const monthsMissing = Object.entries(split).some(
    ([code, qty]) =>
      qty > 0 && asksMonths(code) && 'error' in expiryPayload(expiry[code] ?? emptyExpiry()),
  );
  // DEC-98: a condition that asks for it needs its Model No. once it has pieces.
  const asksModelNo = (code: string) =>
    fields?.allowed_buckets.some((b) => b.field_code === code && b.requires_model_no) ?? false;
  const modelNoMissing = Object.entries(split).some(
    ([code, qty]) => qty > 0 && asksModelNo(code) && (modelNo[code] ?? '').trim() === '',
  );
  const splitOk =
    !withSplit ||
    !needsSplit ||
    (fields !== null &&
      !noBuckets &&
      splitTotal === received &&
      !monthsMissing &&
      !modelNoMissing);
  const reasonOk = !locked || reason.trim().length >= 3;

  const loadOptions = useCallback(
    async (q: string): Promise<ComboboxOption[]> => {
      const rows = await itemizationApi.products(q, { categoryId, subcategoryId });
      for (const p of rows) known.current.set(p.id, p);
      return rows.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: [p.category_name, p.subcategory_name, p.code].filter(Boolean).join(' · '),
      }));
    },
    [categoryId, subcategoryId],
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    const body: LineInput = {
      product_id: productId,
      documented_qty: documented,
      received_qty: received,
      remarks: remarks.trim() || null,
      ...(withSplit
        ? {
            buckets: Object.entries(split).map(([field_code, qty]) => ({
              field_code,
              qty,
              ...(qty > 0 && asksMonths(field_code) ? expiryOf(field_code) : {}),
              ...(qty > 0 && asksModelNo(field_code)
                ? { model_no: (modelNo[field_code] ?? '').trim() }
                : {}),
            })),
            counts: Object.entries(counts).map(([count_type, count_value]) => ({
              count_type,
              count_value,
            })),
          }
        : {}),
    };
    try {
      if (locked) await locked.onSubmit(body, reason.trim());
      else if (initial) await itemizationApi.updateItem(gsId, initial.id, body);
      else await itemizationApi.addItem(gsId, body);
      if (!initial) {
        setProductId('');
        setProductLabel('');
        setDocumented(0);
        setReceived(0);
        setRemarks('');
        setSplit({});
        setModelNo({});
        setCounts({});
        setReason('');
      }
      onSaved();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="line-editor" data-testid="line-editor">
      <div className="line-editor__filters">
        <Select
          id={`${idPrefix}-category`}
          aria-label="Filter by category"
          placeholder="All categories"
          options={categories.map((c) => ({ value: c.id, label: c.name }))}
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
            setSubcategoryId('');
          }}
        />
        <Select
          id={`${idPrefix}-subcategory`}
          aria-label="Filter by sub-category"
          placeholder="All sub-categories"
          options={subcategories.map((c) => ({ value: c.id, label: c.name }))}
          value={subcategoryId}
          disabled={!categoryId || subcategories.length === 0}
          onChange={(e) => {
            setSubcategoryId(e.target.value);
          }}
        />
      </div>
      {filterError ? (
        <p role="alert" className="form-control__error">
          Filters unavailable: {filterError.message}
          {filterError.requestId ? ` (Request ID: ${filterError.requestId})` : ''}
        </p>
      ) : null}
      <label className="form-label" htmlFor={`${idPrefix}-product`}>
        Product
      </label>
      <AsyncCombobox
        // Re-mount when the filters change so the list reloads.
        key={`${categoryId}|${subcategoryId}`}
        id={`${idPrefix}-product`}
        name="product"
        ariaLabel="Product"
        value={productId}
        selectedLabel={productLabel}
        loadOptions={loadOptions}
        placeholder="Search name, code, category or sub-category…"
        onChange={(value) => {
          setProductId(value);
          setProductLabel(known.current.get(value)?.name ?? '');
        }}
      />
      <div className="line-editor__steppers">
        <QtyStepper
          id={`${idPrefix}-documented`}
          label="As per document (optional)"
          value={documented}
          onChange={setDocumented}
        />
        <QtyStepper
          id={`${idPrefix}-received`}
          label="Physically received"
          value={received}
          onChange={setReceived}
        />
      </div>
      <div aria-live="polite" className="my-2">
        <QtyBadges documented={documented} received={received} />
      </div>
      {productId && withSplit ? (
        <fieldset className="line-split" data-testid="line-split-editor">
          <legend className="line-split__legend">Condition split</legend>
          {fieldsError ? (
            <div role="alert" className="form-control__error">
              Condition fields could not be loaded: {fieldsError.message}
              {fieldsError.requestId ? ` (Request ID: ${fieldsError.requestId})` : ''}{' '}
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setFieldsReload((n) => n + 1);
                }}
              >
                Retry
              </Button>
            </div>
          ) : fields === null ? (
            <p className="mb-5 mt-0 text-sm text-foreground-muted">Loading condition fields…</p>
          ) : noBuckets ? (
            <p role="alert" className="form-control__error">
              No condition buckets are configured for this product. Ask an admin to enable them in
              Item Field Profiles.
            </p>
          ) : (
            <>
              <p className="line-split__hint">
                Split the physically received quantity by the condition each piece arrived in.
              </p>
              <div className="line-split__grid">
                {fields.allowed_buckets.map((b) => (
                  <div key={b.field_code} className="min-w-0">
                    <QtyStepper
                      id={`${idPrefix}-bucket-${b.field_code}`}
                      label={b.field_label}
                      value={split[b.field_code] ?? 0}
                      onChange={(v) => {
                        setSplit((m) => ({ ...m, [b.field_code]: v }));
                      }}
                    />
                    {b.requires_expiry_months && (split[b.field_code] ?? 0) > 0 ? (
                      <ExpiryField
                        id={`${idPrefix}-expiry-${b.field_code}`}
                        value={expiry[b.field_code] ?? emptyExpiry()}
                        onChange={(v) => {
                          setExpiry((m) => ({ ...m, [b.field_code]: v }));
                        }}
                      />
                    ) : null}
                    {b.requires_model_no && (split[b.field_code] ?? 0) > 0 ? (
                      <div className="mt-2 min-w-0">
                        <label
                          className="form-label"
                          htmlFor={`${idPrefix}-model-${b.field_code}`}
                        >
                          Model No.
                        </label>
                        <Input
                          id={`${idPrefix}-model-${b.field_code}`}
                          maxLength={60}
                          placeholder="Type the model number"
                          className="min-h-11"
                          value={modelNo[b.field_code] ?? ''}
                          aria-invalid={(modelNo[b.field_code] ?? '').trim() === ''}
                          onChange={(e) => {
                            const v = e.target.value;
                            setModelNo((m) => ({ ...m, [b.field_code]: v }));
                          }}
                        />
                        {(modelNo[b.field_code] ?? '').trim() === '' ? (
                          <p className="form-control__error">Enter the Model No.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              <div aria-live="polite" className="my-2">
                <Badge
                  variant={splitTotal === received ? 'success' : 'danger'}
                  data-testid="split-total"
                >
                  Split {splitTotal} / Physical {received}
                </Badge>
              </div>
              {fields.allowed_counts.length > 0 ? (
                <div className="line-split__grid">
                  {fields.allowed_counts.map((c) => (
                    <QtyStepper
                      key={c.field_code}
                      id={`${idPrefix}-count-${c.field_code}`}
                      label={c.field_label}
                      value={counts[c.field_code] ?? 0}
                      onChange={(v) => {
                        setCounts((m) => ({ ...m, [c.field_code]: v }));
                      }}
                    />
                  ))}
                </div>
              ) : null}
            </>
          )}
        </fieldset>
      ) : null}
      {locked ? (
        <>
          <label className="form-label" htmlFor={`${idPrefix}-reason`}>
            Reason for the change (required)
          </label>
          <Textarea
            id={`${idPrefix}-reason`}
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </>
      ) : (
        <>
          <label className="form-label" htmlFor={`${idPrefix}-remarks`}>
            Remarks (optional)
          </label>
          <Textarea
            id={`${idPrefix}-remarks`}
            rows={2}
            value={remarks}
            onChange={(e) => {
              setRemarks(e.target.value);
            }}
          />
        </>
      )}
      {error ? (
        <p role="alert" className="form-control__error">
          {error.message}
          {error.requestId ? ` (Request ID: ${error.requestId})` : ''}
        </p>
      ) : null}
      <div className="line-editor__actions">
        {onCancel ? (
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          variant="primary"
          isLoading={busy}
          disabled={!productId || (documented === 0 && received === 0) || !splitOk || !reasonOk}
          onClick={() => {
            void save();
          }}
        >
          {initial ? 'Save line' : 'Add line'}
        </Button>
      </div>
    </div>
  );
}

/** Document photos for counting: a side panel on desktop, a bottom sheet on phones. */
export function DocumentPanel({
  documents,
  open,
  onClose,
}: {
  documents: Attachment[];
  open: boolean;
  onClose: () => void;
}) {
  return (
    <aside
      className={`doc-panel${open ? ' doc-panel--open' : ''}`}
      aria-label="Document photos"
      data-testid="doc-panel"
    >
      <div className="doc-panel__head">
        <h2 className="unboxing__h2">
          <FileText size={18} aria-hidden="true" /> Documents ({documents.length})
        </h2>
        <button
          type="button"
          className="doc-panel__close"
          aria-label="Close documents"
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      {documents.length === 0 ? (
        <p className="mb-5 mt-0 text-sm text-foreground-muted">No document photos on this GS.</p>
      ) : (
        <div className="doc-panel__list">
          {documents.map((d, i) => (
            <DocumentImage key={d.id} attachment={d} alt={`Document photo ${String(i + 1)}`} />
          ))}
        </div>
      )}
    </aside>
  );
}
