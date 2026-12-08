import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { CredentialDamaged, CredentialUnopened, CredentialsUnavailable, PrivateLockBusy, type CredentialStore } from './credentials.js';
import { errorCodeFor, type ErrorCode } from './types.js';

const MAX_DEVICES = 20;
const PAIRING_MS = 10 * 60_000;
const PAIRING_ATTEMPTS = 5;
// Often enough to tell a device still in use from a forgotten one, without a write on every request.
const LAST_USED_MS = 60 * 60_000;
// No letters that read like digits, so a code survives being typed from a screen.
const CODE_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 10;
const TOKEN_PREFIX = 'fnd_';
const ACCESS_PREFIX = 'fna_';
const REFRESH_PREFIX = 'fnr_';
/** How long an access token works. A lost one stops by itself within the hour. */
export const ACCESS_MS = 60 * 60_000;
/** A device that hasn't asked for new tokens in this long has to sign in again. */
export const REFRESH_UNUSED_MS = 90 * 24 * 60 * 60_000;
/**
 * How long the refresh token before stays good after it's swapped, while nothing has used what replaced it. A phone
 * whose connection dropped before the answer arrived asks again with the same token, and would otherwise be signed out.
 */
export const REFRESH_GRACE_MS = 60_000;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
/**
 * What a device that signed in holds, in place of a pairing token: an access token for an hour, and a refresh token
 * that is replaced each time it's used. The one before is remembered, because seeing it again means it was copied,
 * unless it comes back within a minute of the swap and before anything used the new tokens (`rotatedAt`, `inUse`).
 */
const storedLogin = z.object({
  clientId: z.string(), scopes: z.array(z.string()).max(8), accessHash: sha256, accessExpiresAt: z.string(),
  refreshHash: sha256, formerRefreshHash: sha256.nullable(), refreshedAt: z.string(),
  rotatedAt: z.string().optional(), inUse: z.boolean().optional(),
}).strict();
const storedDevice = z.object({ id: z.string(), name: z.string(), tokenHash: sha256.nullable(), login: storedLogin.optional(), canApprove: z.boolean(), createdAt: z.string(), lastUsedAt: z.string().nullable() }).strict();
const stored = z.object({
  devices: z.array(storedDevice).max(MAX_DEVICES),
  pairing: z.object({ codeHash: sha256, name: z.string().nullable(), canApprove: z.boolean(), expiresAt: z.string(), attemptsLeft: z.number().int() }).strict().nullable(),
}).strict();
type Stored = z.infer<typeof stored>;

/** A device's name is only ever shown to its owner, and it never reaches a model. */
const deviceName = z.string().transform(name => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()).pipe(z.string().min(1).max(60));
const pairingInput = z.object({ name: deviceName.optional(), canApprove: z.boolean().default(false) }).strict();
const pairInput = z.object({ code: z.string().max(40), name: deviceName.optional() }).strict();
const deviceChange = z.object({ name: deviceName.optional(), canApprove: z.boolean().optional() }).strict();

/** `scopes` is what a device that signed in was allowed, and null for one paired with a code. */
export interface Device { id: string; name: string; canApprove: boolean; createdAt: string; lastUsedAt: string | null; scopes: string[] | null }
export interface SignedIn { device: Device; accessToken: string; refreshToken: string; expiresIn: number; scopes: string[] }

export class DeviceError extends Error {
  constructor(readonly status: number, message: string, readonly code: ErrorCode = errorCodeFor(status)) {
    super(message);
  }
}

const hashed = (value: string) => createHash('sha256').update(value).digest('hex');
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const normalCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, '');
const shown = ({ tokenHash: _hash, login, ...device }: Stored['devices'][number]): Device => ({ ...device, scopes: login ? [...login.scopes] : null });
const newToken = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

function newCode(): string {
  const letters = [...randomBytes(CODE_LENGTH)].map(byte => CODE_LETTERS[byte % CODE_LETTERS.length]!).join('');
  return `${letters.slice(0, CODE_LENGTH / 2)}-${letters.slice(CODE_LENGTH / 2)}`;
}

/**
 * Lets the owner's other devices use chats over the API. Pairing identifies a device, not a person, so
 * only this computer can pair one or change what it may do. Only hashes are kept, in the private
 * credentials folder rather than the library, so a backup can't bring back a device that was removed.
 */
export class DeviceAccess {
  constructor(private readonly credentials: CredentialStore, private readonly now: () => number) {}

