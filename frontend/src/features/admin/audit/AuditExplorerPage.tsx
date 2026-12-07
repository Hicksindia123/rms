import { useState, useEffect, useCallback } from 'react';
import { Download, RefreshCw, Shield, Eye } from 'lucide-react';
import { PageHeader, RegisterLayout } from '@/components/erp';
import {
  Button,
  Card,
  Input,
  Badge,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
} from '@/components/ui';
import { auditApi, type AuditLogRow, type AuditFilterParams } from '@/features/audit/api';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import { auditRowDiffs } from './auditDiffs';

const LABEL = 'mb-1 block text-xs font-semibold text-ink-700';

/** Render a diff value: primitives as text, objects/arrays as JSON. */
function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return JSON.stringify(value);
}

export function AuditExplorerPage() {
  const [tables, setTables] = useState<string[]>([]);

  // Filters
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [selectedAction, setSelectedAction] = useState<string>('');
  const [actorId, setActorId] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [requestId, setRequestId] = useState<string>('');
  const [page, setPage] = useState(0);
  const pageSize = 25;

  // Selected row for diff modal
  const [inspectRow, setInspectRow] = useState<AuditLogRow | null>(null);

  useEffect(() => {
    void auditApi
      .fetchAuditTables()
      .then(setTables)
      .catch((err: unknown) => {
        // The table filter is optional: the log still loads without it.
        console.warn('audit table list unavailable', err);
      });
  }, []);

  const fetchLog = useCallback(() => {
    const params: AuditFilterParams = {
      table_name: selectedTable || undefined,
      action: selectedAction || undefined,
      actor_id: actorId.trim() || undefined,
      from_date: fromDate || undefined,
      to_date: toDate || undefined,
      request_id: requestId.trim() || undefined,
      limit: pageSize,
      offset: page * pageSize,
    };
    return auditApi.fetchAuditLog(params);
  }, [selectedTable, selectedAction, actorId, fromDate, toDate, requestId, page]);

  const { data: logData, error: logError, loading, reload } = useApiQuery(fetchLog);
  const items = logData?.items ?? [];
  const total = logData?.total ?? 0;
  useEffect(() => {
    if (logError) console.error('[AuditExplorerPage] failed to fetch the audit log', logError);
  }, [logError]);

  const handleExportCsv = () => {
    const params: AuditFilterParams = {
      table_name: selectedTable || undefined,
      action: selectedAction || undefined,
      actor_id: actorId.trim() || undefined,
      from_date: fromDate || undefined,
      to_date: toDate || undefined,
      request_id: requestId.trim() || undefined,
    };
    const url = auditApi.getAuditExportUrl(params);
    window.open(url, '_blank');
  };

  const getActionBadge = (action: string) => {
    switch (action) {
      case 'INSERT':
        return <Badge variant="success">INSERT</Badge>;
      case 'UPDATE':
        return <Badge variant="default">UPDATE</Badge>;
      case 'DELETE':
        return <Badge variant="danger">DELETE</Badge>;
      default:
        return <Badge variant="neutral">{action}</Badge>;
    }
  };

  const totalPages = Math.ceil(total / pageSize);
  const inspectDiffs = inspectRow ? auditRowDiffs(inspectRow) : [];

  return (
    <RegisterLayout
      header={
        <PageHeader
          icon={<Shield size={22} aria-hidden="true" />}
          title="Audit Explorer"
          subtitle="System-wide tamper-evident immutable audit log."
          actions={
            <>
              <Button
                variant="secondary"
                onClick={reload}
                disabled={loading}
                leftIcon={<RefreshCw size={15} aria-hidden="true" />}
              >
                Refresh
              </Button>
              <Button
                variant="primary"
                onClick={handleExportCsv}
                leftIcon={<Download size={15} aria-hidden="true" />}
              >
                Export CSV
              </Button>
            </>
          }
        />
      }
      toolbar={
        /* Filter Controls Bar */
        <Card className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3 p-4">
          <div className="min-w-0">
            <label htmlFor="audit-filter-table" className={LABEL}>
              Table Name
            </label>
            <select
              id="audit-filter-table"
              className="select"
              value={selectedTable}
              onChange={(e) => {
                setSelectedTable(e.target.value);
                setPage(0);
              }}
            >
              <option value="">All Tables ({tables.length})</option>
              {tables.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor="audit-filter-action" className={LABEL}>
              Action
            </label>
            <select
              id="audit-filter-action"
              className="select"
              value={selectedAction}
              onChange={(e) => {
                setSelectedAction(e.target.value);
                setPage(0);
              }}
            >
              <option value="">All Actions</option>
              <option value="INSERT">INSERT</option>
              <option value="UPDATE">UPDATE</option>
              <option value="DELETE">DELETE</option>
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor="audit-filter-from" className={LABEL}>
              From Date
            </label>
            <Input
              id="audit-filter-from"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(0);
              }}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="audit-filter-to" className={LABEL}>
              To Date
            </label>
            <Input
              id="audit-filter-to"
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(0);
              }}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="audit-filter-actor" className={LABEL}>
              Actor ID / Email
            </label>
            <Input
              id="audit-filter-actor"
              type="text"
              placeholder="Search actor..."
              value={actorId}
              onChange={(e) => {
                setActorId(e.target.value);
                setPage(0);
              }}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="audit-filter-request" className={LABEL}>
              Request ID
            </label>
            <Input
              id="audit-filter-request"
              type="text"
              placeholder="Search req-id..."
              value={requestId}
              onChange={(e) => {
                setRequestId(e.target.value);
                setPage(0);
              }}
            />
          </div>
        </Card>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Audit Log Table */}
        {loading && <LoadingState label="Fetching audit logs..." />}
        {logError && (
          <ErrorState
            title="Failed to fetch audit log records. Ensure you have audit permissions."
            error={logError}
            onRetry={reload}
          />
        )}

        {!loading && items.length === 0 && (
          <EmptyState
            title="No audit entries matched"
            hint="Adjust table, action, or date filters to widen your search."
          />
        )}

        {!loading && items.length > 0 && (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Audit log">
              <table className="w-full min-w-[760px] border-collapse text-[0.8125rem]">
                <thead>
                  <tr className="border-b border-border bg-raised text-left text-foreground-muted">
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Table</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Row ID</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Diffs</th>
                    <th className="px-4 py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr
                      key={row.id}
                      className="border-b border-border transition-colors duration-100 hover:bg-raised"
                    >
                      <td className="whitespace-nowrap px-4 py-3 text-ink-900">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-ink-800">{row.table_name}</td>
                      <td className="px-4 py-3">{getActionBadge(row.action)}</td>
                      <td className="px-4 py-3 font-mono text-foreground-muted">
                        {row.row_id.length > 18 ? `${row.row_id.substring(0, 18)}...` : row.row_id}
                      </td>
                      <td className="px-4 py-3 text-ink-800">
                        {row.actor_name ||
                          (row.actor_id ? `${row.actor_id.substring(0, 8)}...` : 'System')}
                      </td>
                      <td className="px-4 py-3">
                        {row.changed_fields && row.changed_fields.length > 0 ? (
                          <span className="font-medium text-brand-700">
                            {row.changed_fields.length} field
                            {row.changed_fields.length > 1 ? 's' : ''}
                          </span>
                        ) : (
                          <span className="text-foreground-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setInspectRow(row);
                          }}
                          title="Inspect diff and payload"
                          leftIcon={<Eye size={14} aria-hidden="true" />}
                        >
                          View
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-raised px-4 py-3 text-[0.8125rem] text-foreground-muted">
              <span>
                Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, total)} of {total}{' '}
                entries
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page === 0}
                  onClick={() => {
                    setPage((p) => Math.max(0, p - 1));
                  }}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page + 1 >= totalPages}
                  onClick={() => {
                    setPage((p) => p + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            </div>
          </Card>
        )}
      </div>

      {/* Row Inspection Modal */}
      {inspectRow && (
        <Modal
          isOpen={true}
          onClose={() => {
            setInspectRow(null);
          }}
          title={`Audit Entry: ${inspectRow.table_name} (${inspectRow.action})`}
        >
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-2 break-words rounded-control bg-raised p-3 text-[0.8125rem] sm:grid-cols-2">
              <div>
                <strong>Timestamp:</strong> {formatDateTime(inspectRow.at)}
              </div>
              <div>
                <strong>Action:</strong> {inspectRow.action}
              </div>
              <div>
                <strong>Table:</strong> {inspectRow.table_name}
              </div>
              <div>
                <strong>Row ID:</strong> {inspectRow.row_id}
              </div>
              <div>
                <strong>Actor:</strong> {inspectRow.actor_name || inspectRow.actor_id || 'System'}
              </div>
              <div>
                <strong>Request ID:</strong> {inspectRow.request_id || '—'}
              </div>
            </div>

            {inspectDiffs.length > 0 && (
              <div>
                <h4 className="m-0 mb-2 text-sm font-semibold">Field Diffs</h4>
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label="Field Diffs"
                >
                  <table className="w-full border-collapse text-[0.8125rem]">
                    <thead>
                      <tr className="border-b border-border text-left text-foreground-muted">
                        <th className="px-2 py-1.5">Field</th>
                        <th className="px-2 py-1.5">Old Value</th>
                        <th className="px-2 py-1.5">New Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inspectDiffs.map((d, idx) => (
                        <tr key={idx} className="border-b border-border">
                          <td className="px-2 py-1.5 font-medium text-ink-900">
                            {d.field_label || d.field}
                          </td>
                          <td className="break-all px-2 py-1.5 text-danger-fg">
                            {formatDiffValue(d.old_value)}
                          </td>
                          <td className="break-all px-2 py-1.5 text-success-fg">
                            {formatDiffValue(d.new_value)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <h4 className="m-0 mb-1 text-sm font-semibold">Raw Payload</h4>
              <div
                className="max-h-[200px] overflow-y-auto whitespace-pre-wrap break-all rounded-control border border-border bg-sunken p-3 font-mono text-xs text-ink-900"
                tabIndex={0}
                role="region"
                aria-label="Raw Payload"
              >
                {JSON.stringify(
                  {
                    old_values: inspectRow.old_values,
                    new_values: inspectRow.new_values,
                  },
                  null,
                  2,
                )}
              </div>
            </div>

            <div className="mt-2 flex justify-end">
              <Button
                variant="secondary"
                onClick={() => {
                  setInspectRow(null);
                }}
              >
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </RegisterLayout>
  );
}
