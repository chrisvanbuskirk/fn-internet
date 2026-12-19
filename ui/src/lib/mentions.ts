/** Where an @ or # being typed starts, and what follows it so far. */
export interface MentionAt { start: number; query: string }

/**
 * The @ someone is typing at the caret, if there is one. It has to start a word, so an email address isn't one, and it can
 * hold a second @, because a Mastodon handle is a name and a server.
 */
export function mentionAt(text: string, caret: number): MentionAt | null {
  const match = /(?:^|[\s(“"'])@([^\s@]{0,60}(?:@[^\s@]{0,100})?)$/u.exec(text.slice(0, caret));
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : null;
}

/** The # library reference someone is typing at the caret, if there is one. */
export function hashMentionAt(text: string, caret: number): MentionAt | null {
  const match = /(?:^|[\s(“"'])#([^\s#]{0,60})$/u.exec(text.slice(0, caret));
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : null;
}

/** The text with what was being typed replaced by the chosen mention, and where the caret goes next. */
export function withMention(text: string, at: MentionAt, caret: number, mention: string): { text: string; caret: number } {
  const lead = text.slice(0, at.start);
  // The caret can be in the middle of what they typed, so the rest of that word goes too.
  const rest = text.slice(Math.max(caret, at.start)).replace(/^\S*/, '');
  const chosen = `${lead}${mention}${rest.startsWith(' ') ? '' : ' '}`;
  return { text: chosen + rest, caret: lead.length + mention.length + 1 };
}

/** The next row for an arrow key, going round at either end. */
export const mentionStep = (active: number, count: number, by: 1 | -1) => count ? (active + by + count) % count : 0;
