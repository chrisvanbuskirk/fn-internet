#!/usr/bin/env node
// Verifies a release tag (vX.Y.Z) matches package.json, src-tauri/tauri.conf.json, and src-tauri/Cargo.toml.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function checkReleaseVersion(tag, root = repo) {
  const match = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(tag ?? '').trim());
  if (!match) {
    throw new Error(`Release tag "${tag ?? ''}" must match vX.Y.Z (for example v0.1.0).`);
  }
  const expected = match[1];
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const tauri = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
  const cargoToml = readFileSync(join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoMatch = /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
  const cargo = cargoMatch?.[1] ?? null;
  const mismatches = [];
  if (pkg !== expected) mismatches.push(`package.json has ${pkg}`);
  if (tauri !== expected) mismatches.push(`src-tauri/tauri.conf.json has ${tauri}`);
  if (cargo !== expected) mismatches.push(`src-tauri/Cargo.toml has ${cargo ?? 'none'}`);
  if (mismatches.length) {
    throw new Error(`Tag ${tag} expects version ${expected}, but ${mismatches.join(', ')}.`);
  }
  return expected;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = checkReleaseVersion(process.argv[2]);
  process.stdout.write(`Release version verified: ${version}\n`);
}
