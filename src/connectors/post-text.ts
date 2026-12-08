import { decodeEntities } from '../core/channel-types.js';
import type { PostLink, PostMedia } from '../core/posts.js';
import { imageUrl } from './images.js';

const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/** Keeps its length, so positions a provider gave still point at the same words. */
export const withoutControls = (text: string) => text.replace(CONTROL, ' ');
/** One line of a post, for titles and lists. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A web address that will still be one, and still fit, once it's normalized. */
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4000) return undefined;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 4096 ? url.href : undefined;
  } catch { return undefined; }
}

/** A date the rest of the app can store. A year past 9999 has no ordinary form. */
export function validDate(value: unknown): string | undefined {
  const date = typeof value === 'string' ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999 || date.getUTCFullYear() < 0) return undefined;
  return date.toISOString();
}

/** An image address that reads the same when it's checked again at the core. */
export function steadyImage(value: unknown): string | undefined {
  const once = imageUrl(value);
  return once && imageUrl(once) === once ? once : undefined;
}

const MEDIA_TITLES: Record<PostMedia['kind'], string> = { image: 'Photo', video: 'Video', gif: 'GIF', audio: 'Audio' };
/** What to call a post that has only this to show. */
export const mediaTitle = (media: PostMedia[]) => media.find(entry => entry.alt)?.alt ?? (media[0] ? MEDIA_TITLES[media[0].kind] : '');

const TOKEN = /<[^>]*>|[^<]+|</g;
const attribute = (tag: string, name: string) => {
  const value = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return value ? decodeEntities(value[1] ?? value[2] ?? '') : '';
};

/**
 * A post's HTML, read once from start to end, as words and the links within them. Nothing here is ever shown as markup.
 * Servers split a long address into hidden and visible parts, and put a fallback for older apps in front of a quote.
 */
export function htmlPost(html: unknown, limit = 10_000): { text: string; links: PostLink[] } {
  if (typeof html !== 'string') return { text: '', links: [] };
  let text = '';
  const links: PostLink[] = [];
  let open: { start: number; href: string; kind: PostLink['kind'] } | null = null;
  let hidden: { name: string; depth: number } | null = null;
  const spans: boolean[] = [];
  const lineBreak = (breaks: string) => {
    const kept = text.trimEnd();
    if (kept) text = kept + breaks;
  };
  for (const [token] of html.slice(0, 200_000).matchAll(TOKEN)) {
    if (text.length >= limit) break;
    const tag = token.length > 1 && token.startsWith('<') ? /^<\s*(\/?)\s*([a-z][a-z0-9]*)/i.exec(token) : null;
    if (tag) {
      const closing = Boolean(tag[1]);
      const name = tag[2]!.toLowerCase();
      const selfClosed = token.endsWith('/>');
      if (hidden) {
        if (name === hidden.name && !selfClosed) hidden.depth += closing ? -1 : 1;
        if (hidden.depth === 0) hidden = null;
        continue;
      }
      const kinds = closing ? '' : attribute(token, 'class');
      if (!closing && !selfClosed && (name === 'script' || name === 'style' || (name === 'span' && /\binvisible\b/.test(kinds)) || (name === 'p' && /\bquote-inline\b/.test(kinds)))) {
        hidden = { name, depth: 1 };
      } else if (name === 'br') lineBreak('\n');
      else if (name === 'p' && !closing) lineBreak('\n\n');
      else if (name === 'a' && !closing) open = { start: text.length, href: attribute(token, 'href'), kind: /\bhashtag\b/.test(kinds) ? 'tag' : /\bmention\b/.test(kinds) ? 'mention' : 'link' };
      else if (name === 'a' && open) {
        const end = text.trimEnd().length;
        if (open.href && end > open.start) links.push({ start: open.start, end, href: open.href, kind: open.kind });
        open = null;
      } else if (name === 'span') {
        if (!closing) spans.push(/\bellipsis\b/.test(kinds));
        else if (spans.pop()) text += '…';
      }
      continue;
    }
    if (hidden) continue;
    const words = withoutControls(decodeEntities(token)).replace(/\s+/g, ' ');
    text += !text || text.endsWith('\n') ? words.trimStart() : words;
  }
  const finished = text.trimEnd().slice(0, limit);
  return { text: finished, links: links.filter(entry => entry.end <= finished.length) };
}

/** Bluesky counts in bytes of UTF-8, and a window counts in UTF-16. */
export function byteSpan(text: string, start: unknown, end: unknown): { start: number; end: number } | null {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  const bytes = Buffer.from(text, 'utf8');
  if ((start as number) < 0 || (end as number) <= (start as number) || (end as number) > bytes.length) return null;
  return { start: bytes.subarray(0, start as number).toString('utf8').length, end: bytes.subarray(0, end as number).toString('utf8').length };
}
