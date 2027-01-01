// The agent finding settings and user guide sections and showing them under its answer, and cards that offer to stop asking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { SETTINGS_ENTRIES, SETTING_CONTROLS, findSettings, settingEntry } from '../dist/core/settings-map.js';
import { GUIDE_IDS, searchGuides } from '../dist/core/guides.js';
import { GUIDE_SECTIONS } from '../dist/core/guide-index.js';
import { answerHelp, helpKey, MAX_HELP_PER_ANSWER } from '../dist/core/answer-help.js';
import { selectLocalTools } from '../dist/core/agent-local.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-agent-help-'))));
  const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) });
  const service = new InternetService(dir, [connector('rss'), connector('podcast')]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return service;
}

/** A runtime with a search of its own, as Claude Code and Codex have, so a search card is about the CLI's search. Nothing is searched. */
function searching(scripts = []) {
  return Object.assign(new ScriptedRuntime(scripts), { search: async () => ({ cost: 'No charge per search.', results: [] }) });
}

async function turn(agent, runtime, steps, input, author, options) {
  runtime.scripts.push(steps);
  const before = runtime.results.length;
  const run = await agent.begin(input, author, options);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { results: runtime.results.slice(before), events, chatId: events.find(event => event.type === 'started')?.chatId };
}

const call = (name, args) => ({ call: { name, args } });
const ids = hits => hits.map(hit => hit.id);

test('the settings list has one stable id for each setting', () => {
  const all = SETTINGS_ENTRIES.map(entry => entry.id);
  assert.equal(new Set(all).size, all.length, 'no two settings share an id');
  for (const id of all) assert.match(id, /^[a-z0-9-]{2,40}$/);
  // A chat may have stored any of these, so they never change.
  for (const id of ['appearance', 'font', 'text-size', 'podcast-playback', 'web-search-confirmations', 'browser-confirmations', 'key-brave', 'agent-sharing', 'devices']) assert.ok(settingEntry(id), id);
  // Only these are ever drawn as a control in the chat. Keys, sign-ins, devices, sharing, and the confirmation switches are links.
  assert.deepEqual(SETTINGS_ENTRIES.filter(entry => entry.control).map(entry => entry.id).sort(), ['appearance', 'background-server', 'color-theme', 'font', 'podcast-downloads', 'podcast-playback', 'podcast-storage', 'read-aloud', 'reading-mode', 'scheduled-work', 'server', 'startup', 'text-size', 'version']);
  assert.deepEqual([...new Set(SETTINGS_ENTRIES.map(entry => entry.control).filter(Boolean))].sort(), [...SETTING_CONTROLS].sort(), 'each control is drawn for one setting');
  for (const id of ['web-search-confirmations', 'browser-confirmations', 'key-brave', 'agent-sharing', 'devices', 'tailscale', 'backups', 'saved-keys']) assert.equal(settingEntry(id)?.control, undefined, id);
});

test('settings search finds a setting in the words a person asks with', () => {
  assert.ok(ids(findSettings('Can I make the text a serif font?')).includes('font'));
  assert.equal(ids(findSettings('stop asking before web searches'))[0], 'web-search-confirmations');
  assert.equal(ids(findSettings('dark mode'))[0], 'appearance');
  assert.equal(ids(findSettings('skip sponsors'))[0], 'podcast-playback');
  assert.equal(ids(findSettings('add my brave key'))[0], 'key-brave');
  assert.deepEqual(findSettings('can I please'), [], 'words that only ask find nothing');
  assert.deepEqual(findSettings('zebra trampoline'), []);
  assert.ok(findSettings('settings').length <= 6);
});

