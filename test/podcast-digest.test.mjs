import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { PODCAST_DIGEST_STARTER, podcastDigestWindow } from '../dist/core/podcast-digest.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const local = (day, hour = 0) => new Date(2026, 10, day, hour).getTime();
const signal = () => new AbortController().signal;
const rows = { one: [['Midnight', local(1)], ['Older', local(1) - 1], ['Today', local(2)], ['Undated', null]],
  two: [['Late release', local(2) - 1]], three: [['Unselected', local(1, 12)]], quiet: [] };
const connector = { id: 'podcast', name: 'Podcasts', description: 'Synthetic shows', configSchema: z.object({ feed: z.string() }),
  sync: async source => ({ items: rows[source.config.feed].map(([title, at]) => ({
    externalId: title, title, kind: 'article', url: `https://example.org/${encodeURIComponent(title)}`,
    summary: 'A synthetic episode description.', publishedAt: at === null ? undefined : new Date(at).toISOString(),
    podcast: { audioUrl: 'https://audio.example.org/recording.mp3', duration: 120, transcripts: [] },
  })) }) };

async function fixture(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-digest-')));
  const service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = new ScriptedRuntime([]);
  const clock = { now: local(2, 7) };
  const agent = new Agent(service, { runtimes: [runtime], now: () => clock.now });
  const ids = {};
  for (const feed of Object.keys(rows)) {
    ids[feed] = service.sourceAdd({ connectorId: 'podcast', name: 'Same show name', config: { feed } }).id;
    const sync = await service.sync(ids[feed]);
    assert.ok(sync.every(result => result.status === 'ok'), JSON.stringify(sync));
  }
  const items = Object.fromEntries(service.itemList().items.map(item => [item.title, item.id]));
  assert.deepEqual(Object.keys(items).sort(), Object.values(rows).flat().map(([title]) => title).sort());
  service.store.podcasts.setTranscript(items.Midnight, { origin: 'publisher', createdAt: new Date(clock.now).toISOString(), segments: [{ start: 12, end: 18, text: 'The archive opened on Monday.' }] });
  const { name, instruction, hour } = PODCAST_DIGEST_STARTER;
  const create = podcastShows => agent.createAutomation({ name, instruction, hours: [hour], podcastShows });
  return { service, runtime, agent, ids, items, clock, create };
}

test('a scheduled digest lists yesterday’s selected shows across pages and limits reads and citations to those episodes', async t => {
  const { agent, runtime, items, ids, clock, create } = await fixture(t);
  const automation = create([ids.one, ids.two]);
  assert.deepEqual(agent.readAutomation(automation.id).automation.podcastShows, [ids.one, ids.two]);
  assert.equal(await agent.runDueAutomation(signal()), null);
  const calls = [];
  runtime.turn = async function* (input) {
    assert.deepEqual(input.tools.map(tool => tool.name).sort(), ['item_read', 'items_list', 'podcast_transcript']);
    assert.ok(!input.prompt.includes('Same show name'), 'publisher text stays out of the instruction');
    const list = await input.callTool('items_list', { limit: 1 });
    assert.equal(list.data.total, 2);
    assert.equal(list.data.items[0].id, items['Late release']);
    const page = await input.callTool('items_list', { after: list.data.nextAfter });
    assert.deepEqual(page.data.items.map(item => item.id), [items.Midnight]);
    assert.equal(page.data.nextAfter, null);
    calls.push(await input.callTool('item_read', { id: items['Late release'] }));
    calls.push(await input.callTool('podcast_transcript', { id: items.Midnight }));
    for (const id of [items.Older, items.Today, items.Undated, items.Unselected]) {
      assert.equal((await input.callTool('item_read', { id })).status, 'refused');
      assert.equal((await input.callTool('podcast_transcript', { id })).status, 'refused');
    }
    assert.equal((await input.callTool('items_list', { sourceId: ids.three })).data.total, 0);
    assert.equal((await input.callTool('library_research', { query: 'archive' })).status, 'refused');
    assert.equal((await input.callTool('podcast_configure', { sourceId: ids.two })).status, 'refused');
    yield { type: 'text', text: `The archive opened on Monday. item:${items.Midnight}@12. From the description: a new episode. item:${items['Late release']}. item:${items.Unselected}` };
  };
  clock.now = local(2, 8);
  const chatId = await agent.runDueAutomation(signal());
  const { chat, messages } = agent.readChat(chatId);
  assert.equal(chat.automationId, automation.id);
  assert.deepEqual(calls.map(call => call.status), ['ok', 'ok']);
  assert.match(JSON.stringify(calls[1].data), /archive opened/);
  const answer = messages.items.at(-1);
  assert.equal(answer.error, null);
  assert.equal(answer.readUntrusted, true);
  assert.deepEqual(answer.citations.map(c => [c.id, c.seconds]), [[items.Midnight, 12], [items['Late release'], undefined]]);
  assert.equal(await agent.runDueAutomation(signal()), null);
});

