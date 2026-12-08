import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

test('black tiles keep a visible edge in both ways of getting the dark theme', () => {
  for (const prefix of [':root[data-theme="dark"]', ':root:not([data-theme="light"])']) {
    assert.ok(css.includes(`${prefix} .tile-x, ${prefix} .tile-codex, ${prefix} .tile-elevenlabs, ${prefix} .tile-openai, ${prefix} .tile-xai { box-shadow: inset 0 0 0 1px var(--line-strong) }`), prefix);
  }
});

test('the window is allowed to follow the chosen theme, and nothing wider', () => {
  assert.ok(capabilities.permissions.includes('core:window:allow-set-theme'));
  assert.deepEqual(capabilities.permissions.filter(permission => permission.startsWith('core:window:')).sort(), ['core:window:allow-set-focus', 'core:window:allow-set-theme', 'core:window:allow-start-dragging']);
});
