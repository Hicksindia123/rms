/**
 * AsyncCombobox never shows the raw value (an id) of the selection: the categorisation product
 * picker showed a product UUID for an existing line / after a filter re-mount (user report
 * 2026-12-08, GS/2026-27/00020).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AsyncCombobox, type ComboboxOption } from '@/components/ui/AsyncCombobox';

const ID = 'd824316e-df22-436d-b62b-702762dc3852';
const N825: ComboboxOption = { value: ID, label: 'N-825 Digital BP Monitor' };

describe('AsyncCombobox selection label', () => {
  it('shows the caller label for a value that is not among the loaded options', () => {
    const load = vi.fn(() => Promise.resolve<ComboboxOption[]>([]));
    render(
      <AsyncCombobox
        name="product"
        ariaLabel="Product"
        value={ID}
        selectedLabel="N-825 Digital BP Monitor"
        loadOptions={load}
      />,
    );
    const input = screen.getByLabelText<HTMLInputElement>('Product');
    expect(input.value).toBe('N-825 Digital BP Monitor');
    expect(input.value).not.toContain(ID);
  });

  it('never shows the id when no label is known', () => {
    render(<AsyncCombobox name="product" ariaLabel="Product" value={ID} staticOptions={[]} />);
    expect(screen.getByLabelText<HTMLInputElement>('Product').value).toBe('');
  });

  it('keeps the picked label when a later search no longer lists the option', async () => {
    const load = vi.fn((q: string) => Promise.resolve(q === '' || q.startsWith('N') ? [N825] : []));
    function Host() {
      const [value, setValue] = useState('');
      return (
        <AsyncCombobox
          name="product"
          ariaLabel="Product"
          value={value}
          loadOptions={load}
          onChange={setValue}
        />
      );
    }
    render(<Host />);
    const input = screen.getByLabelText<HTMLInputElement>('Product');
    fireEvent.focus(input);
    fireEvent.click(await screen.findByText('N-825 Digital BP Monitor'));
    expect(input.value).toBe('N-825 Digital BP Monitor');

    // A new search that does not list it, then leaving the field: the name stays, no id.
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'zzz' } });
    await waitFor(() => {
      expect(load).toHaveBeenCalledWith('zzz');
    });
    fireEvent.mouseDown(document.body);
    await waitFor(() => {
      expect(input.value).toBe('N-825 Digital BP Monitor');
    });
  });
});
