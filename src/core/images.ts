import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchImage, fetchModelImage, isModelImageType, MAX_AGENT_IMAGE_BYTES, validRasterBytes, type ImageFetcher, type ImageResponse, type ModelImageMimeType } from '../connectors/http.js';
import { imageUrl } from '../connectors/images.js';

const KEPT_TYPES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
/** A profile picture is small. Anything larger is still shown, but not kept. */
const KEPT_BYTES = 1024 * 1024;
const KEY = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * People's pictures, kept on disk in the library's own folder, one for each person, so the window and every client on
 * the tailnet get them without the app asking the provider each time it starts. A picture's file is named after its
 * address, so a new picture replaces the old one, and the tag lets a client keep its own copy until then. It's a cache,
 * so backups leave it out, and a missing or damaged file is fetched again.
 */
export class KeptImages {
  constructor(private readonly folder: string, private readonly images: ImageCache) {}

  async get(key: string, address: string): Promise<ImageResponse & { tag: string }> {
    const url = imageUrl(address);
    if (!url) throw new Error('Thumbnail unavailable.');
    const tag = createHash('sha256').update(url).digest('hex').slice(0, 32);
    if (!KEY.test(key)) return { ...await this.images.get(url), tag };
    for (const [contentType, extension] of Object.entries(KEPT_TYPES)) {
      const file = join(this.folder, `${key}.${tag}.${extension}`);
      if (!existsSync(file)) continue;
      try {
        const body = readFileSync(file);
        if (body.length && body.length <= KEPT_BYTES) return { body, contentType, tag };
      } catch { /* Fetched again below. */ }
    }
    const image = await this.images.get(url);
    const extension = KEPT_TYPES[image.contentType];
    if (extension && image.body.length <= KEPT_BYTES) {
      try { this.keep(key, `${key}.${tag}.${extension}`, image.body); } catch { /* A full disk only costs the next start a fetch. */ }
    }
    return { ...image, tag };
  }

  /** Takes away everything kept for someone, such as when they're removed. */
  forget(key: string): void {
    if (!KEY.test(key) || !existsSync(this.folder)) return;
    for (const name of readdirSync(this.folder)) if (name.startsWith(`${key}.`)) rmSync(join(this.folder, name), { force: true });
  }

  private keep(key: string, name: string, body: Buffer): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(this.folder, 0o700);
    const temporary = join(this.folder, `.${name}.${process.pid}.tmp`);
    writeFileSync(temporary, body, { mode: 0o600 });
    renameSync(temporary, join(this.folder, name));
    // One picture for each person: the one just kept.
    for (const other of readdirSync(this.folder)) if (other !== name && other.startsWith(`${key}.`)) rmSync(join(this.folder, other), { force: true });
  }
}

/** Bounded, shared-by-URL raster cache. No cookies, provider tokens or arbitrary client URLs. */
export class ImageCache {
  private readonly cache = new Map<string, { image?: ImageResponse; expires: number }>();
  private readonly pending = new Map<string, Promise<ImageResponse>>();
  private readonly queue: (() => void)[] = [];
  private bytes = 0;
  private active = 0;
  constructor(private readonly fetcher: ImageFetcher = fetchImage) {}

  async get(value: string): Promise<ImageResponse> {
    const url = imageUrl(value);
    if (!url) throw new Error('Thumbnail unavailable.');
    const cached = this.cache.get(url);
    if (cached && cached.expires > Date.now()) {
      this.cache.delete(url); this.cache.set(url, cached);
      if (!cached.image) throw new Error('Thumbnail unavailable.');
      return cached.image;
    }
    const existing = this.pending.get(url);
    if (existing) return existing;
    if (this.pending.size >= 64) throw new Error('Thumbnail queue is busy.');
    const request = this.load(url).finally(() => this.pending.delete(url));
    this.pending.set(url, request);
    return request;
  }

  /**
   * Resolves a raster image suitable for forwarding inline to a vision model: strictly JPEG, PNG, GIF, or WebP,
   * magic-byte checked and bounded to `MAX_AGENT_IMAGE_BYTES`. If the UI cache holds AVIF from CDN content
   * negotiation, retries once without `image/avif` in `Accept`.
   */
  async getForModel(value: string): Promise<
    | { ok: true; body: Buffer; contentType: ModelImageMimeType }
    | { ok: false; reason: 'unsupported_format' | 'too_large' | 'unavailable' }
  > {
    const url = imageUrl(value);
    if (!url) return { ok: false, reason: 'unavailable' };
    let image: ImageResponse;
    try {
      image = await this.get(url);
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    if (image.contentType === 'image/avif' && this.fetcher === fetchImage) {
      try {
        image = await fetchModelImage(url, AbortSignal.timeout(15_000));
      } catch {
        return { ok: false, reason: 'unsupported_format' };
      }
    }
    if (!isModelImageType(image.contentType)) return { ok: false, reason: 'unsupported_format' };
    if (image.body.length > MAX_AGENT_IMAGE_BYTES) return { ok: false, reason: 'too_large' };
    if (!image.body.length || !validRasterBytes(image.contentType, image.body)) return { ok: false, reason: 'unavailable' };
    return { ok: true, body: image.body, contentType: image.contentType };
  }

  private async load(url: string): Promise<ImageResponse> {
    const signal = AbortSignal.timeout(15_000);
    if (this.active >= 4) await new Promise<void>(resolve => this.queue.push(resolve));
    else this.active++;
    try {
      signal.throwIfAborted();
      const image = await this.fetcher(url, signal);
      if (image.body.length > 4 * 1024 * 1024) throw new Error('Thumbnail too large.');
      this.remember(url, image, 6 * 60 * 60_000);
      return image;
    } catch {
      this.remember(url, undefined, 5 * 60_000);
      throw new Error('Thumbnail unavailable.');
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }

  private remember(url: string, image: ImageResponse | undefined, ttl: number): void {
    this.bytes -= this.cache.get(url)?.image?.body.length ?? 0;
    this.cache.delete(url);
    this.cache.set(url, { image, expires: Date.now() + ttl });
    this.bytes += image?.body.length ?? 0;
    while (this.bytes > 32 * 1024 * 1024 || this.cache.size > 256) {
      const first = this.cache.keys().next().value!;
      this.bytes -= this.cache.get(first)?.image?.body.length ?? 0;
      this.cache.delete(first);
    }
  }
}
