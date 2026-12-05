import { useCallback, useMemo, useState } from 'react';
import { ArrowRight, FileWarning, Search, X } from 'lucide-react';

import { HomeLayout, QueueList, QueueRowCard, SectionHeading } from '@/components/erp';
import { Badge, Button, EmptyState, ErrorState, LoadingState, StatTile } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { AuditBanner } from '@/features/container-audit/AuditBanner';
import type { MyJourney } from '@/features/journey/api';
import { JourneyBoard, JourneyQueueView } from '@/features/journey/JourneyHome';
import { age, humanize } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { apiRequest } from '@/lib/api/client';

import { dueText, groupTasks, PAGE_SIZE, stepScreen, urgency, type TaskPage } from './tasks';

/**
 * "My Work" home. Change plan Phase 10 (AMD-22): the user's journey steps (count + next GS per
 * step, from GET /me/journey) or one step's GS list (journeyCode), then the open
 * workflow tasks for the user's roles (GET /tasks/mine), by step.
 */
export function MyWorkView({
  stepFilter,
  journeyCode,
  journey,
  journeyFetchedAt = 0,
  onNavigate,
  onOpenAudit,
}: {
  stepFilter?: string | null | undefined;
  journeyCode?: string | null | undefined;
  journey?: MyJourney | null | undefined;
  journeyFetchedAt?: number | undefined;
  onNavigate?: ((path: string) => void) | undefined;
  onOpenAudit?: (() => void) | undefined;
}) {
  const { status, me } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const signedIn = status === 'signed-in';
  const fetcher = useCallback(
    () =>
      signedIn
        ? apiRequest<TaskPage>('/tasks/mine', {
            query: { status: 'OPEN', page_size: PAGE_SIZE, step_code: stepFilter ?? null },
          }).then((page) => ({ page, fetchedAt: Date.now() }))
        : Promise.resolve(null),
    [signedIn, stepFilter],
  );
  const query = useApiQuery<{ page: TaskPage; fetchedAt: number } | null>(fetcher);
  const data = query.loading ? null : (query.data?.page ?? null);
  // "Now" is when the data arrived, so ages and due chips are stable between renders.
  const now = query.data?.fetchedAt ?? 0;
  const { error, reload } = query;

  const term = searchTerm.trim().toLowerCase();
  const groups = useMemo(() => {
    const items = (data?.items ?? []).filter(
      (t) =>
        !term ||
        t.gs_no.toLowerCase().includes(term) ||
        (t.party_name ?? '').toLowerCase().includes(term),
    );
    return groupTasks(items, now);
  }, [data, term, now]);
  const shown = groups.reduce((n, g) => n + g.tasks.length, 0);
  const overdue = groups.reduce((n, g) => n + g.overdue, 0);
  const filterLabel = stepFilter
    ? (data?.items.find((t) => t.step_code === stepFilter)?.step_label ?? humanize(stepFilter))
    : null;

  const kpis = useMemo(() => {
    const items = data?.items ?? [];
    let overdueAll = 0;
    let dueSoon = 0;
    for (const t of items) {
      const u = urgency(t, now);
      if (u === 'overdue') overdueAll += 1;
      else if (u === 'due-soon') dueSoon += 1;
    }
    const steps = (journey?.entries ?? []).filter((e) => e.kind === 'STEP');
    const busy = steps.filter((s) => (s.count ?? 0) > 0).length;
    return { overdueAll, dueSoon, busy, steps: steps.length };
  }, [data, now, journey]);

  const firstName = me?.profile.full_name.trim().split(/\s+/)[0] ?? '';
  const today = new Date();
  const hour = today.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const overline = `${greeting}${firstName ? `, ${firstName}` : ''} · ${today.toLocaleDateString(
    'en-IN',
    { weekday: 'long', day: 'numeric', month: 'long' },
  )}`;

  return (
    <HomeLayout
      title="My Work"
      overline={signedIn ? overline : undefined}
      subtitle="Where each of your steps stands, and the next goods slip to act on"
      banner={<AuditBanner onOpenAudit={onOpenAudit} />}
      kpis={
        signedIn && !journeyCode && data ? (
          <>
            <StatTile label="Open tasks" value={data.total} tone="brand" />
            <StatTile
              label="Overdue"
              value={kpis.overdueAll}
              tone={kpis.overdueAll > 0 ? 'danger' : 'neutral'}
            />
            <StatTile
              label="Due within 4 h"
              value={kpis.dueSoon}
              tone={kpis.dueSoon > 0 ? 'warning' : 'neutral'}
            />
            {kpis.steps > 0 ? (
              <StatTile
                label="Steps with work"
                value={`${String(kpis.busy)} / ${String(kpis.steps)}`}
                tone="module"
              />
            ) : null}
          </>
        ) : undefined
      }
    >
      {signedIn && journeyCode && onNavigate ? (
        <JourneyQueueView code={journeyCode} onNavigate={onNavigate} />
      ) : null}
      {signedIn && !journeyCode && journey && onNavigate ? (
        <JourneyBoard journey={journey} now={journeyFetchedAt} onNavigate={onNavigate} />
      ) : null}

      {status === 'loading' ? <LoadingState /> : null}
      {status === 'signed-out' ? (
        <EmptyState title="Sign in to see your tasks" hint="Use Sign In in the menu." />
      ) : null}
      {status === 'error' ? (
        <ErrorState error={{ message: 'Your session could not be loaded. Sign in again.' }} />
      ) : null}

      {signedIn && !journeyCode ? (
        <section aria-labelledby="assigned-tasks" className="flex flex-col gap-4">
          <SectionHeading
            id="assigned-tasks"
            title="Assigned tasks"
            count={data ? data.total : undefined}
          />
          {error ? (
            <ErrorState error={error} onRetry={reload} title="Could not load your tasks" />
          ) : !data ? (
            <LoadingState label="Loading tasks…" />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-0 flex-[1_1_220px] sm:max-w-[360px] [&_.input]:pl-9">
                  <label htmlFor="search-tasks" className="sr-only">
                    Search assigned tasks
                  </label>
                  <Search
                    size={16}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground-muted"
                  />
                  <input
                    id="search-tasks"
                    type="search"
                    className="input"
                    value={searchTerm}
                    onChange={(e) => {
                      setSearchTerm(e.target.value);
                    }}
                    placeholder="Search GS or party..."
                  />
                </div>
                <span className="text-sm text-foreground-muted">
                  {data.total} open{overdue > 0 ? ` · ${String(overdue)} overdue` : ''}
                  {data.total > data.items.length
                    ? ` · showing the ${String(data.items.length)} most urgent`
                    : ''}
                </span>
                {stepFilter && onNavigate ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      onNavigate('/mywork');
                    }}
                    aria-label={`Clear step filter ${filterLabel ?? ''}`}
                    rightIcon={<X size={14} aria-hidden="true" />}
                  >
                    {filterLabel}
                  </Button>
                ) : null}
              </div>

              {shown === 0 ? (
                <EmptyState
                  title={term ? 'No tasks match your search' : 'No open tasks'}
                  {...(term
                    ? {}
                    : { hint: 'New tasks appear here when a goods slip reaches your step.' })}
                />
              ) : (
                groups.map((g) => (
                  <section
                    key={g.code}
                    className="mywork-group flex flex-col gap-2"
                    aria-labelledby={`step-${g.code}`}
                  >
                    <h3
                      id={`step-${g.code}`}
                      className="m-0 flex flex-wrap items-center justify-between gap-2 text-body font-semibold text-ink-900"
                    >
                      <span>{g.label}</span>
                      <span className="inline-flex items-center gap-2">
                        {g.overdue > 0 ? <Badge variant="danger">{g.overdue} overdue</Badge> : null}
                        <Badge variant="info">{g.tasks.length}</Badge>
                      </span>
                    </h3>
                    <QueueList label={g.label}>
                      {g.tasks.map((t) => {
                        const u = urgency(t, now);
                        const due = dueText(t, u, now);
                        const stepName = t.step_label ?? humanize(t.step_code);
                        const party = [t.party_name, t.station_name].filter(Boolean).join(' · ');
                        return (
                          <QueueRowCard
                            key={t.id}
                            data-testid="task-card"
                            tone={
                              u === 'overdue' ? 'danger' : u === 'due-soon' ? 'warning' : 'normal'
                            }
                            docNo={t.gs_no}
                            badges={
                              <>
                                <Badge variant="info">{stepName}</Badge>
                                {t.missing_documentation ? (
                                  <span
                                    role="img"
                                    aria-label="Missing documentation"
                                    title="Missing documentation"
                                    className="inline-flex text-warning-fg"
                                  >
                                    <FileWarning size={16} aria-hidden="true" />
                                  </span>
                                ) : null}
                                {due ? (
                                  <Badge variant={u === 'overdue' ? 'danger' : 'warning'}>
                                    {due}
                                  </Badge>
                                ) : null}
                              </>
                            }
                            title={party || undefined}
                            meta={`Cartons: ${String(t.carton_count)} · Waiting ${age(t.created_at, now)}`}
                            actions={
                              onNavigate ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    onClick={() => {
                                      onNavigate(stepScreen(t.step_code, t.gs_id));
                                    }}
                                    aria-label={`Open ${stepName} for ${t.gs_no}`}
                                    rightIcon={<ArrowRight size={14} aria-hidden="true" />}
                                  >
                                    Open
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => {
                                      onNavigate(`/gs/${t.gs_id}`);
                                    }}
                                    aria-label={`Goods slip ${t.gs_no}`}
                                  >
                                    GS
                                  </Button>
                                </>
                              ) : undefined
                            }
                          />
                        );
                      })}
                    </QueueList>
                  </section>
                ))
              )}
            </>
          )}
        </section>
      ) : null}
    </HomeLayout>
  );
}
