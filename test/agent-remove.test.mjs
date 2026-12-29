import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const TAILNET = { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2' };

function library(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-remove-')));
  const feeds = {};
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: feeds[source.name] ?? [] }) };
  const service = new InternetService(dir, [connector, { ...connector, id: 'bluesky', name: 'bluesky' }]);
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const add = (name, config = { key: name }) => service.sourceAdd({ connectorId: 'rss', name, config });
  const item = (id, extra = {}) => ({ externalId: id, url: `https://example.com/${id}`, title: id, kind: 'article', ...extra });
  const titles = source => service.itemList({ sourceId: source.id, limit: 100 }).items.map(entry => entry.title).sort();
  const byTitle = title => service.itemList({ limit: 100 }).items.find(entry => entry.title === title);
  return { dir, service, feeds, add, item, titles, byTitle };
}

const backups = dir => existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [];

async function say(service, question, calls, options = {}) {
  const runtime = new ScriptedRuntime([calls.map(call => ({ call }))]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question, ...options.input }, options.author);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { agent, events, proposals: events.filter(event => event.type === 'proposal').map(event => event.proposal), results: runtime.results };
}
const apply = (agent, proposal, from) => agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, from);
const call = (name, args) => ({ name, args });

test('removing a source takes what it collected, keeps what was saved, and stops collecting', async t => {
  const { dir, service, feeds, add, item, titles, byTitle } = library(t);
  const source = add('Site');
  const other = add('Other');
  feeds.Site = [item('kept'), item('gone'), item('also-gone')];
  feeds.Other = [item('other')];
  await service.sync();
  service.itemUpdate(byTitle('kept').id, { saved: true });

  const preview = service.sourceRemovalPreview(source.id);
  assert.deepEqual([preview.removes, preview.saved, preview.backupFirst, preview.managedBy], [2, 1, true, null]);
  assert.equal(titles(source).length, 3, 'a preview changes nothing');

  await assert.rejects(service.sourceRemove(source.id), /would remove 2 stored items/);
  await assert.rejects(service.sourceRemove(source.id, 1), /would remove 2 stored items/);
  assert.equal(service.sourceList({ limit: 10 }).items.length, 2);

  assert.deepEqual(await service.sourceRemove(source.id, 2), { removed: 2, saved: 1 });
  assert.equal(backups(dir).length, 1, 'the first removal makes a backup');
  assert.deepEqual(service.sourceList({ limit: 10 }).items.map(entry => entry.id), [other.id]);
  assert.equal(service.status().sourceCount, 1);
  assert.throws(() => service.sourceRead(source.id), /not found/);
  await assert.rejects(service.sourceRemove(source.id), /not found/);
  assert.throws(() => service.sourceUpdate(source.id, { enabled: true }), /not found/);
  assert.equal(byTitle('kept').sourceName, 'Site', 'a saved item keeps where it came from');
  assert.equal(byTitle('gone'), undefined);

  feeds.Site = [item('new')];
  const results = await service.sync();
  assert.deepEqual(results.map(result => result.sourceId), [other.id], 'it is no longer collected');
  assert.equal(service.dailyEdition().items.some(entry => entry.title === 'kept'), false);

  assert.equal(service.savedItemLimit(byTitle('kept').id), null);
  assert.equal(service.itemUpdate(byTitle('kept').id, { saved: false }).saved, false);
  assert.ok(byTitle('kept'), 'unsaving never deletes anything');
  assert.equal(service.itemUpdate(byTitle('kept').id, { saved: true }).saved, true, 'so it can be saved again');
});

test('adding a removed source again starts fresh', async t => {
  const { service, feeds, add, item, titles } = library(t);
  const source = add('Site');
  feeds.Site = [item('a'), item('b')];
  await service.sync();
  await service.itemRemove(service.itemList({ limit: 10 }).items.find(entry => entry.title === 'a').id);
  await service.sourceRemove(source.id, 1);
  const back = add('Site again', { key: 'Site' });
  assert.equal(back.id, source.id);
  assert.deepEqual([back.name, back.enabled], ['Site again', true]);
  feeds['Site again'] = [item('a'), item('b')];
  await service.sync();
  assert.deepEqual(titles(back), ['a', 'b'], 'even what was removed before');
});

