import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod/v4';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));
const mcpPath = fileURLToPath(new URL('../dist/adapters/mcp.js', import.meta.url));

const stubApple = new URL('./fixtures/stub-apple.mjs', import.meta.url).href;

/** The real CLI, with its real waits, in its own process, with only the network stood in for. */
function cliWithStubbedApple(dataDir, args, failures = '') {
  return exec(process.execPath, ['--import', stubApple, cliPath, ...args, '--data-dir', dataDir], { env: { ...process.env, STUB_APPLE_FAILURES: failures } });
}

async function cli(dataDir, args) {
  const { stdout } = await exec(process.execPath, [cliPath, ...args, '--data-dir', dataDir]);
  return JSON.parse(stdout);
}

function data(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.equal(result.content[0].type, 'text');
  assert.ok(Buffer.byteLength(result.content[0].text, 'utf8') <= 25_000);
  return JSON.parse(result.content[0].text);
}

test('directory commands finish through the real CLI, with the library still open', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fn-internet-cli-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const found = JSON.parse((await cliWithStubbedApple(dataDir, ['directory', 'search', '--online', '--kind', 'podcast', '--query', 'words'])).stdout);
  assert.deepEqual(found.items.map(item => item.name), ['A synthetic show']);
  const chart = JSON.parse((await cliWithStubbedApple(dataDir, ['directory', 'top', '--online', '--kind', 'podcast', '--genre', 'History'])).stdout);
  assert.deepEqual(chart.items.map(item => item.name), ['A synthetic show']);
  const added = JSON.parse((await cliWithStubbedApple(dataDir, ['directory', 'add', '--kind', 'podcast', '--url', found.items[0].feedUrl])).stdout);
  assert.deepEqual([added.status, added.existing, added.source.connectorId], ['added', false, 'podcast']);
  const marked = JSON.parse((await cliWithStubbedApple(dataDir, ['directory', 'search', '--online', '--kind', 'podcast', '--query', 'words'])).stdout);
  assert.equal(marked.items[0].added, true);
});

test('a retry through the real CLI waits and finishes, instead of the process exiting under it', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fn-internet-cli-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  for (const args of [['directory', 'search', '--online', '--kind', 'podcast', '--query', 'words'], ['directory', 'top', '--online', '--kind', 'podcast']]) {
    const { stdout, stderr } = await cliWithStubbedApple(dataDir, args, '503');
    assert.equal(JSON.parse(stdout).items.length, 1, args[1]);
    assert.doesNotMatch(stderr, /unsettled/);
  }
  await assert.rejects(cliWithStubbedApple(dataDir, ['directory', 'search', '--online', '--kind', 'podcast', '--query', 'other words'], '503,503'), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /didn't answer/);
    assert.doesNotMatch(error.stderr, /unsettled/);
    return true;
  });
});

