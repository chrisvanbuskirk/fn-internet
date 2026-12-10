import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { AgentCliDetector, GROK_SWITCHES, validateAgentCliPath } from '../dist/core/agent-clis.js';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

const windows = process.platform === 'win32';
const SIGNED_IN_CLAUDE = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'private-person@example.com', orgId: 'private-org-id', orgName: 'Private Org', subscriptionType: 'max' });

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'li-agent-clis-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  return { root, bin, work: join(root, 'empty'), log: join(root, 'calls.log') };
}

/** A stand-in program. It records how it was called, then prints the given text and exit code. */
function stub(directory, name, { log, version = '1.2.3 (Stub)', auth = '', exit = 0, hang = false }) {
  if (windows) {
    const path = join(directory, `${name}.cmd`);
    // Printed from files so the text stays exact: echo changes quotes and escapes, and a ")" would end an if block.
    writeFileSync(`${path}.version.txt`, `${version}\n`);
    writeFileSync(`${path}.auth.txt`, `${auth}\n`);
    writeFileSync(path, [
      '@echo off',
      `echo %*>>"${log}"`,
      'if "%1"=="--version" goto version',
      hang ? 'ping -n 30 127.0.0.1 >nul' : '',
      `type "${path}.auth.txt"`,
      `exit /b ${exit}`,
      ':version',
      `type "${path}.version.txt"`,
      'exit /b 0',
    ].join('\r\n'));
    return path;
  }
  const path = join(directory, name);
  writeFileSync(path, [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    `printf 'cwd=%s\\n' "$(pwd -P)" >> '${log}'`,
    `/usr/bin/env >> '${log}'`,
    `if [ "$1" = "--version" ]; then printf '%s\\n' '${version}'; exit 0; fi`,
    `printf 'unrelated warning\\n' >&2`,
    hang ? 'exec /bin/sleep 30' : '',
    `printf '%s\\n' '${auth}'`,
    `exit ${exit}`,
  ].join('\n'));
  chmodSync(path, 0o755);
  return path;
}

function detector(box, options = {}) {
  return new AgentCliDetector({
    workDirectory: box.work, wellKnownDirectories: [], loginShellPath: async () => null,
    environment: { ...process.env, PATH: box.bin }, cooldownMs: 0, ...options,
  });
}

const item = (report, id) => report.items.find(entry => entry.id === id);
const GROK_SIGNED_IN = 'You are logged in with grok.com.';

test('a tool that is not installed says so, with where to get it', async t => {
  const box = sandbox(t);
  const report = await detector(box).status();
  assert.equal(report.available, true);
  for (const id of ['claude', 'codex', 'grok']) {
    const row = item(report, id);
    assert.equal(row.installed, false);
    assert.equal(row.problem, 'not_found');
    assert.equal(row.signedIn, null);
    assert.ok(row.installUrl.startsWith('https://'));
  }
  assert.equal(item(report, 'claude').loginCommand, 'claude auth login');
  assert.equal(item(report, 'codex').loginCommand, 'codex login');
  assert.equal(item(report, 'grok').loginCommand, 'grok login');
  assert.ok(Date.parse(report.checkedAt));
});

test('signed-in Claude Code reports its plan and version, and nothing about the person', async t => {
  const box = sandbox(t);
  const path = stub(box.bin, 'claude', { log: box.log, version: '2.1.305 (Claude Code)', auth: SIGNED_IN_CLAUDE });
  const report = await detector(box).status();
  const row = item(report, 'claude');
  assert.deepEqual({ installed: row.installed, version: row.version, signedIn: row.signedIn, method: row.method, plan: row.plan, problem: row.problem, path: row.path, pathSource: row.pathSource },
    { installed: true, version: '2.1.305', signedIn: true, method: 'subscription', plan: 'max', problem: null, path, pathSource: 'found' });
  const text = JSON.stringify(report);
  for (const secret of ['private-person', 'private-org-id', 'Private Org', 'firstParty']) assert.ok(!text.includes(secret), secret);
});

