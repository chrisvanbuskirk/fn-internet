import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// Turning the background server on, Restart, an update, and quitting all wait for the server to close, and the app gives
// it 8 seconds. Nothing that isn't work may use any of them up.

/** Well under the 5 seconds Node keeps an answered connection for, and plenty for a slow machine. */
const SOON = 2_000;
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms); });

async function setup(t, prepare) {
  const root = mkdtempSync(join(tmpdir(), 'fn-close-'));
  const service = new InternetService(plainLibrary(join(root, 'library')), [
    { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.strictObject({ url: z.string() }), sync: async () => ({ items: [{ externalId: 'a', title: 'a', url: 'https://publisher.testsite.org/a', kind: 'article', publishedAt: new Date().toISOString(), summary: 'An episode.',
      podcast: { audioUrl: 'https://audio.testsite.org/a.mp3', mime: 'audio/mpeg', bytes: 1000, duration: 120, transcripts: [] } }] }) },
  ]);
  const made = await prepare?.(service);
  const server = createWebServer(service, {});
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const sockets = [];
  t.after(() => { for (const socket of sockets) socket.destroy(); server.closeAllConnections(); service.close(); rmSync(root, { recursive: true, force: true }); });
  const { port } = server.address();
  const connect = async (path, posted) => {
    const socket = net.connect(port, '127.0.0.1');
    sockets.push(socket);
    socket.on('error', () => {});
    await new Promise(resolve => { socket.once('connect', resolve); });
    if (path) socket.write(`${posted ? 'POST' : 'GET'} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${posted ?? '\r\n'}`);
    return socket;
  };
  const closing = async () => { const started = Date.now(); await closeWebServer(server); return Date.now() - started; };
  return { service, server, connect, closing, made };
}

test('a connection that has asked nothing yet does not hold up closing', async t => {
  const { connect, closing } = await setup(t);
  await connect();
  await pause(50);
  assert.ok(await closing() < SOON);
});

test('a request being answered gets its answer, and its connection is not kept for another', async t => {
  const { service, connect, closing } = await setup(t);
  let asked, answer;
  const inHand = new Promise(resolve => { asked = resolve; });
  service.blueskyStarterPacks = () => { asked(); return new Promise(resolve => { answer = () => resolve({ packs: [] }); }); };
  const body = '{"query":"news"}';
  const socket = await connect('/api/v1/bluesky/starter-packs/search', `X-Fn-Internet: 1\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
  let said = '';
  socket.on('data', chunk => { said += chunk; });
  const ended = new Promise(resolve => { socket.once('close', resolve); });
  await inHand;
  const took = closing();
  setTimeout(() => answer(), 200);
  assert.ok(await took < SOON);
  await ended;
  assert.match(said, /^HTTP\/1\.1 200 [^]*\{"packs":\[\]\}$/);
});

test('a picture that has not come yet does not hold up closing', async t => {
  const { service, connect, closing } = await setup(t);
  let asked;
  const inHand = new Promise(resolve => { asked = resolve; });
  service.catalogIcon = () => { asked(); return new Promise(() => {}); };
  const socket = await connect('/api/v1/catalog/any/icon');
  socket.resume();
  await inHand;
  assert.ok(await closing() < SOON);
});

test('an episode that is playing does not hold up closing', async t => {
  const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(40_000_000, 7)]);
  const { connect, closing, made } = await setup(t, async service => {
    service.sourceAdd({ connectorId: 'podcast', name: 'One', config: { url: 'https://publisher.testsite.org/one' } });
    await service.sync();
    const [item] = service.itemList({ limit: 1 }).items;
    service.podcasts.fetcher = async (_url, path) => { writeFileSync(path, audio, { mode: 0o600 }); return { bytes: audio.length, mime: 'audio/mpeg' }; };
    service.podcasts.queue(item.id, 'download');
    await service.podcasts.start();
    return item.id;
  });
  // A player reads a little ahead and then leaves the rest waiting.
  const socket = await connect(`/api/v1/podcasts/episodes/${made}/audio`);
  const first = await new Promise(resolve => { socket.once('data', chunk => { socket.pause(); resolve(String(chunk)); }); });
  assert.match(first, /^HTTP\/1\.1 200 /);
  await pause(50);
  assert.ok(await closing() < SOON);
});
