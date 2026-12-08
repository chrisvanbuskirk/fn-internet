import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, ArrowUpRight, Bookmark, RotateCw, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { linkHost, safeLink } from '../lib/links.ts';
import { inApp, native } from '../lib/native.ts';
import { onTextSize, textSize } from '../lib/text-size.ts';
import type { PageState } from '../lib/types.ts';
import { Empty } from './ui.tsx';

const NO_PAGE: PageState = { url: null, title: null, loading: false, notice: null, error: null };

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

/**
 * The empty box the page is drawn over. The page is a native view above the window, so it follows this box, and hides
 * when the box goes. Only one of these is ever showing, because each view that has one replaces the last.
 */
export function PageStage({ children }: { children?: ReactNode }) {
  const { fail } = useApp();
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = stage.current!;
    const place = () => {
      const { left, top, width, height } = box.getBoundingClientRect();
      // The window measures in its own pixels, which a larger text size makes bigger than the screen's.
      const scale = textSize() / 100;
      void native.browserPlace(width && height ? { x: left * scale, y: top * scale, width: width * scale, height: height * scale } : null).catch(fail);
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
  }, [fail]);
  return <div ref={stage} className="browser-stage">{children}</div>;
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
  const { fail, announce, loadStatus } = useApp();
  const [saving, runSave] = useTask();
  const page = usePageState();
  const external = safeLink(page.url);
  const close = onClose;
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
        <button type="button" className="icon-btn" title="Save page to read later" aria-label="Save page to read later" disabled={!external || saving} onClick={saveLater}><Bookmark size={15} /></button>
        <button type="button" className="icon-btn" title="Open in your browser" aria-label="Open in your browser" disabled={!external} onClick={() => { if (external) void native.openExternal(external).catch(fail); }}><ArrowUpRight size={15} /></button>
        <button type="button" className="icon-btn" title="Close the page (Esc). This ends any sign-in on it." aria-label="Close the page" onClick={close}><X size={15} /></button>
      </div>
      {page.notice && <div className="banner banner-warn" role="status"><AlertCircle size={15} /><span>{page.notice}</span></div>}
      <PageStage>
        {page.url && page.error && <PageErrorState page={page} />}
        {page.url && !page.error && !inApp && <Empty title="Pages show in the app" detail="This preview runs in a browser, so it has nowhere to put one." />}
      </PageStage>
    </div>
  );
}