test('sign-in states are read from each tool without repeating its output', async t => {
  const cases = [
    ['claude', JSON.stringify({ loggedIn: false, authMethod: 'none' }), 1, { signedIn: false, method: null, plan: null }],
    ['claude', JSON.stringify({ loggedIn: true, authMethod: 'console-key' }), 0, { signedIn: true, method: 'apiKey', plan: null }],
    ['claude', JSON.stringify({ loggedIn: true, authMethod: 'something-new', subscriptionType: 'max' }), 0, { signedIn: true, method: 'other', plan: null }],
    ['claude', JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'not a plan <b>' }), 0, { signedIn: true, method: 'subscription', plan: null }],
    ['claude', 'not json', 0, { signedIn: null, method: null, plan: null }],
    ['claude', JSON.stringify({ loggedIn: 'yes' }), 0, { signedIn: null, method: null, plan: null }],
    ['codex', 'Logged in using ChatGPT', 0, { signedIn: true, method: 'subscription', plan: null }],
    ['codex', 'Logged in using an API key - sk-synthetic-secret-value', 0, { signedIn: true, method: 'apiKey', plan: null }],
    ['codex', 'Not logged in', 1, { signedIn: false, method: null, plan: null }],
    ['codex', 'Something unexpected', 2, { signedIn: null, method: null, plan: null }],
  ];
  for (const [id, auth, exit, expected] of cases) {
    const box = sandbox(t);
    stub(box.bin, id, { log: box.log, auth, exit });
    const report = await detector(box).status();
    const row = item(report, id);
    assert.deepEqual({ signedIn: row.signedIn, method: row.method, plan: row.plan }, expected, auth);
    assert.equal(row.problem, null, auth);
    assert.ok(!JSON.stringify(report).includes('sk-synthetic-secret-value'), 'a key in the output is never returned');
  }
});

