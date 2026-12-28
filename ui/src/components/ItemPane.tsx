import { PodcastPlayer } from './PodcastPlayer.tsx';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, AudioLines, Bookmark, Check, Copy, Download, FileText, Link2, MessageSquare, Play, X } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { api, itemImage } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { useApp } from '../lib/context.ts';
import { dateText, monogram, readingTime, tone } from '../lib/format.ts';
import { safeLink, youtubeUrlAt } from '../lib/links.ts';
import { parseYoutubeChapters } from '../../../src/core/youtube-chapters.ts';
import type { EditionItem, Item, ItemFetchTextResult, ItemReferences, ItemText } from '../lib/types.ts';
import { PostInDetail, PostNetwork } from './Post.tsx';
import { Conversation } from './Conversation.tsx';
import { SelectionBar } from './SelectionBar.tsx';
import { ImageViewer } from './ImageViewer.tsx';
import type { ImageAskRequest, LightboxImage } from '../lib/image-viewer.ts';
import { ArticleListenControl } from './ReadAloudControl.tsx';

export type Kind = 'article' | 'video' | 'podcast' | 'post';

export function kindOf(item: Item): Kind {
  if (item.connectorId === 'podcast') return 'podcast';
  if (item.kind === 'video') return 'video';
  if (['x', 'bluesky', 'mastodon'].includes(item.connectorId)) return 'post';
  return 'article';
}

const OPEN_LABEL: Record<Kind, string> = { article: 'Open article', video: 'Watch', podcast: 'Episode page', post: 'Open post' };

export function Picture({ item, className, fallback }: { item: Item; className: string; fallback?: ReactNode }) {
  const [broken, setBroken] = useState(false);
  if (item.imageUrl && !broken) {
    return <div className={className}><img src={itemImage(item.id)} alt="" loading="lazy" decoding="async" crossOrigin="anonymous" referrerPolicy="no-referrer" onError={() => setBroken(true)} />{fallback && <span className="thumb-badge">{fallback}</span>}</div>;
  }
  return fallback ? <div className={`${className} is-empty`}>{fallback}</div> : null;
}

