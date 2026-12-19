import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { InternetService } from '../dist/core/service.js';
import { Agent } from '../dist/core/agent.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

function connector(id, itemsFn) {
  return {
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({ cursor: {}, items: itemsFn(source) }),
  };
}

function makeEnv(t, { steps = [], now = () => Date.parse('2026-12-19T14:00:00Z'), items = () => [], models } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase3-'));
  let clock = now();
  const getNow = () => clock;
  const service = new InternetService(dir, [
    connector('rss', items),
    connector('bluesky', () => []),
  ], { now: getNow });
  const runtime = new ScriptedRuntime(steps, { id: 'codex', name: 'Codex', ...(models ? { models } : {}) });
  const agent = new Agent(service, { runtimes: [runtime], now: getNow });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { dir, service, agent, runtime, setNow: value => { clock = value; } };
}

test('target: note creates a dated briefing note, updates lastNoteId, and indexes backlinks', async t => {
  const { service, agent, runtime } = makeEnv(t, {
    items: () => [{ externalId: 'a1', url: 'https://example.com/a1', title: 'First story', summary: 'Summary A', kind: 'article', publishedAt: '2026-12-19T12:00:00Z' }],
  });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'News', folder: 'Tech', config: {} });
  await service.sync(source.id);
  const item = service.itemList({ sourceId: source.id }).items[0];
  runtime.scripts.push([{ say: `Morning summary highlighting item:${item.id}.` }]);

  const created = agent.createAutomation({
    name: 'Morning Briefing',
    instruction: 'Summarize today.',
    target: 'note',
    hours: [7],
    scope: { folders: ['Tech'], window: 'today' },
  });
  assert.equal(created.target, 'note');
  assert.equal(created.lastNoteId, null);

  const run = await agent.startAutomation(created.id, new AbortController().signal);
  await run.finished;

  const after = agent.readAutomation(created.id).automation;
  assert.ok(after.lastNoteId, 'lastNoteId should be recorded');
  const note = service.noteRead(after.lastNoteId);
  assert.match(note.title, /^Morning Briefing \(\d{4}-\d{2}-\d{2}\)$/);
  assert.equal(note.createdBy, 'agent');
  assert.match(note.body, new RegExp(`item:${item.id}`));

  const refs = service.itemReferences(item.id, { includeChats: true });
  assert.equal(refs.notes.length, 1);
  assert.equal(refs.notes[0].id, note.id);
  assert.equal(refs.chats.length, 1);
  assert.equal(refs.chats[0].id, run.chatId);
});

test('living dossier appends dated sections and trims oldest blocks past 12,000 chars', async t => {
  const { service, agent, runtime, setNow } = makeEnv(t);
  const dossier = service.noteSave({ title: 'AI Watchlist', body: 'Initial notes.' }, 'person');

  const auto = agent.createAutomation({
    name: 'AI Tracker',
    instruction: 'Track AI news.',
    target: 'note',
    destinationNoteId: dossier.id,
    hours: [8],
  });
  assert.equal(auto.destinationNoteId, dossier.id);

  // Run 1: appends ~5,500 chars
  const block1 = `FIRST_RUN_${'A'.repeat(5500)}`;
  runtime.scripts.push([{ say: block1 }]);
  let run = await agent.startAutomation(auto.id, new AbortController().signal);
  await run.finished;

  // Run 2 next day: appends ~5,500 chars
  setNow(Date.parse('2026-12-20T14:00:00Z'));
  const block2 = `SECOND_RUN_${'B'.repeat(5500)}`;
  runtime.scripts.push([{ say: block2 }]);
  run = await agent.startAutomation(auto.id, new AbortController().signal);
  await run.finished;

  // Run 3 next day: appends ~5,500 chars -> forces trimming of oldest block while keeping newest intact
  setNow(Date.parse('2026-12-21T14:00:00Z'));
  const block3 = `THIRD_RUN_${'C'.repeat(5500)}`;
  runtime.scripts.push([{ say: block3 }]);
  run = await agent.startAutomation(auto.id, new AbortController().signal);
  await run.finished;

  const updated = service.noteRead(dossier.id);
  assert.ok(updated.body.length <= 12_000, `Expected <= 12000 chars, got ${updated.body.length}`);
  assert.ok(updated.body.includes('THIRD_RUN_'), 'Newest briefing must be preserved completely');
  assert.ok(updated.body.includes('SECOND_RUN_'), 'Second briefing should still fit');
  assert.ok(!updated.body.includes('Initial notes.'), 'Oldest content should be trimmed');
  assert.equal(agent.readAutomation(auto.id).automation.lastNoteId, dossier.id);
});

