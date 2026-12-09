import https from 'node:https';
import { createGunzip } from 'node:zlib';
import { resolvePublic } from './http.js';

/** The only packages the app reads, one for each CLI the agent runs. Each vendor publishes there, whatever installed the CLI. */
export const NPM_PACKAGES = ['@anthropic-ai/claude-code', '@openai/codex', '@xai-official/grok'] as const;
export type NpmPackage = typeof NPM_PACKAGES[number];

export interface NpmRelease { version: string; publishedAt: string }
export type NpmPackageAnswer = { unchanged: true } | { unchanged: false; etag: string | null; releases: NpmRelease[] };
export type NpmPackageFetcher = (name: NpmPackage, etag: string | null, signal: AbortSignal) => Promise<NpmPackageAnswer>;

const HOST = 'registry.npmjs.org';
// Only the full document has dates, and Codex's is about 20 MB, because every prerelease for every platform is in it.
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 24 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_RELEASES = 20_000;
const PLAIN = /^\d{1,6}\.\d{1,6}\.\d{1,9}$/;
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/;

const space = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

/** Where a JSON value that starts at `start` ends. Strings are skipped whole, so a brace inside one counts for nothing. */
function valueEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 34) {
      for (index++; index < text.length; index++) {
        const inner = text.charCodeAt(index);
        if (inner === 92) index++;
        else if (inner === 34) break;
      }
      if (depth === 0) return index + 1;
    } else if (code === 123 || code === 91) depth++;
    else if (code === 125 || code === 93) {
      depth--;
      if (depth === 0) return index + 1;
      if (depth < 0) return index;
    } else if (depth === 0 && (code === 44 || space(code))) return index;
  }
  return text.length;
}

/**
 * The raw JSON of one top-level field, found in a single pass, so only that part is ever parsed. A package's document is
 * mostly every version's manifest, which the app never needs. Null when the field isn't there.
 */
export function topLevelField(text: string, key: string): string | null {
  let depth = 0;
  let expectKey = false;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 34) {
      const start = index + 1;
      for (index++; index < text.length; index++) {
        const inner = text.charCodeAt(index);
        if (inner === 92) index++;
        else if (inner === 34) break;
      }
      if (depth !== 1 || !expectKey) continue;
      expectKey = false;
      const name = text.slice(start, index);
      let next = index + 1;
      while (next < text.length && space(text.charCodeAt(next))) next++;
      if (text.charCodeAt(next) !== 58 || name !== key) continue;
      next++;
      while (next < text.length && space(text.charCodeAt(next))) next++;
      return text.slice(next, valueEnd(text, next));
    }
    if (code === 123 || code === 91) {
      depth++;
      expectKey = depth === 1 && code === 123;
    } else if (code === 125 || code === 93) depth--;
    else if (code === 44 && depth === 1) expectKey = true;
  }
  return null;
}

/** Each plain release and when it was published. Anything else the registry says is left out as it's read. */
export function npmReleases(text: string): NpmRelease[] {
  const raw = topLevelField(text, 'time');
  if (!raw?.startsWith('{')) throw new Error('npm answered without release dates.');
  let time: unknown;
  try { time = JSON.parse(raw); } catch { throw new Error('npm answered with release dates it could not read.'); }
  if (!time || typeof time !== 'object' || Array.isArray(time)) throw new Error('npm answered without release dates.');
  const releases: NpmRelease[] = [];
  for (const [version, published] of Object.entries(time as Record<string, unknown>)) {
    if (!PLAIN.test(version) || typeof published !== 'string' || published.length > 40) continue;
    const at = Date.parse(published);
    if (Number.isNaN(at)) continue;
    releases.push({ version, publishedAt: new Date(at).toISOString() });
    if (releases.length >= MAX_RELEASES) break;
  }
  return releases;
}

/** One package's releases from npm's public registry: a fixed host, a fixed list of packages, no credentials, and no redirects. */
export const fetchNpmPackage: NpmPackageFetcher = async (name, etag, parentSignal) => {
  if (!NPM_PACKAGES.includes(name)) throw new Error('That package is not one the app reads.');
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(TIMEOUT_MS)]);
  const pinned = await resolvePublic(HOST, signal);
  signal.throwIfAborted();
  const url = new URL(`https://${HOST}/${encodeURIComponent(name).replace(/^%40/, '@')}`);
  return new Promise<NpmPackageAnswer>((resolve, reject) => {
    const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'fn-internet/0.1' };
    if (etag && ETAG.test(etag)) headers['If-None-Match'] = etag;
    const req = https.request(url, {
      method: 'GET', headers, signal, agent: false, family: pinned.family,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
    }, res => {
      const status = res.statusCode ?? 0;
      if (status === 304) { res.destroy(); resolve({ unchanged: true }); return; }
      if (status !== 200) { res.destroy(); reject(new Error(`npm answered HTTP ${status}.`)); return; }
      const encoding = res.headers['content-encoding'];
      if (encoding && encoding !== 'gzip' && encoding !== 'identity') { res.destroy(); reject(new Error('npm answered in an encoding the app does not read.')); return; }
      if (Number(res.headers['content-length']) > (encoding === 'gzip' ? MAX_COMPRESSED_BYTES : MAX_BYTES)) { res.destroy(); reject(new Error('npm answered with more than the app reads.')); return; }
      const answer = typeof res.headers.etag === 'string' && ETAG.test(res.headers.etag) ? res.headers.etag : null;
      const chunks: Buffer[] = [];
      let compressed = 0;
      let bytes = 0;
      let failed = false;
      let gunzip: ReturnType<typeof createGunzip> | null = null;
      const fail = (error: Error) => {
        if (failed) return;
        failed = true;
        reject(error);
        if (gunzip) { res.unpipe(gunzip); gunzip.destroy(); }
        res.destroy();
      };
      res.on('data', (chunk: Buffer) => {
        compressed += chunk.length;
        if (compressed > MAX_COMPRESSED_BYTES && encoding === 'gzip') fail(new Error('npm answered with more than the app reads.'));
      });
      const body = encoding === 'gzip' ? res.pipe(gunzip = createGunzip()) : res;
      body.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) { fail(new Error('npm answered with more than the app reads.')); return; }
        if (!failed) chunks.push(chunk);
      });
      body.on('error', () => fail(new Error('npm answered with data the app could not read.')));
      res.on('aborted', () => fail(new Error('npm stopped answering part way.')));
      body.on('end', () => {
        if (failed) return;
        try { resolve({ unchanged: false, etag: answer, releases: npmReleases(Buffer.concat(chunks).toString('utf8')) }); } catch (error) { reject(error); }
      });
    });
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('npm did not answer in time.')));
    req.on('error', reject);
    req.end();
  });
};
