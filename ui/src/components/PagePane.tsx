import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, ArrowUpRight, Bookmark, BookOpenText, Headphones, Pause, Play, RotateCw, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { linkHost, safeLink } from '../lib/links.ts';
import { inApp, native } from '../lib/native.ts';
import { ASKS_FIRST, NO_ARTICLE, READER_COVER_MS, READER_GIVE_UP_MS, READER_POLL_MS, STILL_LOADING, acceptPage, afterAutoAnswer, declinePage, forgetDeclined, onReadingModeChange, pageDeclined, readerLook, readingModeOn, type ReaderLook, type ReaderOutcome } from '../lib/reading-mode.ts';
import { currentLook, effectiveTheme, onLookChange, systemPrefersDark } from '../lib/theme.ts';
import { useSpeech } from '../lib/speech.tsx';
import { onTextSize, textSize } from '../lib/text-size.ts';
import type { PageState } from '../lib/types.ts';
import { Empty } from './ui.tsx';

const NO_PAGE: PageState = { url: null, title: null, loading: false, notice: null, error: null, reader: false, load: 0, canGoBack: false, canGoForward: false, historyKnown: true };

/** What the shell says about its one page: its address, title, whether it's loading, and anything it refused. */
export function usePageState(): PageState {
  const { fail } = useApp();
  const [page, setPage] = useState<PageState>(NO_PAGE);
  useEffect(() => {
    let current = true;
    void native.browserState().then(next => { if (current) setPage(next); }).catch(fail);
    const stop = native.onBrowserState(setPage);
    return () => { current = false; stop(); };
  }, [fail]);
  return page;
}

/** The window's look as reading mode takes it: its colors in force, its font, its text size, and light or dark. */
function lookNow(): ReaderLook {
  const style = getComputedStyle(document.documentElement);
  const look = currentLook();
  return readerLook(name => style.getPropertyValue(name), look.font, textSize(), effectiveTheme(look.theme, systemPrefersDark()) === 'dark');
}

const wait = (ms: number) => new Promise(done => window.setTimeout(done, ms));
/** Loads the setting already tried, so coming back to the page doesn't try again. */
const tried = new Set<number>();

/**
 * Reading mode for the one page: the switch on its bar, and the setting that opens pages in it. The shell reads the page
 * and shows its article in a view of its own, and says only whether it's showing, so this never sees a word of it.
 * While the setting tries a page that's loading, `covered` keeps the page out of sight for a moment, so it doesn't
 * flash up before its article.
 */
export function useReadingMode(page: PageState) {
  const { fail } = useApp();
  const [auto, setAuto] = useState(readingModeOn);
  const [covered, setCovered] = useState(false);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useRef(page);
  latest.current = page;
  useEffect(() => onReadingModeChange(setAuto), []);
  useEffect(() => {
    if (!page.url) forgetDeclined();
  }, [page.url]);
  useEffect(() => { setNotice(null); }, [page.load]);

  const ask = useCallback((action: 'show' | 'hide', automatic = false): Promise<ReaderOutcome> =>
    native.browserReader(action, action === 'show' ? lookNow() : undefined, automatic), []);

  // The setting, for each page as it loads.
  const hasPage = Boolean(page.url) && !page.error;
  useEffect(() => {
    const load = page.load;
    const url = latest.current.url;
    if (!inApp || !hasPage || !url || tried.has(load)) return;
    if (!auto || pageDeclined(url)) return;
    let stopped = false;
    const started = Date.now();
    const current = () => !stopped && latest.current.load === load;
    if (!latest.current.reader) setCovered(true);
    const uncover = window.setTimeout(() => setCovered(false), READER_COVER_MS);
    void (async () => {
      let outcome: ReaderOutcome = 'noArticle';
      for (;;) {
        if (!current()) return;
        outcome = await ask('show', true).catch((): ReaderOutcome => 'noArticle');
        if (!current()) return;
        const next = afterAutoAnswer(outcome, latest.current.loading, Date.now() - started);
        if (next === 'done') break;
        if (next === 'whenLoaded') {
          setCovered(false);
          while (current() && latest.current.loading && Date.now() - started < READER_GIVE_UP_MS) await wait(READER_POLL_MS);
          if (current()) outcome = await ask('show', true).catch((): ReaderOutcome => 'noArticle');
          break;
        }
        await wait(READER_POLL_MS);
      }
      if (!current()) return;
      tried.add(load);
      // The person didn't ask, so a page with no article just opens. One that asks something first says so.
      if (outcome === 'asksFirst') setNotice(ASKS_FIRST);
      setCovered(false);
    })();
    return () => {
      stopped = true;
      window.clearTimeout(uncover);
      setCovered(false);
    };
  }, [page.load, hasPage, auto, ask]);

  // A new color theme, font, or text size while reading draws the article again in it.
  useEffect(() => {
    const redraw = () => { if (latest.current.reader) void ask('show').catch(() => {}); };
    const looks = onLookChange(redraw);
    const sizes = onTextSize(redraw);
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)');
    scheme?.addEventListener('change', redraw);
    return () => { looks(); sizes(); scheme?.removeEventListener('change', redraw); };
  }, [ask]);

  const toggle = () => {
    const url = page.url;
    if (!url || asking) return;
    setNotice(null);
    if (page.reader) {
      // The person chose the page, so the setting leaves it alone until it closes.
      declinePage(url);
      void ask('hide').catch(fail);
      return;
    }
    acceptPage(url);
    setAsking(true);
    void (async () => {
      const started = Date.now();
      try {
        for (;;) {
          const outcome = await ask('show');
          if (outcome === 'notReady' && Date.now() - started < READER_GIVE_UP_MS / 3) { await wait(READER_POLL_MS); continue; }
          if (outcome === 'noArticle') setNotice(NO_ARTICLE);
          if (outcome === 'notReady') setNotice(STILL_LOADING);
          if (outcome === 'asksFirst') setNotice(ASKS_FIRST);
          break;
        }
      } catch (reason) {
        fail(reason);
      } finally {
        setAsking(false);
      }
    })();
  };
  return { reading: page.reader, covered: covered && !page.reader, asking, notice, toggle };
}

