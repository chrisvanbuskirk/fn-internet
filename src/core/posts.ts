import { z } from 'zod';
import { imageUrl } from '../connectors/images.js';
import type { PostDetails, PostLink, PostPerson } from './types.js';

export type { PostDetails, PostLink, PostMedia, PostPerson } from './types.js';

export const MAX_POST_MEDIA = 20;
// Each part has its own limit, and this is what they can't add up to.
const MOST_STORED_CHARS = 60_000;
const web = z.url().max(4096).refine(value => {
  // A check after a failed one still runs, so this one can't assume it's an address.
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}, 'Use a plain web address.');
const image = z.string().max(4096).refine(value => imageUrl(value) === value, 'Use a public HTTPS image URL.');
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const link = z.strictObject({ start: z.number().int().min(0), end: z.number().int().min(1), href: web, kind: z.enum(['link', 'mention', 'tag']) });
const person = z.strictObject({ name: z.string().min(1).max(200), handle: z.string().min(1).max(300), avatar: image.optional() });
const media = z.strictObject({ kind: z.enum(['image', 'video', 'gif', 'audio']), preview: image.optional(), alt: z.string().max(2000).optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional() });
const inOrder = (rows: { text: string; links: z.infer<typeof link>[] }) => {
  let at = 0;
  for (const entry of rows.links) {
    if (entry.start < at || entry.end <= entry.start || entry.end > rows.text.length) return false;
    at = entry.end;
  }
  return true;
};

const quoted = z.strictObject({ author: person, text: z.string().max(3000), links: z.array(link).max(50), media: z.array(media).max(MAX_POST_MEDIA), url: web.optional(), at: z.iso.datetime({ offset: true }).optional(), warning: z.string().max(300).optional(), sensitive: z.boolean().optional() }).refine(inOrder, 'Links must be in order and inside the text.');

/**
 * What a social post is, beyond its words. It all comes from the provider, so every part of it is a stranger's: it's
 * text and addresses to show, never markup. Images only ever reach a window through `postImage`, by name.
 */
export const postDetails = z.strictObject({
  text: z.string().max(10_000),
  links: z.array(link).max(100),
  author: person.optional(),
  media: z.array(media).max(MAX_POST_MEDIA),
  card: z.strictObject({ url: web, title: z.string().min(1).max(300), description: z.string().max(600).optional(), site: z.string().max(200).optional(), image: image.optional() }).optional(),
  quote: quoted.optional(),
  quotesUrl: web.optional(),
  // Why a quoted post can't be shown, when its network said so: it was deleted, its account is private, or it was withheld.
  quoteUnavailable: z.enum(['deleted', 'private', 'withheld']).optional(),
  repostedBy: person.optional(),
  replyTo: z.strictObject({ handle: z.string().min(1).max(300), name: z.string().max(200).optional() }).optional(),
  counts: z.strictObject({ replies: count.optional(), reposts: count.optional(), likes: count.optional(), quotes: count.optional() }).optional(),
  warning: z.string().max(300).optional(),
  sensitive: z.boolean().optional(),
  postedAt: z.iso.datetime({ offset: true }).optional(),
}).refine(inOrder, 'Links must be in order and inside the text.').refine(post => JSON.stringify(post).length <= MOST_STORED_CHARS, 'This post is too large to keep whole.') satisfies z.ZodType<PostDetails>;

export const POST_IMAGE_SLOTS = [
  'avatar', 'reposter', 'card', 'quote-avatar',
  'media-0', 'media-1', 'media-2', 'media-3', 'media-4', 'media-5', 'media-6', 'media-7', 'media-8', 'media-9',
  'media-10', 'media-11', 'media-12', 'media-13', 'media-14', 'media-15', 'media-16', 'media-17', 'media-18', 'media-19',
  'quote-media-0', 'quote-media-1', 'quote-media-2', 'quote-media-3', 'quote-media-4', 'quote-media-5', 'quote-media-6', 'quote-media-7', 'quote-media-8', 'quote-media-9',
  'quote-media-10', 'quote-media-11', 'quote-media-12', 'quote-media-13', 'quote-media-14', 'quote-media-15', 'quote-media-16', 'quote-media-17', 'quote-media-18', 'quote-media-19',
] as const;
export type PostImageSlot = typeof POST_IMAGE_SLOTS[number];

