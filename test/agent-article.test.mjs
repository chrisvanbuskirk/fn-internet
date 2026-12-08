import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

/** Every fetch here is a stand-in. */
async function library(t, feed) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-article-')));
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: feed }) };
  const service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const fetched = [];
  service.pageFetcher = async url => { fetched.push(url); return { url, contentType: 'text/html', body: '<title>Stand-in</title><p>The whole stand-in article.</p>' }; };
  service.sourceAdd({ connectorId: 'rss', name: 'Site', config: {} });
  await service.sync();
  const item = title => service.itemList({ limit: 10 }).items.find(entry => entry.title === title);
  return { service, fetched, item };
}

const feed = [
  { externalId: 'a', url: 'https://example.com/a', title: 'A', kind: 'article' },
  { externalId: 'b', url: 'https://example.com/b', title: 'B', kind: 'article' },
];

async function ask(service, input, calls, author) {
  const runtime = new ScriptedRuntime([calls.map(call => ({ call }))]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin(input, author);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { agent, events, results: runtime.results, prompt: runtime.inputs[0]?.prompt };
}

const read = id => ({ name: 'item_article', args: { id } });

test('a click fetches that one article, for that one question', async t => {
  const { service, fetched, item } = await library(t, feed);
  const { id } = item('A');
  const { results, prompt, agent, events } = await ask(service, { question: 'What does it say?', scope: { kind: 'item', itemId: id, wholeArticle: true } }, [read(id), read(item('B').id)]);
  assert.equal(results[0].status, 'ok');
  assert.match(JSON.stringify(results[0].data), /The whole stand-in article\./);
  assert.deepEqual(fetched, ['https://example.com/a']);
  assert.equal(results[1].status, 'refused', 'a model can\'t choose another item');
  assert.match(prompt, /call item_article/);

  // What it read counts as strangers' words, and the click doesn't last.
  const chatId = events.find(event => event.type === 'started').chatId;
  assert.equal(agent.readChat(chatId, { limit: 10, offset: 0 }).messages.items.at(-1).readUntrusted, true);
  const later = await ask(service, { chatId, question: 'And again?', scope: { kind: 'item', itemId: id } }, [read(id)]);
  assert.equal(later.results[0].status, 'refused');
  assert.equal(fetched.length, 1);
});

test('without a click, nothing is fetched', async t => {
  const { service, fetched, item } = await library(t, feed);
  const { id } = item('A');
  for (const input of [{ question: 'Read it', scope: { kind: 'item', itemId: id } }, { question: 'Read it' }, { question: 'Read it', scope: { kind: 'section', section: 'everything' } }]) {
    const { results } = await ask(service, input, [read(id)]);
    assert.equal(results[0].status, 'refused', JSON.stringify(input));
  }
  assert.deepEqual(fetched, []);
  assert.equal(TOOLS.find(tool => tool.name === 'item_article').mcp, false);
});

test('only a person can ask, and a model can\'t set it for itself', async t => {
  const { service, fetched, item } = await library(t, feed);
  const input = { question: 'Read it', scope: { kind: 'item', itemId: item('A').id, wholeArticle: true } };
  await assert.rejects(ask(service, input, [], 'program'), /Only a person/);
  await assert.rejects(ask(service, { ...input, scope: { ...input.scope, wholeArticle: false } }, []));
  const { results } = await ask(service, { question: 'Read it', scope: { kind: 'item', itemId: item('A').id } }, [{ name: 'item_article', args: { id: item('A').id, wholeArticle: true } }]);
  assert.equal(results[0].status, 'refused');
  assert.deepEqual(fetched, []);
});

test('an article can\'t get around what is shared, or reach a private address', async t => {
  const { service, fetched, item } = await library(t, [
    { externalId: 'x', url: 'https://x.com/someone/status/1', title: 'On X', kind: 'article' },
    { externalId: 'short', url: 'https://short.example.org/1', title: 'Short', kind: 'article' },
    { externalId: 'local', url: 'http://localhost/private', title: 'Local', kind: 'article' },
  ]);
  const whole = title => ({ question: 'Read it', scope: { kind: 'item', itemId: item(title).id, wholeArticle: true } });
  service.agentStore().settingSet('agent.readable', ['rss']);

  assert.match((await ask(service, whole('On X'), [read(item('On X').id)])).results[0].error, /not shared/);
  assert.deepEqual(fetched, []);

  const page = service.pageFetcher;
  service.pageFetcher = async url => ({ ...await page(url), url: 'https://x.com/someone/status/2' });
  assert.match((await ask(service, whole('Short'), [read(item('Short').id)])).results[0].error, /not shared/, 'a short link can\'t lead there');
  service.pageFetcher = page;

  fetched.length = 0;
  assert.equal((await ask(service, whole('Local'), [read(item('Local').id)])).results[0].status, 'error');
  assert.deepEqual(fetched, []);
});

const kept = [{ externalId: 'a', url: 'https://example.com/a', title: 'A', kind: 'article', summary: 'Short.', text: 'Short.\nThe stored article says more.', textWhole: true }, feed[1]];
const wholeOf = id => ({ question: 'What does it say?', scope: { kind: 'item', itemId: id, wholeArticle: true } });

test('an article the library already holds is read from there, and nothing is fetched', async t => {
  const { service, fetched, item } = await library(t, kept);
  const { id } = item('A');
  const { results, agent, events } = await ask(service, wholeOf(id), [read(id), { name: 'item_read', args: { id } }]);
  assert.equal(results[0].status, 'ok');
  assert.deepEqual({ ...results[0].data }, { url: 'https://example.com/a', title: 'A', text: 'Short.\nThe stored article says more.', truncated: false, stored: true, whole: true, textNext: null, textLength: 36, origin: 'feed' });
  assert.equal(results[1].data.text, 'Short.\nThe stored article says more.', 'item_read returns it too');
  assert.deepEqual(fetched, [], 'no request left this computer');
  // Stored text is strangers' words as much as a fetched page is.
  const chatId = events.find(event => event.type === 'started').chatId;
  assert.equal(agent.readChat(chatId, { limit: 10, offset: 0 }).messages.items.at(-1).readUntrusted, true);

  // An item with only a summary is still fetched, as before.
  const other = item('B').id;
  assert.match(JSON.stringify((await ask(service, wholeOf(other), [read(other)])).results[0].data), /The whole stand-in article\./);
  assert.deepEqual(fetched, ['https://example.com/b']);
});

test('text a feed carried, which may be an excerpt, doesn\'t stand in for the article a person clicked to have read', async t => {
  const carried = { ...kept[0], textWhole: undefined };
  const cut = { externalId: 'c', url: 'https://example.com/c', title: 'C', kind: 'article', summary: 'Short.', text: 'Short.\nThe first part of a very long article.', textTruncated: true };
  const { service, fetched, item } = await library(t, [carried, feed[1], cut]);
  const { id } = item('A');
  assert.equal(service.itemText(id).whole, false);

  // The click still fetches, and what comes back is the page, not the feed's text.
  const { results } = await ask(service, wholeOf(id), [read(id), { name: 'item_read', args: { id } }]);
  assert.equal(results[0].status, 'ok');
  assert.match(results[0].data.text, /The whole stand-in article\./);
  assert.equal('stored' in results[0].data, false);
  assert.deepEqual(fetched, ['https://example.com/a']);
  // item_read still returns what the library has, and says it isn't surely the whole article.
  assert.deepEqual([results[1].data.text, results[1].data.textWhole, results[1].data.textTruncated], ['Short.\nThe stored article says more.', false, false]);

  // With no click nothing is fetched, as for any item.
  fetched.length = 0;
  const unasked = await ask(service, { question: 'What does it say?', scope: { kind: 'item', itemId: id } }, [read(id)]);
  assert.equal(unasked.results[0].status, 'refused');
  assert.deepEqual(fetched, []);

  // The first part of an article too long to keep is more than a fetch would return, so that is read from the library.
  const long = item('C').id;
  const first = (await ask(service, wholeOf(long), [read(long)])).results[0].data;
  assert.deepEqual([first.stored, first.whole, first.truncated, first.text], [true, false, true, 'Short.\nThe first part of a very long article.']);
  assert.deepEqual(fetched, []);
});

test('the chat is marked before stored text goes to the model, or the text does not go', async t => {
  const { service, fetched, item } = await library(t, kept);
  const { id } = item('A');
  // The mark can't be stored, as when the disk is full.
  service.agentStore().messageMarkUntrusted = () => { throw new Error('synthetic failure'); };
  const { results } = await ask(service, wholeOf(id), [read(id), { name: 'item_read', args: { id } }]);
  assert.deepEqual(results.map(result => result.status), ['refused', 'refused']);
  assert.doesNotMatch(JSON.stringify(results), /stored article says more/);
  assert.deepEqual(fetched, []);
});

test('stored text is only read for a section shared with the agent, and long text comes in parts', async t => {
  const long = Array.from({ length: 900 }, (_, index) => `Paragraph ${index} of a long stored article.`).join('\n');
  const { service, fetched, item } = await library(t, [{ ...kept[0], text: long }, feed[1]]);
  const { id } = item('A');
  const first = (await ask(service, wholeOf(id), [read(id)])).results[0].data;
  assert.deepEqual([first.stored, first.truncated, first.textLength], [true, true, long.length]);
  assert.ok(first.textNext > 10_000 && long.startsWith(first.text));
  const rest = (await ask(service, { question: 'Go on', scope: { kind: 'item', itemId: id } }, [{ name: 'item_read', args: { id, textFrom: first.textNext } }])).results[0].data;
  assert.equal(rest.textFrom, first.textNext);
  assert.ok(long.slice(first.textNext).startsWith(rest.text) && rest.text.length > 10_000);
  assert.deepEqual(fetched, []);

  service.agentStore().settingSet('agent.readable', ['podcast']);
  await assert.rejects(ask(service, wholeOf(id), [read(id)]), /not shared with the agent/);
  const unshared = await ask(service, { question: 'Read it anyway' }, [{ name: 'item_read', args: { id } }, { name: 'library_research', args: { query: 'paragraph stored article' } }]);
  assert.equal(unshared.results[0].status, 'refused', 'an unshared item is as good as missing');
  assert.deepEqual(unshared.results[1].data.passages, []);
  assert.deepEqual(fetched, []);
});
