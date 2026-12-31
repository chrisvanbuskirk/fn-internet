/**
 * The guides the website shows, as they were when this copy of the app was built, for the agent to answer from. The
 * text is in `guide-index.ts`, which `scripts/build-guide-index.mjs` makes from the pages in docs/, so it is our own
 * words and never a stranger's. Nothing here reads the network or the disk.
 */
import { GUIDE_SECTIONS, type GuideSection } from './guide-index.js';

export const GUIDES_SITE = 'https://fninter.net/docs/';
/** The most of one part of a guide a result holds. The index cuts parts near this already, so it only bites on one very long line. */
const MOST_TEXT = 2_000;

export interface GuideHit {
  /** What the agent names it by, to put a link under its answer: the page and the heading's id. */
  id: string;
  guide: string;
  heading: string;
  text: string;
}

/** The address of a part of a guide on the website. */
export function guideUrl(section: Pick<GuideSection, 'page' | 'anchor'>): string {
  return `${GUIDES_SITE}${section.page === 'index.html' ? '' : section.page}${section.anchor ? `#${section.anchor}` : ''}`;
}

export const guideId = (section: Pick<GuideSection, 'page' | 'anchor'>) => section.anchor ? `${section.page}#${section.anchor}` : section.page;

const BY_ID = new Map<string, GuideSection>();
for (const section of GUIDE_SECTIONS) if (!BY_ID.has(guideId(section))) BY_ID.set(guideId(section), section);

/** One part of a guide by its id, the first part when a long one was cut. */
export const guideSection = (id: string): GuideSection | undefined => BY_ID.get(id);
export const GUIDE_IDS = [...BY_ID.keys()] as [string, ...string[]];

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// Words a question is asked with, which tell nothing about where the answer is.
const ASKING = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'in', 'on', 'my', 'how', 'do', 'does', 'i', 'is', 'are', 'and', 'or', 'can', 'could', 'would', 'should', 'there', 'way', 'it', 'its', 'me', 'make', 'want', 'what', 'which', 'where', 'when', 'why', 'who', 'that', 'this', 'with', 'from', 'about', 'app', 'fn', 'internet', 'use', 'get', 'be', 'if', 'you', 'your', 'at', 'by', 'so', 'as', 'set', 'up']);
const stem = (word: string) => word.length > 4 && word.endsWith('ies') ? `${word.slice(0, -3)}y` : word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;

const INDEX = GUIDE_SECTIONS.map(section => {
  const text = wordsOf(section.text).map(stem);
  const counts = new Map<string, number>();
  for (const word of text) counts.set(word, (counts.get(word) ?? 0) + 1);
  return { section, heading: wordsOf(section.heading).map(stem), guide: wordsOf(section.guide).map(stem), counts, words: [...counts.keys()] };
});

/** A word asked matches a word of the guide that starts with it, or one it ends with, so "iphone" finds "phone". */
const matches = (part: string, word: string) => part.startsWith(word) || (part.length >= 5 && word.endsWith(part));

/**
 * The parts of the guides that best answer a question. A word counts more in a heading than in the text under it, and
 * more the fewer parts hold it, so "iphone" outweighs "read".
 */
export function searchGuides(query: string, limit = 3): GuideHit[] {
  const words = [...new Set(wordsOf(query).filter(word => !ASKING.has(word)).map(stem))];
  if (!words.length) return [];
  const found = words.map(word => INDEX.map(({ heading, guide, counts, words: present }) => {
    let times = 0;
    for (const part of present) if (matches(part, word)) times += counts.get(part)!;
    return { inHeading: heading.some(part => matches(part, word)), inGuide: guide.some(part => matches(part, word)), times };
  }));
  const weight = found.map(rows => Math.log(1 + INDEX.length / (1 + rows.filter(row => row.inHeading || row.inGuide || row.times).length)));
  const scored: Array<{ score: number; section: GuideSection }> = [];
  INDEX.forEach(({ section }, at) => {
    let score = 0;
    found.forEach((rows, index) => {
      const { inHeading, inGuide, times } = rows[at]!;
      score += ((inHeading ? 3 : 0) + (inGuide ? 2 : 0) + Math.min(3, Math.log2(1 + times))) * weight[index]!;
    });
    if (score > 0) scored.push({ score, section });
  });
  scored.sort((a, b) => b.score - a.score);
  const hits: GuideHit[] = [];
  for (const { section } of scored) {
    if (hits.length >= limit) break;
    const id = guideId(section);
    // Two parts under one heading are one answer, so the next heading gets the room.
    if (hits.some(hit => hit.id === id)) continue;
    hits.push({ id, guide: section.guide, heading: section.heading, text: section.text.length > MOST_TEXT ? `${section.text.slice(0, MOST_TEXT)}…` : section.text });
  }
  return hits;
}
