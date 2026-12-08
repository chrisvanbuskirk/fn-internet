import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod/v4';
import { createMcpServer, DONE_TOO_LARGE } from '../dist/adapters/mcp.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const parsed = result => JSON.parse(result.content[0].text);

/** A synthetic library behind a real MCP server, over an in-memory transport. A scripted runtime stands in for a CLI. */
async function mcp(t, scripts = [], items = [], more = []) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-mcp-results-'))));
  const service = new InternetService(dir, [{ id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items }) }, ...more]);
  const runtime = new ScriptedRuntime(scripts);
  const agent = new Agent(service, { runtimes: [runtime], deadlineMs: 10_000 });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  await createMcpServer(service, agent).connect(theirs);
  await client.connect(ours);
  // Closing the client closes the server, which closes the library.
  t.after(async () => { await client.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const call = (name, args = {}, options) => client.callTool({ name: `fn_internet_${name}`, arguments: args }, options);
  return { service, runtime, call };
}

test('a note too large for one result is saved once, says so, and can be read in parts', async t => {
  const { service, call } = await mcp(t);
  // Three bytes a character, so 12,000 of them are more than one result can hold.
  const body = `${'界'.repeat(5_999)}😀${'界'.repeat(5_999)}`;
  const saved = await call('note_save', { title: 'Synthetic long note', body });
  assert.equal(saved.isError, undefined);
  const receipt = parsed(saved);
  assert.equal(receipt.title, 'Synthetic long note');
  assert.equal(receipt.length, body.length);
  assert.equal('body' in receipt, false);
  assert.equal(service.noteList().total, 1);

  const listed = parsed(await call('notes_list', { limit: 1 }));
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].id, receipt.id);
  assert.equal(listed.items[0].length, body.length);
  assert.equal(Array.from(listed.items[0].excerpt).length, 280);
  assert.equal('body' in listed.items[0], false);

  let text = '';
  let from = 0;
  let parts = 0;
  while (from !== null) {
    const part = await call('note_read', { id: receipt.id, from });
    assert.equal(part.isError, undefined);
    const read = parsed(part);
    assert.equal(read.from, from);
    assert.equal(read.length, body.length);
    text += read.body;
    from = read.next;
    parts += 1;
  }
  assert.equal(text, body, 'the parts join into the whole note, with no character cut in two');
  assert.ok(parts >= 3);

  const short = parsed(await call('note_read', { id: (parsed(await call('note_save', { title: 'Short', body: 'A few words.' }))).id }));
  assert.deepEqual([short.body, short.from, short.next], ['A few words.', 0, null]);
});

test('a change whose result is too large to send still says it was done', async t => {
  // Within the agent's 20,000-character limit on an answer, but three bytes a character.
  const answer = '界'.repeat(10_000);
  const { service, call } = await mcp(t, [[{ say: answer }]]);
  const sent = await call('chat_send', { message: 'Write something long.' });
  assert.equal(sent.isError, undefined);
  // The receipt says where the answer is, so it can be read back.
  const [chat] = service.agentStore().chatList(1, 0).items;
  const stored = service.agentStore().messageList(chat.id, 10, 0).items.at(-1);
  assert.deepEqual(parsed(sent), { done: true, chatId: chat.id, messageId: stored.id, note: DONE_TOO_LARGE });
  // The answer was kept whole.
  assert.equal(stored.text, answer);
});

