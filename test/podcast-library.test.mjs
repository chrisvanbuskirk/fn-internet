import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, readdirSync, existsSync, utimesSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { DatabaseSync } from 'node:sqlite';
import { Agent } from '../dist/core/agent.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { excerptTime, parseExcerptTime, podcastQuote } from '../dist/core/podcast-excerpts.js';
import { InternetService } from '../dist/core/service.js';
import { STEPS } from '../dist/core/schema.js';
import { parseTranscript } from '../dist/core/podcast-transcripts.js';
import { PLAYBACK_DEFAULTS, playbackStart, playbackSkip } from '../dist/core/podcast-playback.js';
import { publisherChapters, parseFileChapters, podcastAdBreaks } from '../dist/core/podcast-chapters.js';
import { silenceSpans } from '../dist/core/podcast-silences.js';
import { audioMime, fetchPodcastMedia } from '../dist/connectors/podcast-media.js';
import { restoreBackup } from '../dist/core/backups.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { TOOLS } from '../dist/core/tools.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const DAY = 86400000;
const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(120, 7)]);
const episode = (id, title = id) => ({ externalId: id, title, url: `https://publisher.testsite.org/${id}`, kind: 'article',
  publishedAt: new Date(Date.now() - DAY).toISOString(), summary: 'An episode.',
  podcast: { audioUrl: `https://audio.testsite.org/${id}.mp3`, mime: 'audio/mpeg', bytes: audio.length, duration: 120, transcripts: [{ url: `https://audio.testsite.org/${id}.vtt`, type: 'text/vtt' }], notes: 'Full synthetic notes.' },
});
async function library(t) {
  const root = mkdtempSync(join(tmpdir(), 'fn-podcast-test-'));
  const dir = plainLibrary(join(root, 'library'));
  const clock = { now: Date.now() };
  const feeds = { One: [episode('a'), episode('b')], Two: [episode('c')] };
  const connector = { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.strictObject({ url: z.string() }), sync: async source => ({ items: feeds[source.name] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const sources = ['One', 'Two'].map(name => service.sourceAdd({ connectorId: 'podcast', name, config: { url: `https://publisher.testsite.org/${name}` } }));
  await service.sync();
  const items = service.itemList({ limit: 100 }).items;
  const item = key => items.find(item => item.externalId === key);
  const requests = [];
  service.podcasts.fetcher = async (url, path, options) => {
    requests.push(url);
    options.signal.throwIfAborted();
    const bytes = options.audio ? audio : Buffer.from('WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nA telescope sees a distant planet.\n\n00:00:06.000 --> 00:00:08.000\nThe observatory is quiet.\n');
    writeFileSync(path, bytes, { mode: 0o600 });
    return { bytes: bytes.length, mime: options.audio ? 'audio/mpeg' : 'text/vtt' };
  };
  let closed = false;
  const close = async () => { if (!closed) { service.close(); closed = true; await service.podcasts.settled(); } };
  t.after(async () => { await close(); rmSync(root, { force: true, recursive: true }); });
  const download = async key => { service.podcasts.queue(item(key).id, 'download'); await service.podcasts.start(); return service.podcasts.read(item(key).id); };
  return { root, dir, clock, feeds, service, sources, item, requests, download, close, connector };
}

test('podcast metadata survives refresh and downloads are off by default', async t => {
  const { service, item, sources, requests } = await library(t);
  assert.deepEqual(service.podcasts.status(sources[0].id).settings.hours, []);
  assert.equal(service.podcasts.status(sources[0].id).settings.keepDays, null);
  service.itemUpdate(item('a').id, { saved: true, read: true });
  await service.sync(sources[0].id);
  const again = service.itemRead(item('a').id);
  assert.equal(again.saved, true); assert.equal(again.read, true);
  assert.equal(again.podcast.audioUrl, item('a').podcast.audioUrl);
  await service.podcasts.scheduled();
  assert.equal(requests.length, 0);
});

test('downloading, seeking, progress, and audio removal preserve the transcript and saved state', async t => {
  const { service, item, download } = await library(t);
  const id = item('a').id;
  await download('a');
  service.podcasts.queue(id, 'transcript'); await service.podcasts.start();
  service.podcasts.progress(id, { position: 37, duration: 120, completed: false });
  service.itemUpdate(id, { saved: true });
  const range = service.podcasts.audio(id, 'bytes=3-9');
  assert.equal(range.status, 206); assert.equal(range.headers['Content-Range'], `bytes 3-9/${audio.length}`);
  const chunks = []; for await (const chunk of range.stream()) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), audio.subarray(3, 10));
  assert.throws(() => service.podcasts.audio(id, 'bytes=0-3,8-12'), /range/);
  assert.throws(() => service.podcasts.audio(id, 'bytes=999-'), /range/);
  service.podcasts.pin(id, true);
  assert.equal(service.podcasts.read(id).pinned, true);
  const after = service.podcasts.removeDownload(id);
  assert.equal(after.downloaded, false); assert.equal(after.position, 37); assert.equal(after.transcript.segments[0].start, 2);
  assert.equal(service.itemRead(id).saved, true);
  assert.equal(service.itemList({ query: 'telescope' }).items[0].id, id);
});

test('settings cleanup is source scoped, previews exact files, and protects saved/offline/today', async t => {
  const { service, item, download, sources, clock } = await library(t);
  await download('a'); await download('b'); await download('c');
  service.itemUpdate(item('a').id, { saved: true });
  service.podcasts.pin(item('c').id, true);
  clock.now += 3 * DAY;
  const settings = { ...service.podcasts.settings(sources[0].id), keepDays: 1 };
  const preview = service.podcasts.preview(sources[0].id, settings);
  assert.equal(preview.removes, 1);
  assert.throws(() => service.podcasts.configure(sources[0].id, settings), /Preview/i);
  service.podcasts.configure(sources[0].id, settings, preview.token);
  assert.equal(service.podcasts.read(item('b').id).downloaded, false);
  assert.equal(service.podcasts.read(item('a').id).downloaded, true);
  assert.equal(service.podcasts.read(item('c').id).downloaded, true);
  assert.equal(service.podcasts.preview(sources[1].id, undefined, true).removes, 0);
  service.podcasts.pin(item('c').id, false);
  service.dailyEdition({ rebuild: true });
  assert.equal(service.podcasts.preview(sources[1].id, undefined, true).removes, 0);
});

test('audio cleanup keeps Up Next, and Up Next says when a download is really on its way', async t => {
  const { service, item, download, sources, clock } = await library(t);
  await download('a'); await download('b');
  const list = service.podcasts;
  list.changeUpNext({ action: 'add', id: item('a').id });
  clock.now += 3 * DAY;
  const settings = { ...list.settings(sources[0].id), keepDays: 1 };
  const preview = list.preview(sources[0].id, settings);
  assert.equal(preview.removes, 1, 'only the episode that is not queued');
  list.configure(sources[0].id, settings, preview.token);
  assert.equal(list.read(item('a').id).downloaded, true);
  assert.equal(list.read(item('b').id).downloaded, false);

  // Queued with no download at all: nothing is coming.
  list.changeUpNext({ action: 'remove', id: item('a').id });
  const c = item('c').id;
  list.changeUpNext({ action: 'add', id: c });
  const jobs = service.store.podcasts;
  jobs.cancel(c);
  assert.deepEqual(list.upNext().items.map(row => [row.downloaded, row.downloading]), [[false, false]]);
  // An automatic download only comes where the schedule runs, which `resume` sets. Set directly, so nothing starts here.
  jobs.enqueue(c, 'download', true);
  list.automatic = false;
  assert.equal(list.upNext().items[0].downloading, false);
  assert.equal(list.read(c).jobs.find(j => j.kind === 'download')?.paused, true);
  assert.equal(list.jobs().items.find(j => j.itemId === c && j.kind === 'download')?.paused, true);
  list.automatic = true;
  assert.equal(list.upNext().items[0].downloading, true);
  assert.equal(list.read(c).jobs.find(j => j.kind === 'download')?.paused, undefined);
  // A download a person asked for always runs, and promotes a paused automatic job immediately.
  list.automatic = false;
  jobs.enqueue(c, 'download', false);
  assert.equal(list.upNext().items[0].downloading, true);
  assert.equal(list.read(c).jobs.find(j => j.kind === 'download')?.paused, undefined);
  await list.start();
  assert.equal(list.read(c).downloaded, true);
  assert.equal(list.jobs().items.some(j => j.itemId === c && j.kind === 'download'), false);
});

test('download schedules wait for a new slot and never resurrect manually removed audio', async t => {
  const { service, sources, clock, requests, item } = await library(t);
  const id = sources[0].id;
  service.podcasts.configure(id, { ...service.podcasts.settings(id), hours: [7], latest: 1 });
  await service.podcasts.scheduled(); assert.equal(requests.length, 0);
  clock.now += DAY;
  await service.podcasts.scheduled(); assert.equal(requests.length, 1);
  const downloaded = ['a', 'b'].find(key => service.podcasts.read(item(key).id).downloaded);
  service.podcasts.removeDownload(item(downloaded).id);
  clock.now += DAY;
  await service.podcasts.scheduled(); assert.equal(requests.length, 1);
  service.sourceUpdate(id, { enabled: false });
  clock.now += DAY; await service.podcasts.scheduled(); assert.equal(requests.length, 1);
});

test('cancelled jobs cannot publish late files or transcripts', async t => {
  const { service, item, dir } = await library(t);
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  let started;
  const began = new Promise(resolve => { started = resolve; });
  service.podcasts.fetcher = async (_url, path) => { started(); await waiting; writeFileSync(path, audio); return { bytes: audio.length, mime: 'audio/mpeg' }; };
  const id = item('a').id;
  service.podcasts.queue(id, 'download');
  const work = service.podcasts.start(); await began;
  service.podcasts.cancel(id); release(); await work;
  assert.equal(service.podcasts.read(id).downloaded, false);
  assert.equal(service.podcasts.read(id).jobs[0].state, 'cancelled');
  assert.deepEqual(readdirSync(join(dir, 'podcast-media')), []);
});

test('a second service cannot claim a job with an active lease; expired jobs can resume', async t => {
  const { service, dir, item, connector, clock } = await library(t);
  service.podcasts.queue(item('a').id, 'download');
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.prepare("UPDATE podcast_jobs SET state = 'running', token = 'other-process', lease_until = ?").run(clock.now + 120000);
  db.close();
  const second = new InternetService(dir, [connector], { now: () => clock.now });
  second.podcasts.fetcher = service.podcasts.fetcher;
  try {
    await second.podcasts.start(); assert.equal(second.podcasts.read(item('a').id).downloaded, false);
    clock.now += 120001;
    await second.podcasts.start(); assert.equal(second.podcasts.read(item('a').id).downloaded, true);
  } finally { second.close(); }
});

test('deleting an episode removes its audio and transcript index; a backup restore keeps text but starts with downloads off', async t => {
  const { service, root, item, download, dir } = await library(t);
  const id = item('a').id;
  await download('a'); service.podcasts.queue(id, 'transcript'); await service.podcasts.start();
  const backup = await service.backupCreate();
  await service.itemRemove(id);
  assert.deepEqual(readdirSync(join(dir, 'podcast-media')), []);
  assert.equal(service.itemList({ query: 'telescope' }).total, 0);
  const restored = restoreBackup(backup.path, join(root, 'restored'));
  const reopened = new InternetService(restored.dataDir, []);
  try {
    assert.equal(reopened.podcasts.defaults().transcripts, 'manual');
    assert.ok(reopened.podcasts.read(id).transcript);
    assert.equal(reopened.podcasts.read(id).downloaded, false);
    assert.deepEqual(reopened.podcasts.status(item('a').sourceId).settings.hours, []);
  } finally { reopened.close(); }
});

test('transcript deletion needs a successful backup, is searchable only while present, and is independently removable', async t => {
  const { service, item, download } = await library(t);
  const id = item('a').id;
  await download('a'); service.podcasts.queue(id, 'transcript'); await service.podcasts.start();
  await assert.rejects(service.podcasts.removeTranscript(id, async () => { throw new Error('No backup'); }), /No backup/);
  assert.ok(service.podcasts.read(id).transcript);
  await service.podcasts.removeTranscript(id, () => service.backupCreate());
  assert.equal(service.podcasts.read(id).downloaded, true);
  assert.equal(service.itemList({ query: 'telescope' }).total, 0);
});

test('publisher and local transcripts are bounded and carry timestamps without treating text as instructions', () => {
  assert.deepEqual(parseTranscript('{"segments":[{"startTime":3,"endTime":5,"body":"<b>Hello</b>"}]}', 'application/json'), [{ start: 3, end: 5, text: 'Hello' }]);
  assert.deepEqual(parseTranscript('{"segments":[{"startTime":3,"body":"Start only"},{"body":"Untimed"}]}', 'application/json'),
    [{ start: 3, end: null, text: 'Start only' }, { start: null, end: null, text: 'Untimed' }]);
  assert.equal(parseTranscript('1\n00:00:01,200 --> 00:00:03,500\nHello\n', 'application/x-subrip')[0].start, 1.2);
  assert.equal(parseTranscript('{"transcription":[{"offsets":{"from":1200,"to":3500},"text":"Hello"}]}', 'application/json')[0].start, 1.2);
  assert.throws(() => parseTranscript('x'.repeat(2097153), 'text/plain'), /large/);
  assert.equal(audioMime(Buffer.from('<html>')), null);
  assert.equal(audioMime(audio), 'audio/mpeg');
  assert.equal(audioMime(Buffer.from([0xff, 0xf1, 0x50, 0x80])), 'audio/aac');
});

test('media fetching rejects private addresses without making a file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-podcast-network-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'download');
  await assert.rejects(fetchPodcastMedia('https://127.0.0.1/audio', file, { signal: AbortSignal.timeout(1000), maxBytes: 1000, audio: true }));
  assert.equal(existsSync(file), false);
});

