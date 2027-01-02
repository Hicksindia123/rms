/** DEC-121: every returned product of one date with its quality: review, change, correction. */
import React, { useState } from 'react';

import { AsyncCombobox, Badge, Button, Callout, Checkbox, Input, Modal } from '@/components/ui';

import { loadProducts } from './loadProducts';
import type { Correction, DayDetail, FoundPiece, GoodsItem } from './online';
import { NumberBox, QualityBadge, Section } from './onlineParts';
import { QualityFields } from './QualityFields';
import { ReceivedProduct } from './ReceivedFields';
import {
  allOf,
  fromApi,
  isEmpty,
  noQuality,
  noReceived,
  NOT_OURS,
  choicesFor,
  qualityError,
  toApi,
  type Quality,
  type QualityDraft,
  type Received,
  counted,
} from './quality';

const nameOf = (i: GoodsItem) =>
  i.product_code ? `${i.product_name} (${i.product_code})` : i.product_name;
const about = (i: GoodsItem) =>
  `${i.return_no} · ${i.platform_label} ${i.order_id} · Qty ${String(i.qty)}`;

interface Props {
  day: DayDetail;
  busy: boolean;
  matches: (...text: (string | null)[]) => boolean;
  onStep: (what: string, step: string, body: unknown) => Promise<boolean>;
}

/** Products without a quality: entries of the earlier flow, for example. Saved in parts or at once. */
export const QualityReview: React.FC<Props> = ({ day, busy, matches, onStep }) => {
  const [drafts, setDrafts] = useState<Record<string, QualityDraft>>({});
  const open = day.items.filter((i) => i.qualities.length === 0);
  if (open.length === 0 || day.stage === 'OLD_FLOW') return null;
  const may = day.can.quality;
  const shown = open.filter((i) =>
    matches(i.return_no, i.order_id, i.product_code, i.product_name),
  );
  const draft = (i: GoodsItem) => drafts[i.item_id] ?? noQuality;
  const started = open.filter((i) => !isEmpty(draft(i)));
  const wrong = started.some((i) => qualityError(draft(i), i.qty, i.is_ours) !== null);
  const suggested = shown.filter((i) => i.is_ours && isEmpty(draft(i)));
  return (
    <Section
      title="Quality to record"
      testId="quality-review"
      mine={may}
      count={`${counted(open.length, 'product')} · ${String(open.reduce((n, i) => n + i.qty, 0))} pc`}
      hint="Look at the goods and record the quality of every piece. Carton slips can be made when nothing is left here."
    >
      {may && suggested.length > 1 ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          disabled={busy}
          onClick={() => {
            setDrafts((p) => ({
              ...p,
              ...Object.fromEntries(suggested.map((i) => [i.item_id, allOf('GOOD', i.qty)])),
            }));
          }}
        >
          Fill the {suggested.length} empty ones as{' '}
          {day.qualities.find((q) => q.code === 'GOOD')?.label}
        </Button>
      ) : null}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {shown.map((i) => (
          <li key={i.item_id} className="grid gap-3 py-3 lg:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <p className="m-0 break-words text-sm font-semibold">{nameOf(i)}</p>
              <p className="m-0 break-words text-xs text-foreground-muted">{about(i)}</p>
              {i.hint ? <Callout tone="info">{i.hint}</Callout> : null}
            </div>
            {may ? (
              <QualityFields
                id={`review-${i.item_id}`}
                options={choicesFor(day.quality_choices, i.is_ours)}
                qty={i.qty}
                isOurs={i.is_ours}
                value={draft(i)}
                disabled={busy}
                error={
                  isEmpty(draft(i))
                    ? undefined
                    : (qualityError(draft(i), i.qty, i.is_ours) ?? undefined)
                }
                onChange={(value) => {
                  setDrafts((p) => ({ ...p, [i.item_id]: value }));
                }}
              />
            ) : (
              <p className="m-0 text-sm">Waits for the Online Gate User</p>
            )}
          </li>
        ))}
      </ul>
      {may ? (
        <Button
          type="button"
          className="min-h-[44px] w-full sm:w-auto"
          data-testid="save-qualities"
          disabled={busy || started.length === 0 || wrong}
          onClick={() => {
            void onStep(`Quality saved for ${counted(started.length, 'product')}.`, 'qualities', {
              items: started.map((i) => ({
                item_id: i.item_id,
                qualities: toApi(draft(i), i.is_ours),
              })),
              reason: null,
            }).then((ok) => {
              if (ok) setDrafts({});
            });
          }}
        >
          Save the quality ({started.length})
        </Button>
      ) : null}
    </Section>
  );
};

