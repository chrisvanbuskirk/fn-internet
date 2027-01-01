#!/usr/bin/env node
// Packages the HTTP server as one executable for the Tauri shell. It embeds an official
// Node.js build: a package-manager Node links libraries that other computers do not have.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { ADDON_IDENTIFIER, SERVER_IDENTIFIER, signFile, signingIdentity, verifySignature } from './mac-signing.mjs';

const NODE_VERSION = '26.13.0';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = join(repo, '.sidecar');

const hostTriple = () => /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
const triple = process.env.TAURI_ENV_TARGET_TRIPLE ?? process.argv[2] ?? hostTriple();
const targets = {
  'aarch64-apple-darwin': { platform: 'darwin', arch: 'arm64', keyring: 'darwin-arm64' },
  'x86_64-apple-darwin': { platform: 'darwin', arch: 'x64', keyring: 'darwin-x64' },
  'x86_64-unknown-linux-gnu': { platform: 'linux', arch: 'x64', keyring: 'linux-x64-gnu' },
  'aarch64-unknown-linux-gnu': { platform: 'linux', arch: 'arm64', keyring: 'linux-arm64-gnu' },
  'x86_64-pc-windows-msvc': { platform: 'win', arch: 'x64', keyring: 'win32-x64-msvc' },
  'aarch64-pc-windows-msvc': { platform: 'win', arch: 'arm64', keyring: 'win32-arm64-msvc' },
};
const target = targets[triple];
if (!target) throw new Error(`Unsupported target: ${triple}`);
const windows = target.platform === 'win';
const hostPlatform = process.platform === 'win32' ? 'win' : process.platform;
// The startup code cache is only valid for the Node.js that wrote it, so build natively.
if (target.platform !== hostPlatform || target.arch !== process.arch) throw new Error(`Build ${triple} on a matching ${target.platform}-${target.arch} host.`);
// Tauri takes the same setting. With none, this is an ad-hoc build, which a keychain item only trusts until the next one.
const identity = target.platform === 'darwin' ? signingIdentity(process.env.APPLE_SIGNING_IDENTITY) : null;

async function officialNode() {
  const base = `node-v${NODE_VERSION}-${target.platform}-${target.arch}`;
  const binary = join(work, base, windows ? 'node.exe' : join('bin', 'node'));
  if (existsSync(binary)) return binary;
  const archive = `${base}${windows ? '.zip' : '.tar.gz'}`;
  const release = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const fetchBytes = async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const expected = (await fetchBytes(`${release}/SHASUMS256.txt`)).toString('utf8')
    .split('\n').find(line => line.endsWith(`  ${archive}`))?.split(' ')[0];
  if (!expected) throw new Error(`No published checksum for ${archive}.`);
  const bytes = await fetchBytes(`${release}/${archive}`);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error(`Checksum mismatch for ${archive}.`);
  mkdirSync(work, { recursive: true });
  const unpack = mkdtempSync(join(work, 'download-'));
  const file = join(unpack, archive);
  writeFileSync(file, bytes);
  // Windows' own tar reads zip files. A Git for Windows tar earlier on the path does not.
  execFileSync(windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', file, '-C', unpack]);
  renameSync(join(unpack, base), join(work, base));
  rmSync(unpack, { recursive: true, force: true });
  return binary;
}

const node = await officialNode();
const main = join(work, 'server.cjs');
// A single executable has no file for a worker to load, so the worker goes in as text.
const feedWorker = await build({
  entryPoints: [join(repo, 'src/connectors/feed-worker.ts')], write: false, bundle: true,
  platform: 'node', target: `node${NODE_VERSION.split('.')[0]}`, format: 'cjs', logLevel: 'warning',
});
await build({
  entryPoints: [join(repo, 'src/adapters/web.ts')], outfile: main, bundle: true,
  platform: 'node', target: `node${NODE_VERSION.split('.')[0]}`, format: 'cjs', logLevel: 'warning',
  // Only reached outside a packaged executable, where this file path is meaningful.
  define: { 'import.meta.url': '"file:///fn-internet-server.cjs"', __FEED_WORKER_SOURCE__: JSON.stringify(feedWorker.outputFiles[0].text),
    // The app says its version when it starts this. A server that runs by itself has to know its own.
    __SERVER_VERSION__: JSON.stringify(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version) },
});

const outputDirectory = join(repo, 'src-tauri', 'binaries');
const output = join(outputDirectory, `fn-internet-server-${triple}${windows ? '.exe' : ''}`);
mkdirSync(outputDirectory, { recursive: true });
const assets = Object.fromEntries(['index.html', 'privacy.html', 'terms.html', 'notice.css', 'openapi.json'].map(name => [name, join(repo, 'server-assets', name)]));
// The addon that reaches the system credential store. It can only load from a real file, so src/core/keystore.ts writes it out.
const keyringAddon = join(repo, 'node_modules', '@napi-rs', `keyring-${target.keyring}`, `keyring.${target.keyring}.node`);
if (!existsSync(keyringAddon)) throw new Error(`Missing ${keyringAddon}. Run npm ci on this machine.`);
// A hardened server only loads a library from its own team, and nothing outside this file can reach the copy inside the server.
if (identity) {
  const signedAddon = join(work, 'keyring.node');
  copyFileSync(keyringAddon, signedAddon);
  signFile(signedAddon, { identity, identifier: ADDON_IDENTIFIER });
  verifySignature(signedAddon, { identifier: ADDON_IDENTIFIER, program: false });
  assets['keyring.node'] = signedAddon;
} else assets['keyring.node'] = keyringAddon;
const config = join(work, 'sea-config.json');
writeFileSync(config, JSON.stringify({
  main, output, executable: node, assets, mainFormat: 'commonjs',
  disableExperimentalSEAWarning: true, useCodeCache: true, useSnapshot: false,
  // Packaged settings must not change through NODE_OPTIONS or command-line options.
  execArgv: ['--disable-warning=ExperimentalWarning'], execArgvExtension: 'none',
}, null, 2));
execFileSync(node, ['--build-sea', config], { stdio: 'inherit' });
if (!windows) chmodSync(output, 0o755);
// Injecting the application invalidates Node's signature.
if (identity) {
  signFile(output, { identity, identifier: SERVER_IDENTIFIER, entitlements: true });
  verifySignature(output, { identifier: SERVER_IDENTIFIER });
} else if (target.platform === 'darwin') execFileSync('codesign', ['--sign', '-', '--force', output], { stdio: 'inherit' });
process.stdout.write(`${JSON.stringify({ output, node: NODE_VERSION, sizeMiB: Math.round(readFileSync(output).length / 1048576) })}\n`);
