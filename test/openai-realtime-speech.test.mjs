import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import net from 'node:net';
import {
  OPENAI_DEFAULT_VOICE,
  OPENAI_REALTIME_MODEL,
  OPENAI_TTS_VOICES,
  RealtimeSpeechAccumulator,
  RealtimeSpeechError,
  checkRealtimeTranscript,
  looksLikeWav,
  pcm24kToWav,
  runRealtimeSpeechSocket,
  validateRealtimeSpeechText,
} from '../dist/connectors/openai-realtime-speech.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Encodes an unmasked server->client RFC 6455 frame (supports fragmentation via fin=false). */
function encodeServerFrame(opcode, payload, { fin = true, rsv = 0, masked = false } = {}) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const len = bytes.length;
  let headerLen = 2 + (masked ? 4 : 0);
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0) | (rsv << 4) | (opcode & 0x0f);
  let offset = 2;
  const maskBit = masked ? 0x80 : 0;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 0xffff) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = maskBit | 127;
    out.writeUInt32BE(Math.floor(len / 0x1_0000_0000), 2);
    out.writeUInt32BE(len >>> 0, 6);
    offset = 10;
  }
  if (masked) {
    const mask = Buffer.from([1, 2, 3, 4]);
    mask.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) out[offset + i] = bytes[i] ^ mask[i & 3];
  } else {
    bytes.copy(out, offset);
  }
  return out;
}

/** Decodes masked client->server RFC 6455 frames from a raw TCP buffer. */
function decodeClientFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buffer.length) break;
      len = buffer.readUInt32BE(pos + 4);
      pos += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    const payload = Buffer.allocUnsafe(len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      pos += 4;
      for (let i = 0; i < len; i += 1) payload[i] = buffer[pos + i] ^ mask[i & 3];
    } else {
      buffer.subarray(pos, pos + len).copy(payload);
    }
    frames.push({ opcode, masked, payload });
    offset = pos + len;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function startMockRealtimeServer(t, handler) {
  const server = net.createServer(socket => {
    let raw = Buffer.alloc(0);
    let upgraded = false;
    let wsHandler = null;
    socket.on('data', chunk => {
      raw = Buffer.concat([raw, chunk]);
      if (!upgraded) {
        const sep = raw.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = raw.subarray(0, sep).toString('latin1');
        raw = raw.subarray(sep + 4);
        const lines = head.split('\r\n');
        const headers = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(':');
          if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const accept = createHash('sha1').update(`${headers['sec-websocket-key'] ?? ''}${WS_GUID}`).digest('base64');
        upgraded = true;
        wsHandler = handler({ socket, requestLine: lines[0], headers, accept });
        if (!wsHandler) return;
      }
      if (wsHandler) {
        const { frames, rest } = decodeClientFrames(raw);
        raw = rest;
        for (const frame of frames) wsHandler(frame);
      }
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise(done => server.close(() => done())));
      resolve(server.address().port);
    });
  });
}

function connectLoopback(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => resolve(socket));
    socket.once('error', reject);
  });
}