/** The pieces a correction can start from: one row per quality, or per received product. */
interface Source {
  key: string;
  quality: Quality;
  found: FoundPiece | null;
  text: string;
  qty: number;
}
const sourcesOf = (item: GoodsItem, label: (q: Quality) => string): Source[] =>
  item.qualities.flatMap<Source>((q) =>
    q.found.length === 0
      ? [
          {
            key: q.quality_code,
            quality: q.quality_code,
            found: null,
            text: label(q.quality_code),
            qty: q.qty,
          },
        ]
      : q.found.map((f) => ({
          key: `${f.product_id}-${f.quality_code}`,
          quality: q.quality_code,
          found: { product_id: f.product_id, quality_code: f.quality_code },
          text: `${label(q.quality_code)}: ${f.product_name}, ${label(f.quality_code)}`,
          qty: f.qty,
        })),
  );

const ReasonField: React.FC<{ value: string; onChange: (v: string) => void }> = ({
  value,
  onChange,
}) => (
  <label className="block space-y-1 text-sm font-medium">
    Reason (3+ characters)
    <Input
      maxLength={300}
      className="min-h-[44px]"
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  </label>
);

/** Before the slips: the whole entry again. After the handover: pieces move between ledgers. */
const ChangeQuality: React.FC<{
  day: DayDetail;
  item: GoodsItem;
  busy: boolean;
  onClose: () => void;
  onStep: Props['onStep'];
  onCorrect: (body: Correction) => Promise<boolean>;
}> = ({ day, item, busy, onClose, onStep, onCorrect }) => {
  const before = day.batch_no === null;
  const [draft, setDraft] = useState(fromApi(item.qualities));
  const [reason, setReason] = useState('');
  // DEC-122: recorded as a different product, but it is ours: all pieces of the line together.
  const [ours, setOurs] = useState(false);
  const [product, setProduct] = useState('');
  const offered = (isOurs: boolean) =>
    choicesFor(day.quality_choices, isOurs).map((o) => o.code as Quality);
  const label = (q: Quality) =>
    [...choicesFor(day.quality_choices, item.is_ours || ours), ...day.qualities].find(
      (o) => o.code === q,
    )?.label ?? q;
  const sources = sourcesOf(item, label);
  const [fromKey, setFromKey] = useState(sources[0]?.key ?? '');
  const from = sources.find((x) => x.key === fromKey);
  const max = from?.qty ?? 0;
  // Wrong Product to Wrong Product: another received product, or the same one in another condition.
  const targets = ours
    ? offered(true).filter((q) => !NOT_OURS.includes(q))
    : offered(item.is_ours).filter(
        (q) => q !== from?.quality || (item.is_ours && q === 'WRONG_PRODUCT'),
      );
  const [to, setTo] = useState<Quality | ''>('');
  const [qty, setQty] = useState('1');
  // DEC-124: the other product of ours that was received; or in words an article that is not ours.
  const [received, setReceived] = useState<Received>(noReceived);
  const [notOurs, setNotOurs] = useState(false);
  const [found, setFound] = useState('');
  const needsReceived = item.is_ours && to === 'WRONG_PRODUCT';
  const needsFound = needsReceived && notOurs;
  const n = Number(qty);
  const reasonOk = reason.trim().length >= 3;
  const ok = before
    ? qualityError(draft, item.qty, item.is_ours) === null && reasonOk
    : to !== '' &&
      targets.includes(to) &&
      Number.isInteger(n) &&
      n >= 1 &&
      n <= max &&
      reasonOk &&
      (!ours || (product !== '' && n === item.qty)) &&
      (!needsReceived ||
        (notOurs ? found.trim().length >= 3 : !!received.productId && !!received.condition));
  const save = async () => {
    const done = before
      ? await onStep('Quality changed.', 'qualities', {
          items: [{ item_id: item.item_id, qualities: toApi(draft, item.is_ours) }],
          reason: reason.trim(),
        })
      : to !== '' &&
        from !== undefined &&
        (await onCorrect({
          item_id: item.item_id,
          from_quality: from.quality,
          to_quality: to,
          qty: n,
          from_found: from.found,
          to_found:
            needsReceived && !notOurs && received.condition
              ? { product_id: received.productId, quality_code: received.condition }
              : null,
          found_desc: needsFound ? found.trim() : null,
          product_id: ours ? product : null,
          reason: reason.trim(),
        }));
    if (done) onClose();
  };
  const select = 'min-h-[44px] w-full rounded-md border border-border bg-surface px-3';
  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title={before ? 'Change the quality' : 'Correct the quality'}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busy || !ok}
            onClick={() => {
              void save();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="m-0 break-words">
          <strong>{nameOf(item)}</strong>
          <br />
          {about(item)}
        </p>
        {before ? (
          <QualityFields
            id="change-quality"
            options={choicesFor(day.quality_choices, item.is_ours)}
            qty={item.qty}
            isOurs={item.is_ours}
            value={draft}
            disabled={busy}
            onChange={setDraft}
          />
        ) : (
          <>
            <Callout tone="warning">
              The pieces move to the other ledger now. The old entry stays in the history.
            </Callout>
            {!item.is_ours && item.qualities.length === 1 ? (
              <div className="space-y-2">
                <Checkbox
                  id="found-ours"
                  label="This is our product"
                  checked={ours}
                  disabled={busy}
                  onChange={(e) => {
                    setOurs(e.target.checked);
                    setTo('');
                    setQty(String(e.target.checked ? item.qty : 1));
                  }}
                />
                {ours ? (
                  <AsyncCombobox
                    id="found-product"
                    name="product_id"
                    ariaLabel="Our product"
                    placeholder="Type product name or code"
                    value={product}
                    loadOptions={loadProducts}
                    disabled={busy}
                    onChange={setProduct}
                  />
                ) : null}
              </div>
            ) : null}
            <label className="block space-y-1 text-sm font-medium">
              From
              <select
                className={select}
                value={fromKey}
                onChange={(e) => {
                  setFromKey(e.target.value);
                  setTo('');
                }}
              >
                {sources.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.text} ({x.qty})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-sm font-medium">
              To
              <select
                className={select}
                value={to}
                onChange={(e) => {
                  setTo(e.target.value as Quality | '');
                }}
              >
                <option value="">Choose…</option>
                {targets.map((q) => (
                  <option key={q} value={q}>
                    {label(q)}
                  </option>
                ))}
              </select>
            </label>
            <NumberBox
              label={`Pieces (of ${String(max)})`}
              name={nameOf(item)}
              value={qty}
              max={max}
              onChange={setQty}
            />
            {needsReceived ? (
              <Checkbox
                id="not-ours"
                className="min-h-[44px] items-center"
                label="The item received is not our product"
                checked={notOurs}
                disabled={busy}
                onChange={(e) => {
                  setNotOurs(e.target.checked);
                }}
              />
            ) : null}
            {needsReceived && !notOurs ? (
              <ReceivedProduct
                id="correct-received"
                options={choicesFor(day.quality_choices, true)}
                value={received}
                disabled={busy}
                onChange={setReceived}
              />
            ) : null}
            {needsFound ? (
              <label className="block space-y-1 text-sm font-medium">
                What was found?
                <Input
                  maxLength={300}
                  className="min-h-[44px]"
                  value={found}
                  onChange={(e) => {
                    setFound(e.target.value);
                  }}
                />
              </label>
            ) : null}
          </>
        )}
        <ReasonField value={reason} onChange={setReason} />
      </div>
    </Modal>
  );
};

