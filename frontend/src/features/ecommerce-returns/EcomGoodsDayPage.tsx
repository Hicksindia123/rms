/**
 * DEC-109: the E-Commerce goods of ONE date: every item with its quantity, where the goods stand,
 * the next step (only for the role that does it) and the slips to print.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ArrowLeft, Printer, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  ConfirmDialog,
  ErrorState,
  Input,
  LoadingState,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import {
  handoverApi,
  type DayDetail,
  type DayLine,
  type DayList,
  type DayStatus,
  type HandoverDocument,
  type Step,
  type StepBody,
} from './handover';

/** What the user of the next step does. Role and order are enforced by the API and the DB. */
const NEXT: Partial<Record<DayStatus, { step: Step; button: string; help: string }>> = {
  AT_GATE: {
    step: 'issue',
    button: 'Issue to Technician',
    help: 'Issue all our products of this date together. After this, no gate entry can be added to the date.',
  },
  ISSUED: {
    step: 'receive',
    button: 'Receive goods',
    help: 'Count every item. If pieces are missing, enter the counted quantity and the reason.',
  },
  AT_TECHNICIAN: {
    step: 'categorise',
    button: 'Save the result',
    help: 'Enter the damaged pieces and the pieces for the vendor. The rest is Good / Ok.',
  },
  CATEGORISED: {
    step: 'issue-to-store',
    button: 'Issue to Store',
    help: 'Issue the Good / Ok pieces to the store. Damaged and vendor pieces do not go to the store.',
  },
  ISSUED_TO_STORE: {
    step: 'store-receive',
    button: 'Receive in Store',
    help: 'Count every item. If pieces are missing, enter the counted quantity and the reason.',
  },
  STORE_RECEIVED: {
    step: 'adjust',
    button: 'Mark as adjusted',
    help: 'Add or remove the quantities below in your books, then mark the date as adjusted.',
  },
};

const DOC_LABEL: Record<HandoverDocument, string> = {
  GOODS_LIST: 'Goods List',
  TECHNICIAN_SLIP: 'Technician Slip',
  STORE_SLIP: 'Store Issue Slip',
  ADJUSTMENT_SLIP: 'Adjustment Slip',
};

interface Entry {
  qty?: string;
  note?: string;
  damaged?: string;
  vendor?: string;
}

const num = (v: string | undefined, fallback: number) =>
  v === undefined ? fallback : v.trim() === '' ? NaN : Number(v);
const whole = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;

/** The entries of one item, with what is wrong about them. */
function read(line: DayLine, status: DayStatus, e: Entry) {
  const received = line.tech_received_qty ?? 0;
  if (status === 'AT_TECHNICIAN') {
    const vendor = num(e.vendor, 0);
    const damaged = num(e.damaged, 0);
    const good = received - damaged - vendor;
    const ok = whole(vendor, received) && whole(damaged, received) && good >= 0;
    return {
      qty: 0,
      note: '',
      good,
      damaged,
      vendor,
      error: ok ? null : `Max ${String(received)}`,
    };
  }
  const max = status === 'ISSUED' ? line.qty : (line.good_qty ?? 0);
  const qty = num(e.qty, max);
  const note = (e.note ?? '').trim();
  const error = !whole(qty, max)
    ? `0 to ${String(max)}`
    : qty < max && !note
      ? 'Give the reason'
      : null;
  return { qty, note, good: 0, damaged: 0, vendor: 0, error };
}

function stepBody(day: DayDetail, entries: Record<string, Entry>, note: string) {
  const rows = day.lines.map((l) => ({ l, r: read(l, day.status, entries[l.id ?? ''] ?? {}) }));
  let body: StepBody | undefined;
  if (day.status === 'ISSUED' || day.status === 'ISSUED_TO_STORE') {
    body = {
      lines: rows.map(({ l, r }) => ({ line_id: l.id ?? '', qty: r.qty, note: r.note || null })),
    };
  } else if (day.status === 'AT_TECHNICIAN') {
    body = {
      lines: rows.map(({ l, r }) => ({
        line_id: l.id ?? '',
        good_qty: r.good,
        damaged_qty: r.damaged,
        vendor_qty: r.vendor,
      })),
    };
  } else if (day.status === 'STORE_RECEIVED') {
    body = { note: note.trim() || null };
  }
  const entered = body !== undefined && 'lines' in body;
  return { body, invalid: entered && rows.some(({ r }) => r.error) };
}