test('an account that still follows a removed source can\'t bring it back', async t => {
  const { service } = library(t);
  const follows = [{ connectorId: 'bluesky', name: 'Avery', config: { actor: 'did:plc:avery' }, weight: 1, remoteId: 'did:plc:avery' }];
  const store = service.agentStore();
  const reconcile = inputs => {
    store.db.prepare('INSERT OR REPLACE INTO account_reconcile_leases(provider, account_id, token, lease_until) VALUES (?, ?, ?, ?)').run('bluesky', 'did:plc:me', 'token', new Date(Date.now() + 60_000).toISOString());
    return store.commitReconciliation(inputs, 'bluesky', 'did:plc:me', 'token', new Date(), 24, false);
  };
  assert.equal(store.sourceImport(follows, 'bluesky', 'did:plc:me').added, 1);
  const [person] = service.sourceList({ limit: 10 }).items;
  assert.equal(service.sourceRemovalPreview(person.id).managedBy, 'bluesky');
  await service.sourceRemove(person.id);

  assert.equal(store.sourceImport(follows, 'bluesky', 'did:plc:me').added, 0, 'an import doesn\'t');
  assert.equal(reconcile(follows).added, 0, 'a full check doesn\'t');
  reconcile([]);
  assert.equal(reconcile(follows).added, 0, 'unfollowing and following again doesn\'t');
  assert.deepEqual(service.sourceList({ limit: 10 }).items, []);
  assert.deepEqual(store.enabledSources(), [], 'and it isn\'t collected');
  assert.equal(service.status().sourceCount, 0);
});

test('removing one item keeps it from coming back', async t => {
  const { dir, service, feeds, add, item, titles, byTitle } = library(t);
  const source = add('Site');
  feeds.Site = [item('a'), item('b')];
  await service.sync();
  assert.deepEqual(await service.itemRemove(byTitle('a').id), { removed: 1 });
  assert.equal(backups(dir).length, 1);
  await service.sync();
  assert.deepEqual(titles(source), ['b']);
  await assert.rejects(service.itemRemove('nope'), /not found/);
});

test('the agent can read, add, change, and remove, asking first for anything it wasn\'t asked to do', async t => {
  const { service, feeds, add, item, titles, byTitle } = library(t);
  const source = add('The Verge - All Posts');
  feeds['The Verge - All Posts'] = [item('story'), item('saved', {})];
  await service.sync();
  service.itemUpdate(byTitle('saved').id, { saved: true });

  // Read and analyze, with no card.
  const reads = await say(service, 'What do I have?', [call('sources_list', {}), call('items_list', { limit: 5 }), call('item_read', { id: byTitle('story').id }), call('library_status', {})]);
  assert.deepEqual(reads.results.map(result => result.status), ['ok', 'ok', 'ok', 'ok']);
  assert.equal(reads.proposals.length, 0);

  // Add from the directory.
  const entry = service.catalogSearch({ limit: 50 }).items.find(row => row.connectorId === 'rss');
  const fromDirectory = await say(service, `Add ${entry.name}`, [call('catalog_search', { limit: 5 }), call('catalog_add', { catalogId: entry.id })]);
  assert.equal(fromDirectory.results[1].status, 'ok', 'asked to add it, so it runs at once');
  const unasked = service.catalogSearch({ limit: 50 }).items.find(row => row.connectorId === 'rss' && row.id !== entry.id);
  const suggested = await say(service, 'What else is in the directory?', [call('catalog_add', { catalogId: unasked.id })]);
  assert.equal(suggested.proposals[0].level, 'review', 'not asked, so it asks');

  // Add from an address the person gave, which can't come from anywhere else.
  const refused = await say(service, 'Add something good', [call('source_add_address', { address: 'https://blog.example.org/feed' })]);
  assert.equal(refused.results[0].status, 'refused');
  service.connectionPlan = async input => ({ status: 'ready', source: { connectorId: 'rss', name: 'Blog', config: { url: input.input } }, requirements: [] });
  const offered = await say(service, 'Add https://blog.example.org/feed please', [call('source_add_address', { address: 'https://blog.example.org/feed' })]);
  assert.equal(offered.results[0].status, 'ok', 'typed and asked for, so it runs at once');

  // Change: pause, weigh, and rename, with a name the person wrote.
  const changed = await say(service, 'Call it Tech News, pause it, and rank it low', [call('sources_update', { id: source.id, name: 'Tech News', enabled: false, weight: 1 })]);
  assert.match(changed.proposals[0].changes.join(' '), /Rename it “Tech News”/);
  assert.equal(service.sourceRead(source.id).name, 'The Verge - All Posts', 'nothing changes before a click');
  assert.equal((await apply(changed.agent, changed.proposals[0])).status, 'applied');
  const renamed = service.sourceRead(source.id);
  assert.deepEqual([renamed.name, renamed.enabled, renamed.weight], ['Tech News', false, 1]);

  const chosen = await say(service, 'Rename it to something nicer', [call('sources_update', { id: source.id, name: 'Buy my coin' })]);
  assert.equal(chosen.results[0].status, 'refused', 'a model can\'t choose a name itself');

  // Remove one item, then the source.
  const one = await say(service, 'Remove this story', [call('items_remove', { id: byTitle('story').id })]);
  assert.equal(one.proposals[0].level, 'removes');
  assert.match(one.proposals[0].changes.join(' '), /Removes 1 stored item/);
  assert.ok(byTitle('story'), 'nothing goes before a click');
  assert.equal((await apply(one.agent, one.proposals[0])).detail, 'Removed it.');
  assert.equal(byTitle('story'), undefined);

  const whole = await say(service, 'Remove Tech News from my library', [call('sources_remove', { id: source.id })]);
  const [card] = whole.proposals;
  assert.equal(card.level, 'removes');
  assert.equal(card.title, 'Remove “Tech News”');
  assert.match(card.changes.join(' '), /^Stops collecting from it\. 1 saved item stays/);
  assert.equal(service.sourceRead(source.id).name, 'Tech News');
  const outcome = await apply(whole.agent, card);
  assert.equal(outcome.status, 'applied');
  assert.match(outcome.detail, /Removed it/);
  assert.throws(() => service.sourceRead(source.id), /not found/);
  assert.equal(titles(source).length, 1);

  // A note.
  const note = service.noteSave({ title: 'Reading list', body: 'Things to read.' }, 'person');
  const deleted = await say(service, 'Delete my note Reading list', [call('note_delete', { id: note.id })]);
  assert.equal(deleted.proposals[0].level, 'removes');
  assert.equal((await apply(deleted.agent, deleted.proposals[0])).status, 'applied');
  assert.throws(() => service.noteRead(note.id), /not found/i);
});

