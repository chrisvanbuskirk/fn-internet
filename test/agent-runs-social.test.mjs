import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { createXConnector } from '../dist/connectors/x.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const TOKEN = 'fixture-agent-token-0123456789abcdef';
const redirect = 'http://127.0.0.1:4317/api/v1/accounts/x/callback';

/** A library with X connected through stand-ins, and three synthetic people. Nothing here can reach a provider. */
async function library(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-agent-social-')));
  const state = { now: Date.parse('2026-11-10T18:00:00Z'), paid: [] };
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'owner', name: 'Owner' } };
    state.paid.push(url.pathname);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const sync = async () => ({ items: [] });
  const connectors = [{ ...createXConnector(api), sync }, { id: 'bluesky', name: 'Bluesky', description: 'Synthetic', configSchema: z.looseObject({}), sync }, { id: 'rss', name: 'Feed', description: 'Synthetic', configSchema: z.looseObject({}), sync }];
  const service = new InternetService(dir, connectors, { now: () => state.now, apiFetcher: api, tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'private-x-access', refresh_token: 'private-x-refresh', expires_in: 360_000, scope: 'tweet.read users.read follows.read offline.access' }) });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const start = service.accountAuthorize('x', redirect);
  await service.accountCallback('x', { state: start.state, code: 'fixture-code' }, redirect);
  state.paid.length = 0;
  const ada = service.sourceAdd({ connectorId: 'x', name: 'Ada Example', config: { username: 'ada_example', limit: 10 } });
  const linus = service.sourceAdd({ connectorId: 'x', name: 'Linus Example', config: { username: 'linus_example', limit: 10 } });
  const grace = service.sourceAdd({ connectorId: 'bluesky', name: 'Grace Example', config: { actor: 'did:plc:graceexample' } });
  const site = service.sourceAdd({ connectorId: 'rss', name: 'A website', config: { url: 'https://example.com/feed' } });
  return { service, state, ada, linus, grace, site };
}

/** One message from a person, or a program, answered by a model that makes these calls. */
async function say(service, question, calls, author = 'person') {
  const runtime = new ScriptedRuntime([calls.map(call => ({ call }))]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question }, author);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { agent, runtime, events, results: runtime.results, proposals: events.filter(event => event.type === 'proposal').map(event => event.proposal), undos: events.filter(event => event.type === 'undo').map(event => event.undo) };
}

const collecting = (service, id) => service.sourceRead(id).enabled;
const favorite = (service, id) => service.person(id).favorite;

test('quieting people the person just named happens at once, with one Undo that puts everyone back', async t => {
  const { service, state, ada, linus } = await library(t);
  const { proposals, undos, results } = await say(service, 'Quiet @ada_example and @linus_example please', [{ name: 'people_set', args: { ids: [ada.id, linus.id], quiet: true } }]);
  assert.equal(proposals.length, 0, 'no card');
  assert.equal(collecting(service, ada.id), false);
  assert.equal(collecting(service, linus.id), false);
  assert.equal(undos.length, 1);
  assert.equal(undos[0].text, 'Quieted Ada Example, Linus Example.');
  assert.equal(results[0].status, 'ok');
  assert.equal(results[0].data.undo, undefined, 'what takes it back never reaches the model');
  assert.ok(!JSON.stringify(results).includes(undos[0].id));

  assert.deepEqual(service.undo(undos[0].id), { undone: 'Changed Ada Example, Linus Example.' });
  assert.equal(collecting(service, ada.id), true);
  assert.equal(collecting(service, linus.id), true);
  assert.throws(() => service.undo(undos[0].id), /no longer be taken back/, 'an Undo works once');
  assert.deepEqual(state.paid, [], 'nothing asked X for anything');
});

