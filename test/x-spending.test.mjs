import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod/v4';
import { createMcpServer } from '../dist/adapters/mcp.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const DAY = 24 * 3_600_000;
const channel = number => `UC${String(number).padStart(22, '0')}`;
const client = { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' };
const scopes = { x: 'tweet.read users.read follows.read offline.access', youtube: 'https://www.googleapis.com/auth/youtube.readonly' };
const redirect = provider => `http://127.0.0.1:4317/api/v1/accounts/${provider}/callback`;

/**
 * Every provider call lands in a stand-in, so nothing here can reach X or spend anything. `state.paid` lists each read X would
 * bill for, and connecting clears it, because the whole point is what happens after that.
 */
async function fixture(t, { connect = ['x'] } = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-spending-')));
  const state = { now: Date.parse('2026-11-04T12:00:00Z'), paid: [], youtubeReads: 0 };
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'owner', name: 'Owner' } };
    if (url.pathname.endsWith('/channels') && url.searchParams.has('mine')) return { items: [{ id: channel(999), snippet: { title: 'Owner channel' } }] };
    if (url.hostname !== 'api.x.com') { state.youtubeReads += 1; return { items: [] }; }
    state.paid.push(url.pathname);
    if (url.pathname.endsWith('/following')) return { data: [{ id: '456', username: 'person456', name: 'Person' }], meta: { result_count: 1 } };
    if (url.pathname.endsWith('/reverse_chronological')) return { data: [], meta: { result_count: 0 } };
    throw new Error(`Unexpected request to X: ${url.pathname}`);
  };
  const sync = async source => {
    if (source.connectorId === 'x') state.paid.push(`posts:${source.id}`);
    return { items: [] };
  };
  const connectors = [{ ...createXConnector(api), sync }, { ...createYoutubeConnector(undefined, api), sync }, { id: 'rss', name: 'Feed', description: 'Synthetic', configSchema: z.looseObject({}), sync }];
  const service = new InternetService(dir, connectors, { now: () => state.now, apiFetcher: api, tokenFetcher: async provider => ({ token_type: 'bearer', access_token: `private-${provider}-access`, refresh_token: `private-${provider}-refresh`, expires_in: 360_000, scope: scopes[provider] }) });
  // Closing an MCP server closes its service too, whichever of them goes first.
  const close = service.close.bind(service);
  let closed = false;
  service.close = () => { if (!closed) { closed = true; close(); } };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  for (const provider of connect) {
    service.accountConfigure(provider, client);
    const start = service.accountAuthorize(provider, redirect(provider));
    await service.accountCallback(provider, { state: start.state, code: 'fixture-code' }, redirect(provider));
  }
  state.paid.length = 0;
  return { service, state, advance: milliseconds => { state.now += milliseconds; } };
}

const turnOn = service => service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true });
const turnOff = service => service.xFeedConfigure({ ...service.xFeed().settings, enabled: false });
const xResult = results => results.find(result => result.provider === 'x');
const stopped = service => service.accountStatus().items.find(item => item.provider === 'x').followCheck.stopped;

test('turning X off stops the scheduled follow check, with no request to X, until a person forces one', async t => {
  const { service, state, advance } = await fixture(t);
  turnOn(service);
  turnOff(service);
  assert.equal(stopped(service), 'x_collection_off');

  const due = xResult(await service.accountReconcileDue());
  assert.equal(due.status, 'skipped');
  assert.equal(due.reason, 'x_collection_off');
  assert.equal((await service.accountReconcile('x')).reason, 'x_collection_off', 'a command without --force asks the same thing');
  const refreshed = await service.refresh();
  assert.equal(xResult(refreshed.accounts).reason, 'x_collection_off');
  assert.equal(refreshed.ok, true, 'a skipped check is not a failure');
  assert.deepEqual(state.paid, []);

  const forced = await service.accountReconcile('x', { force: true });
  assert.equal(forced.status, 'ok');
  assert.deepEqual(state.paid, ['/2/users/123/following']);

  // Past the next weekly check, it stays off.
  advance(8 * DAY);
  state.paid.length = 0;
  assert.equal(xResult(await service.accountReconcileDue()).reason, 'x_collection_off');
  assert.deepEqual(state.paid, []);

  // Turning it on is what brings the check back, and the check it missed is due straight away.
  turnOn(service);
  assert.equal(stopped(service), null);
  assert.equal(xResult(await service.accountReconcileDue()).status, 'ok');
  assert.deepEqual(state.paid, ['/2/users/123/following']);
});

