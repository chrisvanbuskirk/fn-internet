import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { Agent } from '../dist/core/agent.js';
import { releaseNotice } from '../dist/core/podcast-discovery.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const address = name => `https://publisher.testsite.org/${name}.xml`;
const person = (name, role, href) => `<podcast:person${role ? ` role="${role}"` : ''}${href ? ` href="${href}"` : ''}>${name}</podcast:person>`;
const entry = (id, age = 1000) => `<item><title>${id}</title><guid>${id}</guid><link>https://publisher.testsite.org/${id}</link>
  <pubDate>${new Date(Date.now() - age).toUTCString()}</pubDate><enclosure type="audio/mpeg" url="https://media.testsite.org/${id}.mp3" /></item>`;
const rss = (name, credits, entries) => `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>${name}</title><description>A show</description>${credits}${entries}</channel></rss>`;
const roll = entries => `<podcast:podroll>${entries.map(attrs => `<podcast:remoteItem ${attrs}/>`).join('')}</podcast:podroll>`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fn-discovery-'));
  const dir = plainLibrary(join(root, 'library'));
  const feeds = new Map(), redirects = new Map(), reads = [];
  const fetcher = async (url, options) => {
    reads.push({ url, etag: options.etag });
    const body = feeds.get(url);
    return { url: redirects.get(url) ?? url, status: typeof body === 'string' ? 200 : body ?? 404, body: typeof body === 'string' ? body : '', etag: '"show"' };
  };
  const connector = createPodcastConnector(fetcher);
  const service = new InternetService(dir, [connector]); service.feedFetcher = fetcher;
  t.after(() => { service.close(); rmSync(root, { recursive: true, force: true }); });
  const add = name => service.sourceAdd({ connectorId: 'podcast', name, config: { url: address(name) } }).id;
  return { service, dir, feeds, redirects, reads, add };
}

test('discovery reads channel credits, keeps publisher order, and contacts a recommended show only on a click', async t => {
  const { service, feeds, redirects, reads, add } = fixture(t);
  const a = add('Origin'), b = add('Other');
  const rec = roll([`feedUrl="${address('Third')}" title="Third show"`, `feedUrl="${address('Other')}"`,
    `feedUrl="${address('Third')}"`, 'feedGuid="guid-only"', 'feedUrl="https://127.0.0.1/feed"', `feedUrl="${address('Blog')}"`]);
  feeds.set(address('Origin'), rss('Origin', person('Ada Lane') + person('Sam', 'guest') + rec, entry('one')));
  feeds.set(address('Other'), rss('Other', person('ADA LANE', 'co-host'), entry('two')));
  redirects.set(address('Third'), address('Moved'));
  feeds.set(address('Third'), rss('Third verified title', '', entry('three')));
  feeds.set(address('Blog'), rss('Text only', '', '<item><title>Article</title><link>https://publisher.testsite.org/blog</link></item>'));
  await service.sync();
  const rows = service.podcasts.related(a).items;
  assert.deepEqual(rows.map(row => [row.name, row.sourceId, row.hosts]), [['Third show', null, []], ['Other', b, ['Ada Lane']], ['publisher.testsite.org', null, []]]);
  assert.deepEqual(service.podcasts.related(b).items.map(row => [row.sourceId, row.publisher]), [[a, false]]);
  assert.ok(rows.every(row => !('url' in row)));
  await assert.rejects(service.addRelatedPodcast(a, { recommendationId: '0'.repeat(64) }), /no longer recommends/);
  assert.equal(reads.length, 2);
  const added = await service.addRelatedPodcast(a, { recommendationId: rows[0].id });
  assert.equal(added.existing, false); assert.equal(added.name, 'Third verified title');
  assert.equal((await service.addRelatedPodcast(a, { recommendationId: rows[0].id })).sourceId, added.sourceId);
  assert.equal(reads.filter(call => call.url === address('Third')).length, 1);
  await assert.rejects(service.addRelatedPodcast(a, { recommendationId: rows[2].id }), /does not identify a podcast/);
  feeds.set(address('Origin'), 304); await service.sync(a);
  assert.equal(service.podcasts.related(a).items[0].sourceId, added.sourceId);
  feeds.set(address('Origin'), 500); await service.sync(a);
  assert.equal(service.podcasts.related(a).items.length, 3);
  feeds.set(address('Origin'), rss('Origin', person('Sam', 'guest'), entry('one'))); await service.sync(a);
  assert.deepEqual(service.podcasts.related(a).items, []);
  await assert.rejects(service.addRelatedPodcast(a, { recommendationId: rows[0].id }), /no longer recommends/);
});

test('host profiles distinguish namesakes, match aliases, and ignore an episode guest', async t => {
  const { service, feeds, add } = fixture(t);
  const names = ['A', 'B', 'C', 'D'];
  const ids = names.map(add);
  for (const [index, credits] of [
    person('Lane', 'host', address('Profile')), person('L. Green', 'host', address('Profile')),
    person('Lane', 'host', address('Different')), person('Lane', 'guest', address('Profile')),
  ].entries()) {
    feeds.set(address(names[index]), rss(names[index], credits, entry('episode').replace('<item>', '<item>' + person('Lane', 'host', address('Profile')))));
  }
  await service.sync();
  assert.deepEqual(service.podcasts.related(ids[0]).items.map(row => [row.sourceId, row.hosts]), [[ids[1], ['Lane']]]);
});

