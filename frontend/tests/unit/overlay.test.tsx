import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ConfirmDialog, Modal } from '@/components/ui';

/**
 * Regression: dialogs rendered inside the page shell (.saas-main, which animates with a transform)
 * were laid out against that ancestor instead of the viewport and showed up off-screen at 100% zoom.
 * Every overlay must be portalled to <body> and be a fixed, flex-centred full-viewport layer.
 */
describe('overlay positioning', () => {
  it('Modal is portalled to <body> and flex-centred, even inside a transformed ancestor', () => {
    render(
      <div data-testid="shell" style={{ transform: 'translateY(0)' }}>
        <Modal isOpen onClose={() => undefined} title="Generate transfer slips">
          body
        </Modal>
      </div>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Generate transfer slips' });
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByTestId('shell')).not.toContainElement(dialog);
    expect(dialog.className).toMatch(/\bfixed\b/);
    expect(dialog.className).toMatch(/\binset-0\b/);
    expect(dialog.className).toMatch(/\bitems-center\b/);
    expect(dialog.className).toMatch(/\bjustify-center\b/);
  });

  it('ConfirmDialog is portalled to <body> and flex-centred', () => {
    render(
      <div style={{ transform: 'translateY(0)' }}>
        <ConfirmDialog
          isOpen
          onClose={() => undefined}
          onConfirm={() => undefined}
          title="Submit?"
        />
      </div>,
    );
    const dialog = screen.getByRole('alertdialog', { name: 'Submit?' });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.className).toMatch(/\bfixed\b.*\binset-0\b|\binset-0\b.*\bfixed\b/);
  });

  it('keeps background scroll locked until the last nested overlay closes', () => {
    const { rerender } = render(
      <>
        <Modal isOpen onClose={() => undefined} title="Outer">
          outer
        </Modal>
        <ConfirmDialog isOpen onClose={() => undefined} onConfirm={() => undefined} title="Inner" />
      </>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    rerender(
      <>
        <Modal isOpen onClose={() => undefined} title="Outer">
          outer
        </Modal>
        <ConfirmDialog
          isOpen={false}
          onClose={() => undefined}
          onConfirm={() => undefined}
          title="Inner"
        />
      </>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    rerender(
      <>
        <Modal isOpen={false} onClose={() => undefined} title="Outer">
          outer
        </Modal>
      </>,
    );
    expect(document.body.style.overflow).toBe('');
  });

  it('Esc closes only the top-most overlay', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <>
        <Modal isOpen onClose={outer} title="Outer">
          outer
        </Modal>
        <ConfirmDialog isOpen onClose={inner} onConfirm={() => undefined} title="Inner" />
      </>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('Esc does not close a ConfirmDialog while it is submitting', () => {
    const onClose = vi.fn();
    render(
      <ConfirmDialog isOpen isLoading onClose={onClose} onConfirm={() => undefined} title="Busy" />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