test('OpenAI Realtime WebSocket performs handshake, handles fragmented frames and Ping/Pong, checks transcript, and builds valid 24kHz WAV', async t => {
  const pcmPart1 = Buffer.from([0x00, 0x00, 0x01, 0x00]);
  const pcmPart2 = Buffer.from([0xff, 0xff, 0x10, 0x00]);
  const receivedClientEvents = [];
  const receivedPongs = [];
  let handshakeSeen = null;

  const port = await startMockRealtimeServer(t, ({ socket, requestLine, headers, accept }) => {
    handshakeSeen = { requestLine, headers };
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      'latin1',
    );
    // Coalesce session.created right behind the 101 headers to verify leftover-byte handling.
    socket.write(encodeServerFrame(0x1, JSON.stringify({
      event_id: 'evt_1',
      type: 'session.created',
      session: { type: 'realtime', model: `${OPENAI_REALTIME_MODEL}-2026-10-01` },
    })));
    return frame => {
      assert.equal(frame.masked, true, 'client frames must be masked per RFC 6455');
      if (frame.opcode === 0xA) {
        receivedPongs.push(frame.payload.toString('utf8'));
        return;
      }
      if (frame.opcode !== 0x1) return;
      const msg = JSON.parse(frame.payload.toString('utf8'));
      receivedClientEvents.push(msg);
      if (msg.type === 'session.update') {
        socket.write(encodeServerFrame(0x9, 'ping-check'));
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_2',
          type: 'session.updated',
          session: {
            type: 'realtime',
            model: OPENAI_REALTIME_MODEL,
            output_modalities: ['audio'],
            tools: [],
            tool_choice: 'none',
            audio: {
              input: { turn_detection: null },
              output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'cedar' },
            },
          },
        })));
      } else if (msg.type === 'response.create') {
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_3',
          type: 'response.created',
          response: { id: 'resp_1' },
        })));
        // Send first audio delta across two fragmented WebSocket frames.
        const delta1 = JSON.stringify({
          event_id: 'evt_4',
          type: 'response.output_audio.delta',
          response_id: 'resp_1',
          item_id: 'item_1',
          output_index: 0,
          content_index: 0,
          delta: pcmPart1.toString('base64'),
        });
        const mid = Math.floor(delta1.length / 2);
        socket.write(encodeServerFrame(0x1, delta1.slice(0, mid), { fin: false }));
        socket.write(encodeServerFrame(0x0, delta1.slice(mid), { fin: true }));
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_5',
          type: 'response.output_audio.delta',
          response_id: 'resp_1',
          item_id: 'item_1',
          output_index: 0,
          content_index: 0,
          delta: pcmPart2.toString('base64'),
        })));
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_6',
          type: 'response.output_audio.done',
          response_id: 'resp_1',
          item_id: 'item_1',
          output_index: 0,
          content_index: 0,
        })));
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_7',
          type: 'response.output_audio_transcript.done',
          response_id: 'resp_1',
          item_id: 'item_1',
          output_index: 0,
          content_index: 0,
          transcript: 'Read 2 calm stories.',
        })));
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'evt_8',
          type: 'response.done',
          response: {
            id: 'resp_1',
            status: 'completed',
            usage: {
              input_tokens: 40,
              output_tokens: 120,
              total_tokens: 160,
              input_token_details: { text_tokens: 40, audio_tokens: 0, cached_tokens: 0 },
              output_token_details: { text_tokens: 10, audio_tokens: 110 },
            },
            output: [{
              id: 'item_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_audio', transcript: 'Read 2 calm stories.' }],
            }],
          },
        })));
      }
    };
  });

  const socket = await connectLoopback(port);
  const result = await runRealtimeSpeechSocket({
    socket,
    url: new URL(`wss://127.0.0.1:${port}/v1/realtime?model=${OPENAI_REALTIME_MODEL}`),
    apiKey: 'synthetic-realtime-key-1234',
    voice: 'cedar',
    text: 'Read two calm stories.',
    signal: AbortSignal.timeout(5_000),
  });

  assert.equal(handshakeSeen.requestLine, `GET /v1/realtime?model=${OPENAI_REALTIME_MODEL} HTTP/1.1`);
  assert.equal(handshakeSeen.headers.authorization, 'Bearer synthetic-realtime-key-1234');
  assert.deepEqual(receivedPongs, ['ping-check']);
  assert.equal(receivedClientEvents.length, 2);
  assert.equal(receivedClientEvents[0].session.model, OPENAI_REALTIME_MODEL);
  assert.equal(receivedClientEvents[0].session.audio.output.voice, 'cedar');
  assert.equal(receivedClientEvents[0].session.tool_choice, 'none');
  assert.equal(receivedClientEvents[1].response.conversation, 'none');
  assert.equal(receivedClientEvents[1].response.max_output_tokens, 4096);

  assert.equal(result.mime, 'audio/wav');
  assert.equal(looksLikeWav(result.bytes), true);
  assert.equal(result.bytes.length, 44 + 8);
  assert.equal(result.bytes.readUInt32LE(24), 24_000);
  assert.deepEqual(result.bytes.subarray(44), Buffer.concat([pcmPart1, pcmPart2]));
});