test('a favorite for someone named by their whole name happens at once, on any network', async t => {
  const { service, grace } = await library(t);
  const { proposals, undos } = await say(service, 'Make Grace Example a favorite', [{ name: 'people_set', args: { ids: [grace.id], favorite: true } }]);
  assert.equal(proposals.length, 0);
  assert.equal(favorite(service, grace.id), true);
  assert.equal(undos[0].text, 'Made Grace Example a favorite.');
  service.undo(undos[0].id);
  assert.equal(favorite(service, grace.id), false);
});

test('someone the message did not name gets a card that lists everyone, and nothing changes', async t => {
  const { service, ada, linus } = await library(t);
  for (const question of ['Quiet the noisy ones', 'Quiet @ada_example and that other person', 'Quiet Ada', 'What does @ada_example and @linus_example post about?']) {
    const { proposals, undos } = await say(service, question, [{ name: 'people_set', args: { ids: [ada.id, linus.id], quiet: true } }]);
    assert.equal(undos.length, 0, question);
    assert.equal(proposals.length, 1, question);
    assert.equal(proposals[0].level, 'review');
    assert.equal(proposals[0].title, 'Quiet 2 people');
    assert.match(proposals[0].changes.join(' '), /“Ada Example” \(@ada_example\) on X\./);
    assert.match(proposals[0].changes.join(' '), /“Linus Example” \(@linus_example\) on X\./);
    assert.match(proposals[0].changes.join(' '), /X still charges for a quieted person's posts/);
    assert.equal(collecting(service, ada.id), true, question);
    assert.equal(collecting(service, linus.id), true, question);
  }
});

test('a card for people still applies when the person clicks it', async t => {
  const { service, ada } = await library(t);
  const { agent, proposals } = await say(service, 'Make my noisiest follow a favorite', [{ name: 'people_set', args: { ids: [ada.id], favorite: true } }]);
  const outcome = await agent.decide(proposals[0].id, { digest: proposals[0].digest, decision: 'apply' });
  assert.equal(outcome.status, 'applied', JSON.stringify(outcome));
  assert.equal(favorite(service, ada.id), true);
});

test('a program or an automation naming people still gets a card', async t => {
  const { service, ada } = await library(t);
  for (const author of ['program', 'automation']) {
    const { proposals, undos } = await say(service, 'Quiet @ada_example', [{ name: 'people_set', args: { ids: [ada.id], quiet: true } }], author);
    assert.equal(undos.length, 0, author);
    assert.equal(proposals.length, 1, author);
    assert.equal(collecting(service, ada.id), true, author);
  }
});

test('names read from a list do not stand in for the person naming them', async t => {
  const { service, ada, linus } = await library(t);
  // The model reads everyone's names, then tries to quiet two people when the person named one.
  const steered = await say(service, 'Quiet @ada_example', [{ name: 'people_list', args: {} }, { name: 'people_set', args: { ids: [ada.id, linus.id], quiet: true } }]);
  assert.equal(steered.results[0].status, 'ok');
  assert.deepEqual(steered.results[0].data.people.map(person => person.name).sort(), ['Ada Example', 'Grace Example', 'Linus Example']);
  assert.equal(steered.undos.length, 0);
  assert.equal(steered.proposals.length, 1, 'a card, because Linus was not named');
  assert.equal(collecting(service, linus.id), true);

  // Reading the list first is how it finds them, so it doesn't cost the person their one sentence.
  const asked = await say(service, 'Quiet @ada_example', [{ name: 'people_list', args: { query: 'ada' } }, { name: 'people_set', args: { ids: [ada.id], quiet: true } }]);
  assert.equal(asked.proposals.length, 0);
  assert.equal(collecting(service, ada.id), false);
});

test('people_set refuses what is not a person, and resuming someone on X', async t => {
  const { service, ada, site } = await library(t);
  const notPerson = await say(service, 'Make A website a favorite', [{ name: 'people_set', args: { ids: [site.id], favorite: true } }]);
  assert.equal(notPerson.results[0].status, 'refused');
  assert.equal(notPerson.proposals.length, 0);

  service.sourceUpdate(ada.id, { enabled: false });
  const resume = await say(service, 'Stop quieting @ada_example', [{ name: 'people_set', args: { ids: [ada.id], quiet: false } }]);
  assert.equal(resume.results[0].status, 'refused');
  assert.match(resume.results[0].reason, /can cost money/);
  assert.equal(collecting(service, ada.id), false, 'X stays paused until a cost card says what it charges');
  assert.throws(() => service.peopleSet({ ids: [ada.id], quiet: false }), /can cost money/, 'the core refuses it too');

  const tooMany = await say(service, 'Quiet @ada_example', [{ name: 'people_set', args: { ids: Array.from({ length: 26 }, (_, index) => `source-${index}`), quiet: true } }]);
  assert.equal(tooMany.results[0].status, 'refused');
});

test('a hidden word the person just wrote is added at once, leaving the others, and Undo takes only it back', async t => {
  const { service, state } = await library(t);
  service.xFeedConfigure({ ...xFeedSettings.parse({}), mutedWords: ['spoilers'], interests: ['maps'] });
  const { proposals, undos, results } = await say(service, 'Hide posts about elections on X', [{ name: 'x_words', args: { list: 'hidden', add: ['elections'] } }]);
  assert.equal(proposals.length, 0);
  assert.deepEqual(service.xFeed().settings.mutedWords, ['spoilers', 'elections']);
  assert.deepEqual(service.xFeed().settings.interests, ['maps']);
  assert.equal(undos[0].text, 'Added “elections” to X hidden words.');
  assert.deepEqual(results[0].data, { list: 'hidden', added: ['elections'], removed: [], total: 2 });

  const taken = await say(service, 'Stop hiding spoilers, and add typography as a topic', [{ name: 'x_words', args: { list: 'hidden', remove: ['Spoilers'] } }, { name: 'x_words', args: { list: 'topics', add: ['typography'] } }]);
  assert.equal(taken.undos.length, 2);
  assert.deepEqual(service.xFeed().settings.mutedWords, ['elections']);
  assert.deepEqual(service.xFeed().settings.interests, ['maps', 'typography']);

  service.undo(undos[0].id);
  assert.deepEqual(service.xFeed().settings.mutedWords, [], 'undoing only takes back elections without erasing the later removal of spoilers');
  service.undo(taken.undos[0].id);
  assert.deepEqual(service.xFeed().settings.mutedWords, ['spoilers'], 'undoing the removal restores spoilers');
  assert.deepEqual(service.xFeed().settings.interests, ['maps', 'typography']);
  assert.equal(service.xFeed().settings.enabled, false, 'collection was never touched');
  assert.deepEqual(state.paid, []);
});

test('a word the person never wrote is refused, so a post cannot choose what gets hidden', async t => {
  const { service } = await library(t);
  const { proposals, undos, results } = await say(service, 'Tidy up my X feed', [{ name: 'x_words', args: { list: 'hidden', add: ['competitor'] } }]);
  assert.equal(results[0].status, 'refused');
  assert.equal(proposals.length, 0);
  assert.equal(undos.length, 0);
  assert.deepEqual(service.xFeed().settings.mutedWords, []);

  // After the chat has read strangers' words, an earlier message no longer counts: only the one they just sent.
  const runtime = new ScriptedRuntime([[{ call: { name: 'people_list', args: {} } }], [{ call: { name: 'x_words', args: { list: 'hidden', add: ['elections'] } } }]]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const events = [];
  const first = await agent.begin({ question: 'Who do I follow? I may hide elections later.' });
  for await (const event of first(new AbortController().signal)) events.push(event);
  const second = await agent.begin({ question: 'Go ahead', chatId: first.chatId });
  for await (const event of second(new AbortController().signal)) events.push(event);
  assert.equal(runtime.results[1].status, 'refused');
  assert.deepEqual(service.xFeed().settings.mutedWords, []);
});

test('a program cannot choose a word, and the lists have a limit', async t => {
  const { service } = await library(t);
  // A program's words aren't the person's, so there's nothing for a word to be found in.
  const { proposals, undos, results } = await say(service, 'Hide elections', [{ name: 'x_words', args: { list: 'hidden', add: ['elections'] } }], 'program');
  assert.equal(results[0].status, 'refused');
  assert.equal(undos.length, 0);
  assert.equal(proposals.length, 0);
  assert.deepEqual(service.xFeed().settings.mutedWords, []);

  for (const batch of [0, 1, 2]) service.xWords({ list: 'hidden', add: Array.from({ length: 10 }, (_, index) => `word${batch}${index}`) });
  assert.equal(service.xFeed().settings.mutedWords.length, 30);
  assert.throws(() => service.xWords({ list: 'hidden', add: ['one-too-many'] }), /up to 30 hidden words/);
  assert.equal(service.xFeed().settings.mutedWords.length, 30);
});

test('x_feed_status says how X is doing and what it counted, with no words or names', async t => {
  const { service } = await library(t);
  service.xFeedConfigure({ ...xFeedSettings.parse({}), mutedWords: ['private-muted-word'], interests: ['private-topic'] });
  const { results } = await say(service, 'How is X doing?', [{ name: 'x_feed_status', args: {} }]);
  const status = results[0].data;
  assert.deepEqual(status.spent, { last7DaysMicros: 0, last30DaysMicros: 0 });
  assert.equal(status.connected, true);
  assert.equal(status.settings.mutedWords, 1);
  assert.equal(status.lastAttemptAt, null);
  assert.ok(!JSON.stringify(status).includes('private-'));
});

test('Undo over HTTP needs the agent token, works once, and never names another change', async t => {
  const { service, ada } = await library(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const instance = createWebServer(service, { agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => instance.listening ? closeWebServer(instance) : undefined);
  const { port } = instance.address();
  const call = (body, headers = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: '/api/v1/agent/undo', method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1', ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
  const { undo } = service.peopleSet({ ids: [ada.id], quiet: true });
  assert.equal((await call({ id: undo })).status, 403, 'no token');
  assert.equal(collecting(service, ada.id), false);
  assert.notEqual((await call({ id: 'not-an-id' }, { 'x-fn-internet-agent': TOKEN })).status, 200);
  const done = await call({ id: undo }, { 'x-fn-internet-agent': TOKEN });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(collecting(service, ada.id), true);
  assert.notEqual((await call({ id: undo }, { 'x-fn-internet-agent': TOKEN })).status, 200, 'once');
});

test('one name on two networks only counts with the network after it', async t => {
  const { service, ada, linus } = await library(t);
  const adaOnBluesky = service.sourceAdd({ connectorId: 'bluesky', name: 'Ada Example', config: { actor: 'did:plc:adaexample' } });
  assert.deepEqual(service.personNamings(ada.id), ['@ada_example', 'Ada Example on X']);
  assert.deepEqual(service.personNamings(adaOnBluesky.id), ['Ada Example on Bluesky'], 'no post has given a handle yet');
  assert.deepEqual(service.personNamings(linus.id), ['@linus_example', 'Linus Example'], 'nobody shares these');

  // The name alone could be either of them, so it's a card, whichever one the model picked.
  for (const id of [ada.id, adaOnBluesky.id]) {
    const { proposals, undos } = await say(service, 'Quiet Ada Example', [{ name: 'people_set', args: { ids: [id], quiet: true } }]);
    assert.equal(undos.length, 0);
    assert.equal(proposals.length, 1);
    assert.match(proposals[0].changes[0], id === ada.id ? /on X\.$/ : /on Bluesky\.$/, 'the card says which network');
  }
  // The person named X's handle and the model picked the Bluesky one.
  const wrong = await say(service, 'Quiet @ada_example', [{ name: 'people_set', args: { ids: [adaOnBluesky.id], quiet: true } }]);
  assert.equal(wrong.proposals.length, 1);
  assert.equal(collecting(service, adaOnBluesky.id), true);
  // And the network they wrote isn't the one the model picked.
  const other = await say(service, 'Quiet Ada Example on X', [{ name: 'people_set', args: { ids: [adaOnBluesky.id], quiet: true } }]);
  assert.equal(other.proposals.length, 1);
  assert.equal(collecting(service, adaOnBluesky.id), true);

  const right = await say(service, 'Quiet Ada Example on Bluesky', [{ name: 'people_set', args: { ids: [adaOnBluesky.id], quiet: true } }]);
  assert.equal(right.proposals.length, 0);
  assert.equal(collecting(service, adaOnBluesky.id), false);
  assert.equal(collecting(service, ada.id), true, 'the one on X is untouched');
});

test('a handle that is someone else\'s name needs its network too', async t => {
  const { service, linus } = await library(t);
  service.sourceAdd({ connectorId: 'bluesky', name: 'linus_example', config: { actor: 'did:plc:linusexample' } });
  assert.deepEqual(service.personNamings(linus.id), ['@linus_example on X', 'Linus Example']);
  const bare = await say(service, 'Quiet @linus_example', [{ name: 'people_set', args: { ids: [linus.id], quiet: true } }]);
  assert.equal(bare.proposals.length, 1);
  const full = await say(service, 'Quiet @linus_example on X', [{ name: 'people_set', args: { ids: [linus.id], quiet: true } }]);
  assert.equal(full.proposals.length, 0);
  assert.equal(collecting(service, linus.id), false);
});

test('typing @ offers people from every network, with what to write for each', async t => {
  const { service, ada, linus, grace } = await library(t);
  const adaOnBluesky = service.sourceAdd({ connectorId: 'bluesky', name: 'Ada Example', config: { actor: 'did:plc:adaexample' } });
  const typed = service.peopleMentions({ query: 'ada' }).items;
  assert.deepEqual(typed.map(person => [person.id, person.network, person.mention]), [
    [ada.id, 'x', '@ada_example'],
    [adaOnBluesky.id, 'bluesky', 'Ada Example on Bluesky'],
  ], 'a handle that starts with it comes first');
  assert.deepEqual(service.peopleMentions({ query: '@ADA' }).items.map(person => person.id), typed.map(person => person.id), 'the @ and capitals make no difference');
  assert.deepEqual(service.peopleMentions({ query: 'example' }).items.map(person => person.name), ['Ada Example', 'Ada Example', 'Grace Example', 'Linus Example'], 'a word in a name');
  assert.deepEqual(service.peopleMentions({ query: 'nobody-at-all' }).items, []);

  service.personFavorite(linus.id, true);
  assert.equal(service.peopleMentions({}).items[0].id, linus.id, 'a bare @ starts with favorites');
  assert.equal(service.peopleMentions({ query: 'example' }).items[0].id, linus.id, 'and a favorite leads among equals');
  assert.equal(service.peopleMentions({ limit: 2 }).items.length, 2);
  assert.ok(!service.peopleMentions({}).items.some(person => person.name === 'A website'), 'only people');

  // Whatever the list writes is what the gate accepts, so picking from it is enough.
  for (const person of service.peopleMentions({ query: 'example', limit: 10 }).items) {
    const { proposals, undos } = await say(service, `Make ${person.mention} a favorite`, [{ name: 'people_set', args: { ids: [person.id], favorite: true } }]);
    assert.equal(proposals.length, 0, person.mention);
    assert.equal(undos.length, 1, person.mention);
  }
  assert.equal(favorite(service, grace.id), true);
});

test('the mention list is served to the window, and only reads', async t => {
  const { service, state, ada } = await library(t);
  const instance = createWebServer(service, {});
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => instance.listening ? closeWebServer(instance) : undefined);
  const { port } = instance.address();
  const get = path => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: `/api/v1${path}` }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    }).on('error', reject);
  });
  const found = await get('/people/mentions?query=ada&limit=3');
  assert.equal(found.status, 200);
  assert.deepEqual(found.json.items, [{ id: ada.id, network: 'x', name: 'Ada Example', handle: 'ada_example', avatar: false, favorite: false, mention: '@ada_example' }]);
  assert.equal((await get('/people/mentions?limit=11')).status, 400);
  assert.equal((await get('/people/mentions?network=x')).status, 400, 'it takes only what it uses');
  assert.deepEqual(state.paid, []);
});

