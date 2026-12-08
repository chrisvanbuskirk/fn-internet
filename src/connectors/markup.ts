/**
 * Walks hostile markup in one pass. A regular expression over text like `<<<<` takes quadratic time, nothing can
 * interrupt it once it starts, and a feed can be 32 MiB, so one click on a bad feed could stop the server.
 */

/** Takes out script and style blocks with their contents. A block that never closes stays, and the next step sees it. */
export function withoutScripts(html: string, replacement = ''): string {
  const opening = /<(script|style)\b/gi;
  const unclosed = new Set<string>();
  let out = '';
  let at = 0;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    const name = match[1]!.toLowerCase();
    if (unclosed.has(name)) continue;
    const closing = new RegExp(`</${name}\\s*>`, 'gi');
    closing.lastIndex = match.index;
    if (!closing.exec(html)) { unclosed.add(name); continue; }
    out += html.slice(at, match.index) + replacement;
    at = closing.lastIndex;
    opening.lastIndex = at;
  }
  return out + html.slice(at);
}

/** Takes out HTML comments. One that never closes runs to the end, as it does in a browser. */
export function withoutComments(html: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = html.indexOf('<!--', at);
    if (open < 0) return out + html.slice(at);
    out += html.slice(at, open);
    const close = html.indexOf('-->', open + 4);
    if (close < 0) return out;
    at = close + 3;
  }
}

/** Replaces each tag, from a `<` to the next `>`, with a space. A `<` with no `>` after it is left as text. */
export function withoutTags(html: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = html.indexOf('<', at);
    const close = open < 0 ? -1 : html.indexOf('>', open);
    if (close < 0) return out + html.slice(at);
    out += `${html.slice(at, open)} `;
    at = close + 1;
  }
}

/** Each complete tag with this name. One longer than any real tag is skipped, and later ones are still found. */
export function* tagsNamed(html: string, name: string, maxLength = 8192): Generator<string> {
  const opening = new RegExp(`<${name}\\b`, 'gi');
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    const close = html.indexOf('>', match.index);
    if (close < 0) return;
    if (close - match.index < maxLength) yield html.slice(match.index, close + 1);
    opening.lastIndex = close + 1;
  }
}

/** What the first title element holds, if it has one. */
export function firstTitle(html: string): string | undefined {
  const open = /<title(?:\s|>)/i.exec(html);
  const start = open ? html.indexOf('>', open.index) : -1;
  if (start < 0) return undefined;
  const closing = /<\/title\s*>/gi;
  closing.lastIndex = start;
  const end = closing.exec(html);
  return end ? html.slice(start + 1, end.index) : undefined;
}

/** The attributes of one complete tag, with lower-case names. Malformed ones are skipped. */
export function attributes(tag: string): Record<string, string> {
  const found = Object.create(null) as Record<string, string>;
  const space = (at: number) => { const char = tag[at]; return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f'; };
  let at = 1;
  while (at < tag.length && !space(at) && tag[at] !== '>') at += 1;
  while (at < tag.length) {
    while (at < tag.length && (space(at) || tag[at] === '/')) at += 1;
    const start = at;
    while (at < tag.length && !space(at) && tag[at] !== '=' && tag[at] !== '>' && tag[at] !== '/') at += 1;
    const name = tag.slice(start, at);
    while (at < tag.length && space(at)) at += 1;
    if (tag[at] !== '=') { if (at === start) at += 1; continue; }
    at += 1;
    while (at < tag.length && space(at)) at += 1;
    const quote = tag[at];
    let value: string;
    if (quote === '"' || quote === "'") {
      const end = tag.indexOf(quote, at + 1);
      if (end < 0) break;
      value = tag.slice(at + 1, end);
      at = end + 1;
    } else {
      const begin = at;
      while (at < tag.length && !space(at) && tag[at] !== '>') at += 1;
      value = tag.slice(begin, at);
    }
    if (name && name.length <= 64) found[name.toLowerCase()] = value;
  }
  return found;
}

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
};

/**
 * The text outside tags and script and style blocks, up to `most` characters. Markup costs nothing, however much of it
 * there is, so words after a large inline image or stylesheet are still found, and long text stops as soon as there's enough.
 */
