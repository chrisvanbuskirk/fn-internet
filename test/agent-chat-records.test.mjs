import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { restoreBackup, writeChatExport } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { otherDevice } from './fixtures/other-device.mjs';
import { SCHEMA_VERSION } from '../dist/core/schema.js';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));
const mcpPath = fileURLToPath(new URL('../dist/adapters/mcp.js', import.meta.url));
const TOKEN = 'synthetic-agent-token-for-tests-only-000000';
const unix = process.platform !== 'win32';

const connector = {
  id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}),
  sync: async () => ({ items: [{ externalId: '1', url: 'https://example.com/lamps', title: 'Gas lamps', summary: 'A synthetic story.', kind: 'article' }] }),
};

// Closed before the folder goes, because Windows cannot delete a folder with an open database.
function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-records-')));
  const open = [];
  const first = [];
  // A helper program holding the database would stop the folder going on Windows, and then never be closed.
  t.after(async () => {
    for (const close of first) await close();
    for (const service of open) { try { service.close(); } catch { /* It was closed by the test. */ } }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const library = (at = dir) => { const service = new InternetService(at, [connector]); open.push(service); return service; };
  return { dir, library, closeFirst: close => first.push(close) };
}

async function seeded(t) {
  const box = folder(t);
  const service = box.library();
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: {} });
  await service.sync(source.id);
  return { ...box, service, item: service.itemList().items[0] };
}

async function play(agent, input) {
  const run = await agent.begin(input);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return events;
}

const started = events => events.find(event => event.type === 'started');
const save = item => ({ call: { name: 'items_update', args: { id: item.id, saved: true } } });

test('search finds messages, what they cite, proposals, and names people chose', async t => {
  const { service, item } = await seeded(t);
  const runtime = new ScriptedRuntime([
    [save(item), { say: `Streetlights were running on coal by 1820. See item:${item.id}.` }],
    [{ say: 'Nothing about whales here.' }],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const { chatId } = started(await play(agent, { question: 'How were cities lit?' }));
  const whales = agent.createChat({ title: 'Whale reading' });
  await play(agent, { question: 'Anything on oceans?', chatId: whales.id });
  const find = (query, extra = {}) => agent.searchChats({ query, ...extra });
  const kinds = page => page.items.map(hit => hit.kind).sort();

  const [hit] = find('streetlights').items;
  assert.equal(hit.kind, 'message');
  assert.equal(hit.chatId, chatId);
  assert.equal(hit.chatTitle, 'How were cities lit?');
  assert.equal(hit.role, 'assistant');
  assert.equal(hit.messageId, agent.readChat(chatId).messages.items[1].id);
  assert.deepEqual(hit.highlights.map(([from, to]) => hit.snippet.slice(from, to)), ['Streetlights']);

  assert.equal(find('run').total, 1, 'a word matches its other forms');
  assert.equal(find('streetl').total, 1, 'the last word matches by its start');
  assert.equal(find('"running on coal"').total, 1, 'quotes make a phrase');
  assert.equal(find('"coal on running"').total, 0);
  assert.equal(find('coal whales').total, 0, 'every word has to be there');
  assert.deepEqual(kinds(find('lamps')), ['message', 'proposal'], 'the title of what it cited counts, and so does the proposal');
  assert.equal(find('lamps', { kind: 'proposal' }).items[0].proposalId, agent.listProposals().items[0].id);
  assert.equal(find('lamps', { kind: 'proposal' }).items[0].messageId, hit.messageId);
  assert.deepEqual(kinds(find('whale')), ['message', 'title']);
  assert.equal(find('cities').total, 1, 'a title taken from the question is not a second match');

  assert.equal(find('oceans', { role: 'user' }).total, 1);
  assert.equal(find('oceans', { role: 'assistant' }).total, 0);
  assert.equal(find('whale', { chatId }).total, 0);
  assert.equal(find('whale', { since: '2999-01-01' }).total, 0);
  assert.equal(find('whale', { until: '2000-01-01' }).total, 0);
  assert.ok(find('whale', { since: '2000-01-01', until: '2999-01-01', sort: 'newest' }).total > 0);
  assert.throws(() => find('whale', { since: 'yesterday' }));
  assert.equal(find('whale', { limit: 1 }).nextOffset, 1);
  assert.equal(find('whale', { limit: 1, offset: 1 }).nextOffset, null);

  for (const hostile of ['AND', 'NEAR(', 'a:b', 'text:secret', '-x', 'foo" OR "bar', "'; DROP TABLE agent_messages; --", '^start', 'a*', '{a b}']) {
    assert.equal(typeof find(hostile).total, 'number', hostile);
  }
  for (const empty of ['"', '***', '( )']) assert.throws(() => find(empty), error => error.status === 400, empty);
  assert.equal(agent.listChats().total, 2);
});

test('search also finds pieces of words and text the index cannot split', async t => {
  const { service } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ say: '街灯の歴史を調べました。 100% done, a_b too.' }]])] });
  await play(agent, { question: 'Streetlights please' });
  const [piece] = agent.searchChats({ query: 'treetligh' }).items;
  assert.equal(piece.role, 'user');
  assert.deepEqual(piece.highlights.map(([from, to]) => piece.snippet.slice(from, to).toLowerCase()), ['treetligh']);
  assert.equal(agent.searchChats({ query: '灯の歴' }).total, 1);
  assert.equal(agent.searchChats({ query: '灯の歴', role: 'user' }).total, 0, 'filters still apply');
  assert.equal(agent.searchChats({ query: '0%' }).total, 1);
  assert.equal(agent.searchChats({ query: 'x%d' }).total, 0, 'a percent sign is only a percent sign');
  assert.equal(agent.searchChats({ query: 'a_b' }).total, 1);
  assert.equal(agent.searchChats({ query: 'axb' }).total, 0, 'so is an underscore');
});

