import { useEffect, useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { apiRequest, toApiError, type ApiError } from '@/lib/api/client';
import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Card, ErrorState, LoadingState } from '@/components/ui';

export interface SystemGuardItem {
  code: string;
  name: string;
  statement: string;
  enforcement_layer: string;
  is_locked: boolean;
}

/** G-01 … G-18 catalogue (master plan §4.2): read-only, the guards cannot be configured. */
export function SystemGuardsViewer() {
  const [guards, setGuards] = useState<SystemGuardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    async function loadGuards() {
      try {
        setLoading(true);
        setError(null);
        const data = await apiRequest<SystemGuardItem[]>('/config/system-guards');
        setGuards(data);
      } catch (err: unknown) {
        const e = toApiError(err);
        console.error('[SystemGuardsViewer] failed to load /config/system-guards', e);
        setError(e);
      } finally {
        setLoading(false);
      }
    }
    void loadGuards();
  }, [reloadKey]);

  return (
    <PageFrame width="default">
      <PageHeader
        icon={<Lock size={22} aria-hidden="true" />}
        title="System Guards Catalogue (G-01 … G-18)"
        subtitle="Master Plan §4.2 Non-bypassable integrity constraints. These guards are enforced in PostgreSQL and FastAPI services, and cannot be disabled by configuration."
        actions={
          <Badge variant="danger" className="inline-flex items-center gap-1.5">
            <Lock size={12} aria-hidden="true" /> Read-Only System Security
          </Badge>
        }
      />

      {loading && <LoadingState label="Loading system guards..." />}
      {error && (
        <ErrorState
          title="Failed to load system guards"
          error={error}
          onRetry={() => {
            setReloadKey((k) => k + 1);
          }}
        />
      )}

      {!loading && !error && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
          {guards.map((g) => (
            <Card
              key={g.code}
              as="article"
              className="flex min-w-0 flex-col justify-between gap-4 p-4 sm:p-5"
            >
              <div className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-xs bg-raised px-2 py-0.5 font-mono text-sm font-bold text-ink-950">
                    {g.code}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="success" className="inline-flex items-center gap-1">
                      <ShieldCheck size={12} aria-hidden="true" /> Locked Guard
                    </Badge>
                    <Badge variant="neutral" className="inline-flex items-center gap-1">
                      <Lock size={12} aria-hidden="true" /> Enforced in database
                    </Badge>
                  </div>
                </div>
                <h3 className="m-0 mb-2 text-body font-semibold text-ink-900 break-words">
                  {g.name}
                </h3>
                <p className="m-0 text-sm leading-relaxed text-ink-800 break-words">
                  {g.statement}
                </p>
              </div>

              <div className="border-t border-border pt-3 text-xs text-foreground-muted break-words">
                <span className="font-semibold">Enforcement: </span>
                {g.enforcement_layer}
              </div>
            </Card>
          ))}
        </div>
      )}
    </PageFrame>
  );
}
