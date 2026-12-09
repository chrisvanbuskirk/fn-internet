import { createHash } from 'node:crypto';
import { z } from 'zod';
import { blueskyActor, blueskyDid } from '../connectors/bluesky.js';
import { blueskyProfile } from '../connectors/bluesky-graph.js';
import type { BlueskyProxy } from '../connectors/api-http.js';
import { literalText, POST_ACTIONS, sendFailed, validRows, type Channel, type ChannelAction, type ChannelActInput, type ChannelEntry, type ChannelHost, type ChannelPage, type ChannelRead, type ChannelListInput, type ChannelPostOptions, type ChannelReadInput, type ChannelSent, type ChannelTarget, type PostView } from './channel-types.js';
import { blueskyCreated, blueskySession, MESSAGE_LIMITS, postFits, postUrl, SESSION_URL, CREATE_RECORD_URL, DELETE_RECORD_URL, SEND_MESSAGE_URL, MUTE_URL, UNMUTE_URL, textFits } from './sending.js';

const XRPC = 'https://bsky.social/xrpc/';
// A session lasts longer than this, and signing in has its own low limit. Writes always sign in afresh.
const SESSION_REUSE_MS = 30 * 60_000;
const TEXT_CHARS = 600;
const AT_URI = /^at:\/\/[A-Za-z0-9._:%-]+\/[a-z0-9.]+\/[A-Za-z0-9._:~-]+$/;
const cursorShape = z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/).optional();
const strongRef = z.object({ uri: z.string().regex(AT_URI).max(8192), cid: z.string().min(1).max(200) });
const author = z.object({ did: blueskyDid, handle: z.string().max(253), displayName: z.string().max(2000).optional(), description: z.string().max(4000).optional() });
const postRecord = z.looseObject({ text: z.string().max(100_000).optional(), createdAt: z.string().max(64).optional(), reply: z.object({ root: strongRef, parent: strongRef }).optional() });
const postView = z.object({ uri: z.string().regex(AT_URI).max(8192), cid: z.string().min(1).max(200), author, record: postRecord, viewer: z.looseObject({ like: z.string().regex(AT_URI).max(8192).optional(), repost: z.string().regex(AT_URI).max(8192).optional() }).optional() });
const profileView = author.extend({ viewer: z.looseObject({ following: z.string().regex(AT_URI).max(8192).optional(), blocking: z.string().regex(AT_URI).max(8192).optional() }).optional() });
const feedShape = z.object({ feed: validRows(z.object({ post: postView })), cursor: cursorShape });
const postsShape = z.object({ posts: validRows(postView), cursor: cursorShape });
const notificationsShape = z.object({ notifications: validRows(z.object({ uri: z.string().regex(AT_URI).max(8192), reason: z.string().max(40), author, record: postRecord, indexedAt: z.string().max(64).optional() })), cursor: cursorShape });
const chatMessage = z.looseObject({ id: z.string().max(200).optional(), text: z.string().max(100_000).optional(), sender: z.object({ did: z.string().max(2048) }).optional(), sentAt: z.string().max(64).optional() });
const conversationsShape = z.object({ convos: validRows(z.looseObject({ id: z.string().max(200), members: z.array(z.object({ did: z.string().max(2048), handle: z.string().max(253).optional() })).max(20), lastMessage: chatMessage.nullish() })), cursor: cursorShape });
const messagesShape = z.object({ messages: validRows(chatMessage), cursor: cursorShape });
const conversationShape = z.object({ convo: z.object({ id: z.string().min(1).max(200) }) });

const listsShape = z.object({ lists: validRows(z.object({ uri: z.string().regex(AT_URI).max(8192), name: z.string().max(200), description: z.string().max(3000).optional() })), cursor: cursorShape });
const listItemsShape = z.object({ items: validRows(z.object({ uri: z.string().regex(AT_URI).max(8192), subject: z.object({ did: z.string().max(2048) }) })), cursor: cursorShape });

