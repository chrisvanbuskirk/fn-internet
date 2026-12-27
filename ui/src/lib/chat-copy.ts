import { citationKey, citationParts } from '../../../src/core/citations.ts';
import { audioTime } from './podcasts.ts';
import { safeLink } from './links.ts';

/**
 * Chats as words to paste somewhere else. Only what the window shows goes in: a card is its title, what it said would
 * change, and what came of it, never its digest, its ID, or what it would run, the same as an export.
 */

export type CopyFormat = 'text' | 'markdown';
export interface CopyCitation { id: string; title: string; sourceName?: string; url: string; seconds?: number }
export interface CopyCard { title: string; changes: readonly string[]; state: 'open' | 'working' | 'applied' | 'declined' | 'failed' | 'expired'; outcome: string | null }
export interface CopyMessage { role: 'user' | 'assistant'; text: string; citations: readonly CopyCitation[]; cards?: readonly CopyCard[]; error?: string | null }

const citationTitle = (item: CopyCitation) => item.seconds === undefined ? item.title : `${item.title} · ${audioTime(item.seconds)}`;
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Feed titles and names are strangers' words, so nothing in them can become Markdown. */
export function markdownText(value: string): string {
  return oneLine(value).replace(/[\\`*_{}[\]()<>#+!|~]/g, character => `\\${character}`);
}

/** Only a plain web address becomes a link, and nothing in it can end the link early. */
function markdownLink(url: string): string | null {
  const link = safeLink(url);
  return link ? link.replace(/[()<>\s`"']/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`) : null;
}

const MARKDOWN_CITATION_LINK = /\[([^\]\n]+)\]\(\s*(item:[A-Za-z0-9-]+(?:@\d{1,6}(?:\.\d{1,17})?)?)\s*\)/g;

/** The answer as it reads on screen, with each citation as its title. */
function answerBody(message: CopyMessage, format: CopyFormat): { body: string; cited: CopyCitation[] } {
  const known = new Map(message.citations.map(cited => [citationKey(cited), cited]));
  const cited: CopyCitation[] = [];
  const resolveInline = (raw: string) => citationParts(raw).map(part => {
    if (typeof part === 'string') return part;
    const item = known.get(citationKey(part));
    if (!item) return part.raw;
    if (!cited.includes(item)) cited.push(item);
    if (format === 'text') return oneLine(citationTitle(item));
    const link = markdownLink(item.url);
    return link ? `[${markdownText(citationTitle(item))}](${link})` : markdownText(citationTitle(item));
  }).join('');

  const normalized = message.text.replace(/\n{3,}/g, '\n\n');
  let out = '';
  let lastIndex = 0;
  for (const match of normalized.matchAll(MARKDOWN_CITATION_LINK)) {
    const start = match.index ?? 0;
    const label = match[1]!;
    const target = match[2]!;
    const parsed = citationParts(target).find(part => typeof part !== 'string');
    const item = parsed ? known.get(citationKey(parsed)) : undefined;
    if (!item) continue;
    out += resolveInline(normalized.slice(lastIndex, start));
    if (!cited.includes(item)) cited.push(item);
    if (format === 'text') {
      out += oneLine(label);
    } else {
      const link = markdownLink(item.url);
      out += link ? `[${label}](${link})` : label;
    }
    lastIndex = start + match[0].length;
  }
  out += resolveInline(normalized.slice(lastIndex));
  return { body: out.trim(), cited };
}

const SETTLED: Record<CopyCard['state'], string> = { open: 'Not answered.', working: 'Not answered.', applied: 'Done.', declined: 'Not changed.', expired: 'Ran out without being applied.', failed: 'It failed.' };

function cardLines(card: CopyCard, format: CopyFormat): string {
  const title = card.title.replace(/[.!?]?$/, '?');
  const result = card.state === 'failed' && card.outcome ? card.outcome : card.state === 'applied' && card.outcome ? card.outcome : SETTLED[card.state];
  if (format === 'text') return [`Asked: ${oneLine(title)}`, ...card.changes.map(change => `- ${oneLine(change)}`), `Answer: ${oneLine(result)}`].join('\n');
  return [`> **${markdownText(title)}**`, ...card.changes.map(change => `> - ${markdownText(change)}`), '>', `> ${markdownText(result)}`].join('\n');
}

/** One answer, with what it cites listed after it in plain text, and linked where it's cited in Markdown. */
export function answerCopy(message: CopyMessage, format: CopyFormat = 'text'): string {
  const { body, cited } = answerBody(message, format);
  const parts = body ? [body] : [];
  for (const card of message.cards ?? []) parts.push(cardLines(card, format));
  if (message.error) parts.push(format === 'markdown' ? `*${markdownText(message.error)}*` : message.error);
  if (format === 'text' && cited.length) {
    parts.push(['Sources:', ...cited.map(item => {
      const link = safeLink(item.url);
      const name = item.sourceName ? ` (${oneLine(item.sourceName)})` : '';
      return `- ${oneLine(citationTitle(item))}${name}${link ? `: ${link}` : ''}`;
    })].join('\n'));
  }
  return parts.join('\n\n');
}

/** A whole chat, in order, with who said each part. */
export function chatCopy(chat: { title: string; agent: string }, messages: readonly CopyMessage[], format: CopyFormat): string {
  const label = (name: string) => format === 'markdown' ? `**${markdownText(name)}**` : `${oneLine(name)}:`;
  const parts = [format === 'markdown' ? `# ${markdownText(chat.title)}` : oneLine(chat.title)];
  for (const message of messages) {
    const words = message.role === 'user' ? message.text.trim() : answerCopy(message, format);
    if (!words) continue;
    parts.push(`${label(message.role === 'user' ? 'You' : chat.agent)}\n${format === 'markdown' ? '\n' : ''}${words}`);
  }
  return `${parts.join('\n\n')}\n`;
}

/**
 * Puts words on the clipboard. Words still being fetched go as a promise, so the click that asked still counts as the
 * person's in a system webview that only lets a click write to the clipboard.
 */
export async function copyToClipboard(words: string | Promise<string>): Promise<void> {
  if (typeof words === 'string') return navigator.clipboard.writeText(words);
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': words.then(text => new Blob([text], { type: 'text/plain' })) })]);
  }
  return navigator.clipboard.writeText(await words);
}