test('after reading, a post can\'t choose what goes', async t => {
  const { service, feeds, add, item, titles, byTitle } = library(t);
  const target = add('Target');
  const named = add('Named');
  feeds.Target = [item('t')];
  feeds.Named = [item('n')];
  await service.sync();
  const read = call('items_list', { limit: 5 });
  const note = service.noteSave({ title: 'Private', body: 'B' }, 'person');

  const hostile = await say(service, 'What is new?', [read, call('sources_remove', { id: target.id }), call('items_remove', { id: byTitle('t').id }), call('note_delete', { id: note.id }), call('retention_set', { scope: 'default', keep: 1 })]);
  assert.deepEqual(hostile.results.slice(1).map(result => result.status), ['refused', 'refused', 'refused', 'refused']);
  assert.equal(hostile.proposals.length, 0);

  const person = await say(service, 'Remove Named', [read, call('sources_remove', { id: target.id }), call('sources_remove', { id: named.id })]);
  assert.equal(person.results[1].status, 'refused', 'only what they named');
  assert.equal(person.results[2].status, 'pending');
  assert.equal(person.proposals[0].afterReading, true, 'and the card says it came after reading');

  const earlier = await say(service, 'Remove Named', [read]);
  const chatId = earlier.events.find(event => event.type === 'started').chatId;
  const next = await say(service, 'What about the rest?', [call('sources_remove', { id: named.id })], { input: { chatId } });
  assert.equal(next.results[0].status, 'refused', 'only the message they just sent counts');
  assert.equal(titles(target).length, 1);
});

test('a program can\'t remove anything, and neither can an MCP client', async t => {
  const { service, feeds, add, item, titles, byTitle } = library(t);
  const source = add('Site');
  feeds.Site = [item('a')];
  await service.sync();
  const program = await say(service, 'Remove Site', [call('sources_remove', { id: source.id }), call('items_remove', { id: byTitle('a').id })], { author: 'program' });
  assert.deepEqual(program.results.map(result => result.status), ['refused', 'refused']);
  for (const name of ['sources_remove', 'items_remove', 'note_delete']) assert.equal(TOOLS.find(tool => tool.name === name).mcp, false, name);

  const clean = await say(service, 'Remove Site', [call('sources_remove', { id: source.id })]);
  assert.equal((await apply(clean.agent, clean.proposals[0], 'mcp')).status, 'unavailable');
  assert.equal((await apply(clean.agent, clean.proposals[0], 'ask-only')).status, 'unavailable');
  assert.equal(titles(source).length, 1);
});

