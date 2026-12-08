import { z } from 'zod';
import { blueskyActor, blueskyDid } from './bluesky.js';
import { plainText } from './rss.js';
import { fetchApiJson, type ApiFetcher } from './api-http.js';
import { imageUrl } from './images.js';

const profile = z.object({ did:blueskyDid, handle:blueskyActor, displayName:z.string().max(2000).optional(), avatar:z.string().max(4096).optional() });
export interface PublicBlueskyIdentity { id:string; username:string; name:string; avatarUrl?:string }
const identity = (value:z.infer<typeof profile>):PublicBlueskyIdentity => {
  const avatarUrl=imageUrl(value.avatar);
  return {id:value.did,username:value.handle,name:plainText(value.displayName,200)||value.handle,...(avatarUrl?{avatarUrl}:{})};
};

/** Fixed, public AppView reads only. No browser session, app password, or token. */
export async function blueskyProfile(actor:string,signal:AbortSignal,api:ApiFetcher=fetchApiJson):Promise<PublicBlueskyIdentity> {
  const url=new URL('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile');
  url.searchParams.set('actor',blueskyActor.parse(actor));
  const result=identity(profile.parse(await api(url.href,{signal})));
  if(actor.startsWith('did:')&&result.id!==actor)throw new Error('Bluesky returned a different identity.');
  return result;
}

export async function blueskyFollows(accountId:string,cursor:string|undefined,signal:AbortSignal,api:ApiFetcher=fetchApiJson){
  const url=new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows');
  url.searchParams.set('actor',blueskyDid.parse(accountId));url.searchParams.set('limit','100');
  if(cursor)url.searchParams.set('cursor',cursor);
  const response=z.object({subject:profile,follows:z.array(profile).max(100),cursor:z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/).optional()}).parse(await api(url.href,{signal}));
  if(response.subject.did!==accountId)throw new Error('Bluesky returned a different follow-list owner.');
  return {people:response.follows.map(identity),nextCursor:response.cursor};
}

/** A starter pack's address, or a list's, on Bluesky. Only these two record kinds, by someone's DID. */
export const blueskyPackUri = z.string().max(512).regex(/^at:\/\/did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,256}\/app\.bsky\.graph\.starterpack\/[A-Za-z0-9._~:-]{1,100}$/);
const listUri = z.string().max(512).regex(/^at:\/\/did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,256}\/app\.bsky\.graph\.list\/[A-Za-z0-9._~:-]{1,100}$/);
const packRecord = z.object({ name: z.string().max(1000), description: z.string().max(10_000).optional() }).passthrough();
const packView = z.object({ uri: blueskyPackUri, record: packRecord, creator: profile, listItemCount: z.number().int().min(0).max(1_000_000).optional() }).passthrough();
/** A starter pack, someone's list of people to follow. Its name and description are the maker's words, so they're shortened plain text. */
export interface BlueskyStarterPack { uri: string; name: string; description: string; creator: string; members: number | null }
const pack = (value: z.infer<typeof packView>): BlueskyStarterPack => ({
  uri: value.uri, name: plainText(value.record.name, 120) || 'Starter pack', description: plainText(value.record.description, 300),
  creator: value.creator.handle, members: value.listItemCount ?? null,
});
/** The most people read from one pack. Bluesky's packs hold at most 150. */
export const MOST_PACK_MEMBERS = 150;

/** Starter packs whose name or description holds the words. Public, with no sign-in. Up to ten. */
export async function blueskyStarterPackSearch(query: string, signal: AbortSignal, api: ApiFetcher = fetchApiJson): Promise<BlueskyStarterPack[]> {
  const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.searchStarterPacks');
  url.searchParams.set('q', query); url.searchParams.set('limit', '10');
  const response = z.object({ starterPacks: z.array(z.unknown()).max(100) }).parse(await api(url.href, { signal }));
  return response.starterPacks.flatMap(row => { const parsed = packView.safeParse(row); return parsed.success ? [pack(parsed.data)] : []; }).slice(0, 10);
}

/** A starter pack and the people in it, at most 150, in two pages of its list at most. Public, with no sign-in. */
export async function blueskyStarterPack(uri: string, signal: AbortSignal, api: ApiFetcher = fetchApiJson): Promise<{ pack: BlueskyStarterPack; people: PublicBlueskyIdentity[] }> {
  const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getStarterPack');
  url.searchParams.set('starterPack', blueskyPackUri.parse(uri));
  const { starterPack } = z.object({ starterPack: packView.extend({ list: z.object({ uri: listUri }).passthrough().optional() }) }).parse(await api(url.href, { signal }));
  if (starterPack.uri !== uri) throw new Error('Bluesky returned a different starter pack.');
  const people: PublicBlueskyIdentity[] = [];
  let cursor: string | undefined;
  for (let page = 0; starterPack.list && page < 2 && people.length < MOST_PACK_MEMBERS; page++) {
    const list = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getList');
    list.searchParams.set('list', starterPack.list.uri); list.searchParams.set('limit', '100');
    if (cursor) list.searchParams.set('cursor', cursor);
    const response = z.object({ items: z.array(z.object({ subject: z.unknown() }).passthrough()).max(100), cursor: z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/).optional() }).parse(await api(list.href, { signal }));
    for (const item of response.items) { const parsed = profile.safeParse(item.subject); if (parsed.success && !people.some(person => person.id === parsed.data.did)) people.push(identity(parsed.data)); }
    cursor = response.cursor;
    if (!cursor) break;
  }
  return { pack: { ...pack(starterPack), members: starterPack.listItemCount ?? people.length }, people: people.slice(0, MOST_PACK_MEMBERS) };
}
