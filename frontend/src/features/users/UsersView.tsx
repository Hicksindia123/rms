import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';

import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Select,
  Tabs,
} from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';

import { rolesApi, usersApi, type AdminUser, type UserListQuery } from './api';
import { DepartmentsPanel } from './DepartmentsPanel';
import { UserDrawer } from './UserDrawer';

const PAGE_SIZE = 25;

type Tab = 'users' | 'departments';
type Open = { mode: 'create' } | { mode: 'edit'; user: AdminUser } | null;

/** P1-05 user administration: users (create, edit, roles, status, password, overrides) and
 *  departments. Every value comes from the users/roles API; the backend enforces every rule. */
export function UsersView() {
  const { can, me } = useAuth();
  const isSuperAdmin = me?.profile.is_super_admin ?? false;
  const canCreate = isSuperAdmin || can('users', 'create');
  const canEdit = isSuperAdmin || can('users', 'edit');
  const canConfigure = isSuperAdmin || can('users', 'configure');
  const canViewRoles = isSuperAdmin || can('roles', 'view');

  const [tab, setTab] = useState<Tab>('users');
  const [query, setQuery] = useState<UserListQuery>({ page: 1, page_size: PAGE_SIZE, status: '' });
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchUsers = useCallback(() => usersApi.list(query), [query]);
  const users = useApiQuery(fetchUsers);
  const fetchDepartments = useCallback(() => usersApi.departments(), []);
  const departments = useApiQuery(fetchDepartments);
  const fetchRoles = useCallback(
    () => (canViewRoles ? rolesApi.list() : Promise.resolve([])),
    [canViewRoles],
  );
  const roles = useApiQuery(fetchRoles);

  const setFilter = (patch: Partial<UserListQuery>) => {
    setQuery((q) => ({ ...q, ...patch, page: 1 }));
  };

  const saved = (msg: string, user?: AdminUser) => {
    setNotice(msg);
    users.reload();
    departments.reload();
    if (user && open?.mode === 'edit') setOpen({ mode: 'edit', user });
  };

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'users', label: 'Users' },
    { id: 'departments', label: 'Departments' },
  ];

  const page = users.data;
  const from = page && page.total > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const to = page ? Math.min(page.page * page.page_size, page.total) : 0;

  return (
    <PageFrame>
      <PageHeader title="User Management" subtitle="People, roles, access and departments" />

      <Tabs
        items={tabs}
        value={tab}
        label="User management"
        onChange={(id) => {
          setTab(id as Tab);
          setNotice(null);
        }}
      >
        {tab === 'departments' ? (
          <DepartmentsPanel canConfigure={canConfigure} onChanged={users.reload} />
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setFilter({ search: search.trim() });
              }}
            >
              <label className="flex min-w-0 flex-[1_1_200px] flex-col">
                <span className="form-label">Search</span>
                <Input
                  id="user-search"
                  type="search"
                  placeholder="Name, email or employee code"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                  }}
                  onBlur={() => {
                    if ((query.search ?? '') !== search.trim())
                      setFilter({ search: search.trim() });
                  }}
                />
              </label>
              {canViewRoles && (
                <label className="flex min-w-0 flex-[1_1_200px] flex-col">
                  <span className="form-label">Role</span>
                  <Select
                    id="user-filter-role"
                    value={query.role ?? ''}
                    placeholder="All roles"
                    options={(roles.data ?? []).map((r) => ({ value: r.code, label: r.name }))}
                    onChange={(e) => {
                      setFilter({ role: e.target.value });
                    }}
                  />
                </label>
              )}
              <label className="flex min-w-0 flex-[1_1_200px] flex-col">
                <span className="form-label">Department</span>
                <Select
                  id="user-filter-department"
                  value={query.department_id ?? ''}
                  placeholder="All departments"
                  options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
                  onChange={(e) => {
                    setFilter({ department_id: e.target.value });
                  }}
                />
              </label>
              <label className="flex min-w-0 flex-[1_1_200px] flex-col">
                <span className="form-label">Status</span>
                <Select
                  id="user-filter-status"
                  value={query.status ?? ''}
                  placeholder="All"
                  options={[
                    { value: 'active', label: 'Active' },
                    { value: 'inactive', label: 'Inactive' },
                  ]}
                  onChange={(e) => {
                    setFilter({ status: e.target.value as 'active' | 'inactive' | '' });
                  }}
                />
              </label>
              {canCreate && (
                <div className="flex min-h-11 flex-none flex-col justify-end">
                  <Button
                    type="button"
                    variant="primary"
                    leftIcon={<Plus size={16} aria-hidden="true" />}
                    onClick={() => {
                      setNotice(null);
                      setOpen({ mode: 'create' });
                    }}
                  >
                    Add user
                  </Button>
                </div>
              )}
            </form>

            {notice && (
              <Callout tone="success" role="status">
                {notice}
              </Callout>
            )}

            {users.error ? (
              <ErrorState error={users.error} onRetry={users.reload} />
            ) : users.loading || !page ? (
              <LoadingState label="Loading users…" />
            ) : page.items.length === 0 ? (
              <EmptyState
                title="No users found"
                hint={
                  query.search || query.role || query.department_id || query.status
                    ? 'Try different filters.'
                    : 'Add the first user with “Add user”.'
                }
              />
            ) : (
              <>
                <Card as="div" className="overflow-hidden">
                  <ul className="m-0 list-none p-0">
                    {page.items.map((u) => (
                      <li
                        key={u.id}
                        className="flex items-center gap-3 border-t border-border px-4 py-3 first:border-t-0"
                      >
                        <div className="min-w-0 flex-auto">
                          <div className="flex flex-wrap items-center gap-1.5 break-words font-semibold text-ink-900">
                            <span>{u.full_name}</span>
                            {u.is_super_admin && <Badge variant="info">Super Admin</Badge>}
                            {!u.is_active && <Badge variant="neutral">Inactive</Badge>}
                            {u.must_change_password && u.is_active && (
                              <Badge variant="warning">Password change pending</Badge>
                            )}
                          </div>
                          <div className="mt-0.5 break-words text-[0.8125rem] text-foreground-muted">
                            {[u.email, u.employee_code, u.department?.name]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                          {u.roles.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {u.roles
                                .filter((r) => r.code !== 'SUPER_ADMIN')
                                .map((r) => (
                                  <Badge key={r.id} variant="default">
                                    {r.name}
                                  </Badge>
                                ))}
                            </div>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          className="min-w-16 flex-none"
                          onClick={() => {
                            setNotice(null);
                            setOpen({ mode: 'edit', user: u });
                          }}
                        >
                          {canEdit ? 'Manage' : 'View'}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Card>
                <nav
                  className="flex items-center justify-between gap-3 text-sm text-foreground-muted"
                  aria-label="Pages"
                >
                  <span>
                    {from}–{to} of {page.total}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={page.page <= 1}
                      onClick={() => {
                        setQuery((q) => ({ ...q, page: q.page - 1 }));
                      }}
                    >
                      Previous
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={to >= page.total}
                      onClick={() => {
                        setQuery((q) => ({ ...q, page: q.page + 1 }));
                      }}
                    >
                      Next
                    </Button>
                  </div>
                </nav>
              </>
            )}
          </div>
        )}
      </Tabs>

      {open && (
        <UserDrawer
          key={open.mode === 'edit' ? open.user.id : 'new'}
          user={open.mode === 'edit' ? open.user : null}
          roles={roles.data ?? []}
          rolesError={roles.error}
          departments={(departments.data ?? []).filter(
            (d) => d.is_active || (open.mode === 'edit' && open.user.department?.id === d.id),
          )}
          canEdit={open.mode === 'create' ? canCreate : canEdit}
          isSuperAdmin={isSuperAdmin}
          selfId={me?.profile.id ?? null}
          onClose={() => {
            setOpen(null);
          }}
          onSaved={saved}
        />
      )}
    </PageFrame>
  );
}
