import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Wand2 } from 'lucide-react';
import { api, itemImage } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { askOnHome, picturesIn } from '../lib/home-frame.ts';
import type { Theme } from '../lib/theme.ts';
import type { HomeView } from '../lib/types.ts';
import { Section } from './form.tsx';
import { HomeSchedule } from './HomeSchedule.tsx';

type Preview = Pick<HomeView, 'tree' | 'css' | 'items'>;
type Starter = HomeView['starters'][number];

// Each preview is the real page at this size, shrunk to fit its card.
const PAGE_WIDTH = 1280;
const PAGE_HEIGHT = 800;
// Only what shows near the top of a page, at a few at a time, because every theme asks for the same ones.
const PICTURES_EACH = 10;
const PICTURES_AT_ONCE = 4;

const pictures = new Map<string, Promise<Blob | null>>();
let fetching = 0;
const waiting: (() => void)[] = [];
const pictureOf = (id: string): Promise<Blob | null> => {
  let found = pictures.get(id);
  if (!found) {
    found = (async () => {
      if (fetching >= PICTURES_AT_ONCE) await new Promise<void>(go => waiting.push(go));
      fetching += 1;
      try {
        const response = await fetch(itemImage(id), { credentials: 'omit' });
        return response.ok ? await response.blob() : null;
      } catch { return null; }
      finally {
        fetching -= 1;
        waiting.shift()?.();
      }
    })();
    pictures.set(id, found);
  }
  return found;
};

const shownAs = (appearance: Theme): 'light' | 'dark' => appearance !== 'system' ? appearance : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

/** One theme, drawn for real in the same locked frame Home uses, with today's items. Nothing in it can be clicked. */
function ThemeCard({ starter, address, appearance, current, busy, onUse, onRemix }: { starter: Starter; address: string; appearance: Theme; current: boolean; busy: boolean; onUse(): void; onRemix?: () => void }) {
  const { epoch } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(0.25);
  const [loads, setLoads] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setScale(node.clientWidth / PAGE_WIDTH));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { void api<Preview>(`/home/preview?starter=${encodeURIComponent(starter.id)}`).then(setPreview).catch(() => setPreview(null)); }, [epoch, starter.id]);

  useEffect(() => {
    if (!preview || !loads) return;
    const post = (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(message, '*');
    post({ type: 'show', tree: preview.tree, css: preview.css, theme: shownAs(appearance) });
    let current = true;
    for (const item of [...picturesIn(preview.tree)].slice(0, PICTURES_EACH)) {
      void pictureOf(item).then(bytes => { if (current) post({ type: 'picture', item, bytes }); });
    }
    return () => { current = false; };
    // Appearance only changes the theme, below, so it doesn't draw the page again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loads, preview]);
  useEffect(() => { frame.current?.contentWindow?.postMessage({ type: 'theme', theme: shownAs(appearance) }, '*'); }, [appearance]);

  return (
    <article className={`theme-card${current ? ' is-current' : ''}`}>
      <div ref={box} className="theme-preview" style={{ '--scale': scale } as CSSProperties}>
        <iframe ref={frame} src={address} sandbox="allow-scripts" title={`${starter.name}, as it would look`} tabIndex={-1} aria-hidden="true" width={PAGE_WIDTH} height={PAGE_HEIGHT} onLoad={() => setLoads(count => count + 1)} />
        {preview && preview.items.length === 0 && <p className="theme-empty">Add content to see it here.</p>}
      </div>
      <div className="theme-words">
        <h3>{starter.name}</h3>
        <p className="hint">{starter.description}</p>
      </div>
      <div className="theme-actions">
        {current ? <span className="tag tag-on">In use</span> : <button type="button" className="btn btn-small" disabled={busy} onClick={onUse}>Use</button>}
        {onRemix && <button type="button" className="btn btn-small" disabled={busy} title="Use this theme, then ask the agent on Home to change it" onClick={onRemix}><Wand2 size={13} />Remix</button>}
      </div>
    </article>
  );
}

/** Themes for Home, in Settings. Using one is the same as choosing it on Home, and remixing takes you there to ask for changes. */
export function HomeThemes({ appearance, compact = false }: { appearance: Theme; compact?: boolean }) {
  const { homeFrame, epoch, fail, announce, navigate, closeSettings, bumpEpoch, server } = useApp();
  const [view, setView] = useState<HomeView | null>(null);
  const [busy, run] = useTask();
  const load = useCallback(() => {
    if (server.state !== 'running') return;
    void api<HomeView>('/home').then(setView).catch(fail);
  }, [fail, server.state]);
  useEffect(load, [epoch, load]);
  if (!homeFrame?.available) return null;
  if (!view) return <Section><p className="hint">{server.state !== 'running' ? 'Waiting for the local server…' : 'Loading Home themes…'}</p></Section>;

  const current = view.author === 'starter' ? view.starters.find(starter => starter.name === view.label)?.id ?? null : null;
  const use = async (starter: Starter) => {
    if (starter.id !== current || !view.chosen) setView(await api<HomeView>('/home/use', { method: 'POST', body: { starter: starter.id } }));
    bumpEpoch();
  };
  // With several designs, a theme goes on the one showing, which the schedule chose.
  const which = view.designs.length > 1 ? ` It goes on ${view.design.name}, the design showing now.` : '';
  return (
    <>
      {!compact && (
        <div id="settings-home-schedule">
          <HomeSchedule starters={view.starters} onChanged={() => { load(); bumpEpoch(); }} />
        </div>
      )}
      <Section id="settings-home-themes" title="Themes" footer={compact
        ? 'Pick a theme for Home. You can change or customize it later from Home or Settings.'
        : ((current ? 'Pick a theme for Home. Remix one to have the agent change it the way you ask, and Undo on Home goes back.'
          : 'Home is showing a page the agent or you wrote. Picking a theme keeps that page in Home\'s versions, so Undo brings it back.') + which)}>
        <div className="themes">
          {view.starters.map(starter => (
            <ThemeCard key={starter.id} starter={starter} address={homeFrame.address} appearance={appearance} current={starter.id === current && view.chosen} busy={busy}
              onUse={() => void run(async () => { await use(starter); announce(`Home uses ${starter.name} now.`); })}
              onRemix={compact ? undefined : () => void run(async () => { await use(starter); closeSettings(); navigate('home'); askOnHome(); })} />
          ))}
        </div>
      </Section>
    </>
  );
}
