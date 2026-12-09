import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Device, DeviceAccess } from './devices.js';

/**
 * Sign-in for the owner's other devices, as OAuth 2.0 for native apps: an authorization code with PKCE, and no client
 * secret. Approving a device in the app on this computer is the login. There are no passwords and no accounts, so a
 * token says which device is calling, never which person. See docs/client-login-plan.html.
 *
 * A request waiting to be approved and a code waiting to be swapped live in memory, so a restart loses them, as it does
 * a provider sign-in that's part way through. Tokens are the devices' own, kept as hashes by `DeviceAccess`.
 */

/** What a device may be allowed. A client asks for some, and the person approving can allow fewer. */
export const LOGIN_SCOPES = ['library.read', 'library.write', 'agent', 'agent.approve'] as const;
export type LoginScope = typeof LOGIN_SCOPES[number];
export const SCOPE_WORDS: Readonly<Record<LoginScope, string>> = {
  'library.read': 'Read your library',
  'library.write': 'Mark things read and saved, and change sources, schedules, and Home',
  agent: 'Chat with the agent',
  'agent.approve': 'Apply the agent\'s cards for you',
};

/**
 * The clients that may sign in, and exactly where each may be sent back to. A code goes to the redirect address, so a
 * wrong one hands it to someone else: there's no open registration, and a new client is a line here.
 */
const CLIENTS: Readonly<Record<string, { name: string; redirects: readonly string[]; loopback?: true }>> = {
  'fn-internet-ios': { name: 'fn internet for iPhone and iPad', redirects: ['fninternet://oauth/callback'] },
  'fn-internet-android': { name: 'fn internet for Android', redirects: ['fninternet://oauth/callback'] },
  // A program on a computer listens on a port it picks, which the specification for native apps allows.
  'fn-internet-cli': { name: 'A program on a computer', redirects: [], loopback: true },
};

const REQUEST_MS = 5 * 60_000;
const CODE_MS = 60_000;
export const QR_TICKET_MS = 3 * 60_000;
/** How long a used code is remembered, so that using it twice is noticed. */
const USED_CODE_MS = 10 * 60_000;
export const QR_GRANT_TYPE = 'urn:fn-internet:qr-pair';
const CHECK_LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ';
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;

const hashed = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const deviceName = z.string().transform(name => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()).pipe(z.string().min(1).max(60));

/** Something wrong with a sign-in that has to be shown on the page, because there's nowhere safe to send the browser. */
export class LoginPageError extends Error {}

/** An error the token and revoke routes answer with, in the shape the specification gives. */
export class LoginTokenError extends Error {
  constructor(readonly error: 'invalid_request' | 'invalid_grant' | 'invalid_client' | 'unsupported_grant_type' | 'invalid_scope' | 'temporarily_unavailable', description: string, readonly status = 400) {
    super(description);
  }
}

interface LoginRequest {
  id: string; browserHash: string; checkCode: string; clientId: string; redirectUri: string; state: string | null; challenge: string;
  scopes: LoginScope[]; name: string; from: string; createdAt: number; expiresAt: number;
  status: 'waiting' | 'approved' | 'declined';
  /** What the person approved, which can be less than was asked for. */
  allowed: LoginScope[]; code: string | null;
}

export interface WaitingLogin { id: string; name: string; client: string; scopes: { id: LoginScope; words: string }[]; checkCode: string; from: string; createdAt: string; expiresAt: string }
export interface LoginTokens { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }
export type LoginStatus =
  | { status: 'waiting'; name: string; checkCode: string; scopes: string[]; expiresAt: string }
  | { status: 'approved' | 'declined'; redirect: string }
  | { status: 'expired' };

/** Whether an address is this computer's own, on any port, with nothing else in it. */
function loopbackRedirect(address: string): boolean {
  let url: URL;
  try { url = new URL(address); } catch { return false; }
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]') && !url.username && !url.password && !url.search && !url.hash;
}

function redirectWith(address: string, values: Record<string, string | null>): string {
  const url = new URL(address);
  for (const [key, value] of Object.entries(values)) if (value !== null) url.searchParams.set(key, value);
  return url.href;
}

export interface QrLoginStart { ticket: string; expiresAt: string; scopes: LoginScope[]; name: string | null }
export interface QrLoginStatus { expiresAt: string; scopes: LoginScope[]; name: string | null }

export class ClientLogin {
  private readonly requests = new Map<string, LoginRequest>();
  private readonly codes = new Map<string, { request: LoginRequest; expiresAt: number }>();
  private qrTicket: { hash: string; scopes: LoginScope[]; name: string | null; expiresAt: number } | null = null;
  /** Codes that were swapped, by hash, with the device each made, so a second use can sign that device out. */
  private readonly used = new Map<string, { deviceId: string; until: number }>();

