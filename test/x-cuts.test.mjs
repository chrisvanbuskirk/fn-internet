import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createXConnector } from '../dist/connectors/x.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { followCheckLimit, xFeedSettings, xFollowCheck } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const redirect = 'http://127.0.0.1:4317/api/v1/accounts/x/callback';

/**
 * X connected through stand-ins, following `state.follows` people, in pages of 50 as X sends them. `state.said` is the count
 * X gave at sign-in. `state.paid` counts the people X would bill for. Nothing here reaches X.
 */
async function library(t, { follows = 3, said } = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-cuts-')));
  const state = { now: Date.parse('2026-11-10T18:00:00Z'), follows, said, paid: 0, timeline: 0 };
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'owner', name: 'Owner', ...(state.said === undefined ? {} : { public_metrics: { following_count: state.said } }) } };
    if (url.pathname.endsWith('/following')) {
      const from = Number(url.searchParams.get('pagination_token') ?? 0);
      const rows = Array.from({ length: Math.min(50, state.follows - from) }, (_, index) => ({ id: String(1000 + from + index), username: `person${from + index}`, name: `Person ${from + index}` }));
      state.paid += rows.length;
      return { data: rows, meta: { result_count: rows.length, ...(from + rows.length < state.follows ? { next_token: String(from + rows.length) } : {}) } };
    }
    if (url.pathname.endsWith('/reverse_chronological')) { state.timeline += 1; return { data: [], meta: { result_count: 0 } }; }
    throw new Error(`Unexpected request to X: ${url.pathname}`);
  };
  const service = new InternetService(dir, [createXConnector(api)], { now: () => state.now, apiFetcher: api, tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'private-x-access', refresh_token: 'private-x-refresh', expires_in: 360_000, scope: 'tweet.read users.read follows.read offline.access' }) });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const start = service.accountAuthorize('x', redirect);
  await service.accountCallback('x', { state: start.state, code: 'fixture-code' }, redirect);
  return { service, state };
}

const check = service => service.accountReconcile('x', { force: true });
const people = service => service.xFeed().people;
const collect = service => service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, activateFollows: true });

async function say(service, question, calls) {
  const runtime = new ScriptedRuntime([calls.map(call => ({ call }))]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question });
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return { results: runtime.results, proposals: events.filter(event => event.type === 'proposal').map(event => event.proposal), undos: events.filter(event => event.type === 'undo') };
}

test('the most a follow check may read comes from who is known, not a flat 5,000', () => {
  assert.equal(followCheckLimit(null), 5000, 'nobody known yet, so only the hard limit');
  assert.equal(followCheckLimit(3), 203, 'at least 200 more than known');
  assert.equal(followCheckLimit(327), 527);
  assert.equal(followCheckLimit(1000), 1500, 'half again');
  assert.equal(followCheckLimit(4000), 5000, 'never past the hard limit');
  assert.deepEqual(xFollowCheck(327), { people: 327, perPersonMicros: 10_000, ownedPerPersonMicros: 1_000, expectedMicros: 3_270_000, mostPeople: 527, mostMicros: 5_270_000 });
});

test('a list far longer than expected stops the check early, changes nothing, and says how to go on', async t => {
  const { service, state } = await library(t, { follows: 3, said: 3 });
  assert.equal((await check(service)).status, 'ok');
  assert.equal(people(service).length, 3);

  // X now says far more people than the app knew of. The check may read 203, and stops at the page that passes it.
  state.follows = 900;
  state.paid = 0;
  const stopped = await check(service);
  assert.equal(stopped.status, 'error');
  assert.match(stopped.error, /You follow more than 203 people on X now/);
  assert.match(stopped.error, /Reconnect X/);
  assert.equal(state.paid, 250, 'five pages, not eighteen');
  assert.equal(people(service).length, 3, 'who was here is untouched');
  assert.ok(people(service).every(person => person.name.startsWith('Person')));

  // Signing in again reads the new count, and then the whole list fits.
  state.said = 900;
  const again = service.accountAuthorize('x', redirect);
  await service.accountCallback('x', { state: again.state, code: 'fixture-code' }, redirect);
  assert.equal(service.xFollowCheckCost().mostPeople, 1350);
  const whole = await check(service);
  assert.equal(whole.status, 'ok', whole.error);
  assert.equal(whole.total, 900);
});

