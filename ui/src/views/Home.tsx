import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCcw, SlidersHorizontal, Undo2, X } from 'lucide-react';
import { agentStatusChecked, askAgain, FILL_MY_LIBRARY, refreshCited, setComposerDraft, useAgentStatus, useChosenRuntime, useThread } from '../lib/agent.ts';
import { api, itemImage } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { useApp, useTask } from '../lib/context.ts';
import { ago } from '../lib/format.ts';
import { articleToFetch, linkHost, safeLink } from '../lib/links.ts';
import { HOME_ASK_EVENT, moreWait, picturesIn, readFrameMessage, takeAskOnHome, type MoreState } from '../lib/home-frame.ts';
import { clockOf, useHomeSwitch } from '../lib/home-schedule.ts';
import { native } from '../lib/native.ts';
import { useReadAgain } from '../lib/read-again.ts';
import { onThemeChange, storedTheme } from '../lib/theme.ts';
import type { HomeMore, HomeSchedule as Schedule, HomeVersion, HomeView, Item, ServerInfo } from '../lib/types.ts';
import { Answers, AskField, Working } from '../components/Ask.tsx';
import { ChatSoFar } from '../components/StoredChat.tsx';
import { Detail } from '../components/ItemPane.tsx';
import { Empty } from '../components/ui.tsx';

const MAX_PICTURES = 40;
// What one batch of a page that keeps going can show, which is MORE_BATCH in the core.
const MORE_PICTURES = 20;
const PICTURES_AT_ONCE = 4;
// The shell replaces the window if these stop, because everything in here is stuck once a page freezes it.
const BEAT_MS = 2_000;
// Each request is a chat of its own. Once a chat has read strangers' words it stays marked, and an edit needs no history,
// because the page itself holds the state.
const newChat = () => `home:${crypto.randomUUID()}`;
const AUTHORS: Record<string, string> = { starter: 'Theme', person: 'Written by hand', agent: 'Written by the agent' };

/** One draw of a page that keeps going: what it's added, for which draw, and the pictures of the batch on its way. */
type MoreRun = MoreState & { turn: number; items: { id: string; read: boolean; saved: boolean }[]; pictures: string[]; timer?: number };

