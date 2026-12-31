import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchApiJson } from '../dist/connectors/api-http.js';
import { fetchFeed } from '../dist/connectors/http.js';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { KEY_PROVIDERS, isProviderKey } from '../dist/core/providers.js';
import { AgentToolGate, TOOLS } from '../dist/core/tools.js';

const keyFor = ({ id }) => `synthetic-${id}-key-123456`;
import { otherDevice } from './fixtures/other-device.mjs';

const tailnet = { 'x-forwarded-for': '100.64.0.1' };
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-providers-'));
  const service = new InternetService(join(dir, 'data'), []);
  // A new library can need the system credential store, which tests leave out.
  service.credentialUsePrivateFiles?.();
  const server = createWebServer(service, {});
  // A device the owner signed in, with every scope, so what refuses it is the route's own rule.
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const call = (path, { method = 'GET', json, headers = {} } = {}) => new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : JSON.stringify(json);
    const req = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, agent: false, headers: {
      ...(method === 'GET' ? {} : { 'x-fn-internet': '1' }),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
      ...headers,
      ...(headers === tailnet ? device : {}),
    } }, res => {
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
  const row = async id => (await call('/providers')).data.items.find(provider => provider.id === id);
  return { service, call, row, dir, dataDir: join(dir, 'data') };
}

function builtFiles(directory = dist) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? builtFiles(join(directory, entry.name))
    : entry.name.endsWith('.js') ? [join(directory, entry.name)] : []);
}
// The guide index is the user guides' own words, which name keys for people to type, so it holds no code to review here.
// test/agent-help.test.mjs keeps it the guides exactly, and nothing reads a value through it.
const GUIDE_WORDS = join(dist, 'core', 'guide-index.js');
const builtWith = pattern => builtFiles().filter(file => file !== GUIDE_WORDS && pattern.test(readFileSync(file, 'utf8'))).map(file => relative(dist, file).split(sep).join('/')).sort();

test('each key provider has its own known credential and a fixed HTTPS setup page', () => {
  assert.deepEqual(KEY_PROVIDERS.map(provider => provider.id), ['anthropic', 'brave', 'firecrawl', 'perplexity', 'elevenlabs', 'openai', 'xai']);
  assert.equal(new Set(KEY_PROVIDERS.map(provider => provider.credentialId)).size, KEY_PROVIDERS.length);
  // Settings leave a planned one out until a key is saved for it, so nobody is asked for a secret with no use.
  assert.deepEqual(KEY_PROVIDERS.filter(provider => provider.planned).map(provider => provider.id), ['xai']);
  for (const provider of KEY_PROVIDERS) {
    assert.equal(new URL(provider.setupUrl).protocol, 'https:');
    assert.equal(isProviderKey(provider.credentialId), true);
  }
  assert.equal(isProviderKey('youtube.apiKey'), false);
});

for (const provider of KEY_PROVIDERS) {
  test(`a ${provider.name} key is saved, replaced, and removed without its value ever coming back`, async t => {
    const { call, row, service } = await fixture(t);
    const path = `/credentials/${provider.credentialId}`;
    assert.equal((await row(provider.id)).configured, false);
    assert.equal((await row(provider.id)).updatedAt, undefined);

    const first = keyFor(provider);
    const saved = await call(path, { method: 'PUT', json: { secret: first } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.configured, true);
    assert.equal(saved.text.includes(first), false);
    assert.equal((await row(provider.id)).configured, true);
    assert.ok((await row(provider.id)).updatedAt);
    for (const other of KEY_PROVIDERS.filter(entry => entry !== provider)) assert.equal((await row(other.id)).configured, false, 'each provider keeps its own key');

    const second = `${first}-replaced`;
    assert.equal((await call(path, { method: 'PUT', json: { secret: second } })).status, 200);
    assert.equal(service.credentials.get(provider.credentialId), second);
    for (const route of ['/providers', '/credentials', '/status']) {
      const { text } = await call(route);
      assert.equal(text.includes(first) || text.includes(second), false, route);
    }

    const removed = await call(path, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.configured, false);
    assert.equal(service.credentials.get(provider.credentialId), undefined);
    assert.equal((await row(provider.id)).configured, false);
  });

  test(`only this computer can set or remove a ${provider.name} key`, async t => {
    const { call, row } = await fixture(t);
    const path = `/credentials/${provider.credentialId}`;
    const secret = keyFor(provider);
    assert.equal((await call(path, { method: 'PUT', json: { secret }, headers: tailnet })).status, 403);
    assert.equal((await row(provider.id)).configured, false);
    assert.equal((await call(path, { method: 'PUT', json: { secret } })).status, 200);
    assert.equal((await call(path, { method: 'DELETE', headers: tailnet })).status, 403);
    assert.equal((await call(path, { method: 'DELETE', headers: { 'x-fn-internet': '' } })).status, 403);
    assert.equal((await row(provider.id)).configured, true);
    assert.equal((await call('/providers', { headers: tailnet })).status, 200, 'a device can still see which are set up');
  });
}

test('the provider route takes no changes, and other keys keep the rule they had', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('/providers', { method: 'POST', json: {} })).status, 405);
  assert.equal((await call('/credentials/youtube.apiKey', { method: 'DELETE' })).status, 405);
  assert.equal((await call('/credentials/youtube.apiKey', { method: 'PUT', json: { secret: 'synthetic-youtube-key-123456' }, headers: tailnet })).status, 200);
});

