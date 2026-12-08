import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

// A list paged by offset skips or repeats when it changes in between. Paged by `after`, it holds still: what moved or
// arrived since doesn't push the rest along. Everything here is synthetic.

const TOKEN = 'a'.repeat(43);
const at = minute => new Date(Date.UTC(2026, 10, 14, 12, minute)).toISOString();

function fixture(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-pages-')));
  const service = new InternetService(dir, []);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  t.after(() => { try { service.close(); } catch { /* Closed. */ } rmSync(dir, { recursive: true, force: true }); });
  return { service, agent };
}

/** Every page of a list, read with `after`, calling `between` after the first page. */
function every(read, between = () => {}) {
  const seen = [];
  let after;
  for (let pages = 0; pages < 20; pages++) {
    const page = read(after);
    seen.push(...page.items);
    if (pages === 0) between();
    if (!page.nextAfter) return seen;
    assert.equal(page.nextOffset === null || after === undefined, true);
    after = page.nextAfter;
  }
  throw new Error('It never ended.');
}

test('chats paged by after: one that moves to the top is not repeated, and none is skipped', async t => {
  const { service, agent } = fixture(t);
  for (let n = 0; n < 7; n++) service.store.chatCreate({ id: `chat-${n}`, title: `Chat ${n}`, named: true, runtime: null, now: at(n) });
  const ids = every(after => agent.listChats({ limit: 3, ...(after ? { after } : {}) }), () => {
    // The newest is on the first page. Something else moves to the top, and a new chat arrives.
    service.store.messageAdd({ id: 'm', chatId: 'chat-1', role: 'user', text: 'Hello', scope: null, citations: [], tools: [], runtime: null, model: null, complete: true, readUntrusted: false, error: null, createdAt: at(30) });
    service.store.chatCreate({ id: 'chat-new', title: 'New', named: true, runtime: null, now: at(40) });
  }).map(chat => chat.id);
  assert.deepEqual(ids, ['chat-6', 'chat-5', 'chat-4', 'chat-3', 'chat-2', 'chat-0'], 'what moved above the pages read is left to a fresh read, and nothing repeats');
  assert.equal(new Set(ids).size, ids.length);
});

test('notes, the refresh log, and automation runs page by after too', async t => {
  const { service, agent } = fixture(t);
  for (let n = 0; n < 5; n++) service.store.noteAdd({ id: `note-${n}`, title: `Note ${n}`, body: 'Synthetic.', createdBy: 'person', createdAt: at(n), updatedAt: at(n) });
  const notes = every(after => service.noteList({ limit: 2, ...(after ? { after } : {}) }), () => {
    service.store.noteAdd({ id: 'note-late', title: 'Late', body: 'Synthetic.', createdBy: 'person', createdAt: at(50), updatedAt: at(50) });
  }).map(note => note.id);
  assert.deepEqual(notes, ['note-4', 'note-3', 'note-2', 'note-1', 'note-0']);
  assert.throws(() => service.noteList({ query: 'note', after: notes[0] }), /page by offset only|after/i);

  for (let n = 0; n < 5; n++) service.store.refreshRecord({ id: `run-${n}`, startedAt: at(n), finishedAt: at(n), startedBy: 'app', scope: 'all', ok: 1, failed: 0, inserted: 0, waited: {}, failures: [], unlisted: 0 }, []);
  const runs = every(after => service.refreshRuns({ limit: 2, ...(after ? { after } : {}) }), () => {
    service.store.refreshRecord({ id: 'run-late', startedAt: at(50), finishedAt: at(50), startedBy: 'app', scope: 'all', ok: 1, failed: 0, inserted: 0, waited: {}, failures: [], unlisted: 0 }, []);
  }).map(run => run.id);
  assert.deepEqual(runs, ['run-4', 'run-3', 'run-2', 'run-1', 'run-0']);

  for (let n = 0; n < 4; n++) service.store.chatCreate({ id: `auto-${n}`, title: 'Morning', named: true, runtime: null, now: at(n), automationId: 'automation-1' });
  const all = every(after => agent.automationRuns({ limit: 3, ...(after ? { after } : {}) })).map(run => run.chatId);
  assert.deepEqual(all, ['auto-3', 'auto-2', 'auto-1', 'auto-0']);
  assert.ok(CAPABILITIES.includes('pages.after'));
});

test('over HTTP, a page gives nextAfter, and a made-up after is refused, naming it', async t => {
  const { service, agent } = fixture(t);
  for (let n = 0; n < 3; n++) service.store.chatCreate({ id: `chat-${n}`, title: `Chat ${n}`, named: true, runtime: null, now: at(n) });
  const server = createWebServer(service, { agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const get = path => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, headers: { 'x-fn-internet-agent': TOKEN } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end();
  });
  const first = await get('/api/v1/agent/chats?limit=2');
  assert.equal(first.status, 200);
  assert.equal(typeof first.json.nextAfter, 'string');
  const second = await get(`/api/v1/agent/chats?limit=2&after=${first.json.nextAfter}`);
  assert.deepEqual(second.json.items.map(chat => chat.id), ['chat-0']);
  assert.equal(second.json.nextAfter, null);
  assert.equal(second.json.nextOffset, null);
  for (const path of ['/api/v1/agent/chats?after=nope', '/api/v1/notes?after=nope', '/api/v1/refreshes?after=nope', '/api/v1/agent/automations/runs?after=nope', '/api/v1/podcasts/transcripts/search?query=heat&after=nope']) {
    const refused = await get(path);
    assert.equal(refused.status, 400, path);
    assert.equal(refused.json.field, 'after', path);
  }
  // A list that doesn't take it still refuses it as unknown.
  assert.equal((await get('/api/v1/agent/proposals?after=x')).json.code, 'unknown_parameter');
});