  constructor(private readonly devices: () => DeviceAccess, private readonly now: () => number) {}

  /** What a client reads first, to find everything else. `issuer` is the address the client reached the server at. */
  metadata(issuer: string) {
    return {
      issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token', QR_GRANT_TYPE], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: [...LOGIN_SCOPES],
    };
  }

  private tidy(): void {
    const now = this.now();
    for (const [id, request] of this.requests) if (request.expiresAt <= now) this.requests.delete(id);
    for (const [hash, code] of this.codes) if (code.expiresAt <= now) this.codes.delete(hash);
    for (const [hash, entry] of this.used) if (entry.until <= now) this.used.delete(hash);
    if (this.qrTicket && this.qrTicket.expiresAt <= now) this.qrTicket = null;
  }

  /**
   * Creates one short-lived, single-use pairing ticket for a QR code shown on this computer.
   * Because the owner already initiated it on this computer, scanning on a phone exchanges it directly for OAuth tokens.
   */
  async startQrLogin(input: unknown = {}): Promise<QrLoginStart> {
    this.tidy();
    const { name, scopes } = z.object({
      name: deviceName.optional(),
      scopes: z.array(z.enum(LOGIN_SCOPES)).min(1).max(LOGIN_SCOPES.length).default(['library.read', 'library.write']),
    }).strict().parse(input);
    const allowed = LOGIN_SCOPES.filter(scope => scopes.includes(scope));
    if (!allowed.length) throw new LoginTokenError('invalid_scope', 'Allow at least one permission.');
    if (allowed.includes('agent.approve') && !allowed.includes('agent')) throw new LoginTokenError('invalid_scope', 'Applying the agent\'s cards needs chatting with the agent too.');
    await this.devices().ready();
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + QR_TICKET_MS;
    this.qrTicket = { hash: hashed(ticket), scopes: allowed, name: name ?? null, expiresAt };
    return { ticket, expiresAt: new Date(expiresAt).toISOString(), scopes: allowed, name: name ?? null };
  }

  /** Cancels any waiting QR pairing ticket. */
  cancelQrLogin(): void {
    this.qrTicket = null;
  }

  /** Whether a QR pairing ticket is still waiting to be scanned. Never exposes the ticket. */
  activeQrLogin(): QrLoginStatus | null {
    this.tidy();
    if (!this.qrTicket) return null;
    return { expiresAt: new Date(this.qrTicket.expiresAt).toISOString(), scopes: [...this.qrTicket.scopes], name: this.qrTicket.name };
  }

  /**
   * Starts a sign-in. A client or redirect address that isn't in the table is said on the page, because the browser
   * can't safely be sent anywhere. Anything else wrong goes back to the client, as `redirect`.
   */
  begin(params: URLSearchParams, from: string): { id: string; browser: string } | { redirect: string } {
    this.tidy();
    const clientId = params.get('client_id') ?? '';
    const client = Object.hasOwn(CLIENTS, clientId) ? CLIENTS[clientId]! : null;
    if (!client) throw new LoginPageError('This app isn\'t one fn internet knows, so it can\'t sign in.');
    const redirectUri = params.get('redirect_uri') ?? '';
    if (!(client.redirects.includes(redirectUri) || (client.loopback && loopbackRedirect(redirectUri)))) throw new LoginPageError('This app asked to be sent somewhere fn internet doesn\'t allow, so it can\'t sign in.');
    const state = params.get('state');
    const refuse = (error: string, description: string) => ({ redirect: redirectWith(redirectUri, { error, error_description: description, state }) });
    if (state !== null && state.length > 500) return refuse('invalid_request', 'state is too long.');
    if (params.get('response_type') !== 'code') return refuse('unsupported_response_type', 'Only response_type=code is supported.');
    const challenge = params.get('code_challenge') ?? '';
    if (params.get('code_challenge_method') !== 'S256' || !CHALLENGE.test(challenge)) return refuse('invalid_request', 'A PKCE code_challenge with code_challenge_method=S256 is required.');
    const asked = (params.get('scope') ?? 'library.read').split(/\s+/).filter(Boolean);
    if (asked.some(scope => !(LOGIN_SCOPES as readonly string[]).includes(scope))) return refuse('invalid_scope', `The scopes are ${LOGIN_SCOPES.join(', ')}.`);
    const named = deviceName.safeParse(params.get('device_name') ?? '');
    // One waits at a time, and a new one takes its place, so the one on the Mac is always the newest asked for.
    for (const [id, request] of this.requests) if (request.status === 'waiting') this.requests.delete(id);
    const browser = randomBytes(32).toString('base64url');
    const now = this.now();
    const request: LoginRequest = {
      id: randomUUID(), browserHash: hashed(browser), checkCode: [...randomBytes(4)].map(byte => CHECK_LETTERS[byte % CHECK_LETTERS.length]!).join(''),
      clientId, redirectUri, state, challenge, scopes: LOGIN_SCOPES.filter(scope => asked.includes(scope)), name: named.success ? named.data : client.name,
      from: from.slice(0, 80), createdAt: now, expiresAt: now + REQUEST_MS, status: 'waiting', allowed: [], code: null,
    };
    this.requests.set(request.id, request);
    return { id: request.id, browser };
  }

