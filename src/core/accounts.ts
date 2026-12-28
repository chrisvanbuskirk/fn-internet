import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { CredentialDamaged, CredentialStore, CredentialsUnavailable } from './credentials.js';
import type { KeyStore } from './keystore.js';
import { fetchApiJson, fetchOAuthToken, OAuthTokenError, type ApiFetcher, type TokenFetcher } from '../connectors/api-http.js';
import { imageUrl } from '../connectors/images.js';
import { plainText } from '../connectors/rss.js';

import type { AccountProvider, AccountStatus } from './types.js';
export type { AccountProvider } from './types.js';
type ProviderAccountStatus = Omit<AccountStatus, 'reconciliation'>;
export class AccountError extends Error {
  constructor(message: string, readonly reason?: string, options?: ErrorOptions) { super(message, options); }
}
export interface AccountManagerOptions { apiFetcher?: ApiFetcher; tokenFetcher?: TokenFetcher; now?: () => number; builtInApps?: BuiltInApps; credentials?: CredentialStore; keyStore?: KeyStore }
/**
 * A provider app built into fn internet, so signing in takes one click. Its client ID isn't a secret, and it has no secret
 * to keep. X bills reads to whoever owns the app, so `owners` says who may sign in with it, by stable account ID.
 */
export interface BuiltInApp { clientId: string; owners: readonly string[] | 'everyone' }
export type BuiltInApps = Partial<Record<AccountProvider, BuiltInApp>>;
/**
 * Optional built-in X Native App loaded from environment variables so no personal X client ID or user ID is hardcoded in
 * source. Set FN_INTERNET_X_CLIENT_ID and FN_INTERNET_X_OWNERS (comma-separated numeric X user IDs).
 */
