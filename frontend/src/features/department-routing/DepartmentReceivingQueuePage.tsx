import React, { useState, useEffect } from 'react';
import { CheckCircle2, Building2, Search, RefreshCw, Printer, Clock, X } from 'lucide-react';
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
    <QueueLayout
      header={
        <PageHeader
          title="Department Receiving Queue"
          icon={<CheckCircle2 size={20} />}
          subtitle="Inward verifier receives processed goods back from departments into outcome heads (Repaired, Wastage, Re-Route)."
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
            placeholder="Search by DIN, GS number or department..."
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
        <LoadingState label="Loading department routings awaiting receipt..." />
      ) : error ? (
        <ErrorState
          error={{ message: error }}
          onRetry={reloadQueue}
          title="Could not load the receiving queue"
        />
      ) : filteredQueue.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="h-6 w-6 text-success-fg" aria-hidden="true" />}
          title="All Department Routings Received"
          hint="There are currently no open or partially received department routing notes."
        />
      ) : (
        <div className="space-y-3">
          {filteredQueue.map((item) => (
            <Card
              key={item.routing_id}
              as="div"
              className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-sm font-semibold text-ink-950">
                    {item.routing_no}
                  </span>
                  <span className="text-foreground-muted" aria-hidden="true">
                    •
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="font-mono"
                    onClick={() => {
                      onOpenGs(item.gs_id);
                    }}
                  >
                    {item.gs_no}
                  </Button>
                  <Badge variant="neutral">
                    <Building2 className="h-3 w-3" aria-hidden="true" />
                    {item.department_label} ({item.department_code})
                  </Badge>
                  {item.status === 'PARTIALLY_RECEIVED' ? (
                    <Badge variant="warning">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      Partially Received
                    </Badge>
                  ) : (
                    <Badge variant="info">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      Dispatched
                    </Badge>
                  )}
                </div>
                <div className="mt-1 text-sm text-foreground-muted">
                  Dispatched on {new Date(item.dispatched_at).toLocaleString()}
                  {item.dispatched_by_name && ` by ${item.dispatched_by_name}`}
                </div>
              </div>

              {/* Quantities summary */}
              <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:gap-4">
                <div className="sm:text-right">
                  <div className="font-semibold tabular-nums text-ink-900">
                    {item.total_received} / {item.total_sent} pcs Received
                  </div>
                  <div className="font-bold tabular-nums text-warning-fg">
                    {item.total_pending} pcs pending receipt
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    title="Print DIN"
                    leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => {
                      handlePrint(item.routing_id);
                    }}
                  >
                    <span>DIN</span>
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={loadingRoutingDetail}
                    leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => {
                      handleOpenReceive(item.routing_id);
                    }}
                  >
                    <span>Receive Goods</span>
                  </Button>
                </div>
              </div>
            </Card>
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
    </QueueLayout>
  );
};
