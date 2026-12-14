import { useEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { FONTS, FONT_LABELS, FONT_STACKS, PALETTES, PALETTE_LABELS, paletteColors, type FontId, type Mode, type PaletteId } from '../lib/palettes.ts';
import { chooseFont, choosePalette, chooseTheme, currentLook, onLookChange, type Look, type Theme } from '../lib/theme.ts';

/** The appearance in force, kept up to date when anything changes it: here, the sidebar's switch, or the agent. */
export function useLook(): Look {
  const [look, setLook] = useState<Look>(currentLook);
  useEffect(() => onLookChange(setLook), []);
  return look;
}

/**
 * A row of choices drawn as pictures, one of which is chosen: a radio group, so the arrow keys move between them as they
 * would in any other, and only the chosen one is a tab stop.
 */
function Tiles<const T extends string>({ label, value, options, onChange, children }: { label: string; value: T; options: readonly T[]; onChange(next: T): void; children(option: T): { picture: ReactNode; caption: string } }) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = options[(options.indexOf(value) + step + options.length) % options.length]!;
    onChange(next);
    (event.currentTarget.querySelector(`[data-option="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="look-tiles" role="radiogroup" aria-label={label} onKeyDown={move}>
      {options.map(option => {
        const { picture, caption } = children(option);
        const chosen = option === value;
        return (
          <button key={option} type="button" role="radio" aria-checked={chosen} tabIndex={chosen ? 0 : -1} data-option={option} className="look-tile" onClick={() => onChange(option)}>
            <span className="look-picture" aria-hidden="true">{picture}</span>
            <span className="look-caption">{caption}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A small window in a palette's colors: a title bar, a sidebar, a chosen row, and lines of text. */
function MiniWindow({ palette, mode, className }: { palette: PaletteId; mode: Mode; className?: string }) {
  const colors = paletteColors(palette, mode);
  const style = {
    '--w-bg': colors['--bg'], '--w-side': colors['--side'], '--w-raised': colors['--raised'], '--w-sunk': colors['--sunk'],
    '--w-accent': colors['--accent'], '--w-line': mode === 'dark' ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.16)',
    '--w-edge': mode === 'dark' ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)',
  } as CSSProperties;
  return (
    <span className={`look-window${className ? ` ${className}` : ''}`} style={style}>
      <span className="look-side"><i /><i /><i /></span>
      <span className="look-main">
        <b />
        <i /><i className="is-short" />
        <span className="look-card"><i /><i className="is-short" /></span>
      </span>
    </span>
  );
}

const THEMES: readonly Theme[] = ['system', 'light', 'dark'];
const THEME_LABELS: Record<Theme, string> = { system: 'Auto', light: 'Light', dark: 'Dark' };

export function ThemeTiles() {
  const look = useLook();
  return (
    <Tiles label="Appearance" value={look.theme} options={THEMES} onChange={chooseTheme}>
      {theme => ({
        caption: THEME_LABELS[theme],
        picture: theme === 'system'
          ? <span className="look-split"><MiniWindow palette={look.light} mode="light" /><MiniWindow palette={look.dark} mode="dark" className="is-right" /></span>
          : <MiniWindow palette={theme === 'dark' ? look.dark : look.light} mode={theme} />,
      })}
    </Tiles>
  );
}

export function PaletteTiles({ mode }: { mode: Mode }) {
  const look = useLook();
  return (
    <Tiles label={`${mode === 'light' ? 'Light' : 'Dark'} color theme`} value={look[mode]} options={PALETTES} onChange={next => choosePalette(mode, next)}>
      {palette => ({ caption: PALETTE_LABELS[palette], picture: <MiniWindow palette={palette} mode={mode} /> })}
    </Tiles>
  );
}

export function FontTiles() {
  const look = useLook();
  return (
    <Tiles label="Font" value={look.font} options={FONTS} onChange={chooseFont}>
      {(font: FontId) => ({
        caption: FONT_LABELS[font],
        picture: <span className="look-font" style={font === 'system' ? undefined : { fontFamily: FONT_STACKS[font] }}>Aa</span>,
      })}
    </Tiles>
  );
}
