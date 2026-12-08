/**
 * Parses Google Takeout's YouTube `subscriptions.csv` export (`Channel Id,Channel Url,Channel Title`)
 * in one linear pass with no dependencies. Also handles localized column headers and headerless files
 * by recognizing `UC...` channel IDs and `/channel/UC...` URLs.
 */

export const MAX_YOUTUBE_CSV_BYTES = 4 * 1024 * 1024;
export const MAX_YOUTUBE_CSV_CHANNELS = 2_000;
export const MAX_YOUTUBE_IMPORT_BATCH = 50;

export const YOUTUBE_CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const YOUTUBE_CHANNEL_URL = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})(?:[/?#].*)?$/i;

export interface ParsedYouTubeChannel {
  channelId: string;
  name: string;
}

export interface ParsedYouTubeCsv {
  channels: ParsedYouTubeChannel[];
  repeated: number;
  skipped: number;
}

const cleanName = (value: string | undefined, fallback: string): string => {
  const text = (value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (text || fallback).slice(0, 200);
};

const channelIdFrom = (idCell: string | undefined, urlCell: string | undefined): string | null => {
  const direct = (idCell ?? '').trim();
  if (YOUTUBE_CHANNEL_ID.test(direct)) return direct;
  const fromUrl = YOUTUBE_CHANNEL_URL.exec((urlCell ?? '').trim())?.[1];
  return fromUrl ?? null;
};

/** RFC-4180 CSV parser handling BOM, CRLF/LF/CR, quoted commas, and escaped "" quotes in one linear pass. */
function parseCsvRows(raw: string): string[][] {
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStart = true;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (fieldStart && ch === '"') {
      quoted = true;
      fieldStart = false;
      continue;
    }
    fieldStart = false;
    if (ch === ',') {
      row.push(field);
      field = '';
      fieldStart = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStart = true;
    } else {
      field += ch;
    }
  }
  if (!fieldStart || field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(cells => cells.some(cell => cell.trim() !== ''));
}

const headerKey = (cell: string) => cell.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');

function detectColumns(rows: string[][]): { start: number; idCol: number; urlCol: number; titleCol: number } {
  const first = rows[0]!;
  // If the very first row already holds a valid channel ID or channel URL, there is no header row.
  const firstIdCol = first.findIndex(cell => YOUTUBE_CHANNEL_ID.test(cell.trim()));
  const firstUrlCol = first.findIndex(cell => YOUTUBE_CHANNEL_URL.test(cell.trim()));
  if (firstIdCol !== -1 || firstUrlCol !== -1) {
    const titleCol = first.findIndex((_, index) => index !== firstIdCol && index !== firstUrlCol);
    return { start: 0, idCol: firstIdCol, urlCol: firstUrlCol, titleCol };
  }

  const keys = first.map(headerKey);
  let idCol = keys.findIndex(key => key === 'channel id' || key === 'channelid' || key === 'id');
  let urlCol = keys.findIndex(key => key === 'channel url' || key === 'channelurl' || key === 'url');
  let titleCol = keys.findIndex(key => key === 'channel title' || key === 'channeltitle' || key === 'title' || key === 'channel name' || key === 'name');

  // Localized Takeout headers (e.g. German/Spanish/French): infer columns from the first few data rows.
  if (idCol === -1 && urlCol === -1) {
    const sample = rows.slice(1, 11);
    for (const cells of sample) {
      if (idCol === -1) idCol = cells.findIndex(cell => YOUTUBE_CHANNEL_ID.test(cell.trim()));
      if (urlCol === -1) urlCol = cells.findIndex(cell => YOUTUBE_CHANNEL_URL.test(cell.trim()));
      if (idCol !== -1 && urlCol !== -1) break;
    }
  }
  if (titleCol === -1) {
    const width = Math.max(first.length, ...rows.slice(1, 11).map(cells => cells.length));
    for (let index = width - 1; index >= 0; index -= 1) {
      if (index !== idCol && index !== urlCol) { titleCol = index; break; }
    }
  }
  return { start: 1, idCol, urlCol, titleCol };
}

export function parseYouTubeSubscriptionsCsv(text: string): ParsedYouTubeCsv {
  if (text.length > MAX_YOUTUBE_CSV_BYTES) throw new Error('Choose a subscriptions.csv file of 4 MB or less.');
  const rows = parseCsvRows(text);
  if (!rows.length) throw new Error('No YouTube channels were found in this file. Choose subscriptions.csv from Google Takeout.');

  const { start, idCol, urlCol, titleCol } = detectColumns(rows);
  if (idCol === -1 && urlCol === -1) {
    throw new Error('No YouTube channels were found in this file. Choose subscriptions.csv from Google Takeout.');
  }

  const seen = new Set<string>();
  const channels: ParsedYouTubeChannel[] = [];
  let repeated = 0;
  let skipped = 0;

  for (let i = start; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const id = channelIdFrom(idCol >= 0 ? cells[idCol] : undefined, urlCol >= 0 ? cells[urlCol] : undefined);
    if (!id) { skipped += 1; continue; }
    if (seen.has(id)) { repeated += 1; continue; }
    seen.add(id);
    if (channels.length >= MAX_YOUTUBE_CSV_CHANNELS) {
      throw new Error(`This file has more than ${MAX_YOUTUBE_CSV_CHANNELS.toLocaleString('en-US')} YouTube channels.`);
    }
    channels.push({ channelId: id, name: cleanName(titleCol >= 0 ? cells[titleCol] : undefined, id) });
  }

  if (!channels.length) {
    throw new Error('No YouTube channels were found in this file. Choose subscriptions.csv from Google Takeout.');
  }
  return { channels, repeated, skipped };
}
