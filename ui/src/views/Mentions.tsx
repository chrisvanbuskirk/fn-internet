import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { inboxImage } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { useApp } from '../lib/context.ts';
import { ago, refreshedText } from '../lib/format.ts';
import { safeLink } from '../lib/links.ts';
import type { InboxEvent, InboxPage, InboxRefresh } from '../lib/types.ts';
import { Section } from '../components/form.tsx';
import { PostInThread } from '../components/Post.tsx';
import { Empty, Segmented } from '../components/ui.tsx';

type Show = 'open' | 'unread' | 'done';
const SHOW: readonly (readonly [Show, string])[] = [['open', 'Open'], ['unread', 'Unread'], ['done', 'Done']];

/**
 * Mentions of your Mastodon account, read when you click Refresh. They stay on this computer, apart from the library,
 * and Read and Done change nothing on Mastodon.
 */
export function MentionsView() {
  const { announce, epoch, fail, navigate } = useApp();
  const [show, setShow] = useState<Show>('open');
  const [page, setPage] = useState<InboxPage | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async (after?: string) => {
    const params = new URLSearchParams({ show, limit: '30', ...(after ? { after } : {}) });
    try {
      const next = await agentApi<InboxPage>(`/inbox?${params}`);
      setRefused(null);
      setPage(current => after && current ? { ...next, items: [...current.items, ...next.items] } : next);
    } catch (error) { setRefused(error instanceof Error ? error.message : 'Mentions could not be read.'); }
  }, [show]);
  useEffect(() => { void load(); }, [epoch, load]);
  const refresh = async () => {
    setRefreshing(true);
    try {
      const result = await agentApi<InboxRefresh>('/inbox/refresh', { method: 'POST', body: {} });
      if (result.status === 'error') fail(new Error(result.error));
      else if (result.status === 'ok') announce(result.added ? `${result.added} new ${result.added === 1 ? 'mention' : 'mentions'}.` : 'No new mentions.');
      await load();
    } catch (error) { fail(error); } finally { setRefreshing(false); }
  };
  const change = async (event: InboxEvent, body: { read?: boolean; done?: boolean }) => {
    setBusy(event.id);
    try {
      const updated = await agentApi<InboxEvent>(`/inbox/${encodeURIComponent(event.id)}`, { method: 'PATCH', body: { ...body, revision: event.revision } });
      // Done and not done move between lists, so the row leaves this one; marking read stays put.
      setPage(current => current && { ...current, items: body.done !== undefined ? current.items.filter(row => row.id !== event.id) : current.items.map(row => row.id === event.id ? updated : row),
        // Unread counts what's open and unread, so marking one done takes it out of the count too.
        unread: current.unread + Number(!updated.read && !updated.done) - Number(!event.read && !event.done) });
    } catch (error) { fail(error); await load(); } finally { setBusy(null); }
  };
  const open = (event: InboxEvent) => {
    const link = safeLink(event.url);
    if (!link) return;
    if (!event.read) void change(event, { read: true });
    void openPage(link).catch(fail);
  };
  const onLink = (href: string) => void openPage(href).catch(fail);
  const account = page?.account;
  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="head-lead">
          <div className="pane-title"><h1>Mentions</h1><p>{account ? `@${account.username} · ${page?.lastCheckedAt ? refreshedText(page.lastCheckedAt) : 'Not refreshed yet'}` : ' '}</p></div>
        </div>
        {account && <div className="actions"><button type="button" className="btn btn-small" disabled={refreshing} onClick={() => void refresh()}><RefreshCw size={13} className={refreshing ? 'spinning' : ''} />{refreshing ? 'Refreshing' : 'Refresh'}</button></div>}
      </div>
      <div className="single-scroll"><div className="form-column">
        {refused && <Empty title="Mentions are on the computer running fn internet" detail="They come from your own Mastodon account, so no other device can read them." />}
        {!refused && page && !account && <Empty title="Mastodon isn't connected" detail="Connect your account on Mastodon's page in Connections, then refresh here to read who mentioned you.">
          <button type="button" className="btn btn-primary" onClick={() => navigate('connection/mastodon')}>Open Connections</button>
        </Empty>}
        {!refused && account && <>
          <div className="people-tools"><Segmented<Show> label="Which mentions" value={show} onChange={setShow} options={SHOW} />{page.unread > 0 && <span className="hint">{page.unread} unread</span>}</div>
          {page.lastError && <p className="hint" role="status">{page.lastError}</p>}
          {page.moreWaiting && <p className="hint">More mentions are waiting. Refresh again to read them.</p>}
          {!page.items.length && <Empty title={show === 'done' ? 'Nothing done yet' : page.lastCheckedAt ? 'Nothing here' : 'Not refreshed yet'} detail={page.lastCheckedAt ? undefined : 'Refresh to read who mentioned you. Mentions from before the first refresh aren\'t read.'} />}
          {page.items.length > 0 && <Section list footer="Public and unlisted mentions only. Direct messages and followers-only posts aren't kept. Read and Done change nothing on Mastodon.">
            {page.items.map(event => (
              <li key={event.id} className={`inbox-row${event.read ? '' : ' is-unread'}`}>
                <p className="inbox-what">{event.kind === 'reply' ? 'Replied to you' : 'Mentioned you'} · <time dateTime={event.at}>{ago(event.at)}</time>{event.item && ' · In your library'}</p>
                <PostInThread post={event.post} pictures={slot => inboxImage(event.id, slot)} onLink={onLink} />
                <span className="thread-actions">
                  <button type="button" className="btn btn-small" onClick={() => open(event)}>Open on Mastodon</button>
                  <button type="button" className="btn btn-small" disabled={busy === event.id} onClick={() => void change(event, { read: !event.read })}>{event.read ? 'Mark unread' : 'Mark read'}</button>
                  <button type="button" className="btn btn-small" disabled={busy === event.id} onClick={() => void change(event, { done: !event.done })}>{event.done ? 'Not done' : 'Done'}</button>
                </span>
              </li>
            ))}
          </Section>}
          {page.nextAfter && <p className="people-more"><button type="button" className="btn btn-small" onClick={() => void load(page.nextAfter!)}>Show more</button></p>}
        </>}
      </div></div>
    </div>
  );
}
