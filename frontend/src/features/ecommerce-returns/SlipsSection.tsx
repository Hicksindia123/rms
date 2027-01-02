/**
 * DEC-121 / DEC-122: the slips of one date, one per category (Good, Damaged / Wastage, Different /
 * Wrong): make, print, hand the goods over. Printing moves nothing.
 */
import React, { useState } from 'react';
import { Printer } from 'lucide-react';

import { Badge, Button, Callout, ConfirmDialog, PromptDialog } from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';

import type { CategorySlip, DayDetail, SlipCategory } from './online';
import { Section } from './onlineParts';
import { counted } from './quality';

interface Props {
  day: DayDetail;
  busy: boolean;
  matches: (...text: (string | null)[]) => boolean;
  searching: boolean;
  onStep: (what: string, step: string, body: unknown) => Promise<boolean>;
  onPrint: (categories: SlipCategory[]) => void;
}

const Lines: React.FC<{ slip: CategorySlip }> = ({ slip }) => (
  <ul className="m-0 list-none p-0 text-sm">
    {slip.lines.map((l) => (
      <li
        key={`${l.product_code ?? l.product_name}-${l.quality_code}-${String(l.vendor)}`}
        className="flex items-baseline justify-between gap-3 py-1"
      >
        <span className="min-w-0 break-words">
          {l.product_code ? `${l.product_name} (${l.product_code})` : l.product_name}
          {l.vendor ? <strong> · Send To Vendor</strong> : null}
        </span>
        <span className="tabular-nums">{l.qty}</span>
      </li>
    ))}
  </ul>
);

const MakeSlips: React.FC<Props> = ({ day, busy, onStep }) => {
  const [asking, setAsking] = useState(false);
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
        {day.category_slips.map((c) => (
          <li key={c.code} className="space-y-1 py-3">
            <p className="m-0 flex justify-between gap-3 text-sm font-semibold">
              <span>{c.label}</span>
              <span className="tabular-nums">{c.qty} pc</span>
            </p>
            <Lines slip={c} />
          </li>
        ))}
      </ul>
      <Button
        type="button"
        className="min-h-[44px] w-full sm:w-auto"
        data-testid="make-slips"
        disabled={busy || blocked !== null}
        onClick={() => {
          setAsking(true);
        }}
      >
        Make {counted(day.category_slips.length, 'slip')}
      </Button>
      <ConfirmDialog
        isOpen={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={`Make ${counted(day.category_slips.length, 'slip')}?`}
        description="After this, no gate entry can be added to the date. The goods stay where they are until you hand them over."
        confirmLabel="Make the slips"
        isLoading={busy}
        onConfirm={async () => {
          await onStep('Slips made.', 'slips', {});
          setAsking(false);
        }}
      />
    </>
  );
};

const handedState = (s: CategorySlip) => {
  if (s.slip_ids.length === 0) return 'Added by a correction';
  if (s.open_ids.length === s.slip_ids.length) return 'Not handed over';
  return s.open_ids.length > 0 ? 'Partly handed over' : 'Handed over';
};

export const SlipsSection: React.FC<Props> = (props) => {
  const { day, busy, matches, searching, onStep, onPrint } = props;
  const [chosen, setChosen] = useState<ReadonlySet<SlipCategory>>(new Set());
  const [asking, setAsking] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const may = day.can.executive;
  const made = day.batch_no !== null;
  const all = day.category_slips;
  const open = all.filter((s) => s.open_ids.length > 0);
  const shown = all.filter((s) =>
    matches(
      s.slip_no,
      s.label,
      ...s.lines.flatMap((l) => [l.product_code, l.product_name]),
      ...s.return_nos,
    ),
  );
  const picked = all.filter((s) => chosen.has(s.code));
  const target = picked.length > 0 ? picked : all;
  const toHand = target.filter((s) => s.open_ids.length > 0);
  const handIds = toHand.flatMap((s) => s.open_ids);
  const pcs = (good: boolean) =>
    day.slips
      .filter((s) => handIds.includes(s.id) && (s.quality_code === 'GOOD') === good)
      .reduce((sum, s) => sum + s.qty, 0);
  if (all.length === 0 || day.stage === 'OLD_FLOW') return null;
  return (
    <Section
      title="Slips"
      testId="slips"
      open={searching}
      mine={may && (made ? open.length > 0 : day.stage === 'SLIPS')}
      count={
        made
          ? `${String(all.length - open.length)} of ${String(all.length)} handed over`
          : undefined
      }
      hint={
        made
          ? 'Printing a slip does not hand the goods over. Use Handover Goods when they leave you.'
          : 'One slip per category: Good, Damaged / Wastage, Different / Wrong.'
      }
    >
      {!made ? (
        may ? (
          <MakeSlips {...props} />
        ) : (
          <p className="m-0 text-sm">The E-Commerce Executive has not made the slips yet.</p>
        )
      ) : (
        <>
          <ul className="m-0 list-none divide-y divide-border p-0">
            {shown.map((s) => (
              <li
                key={s.code}
                className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2"
                data-testid={`slip-${s.code}`}
              >
                {may ? (
                  <label className="flex min-h-[44px] min-w-[44px] items-center justify-center">
                    <span className="sr-only">Choose the slip {s.label}</span>
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={chosen.has(s.code)}
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(s.code);
                        else next.delete(s.code);
                        setChosen(next);
                      }}
                    />
                  </label>
                ) : null}
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <p className="m-0 break-words font-semibold">
                    {s.label} · {s.qty} pc
                  </p>
                  <p className="m-0 break-words text-xs text-foreground-muted">
                    {s.slip_no} ·{' '}
                    {s.prints === 0
                      ? 'Not printed'
                      : `Printed ${String(s.prints)}×, last ${formatDateTime(s.last_printed_at)}`}
                  </p>
                  <details className="text-xs" open={searching}>
                    <summary className="min-h-[24px] cursor-pointer">
                      {counted(s.lines.length, 'product')} · {counted(s.returns, 'return')}
                    </summary>
                    <Lines slip={s} />
                    <p className="m-0 break-words">{s.return_nos.join(', ')}</p>
                  </details>
                </div>
                <div className="w-full text-xs sm:w-auto sm:text-right">
                  <Badge variant={s.open_ids.length > 0 ? 'warning' : 'success'}>
                    {handedState(s)}
                  </Badge>
                  {s.handed_at ? (
                    <span className="mt-1 block text-foreground-muted">
                      {formatDateTime(s.handed_at)}
                      <br />
                      {s.handed_by}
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
                  onPrint(target.map((s) => s.code));
                }}
              >
                {picked.length > 0
                  ? `Print ${counted(picked.length, 'chosen slip')}`
                  : `Print all ${counted(all.length, 'slip')}`}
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
                  Handover Goods ({counted(toHand.length, 'slip')})
                </Button>
              ) : null}
              {day.slips.every((s) => s.status === 'OPEN') ? (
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
          if (await onStep('Goods handed over.', 'handover', { slip_ids: handIds }))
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
