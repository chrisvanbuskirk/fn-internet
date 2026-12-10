// The agent naming websites, podcasts, channels, and Bluesky people with an add button each. What it gives is the model's,
// so the core only keeps it with the answer: nothing is read or looked up until the person clicks, the button shows all
// of it, and an imported chat has none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { addTitle, sameName, showMatch, suggestionNote } from '../ui/src/lib/shows.ts';
import { suggestedAddress, suggestedHandle } from '../dist/core/tools.js';

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-agent-shows-'))));
  const connector = { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: [] }) };
  // Any request to a provider fails the test: offering a button must send nothing anywhere.
  const sent = [];
  const service = new InternetService(dir, [connector], { apiFetcher: async url => { sent.push(String(url)); throw new Error('No provider in this test.'); } });
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { dir, service, sent };
}

async function turn(agent, runtime, calls, input) {
  runtime.scripts.push(calls.map(call => ({ call })));
  const before = runtime.results.length;
  const run = await agent.begin(input);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { results: runtime.results.slice(before), events, chatId: events.find(event => event.type === 'started')?.chatId };
}

const shows = names => ({ name: 'suggest_sources', args: { shows: names.map(name => ({ name, kind: 'podcast' })) } });

test('the agent can name shows with an add button each, kept with its answer, and nothing is looked up', async t => {
  const { service, sent } = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const offered = await turn(agent, runtime, [shows(['BG2Pod', 'Acquired']), shows(['Acquired', 'Hard Fork'])], { question: 'Name some similar podcasts' });
  assert.deepEqual(offered.results.map(result => result.status), ['ok', 'ok']);
  // The second call adds only what's new.
  assert.deepEqual(offered.events.filter(event => event.type === 'shows').map(event => event.shows.map(show => show.name)), [['BG2Pod', 'Acquired'], ['Hard Fork']]);
  const answer = agent.readChat(offered.chatId).messages.items.find(message => message.role === 'assistant');
  assert.deepEqual(answer.shows, [{ name: 'BG2Pod', kind: 'podcast' }, { name: 'Acquired', kind: 'podcast' }, { name: 'Hard Fork', kind: 'podcast' }]);
  assert.equal(answer.readUntrusted, false, 'naming shows reads nothing anyone else wrote');
  assert.deepEqual(sent, [], 'nothing went to Apple, or anywhere');

  // One answer holds at most eight, however many times it asks.
  const many = await turn(agent, runtime, [shows(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']), shows(['A7', 'A8', 'A9', 'A10'])], { question: 'More', chatId: offered.chatId });
  const kept = agent.readChat(offered.chatId).messages.items.filter(message => message.role === 'assistant').at(-1).shows;
  assert.equal(kept.length, 8);
  assert.equal(many.events.filter(event => event.type === 'shows').flatMap(event => event.shows).length, 8);
});

test('a show the button can\'t say plainly, or a directory this library can\'t search, is refused', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const refused = [
    { shows: [] },
    { shows: [{ name: 'x'.repeat(81), kind: 'podcast' }] },
    { shows: [{ name: 'hidden‮text', kind: 'podcast' }] },
    { shows: [{ name: 'Same', kind: 'podcast' }, { name: 'same', kind: 'podcast' }] },
    { shows: [{ name: 'https://evil.example/feed.xml', kind: 'podcast' }] },
    // There's no YouTube here to search, so a button for one couldn't work.
    { shows: [{ name: 'A channel', kind: 'youtube' }] },
    { shows: [{ name: 'A show', kind: 'website' }] },
    { shows: [{ name: 'A show', kind: 'podcast', address: 'example.com' }] },
    // An id only ever comes from a search or chart that found the show, and only a podcast or channel has one.
    { shows: [{ name: 'A show', kind: 'podcast', id: '300000001' }] },
    { shows: [{ name: 'A show', kind: 'podcast', id: '../../feed' }] },
    { shows: [{ name: 'A site', kind: 'website', address: 'example.com', id: '1' }] },
    { shows: [{ name: 'A person', kind: 'mastodon', address: 'name@example.social' }] },
    { shows: Array.from({ length: 9 }, (_, index) => ({ name: `Show ${index}`, kind: 'podcast' })) },
  ];
  for (const args of refused) {
    const { results, events } = await turn(agent, runtime, [{ name: 'suggest_sources', args }], { question: 'Any?' });
    assert.notEqual(results[0].status, 'ok', JSON.stringify(args).slice(0, 80));
    assert.equal(events.some(event => event.type === 'shows'), false);
  }
});

test('an imported chat has no add buttons, because a file can hold any words', async t => {
  const { service, dir } = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const { chatId } = await turn(agent, runtime, [shows(['BG2Pod'])], { question: 'Name one' });
  const lines = [...agent.exportChats({ chatId })].map(line => JSON.stringify(line));
  assert.ok(lines.join('\n').includes('BG2Pod'), 'the export keeps what was said');

  const other = new InternetService(plainLibrary(join(dir, 'other')), []);
  try {
    const importer = new Agent(other, { runtimes: [] });
    assert.equal((await importer.importChats(lines)).imported, 1);
    const imported = importer.readChat(chatId).messages.items.find(message => message.role === 'assistant');
    assert.equal(imported.shows, undefined);
  } finally {
    other.close();
  }
});

test('a click adds the one show with that very name, and otherwise offers a short list', () => {
  const found = (name, extra = {}) => ({ id: name, name, feedUrl: `https://feeds.example.org/${encodeURIComponent(name)}`, connectorId: 'podcast', added: false, ...extra });
  assert.ok(sameName('All-In with Chamath, Jason, Sacks & Friedberg', 'all in with chamath jason sacks friedberg'));
  assert.ok(!sameName('Acquired', 'Acquired FM'));

  assert.deepEqual(showMatch('Acquired', [found('ACQUIRED'), found('Acquired Tastes')]), { add: found('ACQUIRED') });
  // Two with the same name: the person chooses.
  assert.deepEqual(showMatch('Acquired', [found('Acquired', { id: 'a' }), found('Acquired', { id: 'b' }), found('Other')]), { choose: [found('Acquired', { id: 'a' }), found('Acquired', { id: 'b' })] });
  // No exact name: the first few, to choose from, never the directory's first guess on its own.
  assert.deepEqual(showMatch('Slow River', ['Slow Rivers', 'A', 'B', 'C', 'D'].map(name => found(name))), { choose: ['Slow Rivers', 'A', 'B', 'C'].map(name => found(name)) });
  // One that can't be read is never offered, unless it's already in the library.
  assert.deepEqual(showMatch('Only On One App', [found('Only On One App', { feedUrl: null })]), { choose: [] });
  assert.deepEqual(showMatch('Kept', [found('Kept', { feedUrl: null, added: true, sourceId: 's1' })]), { add: found('Kept', { feedUrl: null, added: true, sourceId: 's1' }) });

  // A button with the id the agent's search or chart found adds that one of several with its name.
  const twins = [found('Acquired', { id: 'a' }), found('Acquired', { id: 'b' }), found('Other', { id: 'c' })];
  assert.deepEqual(showMatch('Acquired', twins, 'b'), { add: found('Acquired', { id: 'b' }) });
  // An id the directory didn't return this time, or one on a show with another name, picks nothing.
  assert.deepEqual(showMatch('Acquired', twins, 'z'), { choose: [found('Acquired', { id: 'a' }), found('Acquired', { id: 'b' })] });
  assert.deepEqual(showMatch('Acquired', twins, 'c'), { choose: [found('Acquired', { id: 'a' }), found('Acquired', { id: 'b' })] });
  assert.deepEqual(showMatch('Acquired', [found('Acquired', { id: 'a', feedUrl: null })], 'a'), { choose: [] }, 'one that can\'t be read still isn\'t added');
});

test('websites and Bluesky people get a button too, by an address or handle shown whole', async t => {
  const { service, sent } = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const offered = await turn(agent, runtime, [{ name: 'suggest_sources', args: { shows: [
    { name: 'Julia Evans', kind: 'website', address: 'https://jvns.ca' },
    { name: 'Lil\'Log', kind: 'website', address: 'lilianweng.github.io/index.xml' },
    { name: 'Julia Evans', kind: 'bluesky', address: '@JVNS.bsky.social' },
  ] } }], { question: 'Any blogs like Simon Willison\'s? Do they have feeds?' });
  assert.equal(offered.results[0].status, 'ok', JSON.stringify(offered.results[0]));
  const answer = agent.readChat(offered.chatId).messages.items.find(message => message.role === 'assistant');
  // Kept the way the button shows them, which is what a click sends.
  assert.deepEqual(answer.shows, [
    { name: 'Julia Evans', kind: 'website', address: 'jvns.ca' },
    { name: 'Lil\'Log', kind: 'website', address: 'lilianweng.github.io/index.xml' },
    { name: 'Julia Evans', kind: 'bluesky', address: 'jvns.bsky.social' },
  ]);
  assert.deepEqual(sent, [], 'nothing was read');

  for (const address of ['http://jvns.ca', 'jvns.ca/?q=secret', 'jvns.ca#top', 'user@jvns.ca', 'jvns.ca:8443', '127.0.0.1', 'localhost', 'printer.local', 'jvns.ca/%2e%2e', 'javascript:alert(1)', 'jvns', `jvns.ca/${'a'.repeat(80)}`]) {
    const { results } = await turn(agent, runtime, [{ name: 'suggest_sources', args: { shows: [{ name: 'A site', kind: 'website', address }] } }], { question: 'Any?' });
    assert.notEqual(results[0].status, 'ok', address);
  }
  for (const address of ['not a handle', 'did:plc:abc', '@', 'name@example.social']) {
    const { results } = await turn(agent, runtime, [{ name: 'suggest_sources', args: { shows: [{ name: 'A person', kind: 'bluesky', address }] } }], { question: 'Any?' });
    assert.notEqual(results[0].status, 'ok', address);
  }
});

test('an address or handle is only what can be read at a glance', () => {
  assert.equal(suggestedAddress('https://Example.com/feed.xml'), 'Example.com/feed.xml');
  assert.equal(suggestedAddress('blog.example.org'), 'blog.example.org');
  for (const bad of ['http://example.com', 'example.com/?a=1', 'example.com/a b', 'ftp://example.com', '10.0.0.1', 'example.internal', 'a@b.com', 'example.com\\x']) assert.equal(suggestedAddress(bad), null, bad);
  assert.equal(suggestedHandle('@Name.bsky.social'), 'name.bsky.social');
  assert.equal(suggestedHandle('jvns.ca'), 'jvns.ca', 'a handle can be a person\'s own domain');
  for (const bad of ['name', 'name@bsky.social', '-bad.bsky.social', '1.2.3.4']) assert.equal(suggestedHandle(bad), null, bad);
});

test('the note under the buttons says what a click sends, and to whom', () => {
  assert.equal(suggestionNote(['podcast']), 'Adding a podcast looks its name up at Apple.');
  assert.equal(suggestionNote(['website', 'bluesky', 'website']), 'Adding a website reads the address shown to find its feed, and a Bluesky person reads the profile shown from Bluesky.');
  assert.equal(addTitle({ name: 'Julia Evans', kind: 'website', address: 'jvns.ca' }), 'Find the feed at jvns.ca and add it');
  assert.equal(addTitle({ name: 'Julia Evans', kind: 'bluesky', address: 'jvns.bsky.social' }), 'Add @jvns.bsky.social from Bluesky');
});
