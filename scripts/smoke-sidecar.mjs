#!/usr/bin/env node
// Runs the packaged server the way the app does, against a temporary library: it must start,
// answer, and exit cleanly when its input pipe closes. Then it runs by itself, as a background
// service would run it. Uses no network beyond loopback.
// --binary PATH checks another copy, such as the one inside a built app.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { binary: { type: 'string' } } });
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
const binary = values.binary ?? join(repo, 'src-tauri', 'binaries', `fn-internet-server-${triple}${process.platform === 'win32' ? '.exe' : ''}`);
const data = mkdtempSync(join(tmpdir(), 'fn-internet-smoke-'));
const port = 4300 + (process.pid % 500);
const fail = message => { throw new Error(message); };
let alone;

// Loads the embedded addon and leaves the real credential store alone.
const keyStore = JSON.parse(execFileSync(binary, ['--check-key-store', 'load'], { encoding: 'utf8' }));
if (!keyStore.ok) fail(`The packaged server could not load its key store addon: ${keyStore.detail}`);

// Reads a feed in a process of its own, and stops one made to hang it or use up its memory.
const feedReader = JSON.parse(execFileSync(binary, ['--check-feed-reader'], { encoding: 'utf8' }));
if (!feedReader.ok) fail(`The packaged server could not read feeds safely: ${feedReader.detail}`);

