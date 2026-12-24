import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod/v4';
import { InternetService } from '../dist/core/service.js';
import { AgentToolGate, MODEL_READABLE_CONNECTORS, TOOLS } from '../dist/core/tools.js';

const mcpPath = fileURLToPath(new URL('../dist/adapters/mcp.js', import.meta.url));
const baseline = JSON.parse(readFileSync(new URL('./fixtures/mcp-tools.json', import.meta.url), 'utf8'));

const SUMMARY = 'S'.repeat(1000);

function connector(id) {
  return {
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({
      cursor: { secret: 'private-cursor' },
      items: [0, 1].map(index => ({ externalId: `${source.name}-${index}`, url: `https://example.com/${source.name}/${index}`, title: `${source.name} story ${index}`, summary: SUMMARY, kind: 'article', imageUrl: 'https://example.com/image.png' })),
    }),
  };
}

async function library(t) {
  const dir = mkdtempSync(join(tmpdir(), 'li-tools-'));
  const service = new InternetService(dir, ['rss', 'podcast', 'youtube', 'x', 'bluesky'].map(connector));
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const sources = {};
  for (const id of ['rss', 'youtube', 'x', 'bluesky']) {
    sources[id] = service.sourceAdd({ connectorId: id, name: `${id}-feed`, config: { key: `private-config-${id}` } });
    await service.sync(sources[id].id);
    if (id !== 'x') continue;
    // X sources start paused, as imported ones do.
    service.sourceUpdate(sources[id].id, { enabled: false });
  }
  return { service, sources, gate: new AgentToolGate(service) };
}

const itemOf = (service, source) => service.itemList({ sourceId: source.id }).items[0];
const offered = gate => Object.fromEntries(gate.list().map(entry => [entry.name, entry.confirm]));

test('online search is not offered over MCP, where a model would choose the words', () => {
  const search = TOOLS.find(tool => tool.name === 'directory_search');
  assert.equal(search.mcp, false);
  assert.equal(search.agent.offered, false);
});

test('MCP surface matches the documented tool contract', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-tools-mcp-'));
  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  t.after(async () => { await client.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath, '--data-dir', dir], stderr: 'pipe' }));
  assert.deepEqual((await client.listTools()).tools, baseline);
});

