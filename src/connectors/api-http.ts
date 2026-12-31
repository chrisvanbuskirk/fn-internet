import { randomBytes } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import type { Readable } from 'node:stream';
import { createGunzip, createInflate } from 'node:zlib';
import { resolvePublicCandidates as resolveFeedCandidates, withAddressFallback, type PublicAddress } from './http.js';
import { neverConnected } from './network.js';
import {
  OPENAI_DEFAULT_VOICE,
  OPENAI_REALTIME_MODEL,
  OPENAI_REALTIME_TIMEOUT_MS,
  OPENAI_TTS_VOICES,
  RealtimeSpeechError,
  looksLikeWav,
  runRealtimeSpeechSocket,
  validateRealtimeSpeechText,
  type OpenAiTtsVoice,
} from './openai-realtime-speech.js';
export { OPENAI_DEFAULT_VOICE, OPENAI_REALTIME_MODEL, OPENAI_TTS_VOICES, type OpenAiTtsVoice };

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
// Reading a page through Firecrawl can take longer than a search, and an answer that arrives late has still been paid for.
const KEYED_TIMEOUT_MS = 30_000;

export interface ApiFetchOptions {
  signal: AbortSignal;
  bearerToken?: string;
  apiKey?: string;
  oauthProvider?: 'x' | 'youtube' | 'bluesky' | 'mastodon';
  proxy?: BlueskyProxy;
  /** The one Mastodon server this request and its token belong to, chosen by a person. */
  instance?: string;
  /** Hears the response's Link header, or null without one. Mastodon pages some lists by it. */
  onLink?: (link: string | null) => void;
}
export type ApiFetcher = (url: string, options: ApiFetchOptions) => Promise<unknown>;
/** Which Bluesky service a person's host passes a signed-in request on to. */
export type BlueskyProxy = 'appview' | 'chat';
export interface ProviderWriteOptions { signal: AbortSignal; bearerToken?: string; method?: 'POST' | 'DELETE'; proxy?: BlueskyProxy; instance?: string }
export type ProviderWriter = (url: string, body: unknown, options: ProviderWriteOptions) => Promise<unknown>;

export class ApiRequestError extends Error {}
/**
 * The provider answered, and said no. Nothing happened there, unlike a timeout, which may have gone through. `body` is the
 * answer's JSON, kept only when the caller asked for it, so a key check can tell a wrong key from a missing permission.
 */
export class ProviderRefusedError extends ApiRequestError {
  constructor(message: string, readonly status?: number, readonly body?: unknown) { super(message); }
}
/** The provider asked to be left alone for a while. */
export class ProviderBusyError extends ProviderRefusedError {}
/** A server error or a dropped connection, which may be gone next time. */
export class ProviderUnavailableError extends ApiRequestError {}
/** No connection was ever made, so the provider got nothing and charged nothing. */
export class ProviderUnreachedError extends ProviderUnavailableError { readonly neverConnected = true; }
export class OAuthTokenError extends ApiRequestError {
  constructor(readonly reason: 'invalid_grant' | 'invalid_client' | 'access_denied' | 'request_failed') {
    super(reason === 'invalid_grant' ? 'Authorization expired or was revoked. Reconnect this account.' : reason === 'invalid_client' ? 'The provider rejected the OAuth client credentials.' : 'The provider could not complete authorization.');
  }
}
export interface OAuthTokenFields {
  clientId: string;
  /** A public client, which an app built with its client ID has to be, has none, and PKCE stands in for it. */
  clientSecret?: string | undefined;
  grantType: 'authorization_code' | 'refresh_token';
  code?: string; codeVerifier?: string; redirectUri?: string; refreshToken?: string;
}
export type TokenFetcher = (provider: 'x' | 'youtube', fields: OAuthTokenFields, signal: AbortSignal) => Promise<unknown>;

const PROXIES: Record<BlueskyProxy, string> = { appview: 'did:web:api.bsky.app#bsky_appview', chat: 'did:web:api.bsky.chat#bsky_chat' };
// `/2/tweets` and `/2/users` look several up by ID, which is how collection reads the posts its posts quote, and who wrote them.
const X_READS = /^\/2\/(?:users(?:\/(?:me|by\/username\/[A-Za-z0-9_]{1,15}|[0-9]{1,19}(?:\/(?:tweets|following|followers|mentions|liked_tweets|bookmarks|owned_lists|timelines\/reverse_chronological))?))?|lists\/[0-9]{1,19}\/tweets|tweets(?:\/(?:search\/recent|[0-9]{1,19}))?|dm_events|dm_conversations\/with\/[0-9]{1,19}\/dm_events)$/;
// Reads that use the person's own Bluesky sign-in. They go through its host, which passes them on.
const BLUESKY_READS = new Set(['app.bsky.feed.getTimeline', 'app.bsky.feed.searchPosts', 'app.bsky.feed.getPosts', 'app.bsky.feed.getAuthorFeed', 'app.bsky.feed.getActorLikes', 'app.bsky.feed.getListFeed', 'app.bsky.graph.getLists', 'app.bsky.graph.getList', 'app.bsky.actor.getProfile', 'app.bsky.graph.getFollows', 'app.bsky.graph.getFollowers', 'app.bsky.notification.listNotifications', 'chat.bsky.convo.listConvos', 'chat.bsky.convo.getMessages', 'chat.bsky.convo.getConvoForMembers'].map(method => `/xrpc/${method}`));

// Bluesky's keyless AppView, which collection and conversations use with no sign-in at all.
// Starter packs, which anyone can read, joined these on November 14, 2026, as the owner chose.
const PUBLIC_BLUESKY_READS = new Set(['app.bsky.feed.getAuthorFeed', 'app.bsky.actor.getProfile', 'app.bsky.graph.getFollows', 'app.bsky.feed.getPostThread', 'app.bsky.graph.searchStarterPacks', 'app.bsky.graph.getStarterPack', 'app.bsky.graph.getList'].map(method => `/xrpc/${method}`));