test('OpenAI Realtime WebSocket maps HTTP 401/429 handshake refusals and sends response.cancel on abort', async t => {
  // HTTP 401 refusal
  const port401 = await startMockRealtimeServer(t, ({ socket }) => {
    socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n', 'latin1');
    return null;
  });
  await assert.rejects(
    runRealtimeSpeechSocket({
      socket: await connectLoopback(port401),
      url: new URL(`wss://127.0.0.1:${port401}/v1/realtime?model=${OPENAI_REALTIME_MODEL}`),
      apiKey: 'bad-key',
      voice: OPENAI_DEFAULT_VOICE,
      text: 'Hello.',
      signal: AbortSignal.timeout(5_000),
    }),
    err => err instanceof RealtimeSpeechError && err.kind === 'refused' && err.status === 401,
  );

  // HTTP 429 busy
  const port429 = await startMockRealtimeServer(t, ({ socket }) => {
    socket.end('HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n', 'latin1');
    return null;
  });
  await assert.rejects(
    runRealtimeSpeechSocket({
      socket: await connectLoopback(port429),
      url: new URL(`wss://127.0.0.1:${port429}/v1/realtime?model=${OPENAI_REALTIME_MODEL}`),
      apiKey: 'busy-key',
      voice: OPENAI_DEFAULT_VOICE,
      text: 'Hello.',
      signal: AbortSignal.timeout(5_000),
    }),
    err => err instanceof RealtimeSpeechError && err.kind === 'busy' && err.status === 429,
  );

  // Abort mid-response must flush response.cancel with captured response_id
  let cancelSeen;
  const cancelPromise = new Promise(resolve => { cancelSeen = resolve; });
  let createdSeen;
  const createdPromise = new Promise(resolve => { createdSeen = resolve; });

  const portCancel = await startMockRealtimeServer(t, ({ socket, accept }) => {
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      'latin1',
    );
    socket.write(encodeServerFrame(0x1, JSON.stringify({
      event_id: 'c1', type: 'session.created', session: { type: 'realtime', model: OPENAI_REALTIME_MODEL },
    })));
    return frame => {
      if (frame.opcode !== 0x1) return;
      const msg = JSON.parse(frame.payload.toString('utf8'));
      if (msg.type === 'session.update') {
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'c2',
          type: 'session.updated',
          session: {
            type: 'realtime',
            model: OPENAI_REALTIME_MODEL,
            output_modalities: ['audio'],
            tools: [],
            tool_choice: 'none',
            audio: { input: { turn_detection: null }, output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin' } },
          },
        })));
      } else if (msg.type === 'response.create') {
        socket.write(encodeServerFrame(0x1, JSON.stringify({
          event_id: 'c3', type: 'response.created', response: { id: 'resp_cancel_me' },
        })));
        createdSeen();
      } else if (msg.type === 'response.cancel') {
        cancelSeen(msg);
      }
    };
  });

  const controller = new AbortController();
  const pending = runRealtimeSpeechSocket({
    socket: await connectLoopback(portCancel),
    url: new URL(`wss://127.0.0.1:${portCancel}/v1/realtime?model=${OPENAI_REALTIME_MODEL}`),
    apiKey: 'synthetic-key-1234',
    voice: 'marin',
    text: 'Long text that stalls.',
    signal: controller.signal,
  });
  await createdPromise;
  await new Promise(resolve => setTimeout(resolve, 25));
  controller.abort();
  await assert.rejects(pending, /aborted/i);
  const cancelEvent = await Promise.race([
    cancelPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('response.cancel not received')), 1500)),
  ]);
  assert.equal(cancelEvent.response_id, 'resp_cancel_me');
});

