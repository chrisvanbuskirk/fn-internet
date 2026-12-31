import { parseYouTubeSubscriptionsCsv, type ParsedYouTubeCsv } from '../../../src/core/youtube-csv.ts';
import { readYouTubeTakeoutFile } from '../lib/takeout-zip.ts';
import { importYouTubeChannels } from '../lib/imports.ts';
import { StarterPacks } from '../components/StarterPacks.tsx';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Archive, BookOpen, Check, ChevronLeft, ChevronRight, CircleDollarSign, Clock, RefreshCw, Star, Trash2 } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { api, ApiError, sourceAvatar } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { plainNote } from '../lib/keys.ts';
import { stopWords } from '../lib/people.ts';
import { ago, moment, money, moneyMicros, parseDailyAllowanceCents, plural, refreshedText, sizeText } from '../lib/format.ts';
import { safeLink } from '../lib/links.ts';
import { native } from '../lib/native.ts';
import { usePage } from '../lib/usePage.ts';
import { refreshMessage, X_POST_MOST_MICROS } from '../lib/x-refresh.ts';
import type { Account, AccountReconcileResult, AgentSending, BlueskyStatus, ConnectorInfo, Item, ItemTotals, MastodonStatus, Page, PublicSource, RetentionStatus, Schedules, SectionSchedule, SourceRemoval, SourceRetention, SourceSchedule, XFeedPage, XPerson, XRefreshResult, XSettings } from '../lib/types.ts';
import { XGlyph, YouTubeGlyph } from '../components/glyphs.tsx';
import { KeepEditor, storedText } from '../components/KeepEditor.tsx';
import { Face } from '../components/Post.tsx';
import { ApiKey } from '../components/AgentProviders.tsx';
import { ScheduleEditor } from '../components/ScheduleEditor.tsx';
import { ActionRow, DisclosureRow, Folded, LinkRow, Row, Section, StatusRow } from '../components/form.tsx';
import { CopyValue, Empty, Field, SavedInput, SearchBox, Switch } from '../components/ui.tsx';

