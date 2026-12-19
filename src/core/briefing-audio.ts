import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, fstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpeechProvider } from '../connectors/api-http.js';
import { privateDirectory } from './credentials.js';
import { AudioMissing, AudioRangeError } from './podcasts.js';
import { truncateUtf16 } from './youtube-chapters.js';

export const OPENAI_MAX_SPEECH_CHARS = 4_000;
export const ELEVENLABS_MAX_SPEECH_CHARS = 10_000;

export function maxSpeechChars(provider: SpeechProvider): number {
  return provider === 'openai' ? OPENAI_MAX_SPEECH_CHARS : ELEVENLABS_MAX_SPEECH_CHARS;
}

export interface NoteAudioMeta {
  noteId: string;
  provider: SpeechProvider;
  voice: string;
  mime: 'audio/mpeg';
  bytes: number;
  chars: number;
  generatedAt: string;
}

/** Linear-time replacement of markdown links `[label](url)` -> `label`. Never backtracks quadratically. */
function stripMarkdownLinks(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 91) { // '['
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && closeBracket + 1 < text.length && text.charCodeAt(closeBracket + 1) === 40) { // '('
        const closeParen = text.indexOf(')', closeBracket + 2);
        const nestedBracket = text.indexOf('[', i + 1);
        if (closeParen !== -1 && (nestedBracket === -1 || nestedBracket > closeBracket)) {
          out += text.slice(i + 1, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }
    out += text[i]!;
    i += 1;
  }
  return out;
}

/** Linear-time removal of fenced code blocks ```...```. */
function stripCodeFences(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('```', i);
    if (start === -1) { out += text.slice(i); break; }
    out += text.slice(i, start) + ' ';
    const end = text.indexOf('```', start + 3);
    if (end === -1) break;
    i = end + 3;
  }
  return out;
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
export function estimateSpeechCost(provider: SpeechProvider, chars: number): string {
  if (provider === 'openai') {
    // OpenAI tts-1 pricing: $15 per 1M characters.
    const ceilCents = Math.max(1, Math.ceil((chars / 1_000_000) * 15 * 100));
    return `at most $${(ceilCents / 100).toFixed(2)} ($15 per 1M characters)`;
  }
  // ElevenLabs standard API pricing ceiling (~$0.30 per 1,000 characters on Starter/Creator tiers).
  const ceilCents = Math.max(1, Math.ceil((chars / 1_000) * 0.30 * 100));
  return `at most $${(ceilCents / 100).toFixed(2)} (${chars.toLocaleString('en-US')} characters on standard plans)`;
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
    privateDirectory(this.dir);
    const audio = this.audioPath(noteId);
    const metaFile = this.metaPath(noteId);
    const tmpAudio = `${audio}.partial`;
    const tmpMeta = `${metaFile}.partial`;
    const stored: NoteAudioMeta = { ...meta, noteId, mime: 'audio/mpeg', bytes: bytes.length };
    try {
      writeFileSync(tmpAudio, bytes, { mode: 0o600 });
      writeFileSync(tmpMeta, JSON.stringify(stored), { mode: 0o600 });
      renameSync(tmpAudio, audio);
      renameSync(tmpMeta, metaFile);
      return stored;
    } catch (error) {
      for (const file of [tmpAudio, tmpMeta]) {
        try { unlinkSync(file); } catch { /* Ignore cleanup failure. */ }
      }
      throw error;
    }
  }

  remove(noteId: string): boolean {
    let removed = false;
    const audio = this.audioPath(noteId);
    const meta = this.metaPath(noteId);
    for (const file of [audio, meta, `${audio}.partial`, `${meta}.partial`]) {
      try { unlinkSync(file); if (file === audio || file === meta) removed = true; } catch { /* Missing file is fine. */ }
    }
    return removed;
  }

  stream(noteId: string, range?: string) {
    const file = this.audioPath(noteId);
    let fd: number;
    try { fd = openSync(file, 'r'); }
    catch { throw new AudioMissing('No audio briefing has been generated for this note yet.'); }
    try {
      const size = fstatSync(fd).size;
      if (!size) { closeSync(fd); throw new AudioMissing('No audio briefing has been generated for this note yet.'); }
      let start = 0;
      let end = size - 1;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) { closeSync(fd); throw new AudioRangeError(size); }
        if (!match[1]) start = Math.max(0, size - Number(match[2]));
        else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
          closeSync(fd);
          throw new AudioRangeError(size);
        }
      }
      let consumed = false;
      const openedFd = fd;
      return {
        status: range ? 206 : 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, no-store',
          ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
        },
        stream: () => {
          consumed = true;
          return createReadStream('', { fd: openedFd, autoClose: true, start, end });
        },
        close: () => {
          if (!consumed) { consumed = true; try { closeSync(openedFd); } catch { /* Already closed. */ } }
        },
      };
    } catch (error) {
      if (!(error instanceof AudioMissing) && !(error instanceof AudioRangeError)) {
        try { closeSync(fd); } catch { /* Already closed. */ }
      }
      throw error;
    }
  }
}
