import { useCallback, useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { api, sourceAvatar } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { ago } from '../lib/format.ts';
import type { PeoplePage, Person } from '../lib/types.ts';
import { Section } from '../components/form.tsx';
import { Face } from '../components/Post.tsx';
import { Empty, Picker, SearchBox, Segmented } from '../components/ui.tsx';

const NETWORKS: Record<Person['network'], string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };
type Which = 'all' | 'favorites';
type State = 'any' | 'collecting' | 'paused';

/** What a person's row says about them, in a few plain words. */
function stateOf(person: Person): string {
  if (person.lastError) return 'Last collection failed';
  if (person.following === false) return person.collecting ? 'No longer followed' : 'No longer followed, paused';
  if (!person.collecting) return 'Paused';
  return person.lastCollectedAt ? `Collected ${ago(person.lastCollectedAt)} ago` : 'Collecting';
}

/**
 * Everyone followed or added on X, Bluesky, and Mastodon, in one list. A favorite and a pause are this app's own:
 * neither changes who the account follows. A name opens their posts.
 */
export function PeopleView() {
  const { announce, epoch, fail, loadStatus, loadSources } = useApp();
  const [which, setWhich] = useState<Which>('all');
  const [network, setNetwork] = useState('all');
  const [state, setState] = useState<State>('any');
  const [words, setWords] = useState('');
  const [page, setPage] = useState<PeoplePage | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadSeq = useRef(0);
  const filters = useCallback((after?: string) => {
    const params = new URLSearchParams({ limit: '50' });
    if (which === 'favorites') params.set('favorite', 'true');
    if (network !== 'all') params.set('network', network);
    if (state !== 'any') params.set('collecting', String(state === 'collecting'));
    if (words.trim()) params.set('query', words.trim());
    if (after) params.set('after', after);
    return `/people?${params}`;
  }, [network, state, which, words]);
  useEffect(() => {
    let current = true;
    const seq = ++loadSeq.current;
    setLoadingMore(false);
    const timer = setTimeout(() => {
      void api<PeoplePage>(filters()).then(value => {
        if (current && loadSeq.current === seq) setPage(value);
      }).catch(error => { if (current && loadSeq.current === seq) fail(error); });
    }, words ? 200 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [epoch, fail, filters, words]);
  const more = () => {
    if (!page?.nextAfter || loadingMore) return;
    const seq = loadSeq.current;
    setLoadingMore(true);
    void api<PeoplePage>(filters(page.nextAfter)).then(next => {
      if (loadSeq.current !== seq) return;
      setPage(current => {
        if (!current) return next;
        const seen = new Set(current.items.map(row => row.id));
        return { ...next, items: [...current.items, ...next.items.filter(row => !seen.has(row.id))] };
      });
    }).catch(error => {
      if (loadSeq.current === seq) fail(error);
    }).finally(() => {
      if (loadSeq.current === seq) setLoadingMore(false);
    });
  };
  const replace = (person: Person) => setPage(current => current && { ...current, items: current.items.map(row => row.id === person.id ? person : row) });
  const act = async (person: Person, work: () => Promise<void>) => {
    setBusy(person.id);
    try { await work(); } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const favorite = (person: Person) => act(person, async () => {
    replace(await api<Person>(`/people/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { favorite: !person.favorite } }));
  });
  const pause = (person: Person) => act(person, async () => {
    await api(`/sources/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { enabled: !person.collecting } });
    replace({ ...person, collecting: !person.collecting });
    await Promise.all([loadStatus(), loadSources()]);
    announce(person.collecting ? `${person.name} paused.` : `${person.name} resumed.`);
  });
  const filtered = which !== 'all' || network !== 'all' || state !== 'any' || Boolean(words.trim());
  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="head-lead">
          <div className="pane-title"><h1>People</h1><p>{page ? `${page.total.toLocaleString()} ${page.total === 1 ? 'person' : 'people'}` : ' '}</p></div>
        </div>
      </div>
      <div className="single-scroll"><div className="form-column">
        <div className="people-tools">
          <SearchBox value={words} onChange={setWords} placeholder="Find a person" />
          <Segmented<Which> label="Which people" value={which} onChange={setWhich} options={[['all', 'All'], ['favorites', 'Favorites']]} />
          <Picker label="Network" value={network} onChange={setNetwork} options={[['all', 'All networks'], ['x', 'X'], ['bluesky', 'Bluesky'], ['mastodon', 'Mastodon']]} />
          <Picker label="Collection" value={state} onChange={value => setState(value as State)} options={[['any', 'Collecting or paused'], ['collecting', 'Collecting'], ['paused', 'Paused']]} />
        </div>
        {page && !page.items.length && (filtered
          ? <Empty title="Nobody matches" detail="Try another name, or show everyone." />
          : <Empty title="Nobody here yet" detail="Connect X, Bluesky, or Mastodon in Connections to bring in the people you follow." />)}
        {page && page.items.length > 0 && <Section list footer="A favorite and a pause only change this app. Neither changes who your account follows. You can also ask the agent, such as “make @someone a favorite” or “quiet these three”.">
          {page.items.map(person => (
            <li key={person.id} className={`form-item has-face${person.collecting ? '' : ' is-paused'}`}>
              <Face src={person.avatar ? sourceAvatar(person.id) : null} name={person.name} />
              <a className="person-name" href={`#source/${encodeURIComponent(person.id)}`} title={`Read ${person.name}`}>
                <strong>{person.name}</strong>
                <span>{person.handle ? `@${person.handle} · ` : ''}{NETWORKS[person.network]}</span>
              </a>
              <span className="person-state">{stateOf(person)}</span>
              <button type="button" className={`icon-btn${person.favorite ? ' is-on' : ''}`} disabled={busy === person.id} aria-pressed={person.favorite} aria-label={`${person.favorite ? 'Remove favorite' : 'Favorite'}: ${person.name}`} title="Favorite" onClick={() => void favorite(person)}>
                <Star size={15} fill={person.favorite ? 'currentColor' : 'none'} />
              </button>
              <button type="button" className="btn btn-small" disabled={busy === person.id} aria-label={`${person.collecting ? 'Pause' : 'Resume'} ${person.name}`} onClick={() => void pause(person)}>{person.collecting ? 'Pause' : 'Resume'}</button>
            </li>
          ))}
        </Section>}
        {page?.nextAfter && <p className="people-more"><button type="button" className="btn btn-small" disabled={loadingMore} onClick={more}>{loadingMore ? 'Loading…' : 'Show more'}</button></p>}
      </div></div>
    </div>
  );
}
