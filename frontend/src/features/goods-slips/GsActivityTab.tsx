import { useCallback, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCheck,
  FileText,
  History,
  Package,
  Shield,
  Truck,
  User,
} from 'lucide-react';

import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  SegmentedControl,
} from '@/components/ui';
import { auditApi, type GsActivityItem } from '@/features/audit/api';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

interface GsActivityTabProps {
  gsId: string;
}

type CategoryFilter = 'ALL' | 'STATUS' | 'STOCK' | 'DOCUMENT' | 'COMMERCIAL' | 'AUDIT';

/** Field-diff values are JSON: primitives print as-is, objects / arrays as JSON. */
function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Icon + tone per activity category (visual only; categories come from the API). */
const CATEGORY_STYLE: Record<string, { icon: typeof Activity; tone: string }> = {
  STATUS: { icon: Truck, tone: 'text-brand-600' },
  STOCK: { icon: Package, tone: 'text-success' },
  DOCUMENT: { icon: FileText, tone: 'text-info' },
  COMMERCIAL: { icon: FileCheck, tone: 'text-warning-fg' },
  AUDIT: { icon: Shield, tone: 'text-module-admin' },
};

function CategoryIcon({ category }: { category: string }) {
  const s = CATEGORY_STYLE[category] ?? { icon: Activity, tone: 'text-foreground-muted' };
  const Icon = s.icon;
  return <Icon size={14} aria-hidden="true" className={s.tone} />;
}

const CATEGORIES: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All Activities' },
  { id: 'STATUS', label: 'Status' },
  { id: 'STOCK', label: 'Stock Movements' },
  { id: 'DOCUMENT', label: 'Documents' },
  { id: 'COMMERCIAL', label: 'Commercial / CN' },
  { id: 'AUDIT', label: 'Field Edits' },
];

/** GS activity timeline (P4-04), DEC-79 wave 5.1: tokens + kit, no inline styles. */
export function GsActivityTab({ gsId }: GsActivityTabProps) {
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('ALL');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const fetchActivity = useCallback(
    () => auditApi.fetchGsActivity(gsId, activeCategory === 'ALL' ? undefined : activeCategory),
    [gsId, activeCategory],
  );
  const activity = useApiQuery(fetchActivity);
  const items: GsActivityItem[] = activity.data?.items ?? [];
  const loading = activity.loading;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          label="Activity type"
          size="sm"
          value={activeCategory}
          onChange={(v) => {
            setActiveCategory(v as CategoryFilter);
          }}
          options={CATEGORIES.map((c) => ({ value: c.id, label: c.label }))}
        />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            activity.reload();
          }}
          leftIcon={<History size={14} aria-hidden="true" />}
        >
          Refresh
        </Button>
      </div>

      {loading ? <LoadingState label="Loading activity timeline..." /> : null}
      {activity.error ? (
        <ErrorState
          error={activity.error}
          onRetry={activity.reload}
          title="Failed to load activity history."
        />
      ) : null}

      {!loading && !activity.error && items.length === 0 ? (
        <EmptyState
          title="No activity records found"
          hint="Activities such as status changes, field updates, stock transfers, and credit notes will appear here."
        />
      ) : null}

      {!loading && items.length > 0 ? (
        <ol className="relative m-0 ml-3 flex list-none flex-col gap-4 border-l-2 border-border p-0 pl-7">
          {items.map((item) => {
            const isExpanded = expandedIds.has(item.id);
            const hasDiffs = item.diffs.length > 0;
            return (
              <li
                key={item.id}
                className="relative rounded-card border border-border bg-surface px-4 py-3.5 shadow-xs"
              >
                <span
                  className="absolute -left-[2.35rem] top-4 grid h-6 w-6 place-items-center rounded-full border-2 border-border-strong bg-surface"
                  aria-hidden="true"
                >
                  <CategoryIcon category={item.category} />
                </span>

                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[0.9375rem] font-semibold text-ink-950">
                        {item.title}
                      </span>
                      <Badge variant="neutral">{item.category}</Badge>
                      {item.step_code ? (
                        <span className="rounded-xs bg-raised px-1.5 py-0.5 font-mono text-xs text-ink-700">
                          {item.step_code}
                        </span>
                      ) : null}
                    </div>
                    {item.description ? (
                      <div className="mt-1 text-sm text-ink-700">{item.description}</div>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-0.5 text-xs text-foreground-muted">
                    <span className="flex items-center gap-1">
                      <Clock size={12} aria-hidden="true" /> {formatDateTime(item.at)}
                    </span>
                    {item.actor_name ? (
                      <span className="flex items-center gap-1">
                        <User size={12} aria-hidden="true" /> {item.actor_name}
                      </span>
                    ) : null}
                  </div>
                </div>

                {hasDiffs ? (
                  <div className="mt-2">
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      aria-expanded={isExpanded}
                      onClick={() => {
                        toggleExpand(item.id);
                      }}
                      leftIcon={
                        isExpanded ? (
                          <ChevronDown size={14} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={14} aria-hidden="true" />
                        )
                      }
                    >
                      {isExpanded
                        ? 'Hide field changes'
                        : `View ${String(item.diffs.length)} changed field${item.diffs.length > 1 ? 's' : ''}`}
                    </Button>

                    {isExpanded ? (
                      <div
                        className="mt-2 overflow-x-auto rounded-control border border-border bg-raised p-2"
                        role="region"
                        aria-label={`Field changes: ${item.title}`}
                        tabIndex={0}
                      >
                        <table className="w-full border-collapse text-[0.8125rem]">
                          <thead>
                            <tr className="border-b border-border text-left text-foreground-muted">
                              <th className="px-2 py-1.5 font-semibold">Field</th>
                              <th className="px-2 py-1.5 font-semibold">Old Value</th>
                              <th className="px-2 py-1.5 font-semibold">New Value</th>
                            </tr>
                          </thead>
                          <tbody>
                            {item.diffs.map((diff, idx) => (
                              <tr key={idx} className="border-b border-border last:border-b-0">
                                <td className="px-2 py-1.5 font-medium text-ink-800">
                                  {diff.field_label || diff.field}
                                </td>
                                <td className="px-2 py-1.5 text-danger-fg line-through">
                                  {formatDiffValue(diff.old_value)}
                                </td>
                                <td className="px-2 py-1.5 text-success-fg">
                                  {formatDiffValue(diff.new_value)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