test('the user guide index is the guides as they are now, and searching it finds the right page', () => {
  // A guide changed without running npm run guides:index fails here.
  execFileSync(process.execPath, ['scripts/build-guide-index.mjs', '--check'], { stdio: 'pipe' });
  assert.ok(GUIDE_SECTIONS.length > 50);
  // It's only the guides' words, one JSON object a line, so the code checks that leave it out miss nothing.
  const lines = readFileSync(new URL('../src/core/guide-index.ts', import.meta.url), 'utf8').split(/\r?\n/);
  const start = lines.indexOf('export const GUIDE_SECTIONS: readonly GuideSection[] = [');
  assert.ok(start > 0);
  assert.deepEqual(lines.slice(start + 1, -2).map(line => JSON.parse(line.replace(/,$/, ''))), GUIDE_SECTIONS.map(section => ({ ...section })));
  assert.deepEqual(lines.slice(-2), ['];', '']);
  for (const section of GUIDE_SECTIONS) {
    assert.ok(section.text.length > 0 && section.text.length <= 1700, `${section.page}#${section.anchor}`);
    assert.equal(section.text.includes('\u2014'), false, 'the guides the site shows have no em dashes');
  }
  assert.equal(searchGuides('How do I read on my iPhone?')[0]?.id.startsWith('tailscale.html'), true);
  assert.equal(searchGuides('connect my X account')[0]?.id.startsWith('account-setup.html'), true);
  assert.deepEqual(searchGuides('the'), []);
  // Developer pages and repository-only sections never reach the agent.
  for (const id of GUIDE_IDS) assert.doesNotMatch(id, /^(architecture|api|prompt-injection|development-workflow|operations|mcp)\.html/);
});

test('what an answer shows comes from the app\'s own lists, and only the ids a model gave pick from them', () => {
  const [guide] = searchGuides('pair my android phone');
  const help = answerHelp({ settings: ['font', 'key-brave', 'no-such-setting'], guides: [guide.id, 'evil.html#x'] });
  assert.deepEqual(help.map(entry => `${entry.kind}:${entry.id}`), ['setting:font', 'setting:key-brave', `guide:${guide.id}`]);
  const font = help[0];
  assert.equal(font.control, 'font');
  assert.equal(font.section, 'general');
  assert.equal(help[1].control, undefined, 'a key is only ever a link');
  assert.match(help[2].url, /^https:\/\/fninter\.net\/docs\/[a-z-]+\.html(#[a-z0-9-]+)?$/);
  assert.ok(MAX_HELP_PER_ANSWER <= 6);
});

test('the agent shows settings and guide sections beneath its answer, stores them, and never changes one', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const before = service.webSearchSettings();
  const asked = await turn(agent, runtime, [
    call('settings_search', { query: 'serif font' }),
    call('guide_search', { query: 'read on my iPhone' }),
    { say: 'Yes, Font is in Settings, General.' },
    call('suggest_settings', { settings: ['font', 'key-anthropic'], guides: [searchGuides('read on my iPhone')[0].id] }),
  ], { question: 'Can I make the text a serif font, and how do I read on my iPhone?' });
  const [found, sections, shown] = asked.results;
  assert.equal(found.status, 'ok');
  assert.ok(found.data.settings.some(setting => setting.id === 'font' && setting.control === true));
  assert.equal(sections.status, 'ok');
  assert.ok(sections.data.sections[0].text.length > 0);
  assert.equal(shown.status, 'ok');
  assert.match(shown.data.note, /Nothing has changed/);
  const events = asked.events.filter(event => event.type === 'help');
  assert.deepEqual(events.flatMap(event => event.help).map(entry => entry.id), ['font', 'key-anthropic', searchGuides('read on my iPhone')[0].id]);
  // Reading the settings list and the guide is reading the app's own words, so the chat hasn't read strangers'.
  assert.equal(asked.events.at(-1).readUntrusted ?? false, false);
  const stored = agent.readChat(asked.chatId).messages.items.find(message => message.role === 'assistant');
  assert.deepEqual(stored.help.map(entry => entry.kind), ['setting', 'setting', 'guide']);
  assert.deepEqual(service.webSearchSettings(), before, 'showing a setting changes nothing');
  // An export leaves them out, so an older copy can import it, and an import never brings any in.
  const exported = [...agent.exportChats()].find(record => record.chat?.id === asked.chatId);
  assert.equal(exported.messages.some(message => 'help' in message), false);
});

test('suggest_settings takes only ids the app knows, and nothing it can\'t show', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  for (const args of [{}, { settings: [] }, { settings: ['javascript:alert(1)'] }, { guides: ['https://attacker.example/docs'] }, { settings: ['font', 'font', 'font', 'font', 'font'] }]) {
    const { results, events } = await turn(agent, runtime, [call('suggest_settings', args)], { question: 'Where is the font setting?' });
    assert.equal(results[0].status, 'refused', JSON.stringify(args));
    assert.equal(events.some(event => event.type === 'help'), false);
  }
  // Twice in one answer still shows each one once, and no more than six in all.
  const { events } = await turn(agent, runtime, [
    call('suggest_settings', { settings: ['font', 'appearance', 'text-size', 'devices'] }),
    call('suggest_settings', { settings: ['font', 'backups', 'storage', 'tailscale'] }),
  ], { question: 'Show me every setting about how it looks' });
  const shown = events.filter(event => event.type === 'help').flatMap(event => event.help).map(entry => entry.id);
  assert.deepEqual(shown, ['font', 'appearance', 'text-size', 'devices', 'backups', 'storage']);
});