export function Avatar({ name }: { name: string }) {
  return <span className={`avatar tone-${tone(name)}`} aria-hidden="true">{monogram(name)}</span>;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/** Where whole text came from, in the words the pane says it with. */
const TEXT_FROM: Record<ItemText['origin'], string> = {
  feed: 'from this site\u2019s feed',
  site: 'from the site, with your sign-in',
  saved: 'from the article page',
  private_feed: 'from your subscriber feed',
  mail: 'from your newsletter',
};

/**
 * What the pane says under the text: whether it's the whole article, and where it came from. The core decides whether
 * it's whole. A feed often carries only an excerpt, so text that isn't surely whole is called what it is.
 */
function textNote({ whole, truncated, origin }: ItemText): string {
  const from = TEXT_FROM[origin];
  if (whole) return `The whole article, ${from}, kept in your library.`;
  if (truncated) return `The first part of the article, ${from}, kept in your library. It had more than the library keeps, so open the article for the rest.`;
  return `${from[0]!.toUpperCase()}${from.slice(1)}, kept in your library. It may be only part of the article, so open the article to read all of it.`;
}

/**
 * What the item says: the text the library holds beside it, read for this one item, and otherwise its summary. The
 * text is strangers' words, so each paragraph is a text node and nothing in it is ever markup. The summary shows until
 * the text arrives, and stays if it doesn't.
 */
function Words({ item, whole, summary, onLink }: { item: Item; whole: ItemText | null; summary: string | undefined; onLink?: ((href: string) => void) | undefined }) {
  const { fail } = useApp();
  const { id } = item;
  const textForChapters = whole && whole.itemId === id ? whole.text : summary ?? '';
  const chapters = item.kind === 'video' ? parseYoutubeChapters(textForChapters) : [];
  const openChapter = (seconds: number) => {
    const ytUrl = youtubeUrlAt(item.url, seconds);
    if (!ytUrl) return;
    if (onLink) onLink(ytUrl);
    else void openPage(ytUrl).catch(fail);
  };
  const chapterSection = chapters.length > 0 && youtubeUrlAt(item.url, 0) ? (
    <section className="detail-chapters" aria-label="Video chapters">
      <h2>Chapters</h2>
      <div className="detail-chapter-list">
        {chapters.map(chapter => (
          <button key={`${chapter.seconds}-${chapter.title}`} type="button" className="detail-chapter-btn" onClick={() => openChapter(chapter.seconds)}>
            <span className="detail-chapter-time">{chapter.label}</span>
            <span className="detail-chapter-title">{chapter.title}</span>
          </button>
        ))}
      </div>
    </section>
  ) : null;
  if (!whole || whole.itemId !== id) {
    return (
      <>
        {chapterSection}
        {summary ? <p className="detail-text">{summary}</p> : null}
      </>
    );
  }
  return (
    <div className="detail-whole">
      {chapterSection}
      {whole.text.split('\n').map((paragraph, index) => <p key={index} className="detail-text">{paragraph}</p>)}
      <p className="detail-from">{textNote(whole)}</p>
    </div>
  );
}

function References({ itemId }: { itemId: string }) {
  const { epoch } = useApp();
  const [refs, setRefs] = useState<ItemReferences | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick(n => n + 1);
    window.addEventListener('fn:notes-changed', bump);
    window.addEventListener('fn:agent-turn-done', bump);
    return () => {
      window.removeEventListener('fn:notes-changed', bump);
      window.removeEventListener('fn:agent-turn-done', bump);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setRefs(null);
    void agentApi<ItemReferences>(`/items/${encodeURIComponent(itemId)}/references`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRefs(data); })
      .catch(() => {});
    return () => controller.abort();
  }, [itemId, epoch, tick]);
  if (!refs || (!refs.notes.length && !refs.chats.length)) return null;
  return (
    <section className="detail-refs" aria-label="Referenced in notes and chats">
      <h2>Referenced in</h2>
      <div className="detail-ref-list">
        {refs.notes.map(note => (
          <a key={`note:${note.id}`} className="detail-ref-chip" href={`#agent/note/${encodeURIComponent(note.id)}`} title={`Note: ${note.title}`} aria-label={`Note: ${note.title}`}>
            <FileText size={12} aria-hidden="true" /><span>{note.title}</span>
          </a>
        ))}
        {refs.chats.map(chat => (
          <a key={`chat:${chat.id}`} className="detail-ref-chip" href={`#agent/${encodeURIComponent(chat.id)}`} title={`Chat: ${chat.title}`} aria-label={`Chat: ${chat.title}`}>
            <MessageSquare size={12} aria-hidden="true" /><span>{chat.title}</span>
          </a>
        ))}
      </div>
    </section>
  );
}

function RelatedShares({ itemId, onOpenItem }: { itemId: string; onOpenItem?: ((id: string) => void) | undefined }) {
  const { epoch } = useApp();
  const [related, setRelated] = useState<{ itemId: string; items: Item[] }>({ itemId, items: [] });
  useEffect(() => {
    const controller = new AbortController();
    void api<{ items: Item[] }>(`/items/${encodeURIComponent(itemId)}/related?limit=10`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRelated({ itemId, items: data.items }); })
      .catch(() => {});
    return () => controller.abort();
  }, [itemId, epoch]);
  const items = related.itemId === itemId ? related.items : [];
  if (!items.length) return null;
  const socialSources = new Set(items.filter(entry => ['x', 'bluesky', 'mastodon'].includes(entry.connectorId)).map(entry => entry.sourceId));
  const allSocial = items.every(entry => ['x', 'bluesky', 'mastodon'].includes(entry.connectorId));
  const countLabel = items.length >= 10 ? `${socialSources.size}+` : String(socialSources.size);
  const heading = allSocial
    ? `Shared by ${countLabel} ${socialSources.size === 1 ? 'person' : 'people'} you follow`
    : 'Also in your library';
  return (
    <section className="detail-refs" aria-label={heading}>
      <h2>{heading}</h2>
      <div className="detail-ref-list">
        {items.map(entry => (
          onOpenItem ? (
            <button key={entry.id} type="button" className="detail-ref-chip" title={`${entry.sourceName}: ${entry.title}`} aria-label={`${entry.sourceName}: ${entry.title}`} onClick={() => onOpenItem(entry.id)}>
              <Link2 size={12} aria-hidden="true" /><span>{entry.sourceName}</span>
            </button>
          ) : (
            <span key={entry.id} className="detail-ref-chip is-static" title={`${entry.sourceName}: ${entry.title}`}>
              <Link2 size={12} aria-hidden="true" /><span>{entry.sourceName}</span>
            </span>
          )
        ))}
      </div>
    </section>
  );
}

