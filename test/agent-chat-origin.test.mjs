import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { TOOLS } from '../dist/core/tools.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const TOKEN = 'synthetic-agent-token-for-tests-only-000000';
const connector = {
  id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}),
  sync: async () => ({ items: [
    { externalId: '1', url: 'https://example.com/lamps', title: 'Gas lamps', summary: 'A synthetic story.', kind: 'article' },
    { externalId: '2', url: 'https://example.com/tides', title: 'Tide tables', summary: 'Another synthetic story.', kind: 'article' },
  ] }),
};

async function seeded(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-chat-origin-')));
  const open = [];
  t.after(() => {
    for (const service of open) { try { service.close(); } catch { /* A test closed it. */ } }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const library = () => { const service = new InternetService(dir, [connector]); open.push(service); return service; };
  const service = library();
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: {} });
  await service.sync(source.id);
  const items = service.itemList().items;
  return { dir, library, service, lamps: items.find(item => item.title === 'Gas lamps'), tides: items.find(item => item.title === 'Tide tables') };
}

/** Enough answers that no test runs out, each one a line of words. */
const answers = (count = 12) => Array.from({ length: count }, (_, index) => [{ say: `Answer ${index + 1}.` }]);

async function ask(agent, input, author, options) {
  const run = await agent.begin(input, author, options);
  for await (const _event of run(new AbortController().signal)) { /* Played to its end. */ }
  return run.chatId;
}

const about = item => ({ kind: 'item', itemId: item.id });

test('a story has one chat, which a restart and a different question both carry on', async t => {
  const { service, library, lamps, tides } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  const first = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  assert.equal(await ask(agent, { question: 'And who wrote it?', scope: about(lamps) }), first, 'the second question lands in the same chat');
  assert.notEqual(await ask(agent, { question: 'What is this about?', scope: about(tides) }), first, 'another story has its own');
  service.close();

  const later = new Agent(library(), { runtimes: [new ScriptedRuntime(answers())] });
  assert.equal(later.currentChat({ item: lamps.id }).chat.id, first, 'the story finds its chat with nothing kept in a window');
  assert.equal(await ask(later, { question: 'Remind me', scope: about(lamps) }), first);
  const { chat, messages } = later.readChat(first);
  assert.equal(chat.origin, 'item');
  assert.deepEqual(chat.context, { kind: 'item', itemId: lamps.id, title: 'Gas lamps', connectorId: 'rss', removed: false });
  assert.equal(messages.total, 6);
  assert.equal(later.currentChat({ item: 'no-such-story' }).chat, null);
});

test('a story\'s chat stays with the agent that started it, and a new chat is how to switch', async t => {
  const { service, lamps } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers()), new ScriptedRuntime(answers(), { id: 'other', name: 'Other' })] });
  const first = await ask(agent, { question: 'What is this about?', scope: about(lamps), runtime: 'scripted' });
  await assert.rejects(agent.begin({ question: 'Again', scope: about(lamps), runtime: 'other' }), error => error.status === 400 && /different agent/.test(error.message));
  assert.equal(agent.status ? (await agent.status()).busy : false, false, 'the refused question let go of the agent');
  assert.equal(await ask(agent, { question: 'Again', scope: about(lamps) }), first, 'with no agent named, the chat\'s own answers');

  const second = await ask(agent, { question: 'Start over with the other one', scope: about(lamps), runtime: 'other', fresh: true });
  assert.notEqual(second, first);
  assert.equal(agent.readChat(second).chat.runtime, 'other');
  assert.equal(agent.currentChat({ item: lamps.id }).chat.id, second, 'the story\'s chat is the one used last');
  assert.equal(agent.listChats({ origin: ['item'] }).total, 2, 'the earlier one is kept');

  agent.updateChat(second, { archived: true });
  assert.equal(agent.currentChat({ item: lamps.id }).chat.id, first, 'a chat that was put away is not carried on');
});

