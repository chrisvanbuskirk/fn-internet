import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Asterisk, AudioLines, Check, CircleSlash2, Compass, Flame, KeyRound, Languages, RefreshCw, Search, Speech, SquareTerminal } from 'lucide-react';
import { refreshAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { dateText, moment } from '../lib/format.ts';
import { plainNote } from '../lib/keys.ts';
import { native } from '../lib/native.ts';
import { speechSettingsChanged } from '../lib/speech.tsx';
import type { AgentCliReport, AgentCliStatus, ConnectorInfo, HostSettings, KeyCheck, KeyProvider } from '../lib/types.ts';
import { ActionRow, DisclosureRow, LinkRow, Row, Section, StatusRow } from './form.tsx';
import { ElevenLabsVoiceControl, OpenAiVoiceControl } from './ReadAloudSettings.tsx';
import { CopyValue, Field } from './ui.tsx';

const ACCOUNT_LABEL: Record<AgentCliStatus['id'], string> = {
  claude: 'Claude account',
  codex: 'ChatGPT account',
  grok: 'Grok account',
};

export function toolSummary(tool: AgentCliStatus, apiKeySaved = false): string {
  if (tool.problem === 'not_found') return 'Not installed';
  if (tool.problem === 'configured_missing') return 'The chosen program was not found';
  if (tool.problem === 'not_runnable') return 'Installed, but it would not run';
  if (tool.problem === 'timed_out') return 'Installed, but it did not respond';
  const version = tool.version ? ` · ${tool.version}` : '';
  const update = tool.releases?.update?.reviewed ? ' · update available' : '';
  if (apiKeySaved) return `Using Anthropic API key${version}${update}`;
  if (tool.signedIn === false) return `Not signed in${version}`;
  if (tool.signedIn === null) return `Sign-in could not be read${version}`;
  const how = tool.method === 'apiKey' ? 'API key' : tool.plan ? `${tool.plan[0]!.toUpperCase()}${tool.plan.slice(1)} plan` : tool.method === 'subscription' ? ACCOUNT_LABEL[tool.id] : '';
  return `Signed in${how ? ` · ${how}` : ''}${version}${update}`;
}

const INSTALLED_BY: Record<NonNullable<AgentCliStatus['installedBy']>, (name: string) => string> = {
  npm: () => 'with npm', native: name => `with ${name}'s installer`, homebrew: () => 'with Homebrew',
};

const knownText = (state: { reviewed: boolean; checked?: boolean }) => state.checked ? 'checked' : state.reviewed ? 'reviewed' : 'not reviewed';

function ToolVersions({ tool }: { tool: AgentCliStatus }) {
  if (!tool.installed || !tool.version) return null;
  const { releases } = tool;
  const how = tool.installedBy ? `, ${INSTALLED_BY[tool.installedBy](tool.name)}` : '';
  const update = releases?.update;
  const newest = releases?.newest;
  const updateNote = !update ? null
    : !update.command ? `Install ${update.version} the same way you installed ${tool.name}.`
      : !update.pinned ? `Homebrew installs its own newest version of ${tool.name}.`
        : !update.reviewed ? `fn internet hasn't reviewed ${update.version} yet, so the agent may stop before answering until it has.` : null;
  return (
    <>
      {tool.broken && <p className="error-text" role="alert">{tool.name} {tool.version} doesn't work with this version of fn internet. {tool.broken.reason} Update {tool.name} to {tool.broken.below} or newer.</p>}
      <Row label="Installed">{tool.version}{how} · {knownText(tool)}</Row>
      {newest && <Row label="Newest">{newest.version === tool.version ? `${newest.version}, the one you have` : `${newest.version}, released ${dateText(newest.publishedAt)} · ${knownText(newest)}`}</Row>}
      {update?.command && <Row label="Update" stacked hint={updateNote}><CopyValue value={update.command} label={`${tool.name} update command`} /></Row>}
      {update && !update.command && <Row label="Update" hint={updateNote}>{update.version}</Row>}
      {releases?.problem && <p className="hint">{releases.problem}</p>}
      {!releases && <p className="hint">Not checked for newer releases yet. <strong>Check again</strong> looks at npm's public list of {tool.name} releases and installs nothing. When the app refreshes on a schedule, it also looks once a day.</p>}
    </>
  );
}

export function ToolTile({ id }: { id: AgentCliStatus['id'] }) {
  if (id === 'claude') return <span className="tile tile-glyph tile-claude" aria-hidden="true"><Asterisk size={18} /></span>;
  if (id === 'grok') return <span className="tile tile-glyph tile-grok" aria-hidden="true"><CircleSlash2 size={17} /></span>;
  return <span className="tile tile-glyph tile-codex" aria-hidden="true"><SquareTerminal size={17} /></span>;
}

const KEY_ICONS: Record<string, ReactNode> = {
  anthropic: <Asterisk size={18} />,
  brave: <Search size={17} />,
  firecrawl: <Flame size={17} />,
  perplexity: <Compass size={17} />,
  elevenlabs: <AudioLines size={17} />,
  openai: <Languages size={17} />,
  xai: <Speech size={17} />,
};

function KeyTile({ id }: { id: string }) {
  return <span className={`tile tile-glyph tile-${id}`} aria-hidden="true">{KEY_ICONS[id] ?? <KeyRound size={17} />}</span>;
}

const CHECK_STATE: Record<KeyCheck['outcome'], 'on' | 'off' | 'problem'> = {
  works: 'on', refused: 'problem', no_credit: 'problem', limited: 'off', unavailable: 'off', unclear: 'off',
};

function ToolCard({ tool, checkedAt, busy, onRefresh, anthropicKey, onOpenAnthropicKey }: { tool: AgentCliStatus; checkedAt: string | null; busy: boolean; onRefresh(): void; anthropicKey?: KeyProvider | undefined; onOpenAnthropicKey?: (() => void) | undefined }) {
  const { announce } = useApp();
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [path, setPath] = useState('');
  const [saving, save] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void native.getSettings().then(next => { setSettings(next); setPath(next.agentCliPaths[tool.id] ?? ''); }).catch(() => {});
  }, [tool.id]);
  const chosen = settings?.agentCliPaths[tool.id] ?? '';
  const keyed = tool.id === 'claude' && tool.installed && !tool.problem && Boolean(anthropicKey?.configured);
  const state: 'on' | 'off' | 'problem' = tool.signedIn || keyed ? 'on' : tool.problem && tool.problem !== 'not_found' ? 'problem' : 'off';
  const badge = keyed ? 'API key' : tool.signedIn ? 'Signed in' : tool.problem === 'not_found' ? 'Not installed' : 'Set up';
  const apply = (value: string) => save(async () => {
    setProblem(null);
    try {
      const next = await native.updateSettings({ agentCliPaths: { ...settings!.agentCliPaths, [tool.id]: value.trim() || null } });
      setSettings(next);
      setPath(next.agentCliPaths[tool.id] ?? '');
      announce(`${tool.name} program saved. The server is restarting.`);
    } catch (error) { setProblem(typeof error === 'string' ? error : 'That program could not be saved.'); }
  });

  return (
    <DisclosureRow
      open={Boolean(tool.problem && tool.problem !== 'not_found')}
      summary={
        <span className="settings-provider-summary">
          <ToolTile id={tool.id} />
          <span className="settings-provider-copy">
            <strong>{tool.name}</strong>
            <span className="hint">{toolSummary(tool, keyed)}</span>
          </span>
          <span className={`settings-pill is-${state}`}>{state === 'on' && <Check size={12} aria-hidden="true" />}{badge}</span>
        </span>
      }
    >
      <div className="form-sub">
        {(!tool.signedIn && !keyed || Boolean(tool.problem)) && <StatusRow state={state}>{toolSummary(tool, keyed)}</StatusRow>}
        {tool.problem === 'not_found' && <p className="hint">Install {tool.name}, sign in from a terminal, and come back. If it is already installed somewhere unusual, choose the program below.</p>}
        {tool.problem === 'not_found' && <LinkRow url={tool.installUrl}>Install {tool.name}</LinkRow>}
        {tool.installed && !tool.signedIn && !tool.problem && <p className="hint">Run this in a terminal, then come back. fn internet never sees your login.</p>}
        {!tool.signedIn && <Row label="Sign in" stacked><CopyValue value={tool.loginCommand} label={`${tool.name} sign-in command`} /></Row>}
        {tool.id === 'claude' && onOpenAnthropicKey && (
          <ActionRow icon={KeyRound} onClick={onOpenAnthropicKey} detail={anthropicKey?.configured ? 'Key saved' : 'Optional'}>
            {anthropicKey?.configured ? 'Manage Anthropic API key' : 'Use an Anthropic API key instead'}
          </ActionRow>
        )}
        <ToolVersions tool={tool} />
        {tool.path && <Row label={tool.pathSource === 'configured' ? 'Chosen program' : 'Found program'} stacked><code className="path">{tool.path}</code></Row>}
        <ActionRow disabled={busy} onClick={onRefresh} detail={checkedAt && `Checked ${moment(checkedAt)}`}>{busy ? 'Checking…' : 'Check again'}</ActionRow>
        <DisclosureRow summary="Choose the program yourself" open={Boolean(chosen) || tool.problem === 'configured_missing'}>
          <form className="form-sub" onSubmit={event => {
            event.preventDefault();
            const needed = !path.trim() ? `Enter the full path to ${tool.name}.` : path.trim() === chosen ? 'That is already the chosen program.' : null;
            setProblem(needed);
            if (!needed) void apply(path);
          }}>
            <Field id={`tool-path-${tool.id}`} label="Full path" hint={`For example, /usr/local/bin/${tool.id}. Saving restarts the server, which cancels an account sign-in in progress.`}>
              <input id={`tool-path-${tool.id}`} value={path} maxLength={4096} autoComplete="off" spellCheck={false} onChange={event => { setPath(event.currentTarget.value); setProblem(null); }} />
            </Field>
            {problem && <p className="error-text" role="alert">{problem}</p>}
            <ActionRow submit disabled={saving || !settings}>{saving ? 'Saving…' : 'Save'}</ActionRow>
            {chosen && <ActionRow disabled={saving} onClick={() => void apply('')}>Find it automatically</ActionRow>}
          </form>
        </DisclosureRow>
      </div>
    </DisclosureRow>
  );
}

/** Agent CLI runtimes (Claude Code, Codex, Grok Build) rendered inline inside Settings → Agent. */
export function AgentClisPanel() {
  const { epoch, fail, openSettings, server } = useApp();
  const [report, setReport] = useState<AgentCliReport | null>(null);
  const [keyProviders, setKeyProviders] = useState<KeyProvider[]>([]);
  const [checking, check] = useTask();
  const reportRef = useRef<AgentCliReport | null>(null);
  const reprobingRef = useRef(false);
  reportRef.current = report;

  const refresh = useCallback(() => check(async () => {
    setReport(await api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: {} }));
    refreshAgentStatus();
  }), [check]);

  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void Promise.all([
      api<AgentCliReport>('/agent-clis').then(next => { if (active) setReport(next); }).catch(fail),
      api<{ items: KeyProvider[] }>('/providers').then(rows => { if (active) setKeyProviders(rows.items); }).catch(() => {}),
    ]);
    const onFocus = () => {
      const current = reportRef.current;
      if (reprobingRef.current || !current?.available) return;
      // Any tool not yet signed in, including one not installed yet, since people install and sign in from a
      // terminal and come back. This runs the fixed status commands only, and never asks npm.
      if (!current.items.some(tool => !tool.signedIn)) return;
      reprobingRef.current = true;
      void api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: { checkReleases: false } })
        .then(next => { if (active) { setReport(next); refreshAgentStatus(); } })
        .catch(() => {})
        .finally(() => { reprobingRef.current = false; });
    };
    window.addEventListener('focus', onFocus);
    return () => { active = false; window.removeEventListener('focus', onFocus); };
  }, [epoch, fail, server.state]);

  const anthropicKey = keyProviders.find(provider => provider.id === 'anthropic');

  return (
    <Section
      id="settings-agent-clis"
      title="Agent CLIs"
      aside={report?.available ? (
        <div className="dir-head-tools">
          {report.checkedAt && <span className="hint">Checked {moment(report.checkedAt)}</span>}
          <button type="button" className="icon-btn" disabled={checking} title="Check again" aria-label="Check agent tools again" onClick={() => void refresh()}>
            <RefreshCw size={14} className={checking ? 'spinning' : ''} />
          </button>
        </div>
      ) : undefined}
      footer="Claude Code, Codex, and Grok Build run the on-board agent with their own sign-in (or an Anthropic API key for Claude Code). fn internet never handles your provider login."
    >
      {server.state !== 'running' && <p className="hint">Waiting for the local server…</p>}
      {server.state === 'running' && !report && <p className="hint">Checking installed agent CLIs…</p>}
      {report && !report.available && <p className="hint">Agent CLIs can only be inspected and configured on the computer running fn internet.</p>}
      {report?.available && report.items.map(tool => (
        <ToolCard
          key={tool.id}
          tool={tool}
          checkedAt={report.checkedAt}
          busy={checking}
          onRefresh={() => void refresh()}
          anthropicKey={tool.id === 'claude' ? anthropicKey : undefined}
          onOpenAnthropicKey={tool.id === 'claude' ? () => openSettings('providers', 'settings-providers') : undefined}
        />
      ))}
    </Section>
  );
}

