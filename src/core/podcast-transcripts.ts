import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism, homedir, setPriority } from 'node:os';
import { readFile, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { WHISPER_MODELS } from './whisper-models.js';
import { plainText } from '../connectors/markup.js';
import type { TranscriptSegment } from './podcast-types.js';

const MAX_TEXT = 2 * 1024 * 1024;
const MAX_SEGMENTS = 20000;
const seconds = (value: string) => value.replace(',', '.').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
export function parseTranscript(body: string, type: string): TranscriptSegment[] {
  if (Buffer.byteLength(body) > MAX_TEXT) throw new Error('Transcript is too large.');
  let result: TranscriptSegment[] = [];
  if (type === 'application/json') {
    const parsed = JSON.parse(body);
    const rows = parsed.segments ?? parsed.transcription;
    if (!Array.isArray(rows) || rows.length > MAX_SEGMENTS) throw new Error('Unsupported transcript JSON.');
    const time = (value: unknown, scale: number) => value == null ? null : Number(value) / scale;
    result = rows.map(row => ({
      start: row.offsets ? time(row.offsets.from, 1000) : time(row.startTime ?? row.start, 1),
      end: row.offsets ? time(row.offsets.to, 1000) : time(row.endTime ?? row.end, 1),
      text: plainText(row.body ?? row.text, 16000),
    }));
  } else if (type === 'text/vtt' || type === 'application/x-subrip') {
    const blocks = body.replaceAll('\r', '').split('\n\n');
    if (blocks.length > MAX_SEGMENTS * 2) throw new Error('Too many transcript cues.');
    result = blocks.flatMap(block => {
      const lines = block.split('\n');
      const index = lines.findIndex(line => line.includes('-->'));
      if (index < 0 || lines[index]!.length > 200) return [];
      const times = lines[index]!.trim().split(/\s+/);
      if (times[1] !== '-->' || !/^[\d:.,]+$/.test(times[0] ?? '') || !/^[\d:.,]+$/.test(times[2] ?? '')) return [];
      return [{ start: seconds(times[0]!), end: seconds(times[2]!), text: plainText(lines.slice(index + 1).join(' '), 16000) }];
    });
  } else {
    const text = type === 'text/html' ? plainText(body, MAX_TEXT) : body.replaceAll('\u0000', '').trim();
    // Bound individual passages, including plain-text transcripts without paragraphs.
    for (let offset = 0; offset < text.length; offset += 2000) result.push({ start: null, end: null, text: text.slice(offset, offset + 2000) });
  }
  result = result.filter(segment => segment.text && (segment.start === null || (Number.isFinite(segment.start) && segment.start >= 0 && segment.start <= 604800)) && (segment.end === null || (Number.isFinite(segment.end) && segment.end >= (segment.start ?? 0) && segment.end <= 604800)));
  if (!result.length || result.length > MAX_SEGMENTS) throw new Error('No usable transcript passages were found.');
  return result;
}

export interface PodcastTools { ffmpeg?: string; ffprobe?: string; whisper?: string; model?: string }
const executable = (chosen: string | undefined, name: string) => {
  const paths = chosen ? [chosen] : ['/opt/homebrew/bin/', '/usr/local/bin/', '/usr/bin/'].map(folder => folder + name);
  return paths.find(path => {
    if (!isAbsolute(path)) return false;
    try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
  }) ?? null;
};
export const ffmpegExecutable = (tools: PodcastTools) => executable(tools.ffmpeg, 'ffmpeg');
export function ffprobeExecutable(tools: PodcastTools) {
  if (tools.ffprobe) return executable(tools.ffprobe, 'ffprobe');
  if (tools.ffmpeg && isAbsolute(tools.ffmpeg)) {
    const sibling = join(dirname(tools.ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    if (executable(sibling, 'ffprobe')) return sibling;
  }
  return executable(undefined, 'ffprobe');
}
/** Paths come only from the host/CLI environment, never an HTTP body or a model. */
export function podcastTools(): PodcastTools {
  return { ffmpeg: process.env.FN_INTERNET_FFMPEG_PATH, ffprobe: process.env.FN_INTERNET_FFPROBE_PATH, whisper: process.env.FN_INTERNET_WHISPER_PATH, model: process.env.FN_INTERNET_WHISPER_MODEL };
}
/**
 * Where whisper.cpp models someone downloaded are looked for: a folder of their own beside the library's, never inside
 * it, so a backup leaves them out. Settings can install a model here after checking its SHA-256.
 */
export function modelsFolder(): string {
  const chosen = process.env.FN_INTERNET_MODELS_DIR;
  if (chosen && isAbsolute(chosen)) return chosen;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'fn internet Models');
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'fn internet Models');
  const xdg = process.env.XDG_DATA_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share'), 'fn-internet-models');
}
/** A model smaller than this is whisper.cpp's test file, not one that can transcribe anything. */
const SMALLEST_MODEL = 10 * 1024 * 1024;
export interface TranscriptionTools {
  available: boolean;
  ffmpeg: string | null;
  ffprobe: string | null;
  whisper: string | null;
  model: string | null;
  /** The model file chosen in Settings, whether or not it's still there. */
  chosenModel: string | null;
  modelsFolder: string;
  catalog: { id: string; label: string; name: string; bytes: number }[];
  models: { name: string; path: string; bytes: number }[];
}
/** The programs and model transcription uses, where each was found, and the models in the models folder. Local paths, so only this computer sees it. */
export function transcriptionTools(tools: PodcastTools): TranscriptionTools {
  const folder = modelsFolder();
  let models: TranscriptionTools['models'] = [];
  try {
    models = readdirSync(folder).filter(name => /^ggml-[\w.-]+\.bin$/.test(name)).flatMap(name => {
      const path = join(folder, name);
      try { const stat = statSync(path); return stat.isFile() && stat.size >= SMALLEST_MODEL ? [{ name, path, bytes: stat.size }] : []; } catch { return []; }
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch { /* No folder yet. */ }
  const status = transcriptionStatus(tools);
  return { available: status.available, ffmpeg: executable(tools.ffmpeg, 'ffmpeg'), ffprobe: ffprobeExecutable(tools), whisper: executable(tools.whisper, 'whisper-cli'),
    model: status.model ? tools.model! : null, chosenModel: tools.model ?? null, modelsFolder: folder, models,
    catalog: WHISPER_MODELS.map(({ id, label, name, bytes }) => ({ id, label, name, bytes })) };
}
export function transcriptionStatus(tools: PodcastTools) {
  const ffmpeg = executable(tools.ffmpeg, 'ffmpeg');
  const whisper = executable(tools.whisper, 'whisper-cli');
  const model = tools.model && isAbsolute(tools.model) && existsSync(tools.model) && statSync(tools.model).isFile() ? tools.model : null;
  return { available: Boolean(ffmpeg && whisper && model), ffmpeg: Boolean(ffmpeg), whisper: Boolean(whisper), model: Boolean(model) };
}
export async function runPodcastTool(program: string, args: string[], signal: AbortSignal, output?: (chunk: Buffer) => void, stderr?: (chunk: Buffer) => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { stdio: ['ignore', output ? 'pipe' : 'ignore', stderr ? 'pipe' : 'ignore'], windowsHide: true,
      env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    });
    if (output) child.stdout?.on('data', output);
    if (stderr) child.stderr?.on('data', stderr);
    // Transcribing an hour of audio is heavy, so it runs below what the person is doing.
    if (child.pid) { try { setPriority(child.pid, 10); } catch { /* Runs at the usual priority. */ } }
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.on('error', () => { signal.removeEventListener('abort', stop); reject(new Error('The local podcast tool could not start.')); });
    child.on('close', code => { signal.removeEventListener('abort', stop); code === 0 && !signal.aborted ? resolve() : reject(new Error('Local transcription stopped or failed.')); });
  });
}

/** Chooses a bounded whisper-cli thread count that scales with host cores without starving interactive work. */
export function whisperThreads(cpuCount: number = availableParallelism()): number {
  const safe = Number.isFinite(cpuCount) && cpuCount >= 1 ? Math.floor(cpuCount) : 4;
  return Math.max(1, Math.min(8, safe <= 4 ? safe : Math.floor(safe / 2)));
}

/** Extracts an integer 0..100 percentage from a whisper-cli `-pp` progress line, or null. */
export function parseWhisperProgress(line: string): number | null {
  const match = /\bprogress\s*=\s*(\d{1,3})%/i.exec(line);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
}

export interface LocalTranscriptionProgress { stage: 'converting' | 'transcribing'; progress: number | null }
export type PodcastTranscriber = (input: string, temporary: string, tools: PodcastTools, signal: AbortSignal, onProgress?: (update: LocalTranscriptionProgress) => void) => Promise<TranscriptSegment[]>;
export const transcribePodcast: PodcastTranscriber = async (input, temporary, tools, parent, onProgress) => {
  if (!transcriptionStatus(tools).available) throw new Error('Set up FFmpeg, whisper-cli, and a Whisper model in Settings first.');
  // The caller sets the deadline by the episode's length. This is only the most any file can need.
  const signal = AbortSignal.any([parent, AbortSignal.timeout(6 * 60 * 60_000)]);
  const wav = temporary + '.wav';
  const output = temporary + '.json';
  try {
    onProgress?.({ stage: 'converting', progress: null });
    // Only a local downloaded file enters FFmpeg. Protocols cannot reach the network or follow a remote playlist.
    await runPodcastTool(executable(tools.ffmpeg, 'ffmpeg')!, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,mov,ogg,flac,wav,aac', '-i', input, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-fs', '700000000', wav], signal);
    if (statSync(wav).size >= 699000000) throw new Error('This episode is too long to transcribe locally.');
    onProgress?.({ stage: 'transcribing', progress: 0 });
    let pending = '';
    let lastProgress = 0;
    const handleLine = (line: string) => {
      const pct = parseWhisperProgress(line);
      if (pct !== null && pct > lastProgress) {
        lastProgress = pct;
        onProgress?.({ stage: 'transcribing', progress: pct });
      }
    };
    const onStderr = (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      if (pending.length > 8192) pending = pending.slice(-4096);
      const lines = pending.split(/[\r\n]+/);
      pending = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    };
    await runPodcastTool(
      executable(tools.whisper, 'whisper-cli')!,
      ['-m', tools.model!, '-f', wav, '-l', 'auto', '-t', String(whisperThreads()), '-bs', '1', '-bo', '1', '-mc', '64', '-oj', '-of', temporary, '-pp'],
      signal,
      undefined,
      onStderr,
    );
    if (pending) handleLine(pending);
    if (statSync(output).size > MAX_TEXT) throw new Error('Transcript is too large.');
    return parseTranscript(await readFile(output, 'utf8'), 'application/json');
  } finally { await Promise.all([rm(wav, { force: true }), rm(output, { force: true })]); }
};

