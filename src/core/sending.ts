import { z } from 'zod';

/** The most a day can attempt on one channel, so nothing can run away with someone's account. Every one still takes a click. */
export const DAILY_SEND_LIMIT = 100;
const POST_LIMITS = { graphemes: 300, bytes: 3000 };
export const MESSAGE_LIMITS = { graphemes: 1000, bytes: 10_000 };

export const SESSION_URL = 'https://bsky.social/xrpc/com.atproto.server.createSession';
export const CREATE_RECORD_URL = 'https://bsky.social/xrpc/com.atproto.repo.createRecord';
export const DELETE_RECORD_URL = 'https://bsky.social/xrpc/com.atproto.repo.deleteRecord';
export const MUTE_URL = 'https://bsky.social/xrpc/app.bsky.graph.muteActor';
export const UNMUTE_URL = 'https://bsky.social/xrpc/app.bsky.graph.unmuteActor';
export const SEND_MESSAGE_URL = 'https://bsky.social/xrpc/chat.bsky.convo.sendMessage';

export const blueskySession = z.object({ did: z.string().min(1).max(2048), accessJwt: z.string().min(1).max(8192), active: z.boolean().optional() });
export const blueskyCreated = z.object({ uri: z.string().regex(/^at:\/\/[^/]+\/[a-z.]+\/[A-Za-z0-9._:~-]+$/).max(8192) });

/** Bluesky's own limits, counted the way it counts them. */
export function textFits(text: string, { graphemes, bytes }: { graphemes: number; bytes: number }): boolean {
  return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length <= graphemes && Buffer.byteLength(text, 'utf8') <= bytes;
}

export const postFits = (text: string): boolean => textFits(text, POST_LIMITS);

/** Where a person can see a post. The handle and key come from what Bluesky returned, and it is only ever shown as text. */
export function postUrl(username: string, uri: string): string {
  return `https://bsky.app/profile/${encodeURIComponent(username)}/post/${encodeURIComponent(uri.split('/').at(-1)!)}`;
}