test('the search index follows renaming, archiving, deleting, and a restart', async t => {
  const { service, library, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: 'Lanterns.' }], [{ say: 'Back again.' }]])] });
  const { id } = agent.createChat({ title: 'Whale reading' });
  await play(agent, { question: 'Tell me', chatId: id });
  assert.equal(agent.readChat(id).chat.messageCount, 2);

  const renamed = agent.updateChat(id, { title: 'Ocean notes' });
  assert.equal(renamed.title, 'Ocean notes');
  assert.equal(agent.searchChats({ query: 'whale' }).total, 0);
  assert.equal(agent.searchChats({ query: 'ocean', kind: 'title' }).total, 1);
  assert.throws(() => agent.updateChat(id, {}));
  assert.throws(() => agent.updateChat('nope', { archived: true }), error => error.status === 404);

  const unnamed = agent.createChat();
  assert.equal(agent.searchChats({ query: 'new chat' }).total, 0, 'the placeholder is not worth finding');
  const named = agent.updateChat(unnamed.id, { title: 'Now it has a name' });
  assert.equal(named.named, true);
  assert.equal(agent.searchChats({ query: 'name', kind: 'title' }).total, 1);
  agent.deleteChat(unnamed.id);

  const before = agent.readChat(id).chat.updatedAt;
  assert.equal(agent.updateChat(id, { archived: true }).updatedAt, before, 'filing a chat does not move it up the list');
  assert.equal(agent.listChats().total, 0);
  assert.deepEqual(agent.listChats({ archived: true }).items.map(chat => chat.id), [id]);
  assert.equal(agent.searchChats({ query: 'lanterns' }).items[0].archived, true, 'archived chats are still found');
  assert.equal(agent.searchChats({ query: 'lanterns', archived: false }).total, 0);
  assert.equal(agent.searchChats({ query: 'lanterns', archived: true }).total, 1);
  await play(agent, { question: 'One more', chatId: id });
  assert.equal(agent.listChats().total, 1, 'sending a message brings it back');
  assert.equal(agent.readChat(id).chat.archived, false);

  service.close();
  const reopened = new Agent(library(), { runtimes: [] });
  assert.equal(reopened.searchChats({ query: 'lanterns' }).total, 1);
  reopened.deleteChat(id);
  for (const query of ['lanterns', 'ocean', 'lamps', 'again']) assert.equal(reopened.searchChats({ query }).total, 0, query);
});

