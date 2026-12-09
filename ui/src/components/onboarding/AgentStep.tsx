import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, KeyRound, RefreshCw } from 'lucide-react';
import { chooseRuntime, refreshAgentStatus, useChosenRuntime } from '../../lib/agent.ts';
import { api } from '../../lib/api.ts';
import { useApp, useTask } from '../../lib/context.ts';
import { moment } from '../../lib/format.ts';
import type { SettingsSection } from '../../lib/settings-nav.ts';
import type { AgentCliReport, AgentCliStatus, AgentStatus, KeyProvider } from '../../lib/types.ts';
import { ToolTile, toolSummary } from '../AgentProviders.tsx';
import { ActionRow, LinkRow, Row, Section } from '../form.tsx';
import { CopyValue } from '../ui.tsx';

const RUNTIME_ID: Record<AgentCliStatus['id'], string> = {
  claude: 'claude-code',
  codex: 'codex',
  grok: 'grok',
};

export function AgentStep({
  agentStatus,
  onSuspendToSettings,
}: {
  agentStatus: AgentStatus;
  onSuspendToSettings(section: SettingsSection): void;
}) {
  const { epoch, fail, server } = useApp();
  const [report, setReport] = useState<AgentCliReport | null>(null);
  const [keyProviders, setKeyProviders] = useState<KeyProvider[]>([]);
  const [checking, check] = useTask();
  const reportRef = useRef<AgentCliReport | null>(null);
  const reprobingRef = useRef(false);
  reportRef.current = report;

  const { runtime: chosenRuntime, ready: readyRuntimes } = useChosenRuntime(agentStatus);

  // Explicit click checks both local CLI sign-in and npm releases.
  const refreshFull = useCallback(() => check(async () => {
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
    // Silent focus re-probe checks local CLI sign-in only (checkReleases: false never queries npm),
    // and only when an installed CLI is still waiting to be signed in.
    const onFocus = () => {
      const current = reportRef.current;
      if (reprobingRef.current || !current?.available) return;
      if (!current.items.some(tool => tool.installed && !tool.signedIn && !tool.problem)) return;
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
    <div className="settings-pane-column">
      <Section
        title="Detected agent CLIs"
        aside={report?.available ? (
          <div className="dir-head-tools">
            {report.checkedAt && <span className="hint">Checked {moment(report.checkedAt)}</span>}
            <button type="button" className="icon-btn" disabled={checking} aria-label="Check again" title="Check again" onClick={() => void refreshFull()}>
              <RefreshCw size={14} className={checking ? 'spinning' : ''} />
            </button>
          </div>
        ) : undefined}
        footer="Agent CLIs run with your own sign-in and plan limits. fn internet never sees your login and never installs or updates a CLI."
      >
        {server.state !== 'running' && <p className="hint">Waiting for the local server…</p>}
        {server.state === 'running' && !report && <p className="hint" role="status">Checking installed agent CLIs…</p>}
        {report && !report.available && <p className="hint">Agent tools can only be checked on the computer running fn internet.</p>}
        {report?.available && report.items.map(tool => {
          const keyed = tool.id === 'claude' && tool.installed && !tool.problem && Boolean(anthropicKey?.configured);
          const runtimeId = RUNTIME_ID[tool.id];
          const runtime = agentStatus.runtimes.find(entry => entry.id === runtimeId);
          const blocked = Boolean(tool.broken || (runtime && !runtime.ready && (tool.signedIn || keyed)));
          const ready = runtime ? runtime.ready : Boolean((tool.signedIn || keyed) && !tool.broken);
          const isChosen = ready && chosenRuntime?.id === runtimeId;
          const hasProblem = Boolean(blocked || (tool.problem && tool.problem !== 'not_found'));
          const state: 'on' | 'off' | 'problem' = ready ? 'on' : hasProblem ? 'problem' : 'off';
          const badge = ready
            ? (keyed ? 'API key' : 'Ready')
            : tool.broken ? 'Update needed'
              : blocked || (tool.problem && tool.problem !== 'not_found') ? 'Problem'
                : tool.problem === 'not_found' ? 'Not installed' : 'Not signed in';

          return (
            <div key={tool.id} className="onboarding-cli-card">
              <div className="onboarding-cli-head">
                <ToolTile id={tool.id} />
                <div className="settings-provider-copy">
                  <strong>{tool.name}</strong>
                  <span className="hint">{toolSummary(tool, keyed)}</span>
                </div>
                <span className={`settings-pill is-${state}`}>
                  {state === 'on' && <Check size={12} aria-hidden="true" />}
                  {badge}
                </span>
              </div>

              {blocked && (
                <div className="onboarding-cli-body">
                  <p className="error-text" role="alert">
                    {tool.broken
                      ? `${tool.name} ${tool.version} does not work with this version of fn internet. ${tool.broken.reason} Update to ${tool.broken.below} or newer.`
                      : runtime?.problem}
                  </p>
                </div>
              )}

              {ready && readyRuntimes.length > 1 && (
                <div className="onboarding-cli-body">
                  <button
                    type="button"
                    className={`btn btn-small${isChosen ? ' btn-primary' : ''}`}
                    aria-pressed={isChosen}
                    onClick={() => chooseRuntime(runtimeId)}
                  >
                    {isChosen ? 'Selected agent' : `Use ${tool.name}`}
                  </button>
                </div>
              )}

              {tool.installed && !tool.signedIn && !keyed && !tool.problem && !tool.broken && (
                <div className="onboarding-cli-body">
                  <p className="hint">Run this command in a terminal, then return to this window to check automatically.</p>
                  <Row label="Sign in" stacked><CopyValue value={tool.loginCommand} label={`${tool.name} sign-in command`} /></Row>
                  {tool.id === 'claude' && (
                    <ActionRow icon={KeyRound} onClick={() => onSuspendToSettings('providers')} detail="Optional">
                      Use an Anthropic API key instead
                    </ActionRow>
                  )}
                </div>
              )}

              {tool.problem === 'not_found' && (
                <div className="onboarding-cli-body">
                  <LinkRow url={tool.installUrl}>Install {tool.name}</LinkRow>
                </div>
              )}
            </div>
          );
        })}
      </Section>

      {readyRuntimes.length === 0 && (
        <Section title="Using fn internet without an agent">
          <div className="form-sub">
            <p className="hint">
              Websites, RSS feeds, podcasts, YouTube channels, and social feeds all work locally without an agent. You can connect Claude Code, Codex, or Grok Build later in Settings.
            </p>
          </div>
        </Section>
      )}
    </div>
  );
}
