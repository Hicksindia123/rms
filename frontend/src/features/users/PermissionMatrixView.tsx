import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';

import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Select,
  useConfirm,
} from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import {
  ACTIONS,
  moduleLabel,
  rolesApi,
  type CataloguePermission,
  type Role,
  type RolePermission,
  type Scope,
} from './api';

type Grants = Record<string, Scope>; // key "module.action"

const HEAD_CELL =
  'sticky top-0 z-[1] border-b border-border bg-raised px-2 py-2.5 font-semibold capitalize text-ink-700';
const CHECK = 'h-[18px] w-[18px] cursor-pointer';

const SCOPES: Array<{ value: Scope; label: string }> = [
  { value: 'all', label: 'All records' },
  { value: 'department', label: 'Own department' },
  { value: 'own', label: 'Own records' },
];

function toGrants(rows: RolePermission[]): Grants {
  return Object.fromEntries(rows.map((r) => [`${r.module_code}.${r.action}`, r.scope]));
}

function sameGrants(a: Grants, b: Grants): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** P1-05 roles & permission matrix (modules × actions with scope). The backend enforces every
 *  rule: system roles stay, SUPER_ADMIN is locked, no editing a role you hold yourself. */
export function PermissionMatrixView() {
  const confirm = useConfirm();
  const { can, me } = useAuth();
  const isSuperAdmin = me?.profile.is_super_admin ?? false;
  const canCreate = isSuperAdmin || can('roles', 'create');
  const canEdit = isSuperAdmin || can('roles', 'edit');
  const canDelete = isSuperAdmin || can('roles', 'delete');
  const canConfigure = isSuperAdmin || can('roles', 'configure');
  const myRoleCodes = useMemo(() => new Set(me?.roles.map((r) => r.code) ?? []), [me]);

  const fetchRoles = useCallback(() => rolesApi.list(), []);
  const roles = useApiQuery(fetchRoles);
  const fetchCatalogue = useCallback(() => rolesApi.catalogue(), []);
  const catalogue = useApiQuery(fetchCatalogue);

  const [roleId, setRoleId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; role: Role } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);

  const selected = roles.data?.find((r) => r.id === roleId) ?? roles.data?.[0] ?? null;

  const choose = async (id: string) => {
    if (
      dirty &&
      !(await confirm({
        title: 'Discard your unsaved permission changes?',
        confirmLabel: 'Discard changes',
        danger: true,
      }))
    )
      return;
    setDirty(false);
    setNotice(null);
    setRoleId(id);
  };

  if (roles.error) return <ErrorState error={roles.error} onRetry={roles.reload} />;
  if (catalogue.error) return <ErrorState error={catalogue.error} onRetry={catalogue.reload} />;
  if (!roles.data || !catalogue.data) return <LoadingState label="Loading roles…" />;

  return (
    <PageFrame>
      <PageHeader title="Roles & Permissions" subtitle="What each role can see and do" />

      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-2.5" aria-label="Roles">
          <div className="md:hidden">
            <Select
              aria-label="Role"
              value={selected?.id ?? ''}
              options={roles.data.map((r) => ({
                value: r.id,
                label: r.is_active ? r.name : `${r.name} (retired)`,
              }))}
              onChange={(e) => {
                void choose(e.target.value);
              }}
            />
          </div>
          <ul className="m-0 hidden list-none flex-col gap-0.5 p-0 md:flex">
            {roles.data.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center justify-between gap-2 rounded-input px-3 text-left text-sm text-ink-800 hover:bg-raised aria-[current=true]:bg-sunken aria-[current=true]:font-semibold aria-[current=true]:text-ink-950"
                  aria-current={selected?.id === r.id}
                  onClick={() => {
                    void choose(r.id);
                  }}
                >
                  <span>
                    {r.name}
                    {!r.is_active && (
                      <span className="ml-1 text-xs text-foreground-muted">(retired)</span>
                    )}
                  </span>
                  <span className="min-w-6 rounded-full bg-raised px-1.5 text-center text-xs text-foreground-muted">
                    {r.user_count}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {canCreate && (
            <Button
              type="button"
              onClick={() => {
                setDialog({ mode: 'create' });
              }}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              New role
            </Button>
          )}
        </aside>

        <section className="flex min-w-0 flex-col gap-3">
          {notice && (
            <Callout tone="success" role="status">
              {notice}
            </Callout>
          )}
          {selected ? (
            <RoleMatrix
              key={selected.id}
              role={selected}
              catalogue={catalogue.data}
              readOnlyReason={
                !canConfigure
                  ? 'You can view this matrix but not change it.'
                  : selected.code === 'SUPER_ADMIN'
                    ? 'The Super Admin role always holds every permission.'
                    : !isSuperAdmin && myRoleCodes.has(selected.code)
                      ? 'You hold this role, so you cannot change its permissions.'
                      : null
              }
              canEdit={canEdit}
              canDelete={canDelete && !selected.is_system && selected.user_count === 0}
              onDirty={setDirty}
              onEdit={() => {
                setDialog({ mode: 'edit', role: selected });
              }}
              onSaved={(msg) => {
                setDirty(false);
                setNotice(msg);
                roles.reload();
              }}
              onDeleted={(msg) => {
                setDirty(false);
                setNotice(msg);
                setRoleId(null);
                roles.reload();
              }}
            />
          ) : (
            <EmptyState title="No roles" />
          )}
        </section>
      </div>

      {dialog && (
        <RoleDialog
          role={dialog.mode === 'edit' ? dialog.role : null}
          onClose={() => {
            setDialog(null);
          }}
          onSaved={(msg, role) => {
            setDialog(null);
            setNotice(msg);
            roles.reload();
            setRoleId(role.id);
          }}
        />
      )}
    </PageFrame>
  );
}