test('an answer is stored as it is written, and a crash leaves it marked as stopped', async t => {
  const { service, library, item } = await seeded(t);
  let now = Date.parse('2026-11-02T12:00:00Z');
  const clock = () => now;
  const writing = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'item_read', args: { id: item.id } } }, { say: 'Half an answer about lanterns' }, { hang: true }]])], deadlineMs: 60_000, now: clock });
  const run = await writing.begin({ question: 'Tell me a long story' });
  const events = run(new AbortController().signal);
  t.after(() => events.return());
  let chatId;
  for (;;) {
    const { value } = await events.next();
    if (value.type === 'started') chatId = value.chatId;
    if (value.type === 'text') break;
  }

  const elsewhere = new Agent(library(), { runtimes: [], now: clock });
  // Saved on a timer, so it can take a moment to show up.
  for (let wait = 0; wait < 100 && !elsewhere.readChat(chatId).messages.items[1].text; wait += 1) await new Promise(resolve => setTimeout(resolve, 50));
  const [question, answer] = elsewhere.readChat(chatId).messages.items;
  assert.equal(question.text, 'Tell me a long story');
  assert.equal(answer.text, 'Half an answer about lanterns');
  assert.equal(answer.complete, false, 'another window can see it is still being written');
  assert.equal(answer.error, null);
  assert.equal(answer.runtime, 'scripted');
  assert.deepEqual(answer.tools, [{ name: 'item_read', status: 'ok' }]);
  assert.equal(elsewhere.searchChats({ query: 'lanterns' }).total, 1);

  // The process writing it never finished, so its claim runs out after the deadline would have.
  now += 60_000 + 30_000;
  const [, after] = elsewhere.readChat(chatId).messages.items;
  assert.equal(after.text, 'Half an answer about lanterns');
  assert.equal(after.complete, true);
  assert.equal(after.error, 'Stopped before finishing.');
});

test('a message keeps which tools it used and what it cited, as they read then', async t => {
  const { service, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'item_read', args: { id: item.id } } }, save(item), { call: { name: 'nope', args: {} } }, { say: `See item:${item.id}.` }]])] });
  const { chatId } = started(await play(agent, { question: 'Read it' }));
  const [, answer] = agent.readChat(chatId).messages.items;
  assert.deepEqual(answer.tools.map(tool => tool.status), ['ok', 'pending', 'refused']);
  assert.deepEqual(answer.citations, [{ id: item.id, title: 'Gas lamps', sourceName: 'Feed', url: 'https://example.com/lamps', available: true }]);
  assert.equal(answer.complete, true);

  // Items can stop being shared, or go, and the record of what was cited stays.
  const stricter = new Agent(service, { runtimes: [], readable: [] });
  assert.deepEqual(stricter.readChat(chatId).messages.items[1].citations, [{ id: item.id, title: 'Gas lamps', sourceName: 'Feed', url: 'https://example.com/lamps', available: false }]);
});