const PROVIDERS = {
  x: { name: 'X', noun: 'follows', mark: <XGlyph size={16} />,
    setup: 'Create an OAuth 2.0 Web App in the X Developer Console, turn on user authentication with read permission, and add this callback URL. Use the OAuth 2.0 Client ID and Client Secret.',
    permission: 'Reads your profile, follows, and posts. It cannot post or change who you follow unless you give the agent full access.',
    note: 'X charges for follow and post reads.',
    console: 'https://console.x.com/', trusted: (url: URL) => ['https://x.com', 'https://twitter.com'].includes(url.origin) && url.pathname === '/i/oauth2/authorize' },
  youtube: { name: 'YouTube', noun: 'subscriptions', mark: <YouTubeGlyph size={17} />,
    setup: 'Enable YouTube Data API v3 in Google Cloud, set up Google Auth Platform, and create a Web application OAuth client with this redirect URI. In Testing, add your account as a test user; Google expires that authorization after 7 days.',
    permission: 'Reads your YouTube account and subscriptions. It cannot upload or change subscriptions.',
    note: 'New subscriptions join scheduled refresh. YouTube Music libraries are separate.',
    console: 'https://console.cloud.google.com/apis/credentials', trusted: (url: URL) => url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth' },
};

function skipped(reason: string | undefined): string {
  if (reason === 'in_progress') return 'A check is already running.';
  if (reason === 'not_due') return 'The next check is not due yet.';
  if (reason === 'not_connected') return 'Connect this account first.';
  if (reason === 'locked') return 'Waiting for the system credential store.';
  if (reason === 'x_collection_off') return 'X collection is off, so the schedule does not check follows.';
  if (reason === 'x_schedule_off') return 'X only refreshes when you ask, so the schedule does not check follows.';
  return 'No check ran.';
}

function followCost(cost: NonNullable<Account['followCheck']>): string {
  const expected = cost.people && cost.expectedMicros ? ` For ${plural(cost.people, 'person', 'people')}, that's about ${moneyMicros(cost.expectedMicros)}.` : '';
  const schedule = cost.stopped === 'x_collection_off' ? "X collection is off, so the schedule doesn't run it." : cost.stopped === 'x_schedule_off' ? "X only refreshes when you ask, so the schedule doesn't run it." : 'It runs again every week while X collection and scheduled refresh are on.';
  return `Checking who you follow costs ${moneyMicros(cost.perPersonMicros)} a person at X, or ${moneyMicros(cost.ownedPerPersonMicros)} if X counts it as reading your own follows.${expected} A check reads at most ${cost.mostPeople.toLocaleString()} people, so it can't cost more than ${moneyMicros(cost.mostMicros)}. It isn't part of your daily allowance. ${schedule} While X is collecting, people you newly follow are included. Otherwise they start paused.`;
}

function CheckResult({ check, provider }: { check: AccountReconcileResult; provider: Account['provider'] }) {
  if (check.status === 'error') return <p className="error-text" role="alert">The check did not finish. {check.error}</p>;
  if (check.status === 'skipped') return <p className="hint" role="status">{skipped(check.reason)}</p>;
  const youtube = provider === 'youtube';
  return <p className="hint" role="status">{check.added} added · {check.removed} {youtube ? 'no longer subscribed' : 'no longer followed'} · {check.restored} {youtube ? 'subscribed again' : 'followed again'}. Saved and read items are kept.{provider === 'x' && check.added ? ' New people start paused.' : ''}</p>;
}

function ClientForm({ account, folded, onSaved }: { account: Account; folded?: boolean; onSaved(): Promise<void> }) {
  const { announce, keys } = useApp();
  const provider = PROVIDERS[account.provider];
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, run] = useTask();
  const prefix = `account-${account.provider}`;
  return (
    <DisclosureRow open={!account.clientConfigured && !folded} summary={account.builtInApp ? `Use your own ${provider.name} app instead` : account.clientConfigured ? 'App credentials saved' : folded ? <>Google account<span className="hint">· Needs a Google app of your own</span></> : 'Set up app credentials'}>
      {account.builtInAvailable && !account.builtInApp && <ActionRow disabled={busy} onClick={() => void run(async () => {
        await api(`/accounts/${account.provider}/built-in`, { method: 'POST', body: {} });
        await onSaved();
        announce(`Using fn internet's ${provider.name} app. Sign in again to connect.`);
      })}>Use fn internet's {provider.name} app instead</ActionRow>}
      <p className="hint">{provider.setup}</p>
      <LinkRow url={account.setupUrl || provider.console}>Open developer console</LinkRow>
      <Row label={account.provider === 'x' ? 'Callback URL' : 'Authorized redirect URI'} stacked><CopyValue value={account.redirectUri} label={`${provider.name} callback URL`} /></Row>
      <form className="form-sub" onSubmit={event => {
        event.preventDefault();
        const id = clientId.trim(), secret = clientSecret.trim();
        if (!id || !secret) return;
        void run(async () => {
          await api(`/accounts/${account.provider}/client`, { method: 'PUT', body: { clientId: id, clientSecret: secret } });
          setClientId(''); setClientSecret('');
          await onSaved();
          announce(`${provider.name} app credentials saved.`);
        });
      }}>
        <Field id={`${prefix}-client-id`} label="Client ID"><input id={`${prefix}-client-id`} value={clientId} required maxLength={1024} autoComplete="off" spellCheck={false} onChange={event => setClientId(event.currentTarget.value)} /></Field>
        <Field id={`${prefix}-client-secret`} label="Client secret" hint={`Saved on this computer. Never displayed again.${plainNote(keys)}`}><input id={`${prefix}-client-secret`} type="password" value={clientSecret} required maxLength={2048} autoComplete="new-password" onChange={event => setClientSecret(event.currentTarget.value)} /></Field>
        <ActionRow submit disabled={busy}>{account.clientConfigured ? 'Replace credentials' : 'Save credentials'}</ActionRow>
      </form>
    </DisclosureRow>
  );
}

/** The Account group of an X or YouTube page. `children` adds rows to it, such as a key that can stand in for signing in. */
function AccountCard({
  account,
  onChanged,
  apiKeyConfigured = false,
  children,
}: {
  account: Account;
  onChanged(): Promise<void>;
  apiKeyConfigured?: boolean;
  children?: ReactNode;
}) {
  const { announce, loadStatus, loadSources } = useApp();
  const provider = PROVIDERS[account.provider];
  const [authorizing, authorize] = useTask();
  const [membershipBusy, membership] = useTask();
  const [waiting, setWaiting] = useState(false);
  const [check, setCheck] = useState<AccountReconcileResult | null>(null);
  const [progress, setProgress] = useState<{ added: number; existing: number; paused: number; nextCursor: string | null } | null>(null);
  const wasConnected = useRef(account.connected);

  // Consent happens in the person's browser, so watch for it finishing there.
  useEffect(() => {
    if (!waiting) return;
    const deadline = Date.now() + 10 * 60_000;
    const timer = setInterval(() => {
      if (Date.now() > deadline) { setWaiting(false); return; }
      void onChanged();
    }, 2500);
    const stopOnReturn = () => { if (wasConnected.current) { setWaiting(false); void onChanged(); } };
    window.addEventListener('focus', stopOnReturn);
    return () => { clearInterval(timer); window.removeEventListener('focus', stopOnReturn); };
  }, [onChanged, waiting]);
  useEffect(() => {
    // The account catches up on its own when the window comes back, so what depends on it follows here.
    if (account.connected !== wasConnected.current) void Promise.all([onChanged(), loadStatus(), loadSources()]);
    if (waiting && account.connected && !wasConnected.current) {
      setWaiting(false);
      native.focusWindow();
      announce(`${provider.name} connected.`);
    }
    wasConnected.current = account.connected;
  }, [account.connected, announce, loadSources, loadStatus, onChanged, provider, waiting]);

  const startAuthorize = () => authorize(async () => {
    const result = await api<{ authorizationUrl: string; launchUrl: string }>(`/accounts/${account.provider}/authorize`, { method: 'POST', body: {} });
    const target = new URL(result.authorizationUrl);
    const launch = safeLink(result.launchUrl);
    if (!provider.trusted(target) || target.username || target.password || !launch) throw new Error('The server returned an unexpected authorization address.');
    await native.openExternal(launch);
    setWaiting(true);
  });
  const reconcile = () => membership(async () => {
    const result = await api<AccountReconcileResult>(`/accounts/${account.provider}/reconcile`, { method: 'POST', body: {} });
    setCheck(result);
    if (result.status === 'ok') setProgress(null);
    await Promise.all([onChanged(), loadStatus(), loadSources()]);
    if (result.status === 'ok') announce(`${provider.name} ${provider.noun} checked.`);
    else if (result.status === 'skipped') announce(skipped(result.reason));
    else announce(`Checking ${provider.noun} did not finish.`);
  });
  const importPage = () => membership(async () => {
    const previous = progress?.nextCursor ? progress : null;
    const result = await api<{ added: number; existing: number; paused?: number; nextCursor: string | null }>(`/accounts/${account.provider}/import`, { method: 'POST', body: previous?.nextCursor ? { cursor: previous.nextCursor } : {} });
    setProgress({ added: (previous?.added ?? 0) + result.added, existing: (previous?.existing ?? 0) + result.existing, paused: (previous?.paused ?? 0) + (result.paused ?? 0), nextCursor: result.nextCursor });
    setCheck(null);
    await Promise.all([onChanged(), loadStatus(), loadSources()]);
    announce(`${plural(result.added, 'source')} added from ${provider.name}.`);
  });

  const name = account.account?.username ? `@${account.account.username}` : account.account?.name;
  const rec = account.reconciliation;
  const cost = account.followCheck;
  // X charges for these, so the server only runs them on the computer running fn internet.
  const canRead = !cost || account.onThisComputer;
  const usingKey = !account.connected && apiKeyConfigured && account.status !== 'locked' && account.status !== 'damaged';
  const statusState = account.connected || usingKey ? 'on' : account.status === 'locked' || account.status === 'damaged' ? 'problem' : 'off';
  const statusText = account.connected
    ? `Connected as ${name || provider.name}`
    : account.status === 'locked'
      ? 'Waiting for the system credential store. Your saved account is unchanged.'
      : account.status === 'damaged'
        ? "The saved account can't be read. Set it up again."
        : usingKey
          ? (account.provider === 'youtube' ? 'Using YouTube Data API key' : 'Using X bearer token')
          : account.builtInApp
            ? 'Not signed in'
            : account.clientConfigured
              ? 'Ready to authorize'
              : 'App credentials needed';
  const statusHint = account.connected
    ? `${rec.lastCheckedAt ? `${provider.noun[0]!.toUpperCase()}${provider.noun.slice(1)} checked ${moment(rec.lastCheckedAt)}` : cost?.stopped ? 'Not checked yet' : 'First check pending'}${rec.nextCheckAt && !cost?.stopped ? ` · next ${moment(rec.nextCheckAt)}` : ''}`
    : usingKey
      ? (account.provider === 'youtube'
          ? 'Channel search, @handle lookups, and uploads are active. Google sign-in is optional.'
          : 'Collects public @handles you add by hand. OAuth sign-in is optional.')
      : undefined;
  const authorizeControls = (
    <>
      {account.clientConfigured && <ActionRow disabled={authorizing} onClick={() => void startAuthorize()}>{account.connected ? 'Reconnect' : account.builtInApp ? `Sign in with ${provider.name}` : `Connect ${provider.name}`}</ActionRow>}
      {waiting && <p className="hint" role="status">Finish in your browser. <button type="button" className="text-btn" onClick={() => setWaiting(false)}>Cancel</button></p>}
      {waiting && (account.builtInApp
        ? <p className="hint">If {provider.name} shows an error, this computer may be using a port fn internet's app doesn't know. Use your own {provider.name} app below, or the default port in Settings.</p>
        : <Row label={`If ${provider.name} shows an error, check that this address is registered with your app, exactly`} stacked><CopyValue value={account.redirectUri} label={`${provider.name} callback URL`} /></Row>)}
    </>
  );
  // Channels collect from public feeds, so until someone starts on an account or a key, YouTube has nothing missing to show.
  if (account.provider === 'youtube' && !account.connected && !account.clientConfigured && !usingKey && statusState !== 'problem') return (
    <Section>
      <DisclosureRow id="settings-youtube-account" summary={<Folded title="Google account or API key" hint="Channels don't need either. An account brings in your subscriptions, and a key adds channel search." detail="Optional" />}>
        <ClientForm account={account} folded onSaved={onChanged} />
        {children}
      </DisclosureRow>
    </Section>
  );
  return (
    <Section id={`settings-${account.provider}-account`} title="Account" footer={`${provider.permission}${account.connected ? ` ${cost ? followCost(cost) : provider.note}` : ''}`}>
      <StatusRow state={statusState} hint={statusHint}>{statusText}</StatusRow>
      {account.connected && rec.lastError && !check && <p className="error-text">The last check{rec.lastAttemptAt ? `, ${moment(rec.lastAttemptAt)},` : ''} did not finish. {rec.lastError}</p>}
      {account.connected && canRead && <ActionRow disabled={membershipBusy} onClick={() => void reconcile()}>{membershipBusy ? 'Checking…' : `Check ${provider.noun}${cost ? `, at most ${moneyMicros(cost.mostMicros)}` : ''}`}</ActionRow>}
      {!usingKey && authorizeControls}
      {account.connected && !canRead && <p className="hint">X charges for reading who you follow, so checking follows can only be started on the computer running fn internet.</p>}
      {/* Beside the button that asked, so the answer is where the person is looking. */}
      {check && <CheckResult check={check} provider={account.provider} />}
      {/* X bills for every person returned, and a page can't show who you stopped following, so X only has the whole check. */}
      {account.connected && canRead && account.provider !== 'x' && (
        <DisclosureRow summary="Import one page" open={Boolean(progress?.nextCursor)}>
          <p className="hint">Adds up to 50 {provider.noun}, without removing anyone you no longer follow.</p>
          <ActionRow disabled={membershipBusy} onClick={() => void importPage()}>{progress?.nextCursor ? 'Import next page' : 'Import a page'}</ActionRow>
          {progress && <p className="hint" role="status">{progress.added} added · {progress.existing} already here{progress.nextCursor ? ' · more available' : ' · done'}</p>}
        </DisclosureRow>
      )}
      {usingKey ? (
        <>
          {children}
          <DisclosureRow summary={account.provider === 'youtube' ? 'Sign in with Google instead (optional)' : 'Sign in with X instead (optional)'}>
            {authorizeControls}
            {account.status !== 'locked' && <ClientForm account={account} onSaved={onChanged} />}
          </DisclosureRow>
        </>
      ) : (
        <>
          {account.status !== 'locked' && <ClientForm account={account} onSaved={onChanged} />}
          {children}
        </>
      )}
    </Section>
  );
}

function BlueskyCard({ account, onChanged }: { account: BlueskyStatus; onChanged(): Promise<void> }) {
  const { announce, loadStatus, loadSources } = useApp();
  const [handle, setHandle] = useState(account.account?.username ?? '');
  const [busy, run] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  const connected = account.connected;
  const finish = async (message: string, error: string | null = null) => {
    setProblem(error);
    await Promise.all([onChanged(), loadStatus(), loadSources()]);
    announce(error ? 'Bluesky did not finish.' : message);
  };
  const collect = async () => {
    const value = await api<{ ok?: boolean; inserted?: number; account?: { error?: string } }>('/bluesky/refresh', { method: 'POST', body: {} });
    await finish(`${plural(value.inserted ?? 0, 'new post')}.`, value.ok === false ? value.account?.error || 'Some sources did not refresh. Existing posts were kept.' : null);
  };
  const form = (
    <form className="form-sub" onSubmit={event => { event.preventDefault(); void run(async () => {
      await api('/bluesky/connection', { method: 'PUT', body: { actor: handle } });
      await collect();
    }); }}>
      <Field id="bluesky-handle" label="Bluesky handle" hint="Your handle, such as name.bsky.social."><input id="bluesky-handle" value={handle} required maxLength={253} onChange={event => setHandle(event.currentTarget.value)} /></Field>
      <ActionRow submit disabled={busy}>{busy ? 'Connecting…' : connected ? 'Change profile' : 'Connect Bluesky'}</ActionRow>
    </form>
  );
  return (
    <Section id="settings-bluesky-account" title="Account" footer="Collecting reads public profiles, follows, and posts, with no password.">
      <StatusRow state={connected ? 'on' : 'off'} hint={connected ? `${account.followingCount} follows · ${account.includedSources} included${account.reconciliation.lastCheckedAt ? ` · checked ${moment(account.reconciliation.lastCheckedAt)}` : ''}` : undefined}>
        {connected ? `Connected as @${account.account?.username}` : 'No password or key needed'}
      </StatusRow>
      {account.reconciliation.lastError && <p className="error-text" role="alert">{account.reconciliation.lastError}</p>}
      {connected && <ActionRow disabled={busy} onClick={() => void run(async () => {
        const value = await api<AccountReconcileResult>('/bluesky/reconcile', { method: 'POST', body: {} });
        await finish(value.status === 'skipped' ? 'No check was due.' : `${value.total} follows checked · ${value.added} added · ${value.removed} removed.`, value.status === 'error' ? value.error ?? 'The check did not finish.' : null);
      })}>Check follows</ActionRow>}
      {connected && <ActionRow disabled={busy} onClick={() => void run(collect)}>Refresh posts</ActionRow>}
      {connected ? <DisclosureRow summary="Change profile">{form}</DisclosureRow> : form}
      {problem && <p className="error-text" role="alert">{problem}</p>}
    </Section>
  );
}


const ACCESS_HINT = 'With this on, the agent can read this account, and propose posts, replies, direct messages, likes, reposts, follows, mutes, blocks, and changes to your lists. Each of those needs your click, and shows exactly what will go out. It can only send words you wrote yourself. What it reads goes to the company running it, and you are responsible for what your account does. Turn this off to stop it at once.';

/** Every connection's page has this shape, so a new one only brings its own groups. */
function DetailPage({ title, status, back = 'connections', actions, embedded, children }: { title: string; status: ReactNode; back?: string; actions?: ReactNode; embedded?: boolean; children: ReactNode }) {
  if (embedded) {
    return (
      <div className="settings-embedded">
        {(status || actions) && (
          <div className="settings-inline-head">
            <span className="hint">{status}</span>
            {actions && <div className="actions">{actions}</div>}
          </div>
        )}
        {children}
      </div>
    );
  }
  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="head-lead">
          <a className="icon-btn" href={`#${back}`} aria-label="Back" title="Back"><ChevronLeft size={16} /></a>
          <div className="pane-title"><h1>{title}</h1><p>{status}</p></div>
        </div>
        {actions && <div className="actions">{actions}</div>}
      </div>
      <div className="single-scroll"><div className="form-column">{children}</div></div>
    </div>
  );
}

