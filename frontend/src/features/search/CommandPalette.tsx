import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, CornerDownLeft, QrCode, Search } from 'lucide-react';

import { Badge, Kbd } from '@/components/ui';
import { useOverlay } from '@/components/ui/useOverlay';
import { toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import { searchApi, type SearchResponse } from './api';

/** A place the user can jump to (journey steps, tools, admin screens — labels from the menu). */
export interface PaletteEntry {
  id: string;
  label: string;
  /** Section shown on the right of the row (e.g. the menu group). */
  group: string;
  path: string;
  icon?: ReactNode;
}

interface Row {
  key: string;
  section: string;
  title: string;
  subtitle?: string | null;
  badge?: { text: string; variant: 'info' | 'success' | 'warning' | 'neutral' } | null;
  icon?: ReactNode;
  run: () => void;
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  entries: PaletteEntry[];
  /** Opens the QR / barcode scanner (only offered when given). */
  onScanQr?: () => void;
}

const MIN_QUERY = 2;

/**
 * Command palette (DEC-79 §4.4; Ctrl / ⌘ K or "/"): jump to any menu entry, run a global search
 * (GET /search: goods slips, parties, documents, vouchers, containers) or start a QR scan.
 * Keyboard: ↑ ↓ to move, Enter to open, Esc to close. Combobox + listbox semantics.
 */
export function CommandPalette({
  isOpen,
  onClose,
  onNavigate,
  entries,
  onScanQr,
}: CommandPaletteProps) {
  useOverlay(isOpen, onClose);
  if (!isOpen) return null;
  return createPortal(
    <PaletteBody
      onClose={onClose}
      onNavigate={onNavigate}
      entries={entries}
      {...(onScanQr ? { onScanQr } : {})}
    />,
    document.body,
  );
}

function PaletteBody({
  onClose,
  onNavigate,
  entries,
  onScanQr,
}: Omit<CommandPaletteProps, 'isOpen'>) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Debounced global search; only the latest request may update the list.
  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_QUERY) return undefined;
    const id = ++seq.current;
    const t = window.setTimeout(() => {
      setSearching(true);
      searchApi.search(q).then(
        (res) => {
          if (id !== seq.current) return;
          setResults(res);
          setError(null);
          setSearching(false);
        },
        (err: unknown) => {
          if (id !== seq.current) return;
          const e = toApiError(err);
          console.error('Global search failed', e);
          setResults(null);
          setError(e);
          setSearching(false);
        },
      );
    }, 200);
    return () => {
      window.clearTimeout(t);
    };
  }, [query]);

  const go = useCallback(
    (path: string) => {
      onClose();
      onNavigate(path);
    },
    [onClose, onNavigate],
  );

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Row[] = [];
    const hasQuery = q.length >= MIN_QUERY;
    if (hasQuery && results?.direct_route) {
      const route = results.direct_route;
      out.push({
        key: 'direct',
        section: 'Direct match',
        title: results.groups[0]?.items[0]?.title ?? results.query,
        subtitle: 'Exact QR / barcode match: press Enter to open',
        badge: { text: 'Direct match', variant: 'info' },
        run: () => {
          go(route);
        },
      });
    }
    const matches = entries.filter((e) => !q || e.label.toLowerCase().includes(q)).slice(0, 8);
    for (const e of matches) {
      out.push({
        key: `nav-${e.id}`,
        section: 'Go to',
        title: e.label,
        subtitle: e.group,
        icon: e.icon,
        run: () => {
          go(e.path);
        },
      });
    }
    if (onScanQr && (!q || 'scan qr or barcode'.includes(q))) {
      out.push({
        key: 'scan',
        section: 'Actions',
        title: 'Scan QR or barcode',
        icon: <QrCode size={16} aria-hidden="true" />,
        run: () => {
          onClose();
          onScanQr();
        },
      });
    }
    if (hasQuery && results) {
      for (const g of results.groups) {
        for (const item of g.items) {
          out.push({
            key: `r-${item.id}`,
            section: `${g.label} (${String(g.count)})`,
            title: item.title,
            subtitle: item.subtitle,
            badge: item.badge
              ? { text: item.badge, variant: item.badge_variant ?? 'neutral' }
              : null,
            run: () => {
              go(item.route);
            },
          });
        }
      }
      if (results.total > 0) {
        const qs = encodeURIComponent(query.trim());
        out.push({
          key: 'all',
          section: 'Search',
          title: `See all results for “${query.trim()}”`,
          icon: <ArrowRight size={16} aria-hidden="true" />,
          run: () => {
            go(`/search?q=${qs}`);
          },
        });
      }
    }
    return out;
  }, [query, results, entries, onScanQr, go, onClose]);

  const current = Math.min(active, Math.max(rows.length - 1, 0));
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((current + 1) % Math.max(rows.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((current - 1 + rows.length) % Math.max(rows.length, 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      rows[current]?.run();
    }
  };

  const q = query.trim();
  let lastSection = '';
  return (
    <div
      data-rms-overlay=""
      className="fixed inset-0 z-[1000] flex items-start justify-center bg-ink-950/45 p-3 pt-[min(12vh,6rem)] backdrop-blur-[2px] animate-fade-in motion-reduce:animate-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and jump"
        className="flex max-h-[min(70dvh,560px)] w-full max-w-xl flex-col overflow-hidden rounded-dialog border border-border bg-surface shadow-elev-xl animate-scale-in motion-reduce:animate-none"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search size={18} className="shrink-0 text-ink-400" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={rows[current] ? `${listId}-${rows[current].key}` : undefined}
            aria-autocomplete="list"
            aria-label="Search goods slips, parties, documents, vouchers and containers, or jump to a screen"
            placeholder="Search or jump to…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              if (e.target.value.trim().length < MIN_QUERY) {
                setResults(null);
                setError(null);
              }
            }}
            onKeyDown={onKeyDown}
            className="h-14 min-w-0 flex-1 border-0 bg-transparent text-base text-ink-950 outline-none placeholder:text-ink-400"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul
          id={listId}
          role="listbox"
          aria-label="Results"
          className="m-0 flex-1 list-none overflow-y-auto p-2"
        >
          {rows.map((r, i) => {
            const header = r.section !== lastSection ? r.section : null;
            lastSection = r.section;
            const on = i === current;
            return (
              <li key={r.key} role="presentation">
                {header ? (
                  <p
                    className="m-0 px-2.5 pb-1 pt-2.5 text-overline uppercase text-foreground-muted"
                    aria-hidden="true"
                  >
                    {header}
                  </p>
                ) : null}
                <div
                  id={`${listId}-${r.key}`}
                  role="option"
                  aria-selected={on}
                  onMouseMove={() => {
                    if (!on) setActive(i);
                  }}
                  onClick={r.run}
                  className={cn(
                    'flex min-h-[44px] cursor-pointer items-center gap-3 rounded-control px-2.5 py-1.5',
                    on ? 'bg-brand-50 text-ink-950' : 'text-ink-800',
                  )}
                >
                  {r.icon ? (
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-input bg-raised text-ink-600">
                      {r.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{r.title}</span>
                    {r.subtitle ? (
                      <span className="block truncate text-xs text-foreground-muted">
                        {r.subtitle}
                      </span>
                    ) : null}
                  </span>
                  {r.badge ? <Badge variant={r.badge.variant}>{r.badge.text}</Badge> : null}
                  {on ? (
                    <CornerDownLeft
                      size={14}
                      className="shrink-0 text-ink-400"
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <div
          className="border-t border-border px-4 py-2 text-xs text-foreground-muted"
          aria-live="polite"
        >
          {error ? (
            <span role="alert" className="text-danger-fg">
              Search failed: {error.message}
              {error.requestId ? ` · Request ID ${error.requestId}` : ''}
            </span>
          ) : searching ? (
            'Searching…'
          ) : q.length >= MIN_QUERY && results ? (
            results.total > 0 ? (
              `${String(results.total)} result${results.total === 1 ? '' : 's'} in ${String(results.took_ms)} ms`
            ) : (
              <>No matches found for &quot;{q}&quot;</>
            )
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> to move · <Kbd>Enter</Kbd> to open
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