test('an account that was connected and never collected is not checked on a schedule, and other accounts still are', async t => {
  const { service, state } = await fixture(t, { connect: ['x', 'youtube'] });
  const results = await service.accountReconcileDue();
  assert.equal(xResult(results).reason, 'x_collection_off');
  assert.equal(results.find(result => result.provider === 'youtube').status, 'ok');
  assert.equal(state.youtubeReads, 1);
  assert.deepEqual(state.paid, []);
});

test('with no shared feed, X is on while someone there is collected, and a paused person does not count', async t => {
  const { service, state, advance } = await fixture(t);
  const person = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  assert.equal(xResult(await service.accountReconcileDue()).status, 'ok');
  assert.deepEqual(state.paid, ['/2/users/123/following']);

  service.sourceUpdate(person.id, { enabled: false });
  advance(8 * DAY);
  state.paid.length = 0;
  assert.equal(xResult(await service.accountReconcileDue()).reason, 'x_collection_off');
  assert.deepEqual(state.paid, []);
});

test('once the shared feed is off, nobody enabled there turns the check back on', async t => {
  const { service, state } = await fixture(t);
  service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  turnOn(service);
  turnOff(service);
  assert.equal(xResult(await service.accountReconcileDue()).reason, 'x_collection_off');
  assert.deepEqual(state.paid, []);
});

test('X set to refresh only when asked stops the scheduled follow check too, and only a forced one runs', async t => {
  const { service, state, advance } = await fixture(t);
  turnOn(service);
  service.scheduleSetSection('x', []);
  assert.equal(stopped(service), 'x_schedule_off');
  assert.equal(xResult(await service.accountReconcileDue()).reason, 'x_schedule_off');
  assert.deepEqual(state.paid, []);

  assert.equal((await service.accountReconcile('x', { force: true })).status, 'ok');
  assert.equal(state.paid.length, 1);

  advance(8 * DAY);
  state.paid.length = 0;
  service.scheduleSetSection('x', null);
  assert.equal(stopped(service), null, 'following the default has hours again');
  assert.equal(xResult(await service.accountReconcileDue()).status, 'ok');
  assert.equal(state.paid.length, 1);
});

/** The real MCP server, on a library whose provider calls are stand-ins. It can only be used in-process, so a mistake can't reach X. */
async function mcp(t, service) {
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  await createMcpServer(service).connect(theirs);
  await mcpClient.connect(ours);
  t.after(() => mcpClient.close());
  const call = (name, args = {}) => mcpClient.callTool({ name: `fn_internet_${name}`, arguments: args });
  return { call, tools: async () => (await mcpClient.listTools()).tools.map(tool => tool.name) };
}
const parsed = result => JSON.parse(result.content[0].text);
const refused = async (promise, name) => {
  const result = await promise;
  assert.equal(result.isError, true, `${name} should be refused`);
  assert.match(parsed(result).error, /person has to/, name);
};

test('an MCP client is not offered account imports, follow checks, X feed settings, or schedules', async t => {
  const { service, state } = await fixture(t);
  turnOn(service);
  const { tools } = await mcp(t, service);
  const names = await tools();
  for (const omitted of ['fn_internet_accounts_reconcile', 'fn_internet_accounts_import', 'fn_internet_x_feed', 'fn_internet_x_feed_refresh', 'fn_internet_x_feed_settings', 'fn_internet_schedule_set']) {
    assert.equal(names.includes(omitted), false, `${omitted} stays out of MCP`);
  }
  assert.deepEqual(state.paid, []);
});

test('an MCP client cannot add or resume someone on X, and can rename or pause them', async t => {
  const { service, state } = await fixture(t);
  const { call } = await mcp(t, service);
  await refused(call('sources_add', { connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } }), 'adding');
  assert.equal(service.status().sourceCount, 0);

  const person = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  service.sourceUpdate(person.id, { enabled: false });
  await refused(call('sources_update', { id: person.id, enabled: true }), 'resuming');
  assert.equal(service.sourceRead(person.id).enabled, false);

  assert.equal(parsed(await call('sources_update', { id: person.id, name: 'Renamed' })).name, 'Renamed');
  service.sourceUpdate(person.id, { enabled: true });
  assert.equal(parsed(await call('sources_update', { id: person.id, enabled: true, weight: 3 })).weight, 3, 'already on, so this starts nothing');
  assert.equal(parsed(await call('sources_update', { id: person.id, enabled: false })).enabled, false);

  const feed = parsed(await call('sources_add', { connectorId: 'rss', name: 'Feed', config: { url: 'https://example.org/feed.xml' } }));
  service.sourceUpdate(feed.id, { enabled: false });
  assert.equal(parsed(await call('sources_update', { id: feed.id, enabled: true })).enabled, true, 'other sources cost nothing to resume');
  assert.deepEqual(state.paid, []);
});