test('a key that cannot be read leaves the others working, and can only be removed', async t => {
  const { call, row, service, dir, dataDir } = await fixture(t);
  const [broken, healthy] = KEY_PROVIDERS;
  for (const provider of [broken, healthy]) assert.equal((await call(`/credentials/${provider.credentialId}`, { method: 'PUT', json: { secret: keyFor(provider) } })).status, 200);
  // A file the store won't open, whatever is in it.
  const outside = join(dir, 'outside.secret');
  writeFileSync(outside, 'synthetic-outside-value-1234', { mode: 0o600 });
  const path = join(dataDir, 'credentials', `${broken.credentialId}.secret`);
  unlinkSync(path);
  symlinkSync(outside, path);
  assert.throws(() => service.credentials.status(broken.credentialId), 'the store itself refuses this file');

  const listed = await call('/providers');
  assert.equal(listed.status, 200);
  assert.equal(listed.data.items.find(entry => entry.id === broken.id).unreadable, true);
  assert.equal(listed.data.items.find(entry => entry.id === broken.id).configured, false);
  assert.equal(listed.data.items.find(entry => entry.id === healthy.id).configured, true);
  assert.equal(listed.data.items.find(entry => entry.id === healthy.id).unreadable, undefined);

  assert.ok((await call(`/credentials/${broken.credentialId}`, { method: 'PUT', json: { secret: keyFor(broken) } })).status >= 400, 'saving over it is refused, which is why the sheet only offers removal');
  assert.equal(readFileSync(outside, 'utf8'), 'synthetic-outside-value-1234');

  assert.equal((await call(`/credentials/${broken.credentialId}`, { method: 'DELETE' })).status, 200);
  assert.equal(readFileSync(outside, 'utf8'), 'synthetic-outside-value-1234', 'removing takes the link, not what it points to');
  assert.equal((await row(broken.id)).unreadable, undefined);
  assert.equal((await row(broken.id)).configured, false);
  assert.equal((await call(`/credentials/${broken.credentialId}`, { method: 'PUT', json: { secret: keyFor(broken) } })).status, 200);
  assert.equal((await row(broken.id)).configured, true);
});

test('saving a provider key contacts nothing, through either transport', async t => {
  const { service } = await fixture(t);
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const request = t.mock.method(https, 'request', () => { throw new Error('No request should be made.'); });
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No request should be made.'); });
  for (const provider of KEY_PROVIDERS) {
    service.credentialSet(provider.credentialId, keyFor(provider));
    service.credentialRemove(provider.credentialId);
    service.credentialSet(provider.credentialId, keyFor(provider));
  }
  service.providerStatus();
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(fetched.mock.callCount(), 0);

  // The stand-ins do catch both transports, so the counts above mean something.
  await assert.rejects(fetchApiJson('https://www.googleapis.com/youtube/v3/channels', { signal: AbortSignal.timeout(1000) }));
  assert.equal(request.mock.callCount(), 1);
  await assert.rejects(fetchFeed('https://feeds.synthetic-host.org/feed.xml', { signal: AbortSignal.timeout(1000) }));
  assert.equal(request.mock.callCount(), 2);
});

