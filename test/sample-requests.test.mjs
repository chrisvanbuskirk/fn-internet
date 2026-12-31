import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOMATION_SAMPLE_COUNT, AUTOMATION_SAMPLES, CHAT_SAMPLE_COUNT, CHAT_SAMPLES, SHOWN_KEPT, deviceSamples, rememberShown, sampleRequests, searchCostsNothing,
} from '../dist/core/sample-requests.js';
import { TOOLS } from '../dist/core/tools.js';
import { asksToSearch } from '../dist/core/web-search.js';
import { selectLocalTools } from '../dist/core/agent-local.js';
import { CREATE_AUTOMATION } from '../ui/src/lib/composer-draft.ts';

const ALL = [...CHAT_SAMPLES, ...AUTOMATION_SAMPLES];
const EVERYTHING = ['rss', 'podcast', 'youtube', 'x', 'bluesky', 'mastodon', 'saved-page'];
const full = { kinds: new Set(EVERYTHING.filter(kind => kind !== 'saved-page')), readable: EVERYTHING, freeSearch: true };
const empty = { kinds: new Set(), readable: ['rss', 'podcast', 'saved-page'], freeSearch: false };
const pick = (pool, context, seed, recent = [], count = CHAT_SAMPLE_COUNT) => sampleRequests(pool, context, { count, seed, recent });
const ids = samples => samples.map(sample => sample.id);

test('every sample request has its own id and names a tool the agent is offered', () => {
  assert.equal(new Set(ALL.map(sample => sample.id)).size, ALL.length);
  assert.equal(new Set(ALL.map(sample => sample.text)).size, ALL.length);
  for (const sample of ALL) {
    const tool = TOOLS.find(entry => entry.name === sample.uses);
    assert.ok(tool, `${sample.id}: ${sample.uses} is in the tool table`);
    assert.equal(tool.agent.offered, true, `${sample.id}: ${sample.uses} is offered to a model`);
    // Within 80 characters, like a reply a person clicks, so the button shows every word it sends.
    assert.ok(sample.text.length <= 80 || sample.text.startsWith(CREATE_AUTOMATION), `${sample.id} is short enough to show whole`);
  }
});

test('a click on a sample never spends, posts, sends, or removes anything by itself', () => {
  for (const sample of ALL) {
    const tool = TOOLS.find(entry => entry.name === sample.uses);
    assert.ok(!['removes_items', 'changes_account', 'may_spend', 'starts_collection', 'runs_agent'].includes(tool.effect), `${sample.id}: ${tool.effect}`);
    assert.ok(!['send', 'removes'].includes(tool.agent.confirm), `${sample.id}: ${tool.agent.confirm}`);
    // The one that sets spending only ever proposes: a card with the schedule and the words decides.
    if (tool.effect === 'sets_spending') assert.equal(sample.uses, 'automation_propose', sample.id);
    if (tool.effect === 'uses_named_provider') assert.equal(sample.kind, 'web', sample.id);
  }
});

test('only the web samples ask for a web search, and they show only where a search is on the plan', () => {
  for (const sample of ALL) assert.equal(asksToSearch(sample.text), sample.kind === 'web', `${sample.id}: "${sample.text}"`);
  const web = CHAT_SAMPLES.filter(sample => sample.kind === 'web');
  assert.ok(web.length > 0);
  for (const sample of web) {
    assert.equal(sample.when(full), true);
    assert.equal(sample.when({ ...full, freeSearch: false }), false);
  }
});

test('a local model is offered the tool each sample is for', () => {
  const tools = TOOLS.filter(tool => tool.agent.offered).map(({ name }) => ({ name }));
  for (const sample of ALL.filter(entry => entry.kind !== 'web')) {
    const offered = selectLocalTools(tools, { scopeKind: null, section: null, itemConnectorId: null, userText: sample.text }).map(tool => tool.name);
    assert.ok(offered.includes(sample.uses), `${sample.id}: "${sample.text}" offers ${sample.uses}`);
  }
});

