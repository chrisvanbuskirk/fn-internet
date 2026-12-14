import { native } from './native.ts';
import { PALETTE_TOKENS, fontStack, paletteOverrides, storeFont, storePalette, storedFont, storedPalette, type FontId, type Mode, type PaletteId } from './palettes.ts';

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

/** The appearance in force: the theme, a color theme for each of light and dark, and the font. */
export interface Look {
  theme: Theme;
  light: PaletteId;
  dark: PaletteId;
  font: FontId;
}

let look: Look = { theme: 'system', light: 'default', dark: 'default', font: 'system' };
let watching = false;

export function storedLook(): Look {
  return { theme: storedTheme(), light: storedPalette('light'), dark: storedPalette('dark'), font: storedFont() };
}

export const currentLook = (): Look => look;

/**
 * Sets the palette of whichever mode is showing, and the font, as inline custom properties on the root, which win over
 * the stylesheet's. Default and System set nothing, so the stylesheet's own colors and font stay in force.
 */
function paint(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const mode: Mode = effectiveTheme(look.theme, systemPrefersDark());
  const colors = paletteOverrides(mode === 'dark' ? look.dark : look.light, mode);
  for (const token of PALETTE_TOKENS) {
    const value = colors[token];
    if (value) root.style.setProperty(token, value);
    else root.style.removeProperty(token);
  }
  const stack = fontStack(look.font);
  if (stack) root.style.setProperty('--sans', stack);
  else root.style.removeProperty('--sans');
  root.dataset.palette = mode === 'dark' ? look.dark : look.light;
}

/** Follows the system between light and dark while the theme is Auto, so the right palette goes with it. */
function watchSystem(): void {
  if (watching || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  watching = true;
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (look.theme === 'system') paint(); });
}

export function applyLook(next: Look): void {
  look = next;
  applyTheme(next.theme);
}

export function applyTheme(theme: Theme): void {
  look = { ...look, theme };
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  native.setWindowTheme(theme === 'system' ? null : theme);
  watchSystem();
  paint();
}

const listeners = new Set<(theme: Theme) => void>();
const lookListeners = new Set<(look: Look) => void>();

export function onThemeChange(listener: (theme: Theme) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Any change to the appearance: theme, color theme, or font. */
export function onLookChange(listener: (look: Look) => void): () => void {
  lookListeners.add(listener);
  return () => { lookListeners.delete(listener); };
}

function announce(): void {
  for (const listener of lookListeners) listener(look);
}

export function chooseTheme(theme: Theme): void {
  applyTheme(theme);
  try { localStorage.setItem('li-theme', theme); } catch { /* A remembered theme is only a convenience. */ }
  for (const listener of listeners) listener(theme);
  announce();
}

export function choosePalette(mode: Mode, id: PaletteId): void {
  look = { ...look, [mode]: id };
  storePalette(mode, id);
  paint();
  announce();
}

export function chooseFont(id: FontId): void {
  look = { ...look, font: id };
  storeFont(id);
  paint();
  announce();
}