const MASTODON_READS = /^\/api\/(?:v1\/(?:accounts\/(?:verify_credentials|[0-9]{1,30}(?:\/(?:statuses|followers|following))?)|timelines\/(?:home|list\/[0-9]{1,30})|lists|notifications|statuses\/[0-9]{1,30}(?:\/context)?|favourites|bookmarks|conversations)|v2\/(?:search|instance))$/;
const MASTODON_WRITES = /^\/api\/v1\/(?:lists(?:\/[0-9]{1,30}(?:\/accounts)?)?|statuses(?:\/[0-9]{1,30}(?:\/(?:favourite|unfavourite|reblog|unreblog|bookmark|unbookmark))?)?|accounts\/[0-9]{1,30}\/(?:follow|unfollow|mute|unmute|block|unblock))$/;
const APPLE_CHARTS = /^\/[a-z]{2}\/rss\/toppodcasts\/limit=[0-9]{1,3}(?:\/genre=[0-9]{1,6})?\/json$/;
// A person chooses a Mastodon server, so it can't be one of these, whose own tokens go nowhere else.
const FIXED_HOSTS = new Set(['api.x.com', 'bsky.social', 'public.api.bsky.app', 'www.googleapis.com', 'oauth2.googleapis.com', 'itunes.apple.com']);

/** Only connector-owned read endpoints can receive provider credentials. */
function checkedUrl(value: string, options: ApiFetchOptions): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new ApiRequestError('Invalid provider request.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new ApiRequestError('Invalid provider request.');
  const mastodon = options.oauthProvider === 'mastodon';
  if (!mastodon && options.instance !== undefined) throw new ApiRequestError('Provider endpoint is not allowed.');
  const allowed = mastodon ? url.hostname === options.instance && !FIXED_HOSTS.has(url.hostname) && MASTODON_READS.test(url.pathname) : url.hostname === 'api.x.com'
    ? X_READS.test(url.pathname)
    : url.hostname === 'bsky.social'
      ? BLUESKY_READS.has(url.pathname)
      : url.hostname === 'public.api.bsky.app'
      ? PUBLIC_BLUESKY_READS.has(url.pathname)
      : url.hostname === 'www.googleapis.com'
        ? /^\/youtube\/v3\/(channels|playlistItems|subscriptions|playlists|videos|search)$/.test(url.pathname)
        : url.hostname === 'itunes.apple.com'
          ? ['/search', '/lookup'].includes(url.pathname) || APPLE_CHARTS.test(url.pathname)
          : false;
  if (!allowed) throw new ApiRequestError('Provider endpoint is not allowed.');
  const credentialFits = mastodon || url.hostname === 'api.x.com' ? mastodon || options.oauthProvider === undefined || options.oauthProvider === 'x'
    : url.hostname === 'www.googleapis.com' ? options.oauthProvider === 'youtube'
      : url.hostname === 'bsky.social' && options.oauthProvider === 'bluesky';
  if (options.bearerToken !== undefined && !credentialFits) throw new ApiRequestError('Bearer credentials cannot be sent to this provider.');
  if (options.proxy !== undefined && url.hostname !== 'bsky.social') throw new ApiRequestError('Provider endpoint is not allowed.');
  if (options.apiKey !== undefined && url.hostname !== 'www.googleapis.com') throw new ApiRequestError('API key cannot be sent to this provider.');
  for (const value of [options.bearerToken, options.apiKey]) {
    if (value !== undefined && (!value || value.length > 8_192 || /[\r\n\x00]/.test(value))) throw new ApiRequestError('Invalid provider credential.');
  }
  return url;
}

async function resolvePublicCandidates(hostname: string, signal: AbortSignal, options?: { nonPublicError?: () => Error }): Promise<PublicAddress[]> {
  return resolveFeedCandidates(hostname, signal, {
    allowLiteral: false,
    abortError: () => new ApiRequestError('Provider request canceled.'),
    nonPublicError: options?.nonPublicError ?? (() => new ApiRequestError('Provider host resolves to a non-public address.')),
  });
}

async function resolvePublic(hostname: string, signal: AbortSignal): Promise<PublicAddress> {
  return (await resolvePublicCandidates(hostname, signal))[0]!;
}

/** Collects an uncompressed paid-API response body up to `maxBytes`, failing cleanly on bad encoding, oversize, or interruption. */
function collectIdentityResponse(
  res: IncomingMessage,
  options: { maxBytes: number; encodingError: string; sizeError: string; interruptedError: string; allowedTypes?: readonly string[]; contentTypeError?: string },
  onDone: (body: Buffer) => void,
  onError: (error: unknown) => void,
): void {
  if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') {
    res.destroy();
    onError(new ApiRequestError(options.encodingError));
    return;
  }
  if (options.allowedTypes) {
    const contentType = String(res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!options.allowedTypes.includes(contentType)) {
      res.destroy();
      onError(new ApiRequestError(options.contentTypeError!));
      return;
    }
  }
  if (Number(res.headers['content-length']) > options.maxBytes) {
    res.destroy();
    onError(new ApiRequestError(options.sizeError));
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  res.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > options.maxBytes) {
      res.destroy(new ApiRequestError(options.sizeError));
      return;
    }
    chunks.push(chunk);
  });
  res.on('error', onError);
  res.on('aborted', () => onError(new ProviderUnavailableError(options.interruptedError)));
  res.on('end', () => onDone(Buffer.concat(chunks)));
}

/** Bounded JSON GET with DNS pinning, no redirects, and no secret-bearing diagnostics. */
export const fetchApiJson: ApiFetcher = async (value, options) => {
  const url = checkedUrl(value, options);
  const headers: Record<string, string> = {};
  if (options.bearerToken) headers.Authorization = `Bearer ${options.bearerToken}`;
  if (options.apiKey) headers['X-Goog-Api-Key'] = options.apiKey;
  if (options.proxy) headers['atproto-proxy'] = PROXIES[options.proxy];
  return requestJson(url, options.signal, headers, undefined, 'GET', options.onLink);
};

/** Providers connected with the person's own API key. */
export type KeyedProvider = 'anthropic' | 'brave' | 'firecrawl' | 'perplexity' | 'elevenlabs' | 'openai' | 'xai';
/** `keepRefusal` keeps a refusal's JSON on the error, for a key check. */
export interface KeyedRequestOptions { signal: AbortSignal; apiKey: string; body?: Record<string, unknown>; keepRefusal?: boolean }
export type KeyedFetcher = (provider: KeyedProvider, url: string, options: KeyedRequestOptions) => Promise<unknown>;

/**
 * Each key goes only to its own company's host and paths, in that company's own header, and never in an address. Unused
 * speech keys reach only the free account read that checks them, until a feature that uses one is reviewed.
 */