  /** What the waiting page shows, for the browser that started the request and no other. */
  status(id: string, browser: string | undefined): LoginStatus {
    this.tidy();
    const request = this.requests.get(id);
    if (!request || !browser || !same(request.browserHash, hashed(browser))) return { status: 'expired' };
    if (request.status === 'waiting') return { status: 'waiting', name: request.name, checkCode: request.checkCode, scopes: request.scopes.map(scope => SCOPE_WORDS[scope]), expiresAt: new Date(request.expiresAt).toISOString() };
    if (request.status === 'declined') {
      this.requests.delete(id);
      return { status: 'declined', redirect: redirectWith(request.redirectUri, { error: 'access_denied', error_description: 'The request was declined on the computer running fn internet.', state: request.state }) };
    }
    // The code is made when the browser comes for it, so its minute isn't spent waiting for the page to look again.
    if (request.code === null) {
      request.code = randomBytes(32).toString('base64url');
      this.codes.set(hashed(request.code), { request, expiresAt: this.now() + CODE_MS });
    }
    return { status: 'approved', redirect: redirectWith(request.redirectUri, { code: request.code, state: request.state }) };
  }

  /** What's waiting, for the app on this computer to show. */
  waiting(): { items: WaitingLogin[] } {
    this.tidy();
    return { items: [...this.requests.values()].filter(request => request.status === 'waiting').map(request => ({
      id: request.id, name: request.name, client: CLIENTS[request.clientId]!.name, scopes: request.scopes.map(scope => ({ id: scope, words: SCOPE_WORDS[scope] })),
      checkCode: request.checkCode, from: request.from, createdAt: new Date(request.createdAt).toISOString(), expiresAt: new Date(request.expiresAt).toISOString(),
    })) };
  }

  /** The person's answer, on this computer. They can allow fewer scopes than were asked for, never more, and name the device. */
  async decide(id: string, input: unknown): Promise<{ status: 'approved' | 'declined' }> {
    this.tidy();
    const { decision, scopes, name } = z.object({ decision: z.enum(['approve', 'decline']), scopes: z.array(z.enum(LOGIN_SCOPES)).max(LOGIN_SCOPES.length).optional(), name: deviceName.optional() }).strict().parse(input);
    const request = this.requests.get(id);
    if (!request || request.status !== 'waiting') throw new LoginTokenError('invalid_request', 'That request has expired or was already answered.', 404);
    if (decision === 'decline') { request.status = 'declined'; return { status: 'declined' }; }
    const allowed = request.scopes.filter(scope => (scopes ?? request.scopes).includes(scope));
    if (!allowed.length) throw new LoginTokenError('invalid_scope', 'Allow at least one thing, or decline.');
    // Approving cards means nothing without the chats they come from.
    if (allowed.includes('agent.approve') && !allowed.includes('agent')) throw new LoginTokenError('invalid_scope', 'Applying the agent\'s cards needs chatting with the agent too.');
    await this.devices().ready();
    // This request may have expired, been replaced, or been answered while the credential store was opening.
    this.tidy();
    if (this.requests.get(id) !== request || request.status !== 'waiting') throw new LoginTokenError('invalid_request', 'That request has expired or was already answered.', 404);
    request.allowed = allowed;
    if (name) request.name = name;
    request.status = 'approved';
    // Long enough for the page to come back for its code.
    request.expiresAt = Math.max(request.expiresAt, this.now() + CODE_MS);
    return { status: 'approved' };
  }

