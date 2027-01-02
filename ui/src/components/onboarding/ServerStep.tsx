import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useAgentBusy } from '../../lib/agent.ts';
import { api } from '../../lib/api.ts';
import { useApp, useServerTask } from '../../lib/context.ts';
import { hourLabel } from '../../lib/format.ts';
import { native } from '../../lib/native.ts';
import type { Schedules } from '../../lib/types.ts';
import { serverFailure } from '../../views/Boot.tsx';
import { ServerRuns } from '../ServerRuns.tsx';
import { BackgroundSwitch, OpenAtLoginSwitch, useHostState } from '../SettingControls.tsx';
import { ActionRow, Section } from '../form.tsx';
import { WizardIcon } from './WizardIcons.tsx';

const AND = new Intl.ListFormat('en', { type: 'conjunction' });

/**
 * What the server is, when it runs, and the two switches that decide it, drawn by the same controls as Settings. It
 * comes before the first posts are collected, because the background switch restarts the server.
 */
export function ServerStep() {
  const { epoch, fail, openSettings, server } = useApp();
  const host = useHostState();
  const answering = useAgentBusy();
  const [doing, run] = useServerTask<true>();
  const starting = doing !== null;
  const [hours, setHours] = useState<readonly number[] | null>(null);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<Schedules>('/schedules').then(next => { if (active) setHours(next.default.hours); }).catch(() => {});
    return () => { active = false; };
  }, [epoch, server.state]);
  const failure = serverFailure(server);
  // What the switch's own hint says to do about it.
  const didNotStart = server.state === 'running' && host.background?.state === 'on' && !host.background.inUse;
  const canRunAlone = host.background !== null && host.background.state !== 'unavailable';

  return (
    <div className="wiz-col">
      <span className="wiz-badge"><WizardIcon name="server" size={26} /></span>
      <h1>Your server</h1>
      <p className="wiz-lede">
        The app is where you read. Behind it, a server on this computer collects new things and keeps your library.
      </p>

      {(failure || server.state === 'stopped') && (
        <div className="wiz-card" role="alert">
          <h2>{failure?.title ?? 'The server is stopped'}</h2>
          <p>{failure?.detail ?? 'Start it to finish setting up.'}</p>
          <div className="wiz-row">
            <button type="button" className="wiz-btn is-small" disabled={starting} onClick={() => void run(true, native.restartServer)}>Start the server</button>
            {failure && <button type="button" className="wiz-btn is-small" onClick={() => void native.revealLogs().catch(fail)}>Show log</button>}
          </div>
        </div>
      )}

      {host.settings && (
        <div className="wiz-server">
          <Section footer={answering && canRunAlone ? 'Your helper is still answering. Changing the first switch restarts the server, which ends that answer.' : undefined}>
            {canRunAlone && <BackgroundSwitch host={host} />}
            {didNotStart && <ActionRow icon={RotateCw} disabled={starting} onClick={() => void run(true, native.restartServer)}>Restart the server</ActionRow>}
            <OpenAtLoginSwitch host={host} />
          </Section>
          <ServerRuns host={host} />
        </div>
      )}

      <p className="wiz-fine">
        {host.settings && !host.settings.refreshEnabled
          ? 'Scheduled work is off, so it checks for new things only when you ask.'
          : hours && (hours.length ? `It checks for new things at ${AND.format(hours.map(hourLabel))}. If the computer is asleep, it checks when it wakes.` : 'It checks for new things only when you ask.')}
      </p>
      <p className="wiz-fine">
        To read on your phone, <button type="button" className="text-btn" onClick={() => openSettings('devices', 'settings-tailnet')}>set up remote access</button>. You can change all of this later in Settings.
      </p>
    </div>
  );
}
