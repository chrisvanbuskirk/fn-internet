import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AudioLines, Bookmark, Play, X } from 'lucide-react';
import { refreshCited, useAgentStatus, useChosenRuntime, useThread } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { ago } from '../lib/format.ts';
import { articleToFetch, linkHost, safeLink } from '../lib/links.ts';
import { native } from '../lib/native.ts';
import { besideAfter, showsPage, type Beside, type BesideEvent } from '../lib/page-beside.ts';
import type { Item, SectionFilter } from '../lib/types.ts';
import { Answers, AskField } from './Ask.tsx';
import { ChatSoFar } from './StoredChat.tsx';
import { Avatar, Detail, kindOf, Picture } from './ItemPane.tsx';
import { PageBeside } from './PagePane.tsx';
import { Face, PostInList, postFace } from './Post.tsx';

/** What going back from a page returns to, by the kind of item it was opened from. */
const BACK_TO = { article: 'Article', post: 'Post', video: 'Video', podcast: 'Episode' } as const;

function Row({ item, selected, onSelect }: { item: Item; selected: boolean; onSelect(): void }) {
  const kind = kindOf(item);
  const when = item.publishedAt ?? item.fetchedAt;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (selected) ref.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  const saved = item.saved && <Bookmark size={11} fill="currentColor" aria-label="Saved" />;
  const meta = <span className="row-meta"><span className="row-source">{item.sourceName}</span><time dateTime={when}>{ago(when)}</time>{saved}</span>;
  return (
    <button ref={ref} type="button" className={`row row-${kind}${item.read ? ' is-read' : ''}`} aria-current={selected ? 'true' : undefined} onClick={onSelect}>
      {!item.read && <span className="row-unread" aria-label="Unread" />}
      {kind === 'post' && (item.post ? <>
        <Face src={postFace(item, item.post)} name={item.post.author?.name ?? item.sourceName} />
        <PostInList item={item} post={item.post} saved={saved} />
      </> : <>
        <Avatar name={item.sourceName} />
        <span className="row-text">{meta}<span className="row-body">{item.summary || item.title}</span></span>
      </>)}
      {kind === 'video' && <>
        <Picture item={item} className="thumb thumb-video" fallback={<Play size={13} fill="currentColor" strokeWidth={0} />} />
        <span className="row-text"><span className="row-title">{item.title}</span>{meta}</span>
      </>}
      {kind === 'podcast' && <>
        <Picture item={item} className="thumb thumb-square" fallback={<AudioLines size={16} />} />
        <span className="row-text"><span className="row-title">{item.title}</span>{meta}</span>
      </>}
      {kind === 'article' && <>
        <span className="row-text"><span className="row-title">{item.title}</span>{item.summary && <span className="row-excerpt">{item.summary}</span>}{meta}</span>
        <Picture item={item} className="thumb thumb-square" />
      </>}
    </button>
  );
}

export interface ReaderSection { id: string; title?: string; href?: string; items: Item[] }

// The item that opens by itself on arrival wasn't chosen, so it counts as read once it's been open this long.
const ARRIVAL_READ_MS = 3_000;