function ProviderKeyCard({ provider, onChanged }: { provider: KeyProvider; onChanged(): Promise<void> }) {
  const { announce, bumpEpoch, keys } = useApp();
  const [secret, setSecret] = useState('');
  const [busy, run] = useTask();
  const [testing, runTest] = useTask();
  const [check, setCheck] = useState<{ result: KeyCheck; key: string | undefined } | null>(null);
  const id = `provider-key-${provider.id}`;
  const path = `/credentials/${encodeURIComponent(provider.credentialId)}`;

  const remove = () => void run(async () => {
    await api(path, { method: 'DELETE' });
    await onChanged();
    refreshAgentStatus();
    speechSettingsChanged();
    bumpEpoch();
    announce(`${provider.name} key removed.`);
  });

  const test = () => void runTest(async () => {
    const result = await api<KeyCheck>(`/providers/${encodeURIComponent(provider.id)}/test`, { method: 'POST', body: {} });
    setCheck({ result, key: provider.updatedAt });
    announce(result.message);
  });

  const shown = check && provider.configured && !provider.unreadable && check.key === provider.updatedAt ? check.result : null;
  const state: 'on' | 'off' | 'problem' = provider.unreadable ? 'problem' : provider.configured ? 'on' : 'off';
  const badge = provider.unreadable ? 'Fix key' : provider.configured ? 'Key saved' : 'Add key';

  return (
    <DisclosureRow
      open={provider.unreadable}
      summary={
        <span className="settings-provider-summary">
          <KeyTile id={provider.id} />
          <span className="settings-provider-copy">
            <strong>{provider.name}</strong>
            <span className="hint">{provider.unreadable ? 'The saved key can’t be read' : provider.description}</span>
          </span>
          <span className={`settings-pill is-${state}`}>{state === 'on' && <Check size={12} aria-hidden="true" />}{badge}</span>
        </span>
      }
    >
      <div className="form-sub">
        <StatusRow state={state}>{provider.unreadable ? 'The saved key can’t be read. Remove it, then add it again.' : provider.configured ? `Key saved${provider.updatedAt ? ` ${moment(provider.updatedAt)}` : ''}` : 'No key yet'}</StatusRow>
        <p className="hint">{provider.use} {provider.price}</p>
        {shown && <StatusRow state={CHECK_STATE[shown.outcome]} hint={`Tested ${moment(shown.checkedAt)}`}>{shown.message}</StatusRow>}
        {provider.configured && !provider.unreadable && <ActionRow disabled={busy || testing} onClick={test} detail="Free">{testing ? 'Testing…' : shown ? 'Test again' : 'Test key'}</ActionRow>}
        {provider.configured && !provider.unreadable && provider.id === 'openai' && <OpenAiVoiceControl idPrefix="provider-openai" />}
        {provider.configured && !provider.unreadable && provider.id === 'elevenlabs' && <ElevenLabsVoiceControl idPrefix="provider-elevenlabs" />}
        {provider.unreadable && <ActionRow danger disabled={busy} onClick={remove}>Remove key</ActionRow>}
        {!provider.unreadable && (
          <form className="form-sub" onSubmit={event => {
            event.preventDefault();
            const value = secret.trim();
            if (!value) return;
            void run(async () => {
              await api(path, { method: 'PUT', body: { secret: value } });
              setSecret('');
              await onChanged();
              refreshAgentStatus();
              speechSettingsChanged();
              bumpEpoch();
              announce(`${provider.name} key saved.`);
            });
          }}>
            <Field id={id} label={provider.configured ? 'Replacement key' : 'API key'} hint={`Saved on this computer. Never displayed again.${plainNote(keys)}`}>
              <input id={id} type="password" value={secret} required minLength={8} maxLength={8192} autoComplete="new-password" onChange={event => setSecret(event.currentTarget.value)} />
            </Field>
            <ActionRow submit disabled={busy}>Save key</ActionRow>
            <LinkRow url={provider.setupUrl}>Get a key</LinkRow>
          </form>
        )}
        {!provider.unreadable && provider.configured && <ActionRow danger disabled={busy} onClick={remove}>Remove key</ActionRow>}
      </div>
    </DisclosureRow>
  );
}