test('skipIfEmpty skips empty scheduled runs without calling the model, runs next due, and allows manual run', async t => {
  const start = new Date(2026, 11, 19, 6, 30, 0).getTime();
  const { service, agent, runtime, setNow } = makeEnv(t, {
    now: () => start,
    items: () => [{ externalId: 'b1', url: 'https://example.com/b1', title: 'Tech story', summary: 'Body', kind: 'article', publishedAt: new Date(2026, 11, 19, 6, 45, 0).toISOString() }],
  });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Tech Feed', folder: 'Tech', config: {} });
  await service.sync(source.id);

  // Empty folder automation due earlier (at 7am)
  const emptyAuto = agent.createAutomation({
    name: 'Finance Watch',
    instruction: 'Check finance.',
    target: 'note',
    hours: [7],
    scope: { folders: ['Finance'], window: 'today', skipIfEmpty: true },
  });
  // Non-empty folder automation due next (at 8am)
  const activeAuto = agent.createAutomation({
    name: 'Tech Watch',
    instruction: 'Check tech.',
    target: 'note',
    hours: [8],
    scope: { folders: ['Tech'], window: 'today', skipIfEmpty: true },
  });

  setNow(new Date(2026, 11, 19, 8, 5, 0).getTime());
  runtime.scripts.push([{ say: 'Tech briefing ready.' }]);
  const chatId = await agent.runDueAutomation(new AbortController().signal);
  assert.ok(chatId, 'Second due automation should run in same tick after first skips');

  const emptyState = agent.readAutomation(emptyAuto.id).automation;
  assert.ok(emptyState.lastRunAt, 'Skipped automation records lastRunAt so it does not loop');
  assert.equal(emptyState.lastChatId, null, 'Skipped automation makes no chat');
  assert.equal(emptyState.lastNoteId, null, 'Skipped automation makes no note');

  const activeState = agent.readAutomation(activeAuto.id).automation;
  assert.equal(activeState.lastChatId, chatId);
  assert.ok(activeState.lastNoteId);

  // Manual run on the empty-scope automation still executes when clicked explicitly
  runtime.scripts.push([{ say: 'Nothing in Finance today.' }]);
  const manual = await agent.startAutomation(emptyAuto.id, new AbortController().signal);
  await manual.finished;
  assert.ok(agent.readAutomation(emptyAuto.id).automation.lastChatId);
});

test('automation_list is clean local read and automation_propose requires review card and rejects programs/automations', async t => {
  const { service, agent, runtime } = makeEnv(t);
  runtime.scripts.push([
    { call: { name: 'automation_list', args: {} } },
    {
      call: {
        name: 'automation_propose',
        args: {
          action: 'create',
          name: 'Daily Tech Note',
          instruction: 'Summarize Tech folder articles from the past 24 hours.',
          target: 'note',
          hours: [8],
          days: [1, 2, 3, 4, 5],
          scope: { folders: ['Tech'], window: 'yesterday', skipIfEmpty: true },
        },
      },
    },
    { say: 'I proposed the Daily Tech Note automation.' },
  ]);

  const answer = await agent.ask({ question: 'Set up a weekday morning Tech folder note automation at 8am.' });
  assert.equal(answer.error, null);
  assert.equal(answer.proposals.length, 1);
  const proposal = answer.proposals[0];
  assert.equal(proposal.level, 'review');
  assert.equal(proposal.afterReading, false, 'automation_list and automation_propose are ownText and must not taint clean chats');
  assert.match(proposal.title, /Create automation .*Daily Tech Note/);
  assert.ok(proposal.changes.some(line => line.includes('8:00 AM (weekdays)')));
  assert.ok(proposal.changes.some(line => line.includes('Summarize Tech folder articles')));

  // MCP cannot apply automation_propose (personApplies: true)
  const mcpTry = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'mcp');
  assert.equal(mcpTry.status, 'unavailable');

  // Paired device cannot apply (needsThisComputer: true)
  const deviceTry = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'device');
  assert.equal(deviceTry.status, 'unavailable');

  // Person on this computer applies it
  const applied = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'person');
  assert.equal(applied.status, 'applied');
  const listed = agent.listAutomations().items;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Daily Tech Note');
  assert.equal(listed[0].target, 'note');
  assert.deepEqual(listed[0].scope, { folders: ['Tech'], window: 'yesterday', skipIfEmpty: true });

  // An automation run itself cannot propose creating another automation
  runtime.scripts.push([
    {
      call: {
        name: 'automation_propose',
        args: { action: 'create', name: 'Recursive', instruction: 'Loop forever', hours: [9] },
      },
    },
    { say: 'Refused.' },
  ]);
  const run = await agent.startAutomation(listed[0].id, new AbortController().signal);
  await run.finished;
  assert.equal(agent.listAutomations().items.length, 1);
  assert.equal(agent.readChat(run.chatId).messages.items[1].proposals.length, 0);
});

