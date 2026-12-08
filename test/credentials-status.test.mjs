// First, so that nothing here can reach a real store, however this file is run.
import './no-os-store.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { CredentialStore, PlainFilesNotOffered } from '../dist/core/credentials.js';
import { KeyStoreUnavailable } from '../dist/core/keystore.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';

const value = 'synthetic-key-value-1234567890';
const folders = [];
after(() => { for (const root of folders) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

function library() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-keys-')));
  folders.push(root);
  return { root, folder: join(root, 'credentials') };
}

function standIn() {
  const entries = new Map();
  const store = {
    backend: 'keychain', entries, answer: 'yes', asks: 0,
    async get(name) {
      store.asks += 1;
      if (store.answer === 'locked') throw new KeyStoreUnavailable();
      if (store.answer === 'waiting') return new Promise(() => {});
      return store.answer === 'missing' ? null : entries.get(name) ?? null;
    },
    async set(name, text) { entries.set(name, text); },
    async remove(name) { return entries.delete(name); },
  };
  return store;
}

async function encrypted() {
  const { root, folder } = library();
  const keyStore = standIn();
  const store = new CredentialStore(root, { keyStore });
  await store.prepare();
  store.set('youtube.apiKey', value);
  store.accountWrite('x', { client: { clientId: 'synthetic' } });
  store.devicesWrite({ devices: [], pairing: null });
  return { root, folder, keyStore, store };
}
const settings = folder => JSON.parse(readFileSync(join(folder, 'storage.json'), 'utf8'));
const record = (folder, content) => writeFileSync(join(folder, 'storage.json'), JSON.stringify(content), { mode: 0o600 });

test('a library with nothing saved says so, and asks the store nothing', () => {
  const { root } = library();
  const keyStore = standIn();
  assert.deepEqual(new CredentialStore(root, { keyStore }).keysStatus(), { state: 'none', store: 'keychain', paused: [] });
  assert.equal(keyStore.asks, 0);
});

test('plain files say they are not encrypted', () => {
  const { root, folder } = library();
  mkdirSync(folder, { mode: 0o700 });
  writeFileSync(join(folder, 'youtube.apiKey.secret'), `${value}\n`, { mode: 0o600 });
  const store = new CredentialStore(root, { keyStore: standIn() });
  assert.deepEqual(store.keysStatus(), { state: 'plain', store: 'keychain', paused: [] });
});

test('a key in hand says encrypted, and a process that has not asked says it has not', async () => {
  const { root, keyStore, store } = await encrypted();
  assert.equal(store.keysStatus().state, 'encrypted');
  const asks = keyStore.asks;
  const fresh = new CredentialStore(root, { keyStore });
  assert.deepEqual(fresh.keysStatus(), { state: 'unchecked', store: 'keychain', paused: [] });
  assert.equal(keyStore.asks, asks, 'reading the status asks nothing');
  await fresh.ready(1_000);
  assert.equal(fresh.keysStatus().state, 'encrypted');
});

test('waiting, locked, and a key that has gone each say so, and name what is paused rather than reading as not configured', async () => {
  const { root, keyStore } = await encrypted();
  const named = ['YouTube', 'X', 'paired devices'];

  keyStore.answer = 'waiting';
  const waiting = new CredentialStore(root, { keyStore });
  void waiting.unlock();
  assert.deepEqual(waiting.keysStatus(), { state: 'waiting', store: 'keychain', paused: named });

  keyStore.answer = 'locked';
  const locked = new CredentialStore(root, { keyStore });
  await locked.unlock();
  assert.deepEqual(locked.keysStatus(), { state: 'locked', store: 'keychain', paused: named });
  assert.equal(locked.status('youtube.apiKey').configured, true);

  keyStore.answer = 'missing';
  const missing = new CredentialStore(root, { keyStore });
  await missing.unlock();
  assert.deepEqual(missing.keysStatus(), { state: 'missing', store: 'keychain', paused: named });
  assert.equal(missing.status('youtube.apiKey').configured, true);
});

test('settings that have gone count as a key nothing can find', async () => {
  const { root, folder, keyStore } = await encrypted();
  unlinkSync(join(folder, 'storage.json'));
  const store = new CredentialStore(root, { keyStore });
  await store.unlock();
  assert.equal(store.keysStatus().state, 'missing');
  assert.equal(store.keysStatus().paused.length, 3);
});

test('settings that are damaged or wrong say so, and the status still answers', async () => {
  const { root, folder, keyStore } = await encrypted();
  const good = settings(folder);
  record(folder, { ...good, v: 2 });
  const damaged = new CredentialStore(root, { keyStore });
  assert.equal(damaged.keysStatus().state, 'unreadable');
  assert.deepEqual(damaged.keysStatus().paused, ['YouTube', 'X', 'paired devices']);
  const items = damaged.statuses().items;
  assert.equal(items.find(item => item.id === 'youtube.apiKey').configured, true, 'an encrypted file answers for itself');
  assert.equal(items.find(item => item.id === 'brave.apiKey').configured, false);

  record(folder, { ...good, mode: 'private-file' });
  const wrong = new CredentialStore(root, { keyStore });
  await wrong.ready(1_000);
  assert.deepEqual(wrong.keysStatus(), { state: 'unreadable', store: 'keychain', paused: ['X'] });
});

test('a move or a way back that stopped says which, and only the way back pauses anything', async () => {
  const { root, folder, keyStore } = await encrypted();
  const good = settings(folder);
  record(folder, { ...good, mode: 'migrating' });
  const moving = new CredentialStore(root, { keyStore });
  await moving.ready(1_000);
  assert.deepEqual(moving.keysStatus(), { state: 'moving', store: 'keychain', paused: [] });

  record(folder, { ...good, mode: 'private-file' });
  writeFileSync(join(folder, 'going-back.enc'), '{}', { mode: 0o600 });
  const back = new CredentialStore(root, { keyStore });
  await back.ready(1_000);
  assert.deepEqual(back.keysStatus(), { state: 'going-back', store: 'keychain', paused: ['X'] });
});

test('the server reports it with no values, to any client, and looks at a locked store again', async () => {
  const { root, keyStore } = await encrypted();
  keyStore.answer = 'locked';
  const service = new InternetService(root, [], { keyStore });
  await service.credentialsReady(1_000);
  const server = createWebServer(service, {});
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  try {
    const call = async () => (await fetch(`http://127.0.0.1:${port}/api/v1/credentials`)).text();
    const text = await call();
    assert.ok(!text.includes(value));
    const { items, keys } = JSON.parse(text);
    assert.deepEqual(keys, { state: 'locked', store: 'keychain', paused: ['YouTube', 'X', 'paired devices'] });
    assert.equal(items.find(item => item.id === 'youtube.apiKey').configured, true);

    // However often it's asked, it never looks sooner than the last refusal allows.
    const asks = keyStore.asks;
    for (let index = 0; index < 5; index += 1) await call();
    assert.equal(keyStore.asks, asks, 'a person being prompted over and over is what this is here to stop');

    // Once the wait is over, the next look finds the key.
    keyStore.answer = 'yes';
    service.credentials.nextUnlock = 0;
    await call();
    await service.credentialsReady(1_000);
    assert.equal(JSON.parse(await call()).keys.state, 'encrypted');
  } finally {
    await closeWebServer(server);
    service.close();
  }
});

test('the contract describes what comes back', () => {
  const spec = JSON.parse(readFileSync(new URL('../server-assets/openapi.json', import.meta.url), 'utf8'));
  const { CredentialStatusList: list, KeysStatus: keys } = spec.components.schemas;
  assert.deepEqual(list.required, ['items', 'keys']);
  assert.deepEqual(keys.properties.state.enum, ['none', 'no-store', 'encrypted', 'unchecked', 'waiting', 'locked', 'missing', 'plain', 'moving', 'going-back', 'unreadable']);
  assert.equal(list.properties.items.maxItems, 11);
});

/** The way a computer with no store behaves: Linux with no session bus, say. */
function noStore() {
  const store = standIn();
  store.get = async () => { throw new KeyStoreUnavailable('no-store'); };
  store.set = async () => { throw new KeyStoreUnavailable('no-store'); };
  return store;
}
const here = { thisComputer: true };

test('the choice of plain files only appears once saving here has failed for want of a store, and only if there still is none', async () => {
  const { root, folder } = library();
  const keyStore = noStore();
  const store = new CredentialStore(root, { keyStore });
  assert.equal(store.keysStatus().state, 'none');
  await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered, 'nothing has failed yet');
  assert.equal(store.mode(), 'new');

  await assert.rejects(store.prepare(undefined, here), /Settings under Saved keys/);
  assert.deepEqual(store.keysStatus(), { state: 'no-store', store: 'keychain', paused: [] });
  // Another process has nothing to go on, because nothing about this is in the folder.
  assert.equal(new CredentialStore(root, { keyStore }).keysStatus().state, 'none');
  assert.ok(!readFileSync(join(folder, 'storage.json'), 'utf8').includes('no-store'));

  await store.usePrivateFilesAfterFailure();
  assert.equal(store.mode(), 'private-file');
  assert.equal(store.keysStatus().state, 'plain');
  store.set('youtube.apiKey', value);
  assert.equal(store.status('youtube.apiKey').storage, 'private-file');
});