test('chats move between libraries whole, and nothing imported can run', async t => {
  const { service, item, dir, library } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: `Proposed item:${item.id}.` }], [{ say: 'Second answer.' }]])] });
  const { chatId } = started(await play(agent, { question: 'Save it' }));
  agent.updateChat(chatId, { title: 'Kept name', archived: true });
  const lines = [...agent.exportChats()];
  assert.equal(lines[0].format, 'fn-internet-chats');
  assert.equal(lines[0].version, 1);
  assert.equal(lines.length, 2);
  const text = JSON.stringify(lines);
  assert.ok(!text.includes('"saved"') && !text.includes('"input"') && !text.includes('"tool"'), 'it records a proposal without what it would run');
  assert.throws(() => agent.exportChats({ chatId: 'nope' }), error => error.status === 404);
  assert.equal([...agent.exportChats({ chatId })].length, 2);

  const otherDir = join(dir, 'other');
  const other = library(otherDir);
  const importer = new Agent(other, { runtimes: [] });
  const raw = lines.map(line => JSON.stringify(line));
  assert.deepEqual(await importer.importChats(raw), { imported: 1, skipped: 0, messages: 2, proposals: 1, failed: [] });
  const original = agent.readChat(chatId);
  const moved = importer.readChat(chatId);
  assert.equal(moved.chat.title, 'Kept name');
  assert.equal(moved.chat.named, true);
  assert.equal(moved.chat.archived, true);
  assert.equal(moved.chat.createdAt, original.chat.createdAt);
  assert.equal(moved.chat.updatedAt, original.chat.updatedAt);
  assert.deepEqual(moved.messages.items.map(({ id, seq, role, text: body, tools }) => ({ id, seq, role, body, tools })), original.messages.items.map(({ id, seq, role, text: body, tools }) => ({ id, seq, role, body, tools })));
  assert.equal(moved.messages.items[1].citations[0].title, 'Gas lamps');
  assert.equal(moved.messages.items[1].citations[0].available, false, 'that library has no such item');
  assert.equal(importer.searchChats({ query: 'lamps', kind: 'message' }).total, 1);
  assert.equal(importer.searchChats({ query: 'kept', kind: 'title' }).total, 1);

  const [proposal] = moved.messages.items[1].proposals;
  assert.equal(proposal.status, 'expired', 'an undecided proposal does not come back to life');
  assert.equal((await importer.decide(proposal.id, { digest: proposal.digest, decision: 'apply' })).status, 'unavailable');
  assert.equal(agent.readProposal(proposal.id).status, 'open', 'the original is untouched');

  assert.deepEqual(await importer.importChats(raw), { imported: 0, skipped: 1, messages: 0, proposals: 0, failed: [] }, 'importing twice changes nothing');
  assert.equal(importer.readChat(chatId).messages.total, 2);

  // A file is untrusted, whatever it claims about itself.
  const record = lines[1];
  const header = raw[0];
  const forged = { ...record, chat: { ...record.chat, id: 'forged-open' }, messages: record.messages.map(message => ({ ...message, id: `forged-${message.id}`, complete: false, error: null })), proposals: record.proposals.map(entry => ({ ...entry, id: 'forged-proposal', status: 'open', expiresAt: '2999-01-01T00:00:00.000Z' })) };
  assert.equal((await importer.importChats([header, JSON.stringify(forged)])).imported, 1);
  const stored = importer.readChat('forged-open').messages.items;
  assert.equal(stored[0].complete, true);
  assert.equal(stored[1].error, 'Stopped before finishing.');
  assert.equal(importer.readProposal('forged-proposal').status, 'expired');
  assert.equal((await importer.decide('forged-proposal', { digest: forged.proposals[0].digest, decision: 'apply' })).status, 'unavailable');

  const withAction = { ...record, chat: { ...record.chat, id: 'has-action' }, messages: [], proposals: [{ ...record.proposals[0], id: 'has-action-proposal', tool: 'items_update', input: { id: item.id, saved: true } }] };
  const reserved = { ...record, chat: { ...record.chat, id: 'search' }, messages: [], proposals: [] };
  const clashing = { ...record, chat: { ...record.chat, id: 'clashing' } };
  const fine = { chat: { ...record.chat, id: 'fine' }, messages: [], proposals: [] };
  const result = await importer.importChats([header, '', 'not json', JSON.stringify(withAction), JSON.stringify(reserved), JSON.stringify(clashing), JSON.stringify(fine)]);
  assert.equal(result.imported, 1, 'one bad chat does not stop the others');
  assert.deepEqual(result.failed.map(entry => entry.line), [3, 4, 5, 6]);
  assert.throws(() => importer.readChat('clashing'), error => error.status === 404, 'a chat comes in whole or not at all');
  assert.ok(!JSON.stringify(result).includes(item.id), 'a report does not repeat the file');

  await assert.rejects(importer.importChats(['{"hello":"world"}']), error => error.status === 400);
  await assert.rejects(importer.importChats([]), error => error.status === 400);
  await assert.rejects(importer.importChats([JSON.stringify({ format: 'fn-internet-chats', version: 2, exportedAt: 'x' })]), error => /newer version/.test(error.message));
});

test('an export file is private and never replaces anything', async t => {
  const { service, dir } = await seeded(t);
  const agent = new Agent(service, { runtimes: [] });
  agent.createChat({ title: 'One' });
  const written = writeChatExport(agent.exportChats(), dir, new Date('2026-11-02T12:00:00.123Z'));
  assert.equal(written.name, 'fn-internet-chats-20261102-120000-123.ndjson');
  assert.equal(written.chats, 1);
  assert.equal(written.path, join(dir, 'backups', written.name));
  if (unix) assert.equal(statSync(written.path).mode & 0o777, 0o600);
  assert.equal(readFileSync(written.path, 'utf8').trim().split('\n').length, 2);
  const out = join(dir, 'kept.ndjson');
  writeFileSync(out, 'already here');
  assert.throws(() => writeChatExport(agent.exportChats(), dir, new Date(), out), /never replaces/);
  assert.equal(readFileSync(out, 'utf8'), 'already here');
  assert.deepEqual(service.backupList().items.map(entry => [entry.kind, entry.name]), [['chats', written.name]]);
});

