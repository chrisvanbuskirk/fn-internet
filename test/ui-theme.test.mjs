import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_COLORS, FONTS, PALETTES, PALETTE_TOKENS, fontStack, isFont, isPalette, paletteColors, paletteOverrides, storedFont, storedPalette } from '../ui/src/lib/palettes.ts';

const css = readFileSync(new URL('../ui/src/styles/app.css', import.meta.url), 'utf8');
const capabilities = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));

function tokens(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, selector);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const light = tokens(':root');
const chosenDark = tokens(':root[data-theme="dark"]');
const systemDark = tokens(':root:not([data-theme="light"])');

function luminance(hex) {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test('choosing dark and following a dark system look exactly the same', () => {
  assert.deepEqual(chosenDark, systemDark);
});

test('the dark theme sets every color it needs from the light theme', () => {
  const inherited = Object.keys(light).filter(name => !(name in chosenDark));
  // Fonts are shared, and this amber wash reads the same on either background.
  assert.deepEqual(inherited.sort(), ['--mono', '--sans', '--warn-soft']);
});

test('text in the dark theme is readable on every surface it sits on', () => {
  const surfaces = ['--bg', '--list', '--side', '--raised'];
  for (const text of ['--text', '--text-2', '--text-3', '--error', '--ok', '--accent', '--tint']) {
    for (const surface of surfaces) {
      const ratio = contrast(chosenDark[text], chosenDark[surface]);
      assert.ok(ratio >= 4.5, `${text} on ${surface} is ${ratio.toFixed(2)}:1`);
    }
  }
  assert.ok(contrast(chosenDark['--primary-text'], chosenDark['--primary']) >= 4.5);
  assert.ok(contrast(chosenDark['--accent-text'], chosenDark['--accent']) >= 4.5);
  assert.ok(contrast(chosenDark['--text'], chosenDark['--btn']) >= 4.5);
});

test('a row that does something is readable on its group in the light theme too', () => {
  for (const text of ['--tint', '--error', '--text-2']) {
    const ratio = contrast(light[text], light['--raised']);
    assert.ok(ratio >= 4.5, `${text} on --raised is ${ratio.toFixed(2)}:1`);
  }
});

/** A shade laid over a surface, as the CSS's translucent greys are. */
function shaded(surface, rgba) {
  const [r, g, b, a] = rgba.match(/[\d.]+/g).map(Number);
  return `#${[r, g, b].map((over, index) => Math.round(over * a + parseInt(surface.slice(1 + index * 2, 3 + index * 2), 16) * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
}

test('small grey text is readable in every light theme, on every surface it sits on', () => {
  for (const id of PALETTES) {
    const colors = paletteColors(id, 'light');
    for (const surface of ['--bg', '--list', '--side', '--raised', '--sunk', '--btn', '--bubble']) {
      for (const text of ['--text-2', '--text-3']) {
        const ratio = contrast(light[text], colors[surface]);
        assert.ok(ratio >= 4.5, `${text} on ${surface} in ${id} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test('small grey text is readable on the row that is selected, in every theme', () => {
  // Both kinds of selected row draw their quietest text in the step above it.
  assert.match(css, /\.row\[aria-current="true"\] \{ --text-3: var\(--text-2\); background: var\(--accent-soft\) \}/);
  assert.match(css, /\.sidebar nav a\[aria-current="page"\][^{]*\{ --text-3: var\(--text-2\); background: var\(--active\)/);
  for (const [mode, set] of [['light', light], ['dark', chosenDark]]) {
    for (const id of PALETTES) {
      const colors = paletteColors(id, mode);
      for (const [surface, shade] of [['--list', '--accent-soft'], ['--side', '--active']]) {
        const ratio = contrast(set['--text-2'], shaded(colors[surface], set[shade]));
        assert.ok(ratio >= 4.5, `on a selected row on ${surface} in ${id}, ${mode}, it is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test('black tiles keep a visible edge in both ways of getting the dark theme', () => {
  for (const prefix of [':root[data-theme="dark"]', ':root:not([data-theme="light"])']) {
    assert.ok(css.includes(`${prefix} .tile-x, ${prefix} .tile-codex, ${prefix} .tile-elevenlabs, ${prefix} .tile-openai, ${prefix} .tile-xai { box-shadow: inset 0 0 0 1px var(--line-strong) }`), prefix);
  }
});

test('the window is allowed to follow the chosen theme, and nothing wider', () => {
  assert.ok(capabilities.permissions.includes('core:window:allow-set-theme'));
  assert.deepEqual(capabilities.permissions.filter(permission => permission.startsWith('core:window:')).sort(), ['core:window:allow-set-focus', 'core:window:allow-set-theme', 'core:window:allow-start-dragging']);
});

test('the default color theme is exactly the stylesheet, and sets nothing of its own', () => {
  for (const token of PALETTE_TOKENS) {
    assert.equal(DEFAULT_COLORS.light[token], light[token], `light ${token}`);
    assert.equal(DEFAULT_COLORS.dark[token], chosenDark[token], `dark ${token}`);
  }
  assert.deepEqual(paletteOverrides('default', 'light'), {});
  assert.deepEqual(paletteOverrides('default', 'dark'), {});
});

test('every color theme sets only the tokens it may, and all of them', () => {
  for (const id of PALETTES.filter(id => id !== 'default')) {
    for (const mode of ['light', 'dark']) {
      assert.deepEqual(Object.keys(paletteOverrides(id, mode)).sort(), [...PALETTE_TOKENS].sort(), `${id} ${mode}`);
      for (const value of Object.values(paletteOverrides(id, mode))) assert.match(value, /^#[0-9a-f]{6}$/, `${id} ${mode}`);
    }
  }
});

test('text stays readable in every color theme', () => {
  for (const id of PALETTES) {
    const dark = { ...chosenDark, ...paletteColors(id, 'dark') };
    for (const text of ['--text', '--text-2', '--text-3', '--error', '--ok', '--accent', '--tint']) {
      for (const surface of ['--bg', '--list', '--side', '--raised']) {
        const ratio = contrast(dark[text], dark[surface]);
        assert.ok(ratio >= 4.5, `${id} dark: ${text} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    for (const surface of ['--btn', '--bubble']) {
      const ratio = contrast(dark['--text-3'], dark[surface]);
      assert.ok(ratio >= 4.5, `${id} dark: --text-3 on ${surface} is ${ratio.toFixed(2)}:1`);
    }
    assert.ok(contrast(dark['--accent-text'], dark['--accent']) >= 4.5, `${id} dark accent`);
    assert.ok(contrast(dark['--text'], dark['--btn']) >= 4.5, `${id} dark button`);
    const day = { ...light, ...paletteColors(id, 'light') };
    for (const text of ['--text', '--tint', '--error', '--text-2']) {
      for (const surface of ['--bg', '--list', '--side', '--raised']) {
        const ratio = contrast(day[text], day[surface]);
        assert.ok(ratio >= 4.5, `${id} light: ${text} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    // The app's own light accent is a bright blue that white text clears only at the 3:1 for controls and bold text.
    assert.ok(contrast(day['--accent-text'], day['--accent']) >= 3, `${id} light accent`);
    assert.ok(contrast(day['--text'], day['--btn']) >= 4.5, `${id} light button`);
  }
});

test('fonts are only ones the system has, and System leaves the stylesheet font', () => {
  assert.equal(fontStack('system'), null);
  for (const id of FONTS.filter(id => id !== 'system')) {
    const stack = fontStack(id);
    assert.ok(stack && !/url\(|@import|https?:/i.test(stack), id);
    assert.match(stack, /(serif|sans-serif|monospace)$/, id);
  }
});

test('an unknown or missing remembered choice falls back to the default', () => {
  assert.equal(isPalette('neon'), false);
  assert.equal(isFont('comic'), false);
  assert.equal(storedPalette('light'), 'default');
  assert.equal(storedFont(), 'system');
});
