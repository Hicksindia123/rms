import { useState } from 'react';
import { ArrowLeft, FileUp, Link2, RefreshCw, Wand2 } from 'lucide-react';

import { DataView, PageHeader } from '@/components/erp';
import {
  AsyncCombobox,
  Badge,
  Button,
  Callout,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { listingsApi } from './api';
import { MappingSheetDialog } from './MappingSheetDialog';
import type { ListingRow, Listings } from './types';

type Show = 'OPEN' | 'MATCHED';

/** DEC-106: every marketplace listing and its RMS product. One button matches the clear ones, a
 * person matches the rest; each match is used for all later orders of the listing. */
export function MatchProductsPage({ onBack }: { onBack: () => void }) {
  const query = useApiQuery<Listings>(listingsApi.list);
  const [show, setShow] = useState<Show>('OPEN');
  const [opened, setOpened] = useState<ListingRow | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);

  const data = query.data;
  const open = data?.rows.filter((r) => !r.product_id) ?? [];
  const matched = data?.rows.filter((r) => r.product_id) ?? [];
  const clear = open.filter((r) => r.system_can_match).length;

  const matchAll = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const next = await listingsApi.autoMatch(key);
      query.setData(next);
      const left = next.rows.filter((r) => !r.product_id).length;
      setDone(
        `${String(next.matched_now ?? 0)} matched. ${
          left > 0 ? `${String(left)} left to match by hand.` : 'Nothing is left to match.'
        }`,
      );
      setKey(newIdempotencyKey());
    } catch (err) {
      console.error('Matching the products failed', { err });
      const apiError = toApiError(err);
      setError(apiError);
      // No answer: the same key again, so a match that did go through is not repeated.
      if (apiError.status !== 0) setKey(newIdempotencyKey());
    } finally {
      setBusy(false);
    }
  };

  const listing = (r: ListingRow) => (
    <>
      <span className="break-words font-medium">{r.product_title}</span>
      <span className="block break-all text-xs text-foreground-muted">
        {r.marketplace === 'AMAZON' ? 'Amazon' : 'Flipkart'} · SKU {r.sku || '—'} · {r.units_sold}{' '}
        sold
      </span>
    </>
  );
  const product = (r: ListingRow) =>
    r.product_id ? (
      <>
        <span className="font-medium">{r.product_text}</span>
        {(r.pieces_per_unit ?? 1) > 1 ? ` (${String(r.pieces_per_unit)} pcs)` : ''}
        <span className="mt-1 block">
          <Badge variant={r.matched_by_system ? 'info' : 'success'}>
            {r.matched_by_system ? 'Matched by the system' : 'Matched by a person'}
          </Badge>
        </span>
      </>
    ) : (
      <>
        {r.system_can_match ? (
          <Badge variant="success">Clear match</Badge>
        ) : (
          <Badge variant="warning">Match by hand</Badge>
        )}
        {r.suggested_text ? (
          <span className="mt-1 block">
            {r.system_can_match ? '' : 'Maybe: '}
            {r.suggested_text}
          </span>
        ) : null}
      </>
    );

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="match-products">
      <Button
        type="button"
        variant="ghost"
        className="min-h-[44px]"
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
        onClick={onBack}
      >
        E-Commerce Refund CN
      </Button>
      <PageHeader
        title="Match Products"
        icon={<Link2 size={20} aria-hidden="true" />}
        subtitle="Which RMS product each Amazon / Flipkart listing is. A listing is matched once; its later returns are then recognised by themselves."
        actions={
          <>
            {data?.can_edit && data.rows.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                leftIcon={<FileUp size={16} aria-hidden="true" />}
                onClick={() => {
                  setSheetOpen(true);
                }}
              >
                Upload mapping sheet
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
              onClick={query.reload}
            >
              Refresh
            </Button>
          </>
        }
      />
      {query.error ? (
        <ErrorState
          error={query.error}
          onRetry={query.reload}
          title="Could not load the listings"
        />
      ) : !data ? (
        <LoadingState label="Loading the listings…" />
      ) : (
        <>
          {data.can_edit && clear > 0 ? (
            <Callout
              tone="info"
              title={`${String(clear)} of ${String(open.length)} open listings are clear`}
              actions={
                <Button
                  type="button"
                  variant="primary"
                  className="min-h-[44px]"
                  isLoading={busy}
                  leftIcon={<Wand2 size={16} aria-hidden="true" />}
                  onClick={() => {
                    void matchAll();
                  }}
                >
                  Match Products
                </Button>
              }
            >
              The system matches only these. The others stay open for you.
            </Callout>
          ) : null}
          {error ? <ErrorState error={error} title="Nothing was matched" /> : null}
          {done ? (
            <Callout tone="success" role="status">
              {done}
            </Callout>
          ) : null}
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Listings">
            {(
              [
                ['OPEN', 'To match', open.length],
                ['MATCHED', 'Matched', matched.length],
              ] as const
            ).map(([code, label, count]) => (
              <Button
                key={code}
                type="button"
                role="tab"
                aria-selected={show === code}
                variant={show === code ? 'primary' : 'outline'}
                className="min-h-[44px]"
                onClick={() => {
                  setShow(code);
                }}
              >
                {label} ({count})
              </Button>
            ))}
          </div>
          <DataView
            rows={show === 'OPEN' ? open : matched}
            rowKey={(r) => `${r.marketplace}|${r.listing_id}|${r.sku}`}
            emptyTitle={
              data.rows.length === 0
                ? 'No report imported yet'
                : show === 'OPEN'
                  ? 'Every listing is matched'
                  : 'No listing matched yet'
            }
            {...(data.rows.length === 0
              ? {
                  emptyHint:
                    'The E-Commerce Executive imports the reports under Marketplace Import.',
                }
              : {})}
            {...(data.can_edit
              ? {
                  onRowClick: setOpened,
                  rowLabel: (r: ListingRow) => `Choose the RMS product of ${r.sku || r.listing_id}`,
                }
              : {})}
            columns={[
              { key: 'listing', header: 'Marketplace listing', render: listing },
              { key: 'product', header: 'RMS product', render: product },
              { key: 'why', header: 'Why', render: (r) => r.match_reason ?? '—' },
            ]}
            renderCard={(r) => (
              <div className="space-y-2 text-sm">
                <div>{listing(r)}</div>
                <div className="break-words">{product(r)}</div>
                {r.match_reason ? (
                  <p className="m-0 text-xs text-foreground-muted">{r.match_reason}</p>
                ) : null}
              </div>
            )}
          />
        </>
      )}
      {sheetOpen ? (
        <MappingSheetDialog
          onClose={() => {
            setSheetOpen(false);
          }}
          onSaved={(next) => {
            query.setData(next);
            setError(null);
            setDone(`${String(next.matched_now ?? 0)} matched from the mapping sheet.`);
            setSheetOpen(false);
          }}
        />
      ) : null}
      {opened && data ? (
        <ChooseDialog
          row={opened}
          products={data.products}
          onClose={() => {
            setOpened(null);
          }}
          onSaved={(next) => {
            query.setData(next);
            setDone(`${opened.sku || opened.listing_id} is matched.`);
            setOpened(null);
          }}
        />
      ) : null}
    </div>
  );
}

