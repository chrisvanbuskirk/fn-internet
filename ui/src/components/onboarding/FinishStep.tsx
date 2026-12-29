import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useApp } from '../../lib/context.ts';
import { plural } from '../../lib/format.ts';
import { classifySyncResponse, targetSourceIds, type SyncRowOutcome, type WizardCollectTarget } from '../../lib/setup-collect.ts';
import type { SyncResponse } from '../../lib/types.ts';
import { ReadyIllustration, WizardIcon } from './WizardIcons.tsx';

interface RowState {
  status: 'pending' | 'running' | SyncRowOutcome;
  inserted: number;
  progress?: { done: number; total: number; inserted: number } | undefined;
}

/**
 * Collects ONLY the exact source IDs added during this wizard session,
 * sequentially (matching the server's single-flight `/sync` lock), never a section-wide or full refresh.
 */
export function FinishStep({
  targets,
  onSourceResolved,
  onStatusChange,
}: {
  targets: readonly WizardCollectTarget[];
  /** Called only when an individual source ID genuinely completed (`!offline` and every item `ok`). */
  onSourceResolved(sourceId: string): void;
  /** True only once every target has completed with zero errors, skips, or offline responses. */
  onStatusChange(allSucceeded: boolean): void;
}) {
  const { loadSources, loadStatus } = useApp();
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(targets.map(target => [target.id, { status: 'pending', inserted: 0 }])),
  );
  const [retryNonce, setRetryNonce] = useState(0);
  const resolvedIdsRef = useRef<Set<string>>(new Set());
  const insertedByRowRef = useRef<Record<string, number>>({});
  const activeRowRef = useRef<HTMLLIElement | null>(null);
  const statusChangeRef = useRef(onStatusChange);
  statusChangeRef.current = onStatusChange;
  const sourceResolvedRef = useRef(onSourceResolved);
  sourceResolvedRef.current = onSourceResolved;
  const loadSourcesRef = useRef(loadSources);
  loadSourcesRef.current = loadSources;
  const loadStatusRef = useRef(loadStatus);
  loadStatusRef.current = loadStatus;

  const runningId = targets.find(target => rows[target.id]?.status === 'running')?.id ?? null;

  // Reset per-source completion tracking only when the frozen target list itself changes.
  useEffect(() => {
    resolvedIdsRef.current = new Set();
    insertedByRowRef.current = {};
  }, [targets]);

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
    setRows(current => Object.fromEntries(targets.map(target => {
      const existing = current[target.id];
      if (retryNonce > 0 && existing?.status === 'done') return [target.id, existing];
      return [target.id, { status: 'pending', inserted: insertedByRowRef.current[target.id] ?? 0 }];
    })));

    const runSequentially = async () => {
      // Wait a microtask so React StrictMode's synthetic mount/unmount cycle cancels before hitting the network.
      await Promise.resolve();
      if (cancelled) return;

      let sawOffline = false;
      let anyProblem = false;

      for (const target of targets) {
        if (cancelled) return;
        const allIds = targetSourceIds(target);
        const remainingIds = allIds.filter(id => !resolvedIdsRef.current.has(id));
        if (remainingIds.length === 0) {
          setRows(current => ({
            ...current,
            [target.id]: { status: 'done', inserted: insertedByRowRef.current[target.id] ?? 0 },
          }));
          continue;
        }
        if (sawOffline) {
          anyProblem = true;
          setRows(current => ({
            ...current,
            [target.id]: { status: 'offline', inserted: insertedByRowRef.current[target.id] ?? 0 },
          }));
          continue;
        }

        let rowInserted = insertedByRowRef.current[target.id] ?? 0;
        let doneInTarget = allIds.length - remainingIds.length;
        let hadError = false;
        let hadSkipped = false;
        let hadOffline = false;

        setRows(current => ({
          ...current,
          [target.id]: {
            status: 'running',
            inserted: rowInserted,
            progress: allIds.length > 1 ? { done: doneInTarget, total: allIds.length, inserted: rowInserted } : undefined,
          },
        }));

        for (const sourceId of remainingIds) {
          if (cancelled) return;
          if (sawOffline) {
            hadOffline = true;
            break;
          }
          try {
            const result = await api<SyncResponse>('/sync', { method: 'POST', body: { sourceId } });
            const classified = classifySyncResponse(result);
            rowInserted += classified.inserted;
            insertedByRowRef.current[target.id] = rowInserted;
            if (classified.status === 'done') {
              resolvedIdsRef.current.add(sourceId);
              sourceResolvedRef.current(sourceId);
              doneInTarget += 1;
            } else if (classified.status === 'offline') {
              hadOffline = true;
              sawOffline = true;
            } else if (classified.status === 'skipped') {
              hadSkipped = true;
            } else {
              hadError = true;
            }
          } catch {
            hadError = true;
          }
          if (!cancelled && allIds.length > 1) {
            setRows(current => ({
              ...current,
              [target.id]: {
                status: 'running',
                inserted: rowInserted,
                progress: { done: doneInTarget, total: allIds.length, inserted: rowInserted },
              },
            }));
          }
        }

        const nextStatus: SyncRowOutcome = hadOffline
          ? 'offline'
          : hadError
            ? 'error'
            : hadSkipped
              ? 'skipped'
              : 'done';
        if (nextStatus !== 'done') anyProblem = true;
        if (!cancelled) {
          setRows(current => ({
            ...current,
            [target.id]: { status: nextStatus, inserted: rowInserted },
          }));
        }
      }

      if (!cancelled) {
        await Promise.all([loadStatusRef.current().catch(() => {}), loadSourcesRef.current().catch(() => {})]);
        statusChangeRef.current(!anyProblem);
      }
    };

    void runSequentially();
    return () => { cancelled = true; };
  }, [targets, retryNonce]);

  if (targets.length === 0) {
    return (
      <div className="wiz-col">
        <h1>Nothing added yet</h1>
        <p className="wiz-lede">That&apos;s fine. You can add things any time from Connections in the sidebar.</p>
      </div>
    );
  }

  let completed = 0;
  let succeeded = 0;
  let problems = 0;
  let offlineCount = 0;
  let fractional = 0;
  let totalInserted = 0;
  for (const target of targets) {
    const state = rows[target.id];
    if (!state) continue;
    if (state.status === 'done' || state.status === 'skipped' || state.status === 'offline' || state.status === 'error') {
      completed += 1;
      fractional += 1;
      totalInserted += state.inserted;
      if (state.status === 'done') succeeded += 1;
      else {
        problems += 1;
        if (state.status === 'offline') offlineCount += 1;
      }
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
      <h1>{finished ? (problems === 0 ? 'You’re ready' : offlineCount > 0 ? 'Offline right now' : succeeded > 0 ? 'Mostly ready' : 'Collection needs retry') : 'Getting your first posts'}</h1>
      <p className="wiz-lede">
        {finished
          ? problems > 0
            ? offlineCount > 0
              ? `${totalInserted > 0 ? `${plural(totalInserted, 'new thing')} collected before going offline. ` : ''}This computer looks offline. Retry now or open the app and we will finish collecting once you are back online.`
              : `${totalInserted > 0 ? `${plural(totalInserted, 'new thing')} collected. ` : ''}${plural(problems, 'place')} did not finish collecting yet. Retry now or open the app to try again in the background.`
            : totalInserted > 0
              ? `${plural(totalInserted, 'new thing')} to read from ${plural(targets.length, 'place')}.`
              : `Ready to read from ${plural(targets.length, 'place')}.`
          : 'This takes a moment. You can click Open now any time.'}
      </p>

      {finished && problems > 0 && (
        <div className="wiz-row">
          <button type="button" className="wiz-btn is-small" onClick={() => setRetryNonce(n => n + 1)}>
            Retry failed
          </button>
        </div>
      )}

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
          const isWarn = state.status === 'error' || state.status === 'skipped' || state.status === 'offline';
          return (
            <li
              key={target.id}
              ref={isRunning ? activeRowRef : null}
              className={isRunning ? 'is-running' : isWarn ? 'is-error' : undefined}
            >
              {state.status === 'done' ? (
                <WizardIcon name="check" size={16} />
              ) : isRunning ? (
                <i className="wiz-spin" aria-hidden="true" />
              ) : isWarn ? (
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
              {state.status === 'skipped' && (
                <span className="wiz-collect-meta">
                  {state.inserted > 0 ? `${state.inserted} new · Some skipped` : 'Skipped · Retry or collect later'}
                </span>
              )}
              {state.status === 'offline' && (
                <span className="wiz-collect-meta">Offline · Will retry when online</span>
              )}
              {state.status === 'error' && (
                <span className="wiz-collect-meta">
                  {state.inserted > 0 ? `${state.inserted} new · Some failed` : 'Failed · Retry or collect later'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
