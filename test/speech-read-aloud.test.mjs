import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_DEFAULT_VOICE, parseElevenLabsModels, ProviderUnavailableError } from '../dist/connectors/api-http.js';
import { Agent } from '../dist/core/agent.js';
import { noteToSpokenText } from '../dist/core/briefing-audio.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';

const TAILNET = { 'x-forwarded-for': '100.64.0.1' };
const AGENT_TOKEN = 'b'.repeat(43);
const FAKE_MP3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.alloc(64, 0xaa)]);
const FAKE_WAV = Buffer.concat([Buffer.from('RIFF\x4c\x00\x00\x00WAVEfmt '), Buffer.alloc(44, 0x11)]);

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-speech-'));
  const dataDir = join(dir, 'data');
  const clock = { now: Date.parse('2026-12-25T12:00:00.000Z') };
  const service = new InternetService(dataDir, [], { now: () => clock.now });
  service.credentialUsePrivateFiles?.();
  const agent = new Agent(service, { runtimes: [] });
  const server = createWebServer(service, { agent: { service: agent, token: AGENT_TOKEN } });
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const call = (path, { method = 'GET', json, headers = {}, omitMarker = false, omitAgentToken = false } = {}) => new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : JSON.stringify(json);
    const isTailnet = headers === TAILNET;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: `/api/v1${path}`,
      method,
      agent: false,
      headers: {
        ...(method === 'GET' || omitMarker ? {} : { 'x-fn-internet': '1' }),
        ...(!isTailnet && !omitAgentToken ? { 'x-fn-internet-agent': AGENT_TOKEN } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        ...headers,
        ...(isTailnet ? device : {}),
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
  return { service, call, clock, dataDir };
}

test('speech settings default to free system voice, persist updates, and drive note audio default voice', async t => {
  const { service, call } = await fixture(t);

  const initial = await call('/speech/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.provider, 'system');
  assert.equal(initial.data.openaiVoice, 'marin');
  assert.equal(initial.data.elevenlabsVoice, ELEVENLABS_DEFAULT_VOICE);
  assert.equal(initial.data.elevenlabsVoiceName, 'Rachel');
  assert.equal(initial.data.elevenlabsModel, ELEVENLABS_DEFAULT_MODEL);
  assert.equal(initial.data.elevenlabsModelCostMultiplier, 0.5);
  assert.equal(initial.data.speed, 1);
  assert.equal(initial.data.skipConfirmation, false);
  assert.deepEqual(initial.data.providers, []);
  assert.equal(initial.data.openaiVoices.length, 10);
  assert.ok(initial.data.elevenlabsPresets.length >= 6);
  assert.ok(initial.data.elevenlabsModelPresets.some(m => m.id === 'eleven_flash_v2_5' && m.costMultiplier === 0.5));
  assert.match(initial.data.pricing.openai, /gpt-realtime-2\.1-mini/);
  assert.match(initial.data.pricing.elevenlabs, /\$0\.15.*0\.5× credits/);

  // Legacy retired tts-1 voice stored on disk cleanly falls back to the Realtime default voice.
  service.store.settingSet('speech.settings', { provider: 'openai', openaiVoice: 'nova', speed: 1 });
  assert.equal(service.speechSettings().openaiVoice, 'marin');

  // Only host computer with X-Fn-Internet marker may change speech settings.
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 1.25 }, headers: TAILNET })).status, 403);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 1.25 }, omitMarker: true })).status, 403);

  // Validation rejects unsupported or retired voices and bad speeds.
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { openaiVoice: 'not-a-voice' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { openaiVoice: 'nova' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { elevenlabsVoice: '../bad' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { elevenlabsModel: '../bad' } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { elevenlabsModelCostMultiplier: 9 } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { speed: 4 } })).status, 400);
  assert.equal((await call('/speech/settings', { method: 'PATCH', json: { skipConfirmation: 'yes' } })).status, 400);

  const updated = await call('/speech/settings', {
    method: 'PATCH',
    json: {
      provider: 'elevenlabs',
      openaiVoice: 'cedar',
      elevenlabsVoice: 'pNInz6obpgDQGcFmaJgB',
      elevenlabsVoiceName: 'Adam',
      elevenlabsModel: 'eleven_multilingual_v2',
      speed: 1.5,
      skipConfirmation: true,
    },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.provider, 'elevenlabs');
  assert.equal(updated.data.openaiVoice, 'cedar');
  assert.equal(updated.data.elevenlabsVoice, 'pNInz6obpgDQGcFmaJgB');
  assert.equal(updated.data.elevenlabsVoiceName, 'Adam');
  assert.equal(updated.data.elevenlabsModel, 'eleven_multilingual_v2');
  assert.equal(updated.data.elevenlabsModelCostMultiplier, 1);
  assert.match(updated.data.pricing.elevenlabs, /\$0\.30.*1× credits/);
  assert.equal(updated.data.speed, 1.5);
  assert.equal(updated.data.skipConfirmation, true);

  const restored = await call('/speech/settings', { method: 'PATCH', json: { skipConfirmation: false } });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.skipConfirmation, false);

  // Note audio preview and /notes/{id}/audio/meta inherit the saved voice preferences.
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-123456');
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-123456');
  const note = service.noteSave({ title: 'Morning digest', body: 'Two calm stories from your feeds.' }, 'person');
  assert.equal(service.noteAudioPreview(note.id, { provider: 'openai' }).voice, 'cedar');
  assert.equal(service.noteAudioPreview(note.id, { provider: 'elevenlabs' }).voice, 'pNInz6obpgDQGcFmaJgB');

  const meta = await call(`/notes/${note.id}/audio/meta`);
  assert.equal(meta.status, 200);
  assert.equal(meta.data.previews.openai.voice, 'cedar');
  assert.equal(meta.data.previews.elevenlabs.voice, 'pNInz6obpgDQGcFmaJgB');
  assert.match(meta.data.previews.openai.digest, /^[a-f0-9]{64}$/);
  assert.match(meta.data.previews.openai.cost, /at most \$0\.0\d/);
});

