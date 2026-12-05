import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Modal } from '@/components/ui';

// DEC-79 wave 5.3: data-entry dialogs opt out of backdrop-click close so typed input survives a
// stray click; Escape and the close button still close.
describe('Modal closeOnBackdrop', () => {
  it('closes on a backdrop click by default', () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose} title="Default">
        body
      </Modal>,
    );
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores the backdrop when closeOnBackdrop is false, still closes on Escape / close button', () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose} title="Plan" closeOnBackdrop={false}>
        body
      </Modal>,
    );
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