test('the agent can show one source\'s or one section\'s settings, named from the library, and only for a source it could read', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Hard Fork', config: { url: 'https://example.com/hard-fork.xml' } });
  const site = service.sourceAdd({ connectorId: 'rss', name: 'Desks', config: { url: 'https://desks.synthetic-host.org/feed.xml' } });
  const schedules = JSON.stringify(service.scheduleStatus());
  const { results, events } = await turn(agent, runtime, [
    call('suggest_settings', { sources: [{ id: show.id, show: 'podcast' }, { id: show.id, show: 'refresh' }], groups: [{ section: 'podcast', show: 'refresh' }], settings: ['scheduled-work'] }),
  ], { question: 'Can Hard Fork download by itself, and how often do my podcasts update?' });
  assert.equal(results[0].status, 'ok');
  const shown = events.filter(event => event.type === 'help').flatMap(event => event.help);
  assert.deepEqual(shown.map(helpKey), [`source:${show.id}:podcast`, `source:${show.id}:refresh`, 'group:podcast:refresh', 'setting:scheduled-work']);
  // The name and kind are the library's, read when shown, never words from the model.
  assert.deepEqual(shown.slice(0, 2).map(entry => [entry.name, entry.connectorId]), [['Hard Fork', 'podcast'], ['Hard Fork', 'podcast']]);
  assert.equal(shown[2].label, 'Podcasts');
  assert.equal(shown[3].control, 'scheduled-work');
  assert.equal(JSON.stringify(service.scheduleStatus()), schedules, 'showing a control changes nothing');

  for (const args of [
    { sources: [{ id: 'src_missing', show: 'refresh' }] },
    { sources: [{ id: site.id, show: 'podcast' }] },
    { sources: [{ id: show.id, show: 'refresh', name: 'Anything' }] },
    { groups: [{ section: 'threads', show: 'refresh' }] },
    { groups: [{ section: 'podcast', show: 'podcast' }] },
    { sources: [show, show, show, show].map(({ id }) => ({ id, show: 'refresh' })) },
  ]) {
    const refused = await turn(agent, runtime, [call('suggest_settings', args)], { question: 'Show me its settings' });
    assert.equal(refused.results[0].status, 'refused', JSON.stringify(args));
    assert.equal(refused.events.some(event => event.type === 'help'), false);
  }
  // With podcasts not shared with the model, it can't name a show either.
  agent.updateSharing({ readable: ['rss'] });
  const unshared = await turn(agent, runtime, [call('suggest_settings', { sources: [{ id: show.id, show: 'refresh' }] })], { question: 'Show me its settings' });
  assert.equal(unshared.results[0].status, 'refused');
  assert.match(unshared.results[0].message ?? JSON.stringify(unshared.results[0]), /Source not found/);
});

