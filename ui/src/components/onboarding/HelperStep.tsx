import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import {
  agentFree, ask, chooseRuntime, FILL_MY_LIBRARY, markNoticeSeen, refreshAgentStatus,
  stopAsking, useAgentBusy, useBusyElsewhere, useChosenRuntime, useNoticeSeen, useThread,
} from '../../lib/agent.ts';
import { api } from '../../lib/api.ts';
import { useApp, useTask } from '../../lib/context.ts';
import { native } from '../../lib/native.ts';
import { appendTopicWord, onboardingTopicsFromCatalog, RUNTIME_FOR_CLI } from '../../lib/onboarding.ts';
import type { AgentCliReport, AgentStatus, Catalog, Item } from '../../lib/types.ts';
import { Answers, BusyElsewhere, FirstUseNotice, loginLabel } from '../Ask.tsx';
import { WizardIcon } from './WizardIcons.tsx';

const THREAD_KEY = 'onboarding';
const DEFAULT_INSTALL_URL = 'https://docs.anthropic.com/en/docs/claude-code/overview';

export function HelperStep({
  agentStatus,
  catalog,
  onOpenItem,
  onChanged,
}: {
  agentStatus: AgentStatus;
  catalog: Catalog | null;
  onOpenItem(item: Item): void;
  onChanged(): Promise<void>;
}) {
  const { epoch, server } = useApp();
  const { runtime, ready } = useChosenRuntime(agentStatus);
  const busy = useAgentBusy();
  const busyElsewhere = useBusyElsewhere();
  const thread = useThread(THREAD_KEY);
  const seen = useNoticeSeen(runtime?.id ?? '');

  const [report, setReport] = useState<AgentCliReport | null>(null);
  const [checking, check] = useTask();
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(FILL_MY_LIBRARY);
  const [picked, setPicked] = useState<string[]>([]);
  const reportRef = useRef<AgentCliReport | null>(null);
  const reprobingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  reportRef.current = report;

  // Explicit click checks both local CLI sign-in and npm releases.
  const refreshFull = useCallback(() => check(async () => {
    setReport(await api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: {} }));
    refreshAgentStatus();
  }), [check]);

  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<AgentCliReport>('/agent-clis')
      .then(next => { if (active) setReport(next); })
      .catch(() => {});

    // Silent focus re-probe checks local CLI sign-in only (checkReleases: false never queries npm),
    // whenever a CLI isn't signed in yet, so returning from Terminal updates automatically.
    const onFocus = () => {
      const current = reportRef.current;
      if (reprobingRef.current || !current?.available) return;
      if (!current.items.some(tool => !tool.signedIn)) return;
      reprobingRef.current = true;
      void api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: { checkReleases: false } })
        .then(next => { if (active) { setReport(next); refreshAgentStatus(); } })
        .catch(() => {})
        .finally(() => { reprobingRef.current = false; });
    };
    window.addEventListener('focus', onFocus);
    return () => { active = false; window.removeEventListener('focus', onFocus); };
  }, [epoch, server.state]);

  const topics = useMemo(() => onboardingTopicsFromCatalog(catalog).slice(0, 10), [catalog]);
  const exchanges = thread?.exchanges ?? [];

  const submit = async () => {
    const text = draft.trim();
    if (!runtime || !runtime.ready || !seen || !text || busy || busyElsewhere) return;
    if (!(await agentFree())) return;
    setDraft('');
    setPicked([]);
    void ask(THREAD_KEY, null, text, runtime.id, null);
  };

  const pickTopic = (topic: string) => {
    setDraft(current => appendTopicWord(current, topic, FILL_MY_LIBRARY, picked));
    if (!picked.includes(topic)) setPicked(current => [...current, topic]);
    textareaRef.current?.focus();
  };

  // Ready state: at least one agent runtime is ready, or the user's chosen local model is configured.
  if (runtime && (runtime.ready || ready.length > 0)) {
    const helperChoices = ready.some(entry => entry.id === runtime.id) ? ready : [runtime, ...ready];
    return (
      <div className="wiz-col">
        <span className="wiz-badge"><WizardIcon name="spark" size={26} /></span>
        <h1>Want some suggestions?</h1>
        <p className="wiz-lede">
          {runtime.ready
            ? `${runtime.name} is set up on this computer. Say what you like, and it will suggest more to follow.`
            : `${runtime.name} is currently unavailable${runtime.problem ? `: ${runtime.problem}` : '.'} Check your server or pick another helper below.`}
        </p>

        {helperChoices.length > 1 && (
          <div className="wiz-chips" role="group" aria-label="Helper">
            {helperChoices.map(entry => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={entry.id === runtime.id}
                disabled={busy}
                onClick={() => chooseRuntime(entry.id)}
              >
                {entry.name}{entry.ready ? '' : ' (unavailable)'}
              </button>
            ))}
          </div>
        )}

        {busyElsewhere && <div className="wiz-card"><BusyElsewhere /></div>}

        {!runtime.ready ? null : !seen ? (
          <div className="wiz-card">
            <FirstUseNotice runtime={runtime} choices={helperChoices} onDone={() => markNoticeSeen(runtime.id)} />
          </div>
        ) : exchanges.length === 0 ? (
          <>
            {topics.length > 0 && (
              <div className="wiz-chips" role="group" aria-label="Topics to add to your message">
                {topics.map(topic => (
                  <button
                    key={topic}
                    type="button"
                    aria-pressed={picked.includes(topic)}
                    onClick={() => pickTopic(topic)}
                  >
                    {topic}
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={textareaRef}
              className="wiz-field"
              data-ask-field={THREAD_KEY}
              maxLength={4000}
              aria-label="What you like"
              placeholder={FILL_MY_LIBRARY}
              value={draft}
              disabled={busy || busyElsewhere}
              onChange={event => {
                const next = event.currentTarget.value;
                setDraft(next);
                if (!next.trim()) setPicked([]);
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            <p className="wiz-fine">Your message goes through {loginLabel(runtime)}.</p>
            <button
              type="button"
              className="wiz-btn"
              disabled={!draft.trim() || busy || busyElsewhere}
              onClick={() => void submit()}
            >
              Ask
            </button>
          </>
        ) : (
          <div className="wiz-card wiz-helper-thread">
            <div className="ask-thread">
              <Answers
                threadKey={THREAD_KEY}
                onOpen={onOpenItem}
                onChanged={() => { void onChanged(); }}
              />
            </div>
            <form
              className="wiz-row"
              onSubmit={event => { event.preventDefault(); void submit(); }}
            >
              <input
                className="wiz-field"
                value={draft}
                maxLength={4000}
                placeholder="Ask for more suggestions…"
                aria-label="Follow up"
                disabled={busy || busyElsewhere}
                onChange={event => setDraft(event.currentTarget.value)}
              />
              {busy ? (
                <button type="button" className="wiz-btn" onClick={stopAsking}>
                  <Square size={13} />Stop
                </button>
              ) : (
                <button type="submit" className="wiz-btn" disabled={!draft.trim() || busyElsewhere}>
                  Ask
                </button>
              )}
            </form>
          </div>
        )}
      </div>
    );
  }

  // Installed but not signed in.
  const needsSignIn = report?.available
    ? report.items.find(tool => tool.installed && !tool.signedIn && !tool.broken && !tool.problem)
      ?? report.items.find(tool => tool.installed && !tool.broken && !agentStatus.runtimes.some(r => r.id === RUNTIME_FOR_CLI[tool.id] && r.ready))
    : undefined;

  if (needsSignIn) {
    const copyCommand = () => {
      void navigator.clipboard?.writeText(needsSignIn.loginCommand).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }).catch(() => {});
    };

    return (
      <div className="wiz-col">
        <span className="wiz-badge"><WizardIcon name="spark" size={26} /></span>
        <h1>Turn on the helper</h1>
        <p className="wiz-lede">
          The helper can suggest things to follow and answer questions about what you read. {needsSignIn.name} is installed, but not signed in.
        </p>
        <div className="wiz-card">
          <ol className="wiz-plain">
            <li>Open the Terminal app.</li>
            <li>
              Paste this line and press Return:{' '}
              <code>{needsSignIn.loginCommand}</code>{' '}
              <button type="button" className="wiz-btn is-small" onClick={copyCommand}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </li>
            <li>Come back here.</li>
          </ol>
          <div>
            <button type="button" className="wiz-btn" disabled={checking} onClick={() => void refreshFull()}>
              {checking ? 'Checking…' : 'Check again'}
            </button>
          </div>
        </div>
        <p className="wiz-fine">Or skip this. Everything else works without it.</p>
      </div>
    );
  }

  // Not installed (or unavailable).
  const installUrl = report?.items.find(tool => tool.id === 'claude')?.installUrl
    ?? report?.items[0]?.installUrl
    ?? DEFAULT_INSTALL_URL;

  return (
    <div className="wiz-col">
      <span className="wiz-badge"><WizardIcon name="spark" size={26} /></span>
      <h1>You can add a helper later</h1>
      <p className="wiz-lede">
        fn internet can work with an AI helper that runs on your computer, such as Claude Code. You don&apos;t have one yet, and you don&apos;t need one to read.
      </p>
      <button type="button" className="wiz-btn" onClick={() => void native.openExternal(installUrl)}>
        How to get one
      </button>
      <p className="wiz-fine">You can set this up any time in Settings.</p>
    </div>
  );
}