test('POST /speech/voices lists built-in OpenAI voices and fetches ElevenLabs voices only with host app token', async t => {
  const { service, call } = await fixture(t);

  // Localhost requests without the app token are rejected with 403 this_computer_only.
  const noToken = await call('/speech/voices', { method: 'POST', json: { provider: 'openai' }, omitAgentToken: true });
  assert.equal(noToken.status, 403);
  assert.equal(noToken.data.code, 'this_computer_only');

  const oa = await call('/speech/voices', { method: 'POST', json: { provider: 'openai' } });
  assert.equal(oa.status, 200);
  assert.equal(oa.data.fetchedFromAccount, false);
  assert.equal(oa.data.voices.length, 10);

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

test('POST /speech/models and parseElevenLabsModels dynamically load TTS models and scale ElevenLabs cost ceilings', async t => {
  const { service, call } = await fixture(t);

  // parseElevenLabsModels keeps only TTS models, reads multipliers, strips control chars, and puts Flash v2.5 first.
  const parsed = parseElevenLabsModels([
    { model_id: 'scribe_v3', name: 'Scribe v3', can_do_text_to_speech: false },
    { model_id: 'eleven_multilingual_v2', name: 'Multilingual v2', can_do_text_to_speech: true, model_rates: { character_cost_multiplier: 1 }, max_characters_request_subscribed_user: 10000 },
    { model_id: 'eleven_flash_v2_5', name: 'Eleven Flash v2.5\nFast', description: 'Ultra low latency\tTTS', can_do_text_to_speech: true, model_rates: { character_cost_multiplier: 0.5 }, max_characters_request_subscribed_user: 40000 },
    { model_id: 'eleven_turbo_v2_5', name: 'Eleven Turbo v2.5', can_do_text_to_speech: true, token_cost_factor: 0.5, maximum_text_length_per_request: 40000 },
    { model_id: '../invalid', name: 'Bad', can_do_text_to_speech: true },
  ]);
  assert.deepEqual(parsed.map(m => [m.id, m.costMultiplier]), [
    ['eleven_flash_v2_5', 0.5],
    ['eleven_turbo_v2_5', 0.5],
    ['eleven_multilingual_v2', 1],
  ]);
  assert.equal(parsed[0].name, 'Eleven Flash v2.5 Fast');
  assert.equal(parsed[0].detail, 'Ultra low latency TTS');
  assert.equal(parsed[0].maxChars, 40000);

  // Host app token is required on POST /speech/models.
  assert.equal((await call('/speech/models', { method: 'POST', json: { provider: 'openai' }, omitAgentToken: true })).status, 403);
  assert.equal((await call('/speech/models', { method: 'POST', json: { provider: 'openai' }, headers: TAILNET })).status, 403);

  const oa = await call('/speech/models', { method: 'POST', json: { provider: 'openai' } });
  assert.equal(oa.status, 200);
  assert.equal(oa.data.fetchedFromAccount, false);
  assert.equal(oa.data.models[0].id, 'gpt-realtime-2.1-mini');

  assert.equal((await call('/speech/models', { method: 'POST', json: { provider: 'elevenlabs' } })).status, 409);

  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-123456');
  let fetchedKey = null;
  service.speechModelsFetcher = async ({ apiKey }) => {
    fetchedKey = apiKey;
    return parsed;
  };
  const el = await call('/speech/models', { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(el.status, 200);
  assert.equal(fetchedKey, 'synthetic-elevenlabs-key-123456');
  assert.equal(el.data.fetchedFromAccount, true);
  assert.deepEqual(el.data.models.map(m => m.id), ['eleven_flash_v2_5', 'eleven_turbo_v2_5', 'eleven_multilingual_v2']);

  // Flash v2.5 (0.5x) shows half the cost ceiling of Multilingual v2 (1x), and changing model invalidates digest.
  const text = 'x'.repeat(2000);
  const flashPreview = await call('/speech/preview', { method: 'POST', json: { provider: 'elevenlabs', text } });
  assert.equal(flashPreview.status, 200);
  assert.equal(flashPreview.data.model, 'eleven_flash_v2_5');
  assert.match(flashPreview.data.cost, /at most \$0\.30 \(2,000 characters, 0\.5× credits\)/);

  const multiPreview = await call('/speech/preview', { method: 'POST', json: { provider: 'elevenlabs', text, model: 'eleven_multilingual_v2' } });
  assert.equal(multiPreview.status, 200);
  assert.equal(multiPreview.data.model, 'eleven_multilingual_v2');
  assert.match(multiPreview.data.cost, /at most \$0\.60 \(2,000 characters, 1× credits\)/);
  assert.notEqual(flashPreview.data.digest, multiPreview.data.digest);

  // eleven_v3 enforces its 5,000 character request cap cleanly at preview time.
  const v3Preview = await call('/speech/preview', { method: 'POST', json: { provider: 'elevenlabs', text: 'a'.repeat(7000), model: 'eleven_v3' } });
  assert.equal(v3Preview.status, 200);
  assert.equal(v3Preview.data.chars, 5000);
  assert.equal(v3Preview.data.maxChars, 5000);
  assert.equal(v3Preview.data.truncated, true);

  let synthModel = null;
  service.speechSynthesizer = async opts => {
    synthModel = opts.model;
    return { bytes: FAKE_MP3, mime: 'audio/mpeg' };
  };
  // Using Flash's digest with Multilingual's model is rejected.
  const mismatch = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'elevenlabs', text, model: 'eleven_multilingual_v2', digest: flashPreview.data.digest },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(synthModel, null);

  const ok = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'elevenlabs', text, model: 'eleven_flash_v2_5', digest: flashPreview.data.digest },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['x-speech-model'], 'eleven_flash_v2_5');
  assert.equal(synthModel, 'eleven_flash_v2_5');
});

test('POST /speech/preview and /speech/synthesize enforce host app token, digest cache, timeout mapping, and concurrency lock', async t => {
  const { service, call, clock } = await fixture(t);
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-123456');

  let synthCalls = 0;
  let releaseSynth = null;
  let failWith = null;
  service.speechSynthesizer = async options => {
    synthCalls += 1;
    assert.equal(options.provider, 'openai');
    assert.equal(options.voice, 'sage');
    assert.ok(!options.text.includes('item:abc-1'));
    if (failWith) throw failWith;
    if (releaseSynth) await releaseSynth;
    return { bytes: FAKE_WAV, mime: 'audio/wav' };
  };

  // Preview requires host app token even on localhost.
  assert.equal((await call('/speech/preview', { method: 'POST', json: { provider: 'openai', text: 'Hello' }, omitAgentToken: true })).status, 403);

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
  assert.match(preview.data.cost, /at most \$0\.09/);
  assert.match(preview.data.digest, /^[a-f0-9]{64}$/);
  assert.equal(synthCalls, 0);

  // Localhost without app token cannot preview or synthesize, and paired devices without agent.approve get 403 scope_missing.
  const noApprove = await otherDevice(service, ['library.read', 'library.write', 'agent']);
  const noApprovePreview = await call('/speech/preview', {
    method: 'POST',
    json: { provider: 'openai', text: 'Hello' },
    headers: { 'x-forwarded-for': '100.64.0.1', ...noApprove },
  });
  assert.equal(noApprovePreview.status, 403);
  assert.equal(noApprovePreview.data.code, 'scope_missing');
  const noApproveSynth = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
    headers: { 'x-forwarded-for': '100.64.0.1', ...noApprove },
  });
  assert.equal(noApproveSynth.status, 403);
  assert.equal(noApproveSynth.data.code, 'scope_missing');
  assert.equal((await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
    omitAgentToken: true,
  })).status, 403);

  // Paired device with library.write + agent.approve CAN preview from the tailnet (with X-Fn-Internet: 1).
  const remotePreview = await call('/speech/preview', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage' },
    headers: TAILNET,
  });
  assert.equal(remotePreview.status, 200);
  assert.equal(remotePreview.data.digest, preview.data.digest);
  // Missing X-Fn-Internet marker is still refused for remote paired devices.
  assert.equal((await call('/speech/preview', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage' },
    headers: TAILNET,
    omitMarker: true,
  })).status, 403);

  // Wrong digest is rejected with 400 and never calls synthesizer.
  const badDigest = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: '0'.repeat(64) },
  });
  assert.equal(badDigest.status, 400);
  assert.equal(synthCalls, 0);

  // Provider timeout maps to 502 provider_failed instead of 500 internal.
  failWith = new ProviderUnavailableError('OpenAI speech request timed out.');
  const timedOut = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
  });
  assert.equal(timedOut.status, 502);
  assert.equal(timedOut.data.code, 'provider_failed');
  failWith = null;
  synthCalls = 0;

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
  releaseSynth = null;
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-type'], 'audio/wav');
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.headers['x-content-type-options'], 'nosniff');
  assert.equal(first.headers['x-speech-provider'], 'openai');
  assert.equal(first.headers['x-speech-voice'], 'sage');
  assert.equal(first.headers['x-speech-chars'], '4000');
  assert.deepEqual(first.buffer, FAKE_WAV);
  assert.equal(synthCalls, 1);

  // Re-requesting the exact same confirmed digest from an approved paired tailnet device serves cached WAV without billing again.
  const replayed = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
    headers: TAILNET,
  });
  assert.equal(replayed.status, 200);
  assert.equal(replayed.headers['content-type'], 'audio/wav');
  assert.deepEqual(replayed.buffer, FAKE_WAV);
  assert.equal(synthCalls, 1, 'cached digest did not bill provider a second time');

  // Rotating the provider key clears the speech cache, and TTL expiry also invalidates it.
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-rotated');
  const afterRotate = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
  });
  assert.equal(afterRotate.status, 200);
  assert.equal(synthCalls, 2);

  clock.now += 16 * 60_000;
  const afterExpiry = await call('/speech/synthesize', {
    method: 'POST',
    json: { provider: 'openai', title: 'Long Article', text: longText, voice: 'sage', digest: preview.data.digest },
  });
  assert.equal(afterExpiry.status, 200);
  assert.equal(synthCalls, 3);
});

