import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReleaseVersion } from '../scripts/check-release-version.mjs';
import { buildLatestJson } from '../scripts/build-latest-json.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const current = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

test('release version check matches the current repository version across manifests', () => {
  assert.equal(checkReleaseVersion(`v${current}`, root), current);
});

test('release version check rejects mismatched tags and malformed strings', () => {
  assert.throws(() => checkReleaseVersion('v99.99.99', root), /expects version 99\.99\.99/);
  assert.throws(() => checkReleaseVersion('0.1.0', root), /must match vX\.Y\.Z/);
  assert.throws(() => checkReleaseVersion('', root), /must match vX\.Y\.Z/);
});

test('buildLatestJson maps signed macOS, Windows, and Linux updater artifacts cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-latest-json-'));
  try {
    const files = [
      'fn-internet_macos-arm64.app.tar.gz',
      'fn-internet_macos-x64.app.tar.gz',
      'fn-internet_0.1.0_x64-setup.exe',
      'fn-internet_0.1.0_amd64.AppImage',
    ];
    for (const file of files) {
      writeFileSync(join(dir, file), 'binary');
      writeFileSync(join(dir, `${file}.sig`), `sig-for-${file}\n`);
    }
    const manifest = buildLatestJson({ tag: 'v0.1.0', dir, pubDate: '2026-12-08T00:00:00Z' });
    assert.equal(manifest.version, '0.1.0');
    assert.deepEqual(Object.keys(manifest.platforms).sort(), ['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64', 'windows-x86_64']);
    assert.equal(manifest.platforms['darwin-aarch64'].signature, 'sig-for-fn-internet_macos-arm64.app.tar.gz');
    assert.equal(manifest.platforms['darwin-aarch64'].url, 'https://github.com/chrisvanbuskirk/fn-internet/releases/download/v0.1.0/fn-internet_macos-arm64.app.tar.gz');
    assert.equal(manifest.platforms['windows-x86_64'].url, 'https://github.com/chrisvanbuskirk/fn-internet/releases/download/v0.1.0/fn-internet_0.1.0_x64-setup.exe');
    assert.equal(manifest.platforms['linux-x86_64'].url, 'https://github.com/chrisvanbuskirk/fn-internet/releases/download/v0.1.0/fn-internet_0.1.0_amd64.AppImage');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