test('a chat answer too long for one result can be read back in parts', async t => {
  const answer = `${'界'.repeat(4_999)}😀${'界'.repeat(5_000)}`;
  const { call } = await mcp(t, [[{ say: answer }]]);
  const { chatId, messageId } = parsed(await call('chat_send', { message: 'Write something long.' }));

  // Reading the chat page by page, the long answer comes alone and in part, and the page still moves on.
  const first = parsed(await call('chat_read', { id: chatId, limit: 20 }));
  assert.equal(first.messages.items.length, 1, 'the question fits whole, and the answer waits for the next page');
  assert.equal(first.messages.items[0].role, 'user');
  assert.equal(first.messages.nextOffset, 1);
  const second = await call('chat_read', { id: chatId, limit: 20, offset: 1 });
  assert.equal(second.isError, undefined);
  const page = parsed(second).messages;
  assert.equal(page.items.length, 1);
  const [cut] = page.items;
  assert.equal(cut.id, messageId);
  assert.equal(cut.textFrom, 0);
  assert.equal(cut.textLength, answer.length);
  assert.ok(cut.textNext > 0 && cut.textNext < answer.length);
  assert.equal(page.nextOffset, null);

  // Then the rest, by its ID, until there's no more.
  let text = cut.text;
  let from = cut.textNext;
  let parts = 1;
  while (from !== null) {
    const result = await call('chat_read', { id: chatId, messageId, from });
    assert.equal(result.isError, undefined);
    const { message } = parsed(result);
    assert.equal(message.textFrom, from);
    text += message.text;
    from = message.textNext;
    parts += 1;
  }
  assert.equal(text, answer, 'the parts join into the whole answer, with no character cut in two');
  assert.ok(parts >= 2);

  // A short message read by its ID comes whole.
  const question = parsed(await call('chat_read', { id: chatId, messageId: first.messages.items[0].id })).message;
  assert.deepEqual([question.text, question.textFrom, question.textNext], ['Write something long.', 0, null]);
  // from needs the message it belongs to, and a message from elsewhere isn't found.
  assert.equal((await call('chat_read', { id: chatId, from: 5 })).isError, true);
  assert.match(parsed(await call('chat_read', { id: chatId, messageId: 'not-a-message' })).error, /isn't in this chat/);
});

test('following nextAfter skips nothing when the items read along the way leave an unread list', async t => {
  const items = Array.from({ length: 5 }, (_, index) => ({
    externalId: String(index), title: `Synthetic article ${index}`, url: `https://example.com/${index}`, summary: 'Synthetic body.', kind: 'article',
    // Two share a time, so the order falls back to their IDs.
    publishedAt: index === 4 ? '2026-11-01T00:00:00.000Z' : `2026-11-0${5 - index}T00:00:00.000Z`,
  }));
  const { service, call } = await mcp(t, [], items);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Synthetic', config: { url: 'https://example.com/feed' } });
  await service.sync(source.id);

  const seen = [];
  let after;
  let pages = 0;
  do {
    const page = parsed(await call('items_list', { unread: true, limit: 2, ...(after ? { after } : {}) }));
    assert.equal('nextOffset' in page, false, 'items_list only offers the continuation that skips nothing');
    for (const item of page.items) {
      seen.push(item.title);
      // Reading each one, as a client working through its unread items would.
      assert.equal((await call('items_update', { id: item.id, read: true })).isError, undefined);
    }
    after = page.nextAfter;
    pages += 1;
  } while (after);
  assert.deepEqual(seen.sort(), items.map(item => item.title).sort());
  assert.equal(pages, 3);
  assert.equal(service.itemList({ unread: true }).total, 0);

  // Only a value a list returned is taken.
  const refused = await call('items_list', { after: 'not-a-position' });
  assert.equal(refused.isError, true);
  assert.match(parsed(refused).error, /isn't one a list of items returned/);
});

test('cancelling chat_send stops its turn, so the next message is answered', async t => {
  const { runtime, call } = await mcp(t, [[{ hang: true }], [{ say: 'Answered.' }]]);
  const cancel = new AbortController();
  const pending = call('chat_send', { message: 'Synthetic hanging turn' }, { signal: cancel.signal }).catch(error => error);
  await delay(200);
  cancel.abort(new Error('Synthetic cancellation'));
  assert.ok((await pending) instanceof Error);
  await delay(200);
  assert.equal(runtime.stopped, 1, 'the runtime was told to stop');
  const next = await call('chat_send', { message: 'Synthetic second message' });
  assert.equal(next.isError, undefined);
  assert.equal(parsed(next).answer, 'Answered.');
});

const SUMMARY = 'The harbor master kept a ledger.';
// "zeppelin" is only in the whole text. A search says back the words it was asked for, so what shows the text was sent is the words around it.
const article = { externalId: 'whole', title: 'Harbor notes', url: 'https://example.com/whole', summary: SUMMARY, kind: 'article', publishedAt: '2026-11-02T00:00:00.000Z', text: `${SUMMARY}\nIts last page mentions a zeppelin.`, textWhole: true };

test('an item\'s whole text never reaches an MCP client: not in a list, a search, a change, or the agent\'s answer to it', async t => {
  const { service, runtime, call } = await mcp(t, [], [article]);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Synthetic', config: { url: 'https://example.com/feed' } });
  await service.sync(source.id);
  const { id } = service.itemList({ limit: 1 }).items[0];
  assert.match(service.itemText(id).text, /zeppelin/, 'the library has it');

  const sent = [];
  const tool = async (name, args) => { const result = await call(name, args); sent.push(result.content[0].text); return parsed(result); };
  assert.equal((await tool('items_list', {})).items[0].id, id);
  assert.equal((await tool('items_list', { query: 'zeppelin' })).total, 0);
  assert.equal((await tool('edition', {})).items.length, 1);
  assert.equal((await tool('items_update', { id, saved: true })).saved, true);
  assert.equal((await tool('sync', { sourceId: source.id })).counts.ok, 1);
  // Its search finds the item by its summary, and never by words that are only in the text.
  assert.deepEqual((await tool('library_research', { query: 'zeppelin' })).passages, []);
  assert.equal((await tool('library_research', { query: 'zeppelin' })).matched.items, 0);
  assert.equal((await tool('library_research', { query: 'harbor ledger' })).passages[0].itemId, id);

  // A program's message is answered by the same agent, which then reads as a program does.
  runtime.scripts.push([{ call: { name: 'item_read', args: { id } } }, { call: { name: 'library_research', args: { query: 'zeppelin' } } }, { call: { name: 'item_read', args: { id, textFrom: 0 } } }, { say: 'Read it.' }]);
  const answered = await tool('chat_send', { message: 'What does the harbor item say?' });
  assert.deepEqual(runtime.results.map(result => result.status), ['ok', 'ok', 'ok']);
  assert.equal(runtime.results[0].data.summary, SUMMARY);
  assert.equal('text' in runtime.results[0].data, false);
  assert.deepEqual(runtime.results[1].data.passages, []);
  await tool('chat_read', { id: answered.chatId });
  assert.doesNotMatch(JSON.stringify([sent, runtime.results]), /last page|mentions a|hasText|textWhole/);
});

test('the person\'s own question gets the whole text the program was refused', async t => {
  const { service } = await mcp(t, [], [article]);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Synthetic', config: { url: 'https://example.com/feed' } });
  await service.sync(source.id);
  const { id } = service.itemList({ limit: 1 }).items[0];
  const runtime = new ScriptedRuntime([[{ call: { name: 'item_read', args: { id } } }, { call: { name: 'library_research', args: { query: 'zeppelin' } } }]]);
  const run = await new Agent(service, { runtimes: [runtime] }).begin({ question: 'What does it say?' }, 'person');
  for await (const _event of run(new AbortController().signal)) { /* Only the results matter here. */ }
  assert.match(runtime.results[0].data.text, /zeppelin/);
  assert.deepEqual([runtime.results[0].data.textNext, runtime.results[0].data.textOrigin, runtime.results[0].data.textTruncated], [null, 'feed', false]);
  assert.match(runtime.results[1].data.passages[0].text, /zeppelin/);
});

test('a kind of source a program can\'t see is left out of everything an MCP client reaches', async t => {
  // `saved-page` is one of the kinds kept from programs. Nothing installs it yet, so a stand-in does here. `site`, the
  // one that is installed, is never shared as a kind at all, and `test/site-collect.test.mjs` holds it to that.
  const paid = { externalId: 'paid', title: 'Subscriber edition', url: 'https://example.com/paid', summary: 'A paid summary about marmalade.', kind: 'article', publishedAt: '2026-11-03T00:00:00.000Z', text: 'A paid summary about marmalade.\nAnd the rest of it.' };
  const { service, runtime, call } = await mcp(t, [], [article], [{ id: 'saved-page', name: 'saved-page', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [paid] }) }]);
  const open = service.sourceAdd({ connectorId: 'rss', name: 'Synthetic', config: { url: 'https://example.com/feed' } });
  const hidden = service.sourceAdd({ connectorId: 'saved-page', name: 'Paid site', config: { url: 'https://example.com/paid' } });
  await service.sync();
  const paidItem = service.itemList({ sourceId: hidden.id }).items[0];
  assert.equal(service.itemList({}).total, 2, 'the person has both');

  const sent = [];
  const tool = async (name, args) => { const result = await call(name, args); sent.push(result.content[0].text); return { ...parsed(result), isError: result.isError === true }; };
  assert.deepEqual((await tool('sources_list', {})).items.map(source => source.id), [open.id]);
  assert.deepEqual((await tool('sources_list', { connectorId: 'saved-page' })).items, []);
  assert.deepEqual((await tool('items_list', {})).items.map(item => item.title), ['Harbor notes']);
  assert.equal((await tool('items_list', { sourceId: hidden.id })).total, 0);
  assert.equal((await tool('items_list', { connectorId: 'saved-page' })).total, 0);
  assert.deepEqual((await tool('edition', {})).items.map(item => item.title), ['Harbor notes']);
  assert.deepEqual((await tool('library_research', { query: 'marmalade' })).passages, []);
  // By ID it is as if it weren't there, and nothing about it changes.
  for (const [name, args] of [['items_update', { id: paidItem.id, read: true }], ['sources_update', { id: hidden.id, enabled: false }], ['sync', { sourceId: hidden.id }]]) {
    const refused = await tool(name, args);
    assert.equal(refused.isError, true, name);
    assert.match(refused.error, /^(?:Item|Source) not found\./, name);
  }
  assert.equal((await call('sync', { section: 'saved-page' })).isError, true, 'and it is no section an MCP client can name');
  assert.equal(service.itemRead(paidItem.id).read, false);
  assert.equal(service.sourceRead(hidden.id).enabled, true);
  // Refreshing everything still collects it, and says nothing of it.
  assert.deepEqual((await tool('sync', {})).items.map(result => result.sourceId), [open.id]);

  // The agent answering a program sees no more, even when the person has shared that kind with their own agent.
  service.agentStore().settingSet('agent.readable', ['rss', 'saved-page']);
  runtime.scripts.push([{ call: { name: 'items_list', args: {} } }, { call: { name: 'item_read', args: { id: paidItem.id } } }, { call: { name: 'library_research', args: { query: 'marmalade' } } }, { say: 'Done.' }]);
  await tool('chat_send', { message: 'List everything.' });
  assert.deepEqual(runtime.results[0].data.items.map(item => item.title), ['Harbor notes']);
  assert.equal(runtime.results[1].status, 'refused');
  assert.deepEqual(runtime.results[2].data.passages, []);
  // A search says back the words it was asked for, so the item's own words are what would show it.
  assert.doesNotMatch(JSON.stringify([sent, runtime.results]), /paid summary|Subscriber edition|Paid site|rest of it/);

  // The person asking the same agent reads it, since they shared it.
  const own = new ScriptedRuntime([[{ call: { name: 'item_read', args: { id: paidItem.id } } }]]);
  const run = await new Agent(service, { runtimes: [own] }).begin({ question: 'What does the subscriber edition say?' }, 'person');
  for await (const _event of run(new AbortController().signal)) { /* Only the result matters here. */ }
  assert.match(own.results[0].data.text, /And the rest of it\./);
});
