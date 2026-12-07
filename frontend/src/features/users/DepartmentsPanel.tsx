import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';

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
import { toApiError, type ApiError } from '@/lib/api/client';

import { usersApi, type Department } from './api';

type Editing = { mode: 'create' } | { mode: 'edit'; dept: Department };

/** P1-05: departments (code immutable; deactivate instead of delete). */
export function DepartmentsPanel({
  canConfigure,
  onChanged,
}: {
  canConfigure: boolean;
  onChanged: () => void;
}) {
  const fetchDepartments = useCallback(() => usersApi.departments(), []);
  const departments = useApiQuery(fetchDepartments);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {canConfigure && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex min-h-11 flex-none flex-col justify-end">
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setNotice(null);
                setEditing({ mode: 'create' });
              }}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              Add department
            </Button>
          </div>
        </div>
      )}
      {notice && (
        <Callout tone="success" role="status">
          {notice}
        </Callout>
      )}
      {departments.error ? (
        <ErrorState error={departments.error} onRetry={departments.reload} />
      ) : departments.loading || !departments.data ? (
        <LoadingState label="Loading departments…" />
      ) : departments.data.length === 0 ? (
        <EmptyState title="No departments yet" />
      ) : (
        <Card as="div" className="overflow-hidden">
          <ul className="m-0 list-none p-0">
            {departments.data.map((d) => (
              <li
                key={d.id}
                className="flex items-center gap-3 border-t border-border px-4 py-3 first:border-t-0"
              >
                <div className="min-w-0 flex-auto">
                  <div className="flex flex-wrap items-center gap-1.5 break-words font-semibold text-ink-900">
                    <span>{d.name}</span>
                    <Badge variant="info">{d.code}</Badge>
                    {!d.is_active && <Badge variant="neutral">Inactive</Badge>}
                  </div>
                  <div className="m-0 mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
                    {d.user_count} {d.user_count === 1 ? 'user' : 'users'}
                  </div>
                </div>
                {canConfigure && (
                  <Button
                    type="button"
                    size="sm"
                    className="min-w-16 flex-none"
                    onClick={() => {
                      setNotice(null);
                      setEditing({ mode: 'edit', dept: d });
                    }}
                  >
                    Edit
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {editing && (
        <DepartmentDialog
          editing={editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(msg) => {
            setEditing(null);
            setNotice(msg);
            departments.reload();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function DepartmentDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: Editing;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const dept = editing.mode === 'edit' ? editing.dept : null;
  const [code, setCode] = useState('');
  const [name, setName] = useState(dept?.name ?? '');
  const [active, setActive] = useState(dept?.is_active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (dept) {
        const out = await usersApi.updateDepartment(dept.id, {
          name: name.trim(),
          is_active: active,
        });
        onSaved(`Saved ${out.name}.`);
      } else {
        const out = await usersApi.createDepartment(code.trim(), name.trim());
        onSaved(`Added ${out.name} (${out.code}).`);
      }
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  const valid = name.trim().length > 0 && (dept !== null || code.trim().length >= 2);
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={dept ? `Edit ${dept.name}` : 'Add department'}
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
        {dept ? (
          <p className="m-0 mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
            Code: <strong>{dept.code}</strong> (cannot be changed)
          </p>
        ) : (
          <label className="flex min-w-0 flex-col">
            <span className="form-label">
              Code<span className="required-star">*</span>
            </span>
            <Input
              id="dept-code"
              value={code}
              maxLength={40}
              placeholder="e.g. QUALITY_LAB"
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
            id="dept-name"
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        {dept && (
          <Checkbox
            id="dept-active"
            label="Active"
            checked={active}
            onChange={(e) => {
              setActive(e.target.checked);
            }}
          />
        )}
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
