import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ELEVENLABS_DEFAULT_VOICE } from '../dist/connectors/api-http.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';

const TAILNET = { 'x-forwarded-for': '100.64.0.1' };
const FAKE_MP3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.alloc(64, 0xaa)]);

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-speech-'));
  const service = new InternetService(join(dir, 'data'), []);
  service.credentialUsePrivateFiles?.();
  const server = createWebServer(service, {});
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const call = (path, { method = 'GET', json, headers = {}, omitMarker = false } = {}) => new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : JSON.stringify(json);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1${path}`,
      method,
      agent: false,
      headers: {
        ...(method === 'GET' || omitMarker ? {} : { 'x-fn-internet': '1' }),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        ...headers,
        ...(headers === TAILNET ? device : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] ?? '');
        const data = type.includes('application/json') && buffer.length > 0 ? JSON.parse(buffer.toString('utf8')) : undefined;
        resolve({ status: res.statusCode, headers: res.headers, buffer, data });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
  return { service, call };
}

test('speech settings default to free system voice, persist updates, and drive note audio default voice', async t => {
  const { service, call } = await fixture(t);

  const initial = await call('/speech/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.provider, 'system');
  assert.equal(initial.data.openaiVoice, 'nova');
  assert.equal(initial.data.elevenlabsVoice, ELEVENLABS_DEFAULT_VOICE);
  assert.equal(initial.data.elevenlabsVoiceName, 'Rachel');
  assert.equal(initial.data.speed, 1);
  assert.deepEqual(initial.data.providers, []);
  assert.equal(initial.data.openaiVoices.length, 9);
  assert.ok(initial.data.elevenlabsPresets.length >= 6);
  assert.match(initial.data.pricing.openai, /\$15/);

  // Only host computer with X-Fn-Internet marker may change speech settings.
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 1.25 }, headers: TAILNET })).status, 403);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 1.25 }, omitMarker: true })).status, 403);

  // Validation rejects unsupported voices and bad speeds.
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { openaiVoice: 'not-a-voice' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { elevenlabsVoice: '../bad' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 4 } })).status, 400);

  const updated = await call('/speech/settings', {
    method: 'PATCH',
    json: {
      provider: 'elevenlabs',
      openaiVoice: 'onyx',
      elevenlabsVoice: 'pNInz6obpgDQGcFmaJgB',
      elevenlabsVoiceName: 'Adam',
      speed: 1.5,
    },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.provider, 'elevenlabs');
  assert.equal(updated.data.openaiVoice, 'onyx');
  assert.equal(updated.data.elevenlabsVoice, 'pNInz6obpgDQGcFmaJgB');
  assert.equal(updated.data.elevenlabsVoiceName, 'Adam');
  assert.equal(updated.data.speed, 1.5);

  // Note audio preview inherits the saved voice preferences.
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-123456');
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-123456');
  const note = service.noteSave({ title: 'Morning digest', body: 'Two calm stories from your feeds.' }, 'person');
  assert.equal(service.noteAudioPreview(note.id, { provider: 'openai' }).voice, 'onyx');
  assert.equal(service.noteAudioPreview(note.id, { provider: 'elevenlabs' }).voice, 'pNInz6obpgDQGcFmaJgB');
});

test('POST /speech/voices lists built-in OpenAI voices and fetches ElevenLabs voices only on this computer', async t => {
  const { service, call } = await fixture(t);

  const oa = await call('/speech/voices', { method: 'POST', json: { provider: 'openai' } });
  assert.equal(oa.status, 200);
  assert.equal(oa.data.fetchedFromAccount, false);
  assert.equal(oa.data.voices.length, 9);

  // Missing ElevenLabs key returns 409 not_set_up.
  const noKey = await call('/speech/voices', { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(noKey.status, 409);
  assert.equal(noKey.data.code, 'not_set_up');

  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-123456');
  let receivedKey = null;
  service.speechVoicesFetcher = async ({ apiKey }) => {
    receivedKey = apiKey;
    return [
      { id: 'CustomVoice123456', name: 'My Cloned Voice', detail: 'warm', category: 'cloned' },
      { id: ELEVENLABS_DEFAULT_VOICE, name: 'Rachel', detail: 'american, calm', category: 'premade' },
    ];
  };

  assert.equal((await call('/speech/voices', { method: 'POST', json: { provider: 'elevenlabs' }, headers: TAILNET })).status, 403);
  const el = await call('/speech/voices', { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(el.status, 200);
  assert.equal(receivedKey, 'synthetic-elevenlabs-key-123456');
  assert.equal(el.data.fetchedFromAccount, true);
  assert.deepEqual(el.data.voices.map(v => v.id), ['CustomVoice123456', ELEVENLABS_DEFAULT_VOICE]);
});

test('POST /speech/preview and /speech/synthesize enforce cost digest, truncation, host-only access, and concurrency lock', async t => {
  const { service, call } = await fixture(t);
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-123456');

  let synthCalls = 0;
  let releaseSynth = null;
  service.speechSynthesizer = async options => {
    synthCalls += 1;
    assert.equal(options.provider, 'openai');
    assert.equal(options.apiKey, 'synthetic-openai-key-123456');
    assert.equal(options.voice, 'sage');
    assert.ok(!options.text.includes('item:abc-1'));
    if (releaseSynth) await releaseSynth;
    return { bytes: FAKE_MP3, mime: 'audio/mpeg' };
  };

  // Preview calculates cost ceiling and truncation without calling speechSynthesizer.
  const longText = `Read this **summary** (item:abc-1) ${'word '.repeat(1200)}`;
  const preview = await call('/speech/preview', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage' },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.provider, 'openai');
  assert.equal(preview.data.voice, 'sage');
  assert.equal(preview.data.chars, 4000);
  assert.equal(preview.data.maxChars, 4000);
  assert.equal(preview.data.truncated, true);
  assert.match(preview.data.cost, /at most \$0\.06/);
  assert.match(preview.data.digest, /^[a-f0-9]{64}$/);
  assert.equal(synthCalls, 0);

  // Tailnet cannot preview or synthesize.
  assert.equal((await call('/speech/preview', { method: 'POST', json: { provider: 'openai', text: 'Hello' }, headers: TAILNET })).status, 403);
  assert.equal((await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
    headers: TAILNET,
  })).status, 403);

  // Wrong digest is rejected with 400 and never calls synthesizer.
  const badDigest = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: '0'.repeat(64) },
  });
  assert.equal(badDigest.status, 400);
  assert.equal(synthCalls, 0);

  // Matching digest synthesizes and streams MP3 with no-store headers; concurrent second request gets 409 busy.
  let unlock;
  releaseSynth = new Promise(resolve => { unlock = resolve; });
  const firstPromise = call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
  });
  await new Promise(resolve => setTimeout(resolve, 25));
  const second = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
  });
  assert.equal(second.status, 409);
  assert.equal(second.data.code, 'busy');

  unlock();
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-type'], 'audio/mpeg');
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.headers['x-content-type-options'], 'nosniff');
  assert.equal(first.headers['x-speech-provider'], 'openai');
  assert.equal(first.headers['x-speech-voice'], 'sage');
  assert.equal(first.headers['x-speech-chars'], '4000');
  assert.deepEqual(first.buffer, FAKE_MP3);
  assert.equal(synthCalls, 1);
});