export function builtInAppsFromEnv(env: NodeJS.ProcessEnv = process.env): BuiltInApps {
  const clientId = env.FN_INTERNET_X_CLIENT_ID?.trim();
  const owners = (env.FN_INTERNET_X_OWNERS ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(id => /^\d+$/.test(id));
  if (!clientId || !owners.length) return {};
  return { x: { clientId, owners } };
}
export const BUILT_IN_APPS: BuiltInApps = builtInAppsFromEnv();
export interface FollowPage {
  items: { remoteId: string; connectorId: AccountProvider; name: string; config: Record<string, unknown>; avatarUrl?: string }[];
  nextCursor: string | null;
  reportedTotal?: number;
}
const providers = ['x', 'youtube'] as const;
/** Everything the agent can use on X. It is only asked for when a person chooses that, and collecting posts never needs it. */
export const X_FULL_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'follows.read', 'follows.write', 'like.read', 'like.write', 'bookmark.read', 'bookmark.write', 'list.read', 'list.write', 'mute.write', 'block.write', 'dm.read', 'dm.write', 'offline.access'] as const;
const definitions = {
  x: { label: 'X', scopes: ['tweet.read', 'users.read', 'follows.read', 'offline.access'], setupUrl: 'https://console.x.com/', authorizationUrl: 'https://x.com/i/oauth2/authorize' },
  youtube: { label: 'YouTube', scopes: ['https://www.googleapis.com/auth/youtube.readonly'], setupUrl: 'https://console.cloud.google.com/apis/credentials', authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' },
} as const;
const privateString = z.string().trim().min(1).max(8192).regex(/^[\x21-\x7e]+$/);
const clientSchema = z.object({ clientId: privateString.min(8).max(1024), clientSecret: privateString.min(8).max(2048) }).strict();
const storedClient = z.object({ clientId: privateString.min(8).max(1024), clientSecret: privateString.min(8).max(2048).optional() }).strict();
const tokenSchema = z.object({ accessToken: privateString, refreshToken: privateString.optional(), expiresAt: z.number().finite(), scopes: z.array(z.string().max(256)).max(30) }).strict();
const identitySchema = z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(200), username: z.string().max(15).optional(), following: z.number().int().min(0).optional() }).strict();
const recordSchema = z.object({ client: storedClient, tokens: tokenSchema.optional(), account: identitySchema.optional() }).strict();
type PrivateRecord = z.infer<typeof recordSchema>;
type Tokens = z.infer<typeof tokenSchema>;
interface Pending { provider: AccountProvider; redirectUri: string; verifier: string; expires: number; client: PrivateRecord['client'] }
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function providerId(value: string): AccountProvider { return z.enum(providers).parse(value); }
function checkedRedirect(provider: AccountProvider, value: string): string {
  const url = new URL(value);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  const tailnet = url.protocol === 'https:' && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname);
  if ((!local && !tailnet) || url.username || url.password || url.search || url.hash || url.pathname !== `/api/v1/accounts/${provider}/callback`) throw new AccountError('Authorization requires the configured local or Tailscale callback URL.');
  return url.href;
}
function checkedTokens(value: unknown, provider: AccountProvider, now: number, previous?: Tokens): Tokens {
  const data = object(value);
  if (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' || typeof data.expires_in !== 'number' || !Number.isFinite(data.expires_in) || data.expires_in <= 0 || data.expires_in > 31_536_000) throw new AccountError('The provider returned invalid authorization data.');
  const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : previous?.scopes ?? [];
  if (!definitions[provider].scopes.filter(scope => scope !== 'offline.access').every(scope => scopes.includes(scope))) throw new AccountError('Required read-only permissions were not granted. Reconnect and allow the requested access.', 'insufficient_scope');
  try { return tokenSchema.parse({ accessToken: data.access_token, refreshToken: data.refresh_token ?? previous?.refreshToken, expiresAt: now + data.expires_in * 1000, scopes }); }
  catch { throw new AccountError('The provider returned invalid authorization data.'); }
}

/** Core-owned account authorization. Public results never contain client secrets or access/refresh tokens. */
export class AccountManager {
  private readonly store: CredentialStore;
  private readonly api: ApiFetcher;
  private readonly token: TokenFetcher;
  private readonly now: () => number;
  private readonly pending = new Map<string, Pending>();
  private readonly builtIn: BuiltInApps;
  constructor(dataDir: string, options: AccountManagerOptions = {}) {
    this.store = options.credentials ?? new CredentialStore(dataDir, options.keyStore ? { keyStore: options.keyStore } : {});
    this.api = options.apiFetcher ?? fetchApiJson;
    this.token = options.tokenFetcher ?? fetchOAuthToken;
    this.now = options.now ?? Date.now;
    this.builtIn = options.builtInApps ?? BUILT_IN_APPS;
  }
  private read(provider: AccountProvider): PrivateRecord | undefined {
    const value = this.store.accountRead(provider);
    if (value === undefined) return undefined;
    const parsed = recordSchema.safeParse(value);
    if (!parsed.success) throw new CredentialDamaged('The private account record is invalid. Reconfigure this connection.');
    return parsed.data;
  }
  /** For questions that can wait: while the record can't be read, for any reason, the caller carries on as if not connected. */
  private readIfAvailable(provider: AccountProvider): PrivateRecord | undefined {
    try { return this.read(provider); }
    catch { return undefined; }
  }
  /** For replacing the record: a damaged one can't be read, and has to be something a person can overwrite. */
  private readReplaceable(provider: AccountProvider): PrivateRecord | undefined {
    try { return this.read(provider); }
    catch (error) { if (error instanceof CredentialDamaged) return undefined; throw error; }
  }
  private status(provider: AccountProvider): ProviderAccountStatus {
    let record: PrivateRecord | undefined;
    try { record = this.read(provider); }
    catch (error) {
      if (!(error instanceof CredentialsUnavailable || error instanceof CredentialDamaged)) throw error;
      // Neither is "not connected": locked would invite signing in again over a saved account, and damaged needs setting up again.
      return { provider, label: definitions[provider].label, status: error instanceof CredentialDamaged ? 'damaged' : 'locked', clientConfigured: false, connected: false, builtInAvailable: Boolean(this.builtIn[provider]), builtInApp: false, scopes: [...definitions[provider].scopes], setupUrl: definitions[provider].setupUrl };
    }
    const connected = Boolean(record?.account && record.tokens && (record.tokens.refreshToken || record.tokens.expiresAt > this.now() + 60_000));
    const builtIn = this.builtIn[provider];
    const { following: _following, ...account } = record?.account ?? {};
    return { provider, label: definitions[provider].label, status: !record && !builtIn ? 'needs_configuration' : connected ? 'connected' : 'needs_authorization', clientConfigured: Boolean(record || builtIn), connected,
      builtInAvailable: Boolean(builtIn), builtInApp: this.usesBuiltIn(provider),
      ...(connected && record?.account ? { account: account as AccountStatus['account'] } : {}), scopes: [...definitions[provider].scopes], setupUrl: definitions[provider].setupUrl };
  }
  /** How many people the account said it follows when it signed in. It's only for stating a price. */
  followingCount(value: AccountProvider): number | undefined { return this.readIfAvailable(providerId(value))?.account?.following; }
  /** Whether signing in here goes through the app built into fn internet, rather than one someone set up. */
  usesBuiltIn(value: AccountProvider): boolean {
    const provider = providerId(value);
    const builtIn = this.builtIn[provider];
    if (!builtIn) return false;
    // A record that can't be read may be someone's own app, so this mustn't claim the built-in one.
    let client: PrivateRecord['client'] | undefined;
    try { client = this.read(provider)?.client; }
    catch (error) { if (error instanceof CredentialsUnavailable || error instanceof CredentialDamaged) return false; throw error; }
    return !client || (client.clientId === builtIn.clientId && !client.clientSecret);
  }
  /** Goes back to the built-in app. It can't use a sign-in from another app, so this signs out. */
  useBuiltIn(value: AccountProvider): ProviderAccountStatus {
    const provider = providerId(value);
    const builtIn = this.builtIn[provider];
    if (!builtIn) throw new AccountError(`fn internet has no ${definitions[provider].label} app of its own.`);
    this.store.accountWrite(provider, { client: { clientId: builtIn.clientId } });
    for (const [state, pending] of this.pending) if (pending.provider === provider) this.pending.delete(state);
    return this.status(provider);
  }
  statuses(): { items: ProviderAccountStatus[] } { return { items: providers.map(provider => this.status(provider)) }; }
  configure(value: AccountProvider, input: { clientId: string; clientSecret: string }): ProviderAccountStatus {
    const provider = providerId(value);
    const client = clientSchema.parse(input);
    const existing = this.readReplaceable(provider);
    if (!existing || existing.client.clientId !== client.clientId || existing.client.clientSecret !== client.clientSecret) {
      this.store.accountWrite(provider, { client });
      for (const [state, pending] of this.pending) if (pending.provider === provider) this.pending.delete(state);
    }
    return this.status(provider);
  }
  /** What the provider actually granted, which can be more than collecting needs. */
  grantedScopes(value: AccountProvider): readonly string[] {
    const provider = providerId(value);
    return this.status(provider).connected ? this.read(provider)?.tokens?.scopes ?? [] : [];
  }
  start(value: AccountProvider, redirectUri: string, access: 'read' | 'full' = 'read'): { authorizationUrl: string; state: string; expiresAt: string } {
    const provider = providerId(value);
    const redirect = checkedRedirect(provider, redirectUri);
    let record = this.readReplaceable(provider);
    const builtIn = this.builtIn[provider];
    if (!record && builtIn) {
      record = { client: { clientId: builtIn.clientId } };
      this.store.accountWrite(provider, record);
    }
    if (!record) throw new AccountError(`Configure the ${definitions[provider].label} OAuth client before authorizing.`);
    const now = this.now();
    for (const [key, pending] of this.pending) if (pending.expires <= now) this.pending.delete(key);
    if (this.pending.size >= 20) throw new AccountError('Too many pending authorizations. Try again in ten minutes.');
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const expires = now + 600_000;
    this.pending.set(state, { provider, redirectUri: redirect, verifier, expires, client: record.client });
    // Reconnecting keeps what was already allowed, because a person would not expect it to shrink.
    const full = provider === 'x' && (access === 'full' || X_FULL_SCOPES.every(scope => scope === 'offline.access' || this.grantedScopes(provider).includes(scope)));
    const scopes: readonly string[] = full ? X_FULL_SCOPES : definitions[provider].scopes;
    const url = new URL(definitions[provider].authorizationUrl);
    url.search = new URLSearchParams({ response_type: 'code', client_id: record.client.clientId, redirect_uri: redirect, scope: scopes.join(' '), state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
    if (provider === 'youtube') { url.searchParams.set('access_type', 'offline'); url.searchParams.set('prompt', 'consent'); }
    return { authorizationUrl: url.href, state, expiresAt: new Date(expires).toISOString() };
  }
  async callback(value: AccountProvider, input: { state: string; code?: string; error?: string }, redirectUri: string): Promise<ProviderAccountStatus> {
    const provider = providerId(value);
    const redirect = checkedRedirect(provider, redirectUri);
    const pending = this.pending.get(input.state);
    // Consume before doing any network work: codes, denials and failed exchanges cannot be replayed.
    this.pending.delete(input.state);
    if (!pending || pending.provider !== provider || pending.redirectUri !== redirect || pending.expires <= this.now()) throw new AccountError('Authorization expired or did not match this browser. Start again.');
    // Only after this is known to be a real sign-in, so a stray request can't make this library's key.
    await this.store.prepare();
    if (input.error) throw new AccountError('Authorization was not granted. You can connect again whenever you are ready.');
    if (!input.code || input.code.length > 8192 || /[\x00-\x20\x7f]/.test(input.code)) throw new AccountError('The provider did not return a valid authorization code.');
    return this.store.accountLock(provider, async () => {
      const current = this.read(provider);
      if (!current || current.client.clientId !== pending.client.clientId || current.client.clientSecret !== pending.client.clientSecret) throw new AccountError('The OAuth client changed. Start authorization again.');
      const signal = AbortSignal.timeout(30_000);
      const tokens = checkedTokens(await this.safeToken(provider, { ...current.client, grantType: 'authorization_code', code: input.code, codeVerifier: pending.verifier, redirectUri: redirect }, signal), provider, this.now());
      if (!tokens.refreshToken) throw new AccountError('The provider did not grant offline access. Reconnect and approve the requested permissions.');
      const account = await this.identity(provider, tokens.accessToken, signal);
      // Whoever owns the built-in app pays for what it reads, so a sign-in it isn't for is dropped here, before anything can use it.
      const app = this.builtIn[provider];
      if (app && this.usesBuiltIn(provider) && app.owners !== 'everyone' && !app.owners.includes(account.id)) throw new AccountError(`fn internet's own ${definitions[provider].label} app is only for its owner for now, because they pay for what it reads. Set up your own ${definitions[provider].label} app instead.`);
      const latest = this.read(provider);
      if (!latest || latest.client.clientId !== current.client.clientId || latest.client.clientSecret !== current.client.clientSecret) throw new AccountError('The OAuth client changed. Start authorization again.');
      this.store.accountWrite(provider, { client: latest.client, tokens, account });
      return this.status(provider);
    });
  }
  private async safeToken(...args: Parameters<TokenFetcher>): Promise<unknown> {
    try { return await this.token(...args); }
    catch (error) { if (error instanceof OAuthTokenError) throw new AccountError(error.message, error.reason); throw new AccountError('Could not obtain account authorization. Check the OAuth client configuration and try again.', undefined, { cause: error }); }
  }
  private async readApi(url: URL, provider: AccountProvider, accessToken: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    try { return object(await this.api(url.href, { signal, bearerToken: accessToken, oauthProvider: provider })); }
    catch (error) {
      // The status is the provider's only word that passes through. A 402 from X means its credit has run out.
      const code = error instanceof Error ? /HTTP (\d{3})/.exec(error.message)?.[1] : undefined;
      const label = definitions[provider].label;
      throw new AccountError(code
        ? `Could not read ${label}: it answered with HTTP ${code}${provider === 'x' && code === '402' ? ', which means the developer account has no credit left' : ''}.`
        : `Could not read ${label}. Check the account authorization and provider API access${provider === 'x' ? ' or API credit balance' : ''}.`, 'read_failed');
    }
  }
  private async identity(provider: AccountProvider, accessToken: string, signal: AbortSignal): Promise<z.infer<typeof identitySchema>> {
    if (provider === 'x') {
      const url = new URL('https://api.x.com/2/users/me');
      url.searchParams.set('user.fields', 'public_metrics');
      const response = await this.readApi(url, provider, accessToken, signal);
      const data = object(response.data);
      const following = object(data.public_metrics).following_count;
      if (response.errors || typeof data.id !== 'string' || !/^[0-9]{1,19}$/.test(data.id) || typeof data.username !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(data.username)) throw new AccountError('X did not return a valid account identity.');
      return { id: data.id, username: data.username, name: plainText(data.name, 200) || data.username, ...(Number.isSafeInteger(following) && (following as number) >= 0 ? { following: following as number } : {}) };
    }
    const url = new URL('https://www.googleapis.com/youtube/v3/channels');
    url.search = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: '1' }).toString();
    const response = await this.readApi(url, provider, accessToken, signal);
    const channel = object(Array.isArray(response.items) ? response.items[0] : undefined);
    if (typeof channel.id !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channel.id)) throw new AccountError('This Google account has no YouTube channel. Choose the YouTube account that owns your subscriptions.');
    return { id: channel.id, name: plainText(object(channel.snippet).title, 200) || 'YouTube account' };
  }
  async accessToken(value: AccountProvider): Promise<string | undefined> {
    const provider = providerId(value);
    const initial = this.read(provider);
    if (!initial?.tokens) return undefined;
    if (initial.tokens.expiresAt > this.now() + 60_000) return initial.tokens.accessToken;
    if (!initial.tokens.refreshToken) throw new AccountError('Account authorization expired. Reconnect in Connections.');
    return this.store.accountLock(provider, async () => {
      const record = this.read(provider);
      if (!record?.tokens) throw new AccountError('Account authorization changed. Reconnect in Connections.');
      if (record.tokens.expiresAt > this.now() + 60_000) return record.tokens.accessToken;
      // The provider invalidates this refresh token as it answers, so the new one has to have somewhere to go before this asks.
      this.store.requireCanSave();
      try {
        const response = await this.safeToken(provider, { ...record.client, grantType: 'refresh_token', refreshToken: record.tokens.refreshToken }, AbortSignal.timeout(15_000));
        const tokens = checkedTokens(response, provider, this.now(), record.tokens);
        const latest = this.read(provider);
        if (!latest || latest.client.clientId !== record.client.clientId || latest.client.clientSecret !== record.client.clientSecret) throw new AccountError('The OAuth client changed. Reconnect this account.');
        this.store.accountWrite(provider, { ...latest, tokens });
        return tokens.accessToken;
      } catch (error) {
        if (error instanceof AccountError && ['invalid_grant', 'invalid_client', 'insufficient_scope'].includes(error.reason ?? '')) {
          const latest = this.read(provider);
          if (latest && latest.tokens?.refreshToken === record.tokens.refreshToken) this.store.accountWrite(provider, { client: latest.client });
          if (provider === 'youtube' && error.reason === 'invalid_grant') {
            throw new AccountError('YouTube authorization expired or was revoked. Reconnect YouTube in Settings. If your Google Cloud OAuth app is still in Testing mode, Google expires refresh tokens every 7 days.', 'invalid_grant');
          }
        }
        throw error;
      }
    });
  }
  accountIdentity(value: AccountProvider): { id: string; binding: string } | undefined {
    const provider = providerId(value);
    const record = this.readIfAvailable(provider);
    if (!record?.account || !this.status(provider).connected) return undefined;
    return { id: record.account.id, binding: createHash('sha256').update(JSON.stringify([record.account.id, record.client])).digest('hex') };
  }
  assertIdentity(provider: AccountProvider, expected: { id: string; binding: string }): void {
    const current = this.accountIdentity(provider);
    if (!current || current.id !== expected.id || current.binding !== expected.binding) throw new AccountError('Account authorization changed during the follow check. Retry with the connected account.');
  }
  async listFollowing(value: AccountProvider, options: { cursor?: string; signal?: AbortSignal; expectedAccount?: { id: string; binding: string } } = {}): Promise<FollowPage> {
    const provider = providerId(value);
    const cursor = options.cursor === undefined ? undefined : z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/).parse(options.cursor);
    const expected = options.expectedAccount ?? this.accountIdentity(provider);
    if (!expected) throw new AccountError('Authorize this account in Connections before importing follows.');
    this.assertIdentity(provider, expected);
    options.signal?.throwIfAborted();
    const token = await this.accessToken(provider);
    this.assertIdentity(provider, expected);
    if (!token) throw new AccountError('Authorize this account in Connections before importing follows.');
    const url = new URL(provider === 'x' ? `https://api.x.com/2/users/${expected.id}/following` : 'https://www.googleapis.com/youtube/v3/subscriptions');
    if (provider === 'x') { url.searchParams.set('max_results', '50'); url.searchParams.set('user.fields', 'profile_image_url'); if (cursor) url.searchParams.set('pagination_token', cursor); }
    else { url.search = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: '50' }).toString(); if (cursor) url.searchParams.set('pageToken', cursor); }
    const timeout = AbortSignal.timeout(15_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    signal.throwIfAborted();
    const response = await this.readApi(url, provider, token, signal);
    signal.throwIfAborted();
    this.assertIdentity(provider, expected);
    if (response.errors || response.error) throw new AccountError('The provider could not return the follow list. Try again later.');
    const entries = provider === 'x' ? response.data : response.items;
    if (!Array.isArray(entries) && !(provider === 'x' && entries === undefined && object(response.meta).result_count === 0)) throw new AccountError('The provider returned an invalid follow list.');
    const rows = Array.isArray(entries) ? entries : [];
    if (rows.length > 50) throw new AccountError('The provider returned an oversized follow page.');
    const count = object(response.meta).result_count;
    if (provider === 'x' && count !== undefined && (!Number.isInteger(count) || count !== rows.length)) throw new AccountError('The provider returned an inconsistent follow page.');
    const items: FollowPage['items'] = [];
    const seen = new Set<string>();
    const usernames = new Set<string>();
    for (const entry of rows) {
      const data = object(entry);
      if (provider === 'x') {
        if (typeof data.id !== 'string' || !/^[0-9]{1,19}$/.test(data.id) || typeof data.username !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(data.username)) throw new AccountError('The provider returned an invalid follow identity.');
        const username = data.username.toLowerCase();
        if (seen.has(data.id) || usernames.has(username)) throw new AccountError('The provider returned duplicate follow identities.');
        seen.add(data.id); usernames.add(username);
        const avatarUrl = imageUrl(data.profile_image_url);
        items.push({ remoteId: data.id, connectorId: provider, name: plainText(data.name, 200) || `@${username}`, config: { username }, ...(avatarUrl ? { avatarUrl } : {}) });
      } else {
        const snippet = object(data.snippet);
        const channelId = object(snippet.resourceId).channelId;
        if (typeof channelId !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId) || seen.has(channelId)) throw new AccountError('The provider returned an invalid or duplicate subscription identity.');
        seen.add(channelId); items.push({ remoteId: channelId, connectorId: provider, name: plainText(snippet.title, 200) || channelId, config: { channelId } });
      }
    }
    const next = provider === 'x' ? object(response.meta).next_token : response.nextPageToken;
    if (next !== undefined && (typeof next !== 'string' || next.length > 2048 || !/^[\x21-\x7e]+$/.test(next))) throw new AccountError('The provider returned an invalid pagination token.');
    if (next && rows.length === 0) throw new AccountError('The provider returned an empty continuation page.');
    const total = provider === 'youtube' ? object(response.pageInfo).totalResults : undefined;
    // YouTube Data API v3 documents pageInfo.totalResults as an approximate estimate that can be slightly below rows.length.
    if (total !== undefined && (typeof total !== 'number' || !Number.isInteger(total) || total < 0)) throw new AccountError('The provider returned an invalid subscription count.');
    return { items, nextCursor: typeof next === 'string' ? next : null, ...(typeof total === 'number' ? { reportedTotal: total } : {}) };
  }
}