test('the transcript read returns bounded stored passages without starting work', async t => {
  const { service, item } = await library(t);
  service.podcasts.queue(item('a').id, 'transcript'); await service.podcasts.start();
  const tool = TOOLS.find(tool => tool.name === 'podcast_transcript');
  assert.equal(tool.effect, 'local_read'); assert.equal(tool.agent.confirm, 'none');
  const answer = await tool.run({ service, readable: ['podcast'] }, { id: item('a').id, query: 'planet', offset: 0 });
  assert.equal(answer.passages.length, 1); assert.equal(answer.passages[0].start, 2);
  assert.equal(service.podcasts.read(item('a').id).downloaded, false);
  assert.equal(tool.inputSchema.safeParse({ id: item('a').id, path: '/tmp/program' }).success, false);
});

test('podcast HTTP routes enforce local management, accept range playback, and validate progress', async t => {
  const { service, item, sources, download } = await library(t);
  await download('a');
  const server = createWebServer(service, { tailscaleOrigin: 'https://studio.test.ts.net' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = await fetch(`${base}/podcasts/episodes/${item('a').id}/audio`, { headers: { Range: 'bytes=0-2' } });
  assert.equal(get.status, 206); assert.equal(await get.text(), 'ID3');
  const revision = service.podcasts.read(item('a').id).audioRevision;
  assert.match(revision, /^[a-f0-9]{64}$/);
  const bound = await fetch(`${base}/podcasts/episodes/${item('a').id}/audio?revision=${revision}`, { headers: { Range: 'bytes=0-2' } });
  assert.equal(bound.status, 206); assert.equal(await bound.text(), 'ID3');
  for (const [value, status] of [['0'.repeat(64), 404], ['invalid', 400]]) {
    assert.equal((await fetch(`${base}/podcasts/episodes/${item('a').id}/audio?revision=${value}`, { method: 'HEAD' })).status, status);
  }
  const remote = await fetch(`${base}/podcasts/sources/${sources[0].id}`, { method: 'PUT', headers: { Host: 'studio.test.ts.net', Origin: 'https://studio.test.ts.net', 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify({ settings: service.podcasts.settings(sources[0].id) }) });
  assert.equal(remote.status, 403);
  const bad = await fetch(`${base}/podcasts/episodes/${item('a').id}/progress`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify({ position: -1, duration: 10, completed: false }) });
  assert.equal(bad.status, 400);
});


test('turning automatic refresh off leaves automatic jobs waiting, while a manual request can run', async t => {
  const { service, sources, item, requests } = await library(t);
  service.podcasts.configure(sources[0].id, { ...service.podcasts.settings(sources[0].id), hours: [7] });
  const id = item('a').id;
  service.podcasts.queue(id, 'download', true);
  service.podcasts.resume(() => {}, false);
  await service.podcasts.start();
  assert.equal(requests.length, 0);
  assert.equal(service.podcasts.read(id).jobs[0].state, 'queued');
  service.podcasts.queue(id, 'download');
  await service.podcasts.start();
  assert.equal(requests.length, 1);
  assert.equal(service.podcasts.read(id).downloaded, true);
});


test('cleanup recovers a crashed transfer without touching stored audio or a current partial file', async t => {
  const { service, dir, download, clock, item } = await library(t);
  await download('a');
  const folder = join(dir, 'podcast-media');
  const orphan = join(folder, '11111111-1111-4111-8111-111111111111.media');
  const partial = join(folder, '22222222-2222-4222-8222-222222222222.partial');
  writeFileSync(orphan, audio); writeFileSync(partial, audio);
  const old = new Date(clock.now - 3 * DAY); utimesSync(orphan, old, old);
  clock.now += 60 * 60_000;
  service.podcasts.cleanFiles();
  assert.equal(existsSync(orphan), false); assert.equal(existsSync(partial), true);
  assert.equal(service.podcasts.read(item('a').id).downloaded, true);
});

test('an hour of speech reads in a few calls, in order, with nothing left out', async t => {
  const { service, item } = await library(t);
  const id = item('a').id;
  // About what speech recognition makes of an hour: a short passage every few seconds.
  const segments = Array.from({ length: 1000 }, (_, n) => ({ start: n * 3.6, end: n * 3.6 + 3.4, text: `Passage ${n} about the observatory and the planet it found.` }));
  service.store.podcasts.setTranscript(id, { origin: 'local', createdAt: new Date().toISOString(), segments });
  const tool = TOOLS.find(tool => tool.name === 'podcast_transcript');
  let offset = 0;
  let calls = 0;
  let read = '';
  const blocks = [];
  while (offset !== null) {
    const answer = await tool.run({ service, readable: ['podcast'] }, { id, offset });
    assert.ok(Buffer.byteLength(JSON.stringify(answer.passages)) <= 11_000);
    assert.ok(answer.nextOffset === null || answer.nextOffset > offset);
    blocks.push(...answer.passages);
    read += answer.passages.map(passage => passage.text).join(' ') + ' ';
    offset = answer.nextOffset;
    calls += 1;
  }
  assert.ok(calls <= 10, `${calls} calls is well under the 24 a turn allows`);
  assert.equal(read.trim(), segments.map(segment => segment.text).join(' '), 'every passage, once, in order');
  assert.equal(blocks[0].start, 0);
  assert.ok(blocks.every((block, n) => n === 0 || block.start >= blocks[n - 1].end), 'each block starts where the last ended');
  // A search still returns each match on its own, with its own time.
  const found = await tool.run({ service, readable: ['podcast'] }, { id, query: 'Passage 500 ', offset: 0 });
  assert.deepEqual(found.passages.map(passage => passage.start), [1800]);
});

test('a show set to download new episodes gets each one after the refresh that finds it, and nothing else', async t => {
  const { service, sources, feeds, requests } = await library(t);
  const [one] = sources;
  const newest = () => service.itemList({ sourceId: one.id, limit: 20 }).items;
  const fresh = (id, hoursAgo) => ({ ...episode(id), publishedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });
  // Off, as every show starts: a new episode is only found.
  feeds.One.push(fresh('d', 1));
  await service.sync(one.id); await service.podcasts.start();
  assert.equal(requests.length, 0);
  assert.equal(service.podcasts.settings(one.id).newEpisodes, false);

  service.podcasts.configure(one.id, { ...service.podcasts.settings(one.id), newEpisodes: true, latest: 2 });
  // Nothing already there downloads when it's turned on: only what a refresh finds from now on.
  await service.sync(one.id); await service.podcasts.start();
  assert.equal(requests.length, 0);
  // Three arrive at once. The two newest download, up to the show's latest. Nothing starts by itself outside a server:
  // they wait, queued, for whatever runs the show's jobs.
  feeds.One.push(fresh('e', 3), fresh('f', 2), fresh('g', 1));
  await service.sync(one.id);
  assert.deepEqual(service.podcasts.status(one.id).jobs.map(job => job.state), ['queued', 'queued']);
  assert.equal(requests.length, 0);
  await service.podcasts.start();
  assert.deepEqual(requests.sort(), ['https://audio.testsite.org/f.mp3', 'https://audio.testsite.org/g.mp3']);
  const byKey = key => newest().find(item => item.externalId === key);
  assert.equal(service.podcasts.read(byKey('g').id).downloaded, true);
  assert.equal(service.podcasts.read(byKey('e').id).downloaded, false);

  // A paused show downloads nothing it finds.
  service.sourceUpdate(one.id, { enabled: false });
  assert.equal((await service.sync(one.id))[0].status, 'skipped');
  await service.podcasts.start();
  assert.equal(requests.length, 2);
  service.sourceUpdate(one.id, { enabled: true });

  // An old episode that turns up later, such as when a show is kept longer, isn't new.
  feeds.One.push(fresh('old', 24 * 365));
  await service.sync(one.id); await service.podcasts.start();
  assert.equal(requests.length, 2);
});

test('subscribing with automatic downloads queues just the newest playable episode, even for a quiet show', async t => {
  const { service, feeds, requests } = await library(t);
  const list = service.podcasts;
  list.setLibrary({ defaults: { newEpisodes: true, latest: 4 } });
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Archive', config: { url: 'https://publisher.testsite.org/Archive' } });
  assert.equal(list.followsDefaults(show.id), true);
  // A failed first fetch must leave the initial download for the successful retry.
  assert.equal((await service.sync(show.id))[0].status, 'error');
  const dated = (id, day) => ({ ...episode(id), publishedAt: `2020-02-${day}T12:00:00Z` });
  feeds.Archive = [dated('older', '02'), { ...dated('announcement', '05'), podcast: undefined },
    { ...episode('undated'), publishedAt: undefined }, dated('newest', '04'), dated('middle', '03')];
  const [result] = await service.sync(show.id);
  assert.equal(result.inserted, 5);
  const newest = service.itemList({ sourceId: show.id }).items.find(item => item.externalId === 'newest');
  const jobs = () => list.status(show.id).jobs.map(job => [job.itemId, job.automatic, job.state]);
  assert.deepEqual(jobs(), [[newest.id, true, 'queued']]);
  assert.deepEqual(requests, []);
  await service.sync(show.id);
  assert.deepEqual(jobs(), [[newest.id, true, 'queued']]);
  await list.start();
  assert.deepEqual(requests, ['https://audio.testsite.org/newest.mp3']);
  assert.equal(list.read(newest.id).downloaded, true);

  // On resubscription the newest is a saved episode already on disk. None of the reinserted older episodes should download.
  service.itemUpdate(newest.id, { saved: true });
  await service.sourceRemove(show.id, 4);
  assert.equal(service.sourceAdd({ connectorId: 'podcast', name: 'Archive', config: { url: 'https://publisher.testsite.org/Archive' } }).id, show.id);
  assert.equal((await service.sync(show.id))[0].inserted, 4);
  await list.start();
  assert.deepEqual(requests, ['https://audio.testsite.org/newest.mp3']);
  assert.equal(list.read(newest.id).downloaded, true);
});

test('a failed automatic queue write keeps the successful feed and rolls back its partial jobs', async t => {
  const { service, feeds, requests } = await library(t);
  service.podcasts.setLibrary({ defaults: { newEpisodes: true } });
  feeds.Three = [episode('x')];
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Three', config: { url: 'https://publisher.testsite.org/Three' } });
  const queue = service.podcasts.queueFromRefresh.bind(service.podcasts);
  service.podcasts.queueFromRefresh = (...args) => {
    queue(...args);
    throw new Error('Synthetic media job failure');
  };
  const [result] = await service.sync(show.id);
  assert.equal(result.status, 'ok');
  assert.equal(result.inserted, 1);
  assert.deepEqual(service.podcasts.status(show.id).jobs, []);
  assert.deepEqual(requests, []);
});

test('first collection uses feed order for undated audio and keeps automatic Up Next and release alerts for later releases', async t => {
  const { service, feeds, requests } = await library(t);
  const list = service.podcasts;
  list.setLibrary({ defaults: { newEpisodes: true } });
  for (const [name, downloads] of [['Enabled', true], ['QueueOnly', false]]) {
    const show = service.sourceAdd({ connectorId: 'podcast', name, config: { url: `https://publisher.testsite.org/${name}` } });
    list.configure(show.id, { newEpisodes: downloads, queueNewEpisodes: true, notify: true });
    feeds[name] = ['first', 'second'].map(key => ({ ...episode(`${name}-${key}`), publishedAt: undefined }));
  }
  await service.syncSection('podcast');
  assert.deepEqual(list.upNext().items, []);
  assert.equal(list.takeReleaseNotice(), null);
  await list.start();
  assert.deepEqual(requests, ['https://audio.testsite.org/Enabled-first.mp3']);
});

test('a new episode keeps downloading past the heartbeat, for a show with no hours, and turning it on is a card that reaches out', async t => {
  const { service, sources, feeds, requests } = await library(t);
  const [one] = sources;
  assert.equal(service.podcasts.changePreview(one.id, { newEpisodes: true }).reachesOut, true);
  service.podcasts.configure(one.id, { ...service.podcasts.settings(one.id), newEpisodes: true });
  assert.equal(service.podcasts.changePreview(one.id, { latest: 5 }).reachesOut, true, 'more at a time reaches out too');
  // Slower than the heartbeat, which used to cancel a show's automatic jobs when it had no hours.
  const fetcher = service.podcasts.fetcher;
  service.podcasts.fetcher = async (...args) => { await new Promise(resolve => setTimeout(resolve, 2600)); return fetcher(...args); };
  feeds.One.push({ ...episode('slow'), publishedAt: new Date().toISOString() });
  await service.sync(one.id); await service.podcasts.start();
  assert.deepEqual(requests, ['https://audio.testsite.org/slow.mp3']);
  const slow = service.itemList({ sourceId: one.id, limit: 20 }).items.find(item => item.externalId === 'slow');
  assert.equal(service.podcasts.read(slow.id).downloaded, true);
});

test('shows nobody set up follow the Podcasts defaults, and a show set up on its own page keeps its own', async t => {
  const { service, sources } = await library(t);
  const [one, two] = sources;
  service.podcasts.configure(two.id, { ...service.podcasts.settings(two.id), latest: 7 });
  assert.equal(service.podcasts.library().following, 1);
  const preview = service.podcasts.libraryPreview({ defaults: { hours: [6], newEpisodes: true, transcripts: 'publisher' } });
  assert.equal(preview.reachesOut, true, 'more downloads reach the publisher, so it is an outbound card');
  assert.equal(service.podcasts.libraryPreview({ defaults: { latest: 2 } }).reachesOut, false);
  service.podcasts.setLibrary({ defaults: { hours: [6], newEpisodes: true, transcripts: 'publisher' } });
  assert.deepEqual(service.podcasts.settings(one.id), { ...service.podcasts.settings(one.id), hours: [6], newEpisodes: true, transcripts: 'publisher', latest: 3 });
  assert.equal(service.podcasts.status(one.id).followsDefaults, true);
  assert.equal(service.podcasts.settings(two.id).latest, 7);
  assert.deepEqual(service.podcasts.settings(two.id).hours, []);
  assert.equal(service.podcasts.status(two.id).followsDefaults, false);
  // Cleanup rules aren't defaults, because they remove things.
  assert.throws(() => service.podcasts.setLibrary({ defaults: { removePlayed: true } }));
  assert.throws(() => service.podcasts.setLibrary({}));
  // A damaged row is no defaults, never a show that stops working.
  service.store.settingSet('podcast.defaults', { hours: 'nope' });
  assert.deepEqual(service.podcasts.settings(one.id).hours, []);
});

test('a switch that has no default leaves a show following the defaults, and a show can go back to them', async t => {
  const { service, sources } = await library(t);
  const [one, two] = sources;
  const show = service.podcasts;
  // As the window saves: every setting, with one changed.
  show.configure(one.id, { ...show.settings(one.id), queueNewEpisodes: true });
  assert.equal(show.status(one.id).followsDefaults, true, 'Up Next is not one of the defaults');
  show.setLibrary({ defaults: { transcripts: 'publisher' } });
  assert.equal(show.settings(one.id).transcripts, 'publisher', 'so a change to the defaults still reaches it');
  assert.equal(show.settings(one.id).queueNewEpisodes, true, 'and its own switch stays');

  show.configure(two.id, { ...show.settings(two.id), newEpisodes: true });
  assert.equal(show.status(two.id).followsDefaults, false);
  show.setLibrary({ defaults: { latest: 5 } });
  assert.equal(show.settings(two.id).latest, 3, 'a show with a choice of its own keeps all four');
  show.configure(two.id, { ...show.settings(two.id), ...show.library().defaults });
  assert.equal(show.status(two.id).followsDefaults, true, 'saving the same choices as the defaults follows them again');
  assert.equal(show.library().following, 2);
  show.setLibrary({ defaults: { latest: 4 } });
  assert.equal(show.settings(two.id).latest, 4);
});

test('a show added after the defaults were chosen downloads at their hours too', async t => {
  const { service, sources, clock, requests } = await library(t);
  service.podcasts.setLibrary({ defaults: { hours: [7], latest: 1 } });
  // One added since has never run, so it counts from when it was added.
  service.store.settingRemove(`podcast.last.${sources[1].id}`);
  await service.podcasts.scheduled(); assert.equal(requests.length, 0);
  clock.now += DAY;
  assert.equal(service.podcasts.anyDue(), true);
  await service.podcasts.scheduled();
  assert.equal(requests.filter(url => url.endsWith('c.mp3')).length, 1);
});

test('a show set up before by one switch, with a copy of the defaults, goes back to following them', async t => {
  const { service, sources } = await library(t);
  const [one] = sources;
  const { notify: _notify, ...copied } = service.podcasts.settings(one.id);
  service.store.settingSet(`podcast.settings.${one.id}`, copied);
  assert.equal(service.podcasts.status(one.id).followsDefaults, false, 'nothing changes until someone asks');
  service.podcasts.configure(one.id, { ...service.podcasts.settings(one.id), ...service.podcasts.library().defaults });
  assert.equal(service.podcasts.status(one.id).followsDefaults, true);
});

test('raising how many the defaults take reaches out when a show following them queues new episodes', async t => {
  const { service, sources } = await library(t);
  assert.equal(service.podcasts.libraryPreview({ defaults: { latest: 9 } }).reachesOut, false);
  service.podcasts.configure(sources[0].id, { ...service.podcasts.settings(sources[0].id), queueNewEpisodes: true });
  assert.equal(service.podcasts.status(sources[0].id).followsDefaults, true);
  assert.equal(service.podcasts.libraryPreview({ defaults: { latest: 9 } }).reachesOut, true);
});

test('the library ceiling holds automatic downloads, lets one someone asks for run, and removes nothing', async t => {
  const { service, sources, item, requests } = await library(t);
  assert.equal(service.podcasts.library().limitMiB, 20 * 1024, '20 GiB unless changed');
  service.podcasts.setLibrary({ limitMiB: 1024 });
  // Another show's audio already fills the library.
  service.store.podcasts.file(item('c').id, 'existing.media', 1024 * 1024 * 1024 + 1, 'audio/mpeg', new Date().toISOString());
  assert.equal(service.podcasts.library().full, true);
  service.podcasts.configure(sources[0].id, { ...service.podcasts.settings(sources[0].id), hours: [new Date().getHours()] });
  service.podcasts.queue(item('a').id, 'download', true);
  await service.podcasts.start();
  const waiting = service.podcasts.status(sources[0].id).jobs.find(job => job.itemId === item('a').id);
  assert.equal(waiting.state, 'error');
  assert.match(waiting.error, /storage limit/);
  assert.equal(requests.length, 0, 'the publisher was never asked');
  service.podcasts.queue(item('b').id, 'download');
  await service.podcasts.start();
  assert.equal(service.podcasts.read(item('b').id).downloaded, true, 'a download someone asks for still runs');
  assert.equal(service.store.podcasts.state(item('c').id).file, 'existing.media', 'nothing is removed to make room');
  assert.throws(() => service.podcasts.setLibrary({ limitMiB: 10 }));
});

test('over HTTP, any device reads the Podcasts page, and only this computer changes it', async t => {
  const { service, sources } = await library(t);
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  const { otherDevice } = await import('./fixtures/other-device.mjs');
  const device = await otherDevice(service);
  const call = (method, headers, body, path = '/api/v1/podcasts/library') => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: { ...headers, ...(body ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}) } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
  const tailnet = { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...device };
  const read = await call('GET', tailnet);
  assert.equal(read.status, 200);
  assert.equal(read.json.limitMiB, 20480);
  const refused = await call('PUT', tailnet, { limitMiB: 2048 });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, 'this_computer_only');
  const here = await call('PUT', {}, { defaults: { newEpisodes: true } });
  assert.equal(here.status, 200);
  assert.equal(here.json.defaults.newEpisodes, true);
  for (const path of ['/api/v1/podcasts/playback', `/api/v1/podcasts/sources/${sources[0].id}/playback`]) {
    assert.equal((await call('PATCH', {}, { settings: { speed: 1.75, skipSponsors: true } }, path)).status, 200);
    const prefs = (await call('GET', tailnet, undefined, path)).json.settings;
    assert.equal(prefs.speed, 1.75);
    assert.equal(prefs.skipSponsors, true);
    assert.equal((await call('PATCH', tailnet, { settings: { skipSponsors: false } }, path)).json.code, 'this_computer_only');
    assert.equal((await call('PATCH', {}, { settings: { introSeconds: 3601 } }, path)).status, 400);
  }
  const showPlayback = `/api/v1/podcasts/sources/${sources[0].id}/playback`;
  assert.equal((await call('PATCH', {}, { settings: { skipSponsors: false } }, showPlayback)).json.settings.skipSponsors, false);
  const follow = (await call('PATCH', {}, { settings: { skipSponsors: null } }, showPlayback)).json;
  assert.deepEqual(follow.overrides, { speed: 1.75 });
  assert.equal(follow.settings.skipSponsors, true);
});