export const EcomGoodsDayPage: React.FC<{ date: string; onBack: () => void }> = ({
  date,
  onBack,
}) => {
  const fetcher = useCallback(() => handoverApi.day(date), [date]);
  const query = useApiQuery<DayDetail>(fetcher);
  const stagesFetcher = useCallback(
    () => handoverApi.days({ date_from: date, date_to: date, open_only: false }),
    [date],
  );
  const stages = useApiQuery<DayList>(stagesFetcher).data?.stages ?? [];
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());

  const day = query.data;
  if (query.error && !day) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        <BackButton onBack={onBack} />
        <ErrorState
          error={query.error}
          onRetry={query.reload}
          title={`Could not load the goods of ${formatDate(date)}`}
        />
      </div>
    );
  }
  if (!day) return <LoadingState label="Loading the goods of this date…" />;

  const now = stages.findIndex((s) => s.code === day.status);
  const next = day.can_act ? NEXT[day.status] : undefined;
  const { body, invalid } = stepBody(day, entries, note);
  const blocked =
    day.status === 'AT_GATE' && day.drafts > 0
      ? `${String(day.drafts)} gate entry of this date is not finished. The Gate User submits it, or Management voids it; then the date can be issued.`
      : day.status === 'STORE_RECEIVED' && (day.unanswered > 0 || day.cn_open > 0)
        ? `${String(day.unanswered)} return(s) wait for the portal check and ${String(day.cn_open)} for their Credit Note. The quantities below are provisional until then.`
        : null;

  const run = async () => {
    if (!next) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const updated = await handoverApi.step(date, next.step, body, key.current);
      query.setData(updated);
      setEntries({});
      setDone(`Saved. Goods of ${formatDate(date)}: ${updated.status_label}.`);
    } catch (err) {
      console.error('E-Commerce goods step failed', { date, step: next.step, err });
      setError(toApiError(err));
    } finally {
      key.current = newIdempotencyKey();
      setConfirming(false);
      setBusy(false);
    }
  };
  const print = (doc: HandoverDocument) => {
    setError(null);
    handoverApi.pdf(date, doc).catch((err: unknown) => {
      console.error('E-Commerce slip failed', { date, doc, err });
      setError(toApiError(err));
    });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-goods-day">
      <BackButton onBack={onBack} />
      <PageHeader
        title={`E-Commerce goods of ${formatDate(day.entry_date)}`}
        subtitle={`${day.handover_no ?? 'Not issued yet'} · ${String(day.orders)} orders · ${String(day.qty)} pc · ${Object.entries(
          day.platform_qty,
        )
          .map(([p, q]) => `${p} ${String(q)}`)
          .join(', ')}`}
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={query.reload}
          >
            Refresh
          </Button>
        }
      />

      <section
        className="space-y-3 rounded-xl border border-border bg-surface p-4"
        aria-label="Where the goods stand"
      >
        <p className="m-0 text-sm">
          Now: <Badge variant={next ? 'warning' : 'info'}>{day.status_label}</Badge>
        </p>
        <ol
          className="m-0 list-none divide-y divide-border p-0 text-sm"
          data-testid="ecom-goods-stages"
        >
          {stages.map((s, i) => {
            const at = day.steps.find((x) => x.status === s.code);
            const state = i < now ? 'done' : i === now ? 'now' : 'later';
            return (
              <li
                key={s.code}
                aria-current={state === 'now' ? 'step' : undefined}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5"
              >
                <span className={state === 'now' ? 'font-semibold' : 'text-ink-700'}>
                  {i + 1}. {s.label}
                  {state === 'done' ? ' ✓' : ''}
                </span>
                <span className="text-xs text-foreground-muted">
                  {at
                    ? [formatDateTime(at.at), at.by_name].filter(Boolean).join(' · ')
                    : state === 'later'
                      ? 'Not yet'
                      : ''}
                </span>
              </li>
            );
          })}
        </ol>
        {day.adjust_note ? <p className="m-0 text-sm">Accounts note: {day.adjust_note}</p> : null}
      </section>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Print">
        {day.documents.map((doc) => (
          <Button
            key={doc}
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<Printer size={16} aria-hidden="true" />}
            onClick={() => {
              print(doc);
            }}
          >
            {DOC_LABEL[doc]}
          </Button>
        ))}
      </div>

      {done ? (
        <Callout tone="success" role="status">
          {done}
        </Callout>
      ) : null}
      {error ? <ErrorState error={error} title="Not saved" /> : null}
      {blocked ? <Callout tone="warning">{blocked}</Callout> : null}
      {next ? <p className="m-0 text-sm font-medium">{next.help}</p> : null}

      <Items
        day={day}
        editable={Boolean(next)}
        entries={entries}
        onChange={(id, patch) => {
          setEntries((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
        }}
      />

      <Held day={day} />

      {next && day.status === 'STORE_RECEIVED' ? (
        <label className="block space-y-1 text-sm font-medium">
          Note for the slip (optional, for example the voucher number)
          <Input
            value={note}
            maxLength={300}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </label>
      ) : null}
      {next ? (
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px] w-full sm:w-auto"
          disabled={busy || invalid || blocked !== null}
          data-testid="ecom-goods-next"
          onClick={() => {
            setConfirming(true);
          }}
        >
          {next.button}
        </Button>
      ) : null}

      <ConfirmDialog
        isOpen={confirming}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirm={run}
        isLoading={busy}
        title={next ? `${next.button}: ${formatDate(day.entry_date)}` : ''}
        confirmLabel={next?.button ?? ''}
        description={<Summary day={day} entries={entries} />}
      />
    </div>
  );
};

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className="min-h-[44px]"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      onClick={onBack}
    >
      All dates
    </Button>
  );
}