function ReadLink({ hash, onNavigate }: { hash: string; onNavigate?(): void }) {
  const { closeSettings, navigate } = useApp();
  return <a className="btn btn-small" href={`#${hash}`} onClick={event => { event.preventDefault(); closeSettings(); onNavigate?.(); navigate(hash); }}><BookOpen size={13} />Read</a>;
}

function useAccount(provider: 'x' | 'youtube') {
  const { epoch, fail } = useApp();
  const [account, setAccount] = useState<Account | null>(null);
  const load = useCallback(async () => {
    try { setAccount((await api<{ items: Account[] }>('/accounts')).items.find(row => row.provider === provider) ?? null); }
    catch (error) { fail(error); }
  }, [fail, provider]);
  useEffect(() => {
    void load();
    // Consent finishes in the browser, so catch up on return.
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load, epoch]);
  return [account, load] as const;
}

/** Only this computer may read or change these, so another device simply doesn't show them. */
function useSending() {
  const { epoch } = useApp();
  const [sending, setSending] = useState<AgentSending | null>(null);
  const load = useCallback(async () => setSending(await agentApi<AgentSending>('/agent/sending')), []);
  useEffect(() => { void load().catch(() => setSending(null)); }, [load, epoch]);
  return { sending, setSending, load };
}

/** The address the server gave for X's consent page, checked before anything opens it. */
async function reconnectX() {
  const result = await api<{ authorizationUrl: string; launchUrl: string }>('/accounts/x/authorize', { method: 'POST', body: { access: 'full' } });
  const target = new URL(result.authorizationUrl);
  const launch = safeLink(result.launchUrl);
  if (!PROVIDERS.x.trusted(target) || target.username || target.password || !launch) throw new Error('The server returned an unexpected authorization address.');
  await native.openExternal(launch);
}

function XAccess() {
  const { announce } = useApp();
  const { sending, setSending } = useSending();
  const [busy, run] = useTask();
  if (!sending) return null;
  const { x } = sending;
  return (
    <Section id="settings-x-agent" title="Agent" footer={ACCESS_HINT}>
      <Switch label="Use my X account" hint={x.connected ? `As @${x.username ?? 'your account'}. You pay X for every request: about $0.005 to read a post, $0.015 to post, $0.20 to post a link. Reading runs without a click, within your daily allowance. At most ${x.dailyLimit} clicks a day.` : 'Connect X first.'} checked={x.allowed} disabled={busy} onChange={next => void run(async () => setSending(await agentApi<AgentSending>('/agent/sending', { method: 'PATCH', body: { x: next } })))} />
      {x.connected && !x.fullAccess && <p className="hint">X is only connected for reading right now. Your X app needs read and write permission in X's developer console.</p>}
      {x.connected && !x.fullAccess && <ActionRow disabled={busy} onClick={() => void run(async () => { await reconnectX(); announce('Finish in your browser, then come back.'); })}>Reconnect X with full access</ActionRow>}
    </Section>
  );
}

function BlueskyAccess() {
  const { announce, keys } = useApp();
  const { sending, setSending, load } = useSending();
  const [password, setPassword] = useState('');
  const [busy, run] = useTask();
  if (!sending) return null;
  const { bluesky } = sending;
  return (
    <Section id="settings-bluesky-agent" title="Agent" footer={ACCESS_HINT}>
      <Switch label="Use my Bluesky account" hint={bluesky.connected ? `As @${bluesky.username}. At most ${bluesky.dailyLimit} clicks a day.` : 'Connect your Bluesky profile first.'} checked={bluesky.allowed} disabled={busy} onChange={next => void run(async () => setSending(await agentApi<AgentSending>('/agent/sending', { method: 'PATCH', body: { bluesky: next } })))} />
      <DisclosureRow summary={bluesky.appPassword ? 'Change app password' : 'Add an app password'}>
        <form className="form-sub" onSubmit={event => { event.preventDefault(); if (password.trim().length >= 8) void run(async () => {
        await api('/credentials/bluesky.appPassword', { method: 'PUT', body: { secret: password.trim() } });
        setPassword('');
        await load();
        announce('App password saved.');
      }); }}>
        <Field id="bluesky-app-password" label="Bluesky app password" hint={`${bluesky.appPassword ? 'Saved on this computer. The agent never sees it. Saving a new one replaces it.' : 'Make a new one just for this in Bluesky\'s settings, under App passwords. Turn on its direct message option only if you want the agent to read and send them. It is saved on this computer. The agent never sees it.'}${plainNote(keys)}`}>
          <input id="bluesky-app-password" type="password" autoComplete="off" spellCheck={false} value={password} onChange={event => setPassword(event.currentTarget.value)} />
        </Field>
        <ActionRow submit disabled={busy || password.trim().length < 8}>Save</ActionRow>
        {bluesky.appPassword && <ActionRow danger label="Remove app password" disabled={busy} onClick={() => void run(async () => { await api('/credentials/bluesky.appPassword', { method: 'DELETE' }); await load(); announce('App password removed.'); })}>Remove</ActionRow>}
        </form>
      </DisclosureRow>
    </Section>
  );
}

/** What a connection is doing, and what it holds. Every connection's page opens with this, so nobody has to work it out from a form. */
function Overview({ state, headline, problem, facts, action }: { state: 'on' | 'off' | 'problem'; headline: string; problem?: string | null; facts?: [string, string][]; action?: ReactNode }) {
  return (
    <Section>
      <StatusRow state={state}>{headline}</StatusRow>
      {problem && <p className="error-text" role="alert">{problem}</p>}
      {facts?.map(([label, value]) => <Row key={label} label={label}>{value}</Row>)}
      {action}
    </Section>
  );
}

const ITEM_NOUNS: Record<string, string> = { rss: 'article', podcast: 'episode', youtube: 'video', x: 'post', bluesky: 'post', mastodon: 'post' };
const storedFact = (stored: ItemTotals, noun: string) => stored.items ? `${plural(stored.items, noun)}, about ${sizeText(stored.bytes)}` : 'Nothing yet';
const collectedFact = (at: string | null | undefined) => at ? moment(at) : 'Not yet';
const nextFact = (at: string | null | undefined) => at ? moment(at) : 'When you ask';

/** When a section next runs, and what it holds. */
function useSection(section: SectionSchedule['id']) {
  const { sources, epoch, fail } = useApp();
  const [schedule, setSchedule] = useState<SectionSchedule | null>(null);
  const [stored, setStored] = useState<ItemTotals | null>(null);
  useEffect(() => {
    void Promise.all([api<Schedules>('/schedules'), api<RetentionStatus>('/retention')]).then(([schedules, retention]) => {
      setSchedule(schedules.sections.find(row => row.id === section) ?? null);
      setStored(retention.sections.find(row => row.id === section)?.stored ?? null);
    }).catch(fail);
  }, [epoch, fail, section, sources]);
  return { schedule, stored };
}

export function SectionOverview({ section, one, many, empty, action, stopped }: { section: SectionSchedule['id']; one: string; many?: string; empty: string; action?: ReactNode; stopped?: string }) {
  const { sources } = useApp();
  const { schedule, stored } = useSection(section);
  if (!schedule || !stored) return null;
  const rows = sources.filter(source => source.connectorId === section);
  if (!rows.length) return <Overview state="off" headline={empty} action={action} />;
  const active = rows.filter(source => source.enabled);
  const failed = active.filter(source => source.lastError);
  const paused = rows.length - active.length;
  const words = stopWords(section);
  const off = !schedule.effectiveHours.length;
  const collected = rows.map(source => source.lastSyncedAt ?? '').sort().at(-1);
  return (
    <Overview
      state={stopped ? 'off' : failed.length ? 'problem' : active.length && !off ? 'on' : 'off'}
      headline={stopped ?? (!active.length ? `${words.person ? 'Everyone here is quieted' : 'Everything here is paused'}, so nothing new is being collected.` : `${off ? 'Collecting only when you ask, from' : 'Collecting from'} ${plural(active.length, one, many)}.${paused ? ` ${paused.toLocaleString()} ${words.stopped.toLowerCase()}.` : ''}`)}
      problem={!stopped && failed.length ? `${failed[0]!.name}: ${failed[0]!.lastError}${failed.length > 1 ? ` And ${plural(failed.length - 1, 'other')}.` : ''}` : null}
      facts={[['Last refreshed', collectedFact(collected)], ['Next', stopped || !active.length ? 'Stopped' : nextFact(schedule.nextAt)], ['Stored', storedFact(stored, ITEM_NOUNS[section] ?? 'item')], ['Saved', stored.saved.toLocaleString()]]}
    />
  );
}

export function SourceOverview({ source }: { source: PublicSource }) {
  const { epoch, fail, sources } = useApp();
  const [schedule, setSchedule] = useState<SourceSchedule | null>(null);
  const [retention, setRetention] = useState<SourceRetention | null>(null);
  const path = `/sources/${encodeURIComponent(source.id)}`;
  useEffect(() => {
    void Promise.all([api<SourceSchedule>(`${path}/schedule`), api<SourceRetention>(`${path}/retention`)]).then(([next, kept]) => { setSchedule(next); setRetention(kept); }).catch(fail);
  }, [epoch, fail, path, sources]);
  if (!schedule || !retention) return null;
  const off = !schedule.effectiveHours.length;
  return (
    <Overview
      state={source.lastError ? 'problem' : source.enabled && !off ? 'on' : 'off'}
      headline={!source.enabled ? `${stopWords(source.connectorId).stopped}, so nothing new is being collected.` : schedule.shared ? 'Collected with everyone on X.' : off ? 'Collected only when you ask.' : 'Collected on a schedule.'}
      problem={source.lastError}
      facts={[['Last refreshed', collectedFact(source.lastSyncedAt)], ['Next', source.enabled ? nextFact(schedule.nextAt) : stopWords(source.connectorId).stopped], ['Stored', storedFact(retention.stored, ITEM_NOUNS[source.connectorId] ?? 'item')], ['Saved', retention.stored.saved.toLocaleString()]]}
    />
  );
}

/** The newest things a connection brought in. A page with no section to read links to each one's source. */
export function Latest({ path, read, onNavigate }: { path: string; read?: string; onNavigate?(): void }) {
  const { epoch, fail, navigate, closeSettings, sources } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => { void api<Page<Item>>(path).then(page => setItems(page.items)).catch(fail); }, [epoch, fail, path, sources]);
  if (!items.length) return null;
  return (
    <Section title="Latest" aside={read && <a href={`#${read}`} onClick={event => { event.preventDefault(); closeSettings(); onNavigate?.(); navigate(read); }}>See all</a>} list>
      {items.map(item => {
        const place = read ?? `source/${encodeURIComponent(item.sourceId)}`;
        // Opens the one that was clicked, and not just the list it's in.
        return (
          <li key={item.id} className="has-link">
            <a className="form-item" href={`#${place}`} onClick={event => { event.preventDefault(); closeSettings(); onNavigate?.(); navigate(place, { item: item.id }); }}>
              <span className="form-item-text">
                <strong>{item.title}</strong>
                <span>{item.sourceName} · {ago(item.publishedAt ?? item.fetchedAt)}</span>
              </span>
              <ChevronRight size={15} aria-hidden="true" />
            </a>
          </li>
        );
      })}
    </Section>
  );
}

