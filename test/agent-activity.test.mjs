import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { activityWords, MAX_TIMING_STEPS, TurnActivity } from '../dist/core/agent-activity.js';
import { InternetService } from '../dist/core/service.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const connector = {
  id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}),
  sync: async () => ({ items: [{ externalId: '1', url: 'https://example.com/lamps', title: 'Gas lamps', summary: 'A synthetic story.', kind: 'article' }] }),
};

async function library(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-activity-')));
  const service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: {} });
  await service.sync(source.id);
  return { service, item: service.itemList().items[0] };
}

/** A clock that moves only when a test moves it. */
function clock(start = Date.parse('2026-12-30T19:00:00Z')) {
  let at = start;
  return { now: () => at, pass: ms => { at += ms; } };
}

const WORDS = activityWords('Claude');

test('each step starts when the runtime says something new, and the same thing again starts nothing', () => {
  const time = clock();
  const seen = [];
  const activity = new TurnActivity(time.now, WORDS, now => seen.push(now));
  time.pass(1_200);
  activity.thinking();
  time.pass(3_000);
  activity.thinking();
  activity.writing();
  time.pass(800);
  activity.writing();
  assert.deepEqual(seen.map(({ step, label }) => [step, label]), [['waiting', 'Waiting for Claude'], ['thinking', 'Thinking'], ['writing', 'Writing the answer']]);
  assert.equal(seen[1].since, '2026-12-30T19:00:01.200Z', 'a step says when it started, so a window can count from there');
  const timing = activity.finish();
  assert.deepEqual(timing, {
    ms: 5_000, thinkingMs: 3_000,
    steps: [{ step: 'waiting', label: 'Waiting for Claude', ms: 1_200 }, { step: 'thinking', label: 'Thinking', ms: 3_000 }, { step: 'writing', label: 'Writing the answer', ms: 800 }],
  });
  time.pass(9_000);
  assert.deepEqual(activity.finish(), timing, 'an answer ends once');
  activity.thinking();
  assert.equal(seen.length, 3, 'nothing starts after the end');
});

test('while one of the app\'s tools runs, the tool is what the answer waits on, then the model again', () => {
  const time = clock();
  const seen = [];
  const activity = new TurnActivity(time.now, WORDS, now => seen.push(`${now.step}: ${now.label}`));
  activity.toolStarted('Searching the web');
  time.pass(2_000);
  activity.thinking();
  activity.writing();
  activity.toolStarted(null);
  activity.toolEnded();
  time.pass(500);
  activity.toolEnded();
  time.pass(700);
  activity.writing();
  time.pass(300);
  assert.deepEqual(seen, ['waiting: Waiting for Claude', 'tool: Searching the web', 'tool: Working', 'waiting: Waiting for Claude', 'writing: Writing the answer']);
  const { steps, thinkingMs } = activity.finish();
  assert.deepEqual(steps.map(({ label, ms }) => [label, ms]), [['Searching the web', 2_000], ['Working', 500], ['Waiting for Claude', 700], ['Writing the answer', 300]], 'a step that took no time is left out');
  assert.equal(thinkingMs, 0);
});

test('trying again counts what the runtime counted, and tries in a row are one stretch', () => {
  const time = clock();
  const seen = [];
  const activity = new TurnActivity(time.now, WORDS, now => seen.push(now));
  activity.retrying(1, 10);
  time.pass(1_000);
  activity.retrying(2, 10);
  time.pass(1_000);
  activity.retrying(3);
  time.pass(1_000);
  activity.retrying(0, -1);
  time.pass(1_000);
  activity.writing();
  assert.deepEqual(seen.slice(1).map(({ label, attempt, of }) => ({ label, attempt, of })), [
    { label: 'Trying again, 1 of 10', attempt: 1, of: 10 },
    { label: 'Trying again, 2 of 10', attempt: 2, of: 10 },
    { label: 'Trying again, attempt 3', attempt: 3, of: undefined },
    { label: 'Trying again', attempt: undefined, of: undefined },
    { label: 'Writing the answer', attempt: undefined, of: undefined },
  ]);
  assert.ok(seen.slice(1).every(now => !('of' in now) || now.of !== undefined), 'nothing is sent as undefined');
  assert.deepEqual(activity.finish().steps, [{ step: 'retrying', label: 'Trying again', ms: 4_000 }]);
});

test('tokens are the runtime\'s totals, and a count that isn\'t a sane whole number is left out', () => {
  const time = clock();
  const activity = new TurnActivity(time.now, WORDS);
  activity.usage(1_200, 300);
  activity.usage(2_400.5, -1);
  activity.usage(Number.NaN, 450);
  time.pass(10);
  assert.deepEqual(activity.finish(), { ms: 10, thinkingMs: 0, steps: [{ step: 'waiting', label: 'Waiting for Claude', ms: 10 }], inputTokens: 1_200, outputTokens: 450 });
  const none = new TurnActivity(time.now, WORDS);
  assert.equal('inputTokens' in none.finish(), false, 'a runtime that never counts shows none');
});