export const ReturnedItems: React.FC<
  Props & {
    onCorrect: (body: Correction) => Promise<boolean>;
    onOpenReturn?: ((id: string) => void) | undefined;
    searching: boolean;
  }
> = ({ day, busy, matches, searching, onStep, onCorrect, onOpenReturn }) => {
  const [editing, setEditing] = useState<GoodsItem | null>(null);
  const shown = day.items.filter((i) =>
    matches(i.return_no, i.order_id, i.product_code, i.product_name),
  );
  const slipsMade = day.batch_no !== null;
  const allHanded = day.slips.every((s) => s.status !== 'OPEN');
  const mayChange = slipsMade ? day.can.correct && allHanded : day.can.quality;
  return (
    <Section
      title="Returns of this date"
      testId="returned-items"
      open={searching}
      count={`${counted(day.orders, 'order')} · ${String(day.received)} pc`}
    >
      <ul className="m-0 list-none divide-y divide-border p-0">
        {shown.map((i) => (
          <li
            key={i.item_id}
            className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 text-sm">
              <p className="m-0 break-words font-semibold">{nameOf(i)}</p>
              <p className="m-0 break-words text-xs text-foreground-muted">{about(i)}</p>
              {i.qualities
                .filter((q) => q.found_desc)
                .map((q) => (
                  <p key={q.quality_code} className="m-0 break-words text-xs">
                    Received instead: {q.found_desc}
                  </p>
                ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {i.qualities.length > 0 ? (
                i.qualities.map((q) => (
                  <QualityBadge
                    key={q.quality_code}
                    code={q.quality_code}
                    options={choicesFor(day.quality_choices, i.is_ours)}
                    qty={q.qty}
                  />
                ))
              ) : (
                <Badge variant="warning">No quality yet</Badge>
              )}
              {onOpenReturn ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-[44px]"
                  aria-label={`Open ${i.return_no}`}
                  onClick={() => {
                    onOpenReturn(i.return_id);
                  }}
                >
                  Open
                </Button>
              ) : null}
              {mayChange && i.qualities.length > 0 && day.stage !== 'OLD_FLOW' ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  disabled={busy}
                  aria-label={`Change the quality of ${i.return_no} ${i.product_name}`}
                  onClick={() => {
                    setEditing(i);
                  }}
                >
                  Change quality
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? <p className="m-0 text-sm">No return matches the search.</p> : null}
      {editing ? (
        <ChangeQuality
          key={editing.item_id}
          day={day}
          item={editing}
          busy={busy}
          onClose={() => {
            setEditing(null);
          }}
          onStep={onStep}
          onCorrect={onCorrect}
        />
      ) : null}
    </Section>
  );
};
