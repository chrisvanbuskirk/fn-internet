import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useApp } from '../../lib/context.ts';
import { plural } from '../../lib/format.ts';
import type { RefreshProgress, SyncResult } from '../../lib/types.ts';
import { ReadyIllustration, WizardIcon } from './WizardIcons.tsx';

export type WizardCollectTarget =
  | { id: string; kind: 'source'; sourceId: string; name: string }
  | { id: string; kind: 'section'; section: 'bluesky' | 'mastodon'; name: string };

interface RowState {
  status: 'pending' | 'running' | 'done' | 'error';
  inserted: number;
  progress?: { done: number; total: number; inserted: number } | undefined;
}

/**
 * Collects ONLY the sources or social sections added during this wizard session,
 * sequentially (matching the server's single-flight `/sync` lock), never a full library refresh.
 */
export function FinishStep({
  targets,
  onStatusChange,
}: {
  targets: readonly WizardCollectTarget[];
  onStatusChange(done: boolean): void;
}) {
  const { loadSources, loadStatus } = useApp();
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(targets.map(target => [target.id, { status: 'pending', inserted: 0 }])),
  );
  const activeRowRef = useRef<HTMLLIElement | null>(null);
  const statusChangeRef = useRef(onStatusChange);
  statusChangeRef.current = onStatusChange;
  const loadSourcesRef = useRef(loadSources);
  loadSourcesRef.current = loadSources;
  const loadStatusRef = useRef(loadStatus);
  loadStatusRef.current = loadStatus;

  const runningId = targets.find(target => rows[target.id]?.status === 'running')?.id ?? null;

  // Keep the currently syncing row smoothly scrolled into view inside the list.
  useEffect(() => {
    if (!runningId) return;
    activeRowRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [runningId]);

  useEffect(() => {
    if (targets.length === 0) {
      statusChangeRef.current(true);
      return;
    }

    let cancelled = false;
    statusChangeRef.current(false);
    setRows(Object.fromEntries(targets.map(target => [target.id, { status: 'pending', inserted: 0 }])));

    const runSequentially = async () => {
      // Wait a microtask so React StrictMode's synthetic mount/unmount cycle cancels before hitting the network.
      await Promise.resolve();
      if (cancelled) return;

      for (const target of targets) {
        if (cancelled) return;
        setRows(current => ({ ...current, [target.id]: { status: 'running', inserted: 0 } }));
        let pollTimer: ReturnType<typeof setInterval> | undefined;
        if (target.kind === 'section') {
          pollTimer = setInterval(() => {
            void api<{ running: RefreshProgress | null }>('/refreshes/current')
              .then(({ running }) => {
                if (cancelled || !running || running.total <= 0) return;
                setRows(current => {
                  const row = current[target.id];
                  if (!row || row.status !== 'running') return current;
                  return {
                    ...current,
                    [target.id]: {
                      ...row,
                      progress: { done: running.done, total: running.total, inserted: running.inserted },
                    },
                  };
                });
              })
              .catch(() => {});
          }, 800);
        }
        try {
          const body = target.kind === 'source'
            ? { sourceId: target.sourceId }
            : { section: target.section };
          const result = await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body });
          const inserted = result.items.reduce((sum, item) => sum + item.inserted, 0);
          const failed = result.items.length > 0 && result.items.every(item => item.status === 'error');
          if (!cancelled) {
            setRows(current => ({
              ...current,
              [target.id]: { status: failed ? 'error' : 'done', inserted },
            }));
          }
        } catch {
          if (!cancelled) {
            setRows(current => ({ ...current, [target.id]: { status: 'error', inserted: 0 } }));
          }
        } finally {
          if (pollTimer !== undefined) clearInterval(pollTimer);
        }
      }

      if (!cancelled) {
        await Promise.all([loadStatusRef.current().catch(() => {}), loadSourcesRef.current().catch(() => {})]);
        statusChangeRef.current(true);
      }
    };

    void runSequentially();
    return () => { cancelled = true; };
  }, [targets]);

  if (targets.length === 0) {
    return (
      <div className="wiz-col">
        <h1>Nothing added yet</h1>
        <p className="wiz-lede">That&apos;s fine. You can add things any time from Connections in the sidebar.</p>
      </div>
    );
  }

  let completed = 0;
  let fractional = 0;
  let totalInserted = 0;
  for (const target of targets) {
    const state = rows[target.id];
    if (!state) continue;
    if (state.status === 'done' || state.status === 'error') {
      completed += 1;
      fractional += 1;
      totalInserted += state.inserted;
    } else if (state.status === 'running') {
      if (state.progress && state.progress.total > 0) {
        fractional += Math.min(0.98, state.progress.done / state.progress.total);
        totalInserted += state.progress.inserted;
      } else {
        fractional += 0.15;
      }
    }
  }

  const finished = completed >= targets.length;
  const pct = finished ? 100 : Math.max(4, Math.min(99, Math.round((fractional / targets.length) * 100)));

  return (
    <div className="wiz-col">
      {finished && <ReadyIllustration />}
      <h1>{finished ? 'You’re ready' : 'Getting your first posts'}</h1>
      <p className="wiz-lede">
        {finished
          ? totalInserted > 0
            ? `${plural(totalInserted, 'new thing')} to read from ${plural(targets.length, 'place')}.`
            : `Ready to read from ${plural(targets.length, 'place')}.`
          : 'This takes a moment. You can click Open now any time.'}
      </p>

      {!finished && (
        <div className="wiz-progress-wrap" aria-live="polite">
          <div
            className="wiz-bar"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Collection progress"
          >
            <i style={{ width: `${pct}%` }} />
          </div>
          <div className="wiz-progress-meta">
            <span>{completed} of {targets.length} done</span>
            <span>{totalInserted > 0 ? `${plural(totalInserted, 'new thing')} so far` : 'Checking…'}</span>
          </div>
        </div>
      )}

      <ul className="wiz-collect" aria-live="polite">
        {targets.map(target => {
          const state = rows[target.id] ?? { status: 'pending', inserted: 0 };
          const isRunning = state.status === 'running';
          return (
            <li
              key={target.id}
              ref={isRunning ? activeRowRef : null}
              className={isRunning ? 'is-running' : state.status === 'error' ? 'is-error' : undefined}
            >
              {state.status === 'done' ? (
                <WizardIcon name="check" size={16} />
              ) : isRunning ? (
                <i className="wiz-spin" aria-hidden="true" />
              ) : state.status === 'error' ? (
                <i className="wiz-dot is-warn" aria-hidden="true" />
              ) : (
                <i className="wiz-dot" aria-hidden="true" />
              )}
              <span className="wiz-collect-name">{target.name}</span>
              {isRunning && (
                <span className="wiz-collect-meta">
                  {state.progress && state.progress.total > 0
                    ? `${state.progress.done} of ${state.progress.total}`
                    : 'Checking…'}
                </span>
              )}
              {state.status === 'done' && (
                <span className="wiz-collect-meta">
                  {state.inserted > 0 ? `${state.inserted} new` : 'Up to date'}
                </span>
              )}
              {state.status === 'error' && (
                <span className="wiz-collect-meta">Will retry later</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