test('a failed save from elsewhere, or by a program with nobody here, never makes the offer', async () => {
  const { root } = library();
  const store = new CredentialStore(root, { keyStore: noStore() });
  await assert.rejects(store.prepare());
  assert.equal(store.keysStatus().state, 'none');
  await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered);
  assert.equal(store.mode(), 'new');
});

test('a store that works again keeps a library encrypted, whatever was offered', async () => {
  const { root } = library();
  const keyStore = noStore();
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.prepare(undefined, here));
  assert.equal(store.keysStatus().state, 'no-store');

  const working = standIn();
  keyStore.get = working.get;
  keyStore.set = working.set;
  await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered && /working now/.test(error.message));
  assert.equal(store.mode(), 'os-store');
  store.set('youtube.apiKey', value);
  assert.equal(store.status('youtube.apiKey').storage, 'os-store');
  assert.throws(() => store.usePrivateFiles(), /stays that way/);
});

test('a locked store on a new library says locked, makes no offer, and works once it opens', async () => {
  const { root } = library();
  const keyStore = standIn();
  keyStore.answer = 'locked';
  keyStore.set = async () => { throw new KeyStoreUnavailable(); };
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.prepare(undefined, here), error => /Unlock it/.test(error.message) && !/private-files|unencrypted/.test(error.message));
  assert.deepEqual(store.keysStatus(), { state: 'locked', store: 'keychain', paused: [] });
  await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered);
  assert.equal(store.mode(), 'new');

  // It doesn't ask again sooner than the last refusal allows.
  const asks = keyStore.asks;
  store.lookAgain();
  await store.unlocking;
  assert.equal(keyStore.asks, asks);

  // Once it opens, looking again clears it, and the next save works.
  const working = standIn();
  keyStore.answer = 'yes';
  keyStore.set = working.set;
  keyStore.get = working.get;
  store.nextUnlock = 0;
  store.lookAgain();
  await store.unlocking;
  assert.equal(store.keysStatus().state, 'none');
  await store.prepare(undefined, here);
  store.set('youtube.apiKey', value);
  assert.equal(store.status('youtube.apiKey').storage, 'os-store');
});

