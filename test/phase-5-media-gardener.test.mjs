import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InternetService } from '../dist/core/service.js';
import { Agent } from '../dist/core/agent.js';
import { AgentToolGate } from '../dist/core/tools.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';
import { ProviderBusyError, ProviderRefusedError } from '../dist/connectors/api-http.js';
import { parseYoutubeChapters } from '../dist/core/youtube-chapters.js';
import { noteToSpokenText } from '../dist/core/briefing-audio.js';
import { otherDevice } from './fixtures/other-device.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');

test('parseYoutubeChapters and noteToSpokenText run in linear time and handle edge cases', () => {
  const description = [
    'Full video breakdown on compilers.',
    '0:00 Intro',
    '02:15 - Lexing & Parsing',
    '1:05:30: Codegen\u202Ehidden',
    '0:30 Out of order should be skipped',
    '1:05:30 Duplicate timestamp skipped',
    'Outro - 1:20:00',
  ].join('\n');
  const chapters = parseYoutubeChapters(description);
  assert.deepEqual(chapters, [
    { seconds: 0, label: '0:00', title: 'Intro' },
    { seconds: 135, label: '02:15', title: 'Lexing & Parsing' },
    { seconds: 3930, label: '1:05:30', title: 'Codegen hidden' },
    { seconds: 4800, label: '1:20:00', title: 'Outro' },
  ]);
  assert.deepEqual(parseYoutubeChapters('Meeting starts at 5:00 pm'), []);
  assert.deepEqual(parseYoutubeChapters('0:00 Only one chapter'), []);

  // Hostile ReDoS inputs must complete in milliseconds.
  const t0 = performance.now();
  parseYoutubeChapters(`a${'\u00A0'.repeat(50_000)}:\n0:00 aa ${'-'.repeat(50_000)}x`);
  noteToSpokenText('Title', `${'\n'.repeat(10_000)}${'[x]('.repeat(3_000)}`, 4_000);
  assert.ok(performance.now() - t0 < 250, 'chapter and spoken-text scanners stay linear-time');

  // UTF-16 truncation never splits surrogate pairs or exceeds maxChars code units.
  const emojiBody = '😀'.repeat(3_000); // 6,000 UTF-16 units
  const cut = noteToSpokenText('Brief', emojiBody, 4_000);
  assert.ok(cut.length <= 4_000);
  assert.equal(cut.endsWith('\uD83D'), false, 'never leaves unpaired high surrogate');
});

test('YouTube Atom feed and Data API v3 preserve full descriptions with chapters and hide them from programs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-p5-yt-'));
  const ytAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Systems Channel</title>
  <entry>
    <id>yt:video:abcdefghijk</id>
    <title>How SQLite Works</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/>
    <author><name>Systems Channel</name></author>
    <published>2026-12-19T10:00:00+00:00</published>
    <media:group>
      <media:description>Deep dive into B-trees and WAL mode.

0:00 Introduction
04:30 B-Tree pages
18:45 Write-Ahead Logging
${'Extra notes about database internals. '.repeat(40)}</media:description>
    </media:group>
  </entry>
