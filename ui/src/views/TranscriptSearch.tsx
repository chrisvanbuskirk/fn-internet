import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { PodcastTranscriptSearch } from '../../../src/core/types.ts';
import { useAgentStatus, useChosenRuntime } from '../lib/agent.ts';
import { useApp } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import { useOpenItem } from '../lib/open-item.ts';
import { audioTime } from '../lib/podcasts.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { usePage } from '../lib/usePage.ts';
import { Answers, AskField } from '../components/Ask.tsx';
import { ChatSoFar } from '../components/StoredChat.tsx';
import { Empty, SearchBox } from '../components/ui.tsx';

function Matches({ query }: { query: string }) {
  const { fail } = useApp();
  const { openPassage } = usePodcastPlayback();
  const { data, failed, loadingMore, loadMore, reload } = usePage<PodcastTranscriptSearch>(`/podcasts/transcripts/search?query=${encodeURIComponent(query)}`);
  if (failed) return <Empty title="Couldn’t search transcripts"><button className="btn" onClick={() => void reload()}>Try again</button></Empty>;
  if (!data) return <p className="hint" role="status">Searching transcripts…</p>;
  if (!data.total) return <Empty title="No matching transcripts" detail="Try another word or phrase." />;
  return <>
    <p className="hint" role="status">{plural(data.total, 'matching episode')}</p>
    {data.items.map(item => <section className="transcript-result" key={item.id}>
      <h2>{item.title}</h2>
      <p className="hint">{item.sourceName} · {item.origin === 'elevenlabs' ? 'ElevenLabs transcript' : item.origin === 'local' ? 'Local transcript' : 'Publisher transcript'}</p>
      <ul className="podcast-passages">{item.passages.map(({ seconds, text }, index) => <li key={index}>
        <p>{text}</p>
        <button className="text-btn" onClick={() => void openPassage(item, seconds).catch(fail)}>
          {seconds === null ? 'Open transcript' : `Listen from ${audioTime(seconds)}`}
        </button>
      </li>)}</ul>
    </section>)}
    {data.nextAfter !== null && <button className="btn" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'More episodes'}</button>}
  </>;
}

export function TranscriptSearch() {
  const agent = useAgentStatus();
  const { runtime, ready: runtimes } = useChosenRuntime(agent);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const { openItem } = useOpenItem();
  useEffect(() => {
    const trimmed = draft.trim();
    if (!trimmed) { setQuery(''); return; }
    if (trimmed.length < 2) return;
    const timer = setTimeout(() => setQuery(trimmed), 220);
    return () => clearTimeout(timer);
  }, [draft]);
  return <div className="single form-page">
    <div className="pane-head" data-tauri-drag-region>
      <div className="pane-title"><h1>Search transcripts</h1></div>
      <a href="#podcasts" className="btn btn-small"><ChevronLeft size={14} />Podcasts</a>
    </div>
    <div className="single-scroll"><div className="form-column transcript-results">
      <SearchBox placeholder="Search all podcast transcripts" value={draft} onChange={value => { setDraft(value); if (!value.trim()) setQuery(''); }} onSubmit={() => setQuery(draft.trim())} />
      {agent.readable.includes('podcast') && <>
        {runtime && <AskField runtime={runtime} choices={runtimes} threadKey="section:transcripts" scope={{ kind: 'section', section: 'transcripts', ...(query.length >= 2 ? { filter: { query } } : {}) }} placeholder="Ask about your podcast transcripts…" className="ask-inline" showNotice />}
        <ChatSoFar threadKey="section:transcripts" onOpen={openItem} onChanged={() => {}} />
        <Answers threadKey="section:transcripts" onOpen={openItem} onChanged={() => {}} />
      </>}
      {query.length >= 2 ? <Matches key={query} query={query} /> :
        <p className="hint" role="status">{query ? 'Enter at least two characters.' : 'Search the publisher and local transcripts stored in your library.'}</p>}
    </div></div>
  </div>;
}