/** API key providers rendered inline inside Settings → API Providers. */
export function ApiProvidersPanel() {
  const { epoch, fail, server } = useApp();
  const [providers, setProviders] = useState<KeyProvider[] | null>(null);
  const [agentsAvailable, setAgentsAvailable] = useState<boolean | null>(null);

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    if (server.state !== 'running') return;
    await Promise.all([
      api<{ items: KeyProvider[] }>('/providers').then(rows => { if (isActive()) setProviders(rows.items); }).catch(fail),
      api<AgentCliReport>('/agent-clis').then(report => { if (isActive()) setAgentsAvailable(report.available); }).catch(() => { if (isActive()) setAgentsAvailable(false); }),
    ]);
  }, [fail, server.state]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [epoch, load]);

  return (
    <Section
      id="settings-providers"
      footer="Optional API keys for web search, page reading, speech, or using Claude Code with an Anthropic key. Saved keys never leave this computer except in requests to that company."
    >
      {server.state !== 'running' && <p className="hint">Waiting for the local server…</p>}
      {server.state === 'running' && (providers === null || agentsAvailable === null) && <p className="hint">Loading providers…</p>}
      {agentsAvailable === false && <p className="hint">Provider keys can only be managed on the computer running fn internet.</p>}
      {providers && agentsAvailable === true && providers.map(provider => (
        <ProviderKeyCard key={provider.id} provider={provider} onChanged={load} />
      ))}
    </Section>
  );
}

