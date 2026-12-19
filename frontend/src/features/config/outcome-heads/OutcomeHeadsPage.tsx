import { useCallback, useMemo, useRef, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';

import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Select,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import {
  DISPOSITION,
  HEAD_DISPOSITIONS,
  type HeadDisposition,
} from '@/features/store-analysis/disposition';

import {
  createHead,
  fetchHeads,
  fetchHeadTree,
  updateHead,
  type HeadFlags,
  type OutcomeHeadAdmin,
} from './api';

export interface OutcomeHeadsPageProps {
  canConfigure: boolean;
}

const SHARED = '__shared__';

const FLAG_TEXT: Record<keyof HeadFlags, { label: string; hint: string }> = {
  is_wastage: {
    label: 'Wastage',
    hint: 'The pieces are written off (stock goes to scrap).',
  },
  returns_to_routing: {
    label: 'Back to routing',
    hint: 'The pieces go back to the store’s routing queue (another department).',
  },
  forces_not_allowed: {
    label: 'Forces Not Allowed',
    hint: 'The store analysis must keep these pieces Not Allowed (locked).',
  },
  requires_weight: {
    label: 'Requires weight',
    hint: 'The receiver enters the weight in grams (e.g. mercury).',
  },
  can_issue_to_store: {
    label: 'Can be issued to store',
    hint: 'Ready-packed sellable pieces: the store may issue them to the Main Store at its analysis.',
  },
};
const FLAG_KEYS = Object.keys(FLAG_TEXT) as (keyof HeadFlags)[];

const flagConflict = (f: HeadFlags) =>
  f.forces_not_allowed && (f.is_wastage || f.returns_to_routing)
    ? '“Forces Not Allowed” cannot be combined with Wastage or Back to routing.'
    : f.can_issue_to_store &&
        (f.is_wastage || f.returns_to_routing || f.forces_not_allowed || f.requires_weight)
      ? '“Can be issued to store” cannot be combined with Wastage, Back to routing, Forces Not Allowed or Requires weight.'
      : null;

// DEC-92: pieces that do not stay in the store take no disposition (mirrors the API rule).
const dispositionConflict = (f: HeadFlags, d: HeadDisposition | null) =>
  d !== null && (f.is_wastage || f.returns_to_routing)
    ? 'A disposition is for pieces that stay in the store; it cannot be combined with Wastage or Back to routing.'
    : null;

function scopeText(h: OutcomeHeadAdmin): string {
  const parts = [
    ...h.categories.map((c) => c.name),
    ...h.subcategories.map((s) => `${s.category_name} / ${s.name}`),
  ];
  return parts.length === 0 ? 'Shared: categories without heads of their own' : parts.join(', ');
}

/**
 * Admin -> Received-Back Heads (DEC-82): what a department's pieces can come back as, per category
 * / sub-category. A sub-category with heads of its own uses only those, else its category's, else
 * the shared heads. Codes are fixed once created; heads are deactivated, never deleted (receipts
 * keep their own copy, so a change affects only future receipts).
 */
export function OutcomeHeadsPage({ canConfigure }: OutcomeHeadsPageProps) {
  const fetcher = useCallback(() => fetchHeads(), []);
  const { data, error, loading, reload, setData } = useApiQuery(fetcher);
  const treeFetcher = useCallback(() => fetchHeadTree(), []);
  const tree = useApiQuery(treeFetcher);
  const [filter, setFilter] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<OutcomeHeadAdmin | 'new' | null>(null);

  const refresh = (message: string) => {
    fetchHeads().then(
      (heads) => {
        setData(heads);
        setNotice(message);
        tree.reload();
      },
      (err: unknown) => {
        setActionError(toApiError(err));
      },
    );
  };

  const visible = useMemo(() => {
    if (!data) return [];
    return data.filter((h) => {
      if (!showInactive && !h.is_active) return false;
      if (filter === '') return true;
      if (filter === SHARED) return h.categories.length === 0 && h.subcategories.length === 0;
      return (
        h.categories.some((c) => c.id === filter) ||
        h.subcategories.some((s) => s.category_id === filter)
      );
    });
  }, [data, filter, showInactive]);

  const toggleActive = (h: OutcomeHeadAdmin) => {
    setBusyId(h.id);
    setActionError(null);
    setNotice(null);
    updateHead(h.id, { is_active: !h.is_active }).then(
      () => {
        setBusyId(null);
        refresh(`${h.label} is now ${h.is_active ? 'inactive' : 'active'}.`);
      },
      (err: unknown) => {
        setBusyId(null);
        setActionError(toApiError(err));
      },
    );
  };

  const categoryOptions = [
    { value: SHARED, label: 'Shared heads (no category)' },
    ...(tree.data ?? []).map((c) => ({ value: c.id, label: c.name })),
  ];

  return (
    <PageFrame>
      <PageHeader
        title="Received-Back Heads"
        subtitle="What pieces can come back from a department as, per category and sub-category"
        actions={
          canConfigure ? (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setEditing('new');
              }}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              Add head
            </Button>
          ) : undefined
        }
      />

      {notice ? (
        <Callout tone="success" role="status">
          {notice}
        </Callout>
      ) : null}
      {actionError ? <ErrorState error={actionError} title="The change was not saved" /> : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 sm:w-80">
          <label htmlFor="ohead-filter" className="form-label">
            Category
          </label>
          <Select
            id="ohead-filter"
            placeholder="All categories"
            options={categoryOptions}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
          />
        </div>
        <div className="flex min-h-11 items-center">
          <Checkbox
            id="ohead-inactive"
            label="Show inactive heads"
            checked={showInactive}
            onChange={(e) => {
              setShowInactive(e.target.checked);
            }}
          />
        </div>
      </div>

      {error ? (
        <ErrorState error={error} onRetry={reload} title="Could not load the received-back heads" />
      ) : loading || !data ? (
        <LoadingState label="Loading received-back heads…" />
      ) : visible.length === 0 ? (
        <EmptyState
          title="No received-back heads here"
          hint={
            canConfigure
              ? 'Add a head, or change the category filter.'
              : 'Change the category filter, or ask an administrator to add heads.'
          }
        />
      ) : (
        <ul
          className="m-0 grid list-none grid-cols-1 gap-4 p-0 lg:grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))]"
          data-testid="outcome-heads"
        >
          {visible.map((h) => (
            <li key={h.id} className="min-w-0">
              <Card
                as="article"
                className="flex h-full min-w-0 flex-col gap-2.5 p-4"
                data-testid={`ohead-${h.code}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="m-0 break-words font-display text-h3 font-semibold text-ink-950 [overflow-wrap:anywhere]">
                    {h.label}
                  </h2>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant="neutral">{h.code}</Badge>
                    {h.is_active ? (
                      <Badge variant="success">Active</Badge>
                    ) : (
                      <Badge variant="warning">Inactive</Badge>
                    )}
                  </span>
                </div>
                {h.description ? (
                  <p className="m-0 break-words text-sm text-foreground-muted">{h.description}</p>
                ) : null}
                {h.disposition ? (
                  <span className="flex flex-wrap gap-1.5" data-testid="ohead-disposition">
                    <Badge variant={DISPOSITION[h.disposition]?.tone ?? 'neutral'}>
                      {DISPOSITION[h.disposition]?.label ?? h.disposition}
                    </Badge>
                  </span>
                ) : null}
                {FLAG_KEYS.some((k) => h[k]) ? (
                  <span className="flex flex-wrap gap-1.5">
                    {FLAG_KEYS.filter((k) => h[k]).map((k) => (
                      <Badge key={k} variant="info">
                        {FLAG_TEXT[k].label}
                      </Badge>
                    ))}
                  </span>
                ) : null}
                <dl className="m-0 grid grid-cols-1 gap-1 text-sm [&>div]:flex [&>div]:flex-wrap [&>div]:gap-1.5 [&_dd]:m-0 [&_dd]:[overflow-wrap:anywhere] [&_dt]:min-w-[5.5rem] [&_dt]:text-foreground-muted">
                  <div>
                    <dt>Used for</dt>
                    <dd>{scopeText(h)}</dd>
                  </div>
                  <div>
                    <dt>Received</dt>
                    <dd>
                      {h.receipt_count} receipt line{h.receipt_count === 1 ? '' : 's'}
                    </dd>
                  </div>
                  <div>
                    <dt>Sort order</dt>
                    <dd>{h.sort_order}</dd>
                  </div>
                </dl>
                {canConfigure ? (
                  <div className="mt-auto flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setEditing(h);
                      }}
                      leftIcon={<Pencil size={16} aria-hidden="true" />}
                      aria-label={`Edit ${h.label} (${h.code})`}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant={h.is_active ? 'ghost' : 'outline'}
                      disabled={busyId === h.id}
                      onClick={() => {
                        toggleActive(h);
                      }}
                      aria-label={`${h.is_active ? 'Deactivate' : 'Activate'} ${h.label} (${h.code})`}
                    >
                      {h.is_active ? 'Deactivate' : 'Activate'}
                    </Button>
                  </div>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <HeadFormModal
          head={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(h, created) => {
            setEditing(null);
            refresh(created ? `Created ${h.label} (${h.code}).` : `Saved ${h.label}.`);
          }}
        />
      ) : null}
    </PageFrame>
  );
}

// --- add / edit ----------------------------------------------------------------------------------

function HeadFormModal({
  head,
  onClose,
  onSaved,
}: {
  head: OutcomeHeadAdmin | null;
  onClose: () => void;
  onSaved: (h: OutcomeHeadAdmin, created: boolean) => void;
}) {
  const treeFetcher = useCallback(() => fetchHeadTree(), []);
  const { data: tree, error: treeError, loading: treeLoading, reload } = useApiQuery(treeFetcher);
  const [label, setLabel] = useState(head?.label ?? '');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState(head?.description ?? '');
  const [sortOrder, setSortOrder] = useState(head ? String(head.sort_order) : '');
  const [flags, setFlags] = useState<HeadFlags>({
    is_wastage: head?.is_wastage ?? false,
    returns_to_routing: head?.returns_to_routing ?? false,
    forces_not_allowed: head?.forces_not_allowed ?? false,
    requires_weight: head?.requires_weight ?? false,
    can_issue_to_store: head?.can_issue_to_store ?? false,
  });
  const [disposition, setDisposition] = useState<HeadDisposition | null>(head?.disposition ?? null);
  const [cats, setCats] = useState<ReadonlySet<string>>(
    new Set(head?.categories.map((c) => c.id) ?? []),
  );
  const [subs, setSubs] = useState<ReadonlySet<string>>(
    new Set(head?.subcategories.map((s) => s.id) ?? []),
  );
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  // G-16: one key per opened form, reused on retry.
  const idem = useRef(newIdempotencyKey());

  const conflict = flagConflict(flags) ?? dispositionConflict(flags, disposition);
  const codeTrim = code.trim().toUpperCase();
  const codeOk = head !== null || codeTrim === '' || /^[A-Z][A-Z0-9_]{0,59}$/.test(codeTrim);
  const order = sortOrder.trim() === '' ? null : Number(sortOrder);
  const orderOk = order === null || (Number.isInteger(order) && order >= 0);
  const valid = label.trim() !== '' && codeOk && orderOk && conflict === null;

  const toggle = (set: ReadonlySet<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  const submit = () => {
    setSaving(true);
    setSaveError(null);
    const common = {
      label: label.trim(),
      description: description.trim() || null,
      ...flags,
      // System heads keep the disposition the system gave them.
      ...(head?.is_system ? {} : { disposition }),
      category_ids: [...cats],
      subcategory_ids: [...subs],
      reason: reason.trim() || null,
    };
    const call =
      head === null
        ? createHead(
            { ...common, disposition, code: codeTrim || null, sort_order: order },
            idem.current,
          )
        : updateHead(head.id, { ...common, ...(order === null ? {} : { sort_order: order }) });
    call.then(
      (h) => {
        setSaving(false);
        onSaved(h, head === null);
      },
      (err: unknown) => {
        setSaving(false);
        setSaveError(toApiError(err));
      },
    );
  };

  return (
    <Modal
      isOpen
      size="lg"
      onClose={onClose}
      title={head ? `Edit ${head.label}` : 'Add received-back head'}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!valid || saving}
            isLoading={saving}
            onClick={submit}
          >
            {head ? 'Save' : 'Create head'}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-3.5">
        <div>
          <label htmlFor="ohead-label" className="form-label">
            Label
          </label>
          <Input
            id="ohead-label"
            value={label}
            maxLength={120}
            onChange={(e) => {
              setLabel(e.target.value);
            }}
          />
        </div>
        {head ? (
          <p className="m-0 break-words text-sm text-foreground-muted">
            Code {head.code} (fixed). Past receipts keep the label and flags they were booked with;
            changes apply to new receipts.
          </p>
        ) : (
          <div>
            <label htmlFor="ohead-code" className="form-label">
              Code (optional)
            </label>
            <Input
              id="ohead-code"
              value={code}
              maxLength={60}
              autoCapitalize="characters"
              onChange={(e) => {
                setCode(e.target.value);
              }}
              helperText="Cannot be changed later. Left empty, it is made from the label."
              error={!codeOk ? 'Start with a letter; use A–Z, 0–9 and _' : undefined}
            />
          </div>
        )}
        <div>
          <label htmlFor="ohead-description" className="form-label">
            Description (optional)
          </label>
          <Textarea
            id="ohead-description"
            value={description}
            maxLength={500}
            rows={2}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor="ohead-order" className="form-label">
            Sort order{head ? '' : ' (optional)'}
          </label>
          <Input
            id="ohead-order"
            type="number"
            inputMode="numeric"
            min={0}
            value={sortOrder}
            onChange={(e) => {
              setSortOrder(e.target.value);
            }}
            error={!orderOk ? 'A whole number, 0 or more' : undefined}
          />
        </div>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="form-label">What happens to the pieces</legend>
          {FLAG_KEYS.map((k) => (
            <Checkbox
              key={k}
              id={`ohead-flag-${k}`}
              checked={flags[k]}
              onChange={(e) => {
                setFlags((f) => ({ ...f, [k]: e.target.checked }));
              }}
              label={FLAG_TEXT[k].label}
              helperText={FLAG_TEXT[k].hint}
            />
          ))}
          {conflict ? (
            <p role="alert" className="form-control__error">
              {conflict}
            </p>
          ) : null}
        </fieldset>

        <div>
          <label htmlFor="ohead-disposition" className="form-label">
            Disposition after the receipt
          </label>
          <Select
            id="ohead-disposition"
            placeholder="None (e.g. wastage, back to routing)"
            options={HEAD_DISPOSITIONS.map((d) => ({
              value: d,
              label: DISPOSITION[d]?.label ?? d,
            }))}
            value={disposition ?? ''}
            disabled={head?.is_system ?? false}
            onChange={(e) => {
              setDisposition(e.target.value === '' ? null : (e.target.value as HeadDisposition));
            }}
          />
          <p className="m-0 mt-1 break-words text-xs text-foreground-muted">
            {head?.is_system
              ? 'System head: its disposition is set by the system.'
              : 'Drives the Ledgers and the analysis chips. Each receipt keeps the disposition it was booked with; a change applies to new receipts.'}
          </p>
        </div>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="form-label">Used for</legend>
          <p className="m-0 mb-2 break-words text-sm text-foreground-muted">
            Tick nothing for a shared head (used by categories without heads of their own). A
            sub-category with heads of its own uses only those; otherwise its category’s.
          </p>
          {treeError ? (
            <ErrorState error={treeError} onRetry={reload} title="Could not load the categories" />
          ) : treeLoading || !tree ? (
            <LoadingState label="Loading categories…" />
          ) : (
            <ul className="m-0 list-none p-0" aria-label="Categories and sub-categories">
              {tree.map((c) => (
                <li key={c.id} className="border-b border-border py-1">
                  <div className="flex min-h-11 items-center">
                    <Checkbox
                      id={`ohead-cat-${c.id}`}
                      checked={cats.has(c.id)}
                      onChange={(e) => {
                        setCats((s) => toggle(s, c.id, e.target.checked));
                      }}
                      label={
                        <span className="inline-flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
                          <strong>{c.name}</strong>
                          <Badge variant="neutral">{c.active_head_count} active</Badge>
                          {c.is_active ? null : <Badge variant="warning">Inactive</Badge>}
                        </span>
                      }
                    />
                  </div>
                  {c.subcategories.length > 0 ? (
                    <ul className="m-0 list-none py-0 pl-7 pr-0">
                      {c.subcategories.map((s) => (
                        <li key={s.id} className="flex min-h-11 items-center">
                          <Checkbox
                            id={`ohead-sub-${s.id}`}
                            checked={subs.has(s.id)}
                            onChange={(e) => {
                              setSubs((x) => toggle(x, s.id, e.target.checked));
                            }}
                            label={
                              <span className="inline-flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
                                {s.name}
                                <Badge variant="neutral">{s.active_head_count} active</Badge>
                                {s.is_active ? null : <Badge variant="warning">Inactive</Badge>}
                              </span>
                            }
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        <div>
          <label htmlFor="ohead-reason" className="form-label">
            Reason (optional, kept in the config history)
          </label>
          <Input
            id="ohead-reason"
            value={reason}
            maxLength={500}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </div>
        {saveError ? <ErrorState error={saveError} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
