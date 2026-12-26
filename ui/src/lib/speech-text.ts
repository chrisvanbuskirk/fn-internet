/**
 * Pure text preparation, chunking, and OS voice ranking for desktop Read Aloud.
 * Kept free of DOM and `api.ts` imports so unit tests can exercise it directly under Node.
 */

export const SPEECH_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface SystemVoiceCandidate {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
  quality?: 'premium' | 'enhanced' | 'default';
}

/** Single-pass O(n) replacement of markdown links `[label](url)` -> `label`. */
function stripMarkdownLinks(text: string): string {
  const out: string[] = [];
  let i = 0;
  let cursor = 0;
  let noParenUntil = -1;
  const len = text.length;
  while (i < len) {
    if (text.charCodeAt(i) === 91) { // '['
      let j = i + 1;
      let matched = false;
      while (j < len) {
        const ch = text.charCodeAt(j);
        if (ch === 91) break; // nested '[', advance directly to j without rescanning
        if (ch === 93) { // ']'
          if (j + 1 < len && text.charCodeAt(j + 1) === 40 && j + 2 > noParenUntil) { // '('
            let k = j + 2;
            while (k < len && text.charCodeAt(k) !== 41 && text.charCodeAt(k) !== 10) k += 1;
            if (k < len && text.charCodeAt(k) === 41) {
              if (i > cursor) out.push(text.slice(cursor, i));
              out.push(text.slice(i + 1, j));
              i = k + 1;
              cursor = i;
              matched = true;
            } else {
              noParenUntil = k;
            }
          }
          break;
        }
        j += 1;
      }
      if (matched) continue;
      i = j < len && text.charCodeAt(j) === 91 ? j : j + 1;
      continue;
    }
    i += 1;
  }
  if (cursor < len) out.push(text.slice(cursor));
  return out.join('');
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

/** Converts markdown and library item citations into clean, speakable plain text. */
export function stripMarkdownForSpeech(markdown: string): string {
  const withoutBlocks = stripMarkdownLinks(stripCodeFences(markdown))
    .replace(/\([ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?(?:[ \t]*[,;][ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?)*[ \t]*\)/g, '')
    .replace(/\[[ \t]*item:[A-Za-z0-9-]+(?:@[\d.]+)?[ \t]*\]/g, '')
    .replace(/\bitem:[A-Za-z0-9-]+(?:@[\d.]+)?\b/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\r\n?/g, '\n');

  const lines = withoutBlocks.split('\n').map(rawLine => {
    let line = rawLine.trim();
    if (!line) return '';
    if (/^[-*_]{3,}$/.test(line)) return '';
    if (/^\|[\s:-]+\|$/.test(line)) return '';
    line = line.replace(/^#{1,6}[ \t]+/, '');
    line = line.replace(/^>[ \t]?/, '');
    line = line.replace(/^[-*+][ \t]+/, '');
    line = line.replace(/^\d+\.[ \t]+/, '');
    if (line.startsWith('|') && line.endsWith('|')) {
      line = line.slice(1, -1).split('|').map(cell => cell.trim()).filter(Boolean).join(', ');
    }
    return line.replace(/[ \t]+/g, ' ').replace(/[ \t]+([.,!?;:])/g, '$1').trim();
  });

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function splitLongParagraph(paragraph: string, maxChunkLength: number): string[] {
  if (paragraph.length <= maxChunkLength) return [paragraph];
  const chunks: string[] = [];
  let remaining = paragraph.trim();
  while (remaining.length > maxChunkLength) {
    const window = remaining.slice(0, maxChunkLength + 1);
    let splitAt = -1;
    for (let i = window.length - 1; i >= Math.floor(maxChunkLength * 0.45); i -= 1) {
      const ch = window[i];
      const next = window[i + 1];
      if ((ch === '.' || ch === '!' || ch === '?' || ch === ';') && (next === ' ' || next === undefined)) {
        splitAt = i + 1;
        break;
      }
    }
    if (splitAt === -1) {
      const lastSpace = window.lastIndexOf(' ');
      splitAt = lastSpace > Math.floor(maxChunkLength * 0.3) ? lastSpace : maxChunkLength;
    }
    // Never split between a UTF-16 high surrogate and its trailing low surrogate.
    if (splitAt > 0 && splitAt < remaining.length) {
      const prev = remaining.charCodeAt(splitAt - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) splitAt -= 1;
    }
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/** Splits clean spoken text into speechSynthesis-safe chunks (~400 chars) so engines never stall mid-article. */
export function splitIntoSpeechChunks(text: string, maxChunkLength = 420): string[] {
  const limit = Math.max(80, maxChunkLength);
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const paragraph of paragraphs) {
    out.push(...splitLongParagraph(paragraph, limit));
  }
  return out;
}

/** Prepares speakable chunks for an article, preferring whole stored text over feed summary. */
export function chunksForArticle(title: string, wholeText?: string | null, summary?: string | null, maxChunkLength = 420): string[] {
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const bodyRaw = (wholeText && wholeText.trim()) ? wholeText : (summary ?? '');
  const cleanBody = bodyRaw.replace(/\r\n?/g, '\n').trim();
  const parts: string[] = [];
  if (cleanTitle && !cleanBody.toLowerCase().startsWith(cleanTitle.toLowerCase())) {
    parts.push(...splitIntoSpeechChunks(cleanTitle, maxChunkLength));
  }
  if (cleanBody) {
    parts.push(...splitIntoSpeechChunks(cleanBody, maxChunkLength));
  }
  return parts;
}

/** Prepares speakable chunks for an agent answer, stripping markdown syntax and item:ID citations. */
export function chunksForChat(markdown: string, maxChunkLength = 420): string[] {
  const clean = stripMarkdownForSpeech(markdown);
  if (!clean) return [];
  return splitIntoSpeechChunks(clean, maxChunkLength);
}

const NOVELTY_VOICES = new Set([
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'eddy', 'flo',
  'fred', 'good news', 'grandma', 'grandpa', 'jester', 'junior', 'kathy', 'organ',
  'princess', 'ralph', 'reed', 'rocko', 'sandy', 'shelley', 'superstar', 'trinoids',
  'whisper', 'wobble', 'zarvox',
]);

const PREFERRED_NAMES = ['siri', 'premium', 'enhanced', 'natural', 'neural', 'samantha', 'ava', 'allison', 'zoe', 'daniel', 'karen', 'moira', 'tessa', 'alex', 'aria', 'guy', 'jenny'];

function voiceQualityScore(voice: SystemVoiceCandidate, locale: string): number {
  const target = locale.trim().toLowerCase().replace(/_/g, '-');
  const targetBase = target.split('-')[0] || 'en';
  const lang = voice.lang.trim().toLowerCase().replace(/_/g, '-');
  const langBase = lang.split('-')[0] || '';
  const lowerName = voice.name.trim().toLowerCase();
  const baseName = lowerName.replace(/\s*\([^)]*\)\s*/g, '').trim();

  let score = 0;
  if (lang === target) score += 600;
  else if (langBase === targetBase) score += 450;
  else if (langBase === 'en') score += 150;

  if (NOVELTY_VOICES.has(baseName) || NOVELTY_VOICES.has(lowerName)) {
    score -= 400;
  } else {
    if (voice.quality === 'premium') score += 340;
    else if (voice.quality === 'enhanced') score += 220;
    if (voice.localService) score += 80;
    if (voice.default) score += 40;
    for (let i = 0; i < PREFERRED_NAMES.length; i += 1) {
      if (lowerName.includes(PREFERRED_NAMES[i]!)) {
        score += 220 - i * 8;
        break;
      }
    }
  }
  return score;
}

/** Picks the user's chosen OS voice when available, otherwise ranks installed local voices to prefer natural/enhanced voices. */
export function chooseBestSystemVoice<T extends SystemVoiceCandidate>(
  voices: readonly T[],
  preferredUri?: string | null,
  locale = 'en-US',
): T | null {
  if (!voices.length) return null;
  if (preferredUri) {
    const exact = voices.find(voice => voice.voiceURI === preferredUri);
    if (exact) return exact;
  }
  // Never pick a remote browser speech voice automatically when on-device local voices exist.
  const localOnly = voices.filter(voice => voice.localService);
  const pool = localOnly.length > 0 ? localOnly : voices;
  let best = pool[0]!;
  let bestScore = voiceQualityScore(best, locale);
  for (let i = 1; i < pool.length; i += 1) {
    const candidate = pool[i]!;
    const score = voiceQualityScore(candidate, locale);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** Sorts installed OS voices for the Settings dropdown: local voices first, then matching language and higher quality. */
export function sortSystemVoices<T extends SystemVoiceCandidate>(
  voices: readonly T[],
  locale = 'en-US',
): T[] {
  return [...voices].sort((a, b) => {
    if (a.localService !== b.localService) return a.localService ? -1 : 1;
    const diff = voiceQualityScore(b, locale) - voiceQualityScore(a, locale);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
}
