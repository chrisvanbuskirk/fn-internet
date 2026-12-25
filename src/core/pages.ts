import { plainText } from '../connectors/rss.js';
import { stopsEarly } from '../connectors/markup.js';
import { MAX_ITEM_TEXT } from './types.js';

const MAX_TEXT_BYTES = 20_000;
const MAX_SCANNED_CHARS = 40_000;
const MAX_ARTICLE_SCAN_CHARS = 240_000;
const MAX_TITLE_CHARS = 200;
const THIN_TEXT_CHARS = 200;
const MIN_ARTICLE_CHARS = 220;
const MIN_SINGLE_PARAGRAPH_CHARS = 350;
const MAX_JSON_LD_BLOCKS = 20;
const MAX_JSON_LD_BYTES = 200_000;
const SKIPPED = new Set(['aside', 'audio', 'button', 'canvas', 'dialog', 'embed', 'footer', 'form', 'head', 'iframe', 'map', 'menu', 'nav', 'noscript', 'object', 'script', 'select', 'style', 'svg', 'template', 'textarea', 'video']);
const ARTICLE_SKIPPED = new Set([...SKIPPED, 'figcaption']);
const BODY_SKIPPED = new Set([...ARTICLE_SKIPPED, 'header']);
const BLOCK = new Set(['address', 'article', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);
const CHROME_CONTAINERS = new Set(['div', 'section', 'ul', 'ol', 'li', 'p', 'span', 'figure', 'header']);
const CHROME_ATTR = /(?:data-print-layout\s*=\s*["']hide["']|aria-hidden\s*=\s*["']true["']|data-event\s*=\s*["']recirculation["']|role\s*=\s*["'](?:navigation|complementary|banner|contentinfo|search|toolbar)["']|(?:class|id|data-testid|data-component)\s*=\s*["'][^"']*(?:\brelated[-_](?:topics|stories|articles|links|posts|content|box|rail|list)\b|\brecirc(?:ulation)?\b|\bmost[-_]?popular\b|\bpopular[-_]?posts\b|\brecommended[-_]?(?:stories|posts|articles)\b|\btopic[-_]?list\b|\bloop[-_]?card\b|\bwp-block-query\b|\bshare[-_]?(?:bar|tools|buttons|links|page)\b|\bsocial[-_]?(?:share|links)\b|\bnewsletter[-_]?(?:signup|promo|box|cta)\b|\bcomments?[-_]?(?:section|list|wrapper)\b|\bbreadcrumbs?\b|\blinks[-_]?list\b|\bmedia[-_]?caption\b|\bpromo[-_]?(?:box|card|banner|cta)\b|\binline[-_]?cta\b|\bmarfeel\b)[^"']*["'])/i;

export interface PageContents { title: string; text: string; truncated: boolean }
export type PublicArticleOutcome =
  | { status: 'ok'; title: string; text: string; truncated: boolean; whole: boolean }
  | { status: 'paywalled' | 'blocked' | 'no_text' };

/** Only A to Z, so positions in this match positions in the page. */
const asciiLower = (text: string) => text.replace(/[A-Z]+/g, letters => letters.toLowerCase());

/**
 * Walks the page once, because a hostile one can hold a million unclosed tags and a regular expression
 * would stop the server on it. The result is only ever text for a model, never rendered.
 */
function skipBalancedFrom(lower: string, tag: string, afterOpen: number, end: number): number {
  const openToken = `<${tag}`;
  const closeToken = `</${tag}`;
  let depth = 1;
  let cursor = afterOpen;
  while (cursor < end && depth > 0) {
    const nextOpen = lower.indexOf(openToken, cursor);
    const nextClose = lower.indexOf(closeToken, cursor);
    if (nextClose < 0 || nextClose >= end) return -1;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      if (isTagBoundary(lower[nextOpen + openToken.length])) {
        const innerEnd = lower.indexOf('>', nextOpen + openToken.length);
        if (innerEnd < 0 || innerEnd >= end) return -1;
        if (lower[innerEnd - 1] !== '/') depth += 1;
        cursor = innerEnd + 1;
      } else {
        cursor = nextOpen + openToken.length;
      }
    } else if (isTagBoundary(lower[nextClose + closeToken.length])) {
      depth -= 1;
      const endGt = lower.indexOf('>', nextClose + closeToken.length);
      if (endGt < 0 || endGt > end) return -1;
      cursor = endGt + 1;
    } else {
      cursor = nextClose + closeToken.length;
    }
  }
  return depth === 0 ? cursor : -1;
}