test('a card for the check states the ceiling for this account', async t => {
  const { service } = await library(t, { follows: 3, said: 327 });
  const { proposals } = await say(service, 'Check my X follows', [{ name: 'accounts_reconcile', args: { provider: 'x' } }]);
  assert.equal(proposals[0].level, 'cost');
  assert.match(proposals[0].changes.join(' '), /It reads up to 527 people, so it costs at most \$5\.27\./);
  assert.match(proposals[0].changes.join(' '), /New people arrive paused\./);
  assert.doesNotMatch(proposals[0].changes.join(' '), /\$50/);
});

test('people newly followed are included while X is collecting, and wait paused otherwise', async t => {
  const { service, state } = await library(t, { follows: 3, said: 3 });
  await check(service);
  assert.ok(people(service).every(person => !person.enabled), 'collection has never started, so they wait');
  assert.equal(service.xNewFollowsIncluded(), false);

  collect(service);
  assert.equal(service.xNewFollowsIncluded(), true);
  service.sourceUpdate(people(service)[0].id, { enabled: false });
  state.follows = 5;
  await check(service);
  const after = people(service);
  assert.equal(after.length, 5);
  assert.deepEqual(after.map(person => person.enabled), [false, true, true, true, true], 'the two new ones are in, and the pause stays');
  const { proposals } = await say(service, 'Check my X follows', [{ name: 'accounts_reconcile', args: { provider: 'x' } }]);
  assert.match(proposals[0].changes.join(' '), /New people are included, because X is collecting\./);

  // Stopped again, a new follow waits, so nothing starts by itself later.
  service.xFeedConfigure({ ...service.xFeed().settings, enabled: false });
  state.follows = 6;
  await check(service);
  assert.equal(people(service).at(-1).enabled, false);
  assert.equal(state.timeline, 0, 'no check ever read posts');
});

test('with the shared timeline set up, resuming someone on X is not a cost, because a pause there only hides', async t => {
  const { service } = await library(t, { follows: 3, said: 3 });
  await check(service);
  const [first] = people(service);

  // Before the shared timeline exists, one person turned on is collected by themselves, and paid for.
  assert.equal(service.xResumeCosts(), true);
  const paid = await say(service, 'Resume them', [{ name: 'sources_update', args: { id: first.id, enabled: true } }]);
  assert.equal(paid.proposals[0].level, 'cost');
  assert.match(paid.proposals[0].changes.join(' '), /X charges \$0\.005 per post and \$0\.005 per picture collected\./);
  assert.throws(() => service.peopleSet({ ids: [first.id], quiet: false }), /can cost money/);

  collect(service);
  service.sourceUpdate(first.id, { enabled: false });
  assert.equal(service.xResumeCosts(), false);
  const free = await say(service, 'Resume them', [{ name: 'sources_update', args: { id: first.id, enabled: true } }]);
  assert.equal(free.proposals[0].level, 'review');
  assert.match(free.proposals[0].changes.join(' '), /costs nothing more/);
  assert.doesNotMatch(free.proposals[0].changes.join(' '), /per post collected/);

  const asked = await say(service, `Stop quieting @${first.username}`, [{ name: 'people_set', args: { ids: [first.id], quiet: false } }]);
  assert.equal(asked.proposals.length, 0);
  assert.equal(asked.undos.length, 1, 'named and asked for, so it happens at once');
  assert.equal(service.sourceRead(first.id).enabled, true);
});
