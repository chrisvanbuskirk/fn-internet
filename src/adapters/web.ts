#!/usr/bin/env node
import { AudioMissing, AudioRangeError, PodcastClipBusy, PodcastError } from '../core/podcasts.js';
import { StringDecoder } from 'node:string_decoder';
import { createHash, randomBytes } from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import sea from 'node:sea';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createAgent, createService, defaultDataDir, type InternetService } from '../index.js';
import { AccountError } from '../core/accounts.js';
import { CredentialDamaged, CredentialStore, CredentialsUnavailable, PlainFilesNotOffered, PrivateLockBusy } from '../core/credentials.js';
import { syncOutcome, ChangesError, EditionError, HomeChoiceError, RequestKeyError, SiteBusy, SiteTermsUnread } from '../core/service.js';
import { checkSiteBrowser, SiteError } from '../core/site-browser.js';
import { MORE_LIMIT } from '../core/home.js';
import { holdLibrary, HomeConflict } from '../core/store.js';
import { AgentRequestError, agentTokenMatches, createAgentToken, type Agent } from '../core/agent.js';
import { DeviceError, type Device } from '../core/devices.js';
import { KeyCheckError } from '../core/key-check.js';
import { ApiRequestError, ProviderBusyError, ProviderRefusedError, ProviderUnavailableError } from '../connectors/api-http.js';
import { ClientLogin, LoginPageError, LoginTokenError } from '../core/client-login.js';
import { DirectorySearchError, type DirectorySearchInput, type DirectoryTopInput } from '../core/directory-search.js';
import { POST_IMAGE_SLOTS } from '../core/posts.js';
import { InboxConflict } from '../core/inbox.js';
import { WhisperModelError } from '../core/whisper-models.js';
import { modelsFolder, transcriptionTools } from '../core/podcast-transcripts.js';
import { transcribeRequest } from '../core/podcast-types.js';
import { errorCodeFor, type ErrorCode } from '../core/types.js';
import { AgentCliDetector, validateAgentCliPath, type AgentCliPaths } from '../core/agent-clis.js';
import { AgentCliReleases, installedClis, withUpkeep } from '../core/agent-cli-releases.js';
import { isProviderKey } from '../core/providers.js';
import { checkFeedReader, serveFeedRead, stopFeedReads } from '../connectors/feed-reader.js';
import { checkKeyStore } from '../core/keystore.js';
import { parseRefreshHours, RefreshScheduler } from '../core/schedule.js';
import { AutomationScheduler } from '../core/automations.js';
import { xFeedSettings } from '../core/x-feed.js';
import { refuseIfServedElsewhere } from './installed-jobs.js';

const MAX_BODY_BYTES = 16 * 1024;
/** Notes allow up to 12,000 characters, which can reach ~48 KB in UTF-8 (e.g. CJK or emoji). */
const MAX_NOTE_BODY_BYTES = 64 * 1024;
/** The version of server-assets/openapi.json this server answers to. `test/api-contract.test.mjs` keeps them equal. */
export const CONTRACT_VERSION = '1.75.0';
/**
 * Features a client may need to look for before using them, by a name that never changes. Within v1 a name is only
 * ever added, so a client built for a newer server can tell what an older one lacks. The contract says what each means.
 */
export const CAPABILITIES = ['sign-in', 'sign-in.refresh-grace', 'changes', 'changed-at', 'error-codes', 'idempotency-key', 'edition-kept', 'media-links', 'changes.chats', 'pages.after', 'bluesky.starter-packs', 'podcasts.queue', 'podcasts.local-transcripts', 'podcasts.transcript-search', 'podcasts.transcript-search.after', 'podcasts.moment-citations', 'podcasts.playback-preferences', 'podcasts.chapters-and-ads', 'podcasts.clips', 'podcasts.discovery-alerts', 'podcasts.reviewed-markers', 'podcasts.prefer-local-transcripts', 'podcasts.private-audio-links', 'podcasts.sponsor-skipping', 'item-text', 'collection-log', 'item-text.whole', 'items.mark-read', 'items.save-url', 'sources.folders', 'items.comments', 'chats.origin', 'items.references', 'items.related', 'notes.audio'] as const;
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
// Long enough for a store that answers at once. One waiting on a person carries on after the server has started.
const CREDENTIALS_WAIT_MS = 5_000;
// A person is there, and may have a prompt to answer.
const MIGRATE_WAIT_MS = 120_000;
const noteBody = z.object({ title: z.string(), body: z.string() }).strict();
// The app is the interface. These are a server identity page, the policy notices provider
// consoles link to, and the API contract.
const assets = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/privacy', { file: 'privacy.html', type: 'text/html; charset=utf-8' }],
  ['/terms', { file: 'terms.html', type: 'text/html; charset=utf-8' }],
  ['/notice.css', { file: 'notice.css', type: 'text/css; charset=utf-8' }],
  ['/api/openapi.json', { file: 'openapi.json', type: 'application/json; charset=utf-8' }],
]);
const pendingRequests = new WeakMap<Server, Set<Promise<void>>>();
const schedulers = new WeakMap<Server, RefreshScheduler>();
/** Reads watched conversations again, where the app's own schedule runs. */
const watchTimers = new WeakMap<Server, NodeJS.Timeout>();
const automationSchedulers = new WeakMap<Server, AutomationScheduler>();
const releaseChecks = new WeakMap<Server, () => void>();
const podcastWorkers = new WeakMap<Server, InternetService['podcasts']>();
/** The service behind each server, so the app's browser can be closed when the server stops. */
const siteServices = new WeakMap<Server, InternetService>();
const agents = new WeakMap<Server, Agent>();
const LAUNCH_TICKET_MS = 10 * 60_000;
const MAX_LAUNCH_TICKETS = 8;

export interface WebServerOptions {
  /** Trusted local asset directory for tests/packaging; never read from an HTTP request. */
  assetsDirectory?: string;
  /** Exact HTTPS origin exposed by Tailscale Serve. The backend still binds loopback only. */
  tailscaleOrigin?: string;
  /** When set, non-local tailnet requests must carry a matching `Tailscale-User-Login` header from Tailscale Serve. */
  tailscaleUser?: string;
  /** Exact origins of the fn internet app's own window, permitted to call this API. */
  appOrigins?: string[];
  /** Local hours for the built-in refresh. Omit to leave scheduling to another process. */
  refreshHours?: number[];
  /** Application version reported by the server information endpoint. */
  version?: string;
  /** Checks for installed agent CLIs. Omit on a server that should not run them. */
  agentClis?: Pick<AgentCliDetector, 'status' | 'refresh'>;
  /** Which releases of each installed CLI exist. It reads npm's public registry, and never installs anything. */
  agentCliReleases?: Pick<AgentCliReleases, 'check' | 'describe' | 'startDaily'>;
  /** The on-board agent and the per-launch token its routes require. Only the desktop app sets this. */
  agent?: { service: Agent; token: string };
  /** Private desktop pipe. Only the waiting request's ID goes to the menu bar. */
  onPendingSignIn?: (id: string | null) => void;
}

/** The webview's fixed origin on this platform. Tauri uses a different scheme on Windows. */
export function desktopAppOrigin(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'http://tauri.localhost' : 'tauri://localhost';
}

function appOrigin(value: string): string {
  if (['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'].includes(value)) return value;
  // A development window is served by a local bundler. Nothing else may call across origins.
  if (/^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(value)) return value;
  throw new Error('App origin must be a fn internet webview or a loopback development origin.');
}

function tailscaleOrigin(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid Tailscale origin.'); }
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Tailscale origin must be an HTTPS ts.net origin without a path.');
  }
  return url;
}

/** An answer other than success. `code` is for a program and `field` names what was wrong, when that's known. */
class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code: ErrorCode = errorCodeFor(status), readonly extra: { allow?: string; field?: string } = {}) { super(message); }
}

/** The dotted path of what a schema refused first, such as `shows.0.name`, or nothing when it was the whole body. */
function fieldOf(error: z.ZodError): string | undefined {
  const issue = error.issues[0];
  if (!issue) return undefined;
  const path = [...issue.path, ...(issue.code === 'unrecognized_keys' ? issue.keys.slice(0, 1) : [])].map(String).join('.');
  return path || undefined;
}

function securityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
}

/** Where an answer goes as well as to the caller: the store, for a change sent with an `Idempotency-Key`. */
const answerKeepers = new WeakMap<ServerResponse, (status: number, value: unknown) => void>();
/** A chat message sent with a key, kept once its answer has started, because that's when it starts to cost. */
const turnKeepers = new WeakMap<ServerResponse, (started: { chatId: string; messageId: string }) => void>();
/** A body read early, to match a key against, for the route to read again. */
const readBodies = new WeakMap<IncomingMessage, Record<string, unknown>>();
const CHAT_MESSAGES = /^\/api\/agent\/(?:chats\/[^/]+\/)?messages$/;
const MEDIA_LINK = /^\/api\/media\/[^/]+$/;
/**
 * Changes that take no `Idempotency-Key`, because the library must never keep what they carry: a secret in the body, a
 * one-use ticket or pairing code in the answer, or a device's sign-in. And an import, which is too big to compare.
 */
const UNKEYED = /^\/api\/(?:credentials(?:\/.+)?|accounts\/[^/]+\/(?:client|built-in|authorize)|agent\/sending\/mastodon|agent\/devices(?:\/.+)?|agent\/chats\/import)$/;

function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const keep = answerKeepers.get(res);
  answerKeepers.delete(res);
  turnKeepers.delete(res);
  // Keeping the answer can't stop it reaching the caller. A key that wasn't kept only means a retry runs again.
  if (keep) { try { keep(status, value); } catch { /* Not kept. */ } }
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function fail(res: ServerResponse, error: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  let status = 500;
  let message = 'The local server could not complete this request.';
  let code: ErrorCode = 'internal';
  let field: string | undefined;
  if (error instanceof HttpError) {
    status = error.status;
    message = error.message;
    code = error.code;
    field = error.extra.field;
    if (error.extra.allow) res.setHeader('Allow', error.extra.allow);
  } else if (error instanceof z.ZodError) {
    status = 400;
    message = 'Invalid request. Check the supplied fields and values.';
    code = 'invalid_request';
    field = fieldOf(error);
  } else if (error instanceof URIError) {
    status = 400;
    message = 'Invalid request. Check the supplied fields and values.';
    code = 'invalid_request';
  } else if (error instanceof PodcastClipBusy) {
    status = 409; code = 'busy'; message = error.message;
  } else if ((error instanceof PodcastError || error instanceof WhisperModelError) && error.code) {
    // Read again, make room, wait, or set something up, so a client can tell these from a malformed request.
    status = 409; code = error.code; message = error.message;
  } else if (error instanceof AccountError || error instanceof PodcastError || error instanceof WhisperModelError || error instanceof ChangesError || error instanceof EditionError) {
    status = 400;
    message = error.message;
    code = 'invalid_request';
    if (error instanceof ChangesError) field = 'since';
    if (error instanceof EditionError) field = 'date';
  } else if (error instanceof AudioMissing) {
    status = 404;
    message = error.message;
    code = 'not_found';
  } else if (error instanceof AudioRangeError) {
    status = 416;
    message = error.message;
    code = 'range_not_satisfiable';
    res.setHeader('Content-Range', `bytes */${error.size}`);
  } else if (error instanceof CredentialsUnavailable || error instanceof PrivateLockBusy) {
    status = 503;
    message = error.message;
    code = 'unavailable';
  } else if (error instanceof CredentialDamaged) {
    status = 409;
    message = error.message;
    code = 'conflict';
  } else if (error instanceof Error && /^(Source|Item|Note) not found\./.test(error.message)) {
    status = 404;
    message = error.message.startsWith('Source') ? 'Source not found.' : error.message.startsWith('Note') ? 'Note not found.' : 'Item not found.';
    code = 'not_found';
  } else if (error instanceof Error && error.message.startsWith('Unknown connector.')) {
    status = 400;
    message = 'Unknown connector.';
    code = 'invalid_request';
    field = 'connectorId';
  }
  // A rejected upload must not leave a persistent connection waiting for its body.
  if ([400, 403, 413, 415].includes(status)) res.setHeader('Connection', 'close');
  json(res, status, { error: message, code, ...(field ? { field } : {}) });
}

function requestUrl(req: IncomingMessage, server: Server, tailOrigin?: URL, appOrigins: ReadonlySet<string> = new Set()): URL {
  const address = server.address();
  if (!address || typeof address === 'string') throw new HttpError(503, 'Local server is not ready.');
  if (address.address !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1') {
    throw new HttpError(403, 'This server accepts loopback connections only.', 'origin_refused');
  }
  const portSuffix = address.port === 80 ? '' : `:${address.port}`;
  const host = req.headers.host?.toLowerCase();
  const validHosts = new Set([`127.0.0.1${portSuffix}`, `localhost${portSuffix}`]);
  if (address.port === 80) { validHosts.add('127.0.0.1:80'); validHosts.add('localhost:80'); }
  if (tailOrigin) validHosts.add(tailOrigin.host);
  const hostCount = req.rawHeaders.filter((_, index) => index % 2 === 0 && req.rawHeaders[index]?.toLowerCase() === 'host').length;
  if (!host || !validHosts.has(host) || hostCount !== 1) throw new HttpError(403, 'Only the local server origin is allowed.', 'origin_refused');
  // A link from another site, or an Android Custom Tab launched from our app, may open an entry page or sign-in page,
  // but must never fetch the private API.
  const topLevelDoc = req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
  const entryNavigation = topLevelDoc && (
    ((req.method === 'GET' || req.method === 'HEAD') &&
      (['/', '/privacy', '/terms', '/api/v1/openapi.json', '/api/openapi.json'].includes(req.url ?? '') ||
        /^\/api\/v1\/accounts\/(?:x|youtube)\/callback(?:\?|$)/.test(req.url ?? ''))) ||
    (req.method === 'GET' && /^\/oauth\/authorize(?:\/wait)?(?:\?|$)/.test(req.url ?? ''))
  );
  const fromApp = req.headers.origin !== undefined && appOrigins.has(req.headers.origin);
  if (req.headers['sec-fetch-site'] === 'cross-site' && !entryNavigation && !fromApp) throw new HttpError(403, 'Cross-site requests are not allowed.', 'origin_refused');
  const expectedOrigin = tailOrigin?.host === host ? tailOrigin.origin : new URL(`http://${host}`).origin;
  if (req.headers.origin !== undefined && req.headers.origin !== expectedOrigin && !fromApp) {
    throw new HttpError(403, 'Request origin does not match this local server.', 'origin_refused');
  }
  const raw = req.url ?? '';
  const rawPath = raw.split('?')[0]!;
  // Inspect the original path before URL parsing can normalize dot segments.
  if (!raw.startsWith('/') || raw.startsWith('//') || rawPath.includes('\\') || /%(?:2e|2f|5c)/i.test(rawPath) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(rawPath)) {
    throw new HttpError(404, 'Not found.');
  }
  return new URL(raw, expectedOrigin);
}