test('samples need what they read: the section in the library, and shared with the agent', () => {
  const shown = pool => ids(pool.filter(sample => !sample.when || sample.when(empty)));
  // An empty library gets only what the app can do.
  assert.deepEqual(shown(CHAT_SAMPLES).filter(id => CHAT_SAMPLES.find(sample => sample.id === id).family === 'library'), []);
  assert.ok(shown(CHAT_SAMPLES).includes('text-size'));
  assert.ok(!shown(CHAT_SAMPLES).includes('refresh-times'), 'nothing to refresh');
  assert.ok(!shown(CHAT_SAMPLES).includes('web-science'), 'no free search');
  assert.deepEqual(shown(AUTOMATION_SAMPLES), []);
  // Saved is shared, so a library with a source of any kind gets the Saved ones.
  const saved = { ...empty, kinds: new Set(['bluesky']) };
  assert.ok(CHAT_SAMPLES.find(sample => sample.id === 'saved-topics').when(saved));
  assert.ok(!CHAT_SAMPLES.find(sample => sample.id === 'saved-topics').when({ ...saved, readable: ['rss'] }));

  // Podcasts followed but not shared: their settings still work, reading them doesn't.
  const unshared = { kinds: new Set(['podcast']), readable: ['rss'], freeSearch: false };
  const fit = ids(CHAT_SAMPLES.filter(sample => !sample.when || sample.when(unshared)));
  assert.ok(fit.includes('playback-speed') && fit.includes('podcast-refresh'));
  for (const id of ['podcast-ideas', 'podcast-up-next', 'today-brief', 'sources-quiet']) assert.ok(!fit.includes(id), id);

  // Nobody is offered dark mode who already has it.
  assert.ok(!ids(CHAT_SAMPLES.filter(sample => !sample.when || sample.when({ ...full, dark: true }))).includes('dark-mode'));

  // YouTube shows only once it's shared, which it isn't by default.
  const videos = { kinds: new Set(['youtube']), readable: ['rss', 'podcast'], freeSearch: false };
  assert.ok(!CHAT_SAMPLES.find(sample => sample.id === 'videos-new').when(videos));
  assert.ok(CHAT_SAMPLES.find(sample => sample.id === 'videos-new').when({ ...videos, readable: ['youtube'] }));
});

test('a handful has no two of one kind or about one section, and some of each family', () => {
  for (let seed = 0; seed < 200; seed += 1) {
    const handful = pick(CHAT_SAMPLES, full, seed);
    assert.equal(handful.length, CHAT_SAMPLE_COUNT);
    assert.equal(new Set(handful.map(sample => sample.kind)).size, handful.length, `seed ${seed}: ${ids(handful)}`);
    const abouts = handful.map(sample => sample.about).filter(Boolean);
    assert.equal(new Set(abouts).size, abouts.length, `seed ${seed}: ${ids(handful)}`);
    assert.deepEqual(handful.map(sample => sample.family), ['library', 'library', 'app', 'app']);
    const automations = pick(AUTOMATION_SAMPLES, full, seed, [], AUTOMATION_SAMPLE_COUNT);
    assert.equal(automations.length, AUTOMATION_SAMPLE_COUNT);
    assert.equal(new Set(automations.map(sample => sample.kind)).size, automations.length);
  }
  // With nothing of the library's to ask about, the app's own fill the handful.
  const start = pick(CHAT_SAMPLES, empty, 7);
  assert.equal(start.length, CHAT_SAMPLE_COUNT);
  assert.ok(start.every(sample => sample.family === 'app'));
});

test('the same seed, library, and history give the same handful', () => {
  assert.deepEqual(ids(pick(CHAT_SAMPLES, full, 42, ['help'])), ids(pick(CHAT_SAMPLES, full, 42, ['help'])));
  const seen = new Set();
  for (let seed = 0; seed < 50; seed += 1) seen.add(ids(pick(CHAT_SAMPLES, full, seed)).join());
  assert.ok(seen.size > 30, 'different seeds give different handfuls');
});

