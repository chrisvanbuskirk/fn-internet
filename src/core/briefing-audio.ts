import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpeechAudioMime, SpeechProvider } from '../connectors/api-http.js';
import { OPENAI_REALTIME_MAX_OUTPUT_TOKENS } from '../connectors/openai-realtime-speech.js';
import { privateDirectory } from './credentials.js';
import { AudioMissing, openAudioRange } from './podcasts.js';
import { stripCodeFences, stripMarkdownLinks } from './speech-markdown.js';
import { truncateUtf16 } from './youtube-chapters.js';

export const OPENAI_MAX_SPEECH_CHARS = 4_000;
export const ELEVENLABS_MAX_SPEECH_CHARS = 10_000;
export const ELEVENLABS_V3_MAX_SPEECH_CHARS = 5_000;

export function maxSpeechChars(provider: SpeechProvider, model?: string): number {
  if (provider === 'openai') return OPENAI_MAX_SPEECH_CHARS;
  if (model && /^eleven_v3\b/i.test(model)) return ELEVENLABS_V3_MAX_SPEECH_CHARS;
  return ELEVENLABS_MAX_SPEECH_CHARS;
}

export interface NoteAudioMeta {
  noteId: string;
  provider: SpeechProvider;
  voice: string;
  model?: string;
  mime: SpeechAudioMime;
  bytes: number;
  chars: number;
  generatedAt: string;
}

/**
 * Converts a stored note (title + markdown-ish body with item:ID citations) into clean spoken plain text.
 * Runs in strict linear time and truncates cleanly by UTF-16 code units (never splitting surrogate pairs).
 */
