import { imageUrl } from '../connectors/images.js';
import { stopsEarly } from '../connectors/markup.js';
import { MAX_ITEM_TEXT, MOST_BATCH, SITE_TERMS_NOTICE, type IncomingItem, type SiteLink, type SitePage, type SiteSearchHit, type SiteStop } from './types.js';
export { SITE_TERMS_NOTICE };

/**
 * Recipes for sites a person reads with their own sign-in: which links on a section page are articles, and what an
 * article page holds. A recipe is code that ships with the app. It is never a prompt, and never anything a site sends.
 *
 * Everything here is given a page the app's browser read, which is hostile: its links, its markup, and its text are a
 * stranger's. So each function looks at a fixed most of it, once, front to back, and nothing here can make the browser
 * go anywhere. `allowedAddress` is the one place that decides where it may, for the recipe and for the browser's guard.
 */

/** The one place a run may go: a site's own pages, on its own host and port. */
export interface SiteScope { protocol: 'https:' | 'http:'; host: string; port: string }

/** A site is always its own host over HTTPS, on the usual port. */
export const siteScope = (host: string): SiteScope => ({ protocol: 'https:', host: host.toLowerCase(), port: '' });

/**
 * Only for `scripts/check-site-browser.mjs`, which serves a synthetic site on this computer and can't have a
 * certificate. Nothing in the app calls it, and it can only ever name this computer.
 */
export function localScope(port: number): SiteScope {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a port between 1024 and 65535.');
  return { protocol: 'http:', host: '127.0.0.1', port: String(port) };
}

/**
 * Path segments no run opens, on any site, whatever a page links to and whatever a recipe says. They are the pages
 * that change something just by being opened, or that hold the account. Each is compared as a whole segment, so an
 * article about a cancelled summit is fine. The list can't be complete, and it is a last check, not the only one.
 */
export const REFUSED_SEGMENTS: ReadonlySet<string> = new Set([
  'logout', 'log-out', 'signout', 'sign-out', 'logoff', 'login', 'log-in', 'signin', 'sign-in', 'signon', 'sign-on', 'signup', 'sign-up', 'register',
  'oauth', 'oauth2', 'sso', 'auth', 'authorize', 'authenticate', 'account', 'accounts', 'myaccount', 'my-account', 'settings', 'preferences', 'password', 'admin',
  'subscription', 'subscriptions', 'unsubscribe', 'cancel', 'billing', 'payment', 'payments', 'checkout', 'cart',
  'delete', 'remove', 'confirm', 'verify',
]);
/** The ones that mean a site sent the browser to its sign-in, which is how a run learns a sign-in has ended. */
const SIGN_IN_SEGMENTS: ReadonlySet<string> = new Set(['login', 'log-in', 'signin', 'sign-in', 'signon', 'sign-on', 'sso', 'oauth', 'oauth2', 'auth', 'authorize', 'authenticate', 'register', 'signup', 'sign-up']);
/** The first label of a host publishers keep their sign-in on, such as `auth.example.com` or `myaccount.example.com`. */
const SIGN_IN_HOSTS: ReadonlySet<string> = new Set(['auth', 'login', 'signin', 'sso', 'account', 'accounts', 'myaccount', 'id', 'identity', 'secure']);

/**
 * Sites the app won't sign in to: a short fixed list of webmail, identity, and banking hosts. It can't be complete.
 * What really keeps an inbox or a bank out is that neither is a page of articles, so nothing would be kept from one.
 */
const REFUSED_SITES: readonly string[] = [
  'mail.google.com', 'gmail.com', 'accounts.google.com', 'myaccount.google.com', 'outlook.com', 'outlook.live.com', 'outlook.office.com',
  'outlook.office365.com', 'login.live.com', 'login.microsoftonline.com', 'mail.yahoo.com', 'login.yahoo.com', 'proton.me', 'protonmail.com',
  'icloud.com', 'appleid.apple.com', 'fastmail.com', 'mail.aol.com', 'hey.com', 'zoho.com', 'tutanota.com', 'tuta.com',
  'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'citibank.com', 'capitalone.com', 'usbank.com', 'americanexpress.com',
  'discover.com', 'paypal.com', 'venmo.com', 'schwab.com', 'fidelity.com', 'vanguard.com', 'robinhood.com', 'coinbase.com', 'wise.com',
];
export const REFUSED_SITE_MESSAGE = 'fn internet doesn\'t sign in to email, account, or banking sites. Add a site whose articles you read.';