test('a backup is a private, checked copy of everything, and restores into a new folder', async t => {
  const { service, dir, library, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: 'Lanterns.' }]])] });
  service.publishAgentToken(TOKEN);
  const { chatId } = started(await play(agent, { question: 'Tell me' }));

  // Taken with writers active. Whatever had been written to the log by then is in the copy.
  const pending = service.backupCreate();
  agent.createChat({ title: 'Started during the backup' });
  const made = await pending;
  assert.equal(made.kind, 'library');
  assert.match(made.name, /^fn-internet-\d{8}-\d{6}-\d{3}\.sqlite$/);
  assert.equal(made.path, join(dir, 'backups', made.name));
  assert.ok(made.bytes > 0);
  assert.equal(made.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual({ ...made.counts, chats: 0 }, { sources: 1, items: 1, chats: 0, messages: 2, proposals: 1, notes: 0, texts: 0 });
  assert.ok(made.counts.chats >= 1);
  assert.deepEqual(readdirSync(join(dir, 'backups')), [made.name], 'one self-contained file, with nothing left behind');
  if (unix) {
    assert.equal(statSync(made.path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'backups')).mode & 0o777, 0o700);
  }
  assert.ok(!readFileSync(made.path).includes(TOKEN), 'credentials stay out of it');
  assert.deepEqual(service.backupList().items.map(entry => entry.name), [made.name]);

  agent.createChat({ title: 'After the backup' });
  const restored = restoreBackup(made.path, join(dir, 'new', 'restored'));
  assert.equal(restored.counts.messages, 2);
  if (unix) assert.equal(statSync(restored.dataDir).mode & 0o777, 0o700);
  const copy = new Agent(library(restored.dataDir), { runtimes: [] });
  assert.equal(copy.readChat(chatId).messages.items[1].text, 'Lanterns.');
  assert.equal(copy.listChats().items.some(chat => chat.title === 'After the backup'), false);
  assert.equal(copy.searchChats({ query: 'lanterns' }).total, 1, 'search works in the copy');
  assert.ok(agent.listChats().items.some(chat => chat.title === 'After the backup'), 'the original carries on');

  assert.throws(() => restoreBackup(made.path, restored.dataDir), /new folder/);
  assert.throws(() => restoreBackup(join(dir, 'nothing.sqlite'), join(dir, 'never')), /does not exist/);
  assert.equal(existsSync(join(dir, 'never')), false);

  const text = join(dir, 'not-a-library.sqlite');
  writeFileSync(text, 'just some text, long enough to be read as a file header'.repeat(40));
  assert.throws(() => restoreBackup(text, join(dir, 'from-text')), /not a usable/);
  assert.equal(existsSync(join(dir, 'from-text')), false, 'a failed restore leaves nothing');

  const damaged = join(dir, 'damaged.sqlite');
  copyFileSync(made.path, damaged);
  truncateSync(damaged, Math.floor(made.bytes / 2));
  assert.throws(() => restoreBackup(damaged, join(dir, 'from-damaged')), /not a usable|damaged/);
  assert.equal(existsSync(join(dir, 'from-damaged')), false);

  const other = join(dir, 'other-database.sqlite');
  const unrelated = new DatabaseSync(other);
  unrelated.exec('CREATE TABLE notes(id INTEGER)');
  unrelated.close();
  assert.throws(() => restoreBackup(other, join(dir, 'from-other')), /not an fn internet library/);

  const newer = join(dir, 'newer.sqlite');
  copyFileSync(made.path, newer);
  const future = new DatabaseSync(newer);
  future.exec('PRAGMA user_version = 99');
  future.close();
  assert.throws(() => restoreBackup(newer, join(dir, 'from-newer')), /newer version/);

  const out = join(dir, 'chosen.sqlite');
  assert.equal((await service.backupCreate(out)).path, out);
  await assert.rejects(service.backupCreate(out), /never replaces/);
  await assert.rejects(service.backupCreate(join(dir, 'no-such-folder', 'copy.sqlite')));
  assert.ok(!readdirSync(dir).some(name => name.endsWith('.partial')), 'a failed copy leaves nothing');
  assert.equal(service.backupList().items.length, 1, 'copies put elsewhere are the person\'s to track');
});