/** Connector API key disclosure used inside account panes (e.g. YouTube Data API key). */
export function ApiKey({ requirement, summaryDetail, onSaved }: { requirement: ConnectorInfo['credentials'][number]; summaryDetail?: string; onSaved(): Promise<void> }) {
  const { announce, keys } = useApp();
  const [secret, setSecret] = useState('');
  const [busy, run] = useTask();
  const id = `credential-${requirement.id}`;
  return (
    <DisclosureRow
      summary={
        <>
          {requirement.label}
          {requirement.configured
            ? <span className="tag tag-on"><Check size={11} />Saved</span>
            : summaryDetail && <span className="hint">· {summaryDetail}</span>}
        </>
      }
    >
      {requirement.description && <p className="hint">{requirement.description}</p>}
      <form className="form-sub" onSubmit={event => {
        event.preventDefault();
        const value = secret.trim();
        if (!value) return;
        void run(async () => {
          await api(`/credentials/${encodeURIComponent(requirement.id)}`, { method: 'PUT', body: { secret: value } });
          setSecret('');
          await onSaved();
          announce(`${requirement.label} saved.`);
        });
      }}>
        <Field id={id} label={requirement.configured ? 'Replacement key' : 'Key'} hint={`Saved on this computer. Never displayed again.${plainNote(keys)}`}><input id={id} type="password" value={secret} required minLength={8} maxLength={8192} autoComplete="new-password" onChange={event => setSecret(event.currentTarget.value)} /></Field>
        <ActionRow submit disabled={busy}>Save key</ActionRow>
        <LinkRow url={requirement.setupUrl}>Get a key</LinkRow>
      </form>
    </DisclosureRow>
  );
}