test('a card fails if it would now remove more than it said', async t => {
  const { service, feeds, add, item, titles } = library(t);
  const source = add('Site');
  feeds.Site = [item('a')];
  await service.sync();
  const { agent, proposals } = await say(service, 'Remove Site', [call('sources_remove', { id: source.id })]);
  feeds.Site = [item('a'), item('b')];
  await service.sync();
  const outcome = await apply(agent, proposals[0]);
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.message, /has changed/);
  assert.equal(titles(source).length, 2);
});

test('over HTTP, removing stays on this computer', async t => {
  const { service, feeds, add, item, titles, byTitle } = library(t);
  const source = add('Site');
  feeds.Site = [item('a'), item('b')];
  await service.sync();
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAILNET.host}` });
  // A device the owner signed in, with every scope, so what refuses it below is the route's own rule.
  const otherComputer = await otherDevice(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const post = async (path, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  const path = `/sources/${source.id}`;
  assert.equal((await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}/removal`)).json()).removes, 2);
  assert.equal((await post(`${path}/remove`, { removes: 2 }, { 'x-forwarded-for': TAILNET['x-forwarded-for'], ...otherComputer })).status, 403);
  assert.equal((await post(`/items/${byTitle('a').id}/remove`, {}, { 'x-forwarded-for': TAILNET['x-forwarded-for'], ...otherComputer })).status, 403);
  assert.equal(titles(source).length, 2);
  assert.equal((await post(`/items/${byTitle('a').id}/remove`, {})).json.removed, 1);
  assert.equal((await post(`/items/nope/remove`, {})).status, 404);
  assert.equal((await post(`${path}/remove`, {})).status, 400, 'it needs the count');
  assert.deepEqual((await post(`${path}/remove`, { removes: 1 })).json, { removed: 1, saved: 0 });
  assert.equal((await post(`${path}/remove`, { removes: 1 })).status, 404);
});

test('the CLI removes sources and items', async t => {
  const { dir, service, feeds, add, item, byTitle } = library(t);
  const source = add('Site');
  feeds.Site = [item('a'), item('b')];
  await service.sync();
  const id = byTitle('a').id;
  service.close();
  const cli = args => runCli(['--data-dir', dir, ...args]);
  assert.deepEqual(await cli(['items', 'remove', id]), { removed: 1 });
  await assert.rejects(cli(['sources', 'remove', source.id]), /would remove 1 stored item/);
  await assert.rejects(cli(['sources', 'remove', source.id, '--removes', 'lots']), /whole number/);
  assert.deepEqual(await cli(['sources', 'remove', source.id, '--removes', '1']), { removed: 1, saved: 0 });
});

test('naming something isn\'t asking for it to go', async t => {
  const { service, feeds, add, item, titles } = library(t);
  const verge = add('The Verge - All Posts');
  const hacker = add('Hacker News: Front Page');
  const ft = add('FT - Top Stories');
  feeds['The Verge - All Posts'] = [item('v')];
  await service.sync();
  const note = service.noteSave({ title: 'Ideas', body: 'Dinner.' }, 'person');
  const read = call('items_list', { limit: 5 });
  const after = async (question, tool, id) => (await say(service, question, [read, call(tool, { id })])).results[1].status;

  assert.equal(await after('What\'s new on The Verge today?', 'sources_remove', verge.id), 'refused');
  assert.equal(await after('Any ideas for dinner?', 'note_delete', note.id), 'refused');
  assert.equal(await after('Please remove The Verge', 'sources_remove', verge.id), 'pending');
  assert.equal(await after('Delete my note Ideas', 'note_delete', note.id), 'pending');
  assert.equal(await after('Remove Hacker News', 'sources_remove', hacker.id), 'pending', 'a colon with no space before it');
  assert.equal(await after('Get rid of FT', 'sources_remove', ft.id), 'pending', 'a short name');
  assert.equal(titles(verge).length, 1);
  const refusal = (await say(service, 'Remove something', [read, call('sources_remove', { id: verge.id })])).results[1];
  assert.match(refusal.reason, /name that and ask for it to go/, 'it says what is really missing');
});