const missingProgram = join(data, 'no-such-claude');
const child = spawn(binary, ['--desktop', '--port', String(port), '--data-dir', data, '--app-version', 'smoke', '--claude-path', missingProgram, '--dev-plain-credentials'], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = new Promise((done, reject) => { child.once('exit', done); child.once('error', reject); });
try {
  const event = await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('The server did not report ready within 60 seconds.')), 60_000);
    createInterface({ input: child.stdout }).once('line', line => { clearTimeout(timer); done(JSON.parse(line)); });
    exited.then(code => reject(new Error(`The server exited early with code ${code}.`)));
  });
  if (event.event !== 'listening' || event.port !== port) fail(`Unexpected startup event: ${JSON.stringify(event)}`);
  const get = async path => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`);
    if (!response.ok) fail(`${path} returned HTTP ${response.status}`);
    return response.json();
  };
  if ((await get('/server')).version !== 'smoke') fail('/server did not report the given version.');
  if ((await get('/status')).total !== 0) fail('A new library should be empty.');
  if ((await get('/openapi.json')).openapi !== JSON.parse(readFileSync(join(repo, 'server-assets', 'openapi.json'), 'utf8')).openapi) fail('The embedded API contract does not match.');
  if ((await get('/credentials')).items.some(item => item.configured)) fail('A new library should have no credentials.');
  // This runs the page check, so it shows the parsers it needs made it into the single executable.
  const home = await get('/home');
  if (home.problem || home.label !== 'Front page' || !home.css.includes('grid-template-columns')) fail('/home did not check and return the first starter page.');
  if (typeof event.agentToken !== 'string' || event.agentToken.length < 32) fail('The server did not give the shell its agent token.');
  const agentStatus = headers => fetch(`http://127.0.0.1:${port}/api/v1/agent/status`, { headers }).then(response => response.json());
  if ((await agentStatus({})).available !== false) fail('The agent answered without its launch token.');
  if ((await agentStatus({ 'X-Fn-Internet-Agent': event.agentToken })).available !== true) fail('The agent did not answer with its launch token.');
  if (readFileSync(join(data, 'credentials', 'agent-api-token.secret'), 'utf8').trim() !== event.agentToken) fail('The server did not publish its agent token for local programs.');
  // The packaged Node has to bring full-text search and SQLite's backup with it.
  const agentCall = async (path, init = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { ...init, headers: { 'X-Fn-Internet-Agent': event.agentToken, 'X-Fn-Internet': '1', 'Content-Type': 'application/json', ...init.headers } });
    if (!response.ok) fail(`${path} returned HTTP ${response.status}`);
    return response.json();
  };
  const chat = await agentCall('/agent/chats', { method: 'POST', body: JSON.stringify({ title: 'Smoke lanterns' }) });
  if ((await agentCall('/agent/chats/search?query=lanterns')).items[0]?.chatId !== chat.id) fail('Chat search did not find a named chat.');
  const backup = await agentCall('/library/backups', { method: 'POST', body: '{}' });
  if (backup.counts?.chats !== 1 || backup.schemaVersion < 7) fail('The library backup did not hold the chat.');
  const note = await fetch(`http://127.0.0.1:${port}/api/v1/notes`, { method: 'POST', body: JSON.stringify({ title: 'Smoke', body: 'Lanterns.' }), headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } });
  if (note.status !== 201 || (await get('/notes?query=lanterns')).total !== 1) fail('The server could not keep and find a note.');
  if (!(await agentCall('/agent/sharing')).items.some(entry => entry.id === 'rss' && entry.shared)) fail('The server did not report what is shared with a model.');
  const tools = await get('/agent-clis');
  // Every runtime the agent can use is reported, whether or not it's installed here.
  if (!tools.available || !['claude', 'codex', 'grok'].every(id => tools.items.some(tool => tool.id === id)) || !tools.checkedAt) fail('The server did not report its agent tool check.');
  const claude = tools.items.find(tool => tool.id === 'claude');
  if (claude.path !== missingProgram || claude.pathSource !== 'configured' || claude.problem !== 'configured_missing') fail('The server did not use the chosen agent tool path.');
  const body = JSON.stringify({ secret: 'synthetic-smoke-key-123456' });
  const stored = await fetch(`http://127.0.0.1:${port}/api/v1/credentials/youtube.apiKey`, { method: 'PUT', body, headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } });
  if (!stored.ok || !(await stored.json()).configured) fail('The server could not store a credential.');
  child.stdin.end();
  const code = await Promise.race([exited, new Promise(done => setTimeout(() => done('timeout'), 15_000))]);
  if (code !== 0) fail(`Expected a clean exit after the pipe closed, got ${code}.`);

  // Verify offline backup listing and in-app restore work through the packaged single executable.
  const listed = JSON.parse(execFileSync(binary, ['--list-backups', '--data-dir', data], { encoding: 'utf8' }));
  if (!listed.ok || !listed.items?.some(item => item.name === backup.name)) fail(`--list-backups missed ${backup.name}: ${JSON.stringify(listed)}`);
  const restored = JSON.parse(execFileSync(binary, ['--restore-backup', backup.name, '--data-dir', data], { encoding: 'utf8' }));
  if (!restored.ok || restored.restored !== backup.name || !restored.setAside) fail(`--restore-backup failed: ${JSON.stringify(restored)}`);

  // With no app to tell it anything: it finds its settings, knows its own version, and says how it's doing in a file.
  const app = join(data, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'desktop-settings.json'), JSON.stringify({ port, refreshEnabled: false }));
  alone = spawn(binary, ['--service', '--settings', join(app, 'desktop-settings.json'), '--data-dir', data, '--dev-plain-credentials'], { stdio: 'ignore' });
  const stopped = new Promise(done => alone.once('exit', done));
  const status = () => { try { return JSON.parse(readFileSync(join(app, 'server-status.json'), 'utf8')); } catch { return null; } };
  for (const until = Date.now() + 60_000; status()?.state !== 'running'; await new Promise(done => setTimeout(done, 100))) {
    if (alone.exitCode !== null || Date.now() > until) fail(`The server did not run by itself: ${JSON.stringify(status())}`);
  }
  const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  if ((await get('/server')).version !== version || status().version !== version) fail('A server that runs by itself did not know its version.');
  // As the app comes to it. On Windows the file there says which port to go to, and what to say and hear there first.
  const door = process.platform === 'win32' ? JSON.parse(readFileSync(join(app, 'server-door.json'), 'utf8')) : null;
  const socket = door ? connect(door.port, '127.0.0.1') : connect(join(app, 'server.sock'));
  const heard = createInterface({ input: socket })[Symbol.asyncIterator]();
  if (door) { socket.write(`${door.ask}\n`); if ((await heard.next()).value !== door.answer) fail('Something else answered at the door of a server that runs by itself.'); }
  const next = async () => JSON.parse((await heard.next()).value);
  if ((await next()).event !== 'hello' || typeof (await next()).agentToken !== 'string') fail('The app could not join a server that runs by itself.');
  socket.write('{"do":"stop"}\n');
  const ended = await Promise.race([stopped, new Promise(done => setTimeout(() => done('timeout'), 15_000))]);
  if (ended !== 0 || status().state !== 'stopped') fail(`Expected a clean exit when the app asked for one, got ${ended}.`);

  process.stdout.write(`The packaged server loaded its key store addon, started, answered, searched, backed up, restored, stored a credential, exited cleanly, and ran by itself on ${process.platform}.\n`);
} finally {
  child.kill();
  alone?.kill();
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