function method(req: IncomingMessage, allowed: string[]): void {
  if (!allowed.includes(req.method ?? '')) throw new HttpError(405, 'Method not allowed.', 'method_not_allowed', { allow: allowed.join(', ') });
}

function query(url: URL, allowed: string[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(values, key)) throw new HttpError(400, 'Unknown or repeated query parameter.', 'unknown_parameter', { field: key });
    values[key] = value;
  }
  return values;
}

function integer(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new HttpError(400, `${name} must be an integer between ${min} and ${max}.`, 'invalid_request', { field: name });
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new HttpError(400, `${name} must be an integer between ${min} and ${max}.`, 'invalid_request', { field: name });
  return number;
}

function boolean(value: string | undefined, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value !== 'true' && value !== 'false') throw new HttpError(400, `${name} must be true or false.`, 'invalid_request', { field: name });
  return value === 'true';
}


// Fixed text only: provider errors, codes, tokens and state never reach this page.
function accountResultPage(res: ServerResponse, provider: string, connected: boolean): void {
  const name = provider === 'x' ? 'X' : 'YouTube';
  const heading = connected ? `${name} is connected.` : `${name} did not connect.`;
  const copy = connected ? 'You can close this tab and go back to fn internet.' : 'Go back to fn internet, check its app setup, and try again.';
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading}</title><link rel="stylesheet" href="/notice.css"></head><body><main><h1>${heading}</h1><p class="intro">${copy}</p></main></body></html>`;
  res.writeHead(connected ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

/**
 * The page a device's browser shows while its sign-in waits to be approved here. It has no script: it loads itself
 * again every few seconds. The device's name is the client's own words, so it's escaped, and nothing else on the page
 * comes from the request.
 */
function loginPage(res: ServerResponse, status: number, heading: string, lines: string[], extra: { refresh?: number; code?: string; scopes?: string[] } = {}): void {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${extra.refresh ? `<meta http-equiv="refresh" content="${extra.refresh}">` : ''}<title>${escapeHtml(heading)}</title><link rel="stylesheet" href="/notice.css"></head><body><main><h1>${escapeHtml(heading)}</h1>${lines.map(line => `<p class="intro">${escapeHtml(line)}</p>`).join('')}${extra.code ? `<p class="check-code">${escapeHtml(extra.code)}</p>` : ''}${extra.scopes?.length ? `<h2>It will be able to</h2><ul>${extra.scopes.map(scope => `<li>${escapeHtml(scope)}</li>`).join('')}</ul>` : ''}</main></body></html>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/** A sign-in's own request body, as the specification has it: a form, with no JSON and no header of ours. */
async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') throw new LoginTokenError('invalid_request', 'Send application/x-www-form-urlencoded.', 415);
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new LoginTokenError('invalid_request', 'Encoded request bodies are not supported.', 415);
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) throw new LoginTokenError('invalid_request', 'The body exceeds the 16 KB limit.', 413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new LoginTokenError('invalid_request', 'The body exceeds the 16 KB limit.', 413);
    chunks.push(chunk);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  // A field sent twice could be read one way here and another way by something in between.
  if (new Set(form.keys()).size !== [...form.keys()].length) throw new LoginTokenError('invalid_request', 'A field was sent twice.');
  return form;
}

const LOGIN_COOKIE = 'fn_login';
function loginCookie(req: IncomingMessage): string | undefined {
  return (req.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${LOGIN_COOKIE}=`))?.slice(LOGIN_COOKIE.length + 1);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const early = readBodies.get(req);
  if (early) return early;
  if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Mutation requests require application/json.');
  }
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new HttpError(415, 'Encoded request bodies are not supported.');
  const limitLabel = `${Math.round(limit / 1024)} KB`;
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, `JSON body exceeds the ${limitLabel} limit.`);
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const error = (cause: Error) => { if (!done) { done = true; reject(cause); } };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) { error(new HttpError(413, `JSON body exceeds the ${limitLabel} limit.`)); return; }
      chunks.push(chunk);
    });
    req.on('error', () => error(new HttpError(400, 'Could not read the request body.')));
    req.on('aborted', () => error(new HttpError(400, 'Request body was interrupted.')));
    req.on('end', () => {
      if (done) return;
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Object required');
        done = true;
        resolveBody(body as Record<string, unknown>);
      } catch { error(new HttpError(400, 'Request body must be a JSON object.')); }
    });
  });
}

const keepBody = z.object({ keep: z.union([z.literal('all'), z.number()]).nullable(), removes: z.number().int().min(0).optional() }).strict();
const KEEP_LESS_HERE = 'Keeping less removes stored items, so it can only be changed on this computer.';
const X_READ_HERE = 'X charges for reading your follows, outside the daily allowance, so this can only be started on this computer.';
const X_CHECK_HERE = 'This brings back X\'s weekly follow check, which is outside the daily allowance, so it can only be done on this computer.';

/** Serve keeps the tailnet Host and adds forwarding headers that a remote client cannot remove. */
function onThisComputer(url: URL, req: IncomingMessage, tailOrigin?: URL): boolean {
  return url.origin !== tailOrigin?.origin && !['x-forwarded-for', 'x-forwarded-host', 'tailscale-user-login'].some(name => req.headers[name] !== undefined);
}

/** A chat export as it arrives. The same protections as a JSON mutation, with room for a whole history. */
async function* requestLines(req: IncomingMessage): AsyncGenerator<string> {
  if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/x-ndjson') throw new HttpError(415, 'Importing chats requires application/x-ndjson.');
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new HttpError(415, 'Encoded request bodies are not supported.');
  if (Number(req.headers['content-length']) > MAX_IMPORT_BYTES) throw new HttpError(413, 'A chat import over HTTP is limited to 64 MB. Use the CLI for a larger one.');
  const decoder = new StringDecoder('utf8');
  let size = 0;
  let waiting = '';
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_IMPORT_BYTES) throw new HttpError(413, 'A chat import over HTTP is limited to 64 MB. Use the CLI for a larger one.');
    waiting += decoder.write(chunk);
    const lines = waiting.split('\n');
    waiting = lines.pop()!;
    yield* lines;
  }
  waiting += decoder.end();
  if (waiting) yield waiting;
}

/**
 * A picture, with a tag a client can send back as If-None-Match to keep its own copy, and how long it may keep one
 * without asking. `private`, because it came through a signed-in device. A person's picture brings its own tag, which
 * changes with its address. Anything else is tagged by its bytes.
 */