/** DEC-111: different products are not issued; the Executive raises the platform ticket for them. */
function Held({ day }: { day: DayDetail }) {
  if (!day.held.length) return null;
  return (
    <section
      className="space-y-2 rounded-xl border border-border bg-surface p-4"
      aria-labelledby="ecom-goods-held"
      data-testid="ecom-goods-held"
    >
      <h2 id="ecom-goods-held" className="m-0 text-base font-semibold">
        Kept with E-Commerce Executive: {day.held_qty} pc
      </h2>
      <p className="m-0 text-sm text-foreground-muted">
        Different products are not issued to the Technician. Raise the platform ticket for them.
      </p>
      <ul className="m-0 list-none divide-y divide-border p-0 text-sm">
        {day.held.map((h, i) => (
          <li
            key={`${h.return_id}-${String(i)}`}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
          >
            <span className="min-w-0 break-words">
              <strong>{h.product_name}</strong> · {h.qty} pc
              <span className="block text-xs text-foreground-muted">
                {h.return_no} · {h.platform_label} {h.order_id}
              </span>
            </span>
            <Badge variant="info">{h.status_label}</Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

const sum = (values: (number | null)[]) => values.reduce<number>((s, v) => s + (v ?? 0), 0);

/** The totals the user is about to confirm. This step cannot be changed afterwards. */
function Summary({ day, entries }: { day: DayDetail; entries: Record<string, Entry> }) {
  const rows = day.lines.map((l) => read(l, day.status, entries[l.id ?? ''] ?? {}));
  const label = (code: string) => day.result_labels[code] ?? code;
  const totals: [string, number][] =
    day.status === 'AT_TECHNICIAN'
      ? [
          [label('GOOD'), sum(rows.map((r) => r.good))],
          [label('DAMAGED'), sum(rows.map((r) => r.damaged))],
          [label('VENDOR'), sum(rows.map((r) => r.vendor))],
        ]
      : day.status === 'ISSUED' || day.status === 'ISSUED_TO_STORE'
        ? [
            ['Issued', sum(day.lines.map((l) => (day.status === 'ISSUED' ? l.qty : l.good_qty)))],
            ['Received', sum(rows.map((r) => r.qty))],
          ]
        : day.status === 'CATEGORISED'
          ? [['Pieces to the store', sum(day.lines.map((l) => l.good_qty))]]
          : day.status === 'STORE_RECEIVED'
            ? [
                ['Add at 0 value', sum(day.lines.map((l) => Math.max(l.adjust_qty ?? diff(l), 0)))],
                ['Remove', sum(day.lines.map((l) => Math.max(-(l.adjust_qty ?? diff(l)), 0)))],
              ]
            : [
                ['Pieces to the Technician', day.qty],
                ...(day.held_qty
                  ? [['Different product, stays with you', day.held_qty] as [string, number]]
                  : []),
              ];
  return (
    <span className="block space-y-1">
      {totals.map(([k, v]) => (
        <span key={k} className="flex justify-between gap-4 tabular-nums">
          <span>{k}</span>
          <strong>{v}</strong>
        </span>
      ))}
      <span className="block pt-1">This cannot be changed afterwards.</span>
    </span>
  );
}

/** > 0: more in the store than credited (add at 0 value); < 0: remove. */
const diff = (l: DayLine) => (l.store_received_qty ?? 0) - l.cn_qty;

interface Col {
  key: string;
  head: string;
  cell: (l: DayLine) => React.ReactNode;
  total?: (rows: DayLine[]) => React.ReactNode;
}

/**
 * The items as a table; on a phone every row becomes a block with the column names in front.
 * The roles keep it a table for screen readers although CSS changes the display.
 */
function Items({
  day,
  editable,
  entries,
  onChange,
}: {
  day: DayDetail;
  editable: boolean;
  entries: Record<string, Entry>;
  onChange: (lineId: string, patch: Entry) => void;
}) {
  const { status } = day;
  const label = (code: string) => day.result_labels[code] ?? code;
  const reached = (s: DayStatus) => day.steps.some((x) => x.status === s);
  const of = (l: DayLine) => entries[l.id ?? ''] ?? {};
  const input = (l: DayLine, field: keyof Entry, value: number, name: string) => (
    <Input
      type="number"
      inputMode="numeric"
      min={0}
      className="min-h-[44px] w-24 text-right sm:ml-auto"
      aria-label={`${name}: ${l.product_name}`}
      aria-invalid={read(l, status, of(l)).error ? true : undefined}
      value={of(l)[field] ?? String(value)}
      onChange={(e) => {
        onChange(l.id ?? '', { [field]: e.target.value });
      }}
    />
  );
  /** Counted quantity with its reason when pieces are missing. */
  const count = (l: DayLine, max: number, name: string) => {
    const r = read(l, status, of(l));
    return (
      <span className="block space-y-1">
        {input(l, 'qty', max, name)}
        {r.qty !== max ? (
          <Input
            className="min-h-[44px] w-full min-w-[9rem]"
            aria-label={`Reason: ${l.product_name}`}
            placeholder="Reason"
            maxLength={300}
            value={of(l).note ?? ''}
            onChange={(e) => {
              onChange(l.id ?? '', { note: e.target.value });
            }}
          />
        ) : null}
        {r.error ? (
          <span role="alert" className="block text-xs font-semibold text-danger-fg">
            {r.error}
          </span>
        ) : null}
      </span>
    );
  };
  const noted = (value: number | null, text: string | null) => (
    <>
      {value ?? '—'}
      {text ? <span className="block text-xs text-foreground-muted">{text}</span> : null}
    </>
  );
  const total = (get: (l: DayLine) => number | null) => (rows: DayLine[]) => sum(rows.map(get));

  const cols: Col[] = [];
  if (!reached('ISSUED')) {
    for (const p of Object.keys(day.platform_qty).sort()) {
      cols.push({
        key: p,
        head: p,
        cell: (l) => l.platform_qty[p] ?? 0,
        total: total((l) => l.platform_qty[p] ?? 0),
      });
    }
  }
  cols.push({ key: 'qty', head: 'Total qty', cell: (l) => l.qty, total: total((l) => l.qty) });
  if (status === 'ISSUED' && editable) {
    cols.push({ key: 'rec', head: 'Received', cell: (l) => count(l, l.qty, 'Received') });
  }
  if (reached('AT_TECHNICIAN')) {
    cols.push({
      key: 'rec',
      head: 'Technician received',
      cell: (l) => noted(l.tech_received_qty, l.tech_note),
      total: total((l) => l.tech_received_qty),
    });
  }
  if (status === 'AT_TECHNICIAN' && editable) {
    const good = (l: DayLine) => read(l, status, of(l)).good;
    cols.push(
      {
        key: 'damaged',
        head: label('DAMAGED'),
        cell: (l) => input(l, 'damaged', 0, label('DAMAGED')),
      },
      { key: 'vendor', head: label('VENDOR'), cell: (l) => input(l, 'vendor', 0, label('VENDOR')) },
      {
        key: 'good',
        head: label('GOOD'),
        cell: (l) => {
          const r = read(l, status, of(l));
          return r.error ? (
            <span role="alert" className="text-xs font-semibold text-danger-fg">
              {r.error}
            </span>
          ) : (
            <strong>{good(l)}</strong>
          );
        },
      },
    );
  }
  if (reached('CATEGORISED')) {
    for (const [code, field] of [
      ['GOOD', 'good_qty'],
      ['DAMAGED', 'damaged_qty'],
      ['VENDOR', 'vendor_qty'],
    ] as const) {
      cols.push({
        key: code,
        head: label(code),
        cell: (l) => l[field] ?? '—',
        total: total((l) => l[field]),
      });
    }
  }
  if (status === 'ISSUED_TO_STORE' && editable) {
    cols.push({
      key: 'store',
      head: 'Store received',
      cell: (l) => ((l.good_qty ?? 0) > 0 ? count(l, l.good_qty ?? 0, 'Store received') : 0),
    });
  }
  if (reached('STORE_RECEIVED')) {
    cols.push(
      {
        key: 'store',
        head: 'Store received',
        cell: (l) => noted(l.store_received_qty, l.store_note),
        total: total((l) => l.store_received_qty),
      },
      { key: 'cn', head: 'CN qty', cell: (l) => l.cn_qty, total: total((l) => l.cn_qty) },
      {
        key: 'adjust',
        head: 'Adjustment',
        cell: (l) => {
          const d = l.adjust_qty ?? diff(l);
          return (
            <strong>
              {d > 0 ? `Add ${String(d)} at 0 value` : d < 0 ? `Remove ${String(-d)}` : 'None'}
            </strong>
          );
        },
      },
    );
  } else {
    cols.push({
      key: 'answer',
      head: 'Refund / Replacement / General / Open',
      cell: (l) =>
        [l.refund_qty, l.replacement_qty, l.general_qty, l.open_qty].map(String).join(' / '),
      total: (rows) =>
        [
          sum(rows.map((l) => l.refund_qty)),
          sum(rows.map((l) => l.replacement_qty)),
          sum(rows.map((l) => l.general_qty)),
          sum(rows.map((l) => l.open_qty)),
        ].join(' / '),
    });
  }

  const cell =
    'flex items-start justify-between gap-3 px-3 py-1.5 text-right tabular-nums sm:table-cell sm:border-b sm:border-border sm:py-2 sm:align-top';
  const name = 'shrink-0 text-left text-xs text-foreground-muted sm:hidden';
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface sm:overflow-x-auto">
      <table role="table" className="block w-full border-collapse text-sm sm:table">
        <caption className="sr-only">Items of {formatDate(day.entry_date)}</caption>
        <thead role="rowgroup" className="hidden sm:table-header-group">
          <tr role="row" className="sm:table-row">
            <th
              role="columnheader"
              scope="col"
              className="border-b-2 border-border-strong px-3 py-2 text-left"
            >
              Item
            </th>
            {cols.map((c) => (
              <th
                key={c.key}
                role="columnheader"
                scope="col"
                className="border-b-2 border-border-strong px-3 py-2 text-right"
              >
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block sm:table-row-group">
          {day.lines.map((l) => (
            <tr
              key={l.id ?? l.line_no}
              role="row"
              className="block border-b border-border py-2 sm:table-row sm:border-0"
              data-testid="ecom-goods-line"
            >
              <th
                role="rowheader"
                scope="row"
                className="block px-3 py-1 text-left font-semibold sm:table-cell sm:border-b sm:border-border sm:py-2 sm:align-top"
              >
                <span className="break-words">{l.product_name}</span>
                <span className="block text-xs font-normal text-foreground-muted">
                  {l.product_code}
                </span>
              </th>
              {cols.map((c) => (
                <td key={c.key} role="cell" className={cell}>
                  <span className={name}>{c.head}</span>
                  <span className="min-w-0">{c.cell(l)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot role="rowgroup" className="block font-bold sm:table-footer-group">
          <tr role="row" className="block py-2 sm:table-row">
            <th
              role="rowheader"
              scope="row"
              className="block px-3 py-1 text-left sm:table-cell sm:py-2"
            >
              Total ({day.lines.length} items)
            </th>
            {cols.map((c) => (
              <td key={c.key} role="cell" className={c.total ? cell : `${cell} max-sm:hidden`}>
                <span className={name}>{c.head}</span>
                <span>{c.total?.(day.lines)}</span>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
