import { z } from 'zod';
import { feedDeadlineMs, fetchFeed, FeedTooLargeError, PAGE_HEAD_BYTES, parseFeedUrl, PODCAST_FEED_BYTES, WEBSITE_FEED_BYTES, type FeedFetcher, type FeedResponse } from '../connectors/http.js';
import { readFeed } from '../connectors/feed-reader.js';
import { attributes, firstTitle, tagsNamed, withoutComments, withoutScripts } from '../connectors/markup.js';
import { incomingItem } from './items.js';
import type { Connector, Source } from './types.js';
import { plainText } from '../connectors/rss.js';
import { fetchApiJson, type ApiFetcher } from '../connectors/api-http.js';
import { blueskyConnector } from '../connectors/bluesky.js';
import { remoteName, THREADS_HOSTS } from './channel-mastodon.js';

const inputSchema = z.object({ input: z.string().trim().min(1).max(2048), kind: z.enum(['rss', 'podcast', 'youtube', 'x', 'bluesky']).optional() }).strict();
export type ConnectionPlanInput = z.infer<typeof inputSchema>;
export interface ConnectionRequirement { id: string; label: string; setupUrl: string; configured: boolean; required: boolean }
export interface ConnectionPlan {
  status: 'ready' | 'needs_input';
  message: string;
  source?: { connectorId: string; name: string; config: Record<string, unknown> };
  requirements: ConnectionRequirement[];
  choices?: { label: string; input: string; kind: string }[];
  /** The input reads as words, not an address, so nothing was fetched. A search suits it better. */
  searchable?: true;
}
interface PlanOptions { accountToken?: (provider: 'x' | 'youtube') => Promise<string | undefined>; credential?: (id: string) => string | undefined; fetcher?: FeedFetcher; apiFetcher?: ApiFetcher; readDeadlineMs?: number; budgetMs?: number }

/** A page says what feeds it has in its head. Past this it's only text, or a page built to cost more than a real one. */
const MOST_PAGE_CHARS = PAGE_HEAD_BYTES;
const MOST_PAGE_LINKS = 200;
/** What one lookup may read: the address given, and up to eight more. It's all a site sees of a lookup that finds nothing. */
export const MOST_PLAN_REQUESTS = 9;
/**
 * Where a feed usually is when a page doesn't say: WordPress, Ghost, and the common site generators. Tried in this order,
 * in the page's section and then at its root, on the page's own origin. Nothing else is guessed, and nothing is crawled.
 */
export const COMMON_FEED_PATHS = ['feed/', 'rss/', 'feed.xml', 'rss.xml', 'atom.xml', 'index.xml', 'feed.rss', 'index.rss'] as const;
/** Types that only ever name a feed, and types that name one when the link says it's an alternate of the page. */
const FEED_TYPES = new Set(['application/rss+xml', 'application/atom+xml']);
const XML_TYPES = new Set(['text/xml', 'application/xml', 'application/rdf+xml']);

/** Space, the control characters that act like it, a no-break space, and a byte order mark. */
const isSpace = (code: number): boolean => code === 32 || (code >= 9 && code <= 13) || code === 0xa0 || code === 0xfeff;

/**
 * Whether a body starts as a feed. Hosts often put a stylesheet line before the root, for showing the feed in a browser.
 * This walks past those and comments one at a time, because a regular expression over repeated comments takes
 * exponential time, and a hostile page could hang the server with a few dozen of them.
 */
function isFeed(body: string): boolean {
  let at = 0;
  for (;;) {
    while (at < body.length && isSpace(body.charCodeAt(at))) at += 1;
    const closes = body.startsWith('<?', at) ? '>' : body.startsWith('<!--', at) ? '-->' : null;
    if (!closes) return /^<(?:rss|feed|rdf:RDF)(?:\s|>)/i.test(body.slice(at, at + 16));
    const end = body.indexOf(closes, at + 2);
    if (end < 0) return false;
    at = end + closes.length;
  }
}

/** Whether a refresh would store this feed's items. It takes them all or none. */
const storable = (items: unknown[]): boolean => items.every(item => incomingItem.safeParse(item).success);