const KEYED: Record<KeyedProvider, { host: string; paths: Readonly<Record<string, 'GET' | 'POST'>>; header(key: string): Record<string, string> }> = {
  anthropic: { host: 'api.anthropic.com', paths: { '/v1/models': 'GET' }, header: key => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
  brave: { host: 'api.search.brave.com', paths: { '/res/v1/web/search': 'GET' }, header: key => ({ 'X-Subscription-Token': key }) },
  firecrawl: { host: 'api.firecrawl.dev', paths: { '/v2/search': 'POST', '/v2/scrape': 'POST', '/v2/team/credit-usage': 'GET' }, header: key => ({ Authorization: `Bearer ${key}` }) },
  perplexity: { host: 'api.perplexity.ai', paths: { '/search': 'POST', '/v1/models': 'GET' }, header: key => ({ Authorization: `Bearer ${key}` }) },
  elevenlabs: { host: 'api.elevenlabs.io', paths: { '/v1/user/subscription': 'GET', '/v1/voices': 'GET', '/v1/models': 'GET' }, header: key => ({ 'xi-api-key': key }) },
  openai: { host: 'api.openai.com', paths: { '/v1/models': 'GET' }, header: key => ({ Authorization: `Bearer ${key}` }) },
  xai: { host: 'api.x.ai', paths: { '/v1/api-key': 'GET' }, header: key => ({ Authorization: `Bearer ${key}` }) },
};

/** Where a keyed request may go, and what it sends. Exported so a test can check it without a network. */
export function keyedRequest(provider: KeyedProvider, value: string, { apiKey, body }: Pick<KeyedRequestOptions, 'apiKey' | 'body'>) {
  const endpoint = Object.hasOwn(KEYED, provider) ? KEYED[provider] : undefined;
  if (!endpoint) throw new ApiRequestError('Unknown provider.');
  let url: URL;
  try { url = new URL(value); } catch { throw new ApiRequestError('Invalid provider request.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new ApiRequestError('Invalid provider request.');
  const method = Object.hasOwn(endpoint.paths, url.pathname) ? endpoint.paths[url.pathname] : undefined;
  if (url.hostname !== endpoint.host || !method) throw new ApiRequestError('Provider endpoint is not allowed.');
  // A search sent as a query string has no body, and one sent as a body has no query string, so neither can hide the other.
  if (method === 'GET' ? body !== undefined : url.search !== '' || body === undefined) throw new ApiRequestError('Invalid provider request.');
  if (!apiKey || apiKey.length > 8_192 || /[\r\n\x00]/.test(apiKey)) throw new ApiRequestError('Invalid provider credential.');
  const text = body === undefined ? undefined : JSON.stringify(body);
  if (url.href.includes(apiKey) || text?.includes(apiKey)) throw new ApiRequestError('A key cannot be sent as part of a request.');
  return { url, method, headers: { ...endpoint.header(apiKey), ...(text === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: text };
}

/** Bounded JSON request to a keyed provider, with DNS pinning and no redirects. Nothing is retried, because each call is paid for. */
export const fetchKeyedJson: KeyedFetcher = async (provider, value, options) => {
  const { url, method, headers, body } = keyedRequest(provider, value, options);
  return requestJson(url, options.signal, headers, body, method, undefined, false, KEYED_TIMEOUT_MS, options.keepRefusal === true);
};

export interface ElevenLabsSttOptions {
  apiKey: string;
  filePath: string;
  mime?: string | null;
  keyterms?: readonly string[];
  signal: AbortSignal;
  onUploadProgress?: (loaded: number, total: number) => void;
}
export type ElevenLabsTranscriber = (options: ElevenLabsSttOptions) => Promise<unknown>;

const ELEVENLABS_STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';
const ELEVENLABS_STT_MAX_RESPONSE = 32 * 1024 * 1024;
const ELEVENLABS_STT_MAX_UPLOAD = 512 * 1024 * 1024;
const ELEVENLABS_STT_TIMEOUT_MS = 30 * 60_000;
const AUDIO_EXT: Readonly<Record<string, { ext: string; mime: string }>> = {
  'audio/mpeg': { ext: 'mp3', mime: 'audio/mpeg' },
  'audio/mp4': { ext: 'm4a', mime: 'audio/mp4' },
  'audio/aac': { ext: 'aac', mime: 'audio/aac' },
  'audio/ogg': { ext: 'ogg', mime: 'audio/ogg' },
  'audio/flac': { ext: 'flac', mime: 'audio/flac' },
  'audio/wav': { ext: 'wav', mime: 'audio/wav' },
};

/** What an ElevenLabs Scribe v3 transcription request sends and where. Exported so tests can verify it without a network. */
export function elevenLabsSpeechToTextRequest(options: Pick<ElevenLabsSttOptions, 'apiKey' | 'mime' | 'keyterms'>) {
  const { apiKey } = options;
  if (!apiKey || apiKey.length > 8_192 || /[\r\n\x00]/.test(apiKey)) throw new ApiRequestError('Invalid provider credential.');
  const audio = (options.mime && Object.hasOwn(AUDIO_EXT, options.mime) ? AUDIO_EXT[options.mime] : undefined) ?? { ext: 'mp3', mime: 'audio/mpeg' };
  const keyterms = (options.keyterms ?? [])
    .map(term => term.replace(/[\r\n\t\x00]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(term => term.length >= 2 && term.length <= 50 && !term.includes(apiKey))
    .slice(0, 40);
  const fields: [string, string][] = [
    ['model_id', 'scribe_v3'],
    ['diarize', 'true'],
    ['infer_speaker_names', 'true'],
    ['timestamps_granularity', 'word'],
    ['tag_audio_events', 'false'],
    ...keyterms.map((term): [string, string] => ['keyterms', term]),
  ];
  return {
    url: new URL(ELEVENLABS_STT_URL),
    headers: { 'xi-api-key': apiKey },
    filename: `episode.${audio.ext}`,
    mime: audio.mime,
    fields,
  };
}

/**
 * Streams one podcast audio file directly to ElevenLabs Scribe v3 (`POST /v1/speech-to-text`) with speaker diarization
 * and automatic speaker name inference. DNS-pinned, no redirects, bounded response, never retries a paid upload.
 */
export const uploadElevenLabsSpeechToText: ElevenLabsTranscriber = async options => {
  const { url, headers: authHeaders, filename, mime, fields } = elevenLabsSpeechToTextRequest(options);
  const size = statSync(options.filePath).size;
  if (!size) throw new ApiRequestError('This audio file is empty.');
  if (size > ELEVENLABS_STT_MAX_UPLOAD) throw new ApiRequestError('This episode is too large for ElevenLabs.');
  const timeout = AbortSignal.timeout(ELEVENLABS_STT_TIMEOUT_MS);
  const signal = AbortSignal.any([options.signal, timeout]);
  try {
    signal.throwIfAborted();
    const pinned = await resolvePublic(url.hostname, signal);
    signal.throwIfAborted();
    const boundary = `fn-internet-stt-${randomBytes(16).toString('hex')}`;
    const preamble = Buffer.from(
      fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('')
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8',
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const contentLength = preamble.length + size + epilogue.length;
    return await new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        fileStream?.destroy();
        reject(error);
      };
      const done = (value: unknown) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      let fileStream: ReturnType<typeof createReadStream> | null = null;
      const req = https.request(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
          'User-Agent': 'fn-internet/0.1',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(contentLength),
          ...authHeaders,
        },
        signal,
        agent: false,
        family: pinned.family,
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      }, res => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.destroy();
          if (status === 401 || status === 403) fail(new ProviderRefusedError('ElevenLabs rejected the API key. Check your key in Settings → API Providers.', status));
          else if (status === 413) fail(new ProviderRefusedError('This episode is too large for ElevenLabs.', status));
          else if (status === 429 || status === 402 || status === 422) fail(new ProviderBusyError('ElevenLabs declined or rate-limited this request. Check your ElevenLabs credits or plan limits.', status));
          else if (status >= 400 && status < 500) fail(new ProviderRefusedError(`ElevenLabs returned HTTP ${status}.`, status));
          else fail(new ProviderUnavailableError('ElevenLabs could not complete transcription right now. You can retry.'));
          return;
        }
        collectIdentityResponse(res, {
          maxBytes: ELEVENLABS_STT_MAX_RESPONSE,
          encodingError: 'ElevenLabs returned an unsupported response encoding.',
          sizeError: 'ElevenLabs transcript response exceeds the 32 MB limit.',
          interruptedError: 'ElevenLabs response was interrupted.',
        }, body => {
          try { done(JSON.parse(body.toString('utf8'))); }
          catch { fail(new ApiRequestError('ElevenLabs returned invalid JSON.')); }
        }, fail);
      });
      req.setTimeout(ELEVENLABS_STT_TIMEOUT_MS, () => req.destroy(new ApiRequestError('ElevenLabs transcription timed out.')));
      req.on('error', fail);

      options.onUploadProgress?.(0, size);
      req.write(preamble);
      fileStream = createReadStream(options.filePath);
      let sent = 0;
      let lastReport = 0;
      fileStream.on('data', (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        sent += buf.length;
        const now = Date.now();
        if (options.onUploadProgress && (now - lastReport >= 200 || sent >= size)) {
          lastReport = now;
          options.onUploadProgress(Math.min(sent, size), size);
        }
        if (!req.write(buf)) {
          fileStream?.pause();
          req.once('drain', () => fileStream?.resume());
        }
      });
      fileStream.on('error', () => {
        req.destroy();
        fail(new ApiRequestError('Could not read the local podcast audio file.'));
      });
      fileStream.on('end', () => {
        options.onUploadProgress?.(size, size);
        req.end(epilogue);
      });
    });
  } catch (error) {
    if (options.signal.aborted) throw new Error('ElevenLabs transcription cancelled.');
    if (timeout.aborted) throw new Error('ElevenLabs transcription timed out.');
    if (error instanceof ApiRequestError) throw error;
    throw new ProviderUnavailableError('ElevenLabs could not complete transcription right now. You can retry.');
  }
};

/** The only provider writes in the app, to fixed addresses. They are never retried, because a repeat could post twice. */
const WRITE_PATHS: Record<string, RegExp> = {
  'bsky.social': /^\/xrpc\/(?:com\.atproto\.server\.createSession|com\.atproto\.repo\.(?:createRecord|deleteRecord)|app\.bsky\.graph\.(?:muteActor|unmuteActor)|chat\.bsky\.convo\.sendMessage)$/,
  // Likes and follows were removed from X's self-serve tiers on April 16, 2026; only DELETE with an ID remains for unlike and unfollow.
  'api.x.com': /^\/2\/(?:lists(?:\/[0-9]{1,19}(?:\/members(?:\/[0-9]{1,19})?)?)?|tweets(?:\/[0-9]{1,19})?|users\/[0-9]{1,19}\/(?:(?:likes|following)\/[0-9]{1,19}|(?:retweets|muting|blocking|bookmarks)(?:\/[0-9]{1,19})?)|dm_conversations\/with\/[0-9]{1,19}\/messages)$/,
};

export const postProviderJson: ProviderWriter = async (value, body, { signal, bearerToken, method = 'POST', proxy, instance }) => {
  let url: URL;
  try { url = new URL(value); } catch { throw new ApiRequestError('Invalid provider request.'); }
  const allowed = instance === undefined ? WRITE_PATHS[url.hostname]?.test(url.pathname) : url.hostname === instance && !FIXED_HOSTS.has(url.hostname) && MASTODON_WRITES.test(url.pathname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !allowed) throw new ApiRequestError('Provider endpoint is not allowed.');
  if (bearerToken !== undefined && (!bearerToken || bearerToken.length > 8_192 || /[\r\n\x00]/.test(bearerToken))) throw new ApiRequestError('Invalid provider credential.');
  if (proxy !== undefined && url.hostname !== 'bsky.social') throw new ApiRequestError('Provider endpoint is not allowed.');
  const headers: Record<string, string> = { ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}), ...(proxy ? { 'atproto-proxy': PROXIES[proxy] } : {}) };
  if (body === undefined) return requestJson(url, signal, headers, undefined, method);
  return requestJson(url, signal, { 'Content-Type': 'application/json', ...headers }, JSON.stringify(body), method);
};

