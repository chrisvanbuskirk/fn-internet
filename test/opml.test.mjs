import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgent, createService } from '../dist/index.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const site = 'https://website.testsite.org/feed?edition=local&lang=en';
const show = 'https://podcasts.testsite.org/feed';
const alias = 'https://old.testsite.org/show';
const atom = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Website</title><entry><id>one</id><title>News</title><link href="https://website.testsite.org/news"/></entry></feed>';
const rss = '<rss version="2.0"><channel><title>The Show</title><item><title>Episode</title><guid>ep1</guid><enclosure type="audio/mpeg" url="https://audio.testsite.org/episode.mp3"/></item></channel></rss>';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-opml-'));
  const service = createService(plainLibrary(dir));
  const reads = [];
  service.feedFetcher = async url => {
    reads.push(url);
    if (url === site) return { status: 200, url, body: atom };
    if (url === show || url === alias) return { status: 200, url: show, body: rss };
    if (url.endsWith('/page')) return { status: 200, url, body: '<html><title>Page</title></html>' };
    return { status: 404, url, body: '' };
  };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, service, reads };
}

test('a checked feed supplies its kind and default name; repeat and concurrent imports preserve existing choices', async t => {
  const { service, reads } = fixture(t);
  assert.deepEqual(await service.importSubscription(site.replace('https:', 'http:'), 'My reading'), { status: 'added', name: 'My reading', connectorId: 'rss' });
  assert.deepEqual(reads, [site]);
  const outcomes = await Promise.all([service.importSubscription(alias), service.importSubscription(show)]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), ['added', 'existing']);
  assert.ok(outcomes.every(result => result.name === 'The Show' && result.connectorId === 'podcast'));
  const source = service.sourceList({ connectorId: 'podcast' }).items[0];
  service.sourceUpdate(source.id, { enabled: false, weight: 7, name: 'My show' });
  const before = reads.length;
  assert.deepEqual(await service.importSubscription(show), { status: 'existing', name: 'My show', connectorId: 'podcast' });
  assert.equal(reads.length, before);
  assert.deepEqual([service.sourceRead(source.id).enabled, service.sourceRead(source.id).weight], [false, 7]);
  await service.sourceRemove(source.id);
  assert.equal((await service.importSubscription(alias)).status, 'skipped');
  assert.equal(service.sourceList({}).total, 1);
  assert.equal((await service.importSubscription('https://website.testsite.org/page')).status, 'skipped');
  const prior = reads.length;
  assert.equal((await service.importSubscription('file:///example.opml')).status, 'skipped');
  assert.equal(reads.length, prior);
});

test('export includes live and paused feed subscriptions, escapes XML, and writes a new private file each time', async t => {
  const { service, dir } = fixture(t);
  await service.importSubscription(site);
  await service.importSubscription(show);
  const website = service.sourceList({ connectorId: 'rss' }).items[0];
  service.sourceUpdate(website.id, { name: 'Local & "regional" <news>', enabled: false });
  service.sourceAdd({ connectorId: 'youtube', name: 'Channel outside this export', config: { channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa' } });
  const folder = join(dir, 'exports');
  const first = service.exportSubscriptions('all');
  const file = join(folder, first.name);
  const xml = readFileSync(file, 'utf8');
  assert.equal(first.count, 2);
  assert.match(xml, /<opml version="2.0">/);
  assert.ok(xml.includes('Local &amp; &quot;regional&quot; &lt;news&gt;'));
  assert.ok(xml.includes(site.replace('&', '&amp;')));
  assert.ok(xml.includes(show));
  assert.ok(!xml.includes('outside this export'));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  const onlyShows = service.exportSubscriptions('podcast');
  assert.equal(onlyShows.count, 1);
  assert.ok(!readFileSync(join(folder, onlyShows.name), 'utf8').includes('website.testsite.org'));
  await service.sourceRemove(website.id);
  assert.equal(service.exportSubscriptions('rss').count, 0);
  assert.equal(readdirSync(folder).length, 3);
  assert.equal(readFileSync(file, 'utf8'), xml);
});

test('only the local app can import or export, including on a repeated request', async t => {
  const { service, reads } = fixture(t);
  const token = 'opml-fixture-local-token';
  const host = 'opml.test.ts.net';
  const server = createWebServer(service, { agent: { token, service: createAgent(service).agent }, tailscaleOrigin: 'https://' + host });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const root = `http://127.0.0.1:${server.address().port}/api/v1/library/subscriptions/`;
  const post = (path, data, headers) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', ...headers }, body: JSON.stringify(data) });
  const remote = { host, 'x-forwarded-for': '100.64.0.2', ...await otherDevice(service) };
  const status = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/status`, { headers: remote });
  assert.equal(status.status, 200);
  for (const [path, data] of [['import', { url: site }], ['export', {}]]) {
    assert.equal((await post(path, data, {})).status, 403);
    const refused = await post(path, data, remote);
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, 'this_computer_only');
  }
  assert.equal(reads.length, 0);
  const keyed = { 'Idempotency-Key': 'same-feed-operation' };
  const allowed = await post('import', { url: site }, { ...keyed, 'X-Fn-Internet-Agent': token });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).status, 'added');
  assert.equal((await post('import', { url: site }, keyed)).status, 403);
  const exported = await post('export', { kind: 'rss' }, { 'X-Fn-Internet-Agent': token });
  assert.equal(exported.status, 201);
  assert.equal((await exported.json()).count, 1);
});