test('an MCP client cannot refresh anything that would read X, and can refresh the rest', async t => {
  const { service, state } = await fixture(t);
  const person = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  const feed = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: { url: 'https://example.org/feed.xml' } });
  const { call } = await mcp(t, service);

  // One by one, outside the allowance.
  await refused(call('sync'), 'everything, one by one');
  await refused(call('sync', { sourceId: person.id }), 'that person');
  assert.deepEqual(state.paid, []);

  // The shared feed.
  turnOn(service);
  await refused(call('sync'), 'everything, shared');
  await refused(call('sync', { sourceId: person.id }), 'that person, shared');
  assert.deepEqual(state.paid, []);

  assert.equal(parsed(await call('sync', { sourceId: feed.id })).counts.ok, 1);
  assert.equal(parsed(await call('sync', { section: 'rss' })).counts.total, 1);
  assert.deepEqual(state.paid, []);

  // With X off, refreshing everything reads nothing from it.
  turnOff(service);
  assert.equal((await call('sync')).isError, undefined);
  assert.equal((await call('sync', { sourceId: person.id })).isError, undefined);
  assert.deepEqual(state.paid, []);
});

test('an MCP client can plan an X handle, because that asks X for nothing', async t => {
  const { service, state } = await fixture(t);
  const { call } = await mcp(t, service);
  assert.equal(parsed(await call('connections_plan', { input: '@person', kind: 'x' })).source.connectorId, 'x');
  assert.deepEqual(state.paid, []);
});

async function say(service, calls) {
  const runtime = new ScriptedRuntime([calls.map(call => ({ call }))]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question: 'Please do this' });
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { agent, proposal: events.find(event => event.type === 'proposal')?.proposal };
}
const FOLLOW_LINE = /check your X follows every week, at \$0\.01 per person returned, up to \$50\.00 a check/;

test('a card that brings the follow check back says so, and one that stops it says that', async t => {
  const { service, state } = await fixture(t);
  const on = await say(service, [{ name: 'x_feed_settings', args: { enabled: true } }]);
  assert.equal(on.proposal.level, 'cost');
  assert.match(on.proposal.changes.join(' '), FOLLOW_LINE);

  const person = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  service.sourceUpdate(person.id, { enabled: false });
  const resume = await say(service, [{ name: 'sources_update', args: { id: person.id, enabled: true } }]);
  assert.match(resume.proposal.changes.join(' '), FOLLOW_LINE, 'the first person collected one by one is what turns X on');

  turnOn(service);
  const off = await say(service, [{ name: 'x_feed_settings', args: { enabled: false } }]);
  assert.equal(off.proposal.level, 'review');
  assert.match(off.proposal.changes.join(' '), /stop checking your X follows/);

  service.scheduleSetSection('x', []);
  const hours = await say(service, [{ name: 'schedule_set', args: { scope: 'section', section: 'x', hours: null } }]);
  assert.equal(hours.proposal.level, 'cost');
  assert.match(hours.proposal.changes.join(' '), FOLLOW_LINE);
  assert.deepEqual(state.paid, []);
});

test('turning on scheduled refresh only mentions the follow check when it would run', async t => {
  const { service } = await fixture(t);
  const quiet = await say(service, [{ name: 'app_settings', args: { refreshEnabled: true } }]);
  assert.equal(quiet.proposal.level, 'review', 'with X off this costs nothing');
  assert.doesNotMatch(quiet.proposal.changes.join(' '), /follows/);

  turnOn(service);
  const costly = await say(service, [{ name: 'app_settings', args: { refreshEnabled: true } }]);
  assert.equal(costly.proposal.level, 'cost');
  assert.match(costly.proposal.changes.join(' '), FOLLOW_LINE);
});

test('a card with a large fixed price still fails when a smaller price on it goes up', async t => {
  const { service, state } = await fixture(t);
  const { agent, proposal } = await say(service, [{ name: 'x_feed_settings', args: { enabled: true } }]);
  assert.match(proposal.changes.join(' '), /up to \$1\.00 a day/);
  service.xFeedConfigure({ ...service.xFeed().settings, dailyBudgetCents: 2000 });
  const outcome = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' });
  assert.equal(outcome.status, 'failed');
  assert.equal(service.xFeed().settings.enabled, false);
  assert.deepEqual(state.paid, []);
});