const SECTION_NAMES: Record<string, string> = { rss: 'Websites', podcast: 'Podcasts', youtube: 'YouTube', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

export function SectionRefresh({ section, id, bare, onlyIfCustom, onSaved, idPrefix = '' }: { section: SectionSchedule['id']; id?: string; bare?: boolean; onlyIfCustom?: boolean; onSaved?(): Promise<void>; idPrefix?: string }) {
  const { announce, bumpEpoch, epoch, fail, loadSources } = useApp();
  const [schedule, setSchedule] = useState<SectionSchedule | null>(null);
  const [standard, setStandard] = useState<number[]>([]);
  const take = useCallback((all: Schedules) => { setStandard(all.default.hours); setSchedule(all.sections.find(row => row.id === section) ?? null); }, [section]);
  useEffect(() => { void api<Schedules>('/schedules').then(take).catch(fail); }, [epoch, fail, take]);
  if (!schedule) return null;
  if (onlyIfCustom && schedule.hours === null) return <div id={id ?? `settings-${section}-refresh`} aria-hidden="true" />;
  const postsPerCheck = schedule.postsPerCheck;
  const xExtraHint = postsPerCheck !== undefined
    ? (picked: readonly number[]) => picked.length
      ? `up to ${money((picked.length * postsPerCheck * X_POST_MOST_MICROS) / 10_000)} a day for posts and their pictures`
      : null
    : undefined;
  const editor = (
    <ScheduleEditor icon={Clock} id={`${idPrefix}refresh-${section}`} {...(section === 'podcast' ? { label: 'Check feeds' } : {})} hours={schedule.hours} inherited={standard} sameLabel="Same as default" canTurnOff nextAt={schedule.nextAt} extraHint={xExtraHint} onSave={async hours => {
      take(await api<Schedules>(`/schedules/sections/${section}`, { method: 'PUT', body: { hours } }));
      await Promise.all([loadSources(), onSaved?.()]);
      bumpEpoch();
      announce(`${SECTION_NAMES[section]} schedule saved.`);
    }} />
  );
  return bare ? editor : <Section id={id ?? `settings-${section}-refresh`} title="Refresh">{editor}</Section>;
}

export function SourceRefresh({ sourceId, onNavigate, idPrefix = '' }: { sourceId: string; onNavigate?(): void; idPrefix?: string }) {
  const { announce, epoch, fail, loadSources, openSettings } = useApp();
  const [schedule, setSchedule] = useState<SourceSchedule | null>(null);
  const path = `/sources/${encodeURIComponent(sourceId)}/schedule`;
  useEffect(() => { void api<SourceSchedule>(path).then(setSchedule).catch(fail); }, [epoch, fail, path]);
  if (!schedule) return null;
  return (
    <Section title="Refresh">
      {schedule.shared
        ? <p className="hint">Everyone on X refreshes together, as one request. Set this in <a href="#settings/accounts/x" onClick={event => { event.preventDefault(); onNavigate?.(); openSettings('account-x'); }}>Settings → X</a>.</p>
        : <ScheduleEditor icon={Clock} id={`${idPrefix}refresh-${sourceId}`} hours={schedule.hours} inherited={schedule.inheritedHours} sameLabel={`Same as ${SECTION_NAMES[schedule.section] ?? 'its section'}`} canTurnOff nextAt={schedule.nextAt} onSave={async hours => {
            setSchedule(await api<SourceSchedule>(path, { method: 'PUT', body: { hours } }));
        await loadSources();
            announce('Schedule saved.');
          }} />}
    </Section>
  );
}

const removedText = (removed: number) => removed ? `Removed ${plural(removed, 'stored item')}.` : 'Saved.';

export function SectionKeep({ section, id, bare, onlyIfCustom, idPrefix = '' }: { section: SectionSchedule['id']; id?: string; bare?: boolean; onlyIfCustom?: boolean; idPrefix?: string }) {
  const { announce, bumpEpoch, epoch, fail, loadSources, loadStatus } = useApp();
  const [status, setStatus] = useState<RetentionStatus | null>(null);
  useEffect(() => { void api<RetentionStatus>('/retention').then(setStatus).catch(fail); }, [epoch, fail]);
  const row = status?.sections.find(entry => entry.id === section);
  if (!status || !row || (onlyIfCustom && row.keep === null)) return null;
  const editor = (
    <KeepEditor icon={Archive} id={`${idPrefix}keep-${section}`} target={{ scope: 'section', section }} keep={row.keep} inherited={status.default.keep} sameLabel="Same as default" onSave={async (keep, removes, expectedAfter, allowKeepsLess) => {
      const next = await api<RetentionStatus & { removed: number }>(`/retention/sections/${section}`, { method: 'PUT', body: { keep, removes, expectedAfter, allowKeepsLess } });
      setStatus(next);
      await Promise.all([loadStatus(), loadSources()]);
      bumpEpoch();
      announce(removedText(next.removed));
    }} />
  );
  return bare ? editor : <Section id={id ?? `settings-${section}-keep`} title="Keep" footer={storedText(row.stored)}>{editor}</Section>;
}

export function SourceKeep({ sourceId, onNavigate, idPrefix = '' }: { sourceId: string; onNavigate?(): void; idPrefix?: string }) {
  const { announce, bumpEpoch, epoch, fail, loadSources, loadStatus, openSettings } = useApp();
  const [retention, setRetention] = useState<SourceRetention | null>(null);
  const path = `/sources/${encodeURIComponent(sourceId)}/retention`;
  useEffect(() => { void api<SourceRetention>(path).then(setRetention).catch(fail); }, [epoch, fail, path]);
  if (!retention) return null;
  return (
    <Section title={retention.section === 'podcast' ? 'Episode retention' : 'Keep'} footer={<>
      {retention.section === 'podcast' && <p>Removes old episode records and their transcripts, listening position, and audio together. Saved episodes and today’s selection stay. Use audio storage above to remove only downloads.</p>}
      <p>{storedText(retention.stored)}</p>
    </>}>
      {retention.shared
        ? <p className="hint">Everyone on X is one feed. Set this in <a href="#settings/accounts/x" onClick={event => { event.preventDefault(); onNavigate?.(); openSettings('account-x'); }}>Settings → X</a>.</p>
        : <KeepEditor icon={Archive} id={`${idPrefix}keep-${sourceId}`} target={{ scope: 'source', sourceId }} keep={retention.keep} inherited={retention.inheritedKeep} sameLabel={`Same as ${SECTION_NAMES[retention.section] ?? 'its section'}`} onSave={async (keep, removes, expectedAfter, allowKeepsLess) => {
            const next = await api<SourceRetention & { removed: number }>(path, { method: 'PUT', body: { keep, removes, expectedAfter, allowKeepsLess } });
            setRetention(next);
            await Promise.all([loadStatus(), loadSources()]);
            bumpEpoch();
            announce(removedText(next.removed));
          }} />}
    </Section>
  );
}

/** Collects one section now, whatever its schedule says. */
export function CollectNow({ section }: { section: 'rss' | 'podcast' | 'youtube' | 'bluesky' | 'mastodon' }) {
  const { refreshSection, refreshing, sources } = useApp();
  const none = !sources.some(source => source.connectorId === section && source.enabled);
  return (
    <button type="button" className="btn btn-small" disabled={refreshing || none} title={none ? 'Nothing here to refresh yet.' : undefined} onClick={() => void refreshSection(section, SECTION_NAMES[section]!)}>
      <RefreshCw size={13} className={refreshing ? 'spinning' : ''} />Refresh now
    </button>
  );
}

/** Asks first, because this takes what it collected with it. */
export function SourceRemove({ sourceId, name, back, onRemoved }: { sourceId: string; name: string; back: string; onRemoved?(): void }) {
  const { announce, fail, loadSources, loadStatus, navigate } = useApp();
  const [removal, setRemoval] = useState<SourceRemoval | null>(null);
  const [busy, run] = useTask();
  const path = `/sources/${encodeURIComponent(sourceId)}`;
  const look = () => api<SourceRemoval>(`${path}/removal`).then(setRemoval);
  return (
    <Section title="Remove" footer={removal ? undefined : 'Pausing keeps what it collected. Removing takes that with it, except what you saved.'}>
      {removal ? <>
        <div className="keep-warning" role="status">
          <p>Removes {plural(removal.removes, 'stored item')} from this library, and stops collecting from {name}.{removal.saved ? ` ${plural(removal.saved, 'saved item')} stay${removal.saved === 1 ? 's' : ''}.` : ''}</p>
          <p>This can't be undone here. Adding it again starts fresh.{removal.managedBy ? ' It stays on your account, and won\'t come back from there unless you add it again.' : ''}{removal.backupFirst ? ' A backup of the whole library is made first.' : ''}{removal.paidPosts ? ' X posts cost money to collect.' : ''}</p>
        </div>
        <div className="form-buttons">
          <button type="button" className="btn" disabled={busy} onClick={() => setRemoval(null)}>Cancel</button>
          <button type="button" className="btn btn-remove" disabled={busy} onClick={() => void run(async () => {
            try {
              const { removed } = await api<{ removed: number }>(`${path}/remove`, { method: 'POST', body: { removes: removal.removes } });
              await Promise.all([loadSources(), loadStatus()]);
              announce(`Removed ${name}, and ${plural(removed, 'stored item')}.`);
              if (onRemoved) onRemoved();
              else navigate(back, { replace: true });
            } catch (error) { await look(); throw error; }
          })}>Remove {name}</button>
        </div>
      </> : <ActionRow danger onClick={() => void look().catch(fail)}>Remove this source</ActionRow>}
    </Section>
  );
}