test('quiet days are recorded locally, edits persist, and sharing and removed subscriptions are respected', async t => {
  const { agent, service, runtime, ids, items, create } = await fixture(t);
  assert.throws(() => create([]));
  assert.throws(() => create([ids.one, ids.one]));
  assert.throws(() => create(['missing']));
  const made = create([ids.quiet]);
  assert.throws(() => agent.updateAutomation(made.id, { target: 'home' }), /chat/);
  let run = await agent.startAutomation(made.id, signal());
  await run.finished;
  assert.equal(runtime.inputs.length, 0);
  assert.match(agent.readChat(run.chatId).messages.items.at(-1).text, /no episodes published yesterday/i);
  agent.updateAutomation(made.id, { podcastShows: [ids.two] });
  assert.deepEqual(agent.updateAutomation(made.id, { hours: [9] }).podcastShows, [ids.two]);
  agent.updateSharing({ readable: [] });
  await assert.rejects(agent.startAutomation(made.id, signal()), /not shared/);
  assert.equal(runtime.inputs.length, 0);
  agent.updateSharing({ readable: ['podcast'] });
  service.itemUpdate(items['Late release'], { saved: true });
  await service.sourceRemove(ids.two);
  assert.equal(service.itemRead(items['Late release']).saved, true);
  run = await agent.startAutomation(made.id, signal());
  await run.finished;
  assert.equal(runtime.inputs.length, 0, 'a saved episode from a removed show stays out');
  assert.throws(() => create([ids.two]), /subscriptions/);
  assert.deepEqual(agent.updateAutomation(made.id, { podcastShows: [ids.one] }).podcastShows, [ids.one]);
});

test('a digest drops access if Podcasts sharing changes during the run', async t => {
  const { service, agent, runtime, ids, items, create } = await fixture(t);
  const made = create([ids.one]);
  service.sourceUpdate(ids.one, { name: 'A renamed show' });
  const results = [];
  runtime.turn = async function* (input) {
    const list = await input.callTool('items_list', {});
    results.push(list.data.items.map(item => [item.id, item.sourceName]));
    agent.updateSharing({ readable: [] });
    results.push((await input.callTool('items_list', {})).data.total);
    results.push((await input.callTool('podcast_transcript', { id: items.Midnight })).status);
    yield { type: 'text', text: `No transcript available. item:${items.Midnight}` };
  };
  const run = await agent.startAutomation(made.id, signal());
  await run.finished;
  assert.deepEqual(results, [[[items.Midnight, 'A renamed show']], 0, 'refused']);
  assert.deepEqual(agent.readChat(run.chatId).messages.items.at(-1).citations, []);
});

test('digest days use adjacent local midnights across clock changes', () => {
  for (const [month, day] of [[2, 9], [10, 2], [0, 1]]) {
    const end = new Date(2026, month, day);
    const scope = podcastDigestWindow(['show'], new Date(2026, month, day, 22).getTime());
    assert.equal(scope.from, new Date(2026, month, day - 1).toISOString());
    assert.equal(scope.until, end.toISOString());
  }
});

test('a digest covers the days since the last one, from the slot it runs for', () => {
  const at = (day, hour = 8) => new Date(2026, 10, day, hour).getTime();
  const days = scope => [new Date(scope.from).getDate(), new Date(scope.until).getDate()];
  // Monday the 16th ran. The Mac slept through Tuesday's slot and woke Wednesday at 7:30, which runs Tuesday's slot.
  assert.deepEqual(days(podcastDigestWindow(['show'], at(17), at(16))), [16, 17], 'Monday, not Tuesday');
  // Wednesday's own slot then covers Tuesday, so no day is covered twice or missed.
  assert.deepEqual(days(podcastDigestWindow(['show'], at(18), at(17))), [17, 18]);
  // After days asleep, one run covers all of them, at most a week.
  assert.deepEqual(days(podcastDigestWindow(['show'], at(20), at(16))), [16, 20]);
  assert.deepEqual(days(podcastDigestWindow(['show'], at(30), at(16))), [23, 30]);
  // A second slot on the same day covers the day before, as a first run does.
  assert.deepEqual(days(podcastDigestWindow(['show'], at(20, 20), at(20, 8))), [19, 20]);
  assert.deepEqual(days(podcastDigestWindow(['show'], at(20))), [19, 20]);
});