/**
 * Names that only a home or office network knows, and services whose names stand for whatever number is written in
 * them. Neither is a public site. The list can't be complete, so a site's name is also looked up before the browser
 * opens it, and has to lead to the public internet.
 */
const NOT_PUBLIC: readonly string[] = [
  'lan', 'arpa', 'localdomain', 'corp', 'intranet', 'private', 'internal', 'local', 'localhost', 'home', 'test', 'invalid', 'example',
  'nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'traefik.me', 'lacolhost.com', 'ts.net',
];

/** Whether a host isn't a public name: a number, in any of the ways one is written, or a name from the list above. */
export function notPublicName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  // An IPv6 number has colons and brackets. Every label of a name is letters, digits, and hyphens, and its last is no number.
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name) || !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(name.slice(name.lastIndexOf('.') + 1))) return true;
  return NOT_PUBLIC.some(entry => name === entry || name.endsWith(`.${entry}`));
}

/** Whether a host is one the app won't sign in to, or a part of one. */
export function refusedSite(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return REFUSED_SITES.some(entry => name === entry || name.endsWith(`.${entry}`));
}

/**
 * The most links looked at on one page, and the longest one looked at. A page with more is read only that far. It's
 * the most candidates the core takes from one read of a source, so a page with more links than this still collects.
 */
export const MOST_LINKS = MOST_BATCH;
const MOST_ADDRESS = 2_048;
/** A run of this many letters and digits together, mixing both, looks like a one-use token and not like a headline. */
const TOKEN_RUN = 24;
/** Things a link can name that aren't pages, which the browser would only offer to download. */
const NOT_PAGES: ReadonlySet<string> = new Set([
  'pdf', 'zip', 'gz', 'tar', 'dmg', 'exe', 'pkg', 'apk', 'mp3', 'mp4', 'm4a', 'mov', 'avi', 'wav', 'jpg', 'jpeg', 'png', 'gif', 'webp',
  'svg', 'ico', 'css', 'js', 'json', 'xml', 'rss', 'atom', 'csv', 'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx', 'epub',
]);

function looksLikeToken(segment: string): boolean {
  let run = 0, letters = false, digits = false;
  for (let index = 0; index < segment.length; index += 1) {
    const code = segment.charCodeAt(index);
    const digit = code >= 48 && code <= 57;
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!digit && !letter) { run = 0; letters = false; digits = false; continue; }
    run += 1; letters ||= letter; digits ||= digit;
    if (run >= TOKEN_RUN && letters && digits) return true;
  }
  return false;
}

/** A path without the slashes at its end, in one pass. A pattern would go back over a run of slashes a page wrote. */
export function trimSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) end -= 1;
  return end === path.length ? path : path.slice(0, end);
}

/**
 * A path's segments as a server would read them: decoded, lower case, and without a `;` parameter. Null if one can't be
 * read, or could be read two ways: a segment that still holds an escape once decoded, a control character, a space, a
 * slash, or a dot segment. A server may trim or decode any of those into a word this would then have missed, and no
 * article's address needs one.
 */
function segmentsOf(pathname: string): string[] | null {
  const segments: string[] = [];
  let start = 0;
  for (let index = 0; index <= pathname.length; index += 1) {
    if (index < pathname.length && pathname.charCodeAt(index) !== 47) continue;
    if (index > start) {
      let segment: string;
      try { segment = decodeURIComponent(pathname.slice(start, index)); } catch { return null; }
      if (segment === '.' || segment === '..') return null;
      for (let at = 0; at < segment.length; at += 1) {
        const code = segment.charCodeAt(at);
        // Control characters, every kind of space, a slash either way, and a percent sign that is still there.
        if (code <= 32 || code === 37 || code === 47 || code === 92 || code === 127 || code === 160 || (code >= 0x2000 && code <= 0x200f) || code === 0x2028 || code === 0x2029 || code === 0x3000 || code === 0xfeff) return null;
      }
      segments.push(segment.split(';')[0]!.toLowerCase());
    }
    start = index + 1;
  }
  return segments;
}

/**
 * Whether a run on this site may go to this address, for the recipe choosing links and for the browser's guard, which
 * asks again before every page loads. It has to be the site's own host and port, with no credentials, and no segment
 * of its path may be a refused one, with or without an extension. Returns the address without its fragment, or null.
 * A query is the caller's to judge: a link with one is never chosen, but a site may add one to where it sends the browser.
 */
