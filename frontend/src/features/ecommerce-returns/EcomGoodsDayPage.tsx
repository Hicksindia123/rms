/**
 * DEC-121: the online returns goods of ONE date. One section per step and per quality; a section
 * shows its form only to the role that does the step (the API and the database check it again).
 */
import React, { useCallback, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  ErrorState,
  Field,
  Input,
  LoadingState,
  StatTile,
} from '@/components/ui';
import { formatDate } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import { PackagingSection, RiSection, StoreSection } from './GoodsSections';
import {
  onlineApi,
  type DayDetail,
  type Piece,
  type RiQuality,
  type SlipCategory,
  type Transfer,
} from './online';
import { QualityReview, ReturnedItems } from './ReturnedItems';
import { SlipsSection } from './SlipsSection';
import { useCommand } from './useCommand';
import { counted } from './quality';

const RI: RiQuality[] = ['DAMAGED', 'OTHER_BRAND', 'WRONG_PRODUCT'];

export const EcomGoodsDayPage: React.FC<{
  date: string;
  onBack: () => void;
  onOpenReturn?: (id: string) => void;
  onOpenLedger?: () => void;
  onOpenReconciliation?: () => void;
}> = ({ date, onBack, onOpenReturn, onOpenLedger, onOpenReconciliation }) => {
  const fetcher = useCallback(() => onlineApi.day(date), [date]);
  const query = useApiQuery<DayDetail>(fetcher);
  const command = useCommand();
  const [printError, setPrintError] = useState<ApiError | null>(null);
  const [search, setSearch] = useState('');
  const back = (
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
  const day = query.data;
  if (query.error && !day)
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        {back}
        <ErrorState
          error={query.error}
          onRetry={query.reload}
          title={`Could not load the goods of ${formatDate(date)}`}
        />
      </div>
    );
  if (!day) return <LoadingState label="Loading the goods of this date…" />;

  const send = (what: string, call: (key: string) => Promise<DayDetail>) =>
    command.run(what, async (key) => {
      query.setData(await call(key));
    });
  const onStep = (what: string, step: string, body: unknown) =>
    send(what, (key) => onlineApi.step(date, step, body, key));
  const needle = search.trim().toLowerCase();
  const searching = needle !== '';
  const matches = (...text: (string | null)[]) =>
    needle === '' || text.some((t) => t?.toLowerCase().includes(needle));
  const print = (categories: SlipCategory[]) => {
    setPrintError(null);
    onlineApi
      .printSlips(date, categories)
      .then(query.reload)
      .catch((err: unknown) => {
        console.error('Printing the slips failed', { date, err });
        setPrintError(toApiError(err));
      });
  };
  const printSheet = (t: Transfer) => {
    setPrintError(null);
    onlineApi.handoverSheet(t, date).catch((err: unknown) => {
      console.error('Printing the handover sheet failed', { transfer: t.transfer_no, err });
      setPrintError(toApiError(err));
    });
  };
  /** DEC-125: the sheet of the new issue downloads at once; it can be printed again any time. */
  const issueToStore = async (lines: Piece[]) => {
    const before = new Set(day.transfers.map((t) => t.id));
    const issued: Transfer[] = [];
    const saved = await send(
      'Issued to Main Store. Print the handover sheet and send it with the goods.',
      async (key) => {
        const next = await onlineApi.step(date, 'packaging/to-store', { lines }, key);
        issued.push(...next.transfers.filter((t) => !before.has(t.id)));
        return next;
      },
    );
    if (saved) issued.forEach(printSheet);
  };
  const label = (code: string) => day.qualities.find((q) => q.code === code)?.label ?? code;
  const shared = { day, busy: command.busy, onStep };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-goods-day">
      {back}
      <PageHeader
        title={`Online returns of ${formatDate(day.entry_date)}`}
        subtitle={`${day.batch_no ?? 'No slips yet'} · ${counted(day.orders, 'order')}`}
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
      <p className="m-0 text-sm" data-testid="ecom-goods-stage">
        Status:{' '}
        <Badge variant={day.stage === 'DONE' ? 'success' : day.can_act ? 'warning' : 'info'}>
          {day.stage_label}
        </Badge>
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Received" value={day.received} />
        <StatTile label={label('GOOD')} value={day.good} />
        <StatTile label={label('DAMAGED')} value={day.damaged} />
        <StatTile label={label('OTHER_BRAND')} value={day.other_brand} />
        <StatTile label={label('WRONG_PRODUCT')} value={day.wrong_product} />
        <StatTile label="In Main Store" value={day.store} />
      </div>

      {command.done ? (
        <Callout tone="success" role="status">
          {command.done}
        </Callout>
      ) : null}
      {command.error ? (
        <>
          <ErrorState error={command.error} title="Not saved" />
          <ul className="m-0 pl-5 text-sm">
            {Object.values(command.error.fieldErrors)
              .flat()
              .map((m) => (
                <li key={m}>{m}</li>
              ))}
          </ul>
        </>
      ) : null}
      {printError ? <ErrorState error={printError} title="Could not print" /> : null}
      {day.stage === 'OLD_FLOW' ? (
        <Callout tone="warning" title="Recorded in the earlier Technician flow">
          The goods of this date were issued before the new workflow. An Admin moves the date to the
          new workflow first; until then nothing can be done here.
        </Callout>
      ) : null}

      <Field label="Search on this page" hint="GS no., Order ID, product or slip no.">
        {(control) => (
          <Input
            {...control}
            type="search"
            className="min-h-[44px]"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
          />
        )}
      </Field>

      <QualityReview {...shared} matches={matches} />
      <SlipsSection {...shared} matches={matches} searching={searching} onPrint={print} />
      <PackagingSection
        {...shared}
        onIssue={(lines) => void issueToStore(lines)}
        onPrintSheet={printSheet}
      />
      <StoreSection
        {...shared}
        onPrintSheet={printSheet}
        onReceive={(t, lines) =>
          void send('Goods accepted into Main Store.', (key) =>
            onlineApi.storeReceive(t.id, lines, key),
          )
        }
        onResolve={(l, resolution, note) =>
          send('Difference settled.', (key) => onlineApi.resolve(l.id, resolution, note, key))
        }
      />
      {RI.map((q) => (
        <RiSection key={q} {...shared} quality={q} onOpenLedger={onOpenLedger} />
      ))}
      {day.batch_no !== null && onOpenReconciliation ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          onClick={onOpenReconciliation}
        >
          Open the reconciliation of this date
        </Button>
      ) : null}
      <ReturnedItems
        {...shared}
        matches={matches}
        searching={searching}
        onOpenReturn={onOpenReturn}
        onCorrect={(body) => send('Correction saved.', (key) => onlineApi.correct(body, key))}
      />
    </div>
  );
};
