import { useState, useEffect, useCallback } from 'react';
import {
  Search,
  QrCode,
  ArrowRight,
  Clock,
  FileText,
  Truck,
  Box,
  FileCheck,
  Users,
  Package,
} from 'lucide-react';
import { PageHeader, ResultGroup, SearchLayout } from '@/components/erp';
import { Badge, Button, Card, EmptyState, ErrorState, Input, LoadingState } from '@/components/ui';
import { toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { searchApi, type SearchResponse } from './api';
import { QrScanModal } from './QrScanModal';

interface SearchPageProps {
  initialQuery?: string;
  onNavigate: (route: string) => void;
}

export function SearchPage({ initialQuery = '', onNavigate }: SearchPageProps) {
  const [query, setQuery] = useState(initialQuery);
  const [activeGroup, setActiveGroup] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const performSearch = useCallback(async (q: string) => {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const resp = await searchApi.globalSearch(q.trim(), 20);
      setResults(resp);
    } catch (err: unknown) {
      const e = toApiError(err);
      console.error('Global search failed', e);
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  // Run the search for `initialQuery` (on mount and whenever the route's ?q= changes).
  // The synchronous part (loading on, error cleared) is applied during render when the
  // prop changes; the effect only sets state from the async callbacks.
  const [syncedQuery, setSyncedQuery] = useState<string | null>(null);
  if (syncedQuery !== initialQuery) {
    setSyncedQuery(initialQuery);
    if (initialQuery) {
      if (initialQuery.trim()) {
        setLoading(true);
        setError(null);
      } else {
        setResults(null);
      }
    }
  }

  useEffect(() => {
    const q = initialQuery.trim();
    if (!q) return;
    searchApi.globalSearch(q, 20).then(
      (resp) => {
        setResults(resp);
        setLoading(false);
      },
      (err: unknown) => {
        const e = toApiError(err);
        console.error('Global search failed', e);
        setError(e);
        setLoading(false);
      },
    );
  }, [initialQuery]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performSearch(query);
  };

  const directMatch = results?.direct_match;

  const filteredGroups = results
    ? activeGroup === 'ALL'
      ? results.groups
      : results.groups.filter((g) => g.type === activeGroup)
    : [];

  const getGroupIcon = (type: string) => {
    switch (type) {
      case 'GOODS_SLIP':
        return <Truck size={16} />;
      case 'PARTY':
        return <Users size={16} />;
      case 'DOCUMENT':
        return <FileText size={16} />;
      case 'CREDIT_NOTE':
        return <FileCheck size={16} />;
      case 'TRANSFER':
      case 'STORE_ISSUE':
      case 'DISPATCH':
        return <Package size={16} />;
      case 'BATCH':
      case 'CONTAINER':
        return <Box size={16} />;
      default:
        return <FileText size={16} />;
    }
  };

  return (
    <SearchLayout
      header={
        <PageHeader
          title="Global Search"
          icon={<Search size={20} />}
          subtitle="Instant search across Goods Slips, Parties, Documents, Credit Notes, Batches, and Containers"
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                setScanModalOpen(true);
              }}
              leftIcon={<QrCode size={16} aria-hidden="true" />}
            >
              Scan QR / Barcode
            </Button>
          }
        />
      }
      search={
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row" role="search">
          <div className="relative min-w-0 flex-1 [&_.input]:pl-10">
            <Search
              size={18}
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-foreground-muted"
            />
            <Input
              type="text"
              aria-label="Search"
              placeholder="Search by GS number, party, docket, CN number, batch, container..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              autoFocus
            />
          </div>
          <Button type="submit" variant="primary" isLoading={loading}>
            Search
          </Button>
        </form>
      }
      filters={
        results ? (
          <>
            <div
              className="flex min-w-0 basis-full flex-wrap gap-1.5 sm:basis-auto sm:flex-1"
              role="group"
              aria-label="Result type"
            >
              <button
                type="button"
                aria-pressed={activeGroup === 'ALL'}
                onClick={() => {
                  setActiveGroup('ALL');
                }}
                className={chipClass(activeGroup === 'ALL')}
              >
                All ({results.total})
              </button>
              {results.groups.map((g) => (
                <button
                  key={g.type}
                  type="button"
                  aria-pressed={activeGroup === g.type}
                  onClick={() => {
                    setActiveGroup(g.type);
                  }}
                  className={chipClass(activeGroup === g.type)}
                >
                  <span aria-hidden="true">{getGroupIcon(g.type)}</span>
                  {g.label} ({g.items.length})
                </button>
              ))}
            </div>
            <span className="flex items-center gap-1.5 text-xs text-foreground-muted">
              <Clock size={13} aria-hidden="true" />
              Found {results.total} results in {results.search_time_ms ?? results.took_ms} ms
            </span>
          </>
        ) : undefined
      }
      hero={
        directMatch ? (
          <Card accent interactive className="p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <Badge variant="info">Exact match</Badge>
                <div className="min-w-0">
                  <div className="break-words font-mono font-semibold text-ink-950">
                    {directMatch.title}
                  </div>
                  {directMatch.subtitle ? (
                    <div className="text-sm text-foreground-muted">{directMatch.subtitle}</div>
                  ) : null}
                </div>
              </div>
              <Button
                onClick={() => {
                  onNavigate(directMatch.route);
                }}
                rightIcon={<ArrowRight size={14} aria-hidden="true" />}
                aria-label={`Open ${directMatch.title}`}
              >
                Open
              </Button>
            </div>
          </Card>
        ) : undefined
      }
    >
      {loading ? <LoadingState label="Searching records..." /> : null}
      {error ? (
        <ErrorState
          error={error}
          title="Search failed"
          onRetry={() => {
            void performSearch(query || initialQuery);
          }}
        />
      ) : null}

      {!loading && results && results.total === 0 ? (
        <EmptyState
          title={`No results for "${query}"`}
          hint="Try checking for typos or searching by phone number, vehicle number, or container barcode."
        />
      ) : null}

      {!loading
        ? filteredGroups.map((group) => (
            <ResultGroup
              key={group.type}
              id={`results-${group.type}`}
              title={group.label}
              count={group.items.length}
            >
              <Card className="overflow-hidden">
                <ul className="m-0 list-none divide-y divide-border p-0">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onNavigate(item.route);
                        }}
                        className="flex min-h-[44px] w-full items-center justify-between gap-3 border-0 bg-transparent px-4 py-3 text-left transition-colors duration-150 hover:bg-raised focus-visible:shadow-focus focus-visible:outline-none"
                      >
                        <span className="flex min-w-0 items-start gap-3">
                          <span className="mt-0.5 shrink-0 text-module" aria-hidden="true">
                            {getGroupIcon(group.type)}
                          </span>
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="break-words font-semibold text-ink-950">
                                {item.title}
                              </span>
                              {item.badge ? <Badge variant="neutral">{item.badge}</Badge> : null}
                            </span>
                            {item.subtitle ? (
                              <span className="text-[0.8125rem] text-foreground-muted">
                                {item.subtitle}
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <ArrowRight
                          size={16}
                          aria-hidden="true"
                          className="shrink-0 text-foreground-muted"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </ResultGroup>
          ))
        : null}

      <QrScanModal
        isOpen={scanModalOpen}
        onClose={() => {
          setScanModalOpen(false);
        }}
        onNavigate={onNavigate}
      />
    </SearchLayout>
  );
}

function chipClass(active: boolean): string {
  return cn(
    'inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[0.8125rem] font-medium transition-colors duration-150 focus-visible:shadow-focus focus-visible:outline-none',
    active
      ? 'border-brand-200 bg-brand-50 text-brand-800'
      : 'border-border bg-surface text-ink-700 hover:border-border-strong hover:text-ink-950',
  );
}