test('an addon that will not load makes no offer, and neither does anything the store says it can\'t explain', async () => {
  for (const failure of [new KeyStoreUnavailable('not-loaded'), new Error('The store gave back a different value.')]) {
    const { root } = library();
    const keyStore = standIn();
    keyStore.get = async () => { throw failure; };
    const store = new CredentialStore(root, { keyStore });
    await assert.rejects(store.prepare(undefined, here), error => !/private-files|unencrypted/.test(error.message));
    assert.notEqual(store.keysStatus().state, 'no-store');
    await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered);
    assert.equal(store.mode(), 'new');
  }
});

test('it is never offered for a library with encrypted keys, locked or not', async () => {
  const { root, keyStore } = await encrypted();
  for (const answer of ['locked', 'missing']) {
    keyStore.answer = answer;
    const store = new CredentialStore(root, { keyStore });
    await store.prepare(undefined, here).catch(() => {});
    assert.notEqual(store.keysStatus().state, 'no-store', answer);
    await assert.rejects(store.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered, answer);
    assert.equal(store.mode(), 'os-store', answer);
  }
});

test('a store that is only slow is not a reason to stop encrypting', async () => {
  const { root } = library();
  const keyStore = noStore();
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.prepare(undefined, here));
  let answer;
  keyStore.get = () => new Promise((_, refuse) => { answer = refuse; });
  await assert.rejects(store.usePrivateFilesAfterFailure(50), error => !(error instanceof PlainFilesNotOffered));
  assert.equal(store.mode(), 'new');
  // Nothing is left waiting for it, and nobody here asked this time, so the answer doesn't offer anything by itself.
  answer(new KeyStoreUnavailable('no-store'));
  await assert.rejects(store.creating);
  assert.equal(store.mode(), 'new');
  assert.equal(store.keysStatus().state, 'none');
});

