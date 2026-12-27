import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';

const tailnet = { 'x-forwarded-for': '100.64.0.1' };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-podcast-el-'));
  const feedConnector = {
    id: 'podcast',
    name: 'Podcasts',
    description: 'Synthetic',
    configSchema: z.strictObject({ url: z.string() }),
    sync: async () => ({
      items: [{
        externalId: 'ep-1',
        url: 'https://feeds.example.org/ep-1',
        title: 'Guest Sam Patel',
        kind: 'article',
        summary: 'A synthetic episode.',
        publishedAt: '2026-12-01T10:00:00.000Z',
        podcast: {
          audioUrl: 'https://cdn.example.org/ep-1.mp3',
          mime: 'audio/mpeg',
          bytes: 4096,
          duration: 1800,
          transcripts: [],
        },
      }],
    }),
  };
  const service = new InternetService(join(dir, 'data'), [feedConnector]);
  service.credentialUsePrivateFiles?.();
  service.podcasts.scans = false;
  const source = service.sourceAdd({ connectorId: 'podcast', name: 'Signal Cast', config: { url: 'https://feeds.example.org/signal.xml' } });
  service.store.podcasts.saveDiscovery(source.id, { hosts: [{ name: 'Dana Kim', role: 'host' }], recommendations: [] });
  await service.sync(source.id);
  const [episode] = service.store.itemList({ sourceId: source.id, limit: 10, offset: 0 }).items;

  // Synthetic downloaded audio file on disk.
  service.podcasts.fetcher = async (_url, dest, options) => {
    options.onProgress?.(2048, 4096);
    writeFileSync(dest, Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64)]));
    options.onProgress?.(4096, 4096);
    return { bytes: 67, mime: 'audio/mpeg' };
  };
  service.podcasts.queue(episode.id, 'download');
  await service.podcasts.start();

  const server = createWebServer(service, {});
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const call = (path, { method = 'GET', json, headers = {} } = {}) => new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : JSON.stringify(json);
    const req = http.request({
      hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, agent: false,
      headers: {
        ...(method === 'GET' ? {} : { 'x-fn-internet': '1' }),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        ...headers,
        ...(headers === tailnet ? device : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text, data: text ? JSON.parse(text) : undefined });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
  return { service, source, episode, call, dir };
}

test('ElevenLabs transcription requires key on this computer, streams progress, stores diarized speakers, and supports renaming', async t => {
  const { service, source, episode, call } = await fixture(t);

  // Without a saved key, status reports elevenlabs: false and explicit request fails with 409 not_set_up.
  const initial = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(initial.status, 200);
  assert.equal(initial.data.transcription.elevenlabs, false);
  const missing = await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(missing.status, 409);
  assert.equal(missing.data.code, 'not_set_up');

  // Save key and confirm remote devices cannot trigger cloud transcription.
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-999999');
  const ready = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(ready.data.transcription.elevenlabs, true);
  assert.equal((await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' }, headers: tailnet })).status, 403);

  // Mock ElevenLabs Scribe v3 transport with an explicit gate so we can observe live progress mid-flight.
  let releaseStt;
  const entered = new Promise(resolve => {
    service.podcasts.elevenLabsTranscriber = async options => {
      assert.equal(options.apiKey, 'synthetic-elevenlabs-key-999999');
      assert.equal(options.mime, 'audio/mpeg');
      assert.deepEqual(options.keyterms, ['Signal Cast', 'Dana Kim', 'Guest Sam Patel']);
      options.onUploadProgress?.(50, 100);
      resolve();
      await new Promise(done => { releaseStt = done; });
      options.onUploadProgress?.(100, 100);
      return {
        text: 'Hello from Dana. Glad to be here.',
        speaker_names: { speaker_0: 'Dana Kim' },
        words: [
          { text: 'Hello', start: 1.0, end: 1.3, type: 'word', speaker_id: 'speaker_0' },
          { text: ' ', type: 'spacing' },
          { text: 'from', start: 1.35, end: 1.5, type: 'word', speaker_id: 'speaker_0' },
          { text: ' ', type: 'spacing' },
          { text: 'Dana.', start: 1.55, end: 1.9, type: 'word', speaker_id: 'speaker_0' },
          { text: ' ', type: 'spacing' },
          { text: 'Glad', start: 2.2, end: 2.5, type: 'word', speaker_id: 'speaker_1' },
          { text: ' ', type: 'spacing' },
          { text: 'to', start: 2.55, end: 2.65, type: 'word', speaker_id: 'speaker_1' },
          { text: ' ', type: 'spacing' },
          { text: 'be', start: 2.7, end: 2.8, type: 'word', speaker_id: 'speaker_1' },
          { text: ' ', type: 'spacing' },
          { text: 'here.', start: 2.85, end: 3.1, type: 'word', speaker_id: 'speaker_1' },
        ],
      };
    };
  });

  const queued = await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(queued.status, 202);
  await entered;

  // Mid-flight: episode & source status expose live stage, progress percentage, and provider.
  const liveEpisode = await call(`/podcasts/episodes/${episode.id}`);
  const liveJob = liveEpisode.data.jobs.find(j => j.kind === 'transcript');
  assert.equal(liveJob.state, 'running');
  assert.equal(liveJob.provider, 'elevenlabs');
  assert.equal(liveJob.stage, 'uploading');
  assert.equal(liveJob.progress, 50);

  const liveSource = await call(`/podcasts/sources/${source.id}`);
  assert.equal(liveSource.data.jobs.find(j => j.itemId === episode.id && j.kind === 'transcript').progress, 50);

  releaseStt();
  await service.podcasts.settled();

  const done = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(done.data.transcript.origin, 'elevenlabs');
  assert.equal(done.data.transcript.audioMatch, 'current');
  assert.deepEqual(done.data.transcript.speakers, { speaker_0: 'Dana Kim' });
  assert.deepEqual(done.data.transcript.segments, [
    { start: 1, end: 1.9, text: 'Hello from Dana.', speaker: 'speaker_0' },
    { start: 2.2, end: 3.1, text: 'Glad to be here.', speaker: 'speaker_1' },
  ]);

  // Transcript search includes ElevenLabs transcripts cleanly.
  const found = await call('/podcasts/transcripts/search?query=Glad');
  assert.equal(found.status, 200);
  assert.equal(found.data.items.length, 1);
  assert.equal(found.data.items[0].origin, 'elevenlabs');

  // Rename speakers on this computer; remote device refused.
  assert.equal((await call(`/podcasts/episodes/${episode.id}/transcript-speakers`, { method: 'PATCH', json: { speakers: { speaker_1: 'Sam Patel' } }, headers: tailnet })).status, 403);
  const renamed = await call(`/podcasts/episodes/${episode.id}/transcript-speakers`, { method: 'PATCH', json: { speakers: { speaker_1: 'Sam Patel' } } });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.data.transcript.speakers, { speaker_0: 'Dana Kim', speaker_1: 'Sam Patel' });
  assert.equal(renamed.data.transcript.audioMatch, 'current');

  // Clearing a name removes it cleanly.
  const cleared = await call(`/podcasts/episodes/${episode.id}/transcript-speakers`, { method: 'PATCH', json: { speakers: { speaker_0: '   ' } } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.data.transcript.speakers, { speaker_1: 'Sam Patel' });
});

test('local transcription surfaces live converting and percentage progress on running jobs', async t => {
  const { service, episode, call, dir } = await fixture(t);
  const fakeTool = join(dir, 'tool');
  writeFileSync(fakeTool, 'fake', { mode: 0o700 });
  const fakeModel = join(dir, 'model.bin');
  writeFileSync(fakeModel, 'fake');
  service.podcasts.tools = { ffmpeg: fakeTool, whisper: fakeTool, model: fakeModel };

  let release;
  const reached = new Promise(resolve => {
    service.podcasts.transcriber = async (_input, _tmp, _tools, _signal, onProgress) => {
      onProgress?.({ stage: 'converting', progress: null });
      onProgress?.({ stage: 'transcribing', progress: 42 });
      resolve();
      await new Promise(done => { release = done; });
      return [{ start: 0, end: 4, text: 'Local whisper words.' }];
    };
  });

  const queued = await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: {} });
  assert.equal(queued.status, 202);
  await reached;

  const live = await call(`/podcasts/episodes/${episode.id}`);
  const job = live.data.jobs.find(j => j.kind === 'transcript');
  assert.equal(job.state, 'running');
  assert.equal(job.provider, 'local');
  assert.equal(job.stage, 'transcribing');
  assert.equal(job.progress, 42);

  release();
  await service.podcasts.settled();

  const done = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(done.data.transcript.origin, 'local');
  assert.equal(done.data.transcript.segments[0].text, 'Local whisper words.');
});

test('autoChapters toggle is off by default, generates chapters after transcription when enabled, and supports manual generation', async t => {
  const { service, episode, call } = await fixture(t);
  const { condenseTranscriptForChapters, parseAgentChapters } = await import('../dist/core/podcast-chapters.js');

  assert.deepEqual(
    parseAgentChapters('```json\n[{"startTime": 0, "title": "Intro"}, {"startTime": 320, "title": "Main Topic"}, {"startTime": 99999, "title": "Out of range"}]\n```', 1800),
    [{ startTime: 0, title: 'Intro' }, { startTime: 320, title: 'Main Topic' }],
  );
  assert.match(condenseTranscriptForChapters([{ start: 65, end: 70, text: 'Hello world', speaker: 'speaker_0' }], { speaker_0: 'Dana' }), /\[1:05\] Dana: Hello world/);

  // Off by default.
  const lib0 = await call('/podcasts/library');
  assert.equal(lib0.status, 200);
  assert.equal(lib0.data.autoChapters, false);

  let generatorCalls = 0;
  service.podcasts.chapterGenerator = async input => {
    generatorCalls += 1;
    assert.equal(input.sourceName, 'Signal Cast');
    assert.equal(input.title, 'Guest Sam Patel');
    return [
      { startTime: 0, title: 'Welcome and introductions' },
      { startTime: 420, title: 'Deep dive with Sam' },
    ];
  };

  // Transcribe while autoChapters is OFF -> generator must NOT run.
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-999999');
  service.podcasts.elevenLabsTranscriber = async () => ({
    words: [
      { text: 'Welcome', start: 0, end: 1, type: 'word', speaker_id: 'speaker_0' },
      { text: 'everyone.', start: 1.1, end: 2, type: 'word', speaker_id: 'speaker_0' },
      { text: 'Deep', start: 420, end: 421, type: 'word', speaker_id: 'speaker_1' },
      { text: 'dive.', start: 421.1, end: 422, type: 'word', speaker_id: 'speaker_1' },
    ],
  });
  assert.equal((await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' } })).status, 202);
  await service.podcasts.settled();
  assert.equal(generatorCalls, 0);
  assert.equal((await call(`/podcasts/episodes/${episode.id}`)).data.chapters.length, 0);

  // Manual trigger via POST /generate-chapters creates agent chapters; remote device refused.
  assert.equal((await call(`/podcasts/episodes/${episode.id}/generate-chapters`, { method: 'POST', json: {}, headers: tailnet })).status, 403);
  assert.equal((await call(`/podcasts/episodes/${episode.id}/generate-chapters`, { method: 'POST', json: {} })).status, 202);
  await service.podcasts.settled();
  assert.equal(generatorCalls, 1);
  const manual = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(manual.data.chapterSource, 'agent');
  assert.deepEqual(manual.data.chapters, [
    { startTime: 0, title: 'Welcome and introductions' },
    { startTime: 420, title: 'Deep dive with Sam' },
  ]);

  // Turn autoChapters ON, clear agent chapters, and re-transcribe -> auto-creates chapters!
  const updated = await call('/podcasts/library', { method: 'PUT', json: { autoChapters: true } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.autoChapters, true);
  service.store.podcasts.clearGeneratedChapters(episode.id);
  assert.equal((await call(`/podcasts/episodes/${episode.id}`)).data.chapters.length, 0);

  assert.equal((await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' } })).status, 202);
  await service.podcasts.settled();
  assert.equal(generatorCalls, 2);
  const auto = await call(`/podcasts/episodes/${episode.id}`);
  assert.equal(auto.data.chapterSource, 'agent');
  assert.equal(auto.data.chapters.length, 2);
});

test('closing or recovering after an in-flight ElevenLabs transcription never re-queues or double-bills on restart', async t => {
  const { service, episode, call, dir } = await fixture(t);
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-999999');

  let calls = 0;
  let aborted = false;
  const entered = new Promise(resolve => {
    service.podcasts.elevenLabsTranscriber = async options => {
      calls += 1;
      resolve();
      await new Promise((_res, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        }, { once: true });
      });
      return { words: [] };
    };
  });

  const queued = await call(`/podcasts/episodes/${episode.id}/transcribe`, { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(queued.status, 202);
  await entered;
  assert.equal(calls, 1);

  // Closing mid-upload must fail the job (not release it back to queued) so restarting never uploads again.
  service.podcasts.close();
  await service.podcasts.settled();
  assert.equal(aborted, true);

  const reopened = new InternetService(join(dir, 'data'), []);
  try {
    reopened.credentialUsePrivateFiles?.();
    reopened.podcasts.scans = false;
    let restartedCalls = 0;
    reopened.podcasts.elevenLabsTranscriber = async () => {
      restartedCalls += 1;
      return { words: [] };
    };
    await reopened.podcasts.start();
    await reopened.podcasts.settled();
    assert.equal(restartedCalls, 0, 'restart did not re-upload to ElevenLabs');
    const ep = reopened.podcasts.episode(episode.id).detail;
    const failedJob = ep.jobs.find(j => j.kind === 'transcript');
    assert.equal(failedJob?.state, 'error');
    assert.match(failedJob?.error ?? '', /interrupted/i);

    // Crash recovery: if a persisted dispatch marker survived an unclean crash with a queued job, re-claiming fails without uploading.
    reopened.store.settingSet(`podcast.provider.${episode.id}`, 'elevenlabs');
    reopened.store.settingSet(`podcast.elevenlabsDispatched.${episode.id}`, { file: 'synthetic.media', at: new Date().toISOString() });
    reopened.store.podcasts.enqueue(episode.id, 'transcript', false);
    await reopened.podcasts.start();
    await reopened.podcasts.settled();
    assert.equal(restartedCalls, 0, 'persisted dispatch marker blocked duplicate ElevenLabs upload');
    const recoveredJob = reopened.podcasts.episode(episode.id).detail.jobs.find(j => j.kind === 'transcript');
    assert.equal(recoveredJob?.state, 'error');
    assert.match(recoveredJob?.error ?? '', /duplicate charges/i);
  } finally {
    reopened.close();
  }
});
