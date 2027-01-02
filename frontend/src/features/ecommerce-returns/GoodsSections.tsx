/** DEC-121: Packaging, Main Store and Intermediate Store RI on the page of one date. */
import React, { useState } from 'react';
import { Printer } from 'lucide-react';

import { Badge, Button, Callout, PromptDialog } from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';

import type {
  Count,
  DayDetail,
  PackagingLine,
  Piece,
  RiQuality,
  Transfer,
  TransferLine,
} from './online';
import { choicesFor } from './quality';
import { CountForm, OutcomeForm, PieceForm, QualityBadge, Section } from './onlineParts';

type Step = (what: string, step: string, body: unknown) => Promise<boolean>;
interface Props {
  day: DayDetail;
  busy: boolean;
  onStep: Step;
}

const SOURCE: Record<PackagingLine['source'], string> = {
  GATE: '',
  VENDOR: 'back from vendor',
  CORRECTION: 'quality corrected to Good',
};
const nameOf = (x: { product_code: string | null; product_name: string }) =>
  x.product_code ? `${x.product_name} (${x.product_code})` : x.product_name;
const insteadOf = (e: { instead_of: string | null }) =>
  e.instead_of ? `Received instead of ${e.instead_of}` : '';
const row = (l: PackagingLine, max: number) => ({
  id: l.id,
  title: nameOf(l),
  sub: SOURCE[l.source],
  max,
});

const Part: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="space-y-1 rounded-lg border border-border p-3">
    <h3 className="m-0 text-sm font-semibold">{title}</h3>
    {children}
  </div>
);

/** DEC-125: the sheet that goes with the goods; both sides sign it. */
const SheetButton: React.FC<{ transfer: Transfer; onPrint: (t: Transfer) => void }> = ({
  transfer,
  onPrint,
}) => (
  <Button
    type="button"
    variant="outline"
    className="min-h-[44px]"
    leftIcon={<Printer size={16} aria-hidden="true" />}
    aria-label={`Print handover sheet ${transfer.transfer_no}`}
    onClick={() => {
      onPrint(transfer);
    }}
  >
    Print handover sheet
  </Button>
);

/** The store counts a product once, as on the sheet, although it may have come in several lines. */
const byProduct = (lines: TransferLine[]): TransferLine[][] => {
  const groups = new Map<string, TransferLine[]>();
  for (const l of lines) groups.set(l.product_code, [...(groups.get(l.product_code) ?? []), l]);
  return [...groups.values()];
};
const sumQty = (lines: TransferLine[]) => lines.reduce((n, l) => n + l.qty, 0);

/** The count of a product goes to its lines from the first one on; the last ones are short. */
const splitCounts = (lines: TransferLine[], counts: Count[]): Count[] =>
  byProduct(lines).flatMap((group) => {
    const count = counts.find((c) => c.id === group[0]?.id);
    let left = count?.qty ?? 0;
    return group.map((l) => {
      const qty = Math.min(left, l.qty);
      left -= qty;
      return { id: l.id, qty, note: qty < l.qty ? (count?.note ?? null) : null };
    });
  });

export const PackagingSection: React.FC<
  Props & { onIssue: (lines: Piece[]) => void; onPrintSheet: (t: Transfer) => void }