/** The switch on a page's bar. */
export function ReaderButton({ page, mode }: { page: PageState; mode: ReturnType<typeof useReadingMode> }) {
  const label = mode.reading ? 'Show the whole page' : 'Reading mode';
  return (
    <button type="button" className={`icon-btn${mode.reading ? ' is-on is-pressed' : ''}`} title={label} aria-label="Reading mode" aria-pressed={mode.reading}
      disabled={!page.url || Boolean(page.error) || mode.asking || !inApp} onClick={mode.toggle}>
      <BookOpenText size={15} />
    </button>
  );
}

/**
 * Listen, while reading mode shows an article, on a Mac: the Mac's own voice reads it, in the same bar as an item read
 * aloud. The shell holds the article's words and speaks them itself, so they never come to the window, the core, or a
 * model, and no cloud voice is offered. Reading stops when the page changes or goes back to the whole page.
 */
export function ListenButton({ page }: { page: PageState }) {
  const speech = useSpeech();
  const { session, stop } = speech;
  const listeningTo = session?.target.kind === 'page' ? session.target.load ?? null : null;
  useEffect(() => {
    if (listeningTo !== null && (!page.reader || listeningTo !== page.load)) stop();
  }, [listeningTo, page.reader, page.load, stop]);
  const listening = useRef(listeningTo);
  listening.current = listeningTo;
  useEffect(() => () => { if (listening.current !== null) stop(); }, [stop]);
  if (!inApp || !speech.nativeSpeechAvailable || !page.reader || page.error) return null;
  const mine = listeningTo === page.load;
  const playing = mine && session?.playing === true;
  const label = !mine ? 'Listen' : playing ? 'Pause listening' : 'Resume listening';
  const listen = () => {
    if (mine) {
      speech.togglePlayPause();
      return;
    }
    const host = linkHost(page.url) ?? '';
    speech.startSystemSpeech({ id: `page:${page.load}`, kind: 'page', title: page.title || host || 'This page', subtitle: host, text: '', load: page.load });
  };
  return (
    <button type="button" className={`icon-btn${mine ? ' is-on' : ''}`} title={`${label} (the Mac’s own voice)`} aria-label={label} onClick={listen}>
      {!mine ? <Headphones size={15} /> : playing ? <Pause size={15} /> : <Play size={15} />}
    </button>
  );
}

/**
 * The empty box the page is drawn over. The page is a native view above the window, so it follows this box, and hides
 * when the box goes. Only one of these is ever showing, because each view that has one replaces the last. `covered`
 * hides the page while the box stays, for reading mode to take its place.
 */