function sendImage(req: IncomingMessage, res: ServerResponse, image: { body: Buffer; contentType: string; tag?: unknown }, seconds: number): void {
  if (res.destroyed) return;
  const etag = `"${typeof image.tag === 'string' ? image.tag : createHash('sha256').update(image.body).digest('hex').slice(0, 32)}"`;
  const cache = `private, max-age=${seconds}`;
  const sent = req.headers['if-none-match']?.split(',').map(value => value.trim().replace(/^W\//, ''));
  if (sent?.includes(etag) || sent?.includes('*')) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': image.contentType, 'Content-Length': image.body.length, 'Cache-Control': cache, ETag: etag });
  res.end(req.method === 'HEAD' ? undefined : image.body);
}

/** How long a client may keep each kind of picture without asking again. */
const KEEP_PICTURE = { item: 86_400, person: 3_600, mention: 3_600, conversation: 900, icon: 86_400 } as const;

/** An episode's audio, whole or a range of it. Its headers come from the core, which never caches it. */
function sendAudio(req: IncomingMessage, res: ServerResponse, audio: ReturnType<InternetService['podcasts']['audio']> & { close?: () => void }): void {
  res.writeHead(audio.status, audio.headers);
  if (req.method === 'HEAD') { audio.close?.(); res.end(); return; }
  const stream = audio.stream();
  res.once('close', () => stream.destroy());
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function streamExport(res: ServerResponse, records: Iterable<unknown>): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
  for (const record of records) {
    if (res.destroyed) return;
    if (!res.write(`${JSON.stringify(record)}\n`)) await new Promise<void>(done => { res.once('drain', done); res.once('close', done); });
  }
  res.end();
}

/** One JSON event per line, so the window can show the answer as it arrives. */
interface RunningTurn { controller: AbortController; deviceId: string | null }

/** With no chat named, the turn's start finds the chat this message carries on, or makes one once the message is accepted. */
async function streamTurn(req: IncomingMessage, res: ServerResponse, agent: Agent, named: string | null, device: Device | null, turns: Map<string, RunningTurn>): Promise<void> {
  // A device trusted to approve speaks for the person. Any other is a program, like a message sent through MCP.
  const left = new AbortController();
  // Closing the window stops its turn, even if that's before it starts. A phone can lose its connection at any moment,
  // so its turn carries on, is stored as it is written, and stops if the device asks.
  if (!device) res.once('close', () => left.abort());
  const body = await readJson(req);
  // The chat goes in the address, or the server finds it, so neither route takes one in the body. A chat named in the
  // address is carried on, so `fresh` means nothing there either.
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if (!named && Object.hasOwn(body, 'chatId')) throw new HttpError(400, 'Name a chat in the address, as /agent/chats/{id}/messages.', 'invalid_request', { field: 'chatId' });
    if (named && Object.hasOwn(body, 'fresh')) throw new HttpError(400, 'A new chat starts at /agent/messages.', 'invalid_request', { field: 'fresh' });
  }
  const run = await agent.begin({ ...body as object, ...(named ? { chatId: named } : {}) }, device && !device.canApprove ? 'program' : 'person', { onThisComputer: !device });
  const { chatId } = run;
  turns.set(chatId, { controller: left, deviceId: device?.id ?? null });
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
  try {
    const keep = turnKeepers.get(res);
    for await (const event of run(left.signal)) {
      if (event.type === 'started' && keep) { turnKeepers.delete(res); answerKeepers.delete(res); try { keep({ chatId: event.chatId, messageId: event.messageId }); } catch { /* Not kept. */ } }
      if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`);
    }
  } catch {
    // The status is already sent, so a failure can only be reported in the stream.
    if (!res.destroyed) res.write(`${JSON.stringify({ type: 'error', code: 'runtime_failed', message: 'The agent stopped unexpectedly.' })}\n`);
  } finally {
    turns.delete(chatId);
  }
  res.end();
}

/** Loopback HTTP API for the app and for clients reached through private Tailscale Serve. */
export function createWebServer(service: InternetService, options: WebServerOptions = {}): Server {
  const tailOrigin = tailscaleOrigin(options.tailscaleOrigin);
  const tailUser = options.tailscaleUser?.trim().toLowerCase() || undefined;
  const startedAt = new Date().toISOString();
  const appOrigins: ReadonlySet<string> = new Set((options.appOrigins ?? []).map(appOrigin));
  const readAsset = async (file: string): Promise<Buffer> => {
    if (!options.assetsDirectory && sea.isSea()) return Buffer.from(sea.getAsset(file));
    const directory = options.assetsDirectory ?? fileURLToPath(new URL('../../server-assets/', import.meta.url));
    return readFile(resolve(directory, file));
  };
  const pending = new Set<Promise<void>>();
  const track = (work: Promise<void>) => {
    pending.add(work);
    void work.then(() => pending.delete(work), () => pending.delete(work));
  };
  // Consent opens in the system browser, which has none of this app's cookies. A one-use
  // ticket lets that browser take the callback binding from this server directly.
  const launchTickets = new Map<string, { provider: string; state: string; authorizationUrl: string; expiresAt: number }>();
  const turns = new Map<string, RunningTurn>();
  let syncing = false;
  let activeRefresh: Promise<void> | null = null;
  // Nothing is running yet, so a key still marked running was left by a server that stopped.
  service.requestKeysAbandoned();
  if (options.refreshHours?.length) service.scheduleSeed(options.refreshHours);
  const scheduler = options.refreshHours?.length ? new RefreshScheduler({
    hours: () => service.scheduleHours(), track,
    anyDue: () => service.scheduleAnyDue(),
    run: async () => {
      if (syncing) return null;
      syncing = true;
      let finish!: () => void;
      activeRefresh = new Promise<void>(resolve => { finish = resolve; });
      try { return await service.refresh(); }
      finally { syncing = false; activeRefresh = null; finish(); }
    },
  }) : undefined;
  const server = http.createServer((req, res) => {
    securityHeaders(res);
    if (req.headers.origin !== undefined && appOrigins.has(req.headers.origin)) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range');
      res.setHeader('Vary', 'Origin');
    }
    track(handle(req, res));
  });
  if (options.agent) {
    agents.set(server, options.agent.service);
    options.agent.service.setHostStatus(() => scheduler?.status() ?? null);
  }
  if (scheduler) {
    schedulers.set(server, scheduler);
    server.once('listening', () => scheduler.start());
    // A watched conversation is only read again where the schedule runs, so a server started with refresh off never does.
    server.once('listening', () => {
      let checking = false;
      const timer = setInterval(() => {
        if (checking) return;
        checking = true;
        track(service.threadWatchTick().then(() => undefined, () => undefined).finally(() => { checking = false; }));
      }, 60_000);
      timer.unref();
      watchTimers.set(server, timer);
    });
  }
  // Automations run where the app's own schedule does, so a development library or a server started with refresh off
  // never makes a model request by itself. Each run can be stopped from its chat, like any answer.
  const agentService = options.agent?.service;
  if (scheduler && agentService) {
    const automations = new AutomationScheduler({
      track,
      runDue: async signal => {
        // Wait for an in-flight scheduled refresh (e.g. both scheduled at 07:00) so briefings see fresh items.
        if (activeRefresh) {
          await Promise.race([
            activeRefresh,
            new Promise<void>(resolve => {
              if (signal.aborted) { resolve(); return; }
              signal.addEventListener('abort', () => resolve(), { once: true });
            }),
          ]);
          if (signal.aborted) return;
        }
        const own = new AbortController();
        const leave = () => own.abort(signal.reason);
        signal.addEventListener('abort', leave, { once: true });
        let chatId: string | null = null;
        try {
          await agentService.runDueAutomation(own.signal, started => { chatId = started; turns.set(started, { controller: own, deviceId: null }); });
        } finally {
          signal.removeEventListener('abort', leave);
          if (chatId) turns.delete(chatId);
        }
      },
    });
    automationSchedulers.set(server, automations);
    server.once('listening', () => automations.start());
  }
  // Releases are read once a day only where the app's schedule runs, so a development server never asks npm by itself.
  const releases = options.agentCliReleases;
  const detection = options.agentClis;
  if (scheduler && releases && detection) {
    server.once('listening', () => releaseChecks.set(server, releases.startDaily(async () => installedClis(await detection.status()))));
  }
  const backupTimers = new WeakMap<Server, NodeJS.Timeout>();
  if (scheduler) {
    server.once('listening', () => {
      const runAutoBackup = () => { track(service.backupAutoTick().then(() => undefined, () => undefined)); };
      const initial = setTimeout(runAutoBackup, 60_000);
      initial.unref();
      const timer = setInterval(runAutoBackup, 15 * 60_000);
      timer.unref();
      backupTimers.set(server, timer);
      server.once('close', () => { clearTimeout(initial); clearInterval(timer); });
    });
  }
  if (service.podcasts) {
    podcastWorkers.set(server, service.podcasts);
    siteServices.set(server, service);
    server.once('listening', () => service.podcasts.resume(track, Boolean(scheduler)));
  }
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  pendingRequests.set(server, pending);

  // Sign-ins part way through live here, in memory, as provider sign-ins do. A restart ends them.
  const login = new ClientLogin(() => service.devices(), () => Date.now());
  let signInExpiry: NodeJS.Timeout | undefined;
  function updateSignInMenu(): void {
    if (!options.onPendingSignIn) return;
    clearTimeout(signInExpiry);
    const [request] = login.waiting().items;
    options.onPendingSignIn(request?.id ?? null);
    // A closed window and a phone that left the waiting page may never poll again.
    if (request) signInExpiry = setTimeout(updateSignInMenu, Math.max(0, Date.parse(request.expiresAt) - Date.now())).unref();
  }
  server.once('close', () => clearTimeout(signInExpiry));

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = requestUrl(req, server, tailOrigin, appOrigins);
      if (req.method === 'OPTIONS' && req.headers.origin !== undefined && appOrigins.has(req.headers.origin) && req.headers['access-control-request-method']) {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE',
          'Access-Control-Allow-Headers': 'Accept, Content-Type, Range, X-Fn-Internet, X-Fn-Internet-Agent, Idempotency-Key',
          'Access-Control-Max-Age': '600',
          ...(req.headers['access-control-request-private-network'] === 'true' ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
        });
        res.end();
        return;
      }
      // Keep the original local routes compatible; native clients use the versioned contract.
      const path = url.pathname.startsWith('/api/v1/') ? `/api/${url.pathname.slice('/api/v1/'.length)}` : url.pathname;
      // Providers match one registered callback exactly, so a configured tailnet origin is
      // used even when the app itself is calling over loopback.
      const authOrigin = tailOrigin?.origin ?? url.origin;
      // fn internet's own app can only know this computer's address, and never someone's tailnet name.
      const originFor = (provider: 'x' | 'youtube') => service.accountUsesBuiltIn(provider) ? `http://127.0.0.1:${url.port}` : authOrigin;
      const callbackUri = (provider: 'x' | 'youtube') => `${originFor(provider)}/api/v1/accounts/${provider}/callback`;
      const asset = assets.get(path);
      if (asset) {
        method(req, ['GET', 'HEAD']);
        query(url, []);
        let body: Buffer;
        try { body = await readAsset(asset.file); }
        catch { throw new HttpError(404, 'Asset not found.'); }
        if (res.destroyed) return;
        res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': body.length });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      // The gate. Being on the tailnet says a device can reach this server, never which device it is. A request from
      // anywhere but this computer needs a token for a device the person approved here, allowed what the route does.
      // Without one it gets the server's name, the way to sign in, and the two steps of a provider sign-in, which a
      // browser makes with a ticket and a cookie of their own. Each route's own rules still apply after this.
      const here = onThisComputer(url, req, tailOrigin);
      if (!here && tailUser) {
        const callerLogin = typeof req.headers['tailscale-user-login'] === 'string'
          ? req.headers['tailscale-user-login'].trim().toLowerCase()
          : '';
        if (callerLogin !== tailUser) {
          // Its own code, because this is the one refusal a client meets before it can sign in, and signing in again
          // won't help. Only the owner can lift it, on this computer.
          throw new HttpError(403, 'This library is limited to its owner’s Tailscale account.', 'owner_account_only');
        }
      }
      const signedIn = req.headers.authorization !== undefined ? await login.authenticate(req.headers.authorization) : null;
      const paired = signedIn || req.headers['x-fn-internet-agent'] === undefined ? null : await service.devices().authenticate(req.headers['x-fn-internet-agent']);
      // A device paired with a code was let in by the person too. It gets what the tailnet gave it before, until those tokens are retired.
      const caller: (Device & { granted: readonly string[] }) | null = signedIn ? { ...signedIn, granted: signedIn.scopes }
        : paired ? { ...paired, granted: ['library.read', 'library.write', 'agent', ...(paired.canApprove ? ['agent.approve'] : [])] } : null;
      // A link to play an episode is its own token, because a system player can't send a header. It reads one file, for a while.
      const open = path === '/.well-known/oauth-authorization-server' || path.startsWith('/oauth/') || path === '/api/server' || path === '/api/agent/devices/pair' || /^\/api\/accounts\/[^/]+\/(?:begin|callback)$/.test(path) || MEDIA_LINK.test(path);
      if (!here && !open) {
        if (!caller) {
          // A token that was sent and isn't good says so, as RFC 6750 has it, so a client knows to refresh it rather than start over.
          const sent = req.headers.authorization !== undefined || req.headers['x-fn-internet-agent'] !== undefined;
          res.setHeader('WWW-Authenticate', sent ? 'Bearer error="invalid_token"' : 'Bearer');
          throw new HttpError(401, sent ? 'This device\'s token isn\'t good any more. Refresh it, or sign the device in again.' : 'Sign this device in first. The way to do that is at /.well-known/oauth-authorization-server.', sent ? 'invalid_token' : 'sign_in_required');
        }
        // Whether the agent is there for it is something any signed-in device may ask.
        const needs = path.startsWith('/api/agent/') ? (path === '/api/agent/status' ? null : 'agent') : req.method === 'GET' || req.method === 'HEAD' ? 'library.read' : 'library.write';
        if (needs && !caller.granted.includes(needs)) {
          res.setHeader('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${needs}"`);
          throw new HttpError(403, `This device wasn't allowed to do that. It needs ${needs}, which is chosen when it's approved on the computer running fn internet.`, 'scope_missing');
        }
      }
      if (path === '/api/podcast-tools/models/download' && (!here || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']))) {
        throw new HttpError(403, 'Models can only be downloaded from Settings on this computer.', 'this_computer_only');
      }
      const exportingClip = /^\/api\/podcasts\/episodes\/[^/]+\/clip$/.test(path);
      if (exportingClip && (!here || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']))) {
        throw new HttpError(403, 'Audio clips can only be exported on this computer, with the app token.', 'this_computer_only');
      }
      const mutatingNoteAudio = /^\/api\/notes\/[^/]+\/audio$/.test(path) && (req.method === 'POST' || req.method === 'DELETE');
      if (mutatingNoteAudio && (!here || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']))) {
        throw new HttpError(403, 'Audio briefings can only be generated or removed on this computer, with the app token.', 'this_computer_only');
      }
      const transferringFeeds = path === '/api/library/subscriptions/import' || path === '/api/library/subscriptions/import-youtube' || path === '/api/library/subscriptions/export';
      if (transferringFeeds && (!here || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']))) {
        throw new HttpError(403, 'Feed transfers are only available on this computer, with the app token.', 'this_computer_only');
      }
      // A change sent again with the same key gets the answer the first one got, so a phone that lost it can't make the
      // change twice, or have a question answered twice on the person's plan. Keys belong to the device that sent them.
      const sentKey = req.headers['idempotency-key'];
      // Sent twice, it's two keys joined with a space, which no key holds.
      const requestKey = Array.isArray(sentKey) ? sentKey.join(', ') : sentKey;
      if (requestKey !== undefined && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) {
        if (open || exportingClip || UNKEYED.test(path)) throw new HttpError(400, 'This route doesn\'t take Idempotency-Key.', 'invalid_request', { field: 'Idempotency-Key' });
        const who = caller?.id ?? 'here';
        const bodyLimit = path === '/api/notes' || /^\/api\/notes\/[^/]+$/.test(path) ? MAX_NOTE_BODY_BYTES : MAX_BODY_BYTES;
        const body = req.method === 'DELETE' ? null : await readJson(req, bodyLimit);
        if (body) readBodies.set(req, body);
        let claim: ReturnType<InternetService['requestKeyClaim']>;
        try { claim = service.requestKeyClaim({ caller: who, key: requestKey, method: req.method!, path, body }); }
        catch (error) { throw error instanceof RequestKeyError ? new HttpError(400, error.message, 'invalid_request', { field: 'Idempotency-Key' }) : error; }
        if (claim.state === 'reused') throw new HttpError(422, 'This Idempotency-Key came before with a different request. Use a new key for a new change.', 'key_reused', { field: 'Idempotency-Key' });
        if (claim.state === 'running') throw new HttpError(409, 'The first request with this Idempotency-Key hasn\'t finished. Try again once it has.', 'busy');
        if (claim.state === 'done') {
          res.setHeader('Idempotent-Replayed', 'true');
          if (CHAT_MESSAGES.test(path)) {
            // The answer was stored as it was written, so the chat has it, finished or not.
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
            res.end(`${JSON.stringify({ type: 'repeated', ...JSON.parse(claim.body) as object })}\n`);
          } else json(res, claim.status, JSON.parse(claim.body));
          return;
        }
        const key = requestKey;
        answerKeepers.set(res, (status, value) => status >= 200 && status < 300 ? service.requestKeyFinish(who, key, status, value) : service.requestKeyDrop(who, key));
        turnKeepers.set(res, started => service.requestKeyFinish(who, key, 200, started));
        // An answer that never came, such as a stream that stopped before it started, lets the key go.
        res.once('close', () => { if (answerKeepers.delete(res)) { turnKeepers.delete(res); try { service.requestKeyDrop(who, key); } catch { /* Closed. */ } } });
      }
      if (path === '/.well-known/oauth-authorization-server') {
        // Says where to sign in, and nothing about the library. The address is the one the client used to get here.
        method(req, ['GET']); query(url, []);
        json(res, 200, login.metadata(url.origin));
      } else if (path === '/oauth/authorize') {
        method(req, ['GET']);
        if (new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length) { loginPage(res, 400, 'This sign-in can\'t start.', ['The app sent something twice. Try again from the app.']); return; }
        if (!options.agent) { loginPage(res, 403, 'Sign-in isn\'t available here.', ['This copy of fn internet has no app to approve a device in.']); return; }
        let begun: ReturnType<ClientLogin['begin']>;
        try { begun = login.begin(url.searchParams, onThisComputer(url, req, tailOrigin) ? 'this computer' : String(req.headers['tailscale-user-login'] ?? 'your tailnet')); }
        catch (error) {
          if (!(error instanceof LoginPageError)) throw error;
          loginPage(res, 400, 'This sign-in can\'t start.', [error.message]);
          return;
        }
        if ('redirect' in begun) { res.writeHead(302, { Location: begun.redirect }); res.end(); return; }
        updateSignInMenu();
        // Only the browser that started a sign-in gets its code, so the page's address alone is worth nothing.
        res.writeHead(302, { Location: `/oauth/authorize/wait?request=${begun.id}`, 'Set-Cookie': `${LOGIN_COOKIE}=${begun.browser}; Path=/oauth; Max-Age=600; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}` });
        res.end();
      } else if (path === '/oauth/authorize/wait') {
        method(req, ['GET']);
        const { request } = query(url, ['request']);
        const state = login.status(request ?? '', loginCookie(req));
        if ('redirect' in state) { res.writeHead(302, { Location: state.redirect }); res.end(); }
        else if (state.status === 'expired') loginPage(res, 410, 'This sign-in has expired.', ['Go back to the app and start again. A sign-in waits five minutes, and a newer one takes its place.']);
        else loginPage(res, 200, 'Approve this device on your computer.', [`Choose Review for ${state.name} in fn internet. If the window is closed, choose Review Device Sign-in from its menu bar or tray. Approve if these four letters match.`], { refresh: 3, code: state.checkCode, scopes: state.scopes });
      } else if (path === '/oauth/token' || path === '/oauth/revoke') {
        try {
          method(req, ['POST']); query(url, []);
          const form = await readForm(req);
          if (path === '/oauth/token') json(res, 200, await login.token(form));
          else { await login.revoke(form); json(res, 200, {}); }
        } catch (error) {
          if (error instanceof HttpError) throw error;
          // The shape the specification gives, so a standard client can read it. Nothing from the store goes out.
          const known = error instanceof LoginTokenError ? error : error instanceof DeviceError && error.status === 409 ? new LoginTokenError('invalid_grant', error.message) : new LoginTokenError('temporarily_unavailable', 'fn internet can\'t sign a device in just now. Try again.', 503);
          json(res, known.status, { error: known.error, error_description: known.message });
        }
      } else if (path === '/api/server') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { name: 'fn-internet', version: options.version ?? null, apiVersion: 'v1', contractVersion: CONTRACT_VERSION, capabilities: CAPABILITIES, tailscaleOrigin: tailOrigin?.origin ?? null, tailscaleUserLocked: Boolean(tailUser), startedAt, schedule: scheduler?.status() ?? null });
      } else if (path === '/api/onboarding') {
        method(req, ['GET', 'PATCH']); query(url, []);
        if (req.method === 'GET') {
          json(res, 200, service.onboardingGet(here));
        } else {
          if (!here) throw new HttpError(403, 'Setup state can only be updated on this computer.', 'this_computer_only');
          json(res, 200, service.onboardingUpdate(await readJson(req)));
        }
      } else if (path === '/api/agent-clis' || path === '/api/agent-clis/refresh') {
        // These run programs under the host's own login and show local paths, so tailnet clients get neither.
        const detector = onThisComputer(url, req, tailOrigin) ? options.agentClis : undefined;
        const releases = options.agentCliReleases;
        if (path === '/api/agent-clis') {
          method(req, ['GET']); query(url, []);
          json(res, 200, detector ? withUpkeep(await detector.status(), releases) : { available: false, checkedAt: null, items: [] });
        } else {
          method(req, ['POST']); query(url, []);
          const { checkReleases = true } = z.strictObject({ checkReleases: z.boolean().optional() }).parse(await readJson(req));
          if (!detector) throw new HttpError(403, 'Agent tools can only be checked in the app on this computer.', 'this_computer_only');
          const report = await detector.refresh();
          // A click is the person asking, so npm is asked too, at most every ten minutes for each CLI.
          // Silent focus re-probes pass checkReleases: false so npm is never queried without an explicit click.
          if (checkReleases) await releases?.check(installedClis(report));
          json(res, 200, withUpkeep(report, releases));
        }
      } else if (path === '/api/podcast-tools/models/download') {
        method(req, ['POST']); query(url, []);
        const { id } = z.strictObject({ id: z.string().max(32) }).parse(await readJson(req));
        await service.podcasts.modelDownloads.download(id, modelsFolder());
        json(res, 200, { id });
      } else if (path === '/api/podcast-tools') {
        // Where transcription's programs and models are on this computer. Local paths, so only this computer sees them.
        method(req, ['GET']); query(url, []);
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Transcription tools can only be checked in the app on this computer.', 'this_computer_only');
        json(res, 200, transcriptionTools(service.podcasts.tools));
      } else if (path === '/api/agent/devices/pair') {
        // The only agent route with no token, because this is how a device gets one. The code is what admits it.
        method(req, ['POST']); query(url, []);
        if (!options.agent) throw new HttpError(403, 'The agent is not available here.', 'unavailable');
        try { json(res, 201, await service.devices().pair(await readJson(req))); }
        catch (error) { throw error instanceof DeviceError ? new HttpError(error.status, error.message, error.code) : error; }
      } else if (/^\/api\/agent\/(?:status|sharing|sending(?:\/mastodon)?|stop|models|devices(?:\/[^/]+)?|devices\/requests\/[^/]+|messages|chats(?:\/[^/]+(?:\/(?:messages|stop|feeds))?)?|automations(?:\/[^/]+(?:\/run)?)?|proposals(?:\/[^/]+)?|undo)$/.test(path)) {
        // Starts a CLI under someone's own login, so only callers on this computer holding the token, or a device the
        // owner paired, may reach it.
        const local = here && agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']);
        // A paired device sends its token in our own header. One that signed in sends an access token the standard way,
        // and reaches the agent only if it was allowed to.
        const device: Device | null = !local && options.agent && caller?.granted.includes('agent') ? caller : null;
        const agent = local || device ? options.agent?.service : undefined;
        if (path === '/api/agent/status') {
          method(req, ['GET']); query(url, []);
          json(res, 200, agent ? { ...await agent.status(), ...(device ? { device } : {}) } : { available: false, busy: false, readable: [], runtimes: [] });
          return;
        }
        if (!agent) throw new HttpError(403, 'The agent needs this computer with its token, or a paired device.');
        const [, , , area, id, messages] = path.split('/');
        // Anything that widens what a device or a model can reach, or takes the library elsewhere, stays on this computer.
        const forDevices = area === 'models' || area === 'messages' || (area === 'chats' && id !== 'export' && id !== 'import' && (req.method !== 'DELETE' || device?.canApprove)) || area === 'proposals' || (area === 'undo' && Boolean(device?.canApprove)) || (area === 'devices' && id === device?.id && req.method === 'DELETE');
        if (device && !forDevices) throw new HttpError(403, 'That can only be done on the computer running fn internet.', 'this_computer_only');
        // `after` only reaches a list that takes it, because `query` refuses it anywhere else.
        const paging = (values: Record<string, string>) => ({ limit: integer(values.limit, 'limit', 1, 100) ?? 50, offset: integer(values.offset, 'offset', 0, 1_000_000) ?? 0, ...(values.after === undefined ? {} : { after: values.after }) });
        try {
          if (area === 'models') {
            method(req, ['GET']);
            const values = query(url, ['runtime']);
            json(res, 200, await agent.models(values.runtime ? { runtime: values.runtime } : {}));
          } else if (area === 'undo') {
            // Takes back one change the agent made with no card. The ID is made here and kept in memory, so it names nothing else.
            method(req, ['POST']); query(url, []);
            json(res, 200, service.undo(z.object({ id: z.string().uuid() }).strict().parse(await readJson(req)).id, { here: !device }));
          } else if (area === 'stop') {
            method(req, ['POST']); query(url, []);
            z.object({}).strict().parse(await readJson(req));
            json(res, 200, { stopped: agent.stop() });
          } else if (area === 'devices' && id === 'requests') {
            // Sign-ins waiting for an answer, and the answer. Approving is the login, so it's only ever done here.
            if (!messages) {
              method(req, ['GET']); query(url, []);
              json(res, 200, login.waiting());
            } else {
              method(req, ['POST']); query(url, []);
              try {
                const answer = await login.decide(decodeURIComponent(messages), await readJson(req));
                updateSignInMenu();
                json(res, 200, answer);
              }
              catch (error) { throw error instanceof LoginTokenError ? new HttpError(error.status, error.message) : error; }
            }
          } else if (area === 'devices' && id === 'qr-login') {
            method(req, ['POST', 'DELETE']); query(url, []);
            if (req.method === 'POST') {
              try { json(res, 201, await login.startQrLogin(await readJson(req))); }
              catch (error) { throw error instanceof LoginTokenError ? new HttpError(error.status, error.message) : error; }
            } else {
              if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
              login.cancelQrLogin();
              json(res, 200, { deleted: true });
            }
          } else if (area === 'devices' && id === 'pairing') {
            method(req, ['POST', 'DELETE']); query(url, []);
            if (req.method === 'POST') json(res, 201, await service.devices().startPairing(await readJson(req)));
            else {
              if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
              await service.devices().cancelPairing();
              json(res, 200, { deleted: true });
            }
          } else if (area === 'devices' && !id) {
            method(req, ['GET']); query(url, []);
            json(res, 200, { ...service.devices().list(), qrLogin: login.activeQrLogin() });
          } else if (area === 'devices') {
            method(req, ['PATCH', 'DELETE']); query(url, []);
            if (req.method === 'PATCH') json(res, 200, await service.devices().update(decodeURIComponent(id!), await readJson(req)));
            else {
              if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
              await service.devices().remove(decodeURIComponent(id!));
              service.podcasts.unlink(decodeURIComponent(id!));
              // A device that's gone doesn't get to finish.
              for (const turn of turns.values()) if (turn.deviceId === decodeURIComponent(id!)) turn.controller.abort('stopped');
              json(res, 200, { deleted: true });
            }
          } else if (area === 'sending' && id === 'mastodon') {
            method(req, ['POST']); query(url, []);
            json(res, 200, await service.sendingConnectMastodon(await readJson(req)));
          } else if (area === 'sending') {
            method(req, ['GET', 'PATCH']); query(url, []);
            json(res, 200, req.method === 'GET' ? service.sendingStatus() : service.sendingSet(await readJson(req)));
          } else if (area === 'sharing') {
            method(req, ['GET', 'PATCH']); query(url, []);
            json(res, 200, req.method === 'GET' ? agent.sharing() : agent.updateSharing(await readJson(req)));
          } else if (area === 'automations' && !id) {
            // Each run is a model request on the person's own plan, so automations are made and run only on this computer.
            method(req, ['GET', 'POST']); query(url, []);
            json(res, req.method === 'GET' ? 200 : 201, req.method === 'GET' ? agent.listAutomations() : agent.createAutomation(await readJson(req)));
          } else if (area === 'automations' && id === 'runs' && !messages) {
            // What every automation did, newest first. An automation's ID is a UUID, so it can never be this word.
            method(req, ['GET']);
            json(res, 200, agent.automationRuns(paging(query(url, ['limit', 'offset', 'after']))));
          } else if (area === 'automations' && messages === 'run') {
            method(req, ['POST']); query(url, []);
            z.object({}).strict().parse(await readJson(req));
            const left = new AbortController();
            const started = await agent.startAutomation(decodeURIComponent(id!), left.signal);
            turns.set(started.chatId, { controller: left, deviceId: null });
            track(started.finished.finally(() => turns.delete(started.chatId)));
            json(res, 202, { chatId: started.chatId });
          } else if (area === 'automations') {
            method(req, ['GET', 'PATCH', 'DELETE']);
            const automationId = decodeURIComponent(id!);
            if (req.method === 'GET') json(res, 200, agent.readAutomation(automationId, paging(query(url, ['limit', 'offset', 'after']))));
            else if (req.method === 'PATCH') { query(url, []); json(res, 200, agent.updateAutomation(automationId, await readJson(req))); }
            else {
              query(url, []);
              if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
              agent.deleteAutomation(automationId);
              json(res, 200, { deleted: true });
            }
          } else if (area === 'chats' && !id) {
            method(req, ['GET', 'POST']);
            if (req.method === 'GET') {
              const values = query(url, ['archived', 'limit', 'offset', 'after', 'origin', 'waiting']);
              json(res, 200, agent.listChats({ ...paging(values), archived: boolean(values.archived, 'archived') ?? false, ...(values.origin === undefined ? {} : { origin: values.origin.split(',') }), ...(values.waiting === undefined ? {} : { waiting: boolean(values.waiting, 'waiting') }) }));
            } else { query(url, []); json(res, 201, agent.createChat(await readJson(req))); }
          } else if (area === 'messages') {
            // A first message, with no chat made for it beforehand. A refused one leaves nothing behind.
            method(req, ['POST']); query(url, []);
            await streamTurn(req, res, agent, null, device, turns);
          } else if (area === 'chats' && id === 'current' && !messages) {
            method(req, ['GET']);
            const values = query(url, ['item', 'section']);
            json(res, 200, agent.currentChat(values));
          } else if (area === 'chats' && id === 'search' && !messages) {
            method(req, ['GET']);
            const values = query(url, ['query', 'chat', 'kind', 'role', 'since', 'until', 'archived', 'sort', 'limit', 'offset']);
            json(res, 200, agent.searchChats({ ...paging(values), query: values.query ?? '', chatId: values.chat, kind: values.kind, role: values.role, since: values.since, until: values.until, archived: boolean(values.archived, 'archived'), sort: values.sort }));
          } else if (area === 'chats' && id === 'export' && !messages) {
            method(req, ['GET', 'POST']);
            if (req.method === 'GET') {
              const values = query(url, ['chat']);
              await streamExport(res, agent.exportChats(values.chat ? { chatId: values.chat } : {}));
            } else {
              // The window can't choose where a file goes, so it goes where the agent's own export would.
              query(url, []);
              json(res, 201, agent.saveChatExport(await readJson(req)));
            }
          } else if (area === 'chats' && id === 'import' && !messages) {
            method(req, ['POST']); query(url, []);
            json(res, 200, await agent.importChats(requestLines(req)));
          } else if (area === 'chats' && messages === 'stop') {
            method(req, ['POST']); query(url, []);
            z.object({}).strict().parse(await readJson(req));
            const turn = turns.get(decodeURIComponent(id!));
            // A device can only stop what it started. This computer can stop anything.
            if (device && turn && turn.deviceId !== device.id) throw new HttpError(403, 'That answer was started somewhere else.');
            turn?.controller.abort('stopped');
            json(res, 200, { stopped: Boolean(turn) });
          } else if (area === 'chats' && messages === 'feeds') {
            // A feed's add button. The address has to be one that answer's search returned.
            method(req, ['POST']); query(url, []);
            const outcome = await agent.addSearchFeed(decodeURIComponent(id!), await readJson(req), device ? device.canApprove ? 'device' : 'ask-only' : 'person');
            json(res, 200, outcome.status === 'added' ? { ...outcome, source: service.sourceView(outcome.source) } : outcome);
          } else if (area === 'chats' && messages) {
            method(req, ['POST']); query(url, []);
            await streamTurn(req, res, agent, decodeURIComponent(id!), device, turns);
          } else if (area === 'chats') {
            method(req, ['GET', 'PATCH', 'DELETE']);
            if (req.method === 'GET') json(res, 200, agent.readChat(decodeURIComponent(id!), paging(query(url, ['limit', 'offset']))));
            else if (req.method === 'PATCH') { query(url, []); json(res, 200, agent.updateChat(decodeURIComponent(id!), await readJson(req))); }
            else {
              query(url, []);
              if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
              agent.deleteChat(decodeURIComponent(id!));
              json(res, 200, { deleted: true });
            }
          } else if (!id) {
            method(req, ['GET']);
            const values = query(url, ['chat', 'status', 'limit', 'offset']);
            json(res, 200, agent.listProposals({ ...paging(values), ...(values.chat ? { chatId: values.chat } : {}), ...(values.status ? { status: values.status } : {}) }));
          } else {
            method(req, ['POST']); query(url, []);
            json(res, 200, await agent.decide(decodeURIComponent(id), await readJson(req), device ? device.canApprove ? 'device' : 'ask-only' : 'person'));
          }
        } catch (error) {
          throw error instanceof AgentRequestError || error instanceof DeviceError ? new HttpError(error.status, error.message, error.code) : error;
        }
      } else if (transferringFeeds) {
        method(req, ['POST']); query(url, []);
        if (path.endsWith('/import')) {
          const input = z.object({ url: z.string().min(1).max(8192), name: z.string().trim().min(1).max(200).optional(), folder: z.string().trim().max(60).nullable().optional() }).strict().parse(await readJson(req));
          json(res, 200, await service.importSubscription(input.url, input.name, input.folder));
        } else if (path.endsWith('/import-youtube')) {
          json(res, 200, service.importYouTubeChannels(await readJson(req)));
        } else {
          const { kind } = z.object({ kind: z.enum(['all', 'rss', 'podcast']).default('all') }).strict().parse(await readJson(req));
          json(res, 201, service.exportSubscriptions(kind));
        }
      } else if (path === '/api/library/backups') {
        // A copy of everything in the library, so tailnet clients can neither make one nor see where they are.
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'Backups are only available on this computer, with the agent token.', 'this_computer_only');
        method(req, ['GET', 'POST']); query(url, []);
        if (req.method === 'GET') json(res, 200, service.backupList());
        else {
          z.object({}).strict().parse(await readJson(req));
          json(res, 201, await service.backupCreate());
        }
      } else if (path === '/api/library/backups/settings') {
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'Backups are only available on this computer, with the agent token.', 'this_computer_only');
        method(req, ['PATCH']); query(url, []);
        json(res, 200, service.backupSettingsSet(await readJson(req)));
      } else if (/^\/api\/library\/backups\/[^/]+$/.test(path)) {
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'Backups are only available on this computer, with the agent token.', 'this_computer_only');
        method(req, ['DELETE']); query(url, []);
        const name = decodeURIComponent(path.split('/')[4]!);
        const result = service.backupDelete(name);
        if (!result.deleted) throw new HttpError(404, 'Backup not found.', 'not_found');
        json(res, 200, result);
      } else if (path === '/api/notes') {
        method(req, ['GET', 'POST']);
        if (req.method === 'GET') {
          const values = query(url, ['query', 'limit', 'offset', 'after']);
          json(res, 200, service.noteList({ query: values.query, limit: integer(values.limit, 'limit', 1, 100) ?? 50, offset: integer(values.offset, 'offset', 0, 1_000_000) ?? 0, ...(values.after === undefined ? {} : { after: values.after }) }));
        } else {
          query(url, []);
          json(res, 201, service.noteSave(noteBody.parse(await readJson(req, MAX_NOTE_BODY_BYTES)), 'person'));
        }
      } else if (/^\/api\/notes\/[^/]+\/audio\/meta$/.test(path)) {
        method(req, ['GET']); query(url, []);
        const id = decodeURIComponent(path.split('/')[3]!);
        json(res, 200, service.noteAudioMeta(id));
      } else if (/^\/api\/notes\/[^/]+\/audio$/.test(path)) {
        method(req, ['GET', 'HEAD', 'POST', 'DELETE']); query(url, []);
        const id = decodeURIComponent(path.split('/')[3]!);
        if (req.method === 'GET' || req.method === 'HEAD') {
          sendAudio(req, res, service.noteAudioStream(id, req.headers.range));
        } else if (req.method === 'DELETE') {
          if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
          json(res, 200, service.noteAudioDelete(id));
        } else {
          if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
          try {
            // Do not abort synthesis on client disconnect: the provider may already bill for the request.
            json(res, 201, await service.noteAudioGenerate(id, await readJson(req)));
          } catch (error) {
            if (error instanceof KeyCheckError) throw new HttpError(409, error.message, error.code);
            if (error instanceof ProviderBusyError) throw new HttpError(429, error.message, 'rate_limited');
            if (error instanceof ProviderRefusedError) throw new HttpError(error.status === 422 ? 400 : 502, error.message, error.status === 422 ? 'invalid_request' : 'provider_failed');
            if (error instanceof ProviderUnavailableError || error instanceof ApiRequestError) throw new HttpError(502, error.message, 'provider_failed');
            if (error instanceof Error && error.message === 'Speech request timed out.') throw new HttpError(502, error.message, 'provider_failed');
            throw error;
          }
        }
      } else if (/^\/api\/notes\/[^/]+$/.test(path)) {
        method(req, ['GET', 'PATCH', 'DELETE']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/notes/'.length));
        if (req.method === 'GET') json(res, 200, service.noteRead(id));
        else if (req.method === 'PATCH') json(res, 200, service.noteSave({ id, ...noteBody.parse(await readJson(req, MAX_NOTE_BODY_BYTES)) }, 'person'));
        else {
          if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
          service.noteDelete(id);
          json(res, 200, { deleted: true });
        }
      } else if (path === '/api/catalog') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.catalog());
      } else if (/^\/api\/catalog\/[^/]+\/icon$/.test(path)) {
        method(req, ['GET', 'HEAD']); query(url, []);
        let image;
        try { image = await service.catalogIcon(decodeURIComponent(path.split('/')[3]!)); }
        catch { throw new HttpError(502, 'Icon unavailable.'); }
        if (!image) throw new HttpError(404, 'This entry has no icon.');
        sendImage(req, res, image, KEEP_PICTURE.icon);
      } else if (path === '/api/bluesky/starter-packs/search' || path === '/api/bluesky/starter-packs/members') {
        // Starter packs, from Bluesky's public server with no sign-in. The words or the pack go out only on a click.
        method(req, ['POST']); query(url, []);
        const body = await readJson(req);
        try {
          if (path.endsWith('/search')) json(res, 200, await service.blueskyStarterPacks(z.object({ query: z.string() }).strict().parse(body).query));
          else json(res, 200, await service.blueskyStarterPack(z.object({ uri: z.string().max(512) }).strict().parse(body).uri));
        } catch (error) {
          if (error instanceof z.ZodError) throw error;
          throw new HttpError(502, 'Bluesky didn\'t answer with starter packs. Try again in a moment.');
        }
      } else if(path==='/api/bluesky/connection'){
        method(req,['GET','PUT']);query(url,[]);
        if(req.method==='GET')json(res,200,service.blueskyStatus());
        else{const {actor}=z.object({actor:z.string().max(253)}).strict().parse(await readJson(req));json(res,200,await service.blueskyConnect(actor));}
      }else if(path==='/api/bluesky/reconcile'){
        method(req,['POST']);query(url,[]);z.object({}).strict().parse(await readJson(req));json(res,200,await service.blueskyReconcile({force:true}));
      }else if(path==='/api/bluesky/refresh'){
        method(req,['POST']);query(url,[]);z.object({}).strict().parse(await readJson(req));
        if(syncing)throw new HttpError(409,'A refresh is already running.','busy');
        syncing=true;try{json(res,200,await service.blueskyRefresh(onThisComputer(url, req, tailOrigin) ? 'app' : 'device'));}finally{syncing=false;}
      }else if(path==='/api/mastodon/connection'){
        method(req,['GET']);query(url,[]);json(res,200,service.mastodonStatus());
      }else if(path==='/api/mastodon/reconcile'){
        method(req,['POST']);query(url,[]);z.object({}).strict().parse(await readJson(req));json(res,200,await service.mastodonReconcile({force:true}));
      }else if(path==='/api/mastodon/refresh'){
        method(req,['POST']);query(url,[]);z.object({}).strict().parse(await readJson(req));
        if(syncing)throw new HttpError(409,'A refresh is already running.','busy');
        syncing=true;try{json(res,200,await service.mastodonRefresh(onThisComputer(url, req, tailOrigin) ? 'app' : 'device'));}finally{syncing=false;}
      }else if (path === '/api/x/feed') {
        method(req,['GET']);
        const values = query(url,['mode','limit','offset','query','unread','favorite']);
        const mode = values.mode === undefined ? undefined : z.enum(['ranked','latest']).parse(values.mode);
        json(res,200,service.xFeed({mode,limit:integer(values.limit,'limit',1,100),offset:integer(values.offset,'offset',0,1000000),query:values.query,unread:boolean(values.unread,'unread'),favorite:boolean(values.favorite,'favorite')}));
      } else if (path === '/api/x/feed/settings') {
        method(req,['PUT']); query(url,[]);
        const input = xFeedSettings.extend({activateFollows:z.boolean().optional()}).parse(await readJson(req));
        // Another device can stay within $1 or lower it. Raising what the person pays beyond that is for this computer.
        if (input.dailyBudgetCents > Math.max(100, service.xAllowance().settings.dailyBudgetCents) && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'A daily allowance above this can only be set on this computer.', 'this_computer_only');
        if (input.enabled && service.xCollectingStartsFollowCheck() && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_CHECK_HERE, 'this_computer_only');
        json(res,200,service.xFeedConfigure(input));
      } else if (path === '/api/x/feed/refresh') {
        method(req,['POST']); query(url,[]); z.object({}).strict().parse(await readJson(req));
        json(res,200,await service.xFeedRefresh({force:true}, onThisComputer(url, req, tailOrigin) ? 'app' : 'device'));
      } else if (path === '/api/accounts') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { items: service.accountStatus().items.map(account => ({ ...account, redirectUri: callbackUri(account.provider), onThisComputer: onThisComputer(url, req, tailOrigin) })) });
      } else if (/^\/api\/accounts\/[^/]+\/(?:client|built-in|authorize|begin|callback|import|reconcile)$/.test(path)) {
        const [, , , providerName, operation] = path.split('/');
        const provider = z.enum(['x', 'youtube']).parse(providerName);
        // Only what signs in needs these, and reading a list or checking follows shouldn't depend on them.
        const redirectUri = () => callbackUri(provider);
        const cookieName = `li_oauth_${provider}`;
        const cookiePath = `/api/v1/accounts/${provider}/callback`;
        const cookieAttributes = () => `Path=${cookiePath}; HttpOnly; SameSite=Lax${originFor(provider).startsWith('https:') ? '; Secure' : ''}`;
        if (operation === 'begin') {
          method(req, ['GET']);
          const { ticket = '' } = query(url, ['ticket']);
          const launch = launchTickets.get(ticket);
          if (launch) launchTickets.delete(ticket);
          if (!launch || launch.provider !== provider || launch.expiresAt <= Date.now()) {
            throw new HttpError(403, 'This authorization link has expired. Reopen Connections and try again.');
          }
          const remaining = Math.max(1, Math.floor((launch.expiresAt - Date.now()) / 1000));
          res.setHeader('Set-Cookie', `${cookieName}=${launch.state}; Max-Age=${remaining}; ${cookieAttributes()}`);
          res.writeHead(303, { Location: launch.authorizationUrl });
          res.end();
        } else if (operation === 'callback') {
          method(req, ['GET']);
          const values = query(url, ['state', 'code', 'error', 'error_description', 'scope', 'authuser', 'prompt', 'iss']);
          // Google may include the RFC 9207 issuer identifier. Never accept another
          // issuer or a provider whose authorization-response issuer is not configured.
          if (values.iss !== undefined && (provider !== 'youtube' || values.iss !== 'https://accounts.google.com')) {
            throw new HttpError(400, 'Authorization response issuer does not match this provider.');
          }
          const cookieValues = (req.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
          const state = z.string().min(20).max(256).safeParse(values.state);
          if (!state.success || cookieValues.length !== 1 || cookieValues[0] !== `${cookieName}=${state.data}`) {
            throw new HttpError(403, 'Authorization must finish in the browser that started it. Reopen Connections and try again.');
          }
          res.setHeader('Set-Cookie', `${cookieName}=; Max-Age=0; ${cookieAttributes()}`);
          let outcome = 'connected';
          try {
            await service.accountCallback(provider, { state: state.data, code: values.code, error: values.error }, redirectUri());
          } catch { outcome = 'error'; }
          accountResultPage(res, provider, outcome === 'connected');
        } else {
          query(url, []);
          if (operation === 'client') {
            method(req, ['PUT']);
            const input = z.object({ clientId: z.string().trim().min(8).max(1024), clientSecret: z.string().trim().min(8).max(2048) }).strict().parse(await readJson(req));
            await service.prepareCredentials(undefined, { thisComputer: onThisComputer(url, req, tailOrigin) });
            json(res, 200, service.accountConfigure(provider, input));
          } else if (operation === 'built-in') {
            method(req, ['POST']); z.object({}).strict().parse(await readJson(req));
            if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'This can only be changed on this computer.', 'this_computer_only');
            await service.prepareCredentials(undefined, { thisComputer: onThisComputer(url, req, tailOrigin) });
            json(res, 200, service.accountUseBuiltIn(provider));
          } else if (operation === 'authorize') {
            method(req, ['POST']);
            const { access } = z.object({ access: z.enum(['read', 'full']).default('read') }).strict().parse(await readJson(req));
            if (service.accountUsesBuiltIn(provider) && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Sign in on the computer running fn internet, because this sign-in comes back to it.', 'this_computer_only');
            await service.prepareCredentials(undefined, { thisComputer: onThisComputer(url, req, tailOrigin) });
            const authorization = service.accountAuthorize(provider, redirectUri(), access);
            res.setHeader('Set-Cookie', `${cookieName}=${authorization.state}; Max-Age=600; ${cookieAttributes()}`);
            for (const [key, launch] of launchTickets) if (launch.expiresAt <= Date.now()) launchTickets.delete(key);
            while (launchTickets.size >= MAX_LAUNCH_TICKETS) launchTickets.delete(launchTickets.keys().next().value!);
            const ticket = randomBytes(32).toString('base64url');
            launchTickets.set(ticket, { provider, state: authorization.state, authorizationUrl: authorization.authorizationUrl, expiresAt: Date.now() + LAUNCH_TICKET_MS });
            json(res, 200, { authorizationUrl: authorization.authorizationUrl, launchUrl: `${originFor(provider)}/api/v1/accounts/${provider}/begin?ticket=${ticket}`, expiresAt: authorization.expiresAt });
          } else if (operation === 'reconcile') {
            method(req, ['POST']); z.object({}).strict().parse(await readJson(req));
            if (provider === 'x' && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_READ_HERE, 'this_computer_only');
            json(res, 200, await service.accountReconcile(provider, { force: true }));
          } else {
            method(req, ['POST']);
            const input = z.object({ cursor: z.string().min(1).max(2048).optional() }).strict().parse(await readJson(req));
            if (provider === 'x' && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_READ_HERE, 'this_computer_only');
            json(res, 200, await service.accountImport(provider, input));
          }
        }
      } else if (path === '/api/connectors') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { items: service.connectorList() });
      } else if (path === '/api/credentials') {
        method(req, ['GET']); query(url, []);
        service.credentialsLookAgain();
        json(res, 200, service.credentialStatus());
      } else if (path === '/api/credentials/storage/private-files') {
        // Keys saved after this aren't encrypted, so only this computer can choose it, with this server's token.
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'This can only be chosen on this computer, with the agent token.', 'this_computer_only');
        method(req, ['POST']); query(url, []);
        z.object({ confirm: z.literal(true) }).strict().parse(await readJson(req));
        try { json(res, 200, await service.credentialUsePrivateFilesAfterFailure()); }
        catch (error) { throw error instanceof PlainFilesNotOffered ? new HttpError(409, error.message) : error; }
      } else if (/^\/api\/credentials\/[^/]+$/.test(path)) {
        method(req, ['PUT', 'DELETE']); query(url, []);
        const id = z.enum(['x.bearerToken', 'youtube.apiKey', 'bluesky.appPassword', 'mastodon.accessToken', 'anthropic.apiKey', 'brave.apiKey', 'firecrawl.apiKey', 'perplexity.apiKey', 'elevenlabs.apiKey', 'openai.apiKey', 'xai.apiKey']).parse(path.slice('/api/credentials/'.length));
        const hostOnly = id === 'bluesky.appPassword' || id === 'mastodon.accessToken' || isProviderKey(id);
        // It can post under someone's name or spend their credit, so only this computer can set it or take it back.
        if (hostOnly && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'This can only be changed on this computer.', 'this_computer_only');
        if (req.method === 'DELETE') {
          // It can post under someone's name or spend their credit, so they can take it back here too.
          if (!hostOnly) throw new HttpError(405, 'Method not allowed.', 'method_not_allowed', { allow: 'PUT' });
          if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
          json(res, 200, service.credentialRemove(id));
          return;
        }
        const input = z.object({ secret: z.string().trim().min(8).max(8192).regex(/^[\x21-\x7e]+$/, 'Use a single-line key without spaces.') }).strict().parse(await readJson(req));
        await service.prepareCredentials(undefined, { thisComputer: onThisComputer(url, req, tailOrigin) });
        json(res, 200, service.credentialSet(id, input.secret));
      } else if (path === '/api/providers') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.providerStatus());
      } else if (/^\/api\/providers\/[^/]+\/test$/.test(path)) {
        method(req, ['POST']); query(url, []);
        const id = z.enum(['anthropic', 'brave', 'firecrawl', 'perplexity', 'elevenlabs', 'openai', 'xai']).parse(path.split('/')[3]);
        // It sends the key out, so only this computer asks, as only this computer can save one.
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'A key can only be tested on this computer.', 'this_computer_only');
        z.object({}).strict().parse(await readJson(req));
        try { json(res, 200, await service.providerKeyTest(id)); }
        catch (error) { throw error instanceof KeyCheckError ? new HttpError(409, error.message, error.code) : error; }
      } else if (path === '/api/connections/plan') {
        method(req, ['POST']); query(url, []);
        const input = z.object({ input: z.string().trim().min(1).max(2048), kind: z.enum(['rss', 'podcast', 'youtube', 'x', 'bluesky']).optional() }).strict().parse(await readJson(req));
        json(res, 200, await service.connectionPlan(input));
      } else if (path === '/api/directory/search') {
        // A POST, so that a web page can't send someone's words out with an image tag, and the words stay out of addresses.
        method(req, ['POST']); query(url, []);
        const input = await readJson(req) as DirectorySearchInput;
        try { json(res, 200, await service.directorySearch(input)); }
        catch (error) { throw error instanceof DirectorySearchError ? new HttpError(error.status, error.message) : error; }
      } else if (path === '/api/directory/top') {
        method(req, ['POST']); query(url, []);
        const input = await readJson(req) as DirectoryTopInput;
        try { json(res, 200, await service.directoryTop(input)); }
        catch (error) { throw error instanceof DirectorySearchError ? new HttpError(error.status, error.message) : error; }
      } else if (path === '/api/directory/add') {
        method(req, ['POST']); query(url, []);
        const input = await readJson(req);
        try {
          const outcome = await service.directoryAdd(input);
          json(res, 200, outcome.status === 'added' ? { ...outcome, source: service.sourceView(outcome.source) } : outcome);
        } catch (error) { throw error instanceof DirectorySearchError ? new HttpError(error.status, error.message) : error; }
      } else if (path === '/api/status') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { ...service.status(), syncing });
      } else if (path === '/api/inbox' || path === '/api/inbox/refresh' || /^\/api\/inbox\/[^/]+$/.test(path)) {
        // Mentions are the person's own account, so they stay on this computer, with this server run's token, like backups.
        // No other device reaches them, paired or not, and no agent tool or MCP client does either.
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'Mentions are only on the computer running fn internet.', 'this_computer_only');
        if (path === '/api/inbox') {
          method(req, ['GET']);
          const values = query(url, ['show', 'limit', 'after']);
          json(res, 200, service.inbox({ ...(values.show !== undefined ? { show: values.show } : {}), ...(values.after !== undefined ? { after: values.after } : {}), ...(values.limit !== undefined ? { limit: integer(values.limit, 'limit', 1, 100) } : {}) }));
        } else if (path === '/api/inbox/refresh') {
          method(req, ['POST']); query(url, []);
          z.object({}).strict().parse(await readJson(req));
          json(res, 200, await service.inboxRefresh());
        } else {
          method(req, ['PATCH']); query(url, []);
          const body = await readJson(req);
          try { json(res, 200, service.inboxUpdate(path.slice('/api/inbox/'.length), body)); }
          catch (error) {
            if (error instanceof InboxConflict) { json(res, 409, { error: error.message, code: 'stale', current: error.current }); return; }
            if (error instanceof Error && error.message === 'Mention not found.') throw new HttpError(404, error.message);
            throw error;
          }
        }
      } else if (/^\/api\/inbox\/[^/]+\/images\/[^/]+$/.test(path)) {
        // A picture can't carry the token, so this only needs this computer. It's a public post's picture, by name.
        method(req, ['GET', 'HEAD']); query(url, []);
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Mentions are only on the computer running fn internet.', 'this_computer_only');
        const parts = path.split('/');
        let image;
        try { image = await service.inboxImage(parts[3]!, z.enum(POST_IMAGE_SLOTS).parse(parts[5])); }
        catch (error) {
          if (error instanceof z.ZodError) throw error;
          throw new HttpError(502, 'Image unavailable.');
        }
        if (!image) throw new HttpError(404, 'There is no image here.');
        sendImage(req, res, image, KEEP_PICTURE.mention);
      } else if (path === '/api/people') {
        method(req, ['GET']);
        const values = query(url, ['network', 'collecting', 'favorite', 'query', 'sort', 'limit', 'after']);
        json(res, 200, service.people({
          ...(values.network !== undefined ? { network: values.network } : {}), ...(values.query !== undefined ? { query: values.query } : {}), ...(values.after !== undefined ? { after: values.after } : {}), ...(values.sort !== undefined ? { sort: values.sort } : {}),
          ...(values.collecting !== undefined ? { collecting: boolean(values.collecting, 'collecting') } : {}), ...(values.favorite !== undefined ? { favorite: boolean(values.favorite, 'favorite') } : {}),
          ...(values.limit !== undefined ? { limit: integer(values.limit, 'limit', 1, 100) } : {}),
        }));
      } else if (path === '/api/people/posts') {
        // Posts from everyone, across networks, as People shows them. Reads the library, and never collects.
        method(req, ['GET']);
        const values = query(url, ['network', 'favorite', 'unread', 'query', 'limit', 'after']);
        json(res, 200, service.peoplePosts({
          ...(values.network !== undefined ? { network: values.network } : {}), ...(values.query !== undefined ? { query: values.query } : {}), ...(values.after !== undefined ? { after: values.after } : {}),
          ...(values.favorite !== undefined ? { favorite: boolean(values.favorite, 'favorite') } : {}), ...(values.unread !== undefined ? { unread: boolean(values.unread, 'unread') } : {}),
          ...(values.limit !== undefined ? { limit: integer(values.limit, 'limit', 1, 100) } : {}),
        }));
      } else if (path === '/api/people/posts/mark-read') {
        method(req, ['POST']); query(url, []);
        json(res, 200, service.peoplePostsMarkRead(await readJson(req)));
      } else if (path === '/api/people/mentions') {
        // What the Ask field offers after an @. It reads names from the library and nothing else.
        method(req, ['GET']);
        const values = query(url, ['query', 'limit']);
        json(res, 200, service.peopleMentions({ ...(values.query !== undefined ? { query: values.query } : {}), ...(values.limit !== undefined ? { limit: integer(values.limit, 'limit', 1, 10) } : {}) }));
      } else if (/^\/api\/people\/[^/]+$/.test(path)) {
        // A favorite is local and free. Pausing goes through PATCH /sources/{id}, which keeps X's rule about this computer.
        method(req, ['GET', 'PATCH']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/people/'.length));
        if (req.method === 'GET') json(res, 200, service.person(id));
        else json(res, 200, service.personFavorite(id, z.object({ favorite: z.boolean() }).strict().parse(await readJson(req)).favorite));
      } else if (path === '/api/sources') {
        method(req, ['GET', 'POST']);
        if (req.method === 'GET') {
          const values = query(url, ['limit', 'offset', 'connectorId', 'query', 'folder']);
          const page = service.sourceList({ limit: integer(values.limit, 'limit', 1, 100) ?? 100, offset: integer(values.offset, 'offset', 0, 1_000_000), ...(values.connectorId !== undefined ? { connectorId: values.connectorId } : {}), ...(values.query !== undefined ? { query: values.query } : {}), ...(values.folder !== undefined ? { folder: values.folder } : {}) });
          json(res, 200, { ...page, items: service.sourceViews(page.items) });
        } else {
          query(url, []);
          const input = z.object({ connectorId: z.string().min(1).max(100), name: z.string().min(1).max(200), config: z.record(z.string(), z.unknown()), weight: z.number().min(0).max(10).optional(), folder: z.string().trim().max(60).nullable().optional() }).strict().parse(await readJson(req));
          if (service.sourceStartsXFollowCheck(input.connectorId) && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_CHECK_HERE, 'this_computer_only');
          json(res, 201, service.sourceView(service.sourceAdd(input)));
        }
      } else if (path === '/api/podcasts/transcripts/search') {
        method(req, ['GET']);
        const values = query(url, ['query', 'limit', 'offset', 'after']);
        json(res, 200, service.searchPodcastTranscripts({ query: values.query, limit: integer(values.limit, 'limit', 1, 20), offset: integer(values.offset, 'offset', 0, Number.MAX_SAFE_INTEGER), after: values.after }));
      } else if (path === '/api/podcasts/jobs') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.podcasts.jobs());
      } else if (path === '/api/podcasts/recent') {
        method(req, ['GET']);
        const values = query(url, ['limit']);
        json(res, 200, service.podcasts.recentlyPlayed(integer(values.limit, 'limit', 1, 50) ?? 20));
      } else if (path === '/api/podcasts/queue') {
        query(url, []); method(req, ['GET', 'PATCH']);
        if (req.method === 'GET') json(res, 200, service.podcasts.upNext());
        else {
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Up Next is managed on this computer.', 'this_computer_only');
          const change = service.podcasts.changeUpNext(await readJson(req));
          if (change.download) track(service.podcasts.start());
          json(res, 200, change.queue);
        }
      } else if (/^\/api\/podcasts\/sources\/[^/]+\/related$/.test(path)) {
        method(req, ['GET', 'POST']); query(url, []);
        const id = decodeURIComponent(path.split('/')[4]!);
        if (req.method === 'GET') json(res, 200, service.podcasts.related(id));
        else {
          if (!here) throw new HttpError(403, 'Related shows can only be added on this computer.', 'this_computer_only');
          json(res, 200, await service.addRelatedPodcast(id, await readJson(req)));
        }
      } else if (path === '/api/podcasts/playback' || /^\/api\/podcasts\/sources\/[^/]+\/playback$/.test(path)) {
        method(req, ['GET', 'PATCH']); query(url, []);
        const id = path === '/api/podcasts/playback' ? null : decodeURIComponent(path.split('/')[4]!);
        if (req.method === 'GET') json(res, 200, service.podcasts.playback(id));
        else {
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Playback preferences are managed on this computer.', 'this_computer_only');
          json(res, 200, service.podcasts.setPlayback(id, await readJson(req)));
        }
      } else if (path === '/api/podcasts/library') {
        // The Podcasts defaults and the storage ceiling for all podcast audio. Any device may read them, and only this
        // computer changes them, as with a show's own settings.
        method(req, ['GET', 'PUT']); query(url, []);
        if (req.method === 'GET') json(res, 200, service.podcasts.library());
        else {
          const body = await readJson(req);
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Podcast downloads and storage are managed on this computer.', 'this_computer_only');
          json(res, 200, service.podcasts.setLibrary(body));
        }
      } else if (/^\/api\/podcasts\/sources\/[^/]+(?:\/(?:preview|remove-downloads|transcribe-downloads))?$/.test(path)) {
        const parts = path.split('/');
        const id = decodeURIComponent(parts[4]!);
        const action = parts[5];
        query(url, []);
        if (!action && req.method === 'GET') json(res, 200, service.podcasts.status(id));
        else {
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Podcast downloads and storage are managed on this computer.', 'this_computer_only');
          if (action === 'preview') {
            method(req, ['POST']);
            const body = z.strictObject({ settings: z.unknown().optional(), all: z.boolean().optional() }).parse(await readJson(req));
            json(res, 200, service.podcasts.preview(id, body.settings, body.all));
          } else if (action === 'transcribe-downloads') {
            method(req, ['POST']);
            z.strictObject({}).parse(await readJson(req));
            const result = service.podcasts.transcribeDownloads(id);
            if (result.queued) track(service.podcasts.start());
            json(res, 202, result);
          } else if (action === 'remove-downloads') {
            method(req, ['POST']);
            const body = z.strictObject({ token: z.string() }).parse(await readJson(req));
            json(res, 200, service.podcasts.removeDownloads(id, body.token));
          } else {
            method(req, ['PUT']);
            const body = z.strictObject({ settings: z.unknown(), token: z.string().optional() }).parse(await readJson(req));
            json(res, 200, service.podcasts.configure(id, body.settings, body.token));
          }
        }
      } else if (MEDIA_LINK.test(path)) {
        method(req, ['GET', 'HEAD']); query(url, []);
        sendAudio(req, res, service.linkedAudio(decodeURIComponent(path.slice('/api/media/'.length)), req.headers.range));
      } else if (exportingClip) {
        method(req, ['POST']); query(url, []);
        const controller = new AbortController(), abort = () => controller.abort();
        res.once('close', abort);
        try {
          const clip = await service.podcasts.exportClip(decodeURIComponent(path.split('/')[4]!), await readJson(req), controller.signal);
          if (!res.destroyed) {
            res.writeHead(200, { 'Content-Type': clip.mime, 'Content-Length': clip.bytes.length, 'Cache-Control': 'private, no-store' });
            res.end(clip.bytes);
          }
        } finally { res.off('close', abort); }
      } else if (/^\/api\/podcasts\/episodes\/[^/]+(?:\/(?:audio|play|progress|download|transcribe|transcript-speakers|generate-chapters|cancel|pin|remove-download|remove-transcript|undo-markers))?$/.test(path)) {
        const parts = path.split('/');
        const id = decodeURIComponent(parts[4]!);
        const action = parts[5];
        query(url, action === 'audio' ? ['revision'] : []);
        if (!action) { method(req, ['GET']); json(res, 200, service.podcasts.read(id)); }
        else if (action === 'audio') {
          method(req, ['GET', 'HEAD']);
          const revision = z.string().regex(/^[a-f0-9]{64}$/).optional().parse(url.searchParams.get('revision') ?? undefined);
          sendAudio(req, res, service.podcasts.audio(id, req.headers.range, revision));
        } else if (action === 'play') {
          // Where a phone plays it from. A link to the library is made for the device that asked, and ends if it goes.
          method(req, ['GET']); query(url, []);
          const play = service.podcasts.play(id, caller?.id ?? null);
          json(res, 200, play.from === 'library' ? { from: play.from, url: `${url.origin}/api/v1/media/${play.token}`, expiresAt: play.expiresAt, mime: play.mime, bytes: play.bytes } : play);
        } else if (action === 'progress') {
          method(req, ['PATCH']); json(res, 200, service.podcasts.progress(id, await readJson(req)));
        } else if (action === 'transcript-speakers') {
          method(req, ['PATCH']);
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Podcast downloads and storage are managed on this computer.', 'this_computer_only');
          json(res, 200, service.podcasts.setTranscriptSpeakers(id, await readJson(req)));
        } else {
          method(req, ['POST']);
          if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Podcast downloads and storage are managed on this computer.', 'this_computer_only');
          if (action === 'undo-markers') {
            const { batch } = z.strictObject({ batch: z.string().regex(/^[a-f0-9]{64}$/) }).parse(await readJson(req));
            json(res, 200, service.podcasts.undoMarkers(id, batch));
          } else if (action === 'pin') {
            const body = z.strictObject({ pinned: z.boolean() }).parse(await readJson(req));
            json(res, 200, service.podcasts.pin(id, body.pinned));
          } else if (action === 'transcribe') {
            const body = transcribeRequest.parse(await readJson(req));
            const state = service.podcasts.queue(id, 'transcript', false, undefined, body.provider);
            track(service.podcasts.start());
            json(res, 202, state);
          } else if (action === 'generate-chapters') {
            z.strictObject({}).parse(await readJson(req));
            const { detail, task } = service.podcasts.startChapterGeneration(id, { scheduled: false, force: true });
            track(task);
            json(res, 202, detail);
          } else {
            z.strictObject({}).parse(await readJson(req));
            if (action === 'download') {
              const state = service.podcasts.queue(id, 'download');
              track(service.podcasts.start());
              json(res, 202, state);
            } else if (action === 'cancel') json(res, 200, service.podcasts.cancel(id));
            else if (action === 'remove-download') json(res, 200, service.podcasts.removeDownload(id));
            else json(res, 200, await service.podcasts.removeTranscript(id, () => service.backupCreate()));
          }
        }
      } else if (path === '/api/schedules') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.scheduleStatus());
      } else if (path === '/api/schedules/overview') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { scheduled: Boolean(scheduler), items: service.scheduleOverview() });
      } else if (path === '/api/collection-log') {
        method(req, ['GET']);
        const values = query(url, ['sourceId', 'runId', 'limit', 'after']);
        json(res, 200, service.collectionHistory({ ...values, limit: integer(values.limit, 'limit', 1, 100) }));
      } else if (path === '/api/refreshes') {
        method(req, ['GET']);
        const values = query(url, ['limit', 'offset', 'startedBy', 'after']);
        json(res, 200, service.refreshRuns({ limit: integer(values.limit, 'limit', 1, 100) ?? 20, offset: integer(values.offset, 'offset', 0, 1_000_000) ?? 0, ...(values.startedBy === undefined ? {} : { startedBy: values.startedBy }), ...(values.after === undefined ? {} : { after: values.after }) }));
      } else if (path === '/api/refreshes/stop') {
        // Stopping only leaves sources for later, so anyone who could have started the refresh can stop it.
        method(req, ['POST']); query(url, []);
        z.object({}).strict().parse(await readJson(req));
        json(res, 200, service.refreshStop());
      } else if (path === '/api/refreshes/current') {
        method(req, ['GET']); query(url, []);
        json(res, 200, { running: service.refreshProgress(), last: service.lastRefreshProgress() });
      } else if (path.startsWith('/api/refreshes/')) {
        method(req, ['GET']); query(url, []);
        const run = service.refreshRun(decodeURIComponent(path.slice('/api/refreshes/'.length)));
        if (!run) throw new HttpError(404, 'That refresh isn\'t in the log any more.');
        json(res, 200, run);
      } else if (path === '/api/schedules/default') {
        method(req, ['PUT']); query(url, []);
        json(res, 200, service.scheduleSetDefault(z.object({ hours: z.array(z.number()) }).strict().parse(await readJson(req)).hours));
      } else if (/^\/api\/schedules\/sections\/[^/]+$/.test(path)) {
        method(req, ['PUT']); query(url, []);
        const section = path.slice('/api/schedules/sections/'.length);
        const { hours } = z.object({ hours: z.array(z.number()).nullable() }).strict().parse(await readJson(req));
        if (service.scheduleStartsXFollowCheck({ scope: 'section', section, hours }) && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_CHECK_HERE, 'this_computer_only');
        json(res, 200, service.scheduleSetSection(section, hours));
      } else if (/^\/api\/sources\/[^/]+\/schedule$/.test(path)) {
        method(req, ['GET', 'PUT']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/sources/'.length, -'/schedule'.length));
        json(res, 200, req.method === 'GET' ? service.sourceScheduleRead(id) : service.sourceScheduleSet(id, z.object({ hours: z.array(z.number()).nullable() }).strict().parse(await readJson(req)).hours));
      } else if (path === '/api/retention') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.retentionStatus());
      } else if (path === '/api/retention/preview') {
        method(req, ['POST']); query(url, []);
        json(res, 200, service.retentionPreview(await readJson(req)));
      } else if (path === '/api/retention/default' || /^\/api\/retention\/sections\/[^/]+$/.test(path)) {
        method(req, ['PUT']); query(url, []);
        const input = keepBody.parse(await readJson(req));
        const change = path === '/api/retention/default' ? { scope: 'default', keep: input.keep } : { scope: 'section', section: path.slice('/api/retention/sections/'.length), keep: input.keep };
        if (service.retentionPreview(change).keepsLess && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, KEEP_LESS_HERE, 'this_computer_only');
        json(res, 200, await service.retentionSet(change, input.removes));
      } else if (/^\/api\/sources\/[^/]+\/removal$/.test(path)) {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.sourceRemovalPreview(decodeURIComponent(path.slice('/api/sources/'.length, -'/removal'.length))));
      } else if (/^\/api\/sources\/[^/]+\/remove$/.test(path)) {
        method(req, ['POST']); query(url, []);
        const input = z.object({ removes: z.number().int().min(0).optional() }).strict().parse(await readJson(req));
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Removing a source can only be done on this computer.', 'this_computer_only');
        json(res, 200, await service.sourceRemove(decodeURIComponent(path.slice('/api/sources/'.length, -'/remove'.length)), input.removes));
      } else if (/^\/api\/sources\/[^/]+\/retention$/.test(path)) {
        method(req, ['GET', 'PUT']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/sources/'.length, -'/retention'.length));
        if (req.method === 'GET') json(res, 200, service.sourceRetentionRead(id));
        else {
          const input = keepBody.parse(await readJson(req));
          const change = { scope: 'source', sourceId: id, keep: input.keep };
          if (service.retentionPreview(change).keepsLess && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, KEEP_LESS_HERE, 'this_computer_only');
          json(res, 200, await service.retentionSet(change, input.removes));
        }
      } else if (/^\/api\/sources\/[^/]+$/.test(path)) {
        method(req, ['GET', 'PATCH']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/sources/'.length));
        if (req.method === 'GET') { json(res, 200, service.sourceView(service.sourceRead(id))); return; }
        const input = z.object({ enabled: z.boolean().optional(), weight: z.number().min(0).max(10).optional(), name: z.string().min(1).max(200).optional(), folder: z.string().trim().max(60).nullable().optional() }).strict().parse(await readJson(req));
        if (input.enabled === true && service.sourceStartsXFollowCheck(service.sourceRead(id).connectorId) && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, X_CHECK_HERE, 'this_computer_only');
        json(res, 200, service.sourceView(service.sourceUpdate(id, input)));
      } else if (path === '/api/changes') {
        method(req, ['GET']);
        const values = query(url, ['since', 'limit']);
        // Chats are the agent's record, so they come only to a caller that may use the agent.
        const chats = caller ? caller.granted.includes('agent') : agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']);
        json(res, 200, service.changes({ since: values.since, limit: integer(values.limit, 'limit', 1, 500) }, { chats }));
      } else if (path === '/api/items') {
        method(req, ['GET']);
        const values = query(url, ['limit', 'offset', 'sourceId', 'connectorId', 'folder', 'author', 'since', 'until', 'unread', 'saved', 'query', 'after']);
        json(res, 200, service.itemList({
          limit: integer(values.limit, 'limit', 1, 100), offset: integer(values.offset, 'offset', 0, 1_000_000),
          sourceId: values.sourceId, connectorId: values.connectorId, folder: values.folder, author: values.author, since: values.since, until: values.until,
          unread: boolean(values.unread, 'unread'), saved: boolean(values.saved, 'saved'), query: values.query, after: values.after,
        }));
      } else if (path === '/api/items/mark-read') {
        method(req, ['POST']); query(url, []);
        json(res, 200, service.itemsMarkRead(await readJson(req) as Parameters<InternetService['itemsMarkRead']>[0]));
      } else if (path === '/api/items/save-url') {
        method(req, ['POST']); query(url, []);
        json(res, 200, await service.itemSaveUrl(await readJson(req) as Parameters<InternetService['itemSaveUrl']>[0]));
      } else if (/^\/api\/items\/[^/]+\/images\/[^/]+$/.test(path) || /^\/api\/sources\/[^/]+\/avatar$/.test(path)) {
        method(req, ['GET', 'HEAD']); query(url, []);
        const parts = path.split('/');
        const id = decodeURIComponent(parts[3]!);
        let image;
        try { image = parts[2] === 'sources' ? await service.sourceAvatar(id) : await service.itemPostImage(id, z.enum(POST_IMAGE_SLOTS).parse(parts[5])); }
        catch (error) {
          if (error instanceof z.ZodError || (error instanceof Error && error.message.startsWith('Item not found.'))) throw error;
          throw new HttpError(502, 'Image unavailable.');
        }
        if (!image) throw new HttpError(404, 'There is no image here.');
        // A person's picture keeps its address when it changes, so its own tag lets a client keep a copy until it does.
        sendImage(req, res, image, parts[2] === 'sources' ? KEEP_PICTURE.person : KEEP_PICTURE.item);
      } else if (/^\/api\/items\/[^/]+\/thread$/.test(path)) {
        // Reading never fetches. Loading is a separate POST, so drawing a post can never make a request by itself.
        method(req, ['GET', 'POST']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/items/'.length, -'/thread'.length));
        if (req.method === 'GET') json(res, 200, service.threadRead(id));
        else {
          z.object({}).strict().parse(await readJson(req));
          json(res, 200, await service.threadLoad(id));
        }
      } else if (/^\/api\/items\/[^/]+\/thread\/watch$/.test(path)) {
        // A watch reads again by itself for two hours, so only this computer starts one, and only where the schedule runs.
        method(req, ['POST', 'DELETE']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/items/'.length, -'/thread/watch'.length));
        if (req.method === 'DELETE') {
          if (req.headers['x-fn-internet'] !== '1') throw new HttpError(403, 'Mutation requests require X-Fn-Internet: 1.', 'marker_missing');
          json(res, 200, service.threadUnwatch(id));
          return;
        }
        z.object({}).strict().parse(await readJson(req));
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'A conversation can only be watched from the computer running fn internet.', 'this_computer_only');
        if (!scheduler) throw new HttpError(409, 'Watching a conversation needs Refresh automatically on, in Settings.', 'not_set_up');
        json(res, 200, await service.threadWatch(id));
      } else if (/^\/api\/thread-posts\/[^/]+\/images\/[^/]+$/.test(path)) {
        method(req, ['GET', 'HEAD']); query(url, []);
        const parts = path.split('/');
        let image;
        try { image = await service.threadPostImage(decodeURIComponent(parts[3]!), z.enum(POST_IMAGE_SLOTS).parse(parts[5])); }
        catch (error) {
          if (error instanceof z.ZodError) throw error;
          throw new HttpError(502, 'Image unavailable.');
        }
        if (!image) throw new HttpError(404, 'There is no image here.');
        sendImage(req, res, image, KEEP_PICTURE.conversation);
      } else if (/^\/api\/items\/[^/]+\/image$/.test(path)) {
        method(req, ['GET', 'HEAD']); query(url, []);
        let image;
        try { image = await service.itemImage(decodeURIComponent(path.split('/')[3]!)); }
        catch (error) {
          if (error instanceof Error && error.message.startsWith('Item not found.')) throw error;
          throw new HttpError(502, 'Thumbnail unavailable.');
        }
        if (!image) throw new HttpError(404, 'This item has no thumbnail.');
        sendImage(req, res, image, KEEP_PICTURE.item);
      } else if (/^\/api\/items\/[^/]+\/text$/.test(path)) {
        // The text the library holds for one item, as plain text. It never rides along in a list, so a client asks for it by item.
        method(req, ['GET', 'HEAD']); query(url, []);
        const text = service.itemText(decodeURIComponent(path.split('/')[3]!));
        if (!text) throw new HttpError(404, 'The library holds no text for this item.');
        json(res, 200, text);
      } else if (/^\/api\/items\/[^/]+\/references$/.test(path)) {
        method(req, ['GET']); query(url, []);
        const includeChats = Boolean(
          (here && agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent']))
          || (options.agent && caller?.granted.includes('agent')),
        );
        json(res, 200, service.itemReferences(decodeURIComponent(path.split('/')[3]!), { includeChats }));
      } else if (/^\/api\/items\/[^/]+\/related$/.test(path)) {
        method(req, ['GET']);
        const values = query(url, ['limit']);
        json(res, 200, service.itemRelated(decodeURIComponent(path.split('/')[3]!), { limit: integer(values.limit, 'limit', 1, 50) }));
      } else if (/^\/api\/items\/[^/]+\/remove$/.test(path)) {
        method(req, ['POST']); query(url, []);
        z.object({}).strict().parse(await readJson(req));
        if (!onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Removing an item can only be done on this computer.', 'this_computer_only');
        json(res, 200, await service.itemRemove(decodeURIComponent(path.slice('/api/items/'.length, -'/remove'.length))));
      } else if (/^\/api\/items\/[^/]+$/.test(path)) {
        method(req, ['GET', 'PATCH']); query(url, []);
        const id = decodeURIComponent(path.slice('/api/items/'.length));
        if (req.method === 'GET') {
          json(res, 200, service.itemRead(id));
          return;
        }
        const input = z.object({ read: z.boolean().optional(), saved: z.boolean().optional(), at: z.string().max(40).optional() }).strict().parse(await readJson(req));
        if (input.saved === false && service.savedItemLimit(id) !== null && !onThisComputer(url, req, tailOrigin)) throw new HttpError(403, 'Its connection has a limit on how long it keeps things, so unsaving it could remove it for good. That can only be done on this computer.', 'this_computer_only');
        json(res, 200, service.itemUpdate(id, input));
      } else if (path === '/api/edition') {
        method(req, ['GET', 'POST']);
        if (req.method === 'GET') {
          const values = query(url, ['date']);
          json(res, 200, service.dailyEdition({ date: values.date }));
        } else {
          query(url, []);
          const input = z.object({ date: z.string().optional(), rebuild: z.literal(true) }).strict().parse(await readJson(req));
          json(res, 200, service.dailyEdition(input));
        }
      } else if (path === '/api/home') {
        method(req, ['GET']); query(url, []);
        json(res, 200, service.homeRead());
      } else if (path === '/api/home/more') {
        method(req, ['GET']);
        // Reading, like the page, and it only fixes the order of what it adds for the day, as reading the page does.
        const values = query(url, ['version', 'date', 'after']);
        if (values.version === undefined || values.date === undefined || values.after === undefined) throw new HttpError(400, 'version, date, and after are needed.');
        json(res, 200, service.homeMore({ version: integer(values.version, 'version', 0, 2_000_000_000)!, date: values.date, after: integer(values.after, 'after', 0, MORE_LIMIT)! }));
      } else if (path === '/api/home/preview') {
        method(req, ['GET']);
        // Reading, like the page itself, so a device can show the themes too.
        try { json(res, 200, service.homePreview({ starter: query(url, ['starter']).starter ?? '' })); }
        catch (error) {
          if (error instanceof HomeChoiceError) throw new HttpError(404, error.message);
          throw error;
        }
      } else if (path === '/api/home/versions') {
        method(req, ['GET']);
        const { design } = query(url, ['design']);
        try { json(res, 200, service.homeVersions(design)); }
        catch (error) {
          if (error instanceof HomeChoiceError) throw new HttpError(404, error.message);
          throw error;
        }
      } else if ((path === '/api/home/designs' || path === '/api/home/schedule') && req.method === 'GET') {
        // Reading, like the page itself. Names are the person's words or a theme's.
        query(url, []);
        json(res, 200, path === '/api/home/designs' ? service.homeDesigns() : service.homeSchedule());
      } else if (path === '/api/home/use' || path === '/api/home/undo' || path === '/api/home/refill' || path === '/api/home/render-report' || path === '/api/home/choose' || path === '/api/home/designs' || path === '/api/home/schedule' || path === '/api/home/schedule/undo' || /^\/api\/home\/designs\/[^/]+$/.test(path) || /^\/api\/home\/designs\/[^/]+\/remove$/.test(path)) {
        const designPath = /^\/api\/home\/designs\/([^/]+)(\/remove)?$/.exec(path);
        method(req, designPath && !designPath[2] ? ['PATCH'] : path === '/api/home/schedule' ? ['PUT'] : ['POST']); query(url, []);
        // Reading is open to the tailnet, like the daily selection. Changing what everyone opens to takes this computer, or a device that can approve.
        // A device that signed in was allowed this by name. One paired with a code needs to be able to approve, as before.
        if (!here && !(caller && (caller.scopes ? caller.granted.includes('library.write') : caller.canApprove))) throw new HttpError(403, 'Home can only be changed on this computer, or from a device allowed to change the library.');
        const body = await readJson(req);
        try {
          if (path === '/api/home/use') json(res, 200, service.homeUse(z.object({ starter: z.string().optional(), version: z.number().optional(), design: z.string().optional() }).strict().parse(body)));
          else if (path === '/api/home/undo') json(res, 200, service.homeUndo(z.object({ design: z.string().optional() }).strict().parse(body)));
          else if (path === '/api/home/choose') json(res, 200, service.homeChoose(z.object({ design: z.string() }).strict().parse(body)));
          else if (path === '/api/home/designs') json(res, 201, service.homeDesignAdd(z.object({ name: z.string(), starter: z.string().optional(), from: z.string().optional() }).strict().parse(body)));
          else if (designPath?.[2]) { z.object({}).strict().parse(body); json(res, 200, service.homeDesignRemove({ design: decodeURIComponent(designPath[1]!) })); }
          else if (designPath) json(res, 200, service.homeDesignRename({ design: decodeURIComponent(designPath[1]!), ...z.object({ name: z.string() }).strict().parse(body) }));
          else if (path === '/api/home/schedule') json(res, 200, service.homeScheduleSet(z.object({ times: z.array(z.object({ at: z.string(), design: z.string() }).strict()) }).strict().parse(body)));
          else if (path === '/api/home/schedule/undo') { z.object({}).strict().parse(body); json(res, 200, service.homeScheduleUndo()); }
          else if (path === '/api/home/refill') { z.object({}).strict().parse(body); json(res, 200, service.homeRefill()); }
          else json(res, 200, service.homeRenderReport(z.object({ version: z.number(), state: z.enum(['started', 'finished', 'refused']), reason: z.enum(['hidden-source', 'build-failed', 'froze']).optional() }).strict().parse(body)));
        } catch (error) {
          if (error instanceof HomeChoiceError) throw new HttpError(400, error.message);
          if (error instanceof HomeConflict) throw new HttpError(409, error.message, 'stale');
          throw error;
        }
      } else if (path === '/api/sites' || /^\/api\/sites\/[^/]+\/(?:sections|sign-in|collect)$/.test(path)) {
        // Sites a person signs in to stay on this computer, with this server run's token, like backups and mentions. No
        // other device reaches them, paired or not, and no agent tool or MCP client does either.
        if (!onThisComputer(url, req, tailOrigin) || !agentTokenMatches(options.agent?.token, req.headers['x-fn-internet-agent'])) throw new HttpError(403, 'Sites you sign in to are only managed on the computer running fn internet.', 'this_computer_only');
        query(url, []);
        try {
          if (path === '/api/sites') {
            method(req, ['GET', 'POST']);
            if (req.method === 'GET') json(res, 200, service.siteList());
            else json(res, 201, service.siteAdd(await readJson(req)));
          } else {
            method(req, ['POST']);
            const [, , , site, action] = path.split('/');
            const id = decodeURIComponent(site!);
            if (action === 'sections') json(res, 201, service.siteSectionAdd(id, await readJson(req)));
            else {
              z.object({}).strict().parse(await readJson(req));
              // The window is the person's from here, so this answers as soon as it's open.
              if (action === 'sign-in') json(res, 200, { open: true, site: (await service.siteSignIn(id)).site });
              else json(res, 200, await service.siteCollect(id, 'app'));
            }
          }
        } catch (error) {
          if (error instanceof SiteTermsUnread) throw new HttpError(400, error.message, 'invalid_request', { field: 'termsRead' });
          if (error instanceof SiteBusy) throw new HttpError(409, error.message, 'busy');
          if (error instanceof SiteError) throw error.code === 'no_browser' ? new HttpError(409, error.message, 'not_set_up') : new HttpError(503, error.message, 'unavailable');
          if (error instanceof Error && error.message === 'Site not found.') throw new HttpError(404, 'Site not found.');
          throw error;
        }
      } else if (path === '/api/sync') {
        method(req, ['POST']); query(url, []);
        const input = z.object({ sourceId: z.string().min(1).max(200).optional(), section: z.string().min(1).max(40).optional() }).strict().refine(value => !(value.sourceId && value.section), 'Choose a source or a section.').parse(await readJson(req));
        if (syncing) throw new HttpError(409, 'A refresh is already running.', 'busy');
        syncing = true;
        try {
          const { items, run } = await service.collectNow(input, onThisComputer(url, req, tailOrigin) ? 'app' : 'device');
          json(res, 200, { outcome: syncOutcome(items), ok: items.every(item => item.status === 'ok'), items, failures: items.filter(item => item.status === 'error'), run });
        } finally { syncing = false; }
      } else {
        throw new HttpError(404, 'Not found.');
      }
    } catch (error) { fail(res, error); }
  }
  return server;
}

/** Wait for both sockets and asynchronous work, even if its browser disconnected. */
export async function closeWebServer(server: Server): Promise<void> {
  schedulers.get(server)?.stop();
  clearInterval(watchTimers.get(server));
  automationSchedulers.get(server)?.stop();
  releaseChecks.get(server)?.();
  agents.get(server)?.stop();
  podcastWorkers.get(server)?.close();
  await podcastWorkers.get(server)?.settled();
  // The app's browser doesn't outlive the server, whether it's collecting or showing a sign-in window.
  await siteServices.get(server)?.sitesStop();
  // A hostile feed could otherwise outlast the time the shell gives this server to close.
  stopFeedReads();
  // Drop idle HTTP keep-alive sockets immediately so graceful shutdown finishes well within the shell's stop timeout.
  server.closeIdleConnections?.();
  await new Promise<void>((resolveClosed, reject) => server.close(error => error ? reject(error) : resolveClosed()));
  const pending = pendingRequests.get(server);
  while (pending?.size) await Promise.allSettled([...pending]);
}

/** Private pipe to the desktop shell. Only an opted-in release notice carries the show's display name. */
function desktopEvent(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function main(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
    'data-dir': { type: 'string' }, port: { type: 'string' }, 'tailscale-origin': { type: 'string' }, 'tailscale-user': { type: 'string' },
    'refresh-hours': { type: 'string' }, desktop: { type: 'boolean' }, 'dev-origin': { type: 'string' },
    'podcast-ffmpeg': { type: 'string' }, 'podcast-ffprobe': { type: 'string' }, 'podcast-whisper': { type: 'string' }, 'podcast-model': { type: 'string' },
    'app-version': { type: 'string' }, confirm: { type: 'boolean' }, 'claude-path': { type: 'string' }, 'codex-path': { type: 'string' }, 'grok-path': { type: 'string' }, 'check-key-store': { type: 'string' }, 'check-feed-reader': { type: 'boolean' }, 'check-site-browser': { type: 'boolean' }, 'read-feed': { type: 'boolean' }, 'dev-plain-credentials': { type: 'boolean' }, 'migrate-credentials': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    process.stdout.write('fn-internet-server [--data-dir PATH] [--port 4317] [--tailscale-origin https://host.tailnet.ts.net:8444] [--refresh-hours 7,12,19] [--claude-path PATH] [--codex-path PATH] [--grok-path PATH] [--podcast-ffmpeg PATH] [--podcast-ffprobe PATH] [--podcast-whisper PATH] [--podcast-model PATH] [--check-key-store load|store] [--check-feed-reader] [--check-site-browser] [--migrate-credentials --confirm --data-dir PATH]\nBinds only 127.0.0.1; an optional exact Tailscale Serve origin enables private remote access.\n');
    return;
  }
  if (values['check-key-store'] !== undefined) {
    const result = await checkKeyStore(z.enum(['load', 'store']).parse(values['check-key-store']));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  // How a packaged server reads a feed: it starts itself again, because it has no other file to run.
  if (values['read-feed']) { serveFeedRead(); return; }
  if (values['check-feed-reader']) {
    const result = await checkFeedReader();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  // Whether a packaged server holds the library that moves its browser. It starts nothing, so it shows no dialog.
  if (values['check-site-browser']) {
    const result = await checkSiteBrowser();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const port = integer(values.port, '--port', 1, 65_535) ?? 4317;
  tailscaleOrigin(values['tailscale-origin']);
  const refreshHours = values['refresh-hours'] === undefined ? undefined : parseRefreshHours(values['refresh-hours']);
  // Before anything opens a library, because the wrong one is exactly what this is here to stop. The packaged app has no
  // CLI, and it's this program that has to be able to read the key afterwards. It's a person who runs this.
  if (values['migrate-credentials']) {
    let credentials: CredentialStore | undefined;
    let release: (() => void) | undefined;
    try {
      if (!values['data-dir']) throw new Error("Name the library with --data-dir, so this can't reach the wrong one.");
      if (!values.confirm) throw new Error("This moves every key into encrypted files, which a version older than this can't read. Stop everything else using this library, then add --confirm.");
      refuseIfServedElsewhere(values['data-dir'], process.argv[1]);
      release = holdLibrary(resolve(values['data-dir']));
      credentials = new CredentialStore(resolve(values['data-dir']));
      await credentials.ready(CREDENTIALS_WAIT_MS);
      const result = await credentials.migrate(MIGRATE_WAIT_MS);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.plainLeft.length) process.exitCode = 1;
    } catch (error) {
      let partWay = false;
      try { partWay = credentials?.mode() === 'migrating'; } catch { /* Then it can't say so. */ }
      process.stderr.write(`${partWay ? 'Saved keys are part way through moving, and every one still reads with the key. Run this again to finish.' : 'Saved keys were not moved.'} ${error instanceof Error ? error.message : ''}\n`);
      process.exitCode = 1;
    }
    // A prompt nobody has answered would otherwise keep this process open, and exiting lets go of the library.
    if (credentials?.waiting) process.exit();
    release?.();
    return;
  }
  const dataDir = values['data-dir'] ?? defaultDataDir();
  const agentCliPaths: AgentCliPaths = {
    ...(values['claude-path'] ? { claude: validateAgentCliPath(values['claude-path']) } : {}),
    ...(values['codex-path'] ? { codex: validateAgentCliPath(values['codex-path']) } : {}),
    ...(values['grok-path'] ? { grok: validateAgentCliPath(values['grok-path']) } : {}),
  };
  const service = createService(dataDir);
  service.podcasts.tools = { ...service.podcasts.tools,
    ...(values['podcast-ffprobe'] ? { ffprobe: validateAgentCliPath(values['podcast-ffprobe']) } : {}),
    ...(values['podcast-ffmpeg'] ? { ffmpeg: validateAgentCliPath(values['podcast-ffmpeg']) } : {}),
    ...(values['podcast-whisper'] ? { whisper: validateAgentCliPath(values['podcast-whisper']) } : {}),
    ...(values['podcast-model'] ? { model: validateAgentCliPath(values['podcast-model']) } : {}),
  };
  // Development builds change identity every time, so they'd need approving every time. This never undoes encryption.
  if (values['dev-plain-credentials'] && ['new', 'private-file'].includes(service.credentialMode())) {
    try { await service.credentialUsePrivateFiles(); }
    catch { /* It has encrypted files, so it isn't this flag's to change. */ }
  }
  await service.credentialsReady(CREDENTIALS_WAIT_MS);
  // Starting never begins a move, but it finishes one that stopped part way, which only ever acts on what the key can open.
  try {
    const { moved, plainLeft } = await service.credentialResumeMigration(CREDENTIALS_WAIT_MS);
    if (moved.length) process.stderr.write(`Finished moving ${moved.length} saved keys into encrypted files.\n`);
    if (plainLeft.length) process.stderr.write(`${plainLeft.length} plain key files don't match what's encrypted, so they count for nothing and were left. See credentials storage.\n`);
    if (service.credentialStorage().goingBack && service.credentialMode() === 'private-file') process.stderr.write("Going back to plain files stopped part way. Keys that are due a refresh can't be used until credentials decrypt-to-files finishes it.\n");
  } catch (error) {
    let partWay = false;
    try { partWay = service.credentialMode() === 'migrating'; } catch { /* Then it can't say so. */ }
    process.stderr.write(`${partWay ? 'Saved keys are still part way through moving.' : "Saved keys can't be used yet."} ${error instanceof Error ? error.message : ''}\n`);
  }
  const agentToken = createAgentToken();
  // Written before listening, so a local program never reads a token older than this server.
  service.publishAgentToken(agentToken);
  const { agent, detector: agentClis } = createAgent(service, { paths: agentCliPaths, ...(values['app-version'] ? { appVersion: values['app-version'] } : {}) });
  const server = createWebServer(service, {
    tailscaleOrigin: values['tailscale-origin'], tailscaleUser: values['tailscale-user'], refreshHours, version: values['app-version'],
    agent: { token: agentToken, service: agent },
    agentClis,
    agentCliReleases: new AgentCliReleases(),
    appOrigins: values.desktop ? [desktopAppOrigin(), ...(values['dev-origin'] ? [values['dev-origin']] : [])] : [],
    ...(values.desktop ? { onPendingSignIn: (id: string | null) => desktopEvent({ event: 'pending-sign-in', id }) } : {}),
  });
  try {
    await new Promise<void>((resolveListening, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolveListening(); });
    });
  } catch (error) { service.close(); throw error; }
  if (values.desktop) desktopEvent({ event: 'listening', port, dataDir: resolve(dataDir), agentToken });
  else process.stdout.write(`fn internet server is available at http://127.0.0.1:${port}/api/v1\n`);
  // A refresh might have run in the CLI while the desktop window was hidden. Only a desktop sidecar claims these notices.
  const notices = values.desktop ? setInterval(() => {
    try {
      const notice = service.podcasts.takeReleaseNotice();
      if (notice) desktopEvent({ event: 'podcast-release', ...notice });
    } catch { /* Another library process may briefly own the write lock. Try on the next tick. */ }
  }, 5000).unref() : null;
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    if (notices) clearInterval(notices);
    // A credential prompt nobody has answered would otherwise keep this process open.
    void closeWebServer(server)
      .catch(() => { process.exitCode = 1; })
      .finally(() => {
        try { service.close(); } catch { process.exitCode = 1; }
        if (values.desktop || service.credentialsWaiting) process.exit();
      });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  // The shell holds this pipe open, so its exit stops the server on every platform, even after a crash.
  if (values.desktop) { process.stdin.once('end', shutdown); process.stdin.once('close', shutdown); process.stdin.resume(); }
}

function safeStartupDetail(error: unknown): string | null {
  if (error instanceof HttpError) return error.message;
  if (!(error instanceof Error)) return null;
  const text = error.message.replace(/[\r\n]+/g, ' ').trim();
  if (/needs a newer version of fn internet|from before fn internet|Could not back up|not a usable fn internet library|writable by others|already running|data directory/i.test(text)) {
    return text.slice(0, 240);
  }
  return null;
}

function startupFailure(error: unknown): void {
  const inUse = error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
  const detail = inUse ? 'That local port is already in use.' : safeStartupDetail(error);
  if (process.argv.includes('--desktop')) {
    desktopEvent({ event: 'error', code: inUse ? 'port_in_use' : 'startup_failed', ...(detail ? { message: detail } : {}) });
  }
  process.stderr.write(`${detail ?? 'Could not start the local server. Check the arguments and data directory.'}\n`);
  process.exitCode = 1;
}

// A packaged single executable has no script path, so it is always the entry point.
if (sea.isSea() || (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)) {
  void main(process.argv.slice(2)).catch(startupFailure);
}
