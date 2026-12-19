import { useCallback, useRef, useState } from 'react';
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
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import {
  createReason,
  fetchDepartmentReasons,
  updateReason,
  type DepartmentReason,
  type DepartmentWithReasons,
} from './api';

export interface DepartmentReasonsPageProps {
  canConfigure: boolean;
}

type Editing = { dept: DepartmentWithReasons; reason: DepartmentReason | null } | null;

/**
 * Admin -> Department Reasons (DEC-92): why goods are issued to a department (Technician: Repair,
 * Inspection; Production: Mercury Extraction, Repackaging, Cleaning, Grading). While a department
 * has active reasons, the store must pick one when it routes pieces there. Codes are fixed once
 * created; reasons are deactivated, never deleted (routings keep the label they used).
 */
export function DepartmentReasonsPage({ canConfigure }: DepartmentReasonsPageProps) {
  const fetcher = useCallback(() => fetchDepartmentReasons(), []);
  const { data, error, loading, reload, setData } = useApiQuery(fetcher);
  const [showInactive, setShowInactive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);

  const refresh = (message: string) => {
    fetchDepartmentReasons().then(
      (rows) => {
        setData(rows);
        setNotice(message);
      },
      (err: unknown) => {
        setActionError(toApiError(err));
      },
    );
  };

  const toggleActive = (r: DepartmentReason) => {
    setBusyId(r.id);
    setActionError(null);
    setNotice(null);
    updateReason(r.id, { is_active: !r.is_active }).then(
      () => {
        setBusyId(null);
        refresh(`${r.label} is now ${r.is_active ? 'inactive' : 'active'}.`);
      },
      (err: unknown) => {
        setBusyId(null);
        setActionError(toApiError(err));
      },
    );
  };

  const withReasons = (data ?? []).filter((d) => d.accepts_reasons || d.reasons.length > 0);
  const noReasons = (data ?? []).filter((d) => !d.accepts_reasons && d.reasons.length === 0);

  return (
    <PageFrame>
      <PageHeader
        title="Department Reasons"
        subtitle="Why goods are sent to a department. The store picks one when it routes pieces there."
      />

      {notice ? (
        <Callout tone="success" role="status">
          {notice}
        </Callout>
      ) : null}
      {actionError ? <ErrorState error={actionError} title="The change was not saved" /> : null}

      <div className="mb-4 flex min-h-11 items-center">
        <Checkbox
          id="dreason-inactive"
          label="Show inactive reasons"
          checked={showInactive}
          onChange={(e) => {
            setShowInactive(e.target.checked);
          }}
        />
      </div>

      {error ? (
        <ErrorState error={error} onRetry={reload} title="Could not load the department reasons" />
      ) : loading || !data ? (
        <LoadingState label="Loading department reasons…" />
      ) : withReasons.length === 0 ? (
        <EmptyState
          title="No work departments"
          hint="Departments are set up in Administration → Item Field Profiles."
        />
      ) : (
        <ul
          className="m-0 grid list-none grid-cols-1 gap-4 p-0 lg:grid-cols-[repeat(auto-fill,minmax(min(100%,420px),1fr))]"
          data-testid="department-reasons"
        >
          {withReasons.map((d) => {
            const reasons = d.reasons.filter((r) => showInactive || r.is_active);
            const active = d.reasons.filter((r) => r.is_active).length;
            return (
              <li key={d.code} className="min-w-0">
                <Card
                  as="article"
                  className="flex h-full min-w-0 flex-col gap-3 p-4"
                  data-testid={`dept-${d.code}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="m-0 break-words font-display text-h3 font-semibold text-ink-950 [overflow-wrap:anywhere]">
                      {d.label}
                    </h2>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge variant="neutral">{d.code}</Badge>
                      {d.is_active ? null : <Badge variant="warning">Inactive department</Badge>}
                    </span>
                  </div>
                  <p className="m-0 break-words text-sm text-foreground-muted">
                    {d.handshake_role_name
                      ? `Goods are acknowledged and reported by: ${d.handshake_role_name}.`
                      : 'The store receives the goods back itself.'}{' '}
                    {active > 0
                      ? `The store must pick one of ${String(active)} active reason${active === 1 ? '' : 's'}.`
                      : 'No active reason: the store routes here without one.'}
                  </p>
                  {reasons.length === 0 ? (
                    <p className="m-0 text-sm text-foreground-muted">No reasons yet.</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {reasons.map((r) => (
                        <li
                          key={r.id}
                          className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
                          data-testid={`reason-${d.code}-${r.code}`}
                        >
                          <div className="min-w-0">
                            <p className="m-0 break-words text-sm font-semibold text-ink-900 [overflow-wrap:anywhere]">
                              {r.label}
                            </p>
                            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-foreground-muted">
                              <Badge variant="neutral">{r.code}</Badge>
                              {r.is_active ? (
                                <Badge variant="success">Active</Badge>
                              ) : (
                                <Badge variant="warning">Inactive</Badge>
                              )}
                              {r.books_mercury_ledger ? (
                                <Badge variant="info">Books to the Mercury Ledger</Badge>
                              ) : null}
                              <span>
                                Order {r.sort_order} · used {r.usage_count} time
                                {r.usage_count === 1 ? '' : 's'}
                              </span>
                            </span>
                          </div>
                          {canConfigure ? (
                            <div className="flex shrink-0 flex-wrap gap-2">
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => {
                                  setEditing({ dept: d, reason: r });
                                }}
                                leftIcon={<Pencil size={16} aria-hidden="true" />}
                                aria-label={`Edit ${r.label} (${d.label})`}
                              >
                                Edit
                              </Button>
                              <Button
                                type="button"
                                variant={r.is_active ? 'ghost' : 'outline'}
                                disabled={busyId === r.id}
                                onClick={() => {
                                  toggleActive(r);
                                }}
                                aria-label={`${r.is_active ? 'Deactivate' : 'Activate'} ${r.label} (${d.label})`}
                              >
                                {r.is_active ? 'Deactivate' : 'Activate'}
                              </Button>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canConfigure && d.accepts_reasons ? (
                    <div className="mt-auto">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setEditing({ dept: d, reason: null });
                        }}
                        leftIcon={<Plus size={16} aria-hidden="true" />}
                        aria-label={`Add reason to ${d.label}`}
                      >
                        Add reason
                      </Button>
                    </div>
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      {data && noReasons.length > 0 ? (
        <p className="mt-4 break-words text-sm text-foreground-muted" data-testid="no-reason-depts">
          No reasons for departments that do no work on the pieces:{' '}
          {noReasons.map((d) => d.label).join(', ')}.
        </p>
      ) : null}

      {editing ? (
        <ReasonFormModal
          dept={editing.dept}
          reason={editing.reason}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(r, created) => {
            setEditing(null);
            refresh(created ? `Added ${r.label} (${r.code}).` : `Saved ${r.label}.`);
          }}
        />
      ) : null}
    </PageFrame>
  );
}

// --- add / edit ----------------------------------------------------------------------------------

function ReasonFormModal({
  dept,
  reason,
  onClose,
  onSaved,
}: {
  dept: DepartmentWithReasons;
  reason: DepartmentReason | null;
  onClose: () => void;
  onSaved: (r: DepartmentReason, created: boolean) => void;
}) {
  const [label, setLabel] = useState(reason?.label ?? '');
  const [code, setCode] = useState('');
  const [sortOrder, setSortOrder] = useState(reason ? String(reason.sort_order) : '');
  const [why, setWhy] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  // G-16: one key per opened form, reused on retry.
  const idem = useRef(newIdempotencyKey());

  const codeTrim = code.trim().toUpperCase();
  const codeOk = reason !== null || codeTrim === '' || /^[A-Z][A-Z0-9_]{0,59}$/.test(codeTrim);
  const order = sortOrder.trim() === '' ? null : Number(sortOrder);
  const orderOk = order === null || (Number.isInteger(order) && order >= 0);
  const valid = label.trim() !== '' && codeOk && orderOk;

  const submit = () => {
    setSaving(true);
    setSaveError(null);
    const call =
      reason === null
        ? createReason(
            {
              department_code: dept.code,
              label: label.trim(),
              code: codeTrim || null,
              sort_order: order,
              reason: why.trim() || null,
            },
            idem.current,
          )
        : updateReason(reason.id, {
            label: label.trim(),
            ...(order === null ? {} : { sort_order: order }),
            reason: why.trim() || null,
          });
    call.then(
      (r) => {
        setSaving(false);
        onSaved(r, reason === null);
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
      size="md"
      onClose={onClose}
      title={reason ? `Edit ${reason.label}` : `Add reason · ${dept.label}`}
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
            {reason ? 'Save' : 'Add reason'}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-3.5">
        <div>
          <label htmlFor="dreason-label" className="form-label">
            Label
          </label>
          <Input
            id="dreason-label"
            value={label}
            maxLength={80}
            onChange={(e) => {
              setLabel(e.target.value);
            }}
          />
        </div>
        {reason ? (
          <p className="m-0 break-words text-sm text-foreground-muted">
            Code {reason.code} (fixed). Routings already saved keep the label they were saved with.
          </p>
        ) : (
          <div>
            <label htmlFor="dreason-code" className="form-label">
              Code (optional)
            </label>
            <Input
              id="dreason-code"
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
          <label htmlFor="dreason-order" className="form-label">
            Sort order{reason ? '' : ' (optional)'}
          </label>
          <Input
            id="dreason-order"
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
        <div>
          <label htmlFor="dreason-why" className="form-label">
            Reason for the change (optional, kept in the config history)
          </label>
          <Input
            id="dreason-why"
            value={why}
            maxLength={500}
            onChange={(e) => {
              setWhy(e.target.value);
            }}
          />
        </div>
        {saveError ? <ErrorState error={saveError} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