</feed>`;
  const apiFetcher = async url => {
    if (url.includes('/youtube/v3/channels')) return { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1234567890123456789012' } } }] };
    return {
      items: [{
        contentDetails: { videoId: 'zzzzzzzzzzz', videoPublishedAt: '2026-12-19T11:00:00Z' },
        status: { privacyStatus: 'public' },
        snippet: {
          title: 'API Video With Chapters',
          channelTitle: 'API Channel',
          description: 'API description.\n\n0:00 Start\n05:00 Middle\n10:00 End',
        },
      }],
    };
  };
  const yt = createYoutubeConnector(
    async () => ({ status: 200, body: ytAtom, url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012' }),
    apiFetcher,
  );
  const service = new InternetService(dir, [yt], { now: () => NOW });
  await service.credentialUsePrivateFiles();
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  // 1. Atom RSS path (no API key yet).
  const source = service.sourceAdd({ connectorId: 'youtube', name: 'Systems Channel', config: { channelId: 'UC1234567890123456789012' } });
  await service.sync(source.id);
  const item = service.itemList({ sourceId: source.id }).items[0];
  assert.ok(item, 'video synced');
  assert.equal(item.kind, 'video');
  assert.equal(item.hasText, true, 'full media:description saved to item_texts');
  assert.equal(Boolean(item.textWhole), false, 'video description is never marked whole article');

  // 2. Data API v3 path (with synthetic API key).
  service.credentialSet('youtube.apiKey', 'synthetic-yt-key-123456');
  const apiSource = service.sourceAdd({ connectorId: 'youtube', name: 'API Channel', config: { channelId: 'UC9999999999999999999999' } });
  await service.sync(apiSource.id);
  const apiItem = service.itemList({ sourceId: apiSource.id }).items[0];
  assert.ok(apiItem && apiItem.hasText);

  const gate = new AgentToolGate(service, { readable: ['rss', 'youtube'] });
  const read = await gate.call('item_read', { id: item.id });
  assert.equal(read.status, 'ok');
  assert.equal(read.data.textWhole, false);
  assert.deepEqual(read.data.chapters, [
    { seconds: 0, label: '0:00', title: 'Introduction' },
    { seconds: 270, label: '04:30', title: 'B-Tree pages' },
    { seconds: 1125, label: '18:45', title: 'Write-Ahead Logging' },
  ]);
  const apiRead = await gate.call('item_read', { id: apiItem.id });
  assert.equal(apiRead.status, 'ok');
  assert.equal(apiRead.data.chapters.length, 3);

  // Program/MCP context (hidden set) gets neither chapters nor whole text.
  const programGate = new AgentToolGate(service, { readable: ['rss', 'youtube'], hidden: ['site', 'saved-page'] });
  const programRead = await programGate.call('item_read', { id: item.id });
  assert.equal(programRead.status, 'ok');
  assert.equal('chapters' in programRead.data, false);
  assert.equal('text' in programRead.data, false);
});

test('Smart Podcast DJ: durationSeconds, podcast_queue_plan replace/append/undo, and bound podcast_quote_note', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-p5-pod-'));
  const podFeed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Craft Show</title>
    <item>
      <guid>ep-1</guid>
      <title>Episode One</title>
      <link>https://pod.example.com/1</link>
      <pubDate>Sat, 19 Dec 2026 10:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.com/ep1.mp3" length="1024" type="audio/mpeg"/>
      <itunes:duration>15:00</itunes:duration>
    </item>
    <item>
      <guid>ep-2</guid>
      <title>Episode Two</title>
      <link>https://pod.example.com/2</link>
      <pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.com/ep2.mp3" length="2048" type="audio/mpeg"/>
      <itunes:duration>12:30</itunes:duration>
    </item>
    <item>
      <guid>ep-3</guid>
      <title>Episode Three</title>
      <link>https://pod.example.com/3</link>
      <pubDate>Thu, 17 Dec 2026 10:00:00 GMT</pubDate>
      <enclosure url="https://cdn.example.com/ep3.mp3" length="2048" type="audio/mpeg"/>
      <itunes:duration>10:00</itunes:duration>
    </item>
  </channel>
</rss>`;
  const podcast = createPodcastConnector(async () => ({ status: 200, body: podFeed, url: 'https://pod.example.com/feed.xml' }));
  const service = new InternetService(dir, [podcast], { now: () => NOW });
  service.podcasts.start = async () => {};
  service.podcasts.fetcher = async () => { throw new Error('network disabled in test'); };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const source = service.sourceAdd({ connectorId: 'podcast', name: 'Craft Show', config: { url: 'https://pod.example.com/feed.xml' } });
  await service.sync(source.id);
  const [ep1, ep2, ep3] = service.itemList({ sourceId: source.id }).items;

  // Agent sees durationSeconds on podcast items_list.
  const gate = new AgentToolGate(service, { readable: ['podcast'] });
  const listed = await gate.call('items_list', { connectorId: 'podcast' });
  assert.equal(listed.status, 'ok');
  assert.equal(listed.data.items.find(i => i.id === ep1.id).durationSeconds, 900);

  // Replace empty Up Next with [ep2, ep1].
  const proposal = await gate.call('podcast_queue_plan', { mode: 'replace', episodeIds: [ep2.id, ep1.id] });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.level, 'outbound');
  const card = gate.describe('podcast_queue_plan', proposal.input);
  assert.match(card.title, /Replace Up Next with 2 episodes \(~28 min total\)/);
  assert.ok(card.changes.some(line => line.includes('cdn.example.com')));

  const applied = await gate.apply('podcast_queue_plan', proposal.input);
  assert.equal(applied.status, 'ok');
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [ep2.id, ep1.id]);

  // Append [ep1, ep3] deduplicates ep1 and only adds ep3.
  const appendProp = await gate.call('podcast_queue_plan', { mode: 'append', episodeIds: [ep1.id, ep3.id] });
  assert.equal(appendProp.status, 'pending');
  const appendCard = gate.describe('podcast_queue_plan', appendProp.input);
  assert.match(appendCard.title, /Add 1 episode to Up Next/);
  const appendApplied = await gate.apply('podcast_queue_plan', appendProp.input);
  assert.equal(appendApplied.status, 'ok');
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [ep2.id, ep1.id, ep3.id]);

  // Replace non-empty queue with downloaded [ep1]: lowers to one_click, discloses dropped count, clears old SQL rows, and supports Undo!
  mkdirSync(join(dir, 'podcast-media'), { recursive: true });
  const mediaName = '11111111-1111-4111-8111-111111111111.media';
  writeFileSync(join(dir, 'podcast-media', mediaName), Buffer.from('ID3fake-mp3-bytes'));
  service.store.db.prepare('INSERT INTO podcast_episodes(item_id, file, bytes, mime, downloaded_at, duration) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET file = excluded.file, bytes = excluded.bytes, mime = excluded.mime, downloaded_at = excluded.downloaded_at, duration = excluded.duration')
    .run(ep1.id, mediaName, 17, 'audio/mpeg', new Date(NOW).toISOString(), 900);
  const replaceProp = await gate.call('podcast_queue_plan', { mode: 'replace', episodeIds: [ep1.id] });
  assert.equal(replaceProp.status, 'pending');
  assert.equal(replaceProp.level, 'one_click');
  const replaceCard = gate.describe('podcast_queue_plan', replaceProp.input);
  assert.ok(replaceCard.changes.some(line => /Removes 2 episodes currently in Up Next/.test(line)));
  const replaceApplied = await gate.apply('podcast_queue_plan', replaceProp.input);
  assert.equal(replaceApplied.status, 'ok');
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [ep1.id], 'old queued rows cleared cleanly');
  const queuedRows = service.store.db.prepare('SELECT COUNT(*) AS n FROM podcast_episodes WHERE queue_position IS NOT NULL').get();
  assert.equal(Number(queuedRows.n), 1, 'no lingering duplicate queue_position rows');
  assert.ok(replaceApplied.data.undo, 'replace returns undo handle');
  service.undo(replaceApplied.data.undo);
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [ep2.id, ep1.id, ep3.id], 'Undo restores previous Up Next');

  // podcast_quote_note binds transcript digest and preserves citation.
  assert.equal((await gate.call('podcast_quote_note', { id: ep1.id, startSeconds: 10, endSeconds: 30 })).status, 'refused');
  service.store.podcasts.setTranscript(ep1.id, {
    origin: 'local',
    createdAt: new Date(NOW).toISOString(),
    segments: [
      { start: 0, end: 10, text: 'Welcome back everyone.' },
      { start: 10, end: null, text: 'Good tools disappear into your workflow.' },
      { start: 25, end: 40, text: 'That is the craft principle.' },
    ],
  });
  const quoteProp = await gate.call('podcast_quote_note', { id: ep1.id, startSeconds: 12, endSeconds: 20, commentary: 'Key takeaway on UX.' });
  assert.equal(quoteProp.status, 'pending');
  assert.equal(quoteProp.level, 'one_click');
  // Re-transcribing invalidates the bound proposal!
  service.store.podcasts.setTranscript(ep1.id, {
    origin: 'local',
    createdAt: new Date(NOW + 1000).toISOString(),
    segments: [
      { start: 10, end: 25, text: 'Changed transcript text.' },
    ],
  });
  assert.equal((await gate.apply('podcast_quote_note', quoteProp.input)).status, 'refused');

  // Fresh proposal saves cleanly with citation intact.
  const freshQuote = await gate.call('podcast_quote_note', { id: ep1.id, startSeconds: 10, endSeconds: 25, commentary: 'Updated note.' });
  const savedQuote = await gate.apply('podcast_quote_note', freshQuote.input);
  assert.equal(savedQuote.status, 'ok');
  const note = service.noteRead(savedQuote.data.id);
  assert.match(note.body, /Updated note\./);
  assert.match(note.body, /Changed transcript text\./);
  assert.match(note.body, new RegExp(`item:${ep1.id}@10\\b`));
});

