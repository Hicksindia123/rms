import { Fragment, useCallback, useState } from 'react';
import { History, Filter, ChevronRight, ChevronDown } from 'lucide-react';

import { PageHeader, RegisterLayout } from '@/components/erp';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useApiQuery } from '@/hooks/useApiQuery';
import { apiRequest } from '@/lib/api/client';

export interface ConfigChangeLogItem {
  id: number;
  entity_type: string;
  entity_id: string | null;
  action: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  actor_email: string | null;
  actor_name: string | null;
  changed_at: string;
}

/** `GET /config/history` (backend config/history/schemas.py ConfigHistoryResponse). */
interface ConfigHistoryResponse {
  items: ConfigChangeLogItem[];
  total: number;
  page: number;
  page_size: number;
}

export function ConfigHistoryViewer() {
  const [entityFilter, setEntityFilter] = useState<string>('');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  // Through the shared client (API base URL + Bearer token + error envelope). It used to fetch a
  // relative URL — the web app's own origin, answering index.html — without a token, and dropped
  // every error, so the history was always empty (found by the DEC-79 Phase 0 tour).
  const fetchHistory = useCallback(
    () =>
      apiRequest<ConfigHistoryResponse>('/config/history', {
        query: { page: 1, page_size: 50, entity_type: entityFilter || undefined },
      }),
    [entityFilter],
  );
  const { data, error, loading, reload } = useApiQuery(fetchHistory);
  const items = data?.items ?? [];

  return (
    <RegisterLayout
      header={
        <PageHeader
          icon={<History size={22} aria-hidden="true" />}
          title="Configuration Change History & Audit Trail"
          subtitle="Insert-only audit trail. Every change to workflows, forms, option sets, number series, settings, and templates is tracked with attribution and before/after diffs."
          actions={
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <Filter size={16} className="shrink-0 text-foreground-muted" aria-hidden="true" />
              <select
                aria-label="Filter by entity type"
                className="select sm:w-auto"
                value={entityFilter}
                onChange={(e) => {
                  setEntityFilter(e.target.value);
                }}
              >
                <option value="">All Entity Types</option>
                <option value="workflow_version">Workflow Versions</option>
                <option value="form_version">Form Versions</option>
                <option value="option_item">Option Items</option>
                <option value="number_series">Number Series</option>
                <option value="system_setting">System Settings</option>
                <option value="print_template">Print Templates</option>
              </select>
            </div>
          }
        />
      }
    >
      {loading && <LoadingState label="Loading change log..." />}

      {!loading && error && (
        <ErrorState error={error} onRetry={reload} title="Could not load the change log" />
      )}

      {!loading && !error && items.length === 0 && (
        <EmptyState title="No configuration change logs found for this filter." />
      )}

      {!loading && !error && items.length > 0 && (
        <Card className="overflow-hidden">
          <div
            className="overflow-x-auto"
            tabIndex={0}
            role="region"
            aria-label="Configuration change log"
          >
            <table className="table min-w-[720px]">
              <thead>
                <tr>
                  <th className="w-10">
                    <span className="sr-only">Details</span>
                  </th>
                  <th>Timestamp</th>
                  <th>Entity</th>
                  <th>Action</th>
                  <th>Reason / Version Notes</th>
                  <th>Changed By</th>
                </tr>
              </thead>
              <tbody>
                {items.map((log) => {
                  const isExpanded = expandedId === log.id;
                  return (
                    <Fragment key={log.id}>
                      <tr
                        className={cn('cursor-pointer', isExpanded && 'bg-raised')}
                        onClick={() => {
                          setExpandedId(isExpanded ? null : log.id);
                        }}
                      >
                        <td className="text-center">
                          {/* Keyboard access: the click bubbles to the row's toggle. */}
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? 'Hide change details' : 'Show change details'}
                            className="inline-grid h-11 w-11 place-items-center rounded-control text-ink-700 hover:bg-raised focus-visible:shadow-focus focus-visible:outline-none"
                          >
                            {isExpanded ? (
                              <ChevronDown size={16} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={16} aria-hidden="true" />
                            )}
                          </button>
                        </td>
                        <td className="whitespace-nowrap text-foreground-muted">
                          {new Date(log.changed_at).toLocaleString()}
                        </td>
                        <td>
                          <span className="rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-xs font-semibold text-ink-900">
                            {log.entity_type}
                          </span>
                          {log.entity_id && (
                            <span className="ml-2 text-[0.8125rem] text-foreground-muted">
                              {log.entity_id}
                            </span>
                          )}
                        </td>
                        <td className="font-semibold text-ink-950">{log.action}</td>
                        <td className="text-ink-800">{log.reason || '—'}</td>
                        <td className="text-foreground-muted">
                          {log.actor_name || log.actor_email || 'System'}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-raised">
                          <td colSpan={6} className="!px-4 !py-4 sm:!px-6">
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div className="min-w-0">
                                <div className="mb-1 text-xs font-bold text-foreground-muted">
                                  BEFORE
                                </div>
                                <pre className="m-0 max-h-[200px] overflow-auto rounded-control border border-border bg-surface p-3 text-xs">
                                  {log.before ? JSON.stringify(log.before, null, 2) : 'null'}
                                </pre>
                              </div>
                              <div className="min-w-0">
                                <div className="mb-1 text-xs font-bold text-foreground-muted">
                                  AFTER
                                </div>
                                <pre className="m-0 max-h-[200px] overflow-auto rounded-control border border-border bg-surface p-3 text-xs">
                                  {log.after ? JSON.stringify(log.after, null, 2) : 'null'}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </RegisterLayout>
  );
}