test('CLI persists changes and rejects ambiguous or unsupported input', async t => {
  const dataDir = plainLibrary(await mkdtemp(join(tmpdir(), 'fn-internet-cli-')));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const help = await cli(dataDir, ['--help']);
  assert.deepEqual(await cli(dataDir, ['directory', 'categories', '--kind', 'podcast']).then(result => result.categories.length), 19, 'naming the categories asks no one');
  // Each of these is refused before anything goes out, so no test here reaches Apple.
  for (const [args, message] of [
    [['directory', 'search', '--kind', 'podcast', '--query', 'words'], /--online/],
    [['directory', 'search', '--online', '--kind', 'rss', '--query', 'words'], /Kind must be podcast/],
    [['directory', 'search', '--online', '--kind', 'podcast'], /--query/],
    [['directory', 'search', '--online', '--kind', 'podcast', '--query', 'words', '--limit', '26'], /--limit/],
    [['directory', 'search', '--online', '--kind', 'podcast', '--query', 'https://intranet.testsite.org/'], /looks like an address/],
    [['directory', 'add', '--kind', 'rss', '--url', 'https://podcasts.testsite.org/feed.xml'], /Kind must be podcast/],
    [['directory', 'add', '--kind', 'podcast'], /--url/],
    [['directory', 'top', '--kind', 'podcast'], /--online/],
    [['directory', 'top', '--online', '--kind', 'rss'], /Kind must be podcast/],
    [['directory', 'top', '--online', '--kind', 'podcast', '--genre', 'Not a genre'], /Choose one of: Arts/],
    [['directory', 'categories', '--kind', 'rss'], /Kind must be podcast/],
  ]) await assert.rejects(cli(dataDir, args), error => { assert.match(`${error.stderr}${error.message}`, message); return true; });
  assert.ok(help.commands.includes('sync [--source ID | --section rss|podcast|youtube|bluesky|mastodon]'));
  assert.equal((await cli(dataDir, ['accounts', 'status'])).items[0].status, 'needs_configuration');
  const initialRefresh = await cli(dataDir, ['refresh']);
  assert.equal(initialRefresh.ok, true);
  assert.deepEqual(initialRefresh.items, []);
  assert.equal(initialRefresh.accounts.length, 2);
  assert.ok(initialRefresh.accounts.every(account => account.status === 'skipped'));
  await assert.rejects(cli(dataDir, ['accounts', 'reconcile', '--adopt-existing']), error => error.code === 1 && /requires --provider and --force/.test(error.stderr));
  await assert.rejects(cli(dataDir, ['accounts', 'reconcile', '--provider', 'unknown']), error => error.code === 1);
  await assert.rejects(cli(dataDir, ['accounts', 'import', '--provider', 'unknown']), error => error.code === 1);
  const connectors = await cli(dataDir, ['connectors', 'list']);
  assert.ok(connectors.items.some(connector => connector.id === 'rss'));
  const source = await cli(dataDir, ['sources', 'add', '--name', 'Daily', '--url', 'https://example.com/feed.xml']);
  assert.equal(source.name, 'Daily');
  assert.equal('config' in source, false);
  const updated = await cli(dataDir, ['sources', 'update', source.id, '--enabled', 'false', '--weight', '3']);
  assert.equal(updated.enabled, false);
  assert.equal(updated.weight, 3);
  const { stdout } = await exec(process.execPath, [cliPath, '--data-dir', dataDir, 'sources', 'list', '--limit', '1']);
  assert.equal(JSON.parse(stdout).items[0].id, source.id);
  const { stdout: envOutput } = await exec(process.execPath, [cliPath, 'sources', 'list'], {
    env: { ...process.env, FN_INTERNET_DATA_DIR: dataDir },
  });
  assert.equal(JSON.parse(envOutput).total, 1);
  await assert.rejects(cli(dataDir, ['sources', 'update', source.id, '--enabled', 'no']), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /must be true or false/);
    assert.equal(error.stdout, '');
    return true;
  });
  await assert.rejects(cli(dataDir, ['items', 'list', '--limit', '101']), error => error.code === 1);
  await assert.rejects(cli(dataDir, ['sources', 'list', '--url', 'https://example.com/']), error => error.code === 1);
  await assert.rejects(cli(dataDir, ['sources', 'add', '--name', 'Bad', '--config', '[]']), error => error.code === 1);
  await assert.rejects(cli(dataDir, ['sources', 'add', '--name', 'Bad', '--url', 'https://example.com/', '--config', '{}']), error => error.code === 1);
  assert.equal((await cli(dataDir, ['sources', 'list'])).total, 1);
});

