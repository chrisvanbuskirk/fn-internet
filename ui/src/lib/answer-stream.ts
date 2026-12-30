/**
 * How an answer appears while it's being written. Agents send their words in bursts, a few at a time or a paragraph at
 * once, so the window lets them out at an even pace and never shows a mark that isn't finished yet.
 */

/** Words still waiting are let out over about this long, so the window stays under half a second behind the agent. */
const CATCH_UP_MS = 420;
/** Once the agent has finished, what's left goes out faster than that. */
const FINISH_MS = 160;
const MIN_CHARS_PER_SECOND = 90;
/** How quickly the pace itself changes, so a burst speeds up and slows down and doesn't jump. */
const PACE_MS = 180;
/** After this long with nothing new, the last word is taken as whole. */
export const LAST_WORD_MS = 260;
/** An answer already this long when it's first drawn, such as on coming back to a chat, isn't played from its start. */
export const PLAY_FROM_START_CHARS = 600;

export interface Pace { at: number; speed: number }

/** Where the words have got to after `elapsed` milliseconds, given how many there are now. */
export function paceStep({ at, speed }: Pace, length: number, elapsed: number, finished: boolean): Pace {
  const waiting = length - at;
  if (waiting <= 0) return { at: length, speed };
  const wanted = Math.max(MIN_CHARS_PER_SECOND, waiting / ((finished ? FINISH_MS : CATCH_UP_MS) / 1000));
  const next = speed + (wanted - speed) * Math.min(1, elapsed / PACE_MS);
  return { at: Math.min(length, at + Math.max(MIN_CHARS_PER_SECOND, next) * (elapsed / 1000)), speed: next };
}

/** The end of the last whole word at or before `at`. `whole` says the text's own last word is finished too. */
export function wordEnd(text: string, at: number, whole: boolean): number {
  if (at >= text.length) {
    if (whole) return text.length;
    at = text.length;
  }
  let end = Math.floor(at);
  while (end > 0 && !/\s/.test(text[end - 1]!)) end -= 1;
  return end;
}

const FENCE_LINE = /^\s{0,3}`{3,}/;
const TABLE_LINE = /^[ \t]*\|/;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;
/** A line that so far holds only the mark for what it will be: a bullet, a number, a heading, a quote, or a rule. */
const ONLY_MARK = /^[ \t]*(?:[-*•+>]+|#{1,6}|\d{1,3}[.)]?|`{1,2}|[-*_]{2,})[ \t]*$/;
const OPEN_LINK_MAX = 400;

/** A list line's opening bold words, which may turn out to be a label (`**Why it matters:**`) and are drawn differently if so. */
const OPENING_LABEL = /^([ \t]*(?:[-*•]|\d{1,3}[.)])?[ \t]*)\*\*[^*]{0,36}\*?$/;

/** Cuts a link that hasn't got its address yet, which would show as brackets and then change into a link. */
function withoutOpenLink(line: string): string {
  const open = line.lastIndexOf('[');
  if (open === -1 || line.length - open > OPEN_LINK_MAX) return line;
  const rest = line.slice(open);
  const label = rest.indexOf(']');
  const unfinished = label === -1 || label === rest.length - 1 || (rest[label + 1] === '(' && !rest.includes(')', label));
  return unfinished ? line.slice(0, line[open - 1] === '!' ? open - 1 : open) : line;
}

/** Closes bold, italics, and code that are still open, so their words appear in style and their marks never show. */
function withClosedMarks(line: string): string {
  // A mark just opened has no words yet, and one closing may have only half its stars.
  let out = line.replace(/(^|[\s(“"'])(?:\*{1,3}|~~|`)$/, '$1');
  const codes = out.split('`').length - 1;
  if (codes % 2) return `${out}\``;
  const prose = out.replace(/`[^`]*`/g, code => ' '.repeat(code.length)).replace(/^([ \t]*)\*(?=[ \t])/, '$1 ');
  if ((prose.split('**').length - 1) % 2) {
    if (/[^*]\*$/.test(out)) return `${out}*`;
    const inner = prose.slice(prose.lastIndexOf('**') + 2);
    if (/(?:^|[\s(])\*[^\s*][^*]*$/.test(inner)) out += '*';
    return `${out.trimEnd()}**`;
  }
  const singles = prose.replace(/\*\*/g, '  ');
  return /(?:^|[\s(“"'])\*[^\s*][^*]*$/.test(singles) ? `${out.trimEnd()}*` : out;
}

/** The part of an unfinished answer that can be drawn now without any of it changing shape a moment later. */
export function drawable(text: string): string {
  const lines = text.split('\n');
  let fenced = false;
  for (const line of lines) if (FENCE_LINE.test(line)) fenced = !fenced;
  if (fenced) return text;
  // A table's heading is only known to be one once the rule under it has come.
  let top = lines.length - 1;
  while (top > 0 && TABLE_LINE.test(lines[top - 1]!)) top -= 1;
  if (TABLE_LINE.test(lines[top]!) && !(lines.length > top + 1 && TABLE_RULE.test(lines[top + 1]!))) return lines.slice(0, top).join('\n');
  let last = lines.pop()!;
  if (ONLY_MARK.test(last) || OPENING_LABEL.test(last)) return lines.join('\n');
  // An ID still being written, with the bracket that opens its list of sources.
  last = last.replace(/(?:\(\s*(?:item:[^)]*)?|\bitem:[\w@.-]*)$/, '');
  last = withClosedMarks(withoutOpenLink(last));
  return [...lines, last].join('\n');
}