/** What a token exchange sends, and where. Token exchanges only target these two fixed HTTPS endpoints; secrets never enter URLs. */
export function oauthTokenRequest(provider: 'x' | 'youtube', fields: OAuthTokenFields) {
  if (!['x', 'youtube'].includes(provider)) throw new ApiRequestError('Unknown account provider.');
  const url = new URL(provider === 'x' ? 'https://api.x.com/2/oauth2/token' : 'https://oauth2.googleapis.com/token');
  const form = new URLSearchParams({ grant_type: fields.grantType, client_id: fields.clientId });
  if (fields.grantType === 'authorization_code') {
    if (!fields.code || !fields.codeVerifier || !fields.redirectUri) throw new ApiRequestError('Incomplete authorization exchange.');
    form.set('code', fields.code); form.set('code_verifier', fields.codeVerifier); form.set('redirect_uri', fields.redirectUri);
  } else {
    if (!fields.refreshToken) throw new ApiRequestError('No refresh authorization is available.');
    form.set('refresh_token', fields.refreshToken);
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (provider === 'x') {
    if (fields.clientSecret) headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(fields.clientId)}:${encodeURIComponent(fields.clientSecret)}`).toString('base64')}`;
  } else {
    if (!fields.clientSecret) throw new ApiRequestError('Incomplete authorization exchange.');
    form.set('client_secret', fields.clientSecret);
  }
  return { url, headers, body: form.toString() };
}