test('a card asks for the act by name: a person is quieted, anything else is paused, and several changes are a list', async t => {
  const { service, ada, linus, grace, site } = await library(t);
  const cardFor = async (name, args) => {
    const { proposals } = await say(service, 'What would you change here?', [{ name, args }]);
    assert.equal(proposals.length, 1, JSON.stringify(args));
    return proposals[0];
  };
  const quiet = await cardFor('sources_update', { id: grace.id, enabled: false });
  assert.equal(quiet.title, 'Quiet “Grace Example”');
  assert.deepEqual(quiet.changes, ['Their posts are hidden here. Nothing stored is removed, and nothing changes on the network.']);
  assert.match((await cardFor('sources_update', { id: ada.id, enabled: false })).changes.join(' '), /X still charges for a quieted person's posts/);
  const pause = await cardFor('sources_update', { id: site.id, enabled: false });
  assert.equal(pause.title, 'Pause “A website”');
  assert.deepEqual(pause.changes, ['Its stored items stay in the library.']);
  const both = await cardFor('sources_update', { id: grace.id, enabled: false, weight: 3 });
  assert.equal(both.title, 'Change “Grace Example”');
  assert.deepEqual(both.changes, ['Quiet them. Their posts are hidden here. Nothing stored is removed, and nothing changes on the network.', 'Set its ranking weight to 3.']);
  assert.equal((await cardFor('sources_update', { id: site.id, folder: null })).title, 'Take “A website” out of its folder');

  for (const [args, title] of [
    [{ ids: [grace.id], quiet: true }, 'Quiet “Grace Example”'],
    [{ ids: [grace.id], quiet: false }, 'Stop quieting “Grace Example”'],
    [{ ids: [grace.id], favorite: true }, 'Make “Grace Example” a favorite'],
    [{ ids: [ada.id, linus.id], favorite: true }, 'Make 2 people favorites'],
    [{ ids: [ada.id, linus.id], favorite: false, quiet: true }, 'Take 2 people out of favorites and quiet them'],
  ]) assert.equal((await cardFor('people_set', args)).title, title);

  for (const [args, title] of [
    [{ theme: 'dark' }, 'Switch to dark'],
    [{ theme: 'system' }, 'Follow the system appearance'],
    [{ textSize: 125 }, 'Change the text size'],
    [{ keepRunning: false }, 'Stop running in the background'],
    [{ refreshEnabled: false }, 'Turn scheduled work off'],
    [{ theme: 'dark', textSize: 125 }, 'Change how the app runs'],
  ]) assert.equal((await cardFor('app_settings', args)).title, title);

  // Words from an earlier message get a card. One word is in the title and isn't said twice.
  const words = async args => {
    const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[], [{ call: { name: 'x_words', args } }]])] });
    const events = [];
    const turn = async input => { for await (const event of (await agent.begin(input))(new AbortController().signal)) events.push(event); };
    await turn({ question: 'I am tired of elections, spoilers, and typography' });
    await turn({ question: 'Do it', chatId: events.find(event => event.type === 'started').chatId });
    return events.find(event => event.type === 'proposal').proposal;
  };
  const one = await words({ list: 'hidden', add: ['elections'] });
  assert.equal(one.title, 'Add “elections” to X hidden words');
  assert.deepEqual(one.changes, ['A hidden word hides matching X posts here. Nothing is deleted, and X still charges for them.']);
  const two = await words({ list: 'topics', remove: ['typography', 'spoilers'] });
  assert.equal(two.title, 'Take 2 words out of X topics');
  assert.equal(two.changes[0], 'Take away “typography”, “spoilers”.');
  assert.equal((await words({ list: 'hidden', add: ['elections'], remove: ['spoilers'] })).title, 'Change X hidden words');
});
