// The agent offering replies to click, and what a clicked reply counts as.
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

async function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-agent-replies-'))));
  const connector = { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector]);
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { service };
}

async function turn(agent, runtime, calls, input) {
  runtime.scripts.push(calls.map(call => ({ call })));
  const before = runtime.results.length;
  const run = await agent.begin(input);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { results: runtime.results.slice(before), events, chatId: events.find(event => event.type === 'started')?.chatId };
}

test('the agent can offer replies, and the window gets them', async t => {
  const { service } = await library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const offered = await turn(agent, runtime, [{ name: 'suggest_replies', args: { replies: ['Peter Diamandis', 'The other one'] } }], { question: 'Which Moonshots?' });
  assert.equal(offered.results[0].status, 'ok');
  assert.deepEqual(offered.events.filter(event => event.type === 'replies').map(event => event.replies), [['Peter Diamandis', 'The other one']]);
  for (const replies of [['only one'], ['a', 'b', 'c', 'd', 'e'], ['x'.repeat(81), 'b'], ['same', 'Same'], ['hidden‮text', 'b']]) {
    const { results, events } = await turn(agent, runtime, [{ name: 'suggest_replies', args: { replies } }], { question: 'Again?' });
    assert.equal(results[0].status, 'refused', JSON.stringify(replies));
    assert.equal(events.some(event => event.type === 'replies'), false);
  }
});

test('a clicked reply is the person\'s answer, words and all, and the record shows it was a click', async t => {
  const { service } = await library(t);
  const source = service.sourceAdd({ connectorId: 'podcast', name: 'Moonshots with Peter Diamandis', config: { url: 'https://podcasts.testsite.org/moonshots.xml' } });
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const first = await turn(agent, runtime, [], { question: 'Subscribe to the Moonshots podcast' });
  // The person clicks "Yes, 6 a.m. daily": it says what they want, so the show's schedule changes at once.
  const clicked = await turn(agent, runtime, [
    { name: 'schedule_set', args: { scope: 'source', sourceId: source.id, hours: [6] } },
    { name: 'directory_search_open', args: { query: 'Yes, 6 a.m. daily', kind: 'podcast' } },
  ], { question: 'Yes, 6 a.m. daily', chatId: first.chatId, suggested: true });
  assert.equal(clicked.results[0].status, 'ok');
  assert.deepEqual(service.sourceScheduleRead(source.id).hours, [6]);
  assert.equal(clicked.results[1].status, 'ok', 'the button showed every word, so a search the person clicked runs');
  const stored = agent.readChat(first.chatId).messages.items.filter(message => message.role === 'user');
  assert.deepEqual(stored.map(message => message.chosen ?? false), [false, true]);
  // Words the agent wrote and the person didn't click still never go out.
  const unclicked = await turn(agent, runtime, [{ name: 'directory_search_open', args: { query: 'Saints Happy Hour', kind: 'podcast' } }], { question: 'Go on', chatId: first.chatId });
  assert.equal(unclicked.results[0].status, 'refused');
});