> = ({ day, busy, onStep, onIssue, onPrintSheet }) => {
  const lines = day.packaging;
  if (lines.length === 0) return null;
  const may = day.can.packaging;
  const left = (l: PackagingLine) => (l.received_qty ?? 0) - l.corrected_out;
  const toReceive = lines.filter((l) => l.received_qty === null);
  const toPack = lines.filter(
    (l) => l.received_qty !== null && l.packaged_qty === null && left(l) > 0,
  );
  const na = lines.filter((l) => (l.not_available_qty ?? 0) > 0);
  const ready = lines.filter((l) => l.ready_qty > 0);
  const open = toReceive.length + toPack.length + na.length + ready.length > 0;
  const onTheWay = day.transfers.some((t) => t.received_at === null);
  return (
    <Section
      title={`${day.qualities.find((q) => q.code === 'GOOD')?.label ?? 'Good'}: Packaging`}
      testId="packaging"
      mine={may && open}
      open={may && onTheWay} // the sheet must be within reach until the store has the goods
      count={
        open
          ? `${String(day.wait_packaging + day.not_available)} pc pending`
          : onTheWay
            ? 'Waiting for Main Store'
            : 'Nothing pending'
      }
      hint="Received = Packaged + Packaging Not Available."
    >
      {may && toReceive.length > 0 ? (
        <Part title="1. Receive from the E-Commerce Executive">
          <CountForm
            testId="pack-receive"
            rows={toReceive.map((l) => row(l, l.handed_qty))}
            button="Receive goods"
            busy={busy}
            onSubmit={(l) => void onStep('Goods received.', 'packaging/receive', { lines: l })}
          />
        </Part>
      ) : null}
      {may && toPack.length > 0 ? (
        <Part title="2. Packaging result">
          <OutcomeForm
            rows={toPack.map((l) => row(l, left(l)))}
            busy={busy}
            onSubmit={(l) =>
              void onStep('Packaging result saved.', 'packaging/outcome', { lines: l })
            }
          />
        </Part>
      ) : null}
      {may && ready.length > 0 ? (
        <Part title="3. Issue to Main Store">
          <p className="m-0 text-xs text-foreground-muted">
            The handover sheet downloads after the issue. Print it and send it with the goods.
          </p>
          <PieceForm
            testId="pack-to-store"
            rows={ready.map((l) => row(l, l.ready_qty))}
            label="Issue"
            button="Issue to Main Store"
            busy={busy}
            onSubmit={onIssue}
          />
        </Part>
      ) : null}
      {may && na.length > 0 ? (
        <Part title="Packaging Not Available: packaged now">
          <PieceForm
            testId="pack-pending"
            start="none"
            rows={na.map((l) => ({
              ...row(l, l.not_available_qty ?? 0),
              sub: [SOURCE[l.source], l.remarks].filter(Boolean).join(' · '),
            }))}
            label="Packaged"
            button="Save packaged pieces"
            busy={busy}
            onSubmit={(l) =>
              void onStep('Pieces packaged.', 'packaging/pending-packed', { lines: l })
            }
          />
        </Part>
      ) : null}
      {may && day.transfers.length > 0 ? (
        <Part title="Handover sheets for Main Store">
          <ul className="m-0 list-none divide-y divide-border p-0">
            {day.transfers.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <span className="min-w-0 break-words">
                  <strong>{t.transfer_no}</strong> · {sumQty(t.lines)} pc · issued{' '}
                  {formatDateTime(t.created_at)} ·{' '}
                  {t.received_at ? 'received by Main Store' : 'waiting for Main Store'}
                </span>
                <SheetButton transfer={t} onPrint={onPrintSheet} />
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <ul className="m-0 list-none divide-y divide-border p-0" aria-label="Packaging status">
        {lines.map((l) => (
          <li key={l.id} className="space-y-1 py-2 text-sm">
            <p className="m-0 break-words font-semibold">
              {nameOf(l)}
              {SOURCE[l.source] ? <span className="font-normal"> · {SOURCE[l.source]}</span> : null}
            </p>
            <p className="m-0 text-xs text-foreground-muted">
              Handed over {l.handed_qty} · Received {l.received_qty ?? '—'} · Packaged{' '}
              {l.packaged_qty ?? '—'} · Packaging Not Available {l.not_available_qty ?? '—'} · Sent{' '}
              {l.sent_qty} · In Main Store {l.stored_qty}
              {l.corrected_out > 0
                ? ` · Corrected to another quality ${String(l.corrected_out)}`
                : ''}
              {l.missing_qty > 0 ? ` · Missing ${String(l.missing_qty)}` : ''}
            </p>
            {l.receive_note || l.remarks ? (
              <p className="m-0 break-words text-xs">
                {[l.receive_note, l.remarks].filter(Boolean).join(' · ')}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
};

const short = (l: TransferLine) =>
  l.received_qty !== null && l.received_qty < l.qty && l.resolution === null;

export const StoreSection: React.FC<
  Props & {
    onPrintSheet: (t: Transfer) => void;
    onReceive: (t: Transfer, lines: Count[]) => void;
    onResolve: (
      l: TransferLine,
      resolution: 'RETURNED' | 'MISSING',
      note: string,
    ) => Promise<boolean>;
  }
> = ({ day, busy, onPrintSheet, onReceive, onResolve }) => {
  const [asking, setAsking] = useState<{
    line: TransferLine;
    resolution: 'RETURNED' | 'MISSING';
  } | null>(null);
  if (day.transfers.length === 0) return null;
  const may = day.can.store;
  const mayResolve = may || day.can.correct;
  const open = day.transfers.some((t) => t.received_at === null || t.lines.some(short));
  return (
    <Section
      title="Main Store"
      testId="main-store"
      open={false}
      mine={may && open}
      count={`${String(day.store)} pc in Main Store`}
      hint="Stock is added only for the pieces the Main Store counts."
    >
      {day.transfers.map((t) => (
        <Part key={t.id} title={`${t.transfer_no} · issued ${formatDateTime(t.created_at)}`}>
          <p className="m-0 text-xs text-foreground-muted">
            Issued by {t.created_by_name ?? '—'}
            {t.received_at
              ? ` · received ${formatDateTime(t.received_at)} by ${t.received_by_name ?? '—'}`
              : ''}
          </p>
          <SheetButton transfer={t} onPrint={onPrintSheet} />
          {t.received_at === null && may ? (
            <>
              <p className="m-0 text-sm">
                Count the goods and sign the printed handover sheet. Then enter the same quantities
                here.
              </p>
              <CountForm
                testId="store-receive"
                rows={byProduct(t.lines).map((g) => ({
                  id: g[0]?.id ?? '',
                  title: g[0] ? nameOf(g[0]) : '',
                  max: sumQty(g),
                }))}
                button="Accept into Main Store"
                busy={busy}
                onSubmit={(counts) => {
                  onReceive(t, splitCounts(t.lines, counts));
                }}
              />
            </>
          ) : (
            <ul className="m-0 list-none divide-y divide-border p-0">
              {t.lines.map((l) => (
                <li key={l.id} className="space-y-2 py-2 text-sm">
                  <p className="m-0 flex flex-wrap items-baseline justify-between gap-2">
                    <span className="min-w-0 break-words font-semibold">{nameOf(l)}</span>
                    <span className="tabular-nums">
                      Sent {l.qty} ·{' '}
                      {l.received_qty === null
                        ? 'not received yet'
                        : `Received ${String(l.received_qty)}`}
                    </span>
                  </p>
                  {l.note ? <p className="m-0 break-words text-xs">{l.note}</p> : null}
                  {l.resolution ? (
                    <p className="m-0 break-words text-xs">
                      {l.resolution === 'RETURNED'
                        ? 'Pieces are with Packaging'
                        : 'Pieces are missing'}
                      : {l.resolve_note}
                    </p>
                  ) : null}
                  {short(l) ? (
                    <Callout tone="warning">
                      {l.qty - (l.received_qty ?? 0)} pc did not arrive.
                      {mayResolve ? (
                        <span className="mt-2 flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-[44px]"
                            disabled={busy}
                            onClick={() => {
                              setAsking({ line: l, resolution: 'RETURNED' });
                            }}
                          >
                            Packaging still has them
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-[44px]"
                            disabled={busy}
                            onClick={() => {
                              setAsking({ line: l, resolution: 'MISSING' });
                            }}
                          >
                            They are missing
                          </Button>
                        </span>
                      ) : null}
                    </Callout>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Part>
      ))}
      <PromptDialog
        isOpen={asking !== null}
        onClose={() => {
          setAsking(null);
        }}
        title={
          asking?.resolution === 'MISSING'
            ? 'Record the pieces as missing?'
            : 'Give the pieces back?'
        }
        description={
          asking?.resolution === 'MISSING'
            ? 'The pieces leave the stock. The date then shows them as Short Received.'
            : 'The pieces count as packaged goods with Packaging again and can be sent once more.'
        }
        fieldLabel="Reason"
        maxLength={300}
        submitLabel="Save"
        submitVariant={asking?.resolution === 'MISSING' ? 'danger' : 'primary'}
        isLoading={busy}
        onSubmit={async (note) => {
          if (asking) await onResolve(asking.line, asking.resolution, note);
          setAsking(null);
        }}
      />
    </Section>
  );
};

/** One block per quality: Damaged, Other Brand and Wrong/Different are never mixed. */
export const RiSection: React.FC<
  Props & { quality: RiQuality; onOpenLedger?: (() => void) | undefined }
> = ({ day, busy, onStep, quality, onOpenLedger }) => {
  const rows = day.ri_entries.filter((e) => e.quality_code === quality);
  if (rows.length === 0) return null;
  const waiting = rows.filter((e) => e.received_qty === null);
  const sum = (pick: (e: (typeof rows)[number]) => number) => rows.reduce((n, e) => n + pick(e), 0);
  const label = day.qualities.find((q) => q.code === quality)?.label ?? quality;
  return (
    <Section
      title={`${label}: Intermediate Store RI`}
      testId={`ri-${quality}`}
      mine={day.can.ri && waiting.length > 0}
      open={rows.length <= 5}
      count={`${String(sum((e) => e.available + e.to_check))} pc at RI`}
    >
      {day.can.ri && waiting.length > 0 ? (
        <CountForm
          testId={`ri-receive-${quality}`}
          rows={waiting.map((e) => ({
            id: e.id,
            title: nameOf(e),
            sub: [e.return_no, e.found_desc, insteadOf(e)].filter(Boolean).join(' · '),
            max: e.handed_qty,
          }))}
          button="Receive goods"
          busy={busy}
          onSubmit={(lines) => void onStep('Goods received at RI.', 'ri/receive', { lines })}
        />
      ) : null}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {rows.map((e) => (
          <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <p className="m-0 break-words font-semibold">{nameOf(e)}</p>
              <p className="m-0 break-words text-xs text-foreground-muted">
                {e.return_no} · Handed over {e.handed_qty} · Received {e.received_qty ?? '—'}
                {e.found_desc ? ` · Found: ${e.found_desc}` : ''}
                {e.instead_of ? ` · ${insteadOf(e)}` : ''}
                {e.receive_note ? ` · ${e.receive_note}` : ''}
              </p>
            </div>
            <span className="flex flex-wrap gap-1">
              <QualityBadge
                code={e.quality_code}
                options={choicesFor(day.quality_choices, e.product_code !== null)}
              />
              {e.vendor_pending > 0 ? (
                <Badge variant="warning">Send To Vendor - Pending {e.vendor_pending}</Badge>
              ) : null}
              {e.corrected_out > 0 ? (
                <Badge variant="neutral">Moved by a correction {e.corrected_out}</Badge>
              ) : null}
              {e.at_vendor > 0 ? <Badge variant="info">At vendor {e.at_vendor}</Badge> : null}
            </span>
          </li>
        ))}
      </ul>
      {onOpenLedger ? (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onOpenLedger}>
          Open the goods ledger
        </Button>
      ) : null}
    </Section>
  );
};