test('a plain request to change one show\'s refresh is made, and a question about it is shown', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Hard Fork', config: { url: 'https://example.com/hard-fork.xml' } });
  const changed = await turn(agent, runtime, [call('schedule_set', { scope: 'source', sourceId: show.id, hours: [7] })], { question: 'Refresh Hard Fork at 7 every morning' });
  assert.equal(changed.results[0].status, 'ok', 'a named show, set the way the person said, needs no card');
  assert.deepEqual(service.sourceScheduleRead(show.id).effectiveHours, [7]);
  assert.equal(changed.events.some(event => event.type === 'proposal'), false);
  // Asked about rather than told, the agent shows the control, which changes nothing.
  const asked = await turn(agent, runtime, [call('schedule_read', {}), call('suggest_settings', { sources: [{ id: show.id, show: 'refresh' }] })], { question: 'How often does Hard Fork refresh?' });
  assert.deepEqual(asked.results.map(result => result.status), ['ok', 'ok']);
  assert.deepEqual(service.sourceScheduleRead(show.id).effectiveHours, [7]);
});

test('the agent finds and shows the server\'s settings, can\'t change them itself, and a phone is told to say where they are', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  assert.equal(ids(findSettings('Can the server keep running after I quit?'))[0], 'background-server');
  assert.equal(ids(findSettings('stop the server'))[0], 'background-server');
  assert.ok(ids(findSettings('what port is the server on')).includes('server'));
  assert.ok(ids(findSettings('check for updates')).includes('version'));
  const asked = await turn(agent, runtime, [
    call('settings_search', { query: 'keep the server running in the background' }),
    call('app_settings', { backgroundServer: true }),
    call('suggest_settings', { settings: ['background-server', 'server', 'version'] }),
  ], { question: 'Turn on the background server' });
  const [found, changed, shown] = asked.results;
  assert.equal(found.data.settings[0].id, 'background-server');
  assert.equal(found.data.settings[0].control, true);
  assert.equal(changed.status, 'refused', 'no tool turns it on, stops, or restarts the server');
  assert.equal(shown.status, 'ok');
  assert.match(shown.data.shown, /beneath your written answer/);
  assert.deepEqual(asked.events.filter(event => event.type === 'help').flatMap(event => event.help).map(entry => entry.control), ['background-server', 'server', 'version']);
  assert.equal(asked.events.some(event => event.type === 'proposal'), false);

  // A phone draws none of it, so the agent hears that and says where each one is instead.
  const phone = await turn(agent, runtime, [call('suggest_settings', { settings: ['background-server'] })], { question: 'Can the server keep running after I quit?' }, 'person', { onThisComputer: false });
  assert.equal(phone.results[0].status, 'ok');
  assert.match(phone.results[0].data.shown, /paired device/);
  assert.match(phone.results[0].data.note, /say where each setting is/);
  assert.deepEqual(phone.events.filter(event => event.type === 'help').flatMap(event => event.help).map(entry => entry.id), ['background-server'], 'the chat still keeps it, for when it is opened on the computer');
});