const MAX_KEYTERMS = 40;
const MAX_KEYTERM_CHARS = 50;

/** Bounded proper-noun hints for ElevenLabs keyterm prompting, drawn from stored show and episode metadata. */
export function elevenLabsKeyterms(input: { showName?: string; hosts?: readonly { name: string }[]; episodeTitle?: string }): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw || terms.length >= MAX_KEYTERMS) return;
    const clean = raw.replace(/[\r\n\t\x00]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length < 2 || clean.length > MAX_KEYTERM_CHARS) return;
    const key = clean.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(clean);
  };
  add(input.showName);
  for (const host of input.hosts ?? []) add(host.name);
  // Short episode titles often name the guest or topic directly.
  if (input.episodeTitle && input.episodeTitle.trim().length <= MAX_KEYTERM_CHARS) add(input.episodeTitle);
  return terms;
}

const VALID_SPEAKER_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_ELEVENLABS_TURN_CHARS = 200;
const HARD_ELEVENLABS_TURN_CHARS = 360;
const SPEAKER_PAUSE_SECONDS = 1.5;

/**
 * Turns an ElevenLabs Speech-to-Text response (`scribe_v3` / `scribe_v2`) into bounded passages with speaker turns and
 * inferred speaker display names. Preserves word-level start/end times for seeking, quoting, and ad-break matching.
 */