function visibleText(html: string, most: number): string {
  const unclosed = new Set<string>();
  let out = '';
  let spaced = false;
  let at = 0;
  for (;;) {
    const open = html.indexOf('<', at);
    if (open !== at) {
      const end = open < 0 ? html.length : open;
      out += html.slice(at, Math.min(end, at + most - out.length));
      spaced = false;
    }
    if (open < 0 || out.length >= most) return out;
    // Most tags aren't these, so this only looks closer at an `s`.
    const block = (html.charCodeAt(open + 1) | 32) === 115 ? /^<(script|style)\b/i.exec(html.slice(open, open + 8))?.[1]?.toLowerCase() : undefined;
    let next = -1;
    if (block && !unclosed.has(block)) {
      const closing = new RegExp(`</${block}\\s*>`, 'gi');
      closing.lastIndex = open;
      if (closing.exec(html)) next = closing.lastIndex;
      else unclosed.add(block);
    }
    if (next < 0) {
      const close = html.indexOf('>', open);
      if (close < 0) return out + html.slice(open, open + most - out.length);
      next = close + 1;
    }
    if (!spaced) { out += ' '; spaced = true; }
    at = next;
  }
}

const decoded = (text: string) => text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
  if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match;
  const number = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
  return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : '';
});

// The bidi controls could make a name display in a different order from what it says.
const tidied = (text: string) => text.replace(/[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Text with markup and entities taken out, and at most `limit` characters of it. What it costs depends on what it keeps,
 * not on how long the input is, where a hostile description used to cost forty times its own size in memory.
 */
export function plainText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const first = decoded(visibleText(value, Math.max(200_000, limit * 64)));
  // Entities can spell out more markup.
  const text = decoded(withoutTags(withoutScripts(first, ' ')));
  return tidied(text).slice(0, limit);
}

// Where one paragraph ends and the next begins. Anything else, such as a link or emphasis, is part of the line it's in.
const BLOCKS = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);
// Their contents aren't the article's words.
const UNSEEN = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'select', 'textarea', 'button', 'form']);
const LONGEST_NAME = 10;
/** A real article of 100,000 characters has a few thousand tags. Markup with this many and too few words is not one. */
const MOST_TAGS = 400_000;

/** A tag's name in lower case, from just after its `<` or `</`, or '' when it has none. No pattern, so each tag costs the same. */
function tagName(html: string, at: number): string {
  let end = at;
  while (end - at <= LONGEST_NAME) {
    const code = html.charCodeAt(end) | 32;
    if ((code >= 97 && code <= 122) || (end > at && code >= 48 && code <= 57)) end += 1; else break;
  }
  return end === at || end - at > LONGEST_NAME ? '' : html.slice(at, end).toLowerCase();
}

/** Just past the next closing tag with this name, in any case, or -1. */
function closingTag(html: string, name: string, from: number): number {
  const closing = new RegExp(`</${name}\\s*>`, 'gi');
  closing.lastIndex = from;
  return closing.exec(html) ? closing.lastIndex : -1;
}

/**
 * The text of some markup, broken into lines where its blocks are, and at most `room` characters of it. One pass: every
 * search starts where the last one ended, a block that never closes is only looked for once, and it stops as soon as it
 * has enough, or has passed more tags than an article has. `more` says it stopped before the end.
 */
function blockLines(html: string, room: number): { lines: string[]; more: boolean } {
  const parts: string[] = [];
  const unclosed = new Set<string>();
  const done = (more: boolean) => ({ lines: parts.join('').split('\n'), more });
  let size = 0;
  let tags = 0;
  let at = 0;
  while (at < html.length) {
    if (size >= room || tags >= MOST_TAGS) return done(true);
    const open = html.indexOf('<', at);
    const stop = open < 0 ? html.length : open;
    if (stop > at) {
      const text = html.slice(at, Math.min(stop, at + room - size));
      parts.push(text);
      size += text.length;
      if (text.length < stop - at) return done(true);
    }
    if (open < 0) break;
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      if (close < 0) break;
      at = close + 3;
      continue;
    }
    const close = html.indexOf('>', open + 1);
    // A `<` with no `>` anywhere after it is the last thing there is, and isn't a tag.
    if (close < 0) break;
    at = close + 1;
    tags += 1;
    const closing = html.charCodeAt(open + 1) === 47;
    const name = tagName(html, open + (closing ? 2 : 1));
    if (!name) continue;
    if (!closing && UNSEEN.has(name) && html.charCodeAt(close - 1) !== 47 && !unclosed.has(name)) {
      const end = closingTag(html, name, at);
      if (end >= 0) { at = end; continue; }
      // An unclosed script or stylesheet hides the rest in a browser too.
      if (name === 'script' || name === 'style') break;
      unclosed.add(name);
      continue;
    }
    // Counted, so a million empty paragraphs end the walk as surely as a million words would.
    if (BLOCKS.has(name)) { parts.push('\n'); size += 1; }
  }
  return done(false);
}

