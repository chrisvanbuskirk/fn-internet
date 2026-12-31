import { citationParts, type CitationRef } from '../../../src/core/citations.ts';
import type { AnswerInline } from './answer-markdown.ts';

/** What the window makes of an answer's words, so a long one can be skimmed. It changes how they look and never what they say. */

const LABEL_MAX = 36;
/** Words an agent puts before a list of sources. Any other label keeps its titles, because there they are the content. */
const SOURCES_LABEL = /^(?:sources?|citations?|references?|links?|coverage|via|from|read more|more|reported by|covered by)$/i;
const BETWEEN_SOURCES = /^(?:[\s,;·•|&()[\].–—-]|\band\b)*$/i;
const SENTENCE_END = /[.!?…]["”’')\]*]*$/;

export const plainText = (nodes: readonly AnswerInline[]): string =>
  nodes.map(node => 'text' in node ? node.text : plainText(node.children)).join('');

/**
 * A short bold label that opens a line, such as `**Why it matters:** …`, and what follows it. Whether the colon is
 * inside the bold or after it, it ends up in the label.
 */
export function leadingLabel(nodes: readonly AnswerInline[]): { label: string; rest: AnswerInline[] } | null {
  const [first, second, ...rest] = nodes;
  if (first?.type !== 'strong' || !second) return null;
  const label = plainText(first.children).trim();
  if (!label || label.length > LABEL_MAX || label.includes('item:')) return null;
  if (label.endsWith(':')) return { label, rest: [second, ...rest] };
  if (second.type !== 'text' || !second.text.startsWith(':')) return null;
  return { label: `${label}:`, rest: [{ type: 'text', text: second.text.slice(1) }, ...rest] };
}

/**
 * A line that only says where something came from, such as `Sources: item:A, item:B`, as its label and its references.
 * Null for any other line.
 */
export function sourceLine(nodes: readonly AnswerInline[]): { label: string; sources: AnswerInline[] } | null {
  const labelled = leadingLabel(nodes);
  let label = labelled?.label ?? null;
  const sources: AnswerInline[] = [];
  let words = '';
  for (const node of labelled?.rest ?? nodes) {
    if (node.type === 'link' || node.type === 'url') { sources.push(node); continue; }
    if (node.type !== 'text' && node.type !== 'code') { words += plainText([node]); continue; }
    for (const part of citationParts(node.text)) {
      if (typeof part === 'string') words += part;
      else sources.push({ type: 'text', text: part.raw });
    }
  }
  if (label === null) {
    const plain = /^\s*([\p{L} ]{2,24}:)/u.exec(words);
    if (!plain) return null;
    label = plain[1]!;
    words = words.slice(plain[0].length);
  }
  return sources.length && SOURCES_LABEL.test(label.slice(0, -1).trim()) && BETWEEN_SOURCES.test(words) ? { label, sources } : null;
}

export type Reference = CitationRef & { raw: string };
export type Piece = string | { ref: Reference; as: 'title' | 'source' };

const matchable = (value: string): string =>
  value.replace(/\s+/g, ' ').replace(/^["“”'‘’]+|["“”'‘’.,;:!?]+$/g, '').trim().toLowerCase();

export const sameTitle = (a: string, b: string): boolean => matchable(a) !== '' && matchable(a) === matchable(b);

/** `before` without the title it ends with, or null when it doesn't end with it. */
function withoutTitle(before: string, title: string): string | null {
  const words = before.replace(/[\s,:–—"”’-]+$/, '');
  return words.length >= title.length && sameTitle(words.slice(-title.length), title) ? words.slice(0, -title.length).replace(/["“‘]$/, '') : null;
}

/**
 * Splits words into text and references, and says how each reference reads. One that only backs up the words before it
 * needs no more than its source's name: after a sentence, in brackets, or next to another. In the middle of a sentence
 * it stands for the thing itself ("start with item:ID"), so it shows its title, and so does one alone on its line. A
 * title the agent wrote out just before its reference becomes the link, so it isn't said twice.
 *
 * `titleOf` gives a reference's title, null while the answer is still finding it, or undefined when it isn't one the
 * core verified, which stays as it was written. `lead` is what comes just before these words on the same line.
 */
export function pieces(raw: string, titleOf: (ref: CitationRef) => string | null | undefined, lead = ''): Piece[] {
  const parts: (string | Reference)[] = [];
  for (const part of citationParts(raw)) {
    const known = typeof part === 'string' || titleOf(part) !== undefined;
    const text = typeof part === 'string' ? part : part.raw;
    if (!known || typeof part === 'string') {
      if (typeof parts.at(-1) === 'string') parts[parts.length - 1] += text;
      else parts.push(text);
    } else parts.push(part);
  }
  const out: Piece[] = [];
  let before = '';
  let afterSource = false;
  const say = (text: string) => { if (text) out.push(text); };
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (typeof part === 'string') { before += part; continue; }
    const title = titleOf(part);
    // `(item:A, item:B)`: every reference up to the closing bracket.
    if (/\(\s*$/.test(before)) {
      const group: Reference[] = [part];
      let end = index + 1;
      while (typeof parts[end] === 'string' && BETWEEN_SOURCES.test(parts[end] as string) && !(parts[end] as string).includes(')') && typeof parts[end + 1] === 'object') {
        group.push(parts[end + 1] as Reference);
        end += 2;
      }
      const after = parts[end];
      if (typeof after === 'string' && /^\s*\)/.test(after)) {
        const words = before.replace(/\(\s*$/, '');
        const rest = group.length === 1 && title ? withoutTitle(words, title) : null;
        say(rest ?? words);
        group.forEach((ref, at) => out.push(...(at ? [' '] : []), { ref, as: rest === null ? 'source' : 'title' }));
        before = after.replace(/^\s*\)/, '');
        afterSource = rest === null;
        index = end;
        continue;
      }
    }
    const rest = title ? withoutTitle(before, title) : null;
    if (rest !== null) {
      say(rest);
      out.push({ ref: part, as: 'title' });
      before = '';
      afterSource = false;
      continue;
    }
    const beside: boolean = afterSource && BETWEEN_SOURCES.test(before);
    const words = out.length ? before : lead + before;
    const source: boolean = beside || SENTENCE_END.test(words.trimEnd());
    say(beside ? ' ' : before);
    out.push({ ref: part, as: source ? 'source' : 'title' });
    before = '';
    afterSource = source;
    // The sentence already ended before its source, so a full stop after it would be a second one.
    const next = parts[index + 1];
    if (source && typeof next === 'string' && /^\.(?:\s|$)/.test(next)) parts[index + 1] = next.slice(1);
  }
  say(before);
  return out;
}