function RoleMatrix({
  role,
  catalogue,
  readOnlyReason,
  canEdit,
  canDelete,
  onDirty,
  onEdit,
  onSaved,
  onDeleted,
}: {
  role: Role;
  catalogue: CataloguePermission[];
  readOnlyReason: string | null;
  canEdit: boolean;
  canDelete: boolean;
  onDirty: (dirty: boolean) => void;
  onEdit: () => void;
  onSaved: (msg: string) => void;
  onDeleted: (msg: string) => void;
}) {
  const confirm = useConfirm();
  const fetchPermissions = useCallback(() => rolesApi.permissions(role.id), [role.id]);
  const saved = useApiQuery(fetchPermissions);
  const [grants, setGrants] = useState<Grants | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const original = useMemo(() => toGrants(saved.data ?? []), [saved.data]);
  const current = grants ?? original;
  const dirty = grants !== null && !sameGrants(grants, original);
  const readOnly = readOnlyReason !== null;

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);

  const modules = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const p of catalogue) {
      map.set(p.module_code, (map.get(p.module_code) ?? new Set()).add(p.action));
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [catalogue]);
  const actions = useMemo(
    () => ACTIONS.filter((a) => catalogue.some((p) => p.action === a)),
    [catalogue],
  );

  const rowScope = (module: string): Scope | '' => {
    const scopes = new Set(
      Object.entries(current)
        .filter(([k]) => k.startsWith(`${module}.`))
        .map(([, s]) => s),
    );
    return scopes.size === 1 ? ([...scopes][0] ?? '') : scopes.size === 0 ? 'all' : '';
  };

  const toggle = (module: string, action: string, on: boolean) => {
    const key = `${module}.${action}`;
    const next: Grants = Object.fromEntries(Object.entries(current).filter(([k]) => k !== key));
    if (on) next[key] = rowScope(module) || 'all';
    setGrants(next);
  };

  const setScope = (module: string, scope: Scope) => {
    const next = { ...current };
    for (const k of Object.keys(next)) if (k.startsWith(`${module}.`)) next[k] = scope;
    setGrants(next);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: RolePermission[] = Object.entries(current).map(([k, scope]) => {
        const [module_code = '', action = ''] = k.split('.');
        return { module_code, action, scope };
      });
      await rolesApi.replacePermissions(role.id, body, reason.trim() || null);
      setGrants(null);
      setReason('');
      saved.reload();
      onSaved(`Saved permissions for ${role.name}. Users see the change after a refresh.`);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (
      !(await confirm({
        title: `Delete the role ${role.name}?`,
        confirmLabel: 'Delete role',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await rolesApi.remove(role.id);
      onDeleted(`Deleted ${role.name}.`);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  if (saved.error) return <ErrorState error={saved.error} onRetry={saved.reload} />;
  if (!saved.data) return <LoadingState label="Loading permissions…" />;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 flex flex-wrap items-center gap-2 font-display text-lg font-semibold text-ink-950">
            {role.name} {role.is_system && <Badge variant="neutral">System</Badge>}
            {!role.is_active && <Badge variant="warning">Retired</Badge>}
          </h2>
          <p className="m-0 mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
            {role.code} · {role.user_count} {role.user_count === 1 ? 'user' : 'users'}
            {role.description ? ` · ${role.description}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <Button type="button" size="sm" onClick={onEdit}>
              Rename
            </Button>
          )}
          {canDelete && (
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                void remove();
              }}
            >
              Delete
            </Button>
          )}
        </div>
      </div>

      {readOnlyReason && (
        <p className="m-0 mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
          {readOnlyReason}
        </p>
      )}

      {/* Desktop: grid with sticky header. */}
      <div
        className="hidden max-h-[60vh] overflow-auto rounded-card border border-border bg-surface md:block"
        role="region"
        aria-label={`Permissions of ${role.name}`}
        tabIndex={0}
      >
        <table className="w-full border-separate border-spacing-0 text-[0.8125rem]">
          <thead>
            <tr>
              <th scope="col" className={HEAD_CELL}>
                Module
              </th>
              {actions.map((a) => (
                <th key={a} scope="col" className={HEAD_CELL}>
                  {a}
                </th>
              ))}
              <th scope="col" className={HEAD_CELL}>
                Scope
              </th>
            </tr>
          </thead>
          <tbody className="[&>tr+tr>*]:border-t [&>tr+tr>*]:border-border">
            {modules.map(([module, available]) => (
              <tr key={module}>
                <th
                  scope="row"
                  className="whitespace-nowrap px-3 py-2 text-left font-medium text-ink-950"
                >
                  {moduleLabel(module)}
                </th>
                {actions.map((a) => (
                  <td key={a} className="px-2 py-1.5 text-center">
                    {available.has(a) && (
                      <input
                        type="checkbox"
                        className={CHECK}
                        aria-label={`${moduleLabel(module)} ${a}`}
                        checked={`${module}.${a}` in current}
                        disabled={readOnly}
                        onChange={(e) => {
                          toggle(module, a, e.target.checked);
                        }}
                      />
                    )}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-center">
                  <ScopeSelect
                    value={rowScope(module)}
                    disabled={readOnly}
                    onChange={(s) => {
                      setScope(module, s);
                    }}
                    label={`${moduleLabel(module)} scope`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phones: one accordion per module. */}
      <div className="md:hidden">
        {modules.map(([module, available]) => {
          const count = [...available].filter((a) => `${module}.${a}` in current).length;
          return (
            <details
              key={module}
              className="rounded-card border border-solid border-border bg-surface [&+&]:mt-2"
            >
              <summary className="flex min-h-11 cursor-pointer items-center justify-between px-3 font-medium">
                <span>{moduleLabel(module)}</span>
                <span className="min-w-6 rounded-full bg-raised px-1.5 text-center text-xs text-foreground-muted">
                  {count}
                </span>
              </summary>
              <div className="flex flex-col gap-1 px-3 pb-3">
                {actions
                  .filter((a) => available.has(a))
                  .map((a) => (
                    <label key={a} className="flex min-h-11 items-center gap-2.5 capitalize">
                      <input
                        type="checkbox"
                        className={CHECK}
                        checked={`${module}.${a}` in current}
                        disabled={readOnly}
                        onChange={(e) => {
                          toggle(module, a, e.target.checked);
                        }}
                      />
                      <span>{a}</span>
                    </label>
                  ))}
                <ScopeSelect
                  value={rowScope(module)}
                  disabled={readOnly}
                  onChange={(s) => {
                    setScope(module, s);
                  }}
                  label={`${moduleLabel(module)} scope`}
                />
              </div>
            </details>
          );
        })}
      </div>

      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2 [&>:first-child]:flex-[1_1_240px]">
          <Input
            aria-label="Reason for the change"
            placeholder="Reason for the change (optional)"
            value={reason}
            maxLength={500}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={!dirty || busy}
              onClick={() => {
                setGrants(null);
              }}
            >
              Discard
            </Button>
            <Button
              type="button"
              variant="primary"
              isLoading={busy}
              disabled={!dirty}
              onClick={() => {
                void save();
              }}
            >
              Save permissions
            </Button>
          </div>
        </div>
      )}
      {error && (
        <Callout tone="danger" role="alert" icon={null} className="px-2.5 py-2">
          {error.message}
          {error.requestId ? ` (ref ${error.requestId})` : ''}
        </Callout>
      )}
    </div>
  );
}

function ScopeSelect({
  value,
  disabled,
  onChange,
  label,
}: {
  value: Scope | '';
  disabled: boolean;
  onChange: (scope: Scope) => void;
  label: string;
}) {
  return (
    <select
      className="min-h-9 rounded-input border border-solid border-border-strong bg-surface px-1.5 text-[0.8125rem]"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value as Scope);
      }}
    >
      {value === '' && <option value="">Mixed</option>}
      {SCOPES.map((s) => (
        <option key={s.value} value={s.value}>
          {s.label}
        </option>
      ))}
    </select>
  );
}

function RoleDialog({
  role,
  onClose,
  onSaved,
}: {
  role: Role | null;
  onClose: () => void;
  onSaved: (msg: string, role: Role) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = role
        ? await rolesApi.update(role.id, {
            name: name.trim(),
            description: description.trim() || null,
          })
        : await rolesApi.create({
            code: code.trim(),
            name: name.trim(),
            description: description.trim() || null,
          });
      onSaved(
        role ? `Saved ${out.name}.` : `Created ${out.name}. Now choose its permissions.`,
        out,
      );
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  const valid = name.trim().length > 0 && (role !== null || code.trim().length >= 2);
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={role ? `Rename ${role.name}` : 'New role'}
      footer={
        <>
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void submit();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {role ? (
          <p className="m-0 mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
            Code: <strong>{role.code}</strong> (cannot be changed)
          </p>
        ) : (
          <label className="flex min-w-0 flex-col">
            <span className="form-label">
              Code<span className="required-star">*</span>
            </span>
            <Input
              id="role-code"
              value={code}
              maxLength={60}
              placeholder="e.g. QUALITY_INSPECTOR"
              onChange={(e) => {
                setCode(e.target.value.toUpperCase());
              }}
            />
          </label>
        )}
        <label className="flex min-w-0 flex-col">
          <span className="form-label">
            Name<span className="required-star">*</span>
          </span>
          <Input
            id="role-name"
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <label className="flex min-w-0 flex-col">
          <span className="form-label">Description</span>
          <Input
            id="role-description"
            value={description}
            maxLength={500}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
          />
        </label>
        {error && (
          <Callout tone="danger" role="alert" icon={null} className="px-2.5 py-2">
            {error.message}
            {error.requestId ? ` (ref ${error.requestId})` : ''}
          </Callout>
        )}
      </div>
    </Modal>
  );
}
