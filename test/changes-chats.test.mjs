import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// Chats and notes are in the change sequence, so a phone keeps up with them as it does with items. Chats are the agent's
// record, so only a caller that may use the agent gets them. Everything here is synthetic.

function fixture(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-changes-chats-')));
  const clock = { now: Date.parse('2026-11-14T12:00:00.000Z') };
  const connector = { id: 'fixture', name: 'Fixture', description: 'Test data only', configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  t.after(() => { try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true }); });
  const chat = title => service.store.chatCreate({ id: `chat-${title}`, title, named: true, runtime: null, now: new Date(clock.now).toISOString() });
  return { service, dir, clock, chat };
}

/** Every change after `cursor`, a page at a time. */
function caughtUp(service, cursor, options, limit = 200) {
  const all = { chats: [], notes: [], gone: [], hasChats: false };
  for (;;) {
    const page = service.changes({ since: cursor, limit }, options);
    assert.equal(page.reset, false);
    if (page.chats) { all.hasChats = true; all.chats.push(...page.chats); }
    all.notes.push(...page.notes);
    all.gone.push(...page.gone);
    cursor = page.cursor;
    if (!page.more) return { ...all, cursor };
  }
}

test('a chat and a note come as changes, once each, and again when they change', async t => {
  const { service, chat, clock } = fixture(t);
  const start = service.changes().cursor;
  const first = chat('Morning');
  const note = service.noteSave({ title: 'Reading list', body: 'Synthetic.' }, 'person');
  const seen = caughtUp(service, start, { chats: true });
  assert.deepEqual(seen.chats.map(entry => entry.id), [first.id]);
  assert.deepEqual(seen.notes.map(entry => entry.id), [note.id]);
  assert.equal(seen.chats[0].title, 'Morning');
  assert.equal(caughtUp(service, seen.cursor, { chats: true }).chats.length, 0, 'nothing twice');

  service.store.chatUpdate(first.id, { title: 'Evening' });
  clock.now += 1000;
  service.noteSave({ id: note.id, title: 'Reading list', body: 'Changed.' }, 'person');
  const changed = caughtUp(service, seen.cursor, { chats: true });
  assert.deepEqual(changed.chats.map(entry => entry.title), ['Evening']);
  assert.deepEqual(changed.notes.map(entry => entry.body), ['Changed.']);

  // A new message moves the chat, so a phone knows to read it again.
  service.store.messageAdd({ id: 'message-1', chatId: first.id, role: 'user', text: 'What is new?', scope: null, citations: [], tools: [], runtime: null, model: null, complete: true, readUntrusted: false, error: null, createdAt: new Date(clock.now + 1000).toISOString() });
  const messaged = caughtUp(service, changed.cursor, { chats: true });
  assert.deepEqual(messaged.chats.map(entry => [entry.id, entry.messageCount]), [[first.id, 1]]);

  service.store.chatDelete(first.id, new Date(clock.now).toISOString());
  service.noteDelete(note.id);
  const gone = caughtUp(service, messaged.cursor, { chats: true });
  assert.deepEqual(gone.gone.map(entry => `${entry.kind} ${entry.id}`).sort(), [`chat ${first.id}`, `note ${note.id}`]);
});

test('without the agent, no chats come, nor their removal, and the cursor still moves past them', async t => {
  const { service, chat } = fixture(t);
  const start = service.changes().cursor;
  const first = chat('Private');
  service.store.chatDelete(first.id, '2026-11-14T12:00:00.000Z');
  const page = service.changes({ since: start });
  assert.equal('chats' in page, false);
  assert.deepEqual(page.gone, []);
  assert.notEqual(page.cursor, start, 'it moves past what this caller doesn\'t get');
  assert.deepEqual(service.changes({ since: page.cursor }).gone, []);
  // Notes are the library's, so they come either way.
  service.noteSave({ title: 'Shared', body: 'Synthetic.' }, 'person');
  assert.equal(service.changes({ since: page.cursor }).notes.length, 1);
});

test('over HTTP, chats come only to a device allowed the agent', async t => {
  const { service, chat } = fixture(t);
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  const get = (path, headers) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, headers: { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end();
  });
  const reader = await otherDevice(service, ['library.read']);
  const agent = await otherDevice(service, ['library.read', 'agent']);
  const start = (await get('/api/v1/changes', reader)).json.cursor;
  chat('Morning');
  service.noteSave({ title: 'Note', body: 'Synthetic.' }, 'person');
  const read = await get(`/api/v1/changes?since=${encodeURIComponent(start)}`, reader);
  assert.equal(read.status, 200);
  assert.equal('chats' in read.json, false);
  assert.equal(read.json.notes.length, 1);
  const withAgent = await get(`/api/v1/changes?since=${encodeURIComponent(start)}`, agent);
  assert.equal(withAgent.json.chats.length, 1);
  assert.ok(CAPABILITIES.includes('changes.chats'));
});

test('a library from before has its chats and notes numbered, and its removals kept', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-changes-chats-upgrade-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.exec(readFileSync(new URL('./fixtures/schema-28.sql', import.meta.url), 'utf8'));
  db.exec("INSERT INTO library_changes(id, seq, horizon) VALUES (1, 0, 0)");
  db.exec("INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at) VALUES ('s', 'fixture', 'A Website', '{\"url\":\"https://example.com/feed\"}', 1, 1, '2026-10-01T00:00:00.000Z')");
  db.exec("DELETE FROM sources WHERE id = 's'");
  db.exec("INSERT INTO agent_chats(id, title, created_at, updated_at) VALUES ('old-chat', 'Kept', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')");
  db.exec("INSERT INTO notes(id, title, body, created_by, created_at, updated_at) VALUES ('old-note', 'Kept', 'Synthetic.', 'person', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')");
  db.close();
  const service = new InternetService(dir, []);
  try {
    const from = `c1.${service.store.libraryId()}.0`;
    const all = caughtUp(service, from, { chats: true });
    assert.deepEqual(all.chats.map(entry => entry.id), ['old-chat']);
    assert.deepEqual(all.notes.map(entry => entry.id), ['old-note']);
    assert.deepEqual(all.gone, [{ kind: 'source', id: 's' }], 'a removal from before is still there');
    // And a removal from now on can be a chat.
    service.store.chatDelete('old-chat', '2026-11-14T12:00:00.000Z');
    assert.deepEqual(caughtUp(service, all.cursor, { chats: true }).gone, [{ kind: 'chat', id: 'old-chat' }]);
  } finally {
    service.close();
  }
});