/** Content image slots a person may explicitly attach to an agent question about an item. Never raw URLs or avatars. */
export const AGENT_IMAGE_SLOTS = [
  'image', 'card',
  'media-0', 'media-1', 'media-2', 'media-3', 'media-4', 'media-5', 'media-6', 'media-7', 'media-8', 'media-9',
  'media-10', 'media-11', 'media-12', 'media-13', 'media-14', 'media-15', 'media-16', 'media-17', 'media-18', 'media-19',
  'quote-media-0', 'quote-media-1', 'quote-media-2', 'quote-media-3', 'quote-media-4', 'quote-media-5', 'quote-media-6', 'quote-media-7', 'quote-media-8', 'quote-media-9',
  'quote-media-10', 'quote-media-11', 'quote-media-12', 'quote-media-13', 'quote-media-14', 'quote-media-15', 'quote-media-16', 'quote-media-17', 'quote-media-18', 'quote-media-19',
] as const;
export type AgentImageSlot = typeof AGENT_IMAGE_SLOTS[number];

/** The stored address behind a name. A client can only ask by name, so it can't choose what gets fetched. */
export function postImage(post: PostDetails, slot: PostImageSlot): string | undefined {
  if (slot === 'avatar') return post.author?.avatar;
  if (slot === 'reposter') return post.repostedBy?.avatar;
  if (slot === 'card') return post.card?.image;
  if (slot === 'quote-avatar') return post.quote?.author.avatar;
  const index = Number(slot.slice(slot.lastIndexOf('-') + 1));
  return slot.startsWith('quote-') ? post.quote?.media[index]?.preview : post.media[index]?.preview;
}

const clipped = (value: string, bytes: number) => {
  const body = Buffer.from(value, 'utf8');
  return body.length <= bytes ? value : body.subarray(0, bytes).toString('utf8').replace(/\uFFFD+$/, '');
};

/** Everything a person reads in a post, for mutes, topics, and search. Addresses aren't words. */
export function postWords(post: PostDetails): string {
  return [post.text, post.warning, post.card?.title, post.card?.description, post.quote?.text, post.quote?.warning, ...post.media.map(entry => entry.alt), ...(post.quote?.media.map(entry => entry.alt) ?? [])].filter(Boolean).join(' ');
}

/**
 * What a model gets of a post, all of it a stranger's words. Never an image address, which it has no use for.
 * Each part is held to a share of what one result can carry, so a long post can still be read.
 */
export function modelPost(post: PostDetails, full: boolean) {
  const named = ({ name, handle }: PostPerson) => ({ name, handle });
  const brief = {
    ...(post.repostedBy ? { repostedBy: named(post.repostedBy) } : {}),
    ...(post.replyTo ? { replyTo: post.replyTo } : {}),
    ...(post.counts ? { counts: post.counts } : {}),
  };
  if (!full) return brief;
  const text = clipped(post.text, 8000);
  return {
    ...brief,
    text,
    ...(text.length < post.text.length ? { clipped: true } : {}),
    ...(post.author ? { author: named(post.author) } : {}),
    ...(post.links.length ? { links: post.links.slice(0, 8).filter(entry => entry.href.length <= 300).map(({ href, kind }) => ({ href, kind })) } : {}),
    ...(post.media.length ? { media: post.media.map(({ kind, alt }) => ({ kind, ...(alt ? { alt: clipped(alt, 600) } : {}) })) } : {}),
    ...(post.card ? { card: { ...(post.card.url.length <= 300 ? { url: post.card.url } : {}), title: clipped(post.card.title, 600), ...(post.card.description ? { description: clipped(post.card.description, 900) } : {}) } } : {}),
    ...(post.quote ? { quote: { author: named(post.quote.author), text: clipped(post.quote.text, 1500), ...(post.quote.url && post.quote.url.length <= 300 ? { url: post.quote.url } : {}), ...(post.quote.warning ? { warning: post.quote.warning } : {}) } } : {}),
    ...(post.quotesUrl && post.quotesUrl.length <= 300 ? { quotesUrl: post.quotesUrl } : {}),
    ...(post.quoteUnavailable ? { quoteUnavailable: post.quoteUnavailable } : {}),
    ...(post.warning ? { warning: post.warning } : {}),
  };
}

/** The short form with some of the words, for the rare post whose full form still won't fit in a result. */
export function shortModelPost(post: PostDetails) {
  return { ...modelPost(post, false), text: clipped(post.text, 4000), clipped: true };
}

/** Links found in text, if some are bad or out of order, down to the ones that can be shown. */
export function usableLinks(text: string, links: PostLink[]): PostLink[] {
  const kept: PostLink[] = [];
  let at = 0;
  for (const entry of [...links].sort((a, b) => a.start - b.start)) {
    if (entry.start < at || entry.end <= entry.start || entry.end > text.length || !web.safeParse(entry.href).success) continue;
    kept.push(entry);
    at = entry.end;
  }
  return kept.slice(0, 100);
}
