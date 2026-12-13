import { z } from 'zod';
import { imageUrl } from '../connectors/images.js';
import { postDetails } from './posts.js';
import { podcastDetails } from './podcast-types.js';

const itemWebUrl = z.url().max(4096).refine(value => {
  // A check after a failed one still runs, so this one can't assume it's an address.
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password;
}, 'Item URLs must be HTTP(S) without credentials.');

/** What the core will store. A plan checks a feed against this too, because one item that fails it fails the whole feed. */
export const incomingItem = z.object({
  externalId: z.string().min(1).max(2048),
  url: itemWebUrl,
  commentsUrl: itemWebUrl.optional(),
  title: z.string().min(1).max(300), summary: z.string().max(1000).optional(),
  author: z.string().max(200).optional(), publishedAt: z.iso.datetime({ offset: true }).optional(),
  kind: z.enum(['article', 'video', 'post']),
  imageUrl: z.string().max(4096).refine(value => imageUrl(value) === value, 'Use a public HTTPS image URL.').optional(),
  post: postDetails.optional(),
  podcast: podcastDetails.optional(),
  ref: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/).optional(),
  // Whole text is extra: something that isn't text is left out, and never costs the item or its feed. The store cuts
  // it where the library stops keeping, so any length is taken here.
  text: z.string().optional().catch(undefined),
  textTruncated: z.boolean().optional().catch(undefined),
  textWhole: z.boolean().optional().catch(undefined),
}).strict();