export const fetchOAuthToken: TokenFetcher = async (provider, fields, signal) => {
  const { url, headers, body } = oauthTokenRequest(provider, fields);
  return requestJson(url, signal, headers, body, 'POST', undefined, fields.grantType === 'refresh_token' ? 'refresh' : 'code');
};

/**
 * Why a token request was refused. X answers a refresh token it no longer accepts, such as one another copy of the library
 * already used, with `invalid_request` where the standard says `invalid_grant`. Either way that sign-in is gone.
 */
export function oauthRefusal(error: unknown, grant: 'refresh' | 'code'): OAuthTokenError['reason'] {
  if (error === 'invalid_grant' || error === 'invalid_client' || error === 'access_denied') return error;
  return grant === 'refresh' && error === 'invalid_request' ? 'invalid_grant' : 'request_failed';
}

function requestJsonOnce(url: URL, pinned: PublicAddress, signal: AbortSignal, extraHeaders: Record<string, string>, body: string | undefined, method: 'GET' | 'POST' | 'DELETE', onLink: ((link: string | null) => void) | undefined, tokenRequest: false | 'refresh' | 'code', timeoutMs: number, keepRefusal: boolean): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    let gotResponse = false;
    let settled = false;
    const fail = (error: unknown, canFallback = false) => {
      if (settled) return;
      settled = true;
      if (canFallback && error instanceof Error) (error as Error & { preResponse?: boolean }).preResponse = true;
      reject(error);
    };
    const succeed = (value: unknown) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Encoding': 'identity', 'User-Agent': 'fn-internet/0.1', ...extraHeaders };
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body));
    const req = https.request(url, {
      method, headers, signal, agent: false, family: pinned.family,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
    }, res => {
      gotResponse = true;
      // X answers a new post with 201, and Bluesky answers a mute with nothing at all.
      const writing = method !== 'GET';
      const succeeded = res.statusCode === 200 || (writing && res.statusCode === 201);
      // Only a token request's refusal is worth reading, for the reason it gives, and a key check's, for what it says about the key.
      const refusal = keepRefusal && (res.statusCode ?? 0) >= 400 && (res.statusCode ?? 0) < 500 && res.statusCode !== 429 ? res.statusCode! : 0;
      if (!succeeded && !refusal && !(tokenRequest && [400, 401, 403].includes(res.statusCode ?? 0))) {
        res.destroy();
        const status = res.statusCode ?? 0;
        fail(status === 429 ? new ProviderBusyError(`Provider returned HTTP ${status}.`, status) : status >= 400 && status < 500 ? new ProviderRefusedError(`Provider returned HTTP ${status}.`, status) : status >= 500 ? new ProviderUnavailableError(`Provider returned HTTP ${status}.`) : new ApiRequestError(`Provider returned HTTP ${status}.`));
        return;
      }
      if (succeeded) onLink?.([res.headers.link ?? []].flat().join(', ') || null);
      const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
      if (!['identity', 'gzip', 'x-gzip', 'deflate'].includes(encoding)) {
        res.destroy(); fail(new ApiRequestError('Provider returned an unsupported response encoding.')); return;
      }
      if (Number(res.headers['content-length']) > MAX_BYTES) {
        res.destroy(); fail(new ApiRequestError('Provider response exceeds the 2 MB limit.')); return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      let wireBytes = 0;
      let stream: Readable = res;
      if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') {
        const decoder = encoding === 'deflate' ? createInflate() : createGunzip();
        res.on('data', (chunk: Buffer) => {
          wireBytes += chunk.length;
          if (wireBytes > MAX_BYTES) {
            fail(new ApiRequestError('Provider response exceeds the 2 MB limit.'));
            decoder.destroy();
            res.destroy();
          }
        });
        res.on('error', error => { decoder.destroy(); fail(error); });
        res.on('aborted', () => { decoder.destroy(); fail(new ProviderUnavailableError('Provider response was interrupted.')); });
        stream = res.pipe(decoder);
      }
      const stopStreams = () => {
        if (stream !== res) stream.destroy();
        res.destroy();
      };
      stream.on('data', (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          fail(new ApiRequestError('Provider response exceeds the 2 MB limit.'));
          stopStreams();
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', error => { stopStreams(); fail(error); });
      if (stream === res) res.on('aborted', () => fail(new ProviderUnavailableError('Provider response was interrupted.')));
      stream.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (refusal) {
          let data: unknown;
          try { data = JSON.parse(text); } catch { data = undefined; }
          fail(new ProviderRefusedError(`Provider returned HTTP ${refusal}.`, refusal, data));
          return;
        }
        try {
          const data = succeeded && writing && !text.trim() ? {} : JSON.parse(text);
          if (!succeeded) fail(new OAuthTokenError(oauthRefusal(data?.error, tokenRequest || 'code')));
          else succeed(data);
        }
        catch { fail(new ApiRequestError('Provider returned invalid JSON.')); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new ApiRequestError('Provider request timed out.')));
    req.on('error', error => fail(error, !gotResponse && method === 'GET'));
    req.end(body);
  });
}