test('the agent is offered exactly these tools, at these levels', async t => {
  const { gate } = await library(t);
  assert.deepEqual(offered(gate), {
    home_shapes: 'none', home_read: 'none', home_versions: 'none', home_designs: 'none', home_publish: 'one_click', home_patch: 'one_click', home_undo: 'one_click', home_use: 'one_click', home_design_add: 'one_click', home_schedule_set: 'one_click', home_schedule_undo: 'one_click', home_choose: 'one_click',
    collection_log: 'none', sources_list: 'none', sources_audit: 'none', sources_tune: 'review', items_list: 'none', edition: 'none', library_research: 'none', today_read: 'none', item_read: 'none', podcast_transcript: 'none', podcast_status: 'none', podcast_episode: 'none', podcast_markers: 'none', podcast_mark: 'review', podcast_unmark: 'one_click', podcast_transcribe_downloads: 'review', podcast_related: 'none', podcast_add_related: 'outbound', podcast_queue: 'none', podcast_queue_change: 'outbound', podcast_queue_plan: 'outbound', podcast_quote_note: 'one_click', podcast_playback: 'one_click', podcast_preview: 'none', podcast_removal_preview: 'none', podcast_configure: 'removes', podcast_library: 'outbound', podcast_download: 'outbound', podcast_transcribe: 'outbound', podcast_cancel: 'one_click', podcast_pin: 'removes', podcast_progress: 'removes', podcast_remove_download: 'removes', podcast_remove_transcript: 'removes', podcast_remove_downloads: 'removes', catalog_search: 'none',
    schedule_read: 'none', retention_read: 'none', retention_preview: 'none', connectors_list: 'none', credentials_status: 'none', accounts_status: 'none', bluesky_status: 'none', mastodon_status: 'none', library_status: 'none', x_feed_status: 'none', app_settings_read: 'none', people_list: 'none', sites_list: 'none', site_read: 'none', site_search: 'none', site_sign_in_open: 'outbound',
    chat_list: 'none', chat_read: 'none', chat_search: 'none', notes_find: 'none', notes_list: 'none', note_read: 'none', page_read: 'none', item_article: 'none', web_search: 'none', firecrawl_read: 'none',
    items_update: 'removes', items_mark_read: 'review', item_save_url: 'outbound', item_related: 'none', blogroll_discover: 'none', thread_read: 'none', items_fetch_articles: 'outbound', note_save: 'one_click', note_to_audio: 'cost', note_audio_delete: 'one_click', chat_update: 'one_click', chat_export: 'one_click', library_backup: 'one_click',
    automation_list: 'none', automation_propose: 'cost', automation_delete: 'removes',
    ui_open_item: 'one_click', ui_show_items: 'one_click', ui_open_note: 'one_click', ui_open_view: 'one_click',
    catalog_add: 'review', today_rebuild: 'review', people_set: 'review', x_words: 'review', podcast_subscribe: 'outbound', podcast_search: 'outbound', podcast_top: 'outbound', bluesky_starter_packs: 'outbound', bluesky_starter_pack: 'outbound', youtube_search: 'outbound', youtube_subscribe: 'outbound', sources_find: 'none', suggest_replies: 'none', suggest_sources: 'none', source_add_found: 'outbound',
    source_add_address: 'outbound', browser_open: 'outbound', directory_search_open: 'outbound', bluesky_connect: 'outbound', bluesky_reconcile: 'outbound', bluesky_refresh: 'outbound', mastodon_reconcile: 'outbound', mastodon_refresh: 'outbound',
    channel_status: 'none', channel_read: 'none', channel_post: 'send', channel_message: 'send', channel_act: 'send', channel_follow_many: 'send', channel_list: 'send',
    retention_set: 'removes', sources_remove: 'removes', items_remove: 'removes', note_delete: 'removes', schedule_set: 'cost', sources_update: 'cost', sync: 'cost', x_feed_refresh: 'cost', x_feed_settings: 'cost', accounts_import: 'cost', accounts_reconcile: 'cost', app_settings: 'cost',
  });
  for (const entry of gate.list()) {
    assert.equal(entry.jsonSchema.type, 'object', entry.name);
    assert.equal(entry.jsonSchema.additionalProperties, false, entry.name);
    assert.ok(entry.description.length > 20, entry.name);
  }
  assert.deepEqual(MODEL_READABLE_CONNECTORS, ['rss', 'podcast', 'bluesky', 'mastodon', 'x', 'saved-page']);
});

