import { useRef, useState, type ReactNode } from 'react';

import { Button, Callout, ErrorState, LoadingState, Modal } from '@/components/ui';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { listingsApi } from './api';
import type { Listings, SheetMatch, SheetPreview } from './types';

const rowKey = (r: { marketplace: string; listing_id: string; sku: string }) =>
  `${r.marketplace}|${r.listing_id}|${r.sku}`;

/** DEC-107: upload the mapping sheet, look at what it would match, then save the ticked rows. */
export function MappingSheetDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (next: Listings) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [preview, setPreview] = useState<SheetPreview | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [key, setKey] = useState(newIdempotencyKey);

  const read = async (file: File) => {
    setFileName(file.name);
    setPreview(null);
    setError(null);
    setReading(true);
    try {
      const next = await listingsApi.previewSheet(file);
      setPreview(next);
      setTicked(new Set(next.new.filter((r) => !r.other_suggestion).map(rowKey)));
    } catch (err) {
      console.error('Reading the mapping sheet failed', { file: file.name, err });
      setError(toApiError(err));
    } finally {
      setReading(false);
    }
  };

  const chosen = preview?.new.filter((r) => ticked.has(rowKey(r))) ?? [];
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(
        await listingsApi.saveSheet(
          chosen.map((r) => ({
            marketplace: r.marketplace,
            listing_id: r.listing_id,
            sku: r.sku,
            product_id: r.product_id,
            pieces_per_unit: r.pieces_per_unit,
            sheet_name: r.sheet_name,
          })),
          key,
        ),
      );
    } catch (err) {
      console.error('Saving the mapping sheet failed', { err });
      const apiError = toApiError(err);
      setError(apiError);
      // No answer: the same key again, so a save that did go through is not repeated.
      if (apiError.status !== 0) setKey(newIdempotencyKey());
      setSaving(false);
    }
  };

  const toggle = (r: SheetMatch) => {
    const next = new Set(ticked);
    if (!next.delete(rowKey(r))) next.add(rowKey(r));
    setTicked(next);
    setKey(newIdempotencyKey());
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title="Upload mapping sheet"
      footer={
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {preview && preview.new.length === 0 ? 'Close' : 'Cancel'}
          </Button>
          {preview && preview.new.length > 0 ? (
            <Button
              type="button"
              variant="primary"
              isLoading={saving}
              disabled={chosen.length === 0}
              onClick={() => {
                void save();
              }}
            >
              Save {chosen.length} {chosen.length === 1 ? 'match' : 'matches'}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="space-y-4" data-testid="mapping-sheet">
        <p className="m-0 text-sm">
          A CSV file with the columns <strong>Matched SKU&apos;s</strong> (the RMS product) and{' '}
          <strong>Flipkart&apos;s SKU</strong> (the title or SKU of the listing). One row per
          listing is enough. Optional columns: RMS item code, Pieces.
        </p>
        <input
          ref={input}
          type="file"
          accept=".csv"
          className="sr-only"
          aria-label="Mapping sheet file"
          disabled={reading || saving}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void read(file);
          }}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            disabled={reading || saving}
            onClick={() => input.current?.click()}
          >
            Choose file
          </Button>
          <span className="min-w-0 flex-1 break-all text-sm">{fileName ?? 'No file chosen'}</span>
        </div>
        {reading ? <LoadingState label="Reading the sheet…" /> : null}
        {error ? (
          <ErrorState
            error={error}
            title={preview ? 'Nothing was saved' : 'The sheet was not read'}
          />
        ) : null}
        {preview ? (
          <>
            <Callout
              tone={preview.new.length > 0 ? 'info' : 'neutral'}
              role="status"
              title={
                preview.new.length > 0
                  ? `${String(preview.new.length)} new ${preview.new.length === 1 ? 'match' : 'matches'} found`
                  : 'No new match in this sheet'
              }
            >
              {preview.rows_read.toLocaleString('en-IN')} rows read · {preview.already_matched}{' '}
              listings already matched. Nothing is saved until you press Save.
            </Callout>
            {preview.new.length > 0 ? (
              <ul className="m-0 list-none divide-y divide-border p-0" aria-label="New matches">
                {preview.new.map((r) => (
                  <li key={rowKey(r)}>
                    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-5 w-5 shrink-0"
                        checked={ticked.has(rowKey(r))}
                        disabled={saving}
                        onChange={() => {
                          toggle(r);
                        }}
                      />
                      <span className="min-w-0 break-words">
                        <strong>{r.product_text}</strong>
                        {r.pieces_per_unit > 1 ? ` (${String(r.pieces_per_unit)} pcs)` : ''}
                        <span className="block text-foreground-muted">
                          {r.product_title} · SKU {r.sku || '—'}
                        </span>
                        {r.other_suggestion ? (
                          <span className="block text-warning-fg">
                            Please check: RMS would suggest {r.other_suggestion}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
            {preview.problems.length > 0 ? (
              <Details title={`Not clear, match by hand (${String(preview.problems.length)})`} open>
                {preview.problems.map((r) => (
                  <li key={rowKey(r)} className="py-1">
                    <strong>{r.sku || r.listing_id}</strong>: {r.reason}
                  </li>
                ))}
              </Details>
            ) : null}
            {preview.different.length > 0 ? (
              <Details
                title={`Already matched to another product, not changed (${String(preview.different.length)})`}
              >
                {preview.different.map((r) => (
                  <li key={rowKey(r)} className="py-1">
                    <strong>{r.sku || r.listing_id}</strong>: RMS keeps {r.current_text}; the sheet
                    says {r.product_text}
                  </li>
                ))}
              </Details>
            ) : null}
            {preview.not_imported.length > 0 ? (
              <Details
                title={`Not in the imported reports (${String(preview.not_imported.length)})`}
              >
                {preview.not_imported.map((t) => (
                  <li key={t} className="py-1">
                    {t}
                  </li>
                ))}
              </Details>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}

function Details({
  title,
  open = false,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="text-sm">
      <summary className="flex min-h-[44px] cursor-pointer items-center font-medium">
        {title}
      </summary>
      <ul className="m-0 list-none break-words p-0">{children}</ul>
    </details>
  );
}
