import { useEffect, useState } from 'react';
import { Section } from './form.tsx';
import { Plus } from 'lucide-react';
import type { RelatedShow } from '../../../src/core/types.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';

export function RelatedPodcasts({ sourceId, showEmpty = false }: { sourceId: string; showEmpty?: boolean }) {
  const { announce, epoch, fail, loadSources, closeSettings, closeSourceSettings, navigate } = useApp();
  const [rows, setRows] = useState<RelatedShow[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, run] = useTask();
  const path = `/podcasts/sources/${encodeURIComponent(sourceId)}/related`;
  useEffect(() => {
    const controller = new AbortController();
    void api<{ items: RelatedShow[] }>(path, { signal: controller.signal }).then(value => setRows(value.items))
      .catch(error => { if (!controller.signal.aborted) fail(error); });
    return () => controller.abort();
  }, [path, epoch, fail]);
  if (!rows || (!rows.length && !showEmpty)) return null;
  const add = (row: RelatedShow) => run(async () => {
    const added = await api<{ sourceId: string; name: string; existing: boolean }>(path, { method: 'POST', body: { recommendationId: row.id } });
    setRows(current => current?.map(item => item.id === row.id ? { ...item, sourceId: added.sourceId, name: added.name } : item) ?? null);
    await loadSources();
    announce(added.existing ? `${added.name} is in your library.` : `Added ${added.name} to Podcasts.`);
  });
  const entries = rows.slice(0, expanded ? rows.length : 5).map(row => {
    const reasons = row.publisher ? ['Publisher recommendation'] : [];
    if (row.hosts.length) reasons.push(`Shared host${row.hosts.length === 1 ? '' : 's'} · ${row.hosts.join(', ')}`);
    return <li className="dir-row" key={row.id}>
      <span className="dir-copy"><strong>{row.name}</strong><span className="dir-wrap">{reasons.join(' · ')}</span>
        {row.publisher && !row.sourceId && <span className="dir-address">{row.site}</span>}
      </span>
      {row.sourceId ? <a className="text-btn" href={`#source/${encodeURIComponent(row.sourceId)}`} aria-label={`Open ${row.name}`} onClick={event => { event.preventDefault(); closeSourceSettings(); closeSettings(); navigate(`source/${encodeURIComponent(row.sourceId!)}`); }}>Open</a>
        : <button type="button" className="icon-btn" aria-label={`Add ${row.name}`} title={`Add ${row.name}`} disabled={busy} onClick={() => void add(row)}><Plus size={17} /></button>}
    </li>;
  });
  const more = rows.length > 5 && <button className="text-btn" onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer' : `Show all ${rows.length}`}</button>;
  if (showEmpty) return <Section title="Related podcasts" list aside={more} footer={!rows.length && 'This feed has no publisher recommendations or hosts shared with your other shows.'}>{entries}</Section>;
  return <section className="podcast-related" aria-label="Related podcasts"><h3>Related podcasts</h3>
    <ul className="found-feeds">{entries}</ul>{more}
  </section>;
}
