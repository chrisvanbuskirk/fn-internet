import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { Agent, AGENT_INSTRUCTIONS } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { AgentToolGate, PROGRAM_HIDDEN_CONNECTORS, TOOLS } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const TOKEN = 'synthetic-phase-1-token-for-tests-only-000';

async function seeded(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-phase-1-'))));
  const itemsBySource = {
    tech: [
      {
        externalId: 't1', url: 'https://stratechery.example/apple-chips',
        commentsUrl: 'https://news.ycombinator.com/item?id=12345',
        title: 'Apple Silicon and Memory Bandwidth', author: 'Ben Thompson',
        publishedAt: '2026-12-10T12:00:00.000Z', kind: 'article',
        summary: 'Short summary about Apple Silicon.',
        text: 'Full article text about Apple Silicon and unified memory bandwidth across M-series chips.',
        textWhole: true,
      },
      {
        externalId: 't2', url: 'https://stratechery.example/cloud-ai',
        title: 'Cloud Infrastructure Shifts', author: 'Ben Thompson',
        publishedAt: '2026-12-01T12:00:00.000Z', kind: 'article',
        summary: 'Summary about cloud AI spending.',
      },
    ],
    news: [
      {
        externalId: 'n1', url: 'https://daily.example/transit',
        title: 'City Transit Upgrades', author: 'Maya Lin',
        publishedAt: '2026-12-12T12:00:00.000Z', kind: 'article',
        summary: 'New electric trains enter service.',
      },
    ],
    ecole: [],
  };
  const rss = {
    id: 'rss', name: 'Websites', description: 'Synthetic websites',
    configSchema: z.strictObject({ key: z.enum(['tech', 'news', 'ecole']) }),
    sync: async source => ({ items: itemsBySource[source.config.key] }),
  };
  const youtube = {
    id: 'youtube', name: 'YouTube', description: 'Synthetic videos',
    configSchema: z.strictObject({}),
    sync: async () => ({ items: [{ externalId: 'y1', url: 'https://youtube.example/watch?v=1', title: 'Chip Architecture Deep Dive', author: 'Tech Channel', publishedAt: '2026-12-14T12:00:00.000Z', kind: 'video', summary: 'Video about Apple chips.' }] }),
  };
  const service = new InternetService(dir, [rss, youtube]);
  service.pageFetcher = async url => ({
    url,
    contentType: 'text/html; charset=utf-8',
    body: `<html><head><title>Saved Essay</title></head><body><article><p>Read-later essay about distributed systems and local-first tools. ${'Detailed paragraph. '.repeat(20)}</p></article></body></html>`,
  });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const tech = service.sourceAdd({ connectorId: 'rss', name: 'Stratechery', config: { key: 'tech' }, folder: 'Tech & AI' });
  const news = service.sourceAdd({ connectorId: 'rss', name: 'Daily Transit', config: { key: 'news' }, folder: 'Cities' });
  const yt = service.sourceAdd({ connectorId: 'youtube', name: 'Chip Talks', config: {} });
  await service.sync();
  return { dir, service, itemsBySource, sources: { tech, news, yt } };
}

test('Read-Later saved links are shared with the person\'s agent by default, toggleable, and still hidden from MCP', async t => {
  const { service } = await seeded(t);
  const saved = await service.itemSaveUrl({ url: 'https://example.org/local-first' });
  assert.equal(saved.item.connectorId, 'saved-page');

  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const sharing = agent.sharing().items;
  const savedRow = sharing.find(entry => entry.id === 'saved-page');
  assert.ok(savedRow && savedRow.shared, 'Saved links appear in sharing and default to shared');

  const gate = new AgentToolGate(service);
  const listed = await gate.call('items_list', { saved: true });
  assert.equal(listed.status, 'ok');
  assert.ok(listed.data.items.some(item => item.id === saved.item.id), 'agent sees saved-page item');
  assert.equal(listed.data.items.find(item => item.id === saved.item.id).hasText, true);

  const read = await gate.call('item_read', { id: saved.item.id });
  assert.equal(read.status, 'ok');
  assert.match(read.data.text, /distributed systems/);

  const researched = await gate.call('library_research', { query: 'distributed systems', saved: true });
  assert.equal(researched.status, 'ok');
  assert.ok(researched.data.passages.some(passage => passage.kind === 'item' && passage.itemId === saved.item.id));

  // Turning Saved links off hides it from the agent.
  agent.updateSharing({ readable: ['rss'] });
  assert.equal(agent.sharing().items.find(entry => entry.id === 'saved-page').shared, false);

  // External MCP programs STILL never see saved-page.
  assert.ok(PROGRAM_HIDDEN_CONNECTORS.includes('saved-page'));
  const mcpItems = TOOLS.find(tool => tool.name === 'items_list');
  const fromProgram = await mcpItems.run({ service, hidden: PROGRAM_HIDDEN_CONNECTORS }, { saved: true });
  assert.equal(fromProgram.items.some(item => item.id === saved.item.id), false);
});