  private read(): Stored {
    try { return stored.parse(this.credentials.devicesRead() ?? { devices: [], pairing: null }); }
    catch (error) {
      // A locked store says nothing about the record, so it must not lead anyone to delete it.
      if (error instanceof CredentialsUnavailable) throw new DeviceError(503, error.message);
      // Permissions or anything else like it can be put right, so only a record that has been read and is bad gets this advice.
      if (error instanceof CredentialUnopened) throw new DeviceError(500, "The record of paired devices can't be opened, so no device can connect. A wrong key or damaged credential settings look just like this, so don't delete anything yet. Run credentials storage, and see whether other saved keys read.");
      if (!(error instanceof CredentialDamaged || error instanceof z.ZodError)) throw new DeviceError(500, "The record of paired devices can't be read, so no device can connect. Check the permissions of the credentials folder in the library.");
      throw new DeviceError(500, 'The record of paired devices is damaged, so no device can connect. Delete credentials/agent-devices.secret or agent-devices.enc in the library folder, then pair your devices again.');
    }
  }

  private async locked<T>(operation: () => Promise<T>, prepare: () => Promise<void> = () => this.credentials.prepare()): Promise<T> {
    try {
      // A library with no key yet has nothing to read, so only starting a pairing makes one, and a stranger's request never does.
      if (this.credentials.mode() !== 'new') await prepare();
      return await this.credentials.devicesLock(operation);
    } catch (error) { throw error instanceof PrivateLockBusy || error instanceof CredentialsUnavailable ? new DeviceError(503, error.message) : error; }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  /** What is paired, and whether a code is still waiting to be used. Never the code or any token. */
  list() {
    const { devices, pairing } = this.read();
    return { items: devices.map(shown), pairing: pairing && Date.parse(pairing.expiresAt) > this.now() ? { expiresAt: pairing.expiresAt, canApprove: pairing.canApprove } : null };
  }

  /** A new code replaces any earlier one. It works once. */
  async startPairing(input: unknown = {}) {
    const { name, canApprove } = pairingInput.parse(input);
    try { await this.credentials.prepare(); }
    catch (error) { throw error instanceof PrivateLockBusy || error instanceof CredentialsUnavailable ? new DeviceError(503, error.message) : error; }
    return this.locked(async () => {
      const current = this.read();
      if (current.devices.length >= MAX_DEVICES) throw new DeviceError(409, 'Too many paired devices. Remove one first.', 'limit_reached');
      const code = newCode();
      const expiresAt = new Date(this.now() + PAIRING_MS).toISOString();
      this.credentials.devicesWrite({ ...current, pairing: { codeHash: hashed(normalCode(code)), name: name ?? null, canApprove, expiresAt, attemptsLeft: PAIRING_ATTEMPTS } });
      return { code, expiresAt, canApprove };
    });
  }

  /** Takes back a code that hasn't been used. */
  async cancelPairing(): Promise<void> {
    await this.locked(async () => {
      const current = this.read();
      if (current.pairing) this.credentials.devicesWrite({ ...current, pairing: null });
    });
  }

  /** Swaps a code for this device's token, which is only ever shown here. Too many wrong guesses use the code up. */
  async pair(input: unknown) {
    const { code, name } = pairInput.parse(input);
    const refused = new DeviceError(403, 'That code is wrong, has expired, or has been used. Get a new one on the computer running fn internet.');
    return this.locked(async () => {
      const current = this.read();
      const { pairing } = current;
      if (!pairing || Date.parse(pairing.expiresAt) <= this.now()) throw refused;
      if (!sameHash(pairing.codeHash, hashed(normalCode(code)))) {
        const attemptsLeft = pairing.attemptsLeft - 1;
        this.credentials.devicesWrite({ ...current, pairing: attemptsLeft > 0 ? { ...pairing, attemptsLeft } : null });
        throw refused;
      }
      if (current.devices.length >= MAX_DEVICES) throw new DeviceError(409, 'Too many paired devices. Remove one first.', 'limit_reached');
      const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
      const device: Stored['devices'][number] = { id: randomUUID(), name: pairing.name ?? name ?? 'Unnamed device', tokenHash: hashed(token), canApprove: pairing.canApprove, createdAt: this.iso(), lastUsedAt: null };
      this.credentials.devicesWrite({ devices: [...current.devices, device], pairing: null });
      return { token, device: shown(device) };
    }, () => this.credentials.prepareForStranger());
  }

  async update(id: string, input: unknown): Promise<Device> {
    const change = deviceChange.parse(input);
    return this.locked(async () => {
      const current = this.read();
      const device = current.devices.find(entry => entry.id === id);
      if (!device) throw new DeviceError(404, 'Device not found.');
      // For a device that signed in, approving is one of its scopes, so the two change together.
      if (change.canApprove && device.login && !device.login.scopes.includes('agent')) throw new DeviceError(409, "That device wasn't allowed to chat with the agent, so it can't approve changes. Sign it in again to allow both.");
      const login = device.login && change.canApprove !== undefined
        ? { ...device.login, scopes: change.canApprove ? [...new Set([...device.login.scopes, 'agent.approve'])] : device.login.scopes.filter(scope => scope !== 'agent.approve') }
        : device.login;
      const next = { ...device, ...(login ? { login } : {}), ...(change.name !== undefined ? { name: change.name } : {}), ...(change.canApprove !== undefined ? { canApprove: change.canApprove } : {}) };
      this.credentials.devicesWrite({ ...current, devices: current.devices.map(entry => entry.id === id ? next : entry) });
      return shown(next);
    });
  }

  /** Takes effect on that device's next request. */
  async remove(id: string): Promise<void> {
    await this.locked(async () => {
      const current = this.read();
      if (!current.devices.some(entry => entry.id === id)) throw new DeviceError(404, 'Device not found.');
      this.credentials.devicesWrite({ ...current, devices: current.devices.filter(entry => entry.id !== id) });
    });
  }

  /** The device holding this token, read fresh so a removal takes effect at once. A damaged file admits no one. */
  async authenticate(token: string | string[] | undefined): Promise<Device | null> {
    if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
    const supplied = hashed(token);
    let found: Stored['devices'][number] | undefined;
    try { found = this.read().devices.find(entry => entry.tokenHash !== null && sameHash(entry.tokenHash, supplied)); }
    catch { return null; }
    if (!found) return null;
    await this.used(found);
    return shown(found);
  }

  private async used(found: Stored['devices'][number]): Promise<void> {
    if (found.lastUsedAt !== null && this.now() - Date.parse(found.lastUsedAt) < LAST_USED_MS) return;
    const { id } = found;
    // Only bookkeeping, so it never makes a device wait.
    await this.credentials.devicesLock(async () => {
      const current = this.read();
      this.credentials.devicesWrite({ ...current, devices: current.devices.map(entry => entry.id === id ? { ...entry, lastUsedAt: this.iso() } : entry) });
    }, 0).catch(() => undefined);
  }

  /**
   * Notes that a device has used the tokens it was last given, which closes the grace for the refresh token before. If
   * the note can't be written just now the minute still closes it, so it never makes the device wait.
   */
  private async inUse(found: Stored['devices'][number]): Promise<void> {
    const { id } = found;
    const accessHash = found.login?.accessHash;
    await this.credentials.devicesLock(async () => {
      const current = this.read();
      this.credentials.devicesWrite({ ...current, devices: current.devices.map(entry => entry.id === id && entry.login && entry.login.accessHash === accessHash ? { ...entry, login: { ...entry.login, inUse: true }, lastUsedAt: this.iso() } : entry) });
    }, 0).catch(() => undefined);
  }

  /**
   * Makes sure there's somewhere to keep a device, when a person on this computer approves one. The device's own
   * request for its tokens comes later, from somewhere nobody has vouched for, and must never make a key.
   */
  async ready(): Promise<void> {
    try { await this.credentials.prepare(); }
    catch (error) { throw error instanceof PrivateLockBusy || error instanceof CredentialsUnavailable ? new DeviceError(503, error.message) : error; }
    if (this.read().devices.length >= MAX_DEVICES) throw new DeviceError(409, 'Too many devices. Remove one first.', 'limit_reached');
  }

  private issue(clientId: string, scopes: string[]) {
    const accessToken = newToken(ACCESS_PREFIX);
    const refreshToken = newToken(REFRESH_PREFIX);
    const login = { clientId, scopes, accessHash: hashed(accessToken), accessExpiresAt: new Date(this.now() + ACCESS_MS).toISOString(), refreshHash: hashed(refreshToken), formerRefreshHash: null as string | null, refreshedAt: this.iso() };
    return { accessToken, refreshToken, login };
  }

  /** Adds a device a person approved, and gives it its first tokens, which are only ever shown here. */
  async signIn(input: { name: string; clientId: string; scopes: readonly string[] }): Promise<SignedIn> {
    return this.locked(async () => {
      const current = this.read();
      if (current.devices.length >= MAX_DEVICES) throw new DeviceError(409, 'Too many devices. Remove one first.', 'limit_reached');
      const { accessToken, refreshToken, login } = this.issue(input.clientId, [...input.scopes]);
      const device: Stored['devices'][number] = { id: randomUUID(), name: input.name, tokenHash: null, login, canApprove: login.scopes.includes('agent.approve'), createdAt: this.iso(), lastUsedAt: null };
      this.credentials.devicesWrite({ ...current, devices: [...current.devices, device] });
      return { device: shown(device), accessToken, refreshToken, expiresIn: ACCESS_MS / 1000, scopes: login.scopes };
    }, () => this.credentials.prepareForStranger());
  }

  /**
   * Swaps a refresh token for new tokens, and the old ones stop working. A refresh token seen a second time was
   * copied, and there's no telling which holder is the device, so the device is signed out. The one exception is the
   * token just swapped, back within `REFRESH_GRACE_MS` and before the device used what replaced it: the answer was
   * probably lost on the way, so it gets new tokens again, and the ones it never received stop working. The minute
   * runs from the first swap, so asking again doesn't stretch it. Null when it isn't good.
   */
  async refreshLogin(token: string, clientId: string | null): Promise<SignedIn | null> {
    if (!token.startsWith(REFRESH_PREFIX) || token.length > 200) return null;
    const supplied = hashed(token);
    return this.locked(async () => {
      const current = this.read();
      const without = (id: string) => this.credentials.devicesWrite({ ...current, devices: current.devices.filter(entry => entry.id !== id) });
      const reused = current.devices.find(entry => entry.login?.formerRefreshHash && sameHash(entry.login.formerRefreshHash, supplied));
      if (reused?.login) {
        const { login: was } = reused;
        const lost = was.rotatedAt !== undefined && !was.inUse && this.now() - Date.parse(was.rotatedAt) < REFRESH_GRACE_MS;
        if (!lost || (clientId !== null && clientId !== was.clientId)) { without(reused.id); return null; }
        const { accessToken, refreshToken, login } = this.issue(was.clientId, was.scopes);
        const next = { ...reused, login: { ...login, formerRefreshHash: was.formerRefreshHash, refreshedAt: was.refreshedAt, rotatedAt: was.rotatedAt, inUse: false }, lastUsedAt: this.iso() };
        this.credentials.devicesWrite({ ...current, devices: current.devices.map(entry => entry.id === reused.id ? next : entry) });
        return { device: shown(next), accessToken, refreshToken, expiresIn: ACCESS_MS / 1000, scopes: login.scopes };
      }
      const found = current.devices.find(entry => entry.login && sameHash(entry.login.refreshHash, supplied));
      if (!found?.login) return null;
      if (clientId !== null && clientId !== found.login.clientId) return null;
      if (this.now() - Date.parse(found.login.refreshedAt) >= REFRESH_UNUSED_MS) { without(found.id); return null; }
      const { accessToken, refreshToken, login } = this.issue(found.login.clientId, found.login.scopes);
      const next = { ...found, login: { ...login, formerRefreshHash: found.login.refreshHash, rotatedAt: this.iso(), inUse: false }, lastUsedAt: this.iso() };
      this.credentials.devicesWrite({ ...current, devices: current.devices.map(entry => entry.id === found.id ? next : entry) });
      return { device: shown(next), accessToken, refreshToken, expiresIn: ACCESS_MS / 1000, scopes: login.scopes };
    }, () => this.credentials.prepareForStranger());
  }

  /** A device signs itself out, with either of its tokens. */
  async revokeLogin(token: string): Promise<void> {
    if (!(token.startsWith(REFRESH_PREFIX) || token.startsWith(ACCESS_PREFIX)) || token.length > 200) return;
    const supplied = hashed(token);
    await this.locked(async () => {
      const current = this.read();
      const found = current.devices.find(entry => entry.login && (sameHash(entry.login.refreshHash, supplied) || sameHash(entry.login.accessHash, supplied)));
      if (found) this.credentials.devicesWrite({ ...current, devices: current.devices.filter(entry => entry.id !== found.id) });
    }, () => this.credentials.prepareForStranger());
  }

  /** The device holding this access token, read fresh so a removal takes effect at once. */
  async authenticateLogin(token: string): Promise<(Device & { scopes: string[] }) | null> {
    if (!token.startsWith(ACCESS_PREFIX) || token.length > 200) return null;
    const supplied = hashed(token);
    let found: Stored['devices'][number] | undefined;
    try { found = this.read().devices.find(entry => entry.login && sameHash(entry.login.accessHash, supplied)); }
    catch { return null; }
    if (!found?.login || Date.parse(found.login.accessExpiresAt) <= this.now()) return null;
    if (found.login.inUse === false) await this.inUse(found);
    else await this.used(found);
    return { ...shown(found), scopes: [...found.login.scopes] };
  }
}