export function allowedAddress(scope: SiteScope, address: string): URL | null {
  if (typeof address !== 'string' || address.length > MOST_ADDRESS) return null;
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== scope.protocol || url.hostname.toLowerCase() !== scope.host || url.port !== scope.port || url.username || url.password) return null;
  const segments = segmentsOf(url.pathname);
  if (!segments) return null;
  for (const segment of segments) {
    const stem = segment.split('.')[0]!;
    if (REFUSED_SEGMENTS.has(segment) || REFUSED_SEGMENTS.has(stem)) return null;
  }
  url.hash = '';
  return url;
}

/**
 * Whether an address the browser was turned away from is a site's sign-in: the host the person gave for it, a host
 * whose first label is one publishers use for sign-in, or a path with such a segment. It can't know them all, so a run
 * also stops when a site keeps sending it anywhere but the article, whatever the address looks like.
 */
export function looksLikeSignIn(address: string, signInHost: string | null): boolean {
  let url: URL;
  try { url = new URL(address.slice(0, MOST_ADDRESS)); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (signInHost && host === signInHost.toLowerCase()) return true;
  if (SIGN_IN_HOSTS.has(host.split('.')[0]!)) return true;
  return (segmentsOf(url.pathname) ?? []).some(segment => SIGN_IN_SEGMENTS.has(segment) || SIGN_IN_SEGMENTS.has(segment.split('.')[0]!));
}

/** Whether two addresses are the same page of a site: the same host and path, whatever follows a `?` or a `#`. */
export function samePage(one: string, other: string): boolean {
  try {
    const a = new URL(one.slice(0, MOST_ADDRESS)), b = new URL(other.slice(0, MOST_ADDRESS));
    return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase() && trimSlashes(a.pathname) === trimSlashes(b.pathname);
  } catch { return false; }
}

/** How one site's articles are told from its other pages, where the general way isn't enough. */
export interface SiteRecipe {
  /** Says whether a path could be an article, from its segments. Left out, every path that passes the fixed checks could be. */
  article?(segments: readonly string[]): boolean;
}
/**
 * The recipes that ship. `general` covers most sites: same host, no query, and the page itself has to carry article
 * markup, which `readArticle` checks once it's open. A site gets its own entry only where that fails.
 */
export const RECIPES: Readonly<Record<string, SiteRecipe>> = { general: {} };

const REGION_ORDER: Readonly<Record<SiteLink['region'], number>> = { article: 0, main: 1, page: 2 };

/** A link an article might be behind. `id` is what the library knows the article by, and is the address with no query or fragment. */
export interface ArticleLink { id: string; url: string }
/** Maximum results returned by on-demand site search (`site_search`). */
export const MAX_SITE_SEARCH_RESULTS = 20;

/**
 * Whether a single article URL is safe to open on this site: exact host/protocol, no query, no refused path segments,
 * non-root path, not a downloadable file extension, and no token-like path segment.
 */
export function validArticleAddress(scope: SiteScope, address: string): URL | null {
  if (typeof address !== 'string' || address.length > MOST_ADDRESS || address.includes('?')) return null;
  const url = allowedAddress(scope, address);
  if (!url || url.search) return null;
  const path = trimSlashes(url.pathname);
  if (!path) return null;
  const segments = segmentsOf(url.pathname);
  if (!segments?.length) return null;
  const last = segments.at(-1)!;
  const extension = last.includes('.') ? last.slice(last.lastIndexOf('.') + 1) : '';
  if (NOT_PAGES.has(extension) || segments.some(looksLikeToken)) return null;
  return url;
}

/**
 * Whether a feed's host belongs to the same publication as `siteHost` (exact match, `www.` equivalent, or `rss.`/`feeds.`
 * host on the publication's bare domain). Never treats arbitrary sibling subdomains on multi-tenant platforms as the same site.
 */
export function sameSitePublicationHost(feedHost: string, siteHost: string): boolean {
  const a = feedHost.trim().toLowerCase().replace(/\.$/, '');
  const b = siteHost.trim().toLowerCase().replace(/\.$/, '');
  if (!a || !b) return false;
  if (a === b) return true;
  const bareB = b.startsWith('www.') ? b.slice(4) : b;
  const bareA = a.startsWith('www.') ? a.slice(4) : a;
  if (!bareB.includes('.')) return false;
  if (bareA === bareB) return true;
  return a === `rss.${bareB}` || a === `feeds.${bareB}`;
}

/**
 * Normalizes site search words: lowercased with whitespace collapsed so capitalization cannot smuggle data out.
 */
export function normalizeSearchQuery(query: string): string {
  return oneLine(query).toLowerCase();
}

/**
 * Validates a `%s` search address template for a site: must stay on the site's exact host and protocol, contain `%s`
 * outside the origin, pass `allowedAddress` (no credentials, port, or refused path segments), and carry no hash.
 */
export function validSearchTemplate(scope: SiteScope, raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MOST_ADDRESS || !trimmed.includes('%s') || trimmed.includes('#')) return null;
  const probeA = trimmed.replaceAll('%s', 'alpha');
  const probeB = trimmed.replaceAll('%s', 'beta');
  const urlA = allowedAddress(scope, probeA);
  const urlB = allowedAddress(scope, probeB);
  if (!urlA || !urlB || urlA.origin !== urlB.origin) return null;
  return trimmed;
}