  /** Swaps a code, or a refresh token, for tokens. */
  async token(form: URLSearchParams): Promise<LoginTokens> {
    this.tidy();
    const grant = form.get('grant_type');
    if (grant === 'refresh_token') {
      const result = await this.devices().refreshLogin(form.get('refresh_token') ?? '', form.get('client_id'));
      if (!result) throw new LoginTokenError('invalid_grant', 'That refresh token isn\'t good any more. Sign in again.');
      return this.tokens(result);
    }
    if (grant === QR_GRANT_TYPE) {
      const clientId = form.get('client_id') ?? '';
      const client = Object.hasOwn(CLIENTS, clientId) ? CLIENTS[clientId]! : null;
      if (!client) throw new LoginTokenError('invalid_client', 'This app isn\'t one fn internet knows.');
      const ticket = form.get('ticket') ?? '';
      if (!ticket || ticket.length > 200) throw new LoginTokenError('invalid_grant', 'That QR code is invalid or has expired. Generate a new one on your Mac.');
      const ticketHash = hashed(ticket);
      const earlier = this.used.get(ticketHash);
      if (earlier) {
        await this.devices().remove(earlier.deviceId).catch(() => undefined);
        throw new LoginTokenError('invalid_grant', 'That QR code was already used, so the device it signed in has been signed out. Generate a new one on your Mac.');
      }
      const waiting = this.qrTicket;
      if (!waiting || !same(waiting.hash, ticketHash)) throw new LoginTokenError('invalid_grant', 'That QR code is wrong or has expired. Generate a new one on your Mac.');
      // Single-use: clear before issuing tokens.
      this.qrTicket = null;
      const askedRaw = (form.get('scope') ?? '').split(/\s+/).filter(Boolean);
      const allowed = askedRaw.length ? waiting.scopes.filter(scope => askedRaw.includes(scope)) : [...waiting.scopes];
      if (!allowed.length) throw new LoginTokenError('invalid_scope', 'This QR code does not grant any permissions this app requested.');
      if (allowed.includes('agent.approve') && !allowed.includes('agent')) throw new LoginTokenError('invalid_scope', 'Applying the agent\'s cards needs chatting with the agent too.');
      const named = deviceName.safeParse(form.get('device_name') ?? '');
      const name = waiting.name ?? (named.success ? named.data : client.name);
      const signed = await this.devices().signIn({ name, clientId, scopes: allowed });
      this.used.set(ticketHash, { deviceId: signed.device.id, until: this.now() + USED_CODE_MS });
      return this.tokens(signed);
    }
    if (grant !== 'authorization_code') throw new LoginTokenError('unsupported_grant_type', 'Use authorization_code, refresh_token, or urn:fn-internet:qr-pair.');
    const code = form.get('code') ?? '';
    const codeHash = hashed(code);
    const earlier = this.used.get(codeHash);
    if (earlier) {
      // A code used twice was copied by someone, and there's no telling which use was the device's own.
      await this.devices().remove(earlier.deviceId).catch(() => undefined);
      throw new LoginTokenError('invalid_grant', 'That code was already used, so the device it signed in has been signed out. Sign in again.');
    }
    const found = this.codes.get(codeHash);
    if (!found) throw new LoginTokenError('invalid_grant', 'That code is wrong or has expired. Sign in again.');
    // Whatever happens next, it doesn't work a second time.
    this.codes.delete(codeHash);
    this.requests.delete(found.request.id);
    const { request } = found;
    const verifier = form.get('code_verifier') ?? '';
    if (form.get('client_id') !== request.clientId || form.get('redirect_uri') !== request.redirectUri) throw new LoginTokenError('invalid_grant', 'The client or redirect address isn\'t the one the code was made for.');
    if (!VERIFIER.test(verifier) || !same(createHash('sha256').update(verifier).digest('base64url'), request.challenge)) throw new LoginTokenError('invalid_grant', 'The PKCE code_verifier doesn\'t match.');
    const signed = await this.devices().signIn({ name: request.name, clientId: request.clientId, scopes: request.allowed });
    this.used.set(codeHash, { deviceId: signed.device.id, until: this.now() + USED_CODE_MS });
    return this.tokens(signed);
  }

  private tokens(result: { accessToken: string; refreshToken: string; expiresIn: number; scopes: readonly string[] }): LoginTokens {
    return { access_token: result.accessToken, token_type: 'Bearer', expires_in: result.expiresIn, refresh_token: result.refreshToken, scope: result.scopes.join(' ') };
  }

  /** A device gives up its own tokens. It answers the same whether or not the token was one, so it tells a stranger nothing. */
  async revoke(form: URLSearchParams): Promise<void> {
    await this.devices().revokeLogin(form.get('token') ?? '').catch(() => undefined);
  }

  /** The device an access token belongs to, with what it may do. */
  authenticate(header: string | string[] | undefined): Promise<(Device & { scopes: string[] }) | null> {
    const match = typeof header === 'string' ? /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/.exec(header) : null;
    return match ? this.devices().authenticateLogin(match[1]!) : Promise.resolve(null);
  }
}