test('automation model pinning passes chosen model and falls back cleanly if unavailable', async t => {
  const { agent, runtime } = makeEnv(t, {
    models: [
      { id: 'codex-default', name: 'Default', description: null, isDefault: true },
      { id: 'codex-fast', name: 'Fast', description: null, isDefault: false },
    ],
  });
  const pinned = agent.createAutomation({
    name: 'Pinned Model Auto',
    instruction: 'Run fast.',
    target: 'chat',
    hours: [8],
    runtime: 'codex',
    model: 'codex-fast',
  });
  runtime.scripts.push([{ say: 'Fast result.' }]);
  let run = await agent.startAutomation(pinned.id, new AbortController().signal);
  await run.finished;
  assert.equal(runtime.inputs.at(-1).model, 'codex-fast');

  // Retired / unknown model falls back to null instead of failing the run
  agent.updateAutomation(pinned.id, { model: 'retired-model-id' });
  runtime.scripts.push([{ say: 'Fallback result.' }]);
  run = await agent.startAutomation(pinned.id, new AbortController().signal);
  await run.finished;
  assert.equal(runtime.inputs.at(-1).model, null);
  assert.equal(agent.readAutomation(pinned.id).automation.lastError, null);
});

test('GET /api/v1/items/{id}/references returns note backlinks and gates chats on agent auth', async t => {
  const { service, agent, runtime } = makeEnv(t, {
    items: () => [{ externalId: 'r1', url: 'https://example.com/r1', title: 'Linked Essay', summary: 'Great read', kind: 'article' }],
  });
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Essays', config: {} });
  await service.sync(source.id);
  const item = service.itemList({ sourceId: source.id }).items[0];

  const note = service.noteSave({ title: 'Reading Notes', body: `Loved item:${item.id}.` }, 'person');
  runtime.scripts.push([{ say: `Key takeaway from item:${item.id}.` }]);
  const chatRes = await agent.ask({ question: 'What is the takeaway?', scope: { kind: 'item', itemId: item.id } });

  const agentToken = 'phase3-secret-token';
  const server = createWebServer(service, { agent: { service: agent, token: agentToken } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const port = server.address().port;

  // Without agent token: notes returned, chats omitted
  const noAuth = await fetch(`http://127.0.0.1:${port}/api/v1/items/${encodeURIComponent(item.id)}/references`).then(r => r.json());
  assert.equal(noAuth.notes.length, 1);
  assert.equal(noAuth.notes[0].id, note.id);
  assert.deepEqual(noAuth.chats, []);

  // With agent token: both notes and chats returned
  const withAuth = await fetch(`http://127.0.0.1:${port}/api/v1/items/${encodeURIComponent(item.id)}/references`, {
    headers: { 'X-Fn-Internet-Agent': agentToken },
  }).then(r => r.json());
  assert.equal(withAuth.notes.length, 1);
  assert.equal(withAuth.chats.length, 1);
  assert.equal(withAuth.chats[0].id, chatRes.chatId);

  // Updating note to remove citation clears note_citations immediately
  service.noteSave({ id: note.id, title: 'Reading Notes', body: 'No citations left.' }, 'person');
  const afterEdit = await fetch(`http://127.0.0.1:${port}/api/v1/items/${encodeURIComponent(item.id)}/references`, {
    headers: { 'X-Fn-Internet-Agent': agentToken },
  }).then(r => r.json());
  assert.deepEqual(afterEdit.notes, []);
  assert.equal(afterEdit.chats.length, 1);
});
