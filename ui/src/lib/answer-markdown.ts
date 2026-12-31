/**
 * Text-only Markdown parser for on-board agent answers.
 *
 * Security boundary: answers never produce raw HTML, clickable arbitrary links, or images.
 * Only core-verified library citations and web_search links matched via ParseInlineOptions
 * (plus citations handled by the caller on leaf text nodes) become interactive; unverified
 * targets stay literal text. Parsing is strictly linear-time with bounded inline nesting so
 * hostile model output cannot stall the window or create remote requests.
 */

export type AnswerBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; text: string }
  /** `levels` is there only when some item sits under another, and says how deep each one is. */
  | { type: 'ul'; items: string[]; levels?: number[] }
  | { type: 'ol'; start: number; items: string[] }
  | { type: 'quote'; lines: string[] }
  | { type: 'code'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' };

export interface ParseInlineOptions {
  /**
   * Returns a normalized link target when `[label](target)` is a core-verified library citation or
   * web_search link; returns null for everything else so unverified links remain literal text.
   */
  matchLinkTarget?: (rawTarget: string) => { kind: 'citation' | 'web'; target: string } | null;
  /**
   * Returns a normalized URL when a bare `http(s)://...` token is a core-verified web_search link;
   * returns null for everything else (while still shielding URL characters like `_` from emphasis).
   */
  matchBareUrl?: (rawUrl: string) => string | null;
}

export type AnswerInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: AnswerInline[] }
  | { type: 'em'; children: AnswerInline[] }
  | { type: 'del'; children: AnswerInline[] }
  | { type: 'link'; kind: 'citation' | 'web'; target: string; children: AnswerInline[] }
  | { type: 'url'; url: string; text: string };

const FENCE = /^\s{0,3}(`{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL_ITEM = /^[ \t]{0,12}[-*•]\s+(.*)$/;
const OL_ITEM = /^\s{0,3}(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const INDENTED = /^(?: {2,}|\t)[ \t]*\S/;
const MAX_LIST_LEVEL = 2;
const TABLE_SEP = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;
const MAX_TABLE_COLS = 12;
const MAX_TABLE_ROWS = 100;
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const MAX_INLINE_DEPTH = 4;

/** Splits one pipe-delimited markdown table row into trimmed cell strings in linear time. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    if (trimmed[idx] === '\\' && trimmed[idx + 1] === '|') {
      current += '|';
      idx += 1;
      continue;
    }
    if (trimmed[idx] === '|') {
      cells.push(current.trim());
      current = '';
      if (cells.length >= MAX_TABLE_COLS - 1) {
        current = trimmed.slice(idx + 1).replace(/\\\|/g, '|');
        break;
      }
      continue;
    }
    current += trimmed[idx]!;
  }
  cells.push(current.trim());
  return cells;
}

const isTableStart = (lines: readonly string[], index: number): boolean =>
  index + 1 < lines.length && lines[index]!.includes('|') && TABLE_SEP.test(lines[index + 1]!);

const isBlockStart = (lines: readonly string[], index: number): boolean => {
  const line = lines[index]!;
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || UL_ITEM.test(line) || OL_ITEM.test(line) || QUOTE.test(line) || isTableStart(lines, index);
};

const indentOf = (line: string): number => /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;

/**
 * How many lines from `index` carry on the list item above: an indented line of words, or one after a single blank
 * line, as an agent writes a paragraph under its numbered point. Anything that starts a block of its own ends the item.
 */
const carriesOnItem = (lines: readonly string[], index: number): number => {
  const words = (at: number) => at < lines.length && INDENTED.test(lines[at]!) && !isBlockStart(lines, at);
  if (words(index)) return 1;
  return lines[index]?.trim() === '' && words(index + 1) ? 2 : 0;
};

/** How deep each item sits, from its indentation against the items above it. `under` is a list these ones sit inside. */
function listLevels(indents: readonly number[], under: boolean): number[] {
  const open: number[] = [];
  const base = under ? 1 : 0;
  return indents.map(indent => {
    while (open.length > 1 && indent <= open.at(-2)! + 1) open.pop();
    if (!open.length || indent > open.at(-1)! + 1) open.push(indent);
    return Math.min(MAX_LIST_LEVEL, base + open.length - 1);
  });
}

/** Splits an agent answer into structured blocks in one pass over its lines. */
export function parseAnswerBlocks(raw: string): AnswerBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: AnswerBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const close = new RegExp(`^\\s{0,3}\`${`{${marker.length},}`}\\s*$`);
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i]!)) {
        body.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(4, heading[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: heading[2]! });
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (UL_ITEM.test(line)) {
      const items: string[] = [];
      const indents: number[] = [];
      while (i < lines.length) {
        const match = UL_ITEM.exec(lines[i]!);
        if (match) {
          items.push(match[1]!);
          indents.push(indentOf(lines[i]!));
          i += 1;
          continue;
        }
        const more = carriesOnItem(lines, i);
        if (!more) break;
        i += more;
        items[items.length - 1] += `\n${lines[i - 1]!.trim()}`;
      }
      const levels = listLevels(indents, blocks.at(-1)?.type === 'ol' && indents[0]! >= 2);
      blocks.push({ type: 'ul', items, ...(levels.some(level => level > 0) ? { levels } : {}) });
      continue;
    }

    const firstOl = OL_ITEM.exec(line);
    if (firstOl) {
      const start = Math.max(1, Number(firstOl[1]) || 1);
      const items: string[] = [];
      while (i < lines.length) {
        const match = OL_ITEM.exec(lines[i]!);
        if (match) {
          items.push(match[2]!);
          i += 1;
          continue;
        }
        const more = carriesOnItem(lines, i);
        if (!more) break;
        i += more;
        items[items.length - 1] += `\n${lines[i - 1]!.trim()}`;
      }
      blocks.push({ type: 'ol', start, items });
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const match = QUOTE.exec(lines[i]!);
        if (!match) break;
        quoted.push(match[1]!);
        i += 1;
      }
      blocks.push({ type: 'quote', lines: quoted });
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]!);
      i += 2; // Skip header + separator lines.
      const rows: string[][] = [];
      while (i < lines.length && rows.length < MAX_TABLE_ROWS && lines[i]!.trim() && lines[i]!.includes('|')) {
        const cells = splitTableRow(lines[i]!);
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines, i)) {
      para.push(lines[i]!);
      i += 1;
    }
    if (para.length) blocks.push({ type: 'paragraph', text: para.join('\n') });
  }

  return blocks;
}