/** Everyone a section collects from, folded into one row that says how many, and what needs a look. */
function ListFold({ id, title, count, notes, find, hint, children }: { id?: string; title: string; count: number; notes: (string | false)[]; find?: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <Section id={id}>
      <DisclosureRow summary={<Folded title={title} detail={[count.toLocaleString(), ...notes.filter(Boolean)].join(' · ')} />}>
        {hint && <p className="hint">{hint}</p>}
        {find && <div className="form-find">{find}</div>}
        <ul className="form-sub">{children}</ul>
      </DisclosureRow>
    </Section>
  );
}

/** Someone a section collects from: a person or channel with their own page, plus quick inline removal. */
export function ChildList({ title, connectorId, parent, embedded }: { title: string; connectorId: string; parent: string; embedded?: boolean }) {
  const { announce, fail, loadSources, loadStatus, sources, openSourceSettings } = useApp();
  const [filter, setFilter] = useState('');
  const [confirming, setConfirming] = useState<{ id: string; removal: SourceRemoval } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const children = useMemo(() => sources.filter(source => source.connectorId === connectorId), [connectorId, sources]);
  const shown = children.filter(source => {
    const query = filter.trim().toLowerCase();
    return !query || source.name.toLowerCase().includes(query) || (source.folder ?? '').toLowerCase().includes(query);
  });

  const askRemove = async (source: PublicSource) => {
    if (busyId) return;
    setBusyId(source.id);
    try {
      const removal = await api<SourceRemoval>(`/sources/${encodeURIComponent(source.id)}/removal`);
      setConfirming({ id: source.id, removal });
    } catch (error) {
      fail(error);
    } finally {
      setBusyId(null);
    }
  };

  const finishRemove = async (source: PublicSource, removes: number) => {
    if (busyId) return;
    setBusyId(source.id);
    try {
      const { removed } = await api<{ removed: number }>(`/sources/${encodeURIComponent(source.id)}/remove`, {
        method: 'POST',
        body: { removes },
      });
      setConfirming(null);
      await Promise.all([loadSources(), loadStatus()]);
      announce(removed ? `Removed ${source.name}, and ${plural(removed, 'stored item')}.` : `Removed ${source.name}.`);
    } catch (error) {
      fail(error);
      try {
        const removal = await api<SourceRemoval>(`/sources/${encodeURIComponent(source.id)}/removal`);
        setConfirming({ id: source.id, removal });
      } catch {
        setConfirming(null);
      }
    } finally {
      setBusyId(null);
    }
  };

  const stopped = children.filter(source => !source.enabled).length;
  const failed = children.filter(source => source.enabled && source.lastError).length;
  return (
    <ListFold title={title} count={children.length} notes={[stopped > 0 && `${stopped.toLocaleString()} ${stopWords(connectorId).stopped.toLowerCase()}`, failed > 0 && `${failed.toLocaleString()} failed`]} find={children.length > 8 && <SearchBox value={filter} onChange={setFilter} placeholder="Find" />}>
      {shown.map(source => {
        const activeConfirm = confirming?.id === source.id ? confirming.removal : null;
        if (activeConfirm) {
          return (
            <li key={source.id} className="form-item child-remove-confirm" role="status">
              <span className="form-item-text">
                <strong>Remove {source.name}?</strong>
                <span>
                  {activeConfirm.removes > 0
                    ? `Removes ${plural(activeConfirm.removes, 'stored item')}${activeConfirm.saved ? ` (${plural(activeConfirm.saved, 'saved item')} stay)` : ''}.`
                    : 'No stored items will be removed.'}
                </span>
              </span>
              <div className="actions">
                <button type="button" className="btn btn-small" disabled={busyId === source.id} onClick={() => setConfirming(null)}>Cancel</button>
                <button type="button" className="btn btn-small btn-remove" disabled={busyId === source.id} onClick={() => void finishRemove(source, activeConfirm.removes)}>
                  {busyId === source.id ? 'Removing…' : 'Remove'}
                </button>
              </div>
            </li>
          );
        }
        return (
          <li key={source.id} className="has-link has-face child-list-row">
            <a
              className={`form-item${source.enabled ? '' : ' is-paused'}`}
              href={`#connection/source/${encodeURIComponent(source.id)}?from=${parent}`}
              onClick={embedded ? event => { event.preventDefault(); openSourceSettings(source.id); } : undefined}
            >
              <Face src={source.avatarUrl ? sourceAvatar(source.id) : null} name={source.name} />
              <span className="form-item-text"><strong>{source.name}</strong><span>{source.folder ? `${source.folder} · ` : ''}{source.lastError ? 'Last refresh failed' : refreshedText(source.lastSyncedAt)}</span></span>
              {!source.enabled && <span className="person-state">{stopWords(source.connectorId).stopped}</span>}
              <ChevronRight size={15} aria-hidden="true" />
            </a>
            <button
              type="button"
              className="icon-btn child-remove-btn"
              disabled={busyId === source.id}
              aria-label={`Remove ${source.name}`}
              title={`Remove ${source.name}`}
              onClick={() => void askRemove(source)}
            >
              <Trash2 size={14} />
            </button>
          </li>
        );
      })}
    </ListFold>
  );
}

type XSettingsPatch = Partial<XSettings> & { favorite?: { id: string; value: boolean }; activateFollows?: boolean; expectedRevision?: string };

const terms = (value: string) => [...new Set(value.split(',').map(term => term.trim()).filter(Boolean))];

/** What decides the order of X's posts, and nothing to do with what it costs. */
function WhatYouSee({ settings, onSave }: { settings: XSettings; onSave(changes: XSettingsPatch): Promise<void> }) {
  const [startsOpen] = useState(Boolean(settings.interests.length || settings.mutedWords.length));
  return (
    <Section id="settings-x-view" title="What you see" footer="Newer posts come first, with a boost for your favorites and these topics, and a mix of people so no one fills the list. Likes and views don't count. You can also ask the agent, such as “hide posts about elections on X” or “quiet @someone”, and it changes this for you, with Undo.">
      <DisclosureRow summary="Topics and hidden words" open={startsOpen}>
        <Field id="x-interests" label="Show these topics first" hint="Separate them with commas, up to 20."><SavedInput id="x-interests" value={settings.interests.join(', ')} maxLength={1200} onSave={next => onSave({ interests: terms(next) })} /></Field>
        <Field id="x-muted" label="Hide posts with these words" hint="Separate them with commas, up to 30. Hidden posts stay stored."><SavedInput id="x-muted" value={settings.mutedWords.join(', ')} maxLength={1800} onSave={next => onSave({ mutedWords: terms(next) })} /></Field>
      </DisclosureRow>
    </Section>
  );
}