/** The open item, wherever it was opened from. */
export type ItemTextPatch = Pick<Item, 'id'> & Partial<Pick<Item, 'hasText' | 'textWhole' | 'textTruncated'>>;

export function Detail({ item, onToggle, onUpdate, onOpen, onOpenOutside, onOpenItem, onLink, onContextMenu, onAskSelection, onAskImage, answers, onBack, backLabel = 'Answer', onClose }: { item: Item | EditionItem; onToggle(item: Item, field: 'read' | 'saved'): void; /** Merges fetched text metadata in place without overwriting concurrent read/saved state or reloading an unread list. */ onUpdate?: ((patch: ItemTextPatch) => void) | undefined; onOpen(item: Item): void; onOpenOutside(item: Item): void; onOpenItem?: ((id: string) => void) | undefined; /** Where a link in a post opens: beside the list where the pane can show it, otherwise the Browser view. */ onLink?: ((href: string) => void) | undefined; /** Opens story actions on right-click when no text is highlighted. */ onContextMenu?: ((event: MouseEvent<HTMLDivElement>) => void) | undefined; /** Sends a highlighted passage to Ask. */ onAskSelection?: ((excerpt: string) => void) | undefined; /** Attaches an inspected image or prefills Ask about it. */ onAskImage?: ((request: ImageAskRequest) => void) | undefined; answers?: ReactNode; onBack?: (() => void) | undefined; /** What going back returns to. */ backLabel?: string | undefined; onClose?: (() => void) | undefined }) {
  const kind = kindOf(item);
  const when = item.publishedAt ?? item.fetchedAt;
  const reasons = 'reasons' in item && Array.isArray(item.reasons) ? item.reasons : [];
  const href = safeLink(item.url);
  const commentsHref = safeLink(item.commentsUrl);
  const text = kind === 'post' ? item.summary || item.title : item.summary;
  const { announce, fail } = useApp();
  const post = kind === 'post' ? item.post : undefined;
  const [whole, setWhole] = useState<ItemText | null>(null);
  const wholeRef = useRef<ItemText | null>(null);
  wholeRef.current = whole;
  const currentItemId = useRef(item.id);
  currentItemId.current = item.id;
  const textController = useRef<AbortController | null>(null);
  const fetchSeq = useRef(0);
  const [fetchingText, setFetchingText] = useState(false);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [scrollBox, setScrollBox] = useState<HTMLDivElement | null>(null);
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number } | null>(null);
  useEffect(() => {
    fetchSeq.current += 1;
    textController.current?.abort();
    textController.current = null;
    setWhole(null);
    wholeRef.current = null;
    setFetchNote(null);
    setFetchingText(false);
    setLightbox(null);
    setCopied(false);
  }, [item.id]);
  useEffect(() => {
    if (kind === 'post' || !item.hasText || wholeRef.current?.itemId === item.id) return;
    const controller = new AbortController();
    textController.current = controller;
    void api<ItemText>(`/items/${encodeURIComponent(item.id)}/text`, { signal: controller.signal }).then(loaded => {
      if (currentItemId.current !== item.id || controller.signal.aborted) return;
      // Never let a delayed stored excerpt downgrade a full article fetched in the meantime.
      if (wholeRef.current?.itemId === item.id && wholeRef.current.whole && !loaded.whole) return;
      wholeRef.current = loaded;
      setWhole(loaded);
    }).catch(() => {});
    return () => {
      controller.abort();
      if (textController.current === controller) textController.current = null;
    };
  }, [item.id, item.hasText, kind]);
  const activeWhole = whole && whole.itemId === item.id ? whole : null;
  const canFetchFullText = kind === 'article' && Boolean(href) && item.connectorId !== 'site' && !activeWhole?.whole && !item.textWhole;
  const fetchFullArticle = async () => {
    if (fetchingText) return;
    const targetId = item.id;
    const seq = ++fetchSeq.current;
    textController.current?.abort();
    textController.current = null;
    setFetchingText(true);
    setFetchNote(null);
    try {
      const result = await api<ItemFetchTextResult>(`/items/${encodeURIComponent(targetId)}/fetch-text`, { method: 'POST', body: {} });
      const active = currentItemId.current === targetId && fetchSeq.current === seq;
      if ((result.status === 'fetched' || result.status === 'already_whole') && result.text) {
        if (active) {
          wholeRef.current = result.text;
          setWhole(result.text);
          announce('Full article loaded.');
        }
        onUpdate?.({
          id: targetId,
          hasText: true,
          ...(result.text.whole ? { textWhole: true as const } : {}),
          ...(result.text.truncated ? { textTruncated: true as const } : {}),
        });
      } else if (active) {
        setFetchNote(result.message || 'Could not fetch full article text from this page.');
      }
    } catch (error) {
      if (currentItemId.current === targetId && fetchSeq.current === seq) fail(error);
    } finally {
      if (currentItemId.current === targetId && fetchSeq.current === seq) setFetchingText(false);
    }
  };
  const readTime = kind === 'article' ? readingTime(activeWhole ? activeWhole.text : item.summary) : null;
  const copyLink = () => {
    if (!href) return;
    void navigator.clipboard?.writeText(href).then(() => {
      setCopied(true);
      announce('Link copied.');
      window.setTimeout(() => setCopied(false), 1800);
    }, () => fail(new Error('Could not copy link.')));
  };
  const openComments = () => {
    if (!commentsHref) return;
    if (onLink) onLink(commentsHref);
    else void openPage(commentsHref).catch(fail);
  };
  return (
    <>
      <div className="detail-bar" data-tauri-drag-region>
        {onBack && <button type="button" className="btn btn-back" onClick={onBack}><ArrowLeft size={14} /><span>{backLabel}</span></button>}
        <button type="button" className={`btn${item.read ? ' is-on' : ''}`} aria-pressed={item.read} title="Toggle seen (M)" onClick={() => onToggle(item, 'read')}><Check size={14} />{item.read ? 'Seen' : 'Mark seen'}</button>
        <button type="button" className={`btn${item.saved ? ' is-on' : ''}`} aria-pressed={item.saved} title="Toggle saved (S)" onClick={() => onToggle(item, 'saved')}><Bookmark size={14} fill={item.saved ? 'currentColor' : 'none'} />{item.saved ? 'Saved' : 'Save'}</button>
        <span className="spacer" data-tauri-drag-region />
        {commentsHref && <button type="button" className="btn" title="Open comments (C)" onClick={openComments}><MessageSquare size={14} />Comments</button>}
        {href && <button type="button" className="btn btn-primary" title="Open here (O)" onClick={() => onOpen(item)}>{OPEN_LABEL[kind]}</button>}
        {href && <button type="button" className="icon-btn" title={copied ? 'Copied' : 'Copy link'} aria-label={copied ? 'Copied' : 'Copy link'} onClick={copyLink}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>}
        {href && <button type="button" className="icon-btn" title="Open in your browser (V)" aria-label="Open in your browser" onClick={() => onOpenOutside(item)}><ArrowUpRight size={15} /></button>}
        {onClose && <button type="button" className="icon-btn" title="Close (Esc)" aria-label="Close" onClick={onClose}><X size={15} /></button>}
      </div>
      <div
        ref={setScrollBox}
        className="detail-scroll"
        onContextMenu={event => {
          // Leave native macOS text menus intact whenever the user has text selected or right-clicked an input.
          if (window.getSelection()?.toString().trim()) return;
          const target = event.target as HTMLElement | null;
          if (target?.closest('input, textarea, [contenteditable="true"], a[href]')) return;
          onContextMenu?.(event);
        }}
      >
        <SelectionBar
          container={scrollBox}
          attribution={{ title: item.title, source: item.sourceName, url: href }}
          onAskSelection={onAskSelection}
        />
        <article className={`detail detail-${kind}`} key={item.id}>
          {post && <PostInDetail item={item} post={post} onLink={onLink ?? (link => void openPage(link).catch(fail))} onInspectImage={(images, index) => setLightbox({ images, index })} />}
          {!post && <header>
            <p className="detail-meta">
              {kind === 'post' && <Avatar name={item.sourceName} />}
              <span className="detail-source">{item.sourceName}</span>
              {kind === 'post' && <PostNetwork connectorId={item.connectorId} />}
              <span>{dateText(when, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              {readTime && <span>{readTime}</span>}
            </p>
            {kind !== 'post' && (
              <h1
                className={href ? 'detail-headline is-clickable' : 'detail-headline'}
                onClick={href ? () => {
                  if (window.getSelection()?.toString().trim()) return;
                  onOpen(item);
                } : undefined}
              >
                {item.title}
              </h1>
            )}
            {item.author && kind !== 'post' && <p className="detail-author">{item.author}</p>}
          </header>}
          {kind === 'article' && (
            <ArticleListenControl
              itemId={item.id}
              title={item.title}
              sourceName={item.sourceName}
              text={activeWhole ? activeWhole.text : (item.summary ?? '')}
            />
          )}
          {kind === 'post' && !post && <p className="detail-post">{text}</p>}
          {(kind === 'video' || kind === 'article' || (kind === 'post' && !post)) && (
            <button
              type="button"
              className={`detail-picture-button${kind === 'video' ? ' is-video' : item.imageUrl ? ' is-inspectable' : ''}`}
              aria-label={kind === 'video' ? 'Watch video' : item.imageUrl ? 'Inspect image' : undefined}
              title={kind === 'video' ? 'Watch video' : item.imageUrl ? 'Click to inspect image' : undefined}
              onClick={() => {
                if (kind === 'video' || !item.imageUrl) { onOpen(item); return; }
                setLightbox({ images: [{ src: itemImage(item.id), kind: 'image', slot: 'image', context: item.sourceName }], index: 0 });
              }}
            >
              <Picture item={item} className="detail-picture" fallback={kind === 'video' ? <Play size={22} fill="currentColor" strokeWidth={0} /> : undefined} />
            </button>
          )}
          {kind === 'podcast' && <><Picture item={item} className="detail-cover" fallback={<AudioLines size={34} />} /><PodcastPlayer key={item.id} item={item} /></>}
          {kind !== 'post' && <Words item={item} whole={activeWhole} summary={text} onLink={onLink} />}
          {canFetchFullText && (
            <div className="detail-fetch-bar">
              <button type="button" className="btn btn-small" disabled={fetchingText} onClick={() => void fetchFullArticle()}>
                <Download size={13} />{fetchingText ? 'Fetching article…' : 'Fetch full article'}
              </button>
              {fetchNote && <p className="detail-fetch-note">{fetchNote}</p>}
            </div>
          )}
          {href && <p className="detail-host">{hostOf(href)}</p>}
          {kind === 'post' && <Conversation key={item.id} item={item} onOpenItem={onOpenItem} onInspectImage={(images, index) => setLightbox({ images, index })} />}
          {reasons.length > 0 && (
            <section className="detail-why">
              <h2>Why this was picked</h2>
              <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
            </section>
          )}
          <RelatedShares itemId={item.id} onOpenItem={onOpenItem} />
          <References itemId={item.id} />
          {answers}
        </article>
      </div>
      {lightbox && (
        <ImageViewer
          images={lightbox.images}
          initialIndex={lightbox.index}
          title={item.title}
          onClose={() => setLightbox(null)}
          onAskImage={onAskImage}
          onOpenOriginal={href ? () => onOpen(item) : undefined}
        />
      )}
    </>
  );
}