function ChooseDialog({
  row,
  products,
  onClose,
  onSaved,
}: {
  row: ListingRow;
  products: Listings['products'];
  onClose: () => void;
  onSaved: (next: Listings) => void;
}) {
  const [product, setProduct] = useState(row.product_id ?? row.suggested_id ?? '');
  const [pieces, setPieces] = useState(String(row.pieces_per_unit ?? 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);
  const count = Number(pieces);
  const valid = product !== '' && Number.isInteger(count) && count >= 1 && count <= 1000;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await listingsApi.choose(
          {
            marketplace: row.marketplace,
            listing_id: row.listing_id,
            sku: row.sku,
            product_id: product,
            pieces_per_unit: count,
          },
          key,
        ),
      );
    } catch (err) {
      console.error('Matching the listing failed', { listing: row.listing_id, err });
      const apiError = toApiError(err);
      setError(apiError);
      if (apiError.status !== 0) setKey(newIdempotencyKey());
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title="Choose the RMS product"
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void save();
            }}
          >
            Save the match
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="choose-product">
        <p className="m-0 break-words">
          <strong>{row.product_title}</strong>
          <span className="block break-all text-xs">SKU {row.sku || '—'}</span>
        </p>
        {!row.product_id && row.match_reason ? (
          <Callout tone="neutral">{row.match_reason}</Callout>
        ) : null}
        <div>
          <p className="mb-1 mt-0 text-sm font-medium">RMS product</p>
          <AsyncCombobox
            name="product"
            ariaLabel="RMS product"
            placeholder="Type a name or item code"
            value={product}
            onChange={setProduct}
            staticOptions={products.map((p) => ({ value: p.id, label: p.text }))}
            selectedLabel={row.product_text ?? undefined}
          />
        </div>
        <Field
          label="Pieces in one unit sold"
          required
          hint="1 for a single piece; 3 when the listing is a pack of 3."
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={pieces}
              onChange={(e) => {
                setPieces(e.target.value);
              }}
            />
          )}
        </Field>
        {error ? <ErrorState error={error} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