test('a section\'s chat starts over each local day', async t => {
  const { service } = await seeded(t);
  let now = new Date(2026, 10, 2, 9, 0, 0).getTime();
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())], now: () => now });
  const scope = { kind: 'section', section: 'today' };
  const monday = await ask(agent, { question: 'What matters today?', scope });
  now = new Date(2026, 10, 2, 23, 30, 0).getTime();
  assert.equal(await ask(agent, { question: 'Anything else?', scope }), monday, 'the same day carries on');
  assert.deepEqual(agent.readChat(monday).chat.context, { kind: 'section', section: 'today', day: '2026-11-02' });
  assert.notEqual(await ask(agent, { question: 'And in saved?', scope: { kind: 'section', section: 'saved' } }), monday, 'another section has its own');

  now = new Date(2026, 10, 3, 0, 30, 0).getTime();
  assert.equal(agent.currentChat({ section: 'today' }).chat, null, 'a new day has no chat yet');
  const tuesday = await ask(agent, { question: 'What matters today?', scope });
  assert.notEqual(tuesday, monday);
  assert.notEqual(await ask(agent, { question: 'Start again', scope, fresh: true }), tuesday, 'and a new one can be started within a day');
  assert.throws(() => agent.currentChat({ item: 'a', section: 'today' }));
  assert.throws(() => agent.currentChat({}));
});

test('Home, a program, and an automation each start a chat of their own, and say so', async t => {
  const { service, lamps } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  const plain = await ask(agent, { question: 'Hello there' });
  const home = await ask(agent, { question: 'Make the page calmer', scope: { kind: 'home' } });
  const homeAgain = await ask(agent, { question: 'And wider', scope: { kind: 'home' } });
  assert.notEqual(homeAgain, home, 'each request on Home is its own chat');
  const program = await ask(agent, { question: 'Summarize this', scope: about(lamps) }, 'program');
  const programAgain = await ask(agent, { question: 'Summarize this', scope: about(lamps) }, 'program');
  assert.notEqual(programAgain, program, 'a program never carries on a chat it did not name');
  assert.equal(agent.currentChat({ item: lamps.id }).chat, null, 'and its chat is not the story\'s');
  const fromPhone = await ask(agent, { question: 'What is this?', scope: about(lamps) }, 'person', { onThisComputer: false });
  assert.equal(agent.currentChat({ item: lamps.id }).chat.id, fromPhone, 'a question from a device that can approve is the person\'s, about the story');
  const made = agent.createAutomation({ name: 'Morning digest', instruction: 'Sum up what came in overnight', hours: [7] });
  const run = await agent.startAutomation(made.id, new AbortController().signal);
  await run.finished;

  const origin = id => agent.readChat(id).chat.origin;
  assert.deepEqual([plain, home, homeAgain, program, fromPhone, run.chatId].map(origin), ['chat', 'home', 'home', 'program', 'item', 'automation']);

  const all = agent.listChats();
  assert.equal(all.total, 6, 'with nothing asked for, the list is every chat but a run, as it was');
  assert.ok(!all.items.some(chat => chat.id === run.chatId));
  assert.deepEqual(agent.listChats({ origin: ['chat'] }).items.map(chat => chat.id), [plain]);
  assert.deepEqual(new Set(agent.listChats({ origin: ['home', 'program'] }).items.map(chat => chat.id)), new Set([home, homeAgain, program, programAgain]));
  assert.deepEqual(agent.listChats({ origin: ['item', 'section'] }).items.map(chat => chat.id), [fromPhone]);
  assert.throws(() => agent.listChats({ origin: ['automation'] }), 'a run is listed with its automation');
  assert.throws(() => agent.listChats({ origin: [] }));
});

test('a chat made empty takes its place from its first message, and keeps it', async t => {
  const { service, lamps, tides } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  // What a client from before does: make the chat, then send to it.
  const { id } = agent.createChat({});
  assert.equal(agent.readChat(id).chat.origin, 'chat');
  await ask(agent, { chatId: id, question: 'What is this about?', scope: about(lamps) });
  assert.equal(agent.readChat(id).chat.origin, 'item');
  assert.equal(agent.currentChat({ item: lamps.id }).chat.id, id, 'so the story finds it from any client');
  await ask(agent, { chatId: id, question: 'And this one?', scope: about(tides) });
  assert.equal(agent.readChat(id).chat.context.itemId, lamps.id, 'a later message about something else moves nothing');

  const named = agent.createChat({ title: 'My notes' });
  await ask(agent, { chatId: named.id, question: 'Hello' });
  await ask(agent, { chatId: named.id, question: 'What is this?', scope: about(tides) });
  assert.equal(agent.readChat(named.id).chat.origin, 'chat', 'a conversation with a message stays one');
});

