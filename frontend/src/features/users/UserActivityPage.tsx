import { useCallback, useEffect } from 'react';
import { Clock, Globe, Laptop, RefreshCw } from 'lucide-react';

import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Button, Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { auditApi, type UserActivityItem } from '@/features/audit/api';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

interface UserActivityPageProps {
  userId: string;
  userName?: string;
  onBack?: () => void;
}

export function UserActivityPage({ userId, userName, onBack }: UserActivityPageProps) {
  const fetchActivity = useCallback(() => auditApi.fetchUserActivity(userId, 50), [userId]);
  const { data, error: loadError, loading, reload } = useApiQuery(fetchActivity);
  const items: UserActivityItem[] = data?.items ?? [];
  const error = loadError ? 'Failed to load user activity log.' : null;

  useEffect(() => {
    if (loadError) console.error('user activity: load failed', { userId, error: loadError });
  }, [loadError, userId]);

  return (
    <PageFrame width="narrow" className="max-w-[900px]">
      <PageHeader
        title="User Activity Log"
        subtitle={`Sessions and sign-in audit history for user ${userName ? `"${userName}"` : userId}.`}
        {...(onBack ? { back: { label: 'Back to Users', onClick: onBack } } : {})}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={reload}
            disabled={loading}
            leftIcon={<RefreshCw size={14} aria-hidden="true" />}
          >
            Refresh
          </Button>
        }
      />

      {loading && <LoadingState label="Fetching user sessions..." />}
      {error && loadError && <ErrorState error={loadError} onRetry={reload} title={error} />}

      {!loading && !error && items.length === 0 && (
        <EmptyState
          title="No activity recorded"
          hint="Login events and user sessions will be logged here."
        />
      )}

      {!loading && items.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-border bg-raised px-4 py-3 text-sm font-semibold text-ink-700">
            Recent Sessions ({items.length})
          </div>
          <ul className="m-0 list-none p-0">
            {items.map((act) => (
              <li
                key={act.id}
                className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4 last:border-b-0"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600"
                    aria-hidden="true"
                  >
                    <Laptop size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink-900">{act.activity_type}</span>
                      <Badge variant="success">Active</Badge>
                    </div>
                    {act.description && (
                      <div className="break-words text-[0.8125rem] text-foreground-muted">
                        {act.description}
                      </div>
                    )}
                    <div className="mt-1 flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-muted">
                      {act.ip_address && (
                        <span className="flex items-center gap-1">
                          <Globe size={12} aria-hidden="true" /> IP: {act.ip_address}
                        </span>
                      )}
                      {act.user_agent && (
                        <span className="min-w-0 max-w-[300px] truncate">UA: {act.user_agent}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[0.8125rem] text-foreground-muted">
                  <Clock size={14} aria-hidden="true" />
                  {formatDateTime(act.created_at)}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </PageFrame>
  );
}