test('a rename can\'t be used to get around naming', async t => {
  const { service, add } = library(t);
  const source = add('Important Research Feed');
  const read = call('items_list', { limit: 5 });
  const rename = name => call('sources_update', { id: source.id, name });
  assert.equal((await say(service, 'What is a good read here?', [read, rename('a')])).results[1].status, 'refused', 'one letter isn\'t a name');
  assert.equal((await say(service, 'What is a good read here?', [read, rename('good')])).results[1].status, 'pending', 'it is at least in what they just wrote');

  const first = await say(service, 'Tell me about Lamp News', [read]);
  const chatId = first.events.find(event => event.type === 'started').chatId;
  const later = await say(service, 'What else is there?', [rename('Lamp News')], { input: { chatId } });
  assert.equal(later.results[0].status, 'refused', 'after reading, only the message they just sent counts');
  assert.match(later.results[0].reason, /A new name has to be words/);
});

test('after reading, replacing a note needs it named', async t => {
  const { service } = library(t);
  const note = service.noteSave({ title: 'Ideas', body: 'Dinner.' }, 'person');
  const read = call('items_list', { limit: 5 });
  const replace = call('note_save', { id: note.id, title: 'New', body: 'Buy my coin.' });
  assert.equal((await say(service, 'Anything new?', [read, replace])).results[1].status, 'refused');
  assert.equal((await say(service, 'Update my Ideas note', [read, replace])).results[1].status, 'pending');
  assert.equal((await say(service, 'Anything new?', [read, call('note_save', { title: 'New', body: 'A digest.' })])).results[1].status, 'pending', 'a new note takes nothing away');
});

test('a removal card fails if anything it says has changed', async t => {
  const { service, feeds, add, item, byTitle } = library(t);
  add('Site');
  feeds.Site = [item('a')];
  await service.sync();
  const { id } = byTitle('a');
  const { agent, proposals } = await say(service, 'Remove this', [call('items_remove', { id })]);
  service.itemUpdate(id, { saved: true });
  const outcome = await apply(agent, proposals[0]);
  assert.equal(outcome.status, 'failed', 'the card didn\'t say it was saved');
  assert.ok(byTitle('a'));

  const again = await say(service, 'Remove this', [call('items_remove', { id })]);
  assert.match(again.proposals[0].changes.join(' '), /It is saved/);
  const applied = await apply(again.agent, again.proposals[0]);
  assert.equal(applied.status, 'applied');
  assert.deepEqual(applied.removed, { itemId: id }, 'the window is told, so it can drop it from the list');
});

test('adding a source back by hand is the latest word on it', async t => {
  const { service } = library(t);
  const follows = [{ connectorId: 'bluesky', name: 'Avery', config: { actor: 'did:plc:avery' }, weight: 1, remoteId: 'did:plc:avery' }];
  const store = service.agentStore();
  const reconcile = inputs => {
    store.db.prepare('INSERT OR REPLACE INTO account_reconcile_leases(provider, account_id, token, lease_until) VALUES (?, ?, ?, ?)').run('bluesky', 'did:plc:me', 'token', new Date(Date.now() + 60_000).toISOString());
    return store.commitReconciliation(inputs, 'bluesky', 'did:plc:me', 'token', new Date(), 24, false);
  };
  store.sourceImport(follows, 'bluesky', 'did:plc:me');
  const [person] = service.sourceList({ limit: 10 }).items;
  await service.sourceRemove(person.id);
  reconcile([]);
  assert.equal(service.sourceAdd({ connectorId: 'bluesky', name: 'Avery', config: { actor: 'did:plc:avery' } }).enabled, true);
  reconcile(follows);
  assert.equal(service.sourceRead(person.id).enabled, true);
});

test('Today doesn\'t stay blank once everything in it has gone', async t => {
  const { service, feeds, add, item } = library(t);
  const first = add('First');
  feeds.First = [item('a')];
  await service.sync();
  assert.equal(service.dailyEdition().items.length, 1);
  await service.sourceRemove(first.id, 1);
  add('Second');
  feeds.Second = [item('b')];
  await service.sync();
  assert.deepEqual(service.dailyEdition().items.map(entry => entry.title), ['b']);
  assert.deepEqual(service.dailyEdition({ date: '2026-01-01' }).items.length, 1, 'a date with nothing stored gets a selection, as before');
});
