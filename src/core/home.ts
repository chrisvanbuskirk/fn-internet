// Home's page: what one may hold, and filling it with a day's items. A page may have been written by a model that read
// a hostile post, so it counts as hostile. It holds no item's words, only where they go, and it's checked on every load,
// because a damaged database or a tampered backup could hold anything. The frame is the boundary, and this check keeps
// a page to what the frame's script will build. See docs/desktop.html#homes-frame.
import generate from 'css-tree/generator';
import parse from 'css-tree/parser';
import walk from 'css-tree/walker';
import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { citationParts } from './citations.js';
import type { Item } from './types.js';

export const MAX_PAGE_BYTES = 60_000;
export const MAX_ITEMS = 40;
/** A list marked data-more keeps going as it's scrolled, this many at a time, up to MORE_LIMIT more for a design a day. */
export const MORE_BATCH = 20;
export const MORE_LIMIT = 100;
const MAX_ELEMENTS = 5_000;
// A parser makes elements a page never wrote. One open <i> goes on again inside each new <p>, so 58 KB once asked for 26
// million and took the server down. These stop the parser itself, because a limit checked afterwards comes too late.
const MAX_PARSED_ELEMENTS = MAX_ELEMENTS + 1_000;
const MAX_ATTRIBUTES_ON_AN_ELEMENT = 64;
const MAX_PARSED_ATTRIBUTE_BYTES = MAX_PAGE_BYTES * 4;
// Brackets inside brackets, in a stylesheet. More than this overflows the stack of anything that walks it.
const MAX_CSS_NESTING = 64;
// Deeper than a real page needs. It doesn't stop a page freezing the window, which 16 levels can do, so that has its own way out.
const MAX_DEPTH = 32;
const MAX_LIST = 20;
const MAX_NOTES = 4;
const MAX_NOTE_WIDGET_CHARS = 2_000;
const LONG_TITLE = 90;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// These three lists match src-tauri/stage/stage.js, and a test holds them together.
export const HTML_TAGS: ReadonlySet<string> = new Set(['article', 'aside', 'b', 'blockquote', 'br', 'button', 'caption', 'code', 'col', 'colgroup', 'dd', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 's', 'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul']);
export const SVG_TAGS: ReadonlySet<string> = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask']);
export const ATTRIBUTES: ReadonlySet<string> = new Set(['alt', 'class', 'colspan', 'datetime', 'dir', 'height', 'hidden', 'id', 'lang', 'open', 'role', 'rowspan', 'scope', 'tabindex', 'title', 'width',
  'clip-path', 'clipPathUnits', 'cx', 'cy', 'd', 'fill', 'fill-opacity', 'fill-rule', 'font-family', 'font-size', 'font-weight', 'fx', 'fy', 'gradientTransform', 'gradientUnits', 'mask', 'maskUnits', 'offset', 'opacity', 'points', 'preserveAspectRatio', 'r', 'rx', 'ry', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'stroke-width', 'text-anchor', 'transform', 'viewBox', 'x', 'x1', 'x2', 'y', 'y1', 'y2']);