test('noteAudioGenerate rejects mid-flight edits or deletes and advances /changes cursor on audio add and delete', async t => {
  const { service, call, dataDir } = await fixture(t);
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-123456');

  const note = service.noteSave({ title: 'Evening Brief', body: 'Initial version of the briefing.' }, 'person');

  // Race 1: note edited mid-synthesis must reject saving stale audio.
  let releaseEdit;
  const editEntered = new Promise(resolve => {
    service.speechSynthesizer = async () => {
      resolve();
      await new Promise(done => { releaseEdit = done; });
      return { bytes: FAKE_MP3, mime: 'audio/mpeg' };
    };
  });
  const pendingEdit = call(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' } });
  await editEntered;
  service.noteSave({ id: note.id, title: 'Evening Brief', body: 'Updated version of the briefing.' }, 'person');
  releaseEdit();
  const staleResult = await pendingEdit;
  assert.equal(staleResult.status, 400);
  assert.equal(service.noteAudioMeta(note.id).audio, null);
  assert.equal(service.noteRead(note.id).hasAudio, undefined);

  // Race 2: note deleted mid-synthesis must reject without leaving orphan files on disk.
  const doomed = service.noteSave({ title: 'Temporary Note', body: 'Delete me mid-flight.' }, 'person');
  let releaseDelete;
  const deleteEntered = new Promise(resolve => {
    service.speechSynthesizer = async () => {
      resolve();
      await new Promise(done => { releaseDelete = done; });
      return { bytes: FAKE_MP3, mime: 'audio/mpeg' };
    };
  });
  const pendingDelete = call(`/notes/${doomed.id}/audio`, { method: 'POST', json: { provider: 'openai' } });
  await deleteEntered;
  service.noteDelete(doomed.id);
  releaseDelete();
  const orphanResult = await pendingDelete;
  assert.equal(orphanResult.status, 400);
  const briefingsDir = join(dataDir, 'audio', 'briefings');
  assert.equal(existsSync(briefingsDir) ? readdirSync(briefingsDir).length : 0, 0);

  // Sync check: generating OpenAI WAV audio, streaming audio/wav, switching to ElevenLabs MP3 without orphan files, and deleting advance /changes.
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-123456');
  service.speechSynthesizer = async opts => (
    opts.provider === 'openai' ? { bytes: FAKE_WAV, mime: 'audio/wav' } : { bytes: FAKE_MP3, mime: 'audio/mpeg' }
  );
  const c0 = (await call('/changes')).data.cursor;
  const created = await call(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.mime, 'audio/wav');
  const streamedWav = await call(`/notes/${note.id}/audio`);
  assert.equal(streamedWav.status, 200);
  assert.equal(streamedWav.headers['content-type'], 'audio/wav');
  assert.deepEqual(streamedWav.buffer, FAKE_WAV);

  const afterAdd = await call(`/changes?since=${encodeURIComponent(c0)}`);
  assert.equal(afterAdd.status, 200);
  const addedNote = afterAdd.data.notes.find(entry => entry.id === note.id);
  assert.ok(addedNote, 'note appears in /changes after audio generation');
  assert.equal(addedNote.hasAudio, true);

  // Regenerating with ElevenLabs replaces .wav with .mp3 so no stale format file stays on disk.
  const replaced = await call(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'elevenlabs' } });
  assert.equal(replaced.status, 201);
  assert.equal(replaced.data.mime, 'audio/mpeg');
  const filesAfterSwitch = readdirSync(briefingsDir);
  assert.equal(filesAfterSwitch.filter(f => f.endsWith('.wav')).length, 0);
  assert.equal(filesAfterSwitch.filter(f => f.endsWith('.mp3')).length, 1);

  const c1 = (await call('/changes')).data.cursor;
  const removed = await call(`/notes/${note.id}/audio`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.deleted, true);
  const afterDel = await call(`/changes?since=${encodeURIComponent(c1)}`);
  assert.equal(afterDel.status, 200);
  const deletedAudioNote = afterDel.data.notes.find(entry => entry.id === note.id);
  assert.ok(deletedAudioNote, 'note appears in /changes after audio removal');
  assert.equal(deletedAudioNote.hasAudio, undefined);
});

test('noteToSpokenText handles adversarial unmatched markdown brackets in linear time', () => {
  const start = performance.now();
  const brackets = '['.repeat(100_000);
  const openLinks = '[a]('.repeat(30_000);
  assert.equal(noteToSpokenText('', brackets, 100), '['.repeat(100));
  assert.equal(noteToSpokenText('', openLinks, 100), openLinks.slice(0, 100));
  assert.ok(performance.now() - start < 500, 'stripMarkdownLinks remained linear time');
});