const isSpace = (ch: string | undefined): boolean => ch === undefined || /\s/.test(ch);
const isWord = (ch: string | undefined): boolean => ch !== undefined && WORD_CHAR.test(ch);

function findClosing(text: string, from: number, marker: string, boundaryCheck: boolean): number {
  let pos = from;
  while (pos <= text.length - marker.length) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1) return -1;
    const innerEnd = idx;
    if (innerEnd > from && !isSpace(text[innerEnd - 1])) {
      // For single `*` or `_`, don't match inside a double `**` / `__` marker.
      if (marker.length === 1 && text[idx + 1] === marker) {
        pos = idx + 2;
        continue;
      }
      if (!boundaryCheck || !isWord(text[idx + marker.length])) return idx;
    }
    pos = idx + 1;
  }
  return -1;
}

const MAX_PAREN_DEPTH = 4;
const BARE_URL_START = /^https?:\/\//i;
const TRAILING_URL_PUNCT = /[.,;:!?]+$/;

/** Scans a balanced-parenthesis Markdown link `[label](target)` starting at `[` on a single line. */
function scanMarkdownLink(text: string, start: number, allowImage = false): { label: string; target: string; end: number } | null {
  // Never treat image syntax `![alt](url)` as a link unless explicitly scanning an image span to keep literal.
  if (!allowImage && start > 0 && text[start - 1] === '!') return null;
  let j = start + 1;
  let bracketDepth = 1;
  while (j < text.length && text[j] !== '\n') {
    const ch = text[j]!;
    if (ch === '[') {
      bracketDepth += 1;
      if (bracketDepth > 2) return null;
    } else if (ch === ']') {
      bracketDepth -= 1;
      if (bracketDepth === 0) break;
    }
    j += 1;
  }
  if (j >= text.length || text[j] !== ']' || text[j + 1] !== '(') return null;
  let k = j + 2;
  let parenDepth = 1;
  while (k < text.length && text[k] !== '\n') {
    const ch = text[k]!;
    if (ch === '(') {
      parenDepth += 1;
      if (parenDepth > MAX_PAREN_DEPTH) return null;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        const target = text.slice(j + 2, k);
        if (!target) return null;
        return { label: text.slice(start + 1, j), target, end: k + 1 };
      }
    } else if (/\s/.test(ch)) {
      // Allow whitespace inside an optional quoted title at the end of `(... "title")`.
      const tail = text.slice(k);
      const titleMatch = /^\s+(?:"[^"\n]*"|'[^'\n]*')\s*\)/.exec(tail);
      if (titleMatch && parenDepth === 1) {
        const target = text.slice(j + 2, k);
        if (!target) return null;
        return { label: text.slice(start + 1, j), target, end: k + titleMatch[0].length };
      }
      return null;
    }
    k += 1;
  }
  return null;
}

