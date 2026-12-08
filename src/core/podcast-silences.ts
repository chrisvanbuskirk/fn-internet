import type { SilenceSpan } from './podcast-playback.js';
import { runPodcastTool } from './podcast-transcripts.js';

export const SILENCE_DEADLINE = 10 * 60_000;
const MAX_OUTPUT = 2 * 1024 * 1024, MAX_SPANS = 4096;

/** Read only metadata emitted by the silence filter. A final unclosed interval runs to the end of the file. */
export function silenceSpans(metadata: string): SilenceSpan[] {
  const spans: SilenceSpan[] = [];
  let start: number | null = null;
  for (const line of metadata.split(/\r?\n/)) {
    const match = /^lavfi\.silence_(start|end)=(\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/.exec(line);
    if (!match) continue;
    const time = Number(match[2]);
    if (!Number.isFinite(time) || time > 604800) continue;
    if (match[1] === 'start') {
      if (start === null && time >= (spans.at(-1)?.end ?? 0)) start = time;
    } else if (start !== null && time > start) {
      spans.push({ start, end: time });
      start = null;
      if (spans.length >= MAX_SPANS) return spans;
    }
  }
  if (start !== null) spans.push({ start, end: null });
  return spans;
}

export async function detectSilences(input: string, ffmpeg: string, parent: AbortSignal): Promise<SilenceSpan[]> {
  const oversized = new AbortController();
  const signal = AbortSignal.any([parent, oversized.signal, AbortSignal.timeout(SILENCE_DEADLINE)]);
  const chunks: Buffer[] = [];
  let bytes = 0;
  await runPodcastTool(ffmpeg, [
    '-nostdin', '-hide_banner', '-v', 'error', '-max_alloc', '67108864', '-threads', '1', '-filter_threads', '1',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,mov,ogg,flac,wav,aac', '-i', input, '-map', '0:a:0', '-vn',
    '-af', 'ametadata=mode=delete,asetpts=PTS-STARTPTS,silencedetect=noise=-40dB:d=1,ametadata=mode=print:file=-',
    '-f', 'null', '-',
  ], signal, chunk => {
    bytes += chunk.length;
    if (bytes <= MAX_OUTPUT) chunks.push(chunk); else oversized.abort();
  });
  return silenceSpans(Buffer.concat(chunks).toString('utf8'));
}