test('MCP stdio handshake, validation, pagination, and mutations share CLI storage', { timeout: 30_000 }, async t => {
  const dataDir = plainLibrary(await mkdtemp(join(tmpdir(), 'fn-internet-mcp-')));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const source = await cli(dataDir, ['sources', 'add', '--name', 'From CLI', '--url', 'https://example.com/feed.xml']);
  const fixtureItems = Array.from({ length: 8 }, (_, index) => ({
    externalId: `item-${index}`,
    url: `https://example.com/item/${index}?long=${'x'.repeat(3900)}`,
    title: `Article ${index}`,
    summary: 's'.repeat(1000), kind: 'article',
  }));
  const fixture = {
    id: 'fixture', name: 'Fixture', description: 'Offline test data', configSchema: z.strictObject({}),
    async sync() { return { items: fixtureItems }; },
  };
  const service = new InternetService(dataDir, [fixture]);
  service.credentialSet('youtube.apiKey', 'synthetic-only-key-123456789');
  const fixtureSource = service.sourceAdd({ connectorId: 'fixture', name: 'Fixture', config: {} });
  await service.sync(fixtureSource.id);
  service.close();
  await assert.rejects(cli(dataDir, ['sync', '--source', fixtureSource.id]), error => {
    assert.equal(error.code, 1);
    const output = JSON.parse(error.stdout);
    assert.equal(output.ok, false);
    assert.equal(output.items[0].status, 'error');
    return true;
  });

  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpPath, '--data-dir', dataDir], stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 18);
    assert.ok(tools.every(tool => tool.name.startsWith('fn_internet_')));
    assert.equal(tools.find(tool => tool.name === 'fn_internet_items_list').annotations.readOnlyHint, true);
    assert.equal(tools.find(tool => tool.name === 'fn_internet_sync').annotations.openWorldHint, true);
    assert.equal(tools.find(tool => tool.name === 'fn_internet_connections_plan').annotations.openWorldHint, true);
    assert.ok(!tools.some(tool => /credentials_|connectors_list|accounts_|bluesky_|mastodon_|x_feed|schedule_|retention_|library_backup|chat_decide/.test(tool.name)));
    const call = (name, args = {}) => client.callTool({ name: `fn_internet_${name}`, arguments: args });

    assert.equal((await call('connections_plan', { input: '' })).isError, true);
    const sources = data(await call('sources_list', { limit: 1 }));
    assert.equal(sources.total, 2);
    assert.equal(sources.nextOffset, 1);
    assert.equal('config' in sources.items[0], false);
    assert.equal('cursor' in sources.items[0], false);
    const changed = data(await call('sources_update', { id: source.id, enabled: false, name: 'Changed through MCP' }));
    assert.equal(changed.enabled, false);
    assert.ok((await cli(dataDir, ['sources', 'list'])).items.some(item => item.name === 'Changed through MCP'));
    const added = data(await call('sources_add', { connectorId: 'rss', name: 'From MCP', config: { url: 'https://example.org/feed.xml' } }));
    assert.ok((await cli(dataDir, ['sources', 'list'])).items.some(item => item.id === added.id));

    const first = data(await call('items_list', { limit: 20 }));
    assert.ok(first.items.length < 8, 'large URLs should trigger a smaller response page');
    // A page cut to fit continues after the last item it sent.
    assert.equal('nextOffset' in first, false);
    assert.equal(typeof first.nextAfter, 'string');
    assert.ok(first.items.every(item => item.summary.length === 200));
    const second = data(await call('items_list', { limit: 20, after: first.nextAfter }));
    assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 8);
    assert.equal(second.nextAfter, null);
    const item = data(await call('items_update', { id: first.items[0].id, saved: true, read: true }));
    assert.equal(item.saved, true);
    assert.equal((await cli(dataDir, ['items', 'list', '--saved', 'true'])).items[0].id, item.id);
    const edition = data(await call('edition', { limit: 20, perSource: 20 }));
    assert.ok(edition.items.every(entry => entry.id !== item.id));
    assert.ok(edition.omittedForSize > 0);
    assert.ok(edition.items[0].reasons.length > 0);

    assert.equal((await call('items_list', { limit: 21 })).isError, true);
    assert.equal((await call('sources_list', { unexpected: true })).isError, true);
    assert.equal((await call('items_update', { id: item.id })).isError, true);
    assert.equal((await call('sources_add', { connectorId: 'unknown', name: 'Bad', config: {} })).isError, true);
    assert.equal((await call('items_update', { id: 'missing', read: true })).isError, true);
    const sync = data(await call('sync', { sourceId: fixtureSource.id }));
    assert.equal(sync.items[0].status, 'error');
    assert.match(sync.items[0].error, /Connector unavailable/);
    assert.equal(sync.counts.error, 1);
  } finally {
    await client.close();
  }
});