/** Scans a bare `http(s)://...` URL starting at `start`, preserving balanced parentheses (e.g. Wikipedia URLs). */
function scanBareUrl(text: string, start: number): number {
  let end = start;
  let parenDepth = 0;
  while (end < text.length) {
    const ch = text[end]!;
    if (/[\s<>[\]"']/.test(ch)) break;
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    end += 1;
  }
  return end;
}

/**
 * Parses inline bold, italic, strikethrough, inline code, and (when `options` supplies matchers)
 * core-verified Markdown links and bare URLs without creating unverified links, images, or HTML.
 */
export function parseAnswerInline(text: string, depth = 0, options?: ParseInlineOptions): AnswerInline[] {
  if (!text || depth >= MAX_INLINE_DEPTH) return text ? [{ type: 'text', text }] : [];
  const out: AnswerInline[] = [];
  let plain = '';
  const flush = () => {
    if (!plain) return;
    const last = out.at(-1);
    if (last?.type === 'text') last.text += plain;
    else out.push({ type: 'text', text: plain });
    plain = '';
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    // Inline code: `code` (no newlines inside).
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes('\n')) {
        flush();
        out.push({ type: 'code', text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Image syntax `![alt](url)` stays completely literal — never rendered as an image or linkified inside.
    if (ch === '!' && text[i + 1] === '[') {
      const img = scanMarkdownLink(text, i + 1, true);
      if (img) {
        plain += text.slice(i, img.end);
        i = img.end;
        continue;
      }
    }

    // Verified Markdown link: `[label](target)` — checked before emphasis so URLs with `_` or `*` and
    // formatted labels like `[**Title**](url)` parse cleanly without corrupting the target URL.
    if (ch === '[' && options?.matchLinkTarget) {
      const link = scanMarkdownLink(text, i);
      if (link) {
        const matched = options.matchLinkTarget(link.target);
        if (matched) {
          flush();
          const childOptions: ParseInlineOptions = { ...options, matchLinkTarget: undefined, matchBareUrl: undefined };
          out.push({
            type: 'link',
            kind: matched.kind,
            target: matched.target,
            children: parseAnswerInline(link.label.trim(), depth + 1, childOptions),
          });
          i = link.end;
          continue;
        }
      }
    }

    // Bare `http(s)://...` URL — always consumed atomically before `_` / `*` emphasis so underscores
    // inside URLs never turn into italic tags, and promoted to a link node only when verified.
    if ((ch === 'h' || ch === 'H') && BARE_URL_START.test(text.slice(i, i + 8))) {
      const end = scanBareUrl(text, i);
      const rawSpan = text.slice(i, end);
      if (rawSpan.length > 8) {
        if (options?.matchBareUrl) {
          const exact = options.matchBareUrl(rawSpan);
          if (exact) {
            flush();
            out.push({ type: 'url', url: exact, text: rawSpan });
            i = end;
            continue;
          }
          const trimmed = rawSpan.replace(TRAILING_URL_PUNCT, '');
          const matched = trimmed && trimmed !== rawSpan ? options.matchBareUrl(trimmed) : null;
          if (matched) {
            flush();
            out.push({ type: 'url', url: matched, text: trimmed });
            plain += rawSpan.slice(trimmed.length);
            i = end;
            continue;
          }
        }
        plain += rawSpan;
        i = end;
        continue;
      }
    }

    // Bold: **text**
    if (ch === '*' && text[i + 1] === '*' && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '**', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'strong', children: parseAnswerInline(text.slice(i + 2, end), depth + 1, options) });
        i = end + 2;
        continue;
      }
    }

    // Bold: __text__ (word-boundary guarded so snake_case stays literal)
    if (ch === '_' && text[i + 1] === '_' && !isWord(text[i - 1]) && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '__', true);
      if (end !== -1) {
        flush();
        out.push({ type: 'strong', children: parseAnswerInline(text.slice(i + 2, end), depth + 1, options) });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '~~', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'del', children: parseAnswerInline(text.slice(i + 2, end), depth + 1, options) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text* (not **)
    if (ch === '*' && text[i + 1] !== '*' && !isSpace(text[i + 1])) {
      const end = findClosing(text, i + 1, '*', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'em', children: parseAnswerInline(text.slice(i + 1, end), depth + 1, options) });
        i = end + 1;
        continue;
      }
    }

    // Italic: _text_ (word-boundary guarded so snake_case stays literal)
    if (ch === '_' && text[i + 1] !== '_' && !isWord(text[i - 1]) && !isSpace(text[i + 1])) {
      const end = findClosing(text, i + 1, '_', true);
      if (end !== -1) {
        flush();
        out.push({ type: 'em', children: parseAnswerInline(text.slice(i + 1, end), depth + 1, options) });
        i = end + 1;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }

  flush();
  return out;
}

/**
 * Builds ParseInlineOptions that accept only core-verified citation targets (when `matchCitationTarget`
 * matches) or normalized URLs present in `verifiedUrls`, leaving every other target literal text.
 */
export function verifiedInlineOptions(
  verifiedUrls: { readonly size: number; has(url: string): boolean },
  normalizeUrl: (raw: string) => string | null,
  matchCitationTarget?: (target: string) => string | null,
): ParseInlineOptions {
  return {
    matchLinkTarget: target => {
      if (matchCitationTarget) {
        const cited = matchCitationTarget(target);
        if (cited) return { kind: 'citation', target: cited };
      }
      if (!verifiedUrls.size) return null;
      const safe = normalizeUrl(target);
      return safe && verifiedUrls.has(safe) ? { kind: 'web', target: safe } : null;
    },
    matchBareUrl: candidate => {
      if (!verifiedUrls.size) return null;
      const safe = normalizeUrl(candidate);
      return safe && verifiedUrls.has(safe) ? safe : null;
    },
  };
}

/**
 * Collects every normalized verified URL that AnswerText will render as an interactive inline link,
 * using the exact same block and inline parser as AnswerText so inline rendering and SearchLinks
 * deduplication can never disagree.
 */
export function collectRenderedVerifiedUrls(
  raw: string,
  verifiedUrls: ReadonlySet<string>,
  normalizeUrl: (raw: string) => string | null,
  matchCitationTarget?: (target: string) => string | null,
): Set<string> {
  const rendered = new Set<string>();
  if (!raw || !verifiedUrls.size || !/https?:\/\//i.test(raw)) return rendered;
  const options = verifiedInlineOptions(verifiedUrls, normalizeUrl, matchCitationTarget);
  const visit = (nodes: readonly AnswerInline[]) => {
    for (const node of nodes) {
      if (node.type === 'link' && node.kind === 'web') rendered.add(node.target);
      else if (node.type === 'url') rendered.add(node.url);
      else if ('children' in node) visit(node.children);
    }
  };
  for (const block of parseAnswerBlocks(raw.replace(/\n{3,}/g, '\n\n'))) {
    if (block.type === 'code' || block.type === 'hr') continue;
    if (block.type === 'paragraph' || block.type === 'heading') {
      visit(parseAnswerInline(block.text, 0, options));
    } else if (block.type === 'ul' || block.type === 'ol') {
      for (const item of block.items) visit(parseAnswerInline(item, 0, options));
    } else if (block.type === 'quote') {
      visit(parseAnswerInline(block.lines.join('\n'), 0, options));
    } else if (block.type === 'table') {
      for (const header of block.headers) visit(parseAnswerInline(header, 0, options));
      for (const row of block.rows) {
        for (const cell of row) visit(parseAnswerInline(cell, 0, options));
      }
    }
  }
  return rendered;
}