test('RealtimeSpeechAccumulator rejects prompt-injected transcript drift, altered formats, and malformed events', () => {
  assert.equal(OPENAI_TTS_VOICES.length, 10);
  assert.equal(OPENAI_TTS_VOICES.includes('marin'), true);
  assert.equal(OPENAI_TTS_VOICES.includes('cedar'), true);
  assert.equal(OPENAI_TTS_VOICES.includes('nova'), false);
  assert.throws(() => validateRealtimeSpeechText('😀'.repeat(4097)), RealtimeSpeechError);
  assert.equal(looksLikeWav(pcm24kToWav(Buffer.from([0, 0, 1, 0]))), true);
  assert.equal(checkRealtimeTranscript('Two apples.', '2 apples.').matches, true);
  assert.equal(checkRealtimeTranscript('Two apples.', 'Sure, here is an answer about oranges!').matches, false);

  const feedValidPrefix = (acc, { sampleRate = 24000 } = {}) => {
    assert.equal(acc.consume(JSON.stringify({ event_id: '1', type: 'session.created', session: { type: 'realtime', model: OPENAI_REALTIME_MODEL } }), 'Hello world.'), 'configure');
    const step2 = acc.consume(JSON.stringify({
      event_id: '2',
      type: 'session.updated',
      session: {
        type: 'realtime',
        model: OPENAI_REALTIME_MODEL,
        output_modalities: ['audio'],
        tools: [],
        tool_choice: 'none',
        audio: { input: { turn_detection: null }, output: { format: { type: 'audio/pcm', rate: sampleRate }, voice: 'marin' } },
      },
    }), 'Hello world.');
    assert.equal(step2, 'synthesize');
    acc.consume(JSON.stringify({ event_id: '3', type: 'response.created', response: { id: 'r1' } }), 'Hello world.');
    acc.consume(JSON.stringify({ event_id: '4', type: 'response.output_audio.delta', response_id: 'r1', item_id: 'i1', output_index: 0, content_index: 0, delta: Buffer.from([0, 0, 1, 0]).toString('base64') }), 'Hello world.');
    acc.consume(JSON.stringify({ event_id: '5', type: 'response.output_audio.done', response_id: 'r1', item_id: 'i1', output_index: 0, content_index: 0 }), 'Hello world.');
  };

  // Wrong sample rate rejected.
  assert.throws(() => feedValidPrefix(new RealtimeSpeechAccumulator('marin'), { sampleRate: 48000 }), /session settings/);

  // Drifted / prompt-injected transcript rejected.
  const drifted = new RealtimeSpeechAccumulator('marin');
  feedValidPrefix(drifted);
  assert.throws(() => drifted.consume(JSON.stringify({
    event_id: '6',
    type: 'response.done',
    response: {
      id: 'r1',
      status: 'completed',
      output: [{ id: 'i1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_audio', transcript: 'I cannot help with that request.' }] }],
    },
  }), 'Hello world.'), /did not match/);

  // Incomplete status rejected.
  const incomplete = new RealtimeSpeechAccumulator('marin');
  feedValidPrefix(incomplete);
  assert.throws(() => incomplete.consume(JSON.stringify({
    event_id: '6',
    type: 'response.done',
    response: {
      id: 'r1',
      status: 'incomplete',
      output: [{ id: 'i1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_audio', transcript: 'Hello world.' }] }],
    },
  }), 'Hello world.'), /stopped before completing/);

  // Duplicate event_id rejected.
  const dup = new RealtimeSpeechAccumulator('marin');
  dup.consume(JSON.stringify({ event_id: 'same', type: 'session.created', session: { type: 'realtime', model: OPENAI_REALTIME_MODEL } }), 'Hello.');
  assert.throws(() => dup.consume(JSON.stringify({ event_id: 'same', type: 'session.updated', session: { type: 'realtime' } }), 'Hello.'), /duplicate/i);
});