/** Builds a validated search URL from a site's `%s` template and normalized person-spoken search words. */
export function buildSearchUrl(scope: SiteScope, template: string, query: string): string | null {
  const checked = validSearchTemplate(scope, template);
  if (!checked) return null;
  const normalized = normalizeSearchQuery(query);
  if (normalized.length < 2 || normalized.length > 200) return null;
  const built = checked.replaceAll('%s', encodeURIComponent(normalized));
  const url = allowedAddress(scope, built);
  return url ? url.href : null;
}

/**
 * Extracts a validated same-host `%s` search address from an already-loaded page:
 * 1) JSON-LD `SearchAction` (`target` / `urlTemplate` with `{search_term_string}`)
 * 2) Same-host GET search form (`<form method="get">` with search/text input)
 * 3) `<link rel="search">` href when it directly carries `{searchTerms}` or `%s`
 */
export function discoverSearchUrl(page: SitePage, scope: SiteScope): string | null {
  // 1. JSON-LD SearchAction
  let budget = MOST_NODES;
  for (const block of (Array.isArray(page.structured) ? page.structured : []).slice(0, MOST_STRUCTURED)) {
    if (typeof block !== 'string' || block.length > MOST_STRUCTURED_LENGTH) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(block); } catch { continue; }
    const stack: unknown[] = [parsed];
    while (stack.length && budget > 0) {
      budget -= 1;
      const node = stack.pop();
      if (Array.isArray(node)) { for (const entry of node.slice(0, 200)) stack.push(entry); continue; }
      if (!node || typeof node !== 'object') continue;
      const record = node as Record<string, unknown>;
      if (typeNames(record['@type']).includes('searchaction')) {
        const target = record.target;
        const candidates: unknown[] = typeof target === 'string'
          ? [target]
          : Array.isArray(target)
            ? target.flatMap(entry => typeof entry === 'string' ? [entry] : entry && typeof entry === 'object' ? [(entry as Record<string, unknown>).urlTemplate] : [])
            : target && typeof target === 'object'
              ? [(target as Record<string, unknown>).urlTemplate]
              : [];
        for (const raw of candidates) {
          if (typeof raw !== 'string') continue;
          const template = raw.replace(/\{[^}]+\}/g, '%s');
          const valid = validSearchTemplate(scope, template);
          if (valid) return valid;
        }
      }
      for (const key of ['@graph', 'potentialAction', 'mainEntity', 'mainEntityOfPage']) {
        if (record[key] && typeof record[key] === 'object') stack.push(record[key]);
      }
    }
  }
  // 2. Same-host GET search form (prefer explicitly marked search inputs first)
  const forms = Array.isArray(page.searchForms) ? [...page.searchForms].sort((a, b) => Number(Boolean(b.isSearch)) - Number(Boolean(a.isSearch))) : [];
  for (const form of forms) {
    if (!form || typeof form.action !== 'string' || typeof form.param !== 'string') continue;
    const param = form.param.trim();
    if (!param || param.length > 64 || !/^[A-Za-z0-9_.-]+$/.test(param)) continue;
    const actionUrl = allowedAddress(scope, form.action);
    if (!actionUrl) continue;
    const base = `${actionUrl.origin}${actionUrl.pathname}${actionUrl.search}`;
    const sep = actionUrl.search ? '&' : '?';
    const valid = validSearchTemplate(scope, `${base}${sep}${encodeURIComponent(param)}=%s`);
    if (valid) return valid;
  }
  // 3. Direct search link template
  if (typeof page.searchHref === 'string') {
    const template = page.searchHref.replace(/\{searchTerms\}/gi, '%s');
    const valid = validSearchTemplate(scope, template);
    if (valid) return valid;
  }
  return null;
}