/** Whether posts are being collected, how often, and what that can cost, all in one place. */
function Collecting({ page, canStart, onSave, onChanged, onScheduled }: { page: XFeedPage; canStart: boolean; onSave(changes: XSettingsPatch, message?: string): Promise<void>; onChanged(next: XRefreshResult): Promise<void>; onScheduled(): Promise<void> }) {
  const [busy, run] = useTask();
  const { settings, budget } = page;
  const followCheck = page.account.followCheck;
  const active = page.people.filter(person => person.enabled).length;
  const allowance = settings.dailyBudgetCents || 100;
  const [editingCustom, setEditingCustom] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  useEffect(() => { setEditingCustom(false); setCustomError(null); }, [allowance]);
  const used = budget.accountingUnavailable ? 100 : (budget.limitCents ? Math.min(100, budget.usedOrReservedCents / budget.limitCents * 100) : 0);
  // New follows start paused, so collecting can be on with nobody to collect from. That still needs a way to start.
  const running = settings.enabled && active > 0;
  const options = [...new Set([50, 100, 500, 1000, 2500, 10000, allowance])].sort((a, b) => a - b);
  const allowanceRows = (
    <>
      <Row label="Daily allowance" icon={CircleDollarSign} htmlFor="x-budget">
        <select
          id="x-budget"
          value={editingCustom ? 'custom' : String(allowance)}
          disabled={busy}
          onChange={event => {
            const raw = event.currentTarget.value;
            if (raw === 'custom') {
              setCustomDraft((allowance / 100).toFixed(2));
              setCustomError(null);
              setEditingCustom(true);
              return;
            }
            setEditingCustom(false);
            setCustomError(null);
            const next = Number(raw);
            void run(() => onSave({ dailyBudgetCents: next, ...(page.settingsRevision ? { expectedRevision: page.settingsRevision } : {}) }, 'Daily allowance saved.'));
          }}
        >
          {options.map(value => <option key={value} value={String(value)}>{money(value)} a day</option>)}
          <option value="custom">Custom…</option>
        </select>
      </Row>
      {editingCustom && (
        <form
          className="form-row has-icon x-budget-custom"
          onSubmit={event => {
            event.preventDefault();
            const cents = parseDailyAllowanceCents(customDraft);
            if (cents === null) { setCustomError('Enter an amount from $0.01 to $100.00.'); return; }
            setCustomError(null);
            void run(async () => {
              await onSave({ dailyBudgetCents: cents, ...(page.settingsRevision ? { expectedRevision: page.settingsRevision } : {}) }, 'Daily allowance saved.');
              setEditingCustom(false);
            });
          }}
        >
          <div className="form-label">
            <label htmlFor="x-budget-custom">Custom amount</label>
            <span className={customError ? 'error-text' : 'hint'}>{customError ?? 'Any amount from $0.01 to $100.00 a day.'}</span>
          </div>
          <div className="form-value x-budget-custom-controls">
            <span className="x-budget-dollar" aria-hidden="true">$</span>
            <input
              id="x-budget-custom"
              type="text"
              inputMode="decimal"
              placeholder={(allowance / 100).toFixed(2)}
              value={customDraft}
              disabled={busy}
              autoFocus
              onChange={event => { setCustomDraft(event.currentTarget.value); setCustomError(null); }}
            />
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>Save</button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => { setEditingCustom(false); setCustomError(null); }}>Cancel</button>
          </div>
        </form>
      )}
    </>
  );
  return (
    <Section id="settings-x-collecting" title="Collecting" footer={running
      ? "The most you'll pay X for posts in a day, including anything the agent does on your account. A check reads at most 50 posts, so a busy timeline can leave gaps. Checking who you follow is billed separately. X's billing console has the real total."
      : `Posts aren't being collected, so X isn't charging for them. Collecting reads one shared timeline of the ${plural(page.people.length, 'person', 'people')} you follow, up to 50 recent posts at a time, so a busy timeline can leave gaps. You can pause anyone afterward.${followCheck ? ` While this is on, the schedule also checks who you follow every week, billed separately, at most ${moneyMicros(followCheck.mostMicros)} a check.` : ''}`}>
      {running ? <>
        <SectionRefresh section="x" bare onSaved={onScheduled} />
        {allowanceRows}
        <div className="form-meter">
          <div className="meter" role="img" aria-label={budget.accountingUnavailable ? `${money(budget.usedOrReservedCents)} recorded today; spending ledger unverified` : `${money(budget.usedOrReservedCents)} of ${money(budget.limitCents)} used today`}><i style={{ width: `${used}%` }} /></div>
          <p className="hint">{budget.accountingUnavailable
            ? `${money(budget.usedOrReservedCents)} recorded today; today's spending ledger could not be verified, so paid X reads are paused for today.`
            : `${money(budget.usedOrReservedCents)} of ${money(budget.limitCents)} spent today, enough for up to ${budget.remainingPosts.toLocaleString()} more posts, fewer with pictures.`}</p>
        </div>
        <ActionRow disabled={busy} onClick={() => void run(() => onSave({ enabled: false }, 'X collection stopped.'))}>Stop collecting</ActionRow>
      </> : <>
        {!canStart && <p className="hint">Collecting can only be started on the computer running fn internet.</p>}
        {canStart && <>
          <SectionRefresh section="x" bare onSaved={onScheduled} />
          {allowanceRows}
          <ActionRow disabled={busy || !page.people.length} onClick={() => void run(async () => {
            // New follows start paused, so the first start includes them. After that, who you paused stays paused.
            await onSave({ enabled: true, dailyBudgetCents: allowance, activateFollows: active === 0, ...(page.settingsRevision ? { expectedRevision: page.settingsRevision } : {}) }, 'X collection started.');
            await onChanged(await api<XRefreshResult>('/x/feed/refresh', { method: 'POST', body: {} }));
          })}>Start collecting, up to {money(allowance)} a day</ActionRow>
        </>}
      </>}
    </Section>
  );
}

