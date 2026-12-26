import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { z } from 'zod';
import { CredentialStore } from '../dist/core/credentials.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const secret = 'synthetic-X-token+/=123456789';
const replacement = 'replacement-X-token123456789';
const youtubeSecret = 'synthetic-YouTube-key123456789';
const definition = { id: 'x.bearerToken', label: 'X API bearer token', description: 'Synthetic credential requirement', setupUrl: 'https://example.com/setup', required: true };

function directory(t) {
  const root = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-credentials-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('credentials persist privately outside SQLite and expose metadata without values', t => {
  const root = directory(t);
  const store = new CredentialStore(root);
  assert.deepEqual(store.statuses(), { items: [
    { id: 'x.bearerToken', configured: false, storage: 'private-file' },
    { id: 'youtube.apiKey', configured: false, storage: 'private-file' },
    { id: 'bluesky.appPassword', configured: false, storage: 'private-file' },
    { id: 'mastodon.accessToken', configured: false, storage: 'private-file' },
    { id: 'anthropic.apiKey', configured: false, storage: 'private-file' },
    { id: 'brave.apiKey', configured: false, storage: 'private-file' },
    { id: 'firecrawl.apiKey', configured: false, storage: 'private-file' },
    { id: 'perplexity.apiKey', configured: false, storage: 'private-file' },
    { id: 'elevenlabs.apiKey', configured: false, storage: 'private-file' },
    { id: 'openai.apiKey', configured: false, storage: 'private-file' },
    { id: 'xai.apiKey', configured: false, storage: 'private-file' },
    { id: 'localModel.apiKey', configured: false, storage: 'private-file' },
  ] });
  const result = store.set('x.bearerToken', `${secret}\n`);
  assert.equal(result.configured, true);
  assert.ok(result.updatedAt);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(new CredentialStore(root).get('x.bearerToken'), secret);
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(root, 'credentials')).mode & 0o777, 0o700);
    assert.equal(statSync(join(root, 'credentials', 'x.bearerToken.secret')).mode & 0o777, 0o600);
  }
  store.set('youtube.apiKey', youtubeSecret);
  store.set('x.bearerToken', replacement);
  assert.equal(store.get('x.bearerToken'), replacement);
  assert.equal(store.get('youtube.apiKey'), youtubeSecret, 'rotating one credential preserves the other');
  for (const id of ['unknown', '../outside', 'x.bearerToken/other']) assert.throws(() => store.set(id, secret), /Unknown credential/);
  for (const value of ['', 'short', 'contains a space', 'contains\naLineBreak', 'x'.repeat(8193)]) assert.throws(() => store.set('x.bearerToken', value), /Credential must/);
  assert.equal(store.get('x.bearerToken'), replacement, 'invalid updates preserve the previous credential');
});

test('credential storage refuses symlinks, hardlinks, and permissive secret files', t => {
  const root = directory(t);
  const external = join(root, 'external');
  mkdirSync(external, { mode: 0o700 });
  const unsafe = join(root, 'unsafe');
  mkdirSync(unsafe, { mode: 0o700 });
  symlinkSync(external, join(unsafe, 'credentials'));
  assert.throws(() => new CredentialStore(unsafe), /credential directory/);
  const linkedLibrary = join(root, 'linked-library');
  symlinkSync(external, linkedLibrary);
  assert.throws(() => new CredentialStore(linkedLibrary), /library directory/);

  const library = join(root, 'library');
  const store = new CredentialStore(plainLibrary(library));
  const path = join(library, 'credentials', 'x.bearerToken.secret');
  const other = join(external, 'untouched.secret');
  writeFileSync(other, secret, { mode: 0o600 });
  symlinkSync(other, path);
  assert.throws(() => store.get('x.bearerToken'), /safely open/);
  assert.throws(() => store.set('x.bearerToken', replacement), /regular private files/);
  assert.equal(readFileSync(other, 'utf8'), secret);
  unlinkSync(path);
  linkSync(other, path);
  assert.throws(() => store.get('x.bearerToken'), /regular private files/);
  unlinkSync(path);
  store.set('x.bearerToken', secret);
  if (process.platform !== 'win32') {
    chmodSync(path, 0o644);
    assert.throws(() => store.status('x.bearerToken'), /mode 0600/);
    assert.throws(() => store.set('x.bearerToken', replacement), /mode 0600/);
    chmodSync(path, 0o600);
    chmodSync(join(library, 'credentials'), 0o755);
    assert.throws(() => store.get('x.bearerToken'), /mode 0700/);
  }
  if (typeof process.getuid === 'function') {
    const actualUid = process.getuid();
    const ownership = t.mock.method(process, 'getuid', () => actualUid + 1);
    try { assert.throws(() => new CredentialStore(root), /owned by this account/); }
    finally { ownership.mock.restore(); }
  }
});

