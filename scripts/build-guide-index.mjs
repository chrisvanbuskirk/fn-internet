#!/usr/bin/env node
// Makes src/core/guide-index.ts, the plain text of the guides the website shows, so the agent can answer from the
// guides of the version that's installed. The guides in docs/ stay the source: this only reads them. A part of a page
// marked data-where="repository" is left out, as the website leaves it out, and so is every page in a group marked
// 'repository' in docs/assets/docs.js.
//
//   node scripts/build-guide-index.mjs           writes the file
//   node scripts/build-guide-index.mjs --check   fails when the file isn't what the guides make now
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'parse5';

const root = new URL('../', import.meta.url);
const docs = new URL('docs/', root);
const target = new URL('src/core/guide-index.ts', root);
/** About how much of a guide one result holds. A longer part of a page is cut at a paragraph. */
const PART = 1_600;
/** A file as text with \n line ends, because git on Windows checks files out with \r\n. */
const text = url => readFileSync(url, 'utf8').replace(/\r\n/g, '\n');

function guideList() {
  const script = text(new URL('assets/docs.js', docs));
  const found = script.match(/const GUIDES = (\[\n[\s\S]*?\n {2}\]);\n/);
  if (!found) throw new Error('docs/assets/docs.js: the list of guides is not where it is expected');
  const shown = [];
  for (const [, pages, where] of vm.runInNewContext(found[1])) {
    if (where === 'repository') continue;
    for (const [file, label] of pages) shown.push({ file, label });
  }
  return shown;
}

const attr = (node, name) => node.attrs?.find(entry => entry.name === name)?.value;
const SKIP = new Set(['script', 'style', 'nav', 'template', 'svg', 'img', 'picture', 'video', 'audio', 'button', 'head']);
const BLOCK = new Set(['p', 'li', 'dt', 'dd', 'pre', 'blockquote', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'div', 'section', 'ul', 'ol', 'dl', 'table', 'main', 'article', 'aside', 'details', 'summary', 'figure', 'header', 'footer']);

function find(node, test) {
  if (test(node)) return node;
  for (const child of node.childNodes ?? []) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

/** The page as headings and lines of text, in order. */
function readPage(html) {
  const document = parse(html);
  const body = find(document, node => node.tagName === 'main') ?? find(document, node => node.tagName === 'body');
  const parts = [];
  let line = '';
  let pre = false;
  const flush = prefix => {
    const text = pre ? line.replace(/\s+$/, '') : line.replace(/\s+/g, ' ').trim();
    if (text) parts.push({ text: prefix ? `${prefix}${text}` : text });
    line = '';
  };
  const walk = (node, prefix) => {
    if (node.nodeName === '#text') { line += node.value; return; }
    const tag = node.tagName;
    if (!tag || SKIP.has(tag)) return;
    if (attr(node, 'data-where') === 'repository' || attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true') return;
    if (/^h[1-4]$/.test(tag)) {
      flush(prefix);
      let words = '';
      const gather = child => { if (child.nodeName === '#text') words += child.value; else if (!SKIP.has(child.tagName)) for (const next of child.childNodes ?? []) gather(next); };
      gather(node);
      parts.push({ heading: words.replace(/\s+/g, ' ').trim(), level: Number(tag[1]), id: attr(node, 'id') ?? null });
      return;
    }
    if (tag === 'br') { flush(prefix); return; }
    const block = BLOCK.has(tag);
    if (block) flush(prefix);
    const mine = tag === 'li' ? '- ' : tag === 'dd' ? '  ' : prefix;
    const wasPre = pre;
    if (tag === 'pre') pre = true;
    if (tag === 'tr') {
      const cells = (node.childNodes ?? []).filter(child => child.tagName === 'td' || child.tagName === 'th');
      const texts = cells.map(cell => { const saved = line; line = ''; for (const child of cell.childNodes ?? []) walk(child, ''); const text = line.replace(/\s+/g, ' ').trim(); line = saved; return text; });
      if (texts.some(Boolean)) parts.push({ text: texts.join(' | ') });
      return;
    }
    for (const child of node.childNodes ?? []) walk(child, mine);
    if (block) flush(mine);
    pre = wasPre;
  };
  walk(body, '');
  flush('');
  return parts;
}

/** A line too long for one part, as lines of whole sentences that each fit, or the line itself when it fits already. */
function sentences(line) {
  if (line.length <= PART) return [line];
  const out = [];
  let text = '';
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    if (text && text.length + sentence.length + 1 > PART) { out.push(text); text = ''; }
    text = text ? `${text} ${sentence}` : sentence;
  }
  if (text) out.push(text);
  return out;
}

/** The parts of a page under each h2 or h3, cut at a paragraph when one is long, each with the heading it's under. */
function sections(file, label, parts) {
  const out = [];
  const title = parts.find(part => part.level === 1)?.heading ?? label;
  let current = { anchor: '', heading: title, lines: [] };
  const close = () => {
    let text = '';
    let index = 0;
    for (const lineText of current.lines.flatMap(sentences)) {
      if (text && text.length + lineText.length > PART) {
        out.push({ page: file, guide: label, anchor: current.anchor, heading: current.heading, part: index++, text });
        text = '';
      }
      text = text ? `${text}\n${lineText}` : lineText;
    }
    if (text) out.push({ page: file, guide: label, anchor: current.anchor, heading: current.heading, part: index, text });
  };
  for (const part of parts) {
    if (part.heading !== undefined) {
      if (part.level === 1) continue;
      if ((part.level === 2 || part.level === 3) && part.id) {
        close();
        current = { anchor: part.id, heading: part.heading, lines: [] };
      } else current.lines.push(part.heading);
      continue;
    }
    current.lines.push(part.text);
  }
  close();
  return out;
}

const all = guideList().flatMap(({ file, label }) => sections(file, label, readPage(text(new URL(file, docs)))));
const body = `// Made by scripts/build-guide-index.mjs from the guides in docs/ that the website shows. Don't edit it: change the
// guide, then run \`npm run guides:index\`. test/agent-help.test.mjs fails while the two differ.

export interface GuideSection {
  /** The guide's file in docs/, which is also its address on fninter.net/docs/. */
  page: string;
  /** The guide's name in the list of guides. */
  guide: string;
  /** The heading's id on that page, or '' for the top of it. */
  anchor: string;
  heading: string;
  /** Which part under that heading, from 0, when a long one is cut at a paragraph. */
  part: number;
  text: string;
}

export const GUIDE_SECTIONS: readonly GuideSection[] = [
${all.map(section => `  ${JSON.stringify(section)},`).join('\n')}
];
`;

if (process.argv.includes('--check')) {
  let now = '';
  try { now = text(target); } catch { /* Missing counts as out of date. */ }
  if (now !== body) {
    console.error('src/core/guide-index.ts is not what the guides in docs/ make now. Run: npm run guides:index');
    process.exit(1);
  }
  console.log(`src/core/guide-index.ts matches the guides: ${all.length} parts.`);
} else {
  writeFileSync(target, body);
  console.log(`Wrote src/core/guide-index.ts: ${all.length} parts from ${new Set(all.map(section => section.page)).size} guides, ${body.length} bytes.`);
}