const NAMED_ATTRIBUTE = /^(?:aria|data)-[a-z0-9-]{1,64}$/;
const OUTSIDE_ADDRESS = /url\((?![\s'"]*#)/i;
// A browser reads these as CSS, where mask="image-set('...' 1x)" and u\72l() both name an address. So they get only
// functions that can't, and no escapes or comments. These two lists match src-tauri/stage/stage.js too.
export const CSS_ATTRIBUTES: ReadonlySet<string> = new Set(['clip-path', 'fill', 'fill-opacity', 'fill-rule', 'font-family', 'font-size', 'font-weight', 'mask', 'opacity', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'stroke-width', 'text-anchor', 'transform']);
export const CSS_ATTRIBUTE_FUNCTIONS: ReadonlySet<string> = new Set(['url', 'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'var', 'calc', 'min', 'max', 'clamp', 'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'rotate', 'skewx', 'skewy', 'matrix']);

function attributeNamesAddress(name: string, value: string): boolean {
  if (OUTSIDE_ADDRESS.test(value)) return true;
  if (!CSS_ATTRIBUTES.has(name)) return false;
  if (value.includes('\\') || value.includes('/*')) return true;
  // Split and not a pattern, because a pattern that backtracks over a long value could hold the server up.
  return value.split('(').slice(0, -1).some(before => !CSS_ATTRIBUTE_FUNCTIONS.has((before.split(/[\s,)'"]/).at(-1) ?? '').toLowerCase()));
}

// What the core writes on a page as it fills it, so a page can't claim any of it for itself.
// data-continues marks the one list the frame's script adds to as the page is scrolled.
const RESERVED = new Set(['data-read', 'data-saved', 'data-long', 'data-kind', 'data-has-image', 'data-sensitive', 'data-picture', 'data-continues', 'data-note-open', 'data-open-item', 'data-note-widget']);
const FIELDS = new Set(['title', 'summary', 'source', 'author', 'age', 'kind', 'section', 'reason', 'image', 'duration', 'progress', 'folder', 'has-text', 'has-transcript']);
const ACTIONS = new Set(['save', 'read', 'ask']);
// Text goes in these and shows up. A field on <hr> or <rect> would hold words nobody can see, which matters for a source.
const NO_TEXT_TAGS = new Set(['br', 'col', 'colgroup', 'details', 'hr', 'img', 'table', 'tbody', 'tfoot', 'thead', 'tr']);
const SVG_TEXT_TAGS = new Set(['text', 'tspan']);
const SLOT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ITEM_ID = /^[A-Za-z0-9._:-]{1,200}$/;

// A Map, because a page chooses what's looked up here, and an object would find `constructor`.
const CONNECTORS: ReadonlyMap<string, string> = new Map([['rss', 'rss'], ['website', 'rss'], ['websites', 'rss'], ['podcast', 'podcast'], ['podcasts', 'podcast'], ['youtube', 'youtube'], ['x', 'x'], ['bluesky', 'bluesky'], ['mastodon', 'mastodon'], ['saved-page', 'saved-page'], ['people', 'people']]);
const SECTION_NAMES: Record<string, string> = { rss: 'Websites', podcast: 'Podcasts', youtube: 'YouTube', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon', 'saved-page': 'Saved links' };
const SOCIAL = new Set(['x', 'bluesky', 'mastodon']);

const AT_RULES = new Set(['media', 'supports', 'container', 'keyframes', '-webkit-keyframes', 'layer', 'property']);
const FUNCTIONS_REFUSED = new Set(['url', 'src', 'image', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade', 'element', 'paint', 'attr']);
// The frame's own parts, which no page has any reason to draw.
const SELECTORS_REFUSED = new Set(['head', 'title', 'style', 'script', 'meta', 'link', 'base', 'noscript', 'template']);

export interface PageElement { t: string; a?: Record<string, string>; c?: PageNode[]; image?: string }
export type PageNode = string | PageElement;

/** Which items a place on a page takes. `connector` narrows it to one kind (or `people`). */
export interface PageSource {
  list: 'today' | 'latest' | 'saved' | 'unread' | 'up-next' | 'folder' | 'source';
  connector?: string;
  folder?: string;
  sourceId?: string;
  picture?: boolean;
  minMinutes?: number;
  maxMinutes?: number;
}
export type PageNoteRef = { kind: 'id'; id: string } | { kind: 'automation'; automationId: string };
export type PageScope =
  | { kind: 'slot'; key: string; from: PageSource }
  | { kind: 'list'; key: string; from: PageSource; limit: number; live: boolean; more: boolean }
  | { kind: 'pin'; key: string; item: string }
  | { kind: 'note'; key: string; ref: PageNoteRef };

export interface CheckedPage { nodes: PageNode[]; css: string; scopes: PageScope[] }

/** A page the check turned away. Each reason names only what the check found, so they're safe to show or return. */
export class HomeRefused extends Error {
  constructor(readonly reasons: readonly string[]) {
    super(`This page can't be used. ${reasons.join(' ')}`);
    this.name = 'HomeRefused';
  }
}

/** A starter or version that doesn't exist, text that isn't on the page, or nothing left to undo. */
export class HomeChoiceError extends Error {
  constructor(message: string) { super(message); this.name = 'HomeChoiceError'; }
}

const safeName = (value: string) => value.toLowerCase().replace(/[^a-z0-9:_-]/g, '').slice(0, 40) || 'that';

function pageSource(value: string, problems: Set<string>): PageSource {
  if (value === 'up-next') return { list: 'up-next' };
  if (value.startsWith('folder:')) {
    const folder = value.slice('folder:'.length).trim();
    if (!folder || folder.length > 60 || /[\p{Cc}"'`<>]/u.test(folder)) {
      problems.add(`There is no list called ${safeName(value)}. Give a folder name after folder:.`);
      return { list: 'today' };
    }
    return { list: 'folder', folder };
  }
  if (value.startsWith('source:')) {
    const sourceId = value.slice('source:'.length);
    if (!ITEM_ID.test(sourceId)) {
      problems.add(`There is no list called ${safeName(value)}. Give a source ID after source:.`);
      return { list: 'today' };
    }
    return { list: 'source', sourceId };
  }
  const [list, narrowed, ...rest] = value.split(':');
  const connector = narrowed === undefined ? undefined : CONNECTORS.get(narrowed);
  if ((list !== 'today' && list !== 'latest' && list !== 'saved' && list !== 'unread') || rest.length || (narrowed !== undefined && !connector)) {
    problems.add(`There is no list called ${safeName(value)}. Use today, latest, saved, unread, up-next, folder:<name>, or source:<id>, with :rss, :podcast, :youtube, :x, :bluesky, :mastodon, :people, or :saved-page.`);
    return { list: 'today' };
  }
  return connector ? { list, connector } : { list };
}

function durationBounds(attributes: Record<string, string>, problems: Set<string>): { minMinutes?: number; maxMinutes?: number } {
  const out: { minMinutes?: number; maxMinutes?: number } = {};
  if ('data-min-minutes' in attributes) {
    const n = Number(attributes['data-min-minutes']);
    if (!Number.isInteger(n) || n < 1 || n > 600) problems.add('data-min-minutes is a whole number from 1 to 600.');
    else out.minMinutes = n;
  }
  if ('data-max-minutes' in attributes) {
    const n = Number(attributes['data-max-minutes']);
    if (!Number.isInteger(n) || n < 1 || n > 600) problems.add('data-max-minutes is a whole number from 1 to 600.');
    else out.maxMinutes = n;
  }
  if (out.minMinutes !== undefined && out.maxMinutes !== undefined && out.minMinutes > out.maxMinutes) {
    problems.add('data-min-minutes cannot be greater than data-max-minutes.');
  }
  return out;
}

function cssTooNested(css: string): boolean {
  let depth = 0;
  for (let index = 0; index < css.length; index += 1) {
    const code = css.charCodeAt(index);
    if (code === 123 || code === 40 || code === 91) { depth += 1; if (depth > MAX_CSS_NESTING) return true; }
    else if ((code === 125 || code === 41 || code === 93) && depth > 0) depth -= 1;
  }
  return false;
}

function checkCss(css: string, problems: Set<string>): string {
  if (!css.trim()) return '';
  if (cssTooNested(css)) { problems.add(`A stylesheet can nest up to ${MAX_CSS_NESTING} levels deep.`); return ''; }
  let ast: unknown;
  let broken = false;
  try {
    ast = parse(css, { parseCustomProperty: true, onParseError: () => { broken = true; } });
  } catch {
    problems.add('Its stylesheet could not be read.');
    return '';
  }
  if (broken) problems.add('Its stylesheet could not be read.');
  // A browser reads an escape as the letter it stands for, so u\72l( would be url(.
  const hidden = (name?: string) => Boolean(name?.includes('\\'));
  walk(ast, node => {
    if (node.type === 'Url') problems.add('A stylesheet can\'t use url(), because a page has no addresses.');
    else if (node.type === 'Raw') problems.add('Its stylesheet has something that could not be read.');
    else if (node.type === 'Atrule') {
      const name = String(node.name).toLowerCase();
      if (hidden(node.name) || !AT_RULES.has(name)) problems.add(`A stylesheet can't use @${safeName(name)}.`);
    } else if (node.type === 'Function') {
      const name = String(node.name).toLowerCase();
      if (hidden(node.name) || FUNCTIONS_REFUSED.has(name)) problems.add(`A stylesheet can't use ${safeName(name)}().`);
    } else if (node.type === 'Declaration') {
      if (hidden(node.property)) problems.add('A stylesheet can\'t use escapes in a property name.');
    } else if (node.type === 'Identifier') {
      if (hidden(node.name)) problems.add('A stylesheet can\'t use escapes in a value.');
    } else if (node.type === 'TypeSelector') {
      const name = String(node.name).toLowerCase();
      if (hidden(node.name) || SELECTORS_REFUSED.has(name)) problems.add(`A stylesheet can't select ${safeName(name)}.`);
    }
  });
  // What goes on is what was checked, written out again, so the browser can't read the original differently.
  return generate(ast);
}

// Part of a place's key, so a page that changes what a place holds doesn't keep showing today's items there until midnight.
// Keep the original 3-part format when no new selector/duration filters are set so existing stored fills stay valid.
const placeOf = ({ list, connector, folder, sourceId, picture, minMinutes, maxMinutes }: PageSource) => {
  const base = `${list}:${connector ?? ''}:${picture ? 'picture' : ''}`;
  const extra = [
    ...(folder ? [`f=${encodeURIComponent(folder.toLocaleLowerCase())}`] : []),
    ...(sourceId ? [`s=${encodeURIComponent(sourceId)}`] : []),
    ...(minMinutes !== undefined ? [`min=${minMinutes}`] : []),
    ...(maxMinutes !== undefined ? [`max=${maxMinutes}`] : []),
  ];
  return extra.length ? `${base}:${extra.join(':')}` : base;
};

interface Context { depth: number; scope: boolean }

function parseBounded(source: string): DefaultTreeAdapterTypes.DocumentFragment {
  let elements = 0;
  let attributeBytes = 0;
  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      elements += 1;
      if (elements > MAX_PARSED_ELEMENTS) throw new HomeRefused([`A page can have up to ${MAX_ELEMENTS} elements, counting the ones a browser would add to close and reopen what it leaves open.`]);
      if (attrs.length > MAX_ATTRIBUTES_ON_AN_ELEMENT) throw new HomeRefused([`An element can have up to ${MAX_ATTRIBUTES_ON_AN_ELEMENT} attributes.`]);
      for (const { value } of attrs) attributeBytes += value.length;
      if (attributeBytes > MAX_PARSED_ATTRIBUTE_BYTES) throw new HomeRefused(['This page repeats too much in its attributes.']);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
  };
  return parseFragment(source, { treeAdapter });
}

const isBlank = (node: DefaultTreeAdapterTypes.ChildNode) => node.nodeName === '#comment' || (node.nodeName === '#text' && !(node as DefaultTreeAdapterTypes.TextNode).value.trim());

/** Keeps a page to what the frame's script will build, and works out where its items go. Throws HomeRefused. */
export function checkPage(source: string): CheckedPage {
  if (Buffer.byteLength(source) > MAX_PAGE_BYTES) throw new HomeRefused([`A page can be up to ${MAX_PAGE_BYTES / 1000} KB.`]);
  const problems = new Set<string>();
  const scopes: PageScope[] = [];
  const slotNames = new Set<string>();
  const styles: string[] = [];
  let elements = 0;
  let capacity = 0;
  let lists = 0;
  let pins = 0;
  let notes = 0;
  let continuing = 0;

  const children = (node: DefaultTreeAdapterTypes.ParentNode, context: Context): PageNode[] => {
    const built: PageNode[] = [];
    for (const child of node.childNodes) {
      if (child.nodeName === '#text') { built.push((child as DefaultTreeAdapterTypes.TextNode).value); continue; }
      if (child.nodeName === '#comment' || child.nodeName === '#documentType') continue;
      const element = element_(child as DefaultTreeAdapterTypes.Element, context);
      if (element) built.push(element);
    }
    return built;
  };

  const element_ = (node: DefaultTreeAdapterTypes.Element, context: Context): PageElement | null => {
    const tag = node.tagName;
    if (tag === 'style') {
      for (const child of node.childNodes) if (child.nodeName === '#text') styles.push((child as DefaultTreeAdapterTypes.TextNode).value);
      return null;
    }
    elements += 1;
    if (elements > MAX_ELEMENTS) { problems.add(`A page can have up to ${MAX_ELEMENTS} elements.`); return null; }
    if (context.depth >= MAX_DEPTH) { problems.add(`A page can nest up to ${MAX_DEPTH} levels deep.`); return null; }
    const svg = node.namespaceURI === SVG_NAMESPACE;
    if (tag === 'template') { problems.add('A template goes directly inside an element with data-list.'); return null; }
    const known = svg ? SVG_TAGS.has(tag) : node.namespaceURI === 'http://www.w3.org/1999/xhtml' && HTML_TAGS.has(tag);
    if (!known) { problems.add(`A page can't use <${safeName(tag)}>.`); return null; }

    const attributes: Record<string, string> = {};
    for (const { name, value, prefix } of node.attrs) {
      if (prefix || RESERVED.has(name) || !(ATTRIBUTES.has(name) || NAMED_ATTRIBUTE.test(name))) { problems.add(`A page can't use the ${safeName(name)} attribute.`); continue; }
      if (attributeNamesAddress(name, value)) { problems.add(`The ${safeName(name)} attribute can only hold plain values, and can't name an address.`); continue; }
      if (name.startsWith('data-note') && name !== 'data-note') { problems.add(`A page can't use the ${safeName(name)} attribute.`); continue; }
      attributes[name] = value;
    }

    const has = (name: string) => name in attributes;
    const slot = attributes['data-slot'];
    const list = attributes['data-list'];
    const pin = attributes['data-item'];
    const noteAttr = attributes['data-note'];
    const field = attributes['data-field'];
    const bound = [slot !== undefined, list !== undefined, pin !== undefined, noteAttr !== undefined].filter(Boolean).length;
    let inner: Context = { depth: context.depth + 1, scope: context.scope };
    if (bound > 1) problems.add('An element can be one of a slot, a list, a pinned item, or a note.');
    if (bound && context.scope) problems.add('A slot, list, pinned item, or note can\'t go inside another.');
    if (!context.scope && slot === undefined && pin === undefined) {
      for (const name of ['data-field', 'data-open', 'data-action', 'data-if']) {
        if (has(name)) problems.add(`${name} only works inside a slot, a list, or a pinned item.`);
      }
    }
    if (has('data-from') && slot === undefined) problems.add('data-from goes with data-slot.');
    if (has('data-limit') && list === undefined) problems.add('data-limit goes with data-list.');
    if (has('data-live') && list === undefined) problems.add('data-live goes with data-list.');
    if (has('data-needs-picture') && slot === undefined && list === undefined) problems.add('data-needs-picture goes with data-slot or data-list.');
    if ((has('data-min-minutes') || has('data-max-minutes')) && slot === undefined && list === undefined) problems.add('data-min-minutes and data-max-minutes go with data-slot or data-list.');
    if (field !== undefined) {
      if (!FIELDS.has(field)) problems.add(`There is no field called ${safeName(field)}.`);
      else if ((field === 'image') !== (tag === 'img')) problems.add('The image field goes on an <img>, and only there.');
      else if (field !== 'image' && (svg ? field === 'source' || !SVG_TEXT_TAGS.has(tag) : NO_TEXT_TAGS.has(tag))) problems.add(`A field holds text, so ${safeName(field)} can't go on <${safeName(tag)}>. A source goes on an HTML element.`);
      if (!node.childNodes.every(isBlank)) problems.add('An element with data-field must be empty, because the app fills it.');
    } else if (tag === 'img') problems.add('An <img> needs data-field="image". A page has no addresses of its own.');
    const condition = attributes['data-if'];
    if (condition !== undefined && !FIELDS.has(condition)) problems.add(`There is no field called ${safeName(condition)}.`);
    if (has('data-action') && (!ACTIONS.has(attributes['data-action']!) || tag !== 'button')) problems.add('Use <button data-action="save|read|ask">.');

    if (slot !== undefined) {
      if (!SLOT_NAME.test(slot)) problems.add('A slot\'s name is lower case letters, numbers, and hyphens.');
      if (slotNames.has(slot)) problems.add(`There are two slots called ${safeName(slot)}.`);
      slotNames.add(slot);
      capacity += 1;
      const from = { ...pageSource(attributes['data-from'] ?? 'today', problems), ...(has('data-needs-picture') ? { picture: true } : {}), ...durationBounds(attributes, problems) };
      scopes.push({ kind: 'slot', key: `slot:${slot}|${placeOf(from)}`, from });
      inner = { ...inner, scope: true };
    } else if (pin !== undefined) {
      if (!ITEM_ID.test(pin)) problems.add('A pinned item needs an item\'s ID.');
      capacity += 1;
      scopes.push({ kind: 'pin', key: `pin:${pins}`, item: pin });
      pins += 1;
      inner = { ...inner, scope: true };
    } else if (noteAttr !== undefined) {
      if (svg || NO_TEXT_TAGS.has(tag)) problems.add(`data-note must go on an HTML container element, not <${safeName(tag)}>.`);
      if (!node.childNodes.every(isBlank)) problems.add('An element with data-note must be empty, because the app fills it.');
      if (notes >= MAX_NOTES) problems.add(`A page can show up to ${MAX_NOTES} notes.`);
      if (noteAttr.startsWith('latest:')) {
        const automationId = noteAttr.slice('latest:'.length);
        if (!ITEM_ID.test(automationId)) problems.add('data-note="latest:ID" needs an automation ID.');
        else scopes.push({ kind: 'note', key: `note:${notes}|${noteAttr}`, ref: { kind: 'automation', automationId } });
      } else if (!ITEM_ID.test(noteAttr)) {
        problems.add('data-note needs a note ID or latest:AUTOMATION_ID.');
      } else {
        scopes.push({ kind: 'note', key: `note:${notes}|${noteAttr}`, ref: { kind: 'id', id: noteAttr } });
      }
      notes += 1;
    }

    let built: PageNode[];
    if (list !== undefined) {
      const limit = attributes['data-limit'] === undefined ? 10 : Number(attributes['data-limit']);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST) problems.add(`data-limit is a whole number from 1 to ${MAX_LIST}.`);
      else capacity += limit;
      const templates = node.childNodes.filter(child => child.nodeName === 'template') as DefaultTreeAdapterTypes.Template[];
      if (templates.length !== 1) problems.add('A list needs exactly one <template> directly inside it.');
      const from = { ...pageSource(list, problems), ...(has('data-needs-picture') ? { picture: true } : {}), ...durationBounds(attributes, problems) };
      // Anywhere else, data-more is a data attribute like any other, and means nothing.
      const more = has('data-more');
      if (more && has('data-live')) problems.add('data-more and data-live don\'t go together, because what a list adds as it\'s scrolled is kept for the day.');
      if (more && (continuing += 1) === 2) problems.add('Only one list can have data-more.');
      scopes.push({ kind: 'list', key: `list:${lists}|${placeOf(from)}`, from, limit: Number.isInteger(limit) ? limit : 1, live: has('data-live'), more });
      lists += 1;
      built = [];
      for (const child of node.childNodes) {
        if (child.nodeName === 'template') {
          built.push({ t: 'template', c: children((child as DefaultTreeAdapterTypes.Template).content, { depth: context.depth + 1, scope: true }) });
        } else if (child.nodeName === '#text') built.push((child as DefaultTreeAdapterTypes.TextNode).value);
        else if (child.nodeName !== '#comment') {
          // A heading and the like can sit beside the template, but items go in the template.
          const before = scopes.length;
          const made = element_(child as DefaultTreeAdapterTypes.Element, { depth: context.depth + 1, scope: false });
          if (scopes.length !== before) problems.add('A slot, list, or pinned item can\'t go inside a list.');
          if (made) built.push(made);
        }
      }
    } else built = children(node, inner);

    const made: PageElement = { t: tag };
    if (Object.keys(attributes).length) made.a = attributes;
    if (built.length) made.c = built;
    return made;
  };

  let nodes: PageNode[];
  try { nodes = children(parseBounded(source), { depth: 0, scope: false }); }
  catch (error) {
    if (error instanceof RangeError) throw new HomeRefused(['This page is nested too deeply to read.']);
    throw error;
  }

  if (capacity > MAX_ITEMS) problems.add(`A page can show up to ${MAX_ITEMS} items, and this one could show ${capacity}.`);
  // Each item has to say who it's from, so a stranger's words can't pass as the page's own.
  for (const missing of namesWithoutSource(nodes)) problems.add(`Each item has to show its source, and ${missing} doesn't have data-field="source".`);
  let css = '';
  try { css = checkCss(styles.join('\n'), problems); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    problems.add('Its stylesheet is nested too deeply to read.');
  }
  if (problems.size) throw new HomeRefused([...problems].slice(0, 8));
  return { nodes, css, scopes };
}

/** A source that may not be there, or is sure to be hidden, doesn't count. */
function hasSource(nodes: readonly PageNode[] | undefined): boolean {
  return (nodes ?? []).some(node => {
    if (typeof node === 'string') return false;
    const attributes = node.a ?? {};
    if ('data-if' in attributes || 'hidden' in attributes || (node.t === 'details' && !('open' in attributes))) return false;
    return attributes['data-field'] === 'source' || hasSource(node.c);
  });
}

function namesWithoutSource(nodes: readonly PageNode[]): string[] {
  const missing: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    const attributes = node.a ?? {};
    if (attributes['data-slot'] !== undefined) {
      if (!hasSource(node.c)) missing.push(`the slot ${safeName(attributes['data-slot'])}`);
    } else if (attributes['data-item'] !== undefined) {
      if (!hasSource(node.c)) missing.push('a pinned item');
    } else if (attributes['data-list'] !== undefined) {
      const template = node.c?.find(child => typeof child !== 'string' && child.t === 'template') as PageElement | undefined;
      // Each top-level part of a template is an item of its own on the page.
      if (template && (template.c ?? []).some(part => typeof part !== 'string' && !hasSource([part]))) missing.push('a list');
    } else missing.push(...namesWithoutSource(node.c ?? []));
  }
  return missing;
}

// Every aria value can be read out, except the ones that only ever say a state.
const SPOKEN_ATTRIBUTES = /^(?:alt|title|aria-.*)$/;
const ARIA_STATES = /^(?:true|false|mixed|polite|assertive|off|none|-?[0-9.]+)$/;
// A model can draw letters with these, so a new one counts the same as a new word. Enough boxes can draw letters too,
// and nothing here catches that, which the guide says.
const SHAPE_ATTRIBUTES = new Set(['d', 'points', 'clip-path', 'mask']);
const SHAPE_FUNCTIONS = new Set(['path', 'polygon', 'shape']);
// Strings in these name something, and nobody reads them on the page, because the frame never puts a stylesheet where it can be shown.
const UNSEEN_STRINGS = new Set(['font', 'font-family', 'grid-template', 'grid-template-areas', 'grid-area', 'animation', 'animation-name', 'will-change', 'transition', 'transition-property']);

/** What a person would read on a page, leaving out what the app fills in, and anything that can draw a letter. */
export function pageWords(page: CheckedPage): Set<string> {
  const words = new Set<string>();
  const add = (value: string) => {
    const word = value.replace(/\s+/g, ' ').trim();
    if (word) words.add(word);
  };
  const visit = (nodes: readonly PageNode[]) => {
    for (const node of nodes) {
      if (typeof node === 'string') { add(node); continue; }
      for (const [name, value] of Object.entries(node.a ?? {})) {
        if (name === 'data-note') add(`note:${value}`);
        else if (SHAPE_ATTRIBUTES.has(name) || (SPOKEN_ATTRIBUTES.test(name) && !ARIA_STATES.test(value))) add(value);
      }
      visit(node.c ?? []);
    }
  };
  visit(page.nodes);
  if (page.css) {
    walk(parse(page.css, { parseCustomProperty: true }), function (node) {
      if (!this.declaration) return;
      if (node.type === 'String' && !UNSEEN_STRINGS.has(this.declaration.property.toLowerCase())) add(String(node.value));
      else if (node.type === 'Function' && SHAPE_FUNCTIONS.has(String(node.name).toLowerCase())) add(generate(node));
    });
  }
  return words;
}

/** Words on `after` that weren't on `before`. A page already refused can't vouch for anything, so all of it is new. */
export function newWords(before: string | null, after: CheckedPage): string[] {
  let known = new Set<string>();
  if (before !== null) {
    try { known = pageWords(checkPage(before)); } catch (error) { if (!(error instanceof HomeRefused)) throw error; }
  }
  return [...pageWords(after)].filter(word => !known.has(word));
}

/** Which items go where. A list holds several, in order, and what a continuing list added as it was scrolled is under moreKey. */
export type Assignments = Record<string, string[]>;

type ListScope = Extract<PageScope, { kind: 'list' }>;
/** Where a continuing list's later items are kept, in the order they were added. */
export const moreKey = (scope: ListScope) => `more:${scope.key}`;
/** The one list that keeps going as it's scrolled, if the page has one. */
export const continuingList = (page: CheckedPage): ListScope | undefined => page.scopes.find((scope): scope is ListScope => scope.kind === 'list' && scope.more);

/** What a stored row really holds, because a row is never trusted. */
export function cleanAssignments(stored: unknown): Assignments {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
  const clean: Assignments = {};
  for (const [key, value] of Object.entries(stored)) {
    if (Array.isArray(value)) clean[key] = value.filter((id): id is string => typeof id === 'string').slice(0, key.startsWith('more:') ? MORE_LIMIT : MAX_ITEMS);
  }
  return clean;
}

/**
 * Keeps what's stored and fills what isn't, so reads, saves, and refreshes can't move anything already placed. An item
 * that's gone leaves its place to the next one. A live list is worked out on each read, and isn't kept.
 */
export function assign(page: CheckedPage, stored: Assignments, exists: (id: string) => boolean, candidates: (source: PageSource) => readonly string[]): { assignments: Assignments; changed: boolean } {
  const used = new Set<string>();
  const assignments: Assignments = {};
  for (const scope of page.scopes) {
    if (scope.kind === 'pin' && exists(scope.item) && !used.has(scope.item)) { assignments[scope.key] = [scope.item]; used.add(scope.item); }
  }
  // All of what's stored first, so filling an earlier gap can't take an item a later place already has.
  const size = (scope: PageScope) => scope.kind === 'list' ? scope.limit : 1;
  for (const scope of page.scopes) {
    if (scope.kind === 'pin' || scope.kind === 'note' || (scope.kind === 'list' && scope.live)) continue;
    const kept: string[] = [];
    for (const id of stored[scope.key] ?? []) {
      if (kept.length < size(scope) && exists(id) && !used.has(id)) { kept.push(id); used.add(id); }
    }
    assignments[scope.key] = kept;
  }
  // What a list added as it was scrolled stays where it is, even what's gone, because a window asks for it by position.
  const more = continuingList(page);
  if (more && stored[moreKey(more)]) {
    const added = [...stored[moreKey(more)]!];
    for (const id of added) if (exists(id)) used.add(id);
    assignments[moreKey(more)] = added;
  }
  for (const scope of page.scopes) {
    if (scope.kind === 'pin' || scope.kind === 'note') continue;
    const list = scope.kind === 'list' && scope.live ? (assignments[scope.key] = []) : assignments[scope.key] ?? (assignments[scope.key] = []);
    if (list.length >= size(scope)) continue;
    for (const id of candidates(scope.from)) {
      if (list.length >= size(scope)) break;
      if (!used.has(id) && exists(id)) { list.push(id); used.add(id); }
    }
  }
  const keep = (scope: PageScope) => scope.kind !== 'pin' && scope.kind !== 'note' && !(scope.kind === 'list' && scope.live);
  const changed = page.scopes.filter(keep).some(scope => JSON.stringify(assignments[scope.key] ?? []) !== JSON.stringify(stored[scope.key] ?? []))
    || (more !== undefined && JSON.stringify(assignments[moreKey(more)] ?? []) !== JSON.stringify(stored[moreKey(more)] ?? []));
  return { assignments, changed };
}

/** Only what's kept from one read to the next. */
export function storedAssignments(page: CheckedPage, assignments: Assignments): Assignments {
  const kept: Assignments = {};
  for (const scope of page.scopes) if (scope.kind !== 'pin' && scope.kind !== 'note' && !(scope.kind === 'list' && scope.live)) kept[scope.key] = assignments[scope.key] ?? [];
  const more = continuingList(page);
  if (more && assignments[moreKey(more)]?.length) kept[moreKey(more)] = assignments[moreKey(more)]!;
  return kept;
}

export type ItemForPage = Item & {
  reasons?: readonly string[];
  folder?: string | null;
  podcastState?: { position: number; duration: number; completed: boolean; hasTranscript: boolean } | null;
};
export interface NoteForPage { id: string; title: string; body: string; updatedAt: string; createdBy: 'person' | 'agent' }

function formatMinutes(seconds: number | undefined): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

function formatProgress(item: ItemForPage): string | undefined {
  const state = item.podcastState;
  if (!state) return undefined;
  if (state.completed) return 'Finished';
  const total = state.duration > 0 ? state.duration : (item.podcast?.duration ?? 0);
  if (state.position > 0 && total > state.position) {
    return `${formatMinutes(total - state.position)} left`;
  }
  return undefined;
}

function age(item: Item, now: Date): string {
  const then = Date.parse(item.publishedAt ?? item.fetchedAt);
  const minutes = Math.max(0, Math.floor((now.getTime() - then) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 30) return `${Math.floor(minutes / (60 * 24))}d`;
  return new Date(then).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const kindOf = (item: Item) => item.connectorId === 'podcast' ? 'podcast' : item.kind === 'video' ? 'video' : SOCIAL.has(item.connectorId) ? 'post' : 'article';
const KIND_NAMES: Record<string, string> = { podcast: 'Podcast', video: 'Video', post: 'Post', article: 'Article' };

/**
 * What a place on a page can show of an item. Hidden behind a click everywhere else means left out here: a post's
 * picture if it's marked sensitive, and everything a content warning covers. A page gets a post's short text only.
 */
function fieldsOf(item: ItemForPage, now: Date): { text: Record<string, string | undefined>; image: 'yes' | 'no' | 'sensitive' } {
  // A post that quotes a warned one is showing what the warning covers, so it's held to the same.
  const warned = Boolean(item.post?.warning || item.post?.quote?.warning);
  const sensitive = warned || Boolean(item.post?.sensitive || item.post?.quote?.sensitive);
  const post = kindOf(item) === 'post';
  const words = post ? item.summary || item.title : item.title;
  const summary = post ? undefined : item.summary;
  return {
    text: {
      title: warned ? 'Content warning' : words,
      summary: warned ? undefined : summary,
      source: item.post?.author?.name || item.sourceName,
      author: post ? undefined : item.author,
      age: age(item, now),
      kind: KIND_NAMES[kindOf(item)],
      section: SECTION_NAMES[item.connectorId],
      reason: item.reasons?.[0],
      duration: formatMinutes(item.podcastState?.duration || item.podcast?.duration),
      progress: formatProgress(item),
      folder: item.folder ?? undefined,
      'has-text': item.textWhole ? 'Full text' : undefined,
      'has-transcript': item.podcastState?.hasTranscript ? 'Transcript' : undefined,
    },
    image: !item.imageUrl ? 'no' : sensitive ? 'sensitive' : 'yes',
  };
}

/** What fills a place with one item, and keeps count of what it filled. */
function filler(items: ReadonlyMap<string, ItemForPage>, now: Date) {
  const shown: string[] = [];
  const addItem = (id: string) => { if (!shown.includes(id)) shown.push(id); };

  const bound = (node: PageElement, item: ItemForPage, fields: ReturnType<typeof fieldsOf>): PageElement | null => {
    const attributes = { ...node.a };
    const condition = attributes['data-if'];
    delete attributes['data-if'];
    if (condition !== undefined && !(condition === 'image' ? fields.image === 'yes' : fields.text[condition])) return null;
    const field = attributes['data-field'];
    if (field === 'image') {
      if (fields.image === 'sensitive') return { t: 'span', a: { 'data-field': 'image', 'data-sensitive': 'true' }, c: ['Sensitive media'] };
      if (fields.image === 'no') return null;
      return { t: 'img', a: { alt: '', ...attributes, 'data-picture': item.id }, image: item.id };
    }
    if (field !== undefined) {
      const text = fields.text[field];
      if (!text) return null;
      if (field === 'title' && text.length > LONG_TITLE) attributes['data-long'] = 'true';
      return { t: node.t, a: { ...attributes, dir: 'auto' }, c: [text] };
    }
    if ('data-open' in attributes && node.t !== 'button') { attributes.tabindex ??= '0'; attributes.role ??= 'link'; }
    if (attributes['data-action'] === 'save') attributes['aria-pressed'] = String(item.saved);
    if (attributes['data-action'] === 'read') attributes['aria-pressed'] = String(item.read);
    const made: PageElement = { t: node.t };
    if (Object.keys(attributes).length) made.a = attributes;
    const inner = (node.c ?? []).flatMap<PageNode>(child => {
      if (typeof child === 'string') return [child];
      const filled = bound(child, item, fields);
      return filled ? [filled] : [];
    });
    // Only the fixed action labels flip with item state when the page opens.
    if (attributes['data-action'] === 'save' && item.saved && inner.length === 1 && inner[0] === 'Save') inner[0] = 'Saved';
    if (attributes['data-action'] === 'read' && item.read && inner.length === 1 && inner[0] === 'Mark read') inner[0] = 'Read';
    if (inner.length) made.c = inner;
    return made;
  };

  const scoped =(node: PageElement, attributes: Record<string, string>, id: string): PageElement | null => {
    const item = items.get(id);
    if (!item) return null;
    const fields = fieldsOf(item, now);
    const made = bound({ ...node, a: attributes }, item, fields);
    if (!made) return null;
    addItem(id);
    made.a = { ...made.a, 'data-item': id, 'data-kind': kindOf(item), 'data-read': String(item.read), 'data-saved': String(item.saved), 'data-has-image': String(fields.image === 'yes') };
    return made;
  };

  // Each top-level part of a list's template, once for each item.
  const instances = (template: PageElement, ids: readonly string[]) => ids.flatMap<PageNode>(id => (template.c ?? []).flatMap<PageNode>(part => {
    if (typeof part === 'string') return [part];
    const filled = scoped(part, { ...part.a }, id);
    return filled ? [filled] : [];
  }));
  return { shown, scoped, instances };
}

/**
 * Writes a day's items and note widgets into a checked page. Only the core sets text here, and the frame's script builds it as text.
 * `continues` marks a list with data-more for the frame's script to add to, which only Home itself does.
 */
export function fillPage(
  page: CheckedPage,
  assignments: Assignments,
  items: ReadonlyMap<string, ItemForPage>,
  now = new Date(),
  continues = false,
  notes: ReadonlyMap<string, NoteForPage> = new Map(),
): { tree: PageNode[]; shown: string[]; continues: boolean; notesShown: string[]; citedShown: string[] } {
  const { shown, scoped, instances } = filler(items, now);
  const notesShown: string[] = [];
  const citedShown: string[] = [];
  let marked = false;

  const safeNoteExcerpt = (body: string): string => {
    if (body.length <= MAX_NOTE_WIDGET_CHARS) return body;
    let end = MAX_NOTE_WIDGET_CHARS;
    const code = body.charCodeAt(end - 1);
    if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
    let cut = body.slice(0, end);
    const partialCite = cut.match(/(?:^|[\s([{"'`])item:[A-Za-z0-9_-]*(?:@\d*)?$/);
    if (partialCite && body.length > end && /[A-Za-z0-9_@-]/.test(body[end]!)) {
      const idx = cut.lastIndexOf('item:');
      if (idx > 0) cut = cut.slice(0, idx);
    }
    return `${cut.trimEnd()}…`;
  };

  const fillNote = (node: PageElement, attributes: Record<string, string>, note: NoteForPage): PageElement => {
    delete attributes['data-note'];
    attributes['data-note-widget'] = 'true';
    if (!notesShown.includes(note.id)) notesShown.push(note.id);
    const excerpt = safeNoteExcerpt(note.body);
    const paragraphs: PageElement[] = excerpt.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const childrenNodes: PageNode[] = [];
      for (const part of citationParts(line)) {
        if (typeof part === 'string') { childrenNodes.push(part); continue; }
        const cited = items.get(part.id);
        if (cited) {
          if (!citedShown.includes(cited.id)) citedShown.push(cited.id);
          const warned = Boolean(cited.post?.warning || cited.post?.quote?.warning);
          childrenNodes.push({ t: 'button', a: { class: 'fn-note-cite', 'data-open-item': cited.id }, c: [warned ? 'Content warning' : cited.title] });
        } else {
          childrenNodes.push(part.raw);
        }
      }
      return { t: 'p', a: { dir: 'auto' }, c: childrenNodes };
    });
    const updated = new Date(note.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const head: PageElement = {
      t: 'div',
      a: { class: 'fn-note-head' },
      c: [
        { t: 'span', a: { class: 'fn-note-badge' }, c: ['Note'] },
        { t: 'strong', a: { dir: 'auto' }, c: [note.title] },
        { t: 'span', a: { class: 'fn-note-date' }, c: [updated] },
        { t: 'button', a: { class: 'fn-note-open', 'data-note-open': note.id }, c: ['Open note'] },
      ],
    };
    return { t: node.t, a: attributes, c: [head, ...paragraphs] };
  };

  // Keys were handed out in document order while checking, so walking in the same order finds the same ones.
  const order = page.scopes[Symbol.iterator]();
  const walkNodes = (nodes: readonly PageNode[]): PageNode[] => nodes.flatMap<PageNode>(node => {
    if (typeof node === 'string') return [node];
    const attributes = { ...node.a };
    if (attributes['data-note'] !== undefined) {
      const scope = order.next().value as PageScope;
      const found = notes.get(scope.key);
      return found ? [fillNote(node, attributes, found)] : [];
    }
    if (attributes['data-slot'] !== undefined || attributes['data-item'] !== undefined) {
      const scope = order.next().value as PageScope;
      const id = assignments[scope.key]?.[0];
      delete attributes['data-from'];
      delete attributes['data-needs-picture'];
      delete attributes['data-min-minutes'];
      delete attributes['data-max-minutes'];
      if (scope.kind === 'pin') delete attributes['data-item'];
      const filled = id === undefined ? null : scoped(node, attributes, id);
      return filled ? [filled] : [];
    }
    if (attributes['data-list'] !== undefined) {
      const scope = order.next().value as PageScope;
      const ids = assignments[scope.key] ?? [];
      delete attributes['data-limit'];
      delete attributes['data-live'];
      delete attributes['data-needs-picture'];
      delete attributes['data-min-minutes'];
      delete attributes['data-max-minutes'];
      delete attributes['data-more'];
      const label = attributes['data-list']!;
      delete attributes['data-list'];
      attributes['data-from'] = label;
      const body = (node.c ?? []).flatMap<PageNode>(child => {
        if (typeof child === 'string') return [child];
        if (child.t !== 'template') return walkNodes([child]);
        return instances(child, ids);
      });
      const grows = continues && scope.kind === 'list' && scope.more;
      // Nothing to show means no empty heading or box left behind. The list that keeps going stays, even empty, because
      // lists before it can take all of today, and it still has to be there for what scrolling adds.
      if (!ids.length && !grows) return [];
      if (grows) { attributes['data-continues'] = 'true'; marked = true; }
      return [{ t: node.t, a: attributes, c: ids.length ? body : [] }];
    }
    const made: PageElement = { t: node.t };
    if (node.a) made.a = node.a;
    if (node.c) made.c = walkNodes(node.c);
    return [made];
  });
  const tree = walkNodes(page.nodes);
  return { tree, shown, continues: marked, notesShown, citedShown };
}

function moreTemplate(nodes: readonly PageNode[]): PageElement | null {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.a?.['data-list'] !== undefined) {
      if ('data-more' in node.a) return (node.c?.find(child => typeof child !== 'string' && child.t === 'template') as PageElement | undefined) ?? null;
      continue;
    }
    const found = moreTemplate(node.c ?? []);
    if (found) return found;
  }
  return null;
}

/** Items a continuing list adds as it's scrolled, made from its template the same way the page's own are. */
export function fillMore(page: CheckedPage, ids: readonly string[], items: ReadonlyMap<string, ItemForPage>, now = new Date()): { tree: PageNode[]; shown: string[] } {
  const template = continuingList(page) ? moreTemplate(page.nodes) : null;
  if (!template) return { tree: [], shown: [] };
  const { shown, instances } = filler(items, now);
  return { tree: instances(template, ids), shown };
}
