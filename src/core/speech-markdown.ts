/**
 * Browser-safe linear-time Markdown link and code-fence scanners shared between
 * core note audio briefings (`briefing-audio.ts`) and desktop Read Aloud (`ui/src/lib/speech-text.ts`).
 */

/** Single-pass O(n) replacement of markdown links `[label](url)` -> `label`. Never backtracks quadratically. */
export function stripMarkdownLinks(text: string): string {
  const out: string[] = [];
  let i = 0;
  let cursor = 0;
  let noParenUntil = -1;
  const len = text.length;
  while (i < len) {
    if (text.charCodeAt(i) === 91) { // '['
      let j = i + 1;
      let matched = false;
      while (j < len) {
        const ch = text.charCodeAt(j);
        if (ch === 91) break; // nested '[', advance directly to j without rescanning
        if (ch === 93) { // ']'
          if (j + 1 < len && text.charCodeAt(j + 1) === 40 && j + 2 > noParenUntil) { // '('
            let k = j + 2;
            while (k < len && text.charCodeAt(k) !== 41 && text.charCodeAt(k) !== 10) k += 1;
            if (k < len && text.charCodeAt(k) === 41) {
              if (i > cursor) out.push(text.slice(cursor, i));
              out.push(text.slice(i + 1, j));
              i = k + 1;
              cursor = i;
              matched = true;
            } else {
              noParenUntil = k;
            }
          }
          break;
        }
        j += 1;
      }
      if (matched) continue;
      i = j < len && text.charCodeAt(j) === 91 ? j : j + 1;
      continue;
    }
    i += 1;
  }
  if (cursor < len) out.push(text.slice(cursor));
  return out.join('');
}

/** Linear-time removal of fenced code blocks ```...```. */
export function stripCodeFences(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('```', i);
    if (start === -1) { out += text.slice(i); break; }
    out += text.slice(i, start) + ' ';
    const end = text.indexOf('```', start + 3);
    if (end === -1) break;
    i = end + 3;
  }
  return out;
}