test('new chats rotate: each shows what was shown longest ago, so every sample has its turn', () => {
  for (const [pool, count] of [[CHAT_SAMPLES, CHAT_SAMPLE_COUNT], [AUTOMATION_SAMPLES, AUTOMATION_SAMPLE_COUNT]]) {
    const fitting = pool.filter(sample => !sample.when || sample.when(full));
    let recent = [];
    let previous = [];
    const shown = new Set();
    for (let chat = 0; chat < 40; chat += 1) {
      const handful = pick(pool, full, 1000 + chat, recent, count);
      assert.equal(handful.filter(sample => previous.includes(sample)).length, 0, `chat ${chat} repeats the last one`);
      for (const sample of handful) shown.add(sample.id);
      recent = rememberShown(recent, handful);
      previous = handful;
    }
    assert.equal(shown.size, fitting.length, 'every sample that fits was shown');
    assert.ok(recent.length <= SHOWN_KEPT);
  }
});

test('rememberShown puts the latest first and keeps a bounded list', () => {
  const [a, b] = CHAT_SAMPLES;
  assert.deepEqual(rememberShown(['x', a.id, 'y'], [a, b]), [a.id, b.id, 'x', 'y']);
  assert.equal(rememberShown(Array.from({ length: 100 }, (_, at) => `id${at}`), [a]).length, SHOWN_KEPT);
});

test('a web search sample needs an agent whose plan pays for its own search', () => {
  assert.equal(searchCostsNothing({ id: 'claude-code', ready: true, method: 'subscription' }), true);
  assert.equal(searchCostsNothing({ id: 'codex', ready: true, method: 'subscription' }), true);
  assert.equal(searchCostsNothing({ id: 'claude-code', ready: true, method: 'apiKey' }), false, 'each search is billed');
  assert.equal(searchCostsNothing({ id: 'codex', ready: false, method: 'subscription' }), false);
  assert.equal(searchCostsNothing({ id: 'grok', ready: true, method: 'subscription' }), false, 'no search of its own');
  assert.equal(searchCostsNothing({ id: 'local-model', ready: true, method: null }), false);
  assert.equal(searchCostsNothing(undefined), false);
});

test('automation samples are drafts of the words Create with chat starts with', () => {
  for (const sample of AUTOMATION_SAMPLES) assert.ok(sample.text.startsWith(CREATE_AUTOMATION), sample.id);
  for (const sample of CHAT_SAMPLES) assert.ok(!sample.text.startsWith(CREATE_AUTOMATION), sample.id);
});

test('another device is offered nothing only the window can do, and a program nothing that needs the person', () => {
  const person = deviceSamples(true);
  const program = deviceSamples(false);
  // Settings and Home draw beneath the answer only in the window, and automations are made on this computer.
  for (const sample of person) {
    assert.ok(!['setting', 'home', 'automation'].includes(sample.kind), sample.id);
    assert.notEqual(sample.uses, 'settings_search', sample.id);
  }
  assert.ok(!person.some(sample => AUTOMATION_SAMPLES.includes(sample)));
  // A device that can't approve speaks as a program: no directory, search or note made from its words.
  for (const sample of program) {
    assert.ok(!['podcast_search', 'podcast_top', 'web_search', 'note_save'].includes(sample.uses), sample.id);
    assert.equal(TOOLS.find(entry => entry.name === sample.uses).agent.personOnly, undefined, sample.id);
  }
  assert.ok(program.length < person.length && person.length < CHAT_SAMPLES.length);
  // Still enough for a handful in a full library and a new one, with some of each family where it can.
  for (const pool of [person, program]) {
    const handful = pick(pool, full, 9);
    assert.equal(handful.length, CHAT_SAMPLE_COUNT);
    assert.deepEqual(new Set(handful.map(sample => sample.family)), new Set(['library', 'app']));
    assert.ok(pick(pool, empty, 9).length >= 2);
  }
});
