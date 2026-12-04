import React, { useState } from 'react';
import { Rows3, Rows4 } from 'lucide-react';

import { Button, EmptyState, ErrorState, IconButton, Skeleton } from '@/components/ui';
import type { ErrorLike } from '@/components/ui';
import { cn } from '@/lib/utils';

export interface DataViewColumn<T> {
  key: string;
  header: string;
  render: (row: T) => React.ReactNode;
  /** Right-align numbers (tabular figures). */
  align?: 'left' | 'right';
  /** Header becomes a sort button when the view has `onSort`. */
  sortable?: boolean;
}

export type Density = 'comfortable' | 'compact';

export interface DataViewProps<T> {
  rows: T[] | null;
  rowKey: (row: T) => string;
  columns: DataViewColumn<T>[];
  /** Card body used below 768px (phones); the table is used from 768px up. */
  renderCard: (row: T) => React.ReactNode;
  onRowClick?: (row: T) => void;
  rowLabel?: (row: T) => string;
  loading?: boolean;
  error?: ErrorLike | null;
  onRetry?: () => void;
  emptyTitle: string;
  emptyHint?: string;
  page?: number;
  pageSize?: number;
  total?: number;
  onPageChange?: (page: number) => void;
  /** Server-side sorting: current sort and the handler for a header click. */
  sort?: { key: string; dir: 'asc' | 'desc' };
  onSort?: (key: string) => void;
  /** Totals row (table footer on desktop, a summary card above the cards on phones). */
  totals?: Record<string, React.ReactNode>;
  totalsLabel?: string;
  /** DEC-79: toolbar slot (search, FilterBar, column chooser, export …) above the list. */
  toolbar?: React.ReactNode;
  /** DEC-79: show the density toggle; the choice is remembered under this key. */
  densityKey?: string;
  /** DEC-79: optional row selection (checkbox column + select all on the page). */
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (next: Set<string>) => void;
    /** Accessible name of a row's checkbox. */
    rowLabel: (row: T) => string;
  };
}

const DENSITY_PREFIX = 'rms.dataview.density.';

function readDensity(key: string | undefined): Density {
  if (!key) return 'comfortable';
  try {
    return window.localStorage.getItem(DENSITY_PREFIX + key) === 'compact'
      ? 'compact'
      : 'comfortable';
  } catch (err) {
    console.warn('DataView density preference unavailable', err);
    return 'comfortable';
  }
}

/**
 * Responsive list (DEC-79 DataTable): table from 768 px (sticky header, row hover, density,
 * tabular numbers, optional selection, totals), tappable cards below; skeleton while loading,
 * empty / error states, "x–y of z" pagination. Class hooks kept (dataview__*).
 */
