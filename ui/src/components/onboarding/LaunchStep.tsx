import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useApp, useTask } from '../../lib/context.ts';
import { plural } from '../../lib/format.ts';
import { inApp, native } from '../../lib/native.ts';
import { onThemeChange, storedTheme, type Theme } from '../../lib/theme.ts';
import type { AgentStatus, HostSettings } from '../../lib/types.ts';
import { HomeThemes } from '../HomeThemes.tsx';
import { Row, Section } from '../form.tsx';
import { Switch } from '../ui.tsx';

export function LaunchStep({ agentStatus }: { agentStatus: AgentStatus }) {
  const { announce, fail, homeFrame, refreshAll, refreshing, sources } = useApp();
  const [host, setHost] = useState<HostSettings | null>(null);
  const [appearance, setAppearance] = useState<Theme>(storedTheme);
  const [savingHost, runSaveHost] = useTask();

  useEffect(() => onThemeChange(setAppearance), []);

  useEffect(() => {
    if (!inApp) return;
    void native.getSettings().then(setHost).catch(() => {});
  }, []);

  const websites = sources.filter(s => s.connectorId === 'rss').length;
  const podcasts = sources.filter(s => s.connectorId === 'podcast').length;
  const youtube = sources.filter(s => s.connectorId === 'youtube').length;
  const social = sources.filter(s => s.connectorId === 'x' || s.connectorId === 'bluesky' || s.connectorId === 'mastodon').length;
  const readyAgents = agentStatus.runtimes.filter(r => r.ready).map(r => r.name);

  return (
    <div className="settings-pane-column">
      <Section title="Your library">
        <Row label="Websites">{plural(websites, 'website')}</Row>
        <Row label="Podcasts">{plural(podcasts, 'show')}</Row>
        <Row label="YouTube">{plural(youtube, 'channel')}</Row>
        <Row label="Social">{plural(social, 'account')}</Row>
        <Row label="Agent">{readyAgents.length ? readyAgents.join(', ') : 'Not connected (optional)'}</Row>
      </Section>

      {sources.length > 0 && (
        <Section
          title="First refresh"
          footer="Refreshing collects new items from all enabled sources (including X if enabled). Opening fn internet without pressing this does not run a refresh."
        >
          <div className="form-sub">
            <div className="actions">
              <button
                type="button"
                className="btn"
                disabled={refreshing}
                onClick={() => void refreshAll()}
              >
                <RefreshCw size={14} className={refreshing ? 'spinning' : ''} />
                {refreshing ? 'Refreshing…' : 'Refresh library now'}
              </button>
            </div>
          </div>
        </Section>
      )}

      {inApp && host && (
        <Section title="Automatic refresh" footer="Paused sources and X’s daily allowance still apply. Schedule hours can be changed later in Settings → Refresh & Storage.">
          <Switch
            label="Refresh library automatically on a schedule"
            checked={host.refreshEnabled}
            disabled={savingHost}
            onChange={next => void runSaveHost(async () => {
              try {
                const updated = await native.updateSettings({ refreshEnabled: next });
                setHost(updated);
                announce(next ? 'Automatic refresh enabled.' : 'Automatic refresh turned off.');
              } catch (error) { fail(error); }
            })}
          />
        </Section>
      )}

      {homeFrame?.available && <HomeThemes appearance={appearance} compact />}
    </div>
  );
}