test('the agent can only propose backups and exports, and deleting stays with the person', async t => {
  const { service } = await seeded(t);
  const runtime = new ScriptedRuntime([[{ call: { name: 'library_backup', args: {} } }, { call: { name: 'chat_export', args: {} } }, { call: { name: 'chat_delete', args: { id: 'x' } } }, { call: { name: 'chat_import', args: {} } }]]);
  await play(new Agent(service, { runtimes: [runtime] }), { question: 'Hello' });
  assert.deepEqual(runtime.results.map(result => result.status), ['pending', 'pending', 'refused', 'refused']);
  assert.deepEqual(service.backupList().items, [], 'nothing is written before a click');
});

test('the API searches, files, exports, imports, and backs up, for a caller on this computer with the token', async t => {
  const { service, item, dir } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: 'Lanterns.' }]])] });
  const instance = createWebServer(service, { agent: { service: agent, token: TOKEN } });
  // A device the owner signed in, with every scope, so what refuses it below is the route's own rule.
  const otherComputer = await otherDevice(service);
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(instance));
  const { port } = instance.address();
  const call = (path, { method = 'GET', body, raw, token = TOKEN, marker = true, type, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: {
      ...(token ? { 'x-fn-internet-agent': token } : {}), ...(marker ? { 'x-fn-internet': '1' } : {}),
      ...(body === undefined && !type ? {} : { 'content-type': type ?? 'application/json' }), ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        resolve({ status: response.statusCode, type: response.headers['content-type'], text, json: () => JSON.parse(text) });
      });
    });
    request.on('error', reject);
    request.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });

  const { chatId } = started(await play(agent, { question: 'Tell me about lamps' }));
  const search = (await call('/agent/chats/search?query=lanterns&role=assistant&sort=newest&limit=5')).json();
  assert.equal(search.total, 1);
  assert.equal(search.items[0].chatId, chatId);
  assert.equal((await call('/agent/chats/search')).status, 400, 'it needs something to search for');
  assert.equal((await call('/agent/chats/search?query=%22')).status, 400);
  assert.equal((await call('/agent/chats/search?query=x&archived=maybe')).status, 400);
  assert.equal((await call('/agent/chats/search?query=x&bad=1')).status, 400);
  assert.equal((await call('/agent/chats/search?query=x', { method: 'POST', body: {} })).status, 405);

  const renamed = await call(`/agent/chats/${chatId}`, { method: 'PATCH', body: { title: 'Lamp notes', archived: true } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json().archived, true);
  assert.equal((await call(`/agent/chats/${chatId}`, { method: 'PATCH', body: { title: 'x' }, marker: false })).status, 403);
  assert.equal((await call('/agent/chats/nope', { method: 'PATCH', body: { title: 'x' } })).status, 404);
  assert.equal((await call('/agent/chats')).json().total, 0);
  assert.equal((await call('/agent/chats?archived=true')).json().total, 1);

  const exported = await call('/agent/chats/export');
  assert.equal(exported.status, 200);
  assert.match(exported.type, /ndjson/);
  const lines = exported.text.trim().split('\n');
  assert.equal(JSON.parse(lines[0]).format, 'fn-internet-chats');
  assert.equal(JSON.parse(lines[1]).chat.id, chatId);
  assert.equal((await call(`/agent/chats/export?chat=${chatId}`)).text.trim().split('\n').length, 2);
  assert.equal((await call('/agent/chats/export?chat=nope')).status, 404);

  agent.deleteChat(chatId);
  const ndjson = 'application/x-ndjson';
  assert.equal((await call('/agent/chats/import', { method: 'POST', raw: exported.text, type: ndjson, marker: false })).status, 403);
  assert.equal((await call('/agent/chats/import', { method: 'POST', raw: exported.text, type: 'text/plain' })).status, 415);
  assert.equal((await call('/agent/chats/import', { method: 'POST', raw: '{"nope":1}\n', type: ndjson })).status, 400);
  const imported = await call('/agent/chats/import', { method: 'POST', raw: exported.text, type: ndjson });
  assert.equal(imported.status, 200);
  assert.equal(imported.json().imported, 1);
  assert.equal((await call(`/agent/chats/${chatId}`)).json().messages.total, 2);
  assert.equal((await call(`/agent/chats/${chatId}`)).json().messages.items[1].proposals[0].status, 'expired');

  const made = await call('/library/backups', { method: 'POST', body: {} });
  assert.equal(made.status, 201);
  assert.equal(made.json().counts.messages, 2);
  assert.ok(made.json().path.startsWith(join(dir, 'backups')));
  assert.equal((await call('/library/backups')).json().items.length, 1);
  assert.equal((await call('/library/backups', { method: 'POST', body: { out: join(dir, 'elsewhere.sqlite') } })).status, 400, 'a request cannot choose where a file goes');
  assert.equal(existsSync(join(dir, 'elsewhere.sqlite')), false);
  assert.equal((await call('/library/backups', { method: 'POST', body: {}, marker: false })).status, 403);

  // The window's Export writes where the agent's own export would, because only the CLI chooses a place.
  const saved = await call('/agent/chats/export', { method: 'POST', body: { chatId } });
  assert.equal(saved.status, 201);
  assert.equal(saved.json().kind, 'chats');
  assert.equal(saved.json().chats, 1);
  assert.equal(dirname(saved.json().path), join(dir, 'backups'));
  const savedLines = readFileSync(saved.json().path, 'utf8').trim().split('\n');
  assert.equal(savedLines.length, 2);
  assert.equal(JSON.parse(savedLines[1]).chat.id, chatId);
  assert.doesNotMatch(savedLines[1], /windowChange/);
  assert.equal((await call('/agent/chats/export', { method: 'POST', body: { chatId, out: join(dir, 'elsewhere.ndjson') } })).status, 400, 'a request cannot choose where a file goes');
  assert.equal(existsSync(join(dir, 'elsewhere.ndjson')), false);
  assert.equal((await call('/agent/chats/export', { method: 'POST', body: { chatId: 'nope' } })).status, 404);
  assert.equal((await call('/agent/chats/export?chat=x', { method: 'POST', body: {} })).status, 400);
  assert.equal((await call('/agent/chats/export', { method: 'POST', body: {}, marker: false })).status, 403);
  assert.equal((await call('/agent/chats/export', { method: 'POST', body: {}, token: null })).status, 403);
  assert.equal((await call('/agent/chats/export', { method: 'POST', body: {}, headers: { 'x-forwarded-for': '100.64.0.1', ...otherComputer } })).status, 403, 'not from the tailnet');

  for (const path of ['/library/backups', '/agent/chats/search?query=x', '/agent/chats/export']) {
    assert.equal((await call(path, { token: null })).status, 403, `${path} without the token`);
    assert.equal((await call(path, { token: 'wrong' })).status, 403, `${path} with the wrong token`);
    assert.equal((await call(path, { headers: { 'x-forwarded-for': '100.64.0.1' } })).status, 401, `${path} from the tailnet, with no device signed in`);
  }
  // A device that signed in may search its chats, and still can't take the library elsewhere.
  for (const path of ['/library/backups', '/agent/chats/export']) assert.equal((await call(path, { headers: { 'x-forwarded-for': '100.64.0.1', ...otherComputer } })).status, 403, `${path} from a signed-in device`);
  assert.equal((await call('/agent/chats/search?query=x', { headers: { 'x-forwarded-for': '100.64.0.1', ...otherComputer } })).status, 200);
});

