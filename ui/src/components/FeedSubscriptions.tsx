import { useEffect, useRef, useState } from 'react';
import type { FeedImportResult, SubscriptionKind } from '../../../src/core/types.ts';
import { agentApi } from '../lib/agent.ts';
import { inApp, native } from '../lib/native.ts';
import { readOpmlFile, type OpmlFile } from '../lib/opml.ts';
import { Field } from './ui.tsx';

export function OpmlImporter({
  onChanged,
  id = 'opml-file',
  heading = 'Import subscriptions',
  hint,
  blocked = false,
  onImporting,
}: {
  onChanged(): Promise<void>;
  id?: string;
  heading?: string | null;
  hint?: string;
  /** Something else that mustn't overlap an import, such as an export, is running. */
  blocked?: boolean;
  /**
   * Told when an import starts and ends. The import stops if this goes away, so whatever holds it should keep it
   * on screen meanwhile.
   */
  onImporting?(importing: boolean): void;
}) {
  const [file, setFile] = useState<OpmlFile | null>(null);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<{ label: string; result: FeedImportResult }[] | null>(null);
  const stop = useRef(false);
  const tell = useRef(onImporting);
  tell.current = onImporting;
  useEffect(() => () => { stop.current = true; }, []);
  const importing = busy === 'importing';
  useEffect(() => {
    tell.current?.(importing);
    return () => { if (importing) tell.current?.(false); };
  }, [importing]);

  async function choose(input: File | undefined) {
    setFile(null); setResults(null); setError(''); setProgress(0);
    if (!input) return;
    setBusy('reading');
    try { setFile(await readOpmlFile(input)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  async function importFeeds() {
    if (!file || busy || blocked) return;
    stop.current = false;
    setBusy('importing'); setError(''); setProgress(0); setResults(null);
    const done: { label: string; result: FeedImportResult }[] = [];
    try {
      for (const { label, url, folder } of file.feeds) {
        if (stop.current) break;
        const body = { url, ...(label ? { name: label } : {}), ...(folder ? { folder } : {}) };
        const result: FeedImportResult = url.length > 8192 || new Blob([JSON.stringify(body)]).size > 16_384
          ? { status: 'skipped', message: 'This feed address is too long.' }
          : await agentApi('/library/subscriptions/import', { method: 'POST', body });
        done.push({ label: label || `Feed ${done.length + 1}`, result });
        setProgress(done.length);
      }
    } catch (e) { setError(`Import stopped. ${(e as Error).message} You can safely import this file again.`); }
    finally {
      setResults(done); setBusy(null);
      if (done.some(row => row.result.status === 'added')) {
        try { await onChanged(); } catch (e) { setError(`Feeds were added. ${(e as Error).message}`); }
      }
    }
  }

  return (
    <section>
      {heading && <h3>{heading}</h3>}
      {hint && <p className="hint">{hint}</p>}
      <Field id={id} label="OPML file"><input id={id} type="file" accept=".opml,.xml,text/x-opml,application/xml,text/xml" disabled={busy !== null || blocked} onChange={event => void choose(event.currentTarget.files?.[0])} /></Field>
      {file && <>
        <p className="hint">{file.feeds.length} feed{file.feeds.length === 1 ? '' : 's'} to check{file.repeated ? ` · ${file.repeated} repeated in the file` : ''}. Each new feed is checked before it is added.</p>
        <div className="actions"><button type="button" className="btn btn-primary" disabled={busy !== null || blocked} onClick={() => void importFeeds()}>Import feeds</button>
          {busy === 'importing' && <button type="button" className="btn" onClick={() => { stop.current = true; }}>Stop after this feed</button>}</div>
      </>}
      {busy === 'importing' && file && <p role="status">Checking feed {Math.min(progress + 1, file.feeds.length)} of {file.feeds.length}…</p>}
      {results && <>
        <p role="status">{results.filter(row => row.result.status === 'added').length} added · {results.filter(row => row.result.status === 'existing').length} already in the library · {results.filter(row => row.result.status === 'skipped').length} skipped{file && results.length < file.feeds.length ? ` · ${file.feeds.length - results.length} unchecked` : ''}</p>
        {!!results.length && <details><summary>Feed results</summary><ul>{results.map(({ label, result }, index) => <li key={index}>{result.status === 'skipped' ? `${label} — ${result.message}` : `${result.name} — ${result.status === 'added' ? 'added' : 'already in the library'} (${result.connectorId === 'rss' ? 'website' : 'podcast'})`}</li>)}</ul></details>}
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function FeedSubscriptions({ onChanged }: { onChanged(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  // An export while feeds are still being added would save half the list and look complete.
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<'all' | SubscriptionKind>('all');
  const [saved, setSaved] = useState<{ name: string; count: number } | null>(null);

  async function exportFeeds() {
    setBusy(true); setError(''); setSaved(null);
    try { setSaved(await agentApi('/library/subscriptions/export', { method: 'POST', body: { kind } })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <div className="feed-transfer">
    <OpmlImporter onChanged={onChanged} blocked={busy} onImporting={setImporting} />
    <section>
      <h3>Export subscriptions</h3>
      <Field id="opml-kind" label="Include"><select id="opml-kind" value={kind} disabled={busy || importing} onChange={event => { setKind(event.currentTarget.value as typeof kind); setSaved(null); }}>
        <option value="all">Websites and podcasts</option><option value="rss">Websites only</option><option value="podcast">Podcasts only</option>
      </select></Field>
      <div className="actions"><button type="button" className="btn" disabled={busy || importing} onClick={() => void exportFeeds()}>Export OPML</button>
        {saved && inApp && <button type="button" className="btn" onClick={() => void native.revealDataDir(true).catch(e => setError(e.message))}>Open exports folder</button>}</div>
      {saved && <p role="status">{saved.count} subscription{saved.count === 1 ? '' : 's'} saved in the library’s exports folder as {saved.name}.</p>}
    </section>
    {error && <p role="alert">{error}</p>}
  </div>;
}
