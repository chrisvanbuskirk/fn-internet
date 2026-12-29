import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useTask } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import { SuggestedShows } from './Ask.tsx';
import { ActionRow, Section } from './form.tsx';
import { Field } from './ui.tsx';

interface StarterPack { uri: string; name: string; description: string; creator: string; members: number | null }
interface PackPerson { id: string; username: string; name: string; added: boolean }

/**
 * Bluesky's starter packs: lists people make of whom to follow, read from Bluesky's public server with no sign-in. The
 * words go out only on Search, and a pack's people only on Open. Its people come up as the same add buttons the agent's
 * suggestions use, Add all included, so each is added the way typing its handle in Connections would.
 */
export function StarterPacks() {
  const [query, setQuery] = useState('');
  const [packs, setPacks] = useState<StarterPack[] | null>(null);
  const [open, setOpen] = useState<{ pack: StarterPack; people: PackPerson[] } | null>(null);
  const [busy, run] = useTask();
  const search = () => void run(async () => {
    setOpen(null);
    setPacks((await api<{ packs: StarterPack[] }>('/bluesky/starter-packs/search', { method: 'POST', body: { query: query.trim() } })).packs);
  });
  const show = (uri: string) => void run(async () => {
    setOpen(await api<{ pack: StarterPack; people: PackPerson[] }>('/bluesky/starter-packs/members', { method: 'POST', body: { uri } }));
  });
  const left = open?.people.filter(person => !person.added) ?? [];
  return (
    <Section id="settings-bluesky-packs" title="Starter packs" footer="Lists people make of whom to follow on Bluesky. Searching sends your words to Bluesky's public server, with no sign-in, and opening a pack reads its people from there. Nothing is added until you click.">
      <form className="form-sub" onSubmit={event => { event.preventDefault(); if (query.trim().length >= 2) search(); }}>
        <Field id="starter-pack-search" label="Search starter packs" hint="A topic, such as astronomy or local news.">
          <input id="starter-pack-search" value={query} maxLength={100} placeholder="Topic" onChange={event => setQuery(event.currentTarget.value)} />
        </Field>
        <ActionRow submit disabled={busy || query.trim().length < 2}>{busy && !open ? 'Searching…' : 'Search'}</ActionRow>
      </form>
      {packs && !open && (packs.length
        ? <ul className="found-feeds" aria-label="Starter packs">{packs.map(found => (
            <li key={found.uri} className="dir-row">
              <div className="dir-copy"><strong title={found.name}>{found.name}</strong><span>{[`by @${found.creator}`, found.members === null ? null : plural(found.members, 'person', 'people')].filter(Boolean).join(' · ')}</span></div>
              <div className="dir-trailing"><button type="button" className="btn btn-small" disabled={busy} onClick={() => show(found.uri)}>Open</button></div>
            </li>
          ))}</ul>
        : <p className="hint">No starter packs found for that.</p>)}
      {open && <div className="starter-pack">
        <p><strong>{open.pack.name}</strong> · by @{open.pack.creator}</p>
        {open.pack.description && <p className="hint">{open.pack.description}</p>}
        {left.length ? <SuggestedShows shows={left.map(person => ({ kind: 'bluesky', name: person.name, address: person.username }))} /> : <p className="hint">Everyone in this pack is already here.</p>}
        {open.people.length > left.length && <p className="hint">{plural(open.people.length - left.length, 'person is', 'people are')} already here.</p>}
        <button type="button" className="btn btn-small" onClick={() => setOpen(null)}>Back to packs</button>
      </div>}
    </Section>
  );
}
