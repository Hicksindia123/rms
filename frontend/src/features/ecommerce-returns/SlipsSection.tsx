/** DEC-121: carton slips of one date: make, print, hand the goods over. Printing moves nothing. */
import React, { useState } from 'react';
import { Printer } from 'lucide-react';

import { Badge, Button, Callout, ConfirmDialog, PromptDialog } from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';

import type { DayDetail, SlipGroup } from './online';
import { NumberBox, QualityBadge, Section } from './onlineParts';
import { counted } from './quality';

const nameOf = (x: { product_code: string | null; product_name: string }) =>
  x.product_code ? `${x.product_name} (${x.product_code})` : x.product_name;

interface Props {
  day: DayDetail;
  busy: boolean;
  matches: (...text: (string | null)[]) => boolean;
  searching: boolean;
  onStep: (what: string, step: string, body: unknown) => Promise<boolean>;
  onPrint: (slipIds: string[]) => void;
}

const MakeSlips: React.FC<Props> = ({ day, busy, onStep }) => {
  const [size, setSize] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState(false);
  const value = (g: SlipGroup) => size[g.key] ?? String(g.qty);
  const cartons = (g: SlipGroup) => {
    const n = Number(value(g));
    return Number.isInteger(n) && n >= 1 && n <= g.qty ? Math.ceil(g.qty / n) : null;
  };
  const total = day.slip_groups.reduce((sum, g) => sum + (cartons(g) ?? 0), 0);
  const blocked =
    day.drafts > 0
      ? `${String(day.drafts)} gate entries of this date are not finished.`
      : day.unclassified > 0
        ? `${counted(day.unclassified, 'piece has', 'pieces have')} no quality yet.`
        : null;
  return (
    <>
      {blocked ? <Callout tone="warning">{blocked} Slips can be made after that.</Callout> : null}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {day.slip_groups.map((g) => (
          <li
            key={g.key}
            className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 space-y-1">
              <p className="m-0 break-words text-sm font-semibold">{nameOf(g)}</p>
              <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
                <QualityBadge code={g.quality_code} options={day.qualities} qty={g.qty} />
                {g.returns} {g.returns === 1 ? 'return' : 'returns'}
              </p>
            </div>
            <div className="flex items-end gap-3">
              <NumberBox
                label="Pieces per carton"
                name={`${nameOf(g)} ${g.quality_code}`}
                value={value(g)}
                max={g.qty}
                disabled={busy}
                onChange={(v) => {
                  setSize((p) => ({ ...p, [g.key]: v }));
                }}
              />
              <p className="m-0 w-20 pb-3 text-sm tabular-nums">
                {cartons(g) ?? '—'} {cartons(g) === 1 ? 'slip' : 'slips'}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        className="min-h-[44px] w-full sm:w-auto"
        data-testid="make-slips"
        disabled={busy || blocked !== null || day.slip_groups.some((g) => cartons(g) === null)}
        onClick={() => {
          setAsking(true);
        }}
      >
        Make carton slips
      </Button>
      <ConfirmDialog
        isOpen={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={`Make ${counted(total, 'carton slip')}?`}
        description="After this, no gate entry can be added to the date. The goods stay where they are until you hand them over."
        confirmLabel="Make carton slips"
        isLoading={busy}
        onConfirm={async () => {
          await onStep('Carton slips made.', 'slips', {
            per_carton: Object.fromEntries(day.slip_groups.map((g) => [g.key, Number(value(g))])),
          });
          setAsking(false);
        }}
      />
    </>
  );
};

export const SlipsSection: React.FC<Props> = (props) => {
  const { day, busy, matches, searching, onStep, onPrint } = props;
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const may = day.can.executive;
  const live = day.slips.filter((s) => s.status !== 'VOIDED');
  const open = live.filter((s) => s.status === 'OPEN');
  const shown = live.filter((s) =>
    matches(s.slip_no, s.product_code, s.product_name, ...s.return_nos),
  );
  const picked = live.filter((s) => chosen.has(s.id));
  const target = picked.length > 0 ? picked : live;
  const toHand = picked.length > 0 ? picked.filter((s) => s.status === 'OPEN') : open;
  const pcs = (good: boolean) =>
    toHand.filter((s) => (s.quality_code === 'GOOD') === good).reduce((sum, s) => sum + s.qty, 0);
  if (live.length === 0 && (day.slip_groups.length === 0 || day.stage === 'OLD_FLOW')) return null;
  return (
    <Section
      title="Carton slips"
      testId="slips"
      open={searching}
      mine={may && (live.length === 0 ? day.stage === 'SLIPS' : open.length > 0)}
      count={
        live.length > 0
          ? `${String(live.length - open.length)} of ${String(live.length)} handed over`
          : undefined
      }
      hint={
        live.length === 0
          ? 'One slip per carton; a carton holds one product of one quality.'
          : 'Printing a slip does not hand the goods over. Use Handover Goods when they leave you.'
      }
    >
      {live.length === 0 ? (
        may ? (
          <MakeSlips {...props} />
        ) : (
          <p className="m-0 text-sm">The E-Commerce Executive has not made the slips yet.</p>
        )
      ) : (
        <>
          <ul className="m-0 list-none divide-y divide-border p-0">
            {shown.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                {may ? (
                  <label className="flex min-h-[44px] min-w-[44px] items-center justify-center">
                    <span className="sr-only">Choose slip {s.slip_no}</span>
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={chosen.has(s.id)}
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(s.id);
                        else next.delete(s.id);
                        setChosen(next);
                      }}
                    />
                  </label>
                ) : null}
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <p className="m-0 break-words font-semibold">
                    {s.slip_no} · {nameOf(s)}
                  </p>
                  <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
                    <QualityBadge code={s.quality_code} options={day.qualities} qty={s.qty} />
                    Carton {s.carton_no} of {s.carton_count}
                    <span>
                      {s.prints === 0
                        ? 'Not printed'
                        : `Printed ${String(s.prints)}×, last ${formatDateTime(s.last_printed_at)}`}
                    </span>
                  </p>
                  <details className="text-xs">
                    <summary className="min-h-[24px] cursor-pointer">
                      {s.return_nos.length} {s.return_nos.length === 1 ? 'return' : 'returns'}
                    </summary>
                    <p className="m-0 break-words">{s.return_nos.join(', ')}</p>
                  </details>
                </div>
                <div className="w-full text-xs sm:w-auto sm:text-right">
                  <Badge variant={s.status === 'OPEN' ? 'warning' : 'success'}>
                    {s.status === 'OPEN' ? 'Not handed over' : 'Handed over'}
                  </Badge>
                  {s.handed_at ? (
                    <span className="mt-1 block text-foreground-muted">
                      {formatDateTime(s.handed_at)}
                      <br />
                      {s.handed_by} · {s.handover_no}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {shown.length === 0 ? <p className="m-0 text-sm">No slip matches the search.</p> : null}
          {may ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                leftIcon={<Printer size={16} aria-hidden="true" />}
                disabled={busy}
                onClick={() => {
                  onPrint(target.map((s) => s.id));
                }}
              >
                {picked.length > 0
                  ? `Print ${counted(picked.length, 'chosen slip')}`
                  : `Print all ${counted(live.length, 'slip')}`}
              </Button>
              {toHand.length > 0 ? (
                <Button
                  type="button"
                  className="min-h-[44px]"
                  data-testid="handover-goods"
                  disabled={busy}
                  onClick={() => {
                    setAsking(true);
                  }}
                >
                  Handover Goods ({toHand.length} {toHand.length === 1 ? 'slip' : 'slips'})
                </Button>
              ) : null}
              {open.length === live.length ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  disabled={busy}
                  onClick={() => {
                    setVoiding(true);
                  }}
                >
                  Cancel the slips
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <ConfirmDialog
        isOpen={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={`Hand over ${counted(toHand.length, 'slip')}?`}
        description={
          <>
            {pcs(true) > 0 ? <span className="block">{pcs(true)} pc to Packaging</span> : null}
            {pcs(false) > 0 ? (
              <span className="block">{pcs(false)} pc to Intermediate Store RI</span>
            ) : null}
            <span className="block">This cannot be done twice or undone.</span>
          </>
        }
        confirmLabel="Handover Goods"
        isLoading={busy}
        onConfirm={async () => {
          if (await onStep('Goods handed over.', 'handover', { slip_ids: toHand.map((s) => s.id) }))
            setChosen(new Set());
          setAsking(false);
        }}
      />
      <PromptDialog
        isOpen={voiding}
        onClose={() => {
          setVoiding(false);
        }}
        title="Cancel all slips of this date?"
        description="The date opens again for gate entries and quality. The slips stay in the history as cancelled; destroy the printed ones."
        fieldLabel="Reason"
        maxLength={300}
        submitLabel="Cancel the slips"
        submitVariant="danger"
        isLoading={busy}
        onSubmit={async (reason) => {
          await onStep('Slips cancelled.', 'slips/void', { reason });
          setChosen(new Set());
          setVoiding(false);
        }}
      />
    </Section>
  );
};
