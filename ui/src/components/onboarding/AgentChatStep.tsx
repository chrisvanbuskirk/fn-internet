import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import {
  agentFree, ask, chooseRuntime, FILL_MY_LIBRARY, markNoticeSeen, stopAsking, useAgentBusy,
  useBusyElsewhere, useChosenRuntime, useNoticeSeen, useThread,
} from '../../lib/agent.ts';
import { useApp } from '../../lib/context.ts';
import { plural } from '../../lib/format.ts';
import { appendTopicWord, onboardingTopicsFromCatalog } from '../../lib/onboarding.ts';
import type { AgentStatus, Catalog, Item } from '../../lib/types.ts';
import { Answers, BusyElsewhere, FirstUseNotice, loginLabel, ModelMenu } from '../Ask.tsx';

const THREAD_KEY = 'onboarding';

export function AgentChatStep({
  agentStatus,
  catalog,
  onOpenItem,
}: {
  agentStatus: AgentStatus;
  catalog: Catalog | null;
  onOpenItem(item: Item): void;
}) {
  const { loadSources, loadStatus, sources } = useApp();
  const { runtime, ready } = useChosenRuntime(agentStatus);
  const busy = useAgentBusy();
  const busyElsewhere = useBusyElsewhere();
  const thread = useThread(THREAD_KEY);
  const seen = useNoticeSeen(runtime?.id ?? '');
  const [model, setModel] = useState<string | null>(null);
  const [draft, setDraft] = useState(FILL_MY_LIBRARY);
  // Topics clicked into the current draft, so a pill is judged by its own clicks and never by the words typed.
  const [picked, setPicked] = useState<string[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setModel(null); }, [runtime?.id]);

  const topics = useMemo(() => onboardingTopicsFromCatalog(catalog), [catalog]);
  const exchanges = thread?.exchanges ?? [];

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [exchanges.length, exchanges[exchanges.length - 1]?.text.length]);

  const submit = async () => {
    const text = draft.trim();
    if (!runtime || !seen || !text || busy || busyElsewhere) return;
    if (!(await agentFree())) return;
    setDraft('');
    setPicked([]);
    void ask(THREAD_KEY, null, text, runtime.id, model);
  };

  const pickTopic = (topic: string) => {
    setDraft(current => appendTopicWord(current, topic, FILL_MY_LIBRARY, picked));
    if (!picked.includes(topic)) setPicked(current => [...current, topic]);
    textareaRef.current?.focus();
  };

  const websites = sources.filter(s => s.connectorId === 'rss').length;
  const podcasts = sources.filter(s => s.connectorId === 'podcast').length;
  const youtube = sources.filter(s => s.connectorId === 'youtube').length;
  const social = sources.filter(s => s.connectorId === 'x' || s.connectorId === 'bluesky' || s.connectorId === 'mastodon').length;

  if (!runtime) {
    return (
      <div className="settings-pane-column">
        <p className="hint">No agent CLI is ready right now. You can continue to Launch and add an agent later in Settings.</p>
      </div>
    );
  }

  return (
    <div className="onboarding-chat-wrap">
      <div className="onboarding-chat-meta">
        <span className="hint">
          In your library: {plural(websites, 'website')} · {plural(podcasts, 'podcast')} · {plural(youtube, 'channel')} · {plural(social, 'social account')}
        </span>
        <span className="onboarding-chat-runtime">
          {ready.length > 1 ? (
            <select aria-label="Agent" value={runtime.id} disabled={busy} onChange={event => chooseRuntime(event.currentTarget.value)}>
              {ready.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          ) : <strong>{runtime.name}</strong>}
          <ModelMenu runtime={runtime.id} value={model} disabled={busy} onChange={setModel} />
          <span className="hint">· {loginLabel(runtime)}</span>
        </span>
      </div>

      {busyElsewhere && <BusyElsewhere />}

      <div ref={logRef} className="onboarding-chat-log">
        {exchanges.length === 0 ? (
          <div className="onboarding-chat-empty">
            <p className="hint">
              Pick topics below to add them to your message, or type your own interests. The agent can suggest websites, podcasts, YouTube channels, and Bluesky accounts with Add buttons.
            </p>
            {topics.length > 0 && (
              <div className="chips onboarding-topic-chips" role="group" aria-label="Topics to add to your message">
                {topics.map(topic => (
                  <button key={topic} type="button" aria-pressed={picked.includes(topic)} onClick={() => pickTopic(topic)}>{topic}</button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="ask-thread">
            <Answers
              threadKey={THREAD_KEY}
              onOpen={onOpenItem}
              onChanged={() => { void loadSources(); void loadStatus(); }}
            />
          </div>
        )}
      </div>

      {!seen ? (
        <FirstUseNotice runtime={runtime} onDone={() => markNoticeSeen(runtime.id)} />
      ) : (
        <form
          className="onboarding-chat-composer"
          onSubmit={event => {
            event.preventDefault();
            void submit();
          }}
        >
          <textarea
            ref={textareaRef}
            data-ask-field={THREAD_KEY}
            rows={2}
            maxLength={4000}
            aria-label="Ask the agent to find feeds and shows"
            placeholder={FILL_MY_LIBRARY}
            value={draft}
            disabled={busy || busyElsewhere}
            onChange={event => { const next = event.currentTarget.value; setDraft(next); if (!next.trim()) setPicked([]); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn btn-small" aria-label="Stop" onClick={stopAsking}>
              <Square size={13} />Stop
            </button>
          ) : (
            <button type="submit" className="btn btn-primary btn-small" disabled={!draft.trim() || busyElsewhere}>
              <ArrowUp size={14} />Send
            </button>
          )}
        </form>
      )}
    </div>
  );
}