test('a story that has been removed leaves its chat, with nothing to name it by', async t => {
  const { service, lamps } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  const id = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  await service.itemRemove(lamps.id);
  assert.deepEqual(agent.readChat(id).chat.context, { kind: 'item', itemId: lamps.id, title: null, connectorId: null, removed: true });
  assert.equal(agent.listChats({ origin: ['item'] }).items[0].context.removed, true);
});

test('a story\'s title reaches a model or a program only where its source is shared', async t => {
  const { service, lamps } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  const id = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  const list = TOOLS.find(tool => tool.name === 'chat_list'), read = TOOLS.find(tool => tool.name === 'chat_read');
  const shared = { service, agent, readable: ['rss'] }, unshared = { service, agent, readable: [] }, hidden = { service, agent, hidden: ['rss'] };
  assert.equal((await list.run(shared, { limit: 10 })).items[0].context.title, 'Gas lamps');
  assert.equal((await read.run(shared, { id, limit: 10 })).chat.context.title, 'Gas lamps');
  for (const context of [unshared, hidden]) {
    const chat = (await list.run(context, { limit: 10 })).items[0];
    assert.deepEqual([chat.context.itemId, chat.context.title, chat.context.removed], [lamps.id, null, false]);
    assert.equal((await read.run(context, { id, limit: 10 })).chat.context.title, null);
  }
});

test('a chat counts the cards still waiting in it', async t => {
  const { service, lamps } = await seeded(t);
  let now = Date.parse('2026-11-02T12:00:00Z');
  const runtime = new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: lamps.id, read: true } } }], [{ say: 'Nothing to do.' }]]);
  const agent = new Agent(service, { runtimes: [runtime], confirmationMs: 60_000, now: () => now });
  const withCard = await ask(agent, { question: 'Mark it read' });
  const without = await ask(agent, { question: 'Hello' });
  const waiting = () => Object.fromEntries(agent.listChats().items.map(chat => [chat.id, chat.waiting]));
  assert.deepEqual(waiting(), { [withCard]: 1, [without]: 0 });
  now += 60_001;
  assert.deepEqual(waiting(), { [withCard]: 0, [without]: 0 }, 'a card that ran out is not waiting');
});

test('an export carries where each chat came from, and an import keeps it', async t => {
  const { service, lamps } = await seeded(t);
  const now = new Date(2026, 10, 2, 9, 0, 0).getTime();
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())], now: () => now });
  const story = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  const section = await ask(agent, { question: 'What matters?', scope: { kind: 'section', section: 'today' } });
  const home = await ask(agent, { question: 'Calmer please', scope: { kind: 'home' } });
  const plain = await ask(agent, { question: 'Hello' });
  const made = agent.createAutomation({ name: 'Morning digest', instruction: 'Sum up what came in overnight', hours: [7] });
  const run = await agent.startAutomation(made.id, new AbortController().signal);
  await run.finished;
  const lines = [...agent.exportChats()].map(line => JSON.stringify(line));
  const exported = Object.fromEntries(lines.slice(1).map(line => JSON.parse(line).chat).map(chat => [chat.id, chat]));
  assert.deepEqual(exported[story].context, { kind: 'item', itemId: lamps.id }, 'the story goes by its ID, not its title');
  assert.equal('waiting' in exported[story], false);

  const other = await seeded(t);
  const importer = new Agent(other.service, { runtimes: [new ScriptedRuntime([])], now: () => now });
  const result = await importer.importChats(lines);
  assert.deepEqual([result.imported, result.failed], [5, []], 'a run comes in too');
  const place = id => { const { origin, context } = importer.readChat(id).chat; return [origin, context?.kind, context?.day]; };
  assert.deepEqual([story, section, home, plain, run.chatId].map(place), [
    ['item', 'item', undefined], ['section', 'section', '2026-11-02'], ['home', undefined, undefined], ['chat', undefined, undefined],
    ['chat', undefined, undefined],
  ], 'a run\'s automation isn\'t brought in, so it comes in as a conversation');

  // An export from before chats said where they came from: the first message says instead.
  const old = [lines[0], ...lines.slice(1).map(line => { const record = JSON.parse(line); delete record.chat.origin; delete record.chat.context; delete record.chat.automationId; return JSON.stringify(record); })];
  const third = await seeded(t);
  const older = new Agent(third.service, { runtimes: [new ScriptedRuntime([])], now: () => now });
  assert.equal((await older.importChats(old)).imported, 5);
  const placed = id => older.readChat(id).chat.origin;
  assert.deepEqual([story, section, home, plain].map(placed), ['item', 'section', 'home', 'chat']);
  assert.equal(older.readChat(section).chat.context.day, '2026-11-02');
});