const COLLECTIONS = { like: 'app.bsky.feed.like', repost: 'app.bsky.feed.repost', follow: 'app.bsky.graph.follow', block: 'app.bsky.graph.block', post: 'app.bsky.feed.post', list: 'app.bsky.graph.list', listItem: 'app.bsky.graph.listitem' } as const;
const CURATED_LIST = 'app.bsky.graph.defs#curatelist';
const LIST_NAME_CHARS = 64;
// Enough to find one person on a very long list, and no more.
const LIST_PAGES = 5;

function decodeSegment(value: string): string | null {
  try { return decodeURIComponent(value); } catch { return null; }
}

/** A list's at:// address, or its address on bsky.app. */
export function blueskyListAddress(target: string): { actor: string; rkey: string } | null {
  const text = target.trim();
  const uri = /^at:\/\/([^/]+)\/app\.bsky\.graph\.list\/([A-Za-z0-9._:~-]+)$/.exec(text);
  const page = /^(?:https?:\/\/)?(?:www\.)?bsky\.app\/profile\/([^/?#]+)\/lists\/([A-Za-z0-9._:~-]+)(?:[?#].*)?$/i.exec(text);
  const [actor, rkey] = (uri ?? page)?.slice(1) ?? [];
  const decoded = actor ? decodeSegment(actor) : null;
  return decoded && rkey && blueskyActor.safeParse(decoded).success ? { actor: decoded, rkey } : null;
}

/** A post's at:// address, or its address on bsky.app. */
export function blueskyPostAddress(target: string): { actor: string; rkey: string } | null {
  const text = target.trim();
  const uri = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._:~-]+)$/.exec(text);
  const page = /^(?:https?:\/\/)?(?:www\.)?bsky\.app\/profile\/([^/?#]+)\/post\/([A-Za-z0-9._:~-]+)(?:[?#].*)?$/i.exec(text);
  const [actor, rkey] = (uri ?? page)?.slice(1) ?? [];
  const decoded = actor ? decodeSegment(actor) : null;
  return decoded && rkey && blueskyActor.safeParse(decoded).success ? { actor: decoded, rkey } : null;
}

/** A handle, a DID, or the address of a profile. */
export function blueskyPerson(target: string): string | null {
  const text = target.trim().replace(/^@/, '');
  const page = /^(?:https?:\/\/)?(?:www\.)?bsky\.app\/profile\/([^/?#]+)\/?$/i.exec(text)?.[1];
  const actor = page ? decodeSegment(page) : text;
  return actor && blueskyActor.safeParse(actor).success ? actor : null;
}

export class BlueskyChannel implements Channel {
  readonly id = 'bluesky';
  readonly reads: ReadonlySet<ChannelRead> = new Set(['home', 'mentions', 'search', 'person', 'post', 'profile', 'likes', 'following', 'followers', 'messages', 'lists', 'list']);
  readonly actions: ReadonlySet<ChannelAction> = new Set(['like', 'unlike', 'repost', 'unrepost', 'follow', 'unfollow', 'mute', 'unmute', 'block', 'unblock', 'delete']);
  private session: { did: string; accessJwt: string; until: number; password: string } | null = null;
  constructor(private readonly host: ChannelHost, private readonly allowed: () => boolean) {}

  refusal(): string | null {
    if (!this.allowed()) return 'Using Bluesky is off. The person can turn it on on its page in Connections.';
    if (!this.host.store.blueskyIdentity()) return 'No Bluesky profile is connected. The person can connect one in Connections.';
    return this.host.credentials.status('bluesky.appPassword').configured ? null : 'No Bluesky app password is saved. The person can add one on its page in Connections.';
  }

  identity(kind: ChannelTarget, target: string): string | null {
    const spelled = (actor: string) => actor.startsWith('did:') ? actor : actor.toLowerCase();
    if (kind === 'person') {
      const actor = blueskyPerson(target);
      return !actor ? null : actor.startsWith('did:') ? actor : `@${spelled(actor)}`;
    }
    const address = kind === 'post' ? blueskyPostAddress(target) : blueskyListAddress(target);
    return address ? `at://${spelled(address.actor)}/${kind === 'post' ? COLLECTIONS.post : COLLECTIONS.list}/${address.rkey}` : null;
  }

  readRefusal({ read, query, target }: ChannelReadInput): string | null {
    if (read === 'search' && !query) return 'A search needs a query.';
    if (read === 'post' && !(target && blueskyPostAddress(target))) return 'That needs the address of a post.';
    if (read === 'list' && !(target && blueskyListAddress(target))) return 'That needs the address of a list.';
    if (['person', 'profile'].includes(read) && !target) return 'That needs a handle.';
    if (read !== 'post' && read !== 'list' && target && !blueskyPerson(target)) return 'That is not a Bluesky handle.';
    return null;
  }

  postRefusal(text: string, { replyTo, quote, poll }: ChannelPostOptions): string | null {
    if (poll) return 'Bluesky has no polls.';
    if ((replyTo !== undefined && !blueskyPostAddress(replyTo)) || (quote !== undefined && !blueskyPostAddress(quote))) return 'That needs the address of a post.';
    return postFits(text) ? null : 'Bluesky posts are limited to 300 characters.';
  }

  listRefusal({ name, list, person }: ChannelListInput): string | null {
    if (name && name.length > LIST_NAME_CHARS) return `Bluesky limits list names to ${LIST_NAME_CHARS} characters.`;
    if (list !== undefined) {
      const address = blueskyListAddress(list);
      if (!address) return 'That needs the address of a list.';
      const me = this.host.store.blueskyIdentity();
      if (me && address.actor !== me.id && address.actor !== me.username) return 'Only your own lists can be changed.';
    }
    return person !== undefined && !blueskyPerson(person) ? 'That is not a Bluesky handle.' : null;
  }

  listCost(): string[] { return []; }

  actRefusal({ action, target }: ChannelActInput): string | null {
    if (POST_ACTIONS.has(action)) return blueskyPostAddress(target) ? null : 'That needs the address of a post.';
    return blueskyPerson(target) ? null : 'That is not a Bluesky handle.';
  }

  messageRefusal(to: string, text: string): string | null {
    if (!blueskyPerson(to)) return 'That is not a Bluesky handle.';
    return textFits(text, MESSAGE_LIMITS) ? null : 'Bluesky messages are limited to 1000 characters.';
  }

  postCost(): string[] { return ['Links and mentions stay plain text.']; }
  actCost(): string[] { return []; }
  messageCost(): string[] { return []; }

  /** Checks it is the connected account. No provider text reaches an error, and the password never leaves the sign-in. */
  private async signIn(fresh: boolean) {
    const refusal = this.refusal();
    if (refusal) throw new Error(refusal);
    const identity = this.host.store.blueskyIdentity()!;
    const password = createHash('sha256').update(this.host.credentials.get('bluesky.appPassword')!).digest('hex');
    if (!fresh && this.session && this.session.did === identity.id && this.session.password === password && this.session.until > this.host.now()) return { ...this.session, username: identity.username };
    this.session = null;
    let session: z.infer<typeof blueskySession>;
    try {
      session = blueskySession.parse(await this.host.write(SESSION_URL, { identifier: identity.username, password: this.host.credentials.get('bluesky.appPassword')! }, { signal: AbortSignal.timeout(15_000) }));
    } catch {
      throw new Error('Bluesky did not accept the sign-in, so nothing was sent. Check the app password on its page in Connections. Only accounts hosted by Bluesky work.');
    }
    if (session.did !== identity.id) throw new Error('That app password belongs to a different account, so nothing was sent.');
    if (session.active === false) throw new Error('That Bluesky account is not active, so nothing was sent.');
    this.session = { did: session.did, accessJwt: session.accessJwt, until: this.host.now() + SESSION_REUSE_MS, password };
    return { ...this.session, username: identity.username };
  }

  private async get(method: string, params: Record<string, string | string[] | undefined>, proxy: BlueskyProxy = 'appview'): Promise<unknown> {
    const { accessJwt } = await this.signIn(false);
    const url = new URL(`${XRPC}${method}`);
    for (const [key, value] of Object.entries(params)) for (const entry of [value ?? []].flat()) url.searchParams.append(key, entry);
    try { return await this.host.api(url.href, { bearerToken: accessJwt, oauthProvider: 'bluesky', proxy, signal: AbortSignal.timeout(15_000) }); }
    catch (error) { this.session = null; throw error; }
  }

  private postEntry(view: z.infer<typeof postView>): PostView {
    return { kind: 'post', id: view.uri, url: postUrl(view.author.handle, view.uri), author: { handle: view.author.handle, name: literalText(view.author.displayName, 200) }, text: literalText(view.record.text, TEXT_CHARS), ...(view.record.createdAt ? { at: view.record.createdAt } : {}), ...(view.record.reply ? { replyingTo: view.record.reply.parent.uri } : {}) };
  }

  private personEntry(view: z.infer<typeof author>): ChannelEntry {
    return { kind: 'person', id: view.did, handle: view.handle, name: literalText(view.displayName, 200), about: literalText(view.description, 400) };
  }

  private target(input: string | undefined): string {
    const actor = input ? blueskyPerson(input) : this.host.store.blueskyIdentity()!.id;
    if (!actor) throw new Error('That is not a Bluesky handle.');
    return actor;
  }

  private async resolvePost(target: string) {
    const address = blueskyPostAddress(target);
    if (!address) throw new Error('That needs the address of a post.');
    const did = address.actor.startsWith('did:') ? address.actor : (await blueskyProfile(address.actor, AbortSignal.timeout(15_000), this.host.api)).id;
    const { posts } = postsShape.parse(await this.get('app.bsky.feed.getPosts', { uris: [`at://${did}/app.bsky.feed.post/${address.rkey}`] }));
    if (!posts[0]) throw new Error('Could not find that post, so nothing was sent.');
    return posts[0];
  }

  private async listUri(target: string): Promise<string> {
    const address = blueskyListAddress(target);
    if (!address) throw new Error('That needs the address of a list.');
    const did = address.actor.startsWith('did:') ? address.actor : (await blueskyProfile(address.actor, AbortSignal.timeout(15_000), this.host.api)).id;
    return `at://${did}/${COLLECTIONS.list}/${address.rkey}`;
  }

  private async messages(target: string | undefined, limit: string, cursor: string | undefined): Promise<{ items: ChannelEntry[]; next: string | null }> {
    const paging = cursor ? { cursor } : {};
    if (target) {
      // Looking through existing ones, because asking for a conversation with someone can start one, and a read changes nothing.
      const { id } = await blueskyProfile(this.target(target), AbortSignal.timeout(15_000), this.host.api);
      const convo = conversationsShape.parse(await this.get('chat.bsky.convo.listConvos', { limit: '100' }, 'chat')).convos.find(entry => entry.members.some(member => member.did === id));
      if (!convo) return { items: [], next: null };
      const page = messagesShape.parse(await this.get('chat.bsky.convo.getMessages', { convoId: convo.id, limit, ...paging }, 'chat'));
      return { items: page.messages.map(entry => ({ kind: 'message', id: entry.id ?? '', conversation: convo.id, ...(entry.sender ? { from: entry.sender.did } : {}), text: literalText(entry.text, TEXT_CHARS), ...(entry.sentAt ? { at: entry.sentAt } : {}) })), next: page.cursor ?? null };
    }
    const page = conversationsShape.parse(await this.get('chat.bsky.convo.listConvos', { limit, ...paging }, 'chat'));
    return {
      items: page.convos.map(convo => {
        const from = convo.lastMessage?.sender?.did;
        return { kind: 'message', id: convo.lastMessage?.id ?? convo.id, conversation: convo.id, ...(from ? { from: convo.members.find(member => member.did === from)?.handle ?? from } : {}), text: literalText(convo.lastMessage?.text, TEXT_CHARS), ...(convo.lastMessage?.sentAt ? { at: convo.lastMessage.sentAt } : {}) };
      }),
      next: page.cursor ?? null,
    };
  }

  async read({ read, query, target, limit, cursor }: ChannelReadInput): Promise<ChannelPage> {
    const size = String(limit);
    const paging = cursor ? { cursor } : {};
    try {
      const me = this.host.store.blueskyIdentity();
      if (!me) throw new Error('No profile');
      let page: { items: ChannelEntry[]; next: string | null };
      if (read === 'home') { const result = feedShape.parse(await this.get('app.bsky.feed.getTimeline', { limit: size, ...paging })); page = { items: result.feed.map(entry => this.postEntry(entry.post)), next: result.cursor ?? null }; }
      else if (read === 'person') { const result = feedShape.parse(await this.get('app.bsky.feed.getAuthorFeed', { actor: this.target(target), limit: size, ...paging })); page = { items: result.feed.map(entry => this.postEntry(entry.post)), next: result.cursor ?? null }; }
      else if (read === 'likes') { const result = feedShape.parse(await this.get('app.bsky.feed.getActorLikes', { actor: me.id, limit: size, ...paging })); page = { items: result.feed.map(entry => this.postEntry(entry.post)), next: result.cursor ?? null }; }
      else if (read === 'search') { const result = postsShape.parse(await this.get('app.bsky.feed.searchPosts', { q: query!, limit: size, sort: 'latest', ...paging })); page = { items: result.posts.map(entry => this.postEntry(entry)), next: result.cursor ?? null }; }
      else if (read === 'post') page = { items: [this.postEntry(await this.resolvePost(target!))], next: null };
      else if (read === 'lists') { const result = listsShape.parse(await this.get('app.bsky.graph.getLists', { actor: me.id, limit: size, ...paging })); page = { items: result.lists.map((entry): ChannelEntry => ({ kind: 'list', id: entry.uri, name: literalText(entry.name, 200), about: literalText(entry.description, 400) })), next: result.cursor ?? null }; }
      else if (read === 'list') { const result = feedShape.parse(await this.get('app.bsky.feed.getListFeed', { list: await this.listUri(target!), limit: size, ...paging })); page = { items: result.feed.map(entry => this.postEntry(entry.post)), next: result.cursor ?? null }; }
      else if (read === 'profile') page = { items: [this.personEntry(profileView.parse(await this.get('app.bsky.actor.getProfile', { actor: this.target(target) })))], next: null };
      else if (read === 'mentions') {
        const result = notificationsShape.parse(await this.get('app.bsky.notification.listNotifications', { limit: size, reasons: ['mention', 'reply', 'quote'], ...paging }));
        page = { items: result.notifications.map((entry): PostView => ({ kind: 'post', id: entry.uri, url: postUrl(entry.author.handle, entry.uri), author: { handle: entry.author.handle, name: literalText(entry.author.displayName, 200) }, text: literalText(entry.record.text, TEXT_CHARS), ...(entry.indexedAt ? { at: entry.indexedAt } : {}) })), next: result.cursor ?? null };
      } else if (read === 'following' || read === 'followers') {
        const method = read === 'following' ? 'app.bsky.graph.getFollows' : 'app.bsky.graph.getFollowers';
        const raw = await this.get(method, { actor: this.target(target), limit: size, ...paging });
        const rows = z.object({ follows: z.array(author).max(100).optional(), followers: z.array(author).max(100).optional(), cursor: cursorShape }).parse(raw);
        page = { items: (rows.follows ?? rows.followers ?? []).map(entry => this.personEntry(entry)), next: rows.cursor ?? null };
      } else page = await this.messages(target, size, cursor);
      return { ...page, chargedMicros: 0 };
    } catch (error) {
      if (read === 'messages') throw new Error('Bluesky did not return those messages. The app password needs its direct message option turned on, and the person can make a new one in Bluesky\'s settings.');
      if (error instanceof Error && /app password|sign-in|not active|different account/.test(error.message)) throw error;
      throw new Error('Bluesky did not return that. A limit may have been reached.');
    }
  }

  private async createRecord(collection: string, record: Record<string, unknown>): Promise<{ uri: string; username: string }> {
    const session = await this.signIn(true);
    try {
      const created = blueskyCreated.parse(await this.host.write(CREATE_RECORD_URL, { repo: session.did, collection, record: { $type: collection, ...record, createdAt: new Date(this.host.now()).toISOString() } }, { signal: AbortSignal.timeout(15_000), bearerToken: session.accessJwt }));
      return { uri: created.uri, username: session.username };
    } catch (error) { throw sendFailed('Bluesky', error); }
  }

  /** Bluesky keeps a like, repost, or follow as a record in the person's own account, and only theirs can be removed. */
  private async deleteRecord(uri: string | undefined, collection: string, missing: string): Promise<ChannelSent> {
    if (!uri) throw new Error(missing);
    const session = await this.signIn(true);
    if (!uri.startsWith(`at://${session.did}/${collection}/`)) throw new Error('That does not belong to this account, so nothing was sent.');
    try {
      await this.host.write(DELETE_RECORD_URL, { repo: session.did, collection, rkey: uri.split('/').at(-1)! }, { signal: AbortSignal.timeout(15_000), bearerToken: session.accessJwt });
      return {};
    } catch (error) { throw sendFailed('Bluesky', error); }
  }

  async post(text: string, { replyTo, quote }: ChannelPostOptions): Promise<ChannelSent> {
    if (!postFits(text)) throw new Error('Bluesky posts are limited to 300 characters.');
    let reply: Record<string, unknown> = {};
    if (replyTo !== undefined) {
      let parent;
      try { parent = await this.resolvePost(replyTo); } catch { throw new Error('Could not find that post, so nothing was sent.'); }
      const self = { uri: parent.uri, cid: parent.cid };
      reply = { reply: { root: parent.record.reply?.root ?? self, parent: self } };
    }
    let embed: Record<string, unknown> = {};
    if (quote !== undefined) {
      let quoted;
      try { quoted = await this.resolvePost(quote); } catch { throw new Error('Could not find that post, so nothing was sent.'); }
      embed = { embed: { $type: 'app.bsky.embed.record', record: { uri: quoted.uri, cid: quoted.cid } } };
    }
    const { uri, username } = await this.createRecord(COLLECTIONS.post, { text, ...reply, ...embed });
    return { id: uri, url: postUrl(username, uri) };
  }

  async list({ action, name, list, person }: ChannelListInput): Promise<ChannelSent> {
    const refusal = this.refusal();
    if (refusal) throw new Error(refusal);
    if (action === 'create') {
      const { uri } = await this.createRecord(COLLECTIONS.list, { name: name!, purpose: CURATED_LIST });
      return { id: uri };
    }
    const me = this.host.store.blueskyIdentity()!;
    const uri = `at://${me.id}/${COLLECTIONS.list}/${blueskyListAddress(list!)!.rkey}`;
    if (action === 'delete') return this.deleteRecord(uri, COLLECTIONS.list, '');
    const did = await this.subjectDid(person!);
    if (action === 'add') { await this.createRecord(COLLECTIONS.listItem, { subject: did, list: uri }); return {}; }
    let cursor: string | undefined;
    for (let page = 0; page < LIST_PAGES; page++) {
      let result: z.infer<typeof listItemsShape>;
      try { result = listItemsShape.parse(await this.get('app.bsky.graph.getList', { list: uri, limit: '100', cursor })); }
      catch { throw new Error('Could not read that list, so nothing was sent.'); }
      const found = result.items.find(item => item.subject.did === did);
      if (found) return this.deleteRecord(found.uri, COLLECTIONS.listItem, '');
      cursor = result.cursor;
      if (!cursor) break;
    }
    throw new Error('They are not on that list, so nothing was sent.');
  }

  private async subjectDid(target: string): Promise<string> {
    let id: string;
    try { ({ id } = await blueskyProfile(this.target(target), AbortSignal.timeout(15_000), this.host.api)); }
    catch { throw new Error('Could not find that Bluesky profile, so nothing was sent.'); }
    if (id === this.host.store.blueskyIdentity()?.id) throw new Error('That is your own profile.');
    return id;
  }

  async act({ action, target }: ChannelActInput): Promise<ChannelSent> {
    const refusal = this.refusal();
    if (refusal) throw new Error(refusal);
    if (POST_ACTIONS.has(action)) {
      if (action === 'delete') {
        const address = blueskyPostAddress(target);
        const me = this.host.store.blueskyIdentity()!;
        if (!address || (address.actor !== me.id && address.actor !== me.username)) throw new Error('Only your own posts can be deleted, so nothing was sent.');
        return this.deleteRecord(`at://${me.id}/${COLLECTIONS.post}/${address.rkey}`, COLLECTIONS.post, '');
      }
      let view;
      try { view = await this.resolvePost(target); } catch { throw new Error('Could not find that post, so nothing was sent.'); }
      const subject = { uri: view.uri, cid: view.cid };
      if (action === 'like' || action === 'repost') { await this.createRecord(COLLECTIONS[action], { subject }); return {}; }
      if (action === 'unlike') return this.deleteRecord(view.viewer?.like, COLLECTIONS.like, 'You have not liked that post.');
      return this.deleteRecord(view.viewer?.repost, COLLECTIONS.repost, 'You have not reposted that post.');
    }
    const did = await this.subjectDid(target);
    if (action === 'follow' || action === 'block') { await this.createRecord(COLLECTIONS[action], { subject: did }); return {}; }
    if (action === 'mute' || action === 'unmute') {
      const session = await this.signIn(true);
      try { await this.host.write(action === 'mute' ? MUTE_URL : UNMUTE_URL, { actor: did }, { signal: AbortSignal.timeout(15_000), bearerToken: session.accessJwt, proxy: 'appview' }); return {}; }
      catch (error) { throw sendFailed('Bluesky', error); }
    }
    let viewer;
    try { viewer = profileView.parse(await this.get('app.bsky.actor.getProfile', { actor: did })).viewer; }
    catch { throw new Error('Could not read that profile, so nothing was sent.'); }
    return action === 'unfollow' ? this.deleteRecord(viewer?.following, COLLECTIONS.follow, 'You do not follow them.') : this.deleteRecord(viewer?.blocking, COLLECTIONS.block, 'You have not blocked them.');
  }

  async message(to: string, text: string): Promise<ChannelSent> {
    if (!textFits(text, MESSAGE_LIMITS)) throw new Error('Bluesky messages are limited to 1000 characters.');
    const did = await this.subjectDid(to);
    let convoId: string;
    try { ({ convo: { id: convoId } } = conversationShape.parse(await this.get('chat.bsky.convo.getConvoForMembers', { members: [did] }, 'chat'))); }
    catch { throw new Error('Could not open a conversation with them, so nothing was sent. They may not accept messages from you, or the app password may need its direct message option turned on.'); }
    const session = await this.signIn(true);
    try {
      await this.host.write(SEND_MESSAGE_URL, { convoId, message: { text } }, { signal: AbortSignal.timeout(15_000), bearerToken: session.accessJwt, proxy: 'chat' });
      return {};
    } catch (error) { throw sendFailed('Bluesky', error); }
  }
}