test('what is stored while an answer is written says the step it is on, and a long answer stays small', () => {
  const time = clock();
  const activity = new TurnActivity(time.now, WORDS);
  for (let index = 0; index < MAX_TIMING_STEPS + 20; index += 1) {
    activity.toolStarted(`Tool ${index}`);
    time.pass(100);
    activity.toolEnded();
    time.pass(100);
  }
  activity.thinking();
  time.pass(250);
  const during = activity.snapshot();
  assert.equal(during.now.step, 'thinking');
  assert.equal(during.ms, (MAX_TIMING_STEPS + 20) * 200 + 250);
  assert.equal(during.steps.length, MAX_TIMING_STEPS);
  assert.equal(during.steps.reduce((sum, step) => sum + step.ms, 0), during.ms, 'no time is lost when steps are folded');
  const after = activity.finish();
  assert.equal('now' in after, false);
  assert.equal(after.thinkingMs, 0, 'a step folded into another is counted as that one');
});

test('the words are the app\'s, by runtime and by kind of answer', () => {
  assert.deepEqual(activityWords('Codex'), { waiting: 'Waiting for Codex', writing: 'Writing the answer' });
  assert.deepEqual(activityWords('Local model', true), { waiting: 'Waiting for the local model', writing: 'Writing the summary' });
});

test('an answer streams each step as it starts, then how it went, and keeps that with the answer', async t => {
  const { service, item } = await library(t);
  const time = clock();
  let during;
  let ids;
  const runtime = new ScriptedRuntime([[
    { run: () => time.pass(900) },
    { think: true },
    { run: () => time.pass(4_000) },
    { retry: { attempt: 1, of: 10 } },
    { run: () => time.pass(2_000) },
    { call: { name: 'item_read', args: { id: item.id } } },
    { run: () => time.pass(1_500) },
    { say: 'It is about ' },
    { wait: 1_300 },
    { run: () => { during = service.agentStore().messageGet(ids.chatId, ids.messageId); } },
    { say: 'gas lamps.' },
    { usage: { inputTokens: 5_120, outputTokens: 96 } },
    { run: () => time.pass(600) },
  ]], { name: 'Claude' });
  const agent = new Agent(service, { runtimes: [runtime], now: time.now });
  const run = await agent.begin({ question: 'What is this about?', scope: { kind: 'item', itemId: item.id } });
  const events = [];
  for await (const event of run(new AbortController().signal)) {
    if (event.type === 'started') ids = event;
    events.push(event);
  }
  const steps = events.filter(event => event.type === 'activity').map(({ step, label }) => `${step}: ${label}`);
  assert.deepEqual(steps, [
    'waiting: Waiting for Claude', 'thinking: Thinking', 'retrying: Trying again, 1 of 10', 'tool: Reading item',
    'waiting: Waiting for Claude', 'writing: Writing the answer',
  ]);
  assert.deepEqual(events.slice(-2).map(event => event.type), ['timing', 'done']);
  const { timing } = events.at(-2);
  assert.deepEqual(timing, {
    ms: 9_000, thinkingMs: 4_000,
    steps: [
      { step: 'waiting', label: 'Waiting for Claude', ms: 900 }, { step: 'thinking', label: 'Thinking', ms: 4_000 },
      { step: 'retrying', label: 'Trying again, 1 of 10', ms: 2_000 }, { step: 'waiting', label: 'Waiting for Claude', ms: 1_500 },
      { step: 'writing', label: 'Writing the answer', ms: 600 },
    ],
    inputTokens: 5_120, outputTokens: 96,
  });
  assert.equal(during?.complete, false);
  assert.equal(during?.timing?.now?.label, 'Writing the answer', 'a window that reads the chat sees the step too');
  const stored = service.agentStore().messageGet(ids.chatId, ids.messageId);
  assert.deepEqual(stored.timing, timing, 'the stored answer keeps how it went, without the step it was on');
  const exported = [...agent.exportChats({ chatId: ids.chatId })].slice(1);
  assert.ok(exported[0].messages.every(message => !('timing' in message)), 'an export leaves timings out, so older copies can import it');
  const [question] = service.agentStore().messageAll(ids.chatId);
  assert.equal(question.timing, undefined, 'a question has none');
});

test('an answer that stops partway keeps what it timed, without the step it was on', async t => {
  const { service } = await library(t);
  const time = clock();
  const runtime = new ScriptedRuntime([[{ think: true }, { run: () => time.pass(700) }, { say: 'Partly' }, { hang: true }]]);
  const agent = new Agent(service, { runtimes: [runtime], now: time.now });
  const run = await agent.begin({ question: 'Tell me something.' });
  const controller = new AbortController();
  let ids;
  for await (const event of run(controller.signal)) {
    if (event.type === 'started') ids = event;
    if (event.type === 'text') { time.pass(200); controller.abort(); }
  }
  const stored = service.agentStore().messageGet(ids.chatId, ids.messageId);
  assert.equal(stored.complete, true);
  assert.equal(stored.timing.now, undefined);
  assert.equal(stored.timing.thinkingMs, 700);
});