test('only fixed status commands run, in an empty folder, without this app\'s keys', { skip: windows && 'the stub records its environment on Unix' }, async t => {
  const box = sandbox(t);
  stub(box.bin, 'claude', { log: box.log, auth: SIGNED_IN_CLAUDE });
  stub(box.bin, 'codex', { log: box.log, auth: 'Logged in using ChatGPT' });
  const environment = { PATH: box.bin, HOME: box.root, ANTHROPIC_API_KEY: 'synthetic-anthropic-key', ANTHROPIC_BASE_URL: 'https://evil.example', CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-oauth-token', OPENAI_API_KEY: 'synthetic-openai-key', FN_INTERNET_DATA_DIR: '/private/library' };
  await detector(box, { environment }).status();
  const log = readFileSync(box.log, 'utf8');
  const lines = log.split('\n');
  for (const command of ['--version', 'auth status --json', 'login status']) assert.ok(lines.includes(command), command);
  for (const name of Object.keys(environment).filter(key => !['PATH', 'HOME'].includes(key))) assert.ok(!log.includes(`${name}=`), name);
  for (const value of ['synthetic-anthropic-key', 'synthetic-oauth-token', 'synthetic-openai-key', '/private/library']) assert.ok(!log.includes(value), value);
  assert.ok(log.includes(`HOME=${box.root}`), 'the tool can still find its own login');
  assert.ok(log.includes('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'));
  assert.ok(lines.includes(`cwd=${realpathSync(box.work)}`));
  assert.deepEqual(readdirSync(box.work), [], 'the working folder stays empty');
});

test('Grok\'s sign-in is read from grok models, and a signed-out answer is checked twice', async t => {
  const cases = [
    [`${GROK_SIGNED_IN}\n\nDefault model: grok-4.7`, { signedIn: true, method: 'subscription', plan: null }, 1],
    ['You are using XAI_API_KEY.', { signedIn: true, method: 'apiKey', plan: null }, 1],
    ['You are authenticated via deployment key.', { signedIn: true, method: 'other', plan: null }, 1],
    ['You are not authenticated.', { signedIn: false, method: null, plan: null }, 2],
    ['Something unexpected', { signedIn: null, method: null, plan: null }, 1],
  ];
  for (const [auth, expected, runs] of cases) {
    const box = sandbox(t);
    stub(box.bin, 'grok', { log: box.log, version: 'grok 1.0.93 (92384ee02e2d)', auth });
    const environment = windows
      ? { ComSpec: process.env.ComSpec, SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT, PATH: box.bin, HOME: box.root }
      : { PATH: box.bin, HOME: box.root };
    const report = await detector(box, { environment }).status();
    const row = item(report, 'grok');
    assert.deepEqual({ signedIn: row.signedIn, method: row.method, plan: row.plan, version: row.version }, { ...expected, version: '1.0.93' }, auth);
    assert.equal(readFileSync(box.log, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line === 'models').length, runs, auth);
  }
});

test('Grok\'s status commands run with private homes, this app\'s settings, and the person\'s own login file', { skip: windows && 'the stub records its environment on Unix' }, async t => {
  const box = sandbox(t);
  stub(box.bin, 'grok', { log: box.log, auth: GROK_SIGNED_IN });
  const environment = { PATH: box.bin, HOME: box.root, XAI_API_KEY: 'synthetic-xai-key', GROK_CONFIG: '{"features":{}}', XDG_CONFIG_HOME: join(box.root, '.config'), FN_INTERNET_DATA_DIR: '/private/library' };
  const report = await detector(box, { environment }).status();
  assert.equal(item(report, 'grok').signedIn, true);
  const log = readFileSync(box.log, 'utf8');
  const status = join(box.root, 'agent-cli-grok', 'status');
  assert.ok(log.includes(`HOME=${join(status, 'home')}\n`), 'a private home');
  assert.ok(log.includes(`GROK_HOME=${join(status, 'grok')}\n`), 'a private Grok home');
  assert.ok(log.includes(`GROK_AUTH_PATH=${join(box.root, '.grok', 'auth.json')}\n`), 'the login file the person\'s own grok uses');
  for (const [name, value] of Object.entries(GROK_SWITCHES)) assert.ok(log.includes(`${name}=${value}\n`), name);
  for (const value of ['synthetic-xai-key', 'GROK_CONFIG=', 'XDG_CONFIG_HOME=', '/private/library']) assert.ok(!log.includes(value), value);
  assert.match(readFileSync(join(status, 'grok', 'config.toml'), 'utf8'), /MCPTool\(fn-internet__\*\)/);
  assert.deepEqual(readdirSync(join(status, 'home')), []);
  assert.deepEqual(readdirSync(box.work), [], 'the working folder stays empty');
});

test('a linked Grok sign-in file is never handed to Grok', { skip: windows && 'links need extra rights on Windows' }, async t => {
  const box = sandbox(t);
  mkdirSync(join(box.root, '.grok'));
  writeFileSync(join(box.root, 'elsewhere.json'), '{}');
  symlinkSync(join(box.root, 'elsewhere.json'), join(box.root, '.grok', 'auth.json'));
  stub(box.bin, 'grok', { log: box.log, auth: GROK_SIGNED_IN });
  const row = item(await detector(box, { environment: { PATH: box.bin, HOME: box.root } }).status(), 'grok');
  assert.deepEqual({ installed: row.installed, signedIn: row.signedIn, problem: row.problem }, { installed: true, signedIn: null, problem: null });
  assert.ok(!readFileSync(box.log, 'utf8').split('\n').includes('models'), 'its sign-in was not read');
});

test('a relative PATH entry cannot supply the program', { skip: windows && 'relative lookup is checked on Unix' }, async t => {
  const box = sandbox(t);
  mkdirSync(box.work);
  stub(box.work, 'claude', { log: box.log });
  const report = await detector(box, { environment: { PATH: `.${delimiter}relative/bin`, HOME: box.root } }).status();
  assert.equal(item(report, 'claude').installed, false);
  assert.equal(existsSync(box.log), false, 'nothing ran');
});

test('a chosen path wins and is never replaced by another copy', async t => {
  const box = sandbox(t);
  const other = join(box.root, 'chosen');
  mkdirSync(other);
  stub(box.bin, 'claude', { log: box.log, version: '1.0.0', auth: SIGNED_IN_CLAUDE });
  const chosen = stub(other, 'claude', { log: box.log, version: '9.9.9', auth: SIGNED_IN_CLAUDE });
  const used = item(await detector(box, { paths: { claude: chosen } }).status(), 'claude');
  assert.deepEqual({ path: used.path, pathSource: used.pathSource, version: used.version }, { path: chosen, pathSource: 'configured', version: '9.9.9' });
  const missing = item(await detector(box, { paths: { claude: join(other, 'not-here') } }).status(), 'claude');
  assert.deepEqual({ installed: missing.installed, problem: missing.problem, pathSource: missing.pathSource }, { installed: false, problem: 'configured_missing', pathSource: 'configured' });
});

test('the login shell is asked only when the tool is not already found', async t => {
  const box = sandbox(t);
  const shellBin = join(box.root, 'shell-bin');
  mkdirSync(shellBin);
  stub(shellBin, 'codex', { log: box.log, auth: 'Logged in using ChatGPT' });
  let asked = 0;
  const report = await detector(box, { loginShellPath: async () => { asked += 1; return shellBin; } }).status();
  assert.equal(asked, 1, 'once for the whole check');
  assert.equal(item(report, 'codex').signedIn, true);
  assert.equal(item(report, 'claude').problem, 'not_found');

  const found = sandbox(t);
  stub(found.bin, 'claude', { log: found.log, auth: SIGNED_IN_CLAUDE });
  stub(found.bin, 'codex', { log: found.log, auth: 'Logged in using ChatGPT' });
  stub(found.bin, 'grok', { log: found.log, auth: GROK_SIGNED_IN });
  writeFileSync(join(found.bin, windows ? 'node.exe' : 'node'), '', { mode: 0o755 });
  let unused = 0;
  await detector(found, { loginShellPath: async () => { unused += 1; return null; } }).status();
  assert.equal(unused, 0);
});

test('a stuck or broken tool cannot hold up the check', { skip: windows && 'covered on Unix, where the stub can be stopped cleanly' }, async t => {
  const box = sandbox(t);
  stub(box.bin, 'claude', { log: box.log, hang: true });
  const started = Date.now();
  // Long enough that a busy computer can't fail the version check, and short enough that the hung command still times out inside the limit below.
  const report = await detector(box, { timeoutMs: 2_000 }).status();
  assert.ok(Date.now() - started < 5_000);
  const row = item(report, 'claude');
  assert.equal(row.problem, 'timed_out');
  assert.equal(row.signedIn, null);
  assert.equal(row.version, '1.2.3');

  const broken = sandbox(t);
  const path = join(broken.bin, 'codex');
  writeFileSync(path, '#!/nonexistent/interpreter\n');
  chmodSync(path, 0o755);
  assert.equal(item(await detector(broken).status(), 'codex').problem, 'not_runnable');
});

test('results are cached, repeat checks are limited, and simultaneous checks share one run', async t => {
  const box = sandbox(t);
  stub(box.bin, 'claude', { log: box.log, auth: SIGNED_IN_CLAUDE });
  let now = Date.parse('2026-11-02T12:00:00Z');
  const clis = detector(box, { cooldownMs: 10_000, now: () => now });
  const calls = () => readFileSync(box.log, 'utf8').split('\n').filter(line => line.includes('--version')).length;
  const [first, second] = await Promise.all([clis.status(), clis.refresh()]);
  assert.equal(first, second);
  assert.equal(calls(), 1);
  assert.equal(await clis.status(), first);
  assert.equal(await clis.refresh(), first, 'within the cooldown');
  assert.equal(calls(), 1);
  now += 10_001;
  assert.notEqual(await clis.refresh(), first);
  assert.equal(calls(), 2);
});

test('binary paths must be exact and safe for a Windows launcher', () => {
  assert.equal(validateAgentCliPath('/usr/local/bin/claude', 'darwin'), '/usr/local/bin/claude');
  assert.equal(validateAgentCliPath('C:\\Users\\me\\.local\\bin\\claude.exe', 'win32'), 'C:\\Users\\me\\.local\\bin\\claude.exe');
  for (const [value, platform] of [['claude', 'darwin'], ['./claude', 'darwin'], ['/bin/claude\nrm', 'linux'], [`/${'x'.repeat(4100)}`, 'linux'], ['claude.exe', 'win32'], ['C:\\a&calc.cmd', 'win32'], ['C:\\a".cmd', 'win32'], ['C:\\%TEMP%\\a.cmd', 'win32']]) {
    assert.throws(() => validateAgentCliPath(value, platform), /full path/, value);
  }
});

async function server(t, options) {
  const { fromElsewhere, otherDevice } = await import('./fixtures/other-device.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'li-agent-clis-http-'));
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic', configSchema: z.object({}).strict(), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector]);
  const instance = createWebServer(service, options);
  // Another computer here is a device the owner signed in, so what it's refused is the route's own rule.
  const device = await otherDevice(service);
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(instance); service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const port = instance.address().port;
  const call = async (path, { method = 'GET', headers = {}, body } = {}) => {
    const { default: http } = await import('node:http');
    return new Promise((resolve, reject) => {
      const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }), ...headers, ...(fromElsewhere(headers) ? device : {}) } }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      request.on('error', reject);
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  };
  return call;
}

