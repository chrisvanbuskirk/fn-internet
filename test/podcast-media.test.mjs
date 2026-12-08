import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { podcastAddress, podcastAudio, podcastLinks } from '../dist/core/podcast-audio.js';
import { fetchPodcastMedia } from '../dist/connectors/podcast-media.js';

test('podcast audio unwraps only recognized prefixes and preserves the media URL signature', () => {
  const media = 'media.testsite.org//Episode%2F1.mp3?sig=B%2fAz+2&k=z&k=a';
  for (const prefix of ['dts.podtrac.com/redirect.m4a/', 'www.podtrac.com/pts/redirect.mp3/', 'pdst.fm/e/',
    'prfx.byspotify.com/e/', 'pscrb.fm/rss/p/', 'op3.dev/e/', 'op3.dev/e,pg=00000000-0000-0000-0000-000000000001/',
    'chtbl.com/track/test-1/', 'chrt.fm/track/TEST_2/', 'pdcn.co/e/', 'verifi.podscribe.com/rss/p/',
    'claritaspod.com/measure/', 'mgln.ai/e/101/', 'pfx.vpixl.com/Test1/', 'arttrk.com/p/Test2/',
    'tracking.swap.fm/track/Test3/', 's.gum.fm/s-test4/']) {
    assert.equal(podcastAddress(`https://${prefix}${media}`), `https://${media}`);
  }
  assert.equal(podcastAddress(`https://PDST.FM./e/op3.dev/e/https://${media}`), `https://${media}`);
  for (const target of ['http://media.testsite.org/a', '127.0.0.1/a', '[::1]/a', 'person:secret@media.testsite.org/a',
    '//media.testsite.org/a', 'opaque', 'media.testsite.org/a#part', 'op3.dev/e/'.repeat(17) + media]) {
    assert.equal(podcastAddress('https://pdst.fm/e/' + target), undefined);
  }
  assert.equal(podcastAddress('https://op3.dev/e/https://media.testsite.org?sig=b%2Fa'), 'https://media.testsite.org/?sig=b%2Fa');
  assert.equal(podcastAddress('https://pdst.fm/opaque-code'), undefined);
  for (const ordinary of [`https://${media}`, 'https://not-pdst.fm/e/media.testsite.org/a', 'https://pdst.fm.other.org/e/a',
    'https://media.testsite.org/pdst.fm/e/abc?redirect=https://elsewhere.testsite.org/a']) assert.equal(podcastAddress(ordinary), ordinary);
});

test('an address in a form the list does not know is kept, and never used for audio', () => {
  const opaque = 'https://chtbl.com/new-format/abc/media.testsite.org/a.mp3';
  const episode = { url: opaque, imageUrl: 'https://pdst.fm/cover.jpg', podcast: { audioUrl: opaque, mime: 'audio/mpeg' } };
  assert.equal(podcastLinks(episode), episode, 'nothing about it changes');
  assert.equal(podcastAudio(episode.podcast), undefined);
  const known = 'https://pdst.fm/e/media.testsite.org/a.mp3';
  const page = { url: 'https://publisher.testsite.org/a', podcast: { audioUrl: known } };
  assert.deepEqual(podcastLinks(page), { url: page.url, podcast: { audioUrl: 'https://media.testsite.org/a.mp3' } });
  assert.equal(podcastAudio(page.podcast), 'https://media.testsite.org/a.mp3');
});

test('media downloads pin every hop, send no credentials, enforce streaming limits, and erase failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-media-transport-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const addresses = [];
  const lookup = t.mock.method(dns, 'lookup', async host => { addresses.push(host); return [{ address: '8.8.8.8', family: 4 }]; });
  let responses = [];
  const requests = [];
  t.mock.method(https, 'get', (url, options, callback) => {
    requests.push(url.href);
    assert.equal(options.headers.Authorization, undefined); assert.equal(options.headers.Cookie, undefined);
    assert.equal(options.agent, false);
    options.lookup(url.hostname, {}, (error, address, family) => { assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4); });
    const req = new EventEmitter(); req.setTimeout = () => req;
    queueMicrotask(() => {
      const { status = 200, headers = {}, body = 'ID3synthetic' } = responses.shift();
      const res = new PassThrough(); res.statusCode = status; res.headers = headers;
      callback(res); if (!res.destroyed) res.end(body);
    });
    return req;
  });
  const path = join(dir, 'download.partial');
  const fetch = (url = 'https://podcast.testsite.org/episode?signature=synthetic-private') => fetchPodcastMedia(url, path, { signal: AbortSignal.timeout(5000), maxBytes: 32, audio: true });
  responses = [{ status: 302, headers: { location: 'https://cdn.testsite.org/episode' } }, {}];
  assert.deepEqual(await fetch(), { bytes: 12, mime: 'audio/mpeg' });
  assert.deepEqual(addresses, ['podcast.testsite.org', 'cdn.testsite.org']);
  assert.equal(readFileSync(path, 'utf8'), 'ID3synthetic'); rmSync(path);
  const beforeTracking = addresses.length;
  const first = 'cdn.testsite.org/episode.mp3', last = 'media.testsite.org/other.mp3?sig=z%2B1&k=b&k=a';
  responses = [{ status: 302, headers: { location: 'https://pscrb.fm/rss/p/' + last } }, {}];
  await fetch('https://dts.podtrac.com/redirect.mp3/pdst.fm/e/' + first);
  assert.deepEqual(addresses.slice(beforeTracking), ['cdn.testsite.org', 'media.testsite.org']);
  assert.deepEqual(requests.slice(-2), ['https://' + first, 'https://' + last]);
  rmSync(path);
  const beforeBlocked = addresses.length;
  await assert.rejects(fetch('https://op3.dev/e/opaque'));
  assert.equal(addresses.length, beforeBlocked);
  for (const response of [
    { status: 302, headers: { location: 'https://pdst.fm/e/127.0.0.1/private' } },
    { status: 302, headers: { location: 'https://127.0.0.1/private' } },
    { headers: { 'content-length': '1000' } },
    { body: 'ID3' + 'x'.repeat(1000) },
    { headers: { 'content-encoding': 'gzip' } },
    { body: '<html>not audio</html>' },
    { status: 403, body: 'synthetic-private' },
  ]) {
    responses = [response];
    await assert.rejects(fetch(), error => !error.message.includes('synthetic-private') && !error.message.includes('testsite'));
    assert.equal(existsSync(path), false);
  }
  lookup.mock.restore();
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
  const before = requests.length; await assert.rejects(fetch()); assert.equal(requests.length, before);
});
