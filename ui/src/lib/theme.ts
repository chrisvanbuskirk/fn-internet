import { native } from './native.ts';

export type Theme = 'system' | 'light' | 'dark';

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

export function chooseTheme(theme: Theme): void {
  applyTheme(theme);
  try { localStorage.setItem('li-theme', theme); } catch { /* A remembered theme is only a convenience. */ }
}