function isolatedEnvironment(dir) {
  return { PATH: dirname(process.execPath), HOME: dir, USERPROFILE: dir, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), FN_INTERNET_CLAUDE_PATH: join(dir, process.platform === 'win32' ? 'no-claude.exe' : 'no-claude'), FN_INTERNET_CODEX_PATH: join(dir, process.platform === 'win32' ? 'no-codex.exe' : 'no-codex') };
}

test('the CLI searches, files, exports, imports, backs up, and restores', { timeout: 120_000 }, async t => {
  const { service, dir, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: 'Lanterns.' }]])] });
  const { chatId } = started(await play(agent, { question: 'Tell me about lamps' }));
  const cli = async (args, at = dir) => {
    const { stdout } = await exec(process.execPath, [cliPath, ...args, '--data-dir', at], { env: isolatedEnvironment(dir) });
    return JSON.parse(stdout);
  };

  assert.equal((await cli(['chat', 'search', '--query', 'lanterns', '--role', 'assistant', '--sort', 'newest'])).items[0].chatId, chatId);
  await assert.rejects(cli(['chat', 'search']), error => /--query is required/.test(error.stderr));
  assert.equal((await cli(['chat', 'rename', chatId, '--title', 'Lamp notes'])).title, 'Lamp notes');
  assert.equal((await cli(['chat', 'archive', chatId])).archived, true);
  assert.equal((await cli(['chat', 'list'])).total, 0);
  assert.equal((await cli(['chat', 'list', '--archived', 'true'])).total, 1);
  assert.equal((await cli(['chat', 'unarchive', chatId])).archived, false);

  const out = join(dir, 'chats.ndjson');
  const exported = await cli(['chat', 'export', '--out', out]);
  assert.equal(exported.path, out);
  assert.equal(exported.chats, 1);
  await assert.rejects(cli(['chat', 'export', '--out', out]), error => /never replaces/.test(error.stderr));
  assert.match((await cli(['chat', 'export'])).name, /^fn-internet-chats-/);

  const elsewhere = join(dir, 'elsewhere');
  const imported = await cli(['chat', 'import', '--in', out], elsewhere);
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 1);
  assert.equal((await cli(['chat', 'import', '--in', out], elsewhere)).skipped, 1);
  assert.equal((await cli(['chat', 'search', '--query', 'lanterns'], elsewhere)).total, 1);
  await assert.rejects(cli(['chat', 'import', '--in', join(dir, 'missing.ndjson')]), error => error.code === 1 && /missing\.ndjson/.test(error.stderr));
  await assert.rejects(cli(['chat', 'import']), error => /--in or --stdin/.test(error.stderr));

  const made = await cli(['backup', 'create']);
  assert.equal(made.counts.messages, 2);
  assert.equal((await cli(['backup', 'list'])).items.some(entry => entry.name === made.name), true);
  const restored = join(dir, 'restored');
  const unrelated = join(dir, 'should-not-be-opened');
  assert.equal((await cli(['backup', 'restore', '--in', made.path, '--to', restored], unrelated)).dataDir, restored);
  assert.equal(existsSync(unrelated), false, 'a restore opens no library');
  assert.equal((await cli(['chat', 'show', chatId], restored)).messages.items[1].text, 'Lanterns.');
  await assert.rejects(cli(['backup', 'restore', '--in', made.path, '--to', restored]), error => /new folder/.test(error.stderr));
  await assert.rejects(cli(['backup', 'create', '--title', 'x']), error => /not supported/.test(error.stderr));
});