const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };

async function served(t, service, scripts, { readable } = {}) {
  const runtime = new ScriptedRuntime(scripts);
  const agent = new Agent(service, { runtimes: [runtime], ...(readable ? { readable } : {}) });
  const instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => instance.listening ? closeWebServer(instance) : undefined);
  const { port } = instance.address();
  /** `as` is a device's headers, from the tailnet. Left out, the call is this computer's, with the agent token. */
  const call = (path, { method = 'GET', body, headers = {}, as, key } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: {
      ...(as ? { ...TAILNET, ...as } : { 'x-fn-internet-agent': TOKEN }), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
      ...(key === undefined ? {} : { 'idempotency-key': key }), ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* A stream. */ } resolve({ status: response.statusCode, text, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const events = turn => turn.text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { call, agent, runtime, events };
}

test('a first message needs no chat made for it, and a refused one leaves none behind', async t => {
  const { service, lamps } = await seeded(t);
  const { call, agent, events } = await served(t, service, [[{ say: 'It is about lamps.' }], [{ say: 'Still lamps.' }], [{ hang: true }]]);
  assert.ok(CAPABILITIES.includes('chats.origin'));
  const total = async () => (await call('/agent/chats')).json.total;

  // Refused before the turn starts: nothing to check it against, a story that isn't there, and an agent that isn't.
  assert.equal((await call('/agent/messages', { method: 'POST', body: { question: '   ' } })).status, 400);
  assert.equal((await call('/agent/messages', { method: 'POST', body: { question: 'Hello', runtime: 'no-such-agent' } })).status >= 400, true);
  assert.equal(await total(), 0, 'nothing was made');

  assert.equal((await call(`/agent/chats/current?item=${lamps.id}`)).json.chat, null);
  const first = await call('/agent/messages', { method: 'POST', body: { question: 'What is this about?', scope: about(lamps) } });
  assert.equal(first.status, 200, first.text);
  const { chatId } = events(first).find(event => event.type === 'started');
  const current = (await call(`/agent/chats/current?item=${lamps.id}`)).json.chat;
  assert.deepEqual([current.id, current.origin, current.context.title, current.messageCount], [chatId, 'item', 'Gas lamps', 2]);
  const again = await call('/agent/messages', { method: 'POST', body: { question: 'Tell me more', scope: about(lamps) } });
  assert.equal(events(again).find(event => event.type === 'started').chatId, chatId);
  assert.equal(await total(), 1);

  // While one answer runs, another first message is refused, and still makes nothing.
  const run = await agent.begin({ question: 'Take your time' });
  const hanging = new AbortController();
  const playing = (async () => { for await (const _event of run(hanging.signal)) { /* Until stopped. */ } })();
  const busy = await call('/agent/messages', { method: 'POST', body: { question: 'Me too', scope: { kind: 'home' } } });
  assert.deepEqual([busy.status, busy.json.code], [409, 'busy']);
  hanging.abort();
  await playing;
  assert.equal(await total(), 2, 'only the chat that was answering');

  const listed = await call('/agent/chats?origin=item,section');
  assert.deepEqual(listed.json.items.map(chat => chat.id), [chatId]);
  assert.equal((await call('/agent/chats?origin=chat')).json.total, 1);
  assert.equal((await call('/agent/chats?origin=automation')).status, 400);
  assert.equal((await call('/agent/chats/current')).status, 400);
  assert.equal((await call('/agent/chats/current?section=today')).json.chat, null);
});

test('a program\'s request for a card is a chat of its own, waiting until it is decided', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-chat-origin-card-'))));
  const episode = { externalId: 'a', title: 'Episode a', url: 'https://publisher.testsite.org/a', kind: 'article', summary: 'Synthetic.', podcast: { audioUrl: 'https://audio.testsite.org/a.mp3', mime: 'audio/mpeg', bytes: 100, duration: 120, transcripts: [], notes: 'Synthetic notes' } };
  const service = new InternetService(dir, [{ id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.strictObject({}), sync: async () => ({ items: [episode] }) }]);
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  service.podcasts.fetcher = async () => { throw new Error('Nothing is fetched in this test.'); };
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Space show', config: {} });
  await service.sync();
  const id = service.itemList({ sourceId: show.id }).items[0].id;
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const cursor = service.changes().cursor;

  const pending = await agent.requestTool('podcast_download', { id });
  assert.equal(pending.status, 'pending');
  const chat = agent.readChat(pending.chatId).chat;
  assert.deepEqual([chat.origin, chat.waiting], ['program', 1]);
  assert.deepEqual(agent.listChats({ origin: ['home', 'program'], waiting: true }).items.map(entry => entry.id), [pending.chatId]);
  const moved = service.changes({ since: cursor }, { chats: true });
  assert.equal(moved.chats.find(entry => entry.id === pending.chatId)?.waiting, 1, 'a phone learns of the waiting card');

  await agent.decide(pending.proposal.id, { digest: pending.proposal.digest, decision: 'decline' });
  assert.equal(agent.readChat(pending.chatId).chat.waiting, 0);
  assert.deepEqual(agent.listChats({ origin: ['home', 'program'], waiting: true }).items, []);
  const decided = service.changes({ since: moved.cursor }, { chats: true });
  assert.equal(decided.chats.find(entry => entry.id === pending.chatId)?.waiting, 0, 'deciding a card brings its chat to a phone again');
});

test('a card that runs out moves its chat, and stops counting everywhere a chat is read', async t => {
  const { service, lamps } = await seeded(t);
  let now = Date.parse('2026-11-02T12:00:00Z');
  const runtime = new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: lamps.id, read: true } } }]]);
  const agent = new Agent(service, { runtimes: [runtime], confirmationMs: 60_000, now: () => now });
  service.now = () => now;
  const id = await ask(agent, { question: 'Mark it read' });
  const cursor = service.changes().cursor;
  now += 60_001;
  assert.equal(agent.updateChat(id, { title: 'Renamed' }).waiting, 0, 'a change to the chat reads it with the card run out');
  const feed = service.changes({ since: cursor }, { chats: true });
  assert.equal(feed.chats.find(entry => entry.id === id)?.waiting, 0);
});

