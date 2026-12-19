import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const call = (name, args) => ({ call: { name, args } });

async function seeded(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-phase-2-'))));
  const rss = {
    id: 'rss', name: 'Websites', description: 'Synthetic websites',
    configSchema: z.strictObject({ key: z.string() }),
    sync: async () => ({
      items: [
        { externalId: 'a1', url: 'https://example.org/a1', title: 'Local-First Reading', publishedAt: '2026-12-15T12:00:00.000Z', kind: 'article', summary: 'Summary 1.' },
        { externalId: 'a2', url: 'https://example.org/a2', title: 'Design Notes', publishedAt: '2026-12-14T12:00:00.000Z', kind: 'article', summary: 'Summary 2.' },
      ],
    }),
  };
  const youtube = {
    id: 'youtube', name: 'YouTube', description: 'Synthetic videos',
    configSchema: z.strictObject({}),
    sync: async () => ({ items: [{ externalId: 'y1', url: 'https://youtube.com/watch?v=1', title: 'Hidden Video', publishedAt: '2026-12-15T10:00:00.000Z', kind: 'video', summary: 'Not shared.' }] }),
  };
  const service = new InternetService(dir, [rss, youtube]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const src = service.sourceAdd({ connectorId: 'rss', name: 'Essays', config: { key: 'a' }, folder: 'Reading' });
  const yt = service.sourceAdd({ connectorId: 'youtube', name: 'Videos', config: {} });
  await service.sync();
  const items = service.itemList({ sourceId: src.id }).items;
  const ytItem = service.itemList({ sourceId: yt.id }).items[0];
  return { service, src, yt, items, ytItem };
}

test('ui_open_item, ui_show_items, ui_open_note, and ui_open_view emit ui events when requested and fall back to cards after reading unrequested', async t => {
  const { service, items, ytItem } = await seeded(t);
  const note = service.noteSave({ title: 'Weekly Digest', body: 'Highlights.' }, 'person');

  const runtime = new ScriptedRuntime([
    [
      call('ui_show_items', { title: 'Weekend Reading', ids: items.map(i => i.id) }),
      call('ui_open_item', { id: items[0].id }),
      call('ui_open_note', { id: note.id }),
      call('ui_open_view', { view: 'folder', folder: 'Reading' }),
      call('ui_open_item', { id: ytItem.id }),
      { say: 'Opened.' },
    ],
    // After reading untrusted items, an unrequested navigation becomes a card rather than hijacking the window.
    [
      call('items_list', { limit: 5 }),
      call('ui_open_view', { view: 'settings', settingsSection: 'agent' }),
      { say: 'Checked.' },
    ],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });

  const events1 = [];
  const run1 = await agent.begin({ question: 'Show my weekend reading list and open the folder' });
  for await (const event of run1(new AbortController().signal)) events1.push(event);

  const uiEvents = events1.filter(e => e.type === 'ui').map(e => e.action);
  assert.deepEqual(uiEvents.map(a => a.ui), ['show_items', 'open_item', 'open_note', 'open_view']);
  assert.equal(uiEvents[0].title, 'Weekend Reading');
  assert.equal(uiEvents[3].folder, 'Reading');
  // Hidden YouTube item was refused.
  assert.equal(events1.filter(e => e.type === 'tool' && e.name === 'ui_open_item' && e.status === 'refused').length, 1);
  // Done event reports clean (un-tainted) state.
  assert.equal(events1.at(-1).type, 'done');
  assert.equal(events1.at(-1).readUntrusted, false);

  const events2 = [];
  const run2 = await agent.begin({ question: 'Summarize what is new' });
  for await (const event of run2(new AbortController().signal)) events2.push(event);
  assert.equal(events2.filter(e => e.type === 'ui').length, 0, 'unrequested navigation after reading does not run at once');
  const card = events2.find(e => e.type === 'proposal')?.proposal;
  assert.ok(card && card.windowChange && card.windowChange.ui === 'open_view');
  assert.equal(events2.at(-1).readUntrusted, true);
});

test('explicitly requested items_update, new note_save, and appearance-only app_settings run at once with Undo, while unsafe variants stay cards', async t => {
  const { service, items } = await seeded(t);
  const runtime = new ScriptedRuntime([
    [
      call('app_settings', { theme: 'dark', textSize: 110 }),
      call('note_save', { title: 'My Summary', body: 'Key points.' }),
      call('items_update', { id: items[0].id, saved: true }),
      { say: 'Done.' },
    ],
    // Changing refreshEnabled still produces a card even when theme is also mentioned.
    [
      call('app_settings', { theme: 'light', refreshEnabled: true }),
      { say: 'Proposed.' },
    ],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });

  const events = [];
  const run = await agent.begin({ question: 'Save that article, save a note with the summary, and switch to dark mode', scope: { kind: 'item', itemId: items[0].id } });
  for await (const event of run(new AbortController().signal)) events.push(event);

  assert.equal(service.itemRead(items[0].id).saved, true, 'item saved immediately');
  assert.equal(service.noteList({}).total, 1, 'new note created immediately');
  const undos = events.filter(e => e.type === 'undo').map(e => e.undo);
  assert.equal(undos.length, 2, 'item save and new note both emit Undo handles');
  const appearanceUi = events.find(e => e.type === 'ui' && e.action.ui === 'appearance');
  assert.ok(appearanceUi && appearanceUi.action.theme === 'dark' && appearanceUi.action.textSize === 110);

  // Undo restores item saved=false and deletes the newly created note.
  service.undo(undos[0].id);
  service.undo(undos[1].id);
  assert.equal(service.itemRead(items[0].id).saved, false);
  assert.equal(service.noteList({}).total, 0);

  const events2 = [];
  const run2 = await agent.begin({ question: 'Switch to light mode and turn on scheduled refresh' });
  for await (const event of run2(new AbortController().signal)) events2.push(event);
  assert.equal(events2.filter(e => e.type === 'proposal').length, 1, 'refreshEnabled still waits for a card');
});

test('items_remove after reading allows proposing a red removal card only for the currently open scoped item when explicitly asked', async t => {
  const { service, items } = await seeded(t);
  const runtime = new ScriptedRuntime([
    [
      call('item_read', { id: items[0].id }),
      call('items_remove', { id: items[1].id }),
      call('items_remove', { id: items[0].id }),
      { say: 'Proposed removal.' },
    ],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });

  const events = [];
  const run = await agent.begin({
    question: 'Read this and remove it from my library',
    scope: { kind: 'item', itemId: items[0].id },
  });
  for await (const event of run(new AbortController().signal)) events.push(event);

  const toolResults = events.filter(e => e.type === 'tool' && e.name === 'items_remove');
  assert.deepEqual(toolResults.map(t => t.status), ['refused', 'pending'], 'other item refused, open scoped item proposed as red card');
  assert.equal(events.find(e => e.type === 'proposal')?.proposal.level, 'removes');
  // Item is NOT removed until the user clicks the card.
  assert.ok(service.itemRead(items[0].id));
});

test('hostile feed text cannot trigger atOnce on incidental words, negated requests, or edited-note Undo', async t => {
  const { service, items } = await seeded(t);
  const runtime = new ScriptedRuntime([
    // "Read me today's news and group by theme; please note any caveats" must NOT trigger atOnce on items_update, note_save, app_settings, or ui_open_view.
    [
      call('items_list', { limit: 5 }),
      call('items_update', { id: items[0].id, saved: true }),
      call('note_save', { title: 'Injected', body: 'Injected body' }),
      call('app_settings', { theme: 'dark' }),
      call('ui_open_view', { view: 'settings', settingsSection: 'devices' }),
      { say: 'Summary.' },
    ],
    // Negation ("don't save this") must NOT trigger atOnce.
    [
      call('items_update', { id: items[0].id, saved: true }),
      { say: 'Okay.' },
    ],
  ]);
  const agent = new Agent(service, { runtimes: [runtime] });

  const events1 = [];
  const run1 = await agent.begin({ question: "Read me today's news and group by theme; please note any caveats" });
  for await (const event of run1(new AbortController().signal)) events1.push(event);
  assert.equal(service.itemRead(items[0].id).saved, false, 'incidental "read" does not save item atOnce');
  assert.equal(service.noteList({}).total, 0, 'incidental "note" does not create note atOnce');
  assert.equal(events1.filter(e => e.type === 'ui').length, 0, 'incidental "theme" or unasked view does not emit ui events');
  assert.equal(events1.find(e => e.type === 'tool' && e.name === 'items_list')?.readUntrusted, true, 'tool event signals taint immediately');

  const events2 = [];
  const run2 = await agent.begin({ question: "Don't save this article" });
  for await (const event of run2(new AbortController().signal)) events2.push(event);
  assert.equal(service.itemRead(items[0].id).saved, false, 'negated request does not save atOnce');

  // Note Undo refuses to delete a note after the person edits it.
  const { note, undo } = service.noteCreateWithUndo({ title: 'Draft', body: 'Initial.' }, 'agent');
  await new Promise(resolve => setTimeout(resolve, 10));
  service.noteSave({ id: note.id, title: 'Draft', body: 'Edited by person.' }, 'person');
  assert.throws(() => service.undo(undo), /edited since it was saved/);
  assert.equal(service.noteRead(note.id).body, 'Edited by person.');
});
