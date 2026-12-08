import { z } from 'zod';
import { BlueskyChannel } from './channel-bluesky.js';
import { CHANNELS, type Channel, type ChannelActInput, type ChannelEntry, type ChannelHost, type ChannelId, type ChannelListInput, type ChannelPostOptions, type ChannelReadInput, type ChannelSent, type ChannelTarget } from './channel-types.js';
import { MastodonChannel } from './channel-mastodon.js';
import { XChannel } from './channel-x.js';
import { X_FULL_SCOPES } from './accounts.js';
import { DAILY_SEND_LIMIT } from './sending.js';

const allowedKey = (channel: ChannelId) => `channel.${channel}`;
const NO_TARGET: ReadonlySet<string> = new Set(['home', 'mentions', 'search', 'likes', 'bookmarks', 'lists']);
const REMEMBERED = 2000;

/** What a card can say about something this app has read, so a person sees what they are answering. `target` is the spelling that acts on exactly this thing. */
export interface SeenEntry { label: string; text?: string; target: string }

/**
 * The person's own accounts on each channel. Off until a person turns one on, and no tool can.
 * Sending anything goes through here, which is what holds the daily limit in one place.
 */
export class ChannelAccess {
  private readonly channels: Record<ChannelId, Channel>;
  private readonly mastodon: MastodonChannel;
  private readonly remembered = new Map<string, SeenEntry>();

  constructor(private readonly host: ChannelHost, private readonly today: () => string) {
    const allowed = (channel: ChannelId) => () => host.store.settingGet(allowedKey(channel)) === true;
    this.mastodon = new MastodonChannel(host, allowed('mastodon'));
    this.channels = { x: new XChannel(host, allowed('x')), bluesky: new BlueskyChannel(host, allowed('bluesky')), mastodon: this.mastodon };
  }

  private attemptsKey(channel: ChannelId): string {
    return `${allowedKey(channel)}.attempts.${this.today()}`;
  }

  private attempted(channel: ChannelId): number {
    return Number(this.host.store.settingGet(this.attemptsKey(channel)) ?? 0);
  }

  status() {
    const x = this.host.accounts.statuses().items.find(item => item.provider === 'x');
    const identity = this.host.accounts.accountIdentity('x');
    const granted = this.host.accounts.grantedScopes('x');
    const bluesky = this.host.store.blueskyIdentity();
    const budget = identity ? this.host.store.xBudget(identity.id, this.host.now()) : null;
    const mastodon = this.mastodon.account();
    return {
      x: {
        allowed: this.host.store.settingGet(allowedKey('x')) === true, connected: Boolean(x?.connected), ...(x?.connected && x.account?.username ? { username: x.account.username } : {}),
        fullAccess: X_FULL_SCOPES.every(scope => scope === 'offline.access' || granted.includes(scope)),
        allowance: budget ? { limitCents: budget.limitCents, usedOrReservedCents: budget.usedOrReservedCents } : null,
        attemptedToday: this.attempted('x'), dailyLimit: DAILY_SEND_LIMIT,
      },
      bluesky: {
        allowed: this.host.store.settingGet(allowedKey('bluesky')) === true, appPassword: this.host.credentials.status('bluesky.appPassword').configured,
        connected: Boolean(bluesky), ...(bluesky ? { username: bluesky.username } : {}),
        attemptedToday: this.attempted('bluesky'), dailyLimit: DAILY_SEND_LIMIT,
      },
      mastodon: {
        allowed: this.host.store.settingGet(allowedKey('mastodon')) === true, accessToken: this.host.credentials.status('mastodon.accessToken').configured,
        connected: Boolean(mastodon), ...(mastodon ? { username: mastodon.username, instance: mastodon.instance } : {}),
        attemptedToday: this.attempted('mastodon'), dailyLimit: DAILY_SEND_LIMIT,
      },
    };
  }

  set(input: unknown) {
    const change = z.object({ x: z.boolean().optional(), bluesky: z.boolean().optional(), mastodon: z.boolean().optional() }).strict().parse(input);
    for (const channel of CHANNELS) {
      const value = change[channel];
      if (value !== undefined) this.host.store.settingSet(allowedKey(channel), value);
    }
    return this.status();
  }

