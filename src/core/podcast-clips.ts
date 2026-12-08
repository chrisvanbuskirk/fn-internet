import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_CLIP_SECONDS } from './podcast-excerpts.js';
import { runPodcastTool } from './podcast-transcripts.js';

export const MAX_CLIP_BYTES = 64 * 1024 * 1024;
export const clipInput = z.strictObject({
  start: z.number().min(0).max(604800), end: z.number().positive().max(604800),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(({ start, end }) => end > start && end - start <= MAX_CLIP_SECONDS, { path: ['end'], message: 'Choose up to ten minutes of audio.' });

const formats: Record<string, { muxer: string; mime: string }> = {
  'audio/mpeg': { muxer: 'mp3', mime: 'audio/mpeg' }, 'audio/mp4': { muxer: 'ipod', mime: 'audio/mp4' },
  'audio/aac': { muxer: 'adts', mime: 'audio/aac' }, 'audio/ogg': { muxer: 'ogg', mime: 'audio/ogg' },
  // Raw FLAC stream copy carries the full episode's duration in STREAMINFO. CAF indexes the copied packets anew.
  'audio/flac': { muxer: 'caf', mime: 'audio/x-caf' }, 'audio/wav': { muxer: 'wav', mime: 'audio/wav' },
};

/** Only a library file enters FFmpeg. The shell receives the finished audio and chooses its destination. */
export async function cutPodcastClip(file: string, mime: string, start: number, end: number, program: string, parent: AbortSignal) {
  const format = formats[mime];
  if (!format) throw new Error('Unsupported audio format.');
  const dir = await mkdtemp(join(tmpdir(), 'fn-podcast-clip-'));
  const out = join(dir, 'clip');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(45_000)]);
  try {
    // An output seek discards the demuxer's preroll. An input seek can include earlier Ogg audio in the file.
    const cut = (muxer: string) => runPodcastTool(program, ['-nostdin', '-v', 'error', '-y', '-abort_on', 'empty_output',
      '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,mov,ogg,flac,wav,aac', '-i', file, '-ss', String(start),
      '-t', String(end - start), '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-c:a', 'copy',
      '-fs', String(MAX_CLIP_BYTES + 1024 * 1024), '-f', muxer, out], signal);
    let output = format;
    try { await cut(format.muxer); }
    catch (error) {
      // Older downloads classify raw AAC (which also starts with MPEG sync bits) as MPEG audio.
      if (mime !== 'audio/mpeg' || signal.aborted) throw error;
      output = formats['audio/aac']!;
      await cut(output.muxer);
    }
    const { size } = await stat(out);
    if (!size || size > MAX_CLIP_BYTES) throw new Error('Invalid clip size.');
    return { mime: output.mime, bytes: await readFile(out) };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