export function noteToSpokenText(title: string, body: string, maxChars = OPENAI_MAX_SPEECH_CHARS): string {
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const withoutBlocks = stripMarkdownLinks(stripCodeFences(body))
    // Remove parenthesized, bracketed, or bare item:ID citations (including @seconds).
    .replace(/\([ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?(?:[ \t]*[,;][ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?)*[ \t]*\)/g, '')
    .replace(/\[[ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?[ \t]*\]/g, '')
    .replace(/\bitem:[A-Za-z0-9-]+(?:@[\d.]+)?\b/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/\r\n?/g, '\n');

  const lines = withoutBlocks.split('\n').map(rawLine => {
    let line = rawLine.trim();
    if (!line) return '';
    if (/^[-*_]{3,}$/.test(line)) return '';
    line = line.replace(/^#{1,6}[ \t]+/, '');
    line = line.replace(/^>[ \t]?/, '');
    line = line.replace(/^[-*+][ \t]+/, '');
    return line.replace(/[ \t]+/g, ' ').trim();
  });

  const cleanBody = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const combined = !cleanTitle
    ? cleanBody
    : !cleanBody
      ? cleanTitle
      : cleanBody.toLowerCase().startsWith(cleanTitle.toLowerCase())
        ? cleanBody
        : `${cleanTitle}.\n\n${cleanBody}`;
  if (combined.length <= maxChars) return combined;
  return truncateUtf16(combined, maxChars).trimEnd();
}

/**
 * Plain-text upper-bound cost disclosure including a concrete dollar ceiling for both providers
 * so confirmation cards and `costsMore()` always compare real dollar ceilings.
 */
export function estimateSpeechCost(provider: SpeechProvider, chars: number, options?: { modelMultiplier?: number }): string {
  if (provider === 'openai') {
    // OpenAI gpt-realtime-2.1-mini token rates: $0.60/1M text input + $20/1M audio output, capped at 4,096 output tokens.
    const inputTextTokens = Math.ceil(chars / 3) + 80;
    const outputAudioTokens = Math.min(OPENAI_REALTIME_MAX_OUTPUT_TOKENS, Math.max(100, Math.ceil(chars * 2.4)));
    const microUsd = Math.ceil(inputTextTokens * 0.60 + outputAudioTokens * 20);
    const ceilCents = Math.max(1, Math.ceil(microUsd / 10_000));
    return `at most $${(ceilCents / 100).toFixed(2)} (OpenAI Realtime token rates)`;
  }
  // ElevenLabs standard API pricing ceiling (~$0.30 per 1,000 characters at 1× credits; Flash/Turbo run at 0.5× credits).
  const rawMult = options?.modelMultiplier;
  const multiplier = typeof rawMult === 'number' && Number.isFinite(rawMult) && rawMult >= 0.1 && rawMult <= 4 ? rawMult : 1;
  const ceilCents = Math.max(1, Math.ceil((chars / 1_000) * 0.30 * multiplier * 100));
  const rateLabel = `${Number(multiplier.toFixed(2))}× credits`;
  return `at most $${(ceilCents / 100).toFixed(2)} (${chars.toLocaleString('en-US')} characters, ${rateLabel})`;
}

/** Stable SHA-256 digest of a note's title and body so restored note revisions never play mismatched narration. */
export function noteTextDigest(title: string, body: string): string {
  return createHash('sha256').update(JSON.stringify([title, body])).digest('hex');
}

interface StoredAudioMeta extends NoteAudioMeta {
  textDigest?: string;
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

  private audioPath(noteId: string, mime: SpeechAudioMime): string {
    return join(this.dir, `${this.key(noteId)}.${mime === 'audio/wav' ? 'wav' : 'mp3'}`);
  }

  private metaPath(noteId: string): string {
    return join(this.dir, `${this.key(noteId)}.json`);
  }

  meta(noteId: string, expectedTextDigest?: string): NoteAudioMeta | null {
    const meta = this.metaPath(noteId);
    if (!existsSync(meta)) return null;
    try {
      const parsed = JSON.parse(readFileSync(meta, 'utf8')) as Partial<StoredAudioMeta>;
      if (
        parsed.noteId !== noteId
        || (parsed.provider !== 'openai' && parsed.provider !== 'elevenlabs')
        || (parsed.mime !== 'audio/mpeg' && parsed.mime !== 'audio/wav')
        || typeof parsed.voice !== 'string'
        || typeof parsed.generatedAt !== 'string'
      ) return null;
      if (expectedTextDigest && typeof parsed.textDigest === 'string' && parsed.textDigest !== expectedTextDigest) {
        return null;
      }
      const audio = this.audioPath(noteId, parsed.mime);
      if (!existsSync(audio)) return null;
      const size = statSync(audio).size;
      if (!size) return null;
      return {
        noteId,
        provider: parsed.provider,
        voice: parsed.voice,
        ...(typeof parsed.model === 'string' && parsed.model.trim() ? { model: parsed.model.trim() } : {}),
        mime: parsed.mime,
        bytes: size,
        chars: typeof parsed.chars === 'number' && Number.isFinite(parsed.chars) ? parsed.chars : 0,
        generatedAt: parsed.generatedAt,
      };
    } catch {
      return null;
    }
  }

  save(noteId: string, bytes: Buffer, meta: NoteAudioMeta, textDigest?: string): NoteAudioMeta {
    privateDirectory(this.dir);
    const mime: SpeechAudioMime = meta.mime === 'audio/wav' ? 'audio/wav' : 'audio/mpeg';
    const audio = this.audioPath(noteId, mime);
    const otherAudio = this.audioPath(noteId, mime === 'audio/wav' ? 'audio/mpeg' : 'audio/wav');
    const metaFile = this.metaPath(noteId);
    const suffix = randomUUID();
    const tmpAudio = `${audio}.${suffix}.partial`;
    const tmpMeta = `${metaFile}.${suffix}.partial`;
    const stored: StoredAudioMeta = { ...meta, noteId, mime, bytes: bytes.length, ...(textDigest ? { textDigest } : {}) };
    try {
      writeFileSync(tmpAudio, bytes, { mode: 0o600 });
      writeFileSync(tmpMeta, JSON.stringify(stored), { mode: 0o600 });
      renameSync(tmpAudio, audio);
      renameSync(tmpMeta, metaFile);
      try { unlinkSync(otherAudio); } catch { /* Previous format file may not exist. */ }
      const { textDigest: _ignored, ...publicMeta } = stored;
      return publicMeta;
    } catch (error) {
      for (const file of [tmpAudio, tmpMeta]) {
        try { unlinkSync(file); } catch { /* Ignore cleanup failure. */ }
      }
      throw error;
    }
  }

  remove(noteId: string): boolean {
    let removed = false;
    const mp3 = this.audioPath(noteId, 'audio/mpeg');
    const wav = this.audioPath(noteId, 'audio/wav');
    const meta = this.metaPath(noteId);
    for (const file of [mp3, wav, meta, `${mp3}.partial`, `${wav}.partial`, `${meta}.partial`]) {
      try { unlinkSync(file); if (file === mp3 || file === wav || file === meta) removed = true; } catch { /* Missing file is fine. */ }
    }
    return removed;
  }

  stream(noteId: string, range?: string, expectedTextDigest?: string) {
    const existing = this.meta(noteId, expectedTextDigest);
    if (!existing) throw new AudioMissing('No audio briefing has been generated for this note yet.');
    return openAudioRange(this.audioPath(noteId, existing.mime), existing.mime, range, 'No audio briefing has been generated for this note yet.');
  }
}
