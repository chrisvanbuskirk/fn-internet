/**
 * Text-only Markdown parser for on-board agent answers.
 *
 * Security boundary: answers never produce raw HTML, clickable arbitrary links, or images.
 * Only core-verified citations (handled by the caller on leaf text nodes) become interactive.
 * Parsing is strictly linear-time with bounded inline nesting so hostile model output cannot
 * stall the window or create remote requests.
 */

export type AnswerBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; start: number; items: string[] }
  | { type: 'quote'; lines: string[] }
  | { type: 'code'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' };

export type AnswerInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: AnswerInline[] }
  | { type: 'em'; children: AnswerInline[] }
  | { type: 'del'; children: AnswerInline[] };

const FENCE = /^\s{0,3}(`{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL_ITEM = /^[ \t]{0,12}[-*•]\s+(.*)$/;
const OL_ITEM = /^\s{0,3}(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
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
      while (i < lines.length) {
        const match = UL_ITEM.exec(lines[i]!);
        if (!match) break;
        items.push(match[1]!);
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    const firstOl = OL_ITEM.exec(line);
    if (firstOl) {
      const start = Math.max(1, Number(firstOl[1]) || 1);
      const items: string[] = [];
      while (i < lines.length) {
        const match = OL_ITEM.exec(lines[i]!);
        if (!match) break;
        items.push(match[2]!);
        i += 1;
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

/** Parses inline bold, italic, strikethrough, and inline code without creating links, images, or HTML. */
export function parseAnswerInline(text: string, depth = 0): AnswerInline[] {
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

    // Bold: **text**
    if (ch === '*' && text[i + 1] === '*' && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '**', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'strong', children: parseAnswerInline(text.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Bold: __text__ (word-boundary guarded so snake_case stays literal)
    if (ch === '_' && text[i + 1] === '_' && !isWord(text[i - 1]) && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '__', true);
      if (end !== -1) {
        flush();
        out.push({ type: 'strong', children: parseAnswerInline(text.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (ch === '~' && text[i + 1] === '~' && !isSpace(text[i + 2])) {
      const end = findClosing(text, i + 2, '~~', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'del', children: parseAnswerInline(text.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text* (not **)
    if (ch === '*' && text[i + 1] !== '*' && !isSpace(text[i + 1])) {
      const end = findClosing(text, i + 1, '*', false);
      if (end !== -1) {
        flush();
        out.push({ type: 'em', children: parseAnswerInline(text.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    // Italic: _text_ (word-boundary guarded so snake_case stays literal)
    if (ch === '_' && text[i + 1] !== '_' && !isWord(text[i - 1]) && !isSpace(text[i + 1])) {
      const end = findClosing(text, i + 1, '_', true);
      if (end !== -1) {
        flush();
        out.push({ type: 'em', children: parseAnswerInline(text.slice(i + 1, end), depth + 1) });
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
