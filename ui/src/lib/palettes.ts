/**
 * Color themes for the reader around Home: one chosen for light and one for dark, as Appearance decides which is in
 * force. A theme changes only surfaces and the accent. Text, warnings, and errors keep the app's own colors, so a theme
 * can't make anything harder to read, and Home's frame keeps the colors of its own design. Default is the app's CSS as
 * written, and sets nothing. Nothing here touches the document: `theme.ts` applies a palette, so this can be tested.
 */
export type Mode = 'light' | 'dark';
export const PALETTES = ['default', 'slate', 'paper', 'forest', 'plum'] as const;
export type PaletteId = typeof PALETTES[number];

/** The tokens a palette may set. Every one of them is also set by `app.css`, so leaving a palette puts the app's own back. */
export const PALETTE_TOKENS = ['--bg', '--list', '--side', '--raised', '--sunk', '--btn', '--btn-hover', '--bubble', '--accent', '--accent-text', '--tint'] as const;
export type PaletteToken = typeof PALETTE_TOKENS[number];
export type PaletteColors = Record<PaletteToken, string>;

/** The app's own colors for those tokens, as `app.css` writes them. A test keeps the two the same. */
export const DEFAULT_COLORS: Record<Mode, PaletteColors> = {
  light: { '--bg': '#ffffff', '--list': '#fbfbfb', '--side': '#f6f6f6', '--raised': '#ffffff', '--sunk': '#f2f2f2', '--btn': '#efefef', '--btn-hover': '#e6e6e6', '--bubble': '#f0f0f0', '--accent': '#2b7cf6', '--accent-text': '#ffffff', '--tint': '#1a6ce0' },
  dark: { '--bg': '#1a1a1a', '--list': '#171717', '--side': '#121212', '--raised': '#242424', '--sunk': '#101010', '--btn': '#2b2b2b', '--btn-hover': '#363636', '--bubble': '#2c2c2c', '--accent': '#5b9dff', '--accent-text': '#0d0d0d', '--tint': '#6aa6ff' },
};

export const PALETTE_LABELS: Record<PaletteId, string> = { default: 'Default', slate: 'Slate', paper: 'Paper', forest: 'Forest', plum: 'Plum' };

const COLORS: Record<Exclude<PaletteId, 'default'>, Record<Mode, PaletteColors>> = {
  slate: {
    light: { '--bg': '#f8fafc', '--list': '#f4f6f9', '--side': '#eef1f5', '--raised': '#ffffff', '--sunk': '#e9edf2', '--btn': '#e6eaf0', '--btn-hover': '#dce2ea', '--bubble': '#e9edf3', '--accent': '#3f5bd8', '--accent-text': '#ffffff', '--tint': '#3552c9' },
    dark: { '--bg': '#161b22', '--list': '#131820', '--side': '#0f141a', '--raised': '#1f2630', '--sunk': '#0c1015', '--btn': '#263040', '--btn-hover': '#2f3a4c', '--bubble': '#252e3a', '--accent': '#7aa2ff', '--accent-text': '#0d0d0d', '--tint': '#86abff' },
  },
  paper: {
    light: { '--bg': '#fbf8f1', '--list': '#f8f4ea', '--side': '#f2ede1', '--raised': '#fffdf8', '--sunk': '#ece6d8', '--btn': '#ebe4d4', '--btn-hover': '#e2dac7', '--bubble': '#efe9dc', '--accent': '#a8510e', '--accent-text': '#ffffff', '--tint': '#9a4a0c' },
    dark: { '--bg': '#1d1a16', '--list': '#1a1713', '--side': '#15120f', '--raised': '#26221c', '--sunk': '#110f0c', '--btn': '#2e2922', '--btn-hover': '#39332a', '--bubble': '#2f2a23', '--accent': '#f0a45d', '--accent-text': '#1a1a1a', '--tint': '#f2ae6e' },
  },
  forest: {
    light: { '--bg': '#f7faf7', '--list': '#f3f7f3', '--side': '#ecf2ec', '--raised': '#ffffff', '--sunk': '#e6ede6', '--btn': '#e3ebe3', '--btn-hover': '#d8e3d8', '--bubble': '#e7efe7', '--accent': '#1f7a4d', '--accent-text': '#ffffff', '--tint': '#1b6b43' },
    dark: { '--bg': '#151b17', '--list': '#131814', '--side': '#0f1410', '--raised': '#1d2520', '--sunk': '#0c100d', '--btn': '#25302a', '--btn-hover': '#2f3c34', '--bubble': '#24302a', '--accent': '#5fcf8e', '--accent-text': '#0d0d0d', '--tint': '#6dd69a' },
  },
  plum: {
    light: { '--bg': '#fbf8fc', '--list': '#f8f4fa', '--side': '#f3edf6', '--raised': '#ffffff', '--sunk': '#ede5f1', '--btn': '#ebe2f0', '--btn-hover': '#e1d5e8', '--bubble': '#efe6f3', '--accent': '#8a3fb8', '--accent-text': '#ffffff', '--tint': '#7a35a5' },
    dark: { '--bg': '#1b1720', '--list': '#18141c', '--side': '#131017', '--raised': '#241f2b', '--sunk': '#0f0d12', '--btn': '#2d2636', '--btn-hover': '#383042', '--bubble': '#2c2535', '--accent': '#c792ea', '--accent-text': '#0d0d0d', '--tint': '#cf9ff0' },
  },
};