const TAIL_HOST = 'reader.tailtest.ts.net:8444';
/** Each is how a request that came through Tailscale Serve can look, and a remote client can't take any of them off. */
import { fromElsewhere, otherDevice } from './fixtures/other-device.mjs';

const REMOTE = [{ host: TAIL_HOST }, { 'x-forwarded-for': '100.64.0.2' }, { 'x-forwarded-host': TAIL_HOST }, { 'tailscale-user-login': 'person@example.com' }];

/** The real HTTP server, on a library whose provider calls are stand-ins, so a refusal that fails to hold can't reach X. */
async function web(t, service) {
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}` });
  // Another computer here is a device the owner signed in, with every scope, so what refuses it is the route's own rule.
  const device = await otherDevice(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  return (path, { method = 'POST', body = {}, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path: `/api/v1${path}`, method, headers: { ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }), ...headers, ...(fromElsewhere(headers) ? device : {}) } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(method === 'GET' ? undefined : JSON.stringify(body));
  });
}

test('another computer cannot start a paid read of X follows, and this computer can', async t => {
  const { service, state } = await fixture(t);
  const call = await web(t, service);
  for (const path of ['/accounts/x/reconcile', '/accounts/x/import']) {
    for (const headers of REMOTE) {
      const response = await call(path, { headers });
      assert.equal(response.status, 403, `${path} with ${Object.keys(headers)}`);
      assert.match(response.data.error, /can only be started on this computer/);
    }
  }
  assert.deepEqual(state.paid, []);
  assert.equal(service.status().sourceCount, 0);

  assert.equal((await call('/accounts/x/import')).status, 200);
  assert.deepEqual(state.paid, ['/2/users/123/following']);
  assert.equal((await call('/accounts/x/reconcile')).data.status, 'ok', 'a forced check still runs with X off, for a person here');
  assert.equal(state.paid.length, 2);
});

test('another computer can still read YouTube subscriptions, which cost nothing', async t => {
  const { service, state } = await fixture(t, { connect: ['x', 'youtube'] });
  const call = await web(t, service);
  assert.equal((await call('/accounts/youtube/reconcile', { headers: REMOTE[0] })).data.status, 'ok');
  assert.equal((await call('/accounts/youtube/import', { headers: REMOTE[1] })).status, 200);
  assert.equal(state.youtubeReads, 2);
  assert.deepEqual(state.paid, []);
});

test('the server tells a window whether it is on this computer', async t => {
  const { service } = await fixture(t);
  const call = await web(t, service);
  const here = await call('/accounts', { method: 'GET' });
  assert.ok(here.data.items.every(item => item.onThisComputer === true));
  for (const headers of REMOTE) {
    const away = await call('/accounts', { method: 'GET', headers });
    assert.ok(away.data.items.every(item => item.onThisComputer === false), Object.keys(headers).join());
  }
});

test('another computer cannot bring the scheduled follow check back by turning X on, and can turn it off', async t => {
  const { service, state } = await fixture(t);
  const call = await web(t, service);
  const settings = changes => ({ ...service.xFeed().settings, ...changes });
  const put = (body, headers) => call('/x/feed/settings', { method: 'PUT', body, headers });

  for (const headers of REMOTE) assert.equal((await put(settings({ enabled: true }), headers)).status, 403, Object.keys(headers).join());
  assert.equal(service.xFeed().settings.enabled, false);
  assert.equal(stopped(service), 'x_collection_off');
  assert.equal((await put(settings({ dailyBudgetCents: 50 }), REMOTE[0])).status, 200, 'lowering the allowance is fine');

  assert.equal((await put(settings({ enabled: true }))).status, 200, 'this computer can');
  assert.equal(stopped(service), null);
  assert.equal((await put(settings({ interests: ['maps'] }), REMOTE[0])).status, 200, 'it is already on, so this starts nothing');
  assert.equal((await put(settings({ enabled: false }), REMOTE[0])).status, 200, 'anyone can stop it');
  assert.equal(stopped(service), 'x_collection_off');
  assert.deepEqual(state.paid, []);
});

test('another computer cannot bring the check back by giving X hours again, and can take them away', async t => {
  const { service } = await fixture(t);
  turnOn(service);
  const call = await web(t, service);
  const put = (hours, headers) => call('/schedules/sections/x', { method: 'PUT', body: { hours }, headers });
  assert.equal((await put([], REMOTE[0])).status, 200);
  assert.equal(stopped(service), 'x_schedule_off');
  assert.equal((await put([7], REMOTE[0])).status, 403);
  assert.equal((await put(null, REMOTE[1])).status, 403);
  assert.equal(stopped(service), 'x_schedule_off');
  assert.equal((await put([7])).status, 200, 'this computer can');
  assert.equal(stopped(service), null);
  assert.equal((await put([7, 12], REMOTE[0])).status, 200, 'the check is already on, so this only changes when posts are read');
});

test('with no shared feed, another computer cannot add or resume the first person on X', async t => {
  const { service, state } = await fixture(t);
  const call = await web(t, service);
  const person = { connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } };
  assert.equal((await call('/sources', { body: person, headers: REMOTE[0] })).status, 403);
  assert.equal(service.status().sourceCount, 0);

  const added = service.sourceAdd(person);
  service.sourceUpdate(added.id, { enabled: false });
  assert.equal((await call(`/sources/${added.id}`, { method: 'PATCH', body: { enabled: true }, headers: REMOTE[0] })).status, 403);
  assert.equal(service.sourceRead(added.id).enabled, false);
  assert.equal((await call(`/sources/${added.id}`, { method: 'PATCH', body: { name: 'Renamed' }, headers: REMOTE[0] })).status, 200);
  assert.equal((await call(`/sources/${added.id}`, { method: 'PATCH', body: { enabled: true } })).status, 200, 'this computer can');
  assert.equal(stopped(service), null);
  assert.deepEqual(state.paid, []);
});

test('a paired device that can approve still cannot apply a card that reads X follows or brings the check back', async t => {
  const { service, state } = await fixture(t);
  const person = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  service.sourceUpdate(person.id, { enabled: false });
  const onDevice = (agent, proposal) => agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'device');

  for (const call of [
    { name: 'accounts_reconcile', args: { provider: 'x' } },
    { name: 'accounts_import', args: { provider: 'x' } },
    { name: 'x_feed_settings', args: { enabled: true } },
    { name: 'sources_update', args: { id: person.id, enabled: true } },
  ]) {
    const { agent, proposal } = await say(service, [call]);
    const outcome = await onDevice(agent, proposal);
    assert.equal(outcome.status, 'unavailable', call.name);
    assert.match(outcome.message, /only be applied on the computer/, call.name);
  }
  assert.deepEqual(state.paid, []);
  assert.equal(service.sourceRead(person.id).enabled, false);

  turnOn(service);
  service.scheduleSetSection('x', []);
  const hours = await say(service, [{ name: 'schedule_set', args: { scope: 'section', section: 'x', hours: [7] } }]);
  assert.equal((await onDevice(hours.agent, hours.proposal)).status, 'unavailable', 'schedule_set');
  assert.equal(stopped(service), 'x_schedule_off');

  const here = await say(service, [{ name: 'accounts_reconcile', args: { provider: 'x' } }]);
  assert.equal((await here.agent.decide(here.proposal.id, { digest: here.proposal.digest, decision: 'apply' })).status, 'applied');
  assert.deepEqual(state.paid, ['/2/users/123/following']);
});

test('X conversations require explicit confirmation, respect daily allowance, refund unused reservation, and keep reservation on outage', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-thread-spend-')));
  let now = Date.parse('2026-11-04T12:00:00Z');
  let failX = false;
  const paid = [];
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'owner', name: 'Owner' } };
    paid.push(url.pathname);
    if (failX) throw new Error('network error');
    if (url.pathname === '/2/tweets/9001') {
      return {
        data: {
          id: '9001',
          author_id: '456',
          conversation_id: '9001',
          text: 'Quoting this https://t.co/q',
          created_at: '2026-11-04T11:00:00Z',
          referenced_tweets: [{ type: 'quoted', id: '9000' }],
          entities: { urls: [{ start: 13, end: 27, url: 'https://t.co/q', expanded_url: 'https://x.com/qauthor/status/9000' }] },
        },
        includes: {
          users: [
            { id: '456', name: 'Person', username: 'person' },
            { id: '789', name: 'Quoted Author', username: 'qauthor' },
          ],
          tweets: [
            { id: '9000', author_id: '789', text: 'Original quoted post', created_at: '2026-11-04T10:00:00Z' },
          ],
        },
      };
    }
    if (url.pathname === '/2/tweets/search/recent') {
      return {
        data: [
          { id: '9002', author_id: '999', conversation_id: '9001', text: 'Reply here', created_at: '2026-11-04T11:10:00Z', referenced_tweets: [{ type: 'replied_to', id: '9001' }], attachments: { media_keys: ['3_1'] } },
        ],
        includes: {
          users: [{ id: '999', name: 'Replier', username: 'replier' }],
          media: [{ media_key: '3_1', type: 'photo', url: 'https://pbs.twimg.com/media/reply.jpg' }],
        },
      };
    }
    throw new Error(`Unexpected X call: ${url.pathname}`);
  };
  const xConn = createXConnector(api);
  const sync = async () => ({
    items: [{
      externalId: '9001',
      url: 'https://x.com/person/status/9001',
      title: 'Quoting this',
      summary: 'Quoting this',
      kind: 'post',
      publishedAt: '2026-11-04T11:00:00Z',
      post: { author: { name: 'Person', handle: 'person' }, text: 'Quoting this', links: [], media: [], quotesUrl: 'https://x.com/qauthor/status/9000' },
    }],
  });
  const service = new InternetService(dir, [{ ...xConn, sync }], {
    now: () => now,
    apiFetcher: api,
    tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'private-x-access', refresh_token: 'private-x-refresh', expires_in: 360_000, scope: scopes.x }),
  });
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}` });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  service.accountConfigure('x', client);
  const start = service.accountAuthorize('x', redirect('x'));
  await service.accountCallback('x', { state: start.state, code: 'fixture-code' }, redirect('x'));
  const source = service.sourceAdd({ connectorId: 'x', name: '@person', config: { username: 'person', limit: 10 } });
  await service.sync(source.id);
  const [item] = service.itemList({ sourceId: source.id }).items;
  paid.length = 0;

  const call = (path, { method = 'POST', body = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path: `/api/v1${path}`,
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(method === 'GET' ? undefined : JSON.stringify(body));
  });

  const threadPath = `/items/${encodeURIComponent(item.id)}/thread`;

  // Reading the view and unconfirmed/watch calls never contact X or spend allowance.
  assert.equal((await call(threadPath, { method: 'GET' })).status, 200);
  assert.equal((await call(threadPath, { body: {} })).status, 400);
  assert.equal((await call(`${threadPath}/watch`, { body: {} })).status, 409);
  assert.deepEqual(paid, []);

  // Daily allowance below the $0.455 ceiling refuses without calling X.
  service.xFeedConfigure({ ...xFeedSettings.parse({}), dailyBudgetCents: 10 });
  const lowBudget = await call(threadPath, { body: { confirm: true } });
  assert.equal(lowBudget.status, 200);
  assert.equal(lowBudget.data.status, 'not_loaded');
  assert.match(lowBudget.data.error, /allowance/i);
  assert.deepEqual(paid, []);
  assert.equal(service.xFeed().budget.usedOrReservedCents, 0);

  // Raising daily allowance to $1.00 lets the confirmed load run, returns quoted + reply, and refunds unused reservation.
  // 3 posts (target + quoted + 1 reply) * 5,000 + 3 users * 10,000 + 1 picture * 5,000 = 50,000 micros = 5 cents.
  service.xFeedConfigure({ ...xFeedSettings.parse({}), dailyBudgetCents: 100 });
  const loaded = await call(threadPath, { body: { confirm: true } });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.status, 'loaded');
  assert.equal(loaded.data.quoted.post.text, 'Original quoted post');
  assert.equal(loaded.data.replies.length, 1);
  assert.equal(loaded.data.replies[0].post.text, 'Reply here');
  assert.deepEqual(paid, ['/2/tweets/9001', '/2/tweets/search/recent']);
  assert.equal(service.xFeed().budget.usedOrReservedCents, 5);

  // After the 30s cooldown, an outage retains the full 45.5 cent reservation conservatively while preserving loaded posts:
  // 13 posts, their authors, and up to four pictures each.
  now += 31_000;
  failX = true;
  const outage = await call(threadPath, { body: { confirm: true } });
  assert.equal(outage.status, 200);
  assert.equal(outage.data.status, 'loaded');
  assert.equal(outage.data.quoted.post.text, 'Original quoted post');
  assert.match(outage.data.error, /didn't return this conversation/);
  assert.equal(service.xFeed().budget.usedOrReservedCents, 50.5);
});