  /** Checks the saved token against a server. Only a person can do this, and it does not turn the channel on. */
  async connectMastodon(instance: string) {
    await this.mastodon.connect(instance);
    return this.status();
  }

  /** Who is connected, and on which server. Collecting needs this, and doesn't need the channel turned on. */
  mastodonAccount() {
    return this.mastodon.account();
  }

  forgetMastodon(): void {
    this.mastodon.forget();
  }

  /** The handle a card says it acts as. */
  username(channel: ChannelId): string {
    return this.status()[channel].username ?? channel;
  }

  /** Why nothing can go out on this channel right now. */
  refusal(channel: ChannelId): string | null {
    return this.channels[channel].refusal();
  }

  private sendRefusal(channel: ChannelId): string | null {
    return this.refusal(channel) ?? (this.attempted(channel) >= DAILY_SEND_LIMIT ? `Today's limit of ${DAILY_SEND_LIMIT} on this channel is used up.` : null);
  }

  readRefusal(channel: ChannelId, input: ChannelReadInput): string | null {
    const route = this.channels[channel];
    if (!route.reads.has(input.read)) return `${channel} has no ${input.read} to read here.`;
    if (input.target !== undefined && NO_TARGET.has(input.read)) return `That only reads the person's own ${input.read}, so it takes no target. Use person for someone else's posts.`;
    if (input.query !== undefined && input.read !== 'search') return 'Only a search takes a query.';
    return route.refusal() ?? route.readRefusal(input);
  }

  postRefusal(channel: ChannelId, text: string, options: ChannelPostOptions): string | null {
    return this.sendRefusal(channel) ?? this.channels[channel].postRefusal(text, options);
  }

  listRefusal(channel: ChannelId, input: ChannelListInput): string | null {
    const { action, name, list, person } = input;
    if (action === 'create' ? !name || list !== undefined || person !== undefined : !list || name !== undefined) return 'Creating a list needs only a name. Anything else needs the list.';
    if (['add', 'remove'].includes(action) ? !person : person !== undefined) return 'Adding or removing needs a person, and nothing else takes one.';
    return this.sendRefusal(channel) ?? this.channels[channel].listRefusal(input);
  }

  actRefusal(channel: ChannelId, input: ChannelActInput): string | null {
    const route = this.channels[channel];
    if (!route.actions.has(input.action)) return route.unsupportedAction?.(input.action) ?? `${channel} has no ${input.action} here.`;
    return this.sendRefusal(channel) ?? route.actRefusal(input);
  }

  /**
   * Why following everyone in a list can't go now. Only Bluesky and Mastodon, because X removed following from
   * self-serve tiers. Today's limit has to have room for all of them, so a card never stops half way for want of it,
   * and each person has to be someone a single follow could reach.
   */
  followManyRefusal(channel: ChannelId, targets: readonly string[]): string | null {
    if (channel === 'x') return 'X does not allow following on self-serve plans, so following many at once is only on Bluesky and Mastodon.';
    const refusal = this.refusal(channel);
    if (refusal) return refusal;
    const left = DAILY_SEND_LIMIT - this.attempted(channel);
    if (targets.length > left) return `Today's limit leaves ${Math.max(0, left)} on this channel, fewer than the ${targets.length} people here.`;
    for (const target of targets) {
      const why = this.actRefusal(channel, { action: 'follow', target });
      if (why) return `${target}: ${why}`;
    }
    return null;
  }

  /** Follows each in turn, the way a single follow does, and says who was followed and who wasn't. Each counts toward today's limit. */
  async followMany(channel: ChannelId, targets: readonly string[]): Promise<{ followed: string[]; failed: { target: string; error: string }[] }> {
    const refusal = this.followManyRefusal(channel, targets);
    if (refusal) throw new Error(refusal);
    const followed: string[] = [];
    const failed: { target: string; error: string }[] = [];
    for (const target of targets) {
      try { await this.act(channel, { action: 'follow', target }); followed.push(target); }
      catch (error) { failed.push({ target, error: error instanceof Error ? error.message.slice(0, 200) : 'It did not go through.' }); }
    }
    return { followed, failed };
  }

  messageRefusal(channel: ChannelId, to: string, text: string): string | null {
    return this.sendRefusal(channel) ?? this.channels[channel].messageRefusal(to, text);
  }