function scan(html: string, lower: string, start: number, end: number, maxChars = MAX_SCANNED_CHARS, skipped: ReadonlySet<string> = SKIPPED, stripChrome = false): string {
  const parts: string[] = [];
  const unclosed = new Set<string>();
  const unclosedChrome = new Set<string>();
  let size = 0;
  let at = start;
  while (at < end && size < maxChars) {
    const open = lower.indexOf('<', at);
    const stop = open < 0 || open >= end ? end : open;
    if (stop > at) {
      parts.push(html.slice(at, Math.min(stop, at + maxChars - size)));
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
    const isClosing = lower[open + 1] === '/';
    const selfClosing = lower[tagEnd - 1] === '/';
    const name = /^<\/?([a-z][a-z0-9-]*)/.exec(lower.slice(open, Math.min(open + 40, at)))?.[1];
    if (!name) continue;
    if (!isClosing && !selfClosing && skipped.has(name)) {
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
    if (stripChrome && !isClosing && !selfClosing && CHROME_CONTAINERS.has(name) && !unclosedChrome.has(name)) {
      const tagSlice = lower.slice(open, Math.min(tagEnd, open + 600));
      if (CHROME_ATTR.test(tagSlice) || /\shidden(?:\s*=|\s|$)/.test(tagSlice)) {
        const afterSkipped = skipBalancedFrom(lower, name, at, end);
        if (afterSkipped < 0) unclosedChrome.add(name);
        else { at = afterSkipped; continue; }
      }
    }
    if (BLOCK.has(name)) { parts.push('\n'); size += 1; }
  }
  const lines: string[] = [];
  for (const rawLine of parts.join('').split('\n')) {
    const cleaned = plainText(rawLine.replace(/[\u200b\u2060\ufeff]/g, ''), maxChars);
    if (!cleaned) continue;
    if (lines.length > 0 && lines[lines.length - 1] === cleaned) continue;
    lines.push(cleaned);
  }
  return lines.join('\n');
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

function isTagBoundary(char: string | undefined): boolean {
  return char === undefined || char === '>' || char === '/' || char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

/** Finds up to `limit` top-level `<tag ...>...</tag>` byte ranges in one linear pass, handling nested tags of the same name. */
function findBalancedRanges(lower: string, tag: string, limit: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const openToken = `<${tag}`;
  const closeToken = `</${tag}`;
  let at = 0;
  while (at < lower.length && ranges.length < limit) {
    const start = lower.indexOf(openToken, at);
    if (start < 0) break;
    if (!isTagBoundary(lower[start + openToken.length])) {
      at = start + openToken.length;
      continue;
    }
    const openEnd = lower.indexOf('>', start + openToken.length);
    if (openEnd < 0) break;
    if (lower[openEnd - 1] === '/') {
      at = openEnd + 1;
      continue;
    }
    let depth = 1;
    let cursor = openEnd + 1;
    let closeAt = -1;
    while (cursor < lower.length && depth > 0) {
      const nextOpen = lower.indexOf(openToken, cursor);
      const nextClose = lower.indexOf(closeToken, cursor);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        if (isTagBoundary(lower[nextOpen + openToken.length])) {
          const innerEnd = lower.indexOf('>', nextOpen + openToken.length);
          if (innerEnd < 0) break;
          if (lower[innerEnd - 1] !== '/') depth += 1;
          cursor = innerEnd + 1;
        } else {
          cursor = nextOpen + openToken.length;
        }
      } else {
        if (isTagBoundary(lower[nextClose + closeToken.length])) {
          depth -= 1;
          const endGt = lower.indexOf('>', nextClose + closeToken.length);
          if (endGt < 0) break;
          if (depth === 0) closeAt = nextClose;
          cursor = endGt + 1;
        } else {
          cursor = nextClose + closeToken.length;
        }
      }
    }
    if (closeAt > openEnd) {
      ranges.push([openEnd + 1, closeAt]);
      at = cursor;
    } else {
      ranges.push([openEnd + 1, lower.length]);
      break;
    }
  }
  return ranges;
}

function jsonLdMarksPaywall(node: unknown, budget: { left: number }, depth = 0): boolean {
  if (depth > 5 || budget.left <= 0 || !node || typeof node !== 'object') return false;
  budget.left -= 1;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (jsonLdMarksPaywall(item, budget, depth + 1)) return true;
    }
    return false;
  }
  const record = node as Record<string, unknown>;
  const free = record.isAccessibleForFree;
  if (free === false || (typeof free === 'string' && free.trim().toLowerCase() === 'false')) return true;
  if (Array.isArray(record['@graph']) && jsonLdMarksPaywall(record['@graph'], budget, depth + 1)) return true;
  if (record.mainEntity && jsonLdMarksPaywall(record.mainEntity, budget, depth + 1)) return true;
  return false;
}

/** Single linear pass over JSON-LD script blocks to detect standard `isAccessibleForFree: false` paywall declarations. */
function hasJsonLdPaywall(html: string, lower: string): boolean {
  let at = 0;
  let blocks = 0;
  while (at < lower.length && blocks < MAX_JSON_LD_BLOCKS) {
    const start = lower.indexOf('<script', at);
    if (start < 0) break;
    const tagEnd = lower.indexOf('>', start + 7);
    if (tagEnd < 0) break;
    const close = lower.indexOf('</script', tagEnd + 1);
    if (close < 0) break;
    const attrs = lower.slice(start + 7, tagEnd);
    at = close + 9;
    if (!attrs.includes('application/ld+json')) continue;
    blocks += 1;
    if (close - (tagEnd + 1) > MAX_JSON_LD_BYTES) continue;
    try {
      const parsed = JSON.parse(html.slice(tagEnd + 1, close));
      if (jsonLdMarksPaywall(parsed, { left: 100 })) return true;
    } catch { /* Malformed JSON-LD is ignored. */ }
  }
  return false;
}

const CHALLENGE_TITLE = /(?:just a moment|attention required|are you a robot|access denied|enable javascript|please verify|verify you are human|robot check|security check|ddos protection|subscribe to read|sign in to read|log in to read|403 forbidden|404 not found|page not found)/i;
const CHALLENGE_HTML = /(?:cf-browser-verification|\/cdn-cgi\/challenge-platform|geo\.captcha-delivery\.com|px-captcha)/i;

function looksLikeChallengeOrGate(title: string, text: string, lower: string): boolean {
  if (CHALLENGE_TITLE.test(title)) return true;
  if (text.length < 900 && CHALLENGE_HTML.test(lower)) return true;
  return false;
}

function richerThanSummary(text: string, summary?: string): boolean {
  const base = summary?.trim() ?? '';
  if (!base) return true;
  if (text.length >= base.length + 120 && text.length >= Math.round(base.length * 1.2)) return true;
  if (text.includes('\n') && !base.includes('\n') && text.length >= Math.max(300, base.length + 60)) return true;
  return false;
}

const LEADING_CHROME = /^(?:image source,.*|image caption,|published(?:\s*\d.*)?|updated(?:\s+\d.*)?|share|share page|about sharing|subsection|get our .{1,50} (?:email|newsletter)|sign up for .{1,50} newsletter|by|by[A-Z][a-z].{1,50}|\d+\s+(?:minutes?|hours?|days?)\s+ago|\d{1,2}\s+[A-Z][a-z]+\s+\d{4}(?:,\s*\d{1,2}:\d{2}\s*[A-Z]{2,5})?)$/i;
const TRAILING_CUTOFF = /^(?:related topics|related stories|related articles|more on this story|more [a-z ]{1,25} from .{1,30}|explore more on these topics|most popular|recommended|get in touch|share page|share this (?:story|article)|about sharing|reuse this content|follow your club with .+|get .{1,40} sent straight to your phone|listen to the latest .{1,40}|watch every .{1,40}|sign up for our waitlist|register now)$/i;

function normalizeHeadline(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Removes duplicated leading headline/byline/caption chrome and trailing related-story/topic footer boilerplate. */
function cleanArticleText(raw: string, titles: readonly string[]): string {
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  const norms = titles
    .map(value => normalizeHeadline(value.split(/\s+[|\-–—]\s+/)[0] ?? value))
    .filter(value => value.length >= 12);

  let start = 0;
  let checked = 0;
  while (start < lines.length && checked < 8) {
    const line = lines[start]!;
    const norm = normalizeHeadline(line);
    const duplicatesTitle = norm.length >= 12 && norms.some(target => norm === target || target.includes(norm) || norm.includes(target));
    if (duplicatesTitle || LEADING_CHROME.test(line)) {
      start += 1;
      checked += 1;
      continue;
    }
    // Skip a very short leading section/category kicker (1-3 words) right above the first paragraph.
    if (line.length <= 28 && !/[.!?]$/.test(line) && start + 1 < lines.length && lines[start + 1]!.length >= 80) {
      start += 1;
      checked += 1;
      continue;
    }
    break;
  }

  let end = lines.length;
  let substantiveBefore = 0;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (substantiveBefore >= 2 && TRAILING_CUTOFF.test(line)) {
      end = i;
      break;
    }
    if (line.length >= 80) substantiveBefore += 1;
  }
  while (end > start && /^(?:share|reuse this content|about sharing|news|features|published|updated)$/i.test(lines[end - 1]!)) {
    end -= 1;
  }
  return lines.slice(start, end).join('\n');
}

/**
 * Extracts a full public article for storage in `item_texts`, rejecting paywalled pages, bot challenges,
 * short teasers, and pages that add nothing beyond an existing feed summary. Never runs scripts or stores markup.
 */
export function extractPublicArticle(body: string, contentType?: string, existingSummary?: string, itemTitle?: string): PublicArticleOutcome {
  if (contentType === 'text/plain') {
    const cleaned = body
      .slice(0, MAX_ARTICLE_SCAN_CHARS)
      .split('\n')
      .map(line => plainText(line, MAX_ITEM_TEXT))
      .filter(Boolean)
      .join('\n');
    const truncated = cleaned.length > MAX_ITEM_TEXT;
    const text = truncated ? cleaned.slice(0, MAX_ITEM_TEXT).trimEnd() : cleaned;
    if (text.length < MIN_ARTICLE_CHARS || (text.length < MIN_SINGLE_PARAGRAPH_CHARS && !text.includes('\n'))) {
      return { status: 'no_text' };
    }
    if (!richerThanSummary(text, existingSummary)) return { status: 'no_text' };
    return { status: 'ok', title: '', text, truncated, whole: !truncated && !stopsEarly(text) };
  }

  const lower = asciiLower(body);
  if (hasJsonLdPaywall(body, lower)) return { status: 'paywalled' };

  const titleAt = lower.indexOf('<title');
  const titleOpen = titleAt < 0 ? -1 : lower.indexOf('>', titleAt);
  const titleClose = titleOpen < 0 ? -1 : lower.indexOf('</title', titleOpen);
  const title = titleClose < 0 ? '' : plainText(body.slice(titleOpen + 1, Math.min(titleClose, titleOpen + 2_000)), MAX_TITLE_CHARS);

  let best = '';
  for (const [start, end] of findBalancedRanges(lower, 'article', 20)) {
    const candidate = scan(body, lower, start, end, MAX_ARTICLE_SCAN_CHARS, ARTICLE_SKIPPED, true);
    if (candidate.length > best.length) best = candidate;
  }
  if (best.length < 400) {
    for (const [start, end] of findBalancedRanges(lower, 'main', 5)) {
      const candidate = scan(body, lower, start, end, MAX_ARTICLE_SCAN_CHARS, ARTICLE_SKIPPED, true);
      if (candidate.length > best.length) best = candidate;
    }
  }
  if (best.length < 400) {
    const bodyStart = lower.indexOf('<body');
    const bodyOpen = bodyStart < 0 ? 0 : lower.indexOf('>', bodyStart) + 1;
    const bodyEnd = lower.lastIndexOf('</body');
    const candidate = scan(body, lower, bodyOpen > 0 ? bodyOpen : 0, bodyEnd > bodyOpen ? bodyEnd : body.length, MAX_ARTICLE_SCAN_CHARS, BODY_SKIPPED, true);
    if (candidate.length > best.length) best = candidate;
  }

  const cleaned = cleanArticleText(best, [itemTitle ?? '', title]);
  if (looksLikeChallengeOrGate(title, cleaned, lower)) return { status: 'blocked' };
  const truncated = cleaned.length > MAX_ITEM_TEXT;
  const text = truncated ? cleaned.slice(0, MAX_ITEM_TEXT).trimEnd() : cleaned;
  if (text.length < MIN_ARTICLE_CHARS || (text.length < MIN_SINGLE_PARAGRAPH_CHARS && !text.includes('\n'))) {
    return { status: 'no_text' };
  }
  const cutEarly = stopsEarly(text);
  if (cutEarly && text.length < 1_200) return { status: 'paywalled' };
  if (!richerThanSummary(text, existingSummary)) return { status: 'no_text' };
  return { status: 'ok', title, text, truncated, whole: !truncated && !cutEarly };
}

/** Classifies a plain-HTTP page fetch error for automatic backoff and user-facing messages. */
export function classifyPublicFetchError(error: unknown): 'paywalled' | 'blocked' | 'failed' {
  const message = error instanceof Error ? error.message : '';
  if (/\bHTTP 402\b/i.test(message)) return 'paywalled';
  if (/\bHTTP (?:401|403|429|451)\b/i.test(message) || /returned a challenge/i.test(message)) return 'blocked';
  return 'failed';
}