async function requestJson(url: URL, parentSignal: AbortSignal, extraHeaders: Record<string, string>, body?: string, method: 'GET' | 'POST' | 'DELETE' = body === undefined ? 'GET' : 'POST', onLink?: (link: string | null) => void, tokenRequest: false | 'refresh' | 'code' = false, timeoutMs = TIMEOUT_MS, keepRefusal = false): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([parentSignal, timeout]);
  let phase: 'dns' | 'connect' = 'dns';
  try {
    signal.throwIfAborted();
    const candidates = await resolvePublicCandidates(url.hostname, signal, {
      nonPublicError: () => new ProviderUnreachedError('Provider host resolves to a non-public address.'),
    });
    signal.throwIfAborted();
    phase = 'connect';
    return await withAddressFallback(candidates, signal, pinned => requestJsonOnce(url, pinned, signal, extraHeaders, body, method, onLink, tokenRequest, timeoutMs, keepRefusal));
  } catch (error) {
    if (error instanceof ProviderUnreachedError) throw error;
    const parentTimedOut = parentSignal.aborted && parentSignal.reason instanceof Error && parentSignal.reason.name === 'TimeoutError';
    if (phase === 'dns' && (timeout.aborted || parentTimedOut || neverConnected(error))) throw new ProviderUnreachedError('Provider could not be reached.');
    if (parentTimedOut || timeout.aborted) throw new Error('Provider request timed out.');
    if (parentSignal.aborted) throw new Error('Provider request canceled.');
    if (error instanceof ApiRequestError) throw error;
    // Native network errors can contain request URLs, headers, or credentials.
    if (neverConnected(error)) throw new ProviderUnreachedError('Provider could not be reached.');
    throw new ProviderUnavailableError('Provider request failed.');
  }
}

export type SpeechProvider = 'openai' | 'elevenlabs';
export type SpeechAudioMime = 'audio/mpeg' | 'audio/wav';
export const ELEVENLABS_DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
export const ELEVENLABS_DEFAULT_MODEL = 'eleven_flash_v2_5';
export const ELEVENLABS_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export interface SpeechVoiceOption {
  id: string;
  name: string;
  detail?: string;
  category?: string;
}

export interface SpeechModelOption {
  id: string;
  name: string;
  detail?: string;
  costMultiplier: number;
  maxChars?: number;
}

export const ELEVENLABS_PRESET_MODELS: readonly SpeechModelOption[] = [
  { id: 'eleven_flash_v2_5', name: 'Eleven Flash v2.5', detail: 'Fast, 0.5× credits (default)', costMultiplier: 0.5, maxChars: 40_000 },
  { id: 'eleven_turbo_v2_5', name: 'Eleven Turbo v2.5', detail: 'Low latency, 0.5× credits', costMultiplier: 0.5, maxChars: 40_000 },
  { id: 'eleven_multilingual_v2', name: 'Eleven Multilingual v2', detail: 'Rich, expressive, 1× credits', costMultiplier: 1, maxChars: 10_000 },
  { id: 'eleven_v3', name: 'Eleven v3', detail: 'Expressive flagship, 1× credits', costMultiplier: 1, maxChars: 5_000 },
];

export function defaultElevenLabsCostMultiplier(modelId: string): number {
  const preset = ELEVENLABS_PRESET_MODELS.find(entry => entry.id === modelId);
  if (preset) return preset.costMultiplier;
  return /(?:flash|turbo|conversational)/i.test(modelId) ? 0.5 : 1;
}

export const OPENAI_TTS_VOICE_LIST: readonly SpeechVoiceOption[] = [
  { id: 'marin', name: 'Marin', detail: 'Warm, natural (default)', category: 'built-in' },
  { id: 'cedar', name: 'Cedar', detail: 'Grounded, clear', category: 'built-in' },
  { id: 'alloy', name: 'Alloy', detail: 'Neutral, balanced', category: 'built-in' },
  { id: 'ash', name: 'Ash', detail: 'Warm, steady', category: 'built-in' },
  { id: 'ballad', name: 'Ballad', detail: 'Expressive, storytelling', category: 'built-in' },
  { id: 'coral', name: 'Coral', detail: 'Bright, conversational', category: 'built-in' },
  { id: 'echo', name: 'Echo', detail: 'Smooth, resonant', category: 'built-in' },
  { id: 'sage', name: 'Sage', detail: 'Measured, crisp', category: 'built-in' },
  { id: 'shimmer', name: 'Shimmer', detail: 'Soft, clear', category: 'built-in' },
  { id: 'verse', name: 'Verse', detail: 'Dynamic, expressive', category: 'built-in' },
];

export const ELEVENLABS_PRESET_VOICES: readonly SpeechVoiceOption[] = [
  { id: ELEVENLABS_DEFAULT_VOICE, name: 'Rachel', detail: 'Calm, American (default)', category: 'premade' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', detail: 'Soft, conversational', category: 'premade' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', detail: 'Deep, narrative', category: 'premade' },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni', detail: 'Warm, clear', category: 'premade' },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh', detail: 'Direct, steady', category: 'premade' },
  { id: '2EiwWnXFnvU5JabPnv8n', name: 'Clyde', detail: 'Rich, resonant', category: 'premade' },
  { id: 'MF3mGyEYCl7XYWbV9V6O', name: 'Elli', detail: 'Clear, articulate', category: 'premade' },
  { id: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', detail: 'Strong, crisp', category: 'premade' },
];

export type ElevenLabsVoicesFetcher = (options: { apiKey: string; signal: AbortSignal }) => Promise<SpeechVoiceOption[]>;
export type ElevenLabsModelsFetcher = (options: { apiKey: string; signal: AbortSignal }) => Promise<SpeechModelOption[]>;

const ELEVENLABS_VOICE_ID = /^[A-Za-z0-9]{10,40}$/;

