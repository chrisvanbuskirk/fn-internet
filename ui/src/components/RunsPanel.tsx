import { useEffect, useState } from 'react';
import { CircleAlert, MessageSquare, RefreshCw, X as Close } from 'lucide-react';
import { api } from '../lib/api.ts';
import { agentApi } from '../lib/agent.ts';
import { moment, plural } from '../lib/format.ts';
import { runCounts, SCOPES } from '../lib/refresh.ts';
import type { AutomationRun, Page, RefreshRun, ScheduleOverview, ServerInfo } from '../lib/types.ts';

const EVERY_MS = 15_000;
const SHOWN = 40;

type Entry =
  | { kind: 'refresh'; at: string; run: RefreshRun }
  | { kind: 'automation'; at: string; run: AutomationRun };

/**
 * What ran on a schedule, newest first, in a panel on the window's right edge: refreshes the schedule started, and each
 * run of an automation. It only reads, and each row opens what it ran. Automations stay on this computer, so another
 * device sees only refreshes. Names are the person's own, and nothing here comes from a feed.
 */
export function RunsPanel({ onClose }: { onClose(): void }) {
  const [refreshes, setRefreshes] = useState<RefreshRun[] | null>(null);
  const [automations, setAutomations] = useState<AutomationRun[] | null>(null);
  const [scheduled, setScheduled] = useState<boolean | null>(null);
  const [offlineSince, setOfflineSince] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Looks again every so often while it's open. Each look is a small local read, and runs come hours apart.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const [log, runs, overview, server] = await Promise.allSettled([
        api<Page<RefreshRun>>(`/refreshes?startedBy=schedule&limit=${SHOWN}`),
        agentApi<Page<AutomationRun>>(`/agent/automations/runs?limit=${SHOWN}`),
        api<ScheduleOverview>('/schedules/overview'),
        api<ServerInfo>('/server'),
      ]);
      if (stopped) return;
      if (log.status === 'fulfilled') { setRefreshes(log.value.items); setProblem(null); } else setProblem('The refresh log could not be read.');
      // Another device can't reach automations, so it shows refreshes alone rather than an error.
      setAutomations(runs.status === 'fulfilled' ? runs.value.items : []);
      if (overview.status === 'fulfilled') setScheduled(overview.value.scheduled);
      if (server.status === 'fulfilled') setOfflineSince(server.value.schedule?.offlineSince ?? null);
      timer = setTimeout(() => void look(), EVERY_MS);
    };
    void look();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  const entries: Entry[] = [
    ...(refreshes ?? []).map(run => ({ kind: 'refresh' as const, at: run.startedAt, run })),
    ...(automations ?? []).map(run => ({ kind: 'automation' as const, at: run.startedAt, run })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, SHOWN);
  const loading = refreshes === null && problem === null;

  return (
    <aside id="runs-panel" className="refresh-panel" aria-label="Runs" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <header className="refresh-panel-top" data-tauri-drag-region>
        <h2>Runs</h2>
        <button type="button" className="icon-btn" title="Close" aria-label="Close the runs panel" onClick={onClose}><Close size={15} /></button>
      </header>
      <div className="refresh-panel-body">
        <p className="refresh-panel-sub">
          What ran on a schedule, newest first.{scheduled === false ? ' The schedule is off on this computer, so nothing runs by itself.' : ''}
          {' '}<a className="refresh-panel-link" href="#automations">Automations</a>{' · '}<a className="refresh-panel-link" href="#automations/collection">Collection history</a>
        </p>
        {offlineSince && <p className="refresh-panel-sub" role="status">This computer has looked offline since {moment(offlineSince)}. Refreshing waits, and tries again every few minutes.</p>}
        {problem && <p className="error-text" role="alert">{problem}</p>}
        {loading ? <p className="refresh-panel-quiet">Loading…</p>
          : !entries.length ? <p className="refresh-panel-quiet">Nothing has run on a schedule yet.</p>
          : (
            <ul className="runs-list" aria-label="Runs, newest first">
              {entries.map(entry => entry.kind === 'refresh' ? <RefreshRow key={`r:${entry.run.id}`} run={entry.run} /> : <AutomationRow key={`a:${entry.run.chatId}`} run={entry.run} />)}
            </ul>
          )}
      </div>
    </aside>
  );
}

function RefreshRow({ run }: { run: RefreshRun }) {
  const section = run.scope === 'due' || run.scope === 'all' ? null : SCOPES[run.scope];
  const outcome = `${plural(run.inserted, 'new item')} · ${runCounts(run)}`;
  return (
    <li>
      <a href={`#automations/refresh/${encodeURIComponent(run.id)}`} className={run.failed ? 'is-error' : undefined}>
        <span className="refresh-icon" aria-hidden="true">{run.failed ? <CircleAlert size={14} /> : <RefreshCw size={14} />}</span>
        <span className="refresh-name">
          <span className="refresh-label">{section ? `Refresh · ${section}` : 'Refresh'}</span>
          <span className="runs-detail">{outcome}</span>
        </span>
        <span className="refresh-count">{moment(run.startedAt)}</span>
      </a>
    </li>
  );
}

function AutomationRow({ run }: { run: AutomationRun }) {
  const outcome = run.failed ? 'Failed' : run.waiting ? `${plural(run.waiting, 'card')} waiting for you` : 'Finished';
  return (
    <li>
      <a href={`#agent/${encodeURIComponent(run.chatId)}`} className={run.failed ? 'is-error' : undefined}>
        <span className="refresh-icon" aria-hidden="true">{run.failed ? <CircleAlert size={14} /> : <MessageSquare size={14} />}</span>
        <span className="refresh-name">
          <span className="refresh-label">{run.name}</span>
          <span className="runs-detail">{outcome}</span>
        </span>
        <span className="refresh-count">{moment(run.startedAt)}</span>
      </a>
    </li>
  );
}
