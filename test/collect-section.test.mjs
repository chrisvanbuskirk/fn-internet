import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

/** Every fetch here is a stand-in. */
function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-collect-'))));
  const fetched = [];
  const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => { fetched.push(source.name); return { items: [{ externalId: `${source.name}-1`, url: `https://example.com/${source.name}`, title: source.name, kind: 'article' }] }; } });
  const service = new InternetService(dir, ['rss', 'podcast', 'x'].map(connector));
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const add = (connectorId, name) => service.sourceAdd({ connectorId, name, config: { key: name } });
  return { dir, service, fetched, add };
}

test('one section can be collected now, whatever its schedule says', async t => {
  const { service, fetched, add } = library(t);
  add('rss', 'Site');
  const paused = add('rss', 'Paused site');
  service.sourceUpdate(paused.id, { enabled: false });
  add('podcast', 'Show');
  add('x', 'Person');
  service.scheduleSetSection('rss', []);
  const results = await service.syncSection('rss');
  assert.deepEqual(fetched, ['Site'], 'only what is enabled there');
  assert.deepEqual(results.map(result => [result.sourceName, result.status, result.inserted]), [['Site', 'ok', 1]]);
  await assert.rejects(service.syncSection('x'), /costs money/);
  await assert.rejects(service.syncSection('nope'));
  assert.deepEqual(fetched, ['Site'], 'X was never asked');
});

test('over HTTP and the CLI', async t => {
  const { dir, service, fetched, add } = library(t);
  add('rss', 'Site');
  add('podcast', 'Show');
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = async body => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/sync`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  assert.deepEqual((await post({ section: 'podcast' })).json.items.map(item => item.sourceName), ['Show']);
  assert.equal((await post({ section: 'x' })).status, 400);
  assert.equal((await post({ section: 'nope' })).status, 400);
  assert.equal((await post({ section: 'rss', sourceId: 'a' })).status, 400);
  assert.deepEqual(fetched, ['Show']);
  await closeWebServer(server);
  service.close();
  const output = await runCli(['--data-dir', dir, 'sync', '--section', 'rss']);
  assert.deepEqual((output.items ?? output).map(item => item.sourceName), ['Site']);
});

test('the agent can propose it, and it costs nothing', async t => {
  const { service, fetched, add } = library(t);
  add('rss', 'Site');
  const runtime = new ScriptedRuntime([[{ call: { name: 'sync', args: { section: 'rss' } } }, { call: { name: 'sync', args: { section: 'x' } } }, { call: { name: 'sync', args: { section: 'rss', sourceId: 'a' } } }]]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question: 'Refresh my websites' });
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  const cards = events.filter(event => event.type === 'proposal').map(event => event.proposal);
  assert.deepEqual(runtime.results.map(result => result.status), ['pending', 'refused', 'refused']);
  assert.equal(cards[0].level, 'outbound');
  assert.equal(cards[0].title, 'Refresh Websites now');
  assert.deepEqual(fetched, [], 'nothing is fetched before a click');
  assert.equal((await agent.decide(cards[0].id, { digest: cards[0].digest, decision: 'apply' })).status, 'applied');
  assert.deepEqual(fetched, ['Site']);
});

test('the library says which sections are collecting', async t => {
  const { service, add } = library(t);
  assert.deepEqual(service.status().collecting, [], 'nothing yet');
  const site = add('rss', 'Site');
  add('podcast', 'Show');
  assert.deepEqual(service.status().collecting, ['rss', 'podcast']);
  service.sourceUpdate(site.id, { enabled: false });
  assert.deepEqual(service.status().collecting, ['podcast'], 'all paused is not collecting');

  // X needs something to collect with, and its shared timeline can be stopped without pausing anyone.
  add('x', 'Person');
  assert.deepEqual(service.status().collecting, ['podcast'], 'no account or key');
  service.credentialSet('x.bearerToken', 'synthetic-bearer-token');
  assert.deepEqual(service.status().collecting, ['podcast', 'x']);
  service.store.xConfigure('123', { enabled: false, dailyBudgetCents: 100, favorites: [], interests: [], mutedWords: [] }, false);
  assert.deepEqual(service.status().collecting, ['podcast'], 'once it is the shared timeline, a key is not enough');
  service.accounts.accountIdentity = () => ({ id: '123' });
  assert.deepEqual(service.status().collecting, ['podcast'], 'stopped');
  service.store.xConfigure('123', { enabled: true, dailyBudgetCents: 100, favorites: [], interests: [], mutedWords: [] }, false);
  assert.deepEqual(service.status().collecting, ['podcast', 'x'], 'started');
});

test('Mastodon counts as collecting only while it can', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-collecting-'))));
  const api = async address => {
    const { pathname } = new URL(address);
    if (pathname.endsWith('/verify_credentials')) return { id: '100', username: 'me', acct: 'me' };
    if (pathname === '/api/v2/instance') return { configuration: { statuses: { max_characters: 500 } } };
    throw new Error(`Unexpected ${pathname}`);
  };
  const service = new InternetService(dir, [{ id: 'mastodon', name: 'm', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) }], { apiFetcher: api });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  service.store.sourceAdd({ connectorId: 'mastodon', name: 'Someone', config: { key: 'a' }, weight: 1 });
  assert.deepEqual(service.status().collecting, [], 'not connected, whoever is here');
  service.credentialSet('mastodon.accessToken', 'synthetic-mastodon-token');
  await service.sendingConnectMastodon({ instance: 'mastodon.example' });
  assert.deepEqual(service.status().collecting, ['mastodon']);
  service.credentialRemove('mastodon.accessToken');
  assert.deepEqual(service.status().collecting, []);
});