function cleanVoiceText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/[\r\n\t\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Reads the user's ElevenLabs voice library via the free GET /v1/voices endpoint, returning validated plain-text options. */
export const listElevenLabsVoices: ElevenLabsVoicesFetcher = async ({ apiKey, signal }) => {
  const payload = await fetchKeyedJson('elevenlabs', 'https://api.elevenlabs.io/v1/voices', { apiKey, signal }) as { voices?: unknown };
  if (!payload || !Array.isArray(payload.voices)) throw new ApiRequestError('ElevenLabs returned an unexpected voices response.');
  const seen = new Set<string>();
  const parsed: SpeechVoiceOption[] = [];
  for (const entry of payload.voices) {
    if (!entry || typeof entry !== 'object') continue;
    const voice = entry as { voice_id?: unknown; name?: unknown; category?: unknown; description?: unknown; labels?: Record<string, unknown> };
    const id = typeof voice.voice_id === 'string' ? voice.voice_id.trim() : '';
    const name = cleanVoiceText(voice.name, 80);
    if (!ELEVENLABS_VOICE_ID.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    const category = cleanVoiceText(voice.category, 32)?.toLowerCase();
    const labelParts = voice.labels && typeof voice.labels === 'object'
      ? [voice.labels.accent, voice.labels.description, voice.labels.use_case]
          .map(part => cleanVoiceText(part, 36))
          .filter((part): part is string => Boolean(part))
      : [];
    const detail = labelParts.length > 0
      ? cleanVoiceText(labelParts.join(', '), 100)
      : cleanVoiceText(voice.description, 100);
    parsed.push({ id, name, ...(detail ? { detail } : {}), ...(category ? { category } : {}) });
    if (parsed.length >= 100) break;
  }
  const rank = (category?: string) => category === 'cloned' || category === 'generated' || category === 'professional' ? 0 : category === 'premade' ? 2 : 1;
  parsed.sort((a, b) => rank(a.category) - rank(b.category) || a.name.localeCompare(b.name));
  return parsed;
};

function validCostMultiplier(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > 4) return null;
  return Math.round(value * 100) / 100;
}

/** Parses and validates ElevenLabs GET /v1/models payloads into sorted plain-text TTS model options. */
export function parseElevenLabsModels(payload: unknown): SpeechModelOption[] {
  if (!Array.isArray(payload)) throw new ApiRequestError('ElevenLabs returned an unexpected models response.');
  const seen = new Set<string>();
  const parsed: SpeechModelOption[] = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== 'object') continue;
    const model = entry as {
      model_id?: unknown;
      name?: unknown;
      description?: unknown;
      can_do_text_to_speech?: unknown;
      token_cost_factor?: unknown;
      model_rates?: { character_cost_multiplier?: unknown };
      max_characters_request_subscribed_user?: unknown;
      maximum_text_length_per_request?: unknown;
    };
    if (model.can_do_text_to_speech !== true) continue;
    const id = typeof model.model_id === 'string' ? model.model_id.trim() : '';
    const name = cleanVoiceText(model.name, 80);
    if (!ELEVENLABS_MODEL_PATTERN.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    const rate = validCostMultiplier(model.model_rates?.character_cost_multiplier)
      ?? validCostMultiplier(model.token_cost_factor)
      ?? defaultElevenLabsCostMultiplier(id);
    const maxRaw = typeof model.max_characters_request_subscribed_user === 'number' && Number.isFinite(model.max_characters_request_subscribed_user)
      ? model.max_characters_request_subscribed_user
      : typeof model.maximum_text_length_per_request === 'number' && Number.isFinite(model.maximum_text_length_per_request)
        ? model.maximum_text_length_per_request
        : undefined;
    const maxChars = maxRaw && maxRaw >= 100 && maxRaw <= 500_000 ? Math.floor(maxRaw) : undefined;
    const detail = cleanVoiceText(model.description, 100);
    parsed.push({ id, name, ...(detail ? { detail } : {}), costMultiplier: rate, ...(maxChars ? { maxChars } : {}) });
    if (parsed.length >= 50) break;
  }
  parsed.sort((a, b) => {
    if (a.id === ELEVENLABS_DEFAULT_MODEL) return -1;
    if (b.id === ELEVENLABS_DEFAULT_MODEL) return 1;
    return a.costMultiplier - b.costMultiplier || a.name.localeCompare(b.name);
  });
  return parsed;
}

/** Reads the user's ElevenLabs TTS models via the free GET /v1/models endpoint, returning validated plain-text options. */
export const listElevenLabsModels: ElevenLabsModelsFetcher = async ({ apiKey, signal }) => (
  parseElevenLabsModels(await fetchKeyedJson('elevenlabs', 'https://api.elevenlabs.io/v1/models', { apiKey, signal }))
);

export interface SpeechSynthesisOptions {
  provider: SpeechProvider;
  apiKey: string;
  text: string;
  voice?: string;
  model?: string;
  signal: AbortSignal;
}
export type SpeechSynthesizer = (options: SpeechSynthesisOptions) => Promise<{ bytes: Buffer; mime: SpeechAudioMime }>;

const ELEVENLABS_TTS_MAX_CHARS = 10_000;
const TTS_MAX_BYTES = 32 * 1024 * 1024;
const TTS_TIMEOUT_MS = 90_000;

/** Validates that a binary audio response looks like an MP3 (ID3 tag or MPEG audio frame sync). */
function looksLikeMp3(buffer: Buffer): boolean {
  if (buffer.length < 16) return false;
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) return true; // 'ID3'
  return buffer[0] === 0xFF && (buffer[1]! & 0xE0) === 0xE0;
}

/** What an OpenAI Realtime speech request sends and where. Exported so tests can verify it without a network. */
export function openaiSpeechRequest(options: { apiKey: string; text: string; voice?: string }) {
  const { apiKey, text } = options;
  if (!apiKey || apiKey.length > 8_192 || /[\r\n\x00]/.test(apiKey)) throw new ApiRequestError('Invalid provider credential.');
  let trimmed: string;
  try {
    trimmed = validateRealtimeSpeechText(text);
  } catch (error) {
    throw new ApiRequestError(error instanceof Error ? error.message : 'Invalid OpenAI speech text.');
  }
  if (trimmed.includes(apiKey)) throw new ApiRequestError('A key cannot be sent as part of a request.');
  const voice = (options.voice ?? OPENAI_DEFAULT_VOICE) as OpenAiTtsVoice;
  if (!(OPENAI_TTS_VOICES as readonly string[]).includes(voice)) throw new ApiRequestError('Unsupported OpenAI speech voice.');
  return {
    url: new URL(`wss://api.openai.com/v1/realtime?model=${OPENAI_REALTIME_MODEL}`),
    model: OPENAI_REALTIME_MODEL,
    voice,
    headers: { Authorization: `Bearer ${apiKey}` },
    text: trimmed,
  };
}

