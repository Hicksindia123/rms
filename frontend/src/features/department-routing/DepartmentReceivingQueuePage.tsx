import React, { useState, useEffect } from 'react';
import { CheckCircle2, Building2, Search, RefreshCw, Printer, Clock } from 'lucide-react';
import type { ReceivingQueueItemOut, DepartmentRoutingOut } from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';
import { DepartmentReceiveModal } from './DepartmentReceiveModal';

interface DepartmentReceivingQueuePageProps {
  onPrintRoutingNote?: (routingId: string) => void;
  onOpenPrint?: (routingId: string) => void;
  onOpenGs: (gsId: string) => void;
}

export const DepartmentReceivingQueuePage: React.FC<DepartmentReceivingQueuePageProps> = ({
  onPrintRoutingNote,
  onOpenPrint,
  onOpenGs,
}) => {
  const handlePrint = (routingId: string) => {
    if (onOpenPrint) onOpenPrint(routingId);
    else if (onPrintRoutingNote) onPrintRoutingNote(routingId);
  };
  const [queue, setQueue] = useState<ReceivingQueueItemOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // Receiving modal state
  const [activeRoutingToReceive, setActiveRoutingToReceive] = useState<DepartmentRoutingOut | null>(
    null,
  );
  const [loadingRoutingDetail, setLoadingRoutingDetail] = useState(false);

  useEffect(() => {
    let active = true;
    departmentRoutingApi
      .getReceivingQueue()
      .then((data) => {
        if (!active) return;
        setQueue(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) setError(routingErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reloadQueue = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  const handleOpenReceive = (routingId: string) => {
    setLoadingRoutingDetail(true);
    setActionError(null);
    departmentRoutingApi
      .getRouting(routingId)
      .then(setActiveRoutingToReceive)
      .catch((err: unknown) => {
        setActionError(routingErrorMessage(err));
      })
      .finally(() => {
        setLoadingRoutingDetail(false);
      });
  };

  const term = searchTerm.toLowerCase();
  const filteredQueue = queue.filter(
    (item) =>
      item.routing_no.toLowerCase().includes(term) ||
      item.gs_no.toLowerCase().includes(term) ||
      item.department_label.toLowerCase().includes(term),
  );

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-success-soft p-2 text-success-fg">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-ink-900">
              Department Receiving Queue
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-foreground-muted mt-1">
            Inward verifier receives processed goods back from departments into outcome heads
            (Repaired, Wastage, Re-Route).
          </p>
        </div>

        <button
          type="button"
          onClick={reloadQueue}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-white px-3 py-2 text-xs font-medium text-ink-700 shadow-sm hover:bg-ink-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Search */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-foreground-muted" />
          <input
            type="text"
            placeholder="Search by DIN, GS number or department..."
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
            }}
            className="w-full rounded-lg border border-border-strong bg-white pl-9 pr-4 py-2 text-xs text-ink-900 shadow-sm focus:border-brand-500 focus:outline-none"
          />
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft p-4 text-xs font-medium text-danger-fg"
        >
          <span className="break-words">{actionError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => {
              setActionError(null);
            }}
            className="min-h-[44px] min-w-[44px] rounded-lg text-danger-fg hover:bg-danger-soft"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main List */}
      {loading ? (
        <div className="rounded-xl border border-border bg-white p-12 text-center text-foreground-muted animate-pulse">
          Loading department routings awaiting receipt...
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-3 rounded-xl border border-danger-border bg-danger-soft p-6 text-center text-xs font-semibold text-danger-fg"
        >
          <span className="break-words">{error}</span>
          <button
            type="button"
            onClick={reloadQueue}
            className="min-h-[44px] rounded-lg border border-danger-border bg-white px-4 text-xs font-semibold text-danger-fg hover:bg-danger-soft"
          >
            Retry
          </button>
        </div>
      ) : filteredQueue.length === 0 ? (
        <div className="rounded-xl border border-border bg-white p-12 text-center text-foreground-muted">
          <CheckCircle2 className="mx-auto h-10 w-10 text-success-fg mb-2" />
          <h3 className="text-sm font-semibold text-ink-900">All Department Routings Received</h3>
          <p className="text-xs text-foreground-muted mt-1">
            There are currently no open or partially received department routing notes.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredQueue.map((item) => (
            <div
              key={item.routing_id}
              className="rounded-xl border border-border bg-white shadow-sm p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-ink-900">
                    {item.routing_no}
                  </span>
                  <span className="text-foreground-muted">•</span>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenGs(item.gs_id);
                    }}
                    className="font-mono text-xs font-semibold text-brand-600 hover:underline"
                  >
                    {item.gs_no}
                  </button>
                  <span className="inline-flex items-center gap-1 rounded bg-ink-100 px-2 py-0.5 text-xs font-semibold text-ink-700">
                    <Building2 className="h-3 w-3 text-foreground-muted" />
                    {item.department_label} ({item.department_code})
                  </span>
                  {item.status === 'PARTIALLY_RECEIVED' ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2.5 py-0.5 text-[11px] font-semibold text-warning-fg border border-warning-border">
                      <Clock className="h-3 w-3" />
                      Partially Received
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-[11px] font-semibold text-brand-700 border border-brand-200">
                      <Clock className="h-3 w-3" />
                      Dispatched
                    </span>
                  )}
                </div>
                <div className="text-xs text-foreground-muted mt-1">
                  Dispatched on {new Date(item.dispatched_at).toLocaleString()}
                  {item.dispatched_by_name && ` by ${item.dispatched_by_name}`}
                </div>
              </div>

              {/* Quantities summary */}
              <div className="flex items-center gap-4 text-xs">
                <div className="text-right">
                  <div className="font-semibold text-ink-900">
                    {item.total_received} / {item.total_sent} pcs Received
                  </div>
                  <div className="text-warning-fg font-bold">
                    {item.total_pending} pcs pending receipt
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handlePrint(item.routing_id);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-white px-2.5 py-1.5 text-xs font-medium text-ink-700 shadow-sm hover:bg-ink-50"
                    title="Print DIN"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>DIN</span>
                  </button>

                  <button
                    type="button"
                    disabled={loadingRoutingDetail}
                    onClick={() => {
                      handleOpenReceive(item.routing_id);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-success px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-success"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Receive Goods</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Receive Modal */}
      {activeRoutingToReceive && (
        <DepartmentReceiveModal
          routing={activeRoutingToReceive}
          onClose={() => {
            setActiveRoutingToReceive(null);
          }}
          onSuccess={() => {
            setActiveRoutingToReceive(null);
            reloadQueue();
          }}
        />
      )}
    </div>
  );
};
