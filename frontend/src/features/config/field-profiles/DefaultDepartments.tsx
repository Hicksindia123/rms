/**
 * DEC-78: the department each condition (CATEGORISATION field) is SUGGESTED to at store routing.
 * Only a suggestion: the store user may route the pieces to any department the profile allows.
 * The choice is stored on the library entry (one value per condition code), so it applies wherever
 * the condition is used. Departments offered = the effective departments of the shown scope.
 */
import { useCallback, useState } from 'react';

import { ErrorState, LoadingState, Select } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import { fieldProfilesApi, type ScopeProfile } from './api';

export function DefaultDepartments({
  profile,
  canEdit,
}: {
  profile: ScopeProfile;
  canEdit: boolean;
}) {
  const fetchConditions = useCallback(() => fieldProfilesApi.fields('CATEGORISATION'), []);
  const library = useApiQuery(fetchConditions);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const conditions =
    profile.groups.find((g) => g.field_group === 'CATEGORISATION')?.effective ?? [];
  const departments = profile.groups.find((g) => g.field_group === 'DEPARTMENT')?.effective ?? [];
  if (conditions.length === 0) return null;
  if (library.error && !library.data) {
    return (
      <ErrorState
        error={library.error}
        onRetry={library.reload}
        title="Could not load the suggested departments"
      />
    );
  }
  if (!library.data) return <LoadingState label="Loading suggested departments…" />;
  const byId = new Map(library.data.map((f) => [f.id, f]));

  const change = (fieldId: string, label: string, value: string) => {
    setBusyId(fieldId);
    setError(null);
    setNotice(null);
    fieldProfilesApi
      .setDefaultDepartment(fieldId, value || null, 'Suggested department changed (DEC-78)')
      .then((f) => {
        library.setData(library.data?.map((x) => (x.id === f.id ? f : x)) ?? [f]);
        setNotice(`Saved the suggested department of ${label}.`);
      })
      .catch((err: unknown) => {
        setError(toApiError(err));
      })
      .finally(() => {
        setBusyId(null);
      });
  };

  return (
    <div className="mt-4" data-testid="default-departments">
      <h3 className="ifp-group__title">Suggested department per condition</h3>
      <p className="masters-row__meta">
        Offered at store routing; the store user can still choose another department.
      </p>
      {notice && (
        <p className="masters-notice" role="status">
          {notice}
        </p>
      )}
      {error && <ErrorState error={error} title="Could not save" />}
      <ul className="masters-list">
        {conditions.map((c) => {
          const current = byId.get(c.field_id)?.default_department_id ?? '';
          const options = departments.map((d) => ({ value: d.field_id, label: d.label }));
          if (current && !options.some((o) => o.value === current)) {
            // A suggestion outside this scope's departments is kept visible (not offered there).
            options.push({
              value: current,
              label: `${byId.get(current)?.label ?? 'Department'} (not enabled here)`,
            });
          }
          const id = `ifp-default-${c.field_id}`;
          return (
            <li key={c.field_id} className="masters-row">
              <div className="masters-row__main">
                <label htmlFor={id} className="masters-row__title">
                  {c.label}
                </label>
                <Select
                  id={id}
                  value={current}
                  options={options}
                  placeholder="No suggestion"
                  disabled={!canEdit || busyId !== null}
                  onChange={(e) => {
                    change(c.field_id, c.label, e.target.value);
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