/**
 * Everything an article's markup says, as plain text with one paragraph a line, and at most `limit` characters of it.
 * `truncated` says there was more. It's only ever shown as text, and nothing here builds a tree from the markup.
 * Feeds sometimes escape their markup twice, so a line with entities is decoded and broken once more before its tags go.
 */
export function articleText(value: unknown, limit: number): { text: string; truncated: boolean } {
  if (typeof value !== 'string') return { text: '', truncated: false };
  // Entities take more room than what they stand for, so this reads further than it keeps.
  const first = blockLines(value, limit * 2);
  const kept: string[] = [];
  let size = 0;
  let truncated = first.more;
  all: for (const line of first.lines) {
    if (!line.trim()) continue;
    for (const part of line.includes('&') ? blockLines(decoded(line), limit * 2).lines : [line]) {
      // Most lines are only words by now, and don't need the full treatment.
      const text = part.includes('<') || part.includes('&') ? plainText(part, limit) : tidied(part);
      if (!text) continue;
      const room = limit - size - (kept.length ? 1 : 0);
      if (room <= 0) { truncated = true; break all; }
      if (text.length > room) truncated = true;
      const piece = text.slice(0, room);
      size += piece.length + (kept.length ? 1 : 0);
      kept.push(piece);
    }
  }
  return { text: kept.join('\n'), truncated };
}

/** How long a last line can be and still be a link to the rest of an article, and how much of a longer one is read. */
const LINK_LINE = 80;
/** What a feed that carries only the start of an article says where it stops. English only, as the feeds that say it mostly are. */
const READ_ON = ['read more', 'read the rest', 'read the full', 'read the whole', 'read full', 'continue reading', 'keep reading',
  'view the full', 'see the full', 'view full', 'full story', 'full article', 'full post', 'click here to read', 'more »', 'more →', 'more >'];
/** What can follow the last word of a text without being part of it. */
const CLOSERS = new Set([']', ')', '}', '"', '\'', '»', '›', '”', '’', '>', ' ', '\u00a0']);

const lastLine = (text: string) => text.slice(text.lastIndexOf('\n') + 1);
/** Whether `words` says one of those phrases at or after `from`, as words of its own and not the inside of a longer one. */
function saysReadOn(words: string, from = 0): boolean {
  return READ_ON.some(phrase => {
    for (let at = words.indexOf(phrase, from); at >= 0; at = words.indexOf(phrase, at + 1)) {
      const before = at > 0 ? words[at - 1]! : ' ';
      if (before.toLowerCase() === before.toUpperCase()) return true;
    }
    return false;
  });
}

/**
 * Whether an article's text, as `articleText` made it, ends the way an excerpt does: on an ellipsis, on a short last
 * line that links to the rest, or on an ellipsis with such a link after it. WordPress's "The post … appeared first on …"
 * follows whole articles and excerpts alike, so the line before it is the one read. Only the last line is looked at,
 * so the cost doesn't grow with the text. It errs toward yes: a whole article that happens to end this way is only
 * called what the feed carried, while an excerpt called whole would stop anyone looking for the rest.
 */
export function stopsEarly(text: string): boolean {
  let rest = text.trimEnd();
  let line = lastLine(rest);
  const start = line.slice(0, 600).toLowerCase();
  if (start.startsWith('the post ') && start.includes(' appeared first on ')) {
    rest = rest.slice(0, rest.length - line.length).trimEnd();
    line = lastLine(rest);
  }
  if (!rest) return true;
  const end = line.slice(-LINK_LINE).toLowerCase();
  let last = end.length;
  while (last > 0 && CLOSERS.has(end[last - 1]!)) last -= 1;
  const bare = end.slice(0, last);
  if (bare.endsWith('…') || bare.endsWith('...')) return true;
  if (line.length <= LINK_LINE && saysReadOn(end)) return true;
  const dots = Math.max(end.lastIndexOf('…'), end.lastIndexOf('...'));
  return dots >= 0 && saysReadOn(end, dots);
}