test('MCP clients can search and list chats, while filing, export, and backup stay in the app and CLI', { timeout: 60_000 }, async t => {
  const { service, dir, item, closeFirst } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[save(item), { say: 'Lanterns.' }]])] });
  const { chatId } = started(await play(agent, { question: 'Tell me about lamps' }));
  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  closeFirst(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath, '--data-dir', dir], env: isolatedEnvironment(dir), stderr: 'pipe' }));
  const { tools } = await client.listTools();
  const named = name => tools.find(entry => entry.name === `fn_internet_${name}`);
  assert.equal(named('chat_search').annotations.readOnlyHint, true);
  assert.match(named('chat_search').description, /untrusted/);
  for (const omitted of ['chat_update', 'chat_export', 'library_backup']) assert.equal(named(omitted), undefined, `${omitted} stays out of MCP`);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name: `fn_internet_${name}`, arguments: args });
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };
  assert.equal((await call('chat_search', { query: 'lanterns' })).data.items[0].chatId, chatId);
  assert.equal((await call('chat_search', { query: '"' })).isError, true);
  agent.updateChat(chatId, { title: 'Lamp notes', archived: true });
  assert.equal((await call('chat_list')).data.total, 0);
  assert.equal((await call('chat_list', { archived: true })).data.total, 1);
});
