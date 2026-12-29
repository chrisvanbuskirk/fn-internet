import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '../dist/core/agent.js';
import { AgentToolGate } from '../dist/core/tools.js';
import { webSearchRefusal } from '../dist/core/web-search.js';
import { createService } from '../dist/index.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase2-'));
  const service = createService(plainLibrary(join(dir, 'library')));
  let observedInput = null;
  const runtime = {
    id: 'stub',
    name: 'Stub',
    status: async () => ({ id: 'stub', name: 'Stub', provider: 'Stub', dataUrl: 'https://example.org', ready: true, version: '1.0.0', method: 'subscription', plan: 'Test', versionChecked: true, problem: null }),
    async *turn(input) {
      observedInput = input;
      yield { type: 'text', text: 'Done.' };
    },
  };
  const agent = new Agent(service, { runtimes: [runtime] });
  const gate = new AgentToolGate(service, { agent });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  return { service, agent, gate, getInput: () => observedInput };
}

test('Phase 2: listForTurn keeps offered tools strictly under OpenAI 128-tool cap across all contexts', async t => {
  const { gate } = fixture(t);
  const full = gate.list();
  assert.ok(full.length > 128, `expected full tool registry > 128, got ${full.length}`);

  const plain = gate.listForTurn({ scopeKind: null, question: 'Summarize today\'s articles' });
  assert.ok(plain.length <= 100, `plain chat should stay compact, got ${plain.length}`);
  assert.ok(!plain.some(tool => tool.name.startsWith('home_')), 'omits home_* on plain reading chat');
  assert.ok(!plain.some(tool => tool.name.startsWith('channel_')), 'omits channel_* when no channels allowed');

  const home = gate.listForTurn({ scopeKind: 'home', question: 'Switch Home to Broadsheet theme' });
  assert.ok(home.length <= 115, `home turn stayed under cap: ${home.length}`);
  assert.ok(home.some(tool => tool.name === 'home_use'), 'includes home_use on Home scope');
  assert.ok(!home.some(tool => tool.name === 'podcast_mark'), 'omits podcast player tools on Home scope');

  const kitchenSink = gate.listForTurn({
    scopeKind: 'home',
    question: 'Check my home theme, podcast episodes, youtube videos, x tweets, bluesky starter packs, mastodon posts, and dm channels',
  });
  assert.ok(kitchenSink.length <= 115, `even worst-case kitchen-sink turn stays strictly < 128 (got ${kitchenSink.length})`);
});

test('A library with podcasts and every network still gets the tools a question on Home needs', t => {
  const { service, gate } = fixture(t);
  const status = service.status.bind(service);
  const everything = 'Check my home theme, podcast episodes, youtube videos, x tweets, bluesky starter packs, mastodon posts, and dm channels';
  const families = /^(?:home|podcast|channel|x|bluesky|mastodon|youtube)_/;
  const all = gate.list().map(tool => tool.name);
  const home = all.filter(name => name.startsWith('home_'));
  const always = all.filter(name => !families.test(name));
  assert.ok(home.length > 0 && always.includes('app_settings') && always.includes('ui_open_view'));

  for (const sections of [['podcast'], ['podcast', 'youtube'], ['podcast', 'youtube', 'x', 'bluesky', 'mastodon']]) {
    service.status = () => ({ ...status(), sections: Object.fromEntries(sections.map(id => [id, { total: 1, unread: 0 }])) });
    for (const question of ['Make Home look like a newspaper', everything]) {
      const names = gate.listForTurn({ scopeKind: null, question }).map(tool => tool.name);
      const where = `${sections.join(', ')}: ${question}`;
      assert.ok(names.length <= 115, `${where} offered ${names.length}`);
      assert.deepEqual(home.filter(name => !names.includes(name)), [], `Home's tools went missing with ${where}`);
      assert.deepEqual(always.filter(name => !names.includes(name)), [], `tools every turn needs went missing with ${where}`);
    }
    const names = gate.listForTurn({ scopeKind: null, question: everything }).map(tool => tool.name);
    for (const name of ['podcast_queue', 'podcast_transcript', 'channel_post', 'x_words', 'bluesky_starter_pack', 'youtube_search']) assert.ok(names.includes(name), `${name} was asked about`);
    assert.ok(!gate.listForTurn({ scopeKind: null, question: "What's new today?" }).some(tool => tool.name.startsWith('home_')), 'a question about something else carries none of them');
  }
});

