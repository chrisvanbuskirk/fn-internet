/** The same references are recognized in the answer, its saved text, and a copy. A malformed time stays plain text. */
export interface CitationRef { id: string; seconds?: number }

const TOKEN = /(\bitem:[A-Za-z0-9-]+(?:@[\w+/@-]*(?:[.:][\w+/@-]+)*)?)/g;
const REFERENCE = /^item:([A-Za-z0-9-]{1,200})(?:@(\d{1,6}(?:\.\d{1,17})?))?$/;

export function citationParts(text: string): (string | (CitationRef & { raw: string }))[] {
  return text.split(TOKEN).map((part, index) => {
    const match = index % 2 ? REFERENCE.exec(part) : null;
    if (!match) return part;
    return { raw: part, id: match[1]!, ...(match[2] === undefined ? {} : { seconds: Number(match[2]) }) };
  });
}

export const citationKey = ({ id, seconds }: CitationRef) => seconds === undefined ? id : `${id}@${seconds}`;