export function DataView<T>({
  rows,
  rowKey,
  columns,
  renderCard,
  onRowClick,
  rowLabel,
  loading = false,
  error = null,
  onRetry,
  emptyTitle,
  emptyHint,
  page = 1,
  pageSize = 25,
  total,
  onPageChange,
  sort,
  onSort,
  totals,
  totalsLabel = 'Totals',
  toolbar,
  densityKey,
  selection,
}: DataViewProps<T>) {
  const [density, setDensity] = useState<Density>(() => readDensity(densityKey));
  const toggleDensity = () => {
    const next: Density = density === 'compact' ? 'comfortable' : 'compact';
    setDensity(next);
    if (!densityKey) return;
    try {
      window.localStorage.setItem(DENSITY_PREFIX + densityKey, next);
    } catch (err) {
      console.warn('DataView density preference not saved', err);
    }
  };

  const bar =
    toolbar || densityKey ? (
      <div className="dataview__toolbar mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">{toolbar}</div>
        {densityKey ? (
          // wrapper hides it on phones (.btn sets display, so a utility on the button cannot)
          <span className="hidden md:inline-flex">
            <IconButton
              aria-label={density === 'compact' ? 'Comfortable rows' : 'Compact rows'}
              variant="outline"
              size="sm"
              icon={density === 'compact' ? <Rows3 size={16} /> : <Rows4 size={16} />}
              onClick={toggleDensity}
            />
          </span>
        ) : null}
      </div>
    ) : null;

  if (error) {
    return (
      <>
        {bar}
        <ErrorState error={error} {...(onRetry ? { onRetry } : {})} />
      </>
    );
  }
  if (loading && !rows) {
    return (
      <>
        {bar}
        <div className="dataview dataview--loading" aria-busy="true">
          <span role="status" className="sr-only">
            Loading…
          </span>
          <div className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        </div>
      </>
    );
  }
  if (!rows || rows.length === 0) {
    return (
      <>
        {bar}
        <EmptyState title={emptyTitle} {...(emptyHint ? { hint: emptyHint } : {})} />
      </>
    );
  }

  const pages = total !== undefined ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const from = (page - 1) * pageSize + 1;
  const to = total !== undefined ? Math.min(page * pageSize, total) : from + rows.length - 1;
  const keys = rows.map(rowKey);
  const allSelected = selection ? keys.every((k) => selection.selected.has(k)) : false;
  const someSelected = selection ? keys.some((k) => selection.selected.has(k)) : false;
  const cellAlign = (c: DataViewColumn<T>) =>
    c.align === 'right' ? 'text-right tabular-nums' : 'text-left';

  return (
    <>
      {bar}
      <div
        className={cn('dataview', density === 'compact' && 'dataview--compact')}
        aria-busy={loading}
      >
        <div className="dataview__table-wrap">
          <table className="dataview__table">
            <thead>
              <tr>
                {selection ? (
                  <th scope="col" className="w-12">
                    {/* 44 px tap target around the checkbox (rule h) */}
                    <label className="-my-3 grid h-11 w-11 cursor-pointer place-items-center">
                      <input
                        type="checkbox"
                        aria-label="Select all rows on this page"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected && !allSelected;
                        }}
                        onChange={() => {
                          const next = new Set(selection.selected);
                          for (const k of keys) {
                            if (allSelected) next.delete(k);
                            else next.add(k);
                          }
                          selection.onChange(next);
                        }}
                      />
                    </label>
                  </th>
                ) : null}
                {columns.map((c) => {
                  const active = sort?.key === c.key;
                  const ariaSort = active
                    ? sort.dir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      className={cellAlign(c)}
                      aria-sort={onSort && c.sortable ? (ariaSort ?? 'none') : undefined}
                    >
                      {onSort && c.sortable ? (
                        <button
                          type="button"
                          className="dataview__sort"
                          onClick={() => {
                            onSort(c.key);
                          }}
                        >
                          {c.header}
                          <span aria-hidden="true" className="dataview__sort-icon">
                            {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
                          </span>
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const key = rowKey(row);
                const isSel = selection?.selected.has(key) ?? false;
                return (
                  <tr
                    key={key}
                    className={cn(
                      onRowClick && 'dataview__row--clickable',
                      isSel && 'dataview__row--selected',
                    )}
                    aria-selected={selection ? isSel : undefined}
                    onClick={
                      onRowClick
                        ? () => {
                            onRowClick(row);
                          }
                        : undefined
                    }
                  >
                    {selection ? (
                      <td
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <label className="-my-3 grid h-11 w-11 cursor-pointer place-items-center">
                          <input
                            type="checkbox"
                            aria-label={selection.rowLabel(row)}
                            checked={isSel}
                            onChange={() => {
                              const next = new Set(selection.selected);
                              if (isSel) next.delete(key);
                              else next.add(key);
                              selection.onChange(next);
                            }}
                          />
                        </label>
                      </td>
                    ) : null}
                    {columns.map((c, i) => (
                      <td key={c.key} className={cellAlign(c)}>
                        {i === 0 && onRowClick ? (
                          <button
                            type="button"
                            className="dataview__link"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRowClick(row);
                            }}
                            aria-label={rowLabel ? rowLabel(row) : undefined}
                          >
                            {c.render(row)}
                          </button>
                        ) : (
                          c.render(row)
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {totals ? (
              <tfoot>
                <tr className="dataview__totals">
                  {selection ? <td /> : null}
                  {columns.map((c, i) => (
                    <td key={c.key} className={cellAlign(c)}>
                      {totals[c.key] ?? (i === 0 ? totalsLabel : null)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>

        {totals ? (
          <dl className="dataview__totals-card" aria-label={totalsLabel}>
            {columns
              .filter((c) => totals[c.key] !== undefined && totals[c.key] !== null)
              .map((c) => (
                <div key={c.key}>
                  <dt>{c.header}</dt>
                  <dd>{totals[c.key]}</dd>
                </div>
              ))}
          </dl>
        ) : null}

        <ul className="dataview__cards">
          {rows.map((row) => (
            <li key={rowKey(row)}>
              {onRowClick ? (
                <button
                  type="button"
                  className="dataview__card"
                  onClick={() => {
                    onRowClick(row);
                  }}
                  aria-label={rowLabel ? rowLabel(row) : undefined}
                >
                  {renderCard(row)}
                </button>
              ) : (
                <div className="dataview__card">{renderCard(row)}</div>
              )}
            </li>
          ))}
        </ul>

        {onPageChange && pages > 1 ? (
          <nav className="dataview__pager" aria-label="Pagination">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => {
                onPageChange(page - 1);
              }}
            >
              Previous
            </Button>
            <span className="tabular-nums">
              {from}–{to}
              {total !== undefined ? ` of ${String(total)}` : ''}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= pages || loading}
              onClick={() => {
                onPageChange(page + 1);
              }}
            >
              Next
            </Button>
          </nav>
        ) : null}
      </div>
    </>
  );
}
