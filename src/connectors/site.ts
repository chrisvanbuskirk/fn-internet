import { z } from 'zod';
import { SiteError } from '../core/site-browser.js';
import { articleLinks, pageStop, readArticle, RECIPES, siteScope, type ArticleRead, type SiteScope } from '../core/site-recipes.js';
import type { Connector, IncomingItem, SiteStop } from '../core/types.js';
import { parseFeedUrl } from './http.js';

/**
 * One section of a site a person reads with their own sign-in, such as a paper's sports page. It reads the section
 * page, then each article on it the library doesn't have, and turns what the browser read into items with their text.
 *
 * Like every connector it only fetches and normalizes. It has no browser of its own: the core hands it a reader that
 * is already held to this site and can only go to a page and read it. It decides nothing about where that reader may
 * go beyond asking for addresses the recipe chose, and the reader checks each one again.
 */

const configSchema = z.object({
  url: z.string().max(2_048).refine(value => {
    try {
      const url = parseFeedUrl(value);
      return !url.search && !url.port;
    } catch { return false; }
  }, 'Use the HTTPS address of a section page, without a query.').transform(value => parseFeedUrl(value).href),
}).strict();

/**
 * After this many in a row, the site isn't asked for more this run: pages that fail to load, pages that turn out to be
 * some other page than the one asked for, or paid pages that came back short.
 */
export const GIVE_UP_AFTER = 3;
/** Long enough for a full run of pages with their pauses. Each page still has its own, much shorter, deadline. */
const RUN_DEADLINE_MS = 15 * 60_000;

/** `scope` is only ever passed by the by-hand check, whose synthetic site is on this computer. */
export function createSiteConnector(options: { scope?: SiteScope; now?: () => number } = {}): Connector {
  const now = options.now ?? Date.now;
  return {
    id: 'site',
    name: 'Site you sign in to',
    description: 'Collect whole articles from a section of a site you read with your own sign-in, in the app\'s own browser.',
    configSchema,
    syncDeadlineMs: RUN_DEADLINE_MS,
    async sync(source, context) {
      const reader = context.site;
      if (!reader) throw new SiteError('not_here');
      const address = options.scope ? String(source.config.url) : configSchema.parse(source.config).url;
      const scope = options.scope ?? siteScope(reader.host);
      const section = await reader.read(address);
      const refused = pageStop(section);
      if (refused) throw new SiteError(refused);
      if (section.status !== 200) throw new SiteError('failed');
      const candidates = articleLinks(section.links, scope, address, RECIPES[reader.recipe] ?? RECIPES.general);
      const fresh = candidates.filter(link => !reader.seen(link.id));
      const chosen = fresh.slice(0, reader.limit);
      // A first collection keeps only what it opens now. The rest is passed over, as a website's back catalogue is.
      const passed = reader.first ? fresh.slice(reader.limit).map(link => link.id) : [];
      const items: IncomingItem[] = [];
      /** Keeps an article, and remembers the link that led to it when it lives at another address. */
      const keep = (read: Extract<ArticleRead, { kind: 'article' }>) => {
        if (read.movedFrom) {
          passed.push(read.movedFrom);
          // Another link, in this run or an earlier one, already led to the same article.
          if (reader.seen(read.item.externalId) || items.some(item => item.externalId === read.item.externalId)) return;
        }
        items.push(read.item);
      };
      // Paid pages that came back short, in a row. One or two are kept: a brief or a correction is a real article.
      // A third in a row means they're openings shown to someone signed out, so none of the run is kept or remembered.
      const short: Extract<ArticleRead, { kind: 'article' }>[] = [];
      let stopped: SiteStop | undefined;
      let incomplete = false, noText = 0, failing = 0, elsewhere = 0;
      for (const link of chosen) {
        if (context.signal.aborted) { incomplete = true; break; }
        let read: ArticleRead;
        try {
          read = readArticle(await reader.read(link.url), link, scope, now());
        } catch (error) {
          if (!(error instanceof SiteError)) throw error;
          if (error.code === 'sign_in_needed') { stopped = 'sign_in_needed'; break; }
          // The browser is gone, so nothing more can be read. What was read is kept.
          if (error.code === 'closed' || error.code === 'browser_busy') { incomplete = true; break; }
          // The site sent the browser off somewhere the guard refused. That says nothing about the link itself.
          read = error.code === 'left_site' || error.code === 'refused_address' ? { kind: 'elsewhere' } : { kind: 'failed' };
        }
        if (read.kind === 'stop') { stopped = read.stop; break; }
        if (read.kind === 'elsewhere') {
          // Not remembered: the article may be there once the sign-in is. Several in a row is a wall, whatever its address.
          elsewhere += 1;
          incomplete = true;
          if (elsewhere >= GIVE_UP_AFTER) { stopped = 'sent_elsewhere'; break; }
          continue;
        }
        if (read.kind === 'failed') {
          failing += 1;
          incomplete = true;
          if (failing >= GIVE_UP_AFTER) break;
          continue;
        }
        failing = 0;
        elsewhere = 0;
        if (read.kind === 'not_article') passed.push(link.id);
        else if (read.kind === 'no_text') { passed.push(link.id); noText += 1; }
        else if (read.short) {
          short.push(read);
          if (short.length >= GIVE_UP_AFTER) { stopped = 'teaser'; short.length = 0; break; }
        } else {
          for (const earlier of short.splice(0)) keep(earlier);
          keep(read);
        }
      }
      for (const earlier of short) keep(earlier);
      return {
        items, examined: candidates.length, passed,
        ...(stopped ? { stopped } : {}), ...(noText ? { noText } : {}), ...(incomplete ? { incomplete } : {}),
      };
    },
  };
}

export const siteConnector = createSiteConnector();