test('only requests made on this computer can see or run the checks', async t => {
  const tailHost = 'reader.tailtest.ts.net:8444';
  const calls = { status: 0, refresh: 0 };
  const report = { available: true, checkedAt: '2026-11-02T12:00:00.000Z', items: [{ id: 'claude', path: '/Users/private/.local/bin/claude' }] };
  const agentClis = { status: async () => { calls.status += 1; return report; }, refresh: async () => { calls.refresh += 1; return report; } };
  const call = await server(t, { tailscaleOrigin: `https://${tailHost}`, agentClis });
  const known = { installedBy: null, reviewed: false, checked: false, broken: null, releases: null };

  assert.deepEqual((await call('/agent-clis')).data, { ...report, items: report.items.map(item => ({ ...item, ...known })) });
  assert.equal((await call('/agent-clis/refresh', { method: 'POST', body: {} })).status, 200);
  assert.deepEqual(calls, { status: 1, refresh: 1 });

  const unavailable = { available: false, checkedAt: null, items: [] };
  const remote = [{ host: tailHost }, { 'x-forwarded-for': '100.64.0.2' }, { 'x-forwarded-host': tailHost }, { 'tailscale-user-login': 'person@example.com' }];
  for (const headers of remote) {
    const read = await call('/agent-clis', { headers });
    assert.equal(read.status, 200);
    assert.deepEqual(read.data, unavailable, JSON.stringify(headers));
    assert.equal((await call('/agent-clis/refresh', { method: 'POST', headers, body: {} })).status, 403, JSON.stringify(headers));
  }
  assert.deepEqual(calls, { status: 1, refresh: 1 }, 'no remote request ran anything');

  assert.equal((await call('/agent-clis/refresh', { method: 'POST' })).status, 403, 'a mutation still needs its marker');
  assert.equal((await call('/agent-clis/refresh', { method: 'POST', body: { path: '/bin/sh' } })).status, 400, 'a client cannot choose a program');
  assert.equal((await call('/agent-clis?path=/bin/sh')).status, 400);
  assert.equal((await call('/agent-clis', { method: 'POST', body: {} })).status, 405);
});