test('what another process chose while this waited is reported truthfully', async () => {
  // It chose plain files while this waited for the lock, which is what was asked for, and not "keys will be encrypted".
  const plain = library();
  const keyStore = noStore();
  const store = new CredentialStore(plain.root, { keyStore });
  await assert.rejects(store.prepare(undefined, here));
  const other = new CredentialStore(plain.root, { keyStore });
  let outcome;
  await other.lock('storage', async () => {
    outcome = store.usePrivateFilesAfterFailure(10_000);
    await new Promise(done => setTimeout(done, 100));
    other.usePrivateFiles();
  }, 5_000, 'busy');
  await outcome;
  assert.equal(store.mode(), 'private-file');

  // It encrypted, which is a refusal of the offer, and not a server error.
  const sealed = library();
  const failing = noStore();
  const waiting = new CredentialStore(sealed.root, { keyStore: failing });
  await assert.rejects(waiting.prepare(undefined, here));
  const before = failing.get;
  failing.get = async name => {
    new CredentialStore(sealed.root, { keyStore: failing }).writeLibrary(name.replace('library-', ''), 'os-store');
    failing.get = before;
    return before(name);
  };
  await assert.rejects(waiting.usePrivateFilesAfterFailure(), error => error instanceof PlainFilesNotOffered && /stays that way/.test(error.message));
  assert.equal(waiting.mode(), 'os-store');
});

test('only this computer can make or take the offer, with the token, and no model can reach it', async () => {
  const { root } = library();
  const keyStore = noStore();
  const service = new InternetService(root, [], { keyStore });
  const token = 'synthetic-agent-token-1234567890abcdef';
  const server = createWebServer(service, { tailscaleOrigin: 'https://library.example-tailnet.ts.net:8444', agent: { token, service: { setHostStatus() {}, stop() {} } } });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const choose = (headers = {}, body = { confirm: true }) => fetch(`http://127.0.0.1:${port}/api/v1/credentials/storage/private-files`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', 'X-Fn-Internet-Agent': token, ...headers } });
  const state = async () => (await (await fetch(`http://127.0.0.1:${port}/api/v1/credentials`)).json()).keys.state;
  const save = (headers = {}) => fetch(`http://127.0.0.1:${port}/api/v1/credentials/youtube.apiKey`, { method: 'PUT', body: JSON.stringify({ secret: value }), headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', ...headers } });
  try {
    assert.equal((await choose()).status, 409, 'nothing has failed yet');
    assert.equal(service.credentialMode(), 'new');

    // Another device can't get as far as failing a save, so nothing it does shows anything on this computer.
    const fromElsewhere = await save({ 'X-Forwarded-For': '100.64.0.2' });
    assert.equal(fromElsewhere.status, 401);
    assert.equal(await state(), 'none');
    assert.equal((await choose()).status, 409);

    const saved = await save();
    assert.equal(saved.status, 503);
    assert.match((await saved.json()).error, /Settings under Saved keys/);
    assert.equal(await state(), 'no-store');

    // With nowhere to keep keys, no device can have signed in, so nothing through Tailscale Serve gets as far as the route.
    assert.equal((await choose({ 'X-Forwarded-For': '100.64.0.2' })).status, 401, 'through Tailscale Serve');
    assert.equal((await choose({ 'Tailscale-User-Login': 'someone@example.com' })).status, 401, 'through Tailscale Serve');
    assert.equal((await choose({ 'X-Fn-Internet-Agent': 'not-the-token' })).status, 403);
    assert.equal((await choose({ 'X-Fn-Internet': '0' })).status, 403);
    assert.equal((await choose({}, {})).status, 400, 'it has to say so');
    assert.equal((await choose({}, { confirm: false })).status, 400, 'it has to say so');
    assert.equal(await state(), 'no-store');
    assert.equal(service.credentialMode(), 'new');

    const chosen = await choose();
    assert.equal(chosen.status, 200);
    assert.equal((await chosen.json()).keys.state, 'plain');
    assert.equal(service.credentialMode(), 'private-file');
    assert.equal((await choose()).status, 409, 'it is only offered once');
  } finally {
    await closeWebServer(server);
    service.close();
  }
  const offered = [...TOOLS.map(tool => tool.name), ...JSON.parse(readFileSync(new URL('./fixtures/mcp-tools.json', import.meta.url), 'utf8')).map(tool => tool.name)];
  assert.ok(offered.length > 10);
  for (const name of offered) assert.doesNotMatch(name, /private|plain|storage/);
});