/** What an ElevenLabs TTS request sends and where. Exported so tests can verify it without a network. */
export function elevenLabsSpeechRequest(options: { apiKey: string; text: string; voice?: string; model?: string }) {
  const { apiKey, text } = options;
  if (!apiKey || apiKey.length > 8_192 || /[\r\n\x00]/.test(apiKey)) throw new ApiRequestError('Invalid provider credential.');
  const model = (options.model ?? ELEVENLABS_DEFAULT_MODEL).trim();
  if (!ELEVENLABS_MODEL_PATTERN.test(model)) throw new ApiRequestError('Unsupported ElevenLabs model ID.');
  const maxChars = /^eleven_v3\b/i.test(model) ? 5_000 : ELEVENLABS_TTS_MAX_CHARS;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > maxChars) throw new ApiRequestError(`ElevenLabs speech text must be between 1 and ${maxChars.toLocaleString('en-US')} characters.`);
  if (trimmed.includes(apiKey)) throw new ApiRequestError('A key cannot be sent as part of a request.');
  const voice = options.voice ?? ELEVENLABS_DEFAULT_VOICE;
  if (!/^[A-Za-z0-9]{10,40}$/.test(voice)) throw new ApiRequestError('Unsupported ElevenLabs voice ID.');
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`);
  if (url.href.includes(apiKey)) throw new ApiRequestError('A key cannot be sent as part of a request.');
  return {
    url,
    voice,
    model,
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text: trimmed, model_id: model }),
  };
}

function mapRealtimeError(error: RealtimeSpeechError): ApiRequestError {
  if (error.kind === 'busy') return new ProviderBusyError(error.message, error.status ?? 429);
  if (error.kind === 'refused') return new ProviderRefusedError(error.message, error.status ?? 400);
  if (error.kind === 'invalid') return new ApiRequestError(error.message);
  return new ProviderUnavailableError(error.message);
}

/**
 * Synthesizes plain text into WAV (OpenAI Realtime gpt-realtime-2.1-mini) or MP3 (ElevenLabs).
 * DNS-pinned, no redirects, bounded response, never retries a paid request.
 */
export const synthesizeSpeech: SpeechSynthesizer = async options => {
  if (options.provider === 'openai') {
    const reqSpec = openaiSpeechRequest(options);
    const timeout = AbortSignal.timeout(OPENAI_REALTIME_TIMEOUT_MS);
    const signal = AbortSignal.any([options.signal, timeout]);
    try {
      signal.throwIfAborted();
      const pinned = await resolvePublic(reqSpec.url.hostname, signal);
      signal.throwIfAborted();
      const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const s = tls.connect({
          host: pinned.address,
          port: 443,
          servername: reqSpec.url.hostname,
          lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
        });
        const onAbort = () => {
          s.destroy();
          reject(new Error('Speech request aborted.'));
        };
        const cleanup = () => {
          signal.removeEventListener('abort', onAbort);
          s.removeListener('secureConnect', onConnect);
          s.removeListener('error', onError);
        };
        const onConnect = () => { cleanup(); resolve(s); };
        const onError = (err: Error) => { cleanup(); s.destroy(); reject(err); };
        signal.addEventListener('abort', onAbort, { once: true });
        s.once('secureConnect', onConnect);
        s.once('error', onError);
      });
      const audio = await runRealtimeSpeechSocket({
        socket,
        url: reqSpec.url,
        apiKey: options.apiKey,
        voice: reqSpec.voice,
        text: reqSpec.text,
        signal,
      });
      if (!looksLikeWav(audio.bytes)) throw new ApiRequestError('OpenAI returned invalid WAV audio.');
      return audio;
    } catch (error) {
      if (timeout.aborted && !options.signal.aborted) throw new ProviderUnavailableError('OpenAI speech request timed out.');
      if (options.signal.aborted) throw new Error('Speech request canceled.');
      if (error instanceof RealtimeSpeechError) throw mapRealtimeError(error);
      if (error instanceof ApiRequestError) throw error;
      throw new ProviderUnavailableError('OpenAI speech request failed.');
    }
  }

  const reqSpec = elevenLabsSpeechRequest(options);
  const company = 'ElevenLabs';
  const timeout = AbortSignal.timeout(TTS_TIMEOUT_MS);
  const signal = AbortSignal.any([options.signal, timeout]);
  try {
    signal.throwIfAborted();
    const pinned = await resolvePublic(reqSpec.url.hostname, signal);
    signal.throwIfAborted();
    return await new Promise<{ bytes: Buffer; mime: 'audio/mpeg' }>((resolve, reject) => {
      const req = https.request(reqSpec.url, {
        method: 'POST',
        headers: {
          'Accept-Encoding': 'identity',
          'User-Agent': 'fn-internet/0.1',
          'Content-Length': String(Buffer.byteLength(reqSpec.body)),
          ...reqSpec.headers,
        },
        signal,
        agent: false,
        family: pinned.family,
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      }, res => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.destroy();
          if (status === 401 || status === 403) reject(new ProviderRefusedError(`${company} rejected the API key. Check your key in Settings → API Providers.`, status));
          else if (status === 422) reject(new ProviderRefusedError(`${company} rejected the speech request parameters. Check the voice ID or text.`, status));
          else if (status === 402 || status === 429) reject(new ProviderBusyError(`${company} declined or rate-limited this request. Check your credits or plan limits.`, status));
          else if (status >= 400 && status < 500) reject(new ProviderRefusedError(`${company} returned HTTP ${status}.`, status));
          else reject(new ProviderUnavailableError(`${company} could not generate speech right now. You can retry.`));
          return;
        }
        collectIdentityResponse(res, {
          maxBytes: TTS_MAX_BYTES,
          encodingError: `${company} returned an unsupported response encoding.`,
          allowedTypes: ['audio/mpeg', 'audio/mp3', 'application/octet-stream'],
          contentTypeError: `${company} returned an unexpected audio content type.`,
          sizeError: `${company} audio response exceeds the 32 MB limit.`,
          interruptedError: `${company} audio response was interrupted.`,
        }, audio => {
          if (!looksLikeMp3(audio)) reject(new ApiRequestError(`${company} returned invalid MP3 audio.`));
          else resolve({ bytes: audio, mime: 'audio/mpeg' });
        }, reject);
      });
      req.setTimeout(TTS_TIMEOUT_MS, () => req.destroy(new ProviderUnavailableError(`${company} speech request timed out.`)));
      req.on('error', reject);
      req.end(reqSpec.body);
    });
  } catch (error) {
    if (timeout.aborted && !options.signal.aborted) throw new ProviderUnavailableError(`${company} speech request timed out.`);
    if (options.signal.aborted) throw new Error('Speech request canceled.');
    if (error instanceof ApiRequestError) throw error;
    throw new ProviderUnavailableError(`${company} speech request failed.`);
  }
};