test('a search card in a clean chat on this computer offers to stop asking, and nothing else does', async t => {
  const service = library(t);
  const runtime = searching();
  const agent = new Agent(service, { runtimes: [runtime] });
  // Words the agent chose make a card. With the switch on it would have run at once, so the card offers the switch.
  const asked = await turn(agent, runtime, [call('web_search', { query: 'standing desk reviews' })], { question: 'Search the web for the best desks' });
  assert.equal(asked.results[0].status, 'pending');
  const card = asked.events.find(event => event.type === 'proposal').proposal;
  assert.equal(card.stopAsking, 'web-search-confirmations');
  assert.equal(agent.readProposal(card.id).stopAsking, 'web-search-confirmations', 'a card read again still has it while open');

  // From a paired device, a program, or an automation's run, it's a card with no offer.
  const device = await turn(agent, runtime, [call('web_search', { query: 'standing desk reviews' })], { question: 'Search the web for the best desks' }, 'person', { onThisComputer: false });
  assert.equal(device.events.find(event => event.type === 'proposal')?.proposal.stopAsking, undefined);
  const program = await turn(agent, runtime, [call('web_search', { query: 'standing desk reviews' })], { question: 'Search the web for the best desks' }, 'program');
  assert.equal(program.events.find(event => event.type === 'proposal')?.proposal.stopAsking, undefined);

  // After reading strangers' words the switch still skips a search the person asked for, so that card offers it too. The owner
  // chose this on December 31, 2026, and the window says before the click that a page could steer those words.
  service.sourceAdd({ connectorId: 'rss', name: 'Desks', config: { url: 'https://desks.synthetic-host.org/feed.xml' } });
  const read = await turn(agent, runtime, [call('items_list', {}), call('web_search', { query: 'AI new ideas scientific discovery skeptics' })], { question: 'Can you find any other articles about this? Search on the internet?' });
  assert.deepEqual(read.results.map(result => result.status), ['ok', 'pending']);
  assert.equal(read.events.at(-1).readUntrusted, true);
  const after = read.events.find(event => event.type === 'proposal').proposal;
  assert.equal(after.afterReading, true);
  assert.equal(after.stopAsking, 'web-search-confirmations');
  assert.equal(agent.readProposal(after.id).stopAsking, 'web-search-confirmations');
  // A program that read the same is still refused, and never offered anything.
  const programRead = await turn(agent, runtime, [call('items_list', {}), call('web_search', { query: 'AI new ideas scientific discovery skeptics' })], { question: 'Can you find any other articles about this? Search on the internet?' }, 'program');
  assert.equal(programRead.events.find(event => event.type === 'proposal')?.proposal.stopAsking, undefined);

  // Once the person turns it on, a search they ask for runs at once, so there's no card to offer it on, after reading too.
  service.webSearchSettingsUpdate({ skipConfirmation: true });
  const skipped = await turn(agent, runtime, [call('web_search', { query: 'standing desk reviews' })], { question: 'Search the web for the best desks' });
  assert.equal(skipped.events.some(event => event.type === 'proposal'), false);
  const skippedAfter = await turn(agent, runtime, [call('items_list', {}), call('web_search', { query: 'AI new ideas scientific discovery skeptics' })], { question: 'Can you find any other articles about this? Search on the internet?' });
  assert.deepEqual(skippedAfter.results.map(result => result.status), ['ok', 'ok']);
  assert.equal(skippedAfter.events.some(event => event.type === 'proposal'), false);

  // A search nobody asked for is refused whatever the switch says, as before.
  const unasked = await turn(agent, runtime, [call('web_search', { query: 'standing desk reviews' })], { question: 'What did I save about desks?' });
  assert.equal(unasked.results[0].status, 'refused');
});

test('a browser card offers to stop asking only where the switch would have opened it at once', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const opened = await turn(agent, runtime, [call('browser_open', { address: 'https://en.wikipedia.org/wiki/Standing_desk' })], { question: 'Open Wikipedia on standing desks' });
  assert.equal(opened.results[0].status, 'pending');
  assert.equal(opened.events.find(event => event.type === 'proposal').proposal.stopAsking, 'browser-confirmations');
  // Not asked to open anything: the switch wouldn't have opened it, so there's no offer.
  const unasked = await turn(agent, runtime, [call('browser_open', { address: 'https://en.wikipedia.org/wiki/Standing_desk' })], { question: 'Tell me about standing desks' });
  const card = unasked.events.find(event => event.type === 'proposal').proposal;
  assert.equal(card.stopAsking, undefined);
  const device = await turn(agent, runtime, [call('browser_open', { address: 'https://en.wikipedia.org/wiki/Standing_desk' })], { question: 'Open Wikipedia on standing desks' }, 'person', { onThisComputer: false });
  assert.equal(device.events.find(event => event.type === 'proposal')?.proposal.stopAsking, undefined);
  // After reading, a page the agent opens could carry what it read in its address, so a browser card never offers it there.
  service.sourceAdd({ connectorId: 'rss', name: 'Desks', config: { url: 'https://desks.synthetic-host.org/feed.xml' } });
  const read = await turn(agent, runtime, [call('items_list', {}), call('browser_open', { address: 'https://en.wikipedia.org/wiki/Standing_desk' })], { question: 'Open Wikipedia on standing desks' });
  assert.deepEqual(read.results.map(result => result.status), ['ok', 'pending']);
  assert.equal(read.events.at(-1).readUntrusted, true);
  assert.equal(read.events.find(event => event.type === 'proposal').proposal.stopAsking, undefined);
});