export const isPalette = (value: unknown): value is PaletteId => (PALETTES as readonly unknown[]).includes(value);

/** What a palette sets: nothing for Default, which leaves the stylesheet's own colors in force. */
export function paletteOverrides(id: PaletteId, mode: Mode): Partial<PaletteColors> {
  return id === 'default' ? {} : COLORS[id][mode];
}

/** Every color a palette shows, for drawing its preview. */
export function paletteColors(id: PaletteId, mode: Mode): PaletteColors {
  return { ...DEFAULT_COLORS[mode], ...paletteOverrides(id, mode) };
}

const KEYS: Record<Mode, string> = { light: 'fn-palette-light', dark: 'fn-palette-dark' };

export function storedPalette(mode: Mode): PaletteId {
  try {
    const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEYS[mode]);
    return isPalette(value) ? value : 'default';
  } catch { return 'default'; }
}

export function storePalette(mode: Mode, id: PaletteId): void {
  try { localStorage.setItem(KEYS[mode], id); } catch { /* A remembered palette is only a convenience. */ }
}

/**
 * The font the app's window reads in. Every choice is a font the system already has, named in a stack that falls back to
 * the app's own, so nothing is downloaded. System is the stylesheet's `--sans`, and sets nothing.
 */
export const FONTS = ['system', 'serif', 'rounded', 'mono'] as const;
export type FontId = typeof FONTS[number];
export const FONT_LABELS: Record<FontId, string> = { system: 'System', serif: 'Serif', rounded: 'Rounded', mono: 'Mono' };
export const FONT_STACKS: Record<Exclude<FontId, 'system'>, string> = {
  serif: 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, Cambria, "Times New Roman", serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif',
  mono: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
};

export const isFont = (value: unknown): value is FontId => (FONTS as readonly unknown[]).includes(value);

/** The `--sans` a font sets, or null for System, which leaves the stylesheet's own. */
export const fontStack = (id: FontId): string | null => id === 'system' ? null : FONT_STACKS[id];

const FONT_KEY = 'fn-font';

export function storedFont(): FontId {
  try {
    const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(FONT_KEY);
    return isFont(value) ? value : 'system';
  } catch { return 'system'; }
}

export function storeFont(id: FontId): void {
  try { localStorage.setItem(FONT_KEY, id); } catch { /* A remembered font is only a convenience. */ }
}