test('Settings → Tools sees where transcription\'s programs and models are, and only this computer does', async t => {
  const { service } = await library(t);
  const models = mkdtempSync(join(tmpdir(), 'fn-models-'));
  t.after(() => rmSync(models, { recursive: true, force: true }));
  const before = process.env.FN_INTERNET_MODELS_DIR;
  process.env.FN_INTERNET_MODELS_DIR = models;
  t.after(() => { if (before === undefined) delete process.env.FN_INTERNET_MODELS_DIR; else process.env.FN_INTERNET_MODELS_DIR = before; });
  writeFileSync(join(models, 'ggml-base.en.bin'), Buffer.alloc(11 * 1024 * 1024));
  writeFileSync(join(models, 'for-tests-ggml-tiny.bin'), Buffer.alloc(1024));
  writeFileSync(join(models, 'ggml-small.bin'), Buffer.alloc(1024)); // A test-sized file is no model.
  writeFileSync(join(models, 'notes.txt'), 'not a model');
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  const { otherDevice } = await import('./fixtures/other-device.mjs');
  const device = await otherDevice(service);
  const get = headers => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/api/v1/podcast-tools', headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end();
  });
  const here = await get({});
  assert.equal(here.status, 200);
  assert.equal(here.json.modelsFolder, models);
  assert.deepEqual(here.json.models.map(model => model.name), ['ggml-base.en.bin'], 'only real model files, not test files or anything else');
  assert.equal(here.json.chosenModel, null);
  assert.ok(here.json.ffprobe === null || typeof here.json.ffprobe === 'string');
  assert.equal(here.json.available, false, 'nothing chosen, so nothing transcribes');
  const elsewhere = await get({ host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...device });
  assert.equal(elsewhere.status, 403);
  assert.equal(elsewhere.json.code, 'this_computer_only');
});

