import { useCallback, useEffect, useRef, useState } from 'react';
import type { FeedImportResult, YouTubeChannelImportResult } from '../../../src/core/types.ts';
import { MAX_YOUTUBE_IMPORT_BATCH, type ParsedYouTubeCsv } from '../../../src/core/youtube-csv.ts';
import { agentApi } from './agent.ts';
import { readOpmlFile, type OpmlFile } from './opml.ts';

const MAX_YOUTUBE_BATCH_BYTES = 12_000;

/** Splits YouTube Takeout channels into byte- and count-bounded request batches. */
export function chunkYouTubeChannels(channels: ParsedYouTubeCsv['channels']): ParsedYouTubeCsv['channels'][] {
  const batches: ParsedYouTubeCsv['channels'][] = [];
  let current: ParsedYouTubeCsv['channels'] = [];
  let bytes = 16;
  for (const entry of channels) {
    const size = new Blob([JSON.stringify(entry)]).size + 1;
    if (current.length >= MAX_YOUTUBE_IMPORT_BATCH || (current.length > 0 && bytes + size > MAX_YOUTUBE_BATCH_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 16;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Imports YouTube Takeout channels in bounded batches, returning cumulative counts, added source IDs, and propagating partial additions on error. */
export async function importYouTubeChannels(channels: ParsedYouTubeCsv['channels']): Promise<{ added: number; existing: number; addedSourceIds: string[] }> {
  let added = 0;
  let existing = 0;
  const addedSourceIds: string[] = [];
  try {
    for (const batch of chunkYouTubeChannels(channels)) {
      const result = await agentApi<YouTubeChannelImportResult>('/library/subscriptions/import-youtube', {
        method: 'POST',
        body: { channels: batch },
      });
      added += result.added;
      existing += result.existing;
      for (const item of result.items) {
        if (item.status === 'added' && item.sourceId) addedSourceIds.push(item.sourceId);
      }
    }
    return { added, existing, addedSourceIds };
  } catch (caught) {
    throw Object.assign(caught instanceof Error ? caught : new Error(String(caught)), { added, addedSourceIds });
  }
}

export interface OpmlImportEntry {
  label: string;
  result: FeedImportResult;
}

/**
 * Shared OPML file reader and abortable sequential feed importer used by both
 * Connections/Settings and Onboarding.
 */
export function useOpmlImport({
  onChanged,
  onImporting,
  onImportDone,
  blocked = false,
  autoImport = false,
  retryHint = 'You can safely import this file again.',
  surfaceChangeError = true,
}: {
  onChanged(): Promise<void>;
  onImporting?(importing: boolean): void;
  onImportDone?(entries: OpmlImportEntry[]): Promise<void> | void;
  blocked?: boolean;
  autoImport?: boolean;
  retryHint?: string;
  surfaceChangeError?: boolean;
}) {
  const [file, setFile] = useState<OpmlFile | null>(null);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<OpmlImportEntry[] | null>(null);
  const stopRef = useRef(false);
  const tellRef = useRef(onImporting);
  tellRef.current = onImporting;

  useEffect(() => () => { stopRef.current = true; }, []);
  const importing = busy === 'importing';
  useEffect(() => {
    tellRef.current?.(importing);
    return () => { if (importing) tellRef.current?.(false); };
  }, [importing]);

  const runImport = useCallback(async (parsed: OpmlFile) => {
    stopRef.current = false;
    setBusy('importing');
    setError('');
    setProgress(0);
    setResults(null);
    const done: OpmlImportEntry[] = [];
    let failed = false;
    try {
      for (const { label, url, folder } of parsed.feeds) {
        if (stopRef.current) break;
        const body = { url, ...(label ? { name: label } : {}), ...(folder ? { folder } : {}) };
        const result: FeedImportResult = url.length > 8192 || new Blob([JSON.stringify(body)]).size > 16_384
          ? { status: 'skipped', message: 'This feed address is too long.' }
          : await agentApi('/library/subscriptions/import', { method: 'POST', body });
        done.push({ label: label || `Feed ${done.length + 1}`, result });
        setProgress(done.length);
      }
    } catch (caught) {
      failed = true;
      setError(`Import stopped. ${(caught as Error).message} ${retryHint}`);
    } finally {
      if (!failed || !autoImport) setResults(done);
      setBusy(null);
      if (done.some(row => row.result.status === 'added')) {
        try {
          await onImportDone?.(done);
          await onChanged();
        } catch (caught) { if (surfaceChangeError) setError(`Feeds were added. ${(caught as Error).message}`); }
      }
    }
  }, [autoImport, onChanged, onImportDone, retryHint, surfaceChangeError]);

  const choose = useCallback(async (picked: File | undefined) => {
    if (autoImport && (!picked || busy)) return;
    setFile(null);
    setResults(null);
    setError('');
    setProgress(0);
    if (!picked) return;
    setBusy('reading');
    try {
      const parsed = await readOpmlFile(picked);
      setFile(parsed);
      if (autoImport) await runImport(parsed);
      else setBusy(null);
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(null);
    }
  }, [autoImport, busy, runImport]);

  const startImport = useCallback(() => {
    if (!file || busy || blocked) return;
    void runImport(file);
  }, [blocked, busy, file, runImport]);

  const stop = useCallback(() => { stopRef.current = true; }, []);
  const reset = useCallback(() => { setFile(null); setResults(null); setError(''); setProgress(0); }, []);

  return { file, busy, error, progress, results, choose, startImport, stop, reset };
}
