#!/usr/bin/env node
// Builds Tauri v2's `latest.json` update manifest from normalized release assets and their `.sig` files.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORM_MATCHERS = [
  { key: 'darwin-aarch64', match: name => /macos-arm64\.app\.tar\.gz$/i.test(name) },
  { key: 'darwin-x86_64', match: name => /macos-x64\.app\.tar\.gz$/i.test(name) },
  { key: 'windows-x86_64', match: name => /-setup\.exe$/i.test(name) },
  { key: 'linux-x86_64', match: name => /\.AppImage$/i.test(name) },
];

export function buildLatestJson({ tag, dir, repo = 'chrisvanbuskirk/fn-internet', notes = '', pubDate = new Date().toISOString() }) {
  const version = String(tag ?? '').trim().replace(/^v/, '');
  if (!version) throw new Error('Tag is required to build latest.json.');
  const files = readdirSync(dir);
  const platforms = {};
  for (const { key, match } of PLATFORM_MATCHERS) {
    const asset = files.find(name => match(name) && !name.endsWith('.sig'));
    if (!asset) continue;
    const sigName = `${asset}.sig`;
    if (!files.includes(sigName)) continue;
    const signature = readFileSync(join(dir, sigName), 'utf8').trim();
    if (!signature) continue;
    platforms[key] = {
      signature,
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(asset)}`,
    };
  }
  if (Object.keys(platforms).length === 0) {
    throw new Error(`No signed updater assets found in ${dir}.`);
  }
  return {
    version,
    notes: notes.trim() || `fn internet ${tag} is ready. See the GitHub Release for full notes.`,
    pub_date: pubDate,
    platforms,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Map();
  for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
  const tag = args.get('--tag');
  const dir = args.get('--dir');
  const out = args.get('--out') ?? join(dir, 'latest.json');
  const repo = args.get('--repo') ?? 'chrisvanbuskirk/fn-internet';
  const manifest = buildLatestJson({ tag, dir, repo });
  writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`Wrote ${out} for ${tag} (${Object.keys(manifest.platforms).join(', ')})\n`);
}