/** The same address over HTTPS. Nothing is ever fetched over plain HTTP, but a typed or advertised one deserves a try. */
function overHttps(url: URL): URL {
  if (url.protocol !== 'http:') return url;
  const upgraded = new URL(url.href);
  upgraded.protocol = 'https:';
  return upgraded;
}

/** A page up to its head, which is where it names its feeds, without its comments and scripts. */
function pageHead(body: string): string {
  const start = body.slice(0, MOST_PAGE_CHARS);
  const end = start.search(/<\/head/i);
  return withoutScripts(withoutComments(end < 0 ? start : start.slice(0, end)));
}

/** The feeds a page advertises, by address, with their labels. Only public HTTPS addresses, and never a comment feed. */
function advertisedFeeds(head: string, base: string, label: string): Map<string, string> {
  const feeds = new Map<string, string>();
  let links = 0;
  for (const tag of tagsNamed(head, 'link', 4096)) {
    if (++links > MOST_PAGE_LINKS) break;
    const attrs = attributes(tag);
    const type = (attrs.type ?? '').split(';')[0]!.trim().toLowerCase();
    const rel = attrs.rel?.toLowerCase().split(/\s+/).filter(Boolean);
    // A stylesheet or an icon can name an XML type too. A link that says what it is has to say it's an alternate.
    const alternate = rel ? (rel.includes('alternate') || rel.includes('feed')) && !rel.includes('stylesheet') : undefined;
    if (alternate === false || !(FEED_TYPES.has(type) || (alternate && XML_TYPES.has(type)))) continue;
    if (!attrs.href || /comments?/i.test(attrs.title ?? '')) continue;
    try {
      const address = parseFeedUrl(overHttps(new URL(attrs.href.replaceAll('&amp;', '&'), base)).href).href;
      if (!/\/comments\//i.test(address)) feeds.set(address, plainText(attrs.title, 200) || label);
    } catch { /* Only public HTTPS feed links may be proposed. */ }
    if (feeds.size >= 10) break;
  }
  return feeds;
}

/** The common feed addresses for a page: in its section first, such as /blog/, then at its root. */
export function commonFeedAddresses(page: URL): string[] {
  const first = page.pathname.split('/').filter(Boolean)[0];
  // A file at the root, such as /about.html, isn't a section.
  const section = first && !(first.includes('.') && page.pathname === `/${first}`) ? `/${first}/` : undefined;
  const addresses = [...(section ? [section] : []), '/'].flatMap(folder => COMMON_FEED_PATHS.map(path => new URL(folder + path, page.origin).href));
  return [...new Set(addresses)];
}

interface KnownSite { site: string; name: string; feed?: string; choices?: { label: string; input: string }[] }
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;
const MEDIUM_PATHS = new Set(['about', 'browse', 'business', 'creators', 'feed', 'followers', 'following', 'gift', 'help', 'jobs-at-medium', 'lists', 'login', 'm', 'mastodon', 'me', 'membership', 'new-story', 'notifications', 'p', 'partner-program', 'plans', 'policy', 'privacy', 'search', 'settings', 'signin', 'sitemap', 'stats', 'tag', 'terms', 'topic', 'topics', 'verified-authors']);
const MEDIUM_HOSTS = new Set(['api', 'cdn', 'cdn-images-1', 'cdn-static-1', 'email', 'help', 'link', 'miro', 'policy', 'status']);
const GITHUB_PATHS = new Set(['about', 'account', 'apps', 'codespaces', 'collections', 'contact', 'copilot', 'customer-stories', 'dashboard', 'enterprise', 'events', 'explore', 'features', 'home', 'issues', 'join', 'login', 'logout', 'marketplace', 'mobile', 'new', 'notifications', 'organizations', 'orgs', 'pricing', 'pulls', 'readme', 'resources', 'search', 'security', 'settings', 'signup', 'site', 'solutions', 'sponsors', 'stars', 'team', 'topics', 'trending', 'watching']);
const TUMBLR_HOSTS = new Set(['api', 'assets', 'embed', 'help', 'href', 'media', 'platform', 'secure', 'static']);

/**
 * A site whose feed address follows from the address of a page, with no request. These work when the page itself is
 * blocked, and only an exact host matches. An address that is already the feed is read as it is.
 */
export function knownSite(url: URL): KnownSite | undefined {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const [first, second, third] = parts;
  if (host === 'medium.com') {
    if (!first) return undefined;
    // Medium's own documented feeds: https://help.medium.com/hc/en-us/articles/214874118
    if (/^@[A-Za-z0-9_.-]{1,100}$/.test(first)) return { site: 'Medium', name: `Medium · ${first}`, feed: `https://medium.com/feed/${first}` };
    if (first === 'tag' && second && /^[a-z0-9-]{1,100}$/i.test(second)) return { site: 'Medium', name: `Medium · ${second}`, feed: `https://medium.com/feed/tag/${second}` };
    if (/^[a-z0-9-]{1,100}$/i.test(first) && !MEDIUM_PATHS.has(first.toLowerCase())) return { site: 'Medium', name: `Medium · ${first}`, feed: `https://medium.com/feed/${first}` };
    return undefined;
  }
  const medium = /^([a-z0-9-]+)\.medium\.com$/.exec(host)?.[1];
  if (medium && LABEL.test(medium) && !MEDIUM_HOSTS.has(medium)) return first === 'feed' ? undefined : { site: 'Medium', name: `Medium · ${medium}`, feed: `https://${medium}.medium.com/feed` };
  if (host === 'github.com') {
    // Not in GitHub's documentation, but long served, and used by other readers.
    if (!first || GITHUB_PATHS.has(first.toLowerCase()) || !/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(first) || parts.at(-1)!.endsWith('.atom')) return undefined;
    if (!second) return { site: 'GitHub', name: `GitHub · ${first}`, feed: `https://github.com/${first}.atom` };
    const repo = second.replace(/\.git$/i, '');
    if (!/^[a-z0-9._-]{1,100}$/i.test(repo) || /^\.+$/.test(repo)) return undefined;
    const feed = (kind: string) => `https://github.com/${first}/${repo}/${kind}.atom`;
    const name = `${first}/${repo}`;
    if (third === 'releases' || third === 'commits' || third === 'tags') return { site: 'GitHub', name: `${name} ${third}`, feed: feed(third) };
    return { site: 'GitHub', name, choices: ['releases', 'commits', 'tags'].map(kind => ({ label: `${name} ${kind}`, input: feed(kind) })) };
  }
  const tumblr = /^([a-z0-9-]+)\.tumblr\.com$/.exec(host)?.[1];
  if (tumblr && LABEL.test(tumblr) && !TUMBLR_HOSTS.has(tumblr)) return first === 'rss' ? undefined : { site: 'Tumblr', name: `Tumblr · ${tumblr}`, feed: `https://${tumblr}.tumblr.com/rss` };
  // Blogger's documented feed: https://support.google.com/blogger/answer/97933
  const blogger = /^([a-z0-9-]+)\.blogspot\.com$/.exec(host)?.[1];
  if (blogger && LABEL.test(blogger)) return first === 'feeds' ? undefined : { site: 'Blogger', name: `Blogger · ${blogger}`, feed: `https://${blogger}.blogspot.com/feeds/posts/default` };
  return undefined;
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Resolve a human-sized request into validated connector input, without adding or refreshing a source. */
export async function planConnection(input: ConnectionPlanInput, options: PlanOptions = {}): Promise<ConnectionPlan> {
  const { input: text, kind } = inputSchema.parse(input);
  const requirements: ConnectionRequirement[] = [];
  let accessToken: string | undefined;
  const need = (message: string): ConnectionPlan => ({ status: 'needs_input', message, requirements });
  const ready = (connectorId: string, name: string, config: Record<string, unknown>, message: string): ConnectionPlan => ({ status: 'ready', source: { connectorId, name: name.slice(0, 200), config }, message, requirements });
  const requirement = (id: string, required: boolean) => {
    const youtube = id === 'youtube.apiKey';
    const result = { id: accessToken ? `${youtube ? 'youtube' : 'x'}.account` : id, label: accessToken ? `${youtube ? 'YouTube' : 'X'} account authorization` : youtube ? 'YouTube Data API key' : 'X API bearer token', required,
      configured: Boolean(accessToken || options.credential?.(id)), setupUrl: youtube ? 'https://console.cloud.google.com/apis/credentials' : 'https://console.x.com/' };
    requirements.push(result);
    return result;
  };
  let url: URL | undefined;
  try { url = new URL(text.includes('://') ? text : `https://${text}`); } catch { /* A provider handle is also accepted. */ }
  // Typed with http://, it's tried over HTTPS, and never fetched over plain HTTP.
  if (url) url = overHttps(url);
  // Threads has no feed, and is read only through Mastodon, so its addresses are never fetched. A handle there parses as an address with a username.
  const threadsHandle = /^@?([^\s@/]+)@threads\.net$/i.exec(text);
  if (threadsHandle || (url && THREADS_HOSTS.has(url.hostname.toLowerCase()))) {
    const name = threadsHandle?.[1] ?? /^\/@([^/]+)/.exec(url?.pathname ?? '')?.[1];
    const handle = name && remoteName(name) ? `@${name.toLowerCase()}@threads.net` : '@name@threads.net';
    return need(`Threads isn't collected directly. A Threads profile that shares to the fediverse can be followed from Mastodon as ${handle}, and then arrives with your other Mastodon follows.`);
  }
  const host = url?.hostname.toLowerCase().replace(/^www\./, '');
  if (url && (url.username || url.password || url.protocol !== 'https:')) return need('Use a public HTTPS address without a username or password.');
  let path = url?.pathname ?? '';
  try { path = decodeURIComponent(path); } catch { return need('That address contains invalid URL encoding.'); }

  // A podcast is a feed, wherever its address points. A host must never turn it into another connector, least of all a paid one.
  const feedOnly = kind === 'podcast';
  if (!feedOnly && (kind === 'x' || host === 'x.com' || host === 'twitter.com')) {
    const username = host === 'x.com' || host === 'twitter.com' ? path.split('/')[1] ?? '' : text.replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(username) || ['home', 'explore', 'settings', 'i'].includes(username)) return need('Give your agent an X profile URL or account handle.');
    accessToken = await options.accountToken?.('x');
    requirement('x.bearerToken', true);
    return ready('x', `@${username}`, { username, limit: 10 }, 'Follows this public account, up to 10 posts per refresh. X API credits are charged by X; this is not your personalized home feed.');
  }
  if (!feedOnly && (kind === 'bluesky' || host === 'bsky.app' || /^@?[a-z0-9.-]+\.bsky\.social$/i.test(text) || text.startsWith('did:'))) {
    const actor = host === 'bsky.app' ? path.split('/')[2] ?? '' : text.replace(/^@/, '');
    const config = blueskyConnector.configSchema.safeParse({ actor });
    if (!config.success) return need('Give your agent a Bluesky profile URL or full handle, such as name.bsky.social.');
    return ready('bluesky', `@${actor}`, config.data, 'Public Bluesky posts can be followed without a key or account login.');
  }
  if (!feedOnly && (kind === 'youtube' || ['youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host ?? '') || /^UC[A-Za-z0-9_-]{22}$/.test(text))) {
    accessToken = await options.accountToken?.('youtube');
    // A channel's own feed address names the channel, so it needs no request.
    const feed = path === '/feeds/videos.xml' ? url?.searchParams : undefined;
    const channelId = /^UC[A-Za-z0-9_-]{22}$/.test(text) ? text : path.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/)?.[1] ?? feed?.get('channel_id')?.match(/^UC[A-Za-z0-9_-]{22}$/)?.[0];
    if (channelId) {
      requirement('youtube.apiKey', false);
      return ready('youtube', `YouTube · ${channelId}`, { channelId }, 'Public channel uploads through your connected account or API key, with public RSS as a fallback.');
    }
    const playlistId = url?.searchParams.get('list') ?? feed?.get('playlist_id');
    if (playlistId && /^[A-Za-z0-9_-]{10,100}$/.test(playlistId)) {
      requirement('youtube.apiKey', true);
      return ready('youtube', 'YouTube playlist', { playlistId }, 'Public playlist videos through the YouTube Data API. This does not import your saved library or listening progress.');
    }
    // YouTube's API can't look up a /c/ address, and reading the channel's page instead is the automated access its terms bar.
    if (/^\/c\//i.test(path)) return need('YouTube has no way for the app to look up a /c/ address. Open the channel, and copy its @handle or channel address.');
    const username = path.match(/^\/user\/([A-Za-z0-9]{1,100})(?:\/|$)/)?.[1];
    const handle = text.startsWith('@') ? text : path.split('/')[1] ?? '';
    if (!username && !/^@[\p{L}\p{N}_.-]{2,30}$/u.test(handle)) return need('Give your agent a YouTube channel URL, @handle, or public playlist URL. Use the YouTube account card to authorize and import your personal subscriptions.');
    const key = requirement('youtube.apiKey', true);
    if (!key.configured) return need(`Connect your YouTube account or add a Data API key, then your agent can resolve this ${username ? 'address' : 'handle'} and follow its uploads.`);
    const lookup = new URL('https://www.googleapis.com/youtube/v3/channels');
    lookup.search = new URLSearchParams({ part: 'id,snippet', ...(username ? { forUsername: username } : { forHandle: handle }) }).toString();
    let response: Record<string, unknown>;
    try { response = record(await (options.apiFetcher ?? fetchApiJson)(lookup.href, { signal: AbortSignal.timeout(15000), ...(accessToken ? { bearerToken: accessToken, oauthProvider: 'youtube' as const } : { apiKey: options.credential?.('youtube.apiKey') }) })); }
    catch { return need('YouTube could not resolve this channel. Check that the key has YouTube Data API v3 enabled and available quota, then try again.'); }
    const channel = record(Array.isArray(response.items) ? response.items[0] : undefined);
    if (typeof channel.id !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channel.id)) return need(`No public YouTube channel matched that ${username ? 'address' : 'handle'}. Check the channel address.`);
    return ready('youtube', plainText(record(channel.snippet).title, 200) || username || handle, { channelId: channel.id }, 'Channel found. Its public uploads will be collected through the YouTube Data API.');
  }
  if (text.startsWith('@')) return need('Specify X, Bluesky, or YouTube, or paste the full profile URL so your agent can choose the right connection.');
  // Words such as "astronomy" or "space news" aren't an address, so nothing is fetched. Searching suits them better.
  if (!text.includes('://') && (/\s/.test(text) || !text.includes('.'))) return { ...need('That looks like words, not an address. Search the directory for a site, or paste its website or feed address.'), searchable: true };
  if (!url) return need('Give your agent a website, feed, channel, or profile URL.');
  try { url = parseFeedUrl(url.href); } catch { return need('Use a public HTTPS website or feed address.'); }
  const connectorId = kind === 'podcast' ? 'podcast' : 'rss';
  const typed = url;
  const fetcher = options.fetcher ?? fetchFeed;
  const maxBytes = connectorId === 'podcast' ? PODCAST_FEED_BYTES : WEBSITE_FEED_BYTES;
  // One deadline for the whole lookup. The feed has to arrive and then be read, and each has its own limit.
  const fetchOptions = { signal: AbortSignal.timeout(options.budgetMs ?? feedDeadlineMs(maxBytes) + 15_000), maxBytes };
  const tooLarge = () => need(`That is too large for the app to read. A ${connectorId === 'podcast' ? 'podcast' : 'website'} feed can be up to ${maxBytes / (1024 * 1024)} MB.`);
  const unreadable = () => need('The app cannot read that feed. Your agent can look up another official feed address.');
  const fallbackName = typed.hostname.replace(/^www\./, '');

  // Every request goes through here, one at a time, and the lookup stops when the budget is spent.
  let requests = 0;
  const read = async (address: string, page = false): Promise<{ response?: FeedResponse; failed?: 'too_large' | 'status' | 'error' } | undefined> => {
    if (requests >= MOST_PLAN_REQUESTS || fetchOptions.signal.aborted) return undefined;
    requests += 1;
    try {
      const response = await fetcher(address, page ? { ...fetchOptions, page: true } : fetchOptions);
      return response.status === 200 ? { response } : { failed: 'status' };
    } catch (error) { return { failed: error instanceof FeedTooLargeError ? 'too_large' : 'error' }; }
  };
  // Read and checked the way a refresh does it, so `ready` means a refresh can, and the name is the one the feed gives.
  type Checked = { status: 'ready'; url: string; name: string } | { status: 'missing' | 'too_large' | 'unreadable' | 'entities' };
  const checkFeed = async (address: string, already?: FeedResponse): Promise<Checked> => {
    let response = already;
    // A page read only to its head may have been a feed sent as HTML, so it's read again whole.
    if (!response || response.partial) {
      const got = await read(address);
      if (got?.failed === 'too_large') return { status: 'too_large' };
      response = got?.response;
    }
    if (!response || !isFeed(response.body)) return { status: 'missing' };
    if (/<!DOCTYPE\s+rss|<!ENTITY/i.test(response.body)) return { status: 'entities' };
    let feedUrl: string;
    try { feedUrl = parseFeedUrl(response.url).href; } catch { return { status: 'missing' }; }
    try {
      const feed = await readFeed({ body: response.body, url: response.url, audioLinks: connectorId === 'podcast' }, { signal: fetchOptions.signal, deadlineMs: options.readDeadlineMs, kind: 'check' });
      return storable(feed.items) ? { status: 'ready', url: feedUrl, name: feed.name } : { status: 'unreadable' };
    } catch { return { status: 'unreadable' }; }
  };
  const refused = (checked: Checked, otherwise: () => ConnectionPlan): ConnectionPlan => checked.status === 'too_large' ? tooLarge()
    : checked.status === 'unreadable' ? unreadable()
      : checked.status === 'entities' ? need('That feed contains unsupported document entities.') : otherwise();
  const found = (checked: Checked & { status: 'ready' }, name: string, message: string) => ready(connectorId, checked.name || name, { url: checked.url }, message);

  // A site whose feed follows from its address. Its page is often blocked, so it isn't read.
  const known = connectorId === 'rss' ? knownSite(typed) : undefined;
  if (known?.choices) return { ...need(`Choose what to follow from ${known.name} on ${known.site}.`), choices: known.choices.map(choice => ({ ...choice, kind: connectorId })) };
  if (known?.feed) {
    const checked = await checkFeed(known.feed);
    if (checked.status === 'ready') return found(checked, known.name, `Found and checked this ${known.site} feed. Your agent can add it and keep it fresh.`);
    return refused(checked, () => need(`That ${known.site} address has no feed the app can read. Check the address, or paste the feed's own address.`));
  }

  const first = await read(typed.href, true);
  // A feed over the limit is still the feed, and guessing elsewhere on the site won't find a smaller one.
  if (first?.failed === 'too_large') return tooLarge();
  // Common addresses are tried on the page that answered, after any redirect.
  let base = typed;
  let advertised: Checked | undefined;
  if (first?.response) {
    const response = first.response;
    try { base = parseFeedUrl(response.url); } catch { /* The address that was asked for stands. */ }
    if (isFeed(response.body)) {
      const checked = await checkFeed(typed.href, response);
      return checked.status === 'ready' ? found(checked, fallbackName, 'Feed found. Your agent can add it and keep it refreshed automatically.') : refused(checked, unreadable);
    }
    const head = pageHead(response.body);
    const title = plainText(firstTitle(head), 200) || fallbackName;
    const feeds = advertisedFeeds(head, response.url, title);
    if (feeds.size > 1) return { ...need('This website advertises several feeds. Choose the one you want to follow.'), choices: [...feeds].map(([address, label]) => ({ label, input: address, kind: connectorId })) };
    if (feeds.size === 1) {
      const [address, label] = [...feeds][0]!;
      advertised = await checkFeed(address);
      if (advertised.status === 'ready') return found(advertised, label, 'Found and checked the feed this website advertises. Your agent can add it without asking you to find an RSS address.');
    }
  }
  // A blocked page doesn't mean a blocked feed, so these are tried after a refusal too.
  for (const address of commonFeedAddresses(base)) {
    const got = await read(address);
    if (!got) break;
    if (!got.response || !isFeed(got.response.body)) continue;
    const checked = await checkFeed(address, got.response);
    if (checked.status === 'ready') return found(checked, fallbackName, 'Found and checked this website’s feed. Your agent can add it and keep it fresh.');
  }
  if (advertised && advertised.status !== 'missing') return refused(advertised, unreadable);
  if (first?.failed === 'status') return need('The publisher did not return a usable page. Your agent can look up another official feed address.');
  if (!first?.response) return need('This website could not be inspected. Your agent can retry or research another official feed address.');
  if (advertised) return need('The feed this website advertises did not answer. Your agent can look up another official feed address.');
  return need('This website does not advertise an RSS feed. Your agent can research a publisher feed or another supported connection.');
}

export type FoundFeedCheck = { status: 'ready'; name: string; url: string } | { status: 'refused'; message: string };

type RefusedFeed = { status: 'refused'; message: string };
const refuseFeed = (message: string): RefusedFeed => ({ status: 'refused', message });
const feedTooLarge = (kind: 'podcast' | 'website', bytes: number) =>
  refuseFeed(`That feed is too large for the app to read. A ${kind} feed can be up to ${bytes / (1024 * 1024)} MB.`);

/** Only read the supplied public feed. No page discovery, credentials, or publisher API calls. */
async function fetchFeedToCheck(address: string, fetcher: FeedFetcher, kind: 'podcast' | 'website', signal: AbortSignal) {
  let url: URL;
  try { url = parseFeedUrl(address); } catch { return refuseFeed('That is not a public HTTPS address.'); }
  const maxBytes = kind === 'podcast' ? PODCAST_FEED_BYTES : WEBSITE_FEED_BYTES;
  let response: FeedResponse;
  try { response = await fetcher(url.href, { signal, maxBytes }); }
  catch (error) { return error instanceof FeedTooLargeError ? feedTooLarge(kind, maxBytes) : refuseFeed('That feed did not answer. Try again later.'); }
  if (response.status !== 200) return refuseFeed('That feed did not answer. Try again later.');
  if (Buffer.byteLength(response.body) > maxBytes) return feedTooLarge(kind, maxBytes);
  if (!isFeed(response.body)) return refuseFeed('That address is not a feed.');
  return { status: 'ready' as const, url, response };
}

/** A directory result is accepted only when the connector's ordinary reader can read it. */
export async function checkFoundFeed(address: string, reader: (response: FeedResponse) => Connector, fetcher: FeedFetcher = fetchFeed, kind: 'podcast' | 'website' = 'podcast'): Promise<FoundFeedCheck> {
  const maxBytes = kind === 'podcast' ? PODCAST_FEED_BYTES : WEBSITE_FEED_BYTES;
  const signal = AbortSignal.timeout(feedDeadlineMs(maxBytes) + 15_000);
  const fetched = await fetchFeedToCheck(address, fetcher, kind, signal);
  if (fetched.status === 'refused') return fetched;
  const { url, response } = fetched;
  const source = { id: 'check', connectorId: 'check', name: 'check', config: { url: url.href }, cursor: null } as unknown as Source;
  let name: string | undefined;
  try {
    const batch = await reader(response).sync(source, { signal, credential: () => undefined });
    if (!storable(batch.items)) return refuseFeed('The app cannot read that feed.');
    ({ name } = batch);
  } catch (error) { return error instanceof FeedTooLargeError ? feedTooLarge(kind, maxBytes) : refuseFeed('The app cannot read that feed.'); }
  return { status: 'ready', name: name || url.hostname.replace(/^www\./, ''), url: response.url };
}

/** OPML's type="rss" is used for both websites and podcasts. Inspect the feed itself, once. */
export async function checkSubscriptionFeed(address: string, fetcher: FeedFetcher) {
  const signal = AbortSignal.timeout(feedDeadlineMs(PODCAST_FEED_BYTES) + 15_000);
  const fetched = await fetchFeedToCheck(address, fetcher, 'podcast', signal);
  if (fetched.status === 'refused') return fetched;
  const { response } = fetched;
  try {
    const url = parseFeedUrl(response.url);
    const feed = await readFeed({ body: response.body, url: url.href, audioLinks: true }, { kind: 'check', signal });
    if (!storable(feed.items)) return refuseFeed('The app cannot read that feed.');
    if (!feed.podcastFeed && !feed.items.length) return refuseFeed('There are no readable entries to identify this feed yet.');
    const connectorId: 'podcast' | 'rss' = feed.podcastFeed ? 'podcast' : 'rss';
    if (connectorId === 'rss' && Buffer.byteLength(response.body) > WEBSITE_FEED_BYTES) return feedTooLarge('website', WEBSITE_FEED_BYTES);
    return { status: 'ready' as const, connectorId, url: url.href, name: feed.name || url.hostname };
  } catch { return refuseFeed('The app cannot read that feed.'); }
}