test('on Windows the credential directory and its files shut out other accounts', { skip: process.platform !== 'win32' }, t => {
  const system32 = join(process.env.SystemRoot, 'System32');
  const account = execFileSync(join(system32, 'whoami.exe'), { encoding: 'utf8' }).trim().toLowerCase();
  const entries = path => execFileSync(join(system32, 'icacls.exe'), [path], { encoding: 'utf8' }).split(/\r?\n/).map(line => line.replace(path, '').trim()).filter(line => /\((?:F|M|RX|R|W)\)/.test(line));
  const holders = path => entries(path).map(line => line.split(':')[0].toLowerCase());
  const allowed = new Set([account, 'nt authority\\system', 'builtin\\administrators']);

  const root = directory(t);
  const store = new CredentialStore(root);
  store.set('x.bearerToken', secret);
  for (const path of [join(root, 'credentials'), join(root, 'credentials', 'x.bearerToken.secret')]) {
    assert.ok(holders(path).includes(account), path);
    assert.ok(holders(path).every(holder => allowed.has(holder)), entries(path).join(' | '));
  }
  assert.equal(new CredentialStore(root).get('x.bearerToken'), secret, 'reopening keeps access');

  // A folder that only inherits from its parent is locked down when the store opens it.
  const older = mkdtempSync(join(tmpdir(), 'fn-internet-credentials-'));
  t.after(() => rmSync(older, { recursive: true, force: true }));
  const inherited = join(older, 'credentials');
  mkdirSync(inherited);
  // Node can give a new folder its own access list, so reset it to what its parent passes down.
  execFileSync(join(system32, 'icacls.exe'), [inherited, '/reset'], { stdio: 'ignore' });
  assert.ok(entries(inherited).length > 0 && entries(inherited).every(line => line.includes('(I)')), `the fixture starts out inheriting: ${entries(inherited).join(' | ')}`);
  new CredentialStore(plainLibrary(older)).set('x.bearerToken', secret);
  assert.deepEqual(holders(inherited), [account], entries(inherited).join(' | '));
  assert.ok(!entries(inherited)[0].includes('(I)'), 'the folder no longer inherits anything');
  assert.deepEqual(holders(join(inherited, 'x.bearerToken.secret')), [account], 'files get only what the folder allows');
});

test('service stages sources without keys, scopes credentials, and redacts errors even after key rotation', async t => {
  const root = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-credentials-')));
  let called = 0;
  let service;
  const connector = {
    id: 'secure-fixture', name: 'Secure fixture', description: 'Synthetic only', configSchema: z.object({}).strict(), credentials: [definition],
    async sync(_source, context) {
      called += 1;
      const token = context.credential('x.bearerToken');
      assert.equal(token, secret);
      assert.equal(context.credential('youtube.apiKey'), undefined);
      assert.equal(context.credential('../unknown'), undefined);
      service.credentialSet('x.bearerToken', replacement);
      throw new Error(`Provider error at https://example.com/?token=${encodeURIComponent(token)} raw=${token}`);
    },
  };
  service = new InternetService(root, [connector]);
  // Windows cannot remove an open database, so close it before deleting the folder.
  t.after(() => { service.close(); rmSync(root, { recursive: true, force: true }); });
  const source = service.sourceAdd({ connectorId: connector.id, name: 'Staged source', config: {} });
  assert.equal(service.connectorList()[0].credentials[0].configured, false);
  const missing = await service.sync(source.id);
  assert.equal(missing[0].error, 'Set up X API bearer token in Connections.');
  assert.equal(called, 0);
  service.credentialSet('x.bearerToken', secret);
  service.credentialSet('youtube.apiKey', youtubeSecret);
  assert.equal(service.connectorList()[0].credentials[0].configured, true);
  const result = await service.sync(source.id);
  assert.equal(called, 1);
  assert.equal(result[0].status, 'error');
  assert.match(result[0].error, /\[redacted\]/);
  const visible = JSON.stringify({ result, sources: service.sourceList(), connectors: service.connectorList(), credentials: service.credentialStatus() });
  for (const value of [secret, encodeURIComponent(secret), replacement, youtubeSecret]) assert.ok(!visible.includes(value));
  assert.ok(!readFileSync(join(root, 'fn-internet.sqlite')).includes(Buffer.from(secret)), 'SQLite never stores the credential value');
});

function cli(root, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url)), '--data-dir', root, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = []; const stderr = [];
    child.stdout.on('data', value => stdout.push(value));
    child.stderr.on('data', value => stderr.push(value));
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', code => resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }));
    child.stdin.end(input);
  });
}

test('CLI accepts bounded credential stdin and never returns values', async t => {
  const root = directory(t);
  const configured = await cli(root, ['credentials', 'set', '--id', 'x.bearerToken', '--stdin'], `${secret}\n`);
  assert.equal(configured.code, 0, configured.stderr);
  assert.equal(JSON.parse(configured.stdout).configured, true);
  assert.ok(!(configured.stdout + configured.stderr).includes(secret));
  const status = await cli(root, ['credentials', 'status']);
  assert.equal(JSON.parse(status.stdout).items.find(item => item.id === 'x.bearerToken').configured, true);
  for (const args of [
    ['credentials', 'set', '--id', 'x.bearerToken'],
    ['credentials', 'set', '--id', 'unknown', '--stdin'],
    ['credentials', 'set', '--id', 'x.bearerToken', '--value', secret],
    ['connections', 'plan', '--input', 'example.com', '--kind', 'unknown'],
  ]) {
    const failure = await cli(root, args);
    assert.equal(failure.code, 1);
    assert.ok(!(failure.stdout + failure.stderr).includes(secret));
  }
  const tooLarge = await cli(root, ['credentials', 'set', '--id', 'x.bearerToken', '--stdin'], 'x'.repeat(8195));
  assert.equal(tooLarge.code, 1);
  assert.match(tooLarge.stderr, /8 KiB limit/);
  assert.equal(new CredentialStore(root).get('x.bearerToken'), secret, 'rejected stdin preserves the stored value');
});
