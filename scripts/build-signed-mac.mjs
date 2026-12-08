#!/usr/bin/env node
// Builds the app for the owner's own Macs, signed and hardened, so each rebuild keeps its access to a library's key.
// It takes the certificate's hash from APPLE_SIGNING_IDENTITY or this repository's local Git config. It can't make
// something that opens normally on other people's Macs, which needs Developer ID and notarization. See docs/desktop.html.
import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDENTITY_SETTING, SERVER_IDENTIFIER, TEAM_SETTING, signingIdentity, signingTeam, verifySignature } from './mac-signing.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') throw new Error('This builds for a Mac, on a Mac.');

const saved = spawnSync('git', ['config', '--local', '--get', IDENTITY_SETTING], { cwd: repo, encoding: 'utf8' }).stdout;
const identity = signingIdentity(process.env.APPLE_SIGNING_IDENTITY || saved);
const savedTeam = spawnSync('git', ['config', '--local', '--get', TEAM_SETTING], { cwd: repo, encoding: 'utf8' }).stdout;
const team = signingTeam(process.env.APPLE_TEAM_ID || savedTeam);
if (!identity) throw new Error(`No signing certificate is set. Run \`security find-identity -v -p codesigning\`, then \`git config --local ${IDENTITY_SETTING} <your certificate's SHA-1 hash>\`.`);
// Listing identities shows no dialog, so this finds a wrong hash before anything starts.
if (!execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).toUpperCase().includes(identity)) throw new Error(`The certificate ${identity} isn't a valid signing identity on this Mac.`);

// rustup puts Rust here, and not every Terminal has it on its PATH. Whatever is on the PATH comes first.
const env = { ...process.env, APPLE_SIGNING_IDENTITY: identity, ...(team ? { APPLE_TEAM_ID: team } : {}), PATH: [process.env.PATH, join(homedir(), '.cargo', 'bin')].filter(Boolean).join(delimiter) };
if (spawnSync('rustc', ['-vV'], { env }).error) throw new Error("Building the app needs Rust, and rustc isn't on this Terminal's PATH or in ~/.cargo/bin. See https://rustup.rs.");
const run = (command, args) => execFileSync(command, args, { cwd: repo, env, stdio: 'inherit' });
run('node', ['scripts/build-sidecar.mjs']);
run('npx', ['tauri', 'build', '--bundles', 'app']);

const app = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'fn internet.app');
const check = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
if (check.status !== 0) throw new Error(`The app's signature doesn't hold: ${check.stderr.trim()}`);
const server = join(app, 'Contents', 'MacOS', 'fn-internet-server');
verifySignature(server, { identifier: SERVER_IDENTIFIER, team });
// A build that can't load its addon can't encrypt anything. This only loads it, and asks the keychain nothing.
const addon = JSON.parse(execFileSync(server, ['--check-key-store', 'load'], { encoding: 'utf8' }));
if (!addon.ok) throw new Error(`The signed server can't load its key store addon: ${addon.detail}`);
verifySignature(app, { identifier: 'com.fninternet.desktop', team });
process.stdout.write(`${JSON.stringify({ app })}\n`);
