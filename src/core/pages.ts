import { plainText } from '../connectors/rss.js';

const MAX_TEXT_BYTES = 20_000;
const MAX_SCANNED_CHARS = 40_000;
const MAX_TITLE_CHARS = 200;
const THIN_TEXT_CHARS = 200;
const SKIPPED = new Set(['aside', 'audio', 'button', 'canvas', 'embed', 'footer', 'form', 'head', 'iframe', 'map', 'nav', 'noscript', 'object', 'script', 'select', 'style', 'svg', 'template', 'textarea', 'video']);
const BLOCK = new Set(['address', 'article', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);

export interface PageContents { title: string; text: string; truncated: boolean }

/** Only A to Z, so positions in this match positions in the page. */
const asciiLower = (text: string) => text.replace(/[A-Z]+/g, letters => letters.toLowerCase());

/**
 * Walks the page once, because a hostile one can hold a million unclosed tags and a regular expression
 * would stop the server on it. The result is only ever text for a model, never rendered.
 */
function scan(html: string, lower: string, start: number, end: number): string {
  const parts: string[] = [];
  const unclosed = new Set<string>();
  let size = 0;
  let at = start;
  while (at < end && size < MAX_SCANNED_CHARS) {
    const open = lower.indexOf('<', at);
    const stop = open < 0 || open >= end ? end : open;
    if (stop > at) {
      parts.push(html.slice(at, Math.min(stop, at + MAX_SCANNED_CHARS - size)));
      size += stop - at;
    }
    if (stop === end) break;
    if (lower.startsWith('<!--', open)) {
      const close = lower.indexOf('-->', open + 4);
      if (close < 0) break;
      at = close + 3;
      continue;
    }
    const tagEnd = lower.indexOf('>', open + 1);
    if (tagEnd < 0) break;
    at = tagEnd + 1;
    const name = /^<\/?([a-z][a-z0-9-]*)/.exec(lower.slice(open, Math.min(open + 40, at)))?.[1];
    if (!name) continue;
    if (lower[open + 1] !== '/' && lower[tagEnd - 1] !== '/' && SKIPPED.has(name)) {
      // An unclosed script hides the rest of the page in a browser too.
      const close = unclosed.has(name) ? -1 : lower.indexOf(`</${name}`, at);
      if (close < 0) {
        if (name === 'script' || name === 'style') break;
        unclosed.add(name);
        continue;
      }
      const after = lower.indexOf('>', close);
      if (after < 0) break;
      at = after + 1;
      continue;
    }
    if (BLOCK.has(name)) { parts.push('\n'); size += 1; }
  }
  return parts.join('').split('\n').map(line => plainText(line, MAX_SCANNED_CHARS)).filter(Boolean).join('\n');
}

/** Cut on a character, so a long page in any language still fits what a tool may return. */
function fitted(text: string): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= MAX_TEXT_BYTES) return { text, truncated: false };
  return { text: bytes.subarray(0, MAX_TEXT_BYTES).toString('utf8').replace(/�+$/, '').trimEnd(), truncated: true };
}

/** Text another service already took out of a page, such as Firecrawl's markdown. Each line is cleaned on its own, as a scanned page's are. */
export function textContents(title: unknown, body: string): PageContents {
  const text = body.slice(0, MAX_SCANNED_CHARS).split('\n').map(line => plainText(line, MAX_SCANNED_CHARS)).filter(Boolean).join('\n');
  return { title: plainText(title, MAX_TITLE_CHARS), ...fitted(text) };
}

export function pageContents(body: string, contentType?: string): PageContents {
  if (contentType === 'text/plain') return { title: '', ...fitted(body.slice(0, MAX_SCANNED_CHARS).trim()) };
  const lower = asciiLower(body);
  const titleAt = lower.indexOf('<title');
  const titleOpen = titleAt < 0 ? -1 : lower.indexOf('>', titleAt);
  const titleClose = titleOpen < 0 ? -1 : lower.indexOf('</title', titleOpen);
  const title = titleClose < 0 ? '' : plainText(body.slice(titleOpen + 1, Math.min(titleClose, titleOpen + 2_000)), MAX_TITLE_CHARS);
  let text = '';
  for (const tag of ['article', 'main']) {
    const from = lower.indexOf(`<${tag}`);
    const to = lower.lastIndexOf(`</${tag}`);
    if (from >= 0 && to > from) {
      text = scan(body, lower, from, to);
      break;
    }
  }
  // A page's main element can be nearly empty until scripts run, so the rest is worth reading then.
  if (text.length < THIN_TEXT_CHARS) text = scan(body, lower, 0, body.length);
  return { title, ...fitted(text) };
}
