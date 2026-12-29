import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import type { Readable } from 'node:stream';
import { createGunzip, createInflate } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { RefusedError } from '../core/failures.js';
import { neverConnected } from './network.js';

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/**
 * A website's feed. Full-text blogs run larger than a page: 3 of 43 real feeds were over 2 MiB, up to 6.6 MB. The owner
 * raised this from 2 MiB on November 7, 2026. See docs/rss-search-plan.html.
 */
export const WEBSITE_FEED_BYTES = 8 * 1024 * 1024;
const ABSOLUTE_MAX_BYTES = 32 * 1024 * 1024;
/** A page says what feeds it has in its head. The longest seen in testing ended at 452 KB. */
export const PAGE_HEAD_BYTES = 1024 * 1024;
const PAGE_TYPES_READ_TO_HEAD = new Set(['text/html', 'application/xhtml+xml']);
/** Long-running shows publish large feeds. The check in check-podcast-search.mjs found them up to 27.2 MiB. */
export const PODCAST_FEED_BYTES = ABSOLUTE_MAX_BYTES;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;
// A larger allowance gets longer to arrive, at no less than about 512 KB a second.
const MIN_BYTES_PER_MS = 512;

export interface FeedFetchOptions {
  signal: AbortSignal;
  etag?: string;
  lastModified?: string;
  /** Trusted connector policy; never taken from source configuration. Clamped to the largest a connector can ask for. */
  maxBytes?: number;
  /**
   * Planning, which reads an address that may be a page or a feed. It asks for HTML too, and reads a page only as far as
   * its head, or its first megabyte, so a page's size can't stop it. Anything else is read as a feed.
   */
  page?: boolean;
}

export interface FeedResponse {
  status: number;
  body: string;
  url: string;
  etag?: string;
  lastModified?: string;
  /** A page read in `page` mode that stopped at its head or its first megabyte. */
  partial?: boolean;
}

export type FeedFetcher = (url: string, options: FeedFetchOptions) => Promise<FeedResponse>;

/** How long a feed of this allowance can take. A stalled connection still ends sooner, on the idle timeout. */
export function feedDeadlineMs(maxBytes: number): number {
  return Math.max(TIMEOUT_MS, Math.ceil(maxBytes / MIN_BYTES_PER_MS));
}

export function feedByteLimit(value = DEFAULT_MAX_BYTES): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Feed byte limit must be a positive integer.');
  return Math.min(value, ABSOLUTE_MAX_BYTES);
}

export class FeedTooLargeError extends Error {}

