import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InternetService } from '../dist/core/service.js';
import { Agent } from '../dist/core/agent.js';
import { AgentToolGate } from '../dist/core/tools.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { parseYoutubeChapters } from '../dist/core/youtube-chapters.js';
import { noteToSpokenText } from '../dist/core/briefing-audio.js';
import { otherDevice } from './fixtures/other-device.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');

test('parseYoutubeChapters extracts monotonically ordered chapters and rejects single/noisy timestamps', () => {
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
});

test('YouTube Atom feed and Data API preserve full descriptions with chapters in item_texts and expose chapters on item_read', async t => {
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
  const yt = createYoutubeConnector(async () => ({ status: 200, body: ytAtom, url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012' }));
  const service = new InternetService(dir, [yt], { now: () => NOW });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const source = service.sourceAdd({ connectorId: 'youtube', name: 'Systems Channel', config: { channelId: 'UC1234567890123456789012' } });
  await service.sync(source.id);
  const item = service.itemList({ sourceId: source.id }).items[0];
  assert.ok(item, 'video synced');
  assert.equal(item.kind, 'video');
  assert.equal(item.hasText, true, 'full media:description saved to item_texts');
  assert.equal(Boolean(item.textWhole), false, 'video description is never marked whole article');

  // Agent with YouTube shared gets chapters and full description on item_read.
  const gate = new AgentToolGate(service, { readable: ['rss', 'youtube'] });
  const read = await gate.call('item_read', { id: item.id });
  assert.equal(read.status, 'ok');
  assert.equal(read.data.textWhole, false);
  assert.deepEqual(read.data.chapters, [
    { seconds: 0, label: '0:00', title: 'Introduction' },
    { seconds: 270, label: '04:30', title: 'B-Tree pages' },
    { seconds: 1125, label: '18:45', title: 'Write-Ahead Logging' },
  ]);

  // Program/MCP context (hidden set) gets neither chapters nor whole text.
  const programGate = new AgentToolGate(service, { readable: ['rss', 'youtube'], hidden: ['site', 'saved-page'] });
  const programRead = await programGate.call('item_read', { id: item.id });
  assert.equal(programRead.status, 'ok');
  assert.equal('chapters' in programRead.data, false);
  assert.equal('text' in programRead.data, false);
});

test('Smart Podcast DJ: durationSeconds, podcast_queue_plan, and podcast_quote_note', async t => {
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
  </channel>
</rss>`;
  const podcast = createPodcastConnector(async () => ({ status: 200, body: podFeed, url: 'https://pod.example.com/feed.xml' }));
  const service = new InternetService(dir, [podcast], { now: () => NOW });
  // Prevent background downloads from hitting the network during test.
  service.podcasts.fetcher = async () => { throw new Error('network disabled in test'); };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const source = service.sourceAdd({ connectorId: 'podcast', name: 'Craft Show', config: { url: 'https://pod.example.com/feed.xml' } });
  await service.sync(source.id);
  const episodes = service.itemList({ sourceId: source.id }).items;
  assert.equal(episodes.length, 2);
  const [ep1, ep2] = episodes;

  // Agent sees durationSeconds on podcast items_list; program context does not.
  const gate = new AgentToolGate(service, { readable: ['podcast'] });
  const listed = await gate.call('items_list', { connectorId: 'podcast' });
  assert.equal(listed.status, 'ok');
  assert.equal(listed.data.items.find(i => i.id === ep1.id).durationSeconds, 900);
  assert.equal(listed.data.items.find(i => i.id === ep2.id).durationSeconds, 750);

  // podcast_queue_plan proposes outbound card when audio is not downloaded yet.
  const proposal = await gate.call('podcast_queue_plan', { mode: 'replace', episodeIds: [ep2.id, ep1.id] });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.level, 'outbound');
  const card = gate.describe('podcast_queue_plan', proposal.input);
  assert.match(card.title, /Replace Up Next with 2 episodes \(~28 min total\)/);
  assert.ok(card.changes.some(line => line.includes('cdn.example.com')));

  // Applying the bound plan sets exact Up Next order.
  const applied = await gate.apply('podcast_queue_plan', proposal.input);
  assert.equal(applied.status, 'ok');
  assert.deepEqual(service.podcasts.upNext().items.map(row => row.id), [ep2.id, ep1.id]);

  // Re-applying with a stale token is refused after queue changed.
  const stale = await gate.apply('podcast_queue_plan', proposal.input);
  assert.equal(stale.status, 'refused');

  // If all episodes are already downloaded, level lowers to one_click.
  mkdirSync(join(dir, 'podcast-media'), { recursive: true });
  const mediaName = '11111111-1111-4111-8111-111111111111.media';
  const audioFile = join(dir, 'podcast-media', mediaName);
  service.podcasts.start = async () => {};
  writeFileSync(audioFile, Buffer.from('ID3fake-mp3-bytes'));
  service.store.db.prepare('INSERT INTO podcast_episodes(item_id, file, bytes, mime, downloaded_at, duration) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET file = excluded.file, bytes = excluded.bytes, mime = excluded.mime, downloaded_at = excluded.downloaded_at, duration = excluded.duration')
    .run(ep1.id, mediaName, 17, 'audio/mpeg', new Date(NOW).toISOString(), 900);
  const localPlan = await gate.call('podcast_queue_plan', { mode: 'replace', episodeIds: [ep1.id] });
  assert.equal(localPlan.status, 'pending');
  assert.equal(localPlan.level, 'one_click');

  // podcast_quote_note refuses without transcript, then saves verified timestamped quote once transcript exists.
  assert.equal((await gate.call('podcast_quote_note', { id: ep1.id, startSeconds: 10, endSeconds: 30 })).status, 'refused');
  service.store.podcasts.setTranscript(ep1.id, {
    origin: 'local',
    createdAt: new Date(NOW).toISOString(),
    segments: [
      { start: 0, end: 10, text: 'Welcome back everyone.' },
      { start: 10, end: 25, text: 'Good tools disappear into your workflow.' },
      { start: 25, end: 40, text: 'That is the craft principle.' },
    ],
  });
  const quoteProp = await gate.call('podcast_quote_note', { id: ep1.id, startSeconds: 12, endSeconds: 30, commentary: 'Key takeaway on UX.' });
  assert.equal(quoteProp.status, 'pending');
  assert.equal(quoteProp.level, 'one_click');
  const quoteSaved = await gate.apply('podcast_quote_note', quoteProp.input);
  assert.equal(quoteSaved.status, 'ok');
  const note = service.noteRead(quoteSaved.data.id);
  assert.match(note.body, /Key takeaway on UX\./);
  assert.match(note.body, /Good tools disappear into your workflow\./);
  assert.match(note.body, new RegExp(`item:${ep1.id}@10\\b`));
});

test('Library Gardener: sources_audit hides unshared/errors and sources_tune enforces spoken folders and pause-only', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-p5-garden-'));
  const service = new InternetService(dir, [createRssConnector(), createYoutubeConnector()], { now: () => NOW });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });

  const noisy = service.sourceAdd({ connectorId: 'rss', name: 'Noisy Wire', config: { url: 'https://noisy.example.com/rss' } });
  const stale = service.sourceAdd({ connectorId: 'rss', name: 'Quiet Blog', config: { url: 'https://quiet.example.com/rss' } });
  const hiddenYt = service.sourceAdd({ connectorId: 'youtube', name: 'Hidden YT', config: { channelId: 'UC1234567890123456789012' } });
  service.store.db.prepare('UPDATE sources SET last_error = ? WHERE id = ?').run('SECRET_PROVIDER_ERROR_BODY', stale.id);

  // Seed items: noisy has 4 unread, stale has 1 old saved & read item.
  const writeItem = (sourceId, ext, kind, pubIso, read, saved) => {
    service.store.db.prepare('INSERT INTO items(id, source_id, external_id, kind, title, url, published_at, fetched_at, is_read, is_saved) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`item-${ext}`, sourceId, ext, kind, `Title ${ext}`, `https://example.com/${ext}`, pubIso, pubIso, read ? 1 : 0, saved ? 1 : 0);
  };
  for (let i = 0; i < 4; i += 1) writeItem(noisy.id, `n${i}`, 'article', '2026-12-19T00:00:00Z', false, false);
  writeItem(stale.id, 's1', 'article', '2026-08-01T00:00:00Z', true, true);
  writeItem(hiddenYt.id, 'y1', 'video', '2026-12-19T00:00:00Z', false, false);

  const gate = new AgentToolGate(service, { readable: ['rss'] });
  const audit = await gate.call('sources_audit', { sort: 'unread', staleDays: 60 });
  assert.equal(audit.status, 'ok');
  assert.equal(audit.data.total, 2, 'hidden YouTube source excluded');
  assert.equal(audit.data.summary.totalUnread, 4);
  assert.equal(audit.data.summary.staleSources, 1);
  assert.equal(audit.data.items[0].id, noisy.id);
  assert.equal(audit.data.items[0].readRate, 0);
  const staleRow = audit.data.items.find(r => r.id === stale.id);
  assert.equal(staleRow.readRate, 100);
  assert.equal(staleRow.savedItems, 1);
  assert.equal(staleRow.hasError, true);
  assert.equal(JSON.stringify(audit.data).includes('SECRET_PROVIDER_ERROR_BODY'), false, 'raw provider error never leaks');

  // sources_tune rejects unknown fields like enabled: true.
  assert.equal(gate.decide('sources_tune', { changes: [{ id: noisy.id, enabled: true }] }).action, 'refuse');
  // sources_tune rejects unshared source.
  assert.equal((await gate.call('sources_tune', { changes: [{ id: hiddenYt.id, pause: true }] })).status, 'refused');
  // Folder name must be spoken in the person's message.
  const unspokenFolder = await gate.call('sources_tune', { changes: [{ id: noisy.id, folder: 'SecretFolder' }] }, { said: 'Tidy up my feeds', latest: 'Tidy up my feeds', readStrangers: true });
  assert.equal(unspokenFolder.status, 'refused');

  // Valid batch tune with spoken folder + pause + weight.
  const tunedProp = await gate.call('sources_tune', {
    changes: [
      { id: noisy.id, pause: true, weight: 0.5 },
      { id: stale.id, folder: 'Archive', favorite: true },
    ],
  }, { said: 'Move Quiet Blog to Archive and pause Noisy Wire', latest: 'Move Quiet Blog to Archive and pause Noisy Wire', readStrangers: true });
  assert.equal(tunedProp.status, 'pending');
  assert.equal(tunedProp.level, 'review');
  const tunedCard = gate.describe('sources_tune', tunedProp.input);
  assert.match(tunedCard.title, /Tune 2 sources/);
  assert.ok(tunedCard.changes.some(line => line.includes('Noisy Wire') && line.includes('pause')));
  const applied = await gate.apply('sources_tune', tunedProp.input);
  assert.equal(applied.status, 'ok');
  assert.equal(service.sourceRead(noisy.id).enabled, false);
  assert.equal(service.sourceRead(noisy.id).weight, 0.5);
  assert.equal(service.sourceRead(stale.id).folder, 'Archive');
  assert.equal(service.store.sourceFacts([stale.id]).get(stale.id).favorite, true);
});

test('Personal Audio Briefings: noteToSpokenText, note_to_audio cost gate, HTTP streaming/range/auth, and delete cleanup', async t => {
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

  // Spoken text strips citations and markdown cleanly.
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

  // Configure synthetic OpenAI key and mock speechSynthesizer.
  service.credentialSet('openai.apiKey', 'synthetic-openai-key-555555');
  const fakeMp3 = Buffer.from('ID3-SYNTHETIC-BRIEFING-MP3-BYTES-0123456789');
  const synthCalls = [];
  service.speechSynthesizer = async opts => {
    synthCalls.push(opts);
    return { bytes: fakeMp3, mime: 'audio/mpeg' };
  };

  // After reading strangers' text, note_to_audio is refused (confirm: 'cost' has no afterReading).
  const afterReading = await gate.call('note_to_audio', { id: note.id }, { said: 'Read this aloud', latest: 'Read this aloud', readStrangers: true });
  assert.equal(afterReading.status, 'refused');

  // Clean chat proposes cost card showing provider, voice, chars, and cost estimate.
  const cleanProp = await gate.call('note_to_audio', { id: note.id, provider: 'openai', voice: 'nova' }, { said: 'Make an audio briefing', latest: 'Make an audio briefing', readStrangers: false });
  assert.equal(cleanProp.status, 'pending');
  assert.equal(cleanProp.level, 'cost');
  const card = gate.describe('note_to_audio', cleanProp.input);
  assert.match(card.changes.join(' '), /OpenAI/);
  assert.match(card.changes.join(' '), /nova/);

  // Applying generates and stores the MP3 locally.
  const applied = await gate.apply('note_to_audio', cleanProp.input);
  assert.equal(applied.status, 'ok');
  assert.equal(synthCalls.length, 1);
  assert.equal(synthCalls[0].provider, 'openai');
  assert.equal(synthCalls[0].text.includes('item:abc'), false);

  // Meta endpoint returns stored audio metadata + configured providers.
  const meta = await request(`/notes/${note.id}/audio/meta`);
  assert.equal(meta.status, 200);
  assert.equal(meta.data.audio.provider, 'openai');
  assert.equal(meta.data.audio.bytes, fakeMp3.length);
  assert.deepEqual(meta.data.providers, ['openai']);

  // Streaming GET, Range 206, invalid Range 416, and HEAD work cleanly.
  const full = await request(`/notes/${note.id}/audio`);
  assert.equal(full.status, 200);
  assert.equal(full.headers['content-type'], 'audio/mpeg');
  assert.deepEqual(full.raw, fakeMp3);

  const partial = await request(`/notes/${note.id}/audio`, { headers: { range: 'bytes=0-9' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers['content-range'], `bytes 0-9/${fakeMp3.length}`);
  assert.deepEqual(partial.raw, fakeMp3.subarray(0, 10));

  const badRange = await request(`/notes/${note.id}/audio`, { headers: { range: 'bytes=999-1000' } });
  assert.equal(badRange.status, 416);

  const head = await request(`/notes/${note.id}/audio`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);

  // Tailnet or missing agent token cannot POST or DELETE audio.
  const remotePost = await request(`/notes/${note.id}/audio`, {
    method: 'POST', json: {},
    headers: { 'x-fn-internet': '1', 'x-forwarded-for': '100.64.0.1', ...device },
  });
  assert.equal(remotePost.status, 403);
  assert.equal(remotePost.data.code, 'this_computer_only');

  const noTokenDel = await request(`/notes/${note.id}/audio`, {
    method: 'DELETE',
    headers: { 'x-fn-internet': '1' },
  });
  assert.equal(noTokenDel.status, 403);
  assert.equal(noTokenDel.data.code, 'this_computer_only');

  // Deleting the note removes its audio file cleanly.
  service.noteDelete(note.id);
  const audioDir = join(dir, 'audio', 'briefings');
  assert.equal(existsSync(audioDir), true);
  assert.equal((await request(`/notes/${note.id}/audio`)).status, 404);
});