const effectiveTheme = (): 'light' | 'dark' => {
  const chosen = storedTheme();
  if (chosen !== 'system') return chosen;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

/**
 * The page the agent writes, drawn in the locked frame. The window decides nothing about it: it hands the frame what the
 * core returned, and takes only five messages back, for items on this page. See docs/desktop.html#homes-frame.
 */
export function Home() {
  const { epoch, fail, announce, homeFrame, loadStatus, navigate, openConnections, openOnboarding, openSettings, settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen } = useApp();
  const modalOpen = settingsOpen || connectionsOpen || sourceSettingsOpen || onboardingOpen;
  const [view, setView] = useState<HomeView | null>(null);
  const [versions, setVersions] = useState<HomeVersion[]>([]);
  const [open, setOpen] = useState<Item | null>(null);
  // A count, because the frame comes and goes with a page that can't be shown, and each new one has to be drawn in.
  const [frameLoads, setFrameLoads] = useState(0);
  const [tryAgain, setTryAgain] = useState(false);
  const [busy, run] = useTask();
  const frame = useRef<HTMLIFrameElement>(null);
  const drawn = useRef('');
  // Each draw is numbered, so what the frame says about an older one, and more for it, is dropped.
  const turnRef = useRef(0);
  const moreRef = useRef<MoreRun | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const openRef = useRef(open);
  openRef.current = open;
  const agent = useAgentStatus();
  const { runtime, ready: runtimes } = useChosenRuntime(agent);
  const hasReadyAgent = runtimes.length > 0;
  // The empty state's buttons wait for the agent's status, so the main one never changes under a click.
  const agentChecked = agentStatusChecked(agent);
  const [nextChat, setNextChat] = useState(newChat);
  const [shownChat, setShownChat] = useState<string | null>(null);
  const thread = useThread(shownChat);
  const asking = Boolean(thread?.exchanges.some(exchange => exchange.running));
  const continuing = Boolean(thread?.exchanges.some(exchange => exchange.continuations?.some(entry => !entry.complete)));
  const threadTainted = Boolean(thread?.exchanges.some(exchange => exchange.readUntrusted || Boolean(exchange.continuations?.length) || (exchange.error && exchange.tool)));
  const cardWaiting = Boolean(thread?.exchanges.some(exchange => exchange.proposals.some(proposal => proposal.state === 'open' || proposal.state === 'working')));
  const wasAsking = useRef(false);
  // Stay in the same Home design thread across iterative layout tweaks, rotating to a clean chat only if this chat read strangers' words.
  useEffect(() => {
    if (!asking && shownChat && nextChat === shownChat && threadTainted) {
      setNextChat(newChat());
    }
  }, [asking, nextChat, shownChat, threadTainted]);
  const askField = useRef<HTMLInputElement>(null);
  // Remix in Settings comes here to ask for changes, so the field is ready for them (both on mount and when already on Home).
  useEffect(() => { if (runtime && takeAskOnHome()) askField.current?.focus(); }, [runtime]);
  useEffect(() => {
    const onAsk = () => {
      if (runtime && takeAskOnHome()) requestAnimationFrame(() => askField.current?.focus());
    };
    window.addEventListener(HOME_ASK_EVENT, onAsk);
    return () => window.removeEventListener(HOME_ASK_EVENT, onAsk);
  }, [runtime]);

  const post = useCallback((message: Record<string, unknown>) => { frame.current?.contentWindow?.postMessage(message, '*'); }, []);
  const load = useCallback(async () => {
    const [next, list] = await Promise.all([api<HomeView>('/home'), api<{ items: HomeVersion[] }>('/home/versions')]);
    setView(next);
    setVersions(list.items);
  }, []);
  useEffect(() => { void load().catch(fail); }, [epoch, fail, load]);
  // The old page stays up until the turn ends, and then the new one takes its place.
  useEffect(() => {
    if (wasAsking.current && !asking) void load().catch(fail);
    wasAsking.current = asking;
  }, [asking, fail, load]);
  // The core says when another design may show, and the window loads Home again then. Only what the person is doing can
  // hold it, never anything the frame sends, so a page can't keep itself showing.
  const reload = useCallback(() => { void load().catch(fail); }, [fail, load]);
  const scheduled = useMemo(() => view && { design: view.design.id, changesAt: view.changesAt }, [view]);
  const ask = useMemo(() => ({ schedule: () => api<Schedule>('/home/schedule'), refresh: async () => (await api<ServerInfo>('/server')).schedule }), []);
  useHomeSwitch(scheduled, { itemOpen: open !== null, answering: asking || continuing, cardWaiting, changing: busy }, reload, ask);
  const change = useCallback((path: string, body: Record<string, unknown> = {}) => run(async () => {
    setOpen(null);
    setTryAgain(false);
    setView(await api<HomeView>(path, { method: 'POST', body }));
    setVersions((await api<{ items: HomeVersion[] }>('/home/versions')).items);
  }), [run]);

  const blocked = !view || view.problem !== null || (view.unfinished && !tryAgain) || (view.items.length === 0 && !(view.notes?.length));
  const pictures = useMemo(() => view ? [...picturesIn(view.tree)].slice(0, MAX_PICTURES) : [], [view]);
  const picturesRef = useRef(pictures);
  picturesRef.current = pictures;

  const showing = view && !blocked && frameLoads > 0 ? view.version : null;
  useEffect(() => {
    if (showing === null) return;
    void native.homeBeat(showing).catch(() => {});
    const timer = setInterval(() => { void native.homeBeat(showing).catch(() => {}); }, BEAT_MS);
    return () => {
      clearInterval(timer);
      void native.homeBeat(null).catch(() => {});
    };
  }, [showing]);

  // A mark or a new age on the page doesn't need a redraw, which would lose the reader's place. Different items do.
  useEffect(() => {
    if (!view || blocked || !frameLoads) return;
    // Include note widget content signature so editing a note or running a note automation redraws the frame.
    const noteSig = view.notes?.length ? JSON.stringify(view.tree) : '';
    const key = JSON.stringify([view.version, view.date, view.css, view.items.map(item => item.id), view.notes ?? [], noteSig]);
    if (drawn.current === key) return;
    drawn.current = key;
    const turn = turnRef.current += 1;
    if (moreRef.current?.timer !== undefined) clearTimeout(moreRef.current.timer);
    moreRef.current = view.more ? { next: 0, last: false, inFlight: false, batches: 0, at: 0, turn, items: [], pictures: [] } : null;
    void (async () => {
      // First, so a page that freezes the window is on record before it can.
      await api('/home/render-report', { method: 'POST', body: { version: view.version, state: 'started' } });
      if (turnRef.current === turn) post({ type: 'show', tree: view.tree, css: view.css, theme: effectiveTheme(), turn });
    })().catch(fail);
  }, [blocked, fail, frameLoads, post, view]);
  useEffect(() => () => { if (moreRef.current?.timer !== undefined) clearTimeout(moreRef.current.timer); }, []);

  const sendPictures = useCallback(async (items: readonly string[]) => {
    const queue = [...items];
    const worker = async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        const bytes = await fetch(itemImage(item), { credentials: 'omit' }).then(response => response.ok ? response.blob() : null).catch(() => null);
        post({ type: 'picture', item, bytes });
      }
    };
    await Promise.all(Array.from({ length: PICTURES_AT_ONCE }, worker));
  }, [post]);

  /** What the library now says about an item, put on the page, in what it can show next, and in the pane. */
  const merge = useCallback((updated: Item) => {
    const { id } = updated;
    post({ type: 'mark', item: id, read: updated.read, saved: updated.saved });
    setView(current => current && { ...current, items: current.items.map(item => item.id === id ? { id, read: updated.read, saved: updated.saved } : item) });
    const more = moreRef.current;
    if (more) more.items = more.items.map(item => item.id === id ? { id, read: updated.read, saved: updated.saved } : item);
    setOpen(current => current?.id === id ? updated : current);
    refreshCited(updated);
  }, [post]);
  const patch = useCallback(async (id: string, change: { read?: boolean; saved?: boolean }): Promise<Item> => {
    const updated = await api<Item>(`/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: change });
    merge(updated);
    void loadStatus().catch(() => {});
    return updated;
  }, [loadStatus, merge]);
  // The agent can save or mark any of these.
  useReadAgain(
    () => [
      ...(open ? [open] : []),
      ...(view?.items ?? []).map(item => ({ ...item, summaryOnly: true })),
      ...(moreRef.current?.items ?? []).map(item => ({ ...item, summaryOnly: true })),
    ],
    id => api<Item>(`/items/${encodeURIComponent(id)}`),
    merge,
  );
  const toggle = useCallback((item: Item, field: 'read' | 'saved') => {
    void patch(item.id, { [field]: !item[field] }).then(() => { if (field === 'saved') announce(item.saved ? 'Removed from Saved.' : 'Saved.'); }).catch(fail);
  }, [announce, fail, patch]);
  const openWith = useCallback((item: Item, opener: (href: string) => Promise<void>) => {
    const href = safeLink(item.url);
    if (!href) return;
    void opener(href).then(() => item.read ? undefined : patch(item.id, { read: true }).then(() => undefined)).catch(fail);
  }, [fail, patch]);

  const itemAskField = useRef<HTMLInputElement>(null);
  const openSeqRef = useRef(0);
  const pendingAskFocus = useRef<string | null>(null);
  const openItem = useCallback(async (id: string, focusAsk = false) => {
    const seq = ++openSeqRef.current;
    pendingAskFocus.current = focusAsk ? id : null;
    const item = await api<Item>(`/items/${encodeURIComponent(id)}`);
    if (openSeqRef.current !== seq) return;
    setOpen(item);
    // Opening one in the pane is reading it, as it is in a list.
    if (!item.read) void patch(id, { read: true }).catch(() => {});
  }, [patch]);
  useEffect(() => {
    if (!open || pendingAskFocus.current !== open.id) return;
    pendingAskFocus.current = null;
    window.focus();
    itemAskField.current?.focus();
  }, [open]);

  const onKey = useCallback((key: string, command: boolean) => {
    if (command) { window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true })); return; }
    if (modalOpen) return;
    const item = openRef.current;
    if (key === 'Escape') { setOpen(null); }
    else if (item && key === 'm') toggle(item, 'read');
    else if (item && key === 's') toggle(item, 'saved');
    else if (item && key === 'o') openWith(item, openPage);
  }, [modalOpen, openWith, toggle]);

  /** The next batch for a page that keeps going. The core says what, from what's kept for the day, and the frame adds it. */
  const loadMore = useCallback(async (state: MoreRun) => {
    const shown = viewRef.current;
    state.timer = undefined;
    if (!shown || moreRef.current !== state) return;
    state.inFlight = true;
    try {
      const batch = await api<HomeMore>(`/home/more?version=${shown.version}&date=${encodeURIComponent(shown.date)}&after=${state.next}`);
      if (moreRef.current !== state) return;
      if (batch.stale) {
        // Another design, version, or day is in force now, so this one starts again from the top.
        moreRef.current = null;
        drawn.current = '';
        await load();
        return;
      }
      // First, so a batch that freezes the window is on record before it can, as a page's first draw is.
      await api('/home/render-report', { method: 'POST', body: { version: shown.version, state: 'started' } });
      if (moreRef.current !== state) return;
      Object.assign(state, { next: batch.next, last: batch.last, batches: state.batches + 1, at: Date.now() });
      state.items.push(...batch.items);
      state.pictures = [...picturesIn(batch.tree)].slice(0, MORE_PICTURES);
      post({ type: 'append', tree: batch.tree, turn: state.turn, last: batch.last });
    } catch (error) {
      state.inFlight = false;
      state.at = Date.now();
      throw error;
    }
  }, [load, post]);

  // The frame is hostile, so only what readFrameMessage lets through, and only from it.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const action = readFrameMessage(
        event.data,
        [...(viewRef.current?.items ?? []), ...(moreRef.current?.items ?? [])],
        viewRef.current?.notes ?? [],
      );
      if (action?.kind === 'open') void openItem(action.id).catch(fail);
      else if (action?.kind === 'ask') void openItem(action.id, true).catch(fail);
      else if (action?.kind === 'save') void patch(action.id, { saved: true }).then(() => announce('Saved.')).catch(fail);
      else if (action?.kind === 'read') void patch(action.id, { read: true }).then(() => announce('Marked seen.')).catch(fail);
      else if (action?.kind === 'open_note') navigate(`agent/note/${encodeURIComponent(action.id)}`);
      else if (action?.kind === 'key') onKey(action.key, action.command);
      else if (action?.kind === 'more') {
        const state = moreRef.current;
        if (!state || action.turn !== state.turn || state.timer !== undefined) return;
        const wait = moreWait(state, Date.now());
        if (wait !== null) state.timer = window.setTimeout(() => void loadMore(state).catch(fail), wait);
      } else if (action?.kind === 'rendered') {
        if (action.turn !== turnRef.current) return;
        const version = viewRef.current?.version ?? 0;
        if (action.refused) {
          moreRef.current = null;
          void api('/home/render-report', { method: 'POST', body: { version, state: 'refused', reason: action.refused } }).then(load).catch(fail);
        } else {
          void api('/home/render-report', { method: 'POST', body: { version, state: 'finished' } }).catch(fail);
          const state = moreRef.current;
          if (!action.added) void sendPictures(picturesRef.current);
          else if (state) {
            state.inFlight = false;
            void sendPictures(state.pictures);
          }
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [announce, fail, load, loadMore, navigate, onKey, openItem, patch, sendPictures]);

  // While the keyboard is in the window and not the frame.
  useEffect(() => {
    if (modalOpen) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)) return;
      if (['Escape', 'm', 's', 'o'].includes(event.key)) onKey(event.key, false);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [modalOpen, onKey]);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const follow = () => post({ type: 'theme', theme: effectiveTheme() });
    media.addEventListener('change', follow);
    const stopTheme = onThemeChange(follow);
    return () => { media.removeEventListener('change', follow); stopTheme(); };
  }, [post]);

  useEffect(() => { if (homeFrame && !homeFrame.available) navigate('today', { replace: true }); }, [homeFrame, navigate]);

  if (!view || !homeFrame?.available) return <div className="home" />;
  const starter = view.starters.find(entry => entry.name === view.label && view.author === 'starter');
  const written = versions.filter(entry => entry.author !== 'starter');
  return (
    <div className="home">
      <div className="home-line" data-tauri-drag-region>
        <strong title={`${AUTHORS[view.author] ?? view.author}${view.changedAt ? `, changed ${ago(view.changedAt)} ago` : ''}`}>Home</strong>
        {view.designs.length > 1 && (
          <select aria-label="Design" value={view.design.id} disabled={busy} title="Show another design until the schedule's next time" onChange={event => void change('/home/choose', { design: event.target.value })}>
            {view.designs.map(design => <option key={design.id} value={design.id}>{design.name}</option>)}
          </select>
        )}
        {view.next && view.changesAt && <span>Until {clockOf(view.changesAt)}, then {view.next.name}</span>}
        <span className="home-by" title={view.changedAt ?? undefined}>{AUTHORS[view.author] ?? view.author}</span>
        {view.changedAt && <span className="home-by">Changed {ago(view.changedAt)} ago</span>}
        {view.afterReading && <span className="home-marked">Changed after reading</span>}
        <span className="spacer" data-tauri-drag-region />
        {!view.chosen && <button type="button" className="btn btn-small" disabled={busy} title="The app opens to Home once you've chosen a page." onClick={() => void change('/home/use', { starter: starter?.id ?? view.starters[0]!.id })}>Open the app here</button>}
        <select aria-label="Theme" value={starter?.id ?? ''} disabled={busy} onChange={event => { if (event.target.value) void change('/home/use', { starter: event.target.value }); }}>
          {!starter && <option value="">{view.label}</option>}
          {view.starters.map(entry => <option key={entry.id} value={entry.id} title={entry.description}>{entry.name}</option>)}
        </select>
        {/* Pages you or the agent wrote, which no theme has. With none, the theme menu is the whole choice. */}
        {written.length > 0 && (
          <select aria-label="Pages you or the agent wrote" title="Pages you or the agent wrote" value={written.some(entry => entry.current) ? view.version : ''} disabled={busy} onChange={event => { if (event.target.value) void change('/home/use', { version: Number(event.target.value) }); }}>
            {!written.some(entry => entry.current) && <option value="">Written pages</option>}
            {written.map(entry => <option key={entry.id} value={entry.id}>{entry.name}, {ago(entry.createdAt)}</option>)}
          </select>
        )}
        <button type="button" className="icon-btn" disabled={busy} title="Pick today's items again, for Home and Today" aria-label="Refill" onClick={() => void change('/home/refill')}><RefreshCcw size={15} /></button>
        <button type="button" className="icon-btn" disabled={busy || !view.canUndo} title={view.designs.length > 1 ? `Undo the last change to ${view.design.name}` : 'Undo'} aria-label="Undo" onClick={() => void change('/home/undo')}><Undo2 size={15} /></button>
        <button type="button" className="btn btn-small" title="Home themes and schedule" onClick={() => openSettings('home')}><SlidersHorizontal size={13} />Settings</button>
      </div>
      <div className="home-body">
        {asking && <Working tool={thread?.exchanges.at(-1)?.tool ?? null} className="home-working" size={40} />}
        {view.problem ? (
          <Empty title="Home isn't being shown" detail={view.problem}>
            <div className="actions">
              {view.canUndo && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void change('/home/undo')}>Undo</button>}
              <button type="button" className="btn" onClick={() => navigate('today')}>Go to Today</button>
            </div>
          </Empty>
        ) : view.unfinished && !tryAgain ? (
          <Empty title="This page didn't finish drawing" detail="It may have frozen the window last time, so it hasn't been opened. Try it again, or go back a version.">
            <div className="actions">
              <button type="button" className="btn btn-primary" onClick={() => { drawn.current = ''; setTryAgain(true); }}>Try again</button>
              {view.canUndo && <button type="button" className="btn" disabled={busy} onClick={() => void change('/home/undo')}>Undo</button>}
              <button type="button" className="btn" onClick={() => navigate('today')}>Go to Today</button>
            </div>
          </Empty>
        ) : view.items.length === 0 && !(view.notes?.length) ? (
          <Empty title="Nothing here yet" detail={hasReadyAgent ? 'Add websites, shows, channels, or people, and they will appear on this page. Or tell the agent what you like.' : 'Add websites, shows, channels, or people, and they will appear on this page.'}><div className="empty-actions">{!agentChecked ? null : hasReadyAgent ? <><button type="button" className="btn btn-primary" onClick={() => { setComposerDraft(FILL_MY_LIBRARY); navigate('agent'); }}>Fill my library</button><button type="button" className="btn" onClick={() => openConnections()}>Add content</button><button type="button" className="btn" onClick={openOnboarding}>Setup guide</button></> : <><button type="button" className="btn btn-primary" onClick={openOnboarding}>Setup guide</button><button type="button" className="btn" onClick={() => openConnections()}>Add content</button></>}</div></Empty>
        ) : (
          <iframe key={view.design.id} ref={frame} className={`home-frame${cardWaiting ? ' is-waiting' : ''}`} title="Home page" sandbox="allow-scripts" src={homeFrame.address} onLoad={() => { drawn.current = ''; setFrameLoads(count => count + 1); }} />
        )}
        {open && (
          <section className="detail-pane home-pane" aria-label="Selected item">
            <Detail
              item={open}
              onToggle={toggle}
              onUpdate={patch => setOpen(current => current?.id === patch.id ? { ...current, ...patch } : current)}
              onOpen={item => openWith(item, openPage)}
              onOpenOutside={item => openWith(item, native.openExternal)}
              onOpenItem={id => void openItem(id).catch(fail)}
              onAskSelection={runtime && agent.readable.includes(open.connectorId) ? excerpt => {
                window.dispatchEvent(new CustomEvent('fn:ask-prefill', {
                  detail: { threadKey: `item:${open.id}`, text: `About “${excerpt}”: ` },
                }));
              } : undefined}
              onAskImage={runtime && agent.readable.includes(open.connectorId) ? request => {
                window.dispatchEvent(new CustomEvent('fn:ask-prefill', {
                  detail: { threadKey: `item:${open.id}`, text: request.prompt, attachment: request.attachment },
                }));
              } : undefined}
              onClose={() => setOpen(null)}
              answers={<><ChatSoFar threadKey={`item:${open.id}`} onOpen={item => setOpen(item)} onChanged={updated => { if (updated) setOpen(current => current?.id === updated.id ? updated : current); }} /><Answers threadKey={`item:${open.id}`} onOpen={item => setOpen(item)} onChanged={updated => { if (updated) setOpen(current => current?.id === updated.id ? updated : current); }} /></>}
            />
            {runtime && (agent.readable.includes(open.connectorId)
              ? <AskField ref={itemAskField} key={open.id} runtime={runtime} choices={runtimes} threadKey={`item:${open.id}`} scope={{ kind: 'item', itemId: open.id }} placeholder="Ask about this…" className="ask-bar" showNotice articleHost={articleToFetch(open) ? linkHost(open.url) : undefined} />
              : <p className="ask-bar ask-state">This source is not shared with the agent.</p>)}
          </section>
        )}
      </div>
      {runtime && (
        <div className="home-ask">
          {shownChat && (
            <div className="home-answers">
              <Answers
                threadKey={shownChat}
                onOpen={item => setOpen(item)}
                onChanged={() => void load().catch(fail)}
                onAgain={nextChat !== shownChat || threadTainted ? exchangeId => {
                  const dest = nextChat !== shownChat ? nextChat : newChat();
                  void askAgain(shownChat, exchangeId, dest, () => {
                    setNextChat(dest);
                    setShownChat(dest);
                  }).catch(fail);
                } : undefined}
              />
              {!asking && !continuing && (
                <div className="home-answers-bar">
                  {nextChat !== shownChat
                    ? <>
                      <span className="hint">Next prompt starts a clean chat</span>
                      {!threadTainted && <button type="button" className="text-btn" onClick={() => setNextChat(shownChat)}>Continue this chat</button>}
                    </>
                    : <button type="button" className="text-btn" onClick={() => setNextChat(newChat())}>New chat</button>}
                  <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={() => { setShownChat(null); setNextChat(newChat()); }}><X size={14} /></button>
                </div>
              )}
            </div>
          )}
          <AskField ref={askField} runtime={runtime} choices={runtimes} threadKey={nextChat} scope={{ kind: 'home' }} placeholder="Ask for any change to this page…" className="ask-bar" showNotice onAsked={() => { setShownChat(nextChat); }} />
        </div>
      )}
    </div>
  );
}
