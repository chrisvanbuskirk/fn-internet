import { z } from 'zod';
import type { Connector, IncomingItem } from '../core/types.js';
import { fetchApiJson, type ApiFetcher } from './api-http.js';
import { imageUrl } from './images.js';

const username = z.string().trim().regex(/^[A-Za-z0-9_]{1,15}$/).transform(value => value.toLowerCase());
const configSchema = z.object({ username, limit: z.number().int().min(5).max(20).default(10) }).strict();
const id = /^[0-9]{1,19}$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

/** Bounded author posts, authorized by the account OAuth connection or an optional app token. */
export function createXConnector(fetcher: ApiFetcher = fetchApiJson): Connector {
  return {
    id: 'x', name: 'X', description: 'Posts from X accounts you choose or import from your follows. Connect your account or use a developer bearer token. X charges for API reads.',
    configSchema,
    credentials: [{ id: 'x.bearerToken', label: 'X bearer token', required: true,
      description: 'Optional alternative to OAuth above (you do not need both). Lets you follow individual public @handles by hand, but cannot import who you follow or use your shared X timeline.',
      setupUrl: 'https://console.x.com/' }],
    async sync(source, context) {
      const config = configSchema.parse(source.config);
      context.signal.throwIfAborted();
      const bearerToken = context.accessToken ?? context.credential('x.bearerToken');
      if (!bearerToken) throw new Error('Connect your X account or add a developer bearer token in Connections.');
      let userId = source.cursor?.username === config.username && typeof source.cursor.userId === 'string' && id.test(source.cursor.userId) ? source.cursor.userId : undefined;
      if (!userId) {
        const user = await fetcher(`https://api.x.com/2/users/by/username/${config.username}`, { signal: context.signal, bearerToken });
        if (!record(user) || !record(user.data) || typeof user.data.id !== 'string' || !id.test(user.data.id)) throw new Error('X returned an invalid account response.');
        userId = user.data.id;
      }
      context.signal.throwIfAborted();
      const url = new URL(`https://api.x.com/2/users/${userId}/tweets`);
      url.searchParams.set('max_results', String(config.limit));
      url.searchParams.set('tweet.fields', 'created_at,attachments');
      url.searchParams.set('expansions', 'attachments.media_keys');
      url.searchParams.set('media.fields', 'url,preview_image_url');
      url.searchParams.set('exclude', 'retweets,replies');
      const previousId = source.cursor?.username === config.username && source.cursor.userId === userId && typeof source.cursor.sinceId === 'string' && id.test(source.cursor.sinceId) ? source.cursor.sinceId : undefined;
      if (previousId) url.searchParams.set('since_id', previousId);
      const response = await fetcher(url.href, { signal: context.signal, bearerToken });
      context.signal.throwIfAborted();
      if (!record(response) || response.errors || (response.data !== undefined && !Array.isArray(response.data))) throw new Error('X returned an invalid posts response.');
      if (response.data === undefined && (!record(response.meta) || response.meta.result_count !== 0)) throw new Error('X returned an invalid posts response.');
      const items: IncomingItem[] = [];
      const media = record(response.includes) && Array.isArray(response.includes.media) ? response.includes.media : [];
      const seen = new Set<string>();
      let sinceId = previousId;
      const candidates = (Array.isArray(response.data) ? response.data : []).slice(0, config.limit);
      for (const entry of candidates) {
        if (!record(entry) || typeof entry.id !== 'string' || !id.test(entry.id) || typeof entry.text !== 'string' || seen.has(entry.id)) continue;
        const body = text(entry.text);
        if (!body) continue;
        seen.add(entry.id);
        const date = typeof entry.created_at === 'string' ? new Date(entry.created_at) : null;
        const keys = record(entry.attachments) && Array.isArray(entry.attachments.media_keys) ? entry.attachments.media_keys : [];
        const attachment = media.find(value => record(value) && keys.includes(value.media_key));
        const artwork = record(attachment) ? imageUrl(attachment.url) ?? imageUrl(attachment.preview_image_url) : undefined;
        items.push({ externalId: entry.id, kind: 'post', url: `https://x.com/${config.username}/status/${entry.id}`,
          title: body.slice(0, 300), summary: body.slice(0, 1000), author: `@${config.username}`,
          ...(artwork ? { imageUrl: artwork } : {}),
          ...(date && Number.isFinite(date.getTime()) ? { publishedAt: date.toISOString() } : {}) });
        if (!sinceId || BigInt(entry.id) > BigInt(sinceId)) sinceId = entry.id;
      }
      return { items, ...(candidates.length > items.length ? { examined: candidates.length } : {}), cursor: { username: config.username, userId, ...(sinceId ? { sinceId } : {}) } };
    },
  };
}

export const xConnector = createXConnector();
