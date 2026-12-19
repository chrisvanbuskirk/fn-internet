import { useCallback, useState, type ReactNode } from 'react';
import { CheckCheck, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { refreshMessage } from '../lib/x-refresh.ts';
import { moment, plural, refreshedText } from '../lib/format.ts';
import { usePage } from '../lib/usePage.ts';
import type { Item, SectionFilter, XFeedPage, XRefreshResult } from '../lib/types.ts';
import { NetworkStrip } from '../components/NetworkStrip.tsx';
import { Reader } from '../components/Reader.tsx';
import { Empty, Segmented } from '../components/ui.tsx';

type Mode = 'ranked' | 'latest';
const MODES = [['latest', 'Latest'], ['ranked', 'For you']] as const;

/**
 * X's posts inside People. X is one shared request for everyone followed, within the day's allowance, so it keeps its own
 * list, its own Collect, and its own order. People gives it the title and the tools every network shares.
 */
export function XFeed({ title, tools, query, favoriteOnly, unreadOnly }: { title: ReactNode; tools: ReactNode; query: string; favoriteOnly: boolean; unreadOnly: boolean }) {
  const { announce, fail, loadStatus, openSettings } = useApp();
  const agent = useAgentStatus();
  const [collecting, setCollecting] = useState(false);
  const [marking, markAll] = useTask();
  // Newest first is what the list says it is. For you is there once favorites or topics give it something to rank by.
  const [mode, setMode] = useState<Mode>('latest');
  const params = new URLSearchParams({ mode: mode === 'latest' ? 'latest' : 'ranked', limit: '50' });
  if (query) params.set('query', query);
  if (unreadOnly) params.set('unread', 'true');
  if (favoriteOnly) params.set('favorite', 'true');
  const { data: page, setData, loadMore, reload } = usePage<XFeedPage>(`/x/feed?${params}`);
  // One shared request for everyone you follow, within the day's allowance, the same as Collect now on X's page.
  const active = page?.people.filter(person => person.enabled).length ?? 0;
  const stopped = !page?.account.connected ? 'Connect X first.' : !page.settings.enabled ? 'Collection is off. Start it in X settings.' : !active ? 'Everyone is quieted.' : null;
  const collect = async () => {
    setCollecting(true);
    try {
      const result = await api<XRefreshResult>('/x/feed/refresh', { method: 'POST', body: {} });
      await reload();
      void loadStatus().catch(() => {});
      announce(`X: ${refreshMessage(result)}`);
    } catch (error) { fail(error); } finally { setCollecting(false); }
  };

  const onChange = useCallback((updated: Item, stay = false) => setData(current => {
    if (!current) return current;
    if (unreadOnly && updated.read && !stay) {
      const items = current.items.filter(item => item.id !== updated.id);
      if (items.length === current.items.length) return current;
      return { ...current, items, total: Math.max(0, current.total - 1), nextOffset: current.nextOffset === null ? null : Math.max(0, current.nextOffset - 1) };
    }
    return { ...current, items: current.items.map(item => item.id === updated.id ? { ...item, ...updated } : item) };
  }), [setData, unreadOnly]);
  const hasUnread = Boolean(page && (unreadOnly ? page.total > 0 : page.items.some(item => !item.read) || page.nextOffset !== null));
  const markAllRead = () => void markAll(async () => {
    // The same list the core shows here, so nothing a hidden word or a quiet hides is marked.
    const body: Record<string, unknown> = { network: 'x' };
    if (query) body.query = query;
    if (favoriteOnly) body.favorite = true;
    const { marked } = await api<{ marked: number }>('/people/posts/mark-read', { method: 'POST', body });
    if (unreadOnly) await reload();
    else setData(current => current ? { ...current, items: current.items.map(item => ({ ...item, read: true })) } : current);
    void loadStatus().catch(() => {});
    announce(marked ? `Marked ${plural(marked, 'post')} read.` : 'Everything here is already read.');
  });
  const head = (
    <>
      {title}
      <div className="actions">
        {hasUnread && <button type="button" className="icon-btn" disabled={marking} title="Mark all read" aria-label="Mark all read" onClick={markAllRead}><CheckCheck size={15} /></button>}
      </div>
    </>
  );
  const settings = <button type="button" className="btn btn-small" title="X settings" onClick={() => openSettings('account-x')}><SlidersHorizontal size={13} />Settings</button>;

  if (!page) return <Reader head={head} banner={tools} sections={[]} onChange={onChange} />;
  if (!page.account.connected) {
    return <Reader head={head} banner={<>{tools}<NetworkStrip network="x">{settings}</NetworkStrip></>} sections={[]} onChange={onChange} empty={<Empty title="X is not connected" detail="Connect your account to read the people you follow."><button type="button" className="btn btn-primary" onClick={() => openSettings('account-x')}>Set up X</button></Empty>} />;
  }

  const banner = (
    <>
      {tools}
      <NetworkStrip
        network="x"
        detail={`@${page.account.account?.username}`}
        below={<>
          <Segmented<Mode> label="Order" value={mode} options={MODES} onChange={setMode} />
          <span className="net-strip-note" title={`${plural(page.people.length, 'person', 'people')}, ${active} collecting`}>{page.lastCheckedAt ? refreshedText(page.lastCheckedAt) : 'Not collected yet'}</span>
        </>}
      >
        <button type="button" className="icon-btn" disabled={collecting || Boolean(stopped)} title={stopped ?? (collecting ? 'Collecting…' : 'Collect X now, within today’s allowance')} aria-label="Collect X now" onClick={() => void collect()}>
          <RefreshCw size={15} className={collecting ? 'spinning' : ''} />
        </button>
        {settings}
      </NetworkStrip>
      {/* With collection off, an old failure is history, which X's settings page still shows with its date. */}
      {page.lastError && page.settings.enabled && <p className="strip error-text" role="alert">{page.lastError}{page.lastAttemptAt ? ` Last tried ${moment(page.lastAttemptAt)}.` : ''}</p>}
      {!page.settings.enabled && (
        <div className="strip strip-accent">
          <p><strong>Post collection is off.</strong></p>
          <div className="actions"><button type="button" className="btn btn-primary btn-small" onClick={() => openSettings('account-x')}>Set up collection</button></div>
        </div>
      )}
    </>
  );
  const filtering = Boolean(query || unreadOnly || favoriteOnly);
  const screenFilter: SectionFilter | undefined = filtering ? {
    ...(query ? { query } : {}),
    ...(unreadOnly ? { unread: true } : {}),
    ...(favoriteOnly ? { favorite: true } : {}),
  } : undefined;

  return (
    <Reader
      head={head}
      banner={banner}
      sections={[{ id: 'posts', items: page.items }]}
      onChange={onChange}
      ask={agent.readable.includes('x') ? { section: 'x', label: 'X', filter: screenFilter } : undefined}
      empty={filtering
        ? <Empty title={unreadOnly && !query ? 'All read' : 'No matches'} detail={unreadOnly && !query ? 'Nothing here is unread.' : 'Try other words, or show everyone.'} />
        : page.settings.enabled ? <Empty title={active ? 'No posts yet' : 'Everyone is quieted'} detail={active ? 'Use Collect to read your following timeline, up to 50 posts per request.' : 'Include people in X settings.'} /> : null}
      onEndReached={page.nextOffset !== null ? () => void loadMore() : undefined}
    />
  );
}