test('redaction covers every provider key on its own', async t => {
  const { service } = await fixture(t);
  for (const provider of KEY_PROVIDERS) service.credentialSet(provider.credentialId, keyFor(provider));
  for (const provider of KEY_PROVIDERS) {
    const others = KEY_PROVIDERS.filter(entry => entry !== provider).map(keyFor);
    const message = service.credentials.redact(`Provider said ${keyFor(provider)} and nothing else`);
    assert.equal(message, 'Provider said [redacted] and nothing else');
    for (const other of others) assert.equal(message.includes(other), false);
  }
});

test('only storage, routing, web search, and the key test name or list a provider key', () => {
  // A feature that uses a key has to change these lists, which is when it gets reviewed.
  assert.deepEqual(builtWith(/(?:brave|firecrawl|perplexity|xai)\.apiKey/), ['adapters/web.js', 'core/credentials.js', 'core/providers.js']);
  assert.deepEqual(builtWith(/(?:anthropic|elevenlabs|openai)\.apiKey/), ['adapters/web.js', 'core/credentials.js', 'core/providers.js', 'core/service.js']);
  assert.deepEqual(builtWith(/from '[^']*providers\.js'/), ['adapters/web.js', 'core/service.js', 'core/web-search.js']);
  // Nothing in the service goes through the provider list to reach a value. Web search asks for one company's key at a
  // time, and so does a key test, for the one provider a person asked about.
  const built = readFileSync(join(dist, 'core/service.js'), 'utf8');
  assert.equal(built.match(/credentials\.get\(provider/g)?.length, 1);
  assert.match(built, /async providerKeyTest\(id\) \{\s+const provider = KEY_PROVIDERS\.find\(entry => entry\.id === id\);[\s\S]{0,400}this\.credentials\.get\(provider\.credentialId\)/);
  assert.deepEqual(builtWith(/fetchKeyedJson/), ['connectors/api-http.js', 'core/service.js']);
});

test('only the web tools are about a provider, and no read a model can make returns a key', async t => {
  const { service } = await fixture(t);
  for (const provider of KEY_PROVIDERS) service.credentialSet(provider.credentialId, keyFor(provider));
  const about = TOOLS.filter(entry => /anthropic|brave|firecrawl|perplexity|elevenlabs|openai|\bxai\b/i.test(`${entry.name} ${entry.description}`)).map(entry => entry.name);
  assert.deepEqual(about, ['note_to_audio', 'web_search', 'firecrawl_read']);

  const gate = new AgentToolGate(service);
  const reads = TOOLS.filter(entry => entry.agent.offered && entry.agent.confirm === 'none' && entry.effect === 'local_read');
  assert.ok(reads.length >= 10, 'this has to run real tools');
  let ran = 0;
  for (const entry of reads) {
    const result = await gate.call(entry.name, {}, { said: '', readStrangers: false });
    if (result.status === 'ok') ran += 1;
    const text = JSON.stringify(result);
    for (const provider of KEY_PROVIDERS) assert.equal(text.includes(keyFor(provider)), false, entry.name);
  }
  assert.ok(ran >= 5, `only ${ran} tools answered`);
});

test('speech keys stay bounded: unused ones reach only their free check, and OpenAI/ElevenLabs reach only reviewed endpoints', async () => {
  const { KEYED_SEARCH_PROVIDERS, WEB_SEARCH_PROVIDERS } = await import('../dist/core/web-search.js');
  const { KEY_CHECKS } = await import('../dist/core/key-check.js');
  const { elevenLabsSpeechRequest, elevenLabsSpeechToTextRequest, keyedRequest, openaiSpeechRequest } = await import('../dist/connectors/api-http.js');
  const unusedSpeech = KEY_PROVIDERS.filter(provider => !KEYED_SEARCH_PROVIDERS.includes(provider.id) && provider.id !== 'anthropic' && provider.id !== 'elevenlabs' && provider.id !== 'openai');
  assert.deepEqual(unusedSpeech.map(provider => provider.id), ['xai']);
  const search = TOOLS.find(entry => entry.name === 'web_search');
  assert.equal(WEB_SEARCH_PROVIDERS.includes('anthropic'), false);
  assert.equal(search.inputSchema.safeParse({ provider: 'anthropic', query: 'lamp repair' }).success, false);
  assert.equal(WEB_SEARCH_PROVIDERS.includes('elevenlabs'), false);
  assert.equal(search.inputSchema.safeParse({ provider: 'elevenlabs', query: 'lamp repair' }).success, false);
  assert.equal(WEB_SEARCH_PROVIDERS.includes('openai'), false);
  assert.equal(search.inputSchema.safeParse({ provider: 'openai', query: 'lamp repair' }).success, false);
  assert.equal(keyedRequest('anthropic', KEY_CHECKS.anthropic.url, { apiKey: keyFor({ id: 'anthropic' }) }).method, 'GET');
  assert.throws(() => keyedRequest('anthropic', 'https://api.anthropic.com/v1/messages', { apiKey: keyFor({ id: 'anthropic' }), body: { model: 'claude' } }), /not allowed/);
  // ElevenLabs and OpenAI JSON keyedRequest reach only their reviewed free GET reads.
  const elKey = keyFor({ id: 'elevenlabs' });
  const oaKey = keyFor({ id: 'openai' });
  assert.equal(keyedRequest('elevenlabs', KEY_CHECKS.elevenlabs.url, { apiKey: elKey }).method, 'GET');
  assert.equal(keyedRequest('elevenlabs', 'https://api.elevenlabs.io/v1/voices', { apiKey: elKey }).method, 'GET');
  assert.throws(() => keyedRequest('elevenlabs', 'https://api.elevenlabs.io/v1/voices', { apiKey: elKey, body: {} }), /Invalid/);
  assert.equal(keyedRequest('elevenlabs', 'https://api.elevenlabs.io/v1/models', { apiKey: elKey }).method, 'GET');
  assert.throws(() => keyedRequest('elevenlabs', 'https://api.elevenlabs.io/v1/models', { apiKey: elKey, body: {} }), /Invalid/);
  for (const path of ['/v1/text-to-speech/voice', '/v1/dubbing', '/v1/speech-to-text'])
    assert.throws(() => keyedRequest('elevenlabs', `https://api.elevenlabs.io${path}`, { apiKey: elKey, body: { text: 'hello' } }), /not allowed/, `elevenlabs ${path}`);
  assert.equal(keyedRequest('openai', KEY_CHECKS.openai.url, { apiKey: oaKey }).method, 'GET');
  for (const path of ['/v1/audio/speech', '/v1/chat/completions', '/v1/responses'])
    assert.throws(() => keyedRequest('openai', `https://api.openai.com${path}`, { apiKey: oaKey, body: { text: 'hello' } }), /not allowed/, `openai ${path}`);
  // ElevenLabs podcast transcription goes only to the fixed Scribe v3 endpoint with the key in xi-api-key.
  const stt = elevenLabsSpeechToTextRequest({ apiKey: elKey, mime: 'audio/mp4', keyterms: ['Hard Fork', elKey, 'Dana Kim'] });
  assert.equal(stt.url.href, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.deepEqual(stt.headers, { 'xi-api-key': elKey });
  assert.equal(stt.filename, 'episode.m4a');
  assert.ok(stt.fields.some(([k, v]) => k === 'model_id' && v === 'scribe_v3'));
  assert.ok(stt.fields.some(([k, v]) => k === 'diarize' && v === 'true'));
  assert.ok(stt.fields.some(([k, v]) => k === 'infer_speaker_names' && v === 'true'));
  assert.deepEqual(stt.fields.filter(([k]) => k === 'keyterms').map(([, v]) => v), ['Hard Fork', 'Dana Kim']);
  assert.throws(() => elevenLabsSpeechToTextRequest({ apiKey: 'bad\nkey' }), /Invalid provider credential/);
  // OpenAI Realtime and ElevenLabs TTS requests stay bound to fixed speech endpoints and reject keys in text or retired voices.
  const oaTts = openaiSpeechRequest({ apiKey: oaKey, text: 'Morning briefing.', voice: 'marin' });
  assert.equal(oaTts.url.href, 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
  assert.equal(oaTts.model, 'gpt-realtime-2.1-mini');
  assert.equal(oaTts.headers.Authorization, `Bearer ${oaKey}`);
  assert.throws(() => openaiSpeechRequest({ apiKey: oaKey, text: `Leak ${oaKey}` }), /key cannot be sent/);
  assert.throws(() => openaiSpeechRequest({ apiKey: oaKey, text: 'Hi', voice: 'nova' }), /Unsupported OpenAI/);
  assert.throws(() => openaiSpeechRequest({ apiKey: oaKey, text: 'Hi', voice: 'evil' }), /Unsupported OpenAI/);
  const elTts = elevenLabsSpeechRequest({ apiKey: elKey, text: 'Morning briefing.' });
  assert.match(elTts.url.href, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/[A-Za-z0-9]{10,40}$/);
  assert.equal(elTts.headers['xi-api-key'], elKey);
  assert.equal(elTts.model, 'eleven_flash_v2_5');
  assert.equal(JSON.parse(elTts.body).model_id, 'eleven_flash_v2_5');
  const elMulti = elevenLabsSpeechRequest({ apiKey: elKey, text: 'Morning briefing.', model: 'eleven_multilingual_v2' });
  assert.equal(elMulti.model, 'eleven_multilingual_v2');
  assert.equal(JSON.parse(elMulti.body).model_id, 'eleven_multilingual_v2');
  assert.throws(() => elevenLabsSpeechRequest({ apiKey: elKey, text: 'a'.repeat(5_001), model: 'eleven_v3' }), /5,000/);
  assert.throws(() => elevenLabsSpeechRequest({ apiKey: elKey, text: `Leak ${elKey}` }), /key cannot be sent/);
  assert.throws(() => elevenLabsSpeechRequest({ apiKey: elKey, text: 'Hi', voice: '../bad' }), /Unsupported ElevenLabs/);
  assert.throws(() => elevenLabsSpeechRequest({ apiKey: elKey, text: 'Hi', model: '../bad' }), /Unsupported ElevenLabs model/);

  for (const provider of unusedSpeech) {
    assert.equal(WEB_SEARCH_PROVIDERS.includes(provider.id), false, provider.id);
    assert.equal(search.inputSchema.safeParse({ provider: provider.id, query: 'lamp repair' }).success, false, provider.id);
    assert.match(provider.use, /^Nothing uses this key yet but Test key\./, 'its settings say only the test reads it');
    // Its one address is the check's, read with GET and nothing in the body, so the key can't buy speech.
    const check = KEY_CHECKS[provider.id].url;
    assert.equal(keyedRequest(provider.id, check, { apiKey: keyFor(provider) }).method, 'GET');
    assert.throws(() => keyedRequest(provider.id, check, { apiKey: keyFor(provider), body: { text: 'hello' } }), /Invalid/);
    const { origin } = new URL(check);
    for (const path of ['/v1/text-to-speech/voice', '/v1/audio/speech', '/v1/tts', '/v1/chat/completions', '/v1/responses', '/v1/dubbing'])
      assert.throws(() => keyedRequest(provider.id, `${origin}${path}`, { apiKey: keyFor(provider), body: { text: 'hello' } }), /not allowed/, `${provider.id} ${path}`);
  }
  // Nothing else in the server names them, so nothing else can send one.
  assert.deepEqual(builtWith(/api\.anthropic\.com|api\.elevenlabs\.io|api\.openai\.com|api\.x\.ai/), ['connectors/api-http.js', 'core/key-check.js']);
});

test('the API contract matches the routes', () => {
  const spec = JSON.parse(readFileSync(new URL('../server-assets/openapi.json', import.meta.url), 'utf8'));
  assert.ok(spec.paths['/providers'].get);
  assert.ok(spec.components.schemas.KeyProviders.properties.items.items.properties.unreadable);
  const path = spec.paths['/credentials/{id}'];
  const idsFor = operation => operation.parameters.find(parameter => parameter.name === 'id').schema.enum;
  for (const { credentialId } of KEY_PROVIDERS) {
    assert.ok(idsFor(path.put).includes(credentialId), credentialId);
    assert.ok(idsFor(path.delete).includes(credentialId), credentialId);
  }
  assert.equal(idsFor(path.delete).includes('youtube.apiKey'), false);
  assert.match(path.delete.responses['403'].description, /host computer/);
  assert.match(path.put.description, /host computer/);
});
