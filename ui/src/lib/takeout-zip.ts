import { MAX_YOUTUBE_CSV_BYTES } from '../../../src/core/youtube-csv.ts';

/** Cap on an uploaded Google Takeout ZIP file (a subscriptions-only export is typically a few KB). */
export const MAX_YOUTUBE_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 10_000;
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
}

function isSubscriptionsCsv(name: string): boolean {
  const lower = name.replace(/\\/g, '/').toLowerCase();
  if (!lower.endsWith('.csv') || lower.startsWith('__macosx/') || lower.includes('/._')) return false;
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  return base === 'subscriptions.csv' || lower.includes('/subscriptions/');
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('The subscriptions.csv inside this ZIP is larger than 4 MB.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Extracts `subscriptions.csv` from a Google Takeout ZIP buffer in memory without writing to disk.
 * Enforces strict bounds on archive size, entry count, and decompressed output size.
 */
export async function extractTakeoutSubscriptionsCsv(buffer: ArrayBuffer): Promise<string> {
  if (buffer.byteLength > MAX_YOUTUBE_ZIP_BYTES) {
    throw new Error('That ZIP archive is too large. In Google Takeout, select only YouTube subscriptions so the download stays small.');
  }
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory record (up to 65535-byte comment from end of file).
  const minPos = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        eocd = pos;
        break;
      }
    }
  }
  if (eocd < 0) {
    throw new Error('This file does not look like a valid ZIP archive. Choose subscriptions.csv or the ZIP file from Google Takeout.');
  }

  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount > MAX_ZIP_ENTRIES || cdOffset + cdSize > bytes.length) {
    throw new Error('This ZIP archive could not be read. Unzip it first and choose subscriptions.csv.');
  }

  const nameDecoder = new TextDecoder('utf-8');
  let matched: { method: number; compressedSize: number; uncompressedSize: number; localOffset: number } | null = null;
  let fallbackCsv: { method: number; compressedSize: number; uncompressedSize: number; localOffset: number } | null = null;
  let cursor = cdOffset;

  for (let i = 0; i < entryCount && cursor + 46 <= cdOffset + cdSize; i++) {
    if (view.getUint32(cursor, true) !== CENTRAL_SIG) break;
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) break;
    const name = nameDecoder.decode(bytes.subarray(nameStart, nameEnd));
    cursor = nameEnd + extraLen + commentLen;

    if (flags & 0x01) continue; // Skip encrypted entries.
    if (isSubscriptionsCsv(name)) {
      matched = { method, compressedSize, uncompressedSize, localOffset };
      break;
    }
    const lower = name.replace(/\\/g, '/').toLowerCase();
    if (!fallbackCsv && lower.endsWith('.csv') && !lower.startsWith('__macosx/') && !lower.includes('/._')) {
      fallbackCsv = { method, compressedSize, uncompressedSize, localOffset };
    }
  }

  const target = matched ?? fallbackCsv;
  if (!target) {
    throw new Error('No subscriptions.csv file was found in this ZIP. Make sure subscriptions was checked in Google Takeout.');
  }
  if (target.uncompressedSize > MAX_YOUTUBE_CSV_BYTES) {
    throw new Error('The subscriptions.csv inside this ZIP is larger than 4 MB.');
  }
  if (target.localOffset + 30 > bytes.length || view.getUint32(target.localOffset, true) !== LOCAL_SIG) {
    throw new Error('This ZIP archive could not be read. Unzip it first and choose subscriptions.csv.');
  }
  const localNameLen = view.getUint16(target.localOffset + 26, true);
  const localExtraLen = view.getUint16(target.localOffset + 28, true);
  const dataStart = target.localOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + target.compressedSize;
  if (dataEnd > bytes.length) {
    throw new Error('This ZIP archive appears incomplete. Unzip it first and choose subscriptions.csv.');
  }

  const slice = bytes.subarray(dataStart, dataEnd);
  let csvBytes: Uint8Array;
  if (target.method === 0) {
    if (slice.byteLength > MAX_YOUTUBE_CSV_BYTES) throw new Error('The subscriptions.csv inside this ZIP is larger than 4 MB.');
    csvBytes = slice;
  } else if (target.method === 8) {
    csvBytes = await inflateRawBounded(slice, MAX_YOUTUBE_CSV_BYTES);
  } else {
    throw new Error('This ZIP uses an unsupported compression format. Unzip it first and choose subscriptions.csv.');
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(csvBytes);
  } catch {
    throw new Error('The subscriptions.csv inside this ZIP could not be read as UTF-8 text.');
  }
}

/**
 * Reads either a plain `subscriptions.csv` file or a Google Takeout `.zip` archive directly.
 */
export async function readYouTubeTakeoutFile(file: File): Promise<string> {
  const looksZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
  const limit = looksZip ? MAX_YOUTUBE_ZIP_BYTES : MAX_YOUTUBE_CSV_BYTES;
  if (file.size > limit) {
    throw new Error(looksZip
      ? 'That ZIP archive is too large. In Google Takeout, select only YouTube subscriptions so the download stays small.'
      : 'Choose a subscriptions.csv file of 4 MB or less, or the Takeout ZIP file.');
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (looksZip || isZipBytes(bytes)) {
    return extractTakeoutSubscriptionsCsv(buffer);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error('The file’s text encoding could not be read. Choose subscriptions.csv or the Takeout ZIP file.');
  }
}
