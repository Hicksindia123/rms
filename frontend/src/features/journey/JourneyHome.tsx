import { useCallback } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';

import { QueueList, QueueRowCard, SectionHeading } from '@/components/erp';
import { Button, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { age } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { cn } from '@/lib/utils';

import { fetchJourneyQueue, type JourneyEntry, type MyJourney } from './api';
import { EntryIcon, entryPath, itemPath } from './screens';

/**
 * My Work home (change plan Phase 10, AMD-22): the user's journey steps in order, with the count
 * waiting at each step and the next GS to act on. One primary action: the next GS of the first
 * step that has work.
 */
export function JourneyBoard({
  journey,
  now,
  onNavigate,
}: {
  journey: MyJourney;
  /** When the journey was fetched (stable ages between renders). */
  now: number;
  onNavigate: (path: string) => void;
}) {
  const steps = journey.entries.filter((e) => e.kind === 'STEP');
  if (steps.length === 0) return null;
  const firstBusy = steps.find((s) => (s.count ?? 0) > 0)?.code ?? null;

  return (
    <section aria-labelledby="journey-title" className="flex flex-col gap-3">
      <SectionHeading id="journey-title" title="My journey" />
      <ol
        className="journey-steps m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3"
        data-testid="journey-steps"
      >
        {steps.map((s, i) => (
          <JourneyStepCard
            key={s.code}
            step={s}
            index={i + 1}
            primary={s.code === firstBusy || (firstBusy === null && s.queue_code === null)}
            now={now}
            onNavigate={onNavigate}
          />
        ))}
      </ol>
    </section>
  );
}

function JourneyStepCard({
  step,
  index,
  primary,
  now,
  onNavigate,
}: {
  step: JourneyEntry;
  index: number;
  primary: boolean;
  now: number;
  onNavigate: (path: string) => void;
}) {
  const hasQueue = step.queue_code !== null;
  const count = step.count ?? 0;
  return (
    <li
      className={cn(
        'journey-step relative flex min-w-0 flex-col gap-2 overflow-hidden rounded-card border bg-surface p-4 shadow-elev-sm transition-[border-color,box-shadow] duration-150 hover:shadow-elev-md',
        "before:absolute before:inset-x-0 before:top-0 before:h-1 before:content-['']",
        count > 0
          ? 'journey-step--busy border-border-strong before:bg-module'
          : 'border-border before:bg-transparent',
      )}
      data-testid="journey-step"
      data-step={step.code}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="m-0 flex min-w-0 items-center gap-2 text-body font-semibold text-ink-950">
          <span
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-module-soft text-xs font-semibold tabular-nums text-ink-800"
            aria-hidden="true"
          >
            {index}
          </span>
          <span className="shrink-0 text-module" aria-hidden="true">
            <EntryIcon code={step.code} size={16} />
          </span>
          <span className="min-w-0 break-words">{step.label}</span>
        </h3>
        {hasQueue ? (
          <span
            className={cn(
              'font-display text-h2 font-semibold leading-none tabular-nums',
              count > 0 ? 'text-ink-950' : 'text-foreground-muted',
            )}
            aria-label={`${String(count)} waiting`}
          >
            {count}
          </span>
        ) : null}
      </div>
      {step.hint ? <p className="m-0 text-sm text-foreground-muted">{step.hint}</p> : null}
      {step.next ? (
        <span className="text-sm text-ink-800">
          Next: <strong>{step.next.gs_no}</strong>
          {step.next.party_name ? ` · ${step.next.party_name}` : ''}
          {step.next.since ? ` · waiting ${age(step.next.since, now)}` : ''}
        </span>
      ) : hasQueue ? (
        <span className="text-sm text-foreground-muted">Nothing waiting</span>
      ) : null}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {!hasQueue ? (
          <Button
            type="button"
            variant={primary ? 'primary' : 'secondary'}
            onClick={() => {
              onNavigate(entryPath(step));
            }}
            rightIcon={<ArrowRight size={14} aria-hidden="true" />}
          >
            Start
          </Button>
        ) : null}
        {step.next ? (
          <Button
            type="button"
            variant={primary ? 'primary' : 'secondary'}
            onClick={() => {
              if (step.next) onNavigate(itemPath(step.item_screen_key, step.next));
            }}
            aria-label={`Open next ${step.label}: ${step.next.gs_no}`}
            rightIcon={<ArrowRight size={14} aria-hidden="true" />}
          >
            Open next
          </Button>
        ) : null}
        {hasQueue && count > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onNavigate(entryPath(step));
            }}
            aria-label={`View all ${String(count)} at ${step.label}`}
          >
            View all
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** One journey step's GS list (oldest first), for steps without their own queue page. */
export function JourneyQueueView({
  code,
  onNavigate,
}: {
  code: string;
  onNavigate: (path: string) => void;
}) {
  const fetcher = useCallback(
    () => fetchJourneyQueue(code).then((q) => ({ q, at: Date.now() })),
    [code],
  );
  const { data, error, loading, reload } = useApiQuery(fetcher);
  const back = (
    <Button
      type="button"
      variant="ghost"
      onClick={() => {
        onNavigate('/mywork');
      }}
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      className="-ml-2 self-start"
    >
      My Work
    </Button>
  );

  if (error) {
    return (
      <>
        {back}
        <ErrorState error={error} onRetry={reload} title="Could not load this step" />
      </>
    );
  }
  if (loading || !data) return <LoadingState label="Loading…" />;
  const { q, at } = data;
  return (
    <section aria-labelledby="journey-queue-title" className="flex flex-col gap-3">
      {back}
      <SectionHeading id="journey-queue-title" title={q.label} count={q.total} />
      {q.hint ? <p className="m-0 text-sm text-foreground-muted">{q.hint}</p> : null}
      {q.items.length === 0 ? (
        <EmptyState
          title="Nothing waiting at this step"
          hint="New goods slips appear here when they reach it."
        />
      ) : (
        <QueueList label={q.label}>
          {q.items.map((item, i) => (
            <QueueRowCard
              key={`${item.gs_id}-${item.target_id}`}
              data-testid="journey-queue-item"
              docNo={item.gs_no}
              title={[item.party_name, item.station_name].filter(Boolean).join(' · ') || undefined}
              meta={item.since ? `Waiting ${age(item.since, at)}` : undefined}
              actions={
                <Button
                  type="button"
                  variant={i === 0 ? 'primary' : 'secondary'}
                  onClick={() => {
                    onNavigate(itemPath(q.item_screen_key, item));
                  }}
                  aria-label={`Open ${item.gs_no}`}
                  rightIcon={<ArrowRight size={14} aria-hidden="true" />}
                >
                  Open
                </Button>
              }
            />
          ))}
        </QueueList>
      )}
      {q.total > q.items.length ? (
        <p className="m-0 text-sm text-foreground-muted">
          Showing the {q.items.length} waiting longest of {q.total}.
        </p>
      ) : null}
    </section>
  );
}