test('Library Gardener: sources_audit hides unshared/errors and sources_tune enforces social favorites, spoken folders, and pause-only', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-p5-garden-'));
  const service = new InternetService(dir, [createRssConnector(), createYoutubeConnector(), createBlueskyConnector()], { now: () => NOW });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const noisy = service.sourceAdd({ connectorId: 'rss', name: 'Noisy Wire', config: { url: 'https://noisy.example.com/rss' } });
  const stale = service.sourceAdd({ connectorId: 'rss', name: 'Quiet Blog', config: { url: 'https://quiet.example.com/rss' } });
  const person = service.sourceAdd({ connectorId: 'bluesky', name: 'Avery', config: { actor: 'avery.bsky.social' } });
  const hiddenYt = service.sourceAdd({ connectorId: 'youtube', name: 'Hidden YT', config: { channelId: 'UC1234567890123456789012' } });
  service.store.db.prepare('UPDATE sources SET last_error = ? WHERE id = ?').run('SECRET_PROVIDER_ERROR_BODY', stale.id);

  const writeItem = (sourceId, ext, kind, pubIso, read, saved) => {
    service.store.db.prepare('INSERT INTO items(id, source_id, external_id, kind, title, url, published_at, fetched_at, is_read, is_saved) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`item-${ext}`, sourceId, ext, kind, `Title ${ext}`, `https://example.com/${ext}`, pubIso, pubIso, read ? 1 : 0, saved ? 1 : 0);
  };
  for (let i = 0; i < 4; i += 1) writeItem(noisy.id, `n${i}`, 'article', '2026-12-19T00:00:00Z', false, false);
  writeItem(stale.id, 's1', 'article', '2026-08-01T00:00:00Z', true, true);
  writeItem(hiddenYt.id, 'y1', 'video', '2026-12-19T00:00:00Z', false, false);

  const gate = new AgentToolGate(service, { readable: ['rss', 'bluesky'] });
  const audit = await gate.call('sources_audit', { sort: 'unread', staleDays: 60 });
  assert.equal(audit.status, 'ok');
  assert.equal(audit.data.total, 3, 'hidden YouTube source excluded');
  assert.equal(audit.data.summary.totalUnread, 4);
  assert.equal(audit.data.items[0].id, noisy.id);
  const staleRow = audit.data.items.find(r => r.id === stale.id);
  assert.equal(staleRow.readRate, 100);
  assert.equal(staleRow.hasError, true);
  assert.equal(JSON.stringify(audit.data).includes('SECRET_PROVIDER_ERROR_BODY'), false, 'raw provider error never leaks');

  // sources_tune rejects enabled: true, unshared sources, and favorite on RSS sources.
  assert.equal(gate.decide('sources_tune', { changes: [{ id: noisy.id, enabled: true }] }).action, 'refuse');
  assert.equal((await gate.call('sources_tune', { changes: [{ id: hiddenYt.id, pause: true }] })).status, 'refused');
  assert.equal((await gate.call('sources_tune', { changes: [{ id: stale.id, favorite: true }] })).status, 'refused');

  // Folder name must be spoken in the person's message.
  const unspokenFolder = await gate.call('sources_tune', { changes: [{ id: noisy.id, folder: 'SecretFolder' }] }, { said: 'Tidy up my feeds', latest: 'Tidy up my feeds', readStrangers: true });
  assert.equal(unspokenFolder.status, 'refused');

  // Valid batch tune with spoken folder + pause + weight + social favorite.
  const tunedProp = await gate.call('sources_tune', {
    changes: [
      { id: noisy.id, pause: true, weight: 0.5 },
      { id: stale.id, folder: 'Archive' },
      { id: person.id, favorite: true },
    ],
  }, { said: 'Move Quiet Blog to Archive, favorite Avery, and pause Noisy Wire', latest: 'Move Quiet Blog to Archive, favorite Avery, and pause Noisy Wire', readStrangers: true });
  assert.equal(tunedProp.status, 'pending');
  assert.equal(tunedProp.level, 'review');
  const tunedCard = gate.describe('sources_tune', tunedProp.input);
  assert.match(tunedCard.title, /Tune 3 sources/);
  assert.ok(tunedCard.changes.some(line => line.includes('Noisy Wire') && line.includes('pause')));
  assert.ok(tunedCard.changes.some(line => line.includes('Avery') && line.includes('favorite')));
  const applied = await gate.apply('sources_tune', tunedProp.input);
  assert.equal(applied.status, 'ok');
  assert.equal(service.sourceRead(noisy.id).enabled, false);
  assert.equal(service.sourceRead(noisy.id).weight, 0.5);
  assert.equal(service.sourceRead(stale.id).folder, 'Archive');
  assert.equal(service.store.sourceFacts([person.id]).get(person.id).favorite, true);
});