function Person({ person, favorite, onSave, onChanged, embedded }: { person: XPerson; favorite: boolean; onSave(changes: XSettingsPatch): Promise<void>; onChanged(): Promise<void>; embedded?: boolean }) {
  const { announce, loadStatus, loadSources, openSourceSettings } = useApp();
  const [busy, run] = useTask();
  return (
    <li className={`form-item has-face${person.enabled ? '' : ' is-paused'}`}>
      <Face src={person.avatarUrl ? sourceAvatar(person.id) : null} name={person.name} />
      <a className="person-name" href={`#connection/source/${encodeURIComponent(person.id)}?from=x`} onClick={embedded ? event => { event.preventDefault(); openSourceSettings(person.id); } : undefined}><strong>{person.name}</strong><span>@{person.username}</span></a>
      <span className="person-state">{person.enabled ? 'Collecting' : 'Quieted'}</span>
      <button type="button" className={`icon-btn${favorite ? ' is-on' : ''}`} disabled={busy} aria-pressed={favorite} aria-label={`${favorite ? 'Remove favorite' : 'Favorite'}: ${person.name}`} title="Favorite" onClick={() => void run(() => onSave({ favorite: { id: person.id, value: !favorite } }))}><Star size={15} fill={favorite ? 'currentColor' : 'none'} /></button>
      <button type="button" className="btn btn-small" disabled={busy} aria-pressed={!person.enabled} aria-label={`Quiet ${person.name}`} title={person.enabled ? 'Leave their posts out. Nothing changes on X.' : 'Show their posts again'} onClick={() => void run(async () => {
        await api(`/sources/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { enabled: !person.enabled } });
        await Promise.all([onChanged(), loadStatus(), loadSources()]);
        announce(stopWords('x').said(person.name, !person.enabled));
      })}>{person.enabled ? 'Quiet' : <><Check size={13} />Quieted</>}</button>
    </li>
  );
}

export function XPage({ embedded }: { embedded?: boolean } = {}) {
  const { announce, bumpEpoch, loadStatus, loadSources } = useApp();
  const { data: page, reload } = usePage<XFeedPage>('/x/feed?limit=1');
  const [account, loadAccount] = useAccount('x');
  const [peopleQuery, setPeopleQuery] = useState('');
  const [result, setResult] = useState<XRefreshResult | null>(null);
  const [collecting, collect] = useTask();
  const people = useMemo(() => (page?.people ?? []).filter(person => `${person.name} ${person.username}`.toLowerCase().includes(peopleQuery.toLowerCase())), [page?.people, peopleQuery]);
  // Serialize scoped PATCH updates so each control sends only its own field and a failure never poisons neighboring edits.
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const saveSettings = (changes: XSettingsPatch, message = 'Saved.') => {
    const next = saveQueue.current.catch(() => {}).then(async () => {
      try {
        await api('/x/feed/settings', { method: 'PATCH', body: changes });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'stale') {
          await Promise.all([reload(), loadStatus(), loadAccount()]).catch(() => {});
        }
        throw error;
      }
      // Stopping collection also stops the follow check that the account section describes.
      await Promise.all([reload(), loadStatus(), loadAccount()]);
      bumpEpoch();
      announce(message);
    });
    saveQueue.current = next;
    return next;
  };
  const onChanged = async () => { await Promise.all([loadAccount(), reload()]); bumpEpoch(); };
  const connected = Boolean(page?.account.connected);
  const active = page?.people.filter(person => person.enabled).length ?? 0;
  const hasPeople = Boolean(page?.people.length);
  const { schedule, stored } = useSection('x');
  // Keyed, so the account keeps what it's showing when people arrive and it moves to the end.
  const accountGroup = account && <AccountCard key="account" account={account} onChanged={onChanged}>{!account.connected && <KeyInstead id="x.bearerToken" summaryDetail="Optional, instead of OAuth" />}</AccountCard>;
  const agentGroup = connected && <XAccess key="agent" />;
  // An old failure says when it happened, and once collection is off it's a fact about the past rather than a problem now.
  const lastFailure = page?.lastError ? `${page.lastError}${page.lastAttemptAt ? ` Last tried ${moment(page.lastAttemptAt)}.` : ''}` : null;
  const problem = result?.status === 'error' ? refreshMessage(result) : page?.settings.enabled ? lastFailure : null;
  return (
    <DetailPage
      title="X"
      embedded={embedded}
      status={connected ? `@${page!.account.account?.username}` : 'Not connected'}
      actions={connected && page && hasPeople ? <>
        <ReadLink hash="x" />
        <button type="button" className="btn btn-small" disabled={collecting || !page.settings.enabled || active === 0} title={!page.settings.enabled ? 'Start collecting first, below.' : active === 0 ? 'Everyone is quieted.' : undefined} onClick={() => void collect(async () => {
          const next = await api<XRefreshResult>('/x/feed/refresh', { method: 'POST', body: {} });
          setResult(next);
          await reload();
          await loadStatus();
          announce(refreshMessage(next));
        })}><RefreshCw size={13} className={collecting ? 'spinning' : ''} />Refresh now</button>
      </> : undefined}
    >
      {page && !connected && <Overview state="off" headline={account?.builtInApp ? 'Not connected. Sign in with X below to collect from the people you follow.' : 'Not connected. Connect your X account below to collect from the people you follow.'} />}
      {page && connected && !hasPeople && <Overview state="off" headline="Connected, but nobody is here to collect from yet. Under Account below, check who you follow, which X charges for." problem={problem} />}
      {page && connected && hasPeople && stored && <Overview
        state={problem ? 'problem' : page.settings.enabled && active ? 'on' : 'off'}
        headline={!page.settings.enabled ? "Not collecting, so X isn't charging for posts." : !active ? 'Everyone is quieted, so nothing is being collected.' : `Collecting from ${plural(active, 'person', 'people')}, through one shared timeline.`}
        problem={problem}
        facts={[['Last refreshed', collectedFact(page.lastCheckedAt)],
          ...(!page.settings.enabled && page.lastError && page.lastAttemptAt ? [['Last tried', `${moment(page.lastAttemptAt)}, didn't finish`] as [string, string]] : []),
          ['Next', page.settings.enabled && active ? nextFact(schedule?.nextAt) : 'Stopped'], ['Spent today', page.budget.accountingUnavailable ? `${money(page.budget.usedOrReservedCents)} recorded (ledger unverified)` : `${money(page.budget.usedOrReservedCents)} of ${money(page.budget.limitCents)}`], ['Stored', storedFact(stored, 'post')]]}
      />}
      {page && connected && hasPeople ? <>
        <Latest path="/x/feed?mode=latest&limit=3" read="x" />
        <Collecting page={page} canStart={account?.onThisComputer !== false} onSave={saveSettings} onScheduled={loadAccount} onChanged={async next => {
          setResult(next);
          await Promise.all([reload(), loadStatus(), loadSources(), loadAccount()]);
          announce(refreshMessage(next));
        }} />
        <WhatYouSee settings={page.settings} onSave={changes => saveSettings(changes)} />
        <ListFold id="settings-x-people" title="People" count={page.people.length} notes={[active < page.people.length && `${(page.people.length - active).toLocaleString()} quieted`]} find={page.people.length > 8 && <SearchBox value={peopleQuery} onChange={setPeopleQuery} placeholder="Find a person" />}
          hint="Star someone to move their posts up. Quieting hides someone's posts and keeps what's stored. It doesn't lower what you pay X, because everyone arrives in one shared request.">
          {people.map(person => <Person key={person.id} person={person} favorite={page.settings.favorites.includes(person.id)} onSave={changes => saveSettings(changes)} onChanged={reload} embedded={embedded} />)}
        </ListFold>
        <SectionKeep section="x" id="settings-x-keep" />
      </> : <>
        <SectionRefresh section="x" id="settings-x-collecting" onlyIfCustom />
        <SectionKeep section="x" id="settings-x-keep" onlyIfCustom />
      </>}
      {hasPeople ? [agentGroup, accountGroup] : [accountGroup, agentGroup]}
    </DetailPage>
  );
}

/** A key that can stand in for signing in. Once signed in it has no use, so it stays out of the way. */
function KeyInstead({ id, summaryDetail, onSaved }: { id: string; summaryDetail: string; onSaved?(): Promise<void> }) {
  const { fail } = useApp();
  const [requirement, setRequirement] = useState<ConnectorInfo['credentials'][number] | null>(null);
  const load = useCallback(async () => {
    const { items } = await api<{ items: ConnectorInfo[] }>('/connectors');
    setRequirement(items.flatMap(connector => connector.credentials).find(entry => entry.id === id) ?? null);
  }, [id]);
  useEffect(() => { void load().catch(fail); }, [fail, load]);
  return requirement ? <ApiKey requirement={requirement} summaryDetail={summaryDetail} onSaved={async () => { await load(); await onSaved?.(); }} /> : null;
}

export function YouTubeTakeoutImport({ onChanged }: { onChanged?(): Promise<void> } = {}) {
  const { announce, loadSources, loadStatus } = useApp();
  const [parsed, setParsed] = useState<ParsedYouTubeCsv | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ added: number; existing: number } | null>(null);
  const [busy, run] = useTask();

  const choose = async (file: File | undefined) => {
    setParsed(null);
    setError(null);
    setOutcome(null);
    if (!file) return;
    try {
      const text = await readYouTubeTakeoutFile(file);
      setParsed(parseYouTubeSubscriptionsCsv(text));
    } catch (caught) {
      setError((caught as Error).message);
    }
  };

  const importChannels = () => void run(async () => {
    if (!parsed) return;
    setError(null);
    setOutcome(null);
    try {
      const result = await importYouTubeChannels(parsed.channels);
      setOutcome(result);
      setParsed(null);
      if (result.added > 0) await Promise.all([loadSources(), loadStatus(), onChanged?.()]);
      announce(result.added ? `${plural(result.added, 'YouTube channel')} added.` : 'Every channel in that file is already in your library.');
    } catch (caught) {
      setError((caught as Error).message);
      if ((caught as { added?: number }).added) await Promise.all([loadSources(), loadStatus(), onChanged?.()]);
    }
  });

  return (
    <Section id="settings-youtube-import" title="Import from Google Takeout" footer="This opens Google Takeout with only YouTube selected. Click All YouTube data included, click Deselect all, check only subscriptions, then click Next step and Create export. Wait a few minutes for Google's email, then choose the Takeout .zip or subscriptions.csv here. Channels collect through public feeds with no Google account or API key.">
      <LinkRow url="https://takeout.google.com/takeout/custom/youtube">Open Google Takeout (YouTube)</LinkRow>
      <Row label="Takeout .zip or subscriptions.csv" htmlFor="youtube-takeout-csv" stacked>
        <input id="youtube-takeout-csv" type="file" accept=".csv,.zip,text/csv,application/zip,application/x-zip-compressed" disabled={busy} onChange={event => { void choose(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
      </Row>
      {parsed && <>
        <StatusRow state="off">{plural(parsed.channels.length, 'channel')} ready{parsed.repeated ? ` · ${parsed.repeated} repeated in file` : ''}{parsed.skipped ? ` · ${parsed.skipped} skipped` : ''}</StatusRow>
        <ActionRow disabled={busy} onClick={importChannels}>{busy ? 'Importing…' : `Import ${plural(parsed.channels.length, 'channel')}`}</ActionRow>
      </>}
      {outcome && <StatusRow state="on">{outcome.added} added · {outcome.existing} already in your library</StatusRow>}
      {error && <StatusRow state="problem">{error}</StatusRow>}
    </Section>
  );
}

export function YouTubePage({ embedded }: { embedded?: boolean } = {}) {
  const { bumpEpoch, epoch, sources, openConnections } = useApp();
  const [account, load] = useAccount('youtube');
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const loadKey = useCallback(async () => {
    try {
      const { items } = await api<{ items: ConnectorInfo[] }>('/connectors');
      setApiKeySaved(Boolean(items.flatMap(c => c.credentials).find(entry => entry.id === 'youtube.apiKey')?.configured));
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { void loadKey(); }, [epoch, loadKey]);
  const onChanged = useCallback(async () => { await Promise.all([load(), loadKey()]); bumpEpoch(); }, [bumpEpoch, load, loadKey]);
  const has = sources.some(source => source.connectorId === 'youtube');
  const status = account?.connected
    ? `Connected as ${account.account?.name ?? 'your account'}`
    : apiKeySaved
      ? 'Using YouTube Data API key'
      : has
        ? 'Public channel feeds'
        : 'Not connected';
  return (
    <DetailPage title="YouTube" embedded={embedded} status={status} actions={has ? <><ReadLink hash="youtube" /><CollectNow section="youtube" /></> : undefined}>
      <SectionOverview section="youtube" one="channel" empty="No channels yet. Import subscriptions.csv from Google Takeout below, connect your account, or add a channel from Connections." action={<ActionRow onClick={() => openConnections('youtube')}>Add a channel</ActionRow>} />
      {has ? <>
        <Latest path="/items?connectorId=youtube&limit=3" read="youtube" />
        <SectionRefresh section="youtube" />
        <SectionKeep section="youtube" />
        <ChildList title="Channels" connectorId="youtube" parent="youtube" embedded={embedded} />
      </> : <>
        <SectionRefresh section="youtube" onlyIfCustom />
        <SectionKeep section="youtube" onlyIfCustom />
      </>}
      {account?.onThisComputer !== false && <YouTubeTakeoutImport />}
      {account && (
        <AccountCard account={account} apiKeyConfigured={apiKeySaved} onChanged={onChanged}>
          {!account.connected && <KeyInstead id="youtube.apiKey" summaryDetail="Optional, instead of Google sign-in" onSaved={onChanged} />}
        </AccountCard>
      )}
    </DetailPage>
  );
}

/** `onNavigate` runs before a reading link opens a place in the app, as setup uses to set itself aside. */
export function BlueskyPage({ embedded, onNavigate }: { embedded?: boolean; onNavigate?(): void } = {}) {
  const { bumpEpoch, epoch, fail, sources } = useApp();
  const [account, setAccount] = useState<BlueskyStatus | null>(null);
  const load = useCallback(async () => {
    try { setAccount(await api<BlueskyStatus>('/bluesky/connection')); } catch (error) { fail(error); }
  }, [fail]);
  const onChanged = useCallback(async () => { await load(); bumpEpoch(); }, [bumpEpoch, load]);
  useEffect(() => { void load(); }, [load, epoch]);
  const connected = Boolean(account?.connected);
  const has = sources.some(source => source.connectorId === 'bluesky');
  const accountGroup = account && <BlueskyCard account={account} onChanged={onChanged} />;
  return (
    <DetailPage title="Bluesky" embedded={embedded} status={connected ? `@${account?.account?.username}` : 'Not connected'} actions={has ? <><ReadLink hash="bluesky" onNavigate={onNavigate} /><CollectNow section="bluesky" /></> : undefined}>
      {account && !connected && !has && <Overview state="off" headline="Not connected. Enter your Bluesky handle below to collect from the people you follow. No password or key is needed." />}
      {(connected || has) && <SectionOverview section="bluesky" one="person" many="people" empty="Connected, but nobody is here to collect from yet. Under Account below, check who you follow." />}
      {has ? <>
        <Latest path="/items?connectorId=bluesky&limit=3" read="bluesky" onNavigate={onNavigate} />
        <SectionRefresh section="bluesky" />
        <SectionKeep section="bluesky" />
        <ChildList title="People" connectorId="bluesky" parent="bluesky" embedded={embedded} />
      </> : <>
        <SectionRefresh section="bluesky" onlyIfCustom />
        <SectionKeep section="bluesky" onlyIfCustom />
      </>}
      {!has && accountGroup}
      {connected && <BlueskyAccess />}
      <StarterPacks />
      {has && accountGroup}
    </DetailPage>
  );
}

const TOKEN_HINT = 'On your server, go to Preferences, Development, New application, and allow read and write. Copy "Your access token" here. It is saved on this computer. The agent never sees it.';

/** Collecting starts here rather than at Connect, because connecting is also how the agent gets to use the account. */
function MastodonFollows({ account, onChanged }: { account: MastodonStatus; onChanged(): Promise<void> }) {
  const { announce, loadStatus, loadSources } = useApp();
  const [busy, run] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  const checked = account.reconciliation.lastCheckedAt;
  return (
    <>
      <p className="hint">{checked ? `${account.followingCount} follows · ${account.includedSources} included · checked ${moment(checked)}` : 'Check who you follow to start collecting from them. This costs nothing.'}</p>
      {(problem ?? account.reconciliation.lastError) && <p className="error-text" role="alert">{problem ?? account.reconciliation.lastError}</p>}
      {checked
        ? <ActionRow disabled={busy} onClick={() => void run(async () => {
            const value = await api<AccountReconcileResult>('/mastodon/reconcile', { method: 'POST', body: {} });
            setProblem(value.status === 'error' ? value.error ?? 'The check did not finish.' : null);
            await Promise.all([onChanged(), loadStatus(), loadSources()]);
            announce(value.status === 'error' ? 'Mastodon did not finish.' : value.status === 'skipped' ? 'No check was due.' : `${value.total} follows checked · ${value.added} added · ${value.removed} removed.`);
          })}>{busy ? 'Checking…' : 'Check follows'}</ActionRow>
        : <ActionRow disabled={busy} onClick={() => void run(async () => {
            const value = await api<{ inserted: number; account: AccountReconcileResult }>('/mastodon/refresh', { method: 'POST', body: {} });
            setProblem(value.account.status === 'error' ? value.account.error ?? 'The check did not finish.' : null);
            await Promise.all([onChanged(), loadStatus(), loadSources()]);
            announce(value.account.status === 'error' ? 'Mastodon did not finish.' : `${value.account.total} follows checked · ${plural(value.inserted, 'new post')}.`);
          })}>{busy ? 'Collecting…' : 'Start collecting'}</ActionRow>}
    </>
  );
}

export function MastodonPage({ embedded, onNavigate }: { embedded?: boolean; onNavigate?(): void } = {}) {
  const { announce, bumpEpoch, keys, epoch, fail, loadSources, loadStatus, sources } = useApp();
  const { sending, setSending, load } = useSending();
  const [account, setAccount] = useState<MastodonStatus | null>(null);
  const loadAccount = useCallback(async () => {
    try { setAccount(await api<MastodonStatus>('/mastodon/connection')); } catch (error) { fail(error); }
  }, [fail]);
  const onChanged = useCallback(async () => { await loadAccount(); bumpEpoch(); }, [bumpEpoch, loadAccount]);
  useEffect(() => { void loadAccount(); }, [loadAccount, epoch]);
  const [server, setServer] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, run] = useTask();
  const mastodon = sending?.mastodon;
  const chosen = server ?? mastodon?.instance ?? '';
  const connected = Boolean(account?.connected);
  const has = sources.some(source => source.connectorId === 'mastodon');
  const form = mastodon && (
    <form className="form-sub" noValidate onSubmit={event => {
      event.preventDefault();
      // A button that ignores a click looks broken, so it always answers and says what's missing.
      const needed = !chosen.trim() ? 'Enter the name of your Mastodon server.' : !token.trim() && !mastodon.accessToken ? 'Paste your access token.' : null;
      setMissing(needed);
      if (needed) return;
      void run(async () => {
      if (token.trim()) await api('/credentials/mastodon.accessToken', { method: 'PUT', body: { secret: token.trim() } });
      setToken('');
      try {
        setSending(await agentApi<AgentSending>('/agent/sending/mastodon', { method: 'POST', body: { instance: chosen.trim() } }));
        setServer(null);
        announce('Mastodon connected.');
      } finally {
        // Saving a token disconnects the account until it's checked, and connecting another pauses this one's people.
        await Promise.all([load(), loadAccount(), loadSources(), loadStatus()]);
        bumpEpoch();
      }
    }); }}>
      <Field id="mastodon-server" label="Mastodon server" hint="The name of your server, such as mastodon.social.">
        <input id="mastodon-server" autoComplete="off" spellCheck={false} value={chosen} onChange={event => { setServer(event.currentTarget.value); setMissing(null); }} />
      </Field>
      <Field id="mastodon-token" label="Mastodon access token" hint={`${mastodon.accessToken ? 'Saved on this computer. The agent never sees it. Saving a new one replaces it, and it is checked again before anything uses it.' : TOKEN_HINT}${plainNote(keys)}`}>
        <input id="mastodon-token" type="password" autoComplete="off" spellCheck={false} value={token} onChange={event => { setToken(event.currentTarget.value); setMissing(null); }} />
      </Field>
      {missing && <p className="error-text" role="alert">{missing}</p>}
      <ActionRow submit disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</ActionRow>
      {mastodon.accessToken && <ActionRow danger disabled={busy} onClick={() => void run(async () => { await api('/credentials/mastodon.accessToken', { method: 'DELETE' }); await Promise.all([load(), loadAccount(), loadStatus()]); bumpEpoch(); announce('Access token removed.'); })}>Remove token</ActionRow>}
    </form>
  );
  const accountGroup = (connected || form) && (
    <Section id="settings-mastodon-account" title="Account" footer={connected && account ? 'Collecting reads public posts through your server. Followers-only posts and direct messages stay there.' : undefined}>
      {connected && account && <MastodonFollows account={account} onChanged={onChanged} />}
      {form && (connected ? <DisclosureRow summary="Change account or token">{form}</DisclosureRow> : form)}
    </Section>
  );
  return (
    <DetailPage title="Mastodon" embedded={embedded} status={connected ? `@${account?.account?.username}` : 'Not connected'} actions={has ? <><ReadLink hash="mastodon" onNavigate={onNavigate} />{connected && <CollectNow section="mastodon" />}</> : undefined}>
      {account && !connected && !has && <Overview state="off" headline={sending ? 'Not connected. Add your access token below to collect from the people you follow.' : 'Not connected. This can only be set up on the computer running fn internet.'} />}
      {(connected || has) && <SectionOverview section="mastodon" one="person" many="people" stopped={connected ? undefined : sending ? 'Not connected, so nothing new is being collected. Connect again below.' : 'Not connected, so nothing new is being collected. This can only be set up on the computer running fn internet.'} empty={account?.reconciliation.lastCheckedAt ? "Connected, but you don't follow anyone yet." : 'Connected, but nobody is here to collect from yet. Start collecting below.'} />}
      {has ? <>
        <Latest path="/items?connectorId=mastodon&limit=3" read="mastodon" onNavigate={onNavigate} />
        <SectionRefresh section="mastodon" />
        <SectionKeep section="mastodon" />
        <ChildList title="People" connectorId="mastodon" parent="mastodon" embedded={embedded} />
      </> : <>
        <SectionRefresh section="mastodon" onlyIfCustom />
        <SectionKeep section="mastodon" onlyIfCustom />
      </>}
      {!has && accountGroup}
      {connected && mastodon && (
        <Section id="settings-mastodon-agent" title="Agent" footer={ACCESS_HINT}>
          <Switch label="Use my Mastodon account" hint={mastodon.connected ? `As @${mastodon.username}. At most ${mastodon.dailyLimit} clicks a day.` : 'Connect your account below first.'} checked={mastodon.allowed} disabled={busy} onChange={next => void run(async () => setSending(await agentApi<AgentSending>('/agent/sending', { method: 'PATCH', body: { mastodon: next } })))} />
        </Section>
      )}
      {has && accountGroup}
    </DetailPage>
  );
}

/** What an address naming one source shows. Its settings live in SourceSettingsSheet, and a section's in SettingsModal. */
export function ConnectionDetail() {
  const { openSourceSettings, route, sources } = useApp();
  const source = sources.find(row => row.id === route.sourceId);
  if (!source) return <DetailPage title="Connection" status=" " back="connections"><Empty title="This connection isn't here" detail="It may have been removed." /></DetailPage>;
  return (
    <DetailPage title={source.name} status=" " back="connections">
      <Empty title={source.name} detail="Source settings open in their own sheet.">
        <button type="button" className="btn btn-primary" onClick={() => openSourceSettings(source.id)}>Open source settings</button>
      </Empty>
    </DetailPage>
  );
}
