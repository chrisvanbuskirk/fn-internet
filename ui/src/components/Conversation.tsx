import { useCallback, useEffect, useState } from 'react';
import { api, threadImage } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { useApp } from '../lib/context.ts';
import { ago, dateText } from '../lib/format.ts';
import { safeLink } from '../lib/links.ts';
import type { Item, ThreadNode, ThreadView } from '../lib/types.ts';
import { PostInThread, type InspectImageHandler } from './Post.tsx';

function formatCeiling(maxMicros: number): string {
  const roundedCents = Math.ceil(maxMicros / 10_000);
  return `$${(roundedCents / 100).toFixed(2)}`;
}

/**
 * The posts before this one and its replies. Showing it reads only what the server already has; reading more from the
 * provider waits for a click on Load conversation (plus an explicit cost confirmation on X), and nothing here changes
 * the library.
 */
export function Conversation({ item, onOpenItem, onInspectImage }: { item: Item; onOpenItem?: ((id: string) => void) | undefined; onInspectImage?: InspectImageHandler | undefined }) {
  const { fail } = useApp();
  const [view, setView] = useState<ThreadView | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const path = `/items/${encodeURIComponent(item.id)}/thread`;
  const watched = Boolean(view?.watch);
  useEffect(() => {
    setConfirming(false);
    let current = true;
    const read = () => void api<ThreadView>(path).then(value => { if (current) setView(value); }).catch(() => {});
    read();
    // While it's watched, the server reads it again by itself, so what it has is looked at again here. That asks nothing of the provider.
    const timer = watched ? setInterval(read, 60_000) : undefined;
    return () => { current = false; clearInterval(timer); };
  }, [path, watched]);
  const watch = useCallback((on: boolean) => {
    setLoading(true);
    void api<ThreadView>(`${path}/watch`, on ? { method: 'POST', body: {} } : { method: 'DELETE' }).then(setView).catch(fail).finally(() => setLoading(false));
  }, [fail, path]);
  const load = useCallback((confirm = false) => {
    setLoading(true);
    setConfirming(false);
    void api<ThreadView>(path, { method: 'POST', body: confirm ? { confirm: true } : {} }).then(setView).catch(fail).finally(() => setLoading(false));
  }, [fail, path]);
  if (!view || view.status === 'unsupported') return null;
  const provider = view.provider ?? 'its site';
  const paid = Boolean(view.cost?.confirmRequired);
  const canWatch = view.canWatch !== false && !paid;
  const ceiling = view.cost ? formatCeiling(view.cost.maxMicros) : null;
  const requestLoad = () => {
    if (paid) setConfirming(true);
    else load(false);
  };
  const open = (node: ThreadNode) => {
    if (node.kind !== 'post') return;
    if (node.item && onOpenItem) onOpenItem(node.item.id);
    else { const link = safeLink(node.url); if (link) void openPage(link).catch(fail); }
  };
  const onLink = (href: string) => void openPage(href).catch(fail);
  const nodes = (list: ThreadNode[], nested = false) => (
    <ul className={nested ? 'thread-list thread-replies' : 'thread-list'}>
      {list.map(node => (
        <li key={node.ref} className="thread-entry">
          {node.kind === 'post'
            ? <div className="thread-post">
              <PostInThread post={node.post} at={node.publishedAt} pictures={slot => threadImage(node.ref, slot)} onLink={onLink} onInspectImage={onInspectImage} />
              <span className="thread-actions">
                <button type="button" className="btn btn-small" onClick={() => open(node)}>{node.item && onOpenItem ? 'Open' : `Open on ${provider}`}</button>
                {node.item && <span className="hint">In your library{node.item.read ? ' · Seen' : ''}{node.item.saved ? ' · Saved' : ''}</span>}
              </span>
            </div>
            : <p className="thread-gap">{node.kind === 'removed' ? 'Removed from your library' : 'Unavailable'}</p>}
          {node.replies.length > 0 && nodes(node.replies, true)}
        </li>
      ))}
    </ul>
  );
  const confirmBox = confirming && view.cost ? (
    <div className="thread-confirm" role="region" aria-label="Confirm X conversation cost">
      <p className="hint">{view.cost.summary}</p>
      <div className="thread-confirm-actions">
        <button type="button" className="btn btn-small btn-primary" disabled={loading} onClick={() => load(true)}>
          {loading ? 'Loading…' : `Load conversation (up to ${ceiling})`}
        </button>
        <button type="button" className="btn btn-small" disabled={loading} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div>
  ) : null;
  return (
    <section className="detail-why conversation" aria-label="Conversation">
      <h2>Conversation</h2>
      {view.status === 'not_loaded' && <>
        {!confirming && (
          <p className="hint">{view.cost ? view.cost.summary : `Reads the posts before this one, and its replies, from ${provider}. Nothing is added to your library.`}</p>
        )}
        {confirmBox ?? (
          <p><button type="button" className="btn btn-small" disabled={loading} onClick={requestLoad}>{loading ? 'Loading…' : 'Load conversation'}</button></p>
        )}
      </>}
      {view.status === 'loaded' && <>
        {view.ancestors.length > 0 && <>
          <h3>Before this</h3>
          {nodes(view.ancestors)}
        </>}
        {view.quoted && <>
          <h3>Quoted post</h3>
          {nodes([view.quoted])}
        </>}
        <h3>Replies</h3>
        {view.replies.length > 0 && nodes(view.replies)}
        <ul className="thread-notes">{view.notes.map(note => <li key={note}>{note}</li>)}</ul>
        {confirmBox ?? (
          <p className="thread-loaded">
            <span className="hint">Loaded {ago(view.fetchedAt)} ago</span>
            <button type="button" className="btn btn-small" disabled={loading} onClick={requestLoad}>{loading ? 'Loading…' : 'Load again'}</button>
            {canWatch && (view.watch
              ? <button type="button" className="btn btn-small" disabled={loading} onClick={() => watch(false)}>Stop watching</button>
              : <button type="button" className="btn btn-small" disabled={loading} title="Read it again every 15 minutes for two hours" onClick={() => watch(true)}>Watch for 2 hours</button>)}
          </p>
        )}
        {view.watch && <p className="hint" role="status">Watching until {dateText(view.watch.until, { timeStyle: 'short' })}{view.watch.newReplies ? ` · ${view.watch.newReplies} new ${view.watch.newReplies === 1 ? 'reply' : 'replies'} since you loaded it` : ''}</p>}
      </>}
      {view.error && <p className="hint" role="status">{view.error}</p>}
    </section>
  );
}