/**
 * Extracts up to 20 candidate same-host article links from a site search results page, ordered by region
 * (`article` -> `main` -> `page`) and filtered through `validArticleAddress`.
 */
export function searchLinks(links: readonly SiteLink[], scope: SiteScope, searchPageUrl: string, recipe: SiteRecipe = RECIPES.general!): SiteSearchHit[] {
  const seen = new Set<string>();
  const found: { hit: SiteSearchHit; order: number; index: number }[] = [];
  const most = Math.min(Array.isArray(links) ? links.length : 0, MOST_LINKS);
  for (let index = 0; index < most; index += 1) {
    const entry = links[index];
    const href = entry && typeof entry === 'object' ? entry.href : undefined;
    if (typeof href !== 'string') continue;
    const url = validArticleAddress(scope, href);
    if (!url || samePage(url.href, searchPageUrl)) continue;
    const segments = segmentsOf(url.pathname)!;
    if (recipe.article && !recipe.article(segments)) continue;
    const label = shortText(entry!.text, 200);
    if (!label || label.length < 4) continue;
    const id = url.href;
    if (seen.has(id)) continue;
    seen.add(id);
    found.push({ hit: { url: id, title: label }, order: REGION_ORDER[entry!.region] ?? 2, index });
  }
  return found.sort((a, b) => a.order - b.order || a.index - b.index).slice(0, MAX_SITE_SEARCH_RESULTS).map(entry => entry.hit);
}

/**
 * The links on a section page that could be articles, in the order to try them: those inside an `article` first, then
 * inside `main`, then the rest, each in the page's own order. A link is kept only if it's on the site's own host, has
 * no query, passes `allowedAddress`, doesn't look like it carries a one-use token, isn't a file, and isn't the section
 * itself or the site's front page. One pass over the first `MOST_LINKS` links, and nothing longer than an address is read.
 */
export function articleLinks(links: readonly SiteLink[], scope: SiteScope, section: string, recipe: SiteRecipe = RECIPES.general!): ArticleLink[] {
  const sectionAddress = allowedAddress(scope, section);
  const own = sectionAddress ? trimSlashes(sectionAddress.pathname) : '';
  const seen = new Set<string>();
  const found: { link: ArticleLink; order: number; index: number }[] = [];
  const most = Math.min(Array.isArray(links) ? links.length : 0, MOST_LINKS);
  for (let index = 0; index < most; index += 1) {
    const entry = links[index];
    const href = entry && typeof entry === 'object' ? entry.href : undefined;
    if (typeof href !== 'string' || href.length > MOST_ADDRESS || href.includes('?')) continue;
    const url = allowedAddress(scope, href);
    if (!url || url.search) continue;
    const path = trimSlashes(url.pathname);
    if (!path || path === own) continue;
    const segments = segmentsOf(url.pathname)!;
    const last = segments.at(-1)!;
    const extension = last.includes('.') ? last.slice(last.lastIndexOf('.') + 1) : '';
    if (NOT_PAGES.has(extension) || segments.some(looksLikeToken)) continue;
    if (recipe.article && !recipe.article(segments)) continue;
    const id = url.href;
    if (seen.has(id)) continue;
    seen.add(id);
    found.push({ link: { id, url: id }, order: REGION_ORDER[entry!.region] ?? 2, index });
  }
  return found.sort((a, b) => a.order - b.order || a.index - b.index).map(entry => entry.link);
}

/** Structured data that says a page is an article. */
const ARTICLE_TYPES: ReadonlySet<string> = new Set([
  'article', 'newsarticle', 'blogposting', 'reportagenewsarticle', 'analysisnewsarticle', 'opinionnewsarticle', 'reviewnewsarticle',
  'backgroundnewsarticle', 'liveblogposting', 'report', 'satiricalarticle', 'scholarlyarticle', 'techarticle',
]);
const MOST_STRUCTURED = 20;
const MOST_STRUCTURED_LENGTH = 200_000;
const MOST_NODES = 5_000;
/**
 * A page marked as paid with less text than this is short: it may be a brief or a correction, or it may be the opening
 * shown to someone signed out. One by itself is kept. Several in a row are taken for openings, and stop the run.
 * The owner chose on November 28, 2026 to keep this rule, over reading the paid part of a page from the site's own
 * markup. It can't tell a long opening from an article, which is why nothing marked as paid is ever called whole.
 */