test('a slow transcript never holds up a download, because each runs in its own lane', async t => {
  const { service, item, requests } = await library(t);
  const fetcher = service.podcasts.fetcher;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  // A transcript that takes as long as the test says, and a download that's quick.
  service.podcasts.fetcher = async (url, path, options) => { if (!options.audio) await held; return fetcher(url, path, options); };
  service.podcasts.queue(item('a').id, 'transcript');
  service.podcasts.queue(item('b').id, 'download');
  const running = service.podcasts.start();
  for (let n = 0; n < 50 && !service.podcasts.read(item('b').id).downloaded; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(service.podcasts.read(item('b').id).downloaded, true, 'the download finished while the transcript was still running');
  assert.equal(service.podcasts.read(item('a').id).transcript, null);
  release();
  await running;
  assert.ok(service.podcasts.read(item('a').id).transcript);
  assert.ok(requests.includes('https://audio.testsite.org/a.vtt'));
});

test('each lane runs one job at a time, clicks go first, and a transcript waits for its own download', async t => {
  const { service, item } = await library(t);
  const now = Date.now();
  service.podcasts.queue(item('a').id, 'download', true);
  service.podcasts.queue(item('b').id, 'download', true);
  service.podcasts.queue(item('c').id, 'download');
  service.podcasts.queue(item('a').id, 'transcript');
  const first = service.store.podcasts.claim('one', now, true, 'download');
  assert.equal(first.itemId, item('c').id, 'what a person asked for goes before what is automatic');
  assert.equal(service.store.podcasts.claim('two', now, true, 'download'), null, 'one download at a time, in every process');
  assert.equal(service.store.podcasts.claim('three', now, true, 'transcript'), null, 'a transcript waits while its episode downloads');
  service.store.podcasts.finish('one', null);
  const next = service.store.podcasts.claim('four', now, true, 'download');
  assert.equal(next.itemId, item('a').id);
  assert.equal(service.store.podcasts.claim('five', now, true, 'transcript'), null, 'its download is running now');
  service.store.podcasts.finish('four', null);
  assert.equal(service.store.podcasts.claim('six', now, true, 'transcript').itemId, item('a').id);
  assert.equal(service.store.podcasts.claim('seven', now, false, 'download'), null, 'with the schedule off, an automatic job waits');
});

test('chapters already stored in publisher order read back in playback order', async t => {
  const { service, item } = await library(t);
  const id = item('a').id;
  const beginning = { startTime: 2, title: 'Introduction' };
  const later = { startTime: 45, title: 'Second chapter' };
  service.store.podcasts.setChapters(id, [later, beginning]);
  assert.deepEqual(service.podcasts.read(id).chapters, [beginning, later]);
});

test('Up Next survives reopening, updates device order, and a stale finish cannot dequeue an episode', async t => {
  const { service, dir, connector, item, close, clock, requests } = await library(t);
  const list = service.podcasts, a = item('a').id, b = item('b').id;
  const before = service.changes().cursor;
  const add = id => list.changeUpNext({ action: 'add', id });
  add(a); add(b); add(a);
  assert.deepEqual(list.upNext().items.map(row => row.id), [a, b]);
  assert.equal(service.store.podcasts.jobs().filter(job => job.kind === 'download').length, 2);
  const revision = list.upNext().revision;
  list.changeUpNext({ action: 'move', id: b, position: 1, revision });
  assert.throws(() => list.changeUpNext({ action: 'remove', id: a, revision }), /changed/);
  assert.deepEqual(Object.fromEntries(service.changes({ since: before }).episodes.map(row => [row.itemId, row.queuePosition])), { [a]: 2, [b]: 1 });
  await list.start();
  assert.equal(requests.length, 2);
  list.progress(b, { position: 30, duration: 120, completed: false });
  list.progress(b, { position: 120, duration: 120, completed: true, at: new Date(clock.now - 1000).toISOString() });
  assert.deepEqual(list.upNext().items.map(row => row.id), [b,a]);
  const seq = service.changes().cursor;
  list.progress(b, { position: 120, duration: 120, completed: true });
  assert.equal(service.changes({ since: seq }).episodes[0].queuePosition, null);
  assert.equal(list.read(b).downloaded, true);
  const endedAt = new Date(clock.now).toISOString();
  clock.now += 1000;
  add(b);
  list.progress(b, { position: 120, duration: 120, completed: true, at: endedAt });
  assert.deepEqual(list.upNext().items.map(row => row.id), [a, b], 'a retried finish predates requeueing');
  list.changeUpNext({ action: 'remove', id: b });
  await close();
  const reopened = new InternetService(dir, [connector]);
  try {
    assert.deepEqual(reopened.podcasts.upNext().items.map(row => row.id), [a]);
    reopened.podcasts.changeUpNext({ action: 'remove', id: a });
    assert.equal(reopened.podcasts.read(a).downloaded, true);
    assert.equal(reopened.itemRead(a).id, a);
  } finally { reopened.close(); }
});

test('a missing audio link or a full Up Next leaves the order and download jobs intact', async t => {
  const { service, feeds, sources, item, requests, clock } = await library(t);
  const silent = episode('silent');
  delete silent.podcast.audioUrl;
  feeds.One = [silent, ...Array.from({ length: 500 }, (_, i) => episode('queued-' + i))];
  await service.sync(sources[0].id);
  const rows = service.store.itemList({ sourceId: sources[0].id, limit: 510, offset: 0 }).items;
  const list = service.podcasts;
  const add = id => list.changeUpNext({ action: 'add', id });
  assert.throws(() => add(rows.find(row => row.externalId === 'silent').id), /no usable audio/);
  assert.deepEqual(list.upNext().items, []);
  const full = rows.filter(row => row.externalId.startsWith('queued-')).map(row => row.id);
  assert.equal(full.length, 500);
  service.store.atomically(() => {
    for (const id of full) service.store.podcasts.ensure(id);
    service.store.podcasts.setUpNext(full, new Date(clock.now).toISOString());
  });
  assert.throws(() => add(item('c').id), /Up Next is full/);
  assert.deepEqual(list.upNext().items.map(row => row.id), full);
  assert.deepEqual(service.store.podcasts.jobs(), []);
  assert.deepEqual(requests, []);
});

test('automatic Up Next follows only new episodes of opted-in shows and queues a matching download', async t => {
  const { service, sources, feeds, requests } = await library(t);
  const list = service.podcasts, show = sources[0].id;
  assert.deepEqual(list.upNext().items, []);
  list.configure(show, { ...list.settings(show), queueNewEpisodes: true });
  assert.deepEqual(list.upNext().items, []);
  list.configure(show, { latest: 2 });
  assert.equal(list.settings(show).queueNewEpisodes, true, 'a client that omits the new setting preserves it');
  feeds.One.unshift(episode('new')); feeds.Two.unshift(episode('other'));
  await service.sync();
  const added = list.upNext().items;
  assert.deepEqual(added.map(row => row.title), ['new']);
  assert.deepEqual(requests, []);
  assert.equal(service.store.podcasts.jobs().find(job => job.itemId === added[0].id).automatic, true);
  await list.start();
  assert.equal(list.upNext().items[0].downloaded, true);
});

test('two signed-in clients read the shared queue and a remote edit cannot start a download', async t => {
  const { service, item, download } = await library(t);
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const { otherDevice } = await import('./fixtures/other-device.mjs');
  const phones = await Promise.all([otherDevice(service, ['library.read']), otherDevice(service)]);
  const id = item('a').id;
  await download('a');
  const call = (device, change) => new Promise((resolve, reject) => {
    const headers = { ...(device ? { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...device } : {}),
      ...(change ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}) };
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/api/v1/podcasts/queue', method: change ? 'PATCH' : 'GET', headers }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', part => { body += part; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on('error', reject); req.end(change ? JSON.stringify(change) : undefined);
  });
  assert.equal((await call(null, { id, action: 'add' })).status, 200);
  for (const phone of phones) assert.deepEqual((await call(phone)).body.items.map(row => row.id), [id]);
  const refused = await call(phones[1], { id: item('b').id, action: 'add' });
  assert.equal(refused.status, 403); assert.equal(refused.body.code, 'this_computer_only');
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [id]);
  // An order that changed since it was read says so, rather than calling the request malformed.
  const stale = await call(null, { id, action: 'remove', revision: '0'.repeat(64) });
  assert.equal(stale.status, 409); assert.equal(stale.body.code, 'stale');
});

function useLocalTranscription(library) {
  library.tools = { ffmpeg: process.execPath, whisper: process.execPath, model: process.execPath };
  library.transcriber = async () => [{ start: 0, end: 1, text: 'Recorded here.' }];
}

test('upgrading rewrites cached podcast links while preserving episodes, offline audio and progress', async t => {
  const { service, item, download, dir, connector, close, requests } = await library(t);
  const a = item('a').id, b = item('b').id;
  await download('a');
  service.itemUpdate(a, { saved: true, read: true });
  service.podcasts.progress(a, { position: 12, duration: 120, completed: false });
  const fetcher = service.podcasts.fetcher;
  await close();
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  const direct = 'https://cdn.testsite.org/Episode.mp3?sig=Z%2bQ&x=1&x=2';
  const wrapped = 'https://pdst.fm/e/' + direct.slice(8);
  const opaque = 'https://pscrb.fm/rss/p/opaque';
  const write = db.prepare("UPDATE items SET url = ?, podcast = json_set(podcast, '$.audioUrl', ?) WHERE id = ?");
  write.run(opaque, opaque, a);
  write.run(wrapped, wrapped, b);
  db.prepare('UPDATE items SET image_url = ? WHERE id = ?').run('https://pdst.fm/cover.jpg', a);
  const seq = db.prepare('SELECT seq FROM items WHERE id = ?');
  const before = Number(seq.get(b).seq), untouched = Number(seq.get(item('c').id).seq);
  db.close();

  // Build a genuine schema-37 database from the schema-31 fixture + steps 32..37 and copy overlapping rows so future
  // schema migrations never break this test.
  const currentPath = join(dir, 'fn-internet.sqlite');
  const v37Path = join(dir, 'fn-internet.v37.sqlite');
  const old = new DatabaseSync(v37Path);
  try {
    old.exec(readFileSync(new URL('./fixtures/schema-31.sql', import.meta.url), 'utf8'));
    old.exec('INSERT INTO library_changes(id, seq, horizon) VALUES (1, 0, 0)');
    for (let v = 32; v <= 37; v += 1) STEPS[v](old);
    old.exec('PRAGMA user_version = 37; PRAGMA foreign_keys = OFF;');
    old.prepare('ATTACH DATABASE ? AS src').run(currentPath);
    for (const table of ['sources', 'items', 'podcast_episodes', 'library_settings']) {
      const dstCols = new Set(old.prepare(`PRAGMA main.table_info("${table}")`).all().map(c => String(c.name)));
      const cols = old.prepare(`PRAGMA src.table_info("${table}")`).all().map(c => String(c.name)).filter(name => dstCols.has(name));
      const quoted = cols.map(c => `"${c}"`).join(', ');
      old.exec(`INSERT INTO main."${table}"(${quoted}) SELECT ${quoted} FROM src."${table}"`);
    }
    old.exec('UPDATE main.items SET seq = (SELECT s.seq FROM src.items s WHERE s.id = main.items.id)');
    old.exec('UPDATE main.library_changes SET seq = (SELECT seq FROM src.library_changes WHERE id = 1), horizon = (SELECT horizon FROM src.library_changes WHERE id = 1) WHERE id = 1');
    old.exec('DETACH DATABASE src');
  } finally { old.close(); }
  for (const suffix of ['', '-wal', '-shm']) rmSync(currentPath + suffix, { force: true });
  renameSync(v37Path, currentPath);

  const newer = new InternetService(dir, [connector]);
  try {
    const player = newer.podcasts;
    assert.equal(newer.store.upgradedFrom.version, 37);
    const saved = newer.itemRead(a);
    // A tracker's address in a form the list doesn't know is kept as it was, so the upgrade loses nothing.
    assert.equal(saved.url, opaque);
    assert.equal(saved.saved && saved.read, true);
    assert.equal(saved.podcast.audioUrl, opaque);
    assert.equal(saved.imageUrl, 'https://pdst.fm/cover.jpg');
    assert.equal(player.read(a).available, false, 'but nothing plays or downloads from it');
    assert.equal(player.play(a, null).from, 'library');
    assert.equal(player.read(a).position, 12);
    assert.equal(newer.itemRead(b).externalId, 'b');
    assert.equal(newer.itemRead(b).url, direct);
    assert.equal(player.play(b, null).url, direct);
    assert.equal(player.requestPreview(b, 'download').audioHost, 'cdn.testsite.org');
    const updated = new DatabaseSync(join(dir, 'fn-internet.sqlite'), { readOnly: true });
    try {
      const seq = updated.prepare('SELECT seq FROM items WHERE id = ?');
      assert.ok(Number(seq.get(b).seq) > before);
      assert.equal(Number(seq.get(item('c').id).seq), untouched);
    } finally { updated.close(); }
    player.fetcher = fetcher;
    useLocalTranscription(player);
    player.queue(b, 'transcript');
    await player.start();
    assert.equal(player.read(b).transcript.origin, 'local');
    assert.deepEqual(requests.slice(1), [direct]);
  } finally { newer.close(); }
});

