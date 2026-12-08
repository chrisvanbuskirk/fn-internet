import https from 'node:https';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { podcastAddress } from '../core/podcast-audio.js';
import { parseFeedUrl, resolvePublic } from './http.js';

export interface PodcastFetchOptions {
  signal: AbortSignal; maxBytes: number; audio: boolean;
  onProgress?: (loaded: number, total: number | null) => void;
}
export type PodcastFetcher = (url: string, destination: string, options: PodcastFetchOptions) => Promise<{ bytes: number; mime: string }>;

/** Recognize the media itself. A publisher's MIME type or filename is not enough to make HTML a playable file. */
export function audioMime(bytes: Buffer): string | null {
  if (bytes[0] === 255 && ((bytes[1] ?? 0) & 0xf6) === 0xf0) return 'audio/aac';
  if (bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224)) return 'audio/mpeg';
  if (bytes.subarray(4, 8).toString() === 'ftyp') return 'audio/mp4';
  if (bytes.subarray(0, 4).toString() === 'OggS') return 'audio/ogg';
  if (bytes.subarray(0, 4).toString() === 'fLaC') return 'audio/flac';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE') return 'audio/wav';
  return null;
}

/** Downloads directly to a private partial file. No cookies, credentials, decompression, playlists, or private addresses. */
export const fetchPodcastMedia: PodcastFetcher = (value, destination, options) =>
  fetchFile(value, destination, options, options.audio ? 'audio' : 'transcript');

export const fetchWhisperFile = (value: string, destination: string, maxBytes: number, signal: AbortSignal) =>
  fetchFile(value, destination, { maxBytes, signal }, 'model');

async function fetchFile(value: string, destination: string, options: { maxBytes: number; signal: AbortSignal; onProgress?: (loaded: number, total: number | null) => void }, kind: 'audio' | 'transcript' | 'model') {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(kind === 'transcript' ? 30_000 : 30 * 60_000)]);
  let url = parseFeedUrl(value);
  try {
    for (let redirects = 0; ; redirects++) {
      if (kind === 'audio') {
        const direct = podcastAddress(url.href);
        if (!direct) throw new Error('No direct podcast audio address.');
        url = parseFeedUrl(direct);
      }
      if (kind === 'model' && url.hostname !== 'huggingface.co' && !url.hostname.endsWith('.huggingface.co') && !url.hostname.endsWith('.hf.co')) throw new Error('Unexpected model host.');
      const pinned = await resolvePublic(url.hostname, signal);
      signal.throwIfAborted();
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        const request = https.get(url, { agent: false, signal, family: pinned.family,
          headers: { Accept: kind === 'model' ? 'application/octet-stream' : kind === 'audio' ? 'audio/*,application/octet-stream;q=0.8' : 'text/vtt,application/json,text/plain,text/html,application/x-subrip', 'Accept-Encoding': 'identity', 'User-Agent': 'fn-internet/0.1' },
          lookup: (_host, _options, callback) => callback(null, pinned.address, pinned.family),
        }, resolve);
        request.setTimeout(30_000, () => request.destroy(new Error('Podcast transfer stalled.')));
        request.on('error', reject);
      });
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        if (redirects >= 3 || !response.headers.location) throw new Error('Podcast redirect limit reached.');
        url = parseFeedUrl(new URL(response.headers.location, url).href);
        continue;
      }
      if (status !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') || Number(response.headers['content-length']) > options.maxBytes) {
        response.destroy();
        throw new Error(status !== 200 ? `Podcast server returned HTTP ${status}.` : 'Podcast response exceeds its size limit or uses unsupported compression.');
      }
      const rawLength = Number(response.headers['content-length']);
      const totalBytes = Number.isFinite(rawLength) && rawLength > 0 ? rawLength : null;
      let bytes = 0;
      let head = Buffer.alloc(0);
      let lastReport = 0;
      options.onProgress?.(0, totalBytes);
      const bounded = new Transform({ transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > options.maxBytes) { done(new Error('Podcast response exceeds its size limit.')); return; }
        if (kind === 'audio' && head.length < 32) head = Buffer.concat([head, chunk.subarray(0, 32 - head.length)]);
        const now = Date.now();
        if (options.onProgress && (now - lastReport >= 250 || (totalBytes !== null && bytes >= totalBytes))) {
          lastReport = now;
          options.onProgress(bytes, totalBytes);
        }
        done(null, chunk);
      } });
      await pipeline(response, bounded, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
      const mime = kind === 'model' ? 'application/octet-stream' : kind === 'audio' ? audioMime(head) : response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      if (!bytes || !mime || (kind === 'transcript' && !['text/plain', 'text/html', 'text/vtt', 'application/x-subrip', 'application/json'].includes(mime))) throw new Error('This is not a supported podcast media or transcript file.');
      return { bytes, mime };
    }
  } catch {
    await rm(destination, { force: true });
    // A remote URL (which could contain a publisher token) never enters a stored error.
    if (kind === 'model') throw new Error('The model download failed. Check your connection and try again.');
    throw new Error(signal.aborted ? 'Podcast transfer cancelled or timed out.' : 'Could not download this podcast file. Check its availability, format, and size, then retry.');
  }
}
