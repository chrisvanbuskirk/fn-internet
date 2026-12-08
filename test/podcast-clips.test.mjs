import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cutPodcastClip } from '../dist/core/podcast-clips.js';
import { ffmpegExecutable, ffprobeExecutable } from '../dist/core/podcast-transcripts.js';

const ffmpeg = ffmpegExecutable({}), probe = ffprobeExecutable({});
test('stream copy exports the selected sound and the clip duration, including Ogg preroll and FLAC stream metadata', {
  skip: (!ffmpeg || !probe) && 'requires local FFmpeg and ffprobe',
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-test-cut-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rate = 16000, pcm = Buffer.alloc(20 * rate * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    const frequency = i < 10 * rate ? 200 : i < 14 * rate ? 640 : 1000;
    pcm.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * frequency * i / rate)), i * 2);
  }
  for (const [container, mime, result] of [['ogg', 'audio/ogg', 'audio/ogg'], ['flac', 'audio/flac', 'audio/x-caf']]) {
    const input = join(dir, 'source.' + container), output = join(dir, 'clip');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'pipe:0', '-c:a', 'flac', '-f', container, input], { input: pcm, timeout: 10000 });
    const clip = await cutPodcastClip(input, mime, 10.25, 13.5, ffmpeg, new AbortController().signal);
    assert.equal(clip.mime, result);
    writeFileSync(output, clip.bytes);
    const info = JSON.parse(execFileSync(probe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', output], { encoding: 'utf8', timeout: 10000 }));
    assert.equal(info.streams[0].codec_name, 'flac');
    assert.ok(Math.abs(Number(info.format.duration) - 3.25) < 0.12, container + ' must report the new duration');
    const decoded = execFileSync(ffmpeg, ['-v', 'error', '-i', output, '-f', 's16le', 'pipe:1'], { timeout: 10000 });
    let crossings = 0;
    for (let i = rate; i < rate * 2; i++) if (decoded.readInt16LE((i - 1) * 2) <= 0 && decoded.readInt16LE(i * 2) > 0) crossings++;
    assert.ok(Math.abs(crossings - 640) <= 1, container + ' must contain the sound in the requested interval');
  }
});