/** The shared reading layout: a list of items beside the selected item. */
export function Reader({ head, banner, sections: given, onChange, empty, foot, onEndReached, ask, list, pane, paneKey, paneBack }: {
  head: ReactNode;
  banner?: ReactNode;
  sections: ReaderSection[];
  /** A list that isn't items, such as people, in place of the sections. What it opens shows in `pane`. */
  list?: ReactNode;
  /** What the reading pane shows while no item is open, such as a person's page. It's handed the way to open one of its items there. */
  pane?: ((open: (item: Item) => void) => ReactNode) | undefined;
  /** Whose pane it is. An item opened from one doesn't stay open over the next. */
  paneKey?: string | null | undefined;
  /** What going back from an item returns to, such as the person's name. */
  paneBack?: string | undefined;
  onChange(updated: Item, stay?: boolean): void;
  empty?: ReactNode;
  foot?: ReactNode;
  onEndReached?: (() => void) | undefined;
  /** Lets someone ask about this whole section. Left out where its text is not shared with the agent. */
  ask?: { section: string; label: string; filter?: SectionFilter | undefined } | undefined;
}) {
  const { announce, fail, loadStatus, loadSources, rememberedItem, rememberItem, openedItem, settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen, openSignal } = useApp();
  const modalOpen = settingsOpen || connectionsOpen || sourceSettingsOpen || onboardingOpen;
  const agent = useAgentStatus();
  const { runtime, ready: runtimes } = useChosenRuntime(agent);
  const placeKey = ask ? `section:${ask.section}` : null;
  const placeThread = useThread(placeKey);
  // An answer about a section takes the reading pane, and the items it cites become the list.
  const [place, setPlace] = useState<'closed' | 'answer' | 'item'>('closed');
  // It opens once there's a chat to show, from this window or one the section already had. New chat leaves none.
  const placeOpen = place !== 'closed' && Boolean(placeThread && (placeThread.threadId || placeThread.exchanges.length));
  const [citedOpen, setCitedOpen] = useState<Item | null>(null);
  const askInput = useRef<HTMLInputElement>(null);
  // What a card removed leaves the list at once, without waiting for the view to load it again.
  const [gone, setGone] = useState<{ items: ReadonlySet<string>; sources: ReadonlySet<string> }>({ items: new Set(), sources: new Set() });
  const sections = useMemo(() => gone.items.size || gone.sources.size ? given.map(section => ({ ...section, items: section.items.filter(item => !gone.items.has(item.id) && (item.saved || !gone.sources.has(item.sourceId))) })) : given, [given, gone]);
  const cited = [...new Map(placeThread?.exchanges.at(-1)?.citations.map(item => [item.id, item])).values()];
  // The list becomes what the answer just cited. An earlier chat, opened to read, leaves the list as it is.
  const citing = placeOpen && cited.length > 0;
  const shown = citing ? [{ id: 'cited', title: 'Cited in the answer', items: cited }] : sections;
  const items = shown.flatMap(section => section.items);
  // Stepping back opens what was open. Arriving any other way has no item, so the first one opens.
  const [selectedId, setSelectedId] = useState<string | null>(() => rememberedItem());
  useEffect(() => {
    if (!openSignal) return;
    const opened = openedItem();
    if (opened) setSelectedId(opened);
  }, [openSignal, openedItem]);
  const lastIndex = useRef(0);
  const index = items.findIndex(item => item.id === selectedId);
  if (index >= 0) lastIndex.current = index;
  // Something is always open, and removing the open item moves to the one that took its place.
  const listed = index >= 0 ? items[index]! : items[Math.min(lastIndex.current, items.length - 1)] ?? null;
  const selected = citedOpen ?? listed;
  useEffect(() => { setPlace('closed'); setCitedOpen(null); }, [ask?.section]);
  useEffect(() => { setCitedOpen(null); }, [paneKey]);

  // A page opened from an item shows in its pane, beside the list. The ref is what the next event acts on.
  const [beside, setBeside] = useState<Beside>(null);
  const besideNow = useRef<Beside>(null);
  const moveBeside = useCallback((event: BesideEvent) => {
    const { state, closePage } = besideAfter(besideNow.current, event);
    besideNow.current = state;
    setBeside(state);
    if (closePage) void native.browserClose().catch(fail);
  }, [fail]);
  // Leaving this view leaves the page too, so nothing is left open that can't be seen.
  useEffect(() => () => { if (besideNow.current) void native.browserClose().catch(() => {}); }, []);

  const patch = useCallback(async (item: Item, changes: Partial<Pick<Item, 'read' | 'saved'>>, stay = false) => {
    const updated = await api<Item>(`/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: changes });
    onChange(updated, stay);
    refreshCited(updated);
    setCitedOpen(current => current?.id === updated.id ? updated : current);
    void loadStatus().catch(() => {});
  }, [loadStatus, onChange]);
  // Reading an item in the pane is reading it, and an unread list keeps it while it's open, so it doesn't vanish mid-read.
  const markRead = useCallback((item: Item) => { if (!item.read) void patch(item, { read: true }, true).catch(fail); }, [fail, patch]);
  // Once a person has chosen something or marked it themselves, nothing here marks an item by itself.
  const acted = useRef(false);
  const choose = useCallback((id: string) => {
    acted.current = true;
    moveBeside({ type: 'chose', itemId: id });
    setCitedOpen(null);
    setSelectedId(id);
    rememberItem(id);
    setPlace(current => current === 'answer' ? 'item' : current);
    const item = items.find(entry => entry.id === id);
    if (item) markRead(item);
  }, [items, markRead, moveBeside, rememberItem]);
  const openCited = useCallback((item: Item) => {
    if (placeOpen || items.some(entry => entry.id === item.id)) choose(item.id);
    else {
      acted.current = true;
      moveBeside({ type: 'chose', itemId: item.id });
      setCitedOpen(item);
      markRead(item);
    }
  }, [choose, items, markRead, moveBeside, placeOpen]);

  // An item clicked somewhere else to get here, such as in a connection's Latest, was chosen, once the list has it.
  const opening = useRef(openedItem());
  useEffect(() => {
    const id = opening.current;
    const item = id === null ? undefined : items.find(entry => entry.id === id);
    if (!item) return;
    opening.current = null;
    acted.current = true;
    rememberItem(item.id);
    markRead(item);
  }, [items, markRead, rememberItem]);

  // The item that opened by itself, once it's been open a while. Refs, because a list that reloads mustn't restart the wait.
  const latest = useRef({ items, markRead });
  latest.current = { items, markRead };
  const listedId = listed?.id ?? null;
  useEffect(() => {
    if (listedId === null || acted.current || opening.current !== null) return;
    const timer = setTimeout(() => {
      const item = latest.current.items.find(entry => entry.id === listedId);
      if (item && !acted.current) latest.current.markRead(item);
    }, ARRIVAL_READ_MS);
    return () => clearTimeout(timer);
  }, [listedId]);
  /** A proposal the person applied. Items update in place, and a source change refreshes the sidebar. */
  const applied = useCallback((updated?: Item, removed?: { itemId?: string; sourceId?: string }) => {
    if (removed) setGone(current => ({ items: removed.itemId ? new Set(current.items).add(removed.itemId) : current.items, sources: removed.sourceId ? new Set(current.sources).add(removed.sourceId) : current.sources }));
    if (updated) {
      onChange(updated);
      refreshCited(updated);
      setCitedOpen(current => current?.id === updated.id ? updated : current);
    } else void loadSources().catch(() => {});
    void loadStatus().catch(() => {});
  }, [loadSources, loadStatus, onChange]);
  const toggle = useCallback((item: Item, field: 'read' | 'saved') => {
    if (field === 'read') acted.current = true;
    void patch(item, { [field]: !item[field] }).then(() => { if (field === 'saved') announce(item.saved ? 'Removed from Saved.' : 'Saved.'); }).catch(fail);
  }, [announce, fail, patch]);
  const openWith = useCallback((item: Item, opener: (href: string) => Promise<void>) => {
    const href = safeLink(item.url);
    if (!href) return;
    // Only once it opened, because a link the app refuses has not been seen.
    void opener(href).then(() => item.read ? undefined : patch(item, { read: true }).then(() => undefined)).catch(fail);
  }, [fail, patch]);
  /** Opens a page beside the list, in the item's pane. The shell decides what may open, so a refusal changes nothing. */
  const openBeside = useCallback((itemId: string, href: string) => native.browserOpen(href).then(() => moveBeside({ type: 'opened', itemId })), [moveBeside]);
  const open = useCallback((item: Item) => openWith(item, href => openBeside(item.id, href)), [openBeside, openWith]);
  const openOutside = useCallback((item: Item) => openWith(item, native.openExternal), [openWith]);
  /** A post from a conversation that's also in the library, opened beside the list as a cited one is. */
  const openListed = useCallback((id: string) => { void api<Item>(`/items/${encodeURIComponent(id)}`).then(openCited).catch(fail); }, [fail, openCited]);
  // A pane's items are in no list here, so one a link opened is read by itself, once.
  const hasPane = Boolean(pane);
  const paneOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!hasPane) return;
    const id = openedItem();
    if (id === null || id === paneOpened.current) return;
    paneOpened.current = id;
    opening.current = null;
    openListed(id);
  }, [hasPane, openListed, openSignal, openedItem]);

  useEffect(() => {
    if (modalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      const position = listed ? items.indexOf(listed) : -1;
      const move = (step: number) => {
        const next = items[position + step];
        if (next) choose(next.id);
        event.preventDefault();
      };
      if (event.key === 'Escape') {
        if (besideNow.current) moveBeside({ type: 'closed' });
        else if (citedOpen) setCitedOpen(null);
        else if (placeOpen) setPlace('closed');
        return;
      }
      if (event.key === 'a' && askInput.current) {
        askInput.current.focus();
        event.preventDefault();
        return;
      }
      if (event.key === 'j' || event.key === 'ArrowDown') move(1);
      else if (event.key === 'k' || event.key === 'ArrowUp') move(-1);
      else if (selected && event.key === 'm') toggle(selected, 'read');
      else if (selected && event.key === 's') toggle(selected, 'saved');
      else if (selected && event.key === 'o') open(selected);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [choose, citedOpen, items, listed, modalOpen, moveBeside, open, placeOpen, selected, toggle]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !onEndReached) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) onEndReached(); }, { rootMargin: '300px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [onEndReached, items.length]);

  return (
    <div className="reader">
      <section className="list-pane" aria-label="Items">
        <div className="pane-head" data-tauri-drag-region>{head}</div>
        {ask && runtime && <AskField runtime={runtime} choices={runtimes} threadKey={placeKey!} scope={{ kind: 'section', section: ask.section, ...(ask.filter ? { filter: ask.filter } : {}) }} placeholder={`Ask about ${ask.label}…`} className="list-ask" onAsked={() => { setCitedOpen(null); setPlace('answer'); }} onEscape={() => setPlace('closed')} onShow={place === 'answer' && placeOpen ? undefined : () => { setCitedOpen(null); setPlace('answer'); }} />}
        <div className="list-scroll">
          {!citing && banner}
          {!citing && list}
          {shown.map(section => section.items.length > 0 && (
            <div key={section.id} className="list-section">
              {section.title && <h2 className="list-heading">{section.href ? <a href={section.href}>{section.title}</a> : section.title}<span>{section.items.length}</span></h2>}
              {section.items.map(item => <Row key={item.id} item={item} selected={item.id === selected?.id} onSelect={() => choose(item.id)} />)}
            </div>
          ))}
          {!items.length && !citing && !list && empty}
          {!citing && foot}
          <div ref={sentinel} aria-hidden="true" />
        </div>
      </section>
      <section className="detail-pane" aria-label="Selected item">
        {place === 'answer' && placeOpen ? (
          <>
            <div className="detail-bar" data-tauri-drag-region>
              <p className="detail-bar-title">About {ask?.label}</p>
              <span className="spacer" data-tauri-drag-region />
              {placeThread?.threadId && <a className="text-btn" href={`#agent/${encodeURIComponent(placeThread.threadId)}`}>Open in Agent</a>}
              <button type="button" className="icon-btn" title="Close (Esc)" aria-label="Close" onClick={() => setPlace('closed')}><X size={15} /></button>
            </div>
            <div className="detail-scroll"><div className="detail"><ChatSoFar threadKey={placeKey!} onOpen={openCited} onChanged={applied} /><Answers threadKey={placeKey!} onOpen={openCited} onChanged={applied} /></div></div>
          </>
        ) : selected && showsPage(beside, selected.id) ? (
          <PageBeside back={BACK_TO[kindOf(selected)]} onClose={() => moveBeside({ type: 'closed' })} />
        ) : selected ? (
          <>
            <Detail item={selected} onToggle={toggle} onOpen={open} onOpenOutside={openOutside} onOpenItem={openListed} onLink={href => void openBeside(selected.id, href).catch(fail)} onBack={placeOpen ? () => setPlace('answer') : pane && citedOpen ? () => setCitedOpen(null) : undefined} backLabel={placeOpen ? undefined : paneBack} answers={<><ChatSoFar threadKey={`item:${selected.id}`} onOpen={openCited} onChanged={applied} /><Answers threadKey={`item:${selected.id}`} onOpen={openCited} onChanged={applied} /></>} />
            {runtime && (agent.readable.includes(selected.connectorId)
              ? <AskField ref={askInput} key={selected.id} runtime={runtime} choices={runtimes} threadKey={`item:${selected.id}`} scope={{ kind: 'item', itemId: selected.id }} placeholder="Ask about this…" className="ask-bar" showNotice articleHost={articleToFetch(selected) ? linkHost(selected.url) : undefined} />
              : <p className="ask-bar ask-state">This source is not shared with the agent.</p>)}
          </>
        ) : pane ? pane(openCited) : <div className="detail-bar" data-tauri-drag-region />}
      </section>
    </div>
  );
}
