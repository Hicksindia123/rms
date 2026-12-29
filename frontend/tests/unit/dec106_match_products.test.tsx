import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listingsApi } from '@/features/cn-reconciliation/api';
import { MatchProductsPage } from '@/features/cn-reconciliation/MatchProductsPage';
import type { ListingRow, Listings } from '@/features/cn-reconciliation/types';
import { ApiError } from '@/lib/api/client';

/** DEC-106: Match Products, rendered from backend-shaped payloads. */

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const row = (over: Partial<ListingRow> = {}): ListingRow => ({
  marketplace: 'FLIPKART',
  listing_id: 'L1',
  sku: 'NEB-1',
  product_title: 'Nebulizer One',
  units_sold: 40,
  product_id: null,
  product_text: null,
  pieces_per_unit: null,
  matched_by_system: false,
  match_reason: 'Same model number: NEB-1',
  system_can_match: true,
  suggested_id: 'p-1',
  suggested_text: 'ITM-1 - NEB-1',
  ...over,
});
const VAGUE = row({
  listing_id: 'L2',
  sku: 'AM-10',
  product_title: 'Mattress Ten',
  match_reason: 'Model AM-10 is not in the RMS product list',
  system_can_match: false,
  suggested_id: 'p-2',
  suggested_text: 'ITM-2 - AM-08',
});
const page = (rows: ListingRow[], over: Partial<Listings> = {}): Listings => ({
  rows,
  products: [
    { id: 'p-1', text: 'ITM-1 - NEB-1' },
    { id: 'p-2', text: 'ITM-2 - AM-08' },
  ],
  matched_now: null,
  can_edit: true,
  ...over,
});
const DONE = row({
  product_id: 'p-1',
  product_text: 'ITM-1 - NEB-1',
  pieces_per_unit: 1,
  matched_by_system: true,
  system_can_match: false,
  suggested_id: null,
  suggested_text: null,
});

describe('MatchProductsPage', () => {
  it('matches the clear listings with one button and leaves the rest', async () => {
    vi.spyOn(listingsApi, 'list').mockResolvedValue(page([row(), VAGUE]));
    const auto = vi
      .spyOn(listingsApi, 'autoMatch')
      .mockResolvedValue(page([DONE, VAGUE], { matched_now: 1 }));
    render(<MatchProductsPage onBack={vi.fn()} />);
    expect(await screen.findByText('1 of 2 open listings are clear')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Match Products' }));
    expect(await screen.findByText('1 matched. 1 left to match by hand.')).toBeInTheDocument();
    expect(auto).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Match Products' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Matched (1)' }));
    expect(screen.getAllByText('Matched by the system').length).toBeGreaterThan(0);
  });

  it('a person corrects a suggestion; an error keeps the dialog open', async () => {
    vi.spyOn(listingsApi, 'list').mockResolvedValue(page([VAGUE]));
    const choose = vi
      .spyOn(listingsApi, 'choose')
      .mockRejectedValueOnce(new ApiError(404, 'PRODUCT_NOT_FOUND', 'Product not found', null, 'r'))
      .mockResolvedValueOnce(page([{ ...DONE, listing_id: 'L2', matched_by_system: false }]));
    render(<MatchProductsPage onBack={vi.fn()} />);
    const [cell] = await screen.findAllByText('Mattress Ten');
    if (cell) fireEvent.click(cell);
    const dialog = await screen.findByRole('dialog');
    const pieces = within(dialog).getByRole('textbox', { name: /pieces in one unit/i });
    fireEvent.change(pieces, { target: { value: '0' } });
    const save = within(dialog).getByRole('button', { name: 'Save the match' });
    expect(save).toBeDisabled();
    fireEvent.change(pieces, { target: { value: '2' } });
    fireEvent.click(save);
    expect(await within(dialog).findByText('Product not found')).toBeInTheDocument();
    fireEvent.click(save);
    expect(await screen.findByText('AM-10 is matched.')).toBeInTheDocument();
    expect(choose).toHaveBeenLastCalledWith(
      {
        marketplace: 'FLIPKART',
        listing_id: 'L2',
        sku: 'AM-10',
        product_id: 'p-2',
        pieces_per_unit: 2,
      },
      expect.any(String),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('is read-only without the right, and says when nothing is imported', async () => {
    const list = vi
      .spyOn(listingsApi, 'list')
      .mockResolvedValue(page([row()], { can_edit: false }));
    const { unmount } = render(<MatchProductsPage onBack={vi.fn()} />);
    const [cell] = await screen.findAllByText('Nebulizer One');
    expect(screen.queryByRole('button', { name: 'Match Products' })).toBeNull();
    if (cell) fireEvent.click(cell);
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    list.mockResolvedValue(page([]));
    render(<MatchProductsPage onBack={vi.fn()} />);
    expect((await screen.findAllByText('No report imported yet')).length).toBeGreaterThan(0);
  });

  it('shows what a mapping sheet would match, then saves only the ticked rows', async () => {
    vi.spyOn(listingsApi, 'list').mockResolvedValue(page([row(), VAGUE]));
    const base = { marketplace: 'FLIPKART' as const, sheet_name: 'NEB', pieces_per_unit: 1 };
    const read = vi
      .spyOn(listingsApi, 'previewSheet')
      .mockRejectedValueOnce(
        new ApiError(422, 'MAPPING_SHEET_INVALID', 'The sheet has no rows', null, 'r'),
      )
      .mockResolvedValueOnce({
        rows_read: 31061,
        already_matched: 4,
        new: [
          {
            ...base,
            listing_id: 'L1',
            sku: 'NEB-1',
            product_title: 'Nebulizer One',
            product_id: 'p-1',
            product_text: 'ITM-1 - NEB-1',
            other_suggestion: null,
          },
          {
            ...base,
            listing_id: 'L2',
            sku: 'AM-10',
            product_title: 'Mattress Ten',
            product_id: 'p-1',
            product_text: 'ITM-1 - NEB-1',
            other_suggestion: 'ITM-2 - AM-08',
          },
        ],
        different: [],
        problems: [
          {
            ...base,
            listing_id: 'L3',
            sku: 'COMBO',
            product_title: 'Combo',
            reason: 'RMS has no product named "A + B"',
          },
        ],
        not_imported: ['Walking stick'],
      });
    const save = vi
      .spyOn(listingsApi, 'saveSheet')
      .mockResolvedValue(page([DONE, VAGUE], { matched_now: 1 }));
    render(<MatchProductsPage onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload mapping sheet' }));
    const dialog = await screen.findByRole('dialog');
    const file = within(dialog).getByLabelText('Mapping sheet file');
    const csv = new File(['x'], 'map.csv');
    fireEvent.change(file, { target: { files: [csv] } });
    expect(await within(dialog).findByText('The sheet has no rows')).toBeInTheDocument();
    fireEvent.change(file, { target: { files: [csv] } });
    expect(await within(dialog).findByText('2 new matches found')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByText(/31,061 rows read/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no product named/)).toBeInTheDocument();
    // The doubtful row is not ticked by itself.
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, false]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save 1 match' }));
    expect(await screen.findByText('1 matched from the mapping sheet.')).toBeInTheDocument();
    expect(save.mock.calls[0]?.[0].map((r) => r.listing_id)).toEqual(['L1']);
  });
});