export function PageStage({ children, covered = false }: { children?: ReactNode; covered?: boolean }) {
  const { fail } = useApp();
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = stage.current!;
    const place = () => {
      const { left, top, width, height } = box.getBoundingClientRect();
      // The window measures in its own pixels, which a larger text size makes bigger than the screen's.
      const scale = textSize() / 100;
      void native.browserPlace(width && height && !covered ? { x: left * scale, y: top * scale, width: width * scale, height: height * scale } : null).catch(fail);
    };
    const observer = new ResizeObserver(place);
    observer.observe(box);
    window.addEventListener('resize', place);
    // A new size changes the scale before the layout has moved, and sometimes without moving this box at all.
    const sized = onTextSize(() => { place(); window.setTimeout(place, 150); });
    place();
    return () => {
      observer.disconnect();
      sized();
      window.removeEventListener('resize', place);
      void native.browserPlace(null).catch(fail);
    };
  }, [fail, covered]);
  return (
    <div ref={stage} className="browser-stage">
      {covered ? <Empty title="Opening in reading mode…" /> : children}
    </div>
  );
}

export function PageErrorState({ page }: { page: PageState }) {
  const { fail } = useApp();
  if (!page.error) return null;
  const external = safeLink(page.url);
  return (
    <Empty title={page.error.title} detail={page.error.detail}>
      {page.url && <p className="hint">{page.url}</p>}
      <div className="actions">
        <button type="button" className="btn" onClick={() => void native.browserGo('reload').catch(fail)}>Try again</button>
        {external && <button type="button" className="btn" onClick={() => void native.openExternal(external).catch(fail)}>Open in your browser</button>}
      </div>
    </Empty>
  );
}

/**
 * A page opened from an item, in that item's pane, so the list stays beside it. Going back to the item closes the page,
 * which also ends any sign-in on it. `onClose` does the closing, because whoever opened the page knows when it ends.
 */
export function PageBeside({ back, onClose }: { back: string; onClose(): void }) {
  const { fail, announce, loadStatus, claimPageArrows } = useApp();
  const [saving, runSave] = useTask();
  const page = usePageState();
  const reading = useReadingMode(page);
  const external = safeLink(page.url);
  const close = onClose;
  // The sidebar's arrows move the page while it shows, and Back from its first page closes it, as the button below does.
  const closing = useRef(onClose);
  closing.current = onClose;
  const held = Boolean(page.url) && page.historyKnown;
  const leaveTo = back.toLowerCase();
  useEffect(() => held ? claimPageArrows({ leave: () => closing.current(), leaveTo }) : undefined, [claimPageArrows, held, leaveTo]);
  const saveLater = () => {
    if (!external) return;
    void runSave(async () => {
      const result = await api<{ existing: boolean; fetched: boolean }>('/items/save-url', { method: 'POST', body: { url: external, ...(page.title ? { title: page.title } : {}) } });
      void loadStatus().catch(() => {});
      announce(result.existing ? 'Already in your library — marked saved.' : result.fetched ? 'Saved to read later.' : 'Saved link (page text couldn’t be fetched).');
    });
  };
  return (
    <div className="browser page-beside">
      <div className="detail-bar browser-bar" data-tauri-drag-region>
        <button type="button" className="btn" title={`Close the page and go back to the ${back.toLowerCase()} (Esc)`} onClick={close}><ArrowLeft size={14} />{back}</button>
        <span className="page-beside-title" title={page.url ?? undefined} data-tauri-drag-region>{page.title || linkHost(page.url) || 'Opening…'}</span>
        <button type="button" className="icon-btn" title="Reload" aria-label="Reload" disabled={!page.url} onClick={() => void native.browserGo('reload').catch(fail)}><RotateCw size={15} className={page.loading ? 'spinning' : ''} /></button>
        <ReaderButton page={page} mode={reading} />
        <ListenButton page={page} />
        <button type="button" className="icon-btn" title="Save page to read later" aria-label="Save page to read later" disabled={!external || saving} onClick={saveLater}><Bookmark size={15} /></button>
        <button type="button" className="icon-btn" title="Open in your browser" aria-label="Open in your browser" disabled={!external} onClick={() => { if (external) void native.openExternal(external).catch(fail); }}><ArrowUpRight size={15} /></button>
        <button type="button" className="icon-btn" title="Close the page (Esc). This ends any sign-in on it." aria-label="Close the page" onClick={close}><X size={15} /></button>
      </div>
      {(page.notice ?? reading.notice) && <div className="banner banner-warn" role="status"><AlertCircle size={15} /><span>{page.notice ?? reading.notice}</span></div>}
      <PageStage covered={reading.covered}>
        {page.url && page.error && <PageErrorState page={page} />}
        {page.url && !page.error && !inApp && <Empty title="Pages show in the app" detail="This preview runs in a browser, so it has nowhere to put one." />}
      </PageStage>
    </div>
  );
}
