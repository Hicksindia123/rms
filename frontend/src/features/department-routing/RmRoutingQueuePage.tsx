import React, { useState, useEffect } from 'react';
import {
  Building2,
  Search,
  ShieldCheck,
  Send,
  Eye,
  RefreshCw,
  Store,
  Clock,
  ListChecks,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
} from '@/components/ui';
import { PageHeader, QueueLayout } from '@/components/erp';
import type { RmRoutingQueueItemOut, GsRoutingState } from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';
import { RmRoutingPlanModal } from './RmRoutingPlanModal';
import { DepartmentReconciliationPanel } from './DepartmentReconciliationPanel';
import type { GsReconciliationOut } from './types';

interface RmRoutingQueuePageProps {
  /** T4: department_routing/create — the RM plans the routing (DEC-55). */
  canPlan: boolean;
  onOpenGs: (gsId: string) => void;
  onOpenPrint?: (routingId: string) => void;
  /** Change plan Phase 7 (AMD-16): open the RM final actions of a held GS. */
  onOpenFinalActions?: (gsId: string) => void;
}

export const RmRoutingQueuePage: React.FC<RmRoutingQueuePageProps> = ({
  canPlan,
  onOpenGs,
  onOpenFinalActions,
}) => {
  const [queue, setQueue] = useState<RmRoutingQueueItemOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');

  // Dispatch modal state
  const [dispatchModalState, setDispatchModalState] = useState<GsRoutingState | null>(null);
  const [loadingDispatchGs, setLoadingDispatchGs] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Selected GS for reconciliation view
  const [selectedReconGsId, setSelectedReconGsId] = useState<string | null>(null);
  const [reconData, setReconData] = useState<GsReconciliationOut | null>(null);
  const [loadingRecon, setLoadingRecon] = useState(false);
  const [reconError, setReconError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    departmentRoutingApi
      .getRmRoutingQueue()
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

  const handleOpenDispatch = (gsId: string) => {
    setLoadingDispatchGs(true);
    setActionError(null);
    departmentRoutingApi
      .getGsRoutingState(gsId)
      .then(setDispatchModalState)
      .catch((err: unknown) => {
        setActionError(routingErrorMessage(err));
      })
      .finally(() => {
        setLoadingDispatchGs(false);
      });
  };

  const loadReconciliation = (gsId: string) => {
    setLoadingRecon(true);
    setReconError(null);
    departmentRoutingApi
      .getGsReconciliation(gsId)
      .then(setReconData)
      .catch((err: unknown) => {
        setReconData(null);
        setReconError(routingErrorMessage(err));
      })
      .finally(() => {
        setLoadingRecon(false);
      });
  };

  const handleToggleReconciliation = (gsId: string) => {
    if (selectedReconGsId === gsId) {
      setSelectedReconGsId(null);
      setReconData(null);
      setReconError(null);
      return;
    }
    setSelectedReconGsId(gsId);
    setReconData(null);
    loadReconciliation(gsId);
  };

  const term = searchTerm.toLowerCase();
  const filteredQueue = queue.filter(
    (item) =>
      item.gs_no.toLowerCase().includes(term) ||
      (item.party_name ?? '').toLowerCase().includes(term),
  );

  return (
    <QueueLayout
      header={
        <PageHeader
          title="RM Department Routing Queue"
          icon={<Building2 size={20} />}
          subtitle="Goods slips held at the intermediate store: plan where each condition goes. The Store Manager issues the planned pieces to the departments."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={reloadQueue}
              disabled={loading}
              leftIcon={
                <RefreshCw
                  size={16}
                  aria-hidden="true"
                  className={loading ? 'animate-spin motion-reduce:animate-none' : ''}
                />
              }
            >
              Refresh
            </Button>
          }
        />
      }
      toolbar={
        <div className="relative w-full sm:max-w-md">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-foreground-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            placeholder="Search by GS number or party name..."
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
            }}
            className="min-h-[44px] w-full rounded-input border border-border-strong bg-surface pl-9 pr-4 text-sm text-ink-900 focus:border-brand-500 focus:shadow-focus focus:outline-none"
          />
        </div>
      }
      notice={
        actionError ? (
          <Callout
            tone="danger"
            role="alert"
            actions={
              <IconButton
                type="button"
                aria-label="Dismiss error"
                icon={<X className="h-4 w-4" aria-hidden="true" />}
                onClick={() => {
                  setActionError(null);
                }}
              />
            }
          >
            <span className="break-words">{actionError}</span>
          </Callout>
        ) : null
      }
    >
      {loading ? (
        <LoadingState label="Loading intermediate store routing queue..." />
      ) : error ? (
        <ErrorState
          error={{ message: error }}
          onRetry={reloadQueue}
          title="Could not load the routing queue"
        />
      ) : filteredQueue.length === 0 ? (
        <EmptyState
          icon={<Store className="h-6 w-6" aria-hidden="true" />}
          title="No Goods Slips Awaiting Routing"
          hint="Goods slips approved by RM and accepted by the intermediate store will appear here for department dispatch."
        />
      ) : (
        <div className="space-y-3">
          {filteredQueue.map((item) => (
            <Card key={item.gs_id} as="div" className="overflow-hidden">
              <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-mono text-sm font-semibold text-ink-950">
                      {item.gs_no}
                    </span>
                    <Badge variant="info">
                      <Store className="h-3 w-3" aria-hidden="true" />
                      Held at Intermediate Store
                    </Badge>
                    {item.active_routings_count > 0 && (
                      <Badge variant="warning">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        {item.active_routings_count} active routing note
                        {item.active_routings_count > 1 ? 's' : ''}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 text-sm text-foreground-muted">
                    Party:{' '}
                    <span className="font-medium text-ink-800">{item.party_name || '—'}</span>
                    {' • '}Held since {new Date(item.held_since).toLocaleDateString()}
                  </div>
                  {item.planned_qty ? (
                    <div className="mt-1 text-sm text-warning-fg">
                      {item.planned_qty} pcs planned, waiting for the store issue
                    </div>
                  ) : null}
                </div>

                {/* Quantities breakdown */}
                <div className="grid grid-cols-3 gap-2 text-center text-xs sm:gap-3">
                  <div className="rounded-control bg-raised p-2 sm:px-3">
                    <span className="block text-[10px] font-medium text-foreground-muted">
                      Counted
                    </span>
                    <span className="font-bold tabular-nums text-ink-950">
                      {item.total_counted_qty}
                    </span>
                  </div>
                  <div className="rounded-control bg-brand-50 p-2 sm:px-3">
                    <span className="block text-[10px] font-medium text-brand-700">In Store</span>
                    <span className="font-bold tabular-nums text-brand-700">
                      {item.in_store_qty}
                    </span>
                  </div>
                  <div className="rounded-control bg-warning-soft p-2 sm:px-3">
                    <span className="block text-[10px] font-medium text-warning-fg">At Dept</span>
                    <span className="font-bold tabular-nums text-warning-fg">
                      {item.at_departments_qty}
                    </span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    leftIcon={
                      <ShieldCheck className="h-4 w-4 text-success-fg" aria-hidden="true" />
                    }
                    onClick={() => {
                      handleToggleReconciliation(item.gs_id);
                    }}
                  >
                    <span>
                      {selectedReconGsId === item.gs_id ? 'Hide Recon' : 'Reconciliation'}
                    </span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    leftIcon={<Eye className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => {
                      onOpenGs(item.gs_id);
                    }}
                  >
                    <span>GS Details</span>
                  </Button>

                  {onOpenFinalActions ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      leftIcon={
                        <ListChecks className="h-4 w-4 text-brand-600" aria-hidden="true" />
                      }
                      onClick={() => {
                        onOpenFinalActions(item.gs_id);
                      }}
                    >
                      <span>Final Actions</span>
                    </Button>
                  ) : null}

                  {canPlan ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={loadingDispatchGs}
                      leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                      onClick={() => {
                        handleOpenDispatch(item.gs_id);
                      }}
                    >
                      <span>Plan Routing</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {/* Inline Reconciliation Panel if opened */}
              {selectedReconGsId === item.gs_id && (
                <div className="border-t border-border bg-raised p-4 sm:p-5">
                  <DepartmentReconciliationPanel
                    reconciliation={reconData}
                    loading={loadingRecon}
                    error={reconError}
                    onRefresh={() => {
                      loadReconciliation(item.gs_id);
                    }}
                  />
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Dispatch Modal */}
      {dispatchModalState && (
        <RmRoutingPlanModal
          state={dispatchModalState}
          canPlan={canPlan}
          onClose={() => {
            setDispatchModalState(null);
          }}
          onSuccess={() => {
            setDispatchModalState(null);
            reloadQueue();
          }}
        />
      )}
    </QueueLayout>
  );
};