export function feedSizeError(maxBytes: number): Error {
  const size = maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MB` : `${maxBytes} bytes`;
  return new FeedTooLargeError(`Feed exceeds the ${size} response limit.`);
}

/** Only globally routable unicast addresses may be fetched, including mapped IPv4. */
export function isPublicAddress(address: string): boolean {
  try {
    const parsed = ipaddr.process(address);
    return parsed.range() === 'unicast';
  } catch {
    return false;
  }
}

function hostIsPublicCandidate(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (ipaddr.isValid(host)) return isPublicAddress(host);
  return host.includes('.') && !/(^|\.)(localhost|local|internal|home|test|invalid|example)$/.test(host);
}

export function parseFeedUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !hostIsPublicCandidate(url.hostname)) {
    throw new Error('Feed URL must be public HTTPS without credentials or a fragment.');
  }
  return url;
}

/** What can be opened or read as a page. A bare name means https. */
export function parsePageUrl(value: string): URL {
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !hostIsPublicCandidate(url.hostname)) {
    throw new RefusedError('Only public web addresses can be opened.');
  }
  return url;
}

/** Article links are displayed, never fetched by this helper. */
export function articleUrl(value: unknown, base: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 4_096) return undefined;
  try {
    const url = new URL(value.trim(), base);
    if (url.href.length > 4_096 || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || !hostIsPublicCandidate(url.hostname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function safeHeader(value: string | undefined): string | undefined {
  return value && value.length <= 1_024 && !/[\r\n\x00]/.test(value) ? value : undefined;
}

export interface PublicAddress { address: string; family: number }

/** Pick the primary validated address plus the first validated address of the alternate IP family (e.g. IPv4 fallback for broken IPv6). */
export function addressCandidates(addresses: readonly PublicAddress[]): PublicAddress[] {
  const first = addresses[0];
  if (!first) return [];
  const alternate = addresses.find(entry => entry.family !== first.family);
  return alternate ? [first, alternate] : [first];
}

export async function resolvePublicCandidates(
  hostname: string,
  signal: AbortSignal,
  options: { allowLiteral?: boolean; abortError?: () => Error; nonPublicError?: () => Error } = {},
): Promise<PublicAddress[]> {
  signal.throwIfAborted();
  const host = hostname.replace(/^\[|\]$/g, '');
  const literal = options.allowLiteral !== false && ipaddr.isValid(host);
  const resolve = literal
    ? Promise.resolve([{ address: host, family: ipaddr.parse(host).kind() === 'ipv4' ? 4 : 6 }])
    : dns.lookup(host, { all: true, verbatim: true });
  let abort: (() => void) | undefined;
  try {
    const addresses = await Promise.race([
      resolve,
      new Promise<never>((_, reject) => {
        abort = () => reject(options.abortError ? options.abortError() : (signal.reason ?? new Error('Feed request aborted.')));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
    // Reject mixed public/private responses rather than letting address choice change the boundary.
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
      throw options.nonPublicError ? options.nonPublicError() : new Error('Feed host resolves to a non-public address.');
    }
    return addressCandidates(addresses);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export async function withAddressFallback<T>(
  candidates: readonly PublicAddress[],
  signal: AbortSignal,
  attempt: (pinned: PublicAddress) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  // Once an address may have received the request, that's what the failure says, whatever happens at the next one.
  let sent: { error: unknown } | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      return await attempt(candidates[i]!);
    } catch (error) {
      lastError = error;
      if (!sent && !neverConnected(error)) sent = { error };
      const preResponse = Boolean(error && typeof error === 'object' && 'preResponse' in error && (error as { preResponse?: boolean }).preResponse);
      if (!preResponse || signal.aborted || i + 1 >= candidates.length) throw sent && neverConnected(error) ? sent.error : error;
    }
  }
  throw lastError;
}

export async function resolvePublic(hostname: string, signal: AbortSignal): Promise<PublicAddress> {
  return (await resolvePublicCandidates(hostname, signal))[0]!;
}

const REACH_TIMEOUT_MS = 5_000;
const HAPPY_EYEBALLS_DELAY_MS = 250;

function parseReachTarget(target: string): { hostname: string; port: number } {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(target);
  if (bracketed) return { hostname: bracketed[1]!, port: bracketed[2] ? Number(bracketed[2]) : 443 };
  const sep = target.lastIndexOf(':');
  if (sep > 0 && target.indexOf(':') === sep && /^\d+$/.test(target.slice(sep + 1))) {
    const port = Number(target.slice(sep + 1));
    if (port >= 1 && port <= 65_535) return { hostname: target.slice(0, sep), port };
  }
  return { hostname: target, port: 443 };
}

/** Opens a connection to a public host (and optional custom port) and closes it again. Nothing is sent. Races IPv6/IPv4 so blackholed IPv6 never blocks IPv4. */
async function connects(target: string, signal: AbortSignal): Promise<true> {
  const { hostname, port } = parseReachTarget(target);
  const candidates = await resolvePublicCandidates(hostname, signal);
  return new Promise<true>((resolve, reject) => {
    const sockets: net.Socket[] = [];
    let settled = false;
    let remaining = candidates.length;
    let startedSecond = candidates.length <= 1;
    let stagger: ReturnType<typeof setTimeout> | undefined;
    let lastError: unknown;
    const cleanup = () => {
      clearTimeout(stagger);
      signal.removeEventListener('abort', onAbort);
      for (const socket of sockets) { if (!socket.destroyed) socket.destroy(); }
    };
    const done = (ok: boolean, error?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (ok) resolve(true);
      else reject(error ?? new Error('Host unreachable.'));
    };
    const onAbort = () => done(false, signal.reason ?? new Error('Probe aborted.'));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    const startSecond = () => {
      if (startedSecond || settled) return;
      startedSecond = true;
      clearTimeout(stagger);
      launch(candidates[1]!);
    };
    const launch = (pinned: PublicAddress) => {
      if (settled) return;
      const socket = net.connect({ host: pinned.address, port, family: pinned.family, signal });
      sockets.push(socket);
      socket.once('connect', () => done(true));
      socket.once('error', error => {
        socket.destroy();
        lastError = error;
        remaining -= 1;
        if (!startedSecond) startSecond();
        else if (remaining <= 0) done(false, lastError);
      });
    };
    launch(candidates[0]!);
    if (!startedSecond) {
      stagger = setTimeout(startSecond, HAPPY_EYEBALLS_DELAY_MS);
      stagger.unref?.();
    }
  });
}

/** Whether any of these hosts can be connected to, all asked at once. When none can, this computer looks offline. */
export async function anyReachable(hostnames: readonly string[]): Promise<boolean> {
  const done = new AbortController();
  const signal = AbortSignal.any([done.signal, AbortSignal.timeout(REACH_TIMEOUT_MS)]);
  try { return await Promise.any(hostnames.map(hostname => connects(hostname, signal))); }
  catch { return false; }
  finally { done.abort(); }
}

interface HttpResult extends Omit<FeedResponse, 'body'> { body: Buffer; location?: string; contentType?: string }

function requestOnce(url: URL, pinned: PublicAddress, options: FeedFetchOptions, accept: string, maxBytes: number): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let gotResponse = false;
    let settled = false;
    const fail = (error: Error, canFallback = false) => {
      if (settled) return;
      settled = true;
      if (canFallback) (error as Error & { preResponse?: boolean }).preResponse = true;
      reject(error);
    };
    const succeed = (value: HttpResult) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const headers: Record<string, string> = {
      Accept: accept,
      'Accept-Encoding': 'identity',
      'User-Agent': 'fn-internet/0.1 RSS Reader',
    };
    const etag = safeHeader(options.etag);
    const lastModified = safeHeader(options.lastModified);
    if (etag) headers['If-None-Match'] = etag;
    if (lastModified) headers['If-Modified-Since'] = lastModified;
    const req = https.request(url, {
      method: 'GET', headers, signal: options.signal, agent: false,
      family: pinned.family,
      // Keep the original hostname for TLS validation while connecting only to the checked address.
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
    }, res => {
      gotResponse = true;
      const status = res.statusCode ?? 0;
      const response: HttpResult = {
        status, body: Buffer.alloc(0), url: url.href, contentType: res.headers['content-type']?.split(';')[0]?.trim().toLowerCase(),
        etag: safeHeader(res.headers.etag),
        lastModified: safeHeader(res.headers['last-modified']),
        location: res.headers.location,
      };
      if (status === 304 || [301, 302, 303, 307, 308].includes(status)) {
        res.destroy();
        succeed(response);
        return;
      }
      if (status !== 200) {
        res.destroy();
        fail(new Error(`Feed returned HTTP ${status}.`));
        return;
      }
      if (String(res.headers['cf-mitigated'] ?? '').toLowerCase() === 'challenge' || String(res.headers['x-datadome'] ?? '').toLowerCase() === 'protected') {
        res.destroy();
        fail(new Error('Page returned a challenge.'));
        return;
      }
      const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
      if (!['identity', 'gzip', 'x-gzip', 'deflate'].includes(encoding)) {
        res.destroy();
        fail(new Error('Feed server ignored the uncompressed response request.'));
        return;
      }
      // A page is read only to its head, so its stated length doesn't matter. Anything else is held to the limit.
      const headOnly = options.page === true && PAGE_TYPES_READ_TO_HEAD.has(response.contentType ?? '');
      if (!headOnly && Number(res.headers['content-length']) > maxBytes) {
        res.destroy();
        fail(feedSizeError(maxBytes));
        return;
      }
      const headLimit = Math.min(PAGE_HEAD_BYTES, maxBytes);
      const chunks: Buffer[] = [];
      let bytes = 0;
      let wireBytes = 0;
      let finished = false;
      // The end of the last chunk, so a closing tag split between two chunks is still found. Latin-1 keeps one character per byte.
      let tail = '';
      let stream: Readable = res;
      if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') {
        const decoder = encoding === 'deflate' ? createInflate() : createGunzip();
        res.on('data', (chunk: Buffer) => {
          wireBytes += chunk.length;
          if (!headOnly && wireBytes > maxBytes) {
            fail(feedSizeError(maxBytes));
            decoder.destroy();
            res.destroy();
          }
        });
        res.on('error', error => { decoder.destroy(); fail(error instanceof Error ? error : new Error('Feed response failed.')); });
        res.on('aborted', () => { decoder.destroy(); fail(new Error('Feed response was interrupted.')); });
        stream = res.pipe(decoder);
      }
      const stopStreams = () => {
        if (stream !== res) stream.destroy();
        res.destroy();
      };
      const finish = (end: number) => {
        finished = true;
        // Before the destroy, which would otherwise report this as an interrupted response.
        succeed({ ...response, body: Buffer.concat(chunks).subarray(0, end), partial: true });
        stopStreams();
      };
      stream.on('data', (chunk: Buffer) => {
        if (finished || settled) return;
        if (headOnly) {
          const before = bytes - tail.length;
          const text = tail + chunk.toString('latin1');
          const found = text.toLowerCase().indexOf('</head');
          chunks.push(chunk);
          bytes += chunk.length;
          if (found >= 0 && before + found <= headLimit) { finish(before + found); return; }
          if (bytes >= headLimit) { finish(headLimit); return; }
          tail = text.slice(-6);
          return;
        }
        bytes += chunk.length;
        if (bytes > maxBytes) {
          // Before the destroy, which would otherwise report this as an interrupted response.
          fail(feedSizeError(maxBytes));
          stopStreams();
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', error => { stopStreams(); fail(error instanceof Error ? error : new Error('Feed response failed.')); });
      if (stream === res) res.on('aborted', () => fail(new Error('Feed response was interrupted.')));
      stream.on('end', () => succeed({ ...response, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('Feed request timed out.')));
    req.on('error', error => fail(error instanceof Error ? error : new Error('Feed request failed.'), !gotResponse));
    req.end();
  });
}

async function request(url: URL, options: FeedFetchOptions, accept: string): Promise<HttpResult> {
  const maxBytes = feedByteLimit(options.maxBytes);
  const candidates = await resolvePublicCandidates(url.hostname, options.signal);
  options.signal.throwIfAborted();
  return withAddressFallback(candidates, options.signal, pinned => requestOnce(url, pinned, options, accept, maxBytes));
}

async function fetchResource(value: string, options: FeedFetchOptions, accept: string): Promise<HttpResult> {
  const maxBytes = feedByteLimit(options.maxBytes);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(feedDeadlineMs(maxBytes))]);
  let url = parseFeedUrl(value);
  for (let redirects = 0; ; redirects++) {
    signal.throwIfAborted();
    const result = await request(url, { ...options, signal, maxBytes }, accept);
    if (![301, 302, 303, 307, 308].includes(result.status)) return result;
    if (redirects >= MAX_REDIRECTS) throw new Error('Feed exceeded the redirect limit.');
    if (!result.location) throw new Error('Feed redirect has no destination.');
    const next = parseFeedUrl(new URL(result.location, url).href);
    // Cache validators are specific to a resource and must not cross origins.
    if (next.origin !== url.origin) options = { signal: options.signal, ...(options.page ? { page: true } : {}) };
    url = next;
  }
}

const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9';
// Some sites refuse a request that can't take HTML, and some send a feed to one that prefers feeds, which is fine here.
const PAGE_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, application/xhtml+xml;q=0.8';

export const fetchFeed: FeedFetcher = async (value, options) => {
  const response = await fetchResource(value, options, options.page ? PAGE_ACCEPT : FEED_ACCEPT);
  const { contentType: _type, location: _location, ...feed } = response;
  return { ...feed, body: response.body.toString('utf8') };
};

export interface PageResponse { url: string; body: string; contentType: string }
export type PageFetcher = (url: string, signal: AbortSignal) => Promise<PageResponse>;
const PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml', 'text/plain']);

/** A public page as anyone would get it: no cookies or sign-in, inside the same boundary as feeds. */
export const fetchPage: PageFetcher = async (value, signal) => {
  const response = await fetchResource(value, { signal, maxBytes: DEFAULT_MAX_BYTES }, 'text/html, application/xhtml+xml, text/plain;q=0.9');
  if (response.status !== 200 || !PAGE_TYPES.has(response.contentType ?? '')) throw new Error('Page is not text that can be read.');
  return { url: response.url, body: response.body.toString('utf8'), contentType: response.contentType! };
};

export interface ImageResponse { body: Buffer; contentType: string }
export type ImageFetcher = (url: string, signal: AbortSignal) => Promise<ImageResponse>;

export class ImageTooLargeError extends Error {
  constructor(message = 'Image exceeds the size limit.') { super(message); this.name = 'ImageTooLargeError'; }
}

export class ImageUnsupportedFormatError extends Error {
  constructor(message = 'Image format is not supported.') { super(message); this.name = 'ImageUnsupportedFormatError'; }
}

export const MODEL_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ModelImageMimeType = typeof MODEL_IMAGE_TYPES[number];
const MODEL_IMAGE_TYPE_SET: ReadonlySet<string> = new Set(MODEL_IMAGE_TYPES);
/** Maximum raw image size forwarded to a vision model (~4.67 MiB base64, safely under provider 5 MiB limits). */
export const MAX_AGENT_IMAGE_BYTES = 3_500_000;

export function isModelImageType(type: string | undefined): type is ModelImageMimeType {
  return typeof type === 'string' && MODEL_IMAGE_TYPE_SET.has(type);
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** What a picture really is, read from its first bytes, or undefined when it isn't one of the formats the app shows. */
export function rasterType(b: Buffer): 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'image/avif' | undefined {
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (b.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp' && ['avif', 'avis'].includes(b.subarray(8, 12).toString('ascii'))) return 'image/avif';
  return undefined;
}

export function validRasterBytes(type: string | undefined, b: Buffer): boolean {
  return type !== undefined && rasterType(b) === type;
}

// Some servers call a picture by the wrong name: several podcast hosts send a show's JPEG artwork as image/png or
// image/jpg. So a picture's bytes say what it is, and that is the type it's kept and served as. Only a response that says
// it's a picture, or plain bytes, or nothing, is read at all, and anything whose bytes aren't one of the formats above,
// SVG and HTML included, is still refused.
const BYTES_TYPES: ReadonlySet<string> = new Set(['application/octet-stream', 'binary/octet-stream']);
const pictureIn = (label: string | undefined, body: Buffer) => !label || label.startsWith('image/') || BYTES_TYPES.has(label) ? rasterType(body) : undefined;
// The names a format a model takes goes by, so a response with one of them and other bytes is a broken picture, not
// one in a format it can't take.
const MODEL_TYPE_NAMES: ReadonlySet<string> = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/gif', 'image/webp']);

const isSizeError = (error: unknown) => error instanceof ImageTooLargeError || (error instanceof Error && /exceeded the .+ size limit|too large/i.test(error.message));

/** Public raster images use the same DNS pinning, redirect, cancellation and size boundary as feeds. */
export const fetchImage: ImageFetcher = async (value, signal) => {
  let response: HttpResult;
  try {
    response = await fetchResource(value, { signal, maxBytes: 4 * 1024 * 1024 }, 'image/avif,image/webp,image/png,image/jpeg,image/gif');
  } catch (error) {
    if (isSizeError(error)) throw new ImageTooLargeError();
    throw error;
  }
  if (response.status !== 200) throw new Error('Image response failed.');
  const type = pictureIn(response.contentType, response.body);
  if (!type) throw new ImageUnsupportedFormatError('Image response is not a supported raster image.');
  return { body: response.body, contentType: type };
};

/** Same boundary as `fetchImage`, asking CDNs for model-supported raster formats (no AVIF) within the agent byte cap. */
export const fetchModelImage: ImageFetcher = async (value, signal) => {
  let response: HttpResult;
  try {
    response = await fetchResource(value, { signal, maxBytes: MAX_AGENT_IMAGE_BYTES }, 'image/webp,image/png,image/jpeg,image/gif');
  } catch (error) {
    if (isSizeError(error)) throw new ImageTooLargeError();
    throw error;
  }
  if (response.status !== 200) throw new Error('Image response failed.');
  const type = pictureIn(response.contentType, response.body);
  if (isModelImageType(type)) return { body: response.body, contentType: type };
  if (type || (response.contentType?.startsWith('image/') && !MODEL_TYPE_NAMES.has(response.contentType))) throw new ImageUnsupportedFormatError();
  throw new Error('Image response is not a valid raster image.');
};
