import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, MessageSquare, RotateCw, X } from 'lucide-react';
import { setComposerDraft } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { useApp, useTask } from '../lib/context.ts';
import { safeLink } from '../lib/links.ts';
import { inApp, native } from '../lib/native.ts';
import { ListenButton, PageErrorState, PageStage, ReaderButton, usePageState, useReadingMode } from '../components/PagePane.tsx';
import { Empty } from '../components/ui.tsx';

/** A page of the person's own choosing, by address. A page opened from an item opens beside the list instead. */
export function BrowserView() {
  const { fail, navigate, announce, loadStatus, claimPageArrows } = useApp();
  const [saving, runSave] = useTask();
  const page = usePageState();
  const reading = useReadingMode(page);
  const [address, setAddress] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const typing = useRef(false);
  const selectedOnFocus = useRef(false);
  useEffect(() => { if (!typing.current) setAddress(page.url ?? ''); }, [page.url]);
  // The sidebar's arrows move the page while one shows, then go back to where it was opened. Where the shell can't
  // tell where the page is in its history (Windows), the page keeps arrows of its own, and the sidebar's move places.
  const held = Boolean(page.url) && page.historyKnown;
  useEffect(() => held ? claimPageArrows({}) : undefined, [claimPageArrows, held]);

  const external = safeLink(page.url);
  const go = (action: 'back' | 'forward' | 'reload') => void native.browserGo(action).catch(fail);
  const askAbout = () => {
    // The address goes in as the person's own words, once they send it.
    if (page.url) setComposerDraft(`${page.url}\n`);
    navigate('agent');
  };
  const saveLater = () => {
    if (!external) return;
    void runSave(async () => {
      const result = await api<{ existing: boolean; fetched: boolean }>('/items/save-url', { method: 'POST', body: { url: external, ...(page.title ? { title: page.title } : {}) } });
      void loadStatus().catch(() => {});
      announce(result.existing ? 'Already in your library — marked saved.' : result.fetched ? 'Saved to read later.' : 'Saved link (page text couldn’t be fetched).');
    });
  };
  return (
    <div className="browser">
      {/* A page can move its own history without loading, so reaching the bar has the shell look at it again. */}
      <div className="detail-bar browser-bar" data-tauri-drag-region onPointerEnter={() => { if (page.url) void native.browserState().catch(() => {}); }}>
        {!page.historyKnown && <>
          <button type="button" className="icon-btn" title="Back" aria-label="Back" disabled={!page.url} onClick={() => go('back')}><ArrowLeft size={15} /></button>
          <button type="button" className="icon-btn" title="Forward" aria-label="Forward" disabled={!page.url} onClick={() => go('forward')}><ArrowRight size={15} /></button>
        </>}
        <button type="button" className="icon-btn" title="Reload" aria-label="Reload" disabled={!page.url} onClick={() => go('reload')}><RotateCw size={15} className={page.loading ? 'spinning' : ''} /></button>
        <form className="browser-address" onSubmit={event => {
          event.preventDefault();
          const typed = address;
          event.currentTarget.querySelector('input')?.blur();
          setRefused(null);
          // A refusal says why here, and leaves what they typed to fix.
          // An address typed here goes on from the page showing, so Back can return to it.
          void openPage(typed, true).catch((reason: unknown) => {
            setRefused(typeof reason === 'string' ? reason : 'That page could not be opened.');
            setAddress(typed);
          });
        }}>
          <input aria-label="Address" placeholder="Enter a web address" spellCheck={false} autoCapitalize="off" autoCorrect="off" title={page.title ?? undefined} value={address} onFocus={event => { typing.current = true; selectedOnFocus.current = true; event.currentTarget.select(); }} onMouseUp={event => {
            // Otherwise the click that focused the field clears the selection.
            if (selectedOnFocus.current) event.preventDefault();
            selectedOnFocus.current = false;
          }} onBlur={() => { typing.current = false; setAddress(page.url ?? ''); }} onChange={event => setAddress(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.blur(); }} />
        </form>
        <ReaderButton page={page} mode={reading} />
        <ListenButton page={page} />
        <button type="button" className="icon-btn" title="Save page to read later" aria-label="Save page to read later" disabled={!external || saving} onClick={saveLater}><Bookmark size={15} /></button>
        <button type="button" className="icon-btn" title="Ask the agent about this page" aria-label="Ask the agent about this page" disabled={!page.url} onClick={askAbout}><MessageSquare size={15} /></button>
        <button type="button" className="icon-btn" title="Open in your browser" aria-label="Open in your browser" disabled={!external} onClick={() => { if (external) void native.openExternal(external).catch(fail); }}><ArrowUpRight size={15} /></button>
        <button type="button" className="icon-btn" title="Close the page. This ends any sign-in on it." aria-label="Close the page" disabled={!page.url} onClick={() => void native.browserClose().catch(fail)}><X size={15} /></button>
      </div>
      {(refused ?? page.notice ?? reading.notice) && <div className="banner banner-warn" role="status"><AlertCircle size={15} /><span>{refused ?? page.notice ?? reading.notice}</span></div>}
      <PageStage covered={reading.covered}>
        {!page.url && <Empty title="No page open" detail="Enter an address above." />}
        {page.url && page.error && <PageErrorState page={page} />}
        {page.url && !page.error && !inApp && <Empty title="Pages show in the app" detail="This preview runs in a browser, so it has nowhere to put one." />}
      </PageStage>
    </div>
  );
}