test('new libraries prefer local transcripts after setup and honor explicit library and show choices', async t => {
  const { service, item, download, sources, requests, dir, connector, close } = await library(t);
  const player = service.podcasts, show = sources[0].id;
  player.tools = {};
  assert.equal(player.defaults().transcripts, 'prefer-local');
  player.setLibrary({ defaults: { latest: 2 } });
  assert.equal(player.settings(show).transcripts, 'prefer-local');
  assert.equal((await download('a')).transcript, null);
  const id = item('a').id;
  assert.equal(player.read(id).transcriptSource, 'publisher');
  player.queue(id, 'transcript');
  await player.start();
  assert.equal(player.read(id).transcript.origin, 'publisher');

  useLocalTranscription(player);
  assert.equal(player.read(id).transcript.origin, 'publisher', 'setting up a model does not backfill');
  assert.equal(player.requestPreview(id, 'transcript').publisherTranscript, false);
  const requestCount = requests.length;
  const next = await download('b');
  assert.equal(next.transcript.origin, 'local');
  assert.equal(next.transcript.audioMatch, 'current');
  assert.deepEqual(requests.slice(requestCount), ['https://audio.testsite.org/b.mp3']);

  player.configure(sources[1].id, { transcripts: 'publisher' });
  assert.equal((await download('c')).transcript.origin, 'publisher');
  player.setLibrary({ defaults: { transcripts: 'manual' } });
  await close();
  const reopened = new InternetService(dir, [connector]);
  try {
    useLocalTranscription(reopened.podcasts);
    assert.equal(reopened.podcasts.settings(show).transcripts, 'manual');
    assert.equal(reopened.podcasts.settings(sources[1].id).transcripts, 'publisher');
    assert.equal(reopened.podcasts.read(id).transcriptSource, 'publisher');
  } finally { reopened.close(); }
});

test('a queued prefer-local request cannot switch destinations when model availability changes at the same path', async t => {
  const { service, item, root, feeds, sources, requests } = await library(t);
  const player = service.podcasts, id = item('a').id;
  const model = join(root, 'fixture-model.bin');
  player.tools = { ffmpeg: process.execPath, whisper: process.execPath, model };
  const publisher = player.requestPreview(id, 'transcript');
  assert.equal(publisher.publisherTranscript, true);
  writeFileSync(model, 'Synthetic model');
  assert.equal(player.requestPreview(id, 'transcript').publisherTranscript, false);
  assert.throws(() => player.queue(id, 'transcript', false, publisher.token), /changed/);

  const textOnly = episode('letter');
  delete textOnly.podcast.audioUrl;
  feeds.One.push(textOnly);
  await service.sync(sources[0].id);
  const letter = service.itemList({ sourceId: sources[0].id }).items.find(row => row.externalId === 'letter');
  assert.equal(player.requestPreview(letter.id, 'transcript').publisherTranscript, true);

  player.queue(id, 'transcript');
  rmSync(model);
  await player.start();
  assert.match(player.read(id).jobs.find(job => job.kind === 'transcript').error, /changed after approval/);
  assert.deepEqual(requests, [], 'the worker did not fetch audio or publisher text');
  player.queue(id, 'transcript');
  await player.start();
  assert.equal(player.read(id).transcript.origin, 'publisher');
  assert.deepEqual(requests, ['https://audio.testsite.org/a.vtt']);
});

test('a transcript waiting after a download stays bound to local transcription', async t => {
  const { service, item, clock, download, requests } = await library(t);
  const player = service.podcasts;
  useLocalTranscription(player);
  player.queue(item('a').id, 'transcript');
  const busy = service.store.podcasts.claim('busy-transcript', clock.now, false, 'transcript');
  assert.equal(busy.itemId, item('a').id);

  const downloaded = await download('b');
  assert.equal(downloaded.downloaded, true);
  assert.equal(downloaded.jobs.find(job => job.kind === 'transcript').state, 'queued');
  player.tools = {};
  service.store.podcasts.finish('busy-transcript', null);
  await player.start();
  const episode = player.read(item('b').id);
  assert.equal(episode.transcript, null);
  assert.match(episode.jobs.find(job => job.kind === 'transcript').error, /changed after approval/);
  assert.deepEqual(requests, ['https://audio.testsite.org/b.mp3']);
});

test('local-only uses the exact download and can replace a transcript after a new ad insertion', async t => {
  const { service, item, sources, requests, download } = await library(t);
  const player = service.podcasts, show = sources[0].id, id = item('a').id;
  useLocalTranscription(player);
  player.configure(show, { transcripts: 'local' });
  assert.equal((await download('a')).transcript.origin, 'publisher');
  assert.equal(player.read(id).transcript.audioMatch, 'unknown');
  player.configure(show, { transcripts: 'local-only' });
  const baseline = requests.length;
  const cursor = service.changes().cursor;
  assert.equal(player.requestPreview(id, 'transcript').publisherTranscript, false);
  assert.equal((await download('a')).transcript.audioMatch, 'current');
  assert.equal(player.read(id).transcript.origin, 'local');
  assert.deepEqual(service.changes({ since: cursor }).episodes.map(row => row.itemId), [id]);
  assert.equal(requests.length, baseline, 'neither audio nor publisher text was fetched');
  const approved = player.requestPreview(id, 'transcript').token;
  assert.equal(player.removeDownload(id).transcript.audioMatch, 'different');
  player.configure(show, { transcripts: 'manual' });
  assert.equal((await download('a')).transcript.audioMatch, 'different');
  player.configure(show, { transcripts: 'local-only' });
  assert.throws(() => player.queue(id, 'transcript', false, approved), /changed/);
  assert.equal((await download('a')).transcript.audioMatch, 'current');
  assert.equal(requests.length, baseline + 1);
  const read = player.read(id);
  assert.doesNotMatch(JSON.stringify(read), /\.media|audio_file|local_file/);
  service.store.podcasts.setTranscript(id, { origin: 'local', createdAt: read.transcript.createdAt, segments: read.transcript.segments });
  assert.equal(player.read(id).transcript.audioMatch, 'unknown', 'legacy transcripts are never guessed to match');
});

test('local batches respect show boundaries, removals, pending work and replacement files without fetching', async t => {
  const { service, sources, item, download, requests } = await library(t);
  const player = service.podcasts, show = sources[0].id, id = item('a').id;
  useLocalTranscription(player);
  player.setLibrary({ defaults: { transcripts: 'manual' } });
  await download('a'); await download('b'); await download('c');
  const before = requests.length;
  await player.removeTranscript(item('b').id, async () => {});
  assert.equal(player.status(show).storage.readyToTranscribe, 1);
  assert.deepEqual(player.transcribeDownloads(show), { queued: 1 });
  assert.deepEqual(player.transcribeDownloads(show), { queued: 0 });
  player.resume(() => {}, false); // A click can run even when automatic refresh is off.
  await player.start();
  assert.equal(player.read(id).transcript.audioMatch, 'current');
  assert.equal(player.read(item('b').id).transcript, null);
  assert.equal(player.read(item('c').id).transcript, null);
  assert.equal(requests.length, before);
  assert.equal(player.transcribeDownloads(sources[1].id).queued, 1);
  player.removeDownload(item('c').id);
  await player.start();
  assert.equal(player.read(item('c').id).transcript, null);
  assert.equal(requests.length, before, 'a vanished batch input is never fetched from its publisher');
});

test('local results use the actual input when audio is temporary or changes during recognition', async t => {
  const { service, sources, item, download } = await library(t);
  const player = service.podcasts, id = item('a').id;
  useLocalTranscription(player);
  player.configure(sources[0].id, { transcripts: 'local-only' });
  player.queue(id, 'transcript'); await player.start();
  assert.equal(player.read(id).downloaded, false);
  assert.equal(player.read(id).transcript.audioMatch, 'different');
  player.configure(sources[0].id, { transcripts: 'manual' });
  await download('a');
  player.configure(sources[0].id, { transcripts: 'local-only' });
  const old = player.read(id).transcript;
  player.transcriber = async () => {
    player.removeDownload(id);
    return [{ start: 0, end: 2, text: 'Result from replaced audio.' }];
  };
  player.queue(id, 'transcript'); await player.start();
  assert.deepEqual(player.read(id).transcript, old);
});

test('only a host Settings click can install a catalog model, including a repeated request', async t => {
  const { service, sources } = await library(t);
  const { createAgent } = await import('../dist/index.js');
  const { otherDevice } = await import('./fixtures/other-device.mjs');
  const token = 'test-transcript-tools', host = 'podcast.test.ts.net';
  const server = createWebServer(service, { agent: { token, service: createAgent(service).agent }, tailscaleOrigin: 'https://' + host });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', ...headers } });
  const remote = { host, 'x-forwarded-for': '100.64.0.2', ...await otherDevice(service) };
  const url = '/podcast-tools/models/download', here = { 'X-Fn-Internet-Agent': token }, keyed = { 'Idempotency-Key': 'model-setup' };
  assert.equal((await post(url, { id: 'base' })).status, 403);
  assert.equal((await post(url, { id: 'base' }, remote)).status, 403);
  assert.equal((await post(`/podcasts/sources/${sources[0].id}/transcribe-downloads`, {}, remote)).status, 403);
  assert.equal((await post(url, { id: '../private' }, here)).status, 400);
  assert.equal((await post(url, { id: 'base', path: '/tmp/file' }, here)).status, 400);
  let calls = 0;
  service.podcasts.modelDownloads.download = async id => { assert.equal(id, 'base'); calls++; };
  const result = await post(url, { id: 'base' }, { ...here, ...keyed });
  assert.equal(result.status, 200); assert.deepEqual(await result.json(), { id: 'base' });
  assert.equal((await post(url, { id: 'base' }, keyed)).status, 403);
  assert.equal((await post(url, { id: 'base' }, { ...here, ...keyed })).status, 200);
  assert.equal(calls, 1);
});

test('a local batch fits only the free slots and a request for one episode runs first', async t => {
  const { service, sources, feeds, download, item } = await library(t);
  const player = service.podcasts;
  player.setLibrary({ defaults: { transcripts: 'manual' } });
  useLocalTranscription(player);
  await download('a'); await download('b');
  feeds.Two = Array.from({ length: 99 }, (_, i) => episode('extra-' + i));
  await service.sync(sources[1].id);
  const extras = service.itemList({ sourceId: sources[1].id, limit: 100 }).items.filter(row => row.externalId.startsWith('extra-'));
  assert.equal(extras.length, 99);
  for (const row of extras) service.store.podcasts.enqueue(row.id, 'transcript', false);
  assert.equal(player.status(sources[0].id).storage.readyToTranscribe, 1);
  assert.equal(player.transcribeDownloads(sources[0].id).queued, 1);
  assert.equal(player.transcribeDownloads(sources[0].id).queued, 0);
  const next = service.store.podcasts.claim('batch-priority', Date.now(), false, 'transcript');
  assert.equal(next.automatic, false);
  assert.notEqual(next.itemId, item('a').id);
});

test('a missing model reports a transcript error and preserves the successful download', async t => {
  const { service, download, sources } = await library(t);
  service.podcasts.tools = { model: '/missing-whisper-model' };
  service.podcasts.configure(sources[0].id, { transcripts: 'local-only' });
  const state = await download('a');
  assert.equal(state.downloaded, true);
  assert.equal(state.jobs.find(job => job.kind === 'download').state, 'complete');
  assert.match(state.jobs.find(job => job.kind === 'transcript').error, /Set up local transcription/);
});

test('playback inherits each default, survives restart, and keeps cleanup approvals independent', async t => {
  const { service, sources: [one, two], item, dir, connector, close, download } = await library(t);
  const podcasts = service.podcasts;
  await download('a');
  const removal = podcasts.preview(one.id, undefined, true).token;
  const set = (id, settings) => podcasts.setPlayback(id, { settings });
  assert.deepEqual(podcasts.playback(null).settings, PLAYBACK_DEFAULTS);
  set(one.id, { speed: 1.5, introSeconds: 12 });
  const cursor = service.changes().cursor;
  set(null, { speed: 1.25, voiceBoost: true });
  assert.deepEqual(new Set(service.changes({ since: cursor }).sources.map(row => row.id)), new Set([one.id, two.id]));
  const prefs = podcasts.read(item('a').id).playback;
  assert.deepEqual(prefs.settings, { ...PLAYBACK_DEFAULTS, speed: 1.5, voiceBoost: true, introSeconds: 12 });
  assert.deepEqual(podcasts.playback(two.id).overrides, {});
  assert.equal(podcasts.playback(two.id).settings.speed, 1.25);
  assert.equal(podcasts.preview(one.id, undefined, true).token, removal);
  for (const invalid of [{}, { speed: 3.1 }, { introSeconds: -1 }, { outroSeconds: 1.3 }, { voiceBoost: 1 }, { executable: '/some/path' }]) {
    assert.throws(() => set(one.id, invalid));
  }
  await close();
  const again = new InternetService(dir, [connector]);
  try {
    assert.deepEqual(again.podcasts.playback(one.id).overrides, { speed: 1.5, introSeconds: 12 });
    assert.deepEqual(again.podcasts.setPlayback(one.id, { settings: null }).settings, { ...PLAYBACK_DEFAULTS, speed: 1.25, voiceBoost: true });
    assert.deepEqual(again.podcasts.setPlayback(null, { settings: null }).settings, PLAYBACK_DEFAULTS);
  } finally { again.close(); await again.podcasts.settled(); }
});