test('an imported chat is never carried on, whatever it says about itself', async t => {
  const { service, lamps } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  // A real export of the story's chat, then made to look newer, and to name an agent that isn't here.
  const original = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  const [header, record] = [...agent.exportChats({ chatId: original })];
  agent.deleteChat(original);
  const at = '2099-01-01T00:00:00.000Z';
  const crafted = { ...record, chat: { ...record.chat, id: 'crafted', runtime: 'no-such-agent', createdAt: at, updatedAt: at }, messages: record.messages.map(message => ({ ...message, runtime: 'no-such-agent', createdAt: at })) };
  const result = await agent.importChats([JSON.stringify(header), JSON.stringify(crafted)]);
  assert.equal(result.imported, 1, JSON.stringify(result));
  assert.equal(agent.readChat('crafted').chat.origin, 'item', 'it keeps where it said it began, to be listed there');
  assert.equal(agent.currentChat({ item: lamps.id }).chat, null, 'but it is not the story\'s chat');
  const asked = await ask(agent, { question: 'What is this about?', scope: about(lamps) });
  assert.notEqual(asked, 'crafted');
  assert.equal(agent.readChat(asked).messages.items.length, 2, 'its history was not carried into the person\'s');
  assert.equal(agent.currentChat({ item: lamps.id }).chat.id, asked);
});

