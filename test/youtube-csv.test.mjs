import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseYouTubeSubscriptionsCsv, MAX_YOUTUBE_CSV_CHANNELS } from '../dist/core/youtube-csv.js';
import { youtubeConnector } from '../dist/connectors/youtube.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const ID1 = 'UC1234567890123456789012';
const ID2 = 'UCabcdefghijklmnopqrstuv';
const ID3 = 'UC-_0123456789abcdefghij';
const TOKEN = 'b'.repeat(43);

test('parseYouTubeSubscriptionsCsv handles Google Takeout BOM, CRLF, quoted commas/quotes, duplicates, and invalid rows', () => {
  const csv = [
    '\uFEFFChannel Id,Channel Url,Channel Title',
    `${ID1},http://www.youtube.com/channel/${ID1},"Smith, Jane"`,
    `${ID2},https://www.youtube.com/channel/${ID2},"The ""Best"" Show"`,
    `${ID1},https://www.youtube.com/channel/${ID1},Duplicate Name`,
    `not-a-channel,https://example.com/nope,Bad Row`,
    `,https://www.youtube.com/channel/${ID3},   `,
    '',
  ].join('\r\n');

  const parsed = parseYouTubeSubscriptionsCsv(csv);
  assert.deepEqual(parsed.channels, [
    { channelId: ID1, name: 'Smith, Jane' },
    { channelId: ID2, name: 'The "Best" Show' },
    { channelId: ID3, name: ID3 },
  ]);
  assert.equal(parsed.repeated, 1);
  assert.equal(parsed.skipped, 1);
});

test('parseYouTubeSubscriptionsCsv supports localized Takeout headers and headerless CSVs', () => {
  const german = [
    'Kanal-ID,Kanal-URL,Kanaltitel',
    `${ID1},https://www.youtube.com/channel/${ID1},Technik Kanal`,
    `${ID2},https://www.youtube.com/channel/${ID2},Nachrichten`,
  ].join('\n');
  assert.deepEqual(parseYouTubeSubscriptionsCsv(german).channels, [
    { channelId: ID1, name: 'Technik Kanal' },
    { channelId: ID2, name: 'Nachrichten' },
  ]);

  const headerless = `${ID1},https://www.youtube.com/channel/${ID1},First Channel\n${ID2},https://www.youtube.com/channel/${ID2},Second Channel`;
  assert.deepEqual(parseYouTubeSubscriptionsCsv(headerless).channels, [
    { channelId: ID1, name: 'First Channel' },
    { channelId: ID2, name: 'Second Channel' },
  ]);
});

test('parseYouTubeSubscriptionsCsv rejects empty, non-YouTube, or oversized files', () => {
  assert.throws(() => parseYouTubeSubscriptionsCsv(''), /No YouTube channels/);
  assert.throws(() => parseYouTubeSubscriptionsCsv('Name,Email\nAlice,alice@example.com'), /No YouTube channels/);
  const tooMany = ['Channel Id,Channel Url,Channel Title', ...Array.from({ length: MAX_YOUTUBE_CSV_CHANNELS + 1 }, (_, i) => {
    const suffix = String(i).padStart(22, '0');
    return `UC${suffix},https://www.youtube.com/channel/UC${suffix},Channel ${i}`;
  })].join('\n');
  assert.throws(() => parseYouTubeSubscriptionsCsv(tooMany), /more than 2,000/);
});

test('POST /api/v1/library/subscriptions/import-youtube adds new channels, preserves existing ones, and enforces host + token gate', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-yt-csv-'))));
  const service = new InternetService(dir, [youtubeConnector]);
  const server = createWebServer(service, { agent: { service: new Agent(service, { runtimes: [] }), token: TOKEN } });
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();

  const call = (body, headers = {}) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/api/v1/library/subscriptions/import-youtube', method: 'POST', agent: false,
      headers: { 'x-fn-internet': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, data: text ? JSON.parse(text) : undefined });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });

  // Pre-existing paused channel with custom weight should stay untouched on import.
  const existing = service.sourceAdd({ connectorId: 'youtube', name: 'Already Followed', config: { channelId: ID1 }, weight: 4 });
  service.sourceUpdate(existing.id, { enabled: false });

  // Gate checks: no token -> 403; tailnet -> 403.
  assert.equal((await call({ channels: [{ channelId: ID2, name: 'Two' }] })).status, 403);
  assert.equal((await call({ channels: [{ channelId: ID2, name: 'Two' }] }, { 'x-forwarded-for': '100.64.0.1', ...device, 'x-fn-internet-agent': TOKEN })).status, 403);

  // Valid import on host with agent token: adds ID2 & ID3, skips ID1 and duplicate ID2 within the same batch.
  const first = await call({
    channels: [
      { channelId: ID1, name: 'Different Name' },
      { channelId: ID2, name: 'Channel Two' },
      { channelId: ID2, name: 'Channel Two Again' },
      { channelId: ID3, name: 'Channel Three' },
    ],
  }, { 'x-fn-internet-agent': TOKEN });
  assert.equal(first.status, 200);
  assert.equal(first.data.added, 2);
  assert.equal(first.data.existing, 2);
  assert.deepEqual(first.data.items.map(item => [item.channelId, item.status]), [
    [ID1, 'existing'],
    [ID2, 'added'],
    [ID2, 'existing'],
    [ID3, 'added'],
  ]);

  // Existing channel kept its name, weight, and paused state.
  const kept = service.sourceList({ connectorId: 'youtube' }).items.find(source => source.id === existing.id);
  assert.equal(kept.name, 'Already Followed');
  assert.equal(kept.weight, 4);
  assert.equal(kept.enabled, false);

  // Re-importing the same batch is idempotent.
  const second = await call({ channels: [{ channelId: ID2, name: 'Channel Two' }, { channelId: ID3, name: 'Channel Three' }] }, { 'x-fn-internet-agent': TOKEN });
  assert.equal(second.status, 200);
  assert.equal(second.data.added, 0);
  assert.equal(second.data.existing, 2);

  // Malformed channel ID is rejected with 400.
  const bad = await call({ channels: [{ channelId: 'not-a-uc-id', name: 'Bad' }] }, { 'x-fn-internet-agent': TOKEN });
  assert.equal(bad.status, 400);
});