test('shows can override sponsor skipping in either direction and restore just that default', async t => {
  const { service, sources: [one, two], item, dir, connector, close } = await library(t);
  // Playback settings stored before sponsor skipping existed.
  service.store.settingSet('podcast.playback.defaults', { speed: 1.25 });
  const set = (id, settings) => service.podcasts.setPlayback(id, { settings });
  assert.equal(service.podcasts.playback(one.id).settings.skipSponsors, false);
  const cursor = service.changes().cursor;
  set(one.id, { skipSponsors: false, speed: 1.5 });
  set(null, { skipSponsors: true });
  assert.deepEqual(new Set(service.changes({ since: cursor }).sources.map(row => row.id)), new Set([one.id, two.id]));
  assert.equal(service.podcasts.read(item('a').id).playback.settings.skipSponsors, false);
  assert.equal(service.podcasts.playback(two.id).settings.skipSponsors, true);
  assert.deepEqual(set(two.id, { skipSponsors: true }).overrides, { skipSponsors: true });
  assert.equal(set(null, { skipSponsors: null }).settings.skipSponsors, false);
  assert.equal(service.podcasts.playback(null).settings.speed, 1.25);
  assert.equal(service.podcasts.playback(two.id).settings.skipSponsors, true);
  assert.throws(() => set(one.id, { skipSponsors: 'false' }));
  set(null, { skipSponsors: true });
  await close();
  const again = new InternetService(dir, [connector]);
  try {
    assert.equal(again.podcasts.playback(null).settings.skipSponsors, true);
    assert.deepEqual(again.podcasts.playback(one.id).overrides, { speed: 1.5, skipSponsors: false });
    const inherited = again.podcasts.setPlayback(one.id, { settings: { skipSponsors: null } });
    assert.deepEqual(inherited.overrides, { speed: 1.5 });
    assert.equal(inherited.settings.skipSponsors, true);
  } finally { again.close(); await again.podcasts.settled(); }
});

test('existing and new downloads get file-bound silence maps, including replacement while a scan is running', async t => {
  const { service, sources: [show], download, item, requests } = await library(t);
  const podcasts = service.podcasts;
  podcasts.tools = { ffmpeg: process.execPath };
  const id = item('a').id;
  await download('a');
  assert.equal(podcasts.read(id).playback.silenceState, 'off');
  const calls = [];
  const hold = Promise.withResolvers();
  const started = Promise.withResolvers();
  podcasts.silenceDetector = async (file, program, signal) => {
    calls.push(file);
    if (calls.length === 1) { started.resolve(); await hold.promise; }
    signal.throwIfAborted();
    return [{ start: calls.length, end: calls.length + 3 }];
  };
  podcasts.setPlayback(show.id, { settings: { shortenSilences: true } });
  await started.promise;
  assert.equal(podcasts.read(id).playback.silenceState, 'pending');
  const previousRequests = requests.length;
  podcasts.removeDownload(id);
  hold.resolve();
  await podcasts.settled();
  assert.equal(podcasts.read(id).playback.silenceState, 'off');
  assert.equal(requests.length, previousRequests, 'changing playback never fetches audio');
  await download('a');
  const detail = podcasts.read(id).playback;
  assert.equal(detail.silenceState, 'ready');
  assert.deepEqual(detail.silences, [{ start: 2, end: 5 }]);
  assert.notEqual(calls[0], calls[1]);
  const cursor = service.changes().cursor;
  podcasts.setPlayback(show.id, { settings: { shortenSilences: false } });
  assert.deepEqual(podcasts.read(id).playback.silences, []);
  podcasts.setPlayback(show.id, { settings: { shortenSilences: true } });
  await podcasts.settled();
  assert.deepEqual(podcasts.read(id).playback.silences, detail.silences);
  assert.equal(calls.length, 2, 'the same download reuses the completed scan');
  assert.ok(service.changes({ since: cursor }).sources.some(row => row.id === show.id));
});

test('silence detection waits for FFmpeg and stale scan leases cannot publish a result', async t => {
  const { service, sources: [show], download, item } = await library(t);
  const podcasts = service.podcasts, store = service.store.podcasts, id = item('a').id;
  podcasts.tools = { ffmpeg: '/missing/fn-internet-ffmpeg' };
  podcasts.setPlayback(show.id, { settings: { shortenSilences: true } });
  await download('a');
  assert.equal(podcasts.read(id).playback.silenceState, 'unavailable');
  await download('b');
  const first = store.claimSilences('old', 0, 20);
  assert.ok(first);
  assert.equal(store.claimSilences('competing', 1, 20), null);
  assert.equal(store.claimSilences('new', 20, 40), first);
  store.finishSilences('old', [{ start: 0, end: 1000 }]);
  assert.equal(store.ownsSilences('new'), true);
  store.releaseSilences('new');
  const cursor = service.changes().cursor;
  podcasts.tools = { ffmpeg: process.execPath };
  podcasts.silenceDetector = async () => { throw new Error('synthetic decode failure'); };
  await podcasts.start();
  assert.equal(podcasts.read(id).playback.silenceState, 'failed');
  assert.equal(podcasts.read(id).downloaded, true);
  assert.ok(service.changes({ since: cursor }).episodes.some(row => row.itemId === id));
});

test('playback keeps the original timeline and honors deliberate seeks even inside an intro, outro, or pause', () => {
  const prefs = { ...PLAYBACK_DEFAULTS, introSeconds: 10, outroSeconds: 8, shortenSilences: true };
  const spans = [{ start: 14, end: 20 }, { start: 50, end: 55 }, { start: 70, end: null }];
  assert.equal(playbackStart(0, 80, prefs, false), 10);
  assert.equal(playbackStart(12, 80, prefs, false), 12);
  assert.equal(playbackStart(4, 80, prefs, true), 4);
  assert.equal(playbackStart(0, 17, prefs, false), 0);
  assert.equal(playbackSkip(15, 80, prefs, spans, null), 19.85);
  assert.equal(playbackSkip(15, 80, prefs, spans, 15), null);
  assert.equal(playbackSkip(50.5, 80, prefs, spans, 15), 54.85);
  assert.equal(playbackSkip(74, 80, prefs, spans, 74), null);
  assert.equal(playbackSkip(74, 80, prefs, spans, null), 80);
  assert.equal(playbackSkip(12, 17, prefs, [], null), null);
  assert.equal(playbackSkip(72, 80, { ...prefs, outroSeconds: 0 }, spans, null), 79.85);
  assert.deepEqual(silenceSpans('lavfi.silence_start=2\nlavfi.silence_end=5.5\ncomment=lavfi.silence_start=6\nlavfi.silence_start=10'), [{ start: 2, end: 5.5 }, { start: 10, end: null }]);
});

test('automatic skipping follows embedded sponsor chapters and reviewed markers on the original timeline, leaving feed chapters manual', () => {
  const breaks = [
    { source: 'chapter', start: 0, end: 3 }, { source: 'reviewed', start: 3, end: 5 },
    { source: 'transcript', start: 5, end: 10 }, { source: 'reviewed', start: 20, end: 25 },
    { source: 'chapter', start: 26, end: 40 },
  ];
  const on = { ...PLAYBACK_DEFAULTS, skipSponsors: true };
  const skipAt = (time, chosen = null, chapterSource = 'embedded') => playbackSkip(time, 35, on, [], chosen, breaks, chapterSource);
  assert.equal(playbackStart(0, 35, PLAYBACK_DEFAULTS, false, breaks, 'embedded'), 0);
  assert.equal(playbackSkip(20.3, 35, PLAYBACK_DEFAULTS, [], null, breaks, 'embedded'), null);
  assert.equal(playbackStart(0, 35, on, false, breaks, 'embedded'), 5);
  assert.equal(playbackStart(21.2, 35, on, false, breaks, 'embedded'), 25);
  assert.equal(playbackStart(21.2, 35, on, true, breaks, 'embedded'), 21.2);
  assert.equal(skipAt(2.4), 5);
  assert.equal(skipAt(2.4, 2), null);
  assert.equal(skipAt(3, 2), 5);
  assert.equal(skipAt(5.4), null);
  assert.equal(skipAt(19.99), null);
  assert.equal(skipAt(20.01), 25);
  assert.equal(skipAt(21.4, 21.2), null);
  assert.equal(skipAt(25), null);
  assert.equal(skipAt(26, 21.2), 35);
  assert.equal(skipAt(35), null);

  // Feed chapters can drift when ads are inserted at download, so they stay manual while reviewed markers still skip.
  for (const source of ['publisher', null]) {
    assert.equal(playbackStart(0, 35, on, false, breaks, source), 0);
    assert.equal(playbackStart(21.2, 35, on, false, breaks, source), 25);
    assert.equal(skipAt(2.4, null, source), null);
    assert.equal(skipAt(3, null, source), 5);
    assert.equal(skipAt(20.01, null, source), 25);
    assert.equal(skipAt(26, null, source), null);
  }
});

test('embedded chapter metadata is bounded, ordered and preserves explicit ends', () => {
  const row = (at, until, title) => ({ start_time: at, end_time: until, tags: { title } });
  const result = parseFileChapters(JSON.stringify({ format: { duration: '20.000000' }, chapters: [
    row('12', '20', 'Discussion'), row('2', '5', 'Sponsor: Example'), row('2', '9', 'Duplicate'), row('-1', '4', 'Bad'),
    row('NaN', '12', 'Bad'), row('9', '8', 'A'.repeat(350))] }));
  assert.equal(result.duration, 20);
  assert.deepEqual(result.chapters.map(ch => [ch.startTime, ch.endTime]), [[2, 5], [9, undefined], [12, 20]]);
  assert.equal(result.chapters[1].title.length, 300);
  assert.deepEqual(podcastAdBreaks(result.chapters, [], 20), [{ start: 2, end: 5, source: 'chapter' }]);
  assert.deepEqual(parseFileChapters(JSON.stringify({ chapters: [{ start_time: 8, tags: { TITLE: 'Closing' } }, { start_time: 4 }] })).chapters,
    [{ startTime: 4, title: 'Chapter 1' }, { startTime: 8, title: 'Closing' }]);
  assert.deepEqual(publisherChapters([null, { startTime: 1, title: 'Introduction', endTime: 'bad' }, { startTime: 5 }]),
    [{ startTime: 1, title: 'Introduction' }, { startTime: 5, title: 'Chapter 2' }]);
  assert.deepEqual(parseFileChapters('{}'), { duration: null, chapters: [] });
  assert.throws(() => parseFileChapters('invalid'));
  assert.equal(parseFileChapters(JSON.stringify({ chapters: Array.from({ length: 1100 }, (_, i) => row(i, i + 1, 'Chapter')) })).chapters.length, 1000);
});