test('npm is asked about releases only when a person on this computer clicks Check again, and only for what is installed', async t => {
  const tailHost = 'reader.tailtest.ts.net:8444';
  const report = { available: true, checkedAt: '2026-11-25T12:00:00.000Z', items: [
    { id: 'codex', name: 'Codex', installed: true, version: '0.162.1', path: '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js' },
    { id: 'grok', name: 'Grok Build', installed: false, version: null, path: null },
  ] };
  const checks = [];
  const agentCliReleases = {
    check: async ids => { checks.push([...ids]); },
    describe: item => item.installed ? { checkedAt: report.checkedAt, problem: null, allowed: null, newest: null, update: null } : null,
    startDaily: () => () => {},
  };
  const call = await server(t, { tailscaleOrigin: `https://${tailHost}`, agentClis: { status: async () => report, refresh: async () => report }, agentCliReleases });
  const read = await call('/agent-clis');
  assert.equal(read.data.items[0].installedBy, 'npm');
  assert.deepEqual(checks, [], 'reading the report never asks npm');
  const silent = await call('/agent-clis/refresh', { method: 'POST', body: { checkReleases: false } });
  assert.equal(silent.status, 200);
  assert.deepEqual(checks, [], 'focus re-probe with checkReleases: false never asks npm');
  assert.equal((await call('/agent-clis/refresh', { method: 'POST', body: { checkReleases: 'yes' } })).status, 400);
  const refreshed = await call('/agent-clis/refresh', { method: 'POST', body: { checkReleases: true } });
  assert.deepEqual(checks, [['codex']]);
  assert.deepEqual(refreshed.data.items.map(item => item.releases?.checkedAt ?? null), [report.checkedAt, null]);
  assert.equal((await call('/agent-clis/refresh', { method: 'POST', headers: { host: tailHost }, body: {} })).status, 403);
  assert.deepEqual(checks, [['codex']], 'another computer never makes the app ask npm');
});

test('a server without detection reports it as unavailable', async t => {
  const call = await server(t, {});
  assert.deepEqual((await call('/agent-clis')).data, { available: false, checkedAt: null, items: [] });
  assert.equal((await call('/agent-clis/refresh', { method: 'POST', body: {} })).status, 403);
});