test('folder, author, date bounds, unread, commentsUrl, and hasText work across items_list, sources, research, and HTTP', async t => {
  const { service, sources } = await seeded(t);
  const gate = new AgentToolGate(service);

  const byFolder = await gate.call('items_list', { folder: 'tech & ai' });
  assert.equal(byFolder.status, 'ok');
  assert.equal(byFolder.data.items.length, 2);
  const chips = byFolder.data.items.find(item => item.title.includes('Apple Silicon'));
  assert.equal(chips.hasText, true);
  assert.equal(chips.textWhole, true);
  assert.equal(chips.commentsUrl, 'https://news.ycombinator.com/item?id=12345');
  const cloud = byFolder.data.items.find(item => item.title.includes('Cloud'));
  assert.equal(cloud.hasText, false);

  const byAuthorAndDate = await gate.call('items_list', { author: 'Ben Thompson', since: '2026-12-05', until: '2026-12-11' });
  assert.equal(byAuthorAndDate.status, 'ok');
  assert.deepEqual(byAuthorAndDate.data.items.map(item => item.id), [chips.id]);

  // Mark chips read and test research unread + folder + author + until filters.
  service.itemUpdate(chips.id, { read: true });
  const researchAll = await gate.call('library_research', { query: 'Apple Silicon', folder: 'Tech & AI', author: 'Thompson' });
  assert.equal(researchAll.status, 'ok');
  assert.equal(researchAll.data.passages.length, 1);

  const researchUnread = await gate.call('library_research', { query: 'Apple Silicon', unread: true });
  assert.equal(researchUnread.status, 'ok');
  assert.equal(researchUnread.data.passages.length, 0);

  const researchBefore = await gate.call('library_research', { query: 'Apple Silicon', until: '2026-12-05' });
  assert.equal(researchBefore.status, 'ok');
  assert.equal(researchBefore.data.passages.length, 0);

  // sources_list and sources_find support folder and expose folder on modelSource.
  const listedSources = await gate.call('sources_list', { folder: 'Tech & AI' });
  assert.equal(listedSources.status, 'ok');
  assert.deepEqual(listedSources.data.items.map(s => [s.id, s.folder]), [[sources.tech.id, 'Tech & AI']]);

  const foundSources = await gate.call('sources_find', { folder: 'Cities' });
  assert.equal(foundSources.status, 'ok');
  assert.deepEqual(foundSources.data.items.map(s => s.id), [sources.news.id]);

  // sources_update proposes moving a source into a user-named folder.
  const moveCard = await gate.call('sources_update', { id: sources.news.id, folder: 'Tech & AI' }, { said: 'Move Daily Transit to Tech & AI', latest: 'Move Daily Transit to Tech & AI', readStrangers: false });
  assert.equal(moveCard.status, 'pending');
  assert.match(gate.describe('sources_update', moveCard.input).changes.join(' '), /Move it to folder/);
  const applied = await gate.apply('sources_update', moveCard.input);
  assert.equal(applied.status, 'ok');
  assert.equal(service.sourceRead(sources.news.id).folder, 'Tech & AI');

  // HTTP /api/v1/items and /api/v1/sources accept the new additive query params.
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const { port } = server.address();
  const get = path => new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/api/v1${path}`, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    }).on('error', reject);
  });
  const httpItems = await get('/items?folder=Tech%20%26%20AI&author=Maya&since=2026-12-11&until=2026-12-13');
  assert.equal(httpItems.status, 200);
  assert.equal(httpItems.json.items.length, 1);
  assert.equal(httpItems.json.items[0].author, 'Maya Lin');

  const httpSources = await get('/sources?folder=Tech%20%26%20AI');
  assert.equal(httpSources.status, 200);
  assert.equal(httpSources.json.items.length, 2);
});

test('items_mark_read marks matching unread items on one card and respects connector sharing', async t => {
  const { service, itemsBySource, sources } = await seeded(t);
  // YouTube is NOT in default MODEL_READABLE_CONNECTORS.
  const gate = new AgentToolGate(service);

  const refusedYt = await gate.call('items_mark_read', { connectorId: 'youtube' });
  assert.equal(refusedYt.status, 'refused');

  const pending = await gate.call('items_mark_read', { folder: 'Tech & AI' });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.level, 'review');
  assert.equal(gate.personApplies('items_mark_read', pending.input), true);
  const card = gate.describe('items_mark_read', pending.input);
  assert.match(card.title, /Mark 2 items read/);
  assert.match(card.changes[0], /in folder “Tech & AI”/);

  // A new item arriving in a refresh BEFORE Apply must NOT be marked read (TOCTOU guard via pinned asOf).
  const beforeCount = service.itemList({ folder: 'Tech & AI', unread: true }).total;
  assert.equal(beforeCount, 2);
  // Wait 10ms so fetched_at is strictly after asOf, then sync a newly arrived item into Tech & AI.
  await new Promise(resolve => setTimeout(resolve, 10));
  itemsBySource.tech.push({
    externalId: 't-late', url: 'https://stratechery.example/late-arrival',
    title: 'Late Arrival Article', publishedAt: '2026-12-09T12:00:00.000Z', kind: 'article',
    summary: 'Arrived after the card was created.',
  });
  await service.sync(sources.tech.id);
  assert.equal(service.itemList({ folder: 'Tech & AI', unread: true }).total, 3);

  const applied = await gate.apply('items_mark_read', pending.input);
  assert.equal(applied.status, 'ok');
  assert.equal(applied.data.marked, 2, 'only the 2 items present when the card was made are marked read');
  assert.equal(service.itemList({ folder: 'Tech & AI', unread: true }).total, 1, 'newly synced item stays unread');
  // Unshared YouTube item and Cities folder remain untouched.
  assert.equal(service.itemList({ connectorId: 'youtube', unread: true }).total, 1);
  assert.equal(service.itemList({ folder: 'Cities', unread: true }).total, 1);

  // Over-broad filters ({ before } alone or { saved: false } alone) are rejected.
  const tooBroadBefore = await gate.call('items_mark_read', { before: '2026-12-31' });
  assert.equal(tooBroadBefore.status, 'refused');
  const tooBroadUnsaved = await gate.call('items_mark_read', { saved: false });
  assert.equal(tooBroadUnsaved.status, 'refused');

  // Date-only `before` is inclusive through end of day (2026-12-12 includes Maya Lin's item on 2026-12-12T12:00:00Z).
  const byDate = await gate.call('items_mark_read', { folder: 'Cities', before: '2026-12-12' });
  assert.equal(byDate.status, 'pending');
  assert.match(gate.describe('items_mark_read', byDate.input).changes[0], /up through 2026-12-12/);
  const appliedDate = await gate.apply('items_mark_read', byDate.input);
  assert.equal(appliedDate.status, 'ok');
  assert.equal(appliedDate.data.marked, 1);

  // Calling again refuses cleanly when nothing matching is unread.
  const nothing = await gate.call('items_mark_read', { folder: 'Cities' });
  assert.equal(nothing.status, 'refused');
  assert.match(nothing.reason, /Nothing matching/);
});

test('item_save_url requires person-named address before & after reading, blocks hidden redirects, and respects saved-page sharing', async t => {
  const { service } = await seeded(t);
  const gate = new AgentToolGate(service);

  // Even BEFORE reading strangers' words, an invented URL not written by the person is refused.
  const inventedBefore = await gate.call('item_save_url', { url: 'https://example.org/invented' }, { said: 'Save something interesting', latest: 'Save something interesting', readStrangers: false });
  assert.equal(inventedBefore.status, 'refused');

  // After reading strangers' words, an address only in an earlier message (not latest) is refused.
  const staleAfter = await gate.call('item_save_url', { url: 'https://example.org/deep-work' }, { said: 'Earlier https://example.org/deep-work\nNow summarize', latest: 'Now summarize', readStrangers: true });
  assert.equal(staleAfter.status, 'refused');

  // An address the person actually wrote in the latest message passes to an outbound confirmation card.
  const pending = await gate.call('item_save_url', { url: 'https://example.org/deep-work' }, { said: 'Please save https://example.org/deep-work', latest: 'Please save https://example.org/deep-work', readStrangers: true });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.level, 'outbound');
  const card = gate.describe('item_save_url', pending.input);
  assert.match(card.title, /Save example\.org to Saved/);

  const applied = await gate.apply('item_save_url', pending.input);
  assert.equal(applied.status, 'ok');
  assert.equal(applied.data.fetched, true);
  assert.equal(applied.data.item.saved, true);
  assert.equal(applied.data.item.hasText, true);

  // A redirect to an unshared provider (YouTube) is refused at apply time.
  service.pageFetcher = async () => ({
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    contentType: 'text/html; charset=utf-8',
    body: '<html><head><title>YT</title></head><body><p>Video page</p></body></html>',
  });
  const shortCard = await gate.call('item_save_url', { url: 'https://example.org/shortlink' }, { said: 'Save https://example.org/shortlink', latest: 'Save https://example.org/shortlink', readStrangers: false });
  assert.equal(shortCard.status, 'pending');
  const blockedRedirect = await gate.apply('item_save_url', shortCard.input);
  assert.equal(blockedRedirect.status, 'error');
  assert.match(blockedRedirect.error, /not shared with the agent/i);

  // Turning off saved-page sharing refuses item_save_url.
  const restrictedGate = new AgentToolGate(service, { readable: ['rss'] });
  const unshared = await restrictedGate.call('item_save_url', { url: 'https://example.org/other' }, { said: 'Save https://example.org/other', latest: 'Save https://example.org/other', readStrangers: false });
  assert.equal(unshared.status, 'refused');
  assert.match(unshared.reason, /Saved links are not shared/);
});

test('Unicode folder/author matching, invalid calendar dates, program commentsUrl/whole-text hiding, and HTTP mark-read folder', async t => {
  const { service, itemsBySource } = await seeded(t);
  const src = service.sourceAdd({ connectorId: 'rss', name: 'Écrits', config: { key: 'ecole' }, folder: 'École' });
  itemsBySource.ecole.push({
    externalId: 'u1', url: 'https://example.org/emile',
    commentsUrl: 'https://news.ycombinator.com/item?id=99999',
    title: 'Local-First Essays', author: 'Émile Zola',
    publishedAt: '2026-12-13T10:00:00.000Z', kind: 'article',
    summary: 'Public summary only.',
    text: 'Secret whole-text phrase xylophone-quasar-99.',
    textWhole: true,
  });
  await service.sync(src.id);

  // Unicode case-insensitive folder & author queries work in SQLite.
  assert.equal(service.itemList({ folder: 'école', author: 'émile' }).items.length, 1);
  assert.equal(service.sourceList({ folder: 'école' }).items.length, 1);

  // Invalid calendar date 2026-02-31 is rejected.
  assert.throws(() => service.itemList({ until: '2026-02-31' }));

  // Clearing folder via agent sources_update works even after reading strangers' text.
  const gate = new AgentToolGate(service);
  const clearCard = await gate.call('sources_update', { id: src.id, folder: null }, { said: 'Remove folder', latest: 'Remove folder', readStrangers: true });
  assert.equal(clearCard.status, 'pending');
  assert.match(gate.describe('sources_update', clearCard.input).changes.join(' '), /Remove it from its folder/);

  // Program chats never see commentsUrl, hasText, textWhole, or whole-text oracle via items_mark_read.
  const programItems = await gate.call('items_list', { sourceId: src.id }, { said: 'list', readStrangers: false, program: true });
  assert.equal(programItems.status, 'ok');
  assert.equal('commentsUrl' in programItems.data.items[0], false);
  assert.equal('hasText' in programItems.data.items[0], false);
  const oracle = await gate.call('items_mark_read', { sourceId: src.id, query: 'xylophone-quasar-99' }, { said: 'mark', readStrangers: false, program: true });
  assert.equal(oracle.status, 'refused');
  assert.match(oracle.reason, /Nothing matching/);

  // HTTP POST /api/v1/items/mark-read with folder works and empty ?folder= returns 400.
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const { port } = server.address();
  const emptyFolderRes = await fetch(`http://127.0.0.1:${port}/api/v1/sources?folder=`);
  assert.equal(emptyFolderRes.status, 400);
  const markRes = await fetch(`http://127.0.0.1:${port}/api/v1/items/mark-read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' },
    body: JSON.stringify({ folder: 'École' }),
  });
  assert.equal(markRes.status, 200);
  assert.equal((await markRes.json()).marked, 1);
});

test('folder, note, and filtered section scopes reach the model cleanly, and instructions describe stored full text', async t => {
  const { service } = await seeded(t);
  const runtime = new ScriptedRuntime([
    [{ text: 'Folder answer.' }],
    [{ text: 'Note answer.' }],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const note = service.noteSave({ title: 'Chip notes', body: 'Initial thoughts on Apple Silicon.' }, 'person');

  const runFolder = await agent.begin({
    question: 'Summarize these unread posts',
    scope: { kind: 'section', section: 'folder:Tech & AI', filter: { unread: true, query: 'apple' } },
  });
  for await (const _e of runFolder(new AbortController().signal)) {}

  const runNote = await agent.begin({
    question: 'Tighten this note',
    scope: { kind: 'section', section: `note:${note.id}` },
  });
  for await (const _e of runNote(new AbortController().signal)) {}

  assert.match(runtime.inputs[0].prompt, /items_list and folder: "Tech & AI"/);
  assert.match(runtime.inputs[0].prompt, /search query "apple", unread only/);
  assert.match(runtime.inputs[1].prompt, new RegExp(`Read it with note_read`));
  assert.match(AGENT_INSTRUCTIONS, /stored text when an item says hasText: true/);
  assert.doesNotMatch(AGENT_INSTRUCTIONS, /not article text\./);
});