test('Personal Audio Briefings: OpenAI/ElevenLabs, bound digest, HTTP 201/idempotency/errors/range/DELETE, and disk cleanup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-p5-audio-'));
  const service = new InternetService(dir, [], { now: () => NOW });
  await service.credentialUsePrivateFiles();
  const agentToken = 'synthetic-phase5-audio-token';
  const server = createWebServer(service, { agent: { service: new Agent(service, { runtimes: [] }), token: agentToken } });
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();

  const request = (path, { method = 'GET', json, headers = {} } = {}) => new Promise((resolve, reject) => {
    const body = json === undefined ? undefined : JSON.stringify(json);
    const req = http.request({
      hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, agent: false,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const type = res.headers['content-type'] ?? '';
        const data = type.includes('json') && raw.length ? JSON.parse(raw.toString('utf8')) : undefined;
        resolve({ status: res.statusCode, headers: res.headers, raw, data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });

  const spoken = noteToSpokenText('Morning Briefing', '## Headlines\n\n**Big launch** today (item:abc-123, item:def-456@42.5). Read [the post](https://example.com).');
  assert.equal(spoken, 'Morning Briefing.\n\nHeadlines\n\nBig launch today . Read the post.');

  const note = service.noteSave({ title: 'Daily Digest', body: 'Three stories worth your time today (item:abc).' }, 'agent');
  const gate = new AgentToolGate(service, { readable: ['rss'] });

  // Without a speech key, note_to_audio refuses and HTTP returns 409 not_set_up.
  assert.equal((await gate.call('note_to_audio', { id: note.id })).status, 'refused');
  const noKeyRes = await request(`/notes/${note.id}/audio`, {
    method: 'POST', json: {},
    headers: { 'x-fn-internet': '1', 'x-fn-internet-agent': agentToken },
  });
  assert.equal(noKeyRes.status, 409);
  assert.equal(noKeyRes.data.code, 'not_set_up');

  // Configure synthetic OpenAI + ElevenLabs keys and mock speechSynthesizer.
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-555555');
  service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-555555');
  const fakeMp3 = Buffer.from('ID3-SYNTHETIC-BRIEFING-MP3-BYTES-0123456789');
  const fakeWav = Buffer.concat([Buffer.from('RIFF$\x00\x00\x00WAVEfmt '), Buffer.alloc(32, 0x01)]);
  let synthCalls = 0;
  let customSynth = null;
  service.speechSynthesizer = async opts => {
    synthCalls += 1;
    if (customSynth) return customSynth(opts);
    return opts.provider === 'openai'
      ? { bytes: fakeWav, mime: 'audio/wav' }
      : { bytes: fakeMp3, mime: 'audio/mpeg' };
  };

  // After reading strangers' text, note_to_audio is refused.
  assert.equal((await gate.call('note_to_audio', { id: note.id }, { said: 'Read this aloud', latest: 'Read this aloud', readStrangers: true })).status, 'refused');

  // ElevenLabs cost card includes dollar ceiling and pins digest/provider/voice.
  const elProp = await gate.call('note_to_audio', { id: note.id, provider: 'elevenlabs' }, { said: 'Make audio', latest: 'Make audio', readStrangers: false });
  assert.equal(elProp.status, 'pending');
  assert.equal(elProp.level, 'cost');
  assert.ok(elProp.input.digest);
  const elCard = gate.describe('note_to_audio', elProp.input);
  assert.match(elCard.changes.join(' '), /ElevenLabs/);
  assert.match(elCard.changes.join(' '), /at most \$0\.0\d/);

  // Editing the note invalidates the bound digest!
  service.noteSave({ id: note.id, title: 'Daily Digest', body: 'Edited note body.' }, 'person');
  assert.equal((await gate.apply('note_to_audio', elProp.input)).status, 'refused');

  // HTTP POST 201 + Idempotency-Key replay!
  const authHeaders = { 'x-fn-internet': '1', 'x-fn-internet-agent': agentToken };
  const post1 = await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai', voice: 'marin' }, headers: { ...authHeaders, 'idempotency-key': 'audio-key-1' } });
  assert.equal(post1.status, 201);
  assert.equal(post1.data.provider, 'openai');
  assert.equal(post1.data.mime, 'audio/wav');
  assert.equal(synthCalls, 1);
  const postReplay = await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai', voice: 'marin' }, headers: { ...authHeaders, 'idempotency-key': 'audio-key-1' } });
  assert.equal(postReplay.status, 201);
  assert.equal(postReplay.headers['idempotent-replayed'], 'true');
  assert.equal(synthCalls, 1, 'replayed idempotency key did not call provider twice');

  // Provider error mapping: 429 rate_limited and 502 provider_failed.
  customSynth = async () => { throw new ProviderBusyError('Rate limited.', 429); };
  const busyRes = await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(busyRes.status, 429);
  assert.equal(busyRes.data.code, 'rate_limited');

  customSynth = async () => { throw new ProviderRefusedError('Bad key.', 401); };
  const refusedRes = await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(refusedRes.status, 502);
  assert.equal(refusedRes.data.code, 'provider_failed');

  // Concurrent synthesis returns 409 busy.
  let release;
  customSynth = () => new Promise(resolve => { release = () => resolve({ bytes: fakeMp3, mime: 'audio/mpeg' }); });
  const inFlight = request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'elevenlabs' }, headers: authHeaders });
  while (!release) await new Promise(r => setTimeout(r, 5));
  const concurrent = await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(concurrent.status, 409);
  assert.equal(concurrent.data.code, 'busy');
  release();
  assert.equal((await inFlight).status, 201);
  customSynth = null;

  // Meta, GET, Range 206, invalid Range 416, and HEAD work cleanly.
  const meta = await request(`/notes/${note.id}/audio/meta`);
  assert.equal(meta.status, 200);
  assert.equal(meta.data.audio.provider, 'elevenlabs');
  assert.deepEqual(meta.data.providers, ['openai', 'elevenlabs']);

  const full = await request(`/notes/${note.id}/audio`);
  assert.equal(full.status, 200);
  assert.deepEqual(full.raw, fakeMp3);
  const partial = await request(`/notes/${note.id}/audio`, { headers: { range: 'bytes=0-9' } });
  assert.equal(partial.status, 206);
  assert.deepEqual(partial.raw, fakeMp3.subarray(0, 10));
  assert.equal((await request(`/notes/${note.id}/audio`, { headers: { range: 'bytes=999-1000' } })).status, 416);
  assert.equal((await request(`/notes/${note.id}/audio`, { method: 'HEAD' })).status, 200);

  // Tailnet or missing agent token cannot POST or DELETE audio.
  const remotePost = await request(`/notes/${note.id}/audio`, { method: 'POST', json: {}, headers: { 'x-fn-internet': '1', 'x-forwarded-for': '100.64.0.1', ...device } });
  assert.equal(remotePost.status, 403);
  assert.equal(remotePost.data.code, 'this_computer_only');

  // Authorized DELETE removes the audio files on disk and returns { deleted: true }, then { deleted: false }.
  const audioDir = join(dir, 'audio', 'briefings');
  assert.equal(readdirSync(audioDir).length, 2, 'mp3 and json present before delete');
  assert.equal(service.noteRead(note.id).hasAudio, true);
  assert.equal(service.noteList({ limit: 10 }).items.find(entry => entry.id === note.id)?.hasAudio, true);

  // note_audio_delete tool proposes a one_click removal card and deletes audio on apply while keeping the note.
  const delProp = await gate.call('note_audio_delete', { id: note.id });
  assert.equal(delProp.status, 'pending');
  assert.equal(delProp.level, 'one_click');
  const delApplied = await gate.apply('note_audio_delete', delProp.input);
  assert.equal(delApplied.status, 'ok');
  assert.equal(readdirSync(audioDir).length, 0, 'note_audio_delete removes mp3 and json on disk');
  assert.equal(service.noteRead(note.id).hasAudio, undefined);
  assert.equal((await gate.call('note_audio_delete', { id: note.id })).status, 'refused');

  // Re-generate via HTTP and verify HTTP DELETE as well.
  await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(readdirSync(audioDir).length, 2);
  const del1 = await request(`/notes/${note.id}/audio`, { method: 'DELETE', headers: authHeaders });
  assert.equal(del1.status, 200);
  assert.deepEqual(del1.data, { deleted: true });
  assert.equal(readdirSync(audioDir).length, 0, 'both mp3 and json removed on DELETE');
  const del2 = await request(`/notes/${note.id}/audio`, { method: 'DELETE', headers: authHeaders });
  assert.equal(del2.status, 200);
  assert.deepEqual(del2.data, { deleted: false });

  // Regenerate, then verify noteSave invalidates stale audio AND noteDelete cleans up files on disk!
  await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(readdirSync(audioDir).length, 2);
  service.noteSave({ id: note.id, title: 'Daily Digest', body: 'Updated again.' }, 'person');
  assert.equal(readdirSync(audioDir).length, 0, 'editing note removes stale audio files on disk');

  await request(`/notes/${note.id}/audio`, { method: 'POST', json: { provider: 'openai' }, headers: authHeaders });
  assert.equal(readdirSync(audioDir).length, 2);
  service.noteDelete(note.id);
  assert.equal(readdirSync(audioDir).length, 0, 'deleting note removes audio files on disk');
});