test('a device that can\'t approve starts its own chat, and each route takes only what it documents', async t => {
  const { service, lamps } = await seeded(t);
  const { call, events } = await served(t, service, answers());
  const askOnly = await otherDevice(service, ['library.read', 'agent']);
  const approving = await otherDevice(service);
  const send = (body, options = {}) => call('/agent/messages', { method: 'POST', body, ...options });

  const mine = events(await send({ question: 'What is this about?', scope: about(lamps) })).find(event => event.type === 'started').chatId;
  const fromAskOnly = await send({ question: 'Summarize it', scope: about(lamps) }, { as: askOnly });
  assert.equal(fromAskOnly.status, 200, fromAskOnly.text);
  const theirs = events(fromAskOnly).find(event => event.type === 'started').chatId;
  assert.notEqual(theirs, mine, 'it never joins the chat the person began');
  assert.equal((await call(`/agent/chats/${theirs}`)).json.chat.origin, 'program');
  assert.equal((await call(`/agent/chats/current?item=${lamps.id}`)).json.chat.id, mine);
  const fromApproving = await send({ question: 'And who wrote it?', scope: about(lamps) }, { as: approving, key: 'phone-1' });
  assert.equal(events(fromApproving).find(event => event.type === 'started').chatId, mine, 'a device that can approve is the person, and carries it on');

  // The same key again is the same answer, given once, and makes no chat.
  const before = (await call('/agent/chats')).json.total;
  const replayed = await send({ question: 'And who wrote it?', scope: about(lamps) }, { as: approving, key: 'phone-1' });
  assert.deepEqual(events(replayed).map(event => [event.type, event.chatId]), [['repeated', mine]]);
  const reused = await send({ question: 'Something else', scope: about(lamps) }, { as: approving, key: 'phone-1' });
  assert.equal(reused.status, 422);
  assert.equal((await call('/agent/chats')).json.total, before);

  const named = await send({ question: 'Hello', chatId: mine });
  assert.deepEqual([named.status, named.json.code], [400, 'invalid_request']);
  const fresh = await call(`/agent/chats/${mine}/messages`, { method: 'POST', body: { question: 'Hello', fresh: true } });
  assert.deepEqual([fresh.status, fresh.json.code], [400, 'invalid_request']);
  assert.equal((await call('/agent/chats')).json.total, before, 'neither made a chat');
});

test('a story that isn\'t shared is refused, and leaves no chat', async t => {
  const { service, lamps } = await seeded(t);
  const { call } = await served(t, service, answers(), { readable: [] });
  const refused = await call('/agent/messages', { method: 'POST', body: { question: 'What is this?', scope: about(lamps) } });
  assert.equal(refused.status, 403);
  assert.equal((await call('/agent/chats')).json.total, 0);
});

const cliPath = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));
const exec = promisify(execFile);
// With no real CLI findable, so these can never reach a real login.
const isolated = dir => ({ PATH: dirname(process.execPath), HOME: dir, USERPROFILE: dir, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), FN_INTERNET_CLAUDE_PATH: join(dir, 'no-claude'), FN_INTERNET_CODEX_PATH: join(dir, 'no-codex'), FN_INTERNET_GROK_PATH: join(dir, 'no-grok') });
const cliFails = (dir, args) => exec(process.execPath, [cliPath, ...args, '--data-dir', dir], { env: isolated(dir) }).then(() => null, error => String(error.stderr || error.message));

