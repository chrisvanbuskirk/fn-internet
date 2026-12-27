import { useEffect, useRef, useState, type ComponentType } from 'react';
import { AudioLines, Check, CircleAlert, Clock, Loader, Rss, X as Close } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { moment, plural } from '../lib/format.ts';
import { runCounts, SECTION_NAMES, SECTION_ORDER, stepNote } from '../lib/refresh.ts';
import type { Page, RefreshProgress, RefreshRun, RefreshStep } from '../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from './glyphs.tsx';

type Icon = ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
const ICONS: Record<string, Icon> = { rss: Rss, podcast: AudioLines, youtube: YouTubeGlyph, x: XGlyph, bluesky: BlueskyGlyph, mastodon: MastodonGlyph };
const STATUS: Record<RefreshStep['status'], Icon> = { ok: Check, error: CircleAlert, waited: Clock };
const EVERY_MS = 1000;

/**
 * Follows a refresh source by source, in a panel on the window's right edge: how far it has got, each section, what's
 * being fetched, and each source as it finishes. Once it's over, it keeps that list with the refresh log's summary. It
 * has a column of its own, so it covers nothing, stays while you read, and closing it leaves everything where it was.
 * It only reads: the refresh runs on the server whether this is open or not. Names come from feeds, so they're plain text.
 */
export function RefreshPanel({ onClose }: { onClose(): void }) {
  const { bumpEpoch, loadStatus, refreshing } = useApp();
  const [running, setRunning] = useState<RefreshProgress | null>(null);
  const [ended, setEnded] = useState<RefreshProgress | null>(null);
  const [logged, setLogged] = useState<RefreshRun | null | undefined>(undefined);
  const openedAt = useRef(Date.now());
  const wasRunning = useRef(false);
  const lastFinishedAt = useRef<string | null>(null);

  // Looks once a second while it's open. Each look is a small local read, and nothing here changes anything.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const now = await api<{ running: RefreshProgress | null; last: RefreshProgress | null }>('/refreshes/current');
        if (stopped) return;
        const finishedNow = now.last?.finishedAt ?? null;
        const transitionedToDone = wasRunning.current && !now.running;
        const newCompletion = Boolean(
          !now.running
          && finishedNow
          && finishedNow !== lastFinishedAt.current
          && Date.parse(finishedNow) >= openedAt.current,
        );
        wasRunning.current = Boolean(now.running);
        if (finishedNow) lastFinishedAt.current = finishedNow;
        setRunning(now.running);
        setEnded(now.last);
        if (!now.running) {
          const page = await api<Page<RefreshRun>>('/refreshes?limit=1');
          if (!stopped) setLogged(page.items[0] ?? null);
          if (transitionedToDone || newCompletion) {
            void loadStatus().then(moved => { if (!moved) bumpEpoch(); }).catch(() => {});
          }
        }
      } catch { /* The next look tries again. */ }
      if (!stopped) timer = setTimeout(() => void look(), EVERY_MS);
    };
    void look();
    return () => { stopped = true; clearTimeout(timer); };
  }, [bumpEpoch, loadStatus]);

  // A refresh that ended after this opened is the one it was following, even before the sidebar's spinner stops.
  const justEnded = Boolean(ended?.finishedAt && Date.parse(ended.finishedAt) >= openedAt.current);
  // The log and the list are the same refresh when they started at the same moment.
  const list = ended && logged && ended.startedAt === logged.startedAt ? ended : null;
  // It stays until it's closed: a click elsewhere is someone reading, not someone done with it. Escape closes it only
  // from inside, so it never takes the key from a menu or the page.
  return (
    <aside id="refresh-panel" className="refresh-panel" aria-label="Refresh" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <header className="refresh-panel-top" data-tauri-drag-region>
        <h2>Refresh</h2>
        <button type="button" className="icon-btn" title="Close" aria-label="Close the refresh panel" onClick={onClose}><Close size={15} /></button>
      </header>
      <div className="refresh-panel-body">
        {running ? <Progress progress={running} />
          : logged && (justEnded || !refreshing) ? <Finished run={logged} list={list} />
          : refreshing || logged === undefined ? <p className="refresh-panel-quiet"><Loader size={14} className="spinning" aria-hidden="true" />Starting…</p>
          : <p className="refresh-panel-quiet">No refreshes yet.</p>}
      </div>
    </aside>
  );
}

