import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { AUDIO_LINK_HOURS } from '../dist/core/podcasts.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// A phone's system player can't send a header, so a downloaded episode is played from a link that is its own token, for
// a while, and only for that one file. One nobody downloaded plays from the publisher. Pictures carry a tag a phone
// keeps a copy by. Everything here is synthetic, and nothing reaches a publisher.

const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const DAY = 86_400_000;
const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(997, 7)]);
const episode = id => ({ externalId: id, title: id, url: `https://publisher.testsite.org/${id}`, kind: 'article', publishedAt: new Date(Date.now() - DAY).toISOString(), summary: 'An episode.',
  podcast: { audioUrl: `https://audio.testsite.org/${id}.mp3`, mime: 'audio/mpeg', bytes: audio.length, duration: 120, transcripts: [] } });

async function setup(t, episodes = [episode('a'), episode('b')]) {
  const root = mkdtempSync(join(tmpdir(), 'fn-media-'));
  const dir = plainLibrary(join(root, 'library'));
  const clock = { now: Date.now() };
  const connector = { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.strictObject({ url: z.string() }), sync: async () => ({ items: episodes }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  service.sourceAdd({ connectorId: 'podcast', name: 'One', config: { url: 'https://publisher.testsite.org/one' } });
  await service.sync();
  const items = service.itemList({ limit: 10 }).items;
  const item = key => items.find(entry => entry.externalId === key);
  const fetched = [];
  service.podcasts.fetcher = async (url, path) => { fetched.push(url); writeFileSync(path, audio, { mode: 0o600 }); return { bytes: audio.length, mime: 'audio/mpeg' }; };
  service.podcasts.queue(item('a').id, 'download');
  await service.podcasts.start();
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}` });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(server); service.close(); await service.podcasts.settled(); rmSync(root, { recursive: true, force: true }); });
  const call = (path, { here = false, headers = {}, method = 'GET' } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: { ...(here ? {} : TAILNET), ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const body = Buffer.concat(chunks); let json; try { json = JSON.parse(body.toString()); } catch { /* Audio. */ } resolve({ status: response.statusCode, headers: response.headers, body, json }); });
    });
    request.on('error', reject);
    request.end();
  });
  /** The path of a link, from the address the server gave, which is the tailnet's. */
  const pathOf = link => new URL(link).pathname;
  return { service, clock, item, call, pathOf, fetched };
}

test('a downloaded episode plays from a link a system player can open with no header', async t => {
  const { service, item, call, pathOf, fetched } = await setup(t);
  const device = await otherDevice(service, ['library.read']);
  const play = await call(`/api/v1/podcasts/episodes/${item('a').id}/play`, { headers: device });
  assert.equal(play.status, 200);
  assert.equal(play.json.from, 'library');
  assert.match(play.json.url, new RegExp(`^https://${TAIL_HOST.replace('.', '\\.')}/api/v1/media/[A-Za-z0-9_-]{43}$`));
  assert.equal(play.json.mime, 'audio/mpeg');
  assert.equal(play.json.bytes, audio.length);
  assert.equal(Date.parse(play.json.expiresAt) - Date.now() <= AUDIO_LINK_HOURS * 3_600_000 + 1000, true);
  // No token, no header: just the link, from the tailnet.
  const whole = await call(pathOf(play.json.url));
  assert.equal(whole.status, 200);
  assert.deepEqual(whole.body, audio);
  assert.equal(whole.headers['accept-ranges'], 'bytes');
  assert.equal(whole.headers['cache-control'], 'private, no-store');
  const part = await call(pathOf(play.json.url), { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.deepEqual(part.body, audio.subarray(10, 20));
  assert.equal(part.headers['content-range'], `bytes 10-19/${audio.length}`);
  const head = await call(pathOf(play.json.url), { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  const outside = await call(pathOf(play.json.url), { headers: { range: `bytes=${audio.length + 5}-` } });
  assert.equal(outside.status, 416);
  assert.equal(outside.json.code, 'range_not_satisfiable');
  assert.equal(outside.headers['content-range'], `bytes */${audio.length}`);
  assert.equal(fetched.length, 1, 'playing reached no publisher');
  assert.ok(CAPABILITIES.includes('media-links'));
});

test('a link reads only its own episode, and ends when it runs out, the device goes, or the server restarts', async t => {
  const { service, item, call, pathOf, clock } = await setup(t);
  for (const token of ['nope', 'a'.repeat(43)]) {
    const unknown = await call(`/api/v1/media/${token}`);
    assert.equal(unknown.status, 404, token);
    assert.equal(unknown.json.code, 'not_found');
  }
  // Anything past the token isn't a link, so it's behind the gate like any other address.
  assert.equal((await call(`/api/v1/media/${'b'.repeat(43)}/more`)).status, 401);
  const device = await otherDevice(service, ['library.read']);
  const link = pathOf((await call(`/api/v1/podcasts/episodes/${item('a').id}/play`, { headers: device })).json.url);
  assert.equal((await call(link)).status, 200);
  clock.now += AUDIO_LINK_HOURS * 3_600_000 + 1;
  assert.equal((await call(link)).status, 404, 'it runs out');

  clock.now = Date.now();
  const again = pathOf((await call(`/api/v1/podcasts/episodes/${item('a').id}/play`, { headers: device })).json.url);
  assert.equal((await call(again)).status, 200);
  const [signedIn] = service.devices().list().items.filter(entry => entry.scopes?.includes('library.read'));
  await service.devices().remove(signedIn.id);
  const gone = await call(again);
  assert.equal(gone.status, 404, 'a removed device ends its links');
  assert.equal(gone.json.code, 'not_found');

  // One made on this computer has no device to end it, and a restart forgets every link, because they're kept in memory.
  const here = pathOf((await call(`/api/v1/podcasts/episodes/${item('a').id}/play`, { here: true })).json.url);
  assert.equal((await call(here)).status, 200);
  const token = here.slice('/api/v1/media/'.length);
  assert.equal(service.podcasts.linked(token)?.itemId, item('a').id);
  const restarted = new InternetService(service.dataPath, []);
  try {
    assert.equal(restarted.podcasts.linked(token), null);
  } finally {
    restarted.close();
  }
});

test('an episode nobody downloaded offers its direct media address and an opaque tracking link stays unavailable', async t => {
  const tracked = episode('b'), opaque = episode('c');
  tracked.podcast.audioUrl = 'https://prfx.byspotify.com/e/audio.testsite.org/b.mp3';
  opaque.podcast.audioUrl = 'https://pdst.fm/e/opaque';
  const { service, item, call, fetched } = await setup(t, [episode('a'), tracked, opaque]);
  const device = await otherDevice(service, ['library.read']);
  const play = await call(`/api/v1/podcasts/episodes/${item('b').id}/play`, { headers: device });
  assert.equal(play.status, 200);
  assert.deepEqual(play.json, { from: 'publisher', url: 'https://audio.testsite.org/b.mp3', mime: 'audio/mpeg', bytes: audio.length });
  const direct = await call(`/api/v1/podcasts/episodes/${item('b').id}/audio`, { headers: device });
  assert.equal(direct.status, 404, 'nothing downloaded is 404, not 416');
  assert.equal(direct.json.code, 'not_found');
  const blocked = await call(`/api/v1/podcasts/episodes/${item('c').id}/play`, { headers: device });
  assert.equal(blocked.status, 404);
  assert.deepEqual(fetched, ['https://audio.testsite.org/a.mp3'], 'asking where to play contacted no tracker or media host');
  const ranged = await call(`/api/v1/podcasts/episodes/${item('b').id}/audio`, { headers: { ...device, range: 'bytes=0-9' } });
  assert.equal(ranged.status, 404, 'a range on nothing is still 404');
  // The play route needs the library, like any read.
  assert.equal((await call(`/api/v1/podcasts/episodes/${item('a').id}/play`)).status, 401);
});

test('a missing picture is an error with a code, as before', async t => {
  const { call } = await setup(t);
  const none = await call('/api/v1/items/nope/image', { here: true });
  assert.equal(none.status, 404);
  assert.equal(none.json.code, 'not_found');
});
