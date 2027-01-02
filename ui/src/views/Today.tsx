import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, RefreshCcw } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { agentStatusChecked, FILL_MY_LIBRARY, setComposerDraft, useAgentStatus } from '../lib/agent.ts';
import { dateText, localDate, plural } from '../lib/format.ts';
import { keepAfter, SHOW_CHOICES, sectionChoices, todayShows, type Show } from '../lib/list-filter.ts';
import type { DailyEdition, Item } from '../lib/types.ts';
import { Reader, type ItemTextPatch, type ReaderSection } from '../components/Reader.tsx';
import { Empty, Picker, Segmented } from '../components/ui.tsx';

const SECTIONS = [
  ['podcast', 'Podcasts', '#podcasts'], ['youtube', 'YouTube', '#youtube'], ['x', 'X', '#x'], ['bluesky', 'Bluesky', '#bluesky'], ['mastodon', 'Mastodon', '#mastodon'],
] as const;

export function Today() {
  const { sources, status, epoch, fail, announce, navigate, openConnections, openOnboarding, refreshAll, refreshing, loadStatus } = useApp();
  const agentStatus = useAgentStatus();
  const hasReadyAgent = agentStatus.runtimes.some(entry => entry.ready);
  // The empty state's buttons wait for the agent's status, so the main one never changes under a click.
  const agentChecked = agentStatusChecked(agentStatus);
  const [edition, setEdition] = useState<DailyEdition | null>(null);
  const [rebuilding, rebuild] = useTask();
  const [marking, markAll] = useTask();
  // How often a refresh has picked this again. New selection doesn't count: the person asked for that list, so what was open goes.
  const [pick, setPick] = useState(0);
  const pickedAt = useRef<string | null>(null);
  // These only hide part of the selection. What's in it changes after a refresh and on New selection.
  const [only, setOnly] = useState('all');
  const [show, setShow] = useState<Show>('all');
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api<DailyEdition>(`/edition?date=${localDate()}`, { signal });
      setEdition(next);
      if (pickedAt.current !== null && pickedAt.current !== next.generatedAt) setPick(count => count + 1);
      pickedAt.current = next.generatedAt;
    } catch (error) { fail(error); }
  }, [fail]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
    // A source count change can turn an empty selection into a filled one.
  }, [load, epoch, status?.sourceCount]);

  // Confirmed state merges into the stored selection; only a refresh or an explicit rebuild replaces it.
  const onChange = useCallback((updated: Item, stay = false) => {
    setKept(current => keepAfter(current, updated, stay));
    setEdition(current => {
      if (!current) return current;
      const items = current.items.map(item => item.id === updated.id ? { ...item, ...updated } : item);
      return { ...current, items, completed: items.filter(item => item.read).length };
    });
  }, []);
  const onPatch = useCallback((patch: ItemTextPatch) => {
    setEdition(current => current ? { ...current, items: current.items.map(item => item.id === patch.id ? { ...item, ...patch } : item) } : current);
  }, []);

  const sections = useMemo<ReaderSection[]>(() => {
    const items = (edition?.items ?? []).filter(item => todayShows(item, only, show, kept));
    const websites = new Map<string, string>();
    for (const item of items) if (item.connectorId === 'rss') websites.set(item.sourceId, item.sourceName);
    return [
      ...[...websites].map(([id, name]) => ({ id, title: name, href: `#source/${encodeURIComponent(id)}`, items: items.filter(item => item.sourceId === id) })),
      ...SECTIONS.map(([connector, title, href]) => ({ id: connector, title, href, items: items.filter(item => item.connectorId === connector) })),
    ];
  }, [edition, kept, only, show]);

  const total = edition?.total ?? edition?.items.length ?? 0;
  const seen = edition?.completed ?? 0;
  const filtering = only !== 'all' || show !== 'all';
  const shown = sections.reduce((count, section) => count + section.items.length, 0);
  const unreadIds = sections.flatMap(section => section.items).filter(item => !item.read).map(item => item.id);
  const markAllRead = () => void markAll(async () => {
    if (!unreadIds.length) return;
    const { marked } = await api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { ids: unreadIds } });
    const markedSet = new Set(unreadIds);
    setKept(new Set());
    setEdition(current => {
      if (!current) return current;
      const items = current.items.map(item => markedSet.has(item.id) ? { ...item, read: true } : item);
      return { ...current, items, completed: items.filter(item => item.read).length };
    });
    void loadStatus().catch(() => {});
    announce(marked ? `Marked ${plural(marked, 'item')} read.` : 'Everything here is already read.');
  });
  return (
    <Reader
      head={<>
        <div className="pane-title">
          <h1>Today</h1>
          <p>{dateText(new Date(), { weekday: 'long', month: 'long', day: 'numeric' })}{edition && total > 0 ? ` · ${seen} of ${total} read` : ''}</p>
        </div>
        <div className="actions">
          {unreadIds.length > 0 && <button type="button" className="icon-btn" disabled={marking} title="Mark all read" aria-label="Mark all read" onClick={markAllRead}><CheckCheck size={15} /></button>}
          <button type="button" className="icon-btn" disabled={rebuilding} title="New selection" aria-label="New selection" onClick={() => void rebuild(async () => {
            const next = await api<DailyEdition>('/edition', { method: 'POST', body: { date: localDate(), rebuild: true } });
            setEdition(next);
            pickedAt.current = next.generatedAt;
            announce(next.items.length ? 'New selection ready.' : 'Nothing unread to select.');
          })}><RefreshCcw size={15} /></button>
        </div>
      </>}
      banner={edition?.items.length ? (
        <div className="list-tools">
          <Picker label="Section" value={only} options={sectionChoices(edition.items.map(item => item.connectorId), only)} onChange={value => { setOnly(value); setKept(new Set()); }} />
          <Segmented<Show> label="Filter" value={show} options={SHOW_CHOICES} onChange={value => { setShow(value); setKept(new Set()); }} />
        </div>
      ) : undefined}
      sections={sections}
      pick={pick}
      onChange={onChange}
      onPatch={onPatch}
      ask={{
        section: 'today',
        label: 'Today',
        ...(filtering ? {
          filter: {
            ...(show === 'unread' ? { unread: true } : {}),
            ...(only !== 'all' ? { connectorId: only } : {}),
          },
        } : {}),
      }}
      empty={edition ? (
        edition.items.length > 0 && filtering
          ? <Empty title="No matches" detail="Nothing in today’s selection matches. Show all sections and all items to see the rest." />
          : sources.length
          ? <Empty title="Nothing to read yet" detail="Refresh your feeds, then make a new selection."><button type="button" className="btn btn-primary" disabled={refreshing} onClick={() => void refreshAll()}>{refreshing ? 'Refreshing…' : 'Refresh feeds'}</button></Empty>
          : <Empty title="Nothing here yet" detail={hasReadyAgent ? 'Add websites, shows, channels, or people to start reading, or tell the agent what you like.' : 'Add websites, shows, channels, or people to start reading.'}><div className="empty-actions">{!agentChecked ? null : hasReadyAgent ? <><button type="button" className="btn btn-primary" onClick={() => { setComposerDraft(FILL_MY_LIBRARY); navigate('agent'); }}>Fill my library</button><button type="button" className="btn" onClick={() => openConnections()}>Add content</button><button type="button" className="btn" onClick={openOnboarding}>Setup guide</button></> : <><button type="button" className="btn btn-primary" onClick={openOnboarding}>Setup guide</button><button type="button" className="btn" onClick={() => openConnections()}>Add content</button></>}</div></Empty>
      ) : null}
      foot={total > 0 && shown > 0 ? <p className="list-end">{filtering ? `${shown} of today’s ${total}.` : seen === total ? 'All caught up.' : `End of today’s ${total}.`}</p> : null}
    />
  );
}
