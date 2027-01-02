/**
 * DEC-116: the Admin corrects a wrong E-Commerce gate entry: date, platform, order id, products and
 * quantity, with a reason. The server checks everything again and keeps old and new values in the
 * history.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Button,
  Callout,
  ErrorState,
  Input,
  LoadingState,
  Select,
  Textarea,
} from '@/components/ui';
import type { ComboboxOption } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { ecomApi } from './api';
import {
  earlierEntries,
  newItem,
  patchItem,
  toItemIn,
  type Errors,
  type ItemDraft,
} from './itemDraft';
import { ItemFields } from './ItemFields';
import { fromApi, isEmpty, qualityError } from './quality';
import type { EcomReturn, FormConfig, OrderMatch } from './types';

interface Props {
  ret: EcomReturn;
  onCancel: () => void;
  onDone: (r: EcomReturn) => void;
}

const loadProducts = async (q: string): Promise<ComboboxOption[]> =>
  (await ecomApi.products(q)).map((p) => ({ value: p.id, label: p.name, sublabel: p.code }));

export const CorrectEntryForm: React.FC<Props> = ({ ret, onCancel, onDone }) => {
  const fetcher = useCallback(() => ecomApi.formConfig(), []);
  const cfg = useApiQuery<FormConfig>(fetcher);
  const [date, setDate] = useState(ret.entry_date);
  const [platform, setPlatform] = useState(ret.platform_code);
  const [orderId, setOrderId] = useState(ret.order_id);
  const [items, setItems] = useState<ItemDraft[]>(() =>
    ret.items.map((i) => ({
      key: i.line_no,
      type: i.product_type_code,
      productId: i.product_id ?? '',
      productName: i.product_name ?? undefined,
      differentDesc: i.different_product_desc ?? '',
      qty: String(i.qty),
      anotherPacket: i.another_packet,
      quality: fromApi(i.qualities),
    })),
  );
  const nextKey = useRef(Math.max(...ret.items.map((i) => i.line_no)) + 1);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  // DEC-119: the other entries of the order, to ask for the packet confirmation.
  const [checked, setChecked] = useState<{ order: string; rows: OrderMatch[] } | null>(null);
  const order = `${platform}:${orderId.trim()}`;
  const matches = checked?.order === order ? checked.rows : []; // never those of another order
  const sameOrder = platform === ret.platform_code && orderId.trim() === ret.order_id;
  useEffect(() => {
    let current = true;
    const id = orderId.trim();
    if (id.length < 3) return undefined;
    const timer = window.setTimeout(() => {
      ecomApi
        .orderCheck(platform, id)
        .then((rows) => {
          if (current)
            setChecked({ order: `${platform}:${id}`, rows: rows.filter((r) => r.id !== ret.id) });
        })
        .catch((err: unknown) => {
          // Early help only; the server checks the items again. Log and carry on.
          console.error('Order ID check failed', err);
        });
    }, 400);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [platform, orderId, ret.id]);
  /** An item that this entry already holds for this order needs no new confirmation. */
  const earlier = (it: ItemDraft) =>
    sameOrder &&
    ret.items.some((i) =>
      it.type === 'COMPANY_PRODUCT'
        ? i.product_id === it.productId
        : i.product_id === null && i.different_product_desc === it.differentDesc.trim(),
    )
      ? null
      : earlierEntries(it, matches);

  /** An unchanged product whose quality was never recorded does not hold up another correction. */
  const keepsUnrecorded = (it: ItemDraft) =>
    isEmpty(it.quality) &&
    ret.items.some(
      (i) =>
        i.qualities.length === 0 &&
        i.qty === Number(it.qty) &&
        (i.product_id ?? '') === it.productId &&
        (i.different_product_desc ?? '') === it.differentDesc.trim(),
    );

  const save = async () => {
    const found: Errors = {};
    items.forEach((it, i) => {
      const at = `items.${String(i)}`;
      if (!it.type) found[`${at}.product_type_code`] = 'Choose the product type';
      if (it.type === 'COMPANY_PRODUCT' && !it.productId)
        found[`${at}.product_id`] = 'Choose the product';
      if (earlier(it) && !it.anotherPacket)
        found[`${at}.another_packet`] = 'Tick the box if this is another packet';
      const n = Number(it.qty);
      if (!Number.isInteger(n) || n < 1) found[`${at}.qty`] = 'Enter a whole number, at least 1';
      else if (it.type && !keepsUnrecorded(it)) {
        const wrong = qualityError(it.quality, n, it.type === 'COMPANY_PRODUCT');
        if (wrong) found[`${at}.qualities`] = wrong;
      }
    });
    if (!date) found.entry_date = 'The date is required';
    if (!orderId.trim()) found.order_id = 'The Order ID is required';
    if (reason.trim().length < 3) found.reason = 'Give a reason (3+ characters)';
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      onDone(
        await ecomApi.correct(
          ret.id,
          {
            entry_date: date,
            platform_code: platform,
            order_id: orderId.trim(),
            items: items.map(toItemIn),
            reason: reason.trim(),
          },
          key.current,
        ),
      );
    } catch (err) {
      console.error('Correcting the gate entry failed', { returnId: ret.id, err });
      const apiErr = toApiError(err);
      setErrors(
        Object.fromEntries(Object.entries(apiErr.fieldErrors).map(([k, v]) => [k, v.join(' ')])),
      );
      setFailure(apiErr);
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  };

  if (cfg.error) return <ErrorState error={cfg.error} onRetry={cfg.reload} />;
  if (!cfg.data) return <LoadingState label="Loading form…" />;
  const c = cfg.data;
  const issued = ret.handover !== null; // date, products and quantity are fixed then
  // A platform that is no longer offered stays selectable for its own entry.
  const platforms = c.platforms.some((p) => p.code === ret.platform_code)
    ? c.platforms
    : [{ code: ret.platform_code, label: ret.platform_label }, ...c.platforms];

  return (
    <form
      className="space-y-5"
      noValidate
      data-testid="ecom-correct-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <PageHeader title={`Correct ${ret.return_no}`} subtitle="Change only what is wrong." />
      {ret.handover ? (
        <Callout tone="info" title="The goods are already on carton slips">
          Only the platform and the Order ID can still be corrected.
        </Callout>
      ) : null}
      {ret.resolved_at ? (
        <Callout tone="warning" title="This return already has an answer">
          If you change the platform, Order ID, product or quantity, the answer is removed and the
          return is checked again.
        </Callout>
      ) : null}
      <div>
        <label htmlFor="correct-date" className="form-control__label">
          Date
        </label>
        <Input
          id="correct-date"
          type="date"
          value={date}
          max={c.business_today}
          error={errors.entry_date}
          disabled={busy || issued}
          onChange={(e) => {
            setDate(e.target.value);
          }}
        />
      </div>
      <div>
        <label htmlFor="correct-platform" className="form-control__label">
          Platform
        </label>
        <Select
          id="correct-platform"
          value={platform}
          options={platforms.map((p) => ({ value: p.code, label: p.label }))}
          error={errors.platform_code}
          disabled={busy}
          onChange={(e) => {
            setPlatform(e.target.value);
          }}
        />
      </div>
      <div>
        <label htmlFor="correct-order" className="form-control__label">
          Order ID
        </label>
        <Input
          id="correct-order"
          value={orderId}
          maxLength={40}
          autoComplete="off"
          error={errors.order_id}
          disabled={busy}
          onChange={(e) => {
            setOrderId(e.target.value);
          }}
        />
      </div>
      <section className="space-y-3" aria-label="Products in this order">
        <h2 className="m-0 text-base font-semibold">Products in this order</h2>
        {items.map((it, i) => (
          <ItemFields
            key={it.key}
            index={i}
            item={it}
            cfg={c}
            errors={errors}
            disabled={busy}
            fixed={issued}
            loadProducts={loadProducts}
            earlier={earlier(it)}
            onChange={(patch) => {
              setItems((prev) => prev.map((x) => (x.key === it.key ? patchItem(x, patch) : x)));
            }}
            onRemove={
              items.length > 1 && !issued
                ? () => {
                    setItems((prev) => prev.filter((x) => x.key !== it.key));
                    setErrors({}); // the messages are tied to positions, which just moved
                  }
                : undefined
            }
          />
        ))}
        {items.length < c.max_items && !issued ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px] w-full"
            disabled={busy}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            onClick={() => {
              const k = nextKey.current;
              nextKey.current += 1;
              setItems((prev) => [...prev, newItem(k)]);
            }}
          >
            Add another product
          </Button>
        ) : null}
      </section>
      <div>
        <label htmlFor="correct-reason" className="form-control__label">
          Reason <span className="text-danger-fg">*</span>
        </label>
        <Textarea
          id="correct-reason"
          rows={2}
          maxLength={500}
          value={reason}
          error={errors.reason}
          disabled={busy}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </div>
      {failure && Object.keys(failure.fieldErrors).length === 0 ? (
        <ErrorState error={failure} title="The entry was not corrected" />
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" className="min-h-[44px]" disabled={busy}>
          {busy ? 'Saving…' : 'Save correction'}
        </Button>
      </div>
    </form>
  );
};
