import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyTheme, setTheme, THEME_STORAGE_KEY, useTheme } from '@/lib/theme';

function Toggle() {
  const { theme, toggle } = useTheme();
  return (
    <button type="button" aria-pressed={theme === 'dark'} onClick={toggle}>
      Dark mode
    </button>
  );
}

describe('theme (DEC-79 Phase 9)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    applyTheme('light');
  });
  afterEach(() => {
    window.localStorage.clear();
    applyTheme('light');
  });

  it('is light by default (opt-in dark)', () => {
    render(<Toggle />);
    expect(screen.getByRole('button', { name: 'Dark mode' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('toggles <html class="dark">, saves the choice and back', () => {
    render(<Toggle />);
    const btn = screen.getByRole('button', { name: 'Dark mode' });
    fireEvent.click(btn);
    expect(document.documentElement).toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn);
    expect(document.documentElement).not.toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  it('a saved dark choice is read on mount and other components follow setTheme', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    render(<Toggle />);
    expect(screen.getByRole('button', { name: 'Dark mode' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    act(() => {
      setTheme('light');
    });
    expect(screen.getByRole('button', { name: 'Dark mode' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});
