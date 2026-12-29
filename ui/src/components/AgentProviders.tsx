import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Asterisk, AudioLines, Check, CircleSlash2, Compass, Flame, KeyRound, Languages, RefreshCw, Search, Server, Speech, SquareTerminal } from 'lucide-react';
import { agentApi, clearChosenRuntime, onAgentStatusChanged, refreshAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { dateText, moment } from '../lib/format.ts';
import { plainNote } from '../lib/keys.ts';
import { native } from '../lib/native.ts';
import { speechSettingsChanged, useSpeech } from '../lib/speech.tsx';
import type { AgentCliReport, AgentCliStatus, ConnectorInfo, HostSettings, KeyCheck, KeyProvider, LocalModelConfig, LocalModelSearchProvider, LocalModelTestResult } from '../lib/types.ts';
import { ActionRow, DisclosureRow, LinkRow, Row, Section, StatusRow } from './form.tsx';
import { CopyValue, Field } from './ui.tsx';

const ACCOUNT_LABEL: Record<AgentCliStatus['id'], string> = {
  claude: 'Claude account',
  codex: 'ChatGPT account',
  grok: 'Grok account',
};

function toolSummary(tool: AgentCliStatus, apiKeySaved = false): string {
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

function ToolTile({ id }: { id: AgentCliStatus['id'] }) {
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

/** Loads `/agent-clis`, re-probes local sign-in status on focus without querying npm, and exposes full refresh. */
export function useAgentCliReport(options?: { reportErrors?: boolean }): {
  report: AgentCliReport | null;
  checking: boolean;
  refresh: () => Promise<void>;
} {
  const { epoch, fail, server } = useApp();
  const [report, setReport] = useState<AgentCliReport | null>(null);
  const [checking, check] = useTask();
  const reportRef = useRef<AgentCliReport | null>(null);
  const reprobingRef = useRef(false);
  reportRef.current = report;
  const reportErrors = Boolean(options?.reportErrors);

  const refresh = useCallback(() => check(async () => {
    setReport(await api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: {} }));
    refreshAgentStatus();
  }), [check]);

  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<AgentCliReport>('/agent-clis')
      .then(next => { if (active) setReport(next); })
      .catch(error => { if (active && reportErrors) fail(error); });

    // Any tool not yet signed in, including one not installed yet, since people install and sign in from a
    // terminal and come back. This runs the fixed status commands only, and never asks npm.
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
  }, [epoch, fail, reportErrors, server.state]);

  return { report, checking, refresh };
}

/** Agent CLI runtimes (Claude Code, Codex, Grok Build) rendered inline inside Settings → Agent. */
export function AgentClisPanel() {
  const { epoch, openSettings, server } = useApp();
  const { report, checking, refresh } = useAgentCliReport({ reportErrors: true });
  const [keyProviders, setKeyProviders] = useState<KeyProvider[]>([]);

  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<{ items: KeyProvider[] }>('/providers').then(rows => { if (active) setKeyProviders(rows.items); }).catch(() => {});
    return () => { active = false; };
  }, [epoch, server.state]);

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
          onOpenAnthropicKey={tool.id === 'claude' ? () => openSettings('providers', 'settings-provider-anthropic') : undefined}
        />
      ))}
    </Section>
  );
}

function localModelHost(baseUrl: string | null): string | null {
  if (!baseUrl) return null;
  try { return new URL(baseUrl).hostname; } catch { return baseUrl; }
}

