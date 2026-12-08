import { useState } from 'react';
import type { CollectionEvent } from '../../../src/core/types.ts';
import { useApp } from '../lib/context.ts';
import { collectionOutcome } from '../lib/collection.ts';
import { moment } from '../lib/format.ts';
import { STARTED_BY } from '../lib/refresh.ts';
import { usePage } from '../lib/usePage.ts';
import { ActionRow, LinkRow, Row, Section } from './form.tsx';

type HistoryPage = { items: (CollectionEvent & { sourceName: string | null })[]; nextAfter: string | null };

export function CollectionHistory({ sourceId, runId, collecting = false }: { sourceId?: string; runId?: string; collecting?: boolean }) {
  const { sources } = useApp();
  const [selected, setSelected] = useState('');
  const filter = sourceId || selected;
  const params = new URLSearchParams({ limit: sourceId ? '3' : '10' });
  if (filter) params.set('sourceId', filter);
  if (runId) params.set('runId', runId);
  const { data, loading, failed, loadingMore, reload, loadMore } = usePage<HistoryPage>(`/collection-log?${params}`, collecting);
  const empty = runId && !selected ? 'No per-source history was recorded for this refresh.' : 'No collection attempts were recorded in the last 30 days for this selection.';
  return (
    <Section title={runId ? 'Sources in this refresh' : sourceId ? 'Collection history' : 'Recent attempts'} footer="History covers the last 30 days, starting with the first refresh after the update.">
      {!sourceId && sources.length > 0 && <Row label="Source" htmlFor="collection-source">
        <select id="collection-source" value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">All sources</option>
          {sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
        </select>
      </Row>}
      {failed ? <ActionRow onClick={() => void reload()}>Couldn’t load collection history. Try again</ActionRow>
        : !data ? <Row label="Loading collection history…" /> : !data.items.length && <Row label={empty} />}
      {data?.items.map(event => {
        const { title, detail } = collectionOutcome(event);
        const when = [moment(event.startedAt), STARTED_BY[event.startedBy]].join(' · ');
        if (sourceId) return <Row key={event.id} label={title} hint={<>{detail && <>{detail}<br /></>}{when}</>} />;
        const name = event.sourceName ?? (event.sourceId ? 'Source' : 'X following feed');
        const hint = [title, detail, runId ? null : when].filter(Boolean).join(' · ');
        return event.sourceId && event.sourceName ? (
          <LinkRow key={event.id} href={`#connection/source/${encodeURIComponent(event.sourceId)}`}>
            <span className="form-link-title">{name}</span><span className="hint">{hint}</span>
          </LinkRow>
        ) : <Row key={event.id} label={name} hint={hint} />;
      })}
      {data?.nextAfter && <ActionRow disabled={loading || loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Show more attempts'}</ActionRow>}
    </Section>
  );
}