test('selected shows share one desktop notice per refresh, including refreshes from another library process', async t => {
  const { service, dir, feeds, add } = fixture(t);
  const a = add('First'), b = add('Second'), c = add('Silent');
  const shows = [a, b];
  for (const id of shows) {
    service.podcasts.configure(id, { notify: true });
    assert.equal(service.podcasts.followsDefaults(id), true);
  }
  const set = (name, entries) => feeds.set(address(name), rss(name, '', entries));
  for (const name of ['First', 'Second', 'Silent']) set(name, entry('baseline'));
  await service.sync();
  assert.equal(service.podcasts.takeReleaseNotice(), null);
  set('First', entry('a') + entry('b') + entry('too-old', 9 * 86400000) + entry('future', -4 * 86400000));
  set('Second', entry('c')); set('Silent', entry('ignored'));
  await service.sync();
  const reader = new InternetService(dir, []);
  try {
    assert.deepEqual(reader.podcasts.takeReleaseNotice(), { title: 'First, Second', body: '3 new episodes' });
    assert.equal(service.podcasts.takeReleaseNotice(), null);
    await service.sync(); assert.equal(reader.podcasts.takeReleaseNotice(), null);
    set('First', entry('later')); set('Second', entry('also-later'));
    await service.sync();
    service.podcasts.configure(a, { notify: false });
    assert.equal(service.podcasts.followsDefaults(a), true);
    service.sourceUpdate(b, { enabled: false }); service.sourceUpdate(b, { enabled: true });
    assert.equal(reader.podcasts.takeReleaseNotice(), null);
    service.podcasts.configure(c, { notify: true }); set('Silent', entry('fresh'));
    await service.sync(c);
    assert.deepEqual(reader.podcasts.takeReleaseNotice(), { title: 'Silent', body: '1 new episode' });
  } finally {
    reader.close();
  }
});

test('a device can read the reasons for a recommendation, while this computer decides on adds and alerts', async t => {
  const { service, feeds, add, reads } = fixture(t);
  const source = add('One');
  feeds.set(address('One'), rss('One', roll([`feedUrl="${address('New')}?publisher=promo" title="New"`]), entry('item')));
  await service.sync();
  const origin = 'https://reader.tailtest.ts.net:8444';
  const server = createWebServer(service, { tailscaleOrigin: origin });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const remote = { ...(await otherDevice(service)), host: new URL(origin).host, 'x-forwarded-for': '100.64.0.2' };
    const call = (method, suffix, body) => new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: `/api/v1/podcasts/sources/${source}${suffix}`,
        method, headers: { ...remote, 'content-type': 'application/json', 'x-fn-internet': '1' } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      req.on('error', reject); req.end(body && JSON.stringify(body));
    });
    const found = await call('GET', '/related');
    assert.equal(found.status, 200); assert.equal(found.body.items[0].site, 'publisher.testsite.org');
    assert.doesNotMatch(JSON.stringify(found.body), /publisher=promo|New\.xml/);
    assert.equal((await call('POST', '/related', { recommendationId: found.body.items[0].id })).status, 403);
    assert.equal((await call('PUT', '', { settings: { notify: true } })).status, 403);
    assert.equal(reads.length, 1);
  } finally { await closeWebServer(server); }
});

test('release notifications use bounded, single-line show names and a fixed episode count', () => {
  const notice = releaseNotice([{ name: 'Show\nOne\u202e', count: 2 }, { name: '👁'.repeat(70), count: 1 }, { name: 'Three', count: 1 }]);
  assert.equal(notice.title, `Show One, ${'👁'.repeat(55)} and 1 more`);
  assert.equal(notice.body, '4 new episodes');
});

test('the agent can read related shows and a person can approve the publisher destination', async t => {
  const { service, feeds, reads, add } = fixture(t);
  const id = add('Origin'), url = address('New') + '?campaign=private';
  feeds.set(address('Origin'), rss('Origin', roll([`feedUrl="${url}" title="Recommended show"`]), entry('one')));
  feeds.set(url, rss('Verified name', '', entry('two')));
  await service.sync(id);
  const agent = new Agent(service, { runtimes: [] });
  const result = await agent.readTool('podcast_related', { sourceId: id });
  assert.equal(result.items[0].name, 'Recommended show');
  assert.doesNotMatch(JSON.stringify(result), /campaign=private/);
  const args = { sourceId: id, recommendationId: result.items[0].id };
  const { proposal } = await agent.requestTool('podcast_add_related', args);
  assert.equal(reads.length, 1);
  assert.match(proposal.changes[0], /publisher\.testsite\.org/);
  const decision = { decision: 'apply', digest: proposal.digest };
  assert.equal((await agent.decide(proposal.id, decision, 'mcp')).status, 'unavailable');
  assert.equal((await agent.decide(proposal.id, decision)).status, 'applied');
  assert.equal(service.podcasts.related(id).items[0].name, 'Verified name');
  assert.equal(reads.length, 2);
  const stale = (await agent.requestTool('podcast_add_related', args)).proposal;
  feeds.set(address('Origin'), rss('Origin', '', entry('one')));
  await service.sync(id);
  assert.equal((await agent.decide(stale.id, { decision: 'apply', digest: stale.digest })).status, 'failed');
});