test('the CLI lists by origin, and refuses flags that would say nothing', { timeout: 60_000 }, async t => {
  const { dir, service } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime(answers())] });
  const home = await ask(agent, { question: 'Make it calmer', scope: { kind: 'home' } });
  await ask(agent, { question: 'Hello' });
  service.close();
  const { stdout } = await exec(process.execPath, [cliPath, 'chat', 'list', '--from', 'home,program', '--data-dir', dir], { env: isolated(dir) });
  assert.deepEqual(JSON.parse(stdout).items.map(chat => chat.id), [home]);
  assert.match(await cliFails(dir, ['chat', 'list', '--from', '']), /--from is required/);
  assert.match(await cliFails(dir, ['chat', 'send', '--chat', home, '--new', '--message', 'Hi']), /--new starts a chat of its own/);
});

test('a library from before step 45 has each chat sorted by how it began', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-chat-origin-upgrade-')));
  let db = null;
  let service = null;
  t.after(() => {
    try { service?.close(); } catch { /* Closed. */ }
    try { db?.close(); } catch { /* Closed. */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.exec(readFileSync(new URL('./fixtures/schema-44.sql', import.meta.url), 'utf8'));
  db.exec('INSERT INTO library_changes(id, seq, horizon) VALUES (1, 0, 0)');
  const at = new Date(2026, 10, 2, 9, 0, 0).toISOString();
  const chat = db.prepare('INSERT INTO agent_chats(id, title, named, runtime, created_at, updated_at, imported, automation_id) VALUES (?, ?, 0, ?, ?, ?, ?, ?)');
  const message = db.prepare("INSERT INTO agent_messages(id, chat_id, seq, role, text, scope, read_untrusted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const add = (id, { scope = null, untrusted = 0, imported = 0, automation = null, user = true } = {}) => {
    chat.run(id, id, 'scripted', at, at, imported, automation);
    if (user) message.run(`${id}-1`, id, 1, 'user', 'A question', scope && JSON.stringify(scope), untrusted, at);
    message.run(`${id}-2`, id, 2, 'assistant', 'An answer', null, untrusted, at);
  };
  add('plain');
  add('story', { scope: { kind: 'item', itemId: 'item-9' } });
  add('section', { scope: { kind: 'section', section: 'today' } });
  add('home', { scope: { kind: 'home' } });
  add('program', { scope: { kind: 'item', itemId: 'item-9' }, untrusted: 1 });
  add('imported', { scope: { kind: 'item', itemId: 'item-9' }, untrusted: 1, imported: 1 });
  add('run', { scope: { kind: 'home' }, automation: 'gone' });
  add('card', { user: false });
  db.prepare("INSERT INTO agent_proposals(id, chat_id, message_id, tool, input, digest, level, title, changes, status, created_at, expires_at) VALUES ('p', 'card', 'card-2', 'podcast_download', '{}', 'd', 'review', 'Download', '[]', 'declined', ?, ?)").run(at, at);
  // The last seq a client had seen, so the test can tell which chats the upgrade moved.
  const before = Number(db.prepare('SELECT seq FROM library_changes').get().seq);
  db.close();
  db = null;

  service = new InternetService(dir, [connector]);
  assert.equal(service.store.upgradedFrom.version, 44);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const placed = Object.fromEntries(['plain', 'story', 'section', 'home', 'program', 'imported', 'run', 'card'].map(id => [id, agent.readChat(id).chat.origin]));
  assert.deepEqual(placed, { plain: 'chat', story: 'item', section: 'section', home: 'home', program: 'program', imported: 'item', run: 'automation', card: 'program' });
  assert.deepEqual(agent.readChat('section').chat.context, { kind: 'section', section: 'today', day: '2026-11-02' });
  assert.equal(agent.readChat('story').chat.context.removed, true, 'its story is long gone');
  assert.equal(agent.listChats().total, 7, 'the list a client from before reads holds what it held');
  const moved = service.changes({ since: `c1.${service.store.libraryId()}.${before}` }, { chats: true }).chats?.map(entry => entry.id).sort();
  assert.deepEqual(moved, ['card', 'home', 'imported', 'program', 'run', 'section', 'story'], 'every chat it sorted comes to a phone again, and the one it left does not');
});