test('transcript ad offers use timed cues, return to editorial audio and cap uncertain ranges', () => {
  const cue = (start, end, text) => ({ start, end, text });
  const cues = [cue(0, 10, 'Our topic is how advertising works.'), cue(10, 12, 'This show is brought to you by Example.'),
    cue(12, 14, 'They make telescopes.'), cue(14, 16, 'Use code STARS for a discount.'), cue(16, 18, 'Details on their site.'),
    cue(18, 20, 'And now, back to our conversation.'), cue(40, 42, 'Use code ORBIT at checkout.'), cue(42, 48, 'An unrelated story.'),
    cue(null, null, 'A word from our sponsor.'), cue(70, 72, 'This show is not sponsored by Example.'), cue(74, 80, 'We use code written in Rust. What does a promo code mean?')];
  const inferred = [{ start: 10, end: 18, source: 'transcript' }, { start: 40, end: 42, source: 'transcript' }];
  assert.deepEqual(podcastAdBreaks([], cues, 90), inferred);
  assert.deepEqual(podcastAdBreaks([], [cue(7, null, 'Use code LYRA.'), cue(9, 12, 'Now back to the show.')], 60), [{ start: 7, end: 9, source: 'transcript' }]);
  assert.deepEqual(podcastAdBreaks([{ startTime: 10, title: 'Ad break' }, { startTime: 19, title: 'Advertising history' }, { startTime: 50, title: 'Adventure' }], cues, 90),
    [{ start: 10, end: 19, source: 'chapter' }, inferred[1]]);
  assert.deepEqual(podcastAdBreaks([{ startTime: 61, title: 'Sponsor: Example' }], [], 90), [{ start: 61, end: 90, source: 'chapter' }]);
  assert.deepEqual(podcastAdBreaks([{ startTime: 61, title: 'Sponsor: Example' }], [], 0), []);
  // Editorial chapters that only start like a sponsor's are left alone.
  const titled = title => podcastAdBreaks([{ startTime: 0, title: 'Start' }, { startTime: 10, title }, { startTime: 40, title: 'After' }], [], 600).length;
  for (const title of ['AD 1066: The Norman Conquest', 'Commercial: real estate law', 'Sponsorship: how creators get paid', 'Ads / marketing teardown', 'Ad 2024 review', 'Adventure']) {
    assert.equal(titled(title), 0, title);
  }
  for (const title of ['Ad', 'Ads', 'AD BREAK', 'Ad #2', 'Ad break 3', 'Ad break A', 'Sponsor break A', 'Sponsor break B', 'Sponsor break 2', 'Advertisement', 'Commercial break', 'Sponsor', 'Sponsor: Example', 'Our sponsors - Example', 'Sponsored by Example', '[Ad] Example', 'A word from our sponsors']) {
    assert.equal(titled(title), 1, title);
  }
  // Host-read "presented by" sponsor reads match when framed as a show/sponsor read, without catching editorial speech.
  assert.deepEqual(
    podcastAdBreaks([], [
      cue(26, 51, 'Welcome back to Example Show, presented by Loft 18. Check them out at loft18.com.'),
      cue(80, 95, 'The evidence presented by the defense was clear.'),
    ], 600),
    [{ start: 26, end: 51, source: 'transcript' }],
  );
  // A sponsor chapter longer than five minutes, or one that would run to the end, isn't a break.
  assert.deepEqual(podcastAdBreaks([{ startTime: 60, title: 'Sponsor: Acme' }, { startTime: 3000, title: 'Outro' }], [], 3600), []);
  assert.deepEqual(podcastAdBreaks([{ startTime: 60, title: 'Ads' }], [], 3600), []);
  assert.deepEqual(podcastAdBreaks([{ startTime: 3400, title: 'Ads' }], [], 3600), [{ start: 3400, end: 3600, source: 'chapter' }]);
  assert.deepEqual(podcastAdBreaks([], [cue(0, 60, 'Promo code MOON')], 120), []);
  assert.deepEqual(podcastAdBreaks([], [cue(0, 301, 'Promo code MOON')], 2400), []);
  assert.deepEqual(podcastAdBreaks([], [cue(1, 16, 'Promo code ALPHA'), cue(50, 65, 'Promo code BRAVO')], 100), [{ start: 1, end: 16, source: 'transcript' }]);
});

test('publisher chapters take precedence and only a transcript of the current file offers ad skips', async t => {
  const { service, item, download, feeds, sources } = await library(t);
  const player = service.podcasts, store = service.store.podcasts, id = item('a').id;
  player.tools = { ffprobe: process.execPath };
  player.chapterProbe = async () => ({ duration: 120, chapters: [{ startTime: 0, title: 'Start' }, { startTime: 10, endTime: 20, title: 'Sponsor: Example' }] });
  const detail = await download('a');
  assert.equal(detail.chapterSource, 'embedded');
  assert.equal(detail.chapterScanPending, false);
  const transcript = { origin: 'local', createdAt: new Date().toISOString(), segments: [{ start: 50, end: 55, text: 'Use promo code EXAMPLE.' }] };
  const file = store.state(id).file;
  store.setTranscript(id, { ...transcript, origin: 'publisher' });
  const chapter = { start: 10, end: 20, source: 'chapter' }, inferred = { start: 50, end: 55, source: 'transcript' };
  assert.deepEqual(player.read(id).adBreaks, [chapter]);
  store.setTranscript(id, transcript, file);
  assert.deepEqual(player.read(id).adBreaks, [chapter, inferred]);
  const url = 'https://publisher.testsite.org/chapters.json';
  feeds.One[0].podcast.chaptersUrl = url;
  await service.sync(sources[0].id);
  const cursor = service.changes().cursor;
  store.setChapters(id, [{ startTime: 0, title: 'From the feed' }], url);
  assert.equal(player.read(id).chapterSource, 'publisher');
  assert.deepEqual(player.read(id).adBreaks, [inferred]);
  assert.ok(service.changes({ since: cursor }).episodes.some(row => row.itemId === id));
  delete feeds.One[0].podcast.chaptersUrl;
  await service.sync(sources[0].id);
  assert.equal(player.read(id).chapterSource, 'embedded');
  player.removeDownload(id);
  assert.equal(player.read(id).chapterSource, null);
  assert.deepEqual(player.read(id).adBreaks, []);
  const replacement = await download('a');
  assert.notEqual(replacement.audioRevision, detail.audioRevision);
  assert.throws(() => player.audio(id, undefined, detail.audioRevision), /download has changed/);
  assert.equal(replacement.transcript.audioMatch, 'different');
  assert.deepEqual(replacement.adBreaks, [chapter]);
});

test('a command waiting for one episode does not wait for scans of the whole library', async t => {
  const { service, download, item } = await library(t);
  const player = service.podcasts;
  await download('a');
  let probes = 0;
  player.chapterProbe = async () => { probes++; return { duration: 1, chapters: [] }; };
  player.tools = { ffprobe: process.execPath };
  player.scans = false;
  assert.equal((await download('b')).downloaded, true);
  assert.equal(probes, 0, 'neither download was looked through here');
  player.scans = true;
  await player.start(); await player.settled();
  assert.equal(probes, 2, 'the app or a scheduled refresh does it');
  assert.equal(player.read(item('a').id).chapterScanPending, false);
});

