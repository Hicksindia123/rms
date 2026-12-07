import { useCallback, useSyncExternalStore } from 'react';

/**
 * Colour theme (DEC-79 Phase 9). Opt-in: the portal is light unless the user switches to dark in
 * the sidebar; the choice is kept in this browser (localStorage) and applied before the first
 * paint by the inline script in index.html (same key, same rule — keep them in step). Documents
 * (print / tag / note sheets) and printing always use the light tokens (tokens.css).
 */
export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'rms-theme';
const EVENT = 'rms-theme-change';

function read(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch (err) {
    // Storage can be blocked (privacy mode); the portal then stays light for this visit.
    console.error('[theme] could not read the saved theme', err);
    return 'light';
  }
}

/** Put the theme on <html> (Tailwind darkMode: 'class'; tokens.css `.dark`). */
export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export function setTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (err) {
    console.error('[theme] could not save the theme; applied for this visit only', err);
  }
  applyTheme(theme);
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) {
      applyTheme(read()); // another tab changed it
      onChange();
    }
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** Current theme + a toggle, kept in sync across components and tabs. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const theme = useSyncExternalStore<Theme>(subscribe, read, () => 'light');
  const toggle = useCallback(() => {
    setTheme(read() === 'dark' ? 'light' : 'dark');
  }, []);
  return { theme, toggle };
}