test('the agent is told the person never sees what a read returns, or the buttons in place of an answer', async t => {
  const { gate } = await library(t);
  const agentFacing = Object.fromEntries(gate.list().map(entry => [entry.name, entry.description]));
  for (const name of ['items_list', 'library_research', 'edition', 'today_read']) {
    assert.match(agentFacing[name], /The person sees nothing this returns, and it doesn't filter or change what the app shows them/, name);
    assert.match(agentFacing[name], /write each one in your answer with item:ID/, name);
  }
  // An MCP client sees what a tool returns, so its descriptions stay as they were.
  for (const tool of TOOLS.filter(entry => entry.mcp)) assert.doesNotMatch(tool.description, /The person sees nothing/, tool.name);
  assert.match(agentFacing.suggest_replies, /beneath your written answer/);
  assert.match(agentFacing.suggest_replies, /write it out in full, with item:ID for each item you name, before you call this/);
  const shown = await gate.call('suggest_replies', { replies: ['Read the first one', 'Mark them read'] });
  assert.equal(shown.status, 'ok');
  assert.match(shown.data.buttons, /beneath your written answer/);
  assert.match(shown.data.note, /never what a tool returned/);
  assert.match(shown.data.note, /If your answer isn't written out yet, write it now in full, with item:ID/);
  assert.equal('shown' in shown.data, false, 'nothing in it can read as the answer having been shown');
});

test('every MCP tool that can start spending has to say what it refuses', () => {
  // connections_plan asks X for nothing.
  const notSpendingOnX = new Set(['connections_plan']);
  const canSpend = TOOLS.filter(tool => tool.mcp && ['may_spend', 'sets_spending', 'starts_collection'].includes(tool.effect) && !notSpendingOnX.has(tool.name));
  assert.deepEqual(canSpend.map(tool => tool.name).sort(), ['sources_add', 'sources_update', 'sync']);
  for (const tool of canSpend) assert.equal(typeof tool.mcpRefusal, 'function', `${tool.name} can spend, so it needs mcpRefusal`);
  assert.equal(TOOLS.find(tool => tool.name === 'x_feed_refresh').mcp, false, 'it always spends');
});

test('what a tool can do limits how it may be offered', () => {
  assert.equal(new Set(TOOLS.map(tool => tool.name)).size, TOOLS.length);
  assert.equal(TOOLS.filter(tool => tool.mcp).length, 18);
  for (const tool of TOOLS) {
    assert.ok(tool.effect, `${tool.name} needs an effect`);
    assert.ok(tool.agent, `${tool.name} needs an agent policy`);
    if (!tool.agent.offered) continue;
    if (['may_spend', 'sets_spending'].includes(tool.effect)) assert.equal(tool.agent.confirm, 'cost', `${tool.name} can spend, so it needs a cost card`);
    if (tool.effect === 'removes_items') assert.equal(tool.agent.confirm, 'removes', `${tool.name} can remove what is stored, so it needs a card that says so`);
    // Two reads reach the network with no card. This one is limited to an address the person wrote.
    if (tool.effect === 'reads_named_page') assert.ok(tool.agent.named, `${tool.name} has to be limited to what the person wrote`);
    if (tool.agent.confirm === 'send') assert.ok(tool.agent.outgoing, `${tool.name} has to say what goes out, so it can't go out twice`);
    if (tool.effect === 'reads_clicked_item') assert.ok(tool.agent.clickedItem, `${tool.name} has to be limited to what the person clicked`);
    if (tool.effect === 'reads_signed_in_site') {
      assert.equal(tool.agent.confirm, 'none', tool.name);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      assert.equal(tool.agent.personOnly, true, `${tool.name} can't run from a program or automation`);
      assert.ok(tool.agent.named, `${tool.name} has to verify addresses against the exact allowed list`);
      assert.equal(tool.agent.ownText, undefined, `${tool.name} returns strangers' words`);
      assert.equal(tool.mcp, false, `${tool.name} stays off MCP`);
      continue;
    }
    if (tool.effect === 'searches_site') {
      assert.equal(tool.agent.confirm, 'none', tool.name);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      assert.equal(tool.agent.personOnly, true, `${tool.name} can't run from a program or automation`);
      assert.ok(tool.agent.spoken, `${tool.name} has to check person-spoken words`);
      assert.equal(tool.agent.latestAfterReading, true, `${tool.name} must require latest message words after reading`);
      assert.equal(tool.agent.ownText, undefined, `${tool.name} returns strangers' words`);
      assert.equal(tool.mcp, false, `${tool.name} stays off MCP`);
      continue;
    }
    // Reading the person's own account is off until they turn it on, and it can't choose an address.
    if (tool.effect === 'reads_account') {
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      assert.ok(tool.agent.spends, `${tool.name} has to count what it spends`);
      assert.ok(tool.agent.check, `${tool.name} has to check it was turned on`);
      assert.equal(tool.agent.ownText, undefined, `${tool.name} returns strangers' words`);
      continue;
    }
    // A company the person names, with their own key. It costs a little, so only the message they just sent can ask for it.
    if (tool.effect === 'uses_named_provider') {
      assert.equal(tool.agent.confirm, 'none', tool.name);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      assert.equal(typeof tool.agent.requested, 'function', `${tool.name} has to check the person asked for it`);
      assert.equal(tool.agent.spends?.({}), true, `${tool.name} has to count what it spends`);
      assert.equal(tool.agent.personOnly, true, `${tool.name} can't run from a program's message`);
      assert.equal(tool.agent.ownText, undefined, `${tool.name} returns strangers' words`);
      assert.equal(tool.mcp, false, `${tool.name} has no person's message to check over MCP`);
      continue;
    }
    if (tool.agent.requested) assert.fail(`${tool.name} uses a rule only for a named provider`);
    if (!['reads_named_page', 'reads_clicked_item'].includes(tool.effect) && (['outbound', 'changes_account'].includes(tool.effect) || tool.annotations.openWorldHint)) assert.ok((['outbound', 'cost', 'send'].includes(tool.agent.confirm) || (tool.effect === 'removes_items' && tool.agent.confirm === 'removes')), `${tool.name} reaches the network`);
    if (tool.agent.confirm !== 'none') assert.ok(tool.agent.card, `${tool.name} needs a card`);
    // The one kind of change that can run with no card, and only for what can't leave its own rectangle.
    // Home's page, a search for words the person wrote, and subscribing to and setting up a show they asked for, as the
    // owner chose, and favorites, quieting, and X's words for people and words the person just named. Nothing else runs
    // without a card, and each of these is a card for a program.
    if (tool.agent.atOnce) {
      assert.ok(tool.effect === 'changes_home' || ['directory_search_open', 'podcast_search', 'podcast_top', 'bluesky_starter_packs', 'bluesky_starter_pack', 'podcast_subscribe', 'youtube_search', 'youtube_subscribe', 'source_add_found', 'source_add_address', 'catalog_add', 'schedule_set', 'podcast_configure', 'podcast_download', 'podcast_queue_change', 'podcast_playback', 'sync', 'people_set', 'x_words', 'items_update', 'note_save', 'app_settings', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view'].includes(tool.name), tool.name);
      if (tool.effect === 'changes_home') { assert.equal(tool.mcp, false, tool.name); assert.ok(tool.agent.personApplies, tool.name); }
    }
    if (tool.effect === 'changes_home') assert.ok(tool.agent.atOnce, `${tool.name} needs its rule for when it needs a card`);
    if (tool.agent.confirm === 'none') {
      assert.ok(['local_read', 'reads_named_page', 'reads_clicked_item'].includes(tool.effect), `${tool.name} runs without asking`);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    } else assert.notEqual(tool.effect, 'local_read', tool.name);
  }
});

test('anything the table does not explicitly offer is refused, and nothing runs', async t => {
  const { service, gate } = await library(t);
  let ran = 0;
  const unmarked = { name: 'unmarked', description: 'A new tool without a policy', inputSchema: z.strictObject({}), annotations: {}, effect: 'local_read', mcp: true, run: () => { ran += 1; } };
  const strict = new AgentToolGate(service, { tools: [...TOOLS, unmarked] });
  assert.ok(!strict.list().some(tool => tool.name === 'unmarked'));
  const names = ['unmarked', 'x_feed', 'connections_plan', 'sources_add', 'chat_send', 'chat_start', 'chat_decide', 'Bash', 'WebFetch', 'mcp__evil__tool', '__proto__', 'constructor', 'toString', '', null, undefined, 42, {}];
  for (const name of names) {
    assert.deepEqual(strict.decide(name, {}), { action: 'refuse', reason: 'That tool is not available here.' }, String(name));
    assert.equal((await strict.call(name, {})).status, 'refused', String(name));
    assert.equal((await strict.apply(name, {})).status, 'refused', String(name));
  }
  assert.equal(ran, 0);
  assert.deepEqual(gate.decide('items_update', { id: itemOf(service, service.sourceList().items[0]).id, read: true, sql: 'x' }).action, 'refuse');
});

test('hidden connectors never reach a model through any read', async t => {
  const { service, sources } = await library(t);
  const gate = new AgentToolGate(service, { readable: ['rss', 'podcast', 'bluesky'] });
  const today = service.dailyEdition();
  assert.ok(today.items.some(item => item.connectorId === 'youtube'), 'the fixture selected a hidden item');
  service.sourceUpdate(sources.x.id, { enabled: true });
  const hidden = /youtube-feed|x-feed/;
  const results = [
    await gate.call('items_list', {}),
    await gate.call('items_list', { connectorId: 'x' }),
    await gate.call('items_list', { connectorId: 'youtube' }),
    await gate.call('items_list', { sourceId: sources.youtube.id }),
    await gate.call('items_list', { query: 'story' }),
    await gate.call('sources_list', {}),
    await gate.call('edition', {}),
    await gate.call('today_read', {}),
    await gate.call('library_research', { query: 'story' }),
    await gate.call('library_research', { query: 'story', connectorId: 'youtube' }),
  ];
  for (const result of results) {
    assert.equal(result.status, 'ok');
    assert.doesNotMatch(JSON.stringify(result.data), hidden);
  }
  assert.equal(results[0].data.total, 4, 'only the readable items are counted');
  assert.equal(results[1].data.total, 0);
  assert.equal(results[5].data.total, 2);
  assert.ok(results[7].data.notSharedWithModel > 0, 'the model is told something was held back');
  for (const source of [sources.x, sources.youtube]) {
    const item = itemOf(service, source);
    assert.deepEqual(await gate.call('item_read', { id: item.id }), { status: 'refused', reason: 'Item not found. List items to find an existing ID.' });
    assert.equal(gate.decide('items_update', { id: item.id, read: true }).action, 'refuse');
    assert.equal(gate.decide('sources_update', { id: source.id, weight: 2 }).action, 'refuse');
  }
  assert.equal(itemOf(service, sources.youtube).read, false);
});

test('tool results carry only the allowed fields, with no secrets or private state', async t => {
  const { service, sources, gate } = await library(t);
  service.dailyEdition();
  const item = itemOf(service, sources.rss);
  const texts = await Promise.all([gate.call('items_list', {}), gate.call('sources_list', {}), gate.call('edition', {}), gate.call('today_read', {}), gate.call('item_read', { id: item.id }), gate.call('library_research', { query: 'story' })]);
  for (const { data } of texts) {
    const text = JSON.stringify(data);
    for (const value of ['private-config', 'private-cursor', 'externalId', 'imageUrl', 'lastError', '"config"', '"cursor"']) assert.ok(!text.includes(value), value);
  }
  assert.ok(texts[0].data.items.every(entry => entry.summary.length === 200));
  assert.equal(texts[4].data.summary.length, 1000, 'one item carries its full stored summary');
  assert.deepEqual(Object.keys(texts[4].data).sort(), ['author', 'connectorId', 'hasText', 'id', 'kind', 'publishedAt', 'read', 'saved', 'sourceId', 'sourceName', 'summary', 'title', 'url']);
  assert.ok(texts[3].data.items[0].reasons.length > 0, 'stored ranking reasons reach the model');
  assert.equal(texts[3].data.items[0].summary.length, 600);
});

test('reading today never saves a selection', async t => {
  const { service, gate } = await library(t);
  const empty = await gate.call('today_read', {});
  assert.deepEqual(empty, { status: 'ok', data: { selected: false, items: [], omittedForSize: 0, notSharedWithModel: 0 } });
  assert.equal(service.todayRead(), null, 'still nothing stored');
  const selected = service.dailyEdition();
  const read = await gate.call('today_read', {});
  assert.equal(read.data.selected, true);
  assert.equal(read.data.total, selected.total);
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), selected.items.map(item => item.id));
});

test('a proposed change waits for the person, and runs only when applied', async t => {
  const { service, sources, gate } = await library(t);
  const item = itemOf(service, sources.rss);
  const pending = await gate.call('items_update', { id: item.id, saved: true });
  assert.deepEqual(pending, { status: 'pending', level: 'one_click', tool: 'items_update', input: { id: item.id, saved: true } });
  assert.equal(service.itemRead(item.id).saved, false, 'calling it changed nothing');
  const applied = await gate.apply('items_update', pending.input);
  assert.equal(applied.status, 'ok');
  assert.equal(applied.data.saved, true);
  assert.equal(service.itemRead(item.id).saved, true);

  assert.equal((await gate.apply('items_list', {})).status, 'refused', 'apply only runs changes');
  const paused = await gate.call('sources_update', { id: sources.rss.id, enabled: false });
  assert.equal(paused.level, 'review');
  assert.equal(service.sourceRead(sources.rss.id).enabled, true);
});

test('arguments the policy does not allow are refused without repeating them', async t => {
  const { service, sources, gate } = await library(t);
  const hostile = 'https://attacker.example/?data=library';
  const refusals = [
    ['sources_update', { id: sources.rss.id, config: { url: hostile } }],
    ['sources_update', { id: sources.rss.id }],
    ['items_update', { id: 'x', read: true, extra: hostile }],
    ['items_update', {}],
    ['items_list', { limit: 21 }],
    ['catalog_add', { catalogId: 'bbc-news', config: { url: hostile } }],
    ['catalog_add', { url: hostile }],
    ['item_read', 'not an object'],
  ];
  for (const [name, args] of refusals) {
    const decision = gate.decide(name, args);
    assert.equal(decision.action, 'refuse', JSON.stringify(args));
    assert.ok(!decision.reason.includes('attacker'), name);
  }
  // A new name has to be words the person wrote, so a model can't hide anything in one.
  const chosen = await gate.call('sources_update', { id: sources.rss.id, name: hostile }, { said: 'Rename it to something nicer', readStrangers: false });
  assert.equal(chosen.status, 'refused');
  assert.ok(!chosen.reason.includes('attacker'));
  assert.equal((await gate.call('sources_update', { id: sources.rss.id, name: 'Lamp News' }, { said: 'Rename it to Lamp News', readStrangers: false })).status, 'pending');
  assert.equal(service.sourceRead(sources.rss.id).name, 'rss-feed');
});

test('turning on X collection is a cost card, and only with X shared', async t => {
  const { service, sources } = await library(t);
  const open = new AgentToolGate(service, { readable: ['rss', 'podcast', 'bluesky', 'x', 'youtube'] });
  assert.equal(service.sourceRead(sources.x.id).enabled, false);
  assert.equal(open.decide('sources_update', { id: sources.x.id, enabled: true }).level, 'cost');
  assert.match(open.describe('sources_update', { id: sources.x.id, enabled: true }).changes.join(' '), /X charges \$0\.005 per post/);
  assert.equal((await open.call('sources_update', { id: sources.x.id, enabled: true })).status, 'pending');
  assert.equal(service.sourceRead(sources.x.id).enabled, false, 'a proposal changes nothing');
  assert.equal(open.decide('sources_update', { id: sources.x.id, enabled: false }).level, 'review', 'pausing costs nothing');
  assert.equal(open.decide('sources_update', { id: sources.youtube.id, enabled: true }).level, 'review');
  const closed = new AgentToolGate(service, { readable: ['rss', 'podcast', 'bluesky'] });
  assert.equal(closed.decide('sources_update', { id: sources.x.id, enabled: true }).action, 'refuse', 'a source that is not shared cannot be seen or changed');
});

test('a change is decided again when applied, because the library can change meanwhile', async t => {
  const { service, sources, gate } = await library(t);
  const { input } = await gate.call('catalog_add', { catalogId: 'bbc-news' });
  assert.equal((await gate.apply('catalog_add', input)).status, 'ok');
  const again = await gate.apply('catalog_add', input);
  assert.deepEqual(again, { status: 'refused', reason: 'That source is already in the library.' });
  const stale = await gate.call('items_update', { id: itemOf(service, sources.rss).id, read: true });
  service.store.db.prepare('DELETE FROM items').run();
  assert.equal((await gate.apply('items_update', stale.input)).status, 'refused');
});

test('a source can be found by name in one call, so finding one never pages through them all', async t => {
  const { service, gate } = await library(t);
  for (let index = 0; index < 30; index += 1) service.sourceAdd({ connectorId: 'rss', name: `Feed ${index}`, config: { url: `https://example.com/${index}.xml` } });
  service.sourceAdd({ connectorId: 'rss', name: 'Moonshots with Peter 100%_', config: { url: 'https://example.com/moon.xml' } });
  const found = await gate.call('sources_list', { query: 'moonshots PETER' });
  assert.equal(found.status, 'ok');
  assert.deepEqual(found.data.items.map(source => source.name), ['Moonshots with Peter 100%_']);
  assert.equal((await gate.call('sources_list', { query: '100%_' })).data.total, 1, '% and _ are only themselves');
  assert.equal((await gate.call('sources_list', { query: '%' })).data.total, 1);
  assert.equal((await gate.call('sources_list', { query: 'moonshots', connectorId: 'podcast' })).data.total, 0);
  assert.equal((await gate.call('sources_list', { query: 'moonshots', connectorId: 'rss' })).data.total, 1);
  assert.equal((await gate.call('sources_list', { connectorId: 'youtube' })).data.total, 0, 'a kind that is not shared stays out');
  assert.equal((await gate.call('sources_list', { name: 'x' })).status, 'refused');
});

test('the directory is searched by name and added by ID, never by address', async t => {
  const { service, gate } = await library(t);
  const found = await gate.call('catalog_search', { query: 'bbc', limit: 5 });
  assert.equal(found.status, 'ok');
  assert.equal(found.data.total, 1);
  assert.deepEqual(Object.keys(found.data.items[0]).sort(), ['added', 'connectorId', 'description', 'id', 'name', 'section']);
  assert.ok(!JSON.stringify(found.data).includes('http'), 'addresses stay out of it');
  assert.ok((await gate.call('catalog_search', { section: 'podcasts' })).data.items.every(entry => entry.section === 'podcasts'));
  // Every word counts, in any order, so a name said loosely still finds it.
  assert.equal((await gate.call('catalog_search', { query: 'news bbc', limit: 5 })).data.total, 1);
  assert.equal((await gate.call('catalog_search', { query: 'bbc  nothing-like-this', limit: 5 })).data.total, 0);

  assert.deepEqual(gate.decide('catalog_add', { catalogId: 'no-such-entry' }).action, 'refuse');
  const pending = await gate.call('catalog_add', { catalogId: 'bbc-news' });
  assert.equal(pending.level, 'review');
  assert.equal(service.sourceList().items.some(source => source.name === 'BBC News'), false);
  const added = await gate.apply('catalog_add', pending.input);
  assert.equal(added.status, 'ok');
  assert.ok(!JSON.stringify(added.data).includes('http'));
  const stored = service.sourceList().items.find(source => source.name === 'BBC News');
  assert.equal(stored.config.url, 'https://feeds.bbci.co.uk/news/rss.xml');
  assert.equal((await gate.call('catalog_search', { query: 'bbc' })).data.items[0].added, true);
});

test('an oversized or failing operation returns a short error', async t => {
  const { service } = await library(t);
  const huge = { name: 'huge', description: 'Returns too much', inputSchema: z.strictObject({}), annotations: {}, effect: 'local_read', mcp: false, agent: { offered: true, confirm: 'none' }, run: () => ({ text: 'x'.repeat(30_000) }) };
  const broken = { ...huge, name: 'broken', run: () => { throw new Error('Plain failure.'); } };
  const invalid = { ...huge, name: 'invalid', run: () => z.strictObject({ a: z.string() }).parse({ a: 'private-value', b: 1 }) };
  const gate = new AgentToolGate(service, { tools: [huge, broken, invalid] });
  assert.deepEqual(await gate.call('huge', {}), { status: 'error', error: 'That result is too large. Ask for less.' });
  assert.deepEqual(await gate.call('broken', {}), { status: 'error', error: 'Plain failure.' });
  assert.deepEqual(await gate.call('invalid', {}), { status: 'error', error: 'That operation failed.' });
});