test('a chapter probe that fails is tried again after a day or a new program, a few times at most', async t => {
  const { service, download, item, clock } = await library(t);
  const player = service.podcasts, store = service.store.podcasts, id = item('a').id;
  await download('a');
  const file = store.state(id).file;
  let probes = 0, fails = true;
  player.chapterProbe = async () => { probes++; if (fails) throw new Error('deadline'); return { duration: 100, chapters: [{ startTime: 0, title: 'Found' }] }; };
  player.tools = { ffprobe: process.execPath };
  const scan = async () => { await player.start(); await player.settled(); };
  await scan();
  assert.equal(probes, 1);
  assert.equal(store.fileChapters(id, file).failed.tries, 1);
  assert.equal(player.read(id).chapterScanPending, false, 'a failure counts as looked at');
  await scan();
  assert.equal(probes, 1, 'not again within the day');
  clock.now += DAY + 1;
  await scan(); clock.now += DAY + 1; await scan(); clock.now += DAY + 1; await scan();
  assert.equal(probes, 3, 'three tries in all');
  // Choosing another program in Settings starts over.
  player.tools = { ffprobe: process.platform === 'win32' ? (process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe') : '/usr/bin/true' };
  fails = false;
  await scan();
  assert.equal(probes, 4);
  assert.deepEqual(store.fileChapters(id, file), { duration: 100, chapters: [{ startTime: 0, title: 'Found' }] });
});

test('existing downloads are inspected when ffprobe is available and stale probes cannot publish on a replacement', async t => {
  const { service, download, item } = await library(t);
  const player = service.podcasts, store = service.store.podcasts, id = item('a').id;
  player.tools = { ffprobe: '/missing/fn-internet-ffprobe' };
  await download('a');
  const original = store.state(id).file;
  assert.equal(player.read(id).chapterScanPending, false);
  assert.equal(store.claimChapterFile('stale', 0, 10, 'ffprobe')?.file, original);
  assert.equal(store.claimChapterFile('competing', 1, 10, 'ffprobe'), null);
  assert.equal(store.claimChapterFile('new', 10, 20, 'ffprobe')?.file, original);
  store.finishChapterFile('stale', { duration: 100, chapters: [{ startTime: 0, title: 'Wrong' }] });
  assert.equal(store.fileChapters(id, original), null);
  store.finishChapterFile('new', null);
  const started = Promise.withResolvers(), held = Promise.withResolvers();
  player.tools = { ffprobe: process.execPath };
  player.chapterProbe = async () => { started.resolve(); await held.promise; return { duration: 100, chapters: [{ startTime: 0, title: 'Old' }] }; };
  assert.equal(player.read(id).chapterScanPending, true);
  const running = player.start();
  await started.promise;
  player.removeDownload(id);
  held.resolve(); await running;
  assert.equal(store.fileChapters(id, original), null);
  player.chapterProbe = async () => { throw new Error('Unreadable chapter tags'); };
  const next = await download('a');
  assert.equal(next.downloaded, true); assert.equal(next.chapterScanPending, false);
  assert.deepEqual(next.chapters, []);
  let retried = false;
  player.chapterProbe = async () => { retried = true; throw new Error('unexpected retry'); };
  await player.start(); assert.equal(retried, false);
});

test('quotes retain adjacent passages, the original time and a searchable note citation', async t => {
  const { service, item } = await library(t), episode = item('a');
  const segments = [{ start: 1.25, end: 3, text: 'Observing a comet.' }, { start: 3, end: null, text: 'A second observation.' },
    { start: 6, end: 8, text: 'The forecast.' }, { start: null, end: null, text: 'Untimed text.' }];
  const quote = podcastQuote(episode, segments, 0, 1, 120);
  assert.equal(quote.start, 1.25); assert.equal(quote.end, 6);
  assert.equal(quote.copy, `“Observing a comet.\nA second observation.”\n\n${episode.sourceName} · ${episode.title} · 0:01.25`);
  const note = service.noteSave(quote.note, 'person');
  assert.equal(note.body, quote.copy + `\nitem:${episode.id}@1.25`);
  assert.equal(service.noteList({ query: 'comet' }).items[0].id, note.id);
  assert.equal(podcastQuote(episode, segments, 3, 3, 120).note.body.split('\n').at(-1), `item:${episode.id}`);
  assert.equal(podcastQuote(episode, segments, 3, 2, 120), null);
  for (const t of [0, 12.5, 59.999, 3601.125]) assert.equal(parseExcerptTime(excerptTime(t)), t);
  assert.equal(parseExcerptTime('1:00:01.125'), 3601.125);
  for (const text of ['-1', '1:60', '1::01', 'abc', '0:01.0001', '604801']) assert.equal(parseExcerptTime(text), null);
});

test('clip export requires the host, the current file and a bounded range, and never changes library state', async t => {
  const { service, download, item, requests } = await library(t);
  const ep = await download('a'), id = item('a').id, token = 'synthetic-clip-host';
  const agent = new Agent(service, { runtimes: [] });
  const server = createWebServer(service, { agent: { service: agent, token }, tailscaleOrigin: 'https://studio.test.ts.net' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => closeWebServer(server));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/podcasts/episodes/${id}/clip`;
  const range = { start: 2.5, end: 4.25, revision: ep.audioRevision };
  const headers = { 'content-type': 'application/json', 'x-fn-internet': '1', 'x-fn-internet-agent': token };
  const post = (body, change = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...change }, body: JSON.stringify(body) });
  let calls = 0;
  service.podcasts.tools = { ffmpeg: process.execPath };
  service.podcasts.clipCutter = async (_path, mime, start, end, program) => {
    ++calls; assert.equal(program, process.execPath); assert.equal(mime, 'audio/mpeg');
    assert.equal(start, 2.5); assert.equal(end, 4.25);
    return { bytes: Buffer.from('synthetic audio'), mime };
  };
  assert.equal((await post(range, { 'x-fn-internet-agent': 'wrong' })).status, 403);
  assert.equal((await post(range, { host: 'studio.test.ts.net', origin: 'https://studio.test.ts.net', ...(await otherDevice(service)) })).status, 403);
  assert.equal((await post(range, { 'idempotency-key': 'clip-should-never-be-stored' })).status, 400);
  for (const bad of [{ start: -1 }, { end: 2 }, { end: 605 }, { end: '4' }, { revision: 'bad' }, { path: '/somewhere' }]) {
    assert.equal((await post({ ...range, ...bad })).status, 400);
  }
  assert.equal((await post({ ...range, revision: '0'.repeat(64) })).status, 404);
  assert.equal(calls, 0);
  const response = await post(range);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await response.text(), 'synthetic audio');
  assert.equal(calls, 1); assert.equal(requests.length, 1);
  assert.equal(service.podcasts.read(id).position, ep.position);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  service.podcasts.clipCutter = async () => { started.resolve(); await gate.promise; return { bytes: audio, mime: 'audio/mpeg' }; };
  const first = post(range); await started.promise;
  assert.equal((await post(range)).status, 409);
  service.podcasts.removeDownload(id); await download('a'); gate.resolve();
  assert.equal((await first).status, 404);
});

test('recently played returns episodes with saved progress or completion newest first over HTTP', async t => {
  const { service, item, download, clock } = await library(t);
  const a = item('a').id, b = item('b').id, c = item('c').id;
  await download('a');
  // Unplayed episode at position 0 is excluded.
  service.podcasts.progress(c, { position: 0, duration: 600, completed: false, at: new Date(clock.now - 300_000).toISOString() });
  service.podcasts.progress(a, { position: 95, duration: 600, completed: false, at: new Date(clock.now - 200_000).toISOString() });
  service.podcasts.progress(b, { position: 600, duration: 600, completed: true, at: new Date(clock.now - 100_000).toISOString() });

  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const { otherDevice } = await import('./fixtures/other-device.mjs');
  const phone = await otherDevice(service, ['library.read']);

  const read = async (path, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers });
    return { status: res.status, body: await res.json() };
  };
  const local = await read('/api/v1/podcasts/recent');
  assert.equal(local.status, 200);
  assert.deepEqual(local.body.items.map(row => ({ id: row.id, completed: row.completed, downloaded: row.downloaded, position: row.position })), [
    { id: b, completed: true, downloaded: false, position: 600 },
    { id: a, completed: false, downloaded: true, position: 95 },
  ]);
  const limited = await read('/api/v1/podcasts/recent?limit=1');
  assert.equal(limited.status, 200);
  assert.deepEqual(limited.body.items.map(row => row.id), [b]);
  const remote = await read('/api/v1/podcasts/recent', { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...phone });
  assert.equal(remote.status, 200);
  assert.equal(remote.body.items.length, 2);
  const bad = await read('/api/v1/podcasts/recent?limit=99');
  assert.equal(bad.status, 400);
});

test('setLibrary preserves queued automatic downloads on semantic no-ops, storage limit edits, and autoChapters toggles', async t => {
  const { service, sources, feeds } = await library(t);
  const show = sources[0].id;
  service.podcasts.setLibrary({ defaults: { newEpisodes: true, latest: 3 } });
  feeds.One.unshift(episode('fresh'));
  await service.sync();
  const beforeJobs = service.store.podcasts.jobs().filter(job => job.state === 'queued' && job.automatic);
  assert.equal(beforeJobs.length, 1);
  const beforeLast = service.store.settingGet(`podcast.last.${show}`);

  // Semantic no-op (same latest = 3), storage limit change, autoChapters toggle, transcript-only default change,
  // and per-show cleanup/transcript edits must not cancel queued automatic downloads.
  service.podcasts.setLibrary({ defaults: { latest: 3 } });
  service.podcasts.setLibrary({ limitMiB: 30_720 });
  service.podcasts.setLibrary({ autoChapters: true });
  service.podcasts.setLibrary({ defaults: { transcripts: 'local' } });
  service.podcasts.configure(show, { keepDays: 30 });
  assert.equal(service.store.podcasts.jobs().filter(job => job.state === 'queued' && job.automatic).length, 1);

  // Even overriding show transcripts to custom must not cancel its queued automatic download.
  service.podcasts.configure(show, { transcripts: 'publisher' });
  const afterJobs = service.store.podcasts.jobs().filter(job => job.state === 'queued' && job.automatic);
  assert.equal(afterJobs.length, 1, 'unrelated setLibrary and per-show edits must not cancel queued automatic downloads');
  assert.equal(service.store.settingGet(`podcast.last.${show}`), beforeLast);

  // Changing the show's own download schedule DOES cancel its queued automatic downloads.
  service.podcasts.configure(show, { newEpisodes: false });
  assert.equal(service.store.podcasts.jobs().filter(job => job.state === 'queued' && job.automatic).length, 0);
});

test('changing library defaults invalidates pending custom and followDefaults preview tokens', async t => {
  const { service, sources, download } = await library(t);
  const show = sources[0].id;
  await download('a');
  await download('b');
  await download('c');

  // Make the show custom first.
  service.podcasts.configure(show, { newEpisodes: false, latest: 2 });

  // 1. Positive control: valid token string succeeds when defaults do not change.
  const okPreview = service.podcasts.preview(show, { keepDays: 30 });
  assert.equal(typeof okPreview.token, 'string');
  service.podcasts.configure(show, { keepDays: 30 }, okPreview.token);

  // 2. Changing library defaults invalidates a custom show preview token.
  const staleCustom = service.podcasts.preview(show, { latest: 1, keepDays: 1, maxMiB: 100 });
  service.podcasts.setLibrary({ defaults: { latest: 5, newEpisodes: true } });
  assert.throws(
    () => service.podcasts.configure(show, { latest: 1, keepDays: 1, maxMiB: 100 }, staleCustom.token),
    /Downloads or podcast defaults changed/i,
  );

  // 3. Explicit followDefaults: true returns bound defaults with preview token and refuses obsolete default snapshots (H-05).
  const followPreview = service.podcasts.preview(show, {}, false, true);
  assert.deepEqual(followPreview.defaults, service.podcasts.library().defaults);
  service.podcasts.setLibrary({ defaults: { latest: 5, newEpisodes: false } });
  assert.throws(
    () => service.podcasts.configure(show, {}, followPreview.token, true),
    /Downloads or podcast defaults changed/i,
  );
  const freshFollow = service.podcasts.preview(show, {}, false, true);
  assert.equal(freshFollow.defaults.newEpisodes, false);
  const updated = service.podcasts.configure(show, {}, freshFollow.token, true);
  assert.equal(updated.followsDefaults, true);
  assert.equal(updated.settings.newEpisodes, false);

  // 4. HTTP PUT /api/v1/podcasts/sources/:id enforces required settings and required token when followDefaults is true (L-04).
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const put = async body => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/podcasts/sources/${encodeURIComponent(show)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-fn-internet': '1' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  service.podcasts.configure(show, { newEpisodes: true, latest: 2 });
  const httpPreview = service.podcasts.preview(show, {}, false, true);
  assert.equal((await put({ settings: {}, followDefaults: true })).status, 400, 'followDefaults without token must be rejected');
  assert.equal((await put({ settings: {}, followDefaults: true, token: '' })).status, 400, 'followDefaults with empty token must be rejected');
  assert.equal((await put({ followDefaults: true, token: httpPreview.token })).status, 400, 'missing settings must be rejected');
  const httpOk = await put({ settings: {}, followDefaults: true, token: httpPreview.token });
  assert.equal(httpOk.status, 200);
  assert.equal(httpOk.body.followsDefaults, true);
});

test('switching transcription to manual cancels policy-generated transcripts after manual audio download while preserving explicit transcript requests (H-07)', async t => {
  const { service, sources, feeds, item } = await library(t);
  const show = sources[0].id;
  const ep = item('a');
  let publisherFetches = 0;
  const origFetcher = service.podcasts.fetcher;
  service.podcasts.fetcher = async (url, dest, opts) => {
    if (!opts.audio) publisherFetches += 1;
    return origFetcher(url, dest, opts);
  };
  feeds.One[0].podcast.transcripts = [{ url: 'https://publisher.testsite.org/a.vtt', type: 'text/vtt' }];
  await service.sync(show);
  service.podcasts.setLibrary({ defaults: { newEpisodes: false, latest: 3, transcripts: 'publisher' } });

  // 1. Explicitly request an audio download ONLY (automatic = false). Pause the worker right after audio finishes
  //    so we can inspect the policy-generated follow-up transcript job before it runs.
  const origEnqueue = service.store.podcasts.enqueue.bind(service.store.podcasts);
  let sawFollowup = false;
  service.store.podcasts.enqueue = (itemId, kind, automatic) => {
    const res = origEnqueue(itemId, kind, automatic);
    if (kind === 'transcript') {
      sawFollowup = true;
      // Switch defaults to manual before the transcript job executes.
      service.podcasts.setLibrary({ defaults: { transcripts: 'manual' } });
    }
    return res;
  };
  service.podcasts.queue(ep.id, 'download', false);
  await service.podcasts.start();
  await service.podcasts.settled();
  service.store.podcasts.enqueue = origEnqueue;
  assert.equal(sawFollowup, true, 'manual audio download under publisher policy should queue a follow-up transcript');
  assert.equal(
    service.store.podcasts.jobs().filter(j => j.kind === 'transcript' && ['queued', 'running'].includes(j.state)).length,
    0,
    'switching transcripts to manual must cancel the policy-generated follow-up transcript job',
  );
  assert.equal(publisherFetches, 0, 'worker must make 0 publisher fetches for a policy-generated transcript once switched to manual');

  // 2. Also verify a stale policy-marked follow-up transcript queued while manual is rejected by the worker without fetching.
  service.store.settingSet(`podcast.request.${ep.id}.transcript`, { token: service.podcasts.requestPreview(ep.id, 'transcript').token, policy: true });
  service.store.podcasts.enqueue(ep.id, 'transcript', false);
  await service.podcasts.start();
  await service.podcasts.settled();
  assert.equal(publisherFetches, 0, 'worker must refuse policy-generated transcript when transcripts is manual');

  // 3. A genuinely explicit transcript request while transcripts is manual MUST still fetch the publisher transcript.
  service.podcasts.queue(ep.id, 'transcript', false);
  await service.podcasts.start();
  await service.podcasts.settled();
  assert.equal(publisherFetches, 1, 'explicit manual transcript request must still run and fetch publisher transcript');

  // 4. An explicit transcript request submitted while a policy-generated transcript is queued promotes it so switching to manual does NOT cancel it (H-07).
  const ep2 = item('b');
  feeds.One[1].podcast.transcripts = [{ url: 'https://publisher.testsite.org/b.vtt', type: 'text/vtt' }];
  await service.sync(show);
  service.podcasts.setLibrary({ defaults: { newEpisodes: false, latest: 3, transcripts: 'publisher' } });
  service.store.settingSet(`podcast.request.${ep2.id}.transcript`, { token: service.podcasts.requestPreview(ep2.id, 'transcript').token, policy: true });
  service.store.podcasts.enqueue(ep2.id, 'transcript', false);
  // Explicit user request promotes the queued policy job.
  service.podcasts.queue(ep2.id, 'transcript', false);
  // Switching policy back to manual must NOT cancel the promoted explicit transcript.
  service.podcasts.setLibrary({ defaults: { transcripts: 'manual' } });
  assert.equal(
    service.store.podcasts.jobs().filter(j => j.itemId === ep2.id && j.kind === 'transcript' && j.state === 'queued').length,
    1,
    'promoted explicit transcript must survive switching transcripts to manual',
  );
  await service.podcasts.start();
  await service.podcasts.settled();
  assert.equal(publisherFetches, 2, 'promoted explicit transcript must fetch the publisher transcript');

  // 5. A RUNNING automatic transcript promoted via explicit queue(id, 'transcript', false) must survive the real 2-second worker heartbeat
  //    even after switching library defaults to manual (H-07).
  const ep3 = item('c');
  feeds.Two[0].podcast.transcripts = [{ url: 'https://publisher.testsite.org/c.vtt', type: 'text/vtt' }];
  await service.sync(sources[1].id);
  service.podcasts.setLibrary({ defaults: { newEpisodes: true, latest: 3, transcripts: 'publisher' } });
  const fetchStarted = Promise.withResolvers();
  const baseFetcher = service.podcasts.fetcher;
  service.podcasts.fetcher = async (url, dest, opts) => {
    if (!opts.audio && url.endsWith('/c.vtt')) {
      fetchStarted.resolve();
      // Wait > 2s so the worker's real 2000ms heartbeat interval fires at least once while in flight.
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2300);
        opts.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('Aborted by heartbeat')); }, { once: true });
      });
    }
    return baseFetcher(url, dest, opts);
  };
  service.store.podcasts.enqueue(ep3.id, 'transcript', true);
  const workerPromise = service.podcasts.start();
  await fetchStarted.promise;
  // Promote the running automatic job to an explicit user request and switch defaults to manual before the 2s heartbeat fires.
  service.podcasts.queue(ep3.id, 'transcript', false);
  service.podcasts.setLibrary({ defaults: { transcripts: 'manual' } });
  await workerPromise;
  await service.podcasts.settled();
  const ep3State = service.podcasts.read(ep3.id);
  assert.ok(ep3State.transcript, 'promoted running automatic transcript must survive the 2s heartbeat and complete');
  assert.equal(ep3State.transcript.origin, 'publisher');
  assert.equal(ep3State.jobs.filter(j => j.kind === 'transcript' && j.state === 'error').length, 0);
});