  postCost(channel: ChannelId, text: string, options: ChannelPostOptions): string[] { return this.channels[channel].postCost(text, options); }
  listCost(channel: ChannelId, input: ChannelListInput): string[] { return this.channels[channel].listCost(input); }
  actCost(channel: ChannelId, input: ChannelActInput): string[] { return this.channels[channel].actCost(input); }
  messageCost(channel: ChannelId, to: string): string[] { return this.channels[channel].messageCost(to); }

  /** A post, person, or list read since this server started, going by how the channel would act on this target. */
  seen(channel: ChannelId, kind: ChannelTarget, target: string): SeenEntry | undefined {
    const spelling = this.spelling(channel, kind, target);
    return spelling === null ? undefined : this.remembered.get(`${channel}:${kind}:${spelling}`);
  }

  /** How a channel reads a target. One it can't read points at nothing. */
  private spelling(channel: ChannelId, kind: ChannelTarget, target: string): string | null {
    try { return this.channels[channel].identity(kind, target); }
    catch { return null; }
  }

  /** One spelling of what a target points at, so a handle and an ID that were read as one person compare equal. */
  identity(channel: ChannelId, kind: ChannelTarget, target: string): string {
    return this.spelling(channel, kind, this.seen(channel, kind, target)?.target ?? target) ?? target.trim();
  }

  private remember(channel: ChannelId, items: ChannelEntry[]): void {
    const keep = (kind: ChannelTarget, spelling: string, entry: SeenEntry) => {
      const read = this.spelling(channel, kind, spelling);
      if (read === null) return;
      const key = `${channel}:${kind}:${read}`;
      this.remembered.delete(key);
      this.remembered.set(key, entry);
    };
    for (const item of items) {
      // Not a post's address, which can be whatever its author's server says, and so point at some other post.
      if (item.kind === 'post') keep('post', item.id, { label: item.author.handle ? `@${item.author.handle}` : 'A post', text: item.text, target: item.id });
      else if (item.kind === 'list') keep('list', item.id, { label: item.name, target: item.id });
      else if (item.kind === 'person') {
        // An ID too short to be read as one would point at whoever has that handle, so this person goes by theirs.
        const hasId = this.spelling(channel, 'person', item.id)?.startsWith('@') === false;
        const entry = { label: `@${item.handle}`, target: hasId ? item.id : `@${item.handle}` };
        keep('person', `@${item.handle}`, entry);
        if (hasId) keep('person', item.id, entry);
      }
    }
    for (const key of this.remembered.keys()) {
      if (this.remembered.size <= REMEMBERED) break;
      this.remembered.delete(key);
    }
  }

  async read(channel: ChannelId, input: ChannelReadInput) {
    const refusal = this.readRefusal(channel, input);
    if (refusal) throw new Error(refusal);
    const page = await this.channels[channel].read(input);
    this.remember(channel, page.items);
    return page;
  }

  /** The count goes up first, and a failed attempt still counts, because it may have gone through. */
  private count(channel: ChannelId): void {
    if (!this.host.store.settingCount(this.attemptsKey(channel), DAILY_SEND_LIMIT)) throw new Error(`Today's limit of ${DAILY_SEND_LIMIT} on this channel is used up.`);
  }

  async post(channel: ChannelId, text: string, options: ChannelPostOptions): Promise<ChannelSent> {
    const refusal = this.postRefusal(channel, text, options);
    if (refusal) throw new Error(refusal);
    this.count(channel);
    return this.channels[channel].post(text, options);
  }

  async list(channel: ChannelId, input: ChannelListInput): Promise<ChannelSent> {
    const refusal = this.listRefusal(channel, input);
    if (refusal) throw new Error(refusal);
    this.count(channel);
    return this.channels[channel].list(input);
  }

  async act(channel: ChannelId, input: ChannelActInput): Promise<ChannelSent> {
    const refusal = this.actRefusal(channel, input);
    if (refusal) throw new Error(refusal);
    this.count(channel);
    return this.channels[channel].act(input);
  }

  async message(channel: ChannelId, to: string, text: string): Promise<ChannelSent> {
    const refusal = this.messageRefusal(channel, to, text);
    if (refusal) throw new Error(refusal);
    this.count(channel);
    return this.channels[channel].message(to, text);
  }
}