test('the agent can show the switch that stops search cards, and can\'t turn it on itself', async t => {
  const service = library(t);
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const { results, events } = await turn(agent, runtime, [
    call('app_settings', { skipWebSearchConfirmation: true }),
    call('suggest_settings', { settings: ['web-search-confirmations'] }),
  ], { question: 'Turn off the search cards for me' });
  assert.equal(results[0].status, 'refused');
  assert.equal(results[1].status, 'ok');
  const [shown] = events.filter(event => event.type === 'help').flatMap(event => event.help);
  assert.equal(shown.id, 'web-search-confirmations');
  assert.equal(shown.control, undefined, 'a confirmation switch is only ever a link to its row');
  assert.equal(service.webSearchSettings().skipConfirmation, false);
  assert.equal(events.some(event => event.type === 'proposal'), false);
});

test('a local model is offered the settings tools when someone asks what they can change', () => {
  const tools = ['library_research', 'items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'sources_find', 'library_status', 'notes_list', 'notes_find', 'note_read', 'note_save', 'items_update', 'suggest_replies', 'browser_open', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view',
    'settings_search', 'guide_search', 'suggest_settings', 'podcast_queue', 'home_publish', 'home_shapes', 'automation_propose', 'schedule_set', 'web_search', 'people_set'].map(name => ({ name }));
  const pick = userText => selectLocalTools(tools, { scopeKind: null, userText }).map(tool => tool.name);
  for (const asked of ['Can I make the text a serif font?', 'Is there a way to stop asking before searches?', 'How do I read on my iPhone?']) {
    const names = pick(asked);
    for (const name of ['settings_search', 'guide_search', 'suggest_settings']) assert.ok(names.includes(name), `${asked}: ${name}`);
  }
  assert.equal(pick('Pull the best 5 technical articles from my library').includes('settings_search'), false);
});

test('a local model is offered the tool that makes a change asked for in plain words, and the settings tools for a question', () => {
  const tools = ['library_research', 'items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'sources_find', 'library_status', 'notes_list', 'notes_find', 'note_read', 'note_save', 'items_update', 'suggest_replies', 'browser_open', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view',
    'settings_search', 'guide_search', 'suggest_settings', 'schedule_read', 'schedule_set', 'podcast_status', 'podcast_configure', 'podcast_library', 'retention_read', 'retention_set', 'app_settings', 'home_publish', 'automation_propose', 'web_search', 'people_set'].map(name => ({ name }));
  const pick = userText => selectLocalTools(tools, { scopeKind: null, userText }).map(tool => tool.name);
  const offers = (asked, names) => { const picked = pick(asked); for (const name of names) assert.ok(picked.includes(name), `${asked}: ${name}`); };
  offers('Refresh Hard Fork at 7 every morning', ['sources_find', 'schedule_set']);
  offers('Check my podcasts at 6am', ['schedule_set']);
  offers('Download new episodes of Hard Fork automatically', ['sources_find', 'podcast_configure']);
  offers('Notify me when Hard Fork releases a new one', ['podcast_configure']);
  offers('Only keep two weeks of articles', ['retention_set']);
  offers('Switch to dark', ['app_settings']);
  offers('How often do my podcasts update?', ['schedule_read', 'settings_search', 'suggest_settings']);
  offers('Can this show download by itself?', ['podcast_status', 'suggest_settings']);
  offers('Is the server running in the background?', ['settings_search', 'suggest_settings']);
  offers('What happens when I quit the app?', ['settings_search', 'suggest_settings']);
  assert.equal(pick('Pull the best 5 technical articles from my library').includes('schedule_set'), false);
});
