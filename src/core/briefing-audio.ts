import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpeechProvider } from '../connectors/api-http.js';
import { AudioMissing, AudioRangeError } from './podcasts.js';

export const MAX_BRIEFING_SPEECH_CHARS = 12_000;

export interface NoteAudioMeta {
  noteId: string;
  provider: SpeechProvider;
  voice: string;
  mime: 'audio/mpeg';
  bytes: number;
  chars: number;
  generatedAt: string;
}

/**
 * Converts a stored note (title + markdown-ish body with item:ID citations) into clean spoken plain text.
 * Strips citation tokens and formatting punctuation so speech synthesis reads naturally.
 */
export function noteToSpokenText(title: string, body: string): string {
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const cleanBody = body
    // Remove bracketed/parenthesized or bare item:ID citations (including @seconds).
    .replace(/\(\s*item:[A-Za-z0-9-]+(?:@[\d.]+)?(?:\s*[,;]\s*item:[A-Za-z0-9-]+(?:@[\d.]+)?)*\s*\)/g, '')
    .replace(/\[\s*item:[A-Za-z0-9-]+(?:@[\d.]+)?\s*\]/g, '')
    .replace(/\bitem:[A-Za-z0-9-]+(?:@[\d.]+)?\b/g, '')
    // Markdown links [text](url) -> text.
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip heading markers, blockquotes, horizontal rules, inline emphasis, backticks.
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const combined = !cleanTitle
    ? cleanBody
    : !cleanBody
      ? cleanTitle
      : cleanBody.toLowerCase().startsWith(cleanTitle.toLowerCase())
        ? cleanBody
        : `${cleanTitle}.\n\n${cleanBody}`;
  if (combined.length <= MAX_BRIEFING_SPEECH_CHARS) return combined;
  return Array.from(combined).slice(0, MAX_BRIEFING_SPEECH_CHARS).join('').trimEnd();
}

export function estimateSpeechCost(provider: SpeechProvider, chars: number): string {
  if (provider === 'openai') {
    // OpenAI tts-1 pricing: $15 per 1M characters.
    const dollars = (chars / 1_000_000) * 15;
    return dollars < 0.01 ? 'under $0.01' : `about $${dollars.toFixed(2)}`;
  }
  return `about ${chars.toLocaleString('en-US')} ElevenLabs characters`;
}

/**
 * Private local storage for generated note audio briefings under `<dataDir>/audio/briefings/`.
 * File names are SHA-256 digests of the note ID so untrusted IDs can never traverse paths.
 */
export class BriefingAudioStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'audio', 'briefings');
  }

  private key(noteId: string): string {
    return createHash('sha256').update(noteId).digest('hex');
  }

  private audioPath(noteId: string): string {
    return join(this.dir, `${this.key(noteId)}.mp3`);
  }

  private metaPath(noteId: string): string {
    return join(this.dir, `${this.key(noteId)}.json`);
  }

  meta(noteId: string): NoteAudioMeta | null {
    const audio = this.audioPath(noteId);
    const meta = this.metaPath(noteId);
    if (!existsSync(audio) || !existsSync(meta)) return null;
    try {
      const parsed = JSON.parse(readFileSync(meta, 'utf8')) as Partial<NoteAudioMeta>;
      if (parsed.noteId !== noteId || (parsed.provider !== 'openai' && parsed.provider !== 'elevenlabs') || typeof parsed.voice !== 'string' || typeof parsed.generatedAt !== 'string') return null;
      const size = statSync(audio).size;
      if (!size) return null;
      return {
        noteId,
        provider: parsed.provider,
        voice: parsed.voice,
        mime: 'audio/mpeg',
        bytes: size,
        chars: typeof parsed.chars === 'number' && Number.isFinite(parsed.chars) ? parsed.chars : 0,
        generatedAt: parsed.generatedAt,
      };
    } catch {
      return null;
    }
  }

  save(noteId: string, bytes: Buffer, meta: NoteAudioMeta): NoteAudioMeta {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const audio = this.audioPath(noteId);
    const metaFile = this.metaPath(noteId);
    const tmpAudio = `${audio}.partial`;
    const tmpMeta = `${metaFile}.partial`;
    const stored: NoteAudioMeta = { ...meta, noteId, mime: 'audio/mpeg', bytes: bytes.length };
    writeFileSync(tmpAudio, bytes, { mode: 0o600 });
    writeFileSync(tmpMeta, JSON.stringify(stored), { mode: 0o600 });
    renameSync(tmpAudio, audio);
    renameSync(tmpMeta, metaFile);
    return stored;
  }

  remove(noteId: string): boolean {
    let removed = false;
    for (const file of [this.audioPath(noteId), this.metaPath(noteId)]) {
      try { unlinkSync(file); removed = true; } catch { /* Missing file is fine. */ }
    }
    return removed;
  }

  stream(noteId: string, range?: string) {
    const file = this.audioPath(noteId);
    if (!existsSync(file)) throw new AudioMissing('No audio briefing has been generated for this note yet.');
    const size = statSync(file).size;
    if (!size) throw new AudioMissing('No audio briefing has been generated for this note yet.');
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) throw new AudioRangeError(size);
      if (!match[1]) start = Math.max(0, size - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) throw new AudioRangeError(size);
    }
    return {
      status: range ? 206 : 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
      stream: () => createReadStream(file, { start, end }),
    };
  }
}