export const TEASER_UNDER = 1_000;

interface ArticleFacts { headline?: string; description?: string; author?: string; published?: string; paid: boolean }

const typeNames = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((name): name is string => typeof name === 'string')
  .map(name => name.slice(name.lastIndexOf('/') + 1).toLowerCase());
const shortText = (value: unknown, most: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = oneLine(value.slice(0, most * 4)).slice(0, most).trim();
  return text || undefined;
};

/** Spaces of every kind become one space, in one pass. */
function oneLine(text: string): string {
  let out = '', space = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    // Control characters, spaces, no-break and zero-width spaces, and the line and paragraph separators.
    if (code <= 32 || code === 127 || code === 160 || (code >= 0x2000 && code <= 0x200f) || code === 0x2028 || code === 0x2029 || code === 0xfeff) { space = out.length > 0; continue; }
    if (space) { out += ' '; space = false; }
    out += text[index];
  }
  return out;
}

function authorNames(value: unknown): string | undefined {
  const names: string[] = [];
  for (const entry of (Array.isArray(value) ? value : [value]).slice(0, 10)) {
    const name = shortText(typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? (entry as Record<string, unknown>).name : undefined, 100);
    // A profile address isn't a name.
    if (name && !/^https?:\/\//i.test(name)) names.push(name);
  }
  return names.length ? names.join(', ').slice(0, 200) : undefined;
}

/**
 * What a page's structured data says about the article it is, if it says it is one. Each block is parsed once, within
 * a fixed size, and walked without recursion to a fixed number of nodes, so a page can't make this run long or deep.
 */
function structuredArticle(blocks: readonly string[]): ArticleFacts | null {
  let budget = MOST_NODES;
  for (const block of blocks.slice(0, MOST_STRUCTURED)) {
    if (typeof block !== 'string' || block.length > MOST_STRUCTURED_LENGTH) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(block); } catch { continue; }
    const stack: unknown[] = [parsed];
    while (stack.length && budget > 0) {
      budget -= 1;
      const node = stack.pop();
      if (Array.isArray(node)) { for (const entry of node.slice(0, 200)) stack.push(entry); continue; }
      if (!node || typeof node !== 'object') continue;
      const record = node as Record<string, unknown>;
      if (typeNames(record['@type']).some(name => ARTICLE_TYPES.has(name))) {
        const free = record.isAccessibleForFree;
        return {
          headline: shortText(record.headline, 300), description: shortText(record.description, 1_000), author: authorNames(record.author),
          published: typeof record.datePublished === 'string' ? record.datePublished.slice(0, 64) : undefined,
          paid: free === false || (typeof free === 'string' && free.trim().toLowerCase() === 'false'),
        } as ArticleFacts;
      }
      // Publishers nest the article under `@graph` or `mainEntity`. Nothing else is worth walking into.
      for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage']) if (record[key] && typeof record[key] === 'object') stack.push(record[key]);
    }
  }
  return null;
}

/** An article's visible text as the library keeps it: one paragraph a line, with nothing empty, in one pass. */
export function paragraphs(text: string): string {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index < text.length && text.charCodeAt(index) !== 10 && text.charCodeAt(index) !== 13) continue;
    if (index > start) {
      const line = oneLine(text.slice(start, index));
      if (line) lines.push(line);
    }
    start = index + 1;
  }
  return lines.join('\n');
}

function publishedAt(value: string | undefined, now: number): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  // A date from before the web, or from tomorrow, is a mistake or a trick, and an item is better off without one.
  if (!Number.isFinite(time) || time < Date.UTC(1990, 0, 1) || time > now + 86_400_000) return undefined;
  return new Date(time).toISOString();
}

/** What a site did instead of serving a page, when that should stop the run: it refused or challenged, or it wants a sign-in. */
export function pageStop(page: SitePage): SiteStop | null {
  if (page.refused || page.status === 403 || page.status === 429) return 'challenge';
  if (page.status === 401 || page.status === 402) return 'sign_in_needed';
  return null;
}

