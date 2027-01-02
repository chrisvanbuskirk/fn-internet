import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, AudioLines, Bookmark, Check, CheckCheck, Copy, Download, ExternalLink, ListMinus, ListPlus, MessageSquare, Pause, Play, SlidersHorizontal, X } from 'lucide-react';
import { refreshCited, useAgentStatus, useChosenRuntime, useThread } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { ago, plural } from '../lib/format.ts';
import { articleToFetch, linkHost, safeLink } from '../lib/links.ts';
import { leftByNewPick } from '../lib/list-filter.ts';
import { native } from '../lib/native.ts';
import { besideAfter, showsPage, type Beside, type BesideEvent } from '../lib/page-beside.ts';
import { episodePath, usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { useReadAgain } from '../lib/read-again.ts';
import type { Item, SectionFilter } from '../lib/types.ts';
import { Answers, AskField } from './Ask.tsx';
import { ChatSoFar } from './StoredChat.tsx';
import { Avatar, Detail, kindOf, Picture, type ItemTextPatch } from './ItemPane.tsx';
export type { ItemTextPatch } from './ItemPane.tsx';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from './Menu.tsx';
import { PageBeside } from './PagePane.tsx';
import { Face, PostInList, PostNetwork, postFace } from './Post.tsx';

/** What going back from a page returns to, by the kind of item it was opened from. */
const BACK_TO = { article: 'Article', post: 'Post', video: 'Video', podcast: 'Episode' } as const;

function Row({ item, selected, onSelect, onContextMenu }: { item: Item; selected: boolean; onSelect(): void; onContextMenu(event: MouseEvent<HTMLButtonElement>): void }) {
  const kind = kindOf(item);
  const when = item.publishedAt ?? item.fetchedAt;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (selected) ref.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  const saved = item.saved && <Bookmark size={11} fill="currentColor" aria-label="Saved" />;
  const meta = <span className="row-meta"><span className="row-source">{item.sourceName}</span>{kind === 'post' && <PostNetwork connectorId={item.connectorId} />}<time dateTime={when}>{ago(when)}</time>{saved}</span>;
  return (
    <button ref={ref} type="button" className={`row row-${kind}${item.read ? ' is-read' : ''}`} aria-current={selected ? 'true' : undefined} onClick={onSelect} onContextMenu={onContextMenu}>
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
export function Reader({ head, banner, sections: given, pick, onChange, onPatch, empty, foot, onEndReached, ask, list, pane, paneKey, paneBack }: {
  head: ReactNode;
  banner?: ReactNode;
  sections: ReaderSection[];
  /** Counts the times a list was picked again by itself. What's open stays open when the next pick drops it. */
  pick?: number | undefined;
  /** A list that isn't items, such as people, in place of the sections. What it opens shows in `pane`. */
  list?: ReactNode;
  /** What the reading pane shows while no item is open, such as a person's page. It's handed the way to open one of its items there. */
  pane?: ((open: (item: Item) => void) => ReactNode) | undefined;
  /** Whose pane it is. An item opened from one doesn't stay open over the next. */
  paneKey?: string | null | undefined;
  /** What going back from an item returns to, such as the person's name. */
  paneBack?: string | undefined;
  onChange(updated: Item, stay?: boolean): void;
  /** Merges fetched text metadata into the current item without overwriting concurrent read/saved state. */
  onPatch?: ((patch: ItemTextPatch) => void) | undefined;
  empty?: ReactNode;
  foot?: ReactNode;
  onEndReached?: (() => void) | undefined;
  /** Lets someone ask about this whole section. Left out where its text is not shared with the agent. */
  ask?: { section: string; label: string; filter?: SectionFilter | undefined } | undefined;
}) {
  const { announce, fail, loadStatus, loadSources, navigate, openSourceSettings, sources, rememberedItem, rememberItem, openedItem, settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen, openSignal } = useApp();
  const player = usePodcastPlayback();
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
  const [rowMenu, setRowMenu] = useState<{ item: Item; place: MenuPlace; fromList: boolean } | null>(null);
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
  const listed = index >= 0 ? items[index]! : items[Math.min(Math.max(lastIndex.current, 0), items.length - 1)] ?? null;
  const selected = citedOpen ?? listed;
  // Once a person has chosen something or marked it themselves, nothing here marks an item by itself.
  const acted = useRef(false);
  useEffect(() => { setPlace('closed'); setCitedOpen(null); }, [ask?.section]);
  useEffect(() => { setCitedOpen(null); }, [paneKey]);
  // Before the new list is painted, so the pane never shows another item in between.
  const showedPick = useRef<{ pick: number | undefined; selected: Item | null }>({ pick, selected });
  useLayoutEffect(() => {
    const left = leftByNewPick(showedPick.current.selected, { before: showedPick.current.pick, now: pick }, items);
    showedPick.current = { pick, selected: left ?? selected };
    if (!left) return;
    // What's listed now wasn't chosen and isn't showing, so it mustn't count as read by being there.
    acted.current = true;
    // The next one down is the new list's first.
    lastIndex.current = -1;
    setCitedOpen(left);
  });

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

  /** What the library now says about an item, put wherever the item shows. */
  const merge = useCallback((updated: Item, stay = false) => {
    onChange(updated, stay);
    refreshCited(updated);
    setCitedOpen(current => current?.id === updated.id ? updated : current);
  }, [onChange]);
  const patch = useCallback(async (item: Item, changes: Partial<Pick<Item, 'read' | 'saved'>>, stay = false) => {
    merge(await api<Item>(`/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: changes }), stay);
    void loadStatus().catch(() => {});
  }, [loadStatus, merge]);
  // The agent can save or mark any of these. A row stays where it is, so nothing leaves the list while it's being read.
  useReadAgain(() => selected ? [selected, ...items] : items, id => api<Item>(`/items/${encodeURIComponent(id)}`), updated => merge(updated, true));
  // Reading an item in the pane is reading it, and an unread list keeps it while it's open, so it doesn't vanish mid-read.
  const markRead = useCallback((item: Item) => { if (!item.read) void patch(item, { read: true }, true).catch(fail); }, [fail, patch]);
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
    if (updated) merge(updated);
    else void loadSources().catch(() => {});
    void loadStatus().catch(() => {});
  }, [loadSources, loadStatus, merge]);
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
  const markAboveRead = useCallback((target: Item) => {
    const idx = items.findIndex(entry => entry.id === target.id);
    if (idx <= 0) return;
    const above = items.slice(0, idx).filter(entry => !entry.read);
    if (!above.length) return;
    acted.current = true;
    void api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { ids: above.map(entry => entry.id) } })
      .then(({ marked }) => {
        for (const entry of above) {
          const updated = { ...entry, read: true };
          onChange(updated, true);
          refreshCited(updated);
        }
        void loadStatus().catch(() => {});
        announce(marked ? `Marked ${plural(marked, 'item')} above read.` : 'Everything above is already read.');
      })
      .catch(fail);
  }, [announce, fail, items, loadStatus, onChange]);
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
      const position = listed && lastIndex.current >= 0 ? items.indexOf(listed) : -1;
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
      else if (selected && event.key === 'v') openOutside(selected);
      else if (selected && event.key === 'c') {
        const commentsHref = safeLink(selected.commentsUrl);
        if (commentsHref) { event.preventDefault(); void openBeside(selected.id, commentsHref).catch(fail); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [choose, citedOpen, fail, items, listed, modalOpen, moveBeside, open, openBeside, openOutside, placeOpen, selected, toggle]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !onEndReached) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) onEndReached(); }, { rootMargin: '300px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [onEndReached, items.length]);

  const rowMenuEntries = useMemo<(MenuEntry | typeof SEPARATOR)[]>(() => {
    if (!rowMenu) return [];
    const { item, fromList } = rowMenu;
    const kind = kindOf(item);
    const idx = fromList ? items.findIndex(entry => entry.id === item.id) : -1;
    const unreadAbove = idx > 0 ? items.slice(0, idx).filter(entry => !entry.read).length : 0;
    const href = safeLink(item.url);
    const commentsHref = safeLink(item.commentsUrl);
    const source = sources.find(entry => entry.id === item.sourceId);
    const canAskItem = Boolean(runtime && agent.readable.includes(item.connectorId));
    const entries: (MenuEntry | typeof SEPARATOR)[] = [
      { label: item.read ? 'Mark unread' : 'Mark read', icon: <Check size={14} />, onSelect: () => toggle(item, 'read') },
      { label: item.saved ? 'Remove from Saved' : 'Save', icon: <Bookmark size={14} />, onSelect: () => toggle(item, 'saved') },
    ];
    if (unreadAbove > 0) {
      entries.push({
        label: `Mark ${plural(unreadAbove, 'item')} above read`,
        icon: <CheckCheck size={14} />,
        onSelect: () => markAboveRead(item),
      });
    }
    if (kind === 'podcast') {
      const isCurrent = player.track?.item.id === item.id;
      const isQueued = Boolean(player.queue?.items.some(entry => entry.id === item.id));
      entries.push(SEPARATOR, {
        label: isCurrent && player.playing ? 'Pause episode' : isCurrent ? 'Resume episode' : 'Play episode',
        icon: isCurrent && player.playing ? <Pause size={14} /> : <Play size={14} />,
        onSelect: () => {
          if (isCurrent) player.toggle();
          else void player.play(item).catch(fail);
        },
      });
      if (player.queue) {
        entries.push({
          label: isQueued ? 'Remove from Up Next' : 'Add to Up Next',
          icon: isQueued ? <ListMinus size={14} /> : <ListPlus size={14} />,
          onSelect: () => {
            void player.change({ id: item.id, action: isQueued ? 'remove' : 'add' })
              .then(() => announce(isQueued ? 'Removed from Up Next.' : 'Added to Up Next.'))
              .catch(fail);
          },
        });
      }
      entries.push({
        label: 'Download audio',
        icon: <Download size={14} />,
        onSelect: () => {
          void api(`${episodePath(item.id)}/download`, { method: 'POST', body: {} })
            .then(() => announce('Download queued.'))
            .catch(fail);
        },
      });
    }
    if (canAskItem) {
      entries.push(SEPARATOR, {
        label: 'Ask agent about this',
        icon: <MessageSquare size={14} />,
        onSelect: () => {
          choose(item.id);
          requestAnimationFrame(() => askInput.current?.focus());
        },
      });
    }
    if (href || commentsHref) {
      entries.push(SEPARATOR);
      if (href) {
        entries.push({
          label: 'Open beside list',
          icon: <ExternalLink size={14} />,
          onSelect: () => {
            choose(item.id);
            open(item);
          },
        }, {
          label: 'Open in browser',
          icon: <ArrowUpRight size={14} />,
          onSelect: () => openOutside(item),
        });
      }
      if (commentsHref) {
        entries.push({
          label: 'Open comments',
          icon: <MessageSquare size={14} />,
          onSelect: () => {
            choose(item.id);
            void openBeside(item.id, commentsHref).catch(fail);
          },
        });
      }
      if (href) {
        entries.push({
          label: 'Copy link',
          icon: <Copy size={14} />,
          onSelect: () => {
            void navigator.clipboard?.writeText(href).then(() => announce('Link copied.'), () => fail(new Error('Could not copy link.')));
          },
        }, {
          label: 'Copy title & link',
          icon: <Copy size={14} />,
          onSelect: () => {
            const payload = item.title ? `${item.title}\n${href}` : href;
            void navigator.clipboard?.writeText(payload).then(() => announce('Title and link copied.'), () => fail(new Error('Could not copy link.')));
          },
        });
      }
    }
    if (source) {
      entries.push(SEPARATOR, {
        label: `Go to ${source.name}`,
        icon: <ArrowUpRight size={14} />,
        onSelect: () => navigate(`source/${encodeURIComponent(source.id)}`),
      });
      if (source.connectorId !== 'x' && source.connectorId !== 'bluesky' && source.connectorId !== 'mastodon') {
        entries.push({
          label: 'Source settings…',
          icon: <SlidersHorizontal size={14} />,
          onSelect: () => openSourceSettings(source.id),
        });
      }
      if (source.connectorId !== 'x') {
        entries.push({
          label: source.enabled ? `Pause ${source.name}` : `Resume ${source.name}`,
          icon: source.enabled ? <Pause size={14} /> : <Play size={14} />,
          onSelect: () => {
            void api(`/sources/${encodeURIComponent(source.id)}`, { method: 'PATCH', body: { enabled: !source.enabled } })
              .then(() => {
                void loadSources().catch(() => {});
                announce(source.enabled ? `Paused ${source.name}.` : `Resumed ${source.name}.`);
              })
              .catch(fail);
          },
        });
      }
    }
    return entries;
  }, [agent.readable, announce, choose, fail, items, loadSources, markAboveRead, navigate, open, openBeside, openOutside, openSourceSettings, player, rowMenu, runtime, sources, toggle]);

  const detailShowsAsk = Boolean(
    selected
    && !(place === 'answer' && placeOpen)
    && !showsPage(beside, selected.id)
    && agent.readable.includes(selected.connectorId),
  );

  return (
    <div className="reader">
      <section className="list-pane" aria-label="Items">
        <div className="pane-head" data-tauri-drag-region>{head}</div>
        {ask && runtime && <AskField runtime={runtime} choices={runtimes} threadKey={placeKey!} scope={{ kind: 'section', section: ask.section, ...(ask.filter ? { filter: ask.filter } : {}) }} placeholder={`Ask about ${ask.label}…`} className="list-ask" showNotice={!detailShowsAsk} onAsked={() => { setCitedOpen(null); setPlace('answer'); }} onEscape={() => setPlace('closed')} onShow={place === 'answer' && placeOpen ? undefined : () => { setCitedOpen(null); setPlace('answer'); }} />}
        <div className="list-scroll">
          {!citing && banner}
          {!citing && list}
          {shown.map(section => section.items.length > 0 && (
            <div key={section.id} className="list-section">
              {section.title && <h2 className="list-heading">{section.href ? <a href={section.href}>{section.title}</a> : section.title}<span>{section.items.length}</span></h2>}
              {section.items.map(item => (
                <Row
                  key={item.id}
                  item={item}
                  selected={item.id === selected?.id}
                  onSelect={() => choose(item.id)}
                  onContextMenu={event => {
                    event.preventDefault();
                    setRowMenu({ item, place: { x: event.clientX, y: event.clientY }, fromList: true });
                  }}
                />
              ))}
            </div>
          ))}
          {!items.length && !citing && !list && empty}
          {!citing && foot}
          <div ref={sentinel} aria-hidden="true" />
        </div>
      </section>
      {rowMenu && <Menu label="Item actions" place={rowMenu.place} entries={rowMenuEntries} onClose={() => setRowMenu(null)} />}
      <section className="detail-pane" aria-label="Selected item">
        {place === 'answer' && placeOpen ? (
          <>
            <div className="detail-bar" data-tauri-drag-region>
              <p className="detail-bar-title">About {ask?.label}</p>
              <span className="spacer" data-tauri-drag-region />
              {placeThread?.threadId && <a className="text-btn" href={`#agent/${encodeURIComponent(placeThread.threadId)}`}>Open in Agent</a>}
              <button type="button" className="icon-btn" title="Close (Esc)" aria-label="Close" onClick={() => setPlace('closed')}><X size={15} /></button>
            </div>
            <div className="detail-scroll"><div className="detail"><ChatSoFar threadKey={placeKey!} scrollToEnd onOpen={openCited} onChanged={applied} /><Answers threadKey={placeKey!} onOpen={openCited} onChanged={applied} /></div></div>
          </>
        ) : selected && showsPage(beside, selected.id) ? (
          <PageBeside back={BACK_TO[kindOf(selected)]} onClose={() => moveBeside({ type: 'closed' })} />
        ) : selected ? (
          <>
            <Detail
              item={selected}
              onToggle={toggle}
              onUpdate={patch => {
                if (onPatch) {
                  onPatch(patch);
                } else {
                  const current = latest.current.items.find(entry => entry.id === patch.id);
                  if (current) onChange({ ...current, ...patch }, true);
                }
                refreshCited(patch);
                setCitedOpen(current => current?.id === patch.id ? { ...current, ...patch } : current);
              }}
              onOpen={open}
              onOpenOutside={openOutside}
              onOpenItem={openListed}
              onLink={href => void openBeside(selected.id, href).catch(fail)}
              onContextMenu={event => {
                event.preventDefault();
                setRowMenu({ item: selected, place: { x: event.clientX, y: event.clientY }, fromList: false });
              }}
              onAskSelection={runtime && agent.readable.includes(selected.connectorId) ? excerpt => {
                window.dispatchEvent(new CustomEvent('fn:ask-prefill', {
                  detail: { threadKey: `item:${selected.id}`, text: `About “${excerpt}”: ` },
                }));
              } : undefined}
              onAskImage={runtime && agent.readable.includes(selected.connectorId) ? request => {
                window.dispatchEvent(new CustomEvent('fn:ask-prefill', {
                  detail: { threadKey: `item:${selected.id}`, text: request.prompt, attachment: request.attachment },
                }));
              } : undefined}
              onBack={placeOpen ? () => setPlace('answer') : pane && citedOpen ? () => setCitedOpen(null) : undefined}
              backLabel={placeOpen ? undefined : paneBack}
              answers={<><ChatSoFar threadKey={`item:${selected.id}`} onOpen={openCited} onChanged={applied} /><Answers threadKey={`item:${selected.id}`} onOpen={openCited} onChanged={applied} /></>}
            />
            {runtime && (agent.readable.includes(selected.connectorId)
              ? <AskField ref={askInput} key={selected.id} runtime={runtime} choices={runtimes} threadKey={`item:${selected.id}`} scope={{ kind: 'item', itemId: selected.id }} placeholder="Ask about this…" className="ask-bar" showNotice articleHost={articleToFetch(selected) ? linkHost(selected.url) : undefined} />
              : <p className="ask-bar ask-state">This source is not shared with the agent.</p>)}
          </>
        ) : pane ? pane(openCited) : <div className="detail-bar" data-tauri-drag-region />}
      </section>
    </div>
  );
}
