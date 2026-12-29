import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi } from '../../lib/agent.ts';
import { api } from '../../lib/api.ts';
import { useApp, useTask } from '../../lib/context.ts';
import { plural } from '../../lib/format.ts';
import type { AccountReconcileResult, AgentSending, BlueskyStatus, MastodonStatus } from '../../lib/types.ts';
import { KindIcon, WizardIcon } from './WizardIcons.tsx';

export function PeopleStep({
  onBlueskyAdded,
  onMastodonStarted,
  onPendingChange,
  blueskyCount,
  mastodonCount,
}: {
  onBlueskyAdded(sourceIds: readonly string[], count: number): void;
  onMastodonStarted(sourceIds: readonly string[], count: number): void;
  onPendingChange(delta: 1 | -1): void;
  blueskyCount: number;
  mastodonCount: number;
}) {
  const { loadSources, loadStatus } = useApp();
  const [bsky, setBsky] = useState<BlueskyStatus | null>(null);
  const [masto, setMasto] = useState<MastodonStatus | null>(null);
  const [sending, setSending] = useState<AgentSending | null>(null);

  const [bskyHandle, setBskyHandle] = useState('');
  const [bskyProblem, setBskyProblem] = useState<string | null>(null);
  const [bskyBusy, runBsky] = useTask();

  const [mastoServer, setMastoServer] = useState('');
  const [mastoToken, setMastoToken] = useState('');
  const [mastoProblem, setMastoProblem] = useState<string | null>(null);
  const [mastoBusy, runMasto] = useTask();

  const activePendingRef = useRef(0);
  const pendingChangeRef = useRef(onPendingChange);
  pendingChangeRef.current = onPendingChange;
  useEffect(() => () => {
    while (activePendingRef.current > 0) {
      activePendingRef.current -= 1;
      pendingChangeRef.current(-1);
    }
  }, []);
  const trackPending = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    activePendingRef.current += 1;
    pendingChangeRef.current(1);
    return fn().finally(() => {
      if (activePendingRef.current > 0) {
        activePendingRef.current -= 1;
        pendingChangeRef.current(-1);
      }
    });
  }, []);

  const load = useCallback(async () => {
    const [b, m, s] = await Promise.all([
      api<BlueskyStatus>('/bluesky/connection').catch(() => null),
      api<MastodonStatus>('/mastodon/connection').catch(() => null),
      agentApi<AgentSending>('/agent/sending').catch(() => null),
    ]);
    if (b) {
      setBsky(b);
      if (b.account?.username) setBskyHandle(current => current || b.account!.username);
    }
    if (m) setMasto(m);
    if (s) {
      setSending(s);
      if (s.mastodon.instance) setMastoServer(current => current || s.mastodon.instance || '');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const connectBluesky = () => void runBsky(() => trackPending(async () => {
    const handle = bskyHandle.trim();
    if (!handle) { setBskyProblem('Enter your Bluesky handle, such as name.bsky.social.'); return; }
    setBskyProblem(null);
    try {
      await api<BlueskyStatus>('/bluesky/connection', { method: 'PUT', body: { actor: handle } });
      const checked = await api<AccountReconcileResult>('/bluesky/reconcile', { method: 'POST', body: {} });
      if (checked.status === 'error') {
        await Promise.allSettled([load(), loadSources(), loadStatus()]);
        setBskyProblem(checked.error ?? 'Could not check who you follow on Bluesky.');
        return;
      }
      // Persist the exact created source IDs returned by the core BEFORE reloading status/sources.
      onBlueskyAdded(checked.addedSourceIds ?? [], checked.total);
      await Promise.allSettled([load(), loadSources(), loadStatus()]);
    } catch (error) {
      setBskyProblem((error as Error).message);
    }
  }));

  const addBlueskyFollows = () => void runBsky(() => trackPending(async () => {
    setBskyProblem(null);
    try {
      const checked = await api<AccountReconcileResult>('/bluesky/reconcile', { method: 'POST', body: {} });
      if (checked.status === 'error') {
        await Promise.allSettled([load(), loadSources(), loadStatus()]);
        setBskyProblem(checked.error ?? 'Could not check who you follow on Bluesky.');
        return;
      }
      onBlueskyAdded(checked.addedSourceIds ?? [], checked.total);
      await Promise.allSettled([load(), loadSources(), loadStatus()]);
    } catch (error) {
      setBskyProblem((error as Error).message);
    }
  }));

  const connectMastodon = () => void runMasto(() => trackPending(async () => {
    const server = mastoServer.trim();
    const token = mastoToken.trim();
    const hasSavedToken = Boolean(sending?.mastodon.accessToken);
    if (!server) { setMastoProblem('Enter your Mastodon server, such as mastodon.social.'); return; }
    if (!token && !hasSavedToken) { setMastoProblem('Paste your access token.'); return; }
    setMastoProblem(null);
    try {
      if (token) {
        await api('/credentials/mastodon.accessToken', { method: 'PUT', body: { secret: token } });
        setMastoToken('');
      }
      await agentApi<AgentSending>('/agent/sending/mastodon', { method: 'POST', body: { instance: server } });
      // Connecting Mastodon never collects automatically; starting collection stays its own click below.
      await Promise.allSettled([load(), loadSources(), loadStatus()]);
    } catch (error) {
      setMastoProblem((error as Error).message);
      await load();
    }
  }));

  const startMastodonCollecting = () => void runMasto(() => trackPending(async () => {
    setMastoProblem(null);
    try {
      const checked = await api<AccountReconcileResult>('/mastodon/reconcile', { method: 'POST', body: {} });
      if (checked.status === 'error') {
        await Promise.allSettled([load(), loadSources(), loadStatus()]);
        setMastoProblem(checked.error ?? 'Could not check who you follow on Mastodon.');
        return;
      }
      onMastodonStarted(checked.addedSourceIds ?? [], checked.total);
      await Promise.allSettled([load(), loadSources(), loadStatus()]);
    } catch (error) {
      setMastoProblem((error as Error).message);
    }
  }));

  const bskyDone = blueskyCount > 0 || Boolean(bsky?.connected && bsky.includedSources > 0);
  const bskyShownCount = blueskyCount || bsky?.includedSources || bsky?.followingCount || 0;
  const mastoConnected = Boolean(masto?.connected);
  const mastoStarted = mastodonCount > 0 || Boolean(masto?.connected && masto.reconciliation.lastCheckedAt);
  const mastoShownCount = mastodonCount || masto?.includedSources || masto?.followingCount || 0;

  return (
    <div className="wiz-col">
      <span className="wiz-badge"><KindIcon kind="people" size={26} /></span>
      <h1>Follow people</h1>
      <p className="wiz-lede">See posts from the people you already follow.</p>

      <div className="wiz-card">
        <h2>Bluesky</h2>
        {bskyDone ? (
          <p className="wiz-done-line">
            <WizardIcon name="check" size={16} />
            {plural(bskyShownCount, 'person', 'people')} added{bsky?.account?.username ? ` from @${bsky.account.username}` : ''}.
          </p>
        ) : bsky?.connected ? (
          <div className="wiz-result is-flush">
            <span>Connected as @{bsky.account?.username}.</span>
            <button type="button" className="wiz-btn is-small" disabled={bskyBusy} onClick={addBlueskyFollows}>
              {bskyBusy ? 'Checking…' : 'Add who I follow'}
            </button>
          </div>
        ) : (
          <>
            <p>Type your Bluesky name to find who you follow. No password needed.</p>
            <form
              className="wiz-row"
              onSubmit={event => { event.preventDefault(); connectBluesky(); }}
            >
              <input
                className="wiz-field"
                value={bskyHandle}
                maxLength={253}
                autoComplete="off"
                spellCheck={false}
                placeholder="name.bsky.social"
                aria-label="Bluesky name"
                onChange={event => { setBskyHandle(event.currentTarget.value); setBskyProblem(null); }}
              />
              <button type="submit" className="wiz-btn" disabled={bskyBusy}>
                {bskyBusy ? 'Finding…' : 'Find who I follow'}
              </button>
            </form>
          </>
        )}
        {bskyProblem && <p className="wiz-error" role="alert">{bskyProblem}</p>}
      </div>

      <div className="wiz-more">
        <details open={mastoConnected}>
          <summary>Mastodon</summary>
          <div className="wiz-body">
            {mastoStarted ? (
              <p className="wiz-done-line">
                <WizardIcon name="check" size={16} />
                Collecting from {plural(mastoShownCount, 'person', 'people')}.
              </p>
            ) : mastoConnected ? (
              <div className="wiz-result is-flush">
                <span>Connected{masto?.account?.username ? ` as @${masto.account.username}` : ''}. Start collecting from the people you follow.</span>
                <button type="button" className="wiz-btn is-small" disabled={mastoBusy} onClick={startMastodonCollecting}>
                  {mastoBusy ? 'Checking…' : 'Start collecting'}
                </button>
              </div>
            ) : (
              <form
                className="wiz-stack"
                onSubmit={event => { event.preventDefault(); connectMastodon(); }}
              >
                <p>Mastodon needs your server&apos;s name and a key from it.</p>
                <input
                  className="wiz-field"
                  value={mastoServer}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Your server, such as mastodon.social"
                  aria-label="Mastodon server"
                  onChange={event => { setMastoServer(event.currentTarget.value); setMastoProblem(null); }}
                />
                <input
                  className="wiz-field"
                  type="password"
                  value={mastoToken}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={sending?.mastodon.accessToken ? 'Access token (saved)' : 'Access token'}
                  aria-label="Access token"
                  onChange={event => { setMastoToken(event.currentTarget.value); setMastoProblem(null); }}
                />
                <p className="wiz-fine">
                  On your server: Preferences, Development, New application. Allow read and write, then copy the access token here.
                </p>
                <div>
                  <button type="submit" className="wiz-btn" disabled={mastoBusy}>
                    {mastoBusy ? 'Connecting…' : 'Connect'}
                  </button>
                </div>
              </form>
            )}
            {mastoProblem && <p className="wiz-error" role="alert">{mastoProblem}</p>}
          </div>
        </details>
      </div>

      <p className="wiz-fine">X charges for reading posts, so it is set up later in Settings.</p>
    </div>
  );
}