export type ArticleRead =
  /**
   * `short` is a page marked as paid with little text, which may be only its opening. `movedFrom` is the link that led
   * here when the article lives at another address, which the item is then known by.
   */
  | { kind: 'article'; item: IncomingItem; paid: boolean; short: boolean; movedFrom?: string }
  /** The link's own page loaded and plainly isn't an article, or isn't there. It's remembered, so it isn't opened again. */
  | { kind: 'not_article' }
  /** An article the recipe found no text in. It's remembered too, and a run that kept nothing says so. */
  | { kind: 'no_text' }
  | { kind: 'stop'; stop: SiteStop }
  /**
   * The site answered with some other page than the link's own, and that page isn't an article: a sign-in, a consent
   * page, a wall. Nothing is known about the link, so it isn't remembered, and it's tried again another time.
   */
  | { kind: 'elsewhere' }
  /** The page didn't load, so nothing is known about it and it can be tried again. */
  | { kind: 'failed' };

/**
 * Turns an article page into an item with its text, or says why not. The page has to say it's an article, by
 * `og:type` or its structured data. Its text is the visible text the browser read from its `article` or `main`
 * element.
 *
 * A link is only called not an article when the page that loaded is the link's own. A site that answers with another
 * of its pages, such as a sign-in or a consent page, has said nothing about the link, and calling it not an article
 * would lose the article for good.
 *
 * `whole` is said here and nowhere else: only for text that wasn't cut, doesn't end the way an excerpt does, and isn't
 * on a page marked as paid. A paid page read signed out can carry a long opening that looks like any article, and
 * nothing here can tell, so its text is kept as what the site gave and never called the whole article.
 */
export function readArticle(page: SitePage, link: ArticleLink, scope: SiteScope, now: number): ArticleRead {
  const stop = pageStop(page);
  if (stop) return { kind: 'stop', stop };
  const landed = allowedAddress(scope, page.address);
  if (!landed) return { kind: 'failed' };
  const own = samePage(landed.href, link.url);
  if (page.status === 404 || page.status === 410) return own ? { kind: 'not_article' } : { kind: 'elsewhere' };
  if (page.status !== 200) return { kind: 'failed' };
  const meta = page.meta && typeof page.meta === 'object' ? page.meta : {};
  const facts = structuredArticle(Array.isArray(page.structured) ? page.structured : []);
  const ogType = typeof meta['og:type'] === 'string' ? meta['og:type'].trim().toLowerCase() : '';
  if (!facts && ogType !== 'article') return own ? { kind: 'not_article' } : { kind: 'elsewhere' };
  const raw = typeof page.text === 'string' ? page.text : '';
  const cut = Boolean(page.textCut) || raw.length > MAX_ITEM_TEXT;
  const text = paragraphs(raw.slice(0, MAX_ITEM_TEXT));
  if (!text) return own ? { kind: 'no_text' } : { kind: 'elsewhere' };
  const paid = facts?.paid ?? false;
  const short = paid && !cut && text.length < TEASER_UNDER;
  // An article that lives at another address of the site is known by that address, so two links to it are one item.
  const at = own ? link.url : `${landed.origin}${landed.pathname}`;
  const title = shortText(meta['og:title'], 300) ?? facts?.headline ?? shortText(page.title, 300) ?? at.slice(0, 300);
  const summary = shortText(meta['og:description'], 1_000) ?? shortText(meta.description, 1_000) ?? facts?.description;
  const metaAuthor = shortText(meta.author, 200);
  const author = facts?.author ?? (metaAuthor && !/^https?:\/\//i.test(metaAuthor) ? metaAuthor : undefined);
  const published = publishedAt(facts?.published ?? (typeof meta['article:published_time'] === 'string' ? meta['article:published_time'].slice(0, 64) : undefined), now);
  const image = imageUrl(meta['og:image'], at);
  return {
    kind: 'article', paid, short, ...(own ? {} : { movedFrom: link.id }),
    item: {
      externalId: own ? link.id : at, url: at, title, kind: 'article',
      ...(summary ? { summary } : {}), ...(author ? { author } : {}), ...(published ? { publishedAt: published } : {}), ...(image ? { imageUrl: image } : {}),
      text, ...(cut ? { textTruncated: true } : {}), ...(!cut && !paid && !stopsEarly(text) ? { textWhole: true } : {}),
    },
  };
}