/** Local or Tailscale OpenAI-compatible model server configuration rendered inside Settings → Agent. */
export function LocalModelPanel() {
  const { announce, bumpEpoch, epoch, keys, openSettings, server } = useApp();
  const [config, setConfig] = useState<LocalModelConfig | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [searchProvider, setSearchProvider] = useState<'' | LocalModelSearchProvider>('');
  const [apiKey, setApiKey] = useState('');
  const [testResult, setTestResult] = useState<LocalModelTestResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, save] = useTask();
  const [testing, runTest] = useTask();

  const savedUrl = config?.baseUrl ?? '';
  const savedModel = config?.defaultModel ?? '';
  const savedSearchProvider = config?.searchProvider ?? '';
  const isDirty = baseUrl.trim() !== savedUrl || defaultModel.trim() !== savedModel || searchProvider !== savedSearchProvider || apiKey.trim().length > 0;
  const urlChanged = Boolean(config?.configured && baseUrl.trim() && baseUrl.trim() !== savedUrl);
  const unboundKey = Boolean(!config?.configured && (config?.apiKeyConfigured || config?.apiKeyUnreadable));
  const keyNeedsDecision = Boolean((urlChanged || unboundKey) && (config?.apiKeyConfigured || config?.apiKeyUnreadable));
  const dirtyRef = useRef(false);
  dirtyRef.current = isDirty;
  const editGenRef = useRef(0);
  const mountedRef = useRef(true);
  const testAbortRef = useRef<AbortController | null>(null);
  const initialLoadedRef = useRef(false);

  const abortTest = useCallback(() => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testAbortRef.current?.abort();
      testAbortRef.current = null;
    };
  }, []);

  const applyLoaded = useCallback((next: LocalModelConfig, forceSync: boolean) => {
    setConfig(next);
    if (forceSync || !dirtyRef.current) {
      setBaseUrl(next.baseUrl ?? '');
      setDefaultModel(next.defaultModel ?? '');
      setSearchProvider(next.searchProvider ?? '');
    }
  }, []);

  const load = useCallback(async (isActive: () => boolean = () => true, forceSync = false) => {
    if (server.state !== 'running') return;
    try {
      const next = await agentApi<LocalModelConfig>('/agent/local-model');
      if (!isActive()) return;
      setUnavailable(false);
      applyLoaded(next, forceSync);
      if (next.configured && !next.status.checkedAt) {
        await agentApi('/agent/status').catch(() => {});
        const warmed = await agentApi<LocalModelConfig>('/agent/local-model').catch(() => null);
        // Never overwrite dirty form inputs with a background status warm-up.
        if (warmed && isActive()) applyLoaded(warmed, false);
      }
    } catch {
      if (isActive()) { setUnavailable(true); setConfig(null); }
    }
  }, [applyLoaded, server.state]);

  useEffect(() => {
    let active = true;
    const forceSync = !initialLoadedRef.current;
    initialLoadedRef.current = true;
    void load(() => active, forceSync);
    const stop = onAgentStatusChanged(() => { void load(() => active, false); });
    return () => {
      active = false;
      stop();
    };
  }, [epoch, load]);

  const discoveredModels = urlChanged
    ? []
    : (testResult?.models.length ? testResult.models : (config?.status.models ?? []));
  const configuredSearch = config?.configuredSearchProviders ?? [];
  const selectedSearchOption = configuredSearch.find(entry => entry.id === searchProvider);
  const host = localModelHost(config?.baseUrl ?? null);
  const isReady = Boolean(config?.configured && (testResult ? testResult.ok : (config.status.reachable && config.status.models.length > 0 && !config.status.problem)));
  const hasProblem = Boolean(config?.configured && (config.apiKeyUnreadable || (testResult && !testResult.ok) || config.status.problem));
  const state: 'on' | 'off' | 'problem' = isReady ? 'on' : hasProblem ? 'problem' : 'off';
  const badge = !config?.configured ? 'Set up' : isReady ? 'Ready' : hasProblem ? 'Check server' : 'Saved';
  const activeSearchLabel = config?.searchProvider
    ? configuredSearch.find(entry => entry.id === config.searchProvider)?.name
    : undefined;
  const summaryHint = !config?.configured
    ? 'LM Studio, Ollama, llama.cpp, vLLM, or MLX on this computer or over Tailscale'
    : config.apiKeyUnreadable
      ? 'The saved API key cannot be read'
      : [host, config.defaultModel || discoveredModels[0], activeSearchLabel ? `Web search: ${activeSearchLabel}` : null].filter(Boolean).join(' · ') || config.baseUrl || '';

  const runConnectionTest = useCallback(async () => {
    if (!mountedRef.current) return;
    abortTest();
    const controller = new AbortController();
    testAbortRef.current = controller;
    setProblem(null);
    try {
      const result = await agentApi<LocalModelTestResult>('/agent/local-model/test', { method: 'POST', body: {}, signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted || testAbortRef.current !== controller) return;
      setTestResult(result);
      refreshAgentStatus();
      announce(result.message);
    } catch (error) {
      if ((error as Error | undefined)?.name === 'AbortError' || !mountedRef.current || controller.signal.aborted) return;
      setProblem(error instanceof Error ? error.message : 'Could not test the local model server.');
    } finally {
      if (testAbortRef.current === controller) testAbortRef.current = null;
    }
  }, [abortTest, announce]);

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedUrl = baseUrl.trim();
    const trimmedKey = apiKey.trim();
    if (!trimmedUrl) {
      setProblem('Enter a local or Tailscale server URL.');
      return;
    }
    if (keyNeedsDecision && !trimmedKey) {
      setProblem(unboundKey
        ? 'A saved API key from an earlier server is still on this computer and will not be reused automatically. Enter this server’s key, or click Remove saved API key below first.'
        : 'Changing the server URL will not reuse the previous server’s API key. Enter the new server’s key, or click Remove saved API key below first.');
      return;
    }
    abortTest();
    const saveGen = editGenRef.current;
    void save(async () => {
      setProblem(null);
      try {
        const trimmedModel = defaultModel.trim();
        const saved = await agentApi<LocalModelConfig>('/agent/local-model', {
          method: 'PUT',
          body: {
            baseUrl: trimmedUrl,
            defaultModel: trimmedModel || null,
            searchProvider: searchProvider || null,
            ...(trimmedKey ? { apiKey: trimmedKey } : {}),
          },
        });
        if (!mountedRef.current) return;
        const stillSameDraft = editGenRef.current === saveGen;
        applyLoaded(saved, stillSameDraft);
        if (stillSameDraft) setApiKey('');
        bumpEpoch();
        announce('Local model saved.');
        if (stillSameDraft) await runTest(runConnectionTest);
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Could not save the local model server.');
      }
    });
  };

  const saveOption = (
    patch: { defaultModel?: string | null; searchProvider?: LocalModelSearchProvider | null },
    notice: string,
  ) => {
    if (!config?.configured || urlChanged || apiKey.trim()) return;
    void save(async () => {
      setProblem(null);
      try {
        // Send only the changed field so we never save an unfinished draft or overwrite a concurrent update.
        const saved = await agentApi<LocalModelConfig>('/agent/local-model', {
          method: 'PUT',
          body: {
            baseUrl: savedUrl,
            ...(patch.defaultModel !== undefined ? { defaultModel: patch.defaultModel } : {}),
            ...(patch.searchProvider !== undefined ? { searchProvider: patch.searchProvider } : {}),
          },
        });
        setConfig(saved);
        if (patch.defaultModel !== undefined) setDefaultModel(saved.defaultModel ?? '');
        if (patch.searchProvider !== undefined) setSearchProvider(saved.searchProvider ?? '');
        refreshAgentStatus();
        announce(notice);
        // What the last test said was about another model.
        if (patch.defaultModel !== undefined) {
          setTestResult(null);
          await runTest(runConnectionTest);
        }
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Could not update local model settings.');
        if (patch.defaultModel !== undefined) setDefaultModel(config.defaultModel ?? '');
        if (patch.searchProvider !== undefined) setSearchProvider(config.searchProvider ?? '');
      }
    });
  };

  const handleRemoveKey = () => {
    abortTest();
    void save(async () => {
      setProblem(null);
      try {
        const saved = await agentApi<LocalModelConfig>('/agent/local-model', {
          method: 'PUT',
          body: { baseUrl: config?.baseUrl ?? null, apiKey: null },
        });
        setConfig(saved);
        setApiKey('');
        setTestResult(null);
        refreshAgentStatus();
        bumpEpoch();
        announce('Local model API key removed.');
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Could not remove the API key.');
      }
    });
  };

  const handleDisconnect = () => {
    abortTest();
    void save(async () => {
      setProblem(null);
      try {
        const saved = await agentApi<LocalModelConfig>('/agent/local-model', {
          method: 'PUT',
          body: { baseUrl: null, defaultModel: null, searchProvider: null, apiKey: null },
        });
        setConfig(saved);
        setBaseUrl('');
        setDefaultModel('');
        setSearchProvider('');
        setApiKey('');
        setTestResult(null);
        clearChosenRuntime('local-model');
        refreshAgentStatus();
        bumpEpoch();
        announce('Local model server disconnected.');
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Could not disconnect the local model server.');
      }
    });
  };

  return (
    <Section
      id="settings-local-model"
      title="Local or Tailscale model"
      footer="Connect any OpenAI-compatible server on this computer, your local network, or your Tailscale tailnet. Public internet addresses are refused, and non-loopback servers require https://. Requests go only to your configured server."
    >
      {server.state !== 'running' && <p className="hint">Waiting for the local server…</p>}
      {server.state === 'running' && unavailable && <p className="hint">Local model servers can only be configured on the computer running fn internet.</p>}
      {server.state === 'running' && !unavailable && !config && <p className="hint">Checking local model settings…</p>}
      {config && (
        <DisclosureRow
          summary={
            <span className="settings-provider-summary">
              <span className="tile tile-glyph tile-local-model" aria-hidden="true"><Server size={17} /></span>
              <span className="settings-provider-copy">
                <strong>OpenAI-compatible server</strong>
                <span className="hint">{summaryHint}</span>
              </span>
              <span className={`settings-pill is-${state}`}>{state === 'on' && <Check size={12} aria-hidden="true" />}{badge}</span>
            </span>
          }
        >
          <div className="form-sub">
            {testResult && !testing && (
              <StatusRow state={testResult.ok ? 'on' : 'problem'} hint={`Tested ${moment(testResult.checkedAt)}`}>
                {testResult.message}
              </StatusRow>
            )}
            {!testResult && !testing && config.configured && config.status.checkedAt && (
              <StatusRow state={state} hint={`Checked ${moment(config.status.checkedAt)}`}>
                {config.status.problem ?? `Connected to ${host} (${config.status.models.length} ${config.status.models.length === 1 ? 'model' : 'models'}).`}
              </StatusRow>
            )}
            {config.apiKeyUnreadable && (
              <StatusRow state="problem">The saved API key cannot be read. Remove it below, then save it again.</StatusRow>
            )}
            <form className="form-sub" onSubmit={handleSave}>
              <Field
                id="local-model-url"
                label="Server URL"
                hint="On this computer, Ollama is usually localhost:11434 and LM Studio localhost:1234. A server on your network or tailnet needs https://, such as https://your-mac.tailnet.ts.net. Load a model that can use tools, with a context of 16,000 tokens or more."
              >
                <input
                  id="local-model-url"
                  inputMode="url"
                  value={baseUrl}
                  disabled={saving}
                  placeholder="http://localhost:11434"
                  autoCapitalize="none"
                  maxLength={512}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={event => {
                    editGenRef.current += 1;
                    const nextUrl = event.currentTarget.value;
                    const changingAway = Boolean(savedUrl && nextUrl.trim() !== savedUrl);
                    setBaseUrl(nextUrl);
                    if (changingAway) {
                      abortTest();
                      setTestResult(null);
                      setDefaultModel(current => (current === savedModel ? '' : current));
                    }
                    setProblem(null);
                  }}
                />
              </Field>
              <Field
                id="local-model-key"
                label={config.apiKeyConfigured ? 'Replacement API key (optional)' : 'API key (optional)'}
                hint={keyNeedsDecision
                  ? `${unboundKey ? 'A saved API key from an earlier server is still on this computer and will not be reused. Enter this server’s key here, or remove the saved key below first.' : 'Changing the server URL will not reuse the previous server’s key. Enter the new server’s key here, or remove the saved key below first.'}${plainNote(keys)}`
                  : config.apiKeyConfigured
                    ? `A key is already saved on this computer. Leave blank to keep it.${plainNote(keys)}`
                    : `Only needed if your server requires bearer authentication. Saved on this computer and never displayed again.${plainNote(keys)}`}
              >
                <input
                  id="local-model-key"
                  type="password"
                  value={apiKey}
                  disabled={saving}
                  placeholder={config.apiKeyConfigured ? (keyNeedsDecision ? 'Enter this server’s key or remove saved key below' : 'Saved (leave blank to keep)') : 'Optional bearer token'}
                  maxLength={8192}
                  autoComplete="new-password"
                  onChange={event => { editGenRef.current += 1; setApiKey(event.currentTarget.value); setProblem(null); }}
                />
              </Field>
              {discoveredModels.length > 0 ? (
                <Row label="Default model" htmlFor="local-model-default" hint="Used when you leave the model menu on Default. You can still switch between loaded models in Ask and Automations.">
                  <select
                    id="local-model-default"
                    value={defaultModel}
                    disabled={saving || testing}
                    onChange={event => {
                      editGenRef.current += 1;
                      const next = event.currentTarget.value;
                      setDefaultModel(next);
                      setProblem(null);
                      saveOption(
                        { defaultModel: next || null },
                        next ? `Default local model set to ${next}.` : 'Default local model set to first loaded.',
                      );
                    }}
                  >
                    <option value="">First loaded ({discoveredModels[0]})</option>
                    {defaultModel && !discoveredModels.includes(defaultModel) && <option value={defaultModel}>{defaultModel}</option>}
                    {discoveredModels.map(id => <option key={id} value={id}>{id}</option>)}
                  </select>
                </Row>
              ) : (
                <Field
                  id="local-model-default-text"
                  label="Default model (optional)"
                  hint="Leave blank to use the first model your server reports."
                >
                  <input
                    id="local-model-default-text"
                    value={defaultModel}
                    disabled={saving}
                    placeholder="e.g. qwen3.6-35b-a3b"
                    maxLength={120}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={event => { editGenRef.current += 1; setDefaultModel(event.currentTarget.value); setProblem(null); }}
                  />
                </Field>
              )}
              {configuredSearch.length > 0 ? (
                <Row
                  label="Web search"
                  htmlFor="local-model-search-provider"
                  hint={selectedSearchOption
                    ? `Local models have no built-in web search. Unnamed searches propose a confirmation card for ${selectedSearchOption.name}. ${selectedSearchOption.price}`
                    : 'Local models have no built-in web search. Choose a saved search API key or a signed-in Claude Code or Codex CLI for confirmation cards, or leave on Ask in chat.'}
                >
                  <select
                    id="local-model-search-provider"
                    value={searchProvider}
                    disabled={saving}
                    onChange={event => {
                      editGenRef.current += 1;
                      const next = event.currentTarget.value as '' | LocalModelSearchProvider;
                      setSearchProvider(next);
                      setProblem(null);
                      const picked = configuredSearch.find(entry => entry.id === next);
                      saveOption(
                        { searchProvider: next || null },
                        picked ? `Local model web search set to ${picked.name}.` : 'Local model web search set to Ask in chat.',
                      );
                    }}
                  >
                    <option value="">Ask in chat</option>
                    {configuredSearch.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                  </select>
                </Row>
              ) : (
                <StatusRow state="off">
                  No web search provider is ready yet. Sign in to Claude Code or Codex above, or add a Brave, Perplexity, or Firecrawl key in API Providers so local models can search the web.
                </StatusRow>
              )}
              <ActionRow icon={KeyRound} onClick={() => openSettings('providers')} detail={configuredSearch.length > 0 ? `${configuredSearch.length} ready` : 'Set up'}>
                Manage search API keys
              </ActionRow>
              {problem && <p className="error-text" role="alert">{problem}</p>}
              {testing && <StatusRow state="off">Asking the model a test question. One that has to load first can take a minute or two.</StatusRow>}
              <ActionRow submit disabled={saving || testing}>{testing ? 'Testing…' : saving ? 'Saving…' : 'Save and test'}</ActionRow>
            </form>
            {config.configured && (
              <ActionRow disabled={saving || testing || isDirty} onClick={() => void runTest(runConnectionTest)} detail={isDirty ? 'Save first' : 'Local / Tailscale'}>
                {testing ? 'Testing…' : 'Test connection'}
              </ActionRow>
            )}
            {(config.apiKeyConfigured || config.apiKeyUnreadable) && (
              <ActionRow danger disabled={saving || testing} onClick={handleRemoveKey}>Remove saved API key</ActionRow>
            )}
            {config.configured && (
              <ActionRow danger disabled={saving || testing} onClick={handleDisconnect}>Disconnect server</ActionRow>
            )}
          </div>
        </DisclosureRow>
      )}
    </Section>
  );
}

function ProviderKeyCard({ provider, onChanged }: { provider: KeyProvider; onChanged(): Promise<void> }) {
  const { announce, bumpEpoch, keys, openSettings } = useApp();
  const speech = useSpeech();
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
      id={`settings-provider-${provider.id}`}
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
        {provider.configured && !provider.unreadable && (provider.id === 'openai' || provider.id === 'elevenlabs') && <ActionRow onClick={() => openSettings('general', speech.settings?.provider === provider.id ? 'settings-read-aloud' : 'settings-cloud-voices')}>Choose its voice in Read aloud</ActionRow>}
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
      footer="Optional API keys for web search, page reading, speech, or using Claude Code with an Anthropic key. Saved keys never leave this computer except in requests to that company."
    >
      {server.state !== 'running' && <p className="hint">Waiting for the local server…</p>}
      {server.state === 'running' && (providers === null || agentsAvailable === null) && <p className="hint">Loading providers…</p>}
      {agentsAvailable === false && <p className="hint">Provider keys can only be managed on the computer running fn internet.</p>}
      {providers && agentsAvailable === true && providers.filter(provider => !provider.planned || provider.configured || provider.unreadable).map(provider => (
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