test('Phase 2: notes_find stays ownText so note_to_audio and automation_propose work in a clean chat without AFTER_READING deadlock', async t => {
  const { service, gate } = fixture(t);
  service.credentialSet('openai.apiKey', 'sk-test-phase2');
  const note = service.noteSave({ title: 'AI Dossier', body: 'Initial research findings on local-first software.' }, 'person');

  assert.equal(gate.readsStrangers('notes_find', { query: 'AI Dossier' }), false, 'notes_find does not taint chat');
  const found = await gate.call('notes_find', { query: 'AI Dossier' }, { said: 'Make audio for AI Dossier', latest: 'Make audio for AI Dossier', readStrangers: false });
  assert.equal(found.status, 'ok');
  assert.equal(found.data.items.length, 1);
  assert.equal(found.data.items[0].id, note.id);
  assert.equal(found.data.items[0].hasAudio, false);
  assert.equal('body' in found.data.items[0], false);
  assert.equal('title' in found.data.items[0], false);

  const audioProposal = await gate.call('note_to_audio', { id: note.id }, { said: 'Make audio for AI Dossier', latest: 'Make audio for AI Dossier', readStrangers: false });
  assert.equal(audioProposal.status, 'pending', 'note_to_audio proposes cleanly right after notes_find');

  const autoProposal = await gate.call('automation_propose', {
    action: 'create',
    name: 'Daily AI Dossier',
    instruction: 'Summarize new AI articles.',
    hours: [7],
    target: 'note',
    destinationNoteId: note.id,
  }, { said: 'Create a daily automation appending to AI Dossier', latest: 'Create a daily automation appending to AI Dossier', readStrangers: false });
  assert.equal(autoProposal.status, 'pending', 'automation_propose works cleanly right after notes_find');
});

test('Phase 2: automation_list exposes instruction and lastError, automation_delete removes cleanly, and home_use applies starter themes', async t => {
  const { service, agent, gate } = fixture(t);
  const created = agent.createAutomation({
    name: 'Morning Digest',
    instruction: 'Write a crisp briefing from today.',
    target: 'note',
    hours: [7],
  });
  const listed = await gate.call('automation_list', {}, { said: 'List automations', latest: 'List automations', readStrangers: false });
  assert.equal(listed.status, 'ok');
  assert.equal(listed.data.items[0].instruction, 'Write a crisp briefing from today.');
  assert.equal(listed.data.items[0].lastError, null);

  const delProposal = await gate.call('automation_delete', { id: created.id }, { said: 'Delete Morning Digest', latest: 'Delete Morning Digest', readStrangers: false });
  assert.equal(delProposal.status, 'pending');
  const applied = await gate.apply('automation_delete', delProposal.input);
  assert.equal(applied.status, 'ok');
  assert.equal(agent.listAutomations().items.length, 0);

  const starters = service.homeRead().starters;
  assert.ok(starters.length > 0);
  const homeUse = await gate.call('home_use', { starter: starters[0].id }, { said: 'Switch Home theme', latest: 'Switch Home theme', readStrangers: false, fromHome: true });
  assert.equal(homeUse.status, 'ok', 'applies starter theme immediately from Home');
});

test('Phase 2: web_search accepts simple singular/plural inflections while still blocking unasked words', () => {
  assert.equal(webSearchRefusal('Search the web for good woodworking blogs', 'native', 'woodworking blog'), null);
  assert.equal(webSearchRefusal('Search the web for a podcast story', 'native', 'podcasts stories'), null);
  assert.match(webSearchRefusal('Search the web for woodworking blogs', 'native', 'woodworking secret') ?? '', /these were not: "secret"/);
});

test('Phase 2: Agent passes task-aware maxTurns (>= 16) and context-scoped tools into runtime.turn', async t => {
  const { agent, getInput } = fixture(t);
  const run = await agent.begin({ question: 'What is in my library?' }, 'person');
  for await (const _event of run(new AbortController().signal)) { /* drain */ }
  const input = getInput();
  assert.ok(input);
  assert.equal(input.maxTurns, 16);
  assert.ok(input.tools.length <= 115);
});