function Progress({ progress }: { progress: RefreshProgress }) {
  const { fail } = useApp();
  const [asked, setAsked] = useState(false);
  const stopping = asked || Boolean(progress.stopping);
  // The server finishes the source it's on and leaves the rest for next time, so this only asks.
  const stop = () => {
    setAsked(true);
    api<{ stopping: boolean }>('/refreshes/stop', { method: 'POST', body: {} }).catch(error => { setAsked(false); fail(error); });
  };
  const share = progress.total ? Math.min(1, progress.done / progress.total) : 0;
  const Now = progress.current ? ICONS[progress.current.section] ?? Rss : null;
  return (
    <>
      <div className="refresh-panel-head">
        <strong>{stopping ? 'Stopping' : 'Refreshing'}</strong>
        <span>{progress.done.toLocaleString()} of {progress.total.toLocaleString()}</span>
        <button type="button" className="btn btn-small refresh-stop" disabled={stopping} title={stopping ? 'Finishing the source it is on. The rest wait for the next refresh.' : 'Stop after the source it is on. The rest wait for the next refresh.'} onClick={stop}>{stopping ? 'Stopping…' : 'Stop'}</button>
      </div>
      <div className="refresh-bar" role="progressbar" aria-label="Sources refreshed" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
        <span style={{ width: `${share * 100}%` }} />
      </div>
      <p className="refresh-panel-sub">{plural(progress.inserted, 'new item')}{progress.failed ? ` · ${progress.failed.toLocaleString()} failed` : ''}</p>
      <Sections progress={progress} />
      {progress.current && Now && (
        <p className="refresh-now">
          <span className="refresh-icon" aria-hidden="true"><Now size={14} /></span>
          <span className="refresh-name"><span className="refresh-label">Fetching {progress.current.name}</span></span>
          <Loader size={13} className="spinning" aria-hidden="true" />
        </p>
      )}
      <Steps steps={progress.recent} />
    </>
  );
}

function Finished({ run, list }: { run: RefreshRun; list: RefreshProgress | null }) {
  return (
    <>
      <div className="refresh-panel-head">
        <strong>Last refresh</strong>
        <span>{moment(run.finishedAt)}</span>
      </div>
      <p className="refresh-panel-sub" aria-live="polite">
        {plural(run.inserted, 'new item')} · {runCounts(run)}
        {' · '}<a className="refresh-panel-link" href={`#automations/refresh/${encodeURIComponent(run.id)}`}>Details</a>
      </p>
      {list && <Sections progress={list} />}
      {list && <Steps steps={list.recent} />}
    </>
  );
}

function Sections({ progress }: { progress: RefreshProgress }) {
  return (
    <ul className="refresh-sections" aria-label="Sections">
      {SECTION_ORDER.filter(section => progress.sections[section]).map(section => {
        const part = progress.sections[section]!;
        const Glyph = ICONS[section] ?? Rss;
        return (
          <li key={section}>
            <span className="refresh-icon" aria-hidden="true"><Glyph size={14} /></span>
            <span className="refresh-name"><span className="refresh-label">{SECTION_NAMES[section]}</span></span>
            <span className="refresh-count">{part.done >= part.total ? <Check size={14} aria-label="Done" /> : `${part.done.toLocaleString()} of ${part.total.toLocaleString()}`}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Steps({ steps }: { steps: readonly RefreshStep[] }) {
  if (!steps.length) return null;
  return (
    <ul className="refresh-steps" aria-label="Sources, newest first">
      {steps.map(step => {
        const Mark = STATUS[step.status];
        return (
          <li key={step.sourceId ?? step.name} className={`is-${step.status}`}>
            <span className="refresh-icon" aria-hidden="true"><Mark size={14} /></span>
            <span className="refresh-name" title={step.error ? `${step.name}: ${step.error}` : step.name}>
              <span className="refresh-label">{step.name}</span>
              {step.error && <span className="refresh-error">{step.error}</span>}
            </span>
            <span className="refresh-count">{stepNote(step)}</span>
          </li>
        );
      })}
    </ul>
  );
}