export function parseElevenLabsTranscript(payload: unknown): { segments: TranscriptSegment[]; speakers?: Record<string, string> } {
  if (!payload || typeof payload !== 'object') throw new Error('Unsupported ElevenLabs transcript response.');
  const record = payload as Record<string, unknown>;
  const rawNames = record.speaker_names && typeof record.speaker_names === 'object' && !Array.isArray(record.speaker_names)
    ? record.speaker_names as Record<string, unknown>
    : null;
  const speakers: Record<string, string> = {};
  if (rawNames) {
    for (const [id, value] of Object.entries(rawNames)) {
      if (Object.keys(speakers).length >= 64) break;
      if (!VALID_SPEAKER_ID.test(id) || typeof value !== 'string') continue;
      const clean = value.replace(/[\r\n\t\x00]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (clean) speakers[id] = clean;
    }
  }
  const words = Array.isArray(record.words) ? record.words : null;
  const segments: TranscriptSegment[] = [];
  if (words && words.length > 0) {
    let text = '';
    let start: number | null = null;
    let end: number | null = null;
    let speaker: string | undefined;
    const flush = () => {
      const cleaned = plainText(text, 16000);
      if (cleaned) {
        const safeStart = start !== null && Number.isFinite(start) && start >= 0 && start <= 604800 ? Number(start.toFixed(3)) : null;
        const safeEnd = end !== null && Number.isFinite(end) && end >= (safeStart ?? 0) && end <= 604800 ? Number(end.toFixed(3)) : null;
        segments.push({ start: safeStart, end: safeEnd, text: cleaned, ...(speaker ? { speaker } : {}) });
      }
      text = ''; start = null; end = null; speaker = undefined;
    };
    let sawSpacing = false;
    for (const item of words) {
      if (segments.length >= MAX_SEGMENTS) break;
      if (!item || typeof item !== 'object') continue;
      const token = item as Record<string, unknown>;
      const type = typeof token.type === 'string' ? token.type : 'word';
      if (type === 'audio_event') continue;
      const tokenText = typeof token.text === 'string' ? token.text : '';
      if (!tokenText) continue;
      if (type === 'spacing') {
        sawSpacing = true;
        if (text) text += tokenText;
        continue;
      }
      const rawSpeaker = typeof token.speaker_id === 'string' && VALID_SPEAKER_ID.test(token.speaker_id) ? token.speaker_id : undefined;
      const tokenStart = typeof token.start === 'number' && Number.isFinite(token.start) ? token.start : null;
      const tokenEnd = typeof token.end === 'number' && Number.isFinite(token.end) ? token.end : null;
      const speakerChanged = text.length > 0 && rawSpeaker !== speaker;
      const longPause = text.length > 0 && end !== null && tokenStart !== null && tokenStart - end >= SPEAKER_PAUSE_SECONDS;
      const sentenceEnd = /[.!?]["”’)\]]*\s*$/.test(text);
      const shouldSplit = speakerChanged
        || longPause
        || (text.length >= MAX_ELEVENLABS_TURN_CHARS && sentenceEnd)
        || text.length >= HARD_ELEVENLABS_TURN_CHARS;
      if (shouldSplit) flush();
      if (!text) {
        start = tokenStart;
        speaker = rawSpeaker;
      } else if (!sawSpacing && !/\s$/.test(text) && !/^[,.;:!?)\]}]/.test(tokenText)) {
        text += ' ';
      }
      text += tokenText;
      if (tokenEnd !== null) end = tokenEnd;
      else if (tokenStart !== null && end === null) end = tokenStart;
    }
    flush();
  } else if (typeof record.text === 'string' && record.text.trim()) {
    const clean = plainText(record.text, MAX_TEXT);
    for (let offset = 0; offset < clean.length && segments.length < MAX_SEGMENTS; offset += 2000) {
      segments.push({ start: null, end: null, text: clean.slice(offset, offset + 2000) });
    }
  }
  if (!segments.length || segments.length > MAX_SEGMENTS) throw new Error('No usable transcript passages were found.');
  // Keep only speaker names that actually appear in the parsed segments, plus any returned speaker IDs.
  const usedSpeakers = new Set(segments.map(s => s.speaker).filter((id): id is string => Boolean(id)));
  const filtered: Record<string, string> = {};
  for (const [id, name] of Object.entries(speakers)) {
    if (!usedSpeakers.size || usedSpeakers.has(id)) filtered[id] = name;
  }
  return { segments, ...(Object.keys(filtered).length ? { speakers: filtered } : {}) };
}
