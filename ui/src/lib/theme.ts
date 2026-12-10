import { native } from './native.ts';

export type Theme = 'system' | 'light' | 'dark';

export function effectiveTheme(theme: Theme, systemDark: boolean): 'light' | 'dark' {
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

export function oppositeTheme(theme: Theme, systemDark: boolean): 'light' | 'dark' {
  return effectiveTheme(theme, systemDark) === 'dark' ? 'light' : 'dark';
}

export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

export function storedTheme(): Theme {
  try {
    const value = localStorage.getItem('li-theme');
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  native.setWindowTheme(theme === 'system' ? null : theme);
}

const listeners = new Set<(theme: Theme) => void>();

export function onThemeChange(listener: (theme: Theme) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function chooseTheme(theme: Theme): void {
  applyTheme(theme);
  try { localStorage.setItem('li-theme', theme); } catch { /* A remembered theme is only a convenience. */ }
  for (const listener of listeners) listener(theme);
}
